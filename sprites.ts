import type { Bot, Work } from './server';
import type { Drop, SoftBody } from './softbody';
export const SIZE=112.5;
const BODY_UNIT_PX=9.375; // Original 6.25-unit silhouette × 1.5, independent of block pitch.
export const PIXEL=7.94; // ~15% bigger blocks for ~25% fewer of them; eyes stay the same size.
/** Everything drawn is multiplied by view.k: 1 on desktop, smaller on phones. */
export const view = { k: 1 };
/** Screen-size scale: full size on desktop, about 60% on a phone or tablet. */
export function screenScale(): number {
  // A touch screen (iPad included) gets the small size: there the companion
  // sits much closer to the text it would otherwise cover.
  if (window.matchMedia('(pointer: coarse)').matches) return 0.6;
  const w = Math.min(window.innerWidth, window.innerHeight * 1.2);
  return w <= 640 ? 0.6 : w <= 1000 ? 0.8 : 1;
}
export function shapeDistance(shape:string,u:number,v:number,phase:number,fluid:number){
  u-=Math.sin(v*.7+phase)*fluid*.32;v-=Math.cos(u*.6-phase)*fluid*.23;
  switch(shape){
    case 'triangle':return Math.max((Math.abs(u)-.54*(v+4.4))/.88,v-3.7,-v-4.4);
    case 'cloud':return Math.min(Math.hypot(u+2.8,v-.7)-2.1,Math.hypot(u+.8,v+1.1)-2.6,Math.hypot(u-2,v+.1)-2.4,Math.hypot(u-.1,v-1.7)-2.3);
    case 'blob':return Math.hypot(u/.91,v/1.07)-3.8-fluid*.2*Math.sin(Math.atan2(v,u)*3+phase);
    case 'squircle':return Math.pow(Math.abs(u)**4+Math.abs(v)**4,.25)-3.7;
    case 'capsule':return Math.hypot(Math.max(0,Math.abs(u)-1.5),v)-2.6;
    case 'hexagon':return Math.max(Math.abs(u)*.866+Math.abs(v)*.5,Math.abs(v))-3.5;
    default:return Math.hypot(u,v)-3.8;
  }
}
export function sprite(bot:Bot):string{
  let marks='';for(let y=0;y<12;y++)for(let x=0;x<12;x++)if(shapeDistance(bot.avatar.shape,x-5.5,y-5.5,0,0)<=0)marks+=`<rect x="${x}" y="${y}" width="1" height="1" fill="${bot.avatar.color}"/>`;
  marks+='<path d="M4 6h1v1H4zm3 0h1v1H7z" fill="#101713"/>';
  return 'data:image/svg+xml,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12" shape-rendering="crispEdges">${marks}</svg>`);
}

// ── Soft-body rendering ─────────────────────────────────────────────────

/** Particle rest positions filling the bot's silhouette, in px from its center. */
export function restParticles(shape: string, spacing: number, k = 1): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  const BODY_UNIT = BODY_UNIT_PX * k;
  const reach = 6 * BODY_UNIT;
  for (let y = -reach; y <= reach; y += spacing)
    for (let x = -reach; x <= reach; x += spacing * 0.866) {
      // Hex-ish packing: offset alternate columns for an even fill.
      const col = Math.round((x + reach) / (spacing * 0.866));
      const yy = y + (col % 2 ? spacing / 2 : 0);
      if (shapeDistance(shape, x / BODY_UNIT, yy / BODY_UNIT, 0, 0) <= -0.35) out.push({ x, y: yy });
    }
  return out;
}

/**
 * Fill every grid cell whose metaball field (summed from the particles)
 * crosses the threshold. The grid is fixed to the screen, so the body is
 * always made of the same square blocks and its edge crawls cell by cell as
 * it moves and deforms, like liquid pixels.
 */
export function drawBody(ctx: CanvasRenderingContext2D, body: SoftBody, color: string, solids: { left: number; top: number; right: number; bottom: number }[] = []) {
  const cell = PIXEL * view.k;
  const R = body.spacing * 1.35;
  const R2 = R * R;
  const box = body.bbox(R);
  const scale = ctx.getTransform().a;
  const snap = (n: number) => Math.round(n * scale) / scale;
  const x0 = Math.floor(box.left / cell);
  const x1 = Math.ceil(box.right / cell);
  const y0 = Math.floor(box.top / cell);
  const y1 = Math.ceil(box.bottom / cell);
  const ps = body.particles;
  // Hysteresis: a cell turns on above ON and only turns off below OFF, so
  // edges don't flicker from tiny jiggles.
  const ON = 0.46;
  const OFF = 0.33;
  const was = body.cells;
  const now = new Set<number>();
  // Only links stretched past their rest length draw strands, so find them once
  // per frame instead of for every empty cell.
  const near = body.spacing * body.spacing;
  const strands: { ax: number; ay: number; sx: number; sy: number; len2: number }[] = [];
  for (const [i, j] of body.links) {
    const a = ps[i];
    const b = ps[j];
    const sx = b.x - a.x;
    const sy = b.y - a.y;
    const len2 = sx * sx + sy * sy;
    if (len2 >= near * 1.6 && len2 <= near * 36) strands.push({ ax: a.x, ay: a.y, sx, sy, len2 });
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let iy = y0; iy <= y1; iy++) {
    const cy = (iy + 0.5) * cell;
    for (let ix = x0; ix <= x1; ix++) {
      const cx = (ix + 0.5) * cell;
      let field = 0;
      for (const p of ps) {
        const dx = cx - p.x;
        const dy = cy - p.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= R2) continue;
        const f = 1 - d2 / R2;
        field += f * f;
        if (field >= ON) break;
      }
      // Strands between neighbours keep a stretched body continuous (until
      // it actually tears).
      if (field < ON) {
        for (const l of strands) {
          const t = Math.max(0, Math.min(1, ((cx - l.ax) * l.sx + (cy - l.ay) * l.sy) / l.len2));
          const dx = cx - (l.ax + l.sx * t);
          const dy = cy - (l.ay + l.sy * t);
          const d2 = dx * dx + dy * dy;
          if (d2 >= R2) continue;
          const f = 1 - d2 / R2;
          field = Math.max(field, f * f * 0.75);
          if (field >= ON) break;
        }
      }
      // Never draw into a solid surface (no stray block poking into the box).
      if (solids.some((r) => cx > r.left && cx < r.right && cy > r.top && cy < r.bottom)) continue;
      const key = iy * 100003 + ix;
      if (field >= ON || (field >= OFF && was.has(key))) {
        now.add(key);
        const a = snap(ix * cell);
        const b = snap(iy * cell);
        ctx.rect(a, b, snap((ix + 1) * cell) - a, snap((iy + 1) * cell) - b);
      }
    }
  }
  body.cells = now;
  ctx.fill();
}

