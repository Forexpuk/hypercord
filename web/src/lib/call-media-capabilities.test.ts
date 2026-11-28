import { describe, expect, it } from "vitest";
import {
  MEDIA_E2EE_PROTOCOL_VERSION,
  mediaE2EEAgreementMatches,
  negotiateMediaE2EE,
  getMediaE2EEVideoCodecPreferences,
} from "./call-media-capabilities";

describe("optional media E2EE negotiation", () => {
  it("enables v4 only when both peers explicitly support and request it", () => {
    expect(negotiateMediaE2EE(true, true, MEDIA_E2EE_PROTOCOL_VERSION)).toEqual({
      accepted: true,
      enabled: true,
    });
    expect(mediaE2EEAgreementMatches(true, true, MEDIA_E2EE_PROTOCOL_VERSION)).toBe(true);
  });

  it("keeps ordinary DTLS-SRTP calls interoperable when the remote peer does not request the extra transform", () => {
    expect(negotiateMediaE2EE(true, false, 0)).toEqual({ accepted: true, enabled: false });
    expect(negotiateMediaE2EE(false, false, 0)).toEqual({ accepted: true, enabled: false });
    expect(mediaE2EEAgreementMatches(false, false, 0)).toBe(true);
    expect(mediaE2EEAgreementMatches(true, false, 0)).toBe(false);
  });

  it("rejects peers that request the transform when local support is disabled", () => {
    expect(negotiateMediaE2EE(false, true, MEDIA_E2EE_PROTOCOL_VERSION)).toEqual({
      accepted: false,
      enabled: false,
      reason: "peer_requires_disabled_feature",
    });
  });

  it("rejects unknown protocol versions instead of attempting incompatible decryption", () => {
    expect(negotiateMediaE2EE(true, true, MEDIA_E2EE_PROTOCOL_VERSION - 1)).toEqual({
      accepted: false,
      enabled: false,
      reason: "peer_requires_unsupported_version",
    });
    expect(mediaE2EEAgreementMatches(true, true, MEDIA_E2EE_PROTOCOL_VERSION + 1)).toBe(false);
  });
});


describe("media E2EE codec negotiation", () => {
  it("restricts video to the supported VP8 transform while retaining repair codecs", () => {
    const codecs = [
      { mimeType: "video/VP8", clockRate: 90_000 },
      { mimeType: "video/rtx", clockRate: 90_000 },
      { mimeType: "video/H264", clockRate: 90_000 },
      { mimeType: "video/red", clockRate: 90_000 },
      { mimeType: "video/ulpfec", clockRate: 90_000 },
      { mimeType: "audio/opus", clockRate: 48_000, channels: 2 },
    ] as RTCRtpCodec[];

    expect(getMediaE2EEVideoCodecPreferences(codecs).map((codec) => codec.mimeType)).toEqual([
      "video/VP8",
      "video/rtx",
      "video/red",
      "video/ulpfec",
    ]);
  });

  it("rejects E2EE video negotiation when VP8 is unavailable", () => {
    expect(getMediaE2EEVideoCodecPreferences([
      { mimeType: "video/H264", clockRate: 90_000 },
      { mimeType: "video/VP9", clockRate: 90_000 },
    ] as RTCRtpCodec[])).toEqual([]);
  });
});
