"""Approved RC9 gallery comparison and bounded visible thumbnail requests."""
import argparse
if not __debug__:
    raise SystemExit("Parity verification requires Python assertions; disable optimization.")
import hashlib
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from threading import Thread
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
class Handler(SimpleHTTPRequestHandler):
    def log_message(self,*_args):pass
server=ThreadingHTTPServer(("127.0.0.1",0),partial(Handler,directory=str(dist)))
thread=Thread(target=server.serve_forever,daemon=True);thread.start()
url=f"http://127.0.0.1:{server.server_port}/"
metrics={}
def open_gallery(page,auto=False,selected=None):
    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
    page.goto(url)
    page.wait_for_function("typeof window.mountRC9AttachmentGallery==='function'")
    page.evaluate("async ([auto,selected])=>{window.gallery=await window.mountRC9AttachmentGallery(auto,'ru',selected)}",[auto,selected])
    page.locator("#gallery-trigger").click()
    page.wait_for_function("document.querySelector('#files-dialog').open")
def settle(page):
    # Wait until actual raster decode/creation and any subsequent queued
    # visible request settles, not just resolution of the fetch callback.
    page.wait_for_function("""async()=>{let stable=0,previous=-1;for(let i=0;i<60;i++){
        window.gallery.resolveAll();await new Promise(r=>requestAnimationFrame(r));
        const count=window.gallery.requests().length;
        if(count===previous && window.gallery.active()===0)stable++;else stable=0;
        previous=count;if(stable>=8)return true;}return false}""")
def urls(page):
    return page.locator("#file-list .attachment-thumb img").evaluate_all("els=>els.map(e=>({id:e.closest('[data-file-id]').dataset.fileId,url:e.src,width:e.naturalWidth,height:e.naturalHeight}))")
def retired(page,values):
    return page.evaluate("async values=>(await Promise.all(values.map(async url=>{try{await fetch(url);return false}catch{return true}}))).every(Boolean)",values)
