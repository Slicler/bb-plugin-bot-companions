// The bigger busywork props: a Rubik's cube that really solves itself, the
// Matrix terminal (and the shades that go with it), a Navigator's spice tank
// and an arcade joystick. Everything is drawn in whole grid cells (see grid.ts).
type Ctx = CanvasRenderingContext2D;
const INK = '#101713';
const ease = (x: number) => x * x * (3 - 2 * x);
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const pixels = (ctx: Ctx, rows: string[], ox: number, oy: number, u: number) =>
  rows.forEach((row, r) => [...row].forEach((ch, c) => ch === '#' && ctx.fillRect(ox + c * u, oy + r * u, u, u)));

// ── Rubik's cube ────────────────────────────────────────────────────────
type V = [number, number, number];
interface Sticker { p: V; n: V; c: string }
interface Turn { axis: 'x' | 'y'; layer: number; dir: 1 | -1 }
const SIDES: [V, string][] = [
  [[0, 0, 1], '#7fc08f'],
  [[0, 0, -1], '#7fa6dc'],
  [[1, 0, 0], '#d9706a'],
  [[-1, 0, 0], '#efa3b8'],
  [[0, 1, 0], '#f4f4ef'],
  [[0, -1, 0], '#f3e08f'],
];
function solvedCube(): Sticker[] {
  const out: Sticker[] = [];
  for (const [n, c] of SIDES)
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) out.push({ p: n[0] ? [n[0], a, b] : n[1] ? [a, n[1], b] : [a, b, n[2]], n, c });
  return out;
}
/** Quarter turn of one layer: about y the front goes right, about x the front goes up (dir 1). */
function turnCube(cube: Sticker[], { axis, layer, dir }: Turn): Sticker[] {
  const spin = ([x, y, z]: V): V => (axis === 'y' ? [dir * z, y, -dir * x] : [x, dir * z, -dir * y]);
  return cube.map((s) => (s.p[axis === 'y' ? 1 : 0] === layer ? { p: spin(s.p), n: spin(s.n), c: s.c } : s));
}
// A scramble, then the same turns undone one by one: it ends up solved for real.
const SCRAMBLE: Turn[] = [
  { axis: 'y', layer: 1, dir: 1 },
  { axis: 'x', layer: -1, dir: 1 },
  { axis: 'y', layer: -1, dir: -1 },
  { axis: 'x', layer: 1, dir: -1 },
  { axis: 'y', layer: 0, dir: 1 },
  { axis: 'x', layer: 0, dir: 1 },
  { axis: 'y', layer: 1, dir: -1 },
  { axis: 'x', layer: 1, dir: 1 },
];
const TURNS: Turn[] = [...SCRAMBLE].reverse().map((m) => ({ ...m, dir: -m.dir as 1 | -1 }));
TURNS.push(...SCRAMBLE); // then it mixes it up again, quickly
const STATES = TURNS.reduce((all, m) => [...all, turnCube(all[all.length - 1], m)], [SCRAMBLE.reduce(turnCube, solvedCube())]);
const SOLVE_MS = 520;
const ADMIRE_MS = 1500;
const MIX_MS = 130;
const N = SCRAMBLE.length;
/** Where the solve is: which turn, how far through it, and whether it's being admired. */
export function cubePhase(t: number) {
  t %= N * SOLVE_MS + ADMIRE_MS + N * MIX_MS;
  if (t < N * SOLVE_MS) return { i: Math.floor(t / SOLVE_MS), p: ease(clamp01(((t % SOLVE_MS) / SOLVE_MS) * 1.6)), solved: false };
  t -= N * SOLVE_MS;
  if (t < ADMIRE_MS) return { i: N, p: 0, solved: true };
  t -= ADMIRE_MS;
  return { i: N + Math.min(N - 1, Math.floor(t / MIX_MS)), p: (t % MIX_MS) / MIX_MS, solved: false };
}
/** Front face 10×10 cells at (x, y), with 3 cells of top and right side behind it. */
export function drawCube(ctx: Ctx, x: number, y: number, g: number, t: number) {
  const { i, p } = cubePhase(t);
  const from = STATES[i];
  const turn = TURNS[i];
  const to = STATES[i + 1] ?? from;
  const look = p > 0.5 ? to : from; // the far sides switch halfway through
  const colour = (cube: Sticker[], px: number, py: number, pz: number, n: 0 | 1 | 2) =>
    cube.find((s) => s.n[n] === 1 && s.p[0] === px && s.p[1] === py && s.p[2] === pz)?.c ?? INK;
  const put = (c: number, r: number, w: number, h: number) => ctx.fillRect(x + c * g, y + r * g, w * g, h * g);
  ctx.fillStyle = INK;
  put(0, 0, 10, 10);
  for (let d = 1; d <= 3; d++) {
    put(d, -d, 10, 1);
    put(9 + d, -d, 1, 10);
  }
  for (let d = 1; d <= 3; d++)
    for (let q = 0; q < 3; q++) {
      ctx.fillStyle = colour(look, q - 1, 1, 2 - d, 1);
      put(d + 1 + q * 3, -d, 2, 1);
      ctx.fillStyle = colour(look, 1, 1 - q, 2 - d, 0);
      put(9 + d, 1 + q * 3 - d, 1, 2);
    }
  // Front stickers; the turning layer slides across by whole cells.
  const sticker = (cube: Sticker[], a: number, b: number, dc: number, dr: number) => {
    const c = 1 + a * 3 + dc;
    const r = 1 + b * 3 + dr;
    const c0 = Math.max(1, c), c1 = Math.min(9, c + 2), r0 = Math.max(1, r), r1 = Math.min(9, r + 2);
    if (c1 <= c0 || r1 <= r0) return;
    ctx.fillStyle = colour(cube, a - 1, 1 - b, 1, 2);
    put(c0, r0, c1 - c0, r1 - r0);
  };
  for (let a = 0; a < 3; a++)
    for (let b = 0; b < 3; b++) {
      const moving = p > 0 && turn && turn.layer === (turn.axis === 'y' ? 1 - b : a - 1);
      if (!moving) {
        sticker(from, a, b, 0, 0);
        continue;
      }
      const s = Math.round(p * 9);
      const dc = turn.axis === 'y' ? turn.dir : 0;
      const dr = turn.axis === 'x' ? -turn.dir : 0;
      sticker(from, a, b, dc * s, dr * s);
      sticker(to, a, b, dc * (s - 9), dr * (s - 9));
    }
}

