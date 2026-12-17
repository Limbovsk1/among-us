import type { Crew, DeadBody, Particle } from "./model";
import type { TaskStation } from "./tasks";

export function shade(hex: string, amount: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, (value >> 16) + amount));
  const g = Math.max(0, Math.min(255, ((value >> 8) & 255) + amount));
  const b = Math.max(0, Math.min(255, (value & 255) + amount));
  return `rgb(${r},${g},${b})`;
}

export function drawCrewmate(
  ctx: CanvasRenderingContext2D,
  crew: Pick<Crew, "x" | "y" | "color" | "name" | "facing" | "walk" | "moving">,
  options: { player?: boolean; target?: boolean; dim?: boolean; time?: number } = {},
): void {
  const bob = crew.moving ? Math.sin(crew.walk) * 2.2 : Math.sin((options.time ?? 0) * 2 + crew.x) * 0.45;
  const step = crew.moving ? Math.sin(crew.walk) * 3.5 : 0;
  const tilt = crew.moving ? Math.sin(crew.walk * 0.5) * 0.035 : 0;
  const squash = crew.moving ? 1 + Math.sin(crew.walk * 2) * 0.018 : 1;
  ctx.save();
  ctx.translate(crew.x, crew.y + bob);
  ctx.rotate(tilt);
  ctx.scale(1 / squash, squash);
  if (options.dim) ctx.globalAlpha = 0.45;

  ctx.fillStyle = "rgba(0,0,0,0.38)";
  ctx.beginPath(); ctx.ellipse(0, 23 - bob, 25, 10, 0, 0, Math.PI * 2); ctx.fill();

  if (options.target) {
    ctx.strokeStyle = "rgba(255,75,85,0.95)";
    ctx.lineWidth = 3;
    ctx.setLineDash([7, 6]);
    ctx.beginPath(); ctx.arc(0, 0, 38 + Math.sin((options.time ?? 0) * 7) * 2, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
  }
  if (options.player) {
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.beginPath(); ctx.moveTo(0, -57); ctx.lineTo(-7, -68); ctx.lineTo(7, -68); ctx.closePath(); ctx.fill();
  }

  // Legs, backpack and bean silhouette are all drawn locally — no external sprite assets.
  ctx.fillStyle = shade(crew.color, -65);
  ctx.beginPath(); ctx.roundRect(-18, 10 + step, 14, 20, 5); ctx.fill();
  ctx.beginPath(); ctx.roundRect(5, 10 - step, 14, 20, 5); ctx.fill();
  ctx.strokeStyle = "#0a0e15";
  ctx.lineWidth = 5;
  ctx.beginPath(); ctx.roundRect(crew.facing === 1 ? -29 : 18, -18, 15, 34, 7); ctx.stroke();
  ctx.fillStyle = shade(crew.color, -45);
  ctx.beginPath(); ctx.roundRect(crew.facing === 1 ? -29 : 18, -18, 15, 34, 7); ctx.fill();

  const body = new Path2D();
  body.moveTo(-20, 18);
  body.lineTo(-21, -11);
  body.bezierCurveTo(-21, -31, -12, -41, 2, -41);
  body.bezierCurveTo(18, -41, 24, -29, 23, -11);
  body.lineTo(21, 18);
  body.quadraticCurveTo(20, 25, 12, 24);
  body.lineTo(7, 24);
  body.lineTo(7, 12);
  body.lineTo(-5, 12);
  body.lineTo(-5, 24);
  body.lineTo(-13, 24);
  body.quadraticCurveTo(-20, 24, -20, 18);
  ctx.strokeStyle = "#090d13";
  ctx.lineWidth = 6;
  ctx.lineJoin = "round";
  ctx.stroke(body);
  ctx.fillStyle = crew.color;
  ctx.fill(body);
  ctx.save();
  ctx.clip(body);
  const gradient = ctx.createLinearGradient(-20, -35, 22, 22);
  gradient.addColorStop(0, "rgba(255,255,255,0.18)");
  gradient.addColorStop(0.45, "rgba(255,255,255,0)");
  gradient.addColorStop(1, "rgba(0,0,0,0.25)");
  ctx.fillStyle = gradient;
  ctx.fillRect(-28, -45, 58, 75);
  ctx.restore();

  const visorX = crew.facing === 1 ? 7 : -7;
  ctx.fillStyle = "#101923";
  ctx.beginPath(); ctx.ellipse(visorX, -22, 18, 12, 0, 0, Math.PI * 2); ctx.fill();
  const visor = ctx.createLinearGradient(visorX - 10, -32, visorX + 8, -12);
  visor.addColorStop(0, "#d9fbff");
  visor.addColorStop(0.45, "#82c6d5");
  visor.addColorStop(1, "#416d7d");
  ctx.fillStyle = visor;
  ctx.beginPath(); ctx.ellipse(visorX, -23, 14, 8.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.8)";
  const glint = Math.sin((options.time ?? 0) * 1.7 + crew.x * 0.01) * 2;
  ctx.beginPath(); ctx.ellipse(visorX - 4 + glint, -27, 6, 2.4, -0.15, 0, Math.PI * 2); ctx.fill();

  ctx.font = options.player ? "800 13px system-ui, sans-serif" : "700 12px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.lineWidth = 4;
  ctx.strokeStyle = "rgba(4,8,14,0.85)";
  ctx.strokeText(crew.name, 0, -79);
  ctx.fillStyle = options.player ? "#ffffff" : "#dbe7ee";
  ctx.fillText(crew.name, 0, -79);
  ctx.restore();
}

export function drawDeadBody(ctx: CanvasRenderingContext2D, body: DeadBody, time: number): void {
  ctx.save();
  const settle = 1 - Math.pow(1 - Math.min(1, body.age / 0.38), 3);
  ctx.translate(body.x, body.y - (1 - settle) * 24);
  ctx.globalAlpha = settle;
  const pulse = 0.5 + Math.sin(time * 4) * 0.15;
  ctx.fillStyle = `rgba(190,25,40,${0.18 + pulse * 0.12})`;
  ctx.beginPath(); ctx.ellipse(0, 11, 39, 20, -0.1, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.beginPath(); ctx.ellipse(2, 19, 33, 10, 0, 0, Math.PI * 2); ctx.fill();

  ctx.rotate(-0.12 + (1 - settle) * 0.85);
  ctx.fillStyle = shade(body.color, -45);
  ctx.strokeStyle = "#0a0e15";
  ctx.lineWidth = 5;
  ctx.beginPath(); ctx.roundRect(-28, -5, 20, 25, 7); ctx.stroke(); ctx.fill();
  ctx.fillStyle = body.color;
  ctx.beginPath(); ctx.roundRect(-23, -22, 43, 38, 13); ctx.stroke(); ctx.fill();
  ctx.fillStyle = "#101923";
  ctx.beginPath(); ctx.ellipse(4, -14, 16, 10, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#6798a8";
  ctx.beginPath(); ctx.ellipse(4, -15, 12, 6, 0, 0, Math.PI * 2); ctx.fill();

  // The exposed bone makes a body readable even at a small scale.
  ctx.strokeStyle = "#0a0e15"; ctx.lineWidth = 9; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(19, 2); ctx.lineTo(35, -4); ctx.stroke();
  ctx.strokeStyle = "#f2ead8"; ctx.lineWidth = 6;
  ctx.beginPath(); ctx.moveTo(19, 2); ctx.lineTo(35, -4); ctx.stroke();
  ctx.fillStyle = "#f2ead8";
  for (const [x, y] of [[36, -8], [39, -2]]) {
    ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = settle;
  ctx.textAlign = "center";
  ctx.font = "700 11px system-ui, sans-serif";
  ctx.fillStyle = "rgba(255,170,175,0.85)";
  ctx.fillText(`ТРУП · ${body.name}`, body.x, body.y - 43);
  ctx.restore();
}

export function drawParticles(ctx: CanvasRenderingContext2D, particles: Particle[]): void {
  for (const p of particles) {
    if (!p.active) continue;
    ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

export function drawInteractionRing(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, time: number): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.globalAlpha = 0.65 + Math.sin(time * 6) * 0.2;
  ctx.beginPath(); ctx.ellipse(x, y + 10, 42, 24, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

export function drawTaskStation(ctx: CanvasRenderingContext2D, task: TaskStation, time: number, near: boolean, active: boolean): void {
  if (task.done) return;
  const pulse = 1 + Math.sin(time * 4 + task.x) * 0.09;
  ctx.save();
  ctx.translate(task.x, task.y);
  ctx.scale(pulse, pulse);
  ctx.fillStyle = active ? "rgba(80,240,220,.2)" : "rgba(70,210,225,.11)";
  ctx.beginPath(); ctx.ellipse(0, 8, 30, 18, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = active ? "#8affdf" : "#5bd6e2";
  ctx.lineWidth = active ? 4 : 2;
  ctx.beginPath(); ctx.ellipse(0, 8, 24, 14, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = "rgba(90,225,230,.18)";
  ctx.beginPath(); ctx.moveTo(0, -38); ctx.lineTo(13, -8); ctx.lineTo(0, 5); ctx.lineTo(-13, -8); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = "#a4f7f5";
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(0, -38); ctx.lineTo(13, -8); ctx.lineTo(0, 5); ctx.lineTo(-13, -8); ctx.closePath(); ctx.stroke();
  ctx.fillStyle = "#d5ffff";
  ctx.fillRect(-2, -24, 4, 12);
  if (near) {
    ctx.textAlign = "center";
    ctx.font = "800 11px system-ui, sans-serif";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(4,10,15,.85)";
    ctx.strokeText("F · ЗАДАНИЕ", 0, -52);
    ctx.fillStyle = "#d9ffff";
    ctx.fillText("F · ЗАДАНИЕ", 0, -52);
  }
  if (active) {
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(0, 8, 34, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * task.progress); ctx.stroke();
  }
  ctx.restore();
}

export function drawBotStatus(ctx: CanvasRenderingContext2D, bot: Crew, time: number): void {
  if (bot.mode === "roam" || bot.mode === "hunt") return;
  ctx.save();
  ctx.translate(bot.x, bot.y - 101);
  if (bot.mode === "task") {
    const progress = bot.taskDuration > 0 ? 1 - bot.think / bot.taskDuration : 1;
    ctx.strokeStyle = "rgba(7,15,23,0.8)";
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(0, 0, 10, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = "#72dfda";
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(0, 0, 10, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0, Math.min(1, progress))); ctx.stroke();
    ctx.fillStyle = "#d9ffff";
    ctx.fillRect(-2, -5, 4, 10);
  } else {
    const pulse = 1 + Math.sin(time * (bot.mode === "flee" ? 12 : 7)) * 0.12;
    ctx.scale(pulse, pulse);
    ctx.fillStyle = bot.mode === "flee" ? "#ff525e" : "#ffd65a";
    ctx.strokeStyle = "rgba(7,12,18,0.85)";
    ctx.lineWidth = 4;
    ctx.font = "900 22px system-ui, sans-serif";
    ctx.textAlign = "center";
    const label = bot.mode === "flee" ? "!!" : "!";
    ctx.strokeText(label, 0, 7);
    ctx.fillText(label, 0, 7);
  }
  ctx.restore();
}

export function drawKillEffect(ctx: CanvasRenderingContext2D, x: number, y: number, progress: number): void {
  const alpha = Math.sin(Math.min(1, progress) * Math.PI);
  ctx.save();
  ctx.translate(x, y - 8);
  ctx.rotate(-0.65 + progress * 1.3);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = "rgba(255,45,60,0.85)";
  ctx.lineWidth = 13;
  ctx.lineCap = "round";
  ctx.beginPath(); ctx.arc(0, 0, 43, -1.15, 1.05); ctx.stroke();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.arc(0, 0, 43, -1.15, 1.05); ctx.stroke();
  ctx.restore();
}
