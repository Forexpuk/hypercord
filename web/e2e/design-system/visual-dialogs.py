"""Render approved RC9 and product search/files; verify shared chrome and real actions."""
import argparse

if not __debug__:
    raise SystemExit("Parity verification requires Python assertions; disable optimization.")
import hashlib
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("reference",type=Path)
parser.add_argument("output",type=Path)
args=parser.parse_args()
reference=args.reference.resolve()
assert hashlib.sha256(reference.read_bytes()).hexdigest()=="723590c597870115e4d8abb2ab3c5462d3ff9f7d70dc416bd0aa42fd3b7effb5"
output=args.output.resolve()
output.mkdir(parents=True,exist_ok=True)
dist=Path(__file__).resolve().parents[2]/".e2e-client-flows"
assert (dist/"signed-widget-test-theme.css").is_file()

class Handler(SimpleHTTPRequestHandler):
    def log_message(self,*_args):
        pass

server=ThreadingHTTPServer(("127.0.0.1",0),partial(Handler,directory=str(dist)))
thread=Thread(target=server.serve_forever,daemon=True)
thread.start()
url=f"http://127.0.0.1:{server.server_port}/"
measure="""(id)=>{
  const d=document.querySelector(id);
  const box=s=>{
    const e=s===null?d:d.querySelector(s),b=e.getBoundingClientRect(),c=getComputedStyle(e);
    return {x:b.x,y:b.y,w:b.width,h:b.height,font:c.fontSize,bg:c.backgroundColor,
      blur:c.backdropFilter,radius:c.borderRadius,clientH:e.clientHeight,scrollH:e.scrollHeight};
  };
  return Object.fromEntries([null,'.modal-head','.modal-head h3','.modal-head .x','.pattern',
    '.modal-foot',...(id==='#message-search-dialog'?['.filter-row','#message-search-results','#message-search-results button']:['.attachment-search','#file-sort','#file-list'])].map(s=>[s??'dialog',box(s)]));
}"""
metrics={}
try:
    with sync_playwright() as p:
        browser=p.chromium.launch()
        for w,h in ((1366,900),(1024,768),(390,844),(390,440),(320,568)):
            pair={}
            for kind in ("reference","product"):
                page=browser.new_page(viewport={"width":w,"height":h},device_scale_factor=1,reduced_motion="reduce")
                page.set_default_timeout(7000)
                if kind=="reference":
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith("file:") else r.abort())
                    page.goto(reference.as_uri())
                    page.wait_for_function("!document.querySelector('.shell').inert")
                    page.locator("#chat-search").click()
                else:
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
                    page.goto(url)
                    page.wait_for_function("typeof window.mountRC9VisualDialogs==='function'")
                    page.evaluate("async()=>{window.rc9Dialogs=await window.mountRC9VisualDialogs()}")
                    page.locator("#visual-search-trigger").click()
                search=page.locator("#message-search-dialog")
                page.wait_for_function("document.querySelector('#message-search-dialog').open")
                inp=search.locator("#message-search-input")
                inp.fill("провер")
                results=search.locator("#message-search-results")
                results.locator("button").first.wait_for()
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                pair[kind+"-search"]=page.evaluate(measure,"#message-search-dialog")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-search.png"),animations="disabled")
                if kind=="product":
                    assert results.locator("button").count()==40
                    assert results.locator("button.message-ref-open").count()==40
                    assert results.locator("button mark").count()==40
                    assert results.locator("button mark").first.text_content().lower()=="провер"
                    assert search.locator("#search-go").is_enabled()
                    before=page.evaluate(measure,"#message-search-dialog")
                    assert results.evaluate("el=>el.scrollHeight>el.clientHeight&&el.clientHeight>40"),before
                    results.evaluate("el=>el.scrollTo({top:el.scrollHeight,behavior:'instant'})")
                    page.wait_for_function("document.querySelector('#message-search-results').scrollTop>0")
                    after=page.evaluate(measure,"#message-search-dialog")
                    assert before[".modal-head"]["y"]==after[".modal-head"]["y"] and before[".modal-foot"]["y"]==after[".modal-foot"]["y"]
                    assert search.locator(".modal-body").evaluate("el=>el.scrollTop===0")
                    search.locator(".filter-pill").nth(2).click()
                    assert results.locator("button").count()==14
                    inp.fill("not a match")
                    assert search.locator("#search-go").is_disabled()
                    inp.fill("провер")
                    inp.press("Enter")
                    page.wait_for_function("!document.querySelector('#message-search-dialog').open")
                    assert page.evaluate("window.rc9Dialogs.actions") == ["jump:visual-search-39"]
                    page.wait_for_function("document.activeElement.id==='visual-search-trigger'")
                    page.locator("#visual-files-trigger").click()
                else:
                    search.locator(".modal-head .x").click()
                    page.evaluate("openFiles()")
                    page.wait_for_function("document.querySelector('#files-dialog #file-list .attachment-entry') !== null")
                files=page.locator("#files-dialog")
                page.wait_for_function("document.querySelector('#files-dialog').open")
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                pair[kind+"-files"]=page.evaluate(measure,"#files-dialog")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-files.png"),animations="disabled")
                if kind=="product":
                    sort=files.locator("#file-sort")
                    assert sort.evaluate("el=>el.closest('.attachment-search')!==null")
                    sort.scroll_into_view_if_needed()
                    assert sort.evaluate("el=>{const r=el.getBoundingClientRect();return el===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)}")
                    sort.focus()
                    assert sort.evaluate("el=>el===document.activeElement")
                    rows=files.locator('[data-testid="files-list-item"]')
                    assert rows.count()==14
                    sort.select_option("size")
                    assert files.locator(".attachment-group").evaluate_all("els=>els.map(e=>e.dataset.type)")==["document","archive"]
                    assert files.locator('.attachment-group[data-type="archive"] [data-testid="files-list-item"]').first.text_content().find("39.zip")>=0
                    assert files.locator('.attachment-group[data-type="document"] [data-testid="files-list-item"]').first.text_content().find("36.txt")>=0
                    files.locator('[data-kind="document"]').click()
                    assert rows.count()==7
                    sort.select_option("name")
                    assert "00.txt" in rows.first.text_content()
                    rows.first.click()
                    page.wait_for_function("document.querySelector('#file-detail .file-preview-text')?.textContent==='Preview for Проверка 00.txt'")
                    files.locator("#file-download").click()
                    assert page.evaluate("window.rc9Dialogs.actions") == ["jump:visual-search-39","download:visual-search-0"]
                    files.locator("#file-channel-filter").select_option("other")
                    assert rows.count()==0 and files.locator("#file-download").is_disabled()
                    files.locator(".modal-head .x").click()
                    page.wait_for_function("!document.querySelector('#files-dialog').open")
                    page.wait_for_function("document.activeElement.id==='visual-files-trigger'")
                page.close()
            for dialog in ("search","files"):
                a,b=pair["reference-"+dialog],pair["product-"+dialog]
                assert a["dialog"]["bg"]==b["dialog"]["bg"],(w,h,dialog,a["dialog"],b["dialog"])
                assert a["dialog"]["blur"]==b["dialog"]["blur"],(w,h,dialog,a["dialog"],b["dialog"])
                assert a["dialog"]["radius"]==b["dialog"]["radius"]
                assert abs(a["dialog"]["w"]-b["dialog"]["w"])<=1,(w,h,dialog,a["dialog"],b["dialog"])
                for selector in (".modal-head h3",".modal-head .x"):
                    assert a[selector]["font"]==b[selector]["font"],(w,h,dialog,selector,a[selector],b[selector])
                for axis in ("w","h"):
                    assert abs(a[".modal-head .x"][axis]-b[".modal-head .x"][axis])<=1
                assert abs(a[".pattern"]["h"]-b[".pattern"]["h"])<=2,(w,h,dialog,a[".pattern"],b[".pattern"])
            assert abs(pair["reference-files"]["#file-sort"]["h"]-pair["product-files"]["#file-sort"]["h"])<=1
            metrics[f"{w}x{h}"]=pair
            print(f"{w}x{h}: search/files material, controls and navigation PASS",flush=True)
        browser.close()
finally:
    server.shutdown()
    server.server_close()
    thread.join()
    (output/"geometry.json").write_text(json.dumps(metrics,ensure_ascii=False,indent=2))
