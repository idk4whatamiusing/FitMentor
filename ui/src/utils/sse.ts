export type QuotaWindow = {
  window: string;
  used: number;
  limit: number;
  reset_at: number;
};

export type CoachStreamEvent = {
  delta?: string;
  done?: boolean;
  error?: string;
  used?: number;
  limit?: number;
  windows?: QuotaWindow[];
  resetAt?: number | null;
};

/** Parse complete SSE `data:` blocks from a streaming buffer. */
export function parseSseBuffer(buffer: string): { events: CoachStreamEvent[]; rest: string } {
  const events: CoachStreamEvent[] = [];
  let rest = buffer;
  for (;;) {
    const idx = rest.indexOf("\n\n");
    if (idx < 0) break;
    const block = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    const dataLines = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) continue;
    try {
      events.push(JSON.parse(dataLines.join("\n")) as CoachStreamEvent);
    } catch {
      // Ignore malformed events; later complete events still parse.
    }
  }
  return { events, rest };
}

/**
 * Consume a coach SSE stream, forwarding each text delta to `onDelta` as it
 * arrives. Resolves with the full reply on the done event; throws on an
 * error event or an unexpectedly ending stream.
 */
export async function consumeCoachStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (delta: string) => void,
): Promise<{
  reply: string;
  used?: number;
  limit?: number;
  windows?: QuotaWindow[];
  resetAt?: number | null;
}> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let reply = "";

  const handle = (
    events: CoachStreamEvent[],
  ): {
    reply: string;
    used?: number;
    limit?: number;
    windows?: QuotaWindow[];
    resetAt?: number | null;
  } | null => {
    for (const event of events) {
      if (event.delta) {
        reply += event.delta;
        onDelta(event.delta);
      }
      if (event.error) throw new Error(event.error);
      if (event.done)
        return {
          reply,
          used: event.used,
          limit: event.limit,
          windows: event.windows,
          resetAt: event.resetAt,
        };
    }
    return null;
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSseBuffer(buffer);
    buffer = parsed.rest;
    const finished = handle(parsed.events);
    if (finished) return finished;
  }

  buffer += decoder.decode();
  const tail = parseSseBuffer(buffer.endsWith("\n\n") ? buffer : `${buffer}\n\n`);
  const finished = handle(tail.events);
  if (finished) return finished;
  throw new Error("Coach stream ended unexpectedly. Please try again.");
}
