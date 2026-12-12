"""Verify preview deadline against real HTTP responses with stalled bodies."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Lock, Thread
from time import monotonic
from playwright.sync_api import sync_playwright

DIST = Path(__file__).resolve().parents[2] / ".e2e-client-flows"
assert (DIST / "index.html").is_file(), "Build the client-flow fixture first"
release = Event()
lock = Lock()
requests = []

class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        if not self.path.startswith("/rc9-preview-deadline/"):
            return super().do_GET()
        channel = self.path.rsplit("/", 1)[1]
        with lock:
            requests.append((channel, monotonic()))
        payload = b'{"status":"empty"}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if channel != "d":
            self.wfile.write(payload[:1])
            self.wfile.flush()
            # Stall after headers and a partial JSON body. Do not send the
            # rest before the real loader deadline frees a slot for d.
            release.wait(25)
            return
        self.wfile.write(payload)
        self.wfile.flush()

server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(DIST)))
thread = Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page()
        page.goto(f"http://127.0.0.1:{server.server_port}/")
        page.wait_for_function("typeof window.runRC9PreviewDeadlineE2E==='function'")
        result = page.evaluate("window.runRC9PreviewDeadlineE2E()")
        assert result["checks"] == ["rc9-preview-deadline-real-stalled-http-bodies"], result
        assert 14900 <= result["elapsedMs"] < 20000, result
        assert result["abortedBodies"] == ["a","b","c"], result
        assert not release.is_set()
        with lock:
            assert len(requests) == 4 and {c for c,_ in requests[:3]} == {"a","b","c"}, requests
            assert requests[3][0] == "d" and requests[3][1]-requests[0][1] >= 14.8, requests
        print("Chromium real stalled HTTP body deadline:",result,flush=True)
        browser.close()
finally:
    release.set()
    server.shutdown()
    server.server_close()
    thread.join()
