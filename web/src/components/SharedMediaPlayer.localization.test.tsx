import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { deriveSharedMediaTitle, SharedMediaPlayer, type SharedMediaState } from "./SharedMediaPlayer";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";

const SAMPLE_MEDIA: SharedMediaState = {
  url: "https://example.com/song.mp3",
  title: "Track {title}",
  playing: true,
  time: 10,
  updatedAt: Date.now(),
  fromUser: "alice",
  queue: [{ url: "https://example.com/next.mp3", title: "Next {title}" }],
};

describe("SharedMediaPlayer localization", () => {
  it("renders English, partial Japanese fallback and legacy Russian controls and queue", () => {
    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <SharedMediaPlayer media={SAMPLE_MEDIA} channelId="general" onSync={() => {}} onClose={() => {}} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("Shared player");
    expect(enHtml).toContain('placeholder="Link to MP3/MP4/YouTube or upload a file..."');
    expect(enHtml).toContain("Pause");
    expect(enHtml).toContain('title="Next track (Next {title})"');
    expect(enHtml).toContain("Queue:");
    expect(enHtml).toContain('title="Remove from queue"');
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(
      <CoreMessageProvider
        value={createCoreMessageLookup("ja", {
          ja: { "mediaPlayer.title": "共有プレイヤー", "mediaPlayer.nextTrack": "次の曲: {title}" },
        })}
      >
        <SharedMediaPlayer media={SAMPLE_MEDIA} channelId="general" onSync={() => {}} onClose={() => {}} />
      </CoreMessageProvider>,
    );
    expect(jaHtml).toContain("共有プレイヤー");
    expect(jaHtml).toContain('title="次の曲: Next {title}"');
    expect(jaHtml).toContain("Queue:");

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <SharedMediaPlayer media={SAMPLE_MEDIA} channelId="general" onSync={() => {}} onClose={() => {}} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain("Общий плеер");
    expect(ruHtml).toContain("Пауза");
    expect(ruHtml).toContain('title="Следующий трек (Next {title})"');
    expect(ruHtml).toContain("Очередь:");
  });
});

describe("shared media persisted title invariants", () => {
  it("derives locale-independent titles for shared media payloads", () => {
    expect(deriveSharedMediaTitle("/api/media/opaque-id")).toBe("Media file");
    expect(deriveSharedMediaTitle("https://example.com/audio%20track.mp3")).toBe("audio track.mp3");
    expect(deriveSharedMediaTitle("https://youtu.be/dQw4w9WgXcQ")).toBe("YouTube (dQw4w9WgXcQ)");
    expect(deriveSharedMediaTitle("not a valid URL")).toBe("Audio Track");
  });
});
