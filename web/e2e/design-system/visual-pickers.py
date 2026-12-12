"""Approved RC9 picker comparison: actual workspace, catalog and keyboard."""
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
measure="""id=>{const d=document.querySelector(id);const box=e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return {x:r.x,y:r.y,w:r.width,h:r.height,font:c.fontSize,bg:c.backgroundColor,radius:c.borderRadius,blur:c.backdropFilter,overflow:c.overflowY,scrollbar:c.scrollbarColor}};
return {dialog:box(d),heading:box(d.querySelector('.modal-head h3')),close:box(d.querySelector('.modal-head .x')),search:box(d.querySelector('.picker-search')),body:box(d.querySelector('.modal-body')),first:box(d.querySelector('.picker-grid button,.reaction-grid button,.gif-choice'))}}"""
metrics={}
try:
    with sync_playwright() as p:
        browser=p.chromium.launch()
        for w,h in ((1366,900),(1024,768),(390,844),(390,440),(320,568)):
            pair={}
            for kind in ("reference","product"):
                page=browser.new_page(viewport={"width":w,"height":h},device_scale_factor=1,reduced_motion="reduce")
                page.set_default_timeout(7000)
                chunks=[]
                page.on("request",lambda req:chunks.append(req.url) if "/assets/emoji-15.1-" in req.url else None)
                if kind=="reference":
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith("file:") else r.abort())
                    page.goto(reference.as_uri())
                    page.wait_for_function("!document.querySelector('.shell').inert")
                else:
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(url) or r.request.url.startswith("data:") else r.abort())
                    page.goto(url);page.wait_for_function("typeof window.mountRC9VisualPickers==='function'")
                    page.evaluate("async()=>{window.pickerFixture=await window.mountRC9VisualPickers('ru')}")
                    page.wait_for_function("!!document.querySelector('#draft')")
                    assert chunks==[],"Catalog was loaded before opening a picker"
                    page.locator("#draft").fill("A🙂B")
                    page.locator("#draft").evaluate("el=>el.setSelectionRange(1,3)")
                def geometry(id):
                    page.wait_for_function("id=>document.querySelector(id).open",arg=id)
                    page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                    box=page.locator(id).bounding_box()
                    assert box and box["x"]>=-1 and box["y"]>=-1 and box["x"]+box["width"]<=w+1 and box["y"]+box["height"]<=h+1,(w,h,id,box)
                    return page.evaluate(measure,id)
                page.locator("#emoji-button").click()
                emoji=page.locator("#emoji-dialog")
                page.wait_for_function("document.querySelector('#emoji-grid button')!==null")
                pair[kind+"-emoji"]=geometry("#emoji-dialog")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-emoji.png"),animations="disabled")
                if kind=="product":
                    assert len(chunks)==1
                    assert emoji.locator("#emoji-grid").get_attribute("data-total")=="3773"
                    assert emoji.locator("#emoji-grid button").count()<=100
                    assert not emoji.locator(".layout-grip").count()
                    assert emoji.locator(".modal-body").evaluate("el=>el.scrollHeight>19000 && getComputedStyle(el,'::-webkit-scrollbar').width==='5px' && getComputedStyle(el,'::-webkit-scrollbar-thumb').backgroundColor==='rgba(96, 96, 96, 0.733)'")
                    if w>600:
                        assert emoji.bounding_box()["y"]+emoji.bounding_box()["height"]<=page.locator("#composer").bounding_box()["y"]-6
                    else:
                        assert abs(emoji.bounding_box()["y"]+emoji.bounding_box()["height"]-h)<=1
                    query=emoji.locator("#emoji-query")
                    assert query.evaluate("el=>el===document.activeElement")
                    query.press("ArrowDown")
                    page.wait_for_function("document.activeElement?.dataset.emojiIndex==='0'")
                    page.keyboard.press("End")
                    page.wait_for_function("document.activeElement?.dataset.emojiIndex==='3772'")
                    assert emoji.locator("#emoji-grid button").count()<=100
                    assert page.evaluate("""()=>{const r=document.activeElement.getBoundingClientRect(),b=document.querySelector('#emoji-dialog .modal-body').getBoundingClientRect();return r.top>=b.top-1&&r.bottom<=b.bottom+1}""")
                    page.keyboard.press("Home")
                    page.wait_for_function("document.activeElement?.dataset.emojiIndex==='0'")
                    query.fill("flag wales")
                    assert emoji.locator("#emoji-grid").get_attribute("data-total")=="1"
                    query.press("ArrowDown")
                    page.keyboard.press("Enter")
                    page.wait_for_function("!document.querySelector('#emoji-dialog').open && document.activeElement.id==='draft' && document.activeElement.selectionStart===15")
                    assert page.locator("#draft").input_value()=="A🏴\U000e0067\U000e0062\U000e0077\U000e006c\U000e0073\U000e007fB"
                else:
                    emoji.locator(".modal-head .x").click()
                page.locator("#gif-button").click()
                gif=page.locator("#gif-dialog")
                page.wait_for_function("document.querySelector('#gif-grid .gif-choice')!==null")
                pair[kind+"-gif"]=geometry("#gif-dialog")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-gif.png"),animations="disabled")
                if kind=="product":
                    assert gif.locator("#gif-grid").evaluate("el=>getComputedStyle(el).overflowY==='visible'")
                    assert gif.locator("#gif-query").evaluate("el=>el===document.activeElement")
                    assert gif.locator(".gif-choice").count()==16
                    before=page.evaluate(measure,"#gif-dialog")
                    gif.locator(".modal-body").evaluate("el=>el.scrollTop=el.scrollHeight")
                    page.wait_for_function("document.querySelector('#gif-dialog .modal-body').scrollTop>0")
                    after=page.evaluate(measure,"#gif-dialog")
                    assert before["search"]["y"]==after["search"]["y"] and before["close"]["y"]==after["close"]["y"]
                    assert gif.locator("#gif-local-button").evaluate("el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}")
                    gif.locator("#gif-query").fill("fixture 15")
                    page.wait_for_function("document.querySelectorAll('#gif-grid .gif-choice').length===1")
                    gif.locator(".gif-choice").click()
                    page.wait_for_function("!document.querySelector('#gif-dialog').open")
                    assert page.evaluate("window.pickerFixture.sent")==["https://example.invalid/gif-15.gif"]
                else:
                    gif.locator(".modal-head .x").click()
                if kind=="reference":
                    # Use the reference's actual catalog renderer and modal opening.
                    page.evaluate("()=>{reactionQuery.value='';drawReactionPicker();openPicker(reactionDialog,null,reactionQuery)}")
                else:
                    page.locator('[data-message-id="picker-target"] .ctx-row-control').click()
                    page.locator(".ctx-more-reactions").click()
                reaction=page.locator("#reaction-emoji-dialog")
                page.wait_for_function("document.querySelector('#reaction-grid button')!==null")
                pair[kind+"-reaction"]=geometry("#reaction-emoji-dialog")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-reaction.png"),animations="disabled")
                if kind=="product":
                    assert len(chunks)==1 and reaction.locator("#reaction-grid").get_attribute("data-total")=="3678"
                    assert reaction.locator("#reaction-grid button").count()<=144
                    reaction.locator("#reaction-emoji-query").fill("КОТ")
                    page.wait_for_function("!!document.querySelector('#reaction-grid button[aria-label=\"cat face\"]')")
                    cat=reaction.locator('#reaction-grid button[aria-label="cat face"]')
                    assert cat.get_attribute("aria-pressed")=="true"
                    cat.click()
                    page.wait_for_function("!document.querySelector('#reaction-emoji-dialog').open && document.activeElement?.closest('[data-message-id=picker-target]')")
                    assert page.evaluate("window.pickerFixture.reactions")==[["picker-target","🐱"]]
                else:
                    reaction.locator(".modal-head .x").click()
                page.close()
            for dialog in ("emoji","gif","reaction"):
                a,b=pair["reference-"+dialog],pair["product-"+dialog]
                for field in ("bg","radius","blur"):
                    assert a["dialog"][field]==b["dialog"][field],(w,h,dialog,field,a["dialog"],b["dialog"])
                assert abs(a["dialog"]["w"]-b["dialog"]["w"])<=1,(w,h,dialog,a["dialog"],b["dialog"])
                assert a["heading"]["font"]==b["heading"]["font"],(w,h,dialog,a["heading"],b["heading"])
                for axis in ("w","h"):
                    assert abs(a["close"][axis]-b["close"][axis])<=1,(w,h,dialog,axis)
                assert abs(a["search"]["h"]-b["search"]["h"])<=1,(w,h,dialog,a["search"],b["search"])
                assert abs(a["first"]["w"]-b["first"]["w"])<=1,(w,h,dialog,a["first"],b["first"])
                if dialog!="gif":
                    assert abs(a["first"]["h"]-b["first"]["h"])<=1,(w,h,dialog,a["first"],b["first"])
            metrics[f"{w}x{h}"]=pair
            print(f"{w}x{h}: three pickers, chrome, viewport and actual keyboard/actions PASS",flush=True)
        page=browser.new_page(viewport={"width":1366,"height":900},reduced_motion="reduce")
        page.goto(url);page.wait_for_function("typeof window.mountRC9VisualPickers==='function'")
        page.evaluate("async()=>{window.pickerFixture=await window.mountRC9VisualPickers()}")
        page.locator('[data-message-id="picker-target"] .ctx-row-control').click()
        page.locator(".ctx-more-reactions").click()
        reaction=page.locator("#reaction-emoji-dialog")
        page.wait_for_function("document.querySelector('#reaction-grid')?.dataset.total==='3678'")
        reaction.locator("#reaction-emoji-query").press("ArrowDown")
        page.keyboard.press("End")
        page.wait_for_function("document.activeElement?.dataset.emojiIndex==='3677'")
        for width,height,columns in ((390,844,9),(320,568,7),(1366,900,11)):
            page.set_viewport_size({"width":width,"height":height})
            page.wait_for_function("columns=>getComputedStyle(document.querySelector('#reaction-grid')).gridTemplateColumns.split(' ').length===columns",arg=columns)
            page.wait_for_function("document.activeElement?.dataset.emojiIndex==='3677'")
            assert reaction.locator("#reaction-grid button").count()<=144
            assert page.evaluate("""()=>{const r=document.activeElement.getBoundingClientRect(),b=document.querySelector('#reaction-emoji-dialog .modal-body').getBoundingClientRect();return r.top>=b.top-1&&r.bottom<=b.bottom+1}""")
        page.keyboard.press("Escape")
        page.wait_for_function("!document.querySelector('#reaction-emoji-dialog').open")
        assert page.evaluate("window.pickerFixture.reactions")==[]
        page.close()
        print("Chromium reaction resize preserves the last focused entry at 11/9/7 columns PASS",flush=True)
        page=browser.new_page(viewport={"width":1366,"height":900})
        page.goto(url);page.wait_for_function("typeof window.runRC9PickerE2E==='function'")
        result=page.evaluate("window.runRC9PickerE2E()")
        assert len(result)==2,result
        print("Chromium full catalog lifecycle and exact scope:",result,flush=True)
        browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
    (output/"geometry.json").write_text(json.dumps(metrics,ensure_ascii=False,indent=2))
