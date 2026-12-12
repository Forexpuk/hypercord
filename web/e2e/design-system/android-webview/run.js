(async () => {
  const scenarios = [
    ["runRC9ComposerLayoutE2E", [], 3],
    ["runRC9StudioLayoutE2E", [true], 3],
    ["runRC9PickerE2E", [], 2],
    ["runRC9IncomingCallE2E", [], 4],
    ["runRC9AttachmentViewerE2E", [], 2],
  ];
  const checks = [], errors = [];
  try {
    const deadline = performance.now() + 8000;
    while (!scenarios.every(([name]) => typeof window[name] === "function")) {
      if (performance.now() >= deadline) throw Error("Fixture did not mount");
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    if (!isSecureContext || innerWidth > 600 || innerWidth < 300 || innerHeight < 500)
      throw Error("Unexpected secure/mobile viewport " + innerWidth + "x" + innerHeight);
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