// ── The Matrix ──────────────────────────────────────────────────────────
const CODE = ['#d8ffe0', '#6fe08a', '#3fae62', '#25723f', '#174a2a'];
export const TERMINAL = { w: 17, h: 18 };
/** A monitor full of falling code, 17×18 cells with its stand, top left at (x, y). */
export function drawTerminal(ctx: Ctx, x: number, y: number, g: number, t: number) {
  const put = (c: number, r: number, w: number, h: number) => ctx.fillRect(x + c * g, y + r * g, w * g, h * g);
  ctx.fillStyle = '#5c6762';
  put(1, 0, 15, 15);
  put(0, 1, 17, 13);
  put(7, 15, 3, 2);
  put(4, 17, 9, 1);
  ctx.fillStyle = '#07120b';
  put(1, 1, 15, 13);
  const boot = t / 45; // the first drops start from the top
  for (let c = 0; c < 7; c++) {
    const speed = 0.55 + ((c * 37) % 11) / 16;
    const len = 5 + ((c * 5) % 4);
    const head = Math.floor(boot * speed * 0.55 - ((c * 29) % 13));
    if (head < 0) continue;
    const at = head % (13 + len);
    for (let i = 0; i < len; i++) {
      const r = at - i;
      // Glyphs flicker: the odd cell of the trail goes missing.
      if (r < 0 || r > 12 || (i && (r * 7 + c * 13 + Math.floor(t / 260)) % 6 === 0)) continue;
      ctx.fillStyle = CODE[Math.min(CODE.length - 1, Math.floor((i * CODE.length) / len))];
      put(2 + c * 2, 1 + r, 1, 1);
    }
  }
}
/** Slim black shades over the eyes, with the code running down the lenses. `drop` 0..1 slides them on. */
export function drawShades(ctx: Ctx, ax: number, eyeY: number, g: number, now: number, drop: number) {
  const cx = Math.floor(ax / g) * g;
  const top = (Math.round(eyeY / g - 1.5) - Math.round((1 - ease(drop)) * 9)) * g;
  ctx.fillStyle = '#0b0f0d';
  pixels(ctx, ['.######', '#######', '.#####.'], cx - 7 * g, top, g);
  pixels(ctx, ['######.', '#######', '.#####.'], cx + g, top, g);
  ctx.fillRect(cx, top, g, g);
  ctx.fillRect(cx - 8 * g, top, g, g);
  ctx.fillRect(cx + 8 * g, top, g, g);
  const r = Math.floor(now / 170) % 6;
  ctx.fillStyle = CODE[1];
  if (r < 3) {
    ctx.fillRect(cx - 5 * g, top + r * g, g, g);
    ctx.fillRect(cx + 3 * g, top + r * g, g, g);
  }
  if (r > 1 && r < 5) {
    ctx.fillStyle = CODE[2];
    ctx.fillRect(cx - 3 * g, top + (r - 2) * g, g, g);
    ctx.fillRect(cx + 5 * g, top + (r - 2) * g, g, g);
  }
}

