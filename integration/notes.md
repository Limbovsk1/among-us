# Multiplayer integration notes

- Backend chat ID: `1a275f2e-cd32-856c-8000-09dd802de86c`
- Access explicitly chosen by the user: **public online rooms**.
- Contract: `backend-requirements.md` and `openapi.yaml` in this directory.
- Initial development turn completed without a version: the remote environment reported that both attachments were missing.
- Next action: reattach the same contract in the existing chat; do not create a second backend chat.
- Reupload also arrived empty in the remote environment; a streaming read then disconnected, but `chat status` confirmed the second turn completed without a version.
- Next action: paste both contract documents directly into the existing chat, as explicitly requested by the remote developer.
- Direct text delivery succeeded: chat status shows the complete requirements and OpenAPI documents in the user message and the backend developer is generating the implementation.
- Saved publishable version: `8d5483cdcdac` (app version `1a2760ce-8312-8625-8000-00004c9c62cd`). Remote production acceptance: 75/75 assertions; unit tests: 7/7. Persistence, restart durability and rate limiting were also verified remotely.
- Remote limitations: single-instance/in-memory rate limiting, lazy 2-hour TTL cleanup, no mid-game bot replacement for departed humans.
- Published website app ID: `1a2760ce-7f62-84ae-8000-0000378ecc51`; URL: `https://wcmjegdvibsk4.kimi.place`; status readback confirms `visibility: public`, published state and version `1a2760ce-8312-8625-8000-00004c9c62cd`.
- Deployed `GET /api/health` returned HTTP 200 JSON `{ok:true}` and reflected `http://localhost:7100` CORS. Full deployed API acceptance is running before frontend connection.
- Deployed API acceptance passed locally in room `CCMGBE`: health, preflight/actual/error CORS, create/join, session isolation, 400/401/403/409 envelopes, host start, nine participants, role secrecy, both players' movement, map bounds, shared meeting chat, 161-character rejection, duplicate-vote protection, server deadline, absent-vote skip and public results.
- Concurrency fix saved as version `33932172ea9a` (app version `1a276290-a4e2-8a61-8000-0000bfc45c88`): per-room serialization, read-only write elimination, 30-second liveness persistence and 8-attempt jittered CAS backoff. Remote regression: zero errors in 193 requests and zero in 319–322 requests; production acceptance 77/77 and unit tests 7/7.
- Publish readback confirms the concurrency fix is live: `visibility: public`, published state and published version `1a276290-a4e2-8a61-8000-0000bfc45c88` at the unchanged public URL.
- Deployed v2 two-browser acceptance passed in room `GAM2U4`: independent sessions, host start, nine participants, remote movement, shared chat, meeting deadline and synchronized voting. No unexpected HTTP 5xx; three `INVALID_PHASE` HTTP 409 responses during phase transitions were handled by the client.
- Final deployed v2 API acceptance passed in room `G88YFE`, including shared meeting chat, duplicate-vote protection, the 45-second deadline, automatic skip and public results.
- Final local production build and both single-player role suites passed: controls, animations, tasks, kills, reports, AI, witness voting, chat, countdown, automatic skip, voting, resize, persistence and console checks.
