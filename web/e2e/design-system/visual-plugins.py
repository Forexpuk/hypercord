"""Approved RC9 plugin manager comparison using the actual registry UI."""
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
measure="""()=>{const d=document.querySelector('#plugins-dialog');const q=s=>{
 const e=s===null?d:d.querySelector(s),r=e.getBoundingClientRect(),c=getComputedStyle(e);
 return {x:r.x,y:r.y,w:r.width,h:r.height,bg:c.backgroundColor,font:c.fontSize,radius:c.borderRadius,
 blur:c.backdropFilter,overflow:c.overflowY,scrollH:e.scrollHeight,clientH:e.clientHeight}};
 return Object.fromEntries([null,'.modal-head','.modal-head h3','.modal-head .x','.modal-body','.pattern','.filter-row','#plugin-catalog','.catalog-grid','.modal-foot','#plugin-new'].map(s=>[s??'dialog',q(s)]))}"""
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
                    page.evaluate("()=>{drawPluginCatalog();document.querySelector('#plugins-dialog').showModal()}")
                else:
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
                    page.goto(url)
                    page.wait_for_function("typeof window.mountRC9VisualPlugins==='function'")
                    page.evaluate("async()=>{window.pluginFixture=await window.mountRC9VisualPlugins()}")
                    page.locator("#visual-plugins-trigger").click()
                dlg=page.locator("#plugins-dialog")
                page.wait_for_function("document.querySelector('#plugins-dialog').open")
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                pair[kind]=page.evaluate(measure)
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-catalog.png"),animations="disabled")
                if kind=="product":
                    rows=dlg.locator("[data-catalog-plugin]")
                    assert rows.count()==18
                    body=dlg.locator(".modal-body")
                    catalog=dlg.locator("#plugin-catalog")
                    assert catalog.evaluate("el=>getComputedStyle(el).overflowY==='visible' && el.scrollHeight===el.clientHeight")
                    assert body.evaluate("el=>el.scrollHeight>el.clientHeight")
                    before=page.evaluate(measure)
                    body.evaluate("el=>el.scrollTop=el.scrollHeight")
                    page.wait_for_function("document.querySelector('#plugins-dialog .modal-body').scrollTop>0")
                    after=page.evaluate(measure)
                    assert before[".modal-head"]["y"]==after[".modal-head"]["y"] and before[".modal-foot"]["y"]==after[".modal-foot"]["y"]
                    for selector in (".modal-head .x","#plugin-new",".modal-foot .secondary"):
                        assert dlg.locator(selector).evaluate("el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}"),(w,h,selector)
                    body.evaluate("el=>el.scrollTop=0")
                    dlg.locator("#plugin-search").fill("Инструмент 03")
                    assert rows.count()==1
                    row=rows.first
                    row.locator("button.item").click()
                    row.locator('[data-testid="module-local-toggle-fixture.plugin-3"]').click()
                    assert row.locator('[data-testid="module-local-toggle-fixture.plugin-3"]').get_attribute("aria-pressed")=="false"
                    assert not row.locator('button[aria-label^="Закрепить"]').count()
                    row.locator('[data-testid="module-local-toggle-fixture.plugin-3"]').click()
                    assert row.locator('[data-testid="module-local-toggle-fixture.plugin-3"]').get_attribute("aria-pressed")=="true"
                    dlg.locator("#plugin-search").fill("Инструмент 00")
                    row=rows.first
                    row.locator('[data-testid="module-server-toggle-fixture.plugin-0"]').click()
                    assert row.locator('[data-testid="module-server-toggle-fixture.plugin-0"]').get_attribute("aria-pressed")=="false"
                    row.locator('[data-testid="module-server-toggle-fixture.plugin-0"]').click()
                    assert row.locator('[data-testid="module-server-toggle-fixture.plugin-0"]').get_attribute("aria-pressed")=="true"
                    dlg.locator("#plugin-search").fill("")
                dlg.locator('[data-plugin-tab="personal"]').click()
                if kind=="product":
                    assert rows.count()==18
                    assert dlg.locator(".catalog-grid.plugin-owned").first.evaluate("el=>getComputedStyle(el).gridTemplateColumns.split(' ').length===1")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-personal.png"),animations="disabled")
                if kind=="product":
                    dlg.locator("#plugin-settings summary").click()
                    dlg.locator("#plugins-only-pinned").check()
                    assert rows.count()==1
                    rows.first.locator('button[aria-label^="Открепить"]').click()
                    assert rows.count()==0
                    dlg.locator("#plugins-only-pinned").uncheck()
                    assert rows.count()==18
                    add=dlg.locator("#plugin-new")
                    assert add.evaluate("el=>el.closest('.modal-foot')!==null")
                    add.click()
                    form=dlg.locator("#new-plugin-form")
                    assert form.evaluate("el=>el===document.activeElement")
                    form.locator("#new-plugin-name").fill("Fixture name")
                    form.locator("#new-plugin-cancel").click()
                    assert form.count()==0
                    assert add.evaluate("el=>el===document.activeElement")
                    assert page.evaluate("window.pluginFixture.actions")==["open:fixture.plugin-3","local:fixture.plugin-3:true","local:fixture.plugin-3:false","server:fixture.plugin-0:false","server:fixture.plugin-0:true","pin:fixture.plugin-0"]
                    dlg.locator(".modal-foot .secondary").click()
                    page.wait_for_function("!document.querySelector('#plugins-dialog').open && document.activeElement.id==='visual-plugins-trigger'")
                page.close()
            a,b=pair["reference"],pair["product"]
            for field in ("bg","radius","blur"):
                assert a["dialog"][field]==b["dialog"][field],(w,h,field,a["dialog"],b["dialog"])
            assert abs(a["dialog"]["w"]-b["dialog"]["w"])<=1
            assert a[".modal-head h3"]["font"]==b[".modal-head h3"]["font"]
            for axis in ("w","h"):
                assert abs(a[".modal-head .x"][axis]-b[".modal-head .x"][axis])<=1
            assert abs(a[".pattern"]["h"]-b[".pattern"]["h"])<=1
            assert a["#plugin-new"]["bg"]==b["#plugin-new"]["bg"]
            metrics[f"{w}x{h}"]=pair
            print(f"{w}x{h}: plugin manager reference chrome, filters and authoritative controls PASS",flush=True)
        for allowed in (False,True):
            page=browser.new_page(viewport={"width":390,"height":440},reduced_motion="reduce")
            page.goto(url);page.wait_for_function("typeof window.mountRC9VisualPlugins==='function'")
            page.evaluate("async allowed=>{window.pluginFixture=await window.mountRC9VisualPlugins(false,allowed)}",allowed)
            page.locator("#visual-plugins-trigger").click()
            dlg=page.locator("#plugins-dialog")
            assert dlg.locator("#plugin-new").count()==int(allowed)
            assert not dlg.locator('[data-testid^="module-server-toggle-"]').count()
            assert not dlg.locator('[data-plugin-scope="server"] .catalog-icon-btn.is-danger').count()
            assert not dlg.locator('[data-plugin-scope="server"] button[aria-label^="Обновить"]').count()
            assert page.evaluate("window.pluginFixture.actions")==[]
            page.close()
        print("Restricted/member installation and server management controls PASS",flush=True)
        for w,h in ((1366,900),(1024,768),(390,844),(390,440),(320,568)):
            pair={}
            for kind in ("reference","product"):
                page=browser.new_page(viewport={"width":w,"height":h},device_scale_factor=1,reduced_motion="reduce")
                page.set_default_timeout(7000)
                if kind=="reference":
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith("file:") else r.abort())
                    page.goto(reference.as_uri())
                    page.wait_for_function("!document.querySelector('.shell').inert")
                    page.evaluate("""()=>{ctxShowSheet('Удалить сообщение?');ctxSheetBody.append(plain('Проверка точного сообщения.','ctx-sheet-intro'));ctxFooter('Удаление только в макете');ctxSheetFooter.querySelector('.actions').append(ctxButton('Удалить',()=>{},null,'secondary ctx-danger'))}""")
                    id="#ctx-sheet"
                else:
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
                    page.goto(url);page.wait_for_function("typeof window.mountRC9VisualConfirmation==='function'")
                    page.evaluate("async()=>{window.confirmFixture=await window.mountRC9VisualConfirmation()}")
                    id="#delete-confirm-dialog"
                    def open_delete():
                        page.locator('[data-message-id="visual-confirm"] .ctx-row-control').click()
                        page.locator('#ctx-menu [role=menuitem]').filter(has_text='Удалить').click()
                        page.wait_for_function("document.querySelector('#delete-confirm-dialog').open && document.activeElement.id==='delete-confirm-cancel'")
                    open_delete()
                dlg=page.locator(id)
                page.wait_for_function("id=>document.querySelector(id).open",arg=id)
                pair[kind]=page.evaluate("""id=>{const d=document.querySelector(id);const q=s=>{
                  const e=s===null?d:d.querySelector(s),r=e.getBoundingClientRect(),c=getComputedStyle(e);
                  return {w:r.width,h:r.height,bg:c.backgroundColor,font:c.fontSize,radius:c.borderRadius,blur:c.backdropFilter,color:c.color}};
                  return Object.fromEntries([null,'.modal-head h3','.modal-head .x','.ctx-sheet-intro','.ctx-danger','.modal-foot'].map(s=>[s??'dialog',q(s)]))}""",id)
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-confirmation.png"),animations="disabled")
                if kind=="product":
                    assert "Проверка точного сообщения." in dlg.locator(".ctx-sheet-intro").text_content()
                    page.keyboard.press("Enter")
                    page.wait_for_function("!document.querySelector('#delete-confirm-dialog').open")
                    assert page.evaluate("window.confirmFixture.deleted")==[]
                    open_delete()
                    page.keyboard.press("Escape")
                    page.wait_for_function("!document.querySelector('#delete-confirm-dialog').open")
                    assert page.evaluate("window.confirmFixture.deleted")==[]
                    open_delete()
                    submit=dlg.locator("#delete-confirm-submit")
                    assert submit.evaluate("el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}")
                    submit.click()
                    page.wait_for_function("!document.querySelector('#delete-confirm-dialog').open")
                    assert page.evaluate("window.confirmFixture.deleted")==["visual-confirm"]
                page.close()
            a,b=pair["reference"],pair["product"]
            for field in ("bg","radius","blur"):
                assert a["dialog"][field]==b["dialog"][field],(w,h,field)
            for selector in (".modal-head h3",".ctx-sheet-intro",".ctx-danger"):
                assert a[selector]["font"]==b[selector]["font"],(w,h,selector)
            for field in ("color","bg","radius"):
                assert a[".ctx-danger"][field]==b[".ctx-danger"][field],(w,h,field,a[".ctx-danger"],b[".ctx-danger"])
            for axis in ("w","h"):
                assert abs(a[".modal-head .x"][axis]-b[".modal-head .x"][axis])<=1
            # The product deliberately retains its compact confirmation width.
            metrics[f"{w}x{h}"]["confirmation"]=pair
            print(f"{w}x{h}: confirmation material, safe default focus, Cancel/Escape and exact deletion PASS",flush=True)
        browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
    (output/"geometry.json").write_text(json.dumps(metrics,ensure_ascii=False,indent=2))