// ── The Navigator's tank ────────────────────────────────────────────────
export const IBAD = '#2f6fd0'; // the blue-within-blue eyes
const SPICE = [0.2, 0.34, 0.5].map((a) => `rgba(222, 152, 84, ${a})`);
const GLASS = 'rgba(206, 222, 216, 0.95)';
export interface Tank { cx: number; bottom: number; hw: number; h: number }
/** The spice gas goes behind the bot, the glass and a thinner haze in front. */
export function drawTank(ctx: Ctx, pass: 'back' | 'front', tank: Tank, g: number, now: number) {
  const mid = Math.round(tank.cx / g);
  const half = Math.ceil(tank.hw / g) + 3;
  const x0 = mid - half, x1 = mid + half;
  const y1 = Math.round(tank.bottom / g) - 1;
  const y0 = y1 - Math.ceil(tank.h / g) - 9;
  const put = (x: number, y: number, w = 1, h = 1) => ctx.fillRect(x * g, y * g, w * g, h * g);
  const inset = (y: number) => [4, 2, 1, 1][y - y0] ?? 0;
  const T = Math.floor(now / 140) * 0.14;
  for (let y = y0 + 1; y < y1 - 1; y++)
    for (let x = x0 + inset(y) + 1; x < x1 - inset(y); x++) {
      const n = Math.sin(x * 0.33 + T * 0.8 + Math.sin(y * 0.27 + T * 0.5) * 1.5) + Math.sin(y * 0.4 + T * 1.1 + x * 0.13);
      if (pass === 'back') ctx.fillStyle = SPICE[n > 0.8 ? 2 : n > -0.4 ? 1 : 0];
      else if (n > 1.1) ctx.fillStyle = SPICE[1];
      else continue;
      put(x, y);
    }
  if (pass === 'back') return;
  // Spice motes drifting up past the glass.
  ctx.fillStyle = '#f3d9a4';
  const room = y1 - y0 - 6;
  for (let i = 0; i < 6; i++) {
    const f = (now / (3600 + i * 420) + i * 0.37) % 1;
    put(x0 + 3 + ((i * 11) % (2 * half - 5)) + Math.round(Math.sin(now / 600 + i * 2)), y1 - 3 - Math.floor(f * room));
  }
  ctx.fillStyle = GLASS;
  put(x0 + 4, y0, x1 - x0 - 7);
  for (let y = y0 + 1; y < y1 - 1; y++) {
    const a = inset(y), b = Math.max(a + 1, inset(y - 1));
    put(x0 + a, y, b - a);
    put(x1 - b + 1, y, b - a);
  }
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)'; // a streak of light down the glass
  put(x0 + 3, y0 + 4, 1, 8);
  put(x0 + 3, y0 + 13, 1, 2);
  ctx.fillStyle = '#5c6762';
  put(mid - 4, y0 - 1, 9, 1);
  put(x0 - 1, y1 - 1, x1 - x0 + 3, 2);
  ctx.fillStyle = Math.floor(now / 700) % 2 ? '#8fd1a0' : '#4d7a5a';
  put(x1 - 2, y1 - 1);
}

