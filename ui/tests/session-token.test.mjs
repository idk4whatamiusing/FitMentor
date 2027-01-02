import assert from "node:assert/strict";
import test from "node:test";
import { readSessionToken } from "../src/utils/session-token.ts";

test("reads the API-issued session token from a Cookie header", () => {
  assert.equal(
    readSessionToken("other=1; fitmentor_session=header.payload.signature; theme=dark"),
    "header.payload.signature",
  );
  assert.equal(readSessionToken("fitmentor_session=abc%2Edef"), "abc.def");
});

test("rejects missing or empty session cookies", () => {
  assert.equal(readSessionToken(null), null);
  assert.equal(readSessionToken(""), null);
  assert.equal(readSessionToken("theme=dark"), null);
  assert.equal(readSessionToken("fitmentor_session=; other=1"), null);
});
