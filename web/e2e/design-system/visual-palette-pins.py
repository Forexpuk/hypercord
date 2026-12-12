"""Approved RC9 palette and pinned-message window comparison with browser actions."""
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

class Handler(SimpleHTTPRequestHandler):
    def log_message(self,*_args): pass

server=ThreadingHTTPServer(("127.0.0.1",0),partial(Handler,directory=str(dist)))
thread=Thread(target=server.serve_forever,daemon=True)
thread.start()
url=f"http://127.0.0.1:{server.server_port}/"
measure="""id=>{
 const d=document.querySelector(id);
 const box=s=>{
   const e=s===null?d:d.querySelector(s),r=e.getBoundingClientRect(),c=getComputedStyle(e);
   return {x:r.x,y:r.y,w:r.width,h:r.height,bg:c.backgroundColor,radius:c.borderRadius,
    blur:c.backdropFilter,font:c.fontSize,scrollH:e.scrollHeight,clientH:e.clientHeight};
 };
 const selectors=id==='#palette-dialog'
   ? ['.palette-search','.palette-search input','.palette-search .x','.palette-rows','.palette-row','.palette-row .item-icon','.modal-foot']
   : ['.modal-head','.modal-head .x','#ctx-sheet-body','.message-ref-open','.modal-foot'];
 return Object.fromEntries([null,...selectors].map(s=>[s??'dialog',box(s)]));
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
                    page.evaluate("openPalette()")
                else:
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
                    page.goto(url)
                    page.wait_for_function("typeof window.mountRC9VisualWorkspace==='function'")
                    page.evaluate("async()=>{window.rc9VisualControls=await window.mountRC9VisualWorkspace(true)}")
                    page.wait_for_function("!!document.querySelector('#rc9-visual-workspace .entry')")
                    page.keyboard.press("Control+k")
                palette=page.locator("#palette-dialog")
                inp=palette.locator("#palette-query")
                rows=palette.locator('[role=option]')
                page.wait_for_function("document.querySelector('#palette-dialog').open && document.activeElement.id==='palette-query'")
                assert rows.count()>5
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                pair[kind+"-palette"]=page.evaluate(measure,"#palette-dialog")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-palette.png"),animations="disabled")
                if kind=="product":
                    count=rows.count()
                    before=page.evaluate(measure,"#palette-dialog")
                    for i in range(1,count+1):
                        inp.press("ArrowDown")
                        selected=rows.nth(i%count)
                        assert selected.get_attribute("aria-selected")=="true",(w,h,i)
                        selected_id=selected.get_attribute("id")
                        assert selected_id and inp.get_attribute("aria-activedescendant")==selected_id
                        assert selected.evaluate("""el=>{const r=el.getBoundingClientRect(),c=el.closest('.palette-rows').getBoundingClientRect();return r.top>=c.top-1&&r.bottom<=c.bottom+1}"""),(w,h,i,selected.text_content())
                    assert inp.evaluate("el=>el===document.activeElement")
                    after=page.evaluate(measure,"#palette-dialog")
                    assert before[".palette-search"]["y"]==after[".palette-search"]["y"]
                    assert before[".modal-foot"]["y"]==after[".modal-foot"]["y"]
                    inp.fill("channel общий")
                    assert rows.count()==1
                    inp.press("Enter")
                    page.wait_for_function("!document.querySelector('#palette-dialog').open")
                    assert page.evaluate("window.rc9VisualControls.actions")==["select:general"]
                    if w<=440:
                        page.locator("#more-tools summary").click()
                    page.locator("#ctx-pins-button").click()
                else:
                    palette.locator(".palette-search .x").click()
                    page.evaluate("""()=>{const refs=messageReferences(channel,conversations.get(channel)??[]);
                      refs.slice(0,14).forEach(item=>ctxPinned.add(item.record));ctxShowPins()}""")
                pins=page.locator("#ctx-sheet")
                page.wait_for_function("document.querySelector('#ctx-sheet').open")
                pin_rows=pins.locator(".message-ref-open")
                assert pin_rows.count()==14
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                pair[kind+"-pins"]=page.evaluate(measure,"#ctx-sheet")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-pins.png"),animations="disabled")
                if kind=="product":
                    body=pins.locator("#ctx-sheet-body")
                    before=page.evaluate(measure,"#ctx-sheet")
                    assert body.evaluate("el=>el.scrollHeight>el.clientHeight&&el.clientHeight>30")
                    body.evaluate("el=>el.scrollTo({top:el.scrollHeight,behavior:'instant'})")
                    page.wait_for_function("document.querySelector('#ctx-sheet-body').scrollTop>0")
                    after=page.evaluate(measure,"#ctx-sheet")
                    assert before[".modal-head"]["y"]==after[".modal-head"]["y"]
                    assert before[".modal-foot"]["y"]==after[".modal-foot"]["y"]
                    first_actions=pins.locator(".pin-actions").first
                    first_actions.locator("summary").click()
                    first_actions.locator("button").click()
                    assert page.evaluate("window.rc9VisualControls.actions")==["select:general","pin:visual-message-0:false"]
                    assert pin_rows.count()==14, "Pin was removed before server state changed"
                    assert pins.locator(".modal-head .x").evaluate("el=>el===document.activeElement")
                    page.evaluate("window.rc9VisualControls.acknowledgePin('visual-message-0',false)")
                    page.wait_for_function("document.querySelectorAll('#ctx-sheet .message-ref-open').length===13")
                    assert pins.evaluate("el=>el.open")
                    assert pins.locator(".modal-head .x").evaluate("el=>el===document.activeElement")
                    pin_rows.last.click()
                    page.wait_for_function("!document.querySelector('#ctx-sheet').open")
                    page.wait_for_function("document.querySelector('[data-message-id=visual-message-39]').classList.contains('match')")
                page.close()
            for name in ("palette","pins"):
                a,b=pair["reference-"+name],pair["product-"+name]
                assert a["dialog"]["bg"]==b["dialog"]["bg"],(w,h,name,a["dialog"],b["dialog"])
                assert a["dialog"]["blur"]==b["dialog"]["blur"]
                assert a["dialog"]["radius"]==b["dialog"]["radius"],(w,h,name,a["dialog"],b["dialog"])
                assert abs(a["dialog"]["w"]-b["dialog"]["w"])<=1,(w,h,name,a["dialog"],b["dialog"])
                close=".palette-search .x" if name=="palette" else ".modal-head .x"
                for axis in ("w","h"):
                    assert abs(a[close][axis]-b[close][axis])<=1,(name,a[close],b[close])
            assert pair["reference-palette"][".palette-search input"]["font"]==pair["product-palette"][".palette-search input"]["font"]
            metrics[f"{w}x{h}"]=pair
            print(f"{w}x{h}: palette visual order, active descendant, scroll, pins and material PASS",flush=True)
        browser.close()
finally:
    server.shutdown()
    server.server_close()
    thread.join()
    (output/"geometry.json").write_text(json.dumps(metrics,ensure_ascii=False,indent=2))
