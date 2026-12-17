import { COLS, ROWS, TILE, WORLD_H, WORLD_W, type Obstacle, type Room } from "./model";

export interface GameMap {
  tiles: Uint8Array;
  rooms: Room[];
  obstacles: Obstacle[];
  canvas: HTMLCanvasElement;
}

const ROOM_DATA: Room[] = [
  { id: "reactor", name: "РЕАКТОР", x: 1, y: 2, w: 7, h: 7, color: "#273244", accent: "#ff5b58" },
  { id: "medbay", name: "МЕДОТСЕК", x: 15, y: 1, w: 9, h: 4, color: "#2b3b4a", accent: "#66e4db" },
  { id: "weapons", name: "ОРУЖЕЙНАЯ", x: 35, y: 2, w: 8, h: 6, color: "#303847", accent: "#ffb64d" },
  { id: "cafeteria", name: "СТОЛОВАЯ", x: 15, y: 6, w: 14, h: 9, color: "#344151", accent: "#6da8c7" },
  { id: "electrical", name: "ЭЛЕКТРООТСЕК", x: 9, y: 10, w: 6, h: 6, color: "#343442", accent: "#ffd45c" },
  { id: "security", name: "ОХРАНА", x: 31, y: 10, w: 6, h: 6, color: "#293b45", accent: "#6ee7a2" },
  { id: "engine", name: "ДВИГАТЕЛЬ", x: 1, y: 17, w: 7, h: 8, color: "#2d3544", accent: "#ff895e" },
  { id: "storage", name: "СКЛАД", x: 8, y: 19, w: 7, h: 7, color: "#3b3943", accent: "#d6a96c" },
  { id: "admin", name: "АДМИН", x: 17, y: 18, w: 9, h: 7, color: "#303c4b", accent: "#77a7ff" },
  { id: "navigation", name: "НАВИГАЦИЯ", x: 36, y: 20, w: 7, h: 6, color: "#283a49", accent: "#62d5ff" },
];

const CORRIDORS = [
  [8, 8, 7, 2], [18, 5, 2, 1], [29, 7, 6, 2], [14, 11, 2, 2],
  [29, 11, 2, 2], [11, 16, 2, 3], [7, 21, 2, 2], [15, 21, 2, 2],
  [20, 15, 2, 3], [26, 21, 10, 2], [3, 9, 2, 8],
];

export function createMap(): GameMap {
  const tiles = new Uint8Array(COLS * ROWS);
  const paint = (x: number, y: number, w: number, h: number, value: number) => {
    for (let ty = y; ty < y + h; ty++) {
      for (let tx = x; tx < x + w; tx++) {
        if (tx >= 0 && tx < COLS && ty >= 0 && ty < ROWS && tiles[ty * COLS + tx] === 0) {
          tiles[ty * COLS + tx] = value;
        }
      }
    }
  };
  ROOM_DATA.forEach((room, index) => paint(room.x, room.y, room.w, room.h, index + 2));
  CORRIDORS.forEach(([x, y, w, h]) => paint(x, y, w, h, 1));

  const obstacles: Obstacle[] = [
    { x: 950, y: 450, r: 48, kind: "table" },
    { x: 1300, y: 450, r: 48, kind: "table" },
    { x: 1100, y: 675, r: 48, kind: "table" },
    { x: 210, y: 220, r: 44, kind: "reactor" },
    { x: 600, y: 625, r: 38, kind: "console" },
    { x: 1700, y: 600, r: 38, kind: "console" },
    { x: 1950, y: 170, r: 36, kind: "console" },
    { x: 1075, y: 1000, r: 48, kind: "table" },
    { x: 225, y: 1000, r: 42, kind: "reactor" },
    { x: 450, y: 1100, r: 34, kind: "crate" },
    { x: 675, y: 1210, r: 34, kind: "crate" },
  ];

  const map: GameMap = { tiles, rooms: ROOM_DATA, obstacles, canvas: document.createElement("canvas") };
  map.canvas.width = WORLD_W;
  map.canvas.height = WORLD_H;
  drawStaticMap(map);
  return map;
}

export function tileAt(map: GameMap, tx: number, ty: number): number {
  if (tx < 0 || tx >= COLS || ty < 0 || ty >= ROWS) return 0;
  return map.tiles[ty * COLS + tx];
}

export function roomAt(map: GameMap, x: number, y: number): Room | null {
  const value = tileAt(map, Math.floor(x / TILE), Math.floor(y / TILE));
  return value >= 2 ? map.rooms[value - 2] : null;
}

