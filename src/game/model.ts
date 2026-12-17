export const TILE = 50;
export const COLS = 44;
export const ROWS = 28;
export const WORLD_W = COLS * TILE;
export const WORLD_H = ROWS * TILE;

export type Phase = "title" | "playing" | "paused" | "report" | "meeting" | "ended";
export type PlayerRole = "impostor" | "crew";
export type Difficulty = "easy" | "normal" | "hard";

export interface Room {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  accent: string;
}

export interface Obstacle {
  x: number;
  y: number;
  r: number;
  kind: "table" | "reactor" | "console" | "crate";
}

export type BotMode = "roam" | "task" | "investigate" | "flee" | "hunt";

export interface Crew {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  alive: boolean;
  facing: 1 | -1;
  speed: number;
  walk: number;
  moving: boolean;
  path: Array<{ x: number; y: number }>;
  pathIndex: number;
  think: number;
  taskDuration: number;
  reportCharge: number;
  suspicion: number;
  suspectId: string | null;
  mode: BotMode;
  alert: number;
  bodyTarget: string | null;
  huntTarget: string | null;
  huntRepath: number;
  stepTimer: number;
}

export interface DeadBody {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  reported: boolean;
  age: number;
}

export interface Particle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  gravity: number;
  color: string;
}

export const PLAYER_COLOR = "#ef3340";

export const CREW_COLORS = [
  "#2687ff",
  "#ffd43b",
  "#35d07f",
  "#ff70b7",
  "#ff8b2c",
  "#9b6cff",
  "#e9f2f5",
  "#45d9e8",
];
