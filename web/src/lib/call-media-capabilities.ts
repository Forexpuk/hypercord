export const MEDIA_E2EE_PROTOCOL_VERSION = 4;

export type MediaE2EENegotiation = {
  accepted: boolean;
  enabled: boolean;
  reason?: "peer_requires_unsupported_version" | "peer_requires_disabled_feature";
};

/**
 * Negotiate the optional room-key media transform. Ordinary WebRTC DTLS-SRTP
 * remains enabled regardless of this result.
 */
export function negotiateMediaE2EE(
  localEnabled: boolean,
  remoteEnabled: boolean,
  remoteVersion: number,
): MediaE2EENegotiation {
  if (!remoteEnabled) return { accepted: true, enabled: false };
  if (!localEnabled) {
    return { accepted: false, enabled: false, reason: "peer_requires_disabled_feature" };
  }
  if (remoteVersion !== MEDIA_E2EE_PROTOCOL_VERSION) {
    return { accepted: false, enabled: false, reason: "peer_requires_unsupported_version" };
  }
  return { accepted: true, enabled: true };
}

export function mediaE2EEAgreementMatches(
  requested: boolean,
  remoteEnabled: boolean,
  remoteVersion: number,
): boolean {
  const negotiated = negotiateMediaE2EE(requested, remoteEnabled, remoteVersion);
  return negotiated.accepted && negotiated.enabled === requested;
}


const MEDIA_E2EE_VIDEO_PRIMARY_CODECS = new Set(["video/vp8"]);
const MEDIA_E2EE_VIDEO_REPAIR_CODECS = new Set([
  "video/rtx",
  "video/red",
  "video/ulpfec",
  "video/flexfec-03",
]);

/**
 * Return only video codecs understood by the v4 frame transform, retaining
 * the matching WebRTC repair-codec families so E2EE does not disable RTX/FEC.
 */
export function getMediaE2EEVideoCodecPreferences(
  codecs: readonly RTCRtpCodec[] | null | undefined,
): RTCRtpCodec[] {
  if (!codecs) return [];
  const primary = codecs.filter((codec) =>
    MEDIA_E2EE_VIDEO_PRIMARY_CODECS.has(codec.mimeType.toLowerCase()),
  );
  if (primary.length === 0) return [];
  const repair = codecs.filter((codec) =>
    MEDIA_E2EE_VIDEO_REPAIR_CODECS.has(codec.mimeType.toLowerCase()),
  );
  return [...primary, ...repair];
}