/** Shed bits: full cells while fresh, then crumbling into smaller pieces. */
export function drawDrops(ctx: CanvasRenderingContext2D, drops: Drop[], color: string) {
  const cell = PIXEL * view.k;
  const scale = ctx.getTransform().a;
  const snap = (n: number) => Math.round(n * scale) / scale;
  ctx.fillStyle = color;
  for (const q of drops) {
    const life = q.age / q.life;
    const gx = Math.floor(q.x / cell) * cell;
    const gy = Math.floor(q.y / cell) * cell;
    ctx.globalAlpha = life < 0.6 ? 1 : 1 - (life - 0.6) / 0.4;
    if (life < 0.45) {
      // Splatted drops spread sideways into a short puddle.
      for (let i = 0; i < q.size; i++) ctx.fillRect(snap(gx + (i - Math.floor(q.size / 2)) * cell), snap(gy), snap(cell), snap(cell));
    } else {
      // Crumbling: quarter-cells that drift apart and vanish one by one.
      const bits = Math.max(1, Math.round((1 - life) * 4 * q.size));
      const half = cell / 2;
      for (let i = 0; i < bits; i++) {
        const ox = ((i * 37) % 3) - 1;
        const oy = (i * 53) % 2;
        ctx.fillRect(snap(gx + ox * half * (1 + life)), snap(gy + oy * half), snap(half), snap(half));
      }
    }
  }
  ctx.globalAlpha = 1;
}

// ── Faces ───────────────────────────────────────────────────────────────
// Eyes and mouths are tiny pixel patterns ('#' = a dark block), drawn at a
// fixed 3.125px unit so they stay the same size whatever the body does. Left
// eye patterns are mirrored for the right eye.

export type Mood = 'idle' | 'watching' | 'thinking' | 'talking' | 'working' | 'needs' | 'done' | 'failed' | 'sleeping' | 'held';
export type Expression = 'base' | 'dot' | 'wide' | 'narrow' | 'happy' | 'blink' | 'lookL' | 'lookR' | 'lookUp' | 'surprised' | 'focused' | 'up';

const EYES: Record<string, string[]> = {
  dot: ['##', '##'],
  wide: ['.##.', '####', '####', '.##.'],
  narrow: ['####'],
  happy: ['.##.', '#..#'],
  blink: ['###'],
  sleepy: ['###'],
  mischief: ['#..', '##.', '.##', '..#'],
  surprised: ['###', '#.#', '###'],
  focused: ['###', '###'],
  up: ['##', '##'],
  x: ['#.#', '.#.', '#.#'],
  worried: ['#..#', '.##.'],
  heart: ['#.#', '###', '.#.'],
  spiral: ['###', '#.#', '#..'],
};
const MOUTHS: Record<string, string[]> = {
  closed: ['####'],
  small: ['##', '##'],
  open: ['.##.', '####', '####', '.##.'],
  o: ['.#.', '#.#', '.#.'],
  smile: ['#..#', '.##.'],
  frown: ['.##.', '#..#'],
};

// The bot's own eyes, matching its avatar's expression in the Bots sidebar.
// Patterns are the left eye; the right eye mirrors it unless EYE_PAIRS gives
// it its own (lopsided looks like suspicious and confused).
const AVATAR_EYES: Record<string, string[]> = {
  curious: ['.#', '##', '##', '#.'],
  happy: ['.##.', '#..#'],
  focused: ['##.', '###', '###'],
  sleepy: ['####'],
  neutral: ['##', '##', '##', '##'],
  surprised: ['.##.', '####', '####', '.##.'],
  excited: ['.##.', '####', '####', '####', '.##.'],
  laughing: ['.###.', '#...#'],
  angry: ['#..', '##.', '###', '###'],
  sad: ['..#', '.##', '###', '###'],
  scared: ['.###.', '#####', '#####', '#####', '.###.'],
  suspicious: ['##', '##', '##', '##'],
  confused: ['.#', '##', '##', '#.'],
  proud: ['.##', '##.'],
  shy: ['##', '##'],
  unimpressed: ['#####'],
};
const EYE_PAIRS: Record<string, string[]> = {
  suspicious: ['#####', '#####'],
  confused: ['####', '.###'],
};
for (const [name, rows] of Object.entries(AVATAR_EYES)) EYES['av-' + name] = rows;
for (const [name, rows] of Object.entries(EYE_PAIRS)) EYES['av-' + name + '-r'] = rows;

/** The bot's resting eyes: its avatar's expression, else a look from its shape. */
export function baseEyes(bot: Bot): string {
  if (AVATAR_EYES[bot.avatar.expression]) return 'av-' + bot.avatar.expression;
  const shape = bot.avatar.shape;
  return shape === 'round' ? 'happy' : shape === 'cloud' ? 'dot' : shape === 'triangle' ? 'mischief' : 'sleepy';
}

export interface FaceState {
  mood: Mood;
  expr: Expression;
  gaze: { x: number; y: number } | null;
  talk: number; // 0..1 mouth openness
  now: number;
  work?: Work | null; // what the agent is doing, while mood is 'working'
  stress?: number; // 0..3: commands failing in a row
  relief?: boolean; // the failures just stopped
  context?: number | null; // share of the context window used, 0..1
  queued?: number; // messages waiting behind the running turn
  chewing?: boolean; // just ate a queued message
  waking?: boolean; // just woke up
  accessory?: AccessoryChoice; // per-bot preference; automatic is based on the bot name
  // Antics (see the Bot antics previews):
  humming?: boolean; // notes while a reply streams in
  bubble?: number | null; // bubblegum progress 0..1
  bulb?: boolean; // the idea moment
  hearts?: boolean; // you said thanks
  busy?: Busy | null; // a long command: one of the busywork antics
  busySince?: number; // when the current busywork started
  busySide?: 1 | -1; // which side of the bot has room for it
  dizzy?: boolean; // after a hard throw
  stretch?: number; // 0..1 waking stretch
  sleepy?: number; // 0..1 puddle nap
  wheee?: boolean; // airborne after a throw or drop
  grin?: boolean; // just landed from one
  overhead?: Overhead | null; // the one thing shown above the head (set by drawFace)
}

/** Busywork during a long command; a different one each time. */
export const BUSY = ['hammer', 'build', 'sprout', 'wrench', 'pace', 'scroll', 'type'] as const;
export type Busy = (typeof BUSY)[number];

/** Only one thing floats above the head at a time, most important first. */
type Overhead = 'ask' | 'scratch' | 'rain' | 'dizzy' | 'bulb' | 'busy' | 'work' | 'thought' | 'hearts' | 'check' | 'sleep' | 'notes';
function pickOverhead(face: FaceState): Overhead | null {
  if (face.mood === 'held') return null;
  if (face.mood === 'needs') return 'ask';
  if (face.mood === 'failed') return 'scratch';
  if ((face.stress ?? 0) >= 2) return 'rain';
  if (face.dizzy) return 'dizzy';
  if (face.hearts) return 'hearts'; // a thank-you usually lands just as a turn starts
  if (face.bulb) return 'bulb';
  if (face.busy) return 'busy';
  if (face.mood === 'working' && face.work) return 'work';
  if (face.mood === 'thinking') return 'thought';
  if (face.mood === 'done') return 'check';
  if (face.mood === 'sleeping') return 'sleep';
  if (face.humming) return 'notes';
  return null;
}