// ── Joystick ────────────────────────────────────────────────────────────
export const STICK = { w: 13, h: 5 };
const PUSHES = [-1, 1, 0, 1, -1, -1, 0, 1, 0, -1, 1, 1];
/** Which way the stick is pushed right now (-1, 0 or 1), and whether fire is down. */
export function stickPose(t: number) {
  const i = Math.floor(t / 330);
  const to = PUSHES[i % PUSHES.length];
  const from = PUSHES[(i + PUSHES.length - 1) % PUSHES.length];
  return { lean: from + (to - from) * ease(clamp01((t % 330) / 110)), fire: Math.floor(t / 120) % 5 < 2 };
}
/** An arcade stick on the floor, 13×5 cells plus the stick; returns where the hand goes. */
export function drawJoystick(ctx: Ctx, x: number, floor: number, g: number, t: number, side: 1 | -1, ink: string) {
  const { lean, fire } = stickPose(t);
  const y = floor - STICK.h * g;
  // The stick sits on the bot's side, the buttons on the far side.
  const at = (c: number, w: number) => (side > 0 ? x + c * g : x + (STICK.w - c - w) * g);
  ctx.fillStyle = ink;
  const sx = at(3, 1);
  const tip = Math.round(lean * 3);
  for (let i = 0; i < 6; i++) ctx.fillRect(sx + Math.round((tip * i) / 5) * g, y - (i + 1) * g, g, g);
  ctx.fillStyle = '#d9706a';
  pixels(ctx, ['.###.', '#####', '#####', '#####', '.###.'], sx + (tip - 2) * g, y - 10 * g, g);
  ctx.fillStyle = '#f4d3d0';
  ctx.fillRect(sx + (tip - 1) * g, y - 9 * g, g, g);
  ctx.fillStyle = '#f3e08f';
  ctx.fillRect(at(7, 2), y - (fire ? 0 : 1) * g, 2 * g, g);
  ctx.fillStyle = '#7fa6dc';
  ctx.fillRect(at(10, 2), y - (fire ? 1 : 0) * g, 2 * g, g);
  ctx.fillStyle = '#b7c8f0';
  ctx.fillRect(x, y + g, STICK.w * g, (STICK.h - 1) * g);
  ctx.fillStyle = INK;
  ctx.fillRect(at(2, 3), y + g, 3 * g, g);
  return { x: sx + tip * g, y: y - 7.5 * g };
}

