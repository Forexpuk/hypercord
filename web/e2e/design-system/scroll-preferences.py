"""Run the actual React scroll-preference browser regression with real Chromium motion preferences.

Build the browser fixture first: cd web && npm run test:e2e:client-flows
Requires Python Playwright with Chromium installed. No network service is used.
"""
import json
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
            latest_checks = page.evaluate("window.runRC9LatestHistoryE2E()")
            assert len(latest_checks) == 6 and "rc9-reconnect-restores-after-history-commit" in latest_checks and "rc9-pending-only-window-preserves-pending-ids" in latest_checks, latest_checks
            print(f"Chromium latest history motion={motion}: {latest_checks}", flush=True)
            page.close()
        page = browser.new_page(viewport={"width": 1366, "height": 900}, reduced_motion="no-preference")
        page.goto(f"http://127.0.0.1:{server.server_port}/")
        page.wait_for_function("typeof window.mountRC9WheelBoundaryFixture === 'function'")
        page.evaluate("window.mountRC9WheelBoundaryFixture()")
        inner = page.locator("#rc9-wheel-boundary")
        inner.hover()
        page.mouse.wheel(0, 240)
        page.mouse.wheel(0, 240)
        page.wait_for_function("""() => {
            const el = document.getElementById('rc9-wheel-boundary');
            return JSON.parse(el.dataset.wheelEvents || '[]').length >= 2 &&
              el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
        }""")
        events = json.loads(inner.get_attribute("data-wheel-events"))
        assert len(events) == 2, events
        assert all(event["trusted"] and event["prevented"] for event in events), events
        assert events[1]["remaining"] > 0, events  # Second event happened before the glide ended.
        samples = json.loads(inner.get_attribute("data-samples"))
        assert all(a <= b for a, b in zip(samples, samples[1:])), samples
        assert inner.evaluate("el => el.parentElement.scrollTop") == 0
        print(f"Trusted Chromium boundary input: {events}; monotonic samples={len(samples)}", flush=True)
        # Short scroll containers must honor containment too. Replace the
        # existing fixture content rather than mounting a second handler.
        inner.evaluate("el=>{el.firstElementChild.style.height='201px';el.scrollTop=1;el.dataset.wheelEvents='[]'}")
        page.wait_for_function("document.querySelector('#rc9-wheel-boundary').scrollHeight-document.querySelector('#rc9-wheel-boundary').clientHeight===1")
        inner.hover();page.mouse.wheel(0,240)
        page.wait_for_function("JSON.parse(document.querySelector('#rc9-wheel-boundary').dataset.wheelEvents).length>=1")
        # A rendering-frame boundary ensures a queued smooth parent move
        # would have started, without arbitrary timing sleeps.
        page.evaluate("()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))")
        assert inner.evaluate("el=>el.parentElement.scrollTop")==0
        assert json.loads(inner.get_attribute("data-wheel-events"))[-1]["prevented"] is False
        print("Trusted one-pixel overscroll containment: PASS",flush=True)
        page.close()
        browser.close()
finally:
    server.shutdown()
    server.server_close()
    thread.join()
