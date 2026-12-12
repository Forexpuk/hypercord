"""Trusted browser gestures for the independent incoming-call notification."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright

DIST = Path(__file__).resolve().parents[2] / ".e2e-client-flows"
assert (DIST / "signed-widget-test-theme.css").is_file()
class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args): pass
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(DIST)))
thread = Thread(target=server.serve_forever, daemon=True)
thread.start()
url = f"http://127.0.0.1:{server.server_port}/"
key = "hc_floating_placement_v1:u-admin:incoming"
active_key = "hc_floating_placement_v1:u-admin:island"
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for w,h in ((1366,900),(1024,768),(390,844)):
            page = browser.new_page(viewport={"width":w,"height":h})
            def mount(account="u-admin", reload=False):
                if reload: page.reload()
                else: page.goto(url)
                page.wait_for_function("typeof window.mountRC9IncomingDragFixture==='function'")
                page.evaluate("(account)=>window.mountRC9IncomingDragFixture(account)",account)
                page.locator("#call-incoming-move").wait_for(state="visible")
                page.wait_for_function("document.querySelector('.call-incoming-overlay')?.style.left.endsWith('px')")
            mount()
            incoming=page.locator(".call-incoming-overlay")
            mover=page.locator("#call-incoming-move")
            fixture=page.locator("#rc9-incoming-drag-fixture")
            def stored(): return page.evaluate("(key)=>localStorage.getItem(key)",key)
            def no_actions():
                return not any(fixture.get_attribute("data-"+a) for a in ("accepted","declined","hangup"))
            def bottom():
                page.wait_for_function("""()=>{const r=document.querySelector('.call-incoming-overlay')?.getBoundingClientRect(),f=document.querySelector('.stage .foot')?.getBoundingClientRect();return r&&f&&Math.abs(r.bottom+8-f.top)<2}""")
            def begin(dx,dy):
                m=mover.bounding_box()
                x=m["x"]+m["width"]/2;y=m["y"]+m["height"]/2
                page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+dx,y+dy,steps=10)
                return x+dx,y+dy
            def listen():
                mover.evaluate("el=>el.addEventListener('pointerdown',e=>{el.dataset.testPointer=String(e.pointerId);el.dataset.trusted=String(e.isTrusted)})")
            listen()
            initial=incoming.bounding_box();foot=page.locator(".stage .foot").bounding_box()
            begin(0,foot["y"]-initial["y"]-initial["height"]-14)
            page.mouse.up();bottom()
            assert mover.get_attribute("data-trusted")=="true"
            assert no_actions()
            assert page.evaluate("(key)=>JSON.parse(localStorage.getItem(key)).snapY",key)=="bottom"
            assert page.evaluate("(key)=>localStorage.getItem(key)",active_key) is None
            committed=stored()
            assert committed
            begin(-20,-70)
            mover.evaluate("el=>el.releasePointerCapture(Number(el.dataset.testPointer))")
            page.mouse.move(20,100);page.mouse.up()
            bottom()
            assert stored()==committed and no_actions()
            assert not incoming.get_attribute("data-island-dragging")
            begin(-20,-90)
            page.keyboard.press("Escape");page.mouse.up()
            bottom()
            assert stored()==committed and no_actions()
            # A different offer arriving during the gesture must not
            # inherit its unfinished motion or activate an action.
            begin(-20,-70)
            page.locator("#incoming-test-replace").evaluate("el=>el.click()")
            page.wait_for_function("!document.querySelector('.call-incoming-overlay')?.hasAttribute('data-island-dragging')")
            page.mouse.up();bottom()
            assert stored()==committed and no_actions()
            mount(reload=True);bottom()
            assert stored()==committed
            mount("another-account",reload=True)
            assert incoming.bounding_box()["y"] < foot["y"]-100
            assert page.evaluate("localStorage.getItem('hc_floating_placement_v1:another-account:incoming')") is None
            mount(reload=True);bottom()
            page.locator("#incoming-test-active").click()
            active=page.locator("#call-hidden-bar")
            active.wait_for(state="visible")
            page.wait_for_function("document.querySelector('.call-incoming-overlay')?.dataset.expanded==='true'")
            def apart():
                return page.evaluate("""()=>{const r=document.querySelector('.call-incoming-overlay')?.getBoundingClientRect(),a=document.querySelector('#call-hidden-bar')?.getBoundingClientRect();return r&&a&&(r.right+7.5<=a.left||r.left>=a.right+7.5||r.bottom+7.5<=a.top||r.top>=a.bottom+7.5)}""")
            # Move the existing active call to the stored incoming edge.
            # The incoming offer must yield without modifying either call.
            page.locator("#call-hidden-bar-jump").press("Shift+ArrowDown")
            page.wait_for_function("""()=>{const r=document.querySelector('.call-incoming-overlay')?.getBoundingClientRect(),a=document.querySelector('#call-hidden-bar')?.getBoundingClientRect();return r&&a&&(r.right+7.5<=a.left||r.left>=a.right+7.5||r.bottom+7.5<=a.top||r.top>=a.bottom+7.5)}""")
            assert apart() and stored()==committed and no_actions()
            # A floating PiP is also an obstacle; open it explicitly.
            page.locator("#call-hidden-bar-expand").click()
            pip=page.locator("#demo-call-dialog")
            pip.wait_for(state="visible")
            try:
                page.wait_for_function("""()=>{const r=document.querySelector('.call-incoming-overlay')?.getBoundingClientRect(),a=document.querySelector('#demo-call-dialog[open]')?.getBoundingClientRect();return r&&a&&(r.right+7.5<=a.left||r.left>=a.right+7.5||r.bottom+7.5<=a.top||r.top>=a.bottom+7.5)}""",timeout=5000)
            except Exception:
                print("Collision diagnostic",w,h,page.evaluate("""()=>{const rect=s=>document.querySelector(s)?.getBoundingClientRect().toJSON();return{incoming:rect('.call-incoming-overlay'),pip:rect('#demo-call-dialog'),foot:rect('.stage .foot'),stage:rect('.stage'),feed:rect('.stage .scroll'),styles:document.querySelector('#demo-call-dialog')?.style.cssText,saved:localStorage.getItem('hypercord.layout-sizes.v1')}}"""),flush=True)
                raise
            assert stored()==committed and no_actions()
            if w==390:
                # Translate is a visual-only transition: ResizeObserver
                # does not fire. Returning to the original position must
                # reconcile the final obstacle rect, not the initial frame.
                pip.evaluate("el=>el.style.translate='0px 12px'")
                page.wait_for_function("getComputedStyle(document.querySelector('#demo-call-dialog')).translate==='0px 12px'")
                pip.evaluate("""el=>new Promise(resolve=>{
                    const end=e=>{if(e.target===el&&e.propertyName==='translate'){el.removeEventListener('transitionend',end);resolve();}};
                    el.addEventListener('transitionend',end);el.style.translate='0px 0px';
                })""")
                page.wait_for_function("""()=>{const r=document.querySelector('.call-incoming-overlay').getBoundingClientRect(),a=document.querySelector('#demo-call-dialog').getBoundingClientRect();return r.bottom+7.5<=a.top||r.top>=a.bottom+7.5}""",timeout=5000)
                assert stored()==committed and no_actions()
            for button in incoming.locator("button").all():
                assert button.evaluate("el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}")
            incoming.locator(".call-incoming-reject").click()
            page.wait_for_function("!document.querySelector('.call-incoming-overlay')")
            assert fixture.get_attribute("data-declined")=="true"
            assert not fixture.get_attribute("data-hangup") and not fixture.get_attribute("data-accepted")
            assert pip.is_visible()
            print(f"Chromium {w}x{h}: trusted incoming drag/cancel, replacement, reload, account isolation, active/PiP avoidance and decline PASS",flush=True)
            page.close()
        # A visible active call is a real obstacle for the incoming card.
        # Move it into the middle of the stage, then traverse its occupied
        # vertical interval using only trusted arrow-key events.
        page=browser.new_page(viewport={"width":1366,"height":900},reduced_motion="reduce")
        page.goto(url)
        page.wait_for_function("typeof window.mountRC9IncomingDragFixture==='function'")
        page.evaluate("window.mountRC9IncomingDragFixture()")
        mover=page.locator("#call-incoming-move")
        mover.wait_for(state="visible")
        page.locator("#incoming-test-active").click()
        active=page.locator("#call-hidden-bar")
        active.wait_for(state="visible")
        active_move=page.locator("#call-hidden-bar-jump")
        active_move.press("Home")
        for _ in range(18):
            active_move.press("ArrowDown")
        incoming=page.locator(".call-incoming-overlay")
        mover.press("Home")
        a=active.bounding_box()
        r=incoming.bounding_box()
        assert r["y"]>=a["y"]+a["height"]+7.5 and r["x"]<a["x"]+a["width"] and a["x"]<r["x"]+r["width"],(a,r)
        initial_x=r["x"]
        previous_y=r["y"]
        crossed=False
        for _ in range(50):
            mover.press("ArrowUp")
            r=incoming.bounding_box()
            assert abs(r["x"]-initial_x)<1,(a,r)
            assert r["y"]<=previous_y+0.1,(previous_y,r)
            assert r["y"]>=a["y"]+a["height"]+7.5 or r["y"]+r["height"]+7.5<=a["y"],(a,r)
            if r["y"]+r["height"]+7.5<=a["y"]:
                crossed=True
                break
            previous_y=r["y"]
        assert crossed,("Keyboard movement remained trapped below active island",a,r)
        assert mover.evaluate("el=>el===document.activeElement")
        assert not any(page.locator("#rc9-incoming-drag-fixture").get_attribute("data-"+action) for action in ("accepted","declined","hangup"))
        print("Chromium trusted ArrowUp traverses active call obstacle without activating either call PASS",flush=True)
        page.close()
        browser.close()
finally:
    server.shutdown();server.server_close();thread.join()