export function drawFace(ctx: CanvasRenderingContext2D, bot: Bot, body: SoftBody, face: FaceState) {
  const f = body.frame;
  const scale = ctx.getTransform().a;
  const snap = (n: number) => Math.round(n * scale) / scale;
  const k = view.k;
  const U = 3.125 * k;
  const ek = 0.45 + 0.55 * k; // eye spacing eases off a little less than the body
  const block = (x: number, y: number) => ctx.fillRect(snap(x), snap(y), snap(x + U) - snap(x), snap(y + U) - snap(y));
  const pattern = (rows: string[], cx: number, cy: number, mirror = false, u = U) => {
    const w = rows[0].length;
    const h = rows.length;
    const x0 = cx - (w * u) / 2;
    const y0 = cy - (h * u) / 2;
    rows.forEach((row, r) =>
      [...row].forEach((c, k) => {
        if (c !== '#') return;
        const x = x0 + (mirror ? w - 1 - k : k) * u;
        const y = y0 + r * u;
        ctx.fillRect(snap(x), snap(y), snap(x + u) - snap(x), snap(y + u) - snap(y));
      }),
    );
  };

  const held = body.held;
  const shape = bot.avatar.shape;
  const at = body.faceAt;
  const lift = held ? 0 : shape === 'triangle' ? 9 * k : 0;
  // Squash the face spacing a little with the body, but never rotate it.
  const wide = held ? 1 : Math.max(0.8, Math.min(1.3, Math.hypot(f.a, f.c)));

  // Which eyes: mood first, then the idle expression, then the bot's own.
  let eyes = baseEyes(bot);
  let dx = 0;
  let dy = 0;
  if (face.mood === 'held') eyes = 'surprised';
  else if (face.mood === 'thinking') {
    eyes = 'up';
    dx = 1.4 * U;
    dy = -1.6 * U;
  } else if (face.mood === 'working') {
    // Each kind of work gets its own look: scanning lines, darting about, or heads-down.
    const w = face.work;
    eyes = w === 'read' || w === 'search' ? 'dot' : 'focused';
    if (w === 'read') dx = Math.sin(face.now / 260) * 1.8 * U;
    else if (w === 'search') dx = (Math.floor(face.now / 330) % 3 - 1) * 1.8 * U;
    else if (w === 'web') dy = -0.8 * U;
    else dy = 1.2 * U;
    if ((face.stress ?? 0) >= 2) eyes = 'worried';
  } else if (face.mood === 'needs') eyes = 'wide';
  else if (face.mood === 'done') eyes = 'happy';
  else if (face.mood === 'failed') eyes = 'x';
  else if (face.mood === 'sleeping') eyes = 'blink';
  else if (face.mood === 'watching') eyes = 'focused';
  else if (face.mood === 'talking') eyes = face.talk > 0.6 ? 'happy' : baseEyes(bot);
  if (face.dizzy) eyes = 'spiral';
  else if (face.wheee || face.grin) eyes = 'happy';
  else if (face.hearts) eyes = 'heart';
  else if (face.bulb) eyes = 'wide';
  else if (face.busy) {
    // Eyes on the job: down at the block, along the tower, up in thought, line by line.
    const t = face.now - (face.busySince ?? 0);
    const kind = face.busy;
    eyes = kind === 'pace' ? 'up' : 'dot';
    const sd = kind === 'type' || kind === 'pace' ? 1 : face.busySide ?? 1;
    if (kind === 'hammer') { dx = sd * 1.4 * U; dy = 1.4 * U; }
    else if (kind === 'wrench') { dx = sd * 1.4 * U; dy = 0.8 * U; }
    else if (kind === 'build') { dx = sd * 1.6 * U; dy = (t % 5000) < 2500 ? 0.6 * U : -0.6 * U; }
    else if (kind === 'sprout') { dx = sd * 1.6 * U; dy = 1.2 * U; }
    else if (kind === 'scroll') { dx = sd * 1.6 * U + Math.sin(face.now / 240) * 0.5 * U; dy = -1 * U + ((t % 4200) / 4200) * 2.6 * U; }
    else if (kind === 'type') { dx = Math.sin(face.now / 210) * 1.2 * U; dy = 1.6 * U; }
    else if (kind === 'pace') {
      dy = -1.2 * U;
      if (t % 3400 > 2900) { eyes = 'happy'; dy = 0.8 * U; } // a little nod
    }
  } else if (face.bubble != null) eyes = face.bubble > 0.6 && face.bubble < 0.8 ? 'surprised' : 'blink';
  if (face.expr === 'blink' && !face.dizzy && !face.hearts) eyes = 'blink';
  else if (face.mood === 'idle' && face.expr !== 'base' && face.bubble == null && !face.dizzy && !face.hearts) {
    if (face.expr === 'lookL') {
      eyes = 'dot';
      dx = -1.6 * U;
    } else if (face.expr === 'lookR') {
      eyes = 'dot';
      dx = 1.6 * U;
    } else if (face.expr === 'lookUp') {
      eyes = 'dot';
      dy = -1.4 * U;
    } else eyes = face.expr;
  }
  // Gaze: eyes drift toward what it's looking at (the caret, your cursor).
  if (face.gaze && (face.mood === 'watching' || (face.mood === 'idle' && face.expr === 'base') || face.mood === 'talking')) {
    const gx = face.gaze.x - at.x;
    const gy = face.gaze.y - at.y;
    const l = Math.hypot(gx, gy) || 1;
    const reach = face.mood === 'watching' ? 1.4 : 0.8;
    dx += (gx / l) * reach * U;
    dy += (gy / l) * reach * U;
  }

  ctx.fillStyle = '#101713';
  const rows = EYES[eyes] ?? EYES.dot;
  const own = EYES[eyes + '-r'];
  // Patterns are drawn as the left eye; the right one is its mirror image.
  const mirrorRight = !own;
  pattern(rows, at.x - 12 * ek * wide + dx, at.y + lift - 2 * k + dy);
  pattern(own ?? rows, at.x + 12 * ek * wide + dx, at.y + lift - 2 * k + dy, mirrorRight);

  // Mouth: talking flaps through three shapes; happy idle smiles.
  let mouth: string | null = null;
  const yawning = face.mood === 'idle' && (face.context ?? 0) >= 0.85 && face.now % 9000 < 1500;
  if (face.mood === 'talking') mouth = face.talk > 0.66 ? 'open' : face.talk > 0.3 ? 'small' : 'closed';
  else if (face.mood === 'needs') mouth = 'o';
  else if (face.mood === 'done' || face.relief) mouth = 'smile';
  else if (face.mood === 'failed' || (face.mood === 'working' && (face.stress ?? 0) >= 2)) mouth = 'frown';
  else if (face.chewing) mouth = Math.floor(face.now / 110) % 2 ? 'open' : 'small';
  else if (yawning) mouth = 'o';
  else if (face.mood === 'idle' && face.expr === 'happy') mouth = 'smile';
  if (face.hearts && !mouth) mouth = 'smile';
  if (face.dizzy && !mouth) mouth = 'o';
  if (face.wheee) mouth = 'open';
  else if (face.grin && !mouth) mouth = 'smile';
  if (mouth) pattern(MOUTHS[mouth], at.x + dx * 0.4, at.y + lift + 11 * k + dy * 0.3);

  face = { ...face, overhead: pickOverhead(face) };
  const over = face.overhead;
  drawExtras(ctx, bot, body, face, U, k, at.x, at.y + lift - 2 * k, 12 * ek * wide);
  const prop: Prop | null = over === 'work' ? face.work ?? null : over === 'ask' ? 'ask' : over === 'check' ? 'check' : over === 'sleep' ? 'sleep' : null;
  if (prop) drawWork(ctx, prop, at.x + 52 * k, body.bbox().top - 44 * k + Math.sin(face.now / 650) * 3 * k, U * 2, face.now);

  // Thinking: a trail of blocks rising to three dots that fill in, floating free.
  if (over === 'thought') {
    const top = body.bbox().top;
    const bob = Math.sin(face.now / 650) * 3 * k;
    const C = U * 1.5;
    const ink = themeInk();
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.6;
    pattern(['#'], at.x + 12 * k, top - 6 * k + bob * 0.3, false, U);
    pattern(['##', '##'], at.x + 20 * k, top - 15 * k + bob * 0.6, false, U);
    const bx = at.x + 44 * k;
    const by = top - 34 * k + bob;
    const step = Math.floor(face.now / 420) % 4;
    for (let i = 0; i < 3; i++) {
      ctx.globalAlpha = i < step ? 0.95 : 0.25;
      pattern(['##', '##'], bx - 3 * C + i * 3 * C, by, false, C * 0.75);
    }
    ctx.globalAlpha = 1;
  }
}

