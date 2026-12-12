"""Approved RC9 image viewer comparison and selected attachment lifecycle."""
import argparse
if not __debug__:
    raise SystemExit("Parity verification requires Python assertions; disable optimization.")
import hashlib
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from threading import Event,Thread
from playwright.sync_api import sync_playwright

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("reference",type=Path)
parser.add_argument("output",type=Path)
args=parser.parse_args()
reference=args.reference.resolve()
assert hashlib.sha256(reference.read_bytes()).hexdigest()=="723590c597870115e4d8abb2ab3c5462d3ff9f7d70dc416bd0aa42fd3b7effb5"
output=args.output.resolve();output.mkdir(parents=True,exist_ok=True)
dist=Path(__file__).resolve().parents[2]/".e2e-client-flows"
assert (dist/"signed-widget-test-theme.css").is_file()
release=Event()
request_seen=Event()
class Handler(SimpleHTTPRequestHandler):
    def log_message(self,*_args):pass
    def do_GET(self):
        if self.path!="/api/files/10000000-0000-4000-8000-000000000001":
            return super().do_GET()
        request_seen.set()
        self.send_response(200)
        self.send_header("Content-Type","application/octet-stream")
        self.send_header("Content-Length","1064")
        self.end_headers()
        self.wfile.write(bytes(8))
        self.wfile.flush()
        release.wait(15)
server=ThreadingHTTPServer(("127.0.0.1",0),partial(Handler,directory=str(dist)))
thread=Thread(target=server.serve_forever,daemon=True);thread.start()
url=f"http://127.0.0.1:{server.server_port}/"
measure="""()=>{const d=document.querySelector('#media-viewer');const q=s=>{
 const e=s===null?d:d.querySelector(s),r=e.getBoundingClientRect(),c=getComputedStyle(e);
 return {x:r.x,y:r.y,w:r.width,h:r.height,bg:c.backgroundColor,font:c.fontSize,radius:c.borderRadius,
 blur:c.backdropFilter,clientH:e.clientHeight,scrollH:e.scrollHeight}};
 return Object.fromEntries([null,'.modal-head','.modal-head h3','.modal-head .x','.studio-media','#media-full','.modal-foot','#studio-media-caption'].map(s=>[s??'dialog',q(s)]))}"""
metrics={}
try:
    with sync_playwright() as p:
        browser=p.chromium.launch()
        page=browser.new_page(viewport={"width":1366,"height":900},reduced_motion="reduce")
        page.goto(url);page.wait_for_function("typeof window.runRC9AttachmentViewerE2E==='function'")
        result=page.evaluate("window.runRC9AttachmentViewerE2E()")
        assert len(result)==2,result
        print("Chromium attachment selection, abort, real PNG, URL retirement and deletion:",result,flush=True)
        page.close()
        page=browser.new_page(viewport={"width":1366,"height":900})
        page.goto(url);page.wait_for_function("typeof window.runRC9AttachmentTransportAbortE2E==='function'")
        result=page.evaluate("window.runRC9AttachmentTransportAbortE2E()")
        assert result=={"headersSeen":True,"signalMatches":True,"rejection":"AbortError"},result
        assert request_seen.is_set() and not release.is_set()
        print("Chromium real chat file HTTP body aborted before server release:",result,flush=True)
        page.close()
        for w,h in ((1366,900),(1024,768),(390,844),(390,440),(320,568)):
            pair={}
            for kind in ("reference","product"):
                page=browser.new_page(viewport={"width":w,"height":h},device_scale_factor=1,reduced_motion="reduce")
                page.set_default_timeout(7000)
                if kind=="reference":
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith("file:") else r.abort())
                    page.goto(reference.as_uri())
                    page.wait_for_function("!document.querySelector('.shell').inert")
                    page.evaluate("()=>{const f=files.find(f=>f.type==='image');openChatImage(f.url,f.name)}")
                else:
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
                    page.goto(url);page.wait_for_function("typeof window.mountRC9AttachmentViewer==='function'")
                    page.evaluate("async()=>{window.attachmentFixture=await window.mountRC9AttachmentViewer('ru')}")
                    page.locator("#attachment-viewer-trigger").click()
                    page.wait_for_function("window.attachmentFixture.requests().length===1")
                    page.evaluate("window.attachmentFixture.resolve(0)")
                    preview=page.locator(".file-preview-open")
                    page.wait_for_function("document.querySelector('.file-preview-img')?.naturalWidth===640")
                    query=page.locator("#file-search")
                    query.fill("a.png")
                    assert page.locator('#file-list [data-testid="files-list-item"]').count()==1
                    preview.focus()
                    preview.press("Enter")
                viewer=page.locator("#media-viewer")
                page.wait_for_function("document.querySelector('#media-viewer').open && document.querySelector('#media-full')?.naturalWidth>0")
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                pair[kind]=page.evaluate(measure)
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-viewer.png"),animations="disabled")
                if kind=="product":
                    assert page.locator("#files-dialog").evaluate("el=>el.open&&getComputedStyle(el).visibility==='hidden'")
                    assert viewer.locator(".modal-head .x").evaluate("el=>document.activeElement===el")
                    assert viewer.locator("a[download]").get_attribute("download")=="a.png"
                    assert viewer.locator("a[download]").get_attribute("href")==viewer.locator("#media-full").get_attribute("src")
                    assert viewer.locator("#media-full").evaluate("el=>{const r=el.getBoundingClientRect(),c=el.closest('.studio-media').getBoundingClientRect();return r.width<=c.width+1&&r.height>0&&r.top>=c.top-1&&r.bottom<=c.bottom+1}"),pair[kind]
                    for selector in (".modal-head .x",".modal-foot button.secondary","a[download]"):
                        assert viewer.locator(selector).evaluate("el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}"),(w,h,selector)
                    viewer.locator(".modal-foot button.secondary").click()
                    page.wait_for_function("!document.querySelector('#media-viewer').open && document.querySelector('#files-dialog').open && document.activeElement===document.querySelector('.file-preview-open')")
                    assert page.locator("#files-dialog").evaluate("el=>getComputedStyle(el).visibility==='visible'")
                    assert query.input_value()=="a.png"
                    assert page.evaluate("window.attachmentFixture.requests().length")==1
                    assert preview.locator("img").evaluate("el=>el.naturalWidth===640")
                page.close()
            a,b=pair["reference"],pair["product"]
            for field in ("bg","radius","blur"):
                assert a["dialog"][field]==b["dialog"][field],(w,h,field,a["dialog"],b["dialog"])
            assert abs(a["dialog"]["w"]-b["dialog"]["w"])<=1,(w,h,a["dialog"],b["dialog"])
            assert a[".modal-head h3"]["font"]==b[".modal-head h3"]["font"]
            for axis in ("w","h"):
                assert abs(a[".modal-head .x"][axis]-b[".modal-head .x"][axis])<=1
            metrics[f"{w}x{h}"]=pair
            print(f"{w}x{h}: viewer material, geometry, keyboard, exact download and manager return PASS",flush=True)
        browser.close()
finally:
    release.set();server.shutdown();server.server_close();thread.join()
    (output/"geometry.json").write_text(json.dumps(metrics,ensure_ascii=False,indent=2))
