import { describe, expect, it, vi } from "vitest";
import { attemptIceRestart } from "./ice-restart";

function createPeer(signalingState: RTCSignalingState = "stable") {
  const peer = {
    iceConnectionState: "disconnected" as RTCIceConnectionState,
    signalingState,
    restartIce: vi.fn(),
    createOffer: vi.fn(async () => ({ type: "offer" as const, sdp: "ice-restart-offer" })),
    setLocalDescription: vi.fn(async (description?: RTCSessionDescriptionInit) => {
      if (description?.type === "rollback") peer.signalingState = "stable";
      else if (description?.type === "offer") peer.signalingState = "have-local-offer";
    }),
  };
  return peer;
}

describe("attemptIceRestart", () => {
  it("defers while another SDP negotiation is active, then retries once stable", async () => {
    const peer = createPeer("have-local-offer");
    const sendOffer = vi.fn(() => true);

    await expect(attemptIceRestart(peer, sendOffer)).resolves.toBe("retry");
    expect(peer.restartIce).not.toHaveBeenCalled();
    expect(peer.createOffer).not.toHaveBeenCalled();
    expect(sendOffer).not.toHaveBeenCalled();

    peer.signalingState = "stable";
    await expect(attemptIceRestart(peer, sendOffer)).resolves.toBe("sent");
    expect(peer.createOffer).toHaveBeenCalledWith({ iceRestart: true });
    expect(sendOffer).toHaveBeenCalledWith({
      type: "offer",
      sdp: "ice-restart-offer",
    });
  });

  it("rechecks signaling state after createOffer before setting a local offer", async () => {
    const peer = createPeer();
    peer.createOffer.mockImplementation(async () => {
      peer.signalingState = "have-local-offer";
      return { type: "offer", sdp: "competing-offer" };
    });
    const sendOffer = vi.fn(() => true);

    await expect(attemptIceRestart(peer, sendOffer)).resolves.toBe("retry");
    expect(peer.setLocalDescription).not.toHaveBeenCalled();
    expect(sendOffer).not.toHaveBeenCalled();
  });

  it("does not negotiate a restart after ICE recovers during offer creation", async () => {
    const peer = createPeer();
    peer.createOffer.mockImplementation(async () => {
      peer.iceConnectionState = "connected";
      return { type: "offer", sdp: "stale-restart-offer" };
    });
    const sendOffer = vi.fn(() => true);

    await expect(attemptIceRestart(peer, sendOffer)).resolves.toBe(
      "not-needed",
    );
    expect(peer.setLocalDescription).not.toHaveBeenCalled();
    expect(sendOffer).not.toHaveBeenCalled();
  });

  it("rolls back the local offer and retries when signaling is unavailable", async () => {
    const peer = createPeer();

    await expect(attemptIceRestart(peer, () => false)).resolves.toBe("retry");
    expect(peer.setLocalDescription).toHaveBeenLastCalledWith({
      type: "rollback",
    });
    expect(peer.signalingState).toBe("stable");
  });
});
