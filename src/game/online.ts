import type { Difficulty, PlayerRole } from "./model";

export interface OnlineParticipant {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  facing: 1 | -1;
  moving: boolean;
  alive: boolean;
  bot: boolean;
}

export interface OnlineBody {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  reported: boolean;
}

export interface OnlineTask {
  id: string;
  name: string;
  room: string;
  x: number;
  y: number;
  done: boolean;
  progress: number;
}

export interface OnlineChatMessage {
  id: string;
  authorId: string;
  authorName: string;
  color: string;
  text: string;
  witness: boolean;
  createdAt: string;
}

export interface OnlineGameState {
  code: string;
  phase: "lobby" | "playing" | "report" | "meeting" | "ended";
  hostId: string;
  difficulty: Difficulty;
  serverTime: string;
  meetingEndsAt: string | null;
  players: OnlineParticipant[];
  bodies: OnlineBody[];
  reportedBodyId?: string | null;
  reporterId?: string | null;
  chat: OnlineChatMessage[];
  votesClosed?: boolean;
  voteCounts?: Record<string, number>;
  voteSummary?: Array<{ voterId: string; targetId: string }>;
  winner: "crew" | "impostor" | null;
  endReason: string | null;
  self: {
    id: string;
    role: PlayerRole;
    alive: boolean;
    tasks: OnlineTask[];
    killCooldown: number;
    hasVoted: boolean;
    vote: string | null;
  };
}

export interface OnlineSession {
  roomCode: string;
  playerId: string;
  sessionToken: string;
  host: boolean;
  state: OnlineGameState;
}

export type OnlineAction =
  | { type: "start" | "continue" | "leave" }
  | { type: "move"; x: number; y: number; facing: 1 | -1; moving: boolean; sequence: number }
  | { type: "task"; taskId: string }
  | { type: "kill"; targetId: string }
  | { type: "report"; bodyId: string }
  | { type: "vote"; targetId: string }
  | { type: "chat"; text: string };

export class OnlineError extends Error {
  constructor(message: string, readonly status = 0, readonly code = "NETWORK_ERROR") {
    super(message);
    this.name = "OnlineError";
  }
}

const env = import.meta.env as ImportMetaEnv & { VITE_API_BASE_URL?: string };
export const ONLINE_API_URL = (env.VITE_API_BASE_URL ?? "https://wcmjegdvibsk4.kimi.place").replace(/\/+$/, "");
export const ONLINE_ENABLED = Boolean(ONLINE_API_URL);

export class OnlineClient {
  session: OnlineSession | null = null;

  get connected(): boolean {
    return this.session !== null;
  }

  async createRoom(name: string, color: string, difficulty: Difficulty): Promise<OnlineGameState> {
    const session = await this.request<OnlineSession>("/api/rooms", {
      method: "POST",
      body: JSON.stringify({ name, color, difficulty }),
    });
    this.session = session;
    this.saveSession();
    return session.state;
  }

  async joinRoom(code: string, name: string, color: string): Promise<OnlineGameState> {
    const normalizedCode = code.trim().toUpperCase();
    const session = await this.request<OnlineSession>(`/api/rooms/${encodeURIComponent(normalizedCode)}/join`, {
      method: "POST",
      body: JSON.stringify({ name, color }),
    });
    this.session = session;
    this.saveSession();
    return session.state;
  }

  async reconnect(): Promise<OnlineGameState | null> {
    const saved = this.readSession();
    if (!saved) return null;
    this.session = saved;
    try {
      return await this.getState();
    } catch {
      this.clearSession();
      return null;
    }
  }

  async getState(): Promise<OnlineGameState> {
    const session = this.requireSession();
    return this.request<OnlineGameState>(`/api/rooms/${encodeURIComponent(session.roomCode)}/state`, {}, true);
  }

  async action(action: OnlineAction): Promise<OnlineGameState> {
    const session = this.requireSession();
    const state = await this.request<OnlineGameState>(`/api/rooms/${encodeURIComponent(session.roomCode)}/action`, {
      method: "POST",
      body: JSON.stringify(action),
    }, true);
    if (action.type === "leave") this.clearSession();
    return state;
  }

  private requireSession(): OnlineSession {
    if (!this.session) throw new OnlineError("Сначала войдите в онлайн-комнату.", 401, "NO_SESSION");
    return this.session;
  }

  private async request<T>(path: string, init: RequestInit, authenticated = false): Promise<T> {
    if (!ONLINE_ENABLED) throw new OnlineError("Адрес игрового сервера ещё не настроен.");
    const headers = new Headers(init.headers);
    if (init.body) headers.set("Content-Type", "application/json");
    if (authenticated) headers.set("Authorization", `Bearer ${this.requireSession().sessionToken}`);
    let response: Response;
    try {
      response = await fetch(`${ONLINE_API_URL}${path}`, { ...init, headers });
    } catch {
      throw new OnlineError("Не удалось связаться с сервером. Проверьте подключение к интернету.");
    }
    const data = await response.json().catch(() => null) as T & { error?: { code?: string; message?: string } } | null;
    if (!response.ok) {
      throw new OnlineError(data?.error?.message || `Ошибка сервера (${response.status}).`, response.status, data?.error?.code);
    }
    if (!data) throw new OnlineError("Сервер вернул пустой ответ.", response.status, "INVALID_RESPONSE");
    return data;
  }

  private saveSession(): void {
    if (!this.session) return;
    try {
      sessionStorage.setItem("space-suspects.online", JSON.stringify({
        roomCode: this.session.roomCode,
        playerId: this.session.playerId,
        sessionToken: this.session.sessionToken,
        host: this.session.host,
        state: this.session.state,
      }));
    } catch { /* Reconnect is optional when browser storage is unavailable. */ }
  }

  private readSession(): OnlineSession | null {
    try {
      const value = JSON.parse(sessionStorage.getItem("space-suspects.online") ?? "null") as OnlineSession | null;
      return value?.roomCode && value.playerId && value.sessionToken?.length >= 32 ? value : null;
    } catch { return null; }
  }

  private clearSession(): void {
    this.session = null;
    try { sessionStorage.removeItem("space-suspects.online"); } catch { /* optional storage */ }
  }
}
