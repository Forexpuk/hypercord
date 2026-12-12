"""Run RC9 product-component regressions in the installed Linux WebKitGTK.

First build the fixture with web's test:e2e:client-flows. Run with the system
Python (PyGObject, GTK 3 and WebKit2 4.1) and a display, e.g.:
xvfb-run -a -s '-screen 0 1600x1000x24' /usr/bin/python3 web/e2e/design-system/webkitgtk.py
A busy host's default 1024-descriptor limit can cause WebKit process failure;
if necessary set a per-invocation soft limit, e.g. (ulimit -n 8192; xvfb-run ...).
This is engine coverage, not acceptance of the Tauri shell or live transport.
"""
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2

WEB = Path(__file__).resolve().parents[2]
DIST = WEB / ".e2e-client-flows"
stylesheet = DIST / "signed-widget-test-theme.css"
if not (DIST / "index.html").is_file() or not stylesheet.is_file():
    raise SystemExit("Build the client-flow fixture first")
if stylesheet.read_bytes() != (WEB / "src/styles/hypercord-template.css").read_bytes():
    raise SystemExit("Fixture stylesheet is stale; rebuild the client-flow fixture")

# Use existing assertions in actual React components. Scope each viewport to
# its own ephemeral WebKit context; no real account, production URL or data.
DESKTOP = [
    ("runRC9ScrollPreferencesE2E", [], 4),
    ("runRC9LatestHistoryE2E", [], 5),
    ("runRC9ComposerLayoutE2E", [], 3),
    ("runRC9StudioLayoutE2E", [], 3),
    ("runRC9PickerE2E", [], 2),
    ("runRC9IncomingCallE2E", [], 4),
    ("runRC9AttachmentViewerE2E", [], 2),
]
COMPACT = [
    ("runRC9ComposerLayoutE2E", [], 3),
    ("runRC9StudioLayoutE2E", [True], 3),
    ("runRC9PickerE2E", [], 2),
]


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run_viewport(url, width, height, scenarios):
    context = WebKit2.WebContext.new_ephemeral()
    window = Gtk.Window()
    window.set_default_size(width, height)
    view = WebKit2.WebView.new_with_context(context)
    window.add(view)
    window.show_all()
    loop = GLib.MainLoop()
    result = None
    failure = None
    busy = False

    def fail(message):
        nonlocal failure
        failure = message
        loop.quit()

    def evaluate(script, callback):
        def finished(widget, response, *_args):
            try:
                callback(widget.evaluate_javascript_finish(response).to_string())
            except Exception as error:
                fail(str(error))
        view.evaluate_javascript(script, -1, None, None, None, finished, None)

    def poll():
        nonlocal busy
        if busy:
            return True
        busy = True

        def received(value):
            nonlocal busy, result
            busy = False
            data = json.loads(value)
            if data and data.get("done"):
                result = data
                loop.quit()
        evaluate("JSON.stringify(window.__webkitRC9Result || null)", received)
        return True

    def loaded(_view, event):
        if event != WebKit2.LoadEvent.FINISHED:
            return
        script = """
        (() => {
          (async () => {
            const checks = [], errors = [];
            try {
              const scenarios = SCENARIOS;
              const deadline = performance.now() + 8000;
              while (!scenarios.every(([name]) => typeof window[name] === 'function')) {
                if (performance.now() >= deadline) throw Error('Fixture did not mount');
                await new Promise(resolve => requestAnimationFrame(resolve));
              }
              if (innerWidth !== WIDTH || innerHeight !== HEIGHT)
                throw Error('Unexpected viewport ' + innerWidth + 'x' + innerHeight);
              for (const [name, args, expected] of scenarios) {
                const actual = await window[name](...args);
                if (!Array.isArray(actual) || actual.length !== expected ||
                    new Set(actual).size !== expected ||
                    actual.some(value => typeof value !== 'string' || !value.startsWith('rc9-')))
                  throw Error('Unexpected results for ' + name + ': ' + JSON.stringify(actual));
                checks.push(...actual);
              }
              if (window.__clientFlowsErrors?.length)
                throw Error(JSON.stringify(window.__clientFlowsErrors));
            } catch (error) {
              errors.push(String(error) + '\\n' + String(error.stack || ''));
            }
            window.__webkitRC9Result = {done: true, checks, errors,
              viewport: [innerWidth, innerHeight], engine: navigator.userAgent};
          })();
          return 'started';
        })()
        """.replace("SCENARIOS", json.dumps(scenarios)).replace(
            "WIDTH", str(width)).replace("HEIGHT", str(height))
        evaluate(script, lambda _value: None)

    def load_failed(_view, _event, _uri, error):
        fail("Fixture load failed: " + str(error))
        return True

    def timed_out():
        fail("WebKitGTK fixture exceeded the 60-second deadline")
        return False

    view.connect("load-changed", loaded)
    view.connect("load-failed", load_failed)
    view.connect("web-process-terminated", lambda *_args: fail("Web process terminated"))
    view.load_uri(url)
    poll_source = GLib.timeout_add(100, poll)
    timeout_source = GLib.timeout_add_seconds(60, timed_out)
    try:
        loop.run()
    finally:
        GLib.source_remove(poll_source)
        if failure != "WebKitGTK fixture exceeded the 60-second deadline":
            GLib.source_remove(timeout_source)
        window.destroy()
    if failure:
        raise RuntimeError(failure)
    print(json.dumps(result, ensure_ascii=False), flush=True)
    if result is None or result["errors"] or len(result["checks"]) != sum(s[2] for s in scenarios):
        raise RuntimeError(f"WebKitGTK regression at {width}x{height}")
    return len(result["checks"])


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(DIST)))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    url = f"http://127.0.0.1:{server.server_port}/"
    try:
        print("WebKitGTK", WebKit2.get_major_version(), WebKit2.get_minor_version(),
              WebKit2.get_micro_version(), flush=True)
        checks = run_viewport(url, 1366, 900, DESKTOP)
        checks += run_viewport(url, 390, 844, COMPACT)
        print(f"WebKitGTK RC9: {checks} checks PASS", flush=True)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


if __name__ == "__main__":
    main()
