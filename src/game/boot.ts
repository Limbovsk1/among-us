import { AudioSystem } from "./audio";
import { GameLoop } from "./engine";
import { Input } from "./input";
import { canMove, createMap, findPath, hasLineOfSight, roomAt, type GameMap } from "./map";
import {
  CREW_COLORS, PLAYER_COLOR, WORLD_H, WORLD_W,
  type Crew, type DeadBody, type Particle, type Phase, type PlayerRole, type Difficulty,
} from "./model";
import { createPlayerTasks, type TaskStation } from "./tasks";
import { ONLINE_ENABLED, OnlineClient, OnlineError, type OnlineAction, type OnlineGameState } from "./online";
import { drawBotStatus, drawCrewmate, drawDeadBody, drawInteractionRing, drawKillEffect, drawParticles, drawTaskStation } from "./render";

declare global {
  interface Window {
    __gameProbe?: () => { x: number; y: number; z: number };
    __GAME_READY__?: boolean;
    __gameDebug?: () => {
      phase: Phase; role: PlayerRole; x: number; y: number; alive: number; bodies: number;
      killCooldown: number; target: string | null; bodyNear: string | null; meetingTimeLeft: number;
      taskProgress: number; taskGoal: number; taskNear: string | null; activeTask: string | null; aiKills: number;
      fps: number; renderer: string; killAnimation: number; particles: number;
      online: { enabled: boolean; connected: boolean; code: string | null; players: number; selfId: string | null; votesClosed: boolean; rttMs: number; pendingMoves: number; appliedMoveSequence: number };
      bots: Array<{ id: string; mode: string; x: number; y: number; alive: boolean; suspicion: number; suspectId: string | null }>;
    };
  }
}

interface Session { dispose: () => void }
let session: Session | null = null;

const KILL_RANGE = 108;
const REPORT_RANGE = 120;
const KILL_COOLDOWN = 8;
const PLAYER_SPEED = 235;
const BOT_COUNT = 8;
const BOT_TASK_GOAL = 6;
const TASK_GOAL = 4 + BOT_TASK_GOAL;
const AI_KILL_RANGE = 72;
const MEETING_DURATION = 45;

type EndReason = "parity" | "tasks" | "impostorEjected" | "ejected" | "killed";

