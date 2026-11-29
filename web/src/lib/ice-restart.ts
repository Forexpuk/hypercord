export interface IceRestartPeer {
  iceConnectionState: RTCIceConnectionState;
  signalingState: RTCSignalingState;
  restartIce(): void;
  createOffer(options?: RTCOfferOptions): Promise<RTCSessionDescriptionInit>;
  setLocalDescription(description?: RTCSessionDescriptionInit): Promise<void>;
}

export type IceRestartAttemptResult = "not-needed" | "retry" | "sent";

function isSignalingStable(pc: IceRestartPeer): boolean {
  return pc.signalingState === "stable";
}

function hasLocalOffer(pc: IceRestartPeer): boolean {
  return pc.signalingState === "have-local-offer";
}

function needsIceRestart(pc: IceRestartPeer): boolean {
  return (
    pc.iceConnectionState === "disconnected" ||
    pc.iceConnectionState === "failed"
  );
}

export async function attemptIceRestart(
  pc: IceRestartPeer,
  sendOffer: (offer: RTCSessionDescriptionInit) => boolean,
): Promise<IceRestartAttemptResult> {
  if (!needsIceRestart(pc)) return "not-needed";
  if (!isSignalingStable(pc)) return "retry";

  pc.restartIce();
  const offer = await pc.createOffer({ iceRestart: true });
  if (!needsIceRestart(pc)) return "not-needed";
  if (!isSignalingStable(pc)) return "retry";

  await pc.setLocalDescription(offer);
  try {
    if (sendOffer(offer)) return "sent";
  } catch (error) {
    if (hasLocalOffer(pc)) {
      await pc.setLocalDescription({ type: "rollback" });
    }
    throw error;
  }

  if (hasLocalOffer(pc)) {
    await pc.setLocalDescription({ type: "rollback" });
  }
  return "retry";
}
