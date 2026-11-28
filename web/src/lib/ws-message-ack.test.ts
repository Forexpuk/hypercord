import { describe, expect, it } from "vitest";
import {
  sendWebSocketMessageWithAck,
  WebSocketDeliveryUncertainError,
  WebSocketMessageRejectedError,
} from "./ws-message-ack";

class FakeSocket extends EventTarget {
  readyState = 1;
  sent: string[] = [];
  response: ((envelope: Record<string, unknown>) => void) | undefined;
  send(data: string) {
    this.sent.push(data);
    this.response?.(JSON.parse(data) as Record<string, unknown>);
  }
}

function respond(
  socket: FakeSocket,
  type: string,
  id: string,
  payload: Record<string, unknown> = {},
) {
  socket.dispatchEvent(
    new MessageEvent("message", {
      data: JSON.stringify({ t: type, id, ts: 1, payload }),
    }),
  );
}

describe("WebSocket message commit acknowledgement", () => {
  it("waits for a correlated acceptance and ignores unrelated events", async () => {
    const socket = new FakeSocket();
    socket.response = () => {
      respond(socket, "msg.accepted", "another-request", {});
      respond(socket, "msg.new", "message-event", {});
      respond(socket, "msg.accepted", "request-1", {
        message_id: "request-1",
        seq: 7,
      });
    };
    await expect(
      sendWebSocketMessageWithAck(
        socket as unknown as WebSocket,
        "msg.send",
        { ciphertext: "x" },
        "request-1",
      ),
    ).resolves.toBeUndefined();
    expect(JSON.parse(socket.sent[0])).toMatchObject({
      t: "msg.send",
      id: "request-1",
      payload: { ciphertext: "x" },
    });
  });

  it("treats a malformed acceptance as uncertain rather than deleting the attachment", async () => {
    const socket = new FakeSocket();
    socket.response = () =>
      respond(socket, "msg.accepted", "request-malformed", {
        message_id: "other",
        seq: 0,
      });
    await expect(
      sendWebSocketMessageWithAck(
        socket as unknown as WebSocket,
        "msg.send",
        {},
        "request-malformed",
      ),
    ).rejects.toBeInstanceOf(WebSocketDeliveryUncertainError);
  });

  it("accepts only the matching sender/channel post-commit broadcast", async () => {
    const socket = new FakeSocket();
    socket.response = () => {
      respond(socket, "msg.new", "wrong-sender", {
        message_id: "request-broadcast",
        sender_device_id: "other-device",
        channel_id: "channel-1",
        seq: 8,
      });
      respond(socket, "msg.new", "wrong-channel", {
        message_id: "request-broadcast",
        sender_device_id: "device-1",
        channel_id: "channel-2",
        seq: 8,
      });
      respond(socket, "msg.new", "server-event-id", {
        message_id: "request-broadcast",
        sender_device_id: "device-1",
        channel_id: "channel-1",
        seq: 9,
      });
    };
    await expect(
      sendWebSocketMessageWithAck(
        socket as unknown as WebSocket,
        "msg.send",
        {},
        "request-broadcast",
        15_000,
        "device-1",
        "channel-1",
      ),
    ).resolves.toBeUndefined();
  });

  it("treats an explicit server rejection as a definitive failure", async () => {
    const socket = new FakeSocket();
    socket.response = () =>
      respond(socket, "msg.rejected", "request-2", {
        reason: "invalid_message",
      });
    await expect(
      sendWebSocketMessageWithAck(
        socket as unknown as WebSocket,
        "msg.send",
        {},
        "request-2",
      ),
    ).rejects.toBeInstanceOf(WebSocketMessageRejectedError);
  });

  it("treats an ambiguous server storage result as uncertain", async () => {
    const socket = new FakeSocket();
    socket.response = () =>
      respond(socket, "msg.uncertain", "request-storage", {
        reason: "storage_error",
      });
    await expect(
      sendWebSocketMessageWithAck(
        socket as unknown as WebSocket,
        "msg.send",
        {},
        "request-storage",
      ),
    ).rejects.toBeInstanceOf(WebSocketDeliveryUncertainError);
  });

  it("treats a lost acknowledgement as uncertain and rejects a closed socket before send", async () => {
    const socket = new FakeSocket();
    await expect(
      sendWebSocketMessageWithAck(
        socket as unknown as WebSocket,
        "msg.send",
        {},
        "request-3",
        10,
      ),
    ).rejects.toBeInstanceOf(WebSocketDeliveryUncertainError);
    const closed = new FakeSocket();
    closed.readyState = 3;
    await expect(
      sendWebSocketMessageWithAck(
        closed as unknown as WebSocket,
        "msg.send",
        {},
        "request-4",
      ),
    ).rejects.toThrow(/not open/);
  });
});
