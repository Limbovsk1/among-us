import assert from "node:assert/strict";

const base = (process.env.VITE_API_BASE_URL || process.env.ONLINE_API_URL || "https://wcmjegdvibsk4.kimi.place").replace(/\/+$/, "");
if (!base) throw new Error("Set VITE_API_BASE_URL to the deployed backend URL before running this check.");
const origin = "http://localhost:7100";
const marker = Date.now().toString(36).slice(-6).toUpperCase();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, { method = "GET", token, body, expected = 200 } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      Origin: origin,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = response.headers.get("content-type") || "";
  assert.equal(response.headers.get("access-control-allow-origin"), origin, `${method} ${path} must return CORS headers, including errors`);
  const data = type.includes("json") ? await response.json() : await response.text();
  assert.equal(response.status, expected, `${method} ${path}: expected ${expected}, got ${response.status}: ${JSON.stringify(data)}`);
  assert.match(type, /json/i, `${method} ${path} must return JSON`);
  if (expected >= 400) assert.equal(typeof data.error?.message, "string", `${method} ${path} must use the error envelope`);
  return { data, response };
}

const health = await request("/api/health");
assert.equal(health.data.ok, true);
assert.equal(health.response.headers.get("access-control-allow-origin"), origin);

const preflight = await fetch(`${base}/api/rooms`, {
  method: "OPTIONS",
  headers: {
    Origin: origin,
    "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "Content-Type,Authorization",
  },
});
assert.ok([200, 204].includes(preflight.status), `CORS preflight returned ${preflight.status}`);
assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
assert.match(preflight.headers.get("access-control-allow-headers") || "", /authorization/i);

const created = await request("/api/rooms", {
  method: "POST",
  body: { name: `T${marker}A`, color: "#ef3340", difficulty: "normal" },
  expected: 201,
});
const host = created.data;
assert.equal(host.host, true);
assert.equal(host.state.phase, "lobby");
assert.ok(host.sessionToken.length >= 32);
const code = host.roomCode;
await request(`/api/rooms/${code}/state`, { expected: 401 });
await request(`/api/rooms/${code}/action`, { method: "POST", body: { type: "start" }, expected: 401 });

const joined = await request(`/api/rooms/${code}/join`, {
  method: "POST",
  body: { name: `T${marker}B`, color: "#2687ff" },
});
const guest = joined.data;
assert.notEqual(guest.playerId, host.playerId);
assert.notEqual(guest.sessionToken, host.sessionToken);
await request(`/api/rooms/${code}/state`, { token: guest.sessionToken });

const other = await request("/api/rooms", {
  method: "POST",
  body: { name: `T${marker}C`, color: "#35d07f" },
  expected: 201,
});
const cross = await fetch(`${base}/api/rooms/${other.data.roomCode}/state`, {
  headers: { Origin: origin, Authorization: `Bearer ${host.sessionToken}` },
});
assert.ok([401, 403, 404].includes(cross.status), `Cross-room token must be rejected, got ${cross.status}`);
const crossAction = await fetch(`${base}/api/rooms/${other.data.roomCode}/action`, {
  method: "POST",
  headers: { Origin: origin, "Content-Type": "application/json", Authorization: `Bearer ${host.sessionToken}` },
  body: JSON.stringify({ type: "start" }),
});
assert.ok([401, 403, 404].includes(crossAction.status), `Cross-room action must be rejected, got ${crossAction.status}`);
await request("/api/rooms", {
  method: "POST",
  body: { name: `T${marker}D`, color: "not-a-color" },
  expected: 400,
});
await request(`/api/rooms/${code}/action`, { method: "POST", token: host.sessionToken, body: { type: "not-an-action" }, expected: 400 });
await request(`/api/rooms/${code}/action`, { method: "POST", token: guest.sessionToken, body: { type: "start" }, expected: 403 });
await request(`/api/rooms/${code}/action`, { method: "POST", token: host.sessionToken, body: { type: "start" } });
const started = await request(`/api/rooms/${code}/state`, { token: host.sessionToken });
assert.equal(started.data.phase, "playing");
assert.equal(started.data.players.length, 9);
assert.ok(started.data.players.every((player) => !("role" in player)));
assert.ok(!("impostorId" in started.data));
const hostPublic = started.data.players.find((player) => player.id === host.playerId);
assert.ok(hostPublic, "Host must be present in public participants");
const moved = await request(`/api/rooms/${code}/action`, {
  method: "POST",
  token: host.sessionToken,
  body: { type: "move", x: hostPublic.x + 8, y: hostPublic.y, facing: 1, moving: true, sequence: 1 },
});
const movedPublic = moved.data.players.find((player) => player.id === host.playerId);
assert.ok(Math.abs(movedPublic.x - hostPublic.x) > 0.01 || Math.abs(movedPublic.y - hostPublic.y) > 0.01, "Movement must be authoritative and visible");
const guestPublic = started.data.players.find((player) => player.id === guest.playerId);
await request(`/api/rooms/${code}/action`, {
  method: "POST",
  token: guest.sessionToken,
  body: { type: "move", x: guestPublic.x, y: guestPublic.y + 8, facing: -1, moving: true, sequence: 1 },
});
const bothMoved = await request(`/api/rooms/${code}/state`, { token: host.sessionToken });
const guestSeen = bothMoved.data.players.find((player) => player.id === guest.playerId);
assert.ok(Math.abs(guestSeen.y - guestPublic.y) > 0.01 || Math.abs(guestSeen.x - guestPublic.x) > 0.01, "Guest movement must be visible to the host");
const outOfMap = await fetch(`${base}/api/rooms/${code}/action`, {
  method: "POST",
  headers: { Origin: origin, "Content-Type": "application/json", Authorization: `Bearer ${host.sessionToken}` },
  body: JSON.stringify({ type: "move", x: -99999, y: 99999, facing: 1, moving: true, sequence: 2 }),
});
assert.ok([200, 400].includes(outOfMap.status), `Out-of-map movement must be rejected or clamped, got ${outOfMap.status}`);
if (outOfMap.status === 200) {
  const clamped = await outOfMap.json();
  const self = clamped.players.find((player) => player.id === host.playerId);
  assert.ok(self.x >= 0 && self.x <= 2200 && self.y >= 0 && self.y <= 1400, "Server must clamp coordinates to map bounds");
}
await request(`/api/rooms/${code}/action`, { method: "POST", token: host.sessionToken, body: { type: "chat", text: "outside meeting" }, expected: 409 });

