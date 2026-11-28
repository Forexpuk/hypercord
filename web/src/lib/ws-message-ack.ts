export class WebSocketDeliveryUncertainError extends Error {
  constructor(readonly requestId: string) {
    super(`WebSocket delivery status is uncertain for request ${requestId}.`);
    this.name = "WebSocketDeliveryUncertainError";
  }
}

export class WebSocketMessageRejectedError extends Error {
  constructor(
    readonly requestId: string,
    readonly reason: string,
  ) {
    super(`Server rejected message ${requestId}: ${reason}`);
    this.name = "WebSocketMessageRejectedError";
  }
}

/**
 * Sends one message and waits for a server commit/rejection response correlated
 * by envelope ID. A transport failure after send is uncertain, never a safe
 * reason to delete an object the server may already reference.
 */
export async function sendWebSocketMessageWithAck(
  socket: WebSocket,
  type: string,
  payload: Record<string, unknown>,
  requestId: string,
  timeoutMs = 15_000,
  expectedSenderDeviceId?: string,
  expectedChannelId?: string,
): Promise<void> {
  if (!requestId || requestId.length > 64)
    throw new TypeError("Invalid WebSocket request ID.");
  if (socket.readyState !== 1) throw new Error("WebSocket is not open.");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
    throw new RangeError("Invalid acknowledgement timeout.");

  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let resolveAck!: () => void;
  let rejectAck!: (error: Error) => void;
  const ack = new Promise<void>((resolve, reject) => {
    resolveAck = resolve;
    rejectAck = reject;
  });
  const cleanup = () => {
    if (timer !== undefined) clearTimeout(timer);
    socket.removeEventListener("message", onMessage);
    socket.removeEventListener("close", onClose);
    socket.removeEventListener("error", onError);
  };
  const finish = (error?: Error) => {
    if (settled) return;
    settled = true;
    cleanup();
    if (error) rejectAck(error);
    else resolveAck();
  };
  const onMessage = (event: Event) => {
    const data = (event as MessageEvent).data;
    if (typeof data !== "string") return;
    let envelope: { t?: unknown; id?: unknown; payload?: unknown };
    try {
      envelope = JSON.parse(data) as typeof envelope;
    } catch {
      return;
    }
    const payload =
      envelope.payload && typeof envelope.payload === "object"
        ? (envelope.payload as Record<string, unknown>)
        : {};
    if (
      envelope.t === "msg.new" &&
      payload.message_id === requestId &&
      expectedSenderDeviceId !== undefined &&
      payload.sender_device_id === expectedSenderDeviceId &&
      expectedChannelId !== undefined &&
      payload.channel_id === expectedChannelId
    ) {
      if (Number.isSafeInteger(payload.seq) && Number(payload.seq) > 0)
        finish();
      else finish(new WebSocketDeliveryUncertainError(requestId));
      return;
    }
    if (envelope.id !== requestId) return;
    if (envelope.t === "msg.uncertain") {
      finish(new WebSocketDeliveryUncertainError(requestId));
    } else if (envelope.t === "msg.accepted") {
      const payload =
        envelope.payload && typeof envelope.payload === "object"
          ? (envelope.payload as Record<string, unknown>)
          : {};
      if (
        payload.message_id !== requestId ||
        !Number.isSafeInteger(payload.seq) ||
        Number(payload.seq) <= 0
      ) {
        finish(new WebSocketDeliveryUncertainError(requestId));
      } else {
        finish();
      }
    } else if (envelope.t === "msg.rejected") {
      const payload =
        envelope.payload && typeof envelope.payload === "object"
          ? (envelope.payload as Record<string, unknown>)
          : {};
      finish(
        new WebSocketMessageRejectedError(
          requestId,
          String(payload.reason ?? "unknown"),
        ),
      );
    }
  };
  const onClose = () => finish(new WebSocketDeliveryUncertainError(requestId));
  const onError = () => finish(new WebSocketDeliveryUncertainError(requestId));

  socket.addEventListener("message", onMessage);
  socket.addEventListener("close", onClose);
  socket.addEventListener("error", onError);
  timer = setTimeout(
    () => finish(new WebSocketDeliveryUncertainError(requestId)),
    timeoutMs,
  );

  try {
    socket.send(
      JSON.stringify({
        t: type,
        id: requestId,
        ts: Math.floor(Date.now() / 1000),
        payload,
      }),
    );
  } catch {
    // readyState was OPEN immediately before send; a concurrent close makes
    // delivery uncertain because the browser cannot expose server commit state.
    finish(new WebSocketDeliveryUncertainError(requestId));
  }

  await ack;
}
