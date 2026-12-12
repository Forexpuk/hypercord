"""Rendered RC9 shell comparison; supply the approved private HTML outside Git.

Build client flows first. Saves screenshots and measured geometry, not a
pixel-diff assertion: the prototype and application have different data.
"""
import argparse
import hashlib
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("reference", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
reference = args.reference.resolve()
assert hashlib.sha256(reference.read_bytes()).hexdigest() == "723590c597870115e4d8abb2ab3c5462d3ff9f7d70dc416bd0aa42fd3b7effb5"
output = args.output.resolve()
output.mkdir(parents=True, exist_ok=True)
dist = Path(__file__).resolve().parents[2] / ".e2e-client-flows"
assert (dist / "signed-widget-test-theme.css").is_file(), "Build the client-flow fixture first"


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(dist)))
thread = Thread(target=server.serve_forever, daemon=True)
thread.start()
url = f"http://127.0.0.1:{server.server_port}/"

measure = """() => {
  const root = document.querySelector('#rc9-visual-workspace') || document;
  const selectors = ['.rail','.sidebar','.brand','.nav-scroll','.stage','.top',
    '.scroll','#messages','#composer','#draft','.send','#team-pane',
    '#channels .nav-item','#direct-list .nav-item'];
  return Object.fromEntries(selectors.map(s => {
    const e = root.querySelector(s), b = e.getBoundingClientRect(), c = getComputedStyle(e);
    return [s,{x:b.x,y:b.y,w:b.width,h:b.height,display:c.display,
      background:c.backgroundColor,color:c.color,padding:c.padding,
      font:c.fontFamily,size:c.fontSize,radius:c.borderRadius}];
  }));
}"""
metrics = {}
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for width, height in ((1366, 900), (1024, 768), (390, 844)):
            snapshots = {}
            for kind in ("reference", "product"):
                page = browser.new_page(viewport={"width": width, "height": height},
                                        device_scale_factor=1, reduced_motion="reduce")
                # The demo contains simulated data; never allow it to contact
                # external services or run in a user's real browser profile.
                if kind == "reference":
                    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith("file:") else route.abort())
                    page.goto(reference.as_uri())
                    page.wait_for_function("!document.documentElement.hasAttribute('data-hc-booting') && !document.querySelector('.shell').inert")
                else:
                    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(url) else route.abort())
                    page.goto(url)
                    page.wait_for_function("typeof window.mountRC9VisualWorkspace==='function'")
                    page.evaluate("window.mountRC9VisualWorkspace()")
                    page.wait_for_function("!!document.querySelector('#rc9-visual-workspace .entry')")
                    page.evaluate("()=>{const el=document.querySelector('#rc9-visual-workspace .scroll');el.scrollTop=el.scrollHeight}")
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                page.screenshot(path=str(output / f"{kind}-{width}.png"), animations="disabled")
                snapshots[kind] = page.evaluate(measure)
                if width <= 760:
                    page.locator(".open-nav").click()
                    page.wait_for_function("document.querySelector('.shell').classList.contains('nav-open')")
                    page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                    page.screenshot(path=str(output / f"{kind}-{width}-nav.png"), animations="disabled")
                    snapshots[kind + "-nav"] = page.evaluate(measure)
                    page.locator(".overlay").click(position={"x": width - 15, "y": height / 2})
                    page.wait_for_function("!document.querySelector('.shell').classList.contains('nav-open')")
                if kind == "product":
                    draft = page.locator("#draft")
                    send = page.locator("#composer .send")
                    assert send.is_disabled()
                    draft.fill("Проверка активной кнопки")
                    assert send.is_enabled()
                    assert send.evaluate("el=>getComputedStyle(el).backgroundColor") == "rgb(213, 213, 213)"
                    assert send.evaluate("el=>getComputedStyle(el.querySelector('svg')).color") == "rgb(23, 23, 23)"
                    draft.clear()
                    assert send.is_disabled()
                    if width == 1366:
                        grip = page.locator(".grip-roster")
                        grip.focus()
                        grip.press("ArrowRight")
                        page.wait_for_function("document.querySelector('#team-pane').offsetWidth < 302")
                        grip.press("Home")
                        page.wait_for_function("document.querySelector('#team-pane').offsetWidth === 302")
                page.close()
            a, b = snapshots["reference"], snapshots["product"]
            for selector in (".rail", ".sidebar", ".stage", ".top", "#composer", "#draft", ".send", "#team-pane"):
                # The composer has real feature/typing affordances that can
                # alter vertical feed space; compare shared surface dimensions.
                for field in ("w", "h"):
                    assert abs(a[selector][field] - b[selector][field]) <= 1, (width, selector, field, a[selector], b[selector])
            assert a[".sidebar"]["background"] == b[".sidebar"]["background"]
            assert a["#messages"]["padding"] == b["#messages"]["padding"]
            assert a[".send"]["background"] == b[".send"]["background"]
            assert a[".send"]["color"] == b[".send"]["color"]
            nav_a = snapshots.get("reference-nav", a)
            nav_b = snapshots.get("product-nav", b)
            assert nav_a[".nav-scroll"]["padding"] == nav_b[".nav-scroll"]["padding"]
            for selector in ("#channels .nav-item", "#direct-list .nav-item"):
                assert abs(nav_a[selector]["h"] - nav_b[selector]["h"]) <= 1, (width, selector, nav_a[selector], nav_b[selector])
                assert nav_a[selector]["size"] == nav_b[selector]["size"]
            metrics[str(width)] = snapshots
            print(f"{width}x{height}: shared shell geometry, nav rows and send states match", flush=True)
        browser.close()
finally:
    server.shutdown()
    server.server_close()
    thread.join()
    (output / "geometry.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2))
