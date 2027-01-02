import assert from "node:assert/strict";
import test from "node:test";
import { consumeCoachStream, parseSseBuffer } from "../src/utils/sse.ts";

test("parseSseBuffer keeps partial trailing blocks buffered", () => {
  const first = parseSseBuffer('data: {"delta":"Hel"}\n\ndata: {"delta":"lo');
  assert.deepEqual(first.events, [{ delta: "Hel" }]);
  assert.ok(first.rest.includes("lo"));
  const second = parseSseBuffer(`${first.rest}"}\n\n`);
  assert.deepEqual(second.events, [{ delta: "lo" }]);
  assert.equal(second.rest, "");
});

test("consumeCoachStream forwards deltas and resolves on done", async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"delta":"Hel"}\n\n'));
      controller.enqueue(
        encoder.encode('data: {"delta":"lo"}\n\ndata: {"done":true,"used":3,"limit":100}\n\n'),
      );
      controller.close();
    },
  });
  const seen = [];
  const result = await consumeCoachStream(stream, (delta) => seen.push(delta));
  assert.deepEqual(seen, ["Hel", "lo"]);
  assert.equal(result.reply, "Hello");
  assert.equal(result.used, 3);
});

test("consumeCoachStream throws on error events", async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"delta":"partial"}\n\n'));
      controller.enqueue(encoder.encode('data: {"error":"boom"}\n\n'));
      controller.close();
    },
  });
  await assert.rejects(
    consumeCoachStream(stream, () => {}),
    /boom/,
  );
});
