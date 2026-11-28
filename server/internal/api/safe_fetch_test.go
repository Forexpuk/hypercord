package api

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type staticIPResolver map[string][]net.IPAddr

func (r staticIPResolver) LookupIPAddr(_ context.Context, host string) ([]net.IPAddr, error) {
	ips, ok := r[host]
	if !ok {
		return nil, fmt.Errorf("unknown test host %q", host)
	}
	return ips, nil
}

func ipAddr(value string) net.IPAddr {
	return net.IPAddr{IP: net.ParseIP(value)}
}

func TestIsPublicIP(t *testing.T) {
	tests := []struct {
		name string
		ip   string
		want bool
	}{
		{name: "public IPv4", ip: "1.1.1.1", want: true},
		{name: "public IPv6", ip: "2606:4700:4700::1111", want: true},
		{name: "loopback", ip: "127.0.0.1"},
		{name: "IPv4 this network", ip: "0.1.2.3"},
		{name: "private IPv4", ip: "10.0.0.1"},
		{name: "link local metadata", ip: "169.254.169.254"},
		{name: "carrier grade NAT", ip: "100.64.0.1"},
		{name: "benchmark network", ip: "198.18.0.1"},
		{name: "documentation IPv4", ip: "203.0.113.10"},
		{name: "IPv4 mapped private", ip: "::ffff:192.168.1.1"},
		{name: "IPv6 loopback", ip: "::1"},
		{name: "IPv6 unique local", ip: "fd00::1"},
		{name: "IPv6 link local", ip: "fe80::1"},
		{name: "IPv6 multicast", ip: "ff02::1"},
		{name: "IPv6 documentation", ip: "2001:db8::1"},
		{name: "IPv6 protocol assignment", ip: "2001:1::1"},
		{name: "IPv6 discard-only", ip: "100::1"},
		{name: "IPv6 SRv6 SID block", ip: "5f00::1"},
		{name: "IPv4-compatible IPv6", ip: "::10.0.0.1"},
		{name: "IPv6 6to4", ip: "2002:c000:0201::1"},
		{name: "IPv6 documentation range", ip: "3fff::1"},
		{name: "IPv4 6to4 relay anycast", ip: "192.88.99.1"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := isPublicIP(net.ParseIP(tt.ip)); got != tt.want {
				t.Fatalf("isPublicIP(%s) = %v, want %v", tt.ip, got, tt.want)
			}
		})
	}
}

func TestValidatePublicURLRejectsUnsafeTargets(t *testing.T) {
	resolver := staticIPResolver{
		"public.test":  {ipAddr("1.1.1.1")},
		"mixed.test":   {ipAddr("1.1.1.1"), ipAddr("10.0.0.1")},
		"private.test": {ipAddr("192.168.1.10")},
	}
	tests := []struct {
		name string
		raw  string
		want bool
	}{
		{name: "public URL", raw: "https://public.test/path", want: true},
		{name: "loopback literal", raw: "http://127.0.0.1/"},
		{name: "metadata literal", raw: "http://169.254.169.254/latest/meta-data/"},
		{name: "private DNS", raw: "https://private.test/"},
		{name: "mixed DNS", raw: "https://mixed.test/"},
		{name: "credentials", raw: "https://user:pass@public.test/"},
		{name: "unsupported scheme", raw: "file:///etc/passwd"},
		{name: "non-standard port", raw: "http://public.test:8080/"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			u, err := url.Parse(tt.raw)
			if err != nil {
				t.Fatalf("parse URL: %v", err)
			}
			err = validatePublicURL(context.Background(), u, resolver)
			if got := err == nil; got != tt.want {
				t.Fatalf("validatePublicURL(%q) error=%v, want success=%v", tt.raw, err, tt.want)
			}
		})
	}
}

