// Local-only HTTP and WebSocket fixture for the reverse-proxy header contract.
package main

import (
	"crypto/sha1" // Required by the RFC 6455 handshake, not a security primitive.
	"encoding/base64"
	"fmt"
	"log"
	"net/http"
	"time"
)

func main() {
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for _, name := range []string{
			"Server", "X-Server", "X-Powered-By", "X-AspNet-Version",
			"X-AspNetMvc-Version", "X-Generator", "X-Runtime", "Via",
			"X-Backend-Server", "X-Served-By", "X-Nextjs-Cache",
			"X-Nextjs-Matched-Path", "X-Upstream-Server",
		} {
			w.Header().Add(name, "synthetic-fingerprint")
		}
		w.Header().Add("X-Powered-By", "second-fingerprint")
		w.Header().Set("X-Request-Id", "fixture-request")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Set-Cookie", "fixture=1; Secure; HttpOnly; SameSite=Strict")
		w.Header().Set("Content-Type", "text/plain")
		switch r.URL.Path {
		case "/ws":
			if r.Header.Get("Upgrade") != "websocket" || r.Header.Get("Sec-WebSocket-Key") == "" {
				http.Error(w, "Invalid upgrade", http.StatusBadRequest)
				return
			}
			conn, rw, err := w.(http.Hijacker).Hijack()
			if err != nil {
				log.Print(err)
				return
			}
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
			digest := sha1.Sum([]byte(r.Header.Get("Sec-WebSocket-Key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
			w.Header().Set("Upgrade", "websocket")
			w.Header().Set("Connection", "Upgrade")
			w.Header().Set("Sec-WebSocket-Accept", base64.StdEncoding.EncodeToString(digest[:]))
			_, _ = fmt.Fprint(rw, "HTTP/1.1 101 Switching Protocols\r\n")
			_ = w.Header().Write(rw)
			// A real unmasked server-to-client WebSocket text frame.
			_, _ = rw.WriteString("\r\n\x81\x02ok")
			_ = rw.Flush()
		case "/redirect":
			http.Redirect(w, r, "/target", http.StatusTemporaryRedirect)
		case "/missing":
			w.WriteHeader(http.StatusNotFound)
			_, _ = fmt.Fprint(w, "fixture-not-found")
		case "/failure":
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = fmt.Fprint(w, "fixture-error")
		default:
			_, _ = fmt.Fprint(w, "hypercord-qa-ok")
		}
	})
	server := &http.Server{Addr: ":8080", Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(server.ListenAndServe())
}
