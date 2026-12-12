"""Approved RC9 transfer window versus actual call surface."""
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
measure="""()=>{const d=document.querySelector('#transfer-dialog');const q=s=>{const e=s?d.querySelector(s):d,r=e.getBoundingClientRect(),c=getComputedStyle(e);return {w:r.width,h:r.height,y:r.y,bg:c.backgroundColor,font:c.fontSize,radius:c.borderRadius,blur:c.backdropFilter}};return Object.fromEntries([null,'.modal-head h3','.modal-head .x','#transfer-recipient','.transfer-row','#transfer-pick','#transfer-send','.modal-foot'].map(s=>[s??'dialog',q(s)]))}"""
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
                    page.goto(reference.as_uri());page.wait_for_function("!document.querySelector('.shell').inert")
                    page.evaluate("showGroupCall([...voiceRooms.values()][0])")
                else:
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
                    page.goto(url);page.wait_for_function("typeof window.mountRC9Transfer==='function'")
                    page.evaluate("async()=>{window.transferFixture=await window.mountRC9Transfer('ru')}")
                trigger=page.locator("#call-transfer")
                trigger.click()
                dialog=page.locator("#transfer-dialog")
                page.wait_for_function("document.querySelector('#transfer-dialog').open")
                assert dialog.locator("#transfer-send").is_disabled()
                if kind=="product":
                    assert dialog.locator(".modal-head .x").evaluate("el=>el===document.activeElement")
                    assert dialog.locator("#transfer-list").evaluate("el=>getComputedStyle(el).overflowY==='visible'")
                    dialog.locator("#transfer-recipient").select_option("transfer-secondary")
                dialog.locator("#transfer-input").set_input_files([{"name":"report.txt","mimeType":"text/plain","buffer":b"report"},{"name":"archive.zip","mimeType":"application/zip","buffer":b"zip"}])
                assert dialog.locator(".transfer-row").count()==2
                if kind=="product":
                    assert dialog.locator(".transfer-selected small").all_text_contents()==["6 Б","3 Б"]
                assert dialog.locator("#transfer-send").is_enabled()
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                pair[kind]=page.evaluate(measure)
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-transfer.png"),animations="disabled")
                if kind=="product":
                    for selector in (".modal-head .x","#transfer-pick","#transfer-send"):
                        assert dialog.locator(selector).evaluate("el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}"),(w,h,selector)
                    dialog.locator("#transfer-send").click()
                    page.wait_for_function("window.transferFixture.sent.length===2 && document.querySelector('#transfer-send').disabled")
                    assert page.evaluate("window.transferFixture.sent")==[
                        {"user":"u-bob","device":"transfer-secondary","name":"report.txt","size":6,"body":"report"},
                        {"user":"u-bob","device":"transfer-secondary","name":"archive.zip","size":3,"body":"zip"}]
                    for direction,percent in (("send",25),("receive",75)):
                        page.evaluate("direction=>window.transferFixture.update(direction)",direction)
                        page.wait_for_function("args=>document.querySelector('#transfer-progress')?.value===args[1] && document.querySelector('.transfer-progress-row')?.dataset.direction===args[0]",arg=[direction,percent])
                        assert dialog.locator("progress").count()==1
                        assert dialog.locator("#transfer-progress").evaluate("el=>!!document.getElementById(el.getAttribute('aria-labelledby'))")
                        page.screenshot(path=str(output/f"product-{w}x{h}-{direction}.png"),animations="disabled")
                    dialog.locator("#transfer-cancel").click()
                    page.evaluate("window.transferFixture.update('received')")
                    received=dialog.locator(".transfer-received a")
                    assert received.get_attribute("download")=="received.txt"
                    assert received.get_attribute("href")==page.evaluate("window.transferFixture.received.url")
                    dialog.locator(".transfer-received button").click()
                    page.wait_for_function("!document.querySelector('.transfer-received')")
                    dialog.locator(".modal-head .x").click()
                    page.wait_for_function("!document.querySelector('#transfer-dialog').open && document.activeElement.id==='call-transfer'")
                    page.evaluate("window.transferFixture.update('offer')")
                    page.wait_for_function("document.querySelector('#transfer-dialog').open && !!document.querySelector('.transfer-offer')")
                    dialog.locator(".transfer-offer .primary").click()
                    page.evaluate("window.transferFixture.update('idle')")
                    page.wait_for_function("!document.querySelector('.transfer-offer')")
                    page.evaluate("window.transferFixture.drop()")
                    dialog.locator("#transfer-input").set_input_files({"name":"not-sent.txt","mimeType":"text/plain","buffer":b"x"})
                    assert dialog.locator("#transfer-send").is_disabled()
                    assert page.evaluate("window.transferFixture.actions")==["cancel","remove:received","decision:true"]
                    assert len(page.evaluate("window.transferFixture.sent"))==2
                    page.keyboard.press("Escape")
                    page.wait_for_function("!document.querySelector('#transfer-dialog').open")
                else:
                    dialog.locator(".modal-head .x").click()
                page.close()
            a,b=pair["reference"],pair["product"]
            for field in ("bg","radius","blur"):
                assert a["dialog"][field]==b["dialog"][field],(w,h,field,a,b)
            assert abs(a["dialog"]["w"]-b["dialog"]["w"])<=1,(w,h,a,b)
            for selector in (".modal-head h3",".transfer-row","#transfer-recipient"):
                assert a[selector]["font"]==b[selector]["font"],(w,h,selector,a,b)
            for axis in ("w","h"):
                assert abs(a[".modal-head .x"][axis]-b[".modal-head .x"][axis])<=1
            metrics[f"{w}x{h}"]=pair
            print(f"{w}x{h}: transfer material, exact recipient/files, single-slot progress in both directions, consent, download and return PASS",flush=True)
        browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
    (output/"geometry.json").write_text(json.dumps(metrics,ensure_ascii=False,indent=2))