// ── Work props ──────────────────────────────────────────────────────────
// A little animated prop floats beside the bot while it works: a terminal
// for commands, a page for reading, a magnifier for searching, a globe for
// the web, a page with a pencil for edits and a cog for other tools.
const PAPER = 'rgba(236, 242, 237, 0.94)';
const INK = '#101713';

type Prop = Work | 'ask' | 'check' | 'sleep';

// The theme's text colour, read every couple of seconds (a style read per frame would cost layout).
let inkAt = 0;
let ink = PAPER;
function themeInk(): string {
  const now = performance.now();
  if (now - inkAt > 2000) {
    inkAt = now;
    const v = getComputedStyle(document.documentElement).getPropertyValue('--foreground').trim();
    ink = v ? (/^[\d.]+\s/.test(v) ? `hsl(${v})` : v) : PAPER;
  }
  return ink;
}

function drawWork(ctx: CanvasRenderingContext2D, work: Prop, cx: number, cy: number, C: number, now: number) {
  const scale = ctx.getTransform().a;
  const snap = (n: number) => Math.round(n * scale) / scale;
  // A grid prop is W×H cells centered on (cx, cy); cells are [col, row] pairs.
  const cell = (ox: number, oy: number, c: number, r: number, w = 1) =>
    ctx.fillRect(snap(ox + c * C), snap(oy + r * C), snap(ox + (c + w) * C) - snap(ox + c * C), snap(oy + (r + 1) * C) - snap(oy + r * C));
  const shape = (rows: string[], ox: number, oy: number) =>
    rows.forEach((row, r) => [...row].forEach((ch, c) => ch === '#' && cell(ox, oy, c, r)));
  // Props float free: no panel or card behind them, drawn in the theme's text colour.
  const origin = (w: number, h: number) => ({ ox: cx - (w * C) / 2, oy: cy - (h * C) / 2 });
  const tick = (ms: number) => Math.floor(now / ms);
  const ink = themeInk();

  if (work === 'run') {
    // A floating prompt with output lines filling in.
    const { ox, oy } = origin(10, 7);
    ctx.fillStyle = ink;
    shape(['#.', '.#', '#.'], ox + C, oy + C); // the prompt
    const a = 1 + (tick(170) % 5);
    const b = 1 + ((tick(170) + 2) % 4);
    ctx.globalAlpha = 0.75;
    cell(ox, oy, 4, 1, a);
    cell(ox, oy, 4, 3, b);
    ctx.globalAlpha = 1;
    if (tick(380) % 2) cell(ox, oy, 1, 5, 2); // blinking cursor
  } else if (work === 'read') {
    const { ox, oy } = origin(8, 9);
    const lines = [6, 5, 6, 4];
    const at = tick(360) % lines.length;
    ctx.fillStyle = ink;
    lines.forEach((len, i) => {
      ctx.globalAlpha = i === at ? 1 : 0.3; // the line being read lights up
      cell(ox, oy, 1, 1 + i * 2, len);
    });
    ctx.globalAlpha = 1;
  } else if (work === 'search') {
    const { ox, oy } = origin(11, 9);
    // The magnifier sweeps a small circle.
    const sx = (2 + Math.cos(now / 420) * 1.8) * C;
    const sy = (0.8 + Math.sin(now / 420) * 1.1) * C;
    ctx.fillStyle = ink;
    shape(['.###...', '#...#..', '#...#..', '#...#..', '.###...', '....#..', '.....#.'], ox + sx, oy + sy);
  } else if (work === 'web') {
    const { ox, oy } = origin(7, 7);
    ctx.fillStyle = '#9cc8e8';
    shape(['..###..', '.#####.', '#######', '#######', '#######', '.#####.', '..###..'], ox, oy);
    ctx.fillStyle = INK;
    const m = 1 + (tick(240) % 5); // a meridian rolls across the globe
    for (let r = 1; r <= 5; r++) if (m > 1 && m < 5 ? true : r > 1 && r < 5) cell(ox, oy, m, r);
    ctx.globalAlpha = 0.5;
    cell(ox, oy, 0, 3, 7); // the equator
    ctx.globalAlpha = 1;
  } else if (work === 'edit') {
    const { ox, oy } = origin(9, 7);
    ctx.fillStyle = ink;
    const t = tick(150) % 21; // three lines get written in turn
    const row = Math.floor(t / 7);
    for (let r = 0; r <= row; r++) cell(ox, oy, 1, 1 + r * 2, r < row ? 6 : Math.min(6, (t % 7) + 1));
    const end = Math.min(6, (t % 7) + 1);
    ctx.fillStyle = '#f7e69a';
    shape(['.#', '#.'], ox + (1 + end) * C, oy + (1 + row * 2 - 1) * C); // the pencil tip
  } else if (work === 'ask') {
    // Needs you: a flashing question mark.
    const { ox, oy } = origin(5, 7);
    ctx.fillStyle = tick(260) % 2 ? ink : '#ffd166';
    shape(['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'], ox, oy);
  } else if (work === 'check') {
    const { ox, oy } = origin(7, 5);
    ctx.fillStyle = '#5fcf8f';
    shape(['......#', '.....##', '#...##.', '##.##..', '.###...'], ox, oy);
  } else if (work === 'sleep') {
    // No panel: z's drift up off the head and fade, in the theme's text colour.
    ctx.fillStyle = themeInk();
    const Z_SMALL = ['###', '..#', '.#.', '#..', '###'];
    const Z_BIG = ['####', '...#', '..#.', '.#..', '####'];
    // Smaller cells than the other props, and a long enough climb that the three never overlap.
    const z = C * 0.5;
    const draw = (rows: string[], ox: number, oy: number) =>
      rows.forEach((row, r) => [...row].forEach((ch, c) => ch === '#' && ctx.fillRect(snap(ox + c * z), snap(oy + r * z), snap(ox + (c + 1) * z) - snap(ox + c * z), snap(oy + (r + 1) * z) - snap(oy + r * z))));
    for (let n = 0; n < 3; n++) {
      const t = (now / 3000 + n / 3) % 1;
      ctx.globalAlpha = Math.min(1, Math.sin(Math.PI * t) * 1.4) * 0.85;
      draw(t > 0.45 ? Z_BIG : Z_SMALL, cx - 6.5 * C + t * 3 * C + Math.sin(t * 7) * 0.4 * C, cy + 4 * C - t * 10 * C);
    }
    ctx.globalAlpha = 1;
  } else {
    const { ox, oy } = origin(7, 7);
    ctx.fillStyle = ink;
    shape(
      tick(300) % 2
        ? ['..#.#..', '.#####.', '##...##', '.#...#.', '##...##', '.#####.', '..#.#..']
        : ['#.....#', '.#####.', '.#...#.', '.#...#.', '.#...#.', '.#####.', '#.....#'],
      ox,
      oy,
    );
  }
}