function mulberry32(seed: number): () => number {
  return () => {
    let t = seed += 0x6d2b79f5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function readWins(): number {
  try {
    const value = Number.parseInt(localStorage.getItem("space-suspects.wins") ?? "0", 10);
    return Number.isFinite(value) && value >= 0 ? Math.min(value, 9999) : 0;
  } catch { return 0; }
}

interface LobbySettings {
  role: PlayerRole;
  color: string;
  name: string;
  difficulty: Difficulty;
}

function loadLobbySettings(): LobbySettings {
  const fallback: LobbySettings = { role: "impostor", color: PLAYER_COLOR, name: "АРСЕН", difficulty: "normal" };
  try {
    const raw = localStorage.getItem("space-suspects.lobby");
    if (!raw) return fallback;
    const value = JSON.parse(raw) as Partial<LobbySettings>;
    const colors = [PLAYER_COLOR, ...CREW_COLORS];
    return {
      role: value.role === "crew" ? "crew" : "impostor",
      color: typeof value.color === "string" && colors.includes(value.color) ? value.color : PLAYER_COLOR,
      name: typeof value.name === "string" && value.name.trim() ? value.name.trim().slice(0, 12).toUpperCase() : "АРСЕН",
      difficulty: value.difficulty === "easy" || value.difficulty === "hard" ? value.difficulty : "normal",
    };
  } catch { return fallback; }
}

function saveLobbySettings(settings: LobbySettings): void {
  try { localStorage.setItem("space-suspects.lobby", JSON.stringify(settings)); } catch { /* optional storage */ }
}

export function startGame(canvas: HTMLCanvasElement): void {
  stopGame();
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Canvas 2D is not available in this browser");
  const ctx: CanvasRenderingContext2D = context;

  const input = new Input(canvas);
  const audio = new AudioSystem();
  const map: GameMap = createMap();
  const rng = mulberry32(0x51a7e);
  const chatRng = mulberry32(0xc0ffee);
  const lobby = loadLobbySettings();
  const unsub: Array<() => void> = [];
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const titleScreen = get("title-screen");
  const pauseScreen = get("pause-screen");
  const meetingScreen = get("meeting-screen");
  const endScreen = get("end-screen");
  const reportBanner = get("report-banner");
  const killButton = get<HTMLButtonElement>("kill-button");
  const taskButton = get<HTMLButtonElement>("task-button");
  const reportButton = get<HTMLButtonElement>("report-button");
  const skipVoteButton = get<HTMLButtonElement>("skip-vote-button");
  const voteGrid = get("vote-grid");
  const meetingResult = get("meeting-result");
  const particles: Particle[] = Array.from({ length: 96 }, () => ({
    active: false, x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 1, size: 2, gravity: 0, color: "#ef3340",
  }));
  const stars = Array.from({ length: 130 }, (_, index) => ({
    x: rng() * 1600, y: rng() * 1000, size: 0.5 + rng() * 1.6, depth: 0.15 + rng() * 0.65, index,
  }));

  const player: Crew = {
    id: "player", name: lobby.name, color: lobby.color, x: 1100, y: 520, alive: true,
    facing: 1, speed: PLAYER_SPEED, walk: 0, moving: false, path: [], pathIndex: 0,
    think: 0, taskDuration: 0, reportCharge: 0, suspicion: 0, suspectId: null,
    mode: "roam", alert: 0, bodyTarget: null, huntTarget: null, huntRepath: 0, stepTimer: 0,
  };
  const playerVisual: Crew = { ...player, path: [] };
  const crew: Crew[] = [];
  const bodies: DeadBody[] = [];
  const drawOrder: Crew[] = [];
  let playerRole: PlayerRole = lobby.role;
  let impostorId = playerRole === "impostor" ? "player" : "crew-0";
  let playerTasks: TaskStation[] = [];
  let activeTask: TaskStation | null = null;
  let taskStationNear: TaskStation | null = null;
  let botTasksCompleted = 0;
  let aiKillTimer = 20;
  let aiKills = 0;
  let aiKillAnimation = 0;
  let aiKillVictimX = 0;
  let aiKillVictimY = 0;
  let playerDeathTimer = 0;
  let phase: Phase = "title";
  let previousPhase: Phase = "playing";
  let time = 0;
  let killCooldown = 0;
  let killAnimation = 0;
  let killOriginX = player.x;
  let killOriginY = player.y;
  let killVictimX = player.x;
  let killVictimY = player.y;
  let cameraShake = 0;
  let reportTimer = 0;
  let meetingBody: DeadBody | null = null;
  let meetingReporter = "";
  let meetingTimeLeft = MEETING_DURATION;
  let pendingPlayerEjected = false;
  let pendingImpostorEjected = false;
  let pendingWin = false;
  let voted = false;
  let kills = 0;
  let meetings = 0;
  let wins = readWins();
  let toastTimer = 0;
  let viewW = window.innerWidth;
  let viewH = window.innerHeight;
  let dpr = 1;
  let camX = player.x - viewW / 2;
  let camY = player.y - viewH / 2;
  let target: Crew | null = null;
  let bodyNear: DeadBody | null = null;
  let fps = 60;
  let fpsFrames = 0;
  let fpsStamp = performance.now();
  const online = new OnlineClient();
  const onlineTargets = new Map<string, {
    fromX: number; fromY: number; toX: number; toY: number; vx: number; vy: number;
    facing: 1 | -1; moving: boolean; startedAt: number; receivedAt: number; duration: number;
  }>();
  let onlineSetup = false;
  let onlineState: OnlineGameState | null = null;
  let onlinePollTimer = 0;
  let onlineMoveTimer = 0;
  let onlinePolling = false;
  let onlineActionPending = false;
  let onlineMovePending = 0;
  let onlineMoveSequence = 0;
  let onlineAppliedMoveSequence = 0;
  let onlineLastStateTime = 0;
  let onlineRttMs = 0;
  let onlineServerOffset = 0;
  let onlineServerSelfX = player.x;
  let onlineServerSelfY = player.y;
  let onlineOwnVoted = false;
  let onlineMeetingKey = "";
  let onlineChatKey = "";
  let onlineLastErrorAt = 0;
  let onlineEndRecorded = false;

  function resetCrew(): void {
    crew.length = 0;
    const availableColors = [PLAYER_COLOR, ...CREW_COLORS].filter((color) => color !== player.color);
    const colorNames: Record<string, string> = {
      [PLAYER_COLOR]: "КРАСНЫЙ", "#2687ff": "СИНИЙ", "#ffd43b": "ЖЁЛТЫЙ", "#35d07f": "ЗЕЛЁНЫЙ",
      "#ff70b7": "РОЗОВЫЙ", "#ff8b2c": "ОРАНЖЕВЫЙ", "#9b6cff": "ФИОЛЕТОВЫЙ", "#e9f2f5": "БЕЛЫЙ", "#45d9e8": "ГОЛУБОЙ",
    };
    const positions = [
      [1195, 520], [1000, 620], [1950, 300], [300, 300],
      [225, 1120], [1700, 720], [575, 1150], [1150, 1130],
    ];
    for (let i = 0; i < BOT_COUNT; i++) {
      const taskTime = i === 0 ? 5 : 1 + rng() * 4;
      crew.push({
        id: `crew-${i}`, name: colorNames[availableColors[i]], color: availableColors[i], x: positions[i][0], y: positions[i][1],
        alive: true, facing: i % 2 ? -1 : 1, speed: 100 + rng() * 30, walk: rng() * 6,
        moving: false, path: [], pathIndex: 0, think: taskTime, taskDuration: taskTime,
        reportCharge: 0, suspicion: 0, suspectId: null, mode: "task", alert: 0, bodyTarget: null,
        huntTarget: null, huntRepath: 0, stepTimer: rng() * 0.2,
      });
    }
  }
  resetCrew();

  function bind(id: string, handler: () => void): void {
    const element = get<HTMLButtonElement>(id);
    element.addEventListener("click", handler);
    unsub.push(() => element.removeEventListener("click", handler));
  }

  function setText(id: string, value: string): void {
    const element = get(id);
    if (element.textContent !== value) element.textContent = value;
  }

  function syncLobby(): void {
    get("role-impostor").classList.toggle("selected", lobby.role === "impostor");
    get("role-crew").classList.toggle("selected", lobby.role === "crew");
    setText("lobby-role-hint", lobby.role === "impostor"
      ? "Устраняйте экипаж, избегайте свидетелей и переживайте голосования."
      : "Выполняйте задания на F, замечайте убийства и вычислите бота-импостора.");
    get<HTMLInputElement>("player-name").value = lobby.name;
    get<HTMLSelectElement>("difficulty-select").value = lobby.difficulty;
    document.querySelectorAll<HTMLButtonElement>(".color-swatch").forEach((swatch) => {
      swatch.classList.toggle("selected", swatch.dataset.color === lobby.color);
    });
  }

  function selectLobbyRole(role: PlayerRole): void {
    lobby.role = role;
    saveLobbySettings(lobby);
    syncLobby();
    audio.sfx("ui");
  }

  function showToast(message: string): void {
    const toast = get("event-toast");
    toast.textContent = message;
    toast.classList.add("show");
    toastTimer = 2.2;
  }

  function updateMute(): void {
    setText("mute-button", audio.muted ? "🔇" : "🔊");
    get("mute-button").setAttribute("aria-label", audio.muted ? "Включить звук" : "Выключить звук");
  }

  function nextAiKillDelay(): number {
    if (lobby.difficulty === "easy") return 28 + rng() * 10;
    if (lobby.difficulty === "hard") return 14 + rng() * 7;
    return 20 + rng() * 9;
  }

  function setOnlineStatus(message: string, kind: "normal" | "error" | "success" = "normal"): void {
    for (const id of ["online-status", "online-room-status"]) {
      setText(id, message);
      get(id).classList.toggle("error", kind === "error");
      get(id).classList.toggle("success", kind === "success");
    }
  }

  function setOnlineSetup(enabled: boolean): void {
    if (online.connected && !enabled) {
      showToast("Сначала покиньте онлайн-комнату.");
      return;
    }
    onlineSetup = enabled;
    get("local-mode-button").classList.toggle("selected", !enabled);
    get("online-mode-button").classList.toggle("selected", enabled);
    get("local-role-section").hidden = enabled;
    get("difficulty-setting").hidden = enabled;
    get("online-options").hidden = !enabled;
    get("start-button").hidden = enabled;
    get("lobby-layout").classList.toggle("online", enabled);
    setText("lobby-kicker", enabled ? "ЛОББИ · ПУБЛИЧНАЯ СЕТЕВАЯ ИГРА" : "ЛОББИ · ЛОКАЛЬНАЯ ИГРА С БОТАМИ");
    setText("lobby-count-label", enabled ? "2–9 ИГРОКОВ · БОТЫ ДО 9" : "1 ИГРОК · 8 БОТОВ");
    get("network-badge").hidden = !enabled;
    get("pause-button").hidden = enabled;
    get("pause-control").hidden = enabled;
    setText("chat-mode-label", enabled ? "ОНЛАЙН · ОБЩИЙ ЧАТ" : "ЛОКАЛЬНО · С БОТАМИ");
    if (enabled && !ONLINE_ENABLED) setOnlineStatus("Сервер пока недоступен. Одиночный режим продолжает работать.", "error");
    else if (enabled) setOnlineStatus("2–9 игроков · свободные места займут боты");
    audio.sfx("ui");
  }

  function updateOnlineLobby(state: OnlineGameState): void {
    get("setup-panel").hidden = true;
    get("online-room-panel").hidden = false;
    setText("online-room-code", state.code);
    const list = get("online-player-list");
    list.replaceChildren();
    for (const participant of state.players) {
      const item = document.createElement("div");
      item.className = "online-player";
      item.style.setProperty("--crew", participant.color);
      const name = document.createElement("span");
      name.textContent = participant.name;
      const tag = document.createElement("small");
      tag.textContent = participant.id === state.hostId ? "ХОСТ" : participant.bot ? "БОТ" : participant.id === state.self.id ? "ВЫ" : "ИГРОК";
      item.append(name, tag);
      list.append(item);
    }
    const humans = state.players.filter((participant) => !participant.bot).length;
    const isHost = state.self.id === state.hostId;
    const start = get<HTMLButtonElement>("online-start-button");
    start.hidden = !isHost;
    start.disabled = onlineActionPending || humans < 2;
    setText("online-room-status", humans < 2
      ? "Нужен ещё хотя бы один игрок. Отправьте код другу."
      : `${humans} игроков в комнате · при старте боты заполнят состав до 9.`);
  }

  async function runOnlineAction(action: OnlineAction, quiet = false): Promise<boolean> {
    if (!online.connected || onlineActionPending) return false;
    onlineActionPending = true;
    try {
      const state = await online.action(action);
      applyOnlineState(state);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Не удалось выполнить действие.";
      if (!quiet) showToast(message);
      if (phase === "title") setOnlineStatus(message, "error");
      return false;
    } finally {
      onlineActionPending = false;
      if (onlineState?.phase === "lobby") updateOnlineLobby(onlineState);
    }
  }

  async function createOnlineRoom(): Promise<void> {
    if (onlineActionPending) return;
    if (!ONLINE_ENABLED) { setOnlineStatus("Адрес сервера не настроен. Выберите режим «С ботами».", "error"); return; }
    onlineActionPending = true;
    get<HTMLButtonElement>("create-room-button").disabled = true;
    get<HTMLButtonElement>("join-room-button").disabled = true;
    setOnlineStatus("Создаём комнату…");
    try {
      const state = await online.createRoom(lobby.name, lobby.color, lobby.difficulty);
      onlineSetup = true;
      applyOnlineState(state);
      setOnlineStatus("Комната создана. Отправьте код другу.", "success");
    } catch (error) {
      setOnlineStatus(error instanceof Error ? error.message : "Не удалось создать комнату.", "error");
    } finally {
      onlineActionPending = false;
      get<HTMLButtonElement>("create-room-button").disabled = false;
      get<HTMLButtonElement>("join-room-button").disabled = false;
    }
  }

  async function joinOnlineRoom(): Promise<void> {
    if (onlineActionPending) return;
    const code = get<HTMLInputElement>("room-code-input").value.trim().toUpperCase();
    if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(code)) {
      setOnlineStatus("Введите корректный код из 6 символов.", "error");
      return;
    }
    onlineActionPending = true;
    get<HTMLButtonElement>("create-room-button").disabled = true;
    get<HTMLButtonElement>("join-room-button").disabled = true;
    setOnlineStatus("Подключаемся к комнате…");
    try {
      const state = await online.joinRoom(code, lobby.name, lobby.color);
      onlineSetup = true;
      applyOnlineState(state);
      setOnlineStatus("Вы в комнате. Ждём начала матча.", "success");
    } catch (error) {
      setOnlineStatus(error instanceof Error ? error.message : "Не удалось войти в комнату.", "error");
    } finally {
      onlineActionPending = false;
      get<HTMLButtonElement>("create-room-button").disabled = false;
      get<HTMLButtonElement>("join-room-button").disabled = false;
    }
  }

  async function leaveOnlineRoom(): Promise<void> {
    if (online.connected) await runOnlineAction({ type: "leave" }, true);
    online.session = null;
    try { sessionStorage.removeItem("space-suspects.online"); } catch { /* optional storage */ }
    onlineState = null;
    onlineTargets.clear();
    onlineMovePending = 0;
    onlineMoveSequence = 0;
    onlineAppliedMoveSequence = 0;
    onlineLastStateTime = 0;
    onlineRttMs = 0;
    onlineServerOffset = 0;
    onlinePollTimer = 0;
    onlineMoveTimer = 0;
    onlineMeetingKey = "";
    onlineChatKey = "";
    onlineEndRecorded = false;
    get("online-room-panel").hidden = true;
    get("setup-panel").hidden = false;
    player.id = "player";
    resetCrew();
    setOnlineSetup(false);
    returnToLobby();
  }

  function handleOnlineError(error: unknown): void {
    const now = Date.now();
    if (now - onlineLastErrorAt <= 5000) return;
    const message = error instanceof OnlineError && error.status === 401
      ? "Сессия комнаты истекла. Выйдите и подключитесь снова."
      : "Связь с сервером прервана. Пытаемся восстановить…";
    showToast(message);
    if (phase === "title") setOnlineStatus(message, "error");
    onlineLastErrorAt = now;
  }

  async function pollOnline(): Promise<void> {
    if (!online.connected || onlinePolling) return;
    onlinePolling = true;
    const roomCode = online.session?.roomCode;
    const startedAt = Date.now();
    try {
      const state = await online.getState();
      if (!online.connected || online.session?.roomCode !== roomCode) return;
      applyOnlineState(state, startedAt);
      onlineLastErrorAt = 0;
    } catch (error) {
      handleOnlineError(error);
    } finally {
      onlinePolling = false;
    }
  }

  function syncOnlinePlayers(state: OnlineGameState): void {
    const present = new Set<string>();
    const now = performance.now();
    for (const participant of state.players) {
      present.add(participant.id);
      if (participant.id === state.self.id) {
        player.id = participant.id;
        player.name = participant.name;
        player.color = participant.color;
        player.alive = participant.alive;
        if (!player.moving || state.phase !== "playing") player.facing = participant.facing;
        onlineServerSelfX = participant.x;
        onlineServerSelfY = participant.y;
        if (Math.hypot(player.x - participant.x, player.y - participant.y) > 240 || state.phase === "lobby") {
          player.x = participant.x;
          player.y = participant.y;
        }
        continue;
      }
      let member = crew.find((item) => item.id === participant.id);
      if (!member) {
        member = {
          id: participant.id, name: participant.name, color: participant.color, x: participant.x, y: participant.y,
          alive: participant.alive, facing: participant.facing, speed: PLAYER_SPEED, walk: 0, moving: participant.moving,
          path: [], pathIndex: 0, think: 0, taskDuration: 0, reportCharge: 0, suspicion: 0, suspectId: null,
          mode: "roam", alert: 0, bodyTarget: null, huntTarget: null, huntRepath: 0, stepTimer: 0,
        };
        crew.push(member);
      }
      member.name = participant.name;
      member.color = participant.color;
      member.alive = participant.alive;
      const previousTarget = onlineTargets.get(participant.id);
      const teleported = Math.hypot(member.x - participant.x, member.y - participant.y) > 320;
      if (teleported) {
        member.x = participant.x;
        member.y = participant.y;
      }
      if (previousTarget && !teleported
        && Math.hypot(previousTarget.toX - participant.x, previousTarget.toY - participant.y) < 0.01) {
        previousTarget.receivedAt = now;
        previousTarget.facing = participant.facing;
        previousTarget.moving = participant.moving;
        continue;
      }
      const interval = previousTarget ? Math.max(60, now - previousTarget.receivedAt) : 100;
      const originX = previousTarget?.toX ?? participant.x;
      const originY = previousTarget?.toY ?? participant.y;
      let vx = (participant.x - originX) / (interval / 1000);
      let vy = (participant.y - originY) / (interval / 1000);
      const velocity = Math.hypot(vx, vy);
      if (velocity > PLAYER_SPEED * 1.5) {
        const scale = PLAYER_SPEED * 1.5 / velocity;
        vx *= scale;
        vy *= scale;
      }
      onlineTargets.set(participant.id, {
        fromX: member.x, fromY: member.y, toX: participant.x, toY: participant.y,
        vx: teleported ? 0 : vx, vy: teleported ? 0 : vy,
        facing: participant.facing, moving: participant.moving,
        startedAt: now, receivedAt: now, duration: teleported ? 1 : Math.min(500, Math.max(80, interval)),
      });
    }
    for (let index = crew.length - 1; index >= 0; index--) {
      if (!present.has(crew[index].id)) {
        onlineTargets.delete(crew[index].id);
        crew.splice(index, 1);
      }
    }
  }

  function syncOnlineBodies(state: OnlineGameState): void {
    const oldBodies = new Map(bodies.map((body) => [body.id, body]));
    bodies.length = 0;
    for (const body of state.bodies) {
      bodies.push({ ...body, age: oldBodies.get(body.id)?.age ?? 0 });
      if (!oldBodies.has(body.id) && phase !== "title") {
        burst(body.x, body.y, body.color);
        aiKillAnimation = 0.5;
        aiKillVictimX = body.x;
        aiKillVictimY = body.y;
        audio.sfx("hit");
      }
    }
  }

  function syncOnlineTasks(state: OnlineGameState): void {
    playerTasks = state.self.tasks.map((task) => ({ ...task }));
    activeTask = playerTasks.find((task) => !task.done && task.progress > 0) ?? null;
    updateTaskList();
  }

  function syncOnlineChat(state: OnlineGameState): void {
    const key = state.chat.map((message) => message.id).join("|");
    if (key === onlineChatKey) return;
    onlineChatKey = key;
    const log = get("chat-messages");
    log.replaceChildren();
    for (const message of state.chat) {
      const kind = message.authorId === "system" ? "system" : message.authorId === state.self.id ? "player" : "bot";
      addChatMessage(message.authorName, message.text, message.color, kind, message.witness ? "witness" : null);
    }
  }

  function syncOnlineMeeting(state: OnlineGameState): void {
    onlineOwnVoted = state.self.hasVoted;
    voted = Boolean(state.votesClosed);
    const key = `${state.code}:${state.players.map((participant) => `${participant.id}:${participant.alive}`).join("|")}`;
    if (key !== onlineMeetingKey) {
      onlineMeetingKey = key;
      voteGrid.replaceChildren();
      for (const participant of state.players) {
        const enabled = participant.alive && participant.id !== state.self.id && !onlineOwnVoted && !state.votesClosed && player.alive;
        voteGrid.append(makeVoteCard(participant.id, participant.name, participant.color,
          participant.id === state.self.id ? "ВЫ" : participant.alive ? participant.bot ? "БОТ" : "ИГРОК" : "МЁРТВ",
          enabled, participant.alive ? participant.id === state.self.id ? "player" : "" : "dead"));
      }
    }
    skipVoteButton.hidden = Boolean(state.votesClosed);
    skipVoteButton.disabled = onlineOwnVoted || onlineActionPending || !player.alive;
    const body = state.bodies.find((item) => item.id === state.reportedBodyId) ?? bodies[0];
    const reporter = state.players.find((participant) => participant.id === state.reporterId);
    setText("meeting-subtitle", `${reporter?.name ?? "Экипаж"} обнаружил(а) труп ${body?.name ?? "члена экипажа"}. Обсудите улики и проголосуйте.`);
    setChatEnabled(!state.votesClosed && player.alive);
    syncOnlineChat(state);

    voteGrid.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
      const id = button.dataset.voteId ?? "";
      button.disabled = Boolean(state.votesClosed) || onlineOwnVoted || !player.alive || id === state.self.id || !state.players.find((participant) => participant.id === id)?.alive;
      button.querySelector(".vote-count")?.remove();
      const count = state.votesClosed ? state.voteCounts?.[id] ?? 0 : 0;
      if (count > 0) {
        const badge = document.createElement("span");
        badge.className = "vote-count";
        badge.textContent = String(count);
        button.append(badge);
      }
    });
    meetingResult.hidden = !state.votesClosed;
    if (state.votesClosed) {
      const counts = state.voteCounts ?? {};
      let leader = "";
      let max = 0;
      let tied = false;
      for (const [id, count] of Object.entries(counts)) {
        if (id === "skip") continue;
        if (count > max) { leader = id; max = count; tied = false; }
        else if (count === max) tied = true;
      }
      const ejected = leader && !tied && max >= 2 ? state.players.find((participant) => participant.id === leader) : null;
      setText("meeting-result-title", ejected ? `${ejected.name} ИЗГНАН` : "НИКТО НЕ ИЗГНАН");
      setText("meeting-result-copy", ejected ? "Решение принято большинством. Роль раскроется в конце матча." : "Недостаточно голосов или ничья. Экипаж возвращается к работе.");
      const summary = get("vote-summary");
      summary.replaceChildren();
      for (const vote of state.voteSummary ?? []) {
        const voter = state.players.find((participant) => participant.id === vote.voterId)?.name ?? "?";
        const targetName = vote.targetId === "skip" ? "пропуск" : state.players.find((participant) => participant.id === vote.targetId)?.name ?? "?";
        const chip = document.createElement("span");
        chip.textContent = `${voter} → ${targetName}`;
        summary.append(chip);
      }
    }
  }

  function showOnlineEnd(state: OnlineGameState): void {
    const victory = state.winner === state.self.role;
    if (!onlineEndRecorded) {
      onlineEndRecorded = true;
      if (victory) {
        wins++;
        try { localStorage.setItem("space-suspects.wins", String(wins)); } catch { /* optional storage */ }
      }
      audio.sfx(victory ? "win" : "lose");
    }
    endScreen.hidden = false;
    setText("end-kicker", state.endReason === "tasks" ? "ВСЕ СИСТЕМЫ РАБОТАЮТ" : victory ? "СМЕНА УСПЕШНО ЗАВЕРШЕНА" : "СМЕНА ОКОНЧЕНА");
    setText("end-emblem", victory ? "★" : "×");
    setText("end-title", victory ? state.self.role === "impostor" ? "ПОБЕДА ИМПОСТОРА" : "ПОБЕДА ЭКИПАЖА" : "ПОРАЖЕНИЕ");
    setText("end-copy", state.endReason === "tasks"
      ? "Команда завершила все задания на станции."
      : state.endReason === "impostorEjected" || state.endReason === "impostor_ejected" ? "Предатель обнаружен и изгнан экипажем."
        : state.endReason === "parity" ? "Импостор сравнял численность и захватил станцию."
          : victory ? "Ваша команда победила в этой смене." : "В этот раз победила другая команда.");
    setText("stat-kills", String(state.self.role === "impostor" ? kills : state.self.tasks.filter((task) => task.done).length));
    setText("stat-kills-label", state.self.role === "impostor" ? "УСТРАНЕНО" : "ВАШИХ ЗАДАНИЙ");
    setText("stat-meetings", String(meetings));
    const restart = get<HTMLButtonElement>("restart-end-button");
    restart.hidden = state.self.id !== state.hostId;
    setText("lobby-end-button", "ПОКИНУТЬ КОМНАТУ");
  }

  function applyOnlineState(state: OnlineGameState, requestStartedAt?: number): void {
    const stateTime = Date.parse(state.serverTime);
    if (onlineState?.code === state.code && Number.isFinite(stateTime) && stateTime < onlineLastStateTime) return;
    const previous = onlineState?.phase ?? "lobby";
    const sameRoom = onlineState?.code === state.code;
    onlineState = state;
    onlineLastStateTime = Number.isFinite(stateTime) ? stateTime : Date.now();
    const now = Date.now();
    const offsetSample = stateTime - (requestStartedAt === undefined ? now : (requestStartedAt + now) / 2);
    onlineServerOffset = sameRoom ? onlineServerOffset * 0.75 + offsetSample * 0.25 : offsetSample;
    if (requestStartedAt !== undefined) {
      const rtt = Math.max(0, now - requestStartedAt);
      onlineRttMs = onlineRttMs > 0 ? onlineRttMs * 0.8 + rtt * 0.2 : rtt;
    }
    killCooldown = Math.max(0, state.self.killCooldown);
    syncOnlinePlayers(state);
    if (state.phase === "lobby") {
      phase = "title";
      titleScreen.hidden = false;
      pauseScreen.hidden = true;
      meetingScreen.hidden = true;
      endScreen.hidden = true;
      reportBanner.hidden = true;
      updateOnlineLobby(state);
      return;
    }
    titleScreen.hidden = true;
    get("online-room-panel").hidden = true;
    get("setup-panel").hidden = false;
    playerRole = state.self.role;
    player.alive = state.self.alive;
    syncOnlineTasks(state);
    syncOnlineBodies(state);
    if (previous === "playing" && (state.phase === "report" || state.phase === "meeting")) meetings++;
    if (state.phase === "playing") {
      phase = "playing";
      reportBanner.hidden = true;
      meetingScreen.hidden = true;
      endScreen.hidden = true;
      onlineMeetingKey = "";
      onlineChatKey = "";
      onlineEndRecorded = false;
      if (previous === "lobby" || previous === "ended") {
        kills = 0;
        meetings = 0;
        bodies.length = 0;
        audio.startMusic();
        showToast(state.self.role === "impostor" ? "Вы — импостор. Действуйте незаметно." : "Вы — член экипажа. Выполняйте задания и следите за экипажем.");
      } else if (previous === "meeting") showToast("Собрание окончено. Возвращаемся к работе.");
    } else if (state.phase === "report") {
      phase = "report";
      reportBanner.hidden = false;
      meetingScreen.hidden = true;
      const reporter = state.players.find((participant) => participant.id === state.reporterId);
      const body = state.bodies.find((item) => item.id === state.reportedBodyId);
      setText("report-reporter", `${reporter?.name ?? "ЭКИПАЖ"} НАШЁЛ ТРУП ${body?.name ?? ""}`);
      if (previous !== "report") audio.sfx("explosion");
    } else if (state.phase === "meeting") {
      phase = "meeting";
      reportBanner.hidden = true;
      meetingScreen.hidden = false;
      endScreen.hidden = true;
      syncOnlineMeeting(state);
    } else {
      phase = "ended";
      reportBanner.hidden = true;
      meetingScreen.hidden = true;
      showOnlineEnd(state);
    }
  }

  function sendOnlineMove(): void {
    if (!online.connected || onlineMovePending >= 3 || phase !== "playing") return;
    onlineMovePending++;
    const sequence = ++onlineMoveSequence;
    const roomCode = online.session?.roomCode;
    const startedAt = Date.now();
    void online.action({ type: "move", x: player.x, y: player.y, facing: player.facing, moving: player.moving, sequence })
      .then((state) => {
        if (!online.connected || online.session?.roomCode !== roomCode) return;
        if (sequence > onlineAppliedMoveSequence) {
          onlineAppliedMoveSequence = sequence;
          applyOnlineState(state, startedAt);
        }
        onlineLastErrorAt = 0;
      })
      .catch(handleOnlineError)
      .finally(() => { onlineMovePending = Math.max(0, onlineMovePending - 1); });
  }

  function updateOnline(dt: number): void {
    const moveDriven = phase === "playing" && player.alive && onlineState?.phase === "playing";
    onlinePollTimer -= dt;
    if (onlinePollTimer <= 0) {
      onlinePollTimer = moveDriven ? 0.5 : 0.25;
      if (!moveDriven) void pollOnline();
    }
    if (phase === "title" || phase === "ended") return;
    updateParticles(dt);
    for (const body of bodies) body.age += dt;
    aiKillAnimation = Math.max(0, aiKillAnimation - dt);
    killAnimation = Math.max(0, killAnimation - dt);
    cameraShake = Math.max(0, cameraShake - dt * 24);
    const frameNow = performance.now();
    for (const member of crew) {
      const destination = onlineTargets.get(member.id);
      if (!destination) continue;
      const progress = Math.min(1, Math.max(0, (frameNow - destination.startedAt) / destination.duration));
      const extraMs = destination.moving
        ? Math.min(120, Math.max(0, frameNow - destination.startedAt - destination.duration))
        : 0;
      member.x = destination.fromX + (destination.toX - destination.fromX) * progress + destination.vx * extraMs / 1000;
      member.y = destination.fromY + (destination.toY - destination.fromY) * progress + destination.vy * extraMs / 1000;
      member.facing = destination.facing;
      member.moving = destination.moving;
      if (member.moving) member.walk += dt * 11;
    }
    if (phase === "meeting") {
      meetingTimeLeft = onlineState?.meetingEndsAt
        ? Math.max(0, (Date.parse(onlineState.meetingEndsAt) + onlineServerOffset - Date.now()) / 1000)
        : 0;
      return;
    }
    if (phase !== "playing") return;
    if (input.consumeAction("KeyE") && playerRole === "impostor") tryKill();
    if (input.consumeAction("KeyF")) tryTask();
    if (input.consumeAction("KeyR")) tryReport();
    if (player.alive && killAnimation <= 0) {
      let dx = input.moveX;
      let dy = -input.moveZ;
      const length = Math.hypot(dx, dy);
      if (length > 0) {
        dx /= Math.max(1, length);
        dy /= Math.max(1, length);
        const step = PLAYER_SPEED * dt;
        const nx = player.x + dx * step;
        const ny = player.y + dy * step;
        if (canMove(map, nx, player.y)) player.x = nx;
        if (canMove(map, player.x, ny)) player.y = ny;
        player.facing = dx >= 0 ? 1 : -1;
        player.walk += dt * 12;
        player.moving = true;
        player.stepTimer -= dt;
        if (player.stepTimer <= 0) { spawnStep(player); player.stepTimer = 0.18; }
      } else {
        player.moving = false;
        player.stepTimer = 0;
      }
      const serverError = Math.hypot(onlineServerSelfX - player.x, onlineServerSelfY - player.y);
      if (!player.moving || serverError > 90) {
        const correction = Math.min(1, dt * (player.moving ? 0.35 : 4));
        player.x += (onlineServerSelfX - player.x) * correction;
        player.y += (onlineServerSelfY - player.y) * correction;
      }
      onlineMoveTimer -= dt;
      if (onlineMoveTimer <= 0) {
        onlineMoveTimer = player.moving ? 0.1 : 0.25;
        sendOnlineMove();
      }
    } else {
      input.moveX = 0;
      input.moveZ = 0;
    }
    target = playerRole === "impostor" && player.alive ? nearestTarget() : null;
    bodyNear = player.alive ? nearestBody() : null;
    taskStationNear = playerRole === "crew" && player.alive ? nearestTaskStation() : null;
  }

  function startMatch(): void {
    if (onlineSetup) {
      if (online.connected && onlineState && onlineState.self.id !== onlineState.hostId) {
        showToast("Матч запускает хост комнаты. Ожидайте начала.");
      } else if (online.connected) void runOnlineAction({ type: "start" });
      else setOnlineStatus("Создайте комнату или войдите по коду.", "error");
      return;
    }
    playerRole = lobby.role;
    player.name = lobby.name;
    player.color = lobby.color;
    player.alive = true;
    player.x = 1100; player.y = 520; player.facing = 1; player.walk = 0; player.moving = false; player.stepTimer = 0;
    killOriginX = killVictimX = player.x;
    killOriginY = killVictimY = player.y;
    resetCrew();
    impostorId = playerRole === "impostor" ? "player" : crew[Math.floor(rng() * crew.length)].id;
    playerTasks = playerRole === "crew" ? createPlayerTasks(rng) : [];
    activeTask = null;
    taskStationNear = null;
    botTasksCompleted = 0;
    aiKills = 0;
    aiKillTimer = nextAiKillDelay();
    aiKillAnimation = 0;
    playerDeathTimer = 0;
    bodies.length = 0;
    for (const p of particles) p.active = false;
    phase = "playing";
    killCooldown = 0;
    killAnimation = 0;
    cameraShake = 0;
    reportTimer = 0;
    meetingBody = null;
    pendingPlayerEjected = false;
    pendingImpostorEjected = false;
    meetingTimeLeft = MEETING_DURATION;
    pendingWin = false;
    voted = false;
    kills = 0;
    meetings = 0;
    target = null;
    bodyNear = null;
    camX = player.x - viewW / 2;
    camY = player.y - viewH / 2;
    titleScreen.hidden = true;
    pauseScreen.hidden = true;
    meetingScreen.hidden = true;
    endScreen.hidden = true;
    reportBanner.hidden = true;
    get("restart-end-button").hidden = false;
    setText("lobby-end-button", "СМЕНИТЬ РОЛЬ / В ЛОББИ");
    get("role-badge").classList.toggle("crew", playerRole === "crew");
    updateTaskList();
    audio.startMusic();
    audio.sfx("ui");
    showToast(playerRole === "impostor"
      ? `Вы — импостор. ${crew[0].name} рядом: попробуйте клавишу E.`
      : "Вы — член экипажа. Найдите метку задания и нажмите F. Один из ботов — импостор.");
  }

  function togglePause(): void {
    if (onlineSetup) {
      if (phase === "playing") showToast("В онлайн-матче пауза недоступна: сервер продолжает игру.");
      return;
    }
    if (phase === "playing") {
      previousPhase = phase;
      phase = "paused";
      pauseScreen.hidden = false;
      audio.sfx("ui");
    } else if (phase === "paused") {
      phase = previousPhase;
      pauseScreen.hidden = true;
      audio.sfx("ui");
    }
  }

  function returnToLobby(): void {
    if (online.connected) {
      void leaveOnlineRoom();
      return;
    }
    phase = "title";
    setText("lobby-end-button", "СМЕНИТЬ РОЛЬ / В ЛОББИ");
    activeTask = null;
    pauseScreen.hidden = true;
    meetingScreen.hidden = true;
    endScreen.hidden = true;
    reportBanner.hidden = true;
    titleScreen.hidden = false;
    audio.stopMusic();
    syncLobby();
  }

  function nearestTarget(): Crew | null {
    let nearest: Crew | null = null;
    let best = KILL_RANGE * KILL_RANGE;
    for (const bot of crew) {
      if (!bot.alive) continue;
      const dx = bot.x - player.x;
      const dy = bot.y - player.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < best && hasLineOfSight(map, player.x, player.y, bot.x, bot.y)) {
        best = d2;
        nearest = bot;
      }
    }
    return nearest;
  }

  function nearestBody(x = player.x, y = player.y, range = REPORT_RANGE): DeadBody | null {
    let nearest: DeadBody | null = null;
    let best = range * range;
    for (const body of bodies) {
      if (body.reported) continue;
      const dx = body.x - x;
      const dy = body.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < best && hasLineOfSight(map, x, y, body.x, body.y)) {
        best = d2;
        nearest = body;
      }
    }
    return nearest;
  }

  function nearestTaskStation(): TaskStation | null {
    let nearest: TaskStation | null = null;
    let best = 110 * 110;
    for (const task of playerTasks) {
      if (task.done) continue;
      const dx = task.x - player.x;
      const dy = task.y - player.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) { best = d2; nearest = task; }
    }
    return nearest;
  }

  function updateTaskList(): void {
    const list = get("task-list");
    list.replaceChildren();
    for (const task of playerTasks) {
      const item = document.createElement("div");
      item.className = `task-item${task.done ? " done" : task === activeTask ? " active" : ""}`;
      item.textContent = `${task.room}: ${task.name}`;
      list.append(item);
    }
  }

  function tryTask(): void {
    if (onlineSetup) {
      if (phase !== "playing" || playerRole !== "crew" || !player.alive || onlineActionPending) return;
      const task = nearestTaskStation();
      if (!task) showToast("Подойдите к светящейся метке задания.");
      else void runOnlineAction({ type: "task", taskId: task.id });
      return;
    }
    if (phase !== "playing" || playerRole !== "crew" || !player.alive) return;
    if (activeTask) {
      showToast("Оставайтесь на месте — задание уже выполняется.");
      return;
    }
    const task = nearestTaskStation();
    if (!task) {
      showToast("Подойдите к светящейся метке задания.");
      return;
    }
    activeTask = task;
    task.progress = 0;
    player.moving = false;
    updateTaskList();
    audio.sfx("ui");
  }

  function updateActiveTask(dt: number): void {
    if (!activeTask) return;
    const distance = Math.hypot(activeTask.x - player.x, activeTask.y - player.y);
    if (distance > 125 || input.moveX !== 0 || input.moveZ !== 0) {
      activeTask.progress = 0;
      activeTask = null;
      updateTaskList();
      showToast("Задание прервано. Оставайтесь на месте до завершения.");
      return;
    }
    player.moving = false;
    activeTask.progress = Math.min(1, activeTask.progress + dt / 1.6);
    if (activeTask.progress >= 1) {
      activeTask.done = true;
      burst(activeTask.x, activeTask.y, "#6ff5df");
      activeTask = null;
      updateTaskList();
      audio.sfx("pickup");
      checkWinConditions();
      if (phase === "playing") showToast("Задание выполнено! Общий прогресс экипажа увеличен.");
    }
  }

  function burst(x: number, y: number, color: string): void {
    let created = 0;
    for (const p of particles) {
      if (p.active) continue;
      const angle = rng() * Math.PI * 2;
      const speed = 60 + rng() * 190;
      p.active = true;
      p.x = x; p.y = y;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed - 35;
      p.maxLife = p.life = 0.35 + rng() * 0.5;
      p.size = 2 + rng() * 4;
      p.gravity = 170;
      p.color = color;
      if (++created >= 28) break;
    }
  }

  function spawnStep(member: Crew): void {
    for (const p of particles) {
      if (p.active) continue;
      p.active = true;
      p.x = member.x - member.facing * 9 + (rng() - 0.5) * 9;
      p.y = member.y + 22;
      p.vx = -member.facing * (8 + rng() * 14);
      p.vy = -8 - rng() * 10;
      p.maxLife = p.life = 0.28 + rng() * 0.16;
      p.size = 1.5 + rng() * 2.2;
      p.gravity = -4;
      p.color = "#81909c";
      break;
    }
  }

  function clearlySawKill(witness: Crew, killer: Crew, victim: Crew): boolean {
    if (!witness.alive || witness.id === killer.id || witness.id === victim.id) return false;
    const killerDistance = Math.hypot(witness.x - killer.x, witness.y - killer.y);
    const victimDistance = Math.hypot(witness.x - victim.x, witness.y - victim.y);
    return killerDistance < 275 && victimDistance < 295 &&
      hasLineOfSight(map, witness.x, witness.y, killer.x, killer.y) &&
      hasLineOfSight(map, witness.x, witness.y, victim.x, victim.y);
  }

  function visibleWitnessCount(killer: Crew, victim: Crew): number {
    return crew.reduce((count, witness) => count + (clearlySawKill(witness, killer, victim) ? 1 : 0), 0);
  }

  function tryKill(): void {
    if (onlineSetup) {
      if (phase !== "playing" || playerRole !== "impostor" || !player.alive || killCooldown > 0 || onlineActionPending) return;
      const victim = nearestTarget();
      if (!victim) { showToast("Жертва должна быть рядом и в прямой видимости."); return; }
      killOriginX = player.x; killOriginY = player.y;
      killVictimX = victim.x; killVictimY = victim.y;
      killAnimation = 0.62;
      cameraShake = 10;
      kills++;
      void runOnlineAction({ type: "kill", targetId: victim.id }).then((accepted) => { if (!accepted) kills = Math.max(0, kills - 1); });
      return;
    }
    if (phase !== "playing" || playerRole !== "impostor" || !player.alive || killCooldown > 0 || killAnimation > 0 || pendingWin) return;
    const victim = nearestTarget();
    if (!victim) {
      showToast("Жертва должна быть рядом и в прямой видимости.");
      return;
    }
    killOriginX = player.x;
    killOriginY = player.y;
    killVictimX = victim.x;
    killVictimY = victim.y;
    victim.alive = false;
    victim.moving = false;
    player.facing = victim.x >= player.x ? 1 : -1;
    bodies.push({ id: victim.id, name: victim.name, color: victim.color, x: victim.x, y: victim.y, reported: false, age: 0 });
    kills++;
    killCooldown = KILL_COOLDOWN;
    killAnimation = 0.62;
    cameraShake = 12;
    burst(victim.x, victim.y, victim.color);
    audio.sfx("hit");
    window.setTimeout(() => { if (phase !== "title") audio.sfx("explosion"); }, 70);

    for (const witness of crew) {
      if (clearlySawKill(witness, player, victim)) {
        witness.suspicion = 100;
        witness.suspectId = "player";
        chooseEscapePath(witness, 3.2, player.x, player.y);
        showToast(`${witness.name} видел убийство и убегает! На собрании он проголосует против вас.`);
      }
    }
    if (crew.filter((bot) => bot.alive).length <= 1) pendingWin = true;
  }

  function memberById(id: string | null): Crew | null {
    if (!id) return null;
    return id === "player" ? player : crew.find((bot) => bot.id === id) ?? null;
  }

  function beginAiHunt(killer: Crew): void {
    const candidates = crew.filter((bot) => bot.alive && bot.id !== killer.id);
    const possibleVictims = [...candidates];
    if (player.alive && (aiKills >= 2 || candidates.length === 0) && (candidates.length === 0 || rng() < 0.38)) {
      possibleVictims.push(player);
    }
    if (!possibleVictims.length) { aiKillTimer = 2; return; }
    // The AI prefers nearby isolated targets instead of blindly chasing the closest silhouette.
    const victim = possibleVictims.reduce((best, candidate) => {
      const distance = Math.hypot(candidate.x - killer.x, candidate.y - killer.y);
      const score = distance + visibleWitnessCount(killer, candidate) * 430 + rng() * 120;
      return score < best.score ? { member: candidate, score } : best;
    }, { member: possibleVictims[0], score: Number.POSITIVE_INFINITY }).member;
    killer.mode = "hunt";
    killer.huntTarget = victim.id;
    killer.huntRepath = 0;
    killer.bodyTarget = null;
    killer.reportCharge = 0;
    killer.path.length = 0;
    killer.pathIndex = 0;
  }

  function eliminateByAi(killer: Crew, victim: Crew): void {
    if (!victim.alive || phase !== "playing") return;
    victim.alive = false;
    victim.moving = false;
    killer.facing = victim.x >= killer.x ? 1 : -1;
    bodies.push({ id: victim.id, name: victim.name, color: victim.color, x: victim.x, y: victim.y, reported: false, age: 0 });
    aiKills++;
    aiKillAnimation = 0.5;
    aiKillVictimX = victim.x;
    aiKillVictimY = victim.y;
    aiKillTimer = nextAiKillDelay();
    cameraShake = Math.max(cameraShake, 7);
    burst(victim.x, victim.y, victim.color);
    audio.sfx("hit");

    for (const witness of crew) {
      if (clearlySawKill(witness, killer, victim)) {
        witness.suspicion = 100;
        witness.suspectId = killer.id;
        chooseEscapePath(witness, 3.2, killer.x, killer.y);
      }
    }
    chooseEscapePath(killer, 2.8, victim.x, victim.y);

    if (victim.id === "player") {
      activeTask = null;
      updateTaskList();
      playerDeathTimer = 0.8;
      showToast("Импостор нашёл вас. Смена окончена.");
    } else if (crew.filter((bot) => bot.alive).length <= 1) {
      endMatch(false, "parity");
    }
  }

  function updateAiHunt(killer: Crew, dt: number): void {
    const victim = memberById(killer.huntTarget);
    if (!victim?.alive) {
      killer.mode = "roam";
      killer.huntTarget = null;
      aiKillTimer = Math.min(aiKillTimer, 2);
      return;
    }
    const distance = Math.hypot(victim.x - killer.x, victim.y - killer.y);
    if (distance <= AI_KILL_RANGE && hasLineOfSight(map, killer.x, killer.y, victim.x, victim.y)) {
      const witnesses = visibleWitnessCount(killer, victim);
      const riskTolerance = lobby.difficulty === "hard" ? 1 : 0;
      if (witnesses > riskTolerance) {
        killer.huntTarget = null;
        aiKillTimer = 2 + rng() * 2;
        chooseEscapePath(killer, 1.8, victim.x, victim.y);
        return;
      }
      eliminateByAi(killer, victim);
      return;
    }
    killer.huntRepath -= dt;
    if (killer.huntRepath <= 0 || killer.pathIndex >= killer.path.length) {
      killer.path = findPath(map, killer.x, killer.y, victim.x, victim.y);
      killer.pathIndex = 0;
      killer.huntRepath = lobby.difficulty === "hard" ? 0.65 : 1;
    }
    const multiplier = lobby.difficulty === "easy" ? 1.12 : lobby.difficulty === "hard" ? 1.42 : 1.27;
    if (!moveBotAlongPath(killer, dt, multiplier)) killer.huntRepath = 0;
  }

  function startReport(body: DeadBody, reporter: Crew | null): void {
    if (phase !== "playing" || pendingWin) return;
    body.reported = true;
    activeTask = null;
    updateTaskList();
    meetingBody = body;
    meetingReporter = reporter ? reporter.name : "ВЫ";
    meetings++;
    phase = "report";
    reportTimer = 1.05;
    player.moving = false;
    reportBanner.hidden = false;
    setText("report-reporter", reporter ? `${reporter.name} НАШЁЛ ТРУП ${body.name}` : `ВЫ НАШЛИ ТРУП ${body.name}`);
    audio.sfx("explosion");
    if (reporter && player.alive && Math.hypot(player.x - reporter.x, player.y - reporter.y) < 220) {
      reporter.suspicion = Math.min(100, reporter.suspicion + 45);
      reporter.suspectId ??= "player";
    }
  }

  function tryReport(): void {
    if (onlineSetup) {
      if (phase !== "playing" || !player.alive || onlineActionPending) return;
      const body = nearestBody();
      if (!body) showToast("Рядом нет трупа для репорта.");
      else void runOnlineAction({ type: "report", bodyId: body.id });
      return;
    }
    if (phase !== "playing" || !player.alive || killAnimation > 0) return;
    const body = nearestBody();
    if (!body) {
      showToast("Рядом нет трупа для репорта.");
      return;
    }
    startReport(body, null);
  }

  function makeVoteCard(id: string, name: string, color: string, status: string, enabled: boolean, className = ""): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `vote-card ${className}`;
    button.dataset.voteId = id;
    button.style.setProperty("--crew", color);
    button.disabled = !enabled;
    const avatar = document.createElement("span");
    avatar.className = "vote-avatar";
    const copy = document.createElement("span");
    copy.className = "vote-copy";
    const label = document.createElement("b");
    label.textContent = name;
    const sub = document.createElement("small");
    sub.textContent = status;
    copy.append(label, sub);
    button.append(avatar, copy);
    if (enabled) button.addEventListener("click", () => castVote(id));
    return button;
  }

  function setChatEnabled(enabled: boolean): void {
    get<HTMLInputElement>("chat-input").disabled = !enabled;
    get<HTMLButtonElement>("chat-send").disabled = !enabled;
  }

  function addChatMessage(
    author: string,
    text: string,
    color = "#728d9b",
    kind: "bot" | "player" | "system" = "bot",
    evidenceAgainst: string | null = null,
  ): void {
    const log = get("chat-messages");
    const row = document.createElement("div");
    row.className = `chat-message ${kind}${evidenceAgainst ? " evidence" : ""}`;
    if (evidenceAgainst) row.dataset.suspect = evidenceAgainst;
    if (kind === "system") {
      const copy = document.createElement("span");
      copy.textContent = text;
      row.append(copy);
    } else {
      const avatar = document.createElement("span");
      avatar.className = "chat-avatar";
      avatar.style.setProperty("--crew", color);
      avatar.textContent = author.slice(0, 1);
      const content = document.createElement("div");
      content.className = "chat-copy";
      const meta = document.createElement("div");
      meta.className = "chat-meta";
      const name = document.createElement("b");
      name.textContent = author;
      meta.append(name);
      if (evidenceAgainst) {
        const badge = document.createElement("small");
        badge.textContent = "ОЧЕВИДЕЦ";
        meta.append(badge);
      }
      const message = document.createElement("p");
      message.textContent = text;
      content.append(meta, message);
      row.append(avatar, content);
    }
    log.append(row);
    while (log.childElementCount > 30) log.firstElementChild?.remove();
    log.scrollTop = log.scrollHeight;
  }

  function botMeetingStatement(bot: Crew, reply = false): { text: string; evidenceAgainst: string | null } {
    const suspect = memberById(bot.suspectId);
    if (bot.suspicion >= 80 && suspect?.alive && suspect.id !== bot.id) {
      const victimName = meetingBody?.name ?? "члена экипажа";
      return {
        text: reply
          ? `Я своими глазами видел: ${suspect.name} убил ${victimName}. Мой голос — против ${suspect.name}.`
          : `Это ${suspect.name}! Я видел убийство ${victimName}, а не просто подозреваю.`,
        evidenceAgainst: suspect.id,
      };
    }
    const room = roomAt(map, bot.x, bot.y)?.name ?? "КОРИДОР";
    if (playerRole === "crew" && bot.id === impostorId) {
      return {
        text: reply
          ? "Я ничего определённого не видел. Не будем голосовать наугад."
          : player.alive && chatRng() < 0.45
            ? `${player.name} вёл себя странно. Я был в отсеке ${room}, но убийства не видел.`
            : `Я был в отсеке ${room}. Нужно проверить, кто был рядом с трупом.`,
        evidenceAgainst: null,
      };
    }
    if (meetingReporter === bot.name && meetingBody) {
      const bodyRoom = roomAt(map, meetingBody.x, meetingBody.y)?.name ?? "КОРИДОР";
      return {
        text: `Я нашёл труп ${meetingBody.name} в отсеке ${bodyRoom}. Убийства я не видел.`,
        evidenceAgainst: null,
      };
    }
    if (bot.suspicion >= 40 && suspect) {
      return {
        text: `${suspect.name} был рядом со мной, но убийства я не видел. Это только подозрение.`,
        evidenceAgainst: null,
      };
    }
    return {
      text: reply
        ? "У меня нет доказательств. Смотрим на место трупа и показания очевидцев."
        : chatRng() < 0.5
          ? `Я был в отсеке ${room}. Никого подозрительного не заметил.`
          : "Пока улик мало. Не стоит выгонять невиновного наугад.",
      evidenceAgainst: null,
    };
  }

  function sendPlayerChat(): void {
    if (onlineSetup) {
      if (phase !== "meeting" || onlineState?.votesClosed || onlineActionPending) return;
      const inputElement = get<HTMLInputElement>("chat-input");
      const text = inputElement.value.replace(/\s+/g, " ").trim().slice(0, 160);
      if (!text) return;
      inputElement.value = "";
      audio.sfx("ui");
      void runOnlineAction({ type: "chat", text });
      return;
    }
    if (phase !== "meeting" || voted) return;
    const inputElement = get<HTMLInputElement>("chat-input");
    const text = inputElement.value.replace(/\s+/g, " ").trim().slice(0, 160);
    if (!text) return;
    addChatMessage(player.name, text, player.color, "player");
    inputElement.value = "";
    audio.sfx("ui");

    const aliveBots = crew.filter((bot) => bot.alive);
    const normalized = text.toLocaleLowerCase("ru");
    const asksWhere = /где|место|труп/.test(normalized);
    const asksWho = /кто|убил|видел|очевид/.test(normalized);
    const asksVote = /голос|кик|выгон|изгон/.test(normalized);
    const witness = aliveBots.find((bot) => {
      const suspect = memberById(bot.suspectId);
      return bot.suspicion >= 80 && suspect?.alive && suspect.id !== bot.id;
    });
    const reporter = aliveBots.find((bot) => bot.name === meetingReporter);
    const randomBot = () => aliveBots[Math.floor(chatRng() * aliveBots.length)];
    const responder = asksWhere ? reporter ?? randomBot() : witness ?? reporter ?? randomBot();
    if (responder) {
      const statement = botMeetingStatement(responder, true);
      if (asksWhere && meetingBody) {
        const bodyRoom = roomAt(map, meetingBody.x, meetingBody.y)?.name ?? "КОРИДОР";
        statement.text = responder === reporter
          ? `Труп ${meetingBody.name} был в отсеке ${bodyRoom}. Именно там я его обнаружил.`
          : `По репорту труп нашли в отсеке ${bodyRoom}. Я сейчас в отсеке ${roomAt(map, responder.x, responder.y)?.name ?? "КОРИДОР"}.`;
        statement.evidenceAgainst = null;
      } else if (asksWho && !statement.evidenceAgainst) {
        statement.text = "Я лично убийства не видел. Доверяй только показаниям с пометкой «очевидец».";
      } else if (asksVote && !statement.evidenceAgainst) {
        statement.text = "Я ещё не решил. Сначала сопоставлю место трупа и показания очевидцев.";
      }
      addChatMessage(responder.name, statement.text, responder.color, "bot", statement.evidenceAgainst);
    }
  }

  function openMeeting(): void {
    phase = "meeting";
    reportBanner.hidden = true;
    meetingScreen.hidden = false;
    meetingResult.hidden = true;
    skipVoteButton.hidden = false;
    voted = false;
    meetingTimeLeft = MEETING_DURATION;
    pendingPlayerEjected = false;
    pendingImpostorEjected = false;
    voteGrid.replaceChildren();
    voteGrid.append(makeVoteCard("player", player.name, player.color, "ВЫ", false, "player"));
    for (const bot of crew) {
      voteGrid.append(makeVoteCard(bot.id, bot.name, bot.color, bot.alive ? "ЧЛЕН ЭКИПАЖА" : "МЁРТВ", bot.alive, bot.alive ? "" : "dead"));
    }
    const discoveryText = meetingReporter === "ВЫ"
      ? `Вы обнаружили труп: ${meetingBody?.name ?? "неизвестный"}.`
      : `${meetingReporter} обнаружил(а) труп: ${meetingBody?.name ?? "неизвестный"}.`;
    setText("meeting-subtitle", `${discoveryText} Выберите подозреваемого или пропустите голосование.`);
    get("chat-messages").replaceChildren();
    get<HTMLInputElement>("chat-input").value = "";
    setChatEnabled(true);
    addChatMessage("СИСТЕМА", `${discoveryText} Чат открыт до завершения голосования.`, "#728d9b", "system");
    for (const bot of crew) {
      if (!bot.alive) continue;
      const statement = botMeetingStatement(bot);
      addChatMessage(bot.name, statement.text, bot.color, "bot", statement.evidenceAgainst);
    }
  }

  function castVote(playerVote: string, automatic = false): void {
    if (onlineSetup) {
      if (phase !== "meeting" || onlineOwnVoted || onlineState?.votesClosed || onlineActionPending) return;
      onlineOwnVoted = true;
      setChatEnabled(true);
      void runOnlineAction({ type: "vote", targetId: playerVote }).then((accepted) => { if (!accepted) onlineOwnVoted = false; });
      return;
    }
    if (phase !== "meeting" || voted) return;
    voted = true;
    meetingTimeLeft = 0;
    setChatEnabled(false);
    addChatMessage("СИСТЕМА", automatic
      ? "Время вышло! Твой голос автоматически пропущен. Подсчитываем остальные голоса."
      : "Голосование закрыто. Подсчитываем голоса экипажа.", "#728d9b", "system");
    audio.sfx("ui");
    const votes: Array<{ voter: string; target: string }> = [{ voter: "ВЫ", target: playerVote }];
    for (const bot of crew) {
      if (!bot.alive) continue;
      let vote = "skip";
      const suspect = memberById(bot.suspectId);
      if (bot.suspicion >= 80 && suspect?.alive && suspect.id !== bot.id) {
        vote = suspect.id;
      } else if (playerRole === "crew" && bot.id === impostorId) {
        const candidates = crew.filter((other) => other.alive && other.id !== bot.id);
        if (player.alive && rng() < 0.58) vote = "player";
        else if (candidates.length && rng() < 0.7) vote = candidates[Math.floor(rng() * candidates.length)].id;
      } else {
        const roll = rng();
        const playerChance = player.alive ? 0.035 + bot.suspicion / 300 : 0;
        if (roll < playerChance) vote = "player";
        else if (roll > 0.52) {
          const candidates = crew.filter((other) => other.alive && other.id !== bot.id);
          if (candidates.length) vote = candidates[Math.floor(rng() * candidates.length)].id;
        }
      }
      votes.push({ voter: bot.name, target: vote });
    }

    const counts = new Map<string, number>();
    for (const vote of votes) counts.set(vote.target, (counts.get(vote.target) ?? 0) + 1);
    let maxVotes = 0;
    let leaders: string[] = [];
    for (const [id, count] of counts) {
      if (id === "skip") continue;
      if (count > maxVotes) { maxVotes = count; leaders = [id]; }
      else if (count === maxVotes) leaders.push(id);
    }

    let resultTitle = "НИКТО НЕ ИЗГНАН";
    let resultCopy = "Голоса разделились. Экипаж возвращается к работе.";
    if (leaders.length === 1 && maxVotes >= 2) {
      const ejected = leaders[0];
      if (ejected === "player") {
        pendingPlayerEjected = true;
        resultTitle = "ВАС ИЗГНАЛИ";
        resultCopy = playerRole === "impostor"
          ? "Экипаж проголосовал против вас. Импостор раскрыт."
          : "Вы были невиновны, но экипаж принял другое решение.";
      } else {
        const bot = crew.find((item) => item.id === ejected);
        if (bot?.alive) {
          bot.alive = false;
          bot.moving = false;
          pendingImpostorEjected = bot.id === impostorId;
          resultTitle = `${bot.name} ИЗГНАН`;
          resultCopy = pendingImpostorEjected
            ? `${bot.name} был импостором. Станция спасена!`
            : playerRole === "impostor"
              ? `${bot.name} не был импостором. Вам это только на руку.`
              : `${bot.name} был невиновен. Настоящий импостор всё ещё на станции.`;
        }
      }
    } else if (maxVotes > 0) {
      resultCopy = "Недостаточно голосов для изгнания или есть ничья.";
    }

    voteGrid.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
      button.disabled = true;
      const id = button.dataset.voteId ?? "";
      const count = counts.get(id) ?? 0;
      if (count > 0 && !button.querySelector(".vote-count")) {
        const badge = document.createElement("span");
        badge.className = "vote-count";
        badge.textContent = String(count);
        button.append(badge);
      }
    });
    skipVoteButton.hidden = true;
    meetingResult.hidden = false;
    setText("meeting-result-title", resultTitle);
    setText("meeting-result-copy", resultCopy);
    const summary = get("vote-summary");
    summary.replaceChildren();
    for (const vote of votes) {
      const targetName = vote.target === "skip" ? "пропуск" : vote.target === "player" ? "ВЫ" : crew.find((bot) => bot.id === vote.target)?.name ?? "?";
      const chip = document.createElement("span");
      chip.textContent = `${vote.voter} → ${targetName}`;
      summary.append(chip);
    }
    audio.sfx(pendingPlayerEjected ? "lose" : "pickup");
  }

  function continueAfterMeeting(): void {
    if (onlineSetup) {
      if (phase === "meeting" && onlineState?.votesClosed) void runOnlineAction({ type: "continue" });
      return;
    }
    if (phase !== "meeting" || !voted) return;
    meetingScreen.hidden = true;
    bodies.length = 0;
    meetingBody = null;
    for (const bot of crew) {
      bot.reportCharge = 0;
      bot.bodyTarget = null;
      if (bot.alive && (bot.mode === "investigate" || bot.mode === "hunt")) {
        bot.huntTarget = null;
        startTask(bot);
      }
    }
    if (pendingPlayerEjected) {
      endMatch(false, "ejected");
      return;
    }
    if (pendingImpostorEjected) {
      endMatch(true, "impostorEjected");
      return;
    }
    if (crew.filter((bot) => bot.alive).length <= 1) {
      endMatch(playerRole === "impostor", "parity");
      return;
    }
    phase = "playing";
    killCooldown = Math.max(killCooldown, 4);
    aiKillTimer = Math.max(aiKillTimer, 5);
    showToast(playerRole === "impostor"
      ? "Собрание окончено. Трупы убраны, перезарядка убийства — 4 секунды."
      : "Собрание окончено. Продолжайте задания и следите за другими.");
  }

  function checkWinConditions(): void {
    if (phase !== "playing") return;
    const impostor = memberById(impostorId);
    if (!impostor?.alive) {
      endMatch(playerRole === "crew", "impostorEjected");
      return;
    }
    if (!player.alive) {
      if (playerDeathTimer <= 0) endMatch(false, "killed");
      return;
    }
    if (crew.filter((bot) => bot.alive).length <= 1) {
      endMatch(playerRole === "impostor", "parity");
      return;
    }
    const completedTasks = playerTasks.filter((task) => task.done).length + Math.min(botTasksCompleted, BOT_TASK_GOAL);
    if (playerRole === "crew" && completedTasks >= TASK_GOAL) endMatch(true, "tasks");
  }

  function endMatch(victory: boolean, reason: EndReason): void {
    phase = "ended";
    pendingWin = false;
    activeTask = null;
    player.moving = false;
    reportBanner.hidden = true;
    meetingScreen.hidden = true;
    pauseScreen.hidden = true;
    endScreen.hidden = false;
    if (victory) {
      wins++;
      try { localStorage.setItem("space-suspects.wins", String(wins)); } catch { /* storage is optional */ }
    }

    let kicker = victory ? "СМЕНА УСПЕШНО ЗАВЕРШЕНА" : "СМЕНА ОКОНЧЕНА";
    let title = victory ? "ПОБЕДА" : "ПОРАЖЕНИЕ";
    let copy = "";
    if (victory && playerRole === "impostor") {
      kicker = "СТАНЦИЯ ПОД ВАШИМ КОНТРОЛЕМ";
      title = "ПОБЕДА ИМПОСТОРА";
      copy = "Остался только один член экипажа. Больше никто не сможет остановить вас.";
    } else if (victory && reason === "tasks") {
      kicker = "ВСЕ СИСТЕМЫ РАБОТАЮТ";
      title = "ПОБЕДА ЭКИПАЖА";
      copy = "Команда выполнила все задания и успешно завершила смену.";
    } else if (victory) {
      kicker = "ИМПОСТОР ОБНАРУЖЕН";
      title = "ПОБЕДА ЭКИПАЖА";
      copy = "Предатель изгнан со станции. Отличная командная работа!";
    } else if (reason === "ejected") {
      kicker = playerRole === "impostor" ? "ИМПОСТОР РАСКРЫТ" : "ОШИБКА ЭКИПАЖА";
      title = "ВАС ИЗГНАЛИ";
      copy = playerRole === "impostor"
        ? "Экипаж принял верное решение. В следующий раз действуйте незаметнее."
        : "Вы были невиновны. В следующей смене соберите больше доказательств.";
    } else if (reason === "killed") {
      kicker = "ИМПОСТОР ДОБРАЛСЯ ДО ВАС";
      title = "ВАС УБИЛИ";
      copy = "Следите за приближением ботов и не оставайтесь в изолированных отсеках.";
    } else {
      kicker = "ИМПОСТОР ЗАХВАТИЛ СТАНЦИЮ";
      title = "ЭКИПАЖ УНИЧТОЖЕН";
      copy = "Живых осталось слишком мало, чтобы остановить предателя.";
    }
    setText("end-kicker", kicker);
    setText("end-emblem", victory ? "★" : "×");
    setText("end-title", title);
    setText("end-copy", copy);
    setText("stat-kills", String(playerRole === "impostor" ? kills : playerTasks.filter((task) => task.done).length));
    setText("stat-kills-label", playerRole === "impostor" ? "УСТРАНЕНО" : "ВАШИХ ЗАДАНИЙ");
    setText("stat-meetings", String(meetings));
    setText("wins-label", `ПОБЕД: ${wins}`);
    audio.sfx(victory ? "win" : "lose");
  }

  function chooseBotPath(bot: Crew): void {
    let room = map.rooms[Math.floor(rng() * map.rooms.length)];
    if (bot.suspicion >= 40) {
      const threat = memberById(bot.suspectId) ?? player;
      let bestScore = -1;
      for (const candidate of map.rooms) {
        const cx = (candidate.x + candidate.w / 2) * 50;
        const cy = (candidate.y + candidate.h / 2) * 50;
        const score = Math.hypot(cx - threat.x, cy - threat.y) + rng() * 200;
        if (score > bestScore) { bestScore = score; room = candidate; }
      }
    } else {
      const currentRoom = roomAt(map, bot.x, bot.y)?.id;
      for (let attempt = 0; attempt < 4 && room.id === currentRoom; attempt++) {
        room = map.rooms[Math.floor(rng() * map.rooms.length)];
      }
    }
    bot.path = findPath(map, bot.x, bot.y, (room.x + room.w / 2) * 50, (room.y + room.h / 2) * 50);
    bot.pathIndex = 0;
    bot.mode = "roam";
    bot.bodyTarget = null;
    bot.taskDuration = 0;
  }

  function chooseEscapePath(bot: Crew, duration = 2.4, threatX = player.x, threatY = player.y): void {
    let destination = map.rooms[0];
    let bestScore = -1;
    for (const room of map.rooms) {
      const cx = (room.x + room.w / 2) * 50;
      const cy = (room.y + room.h / 2) * 50;
      const score = Math.hypot(cx - threatX, cy - threatY) + rng() * 250;
      if (score > bestScore) { bestScore = score; destination = room; }
    }
    bot.path = findPath(map, bot.x, bot.y, (destination.x + destination.w / 2) * 50, (destination.y + destination.h / 2) * 50);
    bot.pathIndex = 0;
    bot.mode = "flee";
    bot.alert = duration;
    bot.bodyTarget = null;
    bot.reportCharge = 0;
  }

  function startTask(bot: Crew): void {
    bot.mode = "task";
    bot.think = 1.4 + rng() * 2.6;
    bot.taskDuration = bot.think;
    bot.moving = false;
  }

  function moveBotAlongPath(bot: Crew, dt: number, speedMultiplier: number): boolean {
    if (bot.pathIndex >= bot.path.length) { bot.moving = false; return true; }
    const point = bot.path[bot.pathIndex];
    const dx = point.x - bot.x;
    const dy = point.y - bot.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 8) { bot.pathIndex++; return true; }

    const step = Math.min(distance, bot.speed * speedMultiplier * dt);
    let avoidX = 0;
    let avoidY = 0;
    for (const other of crew) {
      if (other === bot || !other.alive) continue;
      const ox = bot.x - other.x;
      const oy = bot.y - other.y;
      const d2 = ox * ox + oy * oy;
      if (d2 > 0.01 && d2 < 1600) {
        const d = Math.sqrt(d2);
        const force = (40 - d) * 0.055;
        avoidX += ox / d * force;
        avoidY += oy / d * force;
      }
    }
    const baseX = bot.x + dx / distance * step;
    const baseY = bot.y + dy / distance * step;
    const nx = baseX + avoidX;
    const ny = baseY + avoidY;
    const avoided = canMove(map, nx, ny, 16);
    if (!avoided && !canMove(map, baseX, baseY, 16)) return false;
    bot.x = avoided ? nx : baseX;
    bot.y = avoided ? ny : baseY;
    bot.facing = dx >= 0 ? 1 : -1;
    bot.walk += dt * (bot.mode === "flee" ? 16 : 11);
    bot.moving = true;
    bot.stepTimer -= dt;
    if (bot.stepTimer <= 0) {
      spawnStep(bot);
      bot.stepTimer = 0.22 + rng() * 0.1;
    }
    return true;
  }

  function updateBot(bot: Crew, dt: number): void {
    if (!bot.alive) return;
    bot.alert = Math.max(0, bot.alert - dt);

    const isAiImpostor = playerRole === "crew" && bot.id === impostorId;
    if (isAiImpostor && bot.mode !== "hunt" && aiKillTimer <= 0) beginAiHunt(bot);
    if (isAiImpostor && bot.mode === "hunt") {
      updateAiHunt(bot, dt);
      return;
    }

    // Bots first notice a body from a distance, then deliberately path toward it.
    // The hidden impostor instead retreats after a kill and does not expose itself by investigating.
    const visibleBody = isAiImpostor ? null : nearestBody(bot.x, bot.y, 360);
    const fleeingUrgently = bot.mode === "flee" && bot.alert > 2;
    if (visibleBody && !fleeingUrgently) {
      const distanceToBody = Math.hypot(visibleBody.x - bot.x, visibleBody.y - bot.y);
      if (distanceToBody < 165) {
        bot.mode = "investigate";
        bot.bodyTarget = visibleBody.id;
        bot.path.length = 0;
        bot.pathIndex = 0;
        bot.moving = false;
        bot.reportCharge += dt;
        if (bot.reportCharge >= 1.25) startReport(visibleBody, bot);
        return;
      }
      if (bot.bodyTarget !== visibleBody.id || bot.pathIndex >= bot.path.length) {
        bot.path = findPath(map, bot.x, bot.y, visibleBody.x, visibleBody.y);
        bot.pathIndex = 0;
      }
      bot.mode = "investigate";
      bot.bodyTarget = visibleBody.id;
      bot.reportCharge = 0;
    } else {
      bot.reportCharge = 0;
      if (!visibleBody && bot.mode === "investigate") chooseBotPath(bot);
    }

    // Suspicious crewmates keep their distance from the person they actually witnessed.
    const threat = memberById(bot.suspectId) ?? player;
    if (bot.suspicion >= 40 && bot.mode !== "flee" && bot.mode !== "investigate" && threat.alive &&
        Math.hypot(threat.x - bot.x, threat.y - bot.y) < 190) {
      chooseEscapePath(bot, 2.4, threat.x, threat.y);
    }

    if (bot.mode === "task") {
      bot.moving = false;
      bot.think -= dt;
      if (bot.think <= 0) {
        if (playerRole === "crew" && bot.id !== impostorId && botTasksCompleted < BOT_TASK_GOAL) {
          botTasksCompleted++;
          checkWinConditions();
          if (phase !== "playing") return;
        }
        chooseBotPath(bot);
      }
      return;
    }

    if (bot.pathIndex >= bot.path.length) {
      if (bot.mode === "flee" && bot.alert > 0.8) chooseEscapePath(bot, bot.alert, threat.x, threat.y);
      else startTask(bot);
      return;
    }

    const speedMultiplier = bot.mode === "flee" ? 1.55 : bot.mode === "investigate" ? 1.18 : 1;
    if (!moveBotAlongPath(bot, dt, speedMultiplier)) {
      bot.path.length = 0;
      bot.pathIndex = 0;
      bot.moving = false;
      if (bot.mode === "investigate") chooseBotPath(bot);
      else startTask(bot);
    }
  }

  function updateParticles(dt: number): void {
    for (const p of particles) {
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) { p.active = false; continue; }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.96;
      p.vy = p.vy * 0.96 + p.gravity * dt;
    }
  }

  function update(dt: number): void {
    time += dt;
    if (input.consumeAction("Space")) {
      const focused = document.activeElement;
      const isTyping = focused instanceof HTMLInputElement || focused instanceof HTMLSelectElement || focused instanceof HTMLTextAreaElement;
      if (!isTyping && (phase === "title" || phase === "ended")) startMatch();
    }
    if (input.consumeAction("Escape")) togglePause();
    if (input.consumeAction("KeyM")) { audio.toggleMute(); updateMute(); }
    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) get("event-toast").classList.remove("show");
    }
    if (onlineSetup) {
      updateOnline(dt);
      return;
    }
    if (phase === "meeting") {
      if (!voted) {
        meetingTimeLeft = Math.max(0, meetingTimeLeft - dt);
        if (meetingTimeLeft <= 0) castVote("skip", true);
      }
      return;
    }
    if (phase === "paused" || phase === "title" || phase === "ended") return;

    updateParticles(dt);
    aiKillAnimation = Math.max(0, aiKillAnimation - dt);
    if (phase === "report") {
      reportTimer -= dt;
      if (reportTimer <= 0) openMeeting();
      return;
    }

    for (const body of bodies) body.age += dt;
    killCooldown = Math.max(0, killCooldown - dt);
    cameraShake = Math.max(0, cameraShake - dt * 24);
    if (playerRole === "crew" && player.alive) aiKillTimer = Math.max(0, aiKillTimer - dt);
    if (input.consumeAction("KeyE") && playerRole === "impostor") tryKill();
    if (input.consumeAction("KeyF")) tryTask();
    if (input.consumeAction("KeyR")) tryReport();

    if (playerDeathTimer > 0) {
      playerDeathTimer -= dt;
      player.moving = false;
      target = null;
      bodyNear = null;
      if (playerDeathTimer <= 0) endMatch(false, "killed");
      return;
    }

    if (killAnimation > 0) {
      killAnimation -= dt;
      player.moving = false;
      if (killAnimation <= 0 && pendingWin) { endMatch(true, "parity"); return; }
    } else if (player.alive) {
      let dx = input.moveX;
      let dy = -input.moveZ;
      const length = Math.hypot(dx, dy);
      if (length > 0) {
        dx /= Math.max(1, length);
        dy /= Math.max(1, length);
        const step = PLAYER_SPEED * dt;
        const nx = player.x + dx * step;
        const ny = player.y + dy * step;
        if (canMove(map, nx, player.y)) player.x = nx;
        if (canMove(map, player.x, ny)) player.y = ny;
        player.facing = dx >= 0 ? 1 : -1;
        player.walk += dt * 12;
        player.moving = true;
        player.stepTimer -= dt;
        if (player.stepTimer <= 0) {
          spawnStep(player);
          player.stepTimer = 0.18;
        }
      } else {
        player.moving = false;
        player.stepTimer = 0;
      }
    }

    if (player.alive) {
      updateActiveTask(dt);
      if (phase !== "playing") return;
    }
    for (const bot of crew) {
      updateBot(bot, dt);
      if (phase !== "playing" || !player.alive) break;
    }
    target = playerRole === "impostor" && player.alive ? nearestTarget() : null;
    bodyNear = player.alive ? nearestBody() : null;
    taskStationNear = playerRole === "crew" && player.alive ? nearestTaskStation() : null;
  }

  function resize(): void {
    viewW = Math.max(320, window.innerWidth);
    viewH = Math.max(240, window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
  }
  window.addEventListener("resize", resize);
  resize();

  function render(): void {
    const targetCamX = WORLD_W <= viewW ? (WORLD_W - viewW) / 2 : Math.max(0, Math.min(WORLD_W - viewW, player.x - viewW / 2));
    const targetCamY = WORLD_H <= viewH ? (WORLD_H - viewH) / 2 : Math.max(0, Math.min(WORLD_H - viewH, player.y - viewH / 2));
    camX += (targetCamX - camX) * 0.11;
    camY += (targetCamY - camY) * 0.11;
    const shakeX = cameraShake > 0 ? Math.sin(time * 91) * cameraShake : 0;
    const shakeY = cameraShake > 0 ? Math.cos(time * 77) * cameraShake * 0.65 : 0;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#050913";
    ctx.fillRect(0, 0, viewW, viewH);
    for (const star of stars) {
      const x = ((star.x - camX * star.depth * 0.12) % (viewW + 200) + viewW + 200) % (viewW + 200) - 100;
      const y = ((star.y - camY * star.depth * 0.12) % (viewH + 200) + viewH + 200) % (viewH + 200) - 100;
      ctx.globalAlpha = 0.25 + star.depth * 0.65;
      ctx.fillStyle = star.index % 7 === 0 ? "#8bc8e5" : "#ffffff";
      ctx.beginPath(); ctx.arc(x, y, star.size, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;

    ctx.save();
    ctx.translate(-camX + shakeX, -camY + shakeY);
    ctx.shadowColor = "rgba(0,0,0,0.75)";
    ctx.shadowBlur = 35;
    ctx.drawImage(map.canvas, 0, 0);
    ctx.shadowBlur = 0;

    if (playerRole === "crew" && phase !== "title") {
      for (const task of playerTasks) {
        drawTaskStation(ctx, task, time, task === taskStationNear, task === activeTask);
      }
    }
    for (const body of bodies) {
      drawDeadBody(ctx, body, time);
      if (body === bodyNear && phase === "playing") drawInteractionRing(ctx, body.x, body.y, "#ffd45c", time);
    }
    Object.assign(playerVisual, player);
    if (killAnimation > 0) {
      const progress = 1 - killAnimation / 0.62;
      const lunge = progress < 0.42
        ? 1 - Math.pow(1 - progress / 0.42, 2)
        : Math.max(0, 1 - (progress - 0.42) / 0.58);
      playerVisual.x = killOriginX + (killVictimX - killOriginX) * 0.55 * lunge;
      playerVisual.y = killOriginY + (killVictimY - killOriginY) * 0.55 * lunge;
    }
    drawOrder.length = 0;
    for (const bot of crew) if (bot.alive) drawOrder.push(bot);
    if (player.alive) drawOrder.push(playerVisual);
    drawOrder.sort((a, b) => a.y - b.y);
    for (const member of drawOrder) {
      drawCrewmate(ctx, member, {
        player: member.id === player.id,
        target: playerRole === "impostor" && member === target && phase === "playing",
        time,
      });
      if (member.id !== player.id) drawBotStatus(ctx, member, time);
    }
    if (killAnimation > 0) drawKillEffect(ctx, killVictimX, killVictimY, 1 - killAnimation / 0.62);
    if (aiKillAnimation > 0) drawKillEffect(ctx, aiKillVictimX, aiKillVictimY, 1 - aiKillAnimation / 0.5);
    drawParticles(ctx, particles);
    ctx.restore();

    // A soft vision falloff preserves map readability while adding the spaceship atmosphere.
    const px = player.x - camX + shakeX;
    const py = player.y - camY + shakeY;
    const darkness = ctx.createRadialGradient(px, py, 230, px, py, Math.max(650, viewW * 0.72));
    darkness.addColorStop(0, "rgba(2,5,12,0)");
    darkness.addColorStop(0.65, "rgba(2,5,12,0.12)");
    darkness.addColorStop(1, "rgba(2,5,12,0.52)");
    ctx.fillStyle = darkness;
    ctx.fillRect(0, 0, viewW, viewH);
    if (killAnimation > 0) {
      ctx.fillStyle = `rgba(255,35,50,${Math.min(0.32, killAnimation * 0.45)})`;
      ctx.fillRect(0, 0, viewW, viewH);
    }

    updateUI();
    window.__GAME_READY__ = true;
    fpsFrames++;
    const now = performance.now();
    if (now - fpsStamp >= 1000) {
      fps = Math.round(fpsFrames * 1000 / (now - fpsStamp));
      fpsFrames = 0;
      fpsStamp = now;
    }
  }

  function updateUI(): void {
    const inMatch = phase !== "title";
    const isCrew = playerRole === "crew";
    const secondsLeft = Math.max(0, Math.ceil(meetingTimeLeft));
    setText("meeting-timer", voted ? "ГОЛОСА ПРИНЯТЫ" : `00:${String(secondsLeft).padStart(2, "0")}`);
    get("meeting-timer").classList.toggle("urgent", !voted && secondsLeft <= 10);
    get("meeting-time-progress").style.transform = `scaleX(${voted ? 0 : meetingTimeLeft / MEETING_DURATION})`;
    get("game-hud").style.opacity = inMatch ? "1" : "0";
    get("objective-card").style.opacity = phase === "playing" ? "1" : "0";
    get("action-dock").style.opacity = phase === "playing" && player.alive ? "1" : "0";
    get("controls-hint").style.opacity = phase === "playing" && player.alive ? "1" : "0";
    get("objective-card").classList.toggle("crew", isCrew);
    get("role-badge").classList.toggle("crew", isCrew);
    setText("role-badge", isCrew ? "ЭКИПАЖ" : "ИМПОСТОР");
    setText("objective-title", isCrew ? "Завершите смену" : "Останьтесь последними");
    setText("objective-copy", isCrew
      ? "Выполните 4 задания вместе с командой или изгоните импостора."
      : "Устраняйте экипаж незаметно. На собрании можно изгнать невиновного.");
    get("task-list").hidden = !isCrew;
    killButton.hidden = isCrew;
    taskButton.hidden = !isCrew;
    get("kill-control").hidden = isCrew;
    get("task-control").hidden = !isCrew;

    const aliveBots = crew.reduce((count, bot) => count + (bot.alive ? 1 : 0), 0);
    const alive = (player.alive ? 1 : 0) + aliveBots;
    setText("alive-counter", `В ЖИВЫХ: ${alive}`);
    setText("room-label", roomAt(map, player.x, player.y)?.name ?? "СОЕДИНИТЕЛЬНЫЙ КОРИДОР");
    const taskProgress = playerTasks.filter((task) => task.done).length + Math.min(botTasksCompleted, BOT_TASK_GOAL);
    const progress = isCrew
      ? onlineSetup
        ? playerTasks.length ? playerTasks.filter((task) => task.done).length / playerTasks.length * 100 : 0
        : taskProgress / TASK_GOAL * 100
      : (BOT_COUNT - aliveBots) / (BOT_COUNT - 1) * 100;
    get("crew-progress").style.width = `${Math.max(0, Math.min(100, progress))}%`;

    killButton.disabled = phase !== "playing" || isCrew || !player.alive || !target || killCooldown > 0 || killAnimation > 0;
    taskButton.disabled = phase !== "playing" || !isCrew || !player.alive || !taskStationNear || !!activeTask;
    reportButton.disabled = phase !== "playing" || !player.alive || !bodyNear || killAnimation > 0;
    setText("kill-button-label", killCooldown > 0 ? `${Math.ceil(killCooldown)} СЕК` : "УБИТЬ");
    setText("task-button-label", activeTask ? `${Math.floor(activeTask.progress * 100)}%` : "ЗАДАНИЕ");
    get("kill-cooldown-ring").style.transform = `scaleY(${killCooldown / KILL_COOLDOWN})`;
    get("task-progress-ring").style.transform = `scaleY(${activeTask ? 1 - activeTask.progress : 0})`;

    const prompt = get("interaction-prompt");
    prompt.hidden = phase !== "playing" || !player.alive || (!target && !bodyNear && !taskStationNear && !activeTask);
    if (target && killCooldown <= 0) prompt.textContent = `E · УБИТЬ ${target.name}`;
    else if (bodyNear) prompt.textContent = `R · РЕПОРТ ТРУПА ${bodyNear.name}`;
    else if (activeTask) prompt.textContent = `ВЫПОЛНЕНИЕ · ${Math.floor(activeTask.progress * 100)}%`;
    else if (taskStationNear) prompt.textContent = `F · ${taskStationNear.name.toUpperCase()}`;
    setText("wins-label", `ПОБЕД: ${wins}`);
  }

  const loop = new GameLoop({ update, render });
  bind("start-button", startMatch);
  bind("local-mode-button", () => setOnlineSetup(false));
  bind("online-mode-button", () => setOnlineSetup(true));
  bind("create-room-button", () => { void createOnlineRoom(); });
  bind("join-room-button", () => { void joinOnlineRoom(); });
  bind("online-start-button", () => { void runOnlineAction({ type: "start" }); });
  bind("leave-room-button", () => { void leaveOnlineRoom(); });
  bind("copy-room-code", () => {
    const code = onlineState?.code;
    if (!code) return;
    void navigator.clipboard?.writeText(code).then(
      () => setOnlineStatus(`Код ${code} скопирован.`, "success"),
      () => setOnlineStatus(`Код комнаты: ${code}`),
    );
  });
  bind("role-impostor", () => selectLobbyRole("impostor"));
  bind("role-crew", () => selectLobbyRole("crew"));
  bind("resume-button", togglePause);
  bind("pause-button", togglePause);
  bind("restart-pause-button", startMatch);
  bind("restart-end-button", startMatch);
  bind("lobby-pause-button", returnToLobby);
  bind("lobby-end-button", returnToLobby);
  bind("kill-button", tryKill);
  bind("task-button", tryTask);
  bind("report-button", tryReport);
  bind("skip-vote-button", () => castVote("skip"));
  bind("meeting-continue-button", continueAfterMeeting);
  bind("mute-button", () => { audio.toggleMute(); updateMute(); });
  const chatForm = get<HTMLFormElement>("chat-form");
  const onChatSubmit = (event: SubmitEvent) => { event.preventDefault(); sendPlayerChat(); };
  chatForm.addEventListener("submit", onChatSubmit);
  unsub.push(() => chatForm.removeEventListener("submit", onChatSubmit));
  const nameInput = get<HTMLInputElement>("player-name");
  const onNameInput = () => {
    lobby.name = (nameInput.value.trim() || "АРСЕН").slice(0, 12).toUpperCase();
    player.name = lobby.name;
    saveLobbySettings(lobby);
  };
  nameInput.addEventListener("input", onNameInput);
  unsub.push(() => nameInput.removeEventListener("input", onNameInput));
  const roomCodeInput = get<HTMLInputElement>("room-code-input");
  const onRoomCodeInput = () => { roomCodeInput.value = roomCodeInput.value.toUpperCase().replace(/[^ABCDEFGHJKLMNPQRSTUVWXYZ23456789]/g, "").slice(0, 6); };
  roomCodeInput.addEventListener("input", onRoomCodeInput);
  unsub.push(() => roomCodeInput.removeEventListener("input", onRoomCodeInput));
  const difficultySelect = get<HTMLSelectElement>("difficulty-select");
  const onDifficulty = () => {
    lobby.difficulty = difficultySelect.value as Difficulty;
    saveLobbySettings(lobby);
  };
  difficultySelect.addEventListener("change", onDifficulty);
  unsub.push(() => difficultySelect.removeEventListener("change", onDifficulty));
  document.querySelectorAll<HTMLButtonElement>(".color-swatch").forEach((swatch) => {
    const onColor = () => {
      lobby.color = swatch.dataset.color ?? PLAYER_COLOR;
      player.color = lobby.color;
      saveLobbySettings(lobby);
      syncLobby();
      resetCrew();
      audio.sfx("ui");
    };
    swatch.addEventListener("click", onColor);
    unsub.push(() => swatch.removeEventListener("click", onColor));
  });
  updateMute();
  syncLobby();
  setText("wins-label", `ПОБЕД: ${wins}`);
  if (ONLINE_ENABLED) {
    void online.reconnect().then((state) => {
      if (!state) return;
      onlineSetup = true;
      setOnlineSetup(true);
      applyOnlineState(state);
    });
  }

  const onVisibility = () => { if (!onlineSetup && document.hidden && phase === "playing") togglePause(); };
  document.addEventListener("visibilitychange", onVisibility);
  unsub.push(() => document.removeEventListener("visibilitychange", onVisibility));
  window.__gameProbe = () => ({ x: player.x, y: 0, z: player.y });
  window.__gameDebug = () => ({
    phase, role: playerRole, x: player.x, y: player.y, alive: (player.alive ? 1 : 0) + crew.filter((bot) => bot.alive).length,
    bodies: bodies.length, killCooldown, target: target?.id ?? null, bodyNear: bodyNear?.id ?? null, meetingTimeLeft,
    taskProgress: playerTasks.filter((task) => task.done).length + Math.min(botTasksCompleted, BOT_TASK_GOAL),
    taskGoal: playerRole === "crew" ? TASK_GOAL : 0,
    taskNear: taskStationNear?.id ?? null, activeTask: activeTask?.id ?? null, aiKills,
    fps, renderer: "Canvas2D", killAnimation,
    online: { enabled: onlineSetup, connected: online.connected, code: onlineState?.code ?? null, players: onlineState?.players.length ?? 0, selfId: onlineState?.self.id ?? null, votesClosed: Boolean(onlineState?.votesClosed), rttMs: Math.round(onlineRttMs), pendingMoves: onlineMovePending, appliedMoveSequence: onlineAppliedMoveSequence },
    particles: particles.reduce((count, particle) => count + (particle.active ? 1 : 0), 0),
    bots: crew.map((bot) => ({ id: bot.id, mode: bot.mode, x: bot.x, y: bot.y, alive: bot.alive, suspicion: bot.suspicion, suspectId: bot.suspectId })),
  });
  loop.start();

  session = {
    dispose: () => {
      loop.stop();
      input.dispose();
      audio.dispose();
      for (const off of unsub) off();
      window.removeEventListener("resize", resize);
      delete window.__gameProbe;
      delete window.__gameDebug;
      window.__GAME_READY__ = false;
    },
  };
}

export function stopGame(): void {
  session?.dispose();
  session = null;
}
