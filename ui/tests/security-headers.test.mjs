import assert from "node:assert/strict";
import test from "node:test";
import {
  CONTENT_SECURITY_POLICY,
  PERMISSIONS_POLICY,
  applySecurityHeaders,
  withSecurityHeaders,
} from "../src/utils/security-headers.ts";

test("security headers include framing, MIME, referrer, CSP and HSTS controls", () => {
  const headers = new Headers();
  applySecurityHeaders(headers);
  assert.equal(headers.get("x-content-type-options"), "nosniff");
  assert.equal(headers.get("x-frame-options"), "DENY");
  assert.equal(headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(headers.get("permissions-policy"), PERMISSIONS_POLICY);
  assert.match(headers.get("strict-transport-security"), /max-age=31536000/);
  assert.equal(headers.get("content-security-policy"), CONTENT_SECURITY_POLICY);
  assert.match(CONTENT_SECURITY_POLICY, /frame-ancestors 'none'/);
  assert.match(CONTENT_SECURITY_POLICY, /object-src 'none'/);
  assert.match(PERMISSIONS_POLICY, /camera=\(self\)/);
  assert.match(PERMISSIONS_POLICY, /microphone=\(self\)/);
});

test("withSecurityHeaders preserves status, body, existing and extra headers", async () => {
  const original = new Response("hello", {
    status: 201,
    headers: { "content-type": "text/plain", "x-custom": "keep" },
  });
  const secured = withSecurityHeaders(original, { "cache-control": "private, no-store" });
  assert.equal(secured.status, 201);
  assert.equal(secured.headers.get("content-type"), "text/plain");
  assert.equal(secured.headers.get("x-custom"), "keep");
  assert.equal(secured.headers.get("cache-control"), "private, no-store");
  assert.equal(secured.headers.get("x-frame-options"), "DENY");
  assert.equal(await secured.text(), "hello");
});