// ── Reactions, accessories and little friends ───────────────────────────
function kit(ctx: CanvasRenderingContext2D) {
  const scale = ctx.getTransform().a;
  const snap = (n: number) => Math.round(n * scale) / scale;
  const rect = (x: number, y: number, w: number, h: number) => ctx.fillRect(snap(x), snap(y), snap(x + w) - snap(x), snap(y + h) - snap(y));
  const rows = (r: string[], ox: number, oy: number, u: number) =>
    r.forEach((row, ry) => [...row].forEach((ch, cx) => ch === '#' && rect(ox + cx * u, oy + ry * u, u, u)));
  return { rect, rows };
}

export type Accessory = 'hardhat' | 'tie' | 'bell' | 'beret' | 'headphones' | 'earbuds' | 'glasses' | 'antenna' | 'sprout' | 'bow' | 'play';
export type AccessoryChoice = 'auto' | 'none' | Accessory;

/** A signature accessory based on the bot's name, unless explicitly customized. */
export function accessoryFor(bot: Bot, choice: AccessoryChoice = 'auto'): Accessory | null {
  if (choice === 'none') return null;
  if (choice !== 'auto') return choice;
  const n = bot.name.toLowerCase();
  if (/architect|engineer|build/.test(n)) return 'hardhat';
  if (/coach|business/.test(n)) return 'tie';
  if (/remind|alarm|clock/.test(n)) return 'bell';
  if (/design|art|creative/.test(n)) return 'beret';
  if (/studio|music|audio|video/.test(n)) return 'headphones';
  if (/manager|admin|ops/.test(n)) return 'glasses';
  if (/clip|tube|stream/.test(n)) return 'play';
  return null;
}

function drawExtras(ctx: CanvasRenderingContext2D, bot: Bot, body: SoftBody, face: FaceState, U: number, k: number, ax: number, eyeY: number, eyeX: number) {
  const { rect, rows } = kit(ctx);
  const b = body.bbox();
  const now = face.now;
  const stress = face.stress ?? 0;

  const ink = themeInk();
  const color = bot.avatar.color;
  const cycle = (period: number, i = 0, n = 1) => ((now / period + i / n) % 1);
  const hump = (f: number) => Math.sin(Math.PI * f);

  // Humming: notes rise off the right of the head while a reply streams in.
  if (face.overhead === 'notes') {
    for (let i = 0; i < 3; i++) {
      const f = cycle(1500, i, 3);
      ctx.globalAlpha = hump(f) * 0.85;
      ctx.fillStyle = ink;
      rows(['.##', '.#.', '.#.', '##.'], ax + (28 + f * 26 + i * 3) * k, b.top - 4 * k - f * 40 * k, U * 0.8);
    }
    ctx.globalAlpha = 1;
  }

  // Bubblegum: a pink bubble grows from the mouth and pops.
  if (face.bubble != null) {
    const p = face.bubble;
    const mx = ax + 5 * k;
    const my = eyeY + 13 * k;
    ctx.fillStyle = '#f3a6bf';
    if (p < 0.6) {
      const r = (3 + 15 * (p / 0.6)) * k;
      const c = U * 0.8;
      for (let yy = -r; yy <= r; yy += c) for (let xx = -r; xx <= r; xx += c) if (xx * xx + yy * yy <= r * r) rect(mx + r * 0.7 + xx, my + yy, c, c);
    } else if (p < 0.72) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const d = (14 + (p - 0.6) * 120) * k;
        rect(mx + 12 * k + Math.cos(a) * d, my + Math.sin(a) * d, U * 0.8, U * 0.8);
      }
    }
  }

  // Lightbulb: flickers on overhead when it has the answer.
  if (face.overhead === 'bulb') {
    const on = Math.floor(now / 90) % 7 !== 2;
    const bx = ax - 2.5 * U * 1.3;
    const by = b.top - 46 * k;
    ctx.fillStyle = on ? '#f7e69a' : 'rgba(236, 242, 237, 0.45)';
    rows(['.###.', '#####', '#####', '.###.'], bx, by, U * 1.3);
    ctx.fillStyle = ink;
    rows(['.###.', '.###.'], bx, by + U * 1.3 * 4, U * 1.3);
  }

  // Heart eyes come with a few hearts floating up.
  if (face.overhead === 'hearts') {
    for (let i = 0; i < 4; i++) {
      const f = cycle(1800, i, 4);
      ctx.globalAlpha = hump(f);
      ctx.fillStyle = '#f08aa8';
      rows(['##.##', '#####', '.###.', '..#..'], ax + (-40 + i * 22 + Math.sin(f * 8 + i) * 4) * k, b.top - 10 * k - f * 56 * k, U * 1.1);
    }
    ctx.globalAlpha = 1;
  }

  // Busywork during a long command.
  if (face.overhead === 'busy' && face.busy) drawBusy(ctx, face.busy, b, color, ink, U, k, ax, eyeY, now, now - (face.busySince ?? now), face.busySide ?? 1);

  // Dizzy: stars circle the head.
  if (face.overhead === 'dizzy') {
    for (let i = 0; i < 3; i++) {
      const a = now / 260 + i * 2.1;
      ctx.fillStyle = '#f7e69a';
      rows(['.#.', '###', '.#.'], ax + Math.cos(a) * 30 * k - U, b.top - 2 * k + Math.sin(a) * 7 * k - U, U * 0.8);
    }
  }

  // Waking stretch: arms reach up.
  const st = face.stretch ?? 0;
  if (st > 0.05) {
    ctx.fillStyle = color;
    const lift = st * (b.bottom - b.top) * 0.55;
    rect(b.left - U * 1.6, b.top + (b.bottom - b.top) * 0.45 - lift, U * 2, U * 2.4);
    rect(b.right - U * 0.4, b.top + (b.bottom - b.top) * 0.45 - lift, U * 2, U * 2.4);
  }

  // Head scratch and a question mark when a turn fails.
  if (face.overhead === 'scratch') {
    ctx.fillStyle = color;
    rect(b.right - U * 3 + (Math.floor(now / 70) % 2) * U, b.top - U * 1.6, U * 2, U * 2);
    ctx.fillStyle = ink;
    rows(['.###.', '#...#', '...#.', '..#..', '.....', '..#..'], ax - 2.5 * U, b.top - 42 * k + Math.sin(now / 300) * 2 * k, U);
  }

  // A rain cloud after a few failures in a row.
  if (face.overhead === 'rain') {
    const cy = b.top - 52 * k + Math.sin(now / 500) * 2 * k;
    ctx.fillStyle = '#8b979d';
    rows(['..###.###..', '.#########.', '###########', '.#########.'], ax - 5.5 * U * 1.8, cy, U * 1.8);
    ctx.fillStyle = '#9cc8e8';
    for (let i = 0; i < 6; i++) {
      const f = cycle(420, i * 0.37 * 6, 6);
      rect(ax + (-26 + i * 10) * k, cy + U * 7.4 + f * 30 * k, U * 0.7, U * 1.8);
    }
  }

  // Sweat drops while commands keep failing, or as the context window fills up.
  const crowded = (face.context ?? 0) >= 0.8 && (face.mood === 'idle' || face.mood === 'thinking' || face.mood === 'working' || face.mood === 'talking');
  if (stress >= 1 || face.mood === 'failed' || crowded) {
    const n = Math.max(1, Math.min(3, stress));
    // A full context alone gets one drop now and then, not a constant stream.
    const resting = crowded && stress < 1 && face.mood !== 'failed' && cycle(2200) > 0.55;
    for (let i = 0; i < (resting ? 0 : n); i++) {
      const fall = ((now / 150 + i * 4) % 10) * U * 0.55;
      ctx.fillStyle = '#7cc7ff';
      rows(['.#.', '###', '###'], ax + (24 + i * 9) * k, b.top + 6 * k + fall, U * 0.8);
    }
  }

  // Sparkles around a bot that just finished.
  if (face.mood === 'done') {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + now / 900;
      const r = (50 + Math.sin(now / 300 + i) * 6) * k;
      const x = ax + Math.cos(a) * r;
      const y = eyeY + Math.sin(a) * r * 0.8;
      const big = (Math.floor(now / 160) + i) % 3 !== 0;
      ctx.fillStyle = INK;
      ctx.globalAlpha = 0.45;
      rows(big ? ['.#.', '###', '.#.'] : ['#'], x - U * 0.4, y - U * 0.4, U * 0.9);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffcf33';
      rows(big ? ['.#.', '###', '.#.'] : ['#'], x - U * 1.35, y - U * 1.35, U * 0.9);
    }
  }

  // Context meter: a little stack of blocks that fills, amber then red.
  const used = face.context ?? 0;
  if (used >= 0.5 && !body.held) {
    const lit = Math.min(5, Math.ceil(used * 5));
    const hot = used >= 0.9 ? '#e8483f' : used >= 0.7 ? '#f2a63a' : '#7ccf9a';
    const x = b.left - 16 * k;
    for (let i = 0; i < 5; i++) {
      const y = b.bottom - (i + 1) * U * 1.7;
      ctx.fillStyle = INK;
      rect(x - 2, y - 2, U * 2 + 4, U * 1.4 + 4);
      ctx.fillStyle = i < lit ? hot : 'rgba(236, 242, 237, 0.3)';
      rect(x, y, U * 2, U * 1.4);
    }
  }

  // Queued messages wait beside the bot as little blocks; it nibbles them away.
  const queued = Math.min(6, face.queued ?? 0);
  for (let i = 0; i < queued; i++) {
    const bob = Math.abs(Math.sin(now / 260 + i * 0.9)) * U * 0.9;
    const x = b.right + 10 * k + i * (U * 2.8);
    const y = b.bottom - U * 2.4 - bob;
    ctx.fillStyle = INK;
    rect(x, y, U * 2.4, U * 2.4);
    ctx.fillStyle = PAPER;
    rect(x + U * 0.5, y + U * 0.5, U * 1.4, U * 1.4);
  }

  // Signature accessory.
  if (body.held) return;
  const kind = accessoryFor(bot, face.accessory);
  if (kind) drawAccessory(ctx, kind, b, ax, eyeY, eyeX, U, k, now);
}

