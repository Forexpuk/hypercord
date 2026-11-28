export type VideoResolution = "480p" | "720p" | "1080p" | "1440p" | "4k";

export const MAX_VIDEO_FRAME_RATE = 240;
export const MAX_VIDEO_SEND_BITRATE_BPS = 100_000_000;
export const MAX_SCREEN_BITRATE_KBPS = MAX_VIDEO_SEND_BITRATE_BPS / 1000;
export const DEFAULT_SCREEN_BITRATE_KBPS = 15_000;
export const MIN_SCREEN_BITRATE_KBPS = 2_500;
export const MAX_AUDIO_BITRATE_BPS = 256_000;

const VIDEO_RESOLUTION_ORDER: readonly VideoResolution[] = ["4k", "1440p", "1080p", "720p", "480p"];
const FALLBACK_FRAME_RATES = [240, 144, 120, 60, 30, 24] as const;

const VIDEO_DIMENSIONS: Record<VideoResolution, { width: number; height: number }> = {
  "480p": { width: 640, height: 480 },
  "720p": { width: 1280, height: 720 },
  "1080p": { width: 1920, height: 1080 },
  "1440p": { width: 2560, height: 1440 },
  "4k": { width: 3840, height: 2160 },
};

const CAMERA_BITRATE_AT_60_FPS: Record<VideoResolution, number> = {
  "480p": 1_500_000,
  "720p": 3_500_000,
  "1080p": 8_000_000,
  "1440p": 18_000_000,
  "4k": 35_000_000,
};

export function normalizeVideoResolution(value: unknown, fallback: VideoResolution = "720p"): VideoResolution {
  return typeof value === "string" && Object.hasOwn(VIDEO_DIMENSIONS, value)
    ? value as VideoResolution
    : fallback;
}

export function getVideoDimensions(resolution: VideoResolution) {
  return VIDEO_DIMENSIONS[normalizeVideoResolution(resolution)];
}

export function normalizeVideoFrameRate(frameRate: number): number {
  if (!Number.isFinite(frameRate) || frameRate <= 0) return 60;
  return Math.min(MAX_VIDEO_FRAME_RATE, Math.max(1, Math.round(frameRate)));
}

export type VideoCaptureFallbackProfile = { resolution: VideoResolution; fps: number };

/**
 * Retry lower capture modes without discarding resolution prematurely. For a
 * 4K240 request, for example, 4K144/120/60/30 are tried before 1440p modes.
 */
export function getVideoCaptureFallbackProfiles(
  requestedResolution: VideoResolution,
  requestedFrameRate: number,
): VideoCaptureFallbackProfile[] {
  const resolution = normalizeVideoResolution(requestedResolution);
  const frameRate = normalizeVideoFrameRate(requestedFrameRate);
  const startIndex = VIDEO_RESOLUTION_ORDER.indexOf(resolution);
  const profiles: VideoCaptureFallbackProfile[] = [];

  for (let index = startIndex; index < VIDEO_RESOLUTION_ORDER.length; index++) {
    const candidateResolution = VIDEO_RESOLUTION_ORDER[index];
    for (const fps of FALLBACK_FRAME_RATES) {
      if (fps > frameRate) continue;
      if (index === startIndex && fps >= frameRate) continue;
      profiles.push({ resolution: candidateResolution, fps });
    }
  }
  return profiles;
}

export function getScreenMaxBitrateBps(value: unknown): number {
  const parsed = typeof value === "number" || typeof value === "string" ? Number(value) : Number.NaN;
  const kbps = Number.isFinite(parsed) && parsed > 0
    ? Math.round(parsed)
    : DEFAULT_SCREEN_BITRATE_KBPS;
  return Math.min(MAX_SCREEN_BITRATE_KBPS, Math.max(MIN_SCREEN_BITRATE_KBPS, kbps)) * 1000;
}

export function getAudioMaxBitrateBps(value: unknown): number {
  const parsed = typeof value === "number" || typeof value === "string" ? Number(value) : Number.NaN;
  const kbps = Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 64;
  return Math.min(MAX_AUDIO_BITRATE_BPS / 1000, Math.max(32, kbps)) * 1000;
}

/**
 * Capture requests are ideals with an upper bound, not promises that a device
 * or browser can deliver the requested mode. Callers must inspect track settings.
 */
export function buildVideoCaptureConstraints(
  resolution: VideoResolution,
  requestedFrameRate: number,
): MediaTrackConstraints {
  const dimensions = getVideoDimensions(resolution);
  const frameRate = normalizeVideoFrameRate(requestedFrameRate);
  return {
    width: { ideal: dimensions.width },
    height: { ideal: dimensions.height },
    frameRate: { ideal: frameRate, max: frameRate },
  };
}

/** A conservative sender ceiling scaled for the requested camera pixel rate. */
export function getCameraMaxBitrate(
  resolution: VideoResolution,
  requestedFrameRate: number,
): number {
  const frameRate = normalizeVideoFrameRate(requestedFrameRate);
  const safeResolution = normalizeVideoResolution(resolution);
  const requested = Math.round(CAMERA_BITRATE_AT_60_FPS[safeResolution] * (frameRate / 60));
  return Math.min(MAX_VIDEO_SEND_BITRATE_BPS, Math.max(500_000, requested));
}

/**
 * Apply a per-video-media-section SDP bandwidth ceiling. Never inject a minimum
 * bitrate: WebRTC congestion control must remain free to reduce bitrate when
 * the route cannot sustain the requested quality.
 */
export function setSdpMaxBitrate(sdp: string, requestedKbps: number): string {
  if (!sdp || !Number.isFinite(requestedKbps) || requestedKbps <= 0) return sdp;
  const maxKbps = Math.min(MAX_SCREEN_BITRATE_KBPS, Math.max(1, Math.round(requestedKbps)));
  const newline = sdp.includes("\r\n") ? "\r\n" : "\n";
  const lines = sdp.split(/\r?\n/);
  const output: string[] = [];
  let inVideo = false;
  let bandwidthInserted = false;

  const insertBandwidth = () => {
    if (inVideo && !bandwidthInserted) {
      output.push(`b=AS:${maxKbps}`);
      bandwidthInserted = true;
    }
  };

  for (const line of lines) {
    if (line.startsWith("m=")) {
      insertBandwidth();
      inVideo = line.startsWith("m=video ");
      bandwidthInserted = false;
      output.push(line);
      continue;
    }
    if (inVideo && (line.startsWith("b=AS:") || line.startsWith("b=TIAS:"))) {
      continue;
    }
    if (inVideo && line.startsWith("a=fmtp:")) {
      output.push(line.replace(/;?x-google-(?:min|max|start)-bitrate=\d+/gi, ""));
      continue;
    }
    if (inVideo && line.startsWith("a=")) insertBandwidth();
    output.push(line);
  }
  insertBandwidth();
  return output.join(newline);
}