export function canMove(map: GameMap, x: number, y: number, radius = 17): boolean {
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    if (tileAt(map, Math.floor((x + Math.cos(a) * radius) / TILE), Math.floor((y + Math.sin(a) * radius) / TILE)) === 0) {
      return false;
    }
  }
  if (tileAt(map, Math.floor(x / TILE), Math.floor(y / TILE)) === 0) return false;
  for (const obstacle of map.obstacles) {
    const dx = x - obstacle.x;
    const dy = y - obstacle.y;
    const rr = radius + obstacle.r;
    if (dx * dx + dy * dy < rr * rr) return false;
  }
  return true;
}

export function hasLineOfSight(map: GameMap, ax: number, ay: number, bx: number, by: number): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const distance = Math.hypot(dx, dy);
  const steps = Math.max(1, Math.ceil(distance / 18));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (tileAt(map, Math.floor((ax + dx * t) / TILE), Math.floor((ay + dy * t) / TILE)) === 0) return false;
  }
  return true;
}

function walkableTile(map: GameMap, tx: number, ty: number): boolean {
  if (tileAt(map, tx, ty) === 0) return false;
  return canMove(map, tx * TILE + TILE / 2, ty * TILE + TILE / 2, 18);
}

/** Breadth-first search on the station tile grid. Runs only when a bot picks a new destination. */
export function findPath(map: GameMap, sx: number, sy: number, tx: number, ty: number): Array<{ x: number; y: number }> {
  let startX = Math.floor(sx / TILE);
  let startY = Math.floor(sy / TILE);
  let goalX = Math.floor(tx / TILE);
  let goalY = Math.floor(ty / TILE);
  if (!walkableTile(map, goalX, goalY)) {
    let found = false;
    for (let radius = 1; radius < 6 && !found; radius++) {
      for (let oy = -radius; oy <= radius && !found; oy++) {
        for (let ox = -radius; ox <= radius; ox++) {
          if (walkableTile(map, goalX + ox, goalY + oy)) {
            goalX += ox;
            goalY += oy;
            found = true;
            break;
          }
        }
      }
    }
  }
  if (!walkableTile(map, startX, startY) || !walkableTile(map, goalX, goalY)) return [];

  const total = COLS * ROWS;
  const previous = new Int32Array(total);
  previous.fill(-2);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const start = startY * COLS + startX;
  const goal = goalY * COLS + goalX;
  queue[tail++] = start;
  previous[start] = -1;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (head < tail && previous[goal] === -2) {
    const current = queue[head++];
    const cx = current % COLS;
    const cy = Math.floor(current / COLS);
    for (const [dx, dy] of dirs) {
      const nx = cx + dx;
      const ny = cy + dy;
      const next = ny * COLS + nx;
      if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS || previous[next] !== -2 || !walkableTile(map, nx, ny)) continue;
      previous[next] = current;
      queue[tail++] = next;
    }
  }
  if (previous[goal] === -2) return [];
  const reversed: Array<{ x: number; y: number }> = [];
  let cursor = goal;
  while (cursor !== start && cursor >= 0) {
    reversed.push({ x: (cursor % COLS) * TILE + TILE / 2, y: Math.floor(cursor / COLS) * TILE + TILE / 2 });
    cursor = previous[cursor];
  }
  reversed.reverse();
  return reversed;
}

