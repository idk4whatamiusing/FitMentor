import http from "node:http";

const PORT = Number(process.env.MOCK_API_PORT ?? 8799);

const user = {
  id: "u-test",
  sub: "google:test-subject",
  email: "test@example.test",
  name: "Test User",
  emailVerified: true,
  totpEnabled: false,
};

const profile = {
  name: "Test User",
  age: 30,
  gender: "male",
  heightCm: 175,
  weightKg: 75,
  goal: "fat_loss",
  place: "gym",
  experience: "beginner",
  diet: "veg",
  daysPerWeek: 3,
  budgetPerDay: 200,
  healthConditions: [],
  createdAt: "2027-01-01T00:00:00.000Z",
};

function send(res, body) {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/v1/health") return send(res, { status: "ok" });
  if (url.pathname === "/v1/auth/me") return send(res, { user });
  if (url.pathname === "/v1/user/me") return send(res, { data: { user, profile } });
  if (url.pathname === "/v1/user/profile") return send(res, { data: { user, profile } });
  if (url.pathname === "/v1/logs" || url.pathname === "/v1/logs/today") {
    return send(res, { data: { logs: [] } });
  }
  if (url.pathname === "/v1/user/subscription") {
    return send(res, { data: { subscription: null } });
  }
  if (url.pathname === "/v1/me/ban-status") return send(res, { banned: false, reason: "" });
  return send(res, { ok: true, data: {} });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`mock api listening on ${PORT}`);
});
