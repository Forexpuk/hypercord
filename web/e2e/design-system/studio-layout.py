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
                assert len(result)==2,result
                assert not page.evaluate("window.__clientFlowsErrors"),page.evaluate("window.__clientFlowsErrors")
                print(f"Chromium {w}x{h} saved_height={saved_height}: {result}",flush=True)
                page.close()
        browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