/**
 * Draw one accessory around a body whose bounding box is `b`, with its face
 * centred at `ax` and eyes at `eyeY`, `eyeX` either side. Also used to give
 * the Mobile plugin's bots bar the same accessories (see app.tsx).
 */
export function drawAccessory(ctx: CanvasRenderingContext2D, kind: Accessory, b: { left: number; top: number; right: number; bottom: number }, ax: number, eyeY: number, eyeX: number, U: number, k: number, now: number) {
  const { rect, rows } = kit(ctx);
  const A = U * 1.6;
  const top = b.top;
  switch (kind) {
    case 'hardhat':
      ctx.fillStyle = '#f2c230';
      rows(['..###..', '.#####.', '#######'], ax - 3.5 * A, top - 2.4 * A, A);
      break;
    case 'beret':
      ctx.fillStyle = '#6b4ca8';
      rows(['...##..', '.#####.', '#######', '.#####.'], ax - 3 * A, top - 3 * A, A);
      break;
    case 'bell': {
      const ring = Math.sin(now / 110) * (Math.floor(now / 3000) % 2 ? A * 0.5 : 0);
      ctx.fillStyle = '#e0b23a';
      rows(['..#..', '.###.', '.###.', '#####', '..#..'], ax - 2.5 * A + ring, top - 4.4 * A, A);
      break;
    }
    case 'tie':
      ctx.fillStyle = '#b83232';
      rows(['###', '.#.', '###', '###', '.#.'], ax - 1.5 * A, eyeY + 12 * k, A);
      break;
    case 'headphones': {
      // The padded cups sit at the upper sides, with a stepped band arching over the crown.
      ctx.fillStyle = '#3a3f3d';
      const cupTop = b.top + 0.8 * A;
      for (const [x, dir] of [[b.left, -1], [b.right, 1]] as const) {
        rect(x - (dir < 0 ? 0.9 : 0.7) * A, cupTop, 1.6 * A, 2.8 * A);
      }
      const bandTop = b.top - 0.3 * A;
      rect(b.left + 1.2 * A, bandTop, b.right - b.left - 2.4 * A, 0.75 * A);
      rect(b.left + 0.65 * A, bandTop + 0.65 * A, 0.8 * A, 0.85 * A);
      rect(b.right - 1.45 * A, bandTop + 0.65 * A, 0.8 * A, 0.85 * A);
      rect(b.left + 0.2 * A, bandTop + 1.3 * A, 0.8 * A, 0.9 * A);
      rect(b.right - 1 * A, bandTop + 1.3 * A, 0.8 * A, 0.9 * A);
      break;
    }
    case 'earbuds': {
      // Classic white wired earbuds, outlined so they stay visible on pale bots.
      const u = U * 0.8;
      const earY = eyeY - 2.2 * u;
      const leftX = b.left + 0.1 * A;
      const rightX = b.right - 0.1 * A;
      ctx.fillStyle = '#303633';
      for (const x of [leftX, rightX]) rows(['.####.', '######', '######', '.####.', '..##..'], x - 3 * u, earY - 2.2 * u, u);
      ctx.fillStyle = '#f4f4ef';
      for (const x of [leftX, rightX]) rows(['..##..', '.####.', '#####.', '.###..', '..#...'], x - 2.5 * u, earY - 1.7 * u, u);

      const wire = U * 0.8;
      const joinY = Math.min(eyeY + 6 * A, b.bottom + 0.3 * A);
      const ends = [
        { x: b.left + 0.45 * A },
        { x: b.right - 0.45 * A },
      ];
      // Two stepped branches leave the earbuds, meet under the face, and trail down.
      const drawCords = (width: number) => {
        const branchY = joinY - 1.2 * A;
        for (const end of ends) {
          const startY = earY + 2.8 * u;
          rect(end.x - width / 2, startY, width, branchY - startY + width);
          const steps = Math.max(2, Math.ceil(Math.abs(ax - end.x) / width));
          for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const x = end.x + (ax - end.x) * t;
            const y = branchY + (joinY - branchY) * t;
            rect(x - width / 2, y - width / 2, width, width);
          }
        }
        rect(ax - width / 2, joinY, width, 1.4 * A);
      };
      ctx.fillStyle = '#303633';
      drawCords(wire * 1.25);
      ctx.fillStyle = '#f4f4ef';
      drawCords(wire * 0.85);
      break;
    }
    case 'glasses': {
      const u = U * 1.05;
      ctx.fillStyle = INK;
      for (const sx of [-1, 1]) rows(['#######', '#.....#', '#.....#', '#######'], ax + sx * eyeX - 3.5 * u, eyeY - 2 * u, u);
      rect(ax - eyeX + 3.5 * u, eyeY - 1.2 * u, 2 * eyeX - 7 * u, u * 0.8);
      break;
    }
    case 'antenna':
      ctx.fillStyle = INK;
      rect(ax - A * 0.4, top - 2.8 * A, A * 0.8, 2.8 * A);
      ctx.fillStyle = Math.floor(now / 600) % 2 ? '#ffd166' : '#e8483f';
      rect(ax - A, top - 4.2 * A, 2 * A, 1.6 * A);
      break;
    case 'sprout':
      ctx.fillStyle = '#3fae5a';
      rows(['##.##', '.###.', '..#..', '..#..'], ax - 2.5 * A, top - 3.6 * A, A);
      break;
    case 'bow':
      ctx.fillStyle = '#ff7aa8';
      rows(['##.##', '#####', '##.##'], ax + 6 * k, top - 1.6 * A, A);
      break;
    case 'play': {
      // Shades with a glint, and a white play button on the body.
      const u = U * 1.05;
      ctx.fillStyle = INK;
      for (const sx of [-1, 1]) rows(['#######', '#######', '.#####.', '..###..'], ax + sx * eyeX - 3.5 * u, eyeY - 2 * u, u);
      rect(ax - eyeX + 3.5 * u, eyeY - 1.6 * u, 2 * eyeX - 7 * u, u * 0.8);
      ctx.fillStyle = '#ffffff';
      for (const sx of [-1, 1]) rect(ax + sx * eyeX - 2.5 * u, eyeY - 1.4 * u, u * 0.8, u * 0.8);
      // Play triangle under the shades, like the logo; it pulses gently.
      const room = b.bottom - (eyeY + 2.2 * u);
      const p = Math.max(U * 0.35, Math.min(U * 0.9, room / 7.6));
      const pulse = Math.floor(now / 700) % 2 ? 0 : p * 0.3;
      rows(['#...', '##..', '###.', '####', '###.', '##..', '#...'], ax - 1.7 * p + pulse, eyeY + 2.2 * u + (room - 7 * p) / 2, p);
      break;
    }
  }
}

