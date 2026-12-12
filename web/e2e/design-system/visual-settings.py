"""Compare the approved RC9 settings surface against the actual settings UI."""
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

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("reference", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
reference = args.reference.resolve()
assert hashlib.sha256(reference.read_bytes()).hexdigest() == "723590c597870115e4d8abb2ab3c5462d3ff9f7d70dc416bd0aa42fd3b7effb5"
output = args.output.resolve()
output.mkdir(parents=True, exist_ok=True)
dist = Path(__file__).resolve().parents[2] / ".e2e-client-flows"
assert (dist / "signed-widget-test-theme.css").is_file()

class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(dist)))
thread = Thread(target=server.serve_forever, daemon=True)
thread.start()
url = f"http://127.0.0.1:{server.server_port}"
measure = """() => {
  const d=document.querySelector('#settings-dialog');
  const box=s=>{
    const e=s===null?d:d.querySelector(s), b=e.getBoundingClientRect(), c=getComputedStyle(e);
    return {x:b.x,y:b.y,w:b.width,h:b.height,font:c.fontSize,bg:c.backgroundColor,
      blur:c.backdropFilter,clientH:e.clientHeight,scrollH:e.scrollHeight};
  };
  return Object.fromEntries([null,'.modal-head','.modal-head h3','.settings-layout','.settings-nav',
    '.settings-content','.settings-tab','#settings-panel-appearance h4','#settings-panel-appearance .pref',
    '#profile-compact','.modal-head .x'].map(s=>[s??'dialog',box(s)]));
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
                    page.evaluate("document.querySelector('#settings-dialog').showModal()")
                else:
                    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(url+"/") else r.abort())
                    page.goto(url+"/")
                    page.wait_for_function("typeof window.mountRC9VisualWorkspace==='function'")
                    page.evaluate("window.mountRC9VisualWorkspace()")
                    page.wait_for_function("!!document.querySelector('#rc9-visual-workspace .entry')")
                    if w<=760:
                        page.locator(".open-nav").click()
                        trigger=page.locator(".mobile-account [data-open-settings]")
                    else:
                        trigger=page.locator(".rail-footer [data-open-settings]")
                    trigger.click()
                dlg=page.locator("#settings-dialog")
                page.wait_for_function("document.querySelector('#settings-dialog').open")
                tab=dlg.locator("#settings-tab-appearance")
                if kind=="product":
                    assert dlg.locator("#settings-tab-profile").count()==1, "Unified profile tab missing"
                    page.wait_for_function("document.querySelector('#settings-tab-profile').getAttribute('aria-selected')==='true'")
                    assert not page.locator("#profile-dialog").count()
                    assert dlg.locator("#settings-tab-profile").evaluate("el=>el===el.parentElement.querySelector('[role=tab]')")
                if kind=="reference":
                    dlg.locator("#settings-tab-profile").click()
                page.wait_for_function("!document.querySelector('#settings-panel-profile').hidden")
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                pair[kind+"-profile"]=page.evaluate("""()=>{
                  const q=s=>{const e=document.querySelector('#settings-panel-profile '+s),r=e.getBoundingClientRect(),c=getComputedStyle(e);
                    return {w:r.width,h:r.height,radius:c.borderRadius,font:c.fontSize,bg:c.backgroundColor}};
                  return {avatar:q('.identity-icon'),name:q('#display-name'),bio:q('#profile-bio'),heading:q('h4')};
                }""")
                page.screenshot(path=str(output/f"{kind}-{w}x{h}-profile.png"),animations="disabled")
                if kind=="product":
                    assert not dlg.locator('[data-testid="settings-autosave-status"]').count()
                    name=dlg.locator("#display-name")
                    name.fill("RC9 profile fixture")
                    dlg.locator("#profile-form button[type=submit]").click()
                    page.wait_for_function("document.querySelector('#profile-form .profile-save-result')?.textContent==='Профиль сохранён.'")
                    assert dlg.evaluate("el=>el.open")
                    dlg.locator('[data-testid="profile-open-security-btn"]').click()
                    page.wait_for_function("!document.querySelector('#settings-panel-security').hidden")
                    page.wait_for_function("document.querySelector('#settings-dialog .settings-content').scrollTop===0")
                    assert dlg.evaluate("el=>el.open")
                    dlg.locator("#settings-tab-profile").click()
                    page.wait_for_function("!document.querySelector('#settings-panel-profile').hidden")
                    assert name.input_value()=="RC9 profile fixture"
                tab.click()
                page.wait_for_function("!document.querySelector('#settings-panel-appearance').hidden")
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                pair[kind]=page.evaluate(measure)
                page.screenshot(path=str(output/f"{kind}-{w}x{h}.png"),animations="disabled")
                if kind=="product":
                    m=pair[kind]
                    assert m["dialog"]["blur"]=="blur(32px) saturate(0.25)",m["dialog"]
                    assert m[".settings-content"]["clientH"]>=80,m
                    assert m[".settings-content"]["y"]>=m[".settings-nav"]["y"]+(m[".settings-nav"]["h"] if w<=560 else 0)-1,m
                    assert dlg.locator("[role=tab]").count()==8
                    # Actual pointer and keyboard navigation. The tab strip
                    # scrolls horizontally on narrow screens, without growing
                    # vertically and consuming the preference area.
                    tab.focus()
                    tab.press("ArrowRight" if w<=560 else "ArrowDown")
                    page.wait_for_function("document.querySelector('#settings-tab-messages').getAttribute('aria-selected')==='true'")
                    page.keyboard.press("End")
                    page.wait_for_function("document.querySelector('#settings-tab-mcp').getAttribute('aria-selected')==='true'")
                    page.keyboard.press("Home")
                    page.wait_for_function("document.querySelector('#settings-tab-profile').getAttribute('aria-selected')==='true'")
                    page.keyboard.press("ArrowRight" if w<=560 else "ArrowDown")
                    page.wait_for_function("document.querySelector('#settings-tab-appearance').getAttribute('aria-selected')==='true'")
                    assert tab.evaluate("el=>el===document.activeElement")
                    compact=dlg.locator("#profile-compact")
                    before=compact.is_checked()
                    compact.click()
                    assert compact.is_checked()!=before
                    page.wait_for_function("JSON.parse(localStorage.getItem('hc_template_ui_prefs_v2')).compact === "+str(not before).lower())
                    select=dlg.locator("#profile-smooth")
                    select.select_option("high")
                    page.wait_for_function("JSON.parse(localStorage.getItem('hc_template_ui_prefs_v2')).scrollLevel==='high'")
                    assert dlg.locator(".modal-head .x").evaluate("el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}")
                    dlg.locator(".modal-head .x").click()
                    page.wait_for_function("!document.querySelector('#settings-dialog').open")
                    if w>760:
                        page.wait_for_function("document.activeElement.matches('.rail-footer [data-open-settings]')")
                    else:
                        page.wait_for_function("document.activeElement.matches('.open-nav')")
                    # Verify the opaque accessibility fallback as rendered.
                    if w==1366:
                        page.emulate_media(forced_colors="active")
                        trigger.click()
                        page.wait_for_function("document.querySelector('#settings-dialog').open")
                        assert dlg.evaluate("el=>getComputedStyle(el).backdropFilter")=="none"
                        dlg.locator(".modal-head .x").click()
                page.close()
            a,b=pair["reference"],pair["product"]
            for selector in ("dialog","#profile-compact",".modal-head .x"):
                for axis in ("w","h"):
                    if selector=="dialog" and axis=="h" and w<=350:
                        continue
                    assert abs(a[selector][axis]-b[selector][axis])<=2,(w,h,selector,axis,a[selector],b[selector])
            assert a["dialog"]["bg"]==b["dialog"]["bg"]
            assert a["dialog"]["blur"]==b["dialog"]["blur"]
            assert a["#settings-panel-appearance h4"]["font"]==b["#settings-panel-appearance h4"]["font"]
            ap,bp=pair["reference-profile"],pair["product-profile"]
            for axis in ("w","h"):
                assert abs(ap["avatar"][axis]-bp["avatar"][axis])<=1,(w,h,ap["avatar"],bp["avatar"])
            for part in ("name","bio"):
                assert ap[part]["radius"]==bp[part]["radius"],(w,h,part,ap[part],bp[part])
                assert ap[part]["font"]==bp[part]["font"],(w,h,part,ap[part],bp[part])
                assert ap[part]["bg"]==bp[part]["bg"],(w,h,part,ap[part],bp[part])
                assert abs(ap[part]["h"]-bp[part]["h"])<=1,(w,h,part,ap[part],bp[part])
            metrics[f"{w}x{h}"]=pair
            print(f"{w}x{h}: settings geometry, material, actual tabs and autosave PASS",flush=True)
        # Persisted window dimensions must still own the layout; a compact
        # dialog on a wide monitor uses the same bounded scrolling tab strip.
        page=browser.new_page(viewport={"width":1366,"height":900},reduced_motion="reduce")
        page.set_default_timeout(7000)
        page.goto(url+"/")
        page.wait_for_function("typeof window.mountRC9VisualWorkspace==='function'")
        page.evaluate("""()=>localStorage.setItem('hypercord.layout-sizes.v1',JSON.stringify({
          'settings-dialog.width':500,'settings-dialog.height':240,settings:180,nav:250}))""")
        page.evaluate("window.mountRC9VisualWorkspace()")
        trigger=page.locator(".rail-footer [data-open-settings]")
        trigger.click()
        dlg=page.locator("#settings-dialog")
        page.wait_for_function("document.querySelector('#settings-dialog').open&&document.querySelector('#settings-dialog').hasAttribute('data-layout-narrow')")
        get_box=lambda:dlg.bounding_box()
        def assert_narrow_content():
            assert dlg.locator(".settings-content").evaluate("el=>el.clientHeight>70&&el.scrollHeight>el.clientHeight"),page.evaluate(measure)
            assert dlg.locator(".settings-nav").evaluate("el=>el.scrollWidth>el.clientWidth")
            assert dlg.locator(".modal-head .x").evaluate("el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}")
        assert abs(get_box()["width"]-500)<2 and abs(get_box()["height"]-240)<2
        assert_narrow_content()
        dlg.locator("#settings-tab-appearance").focus()
        page.keyboard.press("End")
        page.wait_for_function("document.querySelector('#settings-tab-mcp').getAttribute('aria-selected')==='true'")
        page.keyboard.press("Home")
        page.wait_for_function("document.querySelector('#settings-tab-profile').getAttribute('aria-selected')==='true'")
        page.keyboard.press("ArrowRight")
        page.wait_for_function("document.querySelector('#settings-tab-appearance').getAttribute('aria-selected')==='true'")
        corner=dlg.locator(".grip-window-corner")
        corner.focus()
        corner.press("ArrowRight")
        corner.press("ArrowDown")
        page.wait_for_function("document.querySelector('#settings-dialog').offsetWidth>500&&document.querySelector('#settings-dialog').offsetHeight>240")
        assert_narrow_content()
        corner.press("Home")
        page.wait_for_function("document.querySelector('#settings-dialog').offsetWidth===744&&!document.querySelector('#settings-dialog').hasAttribute('data-layout-narrow')")
        split=dlg.locator(".grip-settings")
        split.focus()
        split.press("ArrowRight")
        page.wait_for_function("document.querySelector('#settings-dialog .settings-nav').offsetWidth>180")
        split.press("Home")
        page.wait_for_function("document.querySelector('#settings-dialog .settings-nav').offsetWidth===154")
        stored=page.evaluate("JSON.parse(localStorage.getItem('hypercord.layout-sizes.v1'))")
        assert stored["nav"]==250 and not any(k.startswith("settings-dialog.") or k=="settings" for k in stored),stored
        dlg.locator(".modal-head .x").click()
        page.wait_for_function("!document.querySelector('#settings-dialog').open")
        print("Saved narrow settings, independent split/window keyboard resizing and reset PASS",flush=True)
        page.close()
        browser.close()
finally:
    server.shutdown()
    server.server_close()
    thread.join()
    (output/"geometry.json").write_text(json.dumps(metrics,ensure_ascii=False,indent=2))
