"""Rendered RC9 shell comparison; supply the approved private HTML outside Git.

Build client flows first. Saves screenshots and measured geometry, not a
pixel-diff assertion: the prototype and application have different data.
"""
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
assert (dist / "signed-widget-test-theme.css").is_file(), "Build the client-flow fixture first"


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(dist)))
thread = Thread(target=server.serve_forever, daemon=True)
thread.start()
url = f"http://127.0.0.1:{server.server_port}/"

measure = """() => {
  const root = document.querySelector('#rc9-visual-workspace') || document;
  const selectors = ['.rail','.sidebar','.brand','.nav-scroll','.stage','.top',
    '.scroll','#messages','#composer','#draft','.send','#team-pane',
    '.foot','#hc-typing-strip','.top .tools','#chat-tools-group','#members-toggle','#chat-search','#more-tools>summary',
    '#channels .nav-item','#direct-list .nav-item'];
  return Object.fromEntries(selectors.map(s => {
    const e = root.querySelector(s);
    if (!e) throw Error("Missing rendered RC9 surface: " + s);
    const b = e.getBoundingClientRect(), c = getComputedStyle(e);
    return [s,{x:b.x,y:b.y,w:b.width,h:b.height,display:c.display,
      background:c.backgroundColor,color:c.color,padding:c.padding,
      font:c.fontFamily,size:c.fontSize,radius:c.borderRadius}];
  }));
}"""
metrics = {}
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for width, height in ((1366, 900), (1024, 768), (390, 844)):
            snapshots = {}
            for kind in ("reference", "product"):
                page = browser.new_page(viewport={"width": width, "height": height},
                                        device_scale_factor=1, reduced_motion="reduce")
                # The demo contains simulated data; never allow it to contact
                # external services or run in a user's real browser profile.
                if kind == "reference":
                    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith("file:") else route.abort())
                    page.goto(reference.as_uri())
                    page.wait_for_function("!document.documentElement.hasAttribute('data-hc-booting') && !document.querySelector('.shell').inert")
                else:
                    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(url) else route.abort())
                    page.goto(url)
                    page.wait_for_function("typeof window.mountRC9VisualWorkspace==='function'")
                    page.evaluate("async()=>{window.rc9VisualControls=await window.mountRC9VisualWorkspace()}")
                    page.wait_for_function("!!document.querySelector('#rc9-visual-workspace .entry')")
                    page.evaluate("()=>{const el=document.querySelector('#rc9-visual-workspace .scroll');el.scrollTop=el.scrollHeight}")
                # Compare both indicator states on matching views. The
                # reference's fixture event is only used in the isolated
                # reference page; product activity uses the actual hook.
                set_typing = (
                    "(active)=>window.dispatchEvent(new CustomEvent('hc-typing',{detail:{view:'общий',username:'nexxrt',active}}))"
                    if kind == "reference" else
                    "(active)=>window.rc9VisualControls.typing('general','visual-1',active)"
                )
                page.evaluate(set_typing, True)
                page.wait_for_function("document.querySelector('#hc-typing-live').textContent==='nexxrt печатает…'")
                page.screenshot(path=str(output / f"{kind}-{width}-typing.png"), animations="disabled")
                page.evaluate(set_typing, False)
                page.wait_for_function("document.querySelector('#hc-typing-live').textContent===''")
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                page.screenshot(path=str(output / f"{kind}-{width}.png"), animations="disabled")
                snapshots[kind] = page.evaluate(measure)
                if width <= 760:
                    page.locator(".open-nav").click()
                    page.wait_for_function("document.querySelector('.shell').classList.contains('nav-open')")
                    page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                    page.screenshot(path=str(output / f"{kind}-{width}-nav.png"), animations="disabled")
                    snapshots[kind + "-nav"] = page.evaluate(measure)
                # Compare the populated voice room and DM avatar geometry
                # using matching names and occupancy, not the mock data model.
                room = page.locator(".voice-room").first
                join = room.locator("[data-voice-join]")
                expand = room.locator(".voice-expand")
                stack = room.locator(".voice-stack")
                voice_metrics = """el=>{
                  const box=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}};
                  const h=el.querySelector('.voice-room-head'),s=el.querySelector('.voice-stack');
                  return {head:box(h),join:box(h.querySelector('[data-voice-join]')),expand:box(h.querySelector('.voice-expand')),
                    stack:s?box(s):null,row:el.querySelector('.voice-detail-item')?box(el.querySelector('.voice-detail-item')):null,
                    avatar:box(document.querySelector('#direct-list .member-avatar')),color:getComputedStyle(h.querySelector('[data-voice-join]>svg')).color};
                }"""
                room.scroll_into_view_if_needed()
                collapsed = room.evaluate(voice_metrics)
                assert join.get_attribute("data-occupied") == "true"
                assert stack.locator(".voice-avatar").count() == 5
                if kind == "product":
                    # Stack is within the row and avatar pointer interaction
                    # must not join/select the room.
                    assert collapsed["stack"]["y"] + collapsed["stack"]["h"] <= collapsed["head"]["y"] + collapsed["head"]["h"] + 1
                    target = stack.locator(".voice-context-avatar").first
                    target.click(button="right")
                    page.wait_for_function("!!document.querySelector('#ctx-menu:not([hidden])')")
                    page.keyboard.press("Escape")
                    page.wait_for_function("!document.querySelector('#ctx-menu:not([hidden])')")
                    assert page.evaluate("window.rc9VisualControls.actions.length") == 0
                expand.click()
                page.wait_for_function("document.querySelector('.voice-room .voice-expand').getAttribute('aria-expanded')==='true'")
                assert room.locator(".voice-detail-item").count() == 8
                expanded = room.evaluate(voice_metrics)
                page.screenshot(path=str(output / f"{kind}-{width}-voice-expanded.png"), animations="disabled")
                if kind == "product":
                    assert room.locator(".voice-detail-status").nth(1).locator("span").count() == 3
                    assert room.locator(".voice-detail-name").nth(1).evaluate("el=>el.scrollWidth>=el.clientWidth")
                    assert expand.get_attribute("aria-controls") == room.locator(".voice-detail-list").get_attribute("id")
                    assert page.evaluate("window.rc9VisualControls.actions.length") == 0
                expand.click()
                page.wait_for_function("document.querySelector('.voice-room .voice-expand').getAttribute('aria-expanded')==='false'")
                snapshots[kind+"-voice"] = {"collapsed":collapsed,"expanded":expanded}
                if kind == "product":
                    page.evaluate("window.rc9VisualControls.voiceCount(8)")
                    page.wait_for_function("document.querySelector('.voice-more')?.textContent==='+3'")
                    more_people = room.locator(".voice-more")
                    more_people.click()
                    page.wait_for_function("document.querySelector('#voice-dialog').open")
                    assert page.locator("#voice-dialog-list li").count() == 8
                    page.locator("#voice-dialog button.x").click()
                    page.wait_for_function("!document.querySelector('#voice-dialog').open")
                    assert page.evaluate("window.rc9VisualControls.actions.length") == 0
                    if width == 1366:
                        nav_grip = page.locator(".grip-nav")
                        nav_grip.focus()
                        for _ in range(10):
                            nav_grip.press("ArrowLeft")
                        page.wait_for_function("document.querySelector('.sidebar').offsetWidth<=182")
                        # Actual overflow control must remain independently
                        # hittable when all five avatars are displayed.
                        assert more_people.evaluate("el=>{const r=el.getBoundingClientRect(),b=el.closest('.voice-room').querySelector('.voice-expand').getBoundingClientRect();return r.right<=b.left+1&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}")
                        nav_grip.press("Home")
                        page.wait_for_function("document.querySelector('.sidebar').offsetWidth===238")
                    page.evaluate("window.rc9VisualControls.voiceCount(3)")
                    page.wait_for_function("!document.querySelector('.voice-more')")
                    dm = page.locator('#direct-list [data-view="dm:visual-1"]')
                    assert dm.locator(".nav-subtitle-text").text_content() == "Чек-лист.txt"
                    assert page.locator("#direct-list .nav-item").count() == 14
                    # Distinguish an existing DM from contact discovery.
                    dm.click()
                    page.wait_for_function("window.rc9VisualControls.actions.includes('select:dm-0')")
                    page.wait_for_function("document.querySelector('#peer').textContent==='nexxrt'")
                    if width <= 760:
                        page.locator(".open-nav").click()
                        page.wait_for_function("document.querySelector('.shell').classList.contains('nav-open')")
                    page.locator('#direct-list [data-view="dm:visual-3"]').click()
                    assert page.evaluate("window.rc9VisualControls.actions.includes('create:visual-3')")
                    page.evaluate("window.rc9VisualControls.select('general')")
                    page.wait_for_function("document.querySelector('#peer').textContent==='общий'")
                    if width <= 760:
                        page.locator(".open-nav").click()
                        page.wait_for_function("document.querySelector('.shell').classList.contains('nav-open')")
                if width <= 760:
                    page.locator(".overlay").click(position={"x": width - 15, "y": height / 2})
                    page.wait_for_function("!document.querySelector('.shell').classList.contains('nav-open')")
                if kind == "product":
                    # A real input action opens each dialog and returns
                    # focus to a visible trigger. No duplicated pinned control.
                    more = page.locator("#more-tools")
                    summary = more.locator("summary")
                    pins = page.locator("#ctx-pins-button")
                    assert pins.count() == 1
                    assert pins.evaluate("el=>el.parentElement.id") == ("more-menu" if width <= 440 else "chat-tools-group")
                    if width <= 440:
                        assert not pins.is_visible()
                        summary.press("Enter")
                        assert pins.is_visible()
                    pins.click()
                    page.wait_for_function("document.querySelector('#ctx-sheet').open")
                    assert not more.evaluate("el=>el.open")
                    page.locator("#ctx-sheet button.x").click()
                    page.wait_for_function("!document.querySelector('#ctx-sheet').open")
                    expected_focus = "#more-tools>summary" if width <= 440 else "#ctx-pins-button"
                    page.wait_for_function("(s)=>document.activeElement.matches(s)", arg=expected_focus)
                    summary.click()
                    page.locator("#chat-more-palette").click()
                    page.wait_for_function("document.querySelector('#palette-dialog').open")
                    page.keyboard.press("Escape")
                    page.wait_for_function("!document.querySelector('#palette-dialog').open")
                    page.wait_for_function("document.activeElement.matches('#more-tools>summary')")
                    summary.press("Enter")
                    page.locator("#chat-more-palette").focus()
                    page.keyboard.press("Escape")
                    assert not more.evaluate("el=>el.open")
                    assert summary.evaluate("el=>el===document.activeElement")
                    summary.click()
                    page.keyboard.press("Control+k")
                    page.wait_for_function("document.querySelector('#palette-dialog').open")
                    assert not more.evaluate("el=>el.open")
                    page.keyboard.press("Escape")
                    page.wait_for_function("!document.querySelector('#palette-dialog').open")
                    page.wait_for_function("document.activeElement.matches('#more-tools>summary')")
                    summary.click()
                    page.locator("#draft").click()
                    assert not more.evaluate("el=>el.open")
                    page.locator("#chat-search").click()
                    page.wait_for_function("document.querySelector('#message-search-dialog').open")
                    page.keyboard.press("Escape")
                    page.wait_for_function("!document.querySelector('#message-search-dialog').open")
                    # The actual typing hook drives channel-specific status.
                    # All feed dimensions and scroll offsets must remain
                    # unchanged at bottom and while reading older history.
                    typing = page.locator("#hc-typing-strip")
                    live = page.locator("#hc-typing-live")
                    feed = page.locator(".stage .scroll")
                    measure_feed = "el=>[el.clientHeight,el.scrollHeight,el.scrollTop,document.querySelector('#composer').getBoundingClientRect().top]"
                    assert typing.evaluate("el=>el.offsetHeight") == 22
                    assert not typing.is_visible()
                    assert live.get_attribute("aria-live") == "polite"
                    assert live.text_content() == ""
                    for at_bottom in (True, False):
                        feed.evaluate("el=>el.scrollTop=el.scrollHeight" if at_bottom else "el=>el.scrollTop=150")
                        page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                        initial = feed.evaluate(measure_feed)
                        page.evaluate("window.rc9VisualControls.typing('general','visual-1',true)")
                        page.wait_for_function("document.querySelector('#hc-typing-live').textContent==='nexxrt печатает…'")
                        assert typing.is_visible()
                        assert feed.evaluate(measure_feed) == initial
                        assert typing.locator("i").first.evaluate("el=>getComputedStyle(el).animationName") == "none"
                        page.evaluate("window.rc9VisualControls.typing('general','visual-2',true)")
                        page.wait_for_function("document.querySelector('#hc-typing-live').textContent.includes('tester')")
                        assert feed.evaluate(measure_feed) == initial
                        page.evaluate("window.rc9VisualControls.typing('general','visual-1',false);window.rc9VisualControls.typing('general','visual-2',false)")
                        page.wait_for_function("document.querySelector('#hc-typing-live').textContent===''")
                        assert not typing.is_visible()
                        assert feed.evaluate(measure_feed) == initial
                    page.evaluate("window.rc9VisualControls.typing('dm-0','visual-1',true);window.rc9VisualControls.typing('general','u-admin',true)")
                    page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                    assert live.text_content() == ""
                    page.evaluate("window.rc9VisualControls.select('dm-0')")
                    page.wait_for_function("document.querySelector('#hc-typing-live').textContent==='nexxrt печатает…'")
                    page.evaluate("window.rc9VisualControls.select('general')")
                    page.wait_for_function("document.querySelector('#hc-typing-live').textContent===''")
                    if width == 1366:
                        # Exercise the existing real TTL in a normal-motion
                        # browser; the indicator must expire without input.
                        page.emulate_media(reduced_motion="no-preference")
                        feed.evaluate("el=>el.scrollTo({top:150,behavior:'instant'})")
                        page.wait_for_function("document.querySelector('.stage .scroll').scrollTop===150")
                        page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
                        initial = feed.evaluate(measure_feed)
                        page.evaluate("window.rc9VisualControls.typing('general','visual-3',true)")
                        page.wait_for_function("document.querySelector('#hc-typing-live').textContent==='atlas_01 печатает…'")
                        assert typing.locator("i").first.evaluate("el=>getComputedStyle(el).animationName") == "hcTypingBounce"
                        page.wait_for_function("document.querySelector('#hc-typing-live').textContent===''", timeout=8000)
                        page.wait_for_function("getComputedStyle(document.querySelector('#hc-typing-strip')).visibility==='hidden'")
                        after = feed.evaluate(measure_feed)
                        assert after == initial, ("normal-motion expiry changed feed", initial, after)
                        page.emulate_media(reduced_motion="reduce")
                    # Boundary transition relocates the single action.
                    if width == 390:
                        page.set_viewport_size({"width":441,"height":height})
                        page.wait_for_function("document.querySelector('#ctx-pins-button').parentElement.id==='chat-tools-group'")
                        pins.focus()
                        page.set_viewport_size({"width":440,"height":height})
                        page.wait_for_function("document.querySelector('#ctx-pins-button').parentElement.id==='more-menu'")
                        assert summary.evaluate("el=>el===document.activeElement")
                        assert pins.count()==1 and not pins.is_visible()
                        page.set_viewport_size({"width":width,"height":height})
                    draft = page.locator("#draft")
                    send = page.locator("#composer .send")
                    assert send.is_disabled()
                    draft.fill("Проверка активной кнопки")
                    assert send.is_enabled()
                    assert send.evaluate("el=>getComputedStyle(el).backgroundColor") == "rgb(213, 213, 213)"
                    assert send.evaluate("el=>getComputedStyle(el.querySelector('svg')).color") == "rgb(23, 23, 23)"
                    draft.clear()
                    assert send.is_disabled()
                    if width == 1366:
                        grip = page.locator(".grip-roster")
                        grip.focus()
                        grip.press("ArrowRight")
                        page.wait_for_function("document.querySelector('#team-pane').offsetWidth < 302")
                        grip.press("Home")
                        page.wait_for_function("document.querySelector('#team-pane').offsetWidth === 302")
                page.close()
            a, b = snapshots["reference"], snapshots["product"]
            for selector in (".rail", ".sidebar", ".stage", ".top", "#composer", "#draft", ".send", "#team-pane", ".foot", ".scroll", "#hc-typing-strip", ".top .tools", "#chat-tools-group", "#members-toggle", "#chat-search", "#more-tools>summary"):
                # The composer has real feature/typing affordances that can
                # alter vertical feed space; compare shared surface dimensions.
                for field in ("w", "h"):
                    assert abs(a[selector][field] - b[selector][field]) <= 1, (width, selector, field, a[selector], b[selector])
            assert a[".sidebar"]["background"] == b[".sidebar"]["background"]
            assert a["#messages"]["padding"] == b["#messages"]["padding"]
            assert a[".send"]["background"] == b[".send"]["background"]
            assert a[".send"]["color"] == b[".send"]["color"]
            nav_a = snapshots.get("reference-nav", a)
            nav_b = snapshots.get("product-nav", b)
            assert nav_a[".nav-scroll"]["padding"] == nav_b[".nav-scroll"]["padding"]
            for selector in ("#channels .nav-item", "#direct-list .nav-item"):
                assert abs(nav_a[selector]["h"] - nav_b[selector]["h"]) <= 1, (width, selector, nav_a[selector], nav_b[selector])
                assert nav_a[selector]["size"] == nav_b[selector]["size"]
            for state in ("collapsed","expanded"):
                va=snapshots["reference-voice"][state]
                vb=snapshots["product-voice"][state]
                for part in ("head","join","expand","avatar"):
                    for axis in ("w","h"):
                        assert abs(va[part][axis]-vb[part][axis])<=1,(width,state,part,axis,va[part],vb[part])
                assert va["color"]==vb["color"]
                if state=="expanded":
                    assert abs(va["row"]["h"]-vb["row"]["h"])<=1,(width,va["row"],vb["row"])
            metrics[str(width)] = snapshots
            print(f"{width}x{height}: shared shell/chrome geometry, nav rows, typing and actions match", flush=True)
        browser.close()
finally:
    server.shutdown()
    server.server_close()
    thread.join()
    (output / "geometry.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2))