func TestSafeHTTPClientPinsResolvedPublicAddress(t *testing.T) {
	resolver := staticIPResolver{"public.test": {ipAddr("1.1.1.1")}}
	var dialCount atomic.Int32
	client := newSafeHTTPClientWithDial(2*time.Second, resolver, func(ctx context.Context, network, _ string) (net.Conn, error) {
		dialCount.Add(1)
		return (&net.Dialer{}).DialContext(ctx, network, "127.0.0.1:1")
	})
	_, err := client.Get("http://public.test/")
	if err == nil {
		t.Fatal("expected connection failure from the injected dialer")
	}
	if got := dialCount.Load(); got != 1 {
		t.Fatalf("dial count = %d, want 1 after pinning the resolved public IP", got)
	}
}

func TestSafeHTTPClientRejectsDNSRebindingBeforeDial(t *testing.T) {
	resolver := staticIPResolver{"rebind.test": {ipAddr("127.0.0.1")}}
	var dialCount atomic.Int32
	client := newSafeHTTPClientWithDial(2*time.Second, resolver, func(ctx context.Context, network, address string) (net.Conn, error) {
		dialCount.Add(1)
		return (&net.Dialer{}).DialContext(ctx, network, address)
	})
	_, err := client.Get("http://rebind.test/")
	if err == nil {
		t.Fatal("expected private DNS answer to be rejected")
	}
	if got := dialCount.Load(); got != 0 {
		t.Fatalf("dial count = %d, want 0", got)
	}
}

type switchingIPResolver struct {
	calls atomic.Int32
}

func (r *switchingIPResolver) LookupIPAddr(_ context.Context, _ string) ([]net.IPAddr, error) {
	if r.calls.Add(1) == 1 {
		return []net.IPAddr{ipAddr("1.1.1.1")}, nil
	}
	return []net.IPAddr{ipAddr("127.0.0.1")}, nil
}

func TestSafeHTTPClientRejectsDNSRebindingBetweenValidationAndDial(t *testing.T) {
	resolver := &switchingIPResolver{}
	target, err := url.Parse("http://rebind.test/")
	if err != nil {
		t.Fatal(err)
	}
	if err := validatePublicURL(context.Background(), target, resolver); err != nil {
		t.Fatalf("initial public DNS answer should validate: %v", err)
	}
	var dialCount atomic.Int32
	client := newSafeHTTPClientWithDial(2*time.Second, resolver, func(ctx context.Context, network, address string) (net.Conn, error) {
		dialCount.Add(1)
		return (&net.Dialer{}).DialContext(ctx, network, address)
	})
	_, err = client.Get(target.String())
	if err == nil {
		t.Fatal("private second DNS answer should be rejected")
	}
	if got := dialCount.Load(); got != 0 {
		t.Fatalf("dial count = %d, want 0 after DNS rebinding", got)
	}
}

func TestSafeHTTPClientRejectsRedirectToLoopback(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		http.Redirect(w, r, "http://127.0.0.1/secret", http.StatusFound)
	}))
	defer server.Close()
	resolver := staticIPResolver{"public.test": {ipAddr("1.1.1.1")}}
	client := newSafeHTTPClientWithDial(2*time.Second, resolver, func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	})
	_, err := client.Get("http://public.test/start")
	if err == nil {
		t.Fatal("expected redirect to loopback to be rejected")
	}
	if got := requests.Load(); got != 1 {
		t.Fatalf("server requests = %d, want only the initial public request", got)
	}
}

func TestIsYouTubeHostUsesExactHostMatching(t *testing.T) {
	for _, tt := range []struct {
		host string
		want bool
	}{
		{host: "youtube.com", want: true},
		{host: "www.youtube.com", want: true},
		{host: "m.youtube.com", want: true},
		{host: "youtu.be", want: true},
		{host: "youtube.com.evil.test", want: false},
		{host: "evil-youtube.com", want: false},
		{host: "notyoutube.com", want: false},
	} {
		t.Run(tt.host, func(t *testing.T) {
			if got := isYouTubeHost(tt.host); got != tt.want {
				t.Fatalf("isYouTubeHost(%q) = %v, want %v", tt.host, got, tt.want)
			}
		})
	}
}

