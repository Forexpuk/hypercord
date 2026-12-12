"""Run the actual React scroll-preference browser regression with real Chromium motion preferences.

Build the browser fixture first: cd web && npm run test:e2e:client-flows
Requires Python Playwright with Chromium installed. No network service is used.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

WEB = Path(__file__).resolve().parents[2]
DIST = WEB / ".e2e-client-flows"
assert (DIST / "index.html").is_file(), "Build the client-flow fixture first"
assert (DIST / "signed-widget-test-theme.css").is_file(), "Missing product stylesheet fixture"

class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, _format, *_args):
        pass

server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(DIST)))
thread = Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for motion in ("no-preference", "reduce"):
            page = browser.new_page(viewport={"width": 1366, "height": 900}, reduced_motion=motion)
            page.goto(f"http://127.0.0.1:{server.server_port}/")
            page.wait_for_function("typeof window.runRC9ScrollPreferencesE2E === 'function'")
            assert page.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches") == (motion == "reduce")
            checks = page.evaluate("window.runRC9ScrollPreferencesE2E()")
            assert len(checks) == 4, checks
            assert not page.evaluate("window.__clientFlowsErrors"), page.evaluate("window.__clientFlowsErrors")
            print(f"Chromium motion={motion}: {checks}", flush=True)
            page.close()
        browser.close()
finally:
    server.shutdown()
    server.server_close()
    thread.join()
