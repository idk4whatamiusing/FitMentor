import assert from "node:assert/strict";
import test from "node:test";
import { encodeWavPcm16 } from "../src/utils/audio-wav.ts";

test("encodeWavPcm16 writes a valid PCM16 WAV header and samples", async () => {
  const blob = encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 1]), 16000);
  assert.equal(blob.type, "audio/wav");
  assert.equal(blob.size, 44 + 8);

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const text = (start, end) => new TextDecoder().decode(bytes.slice(start, end));
  assert.equal(text(0, 4), "RIFF");
  assert.equal(text(8, 12), "WAVE");
  assert.equal(text(12, 16), "fmt ");
  assert.equal(text(36, 40), "data");

  const view = new DataView(bytes.buffer, bytes.byteOffset);
  assert.equal(view.getUint16(20, true), 1, "PCM format");
  assert.equal(view.getUint16(22, true), 1, "mono");
  assert.equal(view.getUint32(24, true), 16000, "sample rate");
  assert.equal(view.getUint32(40, true), 8, "data bytes");
  assert.equal(view.getInt16(44, true), 0);
  assert.equal(view.getInt16(46, true), Math.round(0.5 * 32767));
  assert.equal(view.getInt16(48, true), Math.round(-0.5 * 32767));
});
