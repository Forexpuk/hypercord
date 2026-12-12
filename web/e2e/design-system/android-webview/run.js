(async () => {
  const scenarios = [
    ["runRC9ComposerLayoutE2E", [], 3],
    ["runRC9StudioLayoutE2E", [true], 3],
    ["runRC9PickerE2E", [], 2],
    ["runRC9IncomingCallE2E", [], 4],
    ["runRC9AttachmentViewerE2E", [], 2],
  ];
  const checks = [], errors = [];
  async function nativeTouchFlow() {
    const wait = async (test, label) => {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        if (test()) return;
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      throw Error("Native touch: " + (typeof label === "function" ? label() : label));
    };
    const q = selector => document.querySelector(selector);
    const fixture = await window.mountRC9VisualPickers();
    const events = [];
    const record = event => {
      events.push({type: event.type, trusted: event.isTrusted, pointerType: event.pointerType,
        target: event.target.closest("[id],[data-message-id]")?.id, x: event.clientX, y: event.clientY});
    };
    document.addEventListener("pointerdown", record, true);
    document.addEventListener("pointerup", record, true);
    document.addEventListener("pointercancel", record, true);
    let id = 0;
    const viewportCommitted = () => {
      const [width, height] = window.__androidRC9NativeSize || [0, 0];
      return width > 0 && Math.abs(height / (width / innerWidth) - innerHeight) <= 2;
    };
    async function gesture(points, duration = 80) {
      // Retry only when the native host explicitly rejects stale geometry,
      // never after it has delivered a gesture.
      for (let attempt = 0; attempt < 4; attempt++) {
        await wait(viewportCommitted, "native and DOM viewport agree");
        const [x, y, endX = x, endY = y] = points();
        const before = events.length;
        const request = ++id;
        window.__androidRC9Gesture = {id: request, width: innerWidth, height: innerHeight, x, y, endX, endY, duration};
        await wait(() => window.__androidRC9GestureAck === request ||
          window.__androidRC9GestureRejected === request, "native acknowledgement");
        if (window.__androidRC9GestureRejected === request) continue;
        await wait(() => events.slice(before).some(e => e.type === "pointerdown" &&
          e.trusted && e.pointerType === "touch" && Math.abs(e.x - x) < 3 && Math.abs(e.y - y) < 3),
          () => "trusted touch at requested point " + JSON.stringify({request,x,y,viewport:[innerWidth,innerHeight],
            active:document.activeElement?.id,events:events.slice(before)}));
        await wait(() => events.slice(before).some(e => e.trusted && e.pointerType === "touch" &&
          (e.type === "pointerup" || e.type === "pointercancel")), "trusted touch completion");
        return;
      }
      throw Error("Native viewport changed during four consecutive measurements");
    }
    function center(el) {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (!el.contains(document.elementFromPoint(x, y))) throw Error("Touch target not hittable: " + el.id);
      return [x, y];
    }
    try {
      await wait(() => !!q("#emoji-button"), "workspace ready");
      await gesture(() => center(q("#emoji-button")));
      await wait(() => q("#emoji-dialog")?.open && q("#emoji-grid")?.dataset.total === "3773", "tap opens emoji");
      const body = q("#emoji-dialog .modal-body");
      let scrollFinished = false;
      body.addEventListener("scrollend", () => { scrollFinished = true; }, {once: true});
      await gesture(() => {
        const bounds = body.getBoundingClientRect();
        const x = bounds.left + bounds.width / 2;
        const y = bounds.top + bounds.height * .8;
        const endY = bounds.top + bounds.height * .2;
        if (y - endY < 60) throw Error("Insufficient emoji scroll viewport");
        return [x, y, x, endY];
      }, 350);
      await wait(() => body.scrollTop > 30 && scrollFinished,
        () => "native swipe scrolls and settles emoji viewport " + JSON.stringify({
          scrollTop:body.scrollTop, scrollFinished, supported:"onscrollend" in body,
          connected:body.isConnected, viewport:[innerWidth,innerHeight], bounds:body.getBoundingClientRect().toJSON(),
          events:events.slice(-5)}));
      if (q("#emoji-grid").childElementCount > 100) throw Error("Virtualized emoji window exceeded bounds");
      let emoji;
      await gesture(() => {
        const bounds = body.getBoundingClientRect();
        const visible = Array.from(q("#emoji-grid").querySelectorAll("button")).find(el => {
          const r = el.getBoundingClientRect();
          return r.top >= bounds.top + 2 && r.bottom <= bounds.bottom - 2 &&
            el.contains(document.elementFromPoint(r.left+r.width/2, r.top+r.height/2));
        });
        if (!visible) throw Error("No visible emoji after swipe");
        emoji = visible.textContent;
        return center(visible);
      });
      await wait(() => !q("#emoji-dialog").open && q("#draft").value === emoji,
        () => "native tap inserts emoji " + JSON.stringify({expected:emoji, actual:q("#draft").value,
          open:q("#emoji-dialog").open, scrollTop:body.scrollTop, events:events.slice(-3)}));
      // Tap the real composer to activate the system IME. The native host
      // captures WebView's active InputConnection; JS never assigns the value.
      const draft = q("#draft");
      await gesture(() => center(draft));
      await wait(() => document.activeElement === draft && window.__androidRC9ImeReady &&
        viewportCommitted(), () => "system IME and composer ready " + JSON.stringify({
          state:window.__androidRC9ImeState,active:document.activeElement?.id,viewport:[innerWidth,innerHeight],
          native:window.__androidRC9NativeSize}));
      const before = draft.value;
      const start = draft.selectionStart, end = draft.selectionEnd;
      const inputEvents = [];
      const recordInput = event => inputEvents.push({type:event.type, trusted:event.isTrusted,
        composing:event.isComposing, value:draft.value});
      const types = ["compositionstart","compositionupdate","compositionend","input"];
      for (const type of types) draft.addEventListener(type, recordInput);
      const replace = text => before.slice(0,start) + text + before.slice(end);
      async function ime(operation) {
        const request = ++id;
        window.__androidRC9ImeRequest = {id:request,operation};
        await wait(() => window.__androidRC9ImeAck === request, "native IME " + operation + " acknowledgement");
      }
      try {
        await ime("compose");
        await wait(() => draft.value === replace("Провер") &&
          inputEvents.some(e => e.trusted && e.type === "compositionstart") &&
          inputEvents.some(e => e.trusted && e.type === "input" && e.composing),
          () => "native composition reaches composer " + JSON.stringify(inputEvents));
        if (fixture.sent.length) throw Error("IME composition unexpectedly sent a message");
        await ime("commit");
        const word = replace("Проверка");
        await wait(() => draft.value === word &&
          inputEvents.some(e => e.trusted && e.type === "input" && e.value === word),
          () => "native committed composition " + JSON.stringify({value:draft.value,inputEvents}));
        // Android Chromium can dispatch a non-trusted compositionend and
        // immediately start a new composition as its IME state synchronizes.
        // Confirm explicit native completion and the independent effect of
        // the next insertion, rather than assuming a specific event sequence.
        await ime("finish");
        const committed = replace("Проверка\nввода");
        const beforeAppend = inputEvents.length;
        await ime("append");
        await wait(() => draft.value === committed &&
          inputEvents.slice(beforeAppend).some(e => e.trusted && e.type === "input"),
          () => "native multiline input " + JSON.stringify({value:draft.value,inputEvents}));
        if (fixture.sent.length) throw Error("IME commit unexpectedly sent a message");
        // Verify the actual React draft state, not just the current DOM value.
        fixture.select("dm-bob");
        await wait(() => draft.value === "", "other channel has independent draft");
        fixture.select("general");
        await wait(() => draft.value === committed, "native text restores from React draft state");
      } finally {
        for (const type of types) draft.removeEventListener(type, recordInput);
      }
      return ["rc9-native-touch-picker-open", "rc9-native-touch-picker-swipe", "rc9-native-touch-picker-select",
        "rc9-native-ime-composition", "rc9-native-ime-commit-and-draft-restore"];
    } finally {
      document.removeEventListener("pointerdown", record, true);
      document.removeEventListener("pointerup", record, true);
      document.removeEventListener("pointercancel", record, true);
      fixture.dispose();
    }
  }
  try {
    const deadline = performance.now() + 8000;
    while (!scenarios.every(([name]) => typeof window[name] === "function")) {
      if (performance.now() >= deadline) throw Error("Fixture did not mount");
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    if (!isSecureContext || innerWidth > 600 || innerWidth < 300 || innerHeight < 500)
      throw Error("Unexpected secure/mobile viewport " + innerWidth + "x" + innerHeight);
    try { checks.push(...await nativeTouchFlow()); } catch (error) { errors.push(String(error)); }
    for (const [name, args, expected] of scenarios) {
      try {
        const actual = await window[name](...args);
        if (!Array.isArray(actual) || actual.length !== expected ||
            new Set(actual).size !== expected ||
            actual.some(value => typeof value !== "string" || !value.startsWith("rc9-")))
          throw Error("Unexpected checks: " + JSON.stringify(actual));
        checks.push(...actual);
      } catch (error) {
        errors.push(name + ": " + String(error));
      }
    }
    if (window.__clientFlowsErrors?.length)
      throw Error(JSON.stringify(window.__clientFlowsErrors));
  } catch (error) { errors.push(String(error)); }
  window.__androidRC9Result = {
    checks, errors, viewport: [innerWidth, innerHeight],
    secureContext: isSecureContext, engine: navigator.userAgent,
  };
})();
