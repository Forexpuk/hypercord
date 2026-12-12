"""Real browser checks for constrained Studio dialog chrome."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright

DIST=Path(__file__).resolve().parents[2]/".e2e-client-flows"
assert (DIST/"signed-widget-test-theme.css").is_file()
class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
server=ThreadingHTTPServer(("127.0.0.1",0),partial(QuietHandler,directory=str(DIST)))
thread=Thread(target=server.serve_forever,daemon=True);thread.start()
try:
    with sync_playwright() as p:
        browser=p.chromium.launch()
        for w,h in ((1366,900),(1024,768),(390,844),(390,440)):
            for saved_height in (False,True):
                page=browser.new_page(viewport={"width":w,"height":h})
                page.goto(f"http://127.0.0.1:{server.server_port}/")
                page.wait_for_function("typeof window.runRC9StudioLayoutE2E==='function'")
                result=page.evaluate("(saved)=>window.runRC9StudioLayoutE2E(saved)",saved_height)
                assert len(result)==3,result
                assert not page.evaluate("window.__clientFlowsErrors"),page.evaluate("window.__clientFlowsErrors")
                print(f"Chromium {w}x{h} saved_height={saved_height}: {result}",flush=True)
                page.close()
        page=browser.new_page(viewport={"width":1366,"height":900})
        page.goto(f"http://127.0.0.1:{server.server_port}/")
        page.wait_for_function("typeof window.mountRC9StudioResizeFixture==='function'")
        page.evaluate("()=>localStorage.setItem('hypercord.layout-sizes.v1',JSON.stringify({'profile-dialog.width':400,'profile-dialog.height':300,nav:260}))")
        page.evaluate("window.mountRC9StudioResizeFixture()")
        page.locator("#studio-resize-trigger").click()
        dialog=page.locator("#profile-dialog")
        corner=dialog.locator(".grip-window-corner")
        corner.wait_for(state="visible")
        page.wait_for_function("document.querySelector('#profile-dialog')?.hasAttribute('data-layout-width')")
        get_box=lambda:dialog.bounding_box()
        def begin(dx,dy):
            r=corner.bounding_box();x=r["x"]+r["width"]/2;y=r["y"]+r["height"]/2
            page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+dx,y+dy,steps=8)
        def size_is(w,h):
            page.wait_for_function("([w,h])=>{const r=document.querySelector('#profile-dialog').getBoundingClientRect();return Math.abs(r.width-w)<2&&Math.abs(r.height-h)<2}",arg=[w,h])
        assert corner.bounding_box()["width"]==24 and corner.bounding_box()["height"]==24
        corner.evaluate("el=>el.addEventListener('pointerdown',e=>{el.dataset.testPointer=String(e.pointerId);el.dataset.trusted=String(e.isTrusted)})")
        before=get_box()
        begin(40,30);page.mouse.up()
        size_is(before["width"]+80,before["height"]+60)
        assert corner.get_attribute("data-trusted")=="true"
        committed=get_box()
        stored=page.evaluate("JSON.parse(localStorage.getItem('hypercord.layout-sizes.v1'))")
        assert abs(stored["profile-dialog.width"]-committed["width"])<2
        assert abs(stored["profile-dialog.height"]-committed["height"])<2 and stored["nav"]==260
        begin(30,25)
        size_is(committed["width"]+60,committed["height"]+50)
        page.keyboard.press("Escape");page.mouse.up()
        size_is(committed["width"],committed["height"])
        assert dialog.evaluate("el=>el.open") and not dialog.get_attribute("data-layout-resizing")
        assert page.evaluate("JSON.parse(localStorage.getItem('hypercord.layout-sizes.v1'))")==stored
        begin(30,25)
        corner.evaluate("el=>el.releasePointerCapture(Number(el.dataset.testPointer))")
        page.mouse.move(10,10);page.mouse.up()
        size_is(committed["width"],committed["height"])
        assert page.evaluate("JSON.parse(localStorage.getItem('hypercord.layout-sizes.v1'))")==stored
        begin(24,18)
        size_is(committed["width"]+48,committed["height"]+36)
        dialog.evaluate("el=>el.close()")
        page.mouse.up()
        page.wait_for_function("!document.querySelector('#profile-dialog').open&&!document.querySelector('#profile-dialog').hasAttribute('data-layout-resizing')")
        assert page.evaluate("JSON.parse(localStorage.getItem('hypercord.layout-sizes.v1'))")==stored
        page.locator("#studio-resize-trigger").click()
        size_is(committed["width"],committed["height"])
        corner.dblclick()
        page.wait_for_function("()=>{const p=JSON.parse(localStorage.getItem('hypercord.layout-sizes.v1'));return !('profile-dialog.width' in p)&&!('profile-dialog.height' in p)&&p.nav===260}")
        # Width-only corner motion must leave responsive height unset.
        baseline=get_box()
        begin(24,0);page.mouse.up()
        size_is(baseline["width"]+48,baseline["height"])
        stored_width=page.evaluate("JSON.parse(localStorage.getItem('hypercord.layout-sizes.v1'))")
        assert "profile-dialog.width" in stored_width and "profile-dialog.height" not in stored_width,stored_width
        assert not dialog.get_attribute("data-layout-height")
        # A vertical excursion returning to the origin restores the absent
        # height entry, while the horizontal motion remains committed.
        r=corner.bounding_box();x=r["x"]+r["width"]/2;y=r["y"]+r["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x-12,y+30,steps=8)
        page.wait_for_function("document.querySelector('#profile-dialog').hasAttribute('data-layout-height')")
        page.mouse.move(x-24,y,steps=8);page.mouse.up()
        restored=page.evaluate("JSON.parse(localStorage.getItem('hypercord.layout-sizes.v1'))")
        assert "profile-dialog.height" not in restored and restored["nav"]==260,restored
        assert abs(restored["profile-dialog.width"]-baseline["width"])<2,restored
        # A saved height is preserved when only the horizontal axis moves.
        corner.press("ArrowDown")
        saved_height=page.evaluate("JSON.parse(localStorage.getItem('hypercord.layout-sizes.v1'))['profile-dialog.height']")
        begin(12,0);page.mouse.up()
        assert page.evaluate("JSON.parse(localStorage.getItem('hypercord.layout-sizes.v1'))['profile-dialog.height']")==saved_height
        # Genuine backdrop dismissal must still work, including focus restoration.
        page.mouse.click(4,4)
        page.wait_for_function("!document.querySelector('#profile-dialog').open&&document.activeElement?.id==='studio-resize-trigger'")
        print("Studio trusted diagonal drag, Escape, lost capture, reopen, reset and backdrop: PASS",flush=True)
        page.close()
        browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
