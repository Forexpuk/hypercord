"""Approved RC9 compact people dialogs and real workspace actions."""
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
measure="""id=>{const d=document.querySelector(id);const box=e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return {x:r.x,y:r.y,w:r.width,h:r.height,font:c.fontSize,bg:c.backgroundColor,radius:c.borderRadius,blur:c.backdropFilter}};
return {dialog:box(d),heading:box(d.querySelector('.modal-head h3')),close:box(d.querySelector('.modal-head .x')),foot:box(d.querySelector('.modal-foot')),...(id==='#members-dialog'?{search:box(d.querySelector('.drawer-search'))}:{})}}"""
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
                else:
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
                    page.goto(url);page.wait_for_function("typeof window.mountRC9VisualWorkspace==='function'")
                    page.evaluate("async()=>{window.peopleFixture=await window.mountRC9VisualWorkspace()}")
                    page.wait_for_function("document.querySelector('.voice-more')?.textContent==='+3'")
                def open_voice():
                    if w<=760:
                        if not page.locator(".voice-more").first.is_visible():
                            page.locator(".open-nav").click()
                        else:
                            r=page.locator(".voice-more").first.bounding_box()
                            if r["x"]+r["width"]<=0:page.locator(".open-nav").click()
                    page.locator(".voice-more").first.click()
                    page.wait_for_function("document.querySelector('#voice-dialog').open")
                open_voice()
                voice=page.locator("#voice-dialog")
                pair[kind+"-voice"]=page.evaluate(measure,"#voice-dialog")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-voice.png"),animations="disabled")
                if kind=="product":
                    assert voice.locator("#voice-dialog-list li").count()==8
                    assert voice.locator(".modal-head .x").evaluate("el=>el===document.activeElement")
                    assert voice.locator("#voice-dialog-list").evaluate("el=>getComputedStyle(el).overflowY==='visible'")
                    assert page.evaluate("window.peopleFixture.actions")==[]
                    voice.locator(".modal-foot .secondary").click()
                    page.wait_for_function("!document.querySelector('#voice-dialog').open")
                    assert page.evaluate("window.peopleFixture.actions")==[]
                    open_voice()
                    voice.locator(".modal-foot .primary").click()
                    page.wait_for_function("!document.querySelector('#voice-dialog').open")
                    assert page.evaluate("window.peopleFixture.actions")==["select:voice-0","join:voice-0"]
                    page.evaluate("window.peopleFixture.select('general')")
                else:
                    voice.locator(".modal-head .x").click()
                # These are narrow-layout dialogs, not the wide right pane.
                if w<=1024:
                    if kind=="product":
                        page.wait_for_function("document.querySelector('#members-toggle').getAttribute('aria-controls')==='members-dialog'")
                        # Close mobile navigation if it remains open after voice.
                        page.evaluate("()=>{const el=document.querySelector('.overlay');if(el&&getComputedStyle(el).display!=='none'&&el.getBoundingClientRect().width>0)el.click()}")
                    else:
                        page.evaluate("()=>{const el=document.querySelector('.overlay');if(el&&getComputedStyle(el).display!=='none'&&el.getBoundingClientRect().width>0)el.click()}")
                    page.locator("#members-toggle").click()
                    members=page.locator("#members-dialog")
                    page.wait_for_function("document.querySelector('#members-dialog').open")
                    pair[kind+"-members"]=page.evaluate(measure,"#members-dialog")
                    page.screenshot(path=str(output/f"{kind}-{w}x{h}-members.png"),animations="disabled")
                    if kind=="product":
                        query=members.locator("#members-query")
                        assert query.evaluate("el=>el===document.activeElement")
                        rows=members.locator(".roster-member")
                        assert rows.count()==15
                        assert members.locator(".drawer-member-status").count()==15
                        assert members.locator(".roster-list").evaluate("el=>getComputedStyle(el).overflowY==='visible'")
                        box=members.locator("#members-drawer")
                        before=page.evaluate(measure,"#members-dialog")
                        assert box.evaluate("el=>el.scrollHeight>el.clientHeight&&el.clientHeight>0")
                        box.evaluate("el=>el.scrollTop=el.scrollHeight")
                        page.wait_for_function("document.querySelector('#members-drawer').scrollTop>0")
                        after=page.evaluate(measure,"#members-dialog")
                        for part in ("heading","search","foot"):
                            assert before[part]["y"]==after[part]["y"],(w,h,part)
                        query.fill("nexxrt")
                        assert rows.count()==1 and "nexxrt" in rows.first.text_content()
                        assert box.evaluate("el=>el.scrollTop===0")
                        assert members.locator("#members-dialog-count").text_content()=="1 из 15"
                        query.fill("no match")
                        assert rows.count()==0 and members.locator("#members-dialog-count").text_content()=="0 из 15"
                        query.fill("nexxrt")
                        rows.first.click()
                        page.wait_for_function("!document.querySelector('#members-dialog').open")
                        assert page.evaluate("window.peopleFixture.actions")[-1]=="create:visual-1"
                        page.evaluate("window.peopleFixture.select('dm-0')")
                    else:
                        members.locator(".modal-head .x").click()
                        page.evaluate("openDirect('nexxrt')")
                    page.wait_for_function("document.querySelector('#members-toggle').getAttribute('aria-controls')==='dm-panel-dialog'")
                    page.locator("#members-toggle").click()
                    dm=page.locator("#dm-panel-dialog")
                    page.wait_for_function("document.querySelector('#dm-panel-dialog').open")
                    pair[kind+"-dm"]=page.evaluate(measure,"#dm-panel-dialog")
                    page.screenshot(path=str(output/f"{kind}-{w}x{h}-dm.png"),animations="disabled")
                    if kind=="product":
                        assert dm.locator(".modal-head .x").evaluate("el=>el===document.activeElement")
                        assert "nexxrt" in dm.locator(".dm-card-head").text_content()
                        dm.locator(".dm-call-actions button").first.click()
                        page.wait_for_function("!document.querySelector('#dm-panel-dialog').open")
                        assert page.evaluate("window.peopleFixture.actions")[-1]=="call:visual-1:false"
                    else:
                        dm.locator(".modal-head .x").click()
                page.close()
            for dialog in ("voice",) if w>1024 else ("voice","members","dm"):
                a,b=pair["reference-"+dialog],pair["product-"+dialog]
                for field in ("bg","radius","blur"):
                    assert a["dialog"][field]==b["dialog"][field],(w,h,dialog,field,a["dialog"],b["dialog"])
                assert abs(a["dialog"]["w"]-b["dialog"]["w"])<=1,(w,h,dialog,a["dialog"],b["dialog"])
                assert a["heading"]["font"]==b["heading"]["font"],(w,h,dialog,a["heading"],b["heading"])
                for axis in ("w","h"):
                    assert abs(a["close"][axis]-b["close"][axis])<=1,(w,h,dialog,axis)
                if dialog=="members":
                    assert abs(a["search"]["h"]-b["search"]["h"])<=1,(w,h,a["search"],b["search"])
            metrics[f"{w}x{h}"]=pair
            print(f"{w}x{h}: compact people dialogs, shared chrome and actual workspace actions PASS",flush=True)
        browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
    (output/"geometry.json").write_text(json.dumps(metrics,ensure_ascii=False,indent=2))
