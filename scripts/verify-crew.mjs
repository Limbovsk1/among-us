import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DIST = join(ROOT, "dist");
const SHOTS = join(ROOT, "verification-shots");
if (!existsSync(join(DIST, "index.html"))) throw new Error("Run npm run build first");
mkdirSync(SHOTS, { recursive: true });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };
const server = createServer(async (req, res) => {
  try {
    const raw = req.url === "/" ? "/index.html" : (req.url ?? "/").split("?")[0];
    const file = resolve(DIST, "." + decodeURIComponent(raw));
    if (file !== DIST && !file.startsWith(DIST + sep)) { res.writeHead(403).end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch { res.writeHead(404).end(); }
});

let browser;
const candidates = [
  process.env.CHROMIUM_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].filter(Boolean);
for (const executablePath of [null, ...candidates]) {
  try {
    browser = await chromium.launch(executablePath
      ? { executablePath, args: ["--no-sandbox", "--disable-gpu-sandbox"] }
      : {});
    break;
  } catch { /* try the next browser */ }
}
if (!browser) { server.close(); throw new Error("No usable Chromium browser"); }

const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
page.on("pageerror", (error) => errors.push(String(error)));

async function finish(code, message) {
  if (browser) await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
  if (code === 0) console.log(message);
  else { console.error("VERIFY CREW FAIL:", message); process.exitCode = 1; }
}
const snapshot = () => page.evaluate(() => window.__gameDebug?.());
const assert = (condition, message) => { if (!condition) throw new Error(message); };

try {
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const port = server.address().port;
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__GAME_READY__ === true);

  // Lobby settings are real controls and must survive a reload.
  await page.click("#role-crew");
  await page.fill("#player-name", "АРСЕН");
  await page.click('.color-swatch[data-color="#2687ff"]');
  await page.selectOption("#difficulty-select", "hard");
  assert(await page.locator("#role-crew").evaluate((el) => el.classList.contains("selected")), "Crew role was not selected");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("space-suspects.lobby") ?? "null"));
  assert(saved?.role === "crew" && saved?.color === "#2687ff" && saved?.name === "АРСЕН" && saved?.difficulty === "hard", "Lobby settings were not saved");
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__GAME_READY__ === true);
  assert(await page.locator("#role-crew").evaluate((el) => el.classList.contains("selected")), "Saved crew role was not restored after reload");
  assert(await page.locator("#player-name").inputValue() === "АРСЕН", "Saved name was not restored after reload");
  assert(await page.locator("#difficulty-select").inputValue() === "hard", "Saved difficulty was not restored after reload");
  await page.screenshot({ path: join(SHOTS, "09-crew-lobby.png") });

  await page.click("#start-button");
  await page.waitForTimeout(250);
  let state = await snapshot();
  assert(state?.role === "crew" && state.taskGoal === 10, `Crew match did not start correctly: ${JSON.stringify(state)}`);
  assert(await page.locator("#kill-button").isHidden(), "Crew should not have a kill button");
  assert(!(await page.locator("#task-button").isHidden()), "Crew task button is missing");
  assert(await page.locator("#task-list .task-item").count() === 4, "Crew did not receive four tasks");

  // Walk from spawn to the cafeteria station using only WASD, then hold still for the task.
  await page.keyboard.down("KeyD");
  await page.waitForTimeout(570);
  await page.keyboard.up("KeyD");
  await page.keyboard.down("KeyS");
  await page.waitForTimeout(430);
  await page.keyboard.up("KeyS");
  await page.waitForTimeout(120);
  state = await snapshot();
  assert(state?.taskNear === "cafeteria", `Could not reach the first task: ${JSON.stringify(state)}`);
  await page.keyboard.press("KeyF");
  await page.waitForTimeout(350);
  assert((await snapshot())?.activeTask === "cafeteria", "F did not start the nearby task");
  await page.waitForTimeout(1500);
  state = await snapshot();
  assert((state?.taskProgress ?? 0) >= 1 && state?.activeTask === null, `Task did not complete: ${JSON.stringify(state)}`);
  assert(await page.locator("#task-list .task-item.done").count() === 1, "Completed task was not reflected in the HUD");
  await page.screenshot({ path: join(SHOTS, "10-crew-task.png") });

  // The hidden AI impostor must hunt and kill without any player input.
  let sawHunt = false;
  const huntDeadline = Date.now() + 45000;
  while (Date.now() < huntDeadline) {
    state = await snapshot();
    if (state?.bots.some((bot) => bot.mode === "hunt")) sawHunt = true;
    if ((state?.aiKills ?? 0) > 0 || state?.phase === "ended") break;
    await page.waitForTimeout(150);
  }
  assert(sawHunt, "AI impostor never entered hunt mode");
  assert((state?.aiKills ?? 0) > 0, `AI impostor did not kill anyone: ${JSON.stringify(state)}`);
  assert(state?.phase !== "ended", "Crew match ended before the first AI kill could be inspected");

  // Innocent bots should discover and report the AI's victim, opening a real vote.
  const meetingDeadline = Date.now() + 55000;
  while (Date.now() < meetingDeadline && (await snapshot())?.phase !== "meeting") {
    if ((await snapshot())?.phase === "ended") break;
    await page.waitForTimeout(250);
  }
  state = await snapshot();
  assert(state?.phase === "meeting", `AI kill did not lead to a meeting: ${JSON.stringify(state)}`);
  const playerCard = page.locator('button[data-vote-id="player"]');
  assert((await playerCard.locator("b").textContent()) === "АРСЕН", "Vote card does not use the lobby name");
  assert((await playerCard.evaluate((el) => el.style.getPropertyValue("--crew"))) === "#2687ff", "Vote card does not use the selected color");
  const witnesses = state.bots.filter((bot) => bot.alive && bot.suspicion >= 80 && bot.suspectId);
  assert(await page.locator("#chat-messages .chat-message.evidence").count() === witnesses.length, "AI witness evidence does not match what bots actually saw");
  await page.fill("#chat-input", "Где нашли труп?");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
  assert(await page.locator("#chat-messages .chat-message.player").count() === 1, "Crew chat did not accept a player message");
  const contextualReply = (await page.locator("#chat-messages").textContent()) ?? "";
  assert(contextualReply.includes("По репорту труп нашли") || contextualReply.includes("Именно там я его обнаружил"), "Bots did not answer the location question with meeting context");
  await page.screenshot({ path: join(SHOTS, "11-crew-meeting.png") });
  await page.click("#skip-vote-button");
  assert(!(await page.locator("#meeting-result").isHidden()), "Crew voting did not produce a result");
  const summary = (await page.locator("#vote-summary").textContent()) ?? "";
  for (const witness of witnesses) {
    const voter = await page.locator(`button[data-vote-id="${witness.id}"] b`).textContent();
    const suspect = witness.suspectId === "player" ? "ВЫ" : await page.locator(`button[data-vote-id="${witness.suspectId}"] b`).textContent();
    assert(summary.includes(`${voter} → ${suspect}`), `Witness ${voter} voted against the wrong suspect`);
  }
  await page.click("#meeting-continue-button");
  await page.waitForTimeout(200);
  state = await snapshot();
  assert(state?.phase === "playing" || state?.phase === "ended", `Vote continuation failed: ${JSON.stringify(state)}`);
  assert(errors.length === 0, `${errors.length} console error(s): ${errors[0]}`);
  await finish(0, "VERIFY CREW OK: lobby, persistence, role UI, WASD task, AI hunt/kill, bot report, chat, witness votes, voting and console all passed");
} catch (error) {
  await finish(1, error instanceof Error ? error.stack ?? error.message : String(error));
}