function drawStaticMap(map: GameMap): void {
  const ctx = map.canvas.getContext("2d")!;
  ctx.clearRect(0, 0, WORLD_W, WORLD_H);
  ctx.fillStyle = "#111a27";

  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const value = tileAt(map, x, y);
      if (!value) continue;
      const room = value >= 2 ? map.rooms[value - 2] : null;
      ctx.fillStyle = room?.color ?? "#293543";
      ctx.fillRect(x * TILE, y * TILE, TILE + 1, TILE + 1);
      ctx.strokeStyle = "rgba(180,210,230,0.045)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x * TILE + 0.5, y * TILE + 0.5, TILE - 1, TILE - 1);
      if ((x * 17 + y * 31) % 7 === 0) {
        ctx.fillStyle = "rgba(220,235,245,0.09)";
        ctx.fillRect(x * TILE + 10, y * TILE + 10, 3, 3);
        ctx.fillRect(x * TILE + TILE - 13, y * TILE + TILE - 13, 3, 3);
      }
    }
  }

  // The walls are derived from floor edges, so every corridor opening is genuinely walkable.
  ctx.lineCap = "round";
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (!tileAt(map, x, y)) continue;
      const px = x * TILE;
      const py = y * TILE;
      const edges: Array<[boolean, number, number, number, number]> = [
        [!tileAt(map, x, y - 1), px, py, px + TILE, py],
        [!tileAt(map, x + 1, y), px + TILE, py, px + TILE, py + TILE],
        [!tileAt(map, x, y + 1), px + TILE, py + TILE, px, py + TILE],
        [!tileAt(map, x - 1, y), px, py + TILE, px, py],
      ];
      for (const [solid, ax, ay, bx, by] of edges) {
        if (!solid) continue;
        ctx.strokeStyle = "#0b111c";
        ctx.lineWidth = 15;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        ctx.strokeStyle = "#56677d";
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        ctx.strokeStyle = "rgba(190,220,235,0.32)";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(ax, ay - 1); ctx.lineTo(bx, by - 1); ctx.stroke();
      }
    }
  }

  for (const room of map.rooms) {
    const cx = (room.x + room.w / 2) * TILE;
    const cy = room.y * TILE + 33;
    ctx.textAlign = "center";
    ctx.font = "700 18px system-ui, sans-serif";
    ctx.fillStyle = "rgba(220,235,245,0.48)";
    ctx.fillText(room.name, cx, cy);
    ctx.fillStyle = room.accent;
    ctx.fillRect(cx - 32, cy + 10, 64, 3);
  }

  for (const obstacle of map.obstacles) drawObstacle(ctx, obstacle);

  // Small navigation decals make the corridors feel like a working ship.
  ctx.fillStyle = "rgba(240,200,70,0.35)";
  for (const [x, y] of [[850, 450], [1510, 400], [1025, 825], [1450, 1075], [200, 650]]) {
    ctx.beginPath();
    ctx.moveTo(x + 12, y); ctx.lineTo(x - 8, y - 10); ctx.lineTo(x - 8, y + 10); ctx.closePath(); ctx.fill();
  }
}

function drawObstacle(ctx: CanvasRenderingContext2D, obstacle: Obstacle): void {
  const { x, y, r, kind } = obstacle;
  ctx.save();
  ctx.fillStyle = "rgba(0,0,0,0.32)";
  ctx.beginPath(); ctx.ellipse(x + 5, y + 10, r + 6, r * 0.65, 0, 0, Math.PI * 2); ctx.fill();
  if (kind === "table") {
    ctx.fillStyle = "#172432";
    ctx.beginPath(); ctx.arc(x, y, r + 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#55748a";
    ctx.beginPath(); ctx.arc(x, y - 4, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#7898a9";
    ctx.beginPath(); ctx.arc(x - 8, y - 12, r * 0.63, Math.PI, Math.PI * 1.75); ctx.fill();
    ctx.fillStyle = "#172432";
    ctx.beginPath(); ctx.arc(x, y - 4, 12, 0, Math.PI * 2); ctx.fill();
  } else if (kind === "reactor") {
    ctx.fillStyle = "#121b27";
    ctx.beginPath(); ctx.arc(x, y, r + 5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#69798c"; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.arc(x, y, r - 5, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = "#ef5961";
    ctx.beginPath(); ctx.arc(x, y, 14, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(255,170,150,0.7)";
    ctx.beginPath(); ctx.arc(x - 5, y - 6, 5, 0, Math.PI * 2); ctx.fill();
  } else if (kind === "console") {
    ctx.fillStyle = "#111a27";
    ctx.beginPath(); ctx.roundRect(x - r, y - r * 0.75, r * 2, r * 1.5, 9); ctx.fill();
    ctx.fillStyle = "#173b46";
    ctx.beginPath(); ctx.roundRect(x - r + 8, y - r * 0.75 + 8, r * 2 - 16, r * 0.75, 5); ctx.fill();
    ctx.fillStyle = "#69e2c2";
    for (let i = 0; i < 3; i++) ctx.fillRect(x - r + 14 + i * 18, y - r * 0.75 + 15, 10, 4 + i * 4);
  } else {
    ctx.fillStyle = "#222833";
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.strokeStyle = "#8b7354"; ctx.lineWidth = 5;
    ctx.strokeRect(x - r + 3, y - r + 3, r * 2 - 6, r * 2 - 6);
    ctx.beginPath(); ctx.moveTo(x - r + 5, y - r + 5); ctx.lineTo(x + r - 5, y + r - 5); ctx.stroke();
  }
  ctx.restore();
}