/** A small copy of a bot, for visitors and helpers standing beside the companion. */
export function drawMini(ctx: CanvasRenderingContext2D, x: number, baseY: number, shape: string, color: string, k: number, now: number, phase: number, working = false) {
  const { rect } = kit(ctx);
  const s = 3.3 * k;
  const hop = working ? Math.abs(Math.sin(now / 170 + phase)) * 4 * k : Math.max(0, Math.sin(now / 900 + phase)) ** 6 * 3 * k;
  const x0 = x - 6 * s;
  const y0 = baseY - 11 * s - hop;
  ctx.fillStyle = color;
  for (let y = 0; y < 12; y++) for (let c = 0; c < 12; c++) if (shapeDistance(shape, c - 5.5, y - 5.5, 0, 0) <= 0) rect(x0 + c * s, y0 + y * s, s, s);
  ctx.fillStyle = '#101713';
  rect(x0 + 4 * s, y0 + 5.5 * s, s, s);
  rect(x0 + 7 * s, y0 + 5.5 * s, s, s);
}

// ── Busywork ────────────────────────────────────────────────────────────
// Little jobs the bot does beside itself while a long command runs.
const PASTEL = ['#9fd3b4', '#f3b8c8', '#b7c8f0'];
function shade(hex: string, f: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 'rgba(16, 23, 19, 0.35)';
  const n = parseInt(m[1], 16);
  const c = (v: number) => Math.round(v * f);
  return `rgb(${c(n >> 16)}, ${c((n >> 8) & 255)}, ${c(n & 255)})`;
}