func TestHandleLinkPreviewRejectsPrivateAddress(t *testing.T) {
	srv, _ := newTestServer(t, 1)
	req := httptest.NewRequest(http.MethodGet, "/api/link-preview?url=http%3A%2F%2F127.0.0.1%2Flatest%2Fmeta-data", nil)
	rr := httptest.NewRecorder()
	srv.handleLinkPreview(rr, req)
	if rr.Code != http.StatusBadRequest {
		t.Fatalf("private link-preview target should be rejected before fetching, got %d: %s", rr.Code, rr.Body.String())
	}
}

func TestIsAllowedGiphyURLRequiresHTTPSAndTrustedHost(t *testing.T) {
	for _, tt := range []struct {
		raw  string
		want bool
	}{
		{raw: "https://media0.giphy.com/media/a.gif", want: true},
		{raw: "https://giphy.com/gifs/a", want: true},
		{raw: "http://media.giphy.com/a.gif", want: false},
		{raw: "https://giphy.com.evil.test/a.gif", want: false},
		{raw: "https://evil.test/a.gif", want: false},
		{raw: "https://user@giphy.com/a.gif", want: false},
	} {
		t.Run(tt.raw, func(t *testing.T) {
			if got := isAllowedGiphyURL(tt.raw); got != tt.want {
				t.Fatalf("isAllowedGiphyURL(%q) = %v, want %v", tt.raw, got, tt.want)
			}
		})
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestFetchPreviewImageDataURLProxiesOnlyBoundedRasterImages(t *testing.T) {
	pngBytes := []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
	resolver := staticIPResolver{
		"public.test":  {ipAddr("1.1.1.1")},
		"image.test":   {ipAddr("8.8.8.8")},
		"private.test": {ipAddr("10.0.0.2")},
	}
	page, _ := url.Parse("https://public.test/article")
	var requests atomic.Int32
	client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		requests.Add(1)
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": []string{"image/png"}},
			Body:       io.NopCloser(bytes.NewReader(pngBytes)),
			Request:    req,
		}, nil
	})}

	got := fetchPreviewImageDataURL(context.Background(), page, "https://image.test/image.png", client, resolver)
	if !strings.HasPrefix(got, "data:image/png;base64,") {
		t.Fatalf("safe raster image was not proxied as a data URL: %q", got)
	}
	if requests.Load() != 1 {
		t.Fatalf("upstream request count = %d, want 1", requests.Load())
	}

	if got := fetchPreviewImageDataURL(context.Background(), page, "https://private.test/image.png", client, resolver); got != "" {
		t.Fatalf("private image URL was not rejected: %q", got)
	}
	if got := fetchPreviewImageDataURL(context.Background(), page, "http://image.test/image.png", client, resolver); got != "" {
		t.Fatalf("insecure image URL was not rejected: %q", got)
	}
	if requests.Load() != 1 {
		t.Fatalf("unsafe URLs reached the HTTP client: request count=%d", requests.Load())
	}
}

func TestFetchPreviewImageDataURLRejectsSVGHTMLAndOversizedBodies(t *testing.T) {
	resolver := staticIPResolver{"image.test": {ipAddr("8.8.8.8")}}
	page, _ := url.Parse("https://public.test/article")
	for _, tt := range []struct {
		name        string
		contentType string
		body        []byte
	}{
		{name: "SVG", contentType: "image/svg+xml", body: []byte("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>")},
		{name: "HTML masquerading as PNG", contentType: "image/png", body: []byte("<html><script>alert(1)</script></html>")},
		{name: "oversized PNG", contentType: "image/png", body: append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte("x"), int(maxPreviewImageBytes))...)},
	} {
		t.Run(tt.name, func(t *testing.T) {
			client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": []string{tt.contentType}},
					Body:       io.NopCloser(bytes.NewReader(tt.body)),
					Request:    req,
				}, nil
			})}
			if got := fetchPreviewImageDataURL(context.Background(), page, "https://image.test/image", client, resolver); got != "" {
				t.Fatalf("unsafe preview image was returned: %.80q", got)
			}
		})
	}
}