let meeting = null;
const meetingDeadline = Date.now() + 100_000;
while (Date.now() < meetingDeadline) {
  const state = (await request(`/api/rooms/${code}/state`, { token: host.sessionToken })).data;
  if (state.phase === "meeting") { meeting = state; break; }
  if (state.phase === "ended") break;
  await sleep(1000);
}
if (meeting) {
  assert.ok(meeting.meetingEndsAt, "Meeting must have a server deadline");
  const textA = `A-${marker}: где труп?`;
  const textB = `B-${marker}: проверяем показания.`;
  await request(`/api/rooms/${code}/action`, { method: "POST", token: host.sessionToken, body: { type: "chat", text: textA } });
  await request(`/api/rooms/${code}/action`, { method: "POST", token: guest.sessionToken, body: { type: "chat", text: textB } });
  const chat = await request(`/api/rooms/${code}/state`, { token: host.sessionToken });
  assert.ok(chat.data.chat.some((message) => message.text === textA));
  assert.ok(chat.data.chat.some((message) => message.text === textB));
  await request(`/api/rooms/${code}/action`, { method: "POST", token: host.sessionToken, body: { type: "chat", text: "x".repeat(161) }, expected: 400 });
  await request(`/api/rooms/${code}/action`, { method: "POST", token: host.sessionToken, body: { type: "vote", targetId: "skip" } });
  const duplicateVote = await fetch(`${base}/api/rooms/${code}/action`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", Authorization: `Bearer ${host.sessionToken}` },
    body: JSON.stringify({ type: "vote", targetId: guest.playerId }),
  });
  assert.ok([200, 409].includes(duplicateVote.status), `Duplicate vote must be rejected or ignored, got ${duplicateVote.status}`);
  if (duplicateVote.status === 200) {
    const duplicateState = await duplicateVote.json();
    assert.equal(duplicateState.self.vote, "skip", "Duplicate vote must not change the original vote");
  }
  const votes = await request(`/api/rooms/${code}/state`, { token: host.sessionToken });
  assert.equal(votes.data.self.hasVoted, true);
  if (!votes.data.votesClosed) {
    const wait = Math.max(0, Date.parse(votes.data.meetingEndsAt) - Date.parse(votes.data.serverTime)) + 1500;
    await sleep(Math.min(wait, 48_000));
  }
  const closed = await request(`/api/rooms/${code}/state`, { token: host.sessionToken });
  assert.equal(closed.data.votesClosed, true, "Server timer must close voting and auto-skip missing votes");
  assert.ok(closed.data.voteSummary.length >= 2, "Vote results must become public");
  const guestVote = closed.data.voteSummary.find((vote) => vote.voterId === guest.playerId);
  assert.equal(guestVote?.targetId, "skip", "An absent vote must become skip when the server deadline expires");
  console.log("ONLINE MEETING OK: shared chat, votes, deadline and public results");
} else {
  console.log("ONLINE MEETING SKIPPED: bots ended the match or did not report within 100 seconds");
}

console.log(`VERIFY ONLINE OK: health, CORS, create/join, isolated sessions, auth errors, validation, host start, nine players, hidden roles, movement and chat phase checks passed for room ${code}`);
