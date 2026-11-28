import { describe, expect, it } from "vitest";
import { normalizeSharedMediaURL, parseYouTubeId } from "./SharedMediaPlayer";

const VIDEO_ID = "dQw4w9WgXcQ";

describe("shared media URL validation", () => {
  it("accepts exact HTTPS YouTube hosts and valid video IDs", () => {
    expect(parseYouTubeId(`https://www.youtube.com/watch?v=${VIDEO_ID}`)).toBe(
      VIDEO_ID,
    );
    expect(parseYouTubeId(`https://youtu.be/${VIDEO_ID}`)).toBe(VIDEO_ID);
    expect(
      parseYouTubeId(`https://www.youtube-nocookie.com/embed/${VIDEO_ID}`),
    ).toBe(VIDEO_ID);
    expect(
      normalizeSharedMediaURL(`https://www.youtube.com/watch?v=${VIDEO_ID}`),
    ).toBe(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  });

  it("rejects lookalike YouTube hostnames and malformed video IDs", () => {
    expect(
      parseYouTubeId(
        `https://youtube.com.attacker.example/watch?v=${VIDEO_ID}`,
      ),
    ).toBeNull();
    expect(
      parseYouTubeId(`https://youtu.be.attacker.example/${VIDEO_ID}`),
    ).toBeNull();
    expect(
      normalizeSharedMediaURL(
        `https://youtube.com.attacker.example/watch?v=${VIDEO_ID}`,
      ),
    ).toBeNull();
    expect(parseYouTubeId("https://www.youtube.com/watch?v=short")).toBeNull();
  });

  it("accepts HTTPS direct audio URLs with supported extensions", () => {
    expect(
      normalizeSharedMediaURL(
        "https://cdn.example.test/audio/track.mp3?token=abc",
      ),
    ).toBe("https://cdn.example.test/audio/track.mp3?token=abc");
    expect(
      normalizeSharedMediaURL("https://cdn.example.test/audio/track.flac"),
    ).toBe("https://cdn.example.test/audio/track.flac");
  });

  it("rejects loopback, private IP literals and local hostnames", () => {
    for (const url of [
      "https://127.0.0.1/audio.mp3",
      "https://192.168.1.10/audio.mp3",
      "https://[::1]/audio.mp3",
      "https://localhost/audio.mp3",
      "https://printer.local/audio.mp3",
      "https://nas.lan/audio.mp3",
      "https://router.home.arpa/audio.mp3",
      "https://2130706433/audio.mp3",
      "https://0x7f000001/audio.mp3",
    ]) {
      expect(normalizeSharedMediaURL(url), url).toBeNull();
      expect(parseYouTubeId(url), url).toBeNull();
    }
  });

  it("rejects executable, insecure, credentialed and unsupported URLs", () => {
    for (const url of [
      "javascript:alert(1)",
      "data:audio/mpeg;base64,AAAA",
      "http://cdn.example.test/track.mp3",
      "https://user:password@cdn.example.test/track.mp3",
      "https://cdn.example.test/track.txt",
      "not a URL",
    ]) {
      expect(normalizeSharedMediaURL(url), url).toBeNull();
    }
  });
});
