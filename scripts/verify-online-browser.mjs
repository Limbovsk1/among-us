import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DIST = join(ROOT, "dist");
const SHOTS = join(ROOT, "verification-shots");
mkdirSync(SHOTS, { recursive: true });
if (!existsSync(join(DIST, "index.html"))) throw new Error("Run npm run build with VITE_API_BASE_URL first.");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };
const server = createServer(async (req, res) => {
  try {
    const raw = req.url === "/" ? "/index.html" : req.url.split("?")[0];
    const file = resolve(DIST, `.${decodeURIComponent(raw)}`);
    if (file !== DIST && !file.startsWith(DIST + sep)) { res.writeHead(403).end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch { res.writeHead(404).end(); }
});
let serverListening = false;
try {
  const preview = await fetch("http://127.0.0.1:7100/", { signal: AbortSignal.timeout(1500) });
  if (!preview.ok) throw new Error("Preview is unavailable");
} catch {
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(7100, "127.0.0.1", resolveListen);
  });
  serverListening = true;
}

let browser;
try {
  const candidates = [
    process.env.CHROMIUM_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter(Boolean);
  for (const executablePath of [null, ...candidates]) {
    try {
      browser = await chromium.launch(executablePath
        ? { executablePath, headless: true, args: ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] }
        : { headless: true, args: ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] });
      break;
    } catch { /* Try the next installed browser. */ }
  }
  if (!browser) throw new Error("No usable Chromium/Chrome/Edge browser found");
  const contextA = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const contextB = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const host = await contextA.newPage();
  const guest = await contextB.newPage();
  const errors = [];
  const httpErrors = [];
  const syncRequests = [];
  for (const [label, page] of [["host", host], ["guest", guest]]) {
    page.on("console", (message) => {
      if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) errors.push(`${label}: ${message.text()}`);
    });
    page.on("pageerror", (error) => errors.push(`${label}: ${error}`));
    page.on("request", (request) => {
      if (!request.url().includes("/api/rooms/")) return;
      const body = request.postData() || "";
      const type = request.url().includes("/state") ? "state" : body.includes('"type":"move"') ? "move" : null;
      if (type) syncRequests.push({ label, type, at: Date.now() });
    });
    page.on("response", (response) => {
      if (response.status() < 400 || !response.url().includes("/api/")) return;
      void response.text().then((body) => httpErrors.push({ label, status: response.status(), url: response.url(), body: body.slice(0, 500) })).catch(() => {
        httpErrors.push({ label, status: response.status(), url: response.url(), body: "unavailable" });
      });
    });
    await page.goto("http://127.0.0.1:7100/", { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.__GAME_READY__ === true);
    await page.click("#online-mode-button");
  }
  assert.equal(await host.evaluate(() => window.__gameDebug().online.enabled), true, "Online mode must be selectable");
  await host.fill("#player-name", `H${Date.now().toString(36).slice(-5)}`.toUpperCase());
  await guest.fill("#player-name", `G${Date.now().toString(36).slice(-5)}`.toUpperCase());
  await guest.click('[data-color="#2687ff"]');
  await host.click("#create-room-button");
  await host.waitForSelector("#online-room-panel:not([hidden])", { timeout: 15000 });
  const code = (await host.textContent("#online-room-code")).trim();
  assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  await guest.fill("#room-code-input", code);
  await guest.click("#join-room-button");
  await guest.waitForSelector("#online-room-panel:not([hidden])", { timeout: 15000 });
  await host.waitForFunction(() => document.querySelectorAll("#online-player-list .online-player").length === 2);
  await host.screenshot({ path: join(SHOTS, "online-lobby.png") });
  await host.click("#online-start-button");
  for (const page of [host, guest]) {
    await page.waitForFunction(() => window.__gameDebug().phase === "playing" && window.__gameDebug().online.players === 9, null, { timeout: 15000 });
    assert.equal(await page.locator("#title-screen").isHidden(), true);
  }
  const guestId = await guest.evaluate(() => window.__gameDebug().online.selfId);
  const before = await host.evaluate((id) => window.__gameDebug().bots.find((bot) => bot.id === id)?.x, guestId);
  assert.equal(typeof before, "number", "Host must render the guest as a remote participant");
  await guest.keyboard.down("KeyD");
  await guest.waitForTimeout(650);
  await guest.keyboard.up("KeyD");
  await host.waitForFunction(({ id, x }) => {
    const remote = window.__gameDebug().bots.find((bot) => bot.id === id);
    return remote && Math.abs(remote.x - x) > 20;
  }, { id: guestId, x: before }, { timeout: 10000 });
  const guestState = await guest.evaluate(() => window.__gameDebug());
  const hostState = await host.evaluate(() => window.__gameDebug());
  assert.ok(guestState.online.selfId && hostState.online.selfId && guestState.online.selfId !== hostState.online.selfId);
  assert.equal(guestState.online.code, code);
  assert.equal(hostState.online.code, code);
  const syncStartedAt = Date.now();
  await guest.keyboard.down("KeyD");
  const motion = await host.evaluate(async (id) => {
    let previous = null;
    let frames = 0;
    let maxStep = 0;
    const startedAt = performance.now();
    await new Promise((resolveMotion) => {
      const frame = (now) => {
        const remote = window.__gameDebug().bots.find((bot) => bot.id === id);
        if (remote && previous) {
          const step = Math.hypot(remote.x - previous.x, remote.y - previous.y);
          maxStep = Math.max(maxStep, step);
          frames++;
        }
        if (remote) previous = { x: remote.x, y: remote.y };
        if (now - startedAt < 1600) requestAnimationFrame(frame);
        else resolveMotion();
      };
      requestAnimationFrame(frame);
    });
    return { frames, maxStep };
  }, guestId);
  await guest.keyboard.up("KeyD");
  const syncEndedAt = Date.now();
  const guestMoves = syncRequests.filter((request) => request.label === "guest" && request.type === "move" && request.at >= syncStartedAt && request.at <= syncEndedAt).length;
  const guestPolls = syncRequests.filter((request) => request.label === "guest" && request.type === "state" && request.at >= syncStartedAt && request.at <= syncEndedAt).length;
  assert.ok(guestMoves >= 9, `Move-driven sync should approach 10 Hz, got ${guestMoves} requests in 1.6 s`);
  assert.ok(guestPolls <= 1, `Playing movement should not duplicate GET polling, got ${guestPolls} polls`);
  assert.ok(motion.frames >= 25, `Remote motion should be rendered continuously, got ${motion.frames} frames`);
  assert.ok(motion.maxStep < 55, `Remote interpolation should avoid visible teleports, got ${motion.maxStep.toFixed(1)} px/frame`);
  const optimizedDebug = await guest.evaluate(() => window.__gameDebug().online);
  assert.ok(optimizedDebug.pendingMoves <= 3, "Move pipeline must stay bounded");
  assert.ok(optimizedDebug.appliedMoveSequence > 0, "Move responses must be applied in sequence");
  assert.ok(optimizedDebug.rttMs > 0, "RTT instrumentation must be available");
  console.log(`ONLINE PERFORMANCE OK: ${guestMoves} moves/1.6 s, ${guestPolls} duplicate polls, max remote step ${motion.maxStep.toFixed(2)} px/frame, RTT ${optimizedDebug.rttMs} ms`);
  if (process.env.ONLINE_BROWSER_SHORT === "1") await host.waitForTimeout(12000);

  let meetingSeen = false;
  const deadline = Date.now() + (process.env.ONLINE_BROWSER_SHORT === "1" ? 0 : 100000);
  while (Date.now() < deadline) {
    const phase = await host.evaluate(() => window.__gameDebug().phase);
    if (phase === "meeting") { meetingSeen = true; break; }
    if (phase === "ended") break;
    await host.waitForTimeout(1000);
  }
  if (meetingSeen) {
    await guest.waitForFunction(() => window.__gameDebug().phase === "meeting", null, { timeout: 5000 });
    const marker = `SYNC-${Date.now().toString(36).slice(-5)}`;
    await host.fill("#chat-input", marker);
    await host.click("#chat-send");
    await guest.waitForFunction((text) => document.querySelector("#chat-messages")?.textContent?.includes(text), marker, { timeout: 10000 });
    assert.match(await host.textContent("#meeting-timer"), /00:\d{2}/);
    await host.screenshot({ path: join(SHOTS, "online-meeting.png") });
    await host.click("#skip-vote-button");
    await host.waitForFunction(() => window.__gameDebug().online.votesClosed, null, { timeout: 50000 });
    await guest.waitForFunction(() => window.__gameDebug().online.votesClosed, null, { timeout: 5000 });
    for (const page of [host, guest]) {
      const phase = await page.evaluate(() => window.__gameDebug().phase);
      if (phase === "meeting") assert.equal(await page.locator("#meeting-result").isVisible(), true);
      else if (phase === "ended") assert.equal(await page.locator("#end-screen").isVisible(), true);
      else {
        assert.equal(phase, "playing", "After the deadline players may return directly to the station");
        assert.equal(await page.locator("#meeting-screen").isHidden(), true);
      }
    }
  }
  await host.waitForTimeout(250);
  assert.deepEqual(errors, [], `Browser JavaScript errors: ${errors.join("\n")}`);
  assert.deepEqual(httpErrors.filter((error) => error.status >= 500), [], `Unexpected server errors: ${JSON.stringify(httpErrors.filter((error) => error.status >= 500), null, 2)}`);
  const conflicts = httpErrors.filter((error) => error.status === 409).length;
  console.log(`VERIFY ONLINE BROWSER OK: two isolated clients, room ${code}, host start, nine participants, remote movement${meetingSeen ? ", shared chat, timer and synchronized voting" : " (short movement-only run)"}; handled phase conflicts: ${conflicts}`);
  await contextA.close();
  await contextB.close();
} finally {
  if (browser) await browser.close();
  if (serverListening) await new Promise((resolveClose) => server.close(resolveClose));
}