try:
    with sync_playwright() as p:
        browser=p.chromium.launch()
        page=browser.new_page(viewport={"width":1366,"height":900},reduced_motion="reduce")
        page.set_default_timeout(7000)
        open_gallery(page)
        requests=lambda:page.evaluate("window.gallery.requests()")
        page.wait_for_function("window.gallery.requests().length>=2")
        assert [x["id"] for x in requests()]==["image-0","image-4"],requests()
        assert all(x["max"]==2*1024*1024 and x["aborted"] is False for x in requests())
        assert page.evaluate("window.gallery.selectedRequests")==["document"]
        assert page.locator(".attachment-group").evaluate_all("els=>els.map(e=>e.dataset.type)")==["image","document","archive"]
        # Change the filter while both transport promises ignore abort.
        page.locator('[data-kind="archive"]').click()
        page.wait_for_function("window.gallery.requests().every(x=>x.aborted)")
        page.locator('[data-kind="all"]').click()
        page.wait_for_function("document.querySelectorAll('.attachment-image').length===36")
        page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
        assert len(requests())==2 and page.evaluate("window.gallery.active()")==2
        page.evaluate("window.gallery.resolve(0)")
        page.wait_for_function("window.gallery.requests().length===3")
        assert not page.locator('[data-file-id="image-0"] .attachment-thumb img').count()
        page.evaluate("window.gallery.resolve(2,true)")
        page.evaluate("window.gallery.resolve(1)")
        settle(page)
        assert not page.locator('[data-file-id="image-0"] .attachment-thumb img').count(),"Oversized background preview was rendered"
        page.wait_for_function("document.querySelectorAll('#file-list .attachment-thumb img').length>=2 && [...document.querySelectorAll('#file-list .attachment-thumb img')].every(e=>e.naturalWidth===256)")
        first=urls(page)
        assert 2<=len(first)<=6 and all(x["width"]==256 and x["height"]==116 for x in first),first
        assert page.evaluate("window.gallery.peak()")==2
        assert not {x["id"] for x in requests()} & {"image-1","image-2","image-3","document","archive"}
        before=requests()
        page.evaluate("window.gallery.refreshMembers()")
        page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
        assert requests()==before and urls(page)==first,"Incidental member refresh refetched unchanged thumbnails"
        # Scroll real list; its clipped-out raster URLs must be retired.
        listbox=page.locator("#file-list")
        listbox.evaluate("el=>el.scrollTop=el.scrollHeight-el.clientHeight-100")
        page.wait_for_function("window.gallery.requests().some(x=>Number(x.id.split('-')[1])>=28)")
        page.wait_for_function("!document.querySelector('[data-file-id=image-0] .attachment-thumb img')")
        assert retired(page,[x["url"] for x in first]),first
        settle(page)
        page.wait_for_function("document.querySelectorAll('#file-list .attachment-thumb img').length>=1 && [...document.querySelectorAll('#file-list .attachment-thumb img')].every(e=>e.naturalWidth===256)")
        late=urls(page)
        assert 1<=len(late)<=6 and all(int(x["id"].split("-")[1])>=28 for x in late),late
        # A visible deleted blob immediately loses its thumbnail and download.
        deleted=late[0]
        page.evaluate("id=>window.gallery.markDeleted(['image-3',id])",deleted["id"])
        page.wait_for_function("id=>!document.querySelector('[data-file-id='+id+'] .attachment-thumb img')",arg=deleted["id"])
        assert retired(page,[deleted["url"]])
        assert page.locator(f'[data-file-id="{deleted["id"]}"] .attachment-download').is_disabled()
        # Real wall-clock expiry removes a visible row without input.
        assert len(late)>=2,late
        candidate=late[1]
        page.evaluate("id=>window.gallery.expire(id)",candidate["id"])
        settle(page)
        page.wait_for_function("old=>{const e=document.querySelector('[data-file-id='+old.id+'] .attachment-thumb img');return e?.naturalWidth===256&&e.src!==old.url}",arg=candidate)
        expiring=page.locator('[data-file-id="'+candidate["id"]+'"] .attachment-thumb img').get_attribute("src")
        assert not retired(page,[expiring])
        page.wait_for_function("id=>!document.querySelector('[data-file-id='+id+']')",arg=candidate["id"])
        assert retired(page,[candidate["url"],expiring])
        # Return to the top, then verify exact row-local operations.
        listbox.evaluate("el=>el.scrollTop=0")
        settle(page)
        page.locator('[data-file-id="image-0"] .attachment-download').click()
        assert page.evaluate("window.gallery.actions")==["download:image-0"]
        # Change account/source while the gallery has retained URLs.
        prior=urls(page)
        page.evaluate("window.gallery.switchScope()")
        page.wait_for_function("document.querySelectorAll('.attachment-image').length===0")
        assert retired(page,[x["url"] for x in prior])
        page.locator('[data-file-id="document"] .attachment-jump').click()
        page.wait_for_function("!document.querySelector('#files-dialog').open")
        assert page.evaluate("window.gallery.actions")==["download:image-0","jump:document"]
        assert page.evaluate("window.gallery.peak()")==2
        print("Chromium real gallery: bounded pending requests, scroll, filter, deletion, expiry, scope and exact actions PASS",flush=True)
        page.close()
        # More than six eligible thumbnails are visible in a resized
        # dialog. Verify the cap is binding rather than merely coincidental.
        page=browser.new_page(viewport={"width":1920,"height":1080},reduced_motion="reduce")
        page.add_init_script("localStorage.setItem('hypercord.layout-sizes.v1',JSON.stringify({'files-dialog.width':1100,'files-dialog.height':840,files:65}))")
        open_gallery(page,True)
        page.wait_for_function("document.querySelectorAll('#file-list .attachment-thumb img').length===6")
        assert page.evaluate("""()=>{const l=document.querySelector('#file-list').getBoundingClientRect(),body=document.querySelector('#files-dialog .modal-body').getBoundingClientRect();return [...document.querySelectorAll('#file-list .attachment-thumb')].filter(e=>{const r=e.getBoundingClientRect();return r.top<Math.min(l.bottom,body.bottom)&&r.bottom>Math.max(l.top,body.top)&&!['image-1','image-2','image-3'].includes(e.dataset.attachmentThumbnail)}).length>6}"""),"Fixture does not exercise six-thumbnail cap"
        assert len(page.evaluate("window.gallery.requests()"))==6
        assert page.evaluate("window.gallery.peak()")<=2
        live=urls(page)
        page.locator("#files-dialog .modal-head .x").click()
        page.wait_for_function("!document.querySelector('#files-dialog').open")
        assert retired(page,[x["url"] for x in live])
        page.close()
        # Compatibility path: no IntersectionObserver means no eager
        # network fallback, while explicit selected preview still works.
        page=browser.new_page(viewport={"width":1366,"height":900})
        page.add_init_script("window.IntersectionObserver=undefined")
        open_gallery(page,True)
        page.wait_for_function("document.querySelector('#file-detail .file-preview-text')?.textContent==='Document fixture'")
        assert page.evaluate("window.gallery.requests()")==[]
        page.close()
        print("Chromium six-visible cap, close retirement and no-observer fallback PASS",flush=True)
        for w,h in ((1366,900),(1024,768),(390,844),(390,440),(320,568)):
            pair={}
            for kind in ("reference","product"):
                page=browser.new_page(viewport={"width":w,"height":h},device_scale_factor=1,reduced_motion="reduce")
                page.set_default_timeout(7000)
                if kind=="reference":
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith("file:") else r.abort())
                    page.goto(reference.as_uri())
                    page.wait_for_function("!document.querySelector('.shell').inert")
                    page.evaluate("openFiles()")
                else:
                    open_gallery(page,True,selected=None)
                    page.wait_for_function("document.querySelector('#file-list .attachment-thumb img')?.naturalWidth===256")
                    if w <= 520:
                        assert not page.locator("#file-detail").is_visible(), (w,h,"default mobile preview should be collapsed")
                        assert page.evaluate("window.gallery.selectedRequests") == [], (w,h,"default mobile preview must not decrypt")
                        assert page.evaluate("document.activeElement?.id !== 'file-search'"), (w,h,"mobile browse mode must not pop the keyboard")
                pair[kind]=page.evaluate("""()=>{const q=s=>{const e=document.querySelector('#files-dialog '+s),r=e.getBoundingClientRect(),c=getComputedStyle(e);return {w:r.width,h:r.height,font:c.fontSize,radius:c.borderRadius,ratio:c.aspectRatio}};return Object.fromEntries(['.attachment-group h4','.attachment-thumb','.attachment-name','.attachment-source'].map(s=>[s,q(s)]))}""")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-gallery.png"),animations="disabled")
                if kind=="product" and w <= 520:
                    page.locator('[data-file-id="document"] .attachment-open').click()
                    page.wait_for_function("document.querySelector('#file-detail .file-preview-text')?.textContent==='Document fixture'")
                    assert page.locator("#file-detail").is_visible()
                    assert page.evaluate("window.gallery.selectedRequests") == ["document"]
                    page.screenshot(path=str(output/f"product-{w}x{h}-gallery-selected.png"),animations="disabled")
                if kind=="product":
                    assert len(urls(page))<=6
                    assert page.evaluate("window.gallery.peak()")<=2
                    row=page.locator('[data-file-id="image-0"]')
                    for selector in (".attachment-open",".attachment-download",".attachment-jump"):
                        element=row.locator(selector);element.scroll_into_view_if_needed()
                        assert element.evaluate("el=>{const r=el.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return el.contains(hit)}"),(w,h,selector)
                    row.locator(".attachment-open").focus()
                    row.locator(".attachment-open").press("ArrowRight")
                    assert row.locator(".attachment-jump").evaluate("el=>el===document.activeElement")
                    row.locator(".attachment-jump").press("ArrowRight")
                    assert row.locator(".attachment-download").evaluate("el=>el===document.activeElement")
                    page.locator('[data-kind="archive"]').click()
                    assert page.locator(".attachment-group").evaluate_all("els=>els.map(e=>e.dataset.type)")==["archive"]
                    page.locator(".modal-head .x").filter(visible=True).click()
                    page.wait_for_function("!document.querySelector('#files-dialog').open")
                page.close()
            a,b=pair["reference"],pair["product"]
            for selector in (".attachment-group h4",".attachment-name",".attachment-source"):
                assert a[selector]["font"]==b[selector]["font"],(w,h,selector,a,b)
            for field in ("ratio","radius"):
                assert a[".attachment-thumb"][field]==b[".attachment-thumb"][field],(w,h,field,a,b)
            metrics[f"{w}x{h}"]=pair
            print(f"{w}x{h}: grouped gallery material, thumbnail aspect, actions and keyboard PASS",flush=True)
        # A file opened from a message carries an explicit selection and
        # must still show its preview immediately on narrow screens.
        page=browser.new_page(viewport={"width":390,"height":844})
        open_gallery(page,True,selected="document")
        page.wait_for_function("document.querySelector('#file-detail .file-preview-text')?.textContent==='Document fixture'")
        assert page.locator("#file-detail").is_visible()
        assert page.evaluate("window.gallery.selectedRequests")==["document"]
        page.close()
        browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
    (output/"geometry.json").write_text(json.dumps(metrics,ensure_ascii=False,indent=2))
