# Space Suspects — authoritative multiplayer backend

Build a deployable backend for an existing local TypeScript/React/Vite Canvas 2D game. Do not rebuild the frontend. The local frontend will connect to this API after deployment and verification.

## Product requirements

- Public internet rooms joined by a six-character room code. No accounts and no personal data.
- Two to nine human players per room; on start, fill empty seats with server-controlled bots to nine total participants.
- The server is authoritative for roles, positions, alive state, tasks, kills, bodies, reports, meetings, chat, votes, timers and win conditions.
- Preserve the existing single-player game; multiplayer is an additional client mode.
- Map dimensions: 2200 x 1400. Spawn near (1100,520). Kill range 108, report range 120. Player speed 235 units/second. Meeting duration 45 seconds.
- Roles: exactly one impostor, all other participants crew. Do not expose the impostor or other players' roles in state responses before the match ends.
- Crew tasks: four personal tasks per human, bot task contribution, team task victory. Impostor kills with an eight-second cooldown and line-of-sight/range checks. Bodies can be reported by humans and bots.
- Meeting: 45-second server deadline, shared chat, one vote per living human, skip allowed. When time expires, a missing human vote becomes skip. Count bot votes server-side. A single leading candidate with at least two votes is ejected; ties eject nobody.
- A bot that directly witnessed a kill with clear line of sight to killer and victim must identify the actual killer in chat and vote for that killer. Bots without evidence must not receive hidden knowledge.
- Bot impostor should prefer isolated victims and avoid crowded kills when possible. Bots roam, perform tasks, investigate bodies, report, flee witnesses and vote.
- Crew wins on completed team tasks or impostor ejection. Impostor wins at parity. A killed/ejected human sees the tailored end state.
- Shared meeting chat: maximum 160 characters, plain text, meeting only. Keep the latest 30 messages. Sanitize control characters; never render HTML.
- Rooms expire after two hours of inactivity. Session reconnect is supported with playerId + bearer session token.
- This is a small public prototype: rate-limit requests, validate every action and do not trust client-provided roles, cooldowns, votes or victory state.

## Transport and deployment constraints

Use the exact HTTP contract in `openapi.yaml`. HTTP polling will be used at 5 Hz with client-side movement prediction and interpolation, so WebSockets are not required. All actions use POST to avoid unsupported PATCH/DELETE hosting methods. State is tailored to the authenticated caller.

Enable CORS, including OPTIONS, for:
- http://localhost:7100
- http://127.0.0.1:7100
- http://localhost:5173
- http://127.0.0.1:5173

Allow `Content-Type` and `Authorization` headers and every method used by the contract. Also return CORS headers on errors. The frontend origin is cross-origin, so cookies are not used.

## Authentication and security

- Create/join returns a cryptographically random `playerId` and a high-entropy `sessionToken`.
- Subsequent state/action calls use `Authorization: Bearer <sessionToken>` and the room code path. Locate the player from the token; never trust a playerId supplied in an action body.
- Store only a secure hash of session tokens when practical. Never log tokens.
- Only the host may start or restart a match. Only the authenticated living player may move, kill, task, report or vote for themselves.
- Validate names (1–12 visible characters), colors against the nine-color palette, coordinates, phase, action type and vote target.
- Apply per-session and per-IP rate limits. Movement can be accepted at up to 12 requests/second; other actions should be stricter.
- No privileged shared secret is required in frontend code. Do not invent an API key requirement.

## Persistence and timers

Persist active rooms and their membership/chat/game state with a TTL or equivalent durable mechanism so a single request does not depend on process-local memory. If the platform has a documented atomic room-state store, use it. Meeting deadlines must be calculated from server timestamps on every relevant request, not from a client timer or a long-lived process alone. Apply lazy simulation/ticks to bots and meeting expiration before returning state or accepting an action.

## State response requirements

`GET /api/rooms/{code}/state` returns:
- room code, phase (`lobby`, `playing`, `report`, `meeting`, `ended`), hostId, difficulty, serverTime, meetingEndsAt;
- public participants with id, name, color, x, y, facing, moving, alive, bot;
- public bodies, reported body, reporter id, public vote counts/summary only after voting closes;
- shared meeting chat;
- winner and public end reason when ended;
- `self`: player id, role (only own role), alive, personal tasks, kill cooldown, own vote, hasVoted;
- never include a global impostorId, other participants' roles, bot suspicion targets or hidden AI state.

## Acceptance cases to run before saving a version

1. Health returns JSON `{ "ok": true }` and not an SPA/login page.
2. Create a room with a unique test marker name; join with a second independently authenticated player. Both can read the same room and see each other.
3. Non-host start is forbidden (403). Host start succeeds and state contains nine participants without exposing other roles.
4. Both players send valid movement and read updated positions. Out-of-map movement is rejected or clamped by the server.
5. An unauthenticated state/action request returns 401 JSON. A token from room A cannot act in room B.
6. Invalid name/color/action returns 400 JSON using the documented error envelope.
7. Chat outside a meeting is rejected (409). In a forced/test meeting, two players exchange chat and read both messages; a 161-character message is rejected.
8. Two players vote; duplicate vote is rejected or ignored without changing the first vote. After 45 seconds an absent vote becomes skip and results become public.
9. Verify a business kill/report flow with controlled positions and cooldown. A client cannot kill outside range or during cooldown.
10. Verify CORS preflight and actual business responses from `http://localhost:7100`, including Authorization and Content-Type.
11. Run all contract examples and save a publishable website version. Return the version ID, implemented paths, persistence mechanism, limitations and test results.

Do not claim public deployment. The local agent will explicitly publish the saved version as public, read back policy and URL, then repeat deployed API and browser integration checks.
