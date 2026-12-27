import assert from "node:assert/strict";
import test from "node:test";
import { requestCoachReply } from "../src/services/coach-request.server.ts";

const message = { role: "user", content: "How should I train today?" };

function fixture(user) {
  const calls = [];
  const owners = new Map([
    ["alice-chat", "alice"],
    ["bob-chat", "bob"],
  ]);
  return {
    calls,
    dependencies: {
      resolveSession: async () => (user ? { sub: user } : null),
      getApiUrl: () => "https://api.example.test/",
      getApiKey: () => "test-only-key",
      async fetch(url, options) {
        assert.equal(this, globalThis, "use the Workers fetch receiver");
        const sub = new Headers(options.headers).get("X-User-Id");
        const body = JSON.parse(options.body);
        calls.push({ url, sub, body, redirect: options.redirect });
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

test("the coach forwards only the authenticated identity and blocks cross-account chat access", async () => {
  for (const [caller, other] of [
    ["alice", "bob"],
    ["bob", "alice"],
  ]) {
    const { calls, dependencies } = fixture(caller);
    const input = {
      user_sub: other,
      user_email: "untrusted@example.test",
      session_id: `${other}-chat`,
      messages: [{ role: "assistant", content: "Untrusted transcript" }, message],
    };
    await assert.rejects(requestCoachReply(input, dependencies), /Chat not found/);
    assert.deepEqual(calls, [
      {
        url: "https://api.example.test/v1/coach/chat",
        sub: caller,
        body: { session_id: `${other}-chat`, message: message.content, attachments: [] },
        redirect: "manual",
      },
    ]);

    assert.deepEqual(
      await requestCoachReply({ ...input, session_id: `${caller}-chat` }, dependencies),
      { reply: `Reply for ${caller}`, sessionId: `${caller}-chat` },
    );
  }
});

test("a new chat is created and used under the same authenticated identity", async () => {
  const { calls, dependencies } = fixture("alice");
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
  const { dependencies } = fixture("alice");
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
