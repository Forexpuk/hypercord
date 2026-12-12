"""Real Chromium RC9 activity meters, pointer drag and adaptive placement.

Build the browser fixture with cd web && npm run test:e2e:client-flows first.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

DIST = Path(__file__).resolve().parents[2] / ".e2e-client-flows"
assert (DIST / "index.html").is_file()
assert (DIST / "signed-widget-test-theme.css").is_file()

class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, _format, *_args):
        pass

server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(DIST)))
thread = Thread(target=server.serve_forever, daemon=True)
thread.start()
url = f"http://127.0.0.1:{server.server_port}/"
snap = """() => {
  const island=document.querySelector('#call-hidden-bar'),feed=document.querySelector('.stage .scroll'),foot=document.querySelector('.stage .foot');
  if(!island||!feed||!foot)return false;
  const r=island.getBoundingClientRect(),f=feed.getBoundingClientRect(),c=foot.getBoundingClientRect();
  const header=Math.max(...Array.from(document.querySelectorAll('.stage .top .peer,.stage .top .tools,.stage .top .open-nav'),e=>e.getBoundingClientRect().bottom));
  return Math.abs(r.right-f.right+8)<2 && Math.abs(r.bottom-c.top+8)<2 && r.top>=header+4 && r.left>=f.left+7;
}"""
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for width, height in ((1366,900),(1024,768),(390,844)):
            page = browser.new_page(viewport={"width":width,"height":height})
            page.goto(url)
            page.wait_for_function("typeof window.runRC9CallIslandE2E === 'function'")
            page.evaluate("""() => {const b=document.createElement('button');b.id='rc9-activation';b.textContent='Start fixture';b.style.cssText='position:fixed;top:8px;left:8px;z-index:2147483647';b.onclick=()=>b.remove();document.body.appendChild(b)}""")
            page.locator("#rc9-activation").click()
            checks = page.evaluate("window.runRC9CallIslandE2E()")
            assert len(checks)==3,checks
            incoming_checks=page.evaluate("window.runRC9IncomingCallE2E()")
            assert len(incoming_checks)==3,incoming_checks
            print(f"Chromium incoming {width}x{height}: {incoming_checks}",flush=True)
            assert not page.evaluate("window.__clientFlowsErrors"),page.evaluate("window.__clientFlowsErrors")
            print(f"Chromium {width}x{height}: {checks}",flush=True)
            page.close()
        page=browser.new_page(viewport={"width":1366,"height":900})
        page.goto(url);page.wait_for_function("typeof window.mountRC9IslandDragFixture === 'function'")
        page.evaluate("window.mountRC9IslandDragFixture()")
        island=page.locator("#call-hidden-bar");island.wait_for(state="visible")
        page.wait_for_function("document.querySelector('#call-hidden-bar')?.dataset.islandPositioned==='true'")
        handle=page.locator("#call-hidden-bar-jump")
        handle.evaluate("""el=>el.addEventListener('pointerdown',e=>{el.dataset.testPointer=String(e.pointerId);el.dataset.trusted=String(e.isTrusted)})""")
        r=island.bounding_box();h=handle.bounding_box();f=page.locator(".stage .scroll").bounding_box();c=page.locator(".stage .foot").bounding_box()
        x=h["x"]+h["width"]/2;y=h["y"]+h["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+f["x"]+f["width"]-r["x"]-r["width"]-14,y+c["y"]-r["y"]-r["height"]-14,steps=12);page.mouse.up()
        page.wait_for_function(snap)
        assert handle.get_attribute("data-trusted")=="true"
        assert not page.locator("#rc9-island-drag-fixture").get_attribute("data-return-count"),"Drag activated return"
        # A pinned edge follows the conversation geometry across desktop and phone width.
        for width,height in ((1024,768),(390,844)):
            page.set_viewport_size({"width":width,"height":height})
            page.wait_for_function(snap)
            print(f"Trusted pointer + pinned edge after resize {width}x{height}: {island.bounding_box()}",flush=True)
        # Losing native pointer capture cancels the gesture and restores origin.
        orig=island.bounding_box();h=handle.bounding_box();x=h["x"]+h["width"]/2;y=h["y"]+h["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x-35,y-65,steps=5)
        handle.evaluate("el=>el.releasePointerCapture(Number(el.dataset.testPointer))")
        page.mouse.move(x-36,y-66);page.mouse.up()
        page.wait_for_function(snap)
        assert not island.get_attribute("data-island-dragging")
        assert not page.locator("#rc9-island-drag-fixture").get_attribute("data-return-count"),"Cancelled drag activated return"
        assert abs(island.bounding_box()["x"]-orig["x"])<2
        handle.press("Home")
        page.wait_for_function("document.querySelector('#call-hidden-bar').getBoundingClientRect().bottom < document.querySelector('.stage .foot').getBoundingClientRect().top")
        handle.click()
        page.wait_for_function("document.querySelector('#rc9-island-drag-fixture').dataset.returnCount==='1'")
        print("Trusted drag, lost capture, no accidental click, keyboard reset and subsequent click: PASS",flush=True)
        page.close();browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
