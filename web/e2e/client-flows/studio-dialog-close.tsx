import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { StudioDialog } from "../../src/components/template/TemplateDialogs";

export async function runStudioDialogCloseFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  let setOpen: (open: boolean) => void = () => {};
  let calls = 0;
  function Fixture() {
    const [open, updateOpen] = useState(false);
    setOpen = updateOpen;
    const close = () => { calls++; updateOpen(false); };
    return <><button data-testid="studio-trigger" onClick={() => updateOpen(true)}>Open</button>
      <StudioDialog id="studio-close-fixture" open={open} onClose={close} labelledBy="studio-close-heading">
        <h3 id="studio-close-heading">Close fixture</h3>
        <button data-testid="studio-close" onClick={close}>Close</button>
      </StudioDialog></>;
  }
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (condition()) return;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error("Studio dialog close fixture: " + label);
  };
  const dialog = () => host.querySelector<HTMLDialogElement>("#studio-close-fixture")!;
  const trigger = () => host.querySelector<HTMLButtonElement>('[data-testid="studio-trigger"]')!;
  const open = async () => {
    trigger().focus(); trigger().click();
    await wait(() => dialog().open, "opens");
  };
  // Wait for the browser's real close event, not an arbitrary sleep.
  const verifyClosed = async (action: () => void, expected: number, label: string) => {
    const dlg = dialog();
    let timer: ReturnType<typeof setTimeout>;
    const nativeClosed = new Promise<void>((resolve, reject) => {
      const listener = () => {clearTimeout(timer); resolve();};
      timer = setTimeout(() => {dlg.removeEventListener("close", listener);reject(new Error(label + " native close event missing"));}, 5000);
      dlg.addEventListener("close", listener, {once: true});
    });
    action();
    await nativeClosed;
    await wait(() => !dlg.open && !dlg.querySelector("h3") && document.activeElement === trigger(), label + " closed and focus restored");
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    if (calls !== expected) throw new Error(`Studio dialog ${label}: expected ${expected} callbacks, got ${calls}`);
  };
  try {
    root.render(<Fixture/>);
    await wait(() => !!trigger(), "fixture mounted");
    await open();
    await verifyClosed(() => host.querySelector<HTMLButtonElement>('[data-testid="studio-close"]')!.click(), 1, "button");
    await open();
    await verifyClosed(() => setOpen(false), 1, "controlled prop");
    await open();
    await verifyClosed(() => dialog().close(), 2, "native close");
    await open();
    const r = dialog().getBoundingClientRect();
    const outside = {clientX:r.left-2,clientY:r.top-2,bubbles:true,cancelable:true};
    const backdropClick = () => dialog().dispatchEvent(new MouseEvent("click",outside));
    // A click retargeted from a press inside (e.g. cancelled resizing)
    // is not a backdrop dismissal.
    dialog().querySelector("h3")!.dispatchEvent(new PointerEvent("pointerdown",
      {bubbles:true,isPrimary:true,button:0,clientX:r.left+2,clientY:r.top+2}));
    backdropClick();
    if(!dialog().open || calls!==2)throw Error("Inside press followed by backdrop click dismissed dialog");
    await verifyClosed(() => {
      dialog().dispatchEvent(new PointerEvent("pointerdown",{...outside,isPrimary:true,button:0}));
      backdropClick();
    }, 3, "backdrop");
    await open();
    // requestClose uses the browser's native cancel/close path, as Escape does.
    let cancelled = 0;
    dialog().addEventListener("cancel", () => {cancelled++;}, {once:true});
    await verifyClosed(() => dialog().requestClose(), 4, "native cancel");
    if (cancelled !== 1) throw new Error("Native cancel was not emitted exactly once");
    return ["studio-dialog-single-user-close", "studio-dialog-controlled-close-without-callback", "studio-dialog-native-close-and-cancel", "studio-dialog-backdrop-and-focus-restoration"];
  } finally {root.unmount();host.remove();}
}
