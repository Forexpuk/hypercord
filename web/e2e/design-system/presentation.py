"""Actual browser video/geometry and presentation width gestures."""
import json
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
url=f"http://127.0.0.1:{server.server_port}/"
try:
    with sync_playwright() as p:
        browser=p.chromium.launch()
        for w,h in ((1366,900),(1024,768),(390,844)):
            page=browser.new_page(viewport={"width":w,"height":h})
            page.goto(url);page.wait_for_function("typeof window.runRC9PresentationE2E==='function'")
            result=page.evaluate("window.runRC9PresentationE2E()")
            assert len(result)==4,result
            print(f"Chromium {w}x{h}: {result}",flush=True)
            page.close()
        page=browser.new_page(viewport={"width":1366,"height":900})
        page.goto(url);page.wait_for_function("typeof window.runRC9PresentationE2E==='function'")
        page.evaluate("window.runRC9PresentationE2E(true)")
        rail=page.locator("#call-presentation-participants")
        grip=page.locator(".grip-presentation")
        grip.evaluate("el=>el.addEventListener('pointerdown',e=>{el.dataset.trusted=String(e.isTrusted);el.dataset.pointer=String(e.pointerId)})")
        old=rail.bounding_box()["width"]
        def begin(dx):
            r=grip.bounding_box();x=r["x"]+r["width"]/2;y=r["y"]+r["height"]/2
            page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+dx,y,steps=8)
        begin(-45);page.mouse.up()
        page.wait_for_function("old=>Math.abs(document.querySelector('#call-presentation-participants').getBoundingClientRect().width-old-45)<2",arg=old)
        assert grip.get_attribute("data-trusted")=="true"
        committed=rail.bounding_box()["width"]
        stored=page.evaluate("localStorage.getItem('hypercord.layout-sizes.v1')")
        assert abs(json.loads(stored)["presentation"]-committed)<2,(stored,committed)
        begin(-30)
        page.keyboard.press("Escape");page.mouse.up()
        page.wait_for_function("old=>Math.abs(document.querySelector('#call-presentation-participants').getBoundingClientRect().width-old)<2",arg=committed)
        assert page.evaluate("localStorage.getItem('hypercord.layout-sizes.v1')")==stored
        begin(-25)
        grip.evaluate("el=>el.releasePointerCapture(Number(el.dataset.pointer))")
        page.mouse.move(10,10);page.mouse.up()
        page.wait_for_function("old=>Math.abs(document.querySelector('#call-presentation-participants').getBoundingClientRect().width-old)<2",arg=committed)
        assert page.evaluate("localStorage.getItem('hypercord.layout-sizes.v1')")==stored
        # Hide the participant column during a gesture. No transient size
        # may be written when the control disappears.
        page.locator("#call-share").click()
        begin(-25)
        page.locator("#call-camera").evaluate("el=>el.click()")
        page.wait_for_function("getComputedStyle(document.querySelector('.grip-presentation')).display==='none'")
        page.mouse.up()
        assert page.evaluate("localStorage.getItem('hypercord.layout-sizes.v1')")==stored
        page.locator("#call-camera").click();page.locator("#call-share").click()
        page.wait_for_function("old=>Math.abs(document.querySelector('#call-presentation-participants').getBoundingClientRect().width-old)<2",arg=committed)
        page.set_viewport_size({"width":390,"height":844})
        page.wait_for_function("()=>{const p=document.querySelector('#call-presentation-participants'),m=document.querySelector('#call-media');return p.getBoundingClientRect().width>0&&p.getBoundingClientRect().width<=m.clientWidth*.45+2}")
        assert page.evaluate("localStorage.getItem('hypercord.layout-sizes.v1')")==stored
        page.set_viewport_size({"width":1366,"height":900})
        page.wait_for_function("old=>Math.abs(document.querySelector('#call-presentation-participants').getBoundingClientRect().width-old)<2",arg=committed)
        page.reload()
        page.wait_for_function("typeof window.runRC9PresentationE2E==='function'")
        assert page.evaluate("localStorage.getItem('hypercord.layout-sizes.v1')")==stored
        page.evaluate("window.runRC9PresentationE2E(true,true)")
        page.wait_for_function("old=>Math.abs(document.querySelector('#call-presentation-participants').getBoundingClientRect().width-old)<2",arg=committed)
        assert page.evaluate("localStorage.getItem('hypercord.layout-sizes.v1')")==stored
        # Grip must span the available call region instead of the prior short center handle.
        call_grip=page.locator(".grip-call")
        cg=call_grip.bounding_box()
        stage=page.locator(".stage").bounding_box()
        assert cg["width"]>stage["width"]*.55
        grip.focus();grip.press("Home")
        page.wait_for_function("old=>Math.abs(document.querySelector('#call-presentation-participants').getBoundingClientRect().width-old)<2",arg=old)
        print("Trusted participant-column resize, cancel/reset and full-width dock splitter: PASS",flush=True)
        page.close();browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