function drawBusy(ctx: CanvasRenderingContext2D, kind: Busy, box: { left: number; top: number; right: number; bottom: number }, color: string, ink: string, U0: number, k0: number, ax: number, eyeY: number, now: number, t: number, side: 1 | -1) {
  // Drawn for the right-hand side; mirrored when the room is on the left.
  const base = kit(ctx);
  const flip = kind !== 'type' && kind !== 'pace' && side < 0;
  const rect = (x: number, y: number, w: number, h: number) => base.rect(flip ? 2 * ax - x - w : x, y, w, h);
  const rows = (r: string[], ox: number, oy: number, u: number) =>
    r.forEach((row, ry) => [...row].forEach((ch, cx) => ch === '#' && rect(ox + cx * u, oy + ry * u, u, u)));
  const b = flip ? { ...box, right: 2 * ax - box.left } : box;
  const U = U0 * 1.4; // props read better a little larger than the face pixels
  const k = k0 * 1.4;
  const hand = shade(color, 0.72);
  const ease = (x: number) => x * x * (3 - 2 * x);
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const line = (x1: number, y1: number, x2: number, y2: number, u: number) => {
    const n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / (u * 0.8)));
    for (let i = 0; i <= n; i++) rect(x1 + ((x2 - x1) * i) / n - u / 2, y1 + ((y2 - y1) * i) / n - u / 2, u, u);
  };
  const H = b.bottom - b.top;
  const handAt = (y: number) => ({ x: b.right - U * 0.6, y: b.top + y * H });

  if (kind === 'hammer') {
    // Taps a block; a few sparks jump on each hit.
    const bx = b.right + 10 * k;
    const by = b.bottom - 3 * U;
    ctx.fillStyle = '#c4cec8';
    rect(bx, by, 6 * U, 3 * U);
    ctx.fillStyle = 'rgba(16, 23, 19, 0.18)';
    rect(bx, by + 2 * U, 6 * U, U);
    const f = (now % 700) / 700;
    const lift = (f < 0.72 ? ease(f / 0.72) : 1 - (f - 0.72) / 0.28) * 18 * k;
    const hx = bx + 2 * U;
    const hy = by - 2 * U - lift;
    const h = handAt(0.55);
    ctx.fillStyle = ink;
    line(h.x + U, h.y, hx + U, hy + U, U * 0.8);
    ctx.fillStyle = '#8e9a94';
    rect(hx - U, hy - U * 0.5, 4 * U, 2.4 * U);
    if (f > 0.9 || f < 0.18) {
      const s = f > 0.9 ? 0 : f / 0.18;
      ctx.fillStyle = '#f7e69a';
      ctx.globalAlpha = 1 - s;
      for (let i = 0; i < 4; i++) {
        const a = -Math.PI * (0.15 + 0.23 * i);
        rect(hx + U + Math.cos(a) * (6 + s * 12) * k, by - U + Math.sin(a) * (6 + s * 12) * k, U * 0.8, U * 0.8);
      }
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = hand;
    rect(h.x, h.y - U, 2 * U, 2 * U);
    return;
  }

  if (kind === 'build') {
    // Stacks three blocks, a proud wobble, knocks them over, starts again.
    const p = (t % 5000) / 5000;
    const C = 3 * U;
    const bx = b.right + 12 * k;
    const floor = b.bottom;
    const wob = p > 0.5 && p < 0.68 ? Math.sin(p * 90) * 2.4 * k : 0;
    for (let i = 0; i < 3; i++) {
      const placeAt = 0.06 + i * 0.14;
      if (p < placeAt) continue;
      let x = bx + wob * i;
      let y = floor - (i + 1) * C - (1 - ease(clamp((p - placeAt) / 0.07))) * 14 * k;
      let alpha = 1;
      if (p > 0.7) {
        const q = clamp((p - 0.7) / 0.16);
        x += q * (10 + i * 12) * k;
        y = Math.min(floor - C, y + q * q * (i + 1) * C + i * q * 4 * k);
        alpha = 1 - clamp((p - 0.86) / 0.1);
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = PASTEL[i];
      rect(x, y, C, C);
      ctx.globalAlpha = 1;
    }
    // The hand reaches out to place each block, then to give it a push.
    const reaching = [0.06, 0.2, 0.34].some((a) => p > a - 0.05 && p < a + 0.03) || (p > 0.66 && p < 0.72);
    const h = handAt(0.5);
    ctx.fillStyle = hand;
    rect(h.x + (reaching ? 4 * k : 0), h.y - U, 2 * U, 2 * U);
    return;
  }

  if (kind === 'sprout') {
    // Waters a seedling that grows a leaf every few seconds, then blooms.
    const px = b.right + 14 * k;
    const leaves = Math.min(4, Math.floor(t / 3000));
    ctx.fillStyle = '#7fa58d';
    rows(['#####', '.###.'], px - 2.5 * U, b.bottom - 2 * U, U);
    const stem = 1 + leaves * 1.5;
    ctx.fillStyle = '#5fa36f';
    rect(px - U / 2, b.bottom - 2 * U - stem * U, U, stem * U);
    ctx.fillStyle = '#8fd19a';
    for (let i = 0; i < leaves; i++) {
      const ly = b.bottom - 2 * U - (1.6 + i * 1.5) * U;
      rect(px + (i % 2 ? -2.5 : 0.5) * U, ly, 2 * U, U);
    }
    if (leaves >= 4) {
      ctx.fillStyle = '#f3b8c8';
      rows(['.#.', '#.#', '.#.'], px - 1.5 * U, b.bottom - 2 * U - stem * U - 3 * U, U);
    }
    // The watering can tips every couple of seconds.
    const f = (now % 2200) / 2200;
    const pour = f < 0.55;
    const h = handAt(0.42);
    const cx = px - 9 * k;
    const cy = b.top + 0.28 * H - (pour ? 0 : 2 * k);
    ctx.fillStyle = '#b7c8f0';
    rows(pour ? ['###..', '####.', '###.#'] : ['###..', '###..', '#####'], cx - 2.5 * U, cy, U);
    if (pour) {
      ctx.fillStyle = '#9cc6f0';
      for (let i = 0; i < 3; i++) {
        const d = ((now / 380 + i / 3) % 1);
        rect(cx + 2.5 * U + d * 2 * k, cy + 3 * U + d * (b.bottom - 2 * U - stem * U - cy - 3 * U), U * 0.7, U * 0.7);
      }
    }
    ctx.fillStyle = hand;
    rect(h.x, h.y - U, 2 * U, 2 * U);
    return;
  }

  if (kind === 'wrench') {
    // Ratchets a bolt: a slow pull, then a quick reset with a click.
    const nx = b.right + 18 * k;
    const ny = b.bottom - 7 * U;
    const f = (now % 1100) / 1100;
    const a = f < 0.75 ? -0.55 + ease(f / 0.75) * 0.9 : 0.35 - ((f - 0.75) / 0.25) * 0.9;
    const L = 15 * k;
    const ex = nx - Math.cos(a) * L;
    const ey = ny - Math.sin(a) * L;
    ctx.fillStyle = '#c4cec8';
    rect(nx - 1.5 * U, ny + 1.5 * U, 3 * U, b.bottom - ny - 1.5 * U); // post
    ctx.fillStyle = '#8e9a94';
    rows(Math.floor(now / 1100) % 2 ? ['.##.', '####', '####', '.##.'] : ['####', '#..#', '#..#', '####'], nx - 2 * U, ny - 2 * U, U);
    ctx.fillStyle = ink;
    line(ex, ey, nx - 2 * U * Math.cos(a), ny - 2 * U * Math.sin(a), U);
    if (f > 0.75 && f < 0.85) {
      ctx.globalAlpha = 0.7;
      rect(nx + 3 * U, ny - 3 * U, U * 0.7, U * 0.7);
      rect(nx + 4 * U, ny - 1 * U, U * 0.7, U * 0.7);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = hand;
    rect(ex - U, ey - U, 2 * U, 2 * U);
    return;
  }

  if (kind === 'pace') {
    // Hand on chin while it paces (the steps themselves come from the app).
    ctx.fillStyle = hand;
    rect(ax + 4 * k, eyeY + 15 * k, 2 * U, 2 * U);
    rect(ax + 4 * k + 2 * U, eyeY + 15 * k + U, U, 2 * U);
    return;
  }

  if (kind === 'scroll') {
    // A long scroll unrolls downward as it reads, then rolls back up.
    const p = (t % 4200) / 4200;
    const len = (p < 0.85 ? ease(p / 0.85) : 1 - (p - 0.85) / 0.15) * 11 + 1;
    const C = U * 1.1;
    const sx = b.right + 6 * k;
    const sy = b.top - 4 * k + Math.sin(now / 650) * 2 * k;
    ctx.fillStyle = 'rgba(236, 242, 237, 0.94)';
    rect(sx, sy, 7 * C, len * C);
    ctx.fillStyle = 'rgba(16, 23, 19, 0.55)';
    for (let r = 1; r < len - 1; r += 2) rect(sx + C, sy + r * C, (r * 7) % 4 === 3 ? 3 * C : 5 * C, C * 0.6);
    ctx.fillStyle = '#c4cec8';
    rect(sx - C * 0.5, sy - C, 8 * C, C * 1.4);
    rect(sx - C * 0.5, sy + len * C - C * 0.4, 8 * C, C * 1.4);
    const h = handAt(0.4);
    ctx.fillStyle = hand;
    rect(h.x, h.y - U, 2 * U, 2 * U);
    return;
  }

  // Typing: a tiny keyboard floats in front, keys popping as the hands tap.
  const C = U * 1.05;
  const kx = ax - 5.5 * C;
  const ky = b.bottom - 3.6 * C;
  ctx.fillStyle = '#d4dcd6';
  rect(kx - C * 0.5, ky - C * 0.5, 12 * C, 4 * C);
  const tick = Math.floor(now / 95);
  ctx.fillStyle = 'rgba(16, 23, 19, 0.3)';
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 11; c++) {
      if (r === 2 && (c < 3 || c > 7)) continue;
      const hit = (tick * 7 + r * 11 + c * 5) % 23 === 0;
      if (!hit) rect(kx + c * C + C * 0.15, ky + r * C + C * 0.15, C * 0.7, C * 0.7);
    }
  const tap = tick % 2;
  ctx.fillStyle = hand;
  rect(kx + 2 * C, ky - (tap ? 1.6 : 0.9) * C, 2 * U, 2 * U);
  rect(kx + 8 * C, ky - (tap ? 0.9 : 1.6) * C, 2 * U, 2 * U);
}
