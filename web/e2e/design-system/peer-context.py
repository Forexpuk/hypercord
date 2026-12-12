"""Run RC9 participant and DM regressions in Chromium against the built client fixture.

Build first with cd web && npm run test:e2e:client-flows.
Requires Python Playwright and installed Chromium.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

DIST = Path(__file__).resolve().parents[2] / ".e2e-client-flows"
assert (DIST / "index.html").is_file(), "Build the client-flow fixture first"
assert (DIST / "signed-widget-test-theme.css").is_file(), "Missing product stylesheet"

class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, _format, *_args):
        pass

server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(DIST)))
thread = Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for width, height in ((1366, 900), (1024, 768)):
            page = browser.new_page(viewport={"width": width, "height": height})
            page.goto(f"http://127.0.0.1:{server.server_port}/")
            page.wait_for_function("typeof window.runRC9PeerContextE2E === 'function'")
            checks = page.evaluate("window.runRC9PeerContextE2E()")
            assert len(checks) == 4, checks
            assert not page.evaluate("window.__clientFlowsErrors"), page.evaluate("window.__clientFlowsErrors")
            print(f"Chromium {width}x{height}: {checks}", flush=True)
            cold_checks = page.evaluate("window.runRC9ColdPreviewE2E()")
            assert len(cold_checks) == 7 and "rc9-preview-wire-and-cached-expiry" in cold_checks and "rc9-preview-concurrent-history-deletion" in cold_checks, cold_checks
            print(f"Chromium cold previews {width}x{height}: {cold_checks}", flush=True)
            audio_checks = page.evaluate("window.runRC9ParticipantAudioE2E()")
            assert len(audio_checks) == 4, audio_checks
            assert not page.evaluate("window.__clientFlowsErrors"), page.evaluate("window.__clientFlowsErrors")
            print(f"Chromium participant audio {width}x{height}: {audio_checks}", flush=True)
            page.close()
        browser.close()
finally:
    server.shutdown()
    server.server_close()
    thread.join()
