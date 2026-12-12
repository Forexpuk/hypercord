"""Actual workspace composer geometry in modern and legacy sizing modes."""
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
        for w,h in ((1366,900),(1024,768),(390,844),(1024,520)):
            for fallback,no_dvh in ((False,False),(True,False),(True,True)):
                page=browser.new_page(viewport={"width":w,"height":h})
                page.goto(url)
                page.wait_for_function("typeof window.runRC9ComposerLayoutE2E==='function'")
                result=page.evaluate("([fallback,noDvh,constrained])=>window.runRC9ComposerLayoutE2E(fallback,noDvh,constrained)",[fallback,no_dvh,h==520])
                assert len(result)==3,result
                assert not page.evaluate("window.__clientFlowsErrors"),page.evaluate("window.__clientFlowsErrors")
                print(f"Chromium {w}x{h} fallback={fallback} no_dvh={no_dvh}: {result}",flush=True)
                page.close()
        page=browser.new_page(viewport={"width":1366,"height":900})
        page.goto(url);page.wait_for_function("typeof window.mountRC9IslandDragFixture==='function'")
        page.evaluate("window.mountRC9IslandDragFixture()")
        grip=page.locator(".grip-nav");grip.wait_for(state="visible")
        page.mouse.move(10,10)
        assert float(grip.evaluate("el=>getComputedStyle(el,'::after').opacity"))==0
        grip.hover()
        assert grip.evaluate("el=>getComputedStyle(el,'::after').animationDelay")=="1s"
        assert float(grip.evaluate("el=>getComputedStyle(el,'::after').opacity"))==0
        page.wait_for_function("parseFloat(getComputedStyle(document.querySelector('.grip-nav'),'::after').opacity)>.9")
        page.mouse.move(10,10)
        assert float(grip.evaluate("el=>getComputedStyle(el,'::after').opacity"))==0
        grip.focus();grip.press("ArrowRight")
        assert float(grip.evaluate("el=>getComputedStyle(el,'::after').opacity"))>.9
        print("Global grip hidden at rest, delayed hover and immediate keyboard focus: PASS",flush=True)
        page.close();browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
