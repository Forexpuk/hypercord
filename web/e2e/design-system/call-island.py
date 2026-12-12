"""Real Chromium RC9 activity meters, pointer drag and adaptive placement.

Build the browser fixture with cd web && npm run test:e2e:client-flows first.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

DIST = Path(__file__).resolve().parents[2] / ".e2e-client-flows"
assert (DIST / "index.html").is_file()
assert (DIST / "signed-widget-test-theme.css").is_file()

class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, _format, *_args):
        pass

server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(DIST)))
thread = Thread(target=server.serve_forever, daemon=True)
thread.start()
url = f"http://127.0.0.1:{server.server_port}/"
snap = """() => {
  const island=document.querySelector('#call-hidden-bar'),feed=document.querySelector('.stage .scroll'),foot=document.querySelector('.stage .foot');
  if(!island||!feed||!foot)return false;
  const r=island.getBoundingClientRect(),f=feed.getBoundingClientRect(),c=foot.getBoundingClientRect();
  const header=Math.max(...Array.from(document.querySelectorAll('.stage .top .peer,.stage .top .tools,.stage .top .open-nav'),e=>e.getBoundingClientRect().bottom));
  return Math.abs(r.right-f.right+8)<2 && Math.abs(r.bottom-c.top+8)<2 && r.top>=header+4 && r.left>=f.left+7;
}"""
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for width, height in ((1366,900),(1024,768),(390,844)):
            page = browser.new_page(viewport={"width":width,"height":height})
            page.goto(url)
            page.wait_for_function("typeof window.runRC9CallIslandE2E === 'function'")
            page.evaluate("() => {window.rc9CallResult=window.runRC9CallIslandE2E()}")
            page.locator("#rc9-activate-audio").click()
            checks = page.evaluate("window.rc9CallResult")
            assert len(checks)==3,checks
            incoming_checks=page.evaluate("window.runRC9IncomingCallE2E()")
            assert len(incoming_checks)==4,incoming_checks
            print(f"Chromium incoming {width}x{height}: {incoming_checks}",flush=True)
            assert not page.evaluate("window.__clientFlowsErrors"),page.evaluate("window.__clientFlowsErrors")
            print(f"Chromium {width}x{height}: {checks}",flush=True)
            page.close()
        page=browser.new_page(viewport={"width":1366,"height":900})
        page.goto(url);page.wait_for_function("typeof window.mountRC9IslandDragFixture === 'function'")
        page.evaluate("window.mountRC9IslandDragFixture()")
        island=page.locator("#call-hidden-bar");island.wait_for(state="visible")
        page.wait_for_function("document.querySelector('#call-hidden-bar')?.dataset.islandPositioned==='true'")
        handle=page.locator("#call-hidden-bar-jump")
        handle.evaluate("""el=>el.addEventListener('pointerdown',e=>{el.dataset.testPointer=String(e.pointerId);el.dataset.trusted=String(e.isTrusted)})""")
        r=island.bounding_box();h=handle.bounding_box();f=page.locator(".stage .scroll").bounding_box();c=page.locator(".stage .foot").bounding_box()
        x=h["x"]+h["width"]/2;y=h["y"]+h["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+f["x"]+f["width"]-r["x"]-r["width"]-14,y+c["y"]-r["y"]-r["height"]-14,steps=12);page.mouse.up()
        page.wait_for_function(snap)
        assert handle.get_attribute("data-trusted")=="true"
        assert not page.locator("#rc9-island-drag-fixture").get_attribute("data-return-count"),"Drag activated return"
        # A pinned edge follows the conversation geometry across desktop and phone width.
        for width,height in ((1024,768),(390,844)):
            page.set_viewport_size({"width":width,"height":height})
            page.wait_for_function(snap)
            print(f"Trusted pointer + pinned edge after resize {width}x{height}: {island.bounding_box()}",flush=True)
        # Losing native pointer capture cancels the gesture and restores origin.
        orig=island.bounding_box();h=handle.bounding_box();x=h["x"]+h["width"]/2;y=h["y"]+h["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x-35,y-65,steps=5)
        page.wait_for_function("(old)=>{const r=document.querySelector('#call-hidden-bar').getBoundingClientRect();return Math.abs(r.x-old.x)>15&&Math.abs(r.y-old.y)>20}",arg=orig)
        assert handle.evaluate("el=>el.hasPointerCapture(Number(el.dataset.testPointer))")
        handle.evaluate("el=>el.releasePointerCapture(Number(el.dataset.testPointer))")
        page.mouse.move(x-36,y-66);page.mouse.up()
        page.wait_for_function(snap)
        assert not island.get_attribute("data-island-dragging")
        assert not page.locator("#rc9-island-drag-fixture").get_attribute("data-return-count"),"Cancelled drag activated return"
        assert abs(island.bounding_box()["x"]-orig["x"])<2
        island_key="hc_floating_placement_v1:u-admin:island"
        pip_key="hc_floating_placement_v1:u-admin:pip"
        assert page.evaluate("(key)=>JSON.parse(localStorage.getItem(key)).edgeY",island_key)=="bottom"
        # Reload at the mobile viewport, then reopen the same account. Real
        # storage survives the browser navigation, not just a React ref.
        page.reload();page.wait_for_function("typeof window.mountRC9IslandDragFixture==='function'")
        page.evaluate("window.mountRC9IslandDragFixture()")
        page.wait_for_function(snap)
        page.reload();page.wait_for_function("typeof window.mountRC9IslandDragFixture==='function'")
        page.evaluate("window.mountRC9IslandDragFixture('another-account')")
        page.wait_for_function("document.querySelector('#call-hidden-bar')?.dataset.islandPositioned==='true'")
        assert not page.evaluate(snap),"Another account inherited placement"
        page.reload();page.wait_for_function("typeof window.mountRC9IslandDragFixture==='function'")
        page.evaluate("window.mountRC9IslandDragFixture()")
        page.wait_for_function(snap)
        page.set_viewport_size({"width":1366,"height":900})
        page.wait_for_function(snap)
        page.locator("#call-hidden-bar-expand").click()
        pip=page.locator("#demo-call-dialog")
        pip.wait_for(state="visible")
        page.wait_for_function("document.querySelector('#demo-call-dialog')?.dataset.pipPlaced==='true'")
        pg=page.locator("#pip-grip")
        pg.focus();pg.press("Shift+ArrowLeft");pg.press("Shift+ArrowUp")
        page.wait_for_function("Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().left-12)<2 && Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().top-12)<2")
        # A fine-pointer resize handle is invisible until the one-second
        # reveal, but keyboard focus remains immediate.
        east=pip.locator(".grip-window-east")
        page.locator("#demo-call-title").hover()
        page.evaluate("document.activeElement?.blur()")
        assert float(east.evaluate("el=>getComputedStyle(el,'::after').opacity"))==0
        east.hover()
        assert east.evaluate("el=>getComputedStyle(el,'::after').animationDelay")=="1s"
        assert float(east.evaluate("el=>getComputedStyle(el,'::after').opacity"))==0
        page.wait_for_function("parseFloat(getComputedStyle(document.querySelector('#demo-call-dialog .grip-window-east'),'::after').opacity)>.9")
        old=pip.bounding_box();g=east.bounding_box()
        x=g["x"]+g["width"]/2;y=g["y"]+g["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+72,y,steps=8);page.mouse.up()
        page.wait_for_function("(old)=>Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().width-old.width-72)<2",arg=old)
        resized=pip.bounding_box()
        assert abs(resized["x"]-old["x"])<2
        # A west-edge resize anchors the opposite side; committed placement
        # must not subsequently jump back to the old left snap.
        pg.focus();pg.press("Shift+ArrowRight")
        west=pip.locator(".grip-window-west")
        old=pip.bounding_box();g=west.bounding_box();x=g["x"]+g["width"]/2;y=g["y"]+g["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x-40,y,steps=6);page.mouse.up()
        page.wait_for_function("(old)=>Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().width-old.width-40)<2",arg=old)
        resized=pip.bounding_box()
        assert abs(resized["x"]+resized["width"]-old["x"]-old["width"])<2
        assert page.evaluate("(key)=>JSON.parse(localStorage.getItem(key)).edgeX",pip_key)=="right"
        # The same resize controller must anchor the vertical edges and
        # roll back both geometry and persisted size on cancellation.
        bottom=pip.locator(".grip-window-bottom")
        old=pip.bounding_box();g=bottom.bounding_box();x=g["x"]+g["width"]/2;y=g["y"]+g["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x,y+64,steps=8);page.mouse.up()
        page.wait_for_function("(old)=>Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().height-old.height-64)<2",arg=old)
        assert abs(pip.bounding_box()["y"]-old["y"])<2
        pg.focus();pg.press("Shift+ArrowDown")
        top=pip.locator(".grip-window-top")
        old=pip.bounding_box();g=top.bounding_box();x=g["x"]+g["width"]/2;y=g["y"]+g["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x,y-48,steps=6);page.mouse.up()
        page.wait_for_function("(old)=>Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().height-old.height-48)<2",arg=old)
        resized=pip.bounding_box()
        assert abs(resized["y"]+resized["height"]-old["y"]-old["height"])<2
        assert page.evaluate("(key)=>JSON.parse(localStorage.getItem(key)).edgeY",pip_key)=="bottom"
        old=pip.bounding_box()
        before=page.evaluate("()=>[localStorage.getItem('hypercord.layout-sizes.v1'),localStorage.getItem('hc_floating_placement_v1:u-admin:pip')]")
        g=west.bounding_box();x=g["x"]+g["width"]/2;y=g["y"]+g["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x-35,y,steps=5)
        page.wait_for_function("(old)=>document.querySelector('#demo-call-dialog').getBoundingClientRect().width>old.width+20",arg=old)
        page.keyboard.press("Escape");page.mouse.up()
        page.wait_for_function("(old)=>{const r=document.querySelector('#demo-call-dialog').getBoundingClientRect();return Math.abs(r.x-old.x)<2&&Math.abs(r.width-old.width)<2}",arg=old)
        assert page.evaluate("()=>[localStorage.getItem('hypercord.layout-sizes.v1'),localStorage.getItem('hc_floating_placement_v1:u-admin:pip')]")==before
        assert not pip.get_attribute("data-layout-resizing")
        # At a right/bottom snap the free diagonal corner is top-left.
        corner=pip.locator(".grip-window-corner")
        page.wait_for_function("document.querySelector('#demo-call-dialog').dataset.pipCorner==='nw'")
        old=pip.bounding_box();g=corner.bounding_box()
        assert g["width"]==24 and g["height"]==24
        assert abs(g["x"]-old["x"]-1)<2 and abs(g["y"]-old["y"]-1)<2
        corner.evaluate("el=>el.addEventListener('pointerdown',e=>{el.dataset.testPointer=String(e.pointerId);el.dataset.trusted=String(e.isTrusted)})")
        x=g["x"]+g["width"]/2;y=g["y"]+g["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x-32,y-24,steps=8);page.mouse.up()
        page.wait_for_function("(old)=>{const r=document.querySelector('#demo-call-dialog').getBoundingClientRect();return Math.abs(r.width-old.width-32)<2&&Math.abs(r.height-old.height-24)<2&&Math.abs(r.right-old.x-old.width)<2&&Math.abs(r.bottom-old.y-old.height)<2}",arg=old)
        assert corner.get_attribute("data-trusted")=="true"
        old=pip.bounding_box()
        before=page.evaluate("()=>[localStorage.getItem('hypercord.layout-sizes.v1'),localStorage.getItem('hc_floating_placement_v1:u-admin:pip')]")
        g=corner.bounding_box();x=g["x"]+g["width"]/2;y=g["y"]+g["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x-24,y-18,steps=6)
        page.wait_for_function("(old)=>document.querySelector('#demo-call-dialog').getBoundingClientRect().width>old.width+15",arg=old)
        page.keyboard.press("Escape");page.mouse.up()
        page.wait_for_function("(old)=>{const r=document.querySelector('#demo-call-dialog').getBoundingClientRect();return Math.abs(r.x-old.x)<2&&Math.abs(r.y-old.y)<2&&Math.abs(r.width-old.width)<2&&Math.abs(r.height-old.height)<2}",arg=old)
        assert page.evaluate("()=>[localStorage.getItem('hypercord.layout-sizes.v1'),localStorage.getItem('hc_floating_placement_v1:u-admin:pip')]")==before
        assert not pip.get_attribute("data-layout-resizing")
        # Header controls must remain reachable even with the inward corner.
        for btn in pip.locator(".modal-head button").all():
            assert btn.evaluate("el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}"),btn.get_attribute("id")
        # Every snap combination exposes the inward corner while leaving
        # header controls usable. Return to the committed bottom-right snap.
        for key,expected in (("Shift+ArrowLeft","ne"),("Shift+ArrowUp","se"),("Shift+ArrowRight","sw"),("Shift+ArrowDown","nw")):
            pg.focus();pg.press(key)
            page.wait_for_function("(expected)=>document.querySelector('#demo-call-dialog').dataset.pipCorner===expected",arg=expected)
            r=pip.bounding_box();g=corner.bounding_box()
            assert abs((g["x"]-r["x"] if expected.endswith("w") else r["x"]+r["width"]-g["x"]-g["width"])-1)<2
            assert abs((g["y"]-r["y"] if expected.startswith("n") else r["y"]+r["height"]-g["y"]-g["height"])-1)<2
            for btn in pip.locator(".modal-head button").all():
                assert btn.evaluate("el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}"),(expected,btn.get_attribute("id"))
        print("PiP trusted diagonal resize, all inward corners and atomic cancellation: PASS",flush=True)
        # Actual pointer capture loss during header drag restores position.
        head=pip.locator(".modal-head")
        head.evaluate("el=>el.addEventListener('pointerdown',e=>el.dataset.testPointer=String(e.pointerId))")
        old=pip.bounding_box();g=pg.bounding_box();x=g["x"]+g["width"]/2;y=g["y"]+g["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x-45,y-45,steps=5)
        page.wait_for_function("(old)=>{const r=document.querySelector('#demo-call-dialog').getBoundingClientRect();return Math.abs(r.x-old.x)>20&&Math.abs(r.y-old.y)>20}",arg=old)
        assert head.evaluate("el=>el.hasPointerCapture(Number(el.dataset.testPointer))")
        head.evaluate("el=>el.releasePointerCapture(Number(el.dataset.testPointer))")
        page.mouse.move(x-46,y-46);page.mouse.up()
        page.wait_for_function("(old)=>{const r=document.querySelector('#demo-call-dialog').getBoundingClientRect();return Math.abs(r.x-old.x)<2&&Math.abs(r.y-old.y)<2}",arg=old)
        assert not pip.get_attribute("data-pip-dragging")
        # Browser reload and mobile shrink restore the persisted edge and
        # clamp saved sizes to the visible viewport.
        page.reload();page.wait_for_function("typeof window.mountRC9IslandDragFixture==='function'")
        page.evaluate("window.mountRC9IslandDragFixture()")
        page.wait_for_function(snap)
        page.locator("#call-hidden-bar-expand").click()
        pip.wait_for(state="visible")
        page.wait_for_function("Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().right-innerWidth+12)<2")
        assert abs(pip.bounding_box()["width"]-old["width"])<2
        assert abs(pip.bounding_box()["height"]-old["height"])<2
        page.set_viewport_size({"width":390,"height":844})
        page.wait_for_function("()=>{const r=document.querySelector('#demo-call-dialog').getBoundingClientRect();return r.left>=11&&r.right<=innerWidth-11&&r.top>=11&&r.bottom<=innerHeight-11}")
        page.locator("#call-pip-hide").click()
        page.wait_for_function(snap)
        print("Persistent account-scoped island/PiP placement, delayed grip, anchored resizing and cancelled PiP drag: PASS",flush=True)
        handle=page.locator("#call-hidden-bar-jump")
        handle.press("Home")
        assert page.evaluate("(key)=>localStorage.getItem(key)",island_key) is None
        page.wait_for_function("document.querySelector('#call-hidden-bar').getBoundingClientRect().bottom < document.querySelector('.stage .foot').getBoundingClientRect().top")
        handle.click()
        page.wait_for_function("document.querySelector('#rc9-island-drag-fixture').dataset.returnCount==='1'")
        print("Trusted drag, lost capture, no accidental click, keyboard reset and subsequent click: PASS",flush=True)
        page.close()
        # Real Team / DM layout: another participant is active in the
        # conversation while Bob's call remains in the compact island.
        page=browser.new_page(viewport={"width":1800,"height":1000})
        page.goto(url);page.wait_for_function("typeof window.mountRC9IslandDragFixture==='function'")
        page.evaluate("window.mountRC9IslandDragFixture('u-admin',true)")
        page.wait_for_function("document.querySelector('#call-hidden-bar')?.dataset.islandPositioned==='true' && document.querySelector('#team-pane')?.hidden===false")
        island=page.locator("#call-hidden-bar");handle=page.locator("#call-hidden-bar-jump")
        footer=page.locator(".stage .foot");panel=page.locator("#team-pane")
        get_pos=lambda:island.bounding_box()
        def move_to(left,top,release=True):
            r=get_pos();h=handle.bounding_box();x=h["x"]+h["width"]/2;y=h["y"]+h["height"]/2
            page.mouse.move(x,y);page.mouse.down()
            page.mouse.move(x+left-r["x"],y+top-r["y"],steps=12)
            if release:page.mouse.up()
        def no_collision():
            return page.evaluate("""()=>{const r=document.querySelector('#call-hidden-bar').getBoundingClientRect();return ['.stage .foot','#team-pane:not([hidden])'].every(s=>{const el=document.querySelector(s);if(!el)return true;const o=el.getBoundingClientRect();return r.right+7.5<=o.left||r.left>=o.right+7.5||r.bottom+7.5<=o.top||r.top>=o.bottom+7.5;})}""")
        f=footer.bounding_box();p=panel.bounding_box();r=get_pos()
        # Within the reference 24px radius, the soft preview is closer to
        # the panel but not yet fully snapped. Release uses the raw drag.
        target=p["x"]-r["width"]-8
        move_to(target-12,p["y"]+60,False)
        preview=get_pos()
        assert target-12<preview["x"]<target,preview
        assert no_collision()
        page.mouse.up()
        page.wait_for_function("()=>{const i=document.querySelector('#call-hidden-bar').getBoundingClientRect(),p=document.querySelector('#team-pane').getBoundingClientRect();return Math.abs(i.right+8-p.left)<1}")
        assert page.evaluate("(key)=>JSON.parse(localStorage.getItem(key)).snapX",island_key)=="panel-left"
        assert no_collision()
        # The free reserve below the visible DM card is a legal position
        # beside the composer, unlike the card and composer themselves.
        f=footer.bounding_box()
        move_to(f["x"]+f["width"]+12,f["y"]+4)
        page.wait_for_function("()=>{const i=document.querySelector('#call-hidden-bar').getBoundingClientRect(),f=document.querySelector('.stage .foot').getBoundingClientRect();return Math.abs(i.left-f.right-8)<2}")
        assert page.evaluate("(key)=>JSON.parse(localStorage.getItem(key)).snapX",island_key)=="composer-right"
        assert no_collision()
        stored=page.evaluate("(key)=>localStorage.getItem(key)",island_key)
        page.set_viewport_size({"width":1024,"height":768})
        page.wait_for_function("()=>{const i=document.querySelector('#call-hidden-bar').getBoundingClientRect();return i.left>=0&&i.right<=innerWidth&&i.bottom<=innerHeight}")
        assert no_collision()
        assert page.evaluate("(key)=>localStorage.getItem(key)",island_key)==stored
        page.set_viewport_size({"width":1800,"height":1000})
        page.wait_for_function("()=>{const i=document.querySelector('#call-hidden-bar').getBoundingClientRect(),f=document.querySelector('.stage .foot').getBoundingClientRect();return Math.abs(i.left-f.right-8)<2}")
        assert no_collision()
        assert page.evaluate("(key)=>localStorage.getItem(key)",island_key)==stored
        page.reload();page.wait_for_function("typeof window.mountRC9IslandDragFixture==='function'")
        page.evaluate("window.mountRC9IslandDragFixture('u-admin',true)")
        page.wait_for_function("()=>{const i=document.querySelector('#call-hidden-bar')?.getBoundingClientRect(),f=document.querySelector('.stage .foot')?.getBoundingClientRect();return i&&f&&Math.abs(i.left-f.right-8)<2}")
        assert no_collision()
        print("Real wide DM layout: soft panel magnet, composer-side snap, safe resize and reload: PASS",flush=True)
        page.close()
        # A vertical keyboard move in a narrow viewport must not commit
        # the transiently clamped horizontal coordinate.
        page=browser.new_page(viewport={"width":1800,"height":1000})
        page.goto(url);page.wait_for_function("typeof window.mountRC9IslandDragFixture==='function'")
        page.evaluate("(key)=>localStorage.setItem(key,JSON.stringify({x:650,y:240,edgeX:null,edgeY:null}))",island_key)
        page.evaluate("window.mountRC9IslandDragFixture()")
        local_x="()=>{const r=document.querySelector('#call-hidden-bar')?.getBoundingClientRect(),s=document.querySelector('.stage')?.getBoundingClientRect();return r&&s?r.left-s.left:-1}"
        page.wait_for_function("Math.abs(("+local_x+")()-650)<2")
        page.set_viewport_size({"width":390,"height":844})
        page.wait_for_function("("+local_x+")()<350")
        page.locator("#call-hidden-bar-jump").press("ArrowDown")
        saved=page.evaluate("(key)=>JSON.parse(localStorage.getItem(key))",island_key)
        assert saved["x"]==650 and saved["y"]!=240,saved
        page.set_viewport_size({"width":1800,"height":1000})
        page.wait_for_function("Math.abs(("+local_x+")()-650)<2")
        print("Keyboard vertical move preserves constrained horizontal placement: PASS",flush=True)
        page.close()
        # A horizontal resize/keyboard move in a reduced viewport must
        # not replace a free saved vertical position with a bottom snap.
        page=browser.new_page(viewport={"width":1366,"height":900},reduced_motion="reduce")
        page.goto(url);page.wait_for_function("typeof window.mountRC9IslandDragFixture==='function'")
        page.evaluate("""key=>{
          localStorage.setItem(key,JSON.stringify({x:300,y:500,edgeX:null,edgeY:null}));
          localStorage.setItem('hypercord.layout-sizes.v1',JSON.stringify({'demo-call-dialog.width':340,'demo-call-dialog.height':260}));
        }""",pip_key)
        page.evaluate("window.mountRC9IslandDragFixture()")
        page.wait_for_function("document.querySelector('#call-hidden-bar')?.dataset.islandPositioned==='true'")
        page.locator("#call-hidden-bar-expand").click()
        pip=page.locator("#demo-call-dialog");pg=pip.locator("#pip-grip")
        page.wait_for_function("Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().top-500)<2")
        page.set_viewport_size({"width":1366,"height":650})
        page.wait_for_function("Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().bottom-innerHeight+12)<2")
        east=pip.locator(".grip-window-east")
        old=pip.bounding_box();g=east.bounding_box();x=g["x"]+g["width"]/2;y=g["y"]+g["height"]/2
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+40,y,steps=8)
        page.wait_for_function("(old)=>Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().width-old.width-40)<2",arg=old)
        page.mouse.up()
        saved=page.evaluate("(key)=>JSON.parse(localStorage.getItem(key))",pip_key)
        assert saved["y"]==500 and saved["edgeY"] is None,("Untouched PiP Y lost during width resize",saved)
        pg.press("ArrowRight")
        saved=page.evaluate("(key)=>JSON.parse(localStorage.getItem(key))",pip_key)
        assert saved["y"]==500 and saved["edgeY"] is None,("Untouched PiP Y lost during keyboard movement",saved)
        page.set_viewport_size({"width":1366,"height":900})
        page.wait_for_function("Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().top-500)<2")
        # Symmetric check: vertical resize while the free X is constrained.
        pg.press("Shift+ArrowLeft")
        for _ in range(40):pg.press("ArrowRight")
        saved=page.evaluate("(key)=>JSON.parse(localStorage.getItem(key))",pip_key)
        assert saved["x"]>500 and saved["edgeX"] is None,saved
        page.set_viewport_size({"width":768,"height":900})
        page.wait_for_function("Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().right-innerWidth+12)<2")
        pip.locator(".grip-window-bottom").press("ArrowUp")
        next_saved=page.evaluate("(key)=>JSON.parse(localStorage.getItem(key))",pip_key)
        assert next_saved["x"]==saved["x"] and next_saved["edgeX"] is None,("Untouched PiP X lost during height resize",next_saved)
        page.set_viewport_size({"width":1366,"height":900})
        page.wait_for_function("x=>Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().left-x)<2",arg=saved["x"])
        # Cancelling an actual header drag after a viewport expansion must
        # restore the saved right/bottom affinity, not stale painted pixels.
        pg.press("Shift+ArrowRight");pg.press("Shift+ArrowDown")
        head=pip.locator(".modal-head")
        head.evaluate("el=>el.addEventListener('pointerdown',e=>el.dataset.testPointer=String(e.pointerId))")
        old=pip.bounding_box();g=pg.bounding_box();x=g["x"]+g["width"]/2;y=g["y"]+g["height"]/2
        saved=page.evaluate("(key)=>localStorage.getItem(key)",pip_key)
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x-60,y-45,steps=6)
        page.wait_for_function("(old)=>Math.abs(document.querySelector('#demo-call-dialog').getBoundingClientRect().left-old.x)>30",arg=old)
        assert head.evaluate("el=>el.hasPointerCapture(Number(el.dataset.testPointer))")
        page.set_viewport_size({"width":1600,"height":1000})
        # Process the actual resize while capture is still held.
        page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
        head.evaluate("el=>el.releasePointerCapture(Number(el.dataset.testPointer))")
        page.mouse.move(x-61,y-46);page.mouse.up()
        page.wait_for_function("()=>{const r=document.querySelector('#demo-call-dialog').getBoundingClientRect();return Math.abs(r.right-innerWidth+12)<2&&Math.abs(r.bottom-innerHeight+12)<2}",timeout=3000)
        assert page.evaluate("(key)=>localStorage.getItem(key)",pip_key)==saved
        assert not pip.get_attribute("data-pip-dragging")
        print("PiP axis-local resize/move, constrained free position and viewport-change cancellation: PASS",flush=True)
        page.close();browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
