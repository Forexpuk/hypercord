import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { VoiceRoomDialog } from "../../src/components/template/TemplateDialogs";
import type { Channel, VoiceParticipant } from "../../src/lib/app-types";
import type { Member } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runVoiceRoomLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section"); document.body.appendChild(host);
  const root = createRoot(host);
  const room: Channel = {channel_id: "voice-fixture", name: "Комната {name} 日本語", kind: "voice", max_participants: 7};
  const member: Member = {user_id: "self", username: "self", display_name: "Имя {name} 日本語", role: "member", identity_pubkey: "fixture", online: true, status_text: "", status_color: "", online_device_ids: ["self-device"]};
  const self: VoiceParticipant = {user_id: "self", device_id: "self-device", muted: false, deafened: false, speaking: true, cam_on: false, screen_on: false, joined_at: 1700000000};
  const peer: VoiceParticipant = {...self, user_id: "unknown-member", device_id: "peer-device", speaking: false};
  const catalogs = {ru: LEGACY_RUSSIAN, ja: {"dialogs.voiceRoom.title": "{count} · {name}", "dialogs.voiceRoom.self": "{name} (自分)", "dialogs.voiceRoom.join": "参加"}};
  let choose: (locale: string) => void = () => {};
  let updateParticipants: (value: VoiceParticipant[]) => void = () => {};
  const joins: string[] = []; let closes = 0;
  function Fixture() {
    const [locale,setLocale] = useState("en"); const [open,setOpen] = useState(false);
    const [participants,setParticipants] = useState<VoiceParticipant[]>([]);
    choose = setLocale; updateParticipants = setParticipants;
    return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}>
      <button data-testid="voice-room-trigger" onClick={() => setOpen(true)}>Open fixture</button>
      <VoiceRoomDialog room={open ? room : null} participants={participants} members={[member]} selfUserId="self" onJoin={id => joins.push(id)} onClose={() => {closes++;setOpen(false);}}/>
    </CoreMessageProvider>;
  }
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {if (condition()) return; await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));}
    throw new Error("Voice room locale fixture: " + label);
  };
  const dialog = () => host.querySelector<HTMLDialogElement>("#voice-dialog")!;
  const title = () => dialog().querySelector("#voice-dialog-title")?.textContent?.trim();
  const rows = () => Array.from(dialog().querySelectorAll("#voice-dialog-list li"));
  const join = () => dialog().querySelector<HTMLButtonElement>("button.primary")!;
  try {
    root.render(<Fixture/>); await wait(() => !!host.querySelector('[data-testid="voice-room-trigger"]'), "fixture ready");
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="voice-room-trigger"]')!;
    trigger.focus();trigger.click();await wait(() => dialog().open, "opens");
    if (title() !== "Комната {name} 日本語 · 0" || rows()[0]?.textContent !== "No one is here right now" || !dialog().textContent?.includes("Voice channel participants (max. 7).") || join().textContent?.trim() !== "Join room") throw new Error("English voice room missing");
    updateParticipants([self,peer]);await wait(() => title() === "Комната {name} 日本語 · 2" && rows().length === 2, "participant count");
    const original = rows();const originalJoin = join(); const speaker = original[0].querySelector<HTMLElement>(".voice-avatar")!;
    const text = (row: Element) => row.lastElementChild?.textContent?.trim();
    if (text(original[0]) !== "Имя {name} 日本語 (You)" || text(original[1]) !== "unknown-" || !speaker.style.boxShadow) throw new Error("Participant display or speaking indicator changed");
    originalJoin.focus();choose("ja");await wait(() => title() === "2 · Комната {name} 日本語" && join().textContent?.trim() === "参加", "Japanese room");
    if (rows()[0] !== original[0] || rows()[1] !== original[1] || join() !== originalJoin || document.activeElement !== originalJoin || text(original[0]) !== "Имя {name} 日本語 (自分)" || text(original[1]) !== "unknown-" || !dialog().textContent?.includes("Voice channel participants (max. 7).") || original[0].querySelector(".voice-avatar") !== speaker || !speaker.style.boxShadow) throw new Error("Locale switch changed participant identity, speaking or focus");
    choose("ru");await wait(() => title() === "Комната {name} 日本語 · 2" && join().textContent?.trim() === "Войти в комнату", "Russian room");
    if (text(original[0]) !== "Имя {name} 日本語 (Вы)") throw new Error("Russian self label changed");
    const closed = new Promise<void>(resolve => dialog().addEventListener("close", () => resolve(), {once:true}));
    join().click();await closed;await wait(() => !dialog().open && document.activeElement === trigger, "join closes and restores focus");
    if (joins.join() !== "voice-fixture" || closes !== 1) throw new Error("Join or close callback changed");
    return ["voice-room-localized-capacity-and-participants", "voice-room-live-locale-and-exact-join"];
  } finally {root.unmount();host.remove();}
}
