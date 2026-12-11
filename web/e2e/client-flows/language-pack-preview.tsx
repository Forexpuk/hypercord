import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { LanguageSettingsPanel } from "../../src/components/template/LanguageSettingsPanel";
import { LocalizationCatalogClient, type FetchLike, type ServerLanguagePackMeta } from "../../src/lib/localization/catalog-client";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";

// Real browser interaction with an isolated, in-memory HTTP contract fixture.
export async function runLanguagePackPreviewFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const origin = "https://localization-fixture.invalid";
  const token = "fixture-admin";
  const raw = JSON.stringify({ schema_version: 1, package_id: "org.example.ja", version: "1.0.0", locale: "ja", display_name: "日本語", direction: "ltr", core_schema_version: 1, local_origin: true, messages: { "settings.appearance.title": "外観" } });
  const edited = raw.replace("外観", "設定");
  const meta: ServerLanguagePackMeta = { locale: "ja", package_id: "org.example.ja", version: "1.0.0", display_name: "日本語", direction: "ltr", core_schema_version: 1, local_origin: true, content_digest: "a".repeat(64), translated_keys: 1, reference_keys: 1191 };
  let revision = 0;
  let installed = false;
  let previews = 0;
  const installations: Record<string, unknown>[] = [];
  let finishPreview: (() => void) | undefined;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetchImpl: FetchLike = async (url, init) => {
    if (url === origin + "/api/localization/inventory") return reply({ revision, server_default: "en", user_preference: "", packs: installed ? [meta] : [] });
    if (url === origin + "/api/admin/localization/packs/preview" && init?.method === "POST") {
      previews++;
      const input = JSON.parse(String(init.body));
      if (JSON.stringify(input.pack) !== raw) throw new Error("Unexpected preview payload");
      const captured = revision;
      await new Promise<void>(resolve => { finishPreview = resolve; });
      return reply({ revision: captured, pack: meta });
    }
    if (url === origin + "/api/admin/localization/packs" && init?.method === "POST") {
      const payload = JSON.parse(String(init.body));
      installations.push(payload);
      if (payload.expected_digest !== meta.content_digest || payload.expected_revision !== revision || payload.approve_local_origin !== true || JSON.stringify(payload.pack) !== raw) return reply({ error: "fixture rejected installation" }, 400);
      revision++;
      installed = true;
      return reply({ ok: true, revision }, 201);
    }
    return reply({ error: "unexpected fixture request" }, 404);
  };
  const client = new LocalizationCatalogClient({ fetchImpl, storage: null });
  client.setSession(origin, "fixture-user", token);
  await client.sync();
  let setAdmin: (value: boolean) => void = () => {};
  function Fixture() {
    const [admin, changeAdmin] = useState(true);
    setAdmin = changeAdmin;
    return <CoreMessageProvider value={createCoreMessageLookup("en")}><LanguageSettingsPanel client={client} token={token} serverOrigin={origin} isAdmin={admin} fetchImpl={fetchImpl} /></CoreMessageProvider>;
  }
  const query = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector);
  const form = () => query<HTMLFormElement>('[data-testid="install-pack-form"]');
  const textArea = () => form()?.querySelector<HTMLTextAreaElement>("textarea");
  const approve = () => form()?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  const submit = () => form()?.querySelector<HTMLButtonElement>('button[type="submit"]');
  const previewButton = () => query<HTMLButtonElement>('[data-testid="preview-language-pack"]');
  const preview = () => query('[data-testid="language-pack-preview"]');
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (condition()) return;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error("Language pack preview fixture: " + label);
  };
  const edit = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textArea(), value);
    textArea()!.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const startPreview = async () => {
    finishPreview = undefined;
    previewButton()!.click();
    await wait(() => !!finishPreview && !!submit()?.disabled, "pending preview blocks install");
    finishPreview!();
    await wait(() => !!preview()?.textContent?.includes(meta.content_digest) && approve()?.disabled === false, "preview displays canonical digest and unlocks approval");
    if (!submit()?.disabled || approve()?.checked) throw new Error("Preview alone must not approve installation");
  };
  try {
    root.render(<Fixture />);
    await wait(() => !!form() && !!query('[data-testid="zero-packs-notice"]'), "zero-pack admin UI");
    if (query('[data-testid="user-locale-select"]') || !submit()?.disabled || !approve()?.disabled) throw new Error("Initial settings state is inconsistent");
    edit(raw);
    await wait(() => previewButton()?.disabled === false, "valid input enables preview");
    if (!submit()?.disabled || !approve()?.disabled || installations.length !== 0) throw new Error("Unreviewed input must not enable installation");
    await startPreview();
    if (!preview()?.textContent?.includes("Publisher identity is not verified.")) throw new Error("Missing embedded English provenance warning");
    approve()!.click();
    await wait(() => submit()?.disabled === false, "explicit approval enables install");
    edit(edited);
    await wait(() => !preview() && !!approve()?.disabled && !!submit()?.disabled, "editing invalidates approval");
    edit(raw);
    await wait(() => previewButton()?.disabled === false, "restored input requires fresh preview");
    await startPreview();
    approve()!.click();
    await wait(() => submit()?.disabled === false, "second approval");
    revision++;
    await client.sync();
    await wait(() => !preview() && !!submit()?.disabled && !!approve()?.disabled, "inventory revision invalidates approval");
    await startPreview();
    approve()!.click();
    await wait(() => submit()?.disabled === false, "current preview approved");
    submit()!.click();
    await wait(() => !!query('[data-testid="installed-pack-ja"]') && !!query('[data-testid="user-locale-select"]') && textArea()?.value === "", "successful install refreshes inventory and clears input");
    if (Number(installations.length) !== 1 || previews !== 3 || installations[0].expected_revision !== 1 || installations[0].expected_digest !== meta.content_digest) throw new Error("Incorrect installation or preview request count");
    setAdmin(false);
    await wait(() => !form() && !query('[data-testid="admin-localization-section"]') && !!query('[data-testid="user-locale-select"]'), "non-admin does not see admin actions");
    return ["language-pack-preview-gates-explicit-approval", "language-pack-edit-and-revision-invalidate-preview", "language-pack-install-refreshes-inventory-and-hides-admin-controls"];
  } finally { finishPreview?.(); root.unmount(); host.remove(); }
}
