import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { MediaViewerDialog } from "../../src/components/template/TemplateDialogs";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runMediaViewerLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const url = URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"><rect width="2" height="3" fill="blue"/></svg>'], {type: "image/svg+xml"}));
  const media = {url, name: "Отчёт {name} 日本語.svg"};
  const catalogs = {ru: LEGACY_RUSSIAN, ja: {"dialogs.mediaViewer.title": "添付ファイル", "dialogs.mediaViewer.download": "ダウンロード"}};
  let choose: (locale: string) => void = () => {};
  let closes = 0;
  function Fixture() {
    const [locale, setLocale] = useState("en");
    const [open, setOpen] = useState(false);
    choose = setLocale;
    return <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}>
      <button type="button" data-testid="media-trigger" onClick={() => setOpen(true)}>Open fixture</button>
      <MediaViewerDialog media={open ? media : null} onClose={() => {closes++;setOpen(false);}}/>
    </CoreMessageProvider>;
  }
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (condition()) return;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error("Media viewer locale fixture: " + label);
  };
  const dialog = () => host.querySelector<HTMLDialogElement>("#media-viewer");
  const image = () => dialog()?.querySelector<HTMLImageElement>("#media-full");
  const download = () => dialog()?.querySelector<HTMLAnchorElement>("a[download]");
  const title = () => dialog()?.querySelector("h3")?.textContent;
  try {
    root.render(<Fixture/>);
    await wait(() => !!host.querySelector('[data-testid="media-trigger"]'), "fixture ready");
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="media-trigger"]')!;
    trigger.focus();trigger.click();
    await wait(() => dialog()?.open === true && image()?.naturalWidth === 2, "real image decoded");
    if (title() !== "View attachment" || download()?.textContent?.trim() !== "Download" || !dialog()?.querySelector('button[aria-label="Close window"]')) throw new Error("English media viewer missing");
    const originalImage = image()!;const originalLink = download()!;
    originalLink.focus();choose("ja");
    await wait(() => title() === "添付ファイル" && download()?.textContent?.trim() === "ダウンロード", "Japanese media labels");
    if (image() !== originalImage || download() !== originalLink || document.activeElement !== originalLink || image()?.src !== url || image()?.alt !== media.name || download()?.href !== url || download()?.download !== media.name || dialog()?.querySelector("#studio-media-caption")?.textContent !== media.name || !dialog()?.textContent?.includes("Decrypted E2EE image.") || image()?.naturalHeight !== 3 || image()?.draggable !== false) throw new Error("Locale switch changed media identity or download attributes");
    choose("ru");await wait(() => title() === "Просмотр вложения" && download()?.textContent?.trim() === "Скачать", "legacy Russian");
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Закрыть окно"]')!.click();
    await wait(() => dialog()?.open === false && document.activeElement === trigger, "close restores focus");
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    // Existing StudioDialog invokes both the button handler and native close event.
    // Compare locale paths, allowing a future shared fix to reduce the count to one.
    const russianCloseCount = closes;
    if (russianCloseCount < 1 || russianCloseCount > 2) throw new Error(`Unexpected media close count: ${russianCloseCount}`);
    choose("en");trigger.click();
    await wait(() => dialog()?.open === true && title() === "View attachment", "reopen English viewer");
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close window"]')!.click();
    await wait(() => dialog()?.open === false && document.activeElement === trigger, "English close restores focus");
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    if (closes - russianCloseCount !== russianCloseCount) throw new Error("Locale changed close callback count");
    return ["media-viewer-localized-labels-and-fallback", "media-viewer-image-download-identity-and-focus"];
  } finally {root.unmount();host.remove();URL.revokeObjectURL(url);}
}
