import assert from "node:assert/strict";
import test from "node:test";
import { requestCoachReply } from "../src/services/coach-request.server.ts";

const message = { role: "user", content: "How should I train today?" };

function fixture(token) {
  const calls = [];
  const owners = new Map([
    ["alice-chat", "alice"],
    ["bob-chat", "bob"],
  ]);
  const users = new Map([
    ["alice-token", "alice"],
    ["bob-token", "bob"],
  ]);
  return {
    calls,
    dependencies: {
      getSessionToken: () => token,
      getApiUrl: () => "https://api.example.test/",
      async fetch(url, options) {
        assert.equal(this, globalThis, "use the Workers fetch receiver");
        const headers = new Headers(options.headers);
        const auth = headers.get("Authorization") ?? "";
        const sub = users.get(auth.replace(/^Bearer /, "")) ?? "anonymous";
        assert.equal(headers.get("X-Api-Key"), null, "must not forward shared API key");
        assert.equal(headers.get("X-User-Id"), null, "must not forward a client-chosen user id");
        const body = JSON.parse(options.body);
        calls.push({ url, sub, auth, body, redirect: options.redirect });
        if (url.endsWith("/sessions")) {
          return Response.json({ id: `${sub}-chat` });
        }
        if (owners.get(body.session_id) !== sub) {
          return Response.json({ error: { message: "not found" } }, { status: 404 });
        }
        return Response.json({ reply: `Reply for ${sub}` });
      },
    },
  };
}

test("an anonymous request cannot contact the coach backend", async () => {
  const { calls, dependencies } = fixture(null);
  await assert.rejects(
    requestCoachReply({ messages: [message], user_sub: "bob" }, dependencies),
    /Sign in to use the coach/,
  );
  assert.deepEqual(calls, []);
});

test("the coach forwards only the API-issued token and blocks cross-account chat access", async () => {
  for (const [caller, other] of [
    ["alice-token", "bob-token"],
    ["bob-token", "alice-token"],
  ]) {
    const callerName = caller.replace("-token", "");
    const otherName = other.replace("-token", "");
    const { calls, dependencies } = fixture(caller);
    const input = {
      user_sub: otherName,
      user_email: "untrusted@example.test",
      session_id: `${otherName}-chat`,
      messages: [{ role: "assistant", content: "Untrusted transcript" }, message],
    };
    await assert.rejects(requestCoachReply(input, dependencies), /Chat not found/);
    assert.deepEqual(calls, [
      {
        url: "https://api.example.test/v1/coach/chat",
        sub: callerName,
        auth: `Bearer ${caller}`,
        body: { session_id: `${otherName}-chat`, message: message.content, attachments: [] },
        redirect: "manual",
      },
    ]);

    assert.deepEqual(
      await requestCoachReply({ ...input, session_id: `${callerName}-chat` }, dependencies),
      { reply: `Reply for ${callerName}`, sessionId: `${callerName}-chat` },
    );
  }
});

test("a new chat is created and used under the same authenticated identity", async () => {
  const { calls, dependencies } = fixture("alice-token");
  assert.deepEqual(await requestCoachReply({ messages: [message] }, dependencies), {
    reply: "Reply for alice",
    sessionId: "alice-chat",
  });
  assert.deepEqual(
    calls.map(({ url, sub }) => [new URL(url).pathname, sub]),
    [
      ["/v1/coach/sessions", "alice"],
      ["/v1/coach/chat", "alice"],
    ],
  );
});

test("quota feedback stays visible while generic upstream errors are redacted", async () => {
  const { dependencies } = fixture("alice-token");
  const input = { session_id: "alice-chat", messages: [message] };
  dependencies.fetch = async () =>
    Response.json(
      { error: { message: "5-hour AI limit reached (3/3) — resets 27 Dec 15:00 UTC." } },
      { status: 400 },
    );
  await assert.rejects(requestCoachReply(input, dependencies), /AI limit reached/);

  dependencies.fetch = async () =>
    Response.json({ error: { message: "Sensitive upstream detail" } }, { status: 500 });
  await assert.rejects(requestCoachReply(input, dependencies), {
    message: "Coach is unavailable right now. Try again.",
  });
});