// ── Forge ───────────────────────────────────────────────────────────────
const BEAT = 700;
const STRIKE = 0.8; // when in the beat the hammer lands
const BEATS = 8;
/** One piece of work: six blows take an ingot to a blade, then it cools for two beats. */
export function forgePhase(t: number) {
  const at = Math.max(0, t - 450);
  const beat = Math.floor(at / BEAT) % BEATS;
  const f = (at % BEAT) / BEAT;
  const cooling = beat >= 6;
  const back = f < 0.58 ? ease(f / 0.58) : f < 0.7 ? 1 : f < STRIKE ? 1 - ((f - 0.7) / (STRIKE - 0.7)) ** 2 : 0.1 * Math.sin(((f - STRIKE) / (1 - STRIKE)) * Math.PI);
  const blows = beat + (f >= STRIKE ? 1 : 0);
  return { swing: t < 450 ? 0 : cooling ? 0.45 : back, hit: !cooling && f >= STRIKE, f, cooling, cool: cooling ? (beat - 6 + f) / 2 : 0, stage: blows < 2 ? 0 : blows < 4 ? 1 : 2 };
}
export const ANVIL = [
  '############..',
  '##############',
  '.###########..',
  '....######....',
  '.....####.....',
  '.....####.....',
  '...########...',
  '..##########..',
];
const HOT = ['#fff0b8', '#ff9a6b', '#ee4b3a', '#c9332b'];
const COLD = ['#dfe6e2', '#b4bfba', '#9aa7a0', '#7d8a85'];
const PIECES = [
  ['.#####.', '#######', '#######'],
  ['.#########.', '###########'],
  ['#..########..', '############.', '#..########..'],
];
/** The piece on the anvil, its bottom row resting at (cx, top). */
export function drawPiece(ctx: Ctx, cx: number, top: number, g: number, now: number, t: number, side: 1 | -1) {
  const { hit, cool, stage } = forgePhase(t);
  const rows = PIECES[stage];
  const w = rows[0].length;
  const x0 = Math.round(cx / g - w / 2);
  const y0 = Math.round(top / g) - rows.length;
  rows.forEach((row, r) =>
    [...row].forEach((ch, c) => {
      if (ch !== '#') return;
      // Hottest in the middle, shimmering; cools from the ends inwards.
      const far = Math.abs(c - (w - 1) / 2) / (w / 2);
      const heat = far + 0.22 * Math.sin(now / 170 + c * 1.7 + r * 2) - (hit ? 0.35 : 0);
      const shade = heat < 0.15 ? 0 : heat < 0.5 ? 1 : heat < 0.9 ? 2 : 3;
      ctx.fillStyle = (cool * 1.5 > 1 - far ? COLD : HOT)[shade];
      ctx.fillRect((x0 + (side > 0 ? c : w - 1 - c)) * g, (y0 + r) * g, g, g);
    }),
  );
}
/** A sledge held at (x, y), pointing sideways; the caller tilts it. */
export function drawSledge(ctx: Ctx, x: number, y: number, g: number, reach: number, side: 1 | -1) {
  ctx.fillStyle = '#d9b98a';
  ctx.fillRect(side > 0 ? x - 2 * g : x - reach, y - g, reach + 2 * g, 2 * g);
  const hx = x + side * reach;
  ctx.fillStyle = '#95a39d';
  ctx.fillRect(hx - 3 * g, y - 5 * g, 7 * g, 10 * g);
  ctx.fillStyle = '#c4cec8';
  ctx.fillRect(hx - 3 * g, y - 5 * g, 7 * g, 2 * g);
  ctx.fillRect(hx - 3 * g, y + 3 * g, 7 * g, 2 * g);
}
/** A chunky leather glove centred at (x, y), its cuff towards the body. */
export function drawGlove(ctx: Ctx, x: number, y: number, g: number, side: 1 | -1) {
  ctx.fillStyle = '#8a5a3c';
  ctx.fillRect(x - 2 * g, y - 2 * g, 4 * g, 4 * g);
  ctx.fillStyle = '#d8b48c';
  ctx.fillRect(side > 0 ? x - 3 * g : x + 2 * g, y - 2 * g, g, 4 * g);
}
/** Round-cornered goggles; same lens spots as the glasses, so the eyes sit inside. `drop` 0..1 slides them on. */
export function drawGoggles(ctx: Ctx, cx: number, top: number, g: number, left: number, right: number, drop: number, glow: boolean) {
  top -= Math.round((1 - ease(drop)) * 7) * g;
  ctx.fillStyle = '#4a3527';
  ctx.fillRect(left, top + 2 * g, right - left, 2 * g);
  ctx.fillStyle = glow ? '#ffc9a3' : '#b9d6c6';
  for (const x of [cx - 6 * g, cx + 2 * g]) ctx.fillRect(x, top + g, 5 * g, 3 * g);
  ctx.fillStyle = '#c9a96a';
  for (const x of [cx - 7 * g, cx + g]) {
    ctx.fillRect(x + g, top, 5 * g, g);
    ctx.fillRect(x + g, top + 4 * g, 5 * g, g);
    ctx.fillRect(x, top + g, g, 3 * g);
    ctx.fillRect(x + 6 * g, top + g, g, 3 * g);
  }
  ctx.fillRect(cx, top + 2 * g, g, g);
}

// ── Gears ───────────────────────────────────────────────────────────────
/** Two meshed gears, centred on (cx, cy): the small one turns faster, the other way. */
export function drawGears(ctx: Ctx, cx: number, cy: number, g: number, now: number, ink: string) {
  const turn = (Math.floor(now / 70) * 70) / 1500; // small ticks keep the blocks steady
  const along = -0.62; // the small gear sits up and to the right
  const R = 5.6, r = 3.9, big = 8, small = 5;
  const gap = R + r + 0.2;
  const ax = cx / g - 3.2, ay = cy / g + 1.8;
  const gear = (x: number, y: number, rad: number, teeth: number, angle: number, hole: number, colour: string) => {
    const gx = Math.round(x), gy = Math.round(y);
    ctx.fillStyle = colour;
    const n = Math.ceil(rad + 2);
    for (let j = -n; j <= n; j++)
      for (let i = -n; i <= n; i++) {
        const d = Math.hypot(i, j);
        const tooth = Math.cos((Math.atan2(j, i) - angle) * teeth) > 0.05;
        if (d >= hole && d <= rad + (tooth ? 1.25 : -0.75)) ctx.fillRect((gx + i) * g, (gy + j) * g, g, g);
      }
  };
  gear(ax, ay, R, big, turn, 2.1, ink);
  // Mesh: where the big one has a tooth on the line between them, the small one has a gap.
  const phase = (along - turn) * big;
  gear(ax + Math.cos(along) * gap, ay + Math.sin(along) * gap, r, small, along + Math.PI + (phase + Math.PI) / small, 1.3, '#8fd1a0');
}
