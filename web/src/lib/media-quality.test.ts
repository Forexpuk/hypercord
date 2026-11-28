import { describe, expect, it } from "vitest";
import {
  buildVideoCaptureConstraints,
  getCameraMaxBitrate,
  getVideoCaptureFallbackProfiles,
  getVideoDimensions,
  getScreenMaxBitrateBps,
  getAudioMaxBitrateBps,
  normalizeVideoResolution,
  MAX_SCREEN_BITRATE_KBPS,
  normalizeVideoFrameRate,
  setSdpMaxBitrate,
} from "./media-quality";

describe("video capture profiles", () => {
  it("maps 4K and lower capture resolutions correctly", () => {
    expect(getVideoDimensions("4k")).toEqual({ width: 3840, height: 2160 });
    expect(getVideoDimensions("1080p")).toEqual({ width: 1920, height: 1080 });
    expect(getVideoDimensions("1440p")).toEqual({ width: 2560, height: 1440 });
    expect(getVideoDimensions("720p")).toEqual({ width: 1280, height: 720 });
    expect(getVideoDimensions("480p")).toEqual({ width: 640, height: 480 });
  });

  it("requests high frame rates without pretending the source can provide them", () => {
    expect(buildVideoCaptureConstraints("4k", 240)).toEqual({
      width: { ideal: 3840 },
      height: { ideal: 2160 },
      frameRate: { ideal: 240, max: 240 },
    });
    expect(normalizeVideoFrameRate(999)).toBe(240);
    expect(normalizeVideoFrameRate(0)).toBe(60);
    expect(normalizeVideoFrameRate(Number.NaN)).toBe(60);
  });

  it("scales camera bitrate ceilings by resolution and frame rate, with a hard cap", () => {
    expect(getCameraMaxBitrate("1080p", 60)).toBe(8_000_000);
    expect(getCameraMaxBitrate("1080p", 240)).toBe(32_000_000);
    expect(getCameraMaxBitrate("1440p", 60)).toBe(18_000_000);
    expect(getCameraMaxBitrate("4k", 120)).toBe(70_000_000);
    expect(getCameraMaxBitrate("4k", 240)).toBe(100_000_000);
    expect(MAX_SCREEN_BITRATE_KBPS).toBe(100_000);
  });
});

describe("SDP video bandwidth ceiling", () => {
  it("replaces existing video bandwidth limits without changing audio limits", () => {
    const sdp = [
      "v=0",
      "o=- 1 1 IN IP4 127.0.0.1",
      "s=-",
      "t=0 0",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      "b=AS:64",
      "a=mid:0",
      "m=video 9 UDP/TLS/RTP/SAVPF 96 97",
      "c=IN IP4 0.0.0.0",
      "b=AS:2000",
      "a=mid:1",
      "a=fmtp:96 profile-level-id=640c33;x-google-min-bitrate=10000;x-google-start-bitrate=15000",
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
      "a=mid:2",
    ].join("\r\n");

    const result = setSdpMaxBitrate(sdp, 50_000);
    expect(result).toContain("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\nb=AS:64");
    expect(result).toContain("m=video 9 UDP/TLS/RTP/SAVPF 96 97\r\nc=IN IP4 0.0.0.0\r\nb=AS:50000");
    expect(result).toContain("a=fmtp:96 profile-level-id=640c33");
    expect(result).not.toContain("x-google-min-bitrate");
    expect(result).not.toContain("x-google-start-bitrate");
    expect(result).not.toContain("b=AS:2000");
    expect(result).toContain("m=application 9 UDP/DTLS/SCTP webrtc-datachannel");
  });

  it("caps unreasonable ceilings and leaves invalid requests unchanged", () => {
    const sdp = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:0\r\n";
    expect(setSdpMaxBitrate(sdp, 1_000_000)).toContain("b=AS:100000");
    expect(setSdpMaxBitrate(sdp, 0)).toBe(sdp);
    expect(setSdpMaxBitrate(sdp, Number.NaN)).toBe(sdp);
  });
});


describe("media capability fallback and resource ceilings", () => {
  it("preserves the requested resolution while reducing FPS before reducing resolution", () => {
    expect(getVideoCaptureFallbackProfiles("4k", 240).slice(0, 6)).toEqual([
      { resolution: "4k", fps: 144 },
      { resolution: "4k", fps: 120 },
      { resolution: "4k", fps: 60 },
      { resolution: "4k", fps: 30 },
      { resolution: "4k", fps: 24 },
      { resolution: "1440p", fps: 240 },
    ]);
    expect(getVideoCaptureFallbackProfiles("1080p", 120).slice(0, 4)).toEqual([
      { resolution: "1080p", fps: 60 },
      { resolution: "1080p", fps: 30 },
      { resolution: "1080p", fps: 24 },
      { resolution: "720p", fps: 120 },
    ]);
  });

  it("normalizes corrupt resolution settings rather than throwing", () => {
    expect(normalizeVideoResolution("unknown")).toBe("720p");
    expect(getVideoDimensions("unknown" as never)).toEqual({ width: 1280, height: 720 });
    expect(getCameraMaxBitrate("unknown" as never, 60)).toBe(3_500_000);
  });

  it("clamps local-storage bitrate values to safe sender ceilings", () => {
    expect(getScreenMaxBitrateBps("100000")).toBe(100_000_000);
    expect(getScreenMaxBitrateBps("999999999")).toBe(100_000_000);
    expect(getScreenMaxBitrateBps(-1)).toBe(15_000_000);
    expect(getScreenMaxBitrateBps("invalid")).toBe(15_000_000);
    expect(getAudioMaxBitrateBps("256")).toBe(256_000);
    expect(getAudioMaxBitrateBps(9999)).toBe(256_000);
    expect(getAudioMaxBitrateBps(-1)).toBe(64_000);
  });
});
