"""Real Chromium layout regression for RC9 scrollbars (requires Python Playwright)."""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
STYLE = ROOT / 'src/styles/hypercord-template.css'
HTML = '''<main class="shell"><div class="sidebar"><div class="nav-scroll" tabindex="0"><div class="content"></div></div></div><div class="stage"><div class="scroll" tabindex="0"><div class="content"></div></div></div></main><dialog open class="studio-window" data-layout-window><section class="modal"><div class="content"></div></section></dialog>'''
FIXTURE = '''.shell{height:240px;display:flex;gap:40px;padding:20px}.sidebar,.stage{display:block;width:220px;overflow:visible}dialog.studio-window[open]{position:static;margin:20px;width:220px;max-height:200px}.nav-scroll,.scroll,dialog.studio-window[data-layout-window]>.modal{width:180px;height:100px;max-height:100px;overflow:scroll;box-sizing:content-box;border:0;padding:0;scroll-behavior:auto}.content{width:360px;height:500px}'''

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=False, args=['--disable-features=OverlayScrollbar,OverlayScrollbars'])
    page = browser.new_page(viewport={'width': 1000, 'height': 800})
    page.set_default_timeout(5000)
    page.set_content(HTML)
    page.add_style_tag(content=STYLE.read_text())
    page.add_style_tag(content=FIXTURE)
    for selector in ('.nav-scroll', '.scroll', 'dialog .modal'):
        item = page.locator(selector)
        result = item.evaluate('''el => { const s = getComputedStyle(el), bar = getComputedStyle(el, '::-webkit-scrollbar'), button = getComputedStyle(el, '::-webkit-scrollbar-button'); return {standard:s.scrollbarWidth, color:s.scrollbarColor, width:parseFloat(bar.width), height:parseFloat(bar.height), button:button.display, gutter:el.offsetWidth-el.clientWidth}; }''')
        print(selector, result, flush=True)
        assert result['standard'] == 'auto', result
        assert result['color'] == 'auto', result
        assert result['width'] == 5 and result['height'] == 5, result
        assert result['button'] == 'none', result
        assert result['gutter'] == 5, result
        idle = item.evaluate("el => getComputedStyle(el, '::-webkit-scrollbar-thumb').backgroundColor")
        assert idle == 'rgba(0, 0, 0, 0)', idle
        item.evaluate("el => el.classList.add('is-scrolling')")
        page.wait_for_function("s => getComputedStyle(document.querySelector(s), '::-webkit-scrollbar-thumb').backgroundColor !== 'rgba(0, 0, 0, 0)'", arg=selector)
        item.hover()
        page.mouse.wheel(0, 100)
        page.wait_for_function('(s) => document.querySelector(s).scrollTop > 0', arg=selector)
    # The custom rules must not replace the standard high-contrast fallback.
    page.emulate_media(forced_colors='active')
    assert page.locator('.scroll').evaluate("el => getComputedStyle(el).scrollbarWidth") == 'thin'
    assert page.locator('.scroll').evaluate("el => getComputedStyle(el, '::-webkit-scrollbar').width") == '7px'
    assert page.locator('.scroll').evaluate("el => getComputedStyle(el, '::-webkit-scrollbar-button').display") != 'none'
    page.emulate_media(forced_colors='none')
    page.evaluate("document.body.insertAdjacentHTML('beforeend', '<div class=\"ctx-menu\" style=\"width:180px;height:100px;overflow:scroll\"><div class=\"content\"></div></div>')")
    assert page.locator('.ctx-menu').evaluate("el => getComputedStyle(el, '::-webkit-scrollbar-button').display") == 'none'
    assert page.locator('.ctx-menu').evaluate("el => getComputedStyle(el, '::-webkit-scrollbar').width") == '5px'
    browser.close()
print('RC9 scrollbar regression: PASS')
