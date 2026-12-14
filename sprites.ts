import type { Bot, Work } from './server';
import type { Drop, SoftBody } from './softbody';
import { affine, withAlpha, type LayerOptions } from './grid';
import { ANVIL, cubePhase, drawGears, drawGlove, drawGoggles, drawPiece, drawSledge, forgePhase, drawCube, drawJoystick, drawShades, drawTank as paintTank, drawTerminal, IBAD, STICK, stickPose, TERMINAL, type Tank } from './props';
import type { Bit, Box, GearPose } from './fx';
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

function bodyRuns(body: SoftBody, solids: { left: number; right: number; top: number; bottom: number }[], cell: number, scale: number) {
  const R = body.spacing * 1.35;
  const R2 = R * R;
  const box = body.bbox(R);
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
  // Adjacent blocks share one path rectangle, including under a warp.
  const runs: number[] = [];
  for (let iy = y0; iy <= y1; iy++) {
    const cy = (iy + 0.5) * cell;
    let previous = -Infinity;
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
        const end = snap((ix + 1) * cell);
        if (ix === previous + 1) runs[runs.length - 2] = end - runs[runs.length - 4];
        else {
          const a = snap(ix * cell), b = snap(iy * cell);
          runs.push(a, b, end - a, snap((iy + 1) * cell) - b);
        }
        previous = ix;
      }
    }
  }
  body.cells = now;
  return runs;
}

// Keep unwarped horizontal runs for stationary silhouettes. Face, breathing,
// gaze and squash still use the current frame's transforms.
const silhouettes = new WeakMap<SoftBody, { scale: number; cell: number; runs: number[] }>();

/**
 * Fill every grid cell whose metaball field (summed from the particles)
 * crosses the threshold. The grid is fixed to the screen, so the body is
 * always made of the same square blocks and its edge crawls cell by cell as
 * it moves and deforms, like liquid pixels.
 */
export function drawBody(ctx: CanvasRenderingContext2D, body: SoftBody, color: string, solids: { left: number; top: number; right: number; bottom: number }[] = [], stretch = 0, resting = false) {
  const cell = PIXEL * view.k;
  const scale = ctx.getTransform().a;
  const snap = (n: number) => Math.round(n * scale) / scale;
  const cached = silhouettes.get(body);
  let runs: number[];
  if (resting && cached && cached.scale === scale && cached.cell === cell) {
    runs = cached.runs;
  } else {
    runs = bodyRuns(body, solids, cell, scale);
    if (resting) silhouettes.set(body, { scale, cell, runs });
    else if (cached) silhouettes.delete(body);
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < runs.length; i += 4) ctx.rect(runs[i], runs[i + 1], runs[i + 2], runs[i + 3]);
  ctx.fill();
  if (stretch > 0.05) {
    // The wake-up stretch narrows the body; the arms share that same transform.
    const outline = armOutline(body);
    const bounds = body.bbox();
    const height = bounds.bottom - bounds.top;
    const y = bounds.top + height * 0.64;
    for (const side of [-1, 1]) {
      const shoulder = outline.edge(side, y);
      outline.draw(ctx, side, y, shoulder.x + side * cell, y - stretch * height * 0.45);
    }
  }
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
  handoff?: boolean;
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
  sleepy?: number; // 0..1 puddle nap
  wheee?: boolean; // airborne after a throw or drop
  grin?: boolean; // just landed from one
  overhead?: Overhead | null; // the one thing shown above the head (set by drawFace)
  // Physics from the app (see fx.ts):
  gear?: GearPose | null; // where the accessory is: riding the body, or knocked off
  float?: { x: number; y: number }; // how far overhead things trail behind the head
  emit?: (kind: 'drop' | 'spark', x: number, y: number, vx: number, vy: number, color: string) => void;
  boxes?: Box[]; // busywork props with real physics
  busyReach?: { x: number; y: number } | null; // where a hand is reaching for a block
  squash?: { sx: number; sy: number }; // the body's current squash and stretch
}

/** Busywork during a long command; a different one each time. */
export const BUSY = ['hammer', 'build', 'pace', 'scroll', 'type', 'cube', 'matrix', 'tank', 'joystick'] as const;
export type Busy = (typeof BUSY)[number];
/** Work with a busywork animation of its own, shown straight away. */
export const WORK_BUSY: Partial<Record<Work, Busy>> = { search: 'cube', web: 'tank', edit: 'matrix' };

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
    const sd = face.busySide ?? 1;
    if (kind === 'hammer') {
      dx = sd * 1.4 * U;
      dy = 1.2 * U;
      const { hit, f, cooling } = forgePhase(t);
      if (hit && f < 0.95) eyes = 'blink'; // flinches at each blow
      else if (cooling) eyes = 'happy';
    }
    else if (kind === 'cube') {
      const { i, solved } = cubePhase(t);
      if (solved) eyes = 'happy';
      else { dx = (1.5 * sd + (i % 3 - 1) * 0.5) * U; dy = 1 * U; }
    } else if (kind === 'tank') { eyes = 'wide'; dx = Math.sin(face.now / 1300) * 1.2 * U; dy = Math.sin(face.now / 1900) * 0.6 * U; }
    else if (kind === 'joystick') { eyes = 'focused'; dx = stickPose(t).lean * 1.6 * U; }
    else if (kind === 'build') { dx = sd * 1.6 * U; dy = (t % 5000) < 2500 ? 0.6 * U : -0.6 * U; }
    else if (kind === 'scroll') { dx = sd * 1.6 * U + Math.sin(face.now / 240) * 0.5 * U; dy = -1 * U + ((t % 4200) / 4200) * 2.6 * U; }
    else if (kind === 'type') { dx = Math.sin(face.now / 210) * 1.2 * U; dy = 1.6 * U; }
    else if (kind === 'pace') {
      dy = -1.2 * U;
      dx = sd * 1.5 * U;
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

  // Everything around the face goes on the body's block grid (see grid.ts).
  const over = pickOverhead(face);
  const fade = fadeState(body, over, face.now);
  const eyeY0 = at.y + lift - 2 * k;
  const eyeX0 = 12 * ek * wide;
  const squash = { sx: clampN(Math.hypot(f.a, f.c), 0.7, 1.5), sy: clampN(Math.hypot(f.b, f.d), 0.7, 1.8) };
  face = { ...face, squash };
  drawExtras(ctx, bot, body, { ...face, overhead: null }, U, k, at.x, eyeY0, eyeX0, 'rest', over);
  // One thing overhead: the old one crumbles away block by block, then the new one forms.
  if (fade.prev && fade.prevAlpha > 0) drawOverhead(ctx, bot, body, { ...face, overhead: fade.prev }, U, k, at.x, eyeY0, eyeX0, fade.prevAlpha);
  if (over && fade.alpha > 0) drawOverhead(ctx, bot, body, { ...face, overhead: over }, U, k, at.x, eyeY0, eyeX0, fade.alpha);

  const doing = over === 'busy' ? face.busy : null;
  ctx.fillStyle = doing === 'tank' ? IBAD : '#101713';
  const rows = EYES[eyes] ?? EYES.dot;
  const own = EYES[eyes + '-r'];
  // Patterns are drawn as the left eye; the right one is its mirror image.
  const mirrorRight = !own;
  const gear = accessoryFor(bot, face.accessory);
  const wearing = !face.gear || face.gear.attached;
  // Neo's shades take the place of the eyes, and of any glasses it already wears.
  const shades = doing === 'matrix' ? clampN((face.now - (face.busySince ?? 0) - 250) / 350, 0, 1) : 0;
  // Blacksmith's goggles, with the eyes still showing through.
  const goggles = doing === 'hammer' ? clampN((face.now - (face.busySince ?? 0) - 100) / 350, 0, 1) : 0;
  const swapped = (shades > 0 || goggles > 0) && (gear === 'glasses' || gear === 'play');
  if (goggles > 0) {
    const { g, cx, top } = lensLayout(at.x, eyeY0, k);
    const outline = armOutline(body);
    inLayer(ctx, { shade: false }, () => drawGoggles(ctx, cx, top, g, outline.edge(-1, eyeY0).x + g, outline.edge(1, eyeY0).x - g, goggles, forgePhase(face.now - (face.busySince ?? 0)).hit));
    ctx.fillStyle = '#101713';
  }
  if (shades >= 0.9) {
    // Nothing to see behind them.
  } else if (goggles >= 0.9 || (wearing && gear === 'glasses' && !swapped)) {
    const { g, cx, top } = lensLayout(at.x, at.y + lift - 2 * k, k);
    const rightRows = own ?? rows;
    // Leave breathing room between each expression and the one-cell rims.
    const size = Math.min(U, 2 * g / Math.max(rows.length, rightRows.length));
    const travelX = Math.max(0, (4 * g - Math.max(rows[0].length, rightRows[0].length) * size) / 2);
    const eyeX = cx + clampN(dx, -travelX, travelX);
    const eyeY = top + 2.5 * g + clampN(dy, -0.2 * g, 0.2 * g);
    pattern(rows, eyeX - 3.5 * g, eyeY, false, size);
    pattern(rightRows, eyeX + 4.5 * g, eyeY, mirrorRight, size);
  } else if (swapped || !(wearing && gear === 'play')) {
    pattern(rows, at.x - 12 * ek * wide + dx, at.y + lift - 2 * k + dy);
    pattern(own ?? rows, at.x + 12 * ek * wide + dx, at.y + lift - 2 * k + dy, mirrorRight);
  }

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
  if (face.handoff) mouth = 'closed';
  if (doing === 'cube' && !mouth && cubePhase(face.now - (face.busySince ?? 0)).solved) mouth = 'smile';
  if (mouth) pattern(MOUTHS[mouth], at.x + dx * 0.4, at.y + lift + 11 * k + dy * 0.3);

  if (!swapped) drawGear(ctx, bot, body, face, U, k, at.x, eyeY0, eyeX0);
  if (shades > 0) inLayer(ctx, { shade: false }, () => drawShades(ctx, at.x, eyeY0, (PIXEL * k) / 2, face.now, shades));
}

// ── Grid layers, fades and timing ───────────────────────────────────────
type Layered = { beginLayer?: (o: LayerOptions) => void; endLayer?: () => void };
/** Draw onto the body's block grid when the canvas supports it (the companion's recorder does). */
function inLayer(ctx: CanvasRenderingContext2D, o: Partial<LayerOptions>, draw: () => void) {
  const L = ctx as unknown as Layered;
  if (!L.beginLayer || !L.endLayer) return draw();
  L.beginLayer({ cell: (PIXEL * view.k) / 2, ...o });
  try {
    draw();
  } finally {
    L.endLayer();
  }
}
function clampN(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}
const lastTick = new Map<string, number>();
/** True once per period: for emitting falling bits at a steady rate. */
function every(key: string, ms: number, now: number) {
  const bucket = Math.floor(now / ms);
  if (lastTick.get(key) === bucket) return false;
  lastTick.set(key, bucket);
  return true;
}
const fades = new WeakMap<object, { cur: Overhead | null; prev: Overhead | null; at: number }>();
function fadeState(key: object, over: Overhead | null, now: number) {
  let st = fades.get(key);
  if (!st) fades.set(key, (st = { cur: over, prev: null, at: -1e9 }));
  if (over !== st.cur) {
    st.prev = st.cur;
    st.cur = over;
    st.at = now;
  }
  const t = now - st.at;
  return { prev: t < 220 ? st.prev : null, prevAlpha: 1 - t / 220, alpha: clampN((t - 120) / 260, 0, 1) };
}

/** Snap the rectangular frames to cell edges so each rim fills exactly one row. */
function lensLayout(ax: number, eyeY: number, k: number) {
  const g = (PIXEL * k) / 2;
  const cx = Math.floor(ax / g) * g;
  const top = Math.round(eyeY / g - 2.5) * g;
  return { g, cx, top };
}

/** Where an accessory hangs from: the top of the head, the chest, or the face. */
export function gearHang(kind: Accessory): 'top' | 'chest' | 'face' {
  return kind === 'tie' ? 'chest' : kind === 'glasses' || kind === 'play' || kind === 'earbuds' || kind === 'headphones' ? 'face' : 'top';
}
export function gearPivot(bot: Bot, kind: Accessory, body: SoftBody) {
  const k = view.k;
  const at = body.faceAt;
  const lift = body.held ? 0 : bot.avatar.shape === 'triangle' ? 9 * k : 0;
  const eyeY = at.y + lift - 2 * k;
  const h = gearHang(kind);
  return h === 'top' ? { x: at.x, y: body.bbox().top } : h === 'chest' ? { x: at.x, y: eyeY + 12 * k } : { x: at.x, y: eyeY };
}

/** Falling bits (rain, sweat, sparks): half-blocks that splat and crumble. */
export function drawBits(ctx: CanvasRenderingContext2D, bits: Bit[]) {
  if (!bits.length) return;
  const h = (PIXEL * view.k) / 2;
  const draw = (q: Bit) => {
    ctx.fillStyle = q.color;
    if (q.kind === 'spark') ctx.fillRect(q.x - h / 2, q.y - h / 2, h, h);
    else if (q.landed) ctx.fillRect(q.x - h * 1.5, q.y - h, h * 3, h);
    else ctx.fillRect(q.x - h / 2, q.y - h * 2, h, h * 2);
  };
  const fadeOf = (q: Bit) => (q.kind === 'spark' ? 1 - q.age / q.life : q.age > q.life ? 1 - (q.age - q.life) / 0.9 : 1);
  // Solid ones share one layer; crumbling ones each dissolve on their own.
  inLayer(ctx, { shade: false }, () => bits.forEach((q) => fadeOf(q) >= 0.98 && draw(q)));
  for (const q of bits) {
    const a = fadeOf(q);
    if (a < 0.98) inLayer(ctx, { shade: false, alpha: a, seed: Math.round(q.x) }, () => draw(q));
  }
}

/** Solid busywork props: blocks on the same grid, tilting as they topple. */
export function drawBoxes(ctx: CanvasRenderingContext2D, boxes: Box[]) {
  for (const b of boxes) {
    inLayer(ctx, { xf: affine(b.x, b.y, b.angle), alpha: b.alpha, seed: b.id.length * 31 }, () => {
      ctx.fillStyle = b.color;
      if (b.id.startsWith('anvil')) {
        const g = b.w / 14;
        const flip = b.id === 'anvil-left';
        const draw = (r: number) => [...ANVIL[r]].forEach((ch, c) => ch === '#' && ctx.fillRect(b.x - b.w / 2 + (flip ? 13 - c : c) * g, b.y - b.h / 2 + r * g, g, g));
        for (let r = 1; r < 8; r++) draw(r);
        ctx.fillStyle = '#b4bfba'; // the polished face
        draw(0);
      } else ctx.fillRect(b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
    });
  }
}

/** The Navigator's tank around the bot: `back` goes behind the body, `front` over it. */
export function drawTank(ctx: CanvasRenderingContext2D, pass: 'back' | 'front', tank: Tank, now: number, alpha: number) {
  inLayer(ctx, { shade: false, alpha, seed: 23 }, () => paintTank(ctx, pass, tank, (PIXEL * view.k) / 2, now));
}

/** Sizes of the busywork props, shared with the app's physics. */
export function choreSize(k0: number) {
  const g = (PIXEL * k0) / 2; // whole grid cells, so the blocks stay crisp
  return { anvil: { w: 14 * g, h: 8 * g, reach: 18 * g }, block: 4 * g };
}

function drawOverhead(ctx: CanvasRenderingContext2D, bot: Bot, body: SoftBody, face: FaceState, U: number, k: number, ax: number, eyeY: number, eyeX: number, alpha: number) {
  const over = face.overhead;
  if (!over) return;
  if (over === 'busy') {
    if (face.busy) drawBusy(ctx, face.busy, body, bot.avatar.color, themeInk(), U, k, ax, eyeY, face.now, face.now - (face.busySince ?? face.now), face.busySide ?? 1, face, alpha);
    return;
  }
  // Overhead things hang on a soft spring above the head (fx.ts Floater).
  const fo = face.float ?? { x: 0, y: 0 };
  inLayer(ctx, { xf: { ox: 0, oy: 0, a: 1, b: 0, c: 0, d: 1, tx: fo.x, ty: fo.y }, alpha, seed: over.length * 7 }, () => {
    drawExtras(ctx, bot, body, face, U, k, ax, eyeY, eyeX, 'over', over);
    const top = body.bbox().top;
    const prop: Prop | null = over === 'work' ? face.work ?? null : over === 'ask' ? 'ask' : over === 'check' ? 'check' : over === 'sleep' ? 'sleep' : null;
    const g = (PIXEL * view.k) / 2;
    if (prop) drawWork(ctx, prop, ax + 56 * k, top - 50 * k, g * 2, face.now);
    // Thinking: a trail of blocks rising to three dots that fill in, floating free.
    if (over === 'thought') {
      const { rows } = kit(ctx);
      const centred = (r: string[], cx: number, cy: number, u: number) => rows(r, cx - (r[0].length * u) / 2, cy - (r.length * u) / 2, u);
      const C = g;
      const ink = themeInk();
      ctx.fillStyle = withAlpha(ink, 0.6);
      centred(['#'], ax + 12 * k, top - 6 * k, g);
      centred(['##', '##'], ax + 20 * k, top - 16 * k, g);
      const bx = ax + 44 * k;
      const by = top - 34 * k;
      const step = Math.floor(face.now / 420) % 4;
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = withAlpha(ink, i < step ? 0.95 : 0.3);
        centred(['##', '##'], bx - 4 * C + i * 4 * C, by, C);
      }
    }
  });
}

// ── Work props ──────────────────────────────────────────────────────────
// A little animated prop floats beside the bot while it works: a terminal
// for commands, a page for reading and a cog for other tools. Searching, the
// web and edits have whole animations of their own (see WORK_BUSY).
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
    ctx.fillStyle = withAlpha(ink, 0.75);
    cell(ox, oy, 4, 1, a);
    cell(ox, oy, 4, 3, b);
    ctx.fillStyle = ink;
    if (tick(380) % 2) cell(ox, oy, 1, 5, 2); // blinking cursor
  } else if (work === 'read') {
    const { ox, oy } = origin(8, 9);
    const lines = [6, 5, 6, 4];
    const at = tick(360) % lines.length;
    ctx.fillStyle = ink;
    lines.forEach((len, i) => {
      ctx.fillStyle = withAlpha(ink, i === at ? 1 : 0.3); // the line being read lights up
      cell(ox, oy, 1, 1 + i * 2, len);
    });
  } else if (work === 'ask') {
    // Needs you: a flashing question mark.
    const { ox, oy } = origin(5, 7);
    ctx.fillStyle = tick(260) % 2 ? ink : '#f3e3a0';
    shape(['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'], ox, oy);
  } else if (work === 'check') {
    const { ox, oy } = origin(7, 5);
    ctx.fillStyle = '#8fd1a0';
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
    drawGears(ctx, cx, cy, C / 2, now, ink);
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

function drawExtras(ctx: CanvasRenderingContext2D, bot: Bot, body: SoftBody, face: FaceState, U: number, k: number, ax: number, eyeY: number, eyeX: number, pass: 'over' | 'rest', over: Overhead | null) {
  const { rect, rows } = kit(ctx);
  const b = body.bbox();
  const now = face.now;
  const stress = face.stress ?? 0;

  const ink = themeInk();
  const color = bot.avatar.color;
  const cycle = (period: number, i = 0, n = 1) => ((now / period + i / n) % 1);
  const hump = (f: number) => Math.sin(Math.PI * f);
  const fo = face.float ?? { x: 0, y: 0 };
  const RAIN = '#a9cfe0';

  const g = (PIXEL * view.k) / 2; // one grid cell: half a body block
  if (pass === 'over') {
    // Humming: notes rise off the right of the head while a reply streams in.
    if (over === 'notes') {
      for (let i = 0; i < 3; i++) {
        const f = cycle(1500, i, 3);
        ctx.globalAlpha = hump(f) * 0.95;
        ctx.fillStyle = ink;
        rows(['.##', '.#.', '.#.', '##.'], ax + (28 + f * 26 + i * 3) * k, b.top - 4 * k - f * 44 * k, g);
      }
      ctx.globalAlpha = 1;
    }
    // Lightbulb: flickers on overhead when it has the answer.
    if (over === 'bulb') {
      const on = Math.floor(now / 90) % 7 !== 2;
      const bx = ax - 3.5 * g;
      const by = b.top - 56 * k;
      ctx.fillStyle = on ? '#f7e69a' : 'rgba(236, 242, 237, 0.45)';
      rows(['..###..', '.#####.', '#######', '#######', '#######', '.#####.', '..###..'], bx, by, g);
      ctx.fillStyle = ink;
      rows(['..###..', '..###..'], bx, by + 7 * g, g);
    }
    // Heart eyes come with a few hearts floating up.
    if (over === 'hearts') {
      for (let i = 0; i < 4; i++) {
        const f = cycle(1800, i, 4);
        ctx.globalAlpha = hump(f);
        ctx.fillStyle = '#efa3b8';
        rows(['##.##', '#####', '#####', '.###.', '..#..'], ax + (-42 + i * 24 + Math.sin(f * 8 + i) * 4) * k, b.top - 12 * k - f * 56 * k, g);
      }
      ctx.globalAlpha = 1;
    }
    // Dizzy: stars circle the head.
    if (over === 'dizzy') {
      for (let i = 0; i < 3; i++) {
        const a = now / 260 + i * 2.1;
        ctx.fillStyle = '#f7e69a';
        rows(['.#.', '###', '.#.'], ax + Math.cos(a) * 32 * k - 1.5 * g, b.top - 2 * k + Math.sin(a) * 7 * k - 1.5 * g, g);
      }
    }
    // A question mark when a turn fails (the scratching hand is part of the body).
    if (over === 'scratch') {
      ctx.fillStyle = ink;
      rows(['.###.', '#...#', '...#.', '..#..', '..#..', '.....', '..#..'], ax - 5 * g, b.top - 64 * k, 2 * g);
    }
    // A rain cloud after a few failures in a row; its rain really falls (fx.ts Bits).
    if (over === 'rain') {
      const cy = b.top - 56 * k;
      ctx.fillStyle = '#8b979d';
      rows(['...###.###...', '..#########..', '.###########.', '#############', '.###########.'], ax - 6.5 * g, cy, g);
      if (face.emit && every('rain', 110, now)) face.emit('drop', ax + fo.x + (Math.random() * 44 - 22) * k, cy + fo.y + 6 * g, 0, 40 * k, RAIN);
    }
    return;
  }

  const half = (PIXEL * view.k) / 2;
  const full = PIXEL * view.k;

  // Bubblegum: a pink bubble grows from the mouth and pops into bits.
  if (face.bubble != null) {
    const p = face.bubble;
    const mx = ax + 5 * k;
    const my = eyeY + 13 * k;
    if (p < 0.6)
      inLayer(ctx, {}, () => {
        ctx.fillStyle = '#f3a6bf';
        const r = (3 + 15 * (p / 0.6)) * k;
        const c = half;
        for (let yy = -r; yy <= r; yy += c) for (let xx = -r; xx <= r; xx += c) if (xx * xx + yy * yy <= r * r) rect(mx + r * 0.7 + xx, my + yy, c, c);
      });
    else if (p < 0.72 && face.emit && now - gumPopAt > 1500) {
      gumPopAt = now;
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        face.emit('spark', mx + 12 * k + Math.cos(a) * 12 * k, my + Math.sin(a) * 12 * k, Math.cos(a) * 160 * k, Math.sin(a) * 160 * k - 80 * k, '#f3a6bf');
      }
    }
  }

  // Arms grow out of the body itself: full blocks, the body's own colour.
  if (over === 'scratch') {
    const outline = armOutline(body);
    const shoulderY = b.top + (b.bottom - b.top) * 0.64;
    const temple = outline.edge(1, eyeY - full);
    inLayer(ctx, { cell: full, shade: false }, () => {
      ctx.fillStyle = color;
      outline.draw(ctx, 1, shoulderY, temple.x, temple.y - (Math.floor(now / 140) % 2) * full);
    });
  }

  // Sweat: real drops flick off the forehead (fx.ts Bits), while commands keep
  // failing or the context window fills up.
  const crowded = (face.context ?? 0) >= 0.8 && (face.mood === 'idle' || face.mood === 'thinking' || face.mood === 'working' || face.mood === 'talking');
  if ((stress >= 1 || face.mood === 'failed' || crowded) && face.emit) {
    const n = Math.max(1, Math.min(3, stress));
    const calm = crowded && stress < 1 && face.mood !== 'failed';
    if (every('sweat', calm ? 2600 : Math.round(900 / n), now)) {
      const side = Math.random() < 0.5 ? -1 : 1;
      face.emit('drop', ax + side * (eyeX + 8 * k), b.top + 8 * k, side * (50 + Math.random() * 50) * k, -140 * k, RAIN);
    }
  }

  // Sparkles around a bot that just finished.
  if (face.mood === 'done')
    inLayer(ctx, { shade: false }, () => {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + now / 900;
        const r = (50 + Math.sin(now / 300 + i) * 6) * k;
        const x = ax + Math.cos(a) * r;
        const y = eyeY + Math.sin(a) * r * 0.8;
        const big = (Math.floor(now / 160) + i) % 3 !== 0;
        ctx.fillStyle = '#f3e3a0';
        rows(big ? ['.#.', '###', '.#.'] : ['#'], x - 1.5 * g, y - 1.5 * g, g);
      }
    });

  // Context meter: a little stack of blocks that fills, butter then rose.
  const used = face.context ?? 0;
  if (used >= 0.5 && !body.held)
    inLayer(ctx, {}, () => {
      const lit = Math.min(5, Math.ceil(used * 5));
      const hot = used >= 0.9 ? '#e07b74' : used >= 0.7 ? '#e6c98a' : '#8fd1a0';
      const x = b.left - 16 * k;
      for (let i = 0; i < 5; i++) {
        const y = b.bottom - (i + 1) * half * 2;
        ctx.fillStyle = i < lit ? hot : 'rgba(236, 242, 237, 0.3)';
        rect(x, y, half * 2, half * 1.5);
      }
    });

  // Queued messages wait beside the bot as little blocks; it nibbles them away.
  const queued = Math.min(6, face.queued ?? 0);
  if (queued)
    inLayer(ctx, {}, () => {
      for (let i = 0; i < queued; i++) {
        const bob = Math.abs(Math.sin(now / 260 + i * 0.9)) * U * 0.9;
        const x = b.right + 10 * k + i * 3 * g;
        const y = b.bottom - 2 * g - bob;
        ctx.fillStyle = PAPER;
        rect(x, y, 2 * g, 2 * g);
      }
    });

}

// Use the occupied sprite cells, including their outer half-block, rather than
// the particle bounds. A triangle and a cloud have different edges at each row.
function armOutline(body: SoftBody) {
  const cell = PIXEL * view.k;
  const rows = new Map<number, { left: number; right: number }>();
  for (const key of body.cells) {
    const row = Math.round(key / 100003);
    const col = key - row * 100003;
    const limits = rows.get(row);
    if (limits) {
      limits.left = Math.min(limits.left, col);
      limits.right = Math.max(limits.right, col);
    } else rows.set(row, { left: col, right: col });
  }
  const edge = (side: number, y: number) => {
    const row = Math.floor(y / cell);
    let nearest = rows.get(row);
    if (!nearest) {
      let distance = Infinity;
      for (const [other, limits] of rows) {
        if (Math.abs(other - row) >= distance) continue;
        distance = Math.abs(other - row);
        nearest = limits;
      }
    }
    const col = nearest ? (side > 0 ? nearest.right + 1 : nearest.left - 1) : Math.floor(body.center.x / cell);
    return { x: (col + 0.5) * cell, y: (row + 0.5) * cell };
  };
  const draw = (ctx: CanvasRenderingContext2D, side: number, startY: number, toX: number, toY: number, progress = 1) => {
    const start = edge(side, startY);
    const dx = (toX - start.x) * progress;
    const dy = (toY - start.y) * progress;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / (cell * 0.45)));
    for (let i = 0; i <= steps; i++) {
      const row = edge(side, start.y + dy * i / steps);
      const x = start.x + dx * i / steps;
      const outside = side > 0 ? Math.max(row.x, x) : Math.min(row.x, x);
      ctx.fillRect(Math.floor(outside / cell) * cell, row.y - cell / 2, cell, cell);
    }
  };
  return { edge, draw };
}

/** The accessory goes on last, so arms and props never paint over it. */
function drawGear(ctx: CanvasRenderingContext2D, bot: Bot, body: SoftBody, face: FaceState, U: number, k: number, ax: number, eyeY: number, eyeX: number) {
  const b = body.bbox();
  const now = face.now;
  // Rides the body on a spring, or lies where it was knocked. Things worn on the face
  // only shift with it (no tilt or squash), so their thin frames stay crisp.
  const kind = accessoryFor(bot, face.accessory);
  if (!kind) return;
  const gp = face.gear;
  const pv = gearPivot(bot, kind, body);
  const onFace = gearHang(kind) === 'face';
  const fixedFrames = gp?.attached && (kind === 'glasses' || kind === 'play');
  const xf = !gp || fixedFrames ? null : onFace ? { ox: 0, oy: 0, a: 1, b: 0, c: 0, d: 1, tx: gp.x - pv.x, ty: gp.y - pv.y } : affine(pv.x, pv.y, gp.angle, gp.sx, gp.sy, gp.x - pv.x, gp.y - pv.y);
  inLayer(ctx, { xf, alpha: gp?.alpha ?? 1, seed: 17, shade: !onFace }, () => drawAccessory(ctx, kind, b, ax, eyeY, eyeX, U, k, now));
}
let gumPopAt = 0;

/** Pastel blocks for the busywork props. */
export const PASTEL = ['#9fd3b4', '#f3b8c8', '#b7c8f0'];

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
      ctx.fillStyle = '#e6d58a';
      rows(['..###..', '.#####.', '#######'], ax - 3.5 * A, top - 2.4 * A, A);
      break;
    case 'beret':
      ctx.fillStyle = '#c98f8a';
      rows(['...##..', '.#####.', '#######', '.#####.'], ax - 3 * A, top - 3 * A, A);
      break;
    case 'bell': {
      const ring = Math.sin(now / 110) * (Math.floor(now / 3000) % 2 ? A * 0.5 : 0);
      ctx.fillStyle = '#d9c98a';
      rows(['..#..', '.###.', '.###.', '#####', '..#..'], ax - 2.5 * A + ring, top - 4.4 * A, A);
      break;
    }
    case 'tie':
      ctx.fillStyle = '#b9736c';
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
      // Rectangular lenses on whole grid cells, joined by a one-cell bridge, with short arms at the sides.
      const { g, cx, top } = lensLayout(ax, eyeY, k);
      const LENS = ['#######', '#.....#', '#.....#', '#.....#', '#######'];
      ctx.fillStyle = INK;
      rows(LENS, cx - 7 * g, top, g);
      rows(LENS, cx + g, top, g);
      rect(cx, top + 2 * g, g, g);
      rect(cx - 8 * g, top + g, g, g);
      rect(cx + 8 * g, top + g, g, g);
      break;
    }
    case 'antenna':
      ctx.fillStyle = INK;
      rect(ax - A * 0.4, top - 2.8 * A, A * 0.8, 2.8 * A);
      ctx.fillStyle = Math.floor(now / 600) % 2 ? '#f3e3a0' : '#e07b74';
      rect(ax - A, top - 4.2 * A, 2 * A, 1.6 * A);
      break;
    case 'sprout':
      ctx.fillStyle = '#7fbf7f';
      rows(['##.##', '.###.', '..#..', '..#..'], ax - 2.5 * A, top - 3.6 * A, A);
      break;
    case 'bow':
      ctx.fillStyle = '#efa3b8';
      rows(['##.##', '#####', '##.##'], ax + 6 * k, top - 1.6 * A, A);
      break;
    case 'play': {
      // Shades with a glint, and a white play button on the body.
      const u = (PIXEL * k) / 2;
      const sxL = Math.round(ax / u) * u;
      const syL = Math.round(eyeY / u) * u;
      ctx.fillStyle = INK;
      rows(['#######', '#######', '.#####.', '..###..'], sxL - 7 * u, syL - 2 * u, u);
      rows(['#######', '#######', '.#####.', '..###..'], sxL, syL - 2 * u, u);
      ctx.fillStyle = '#ffffff';
      rect(sxL - 6 * u, syL - u, u, u);
      rect(sxL + u, syL - u, u, u);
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
function drawBusy(ctx: CanvasRenderingContext2D, kind: Busy, body: SoftBody, color: string, ink: string, U0: number, k0: number, ax: number, eyeY: number, now: number, t: number, side: 1 | -1, face: FaceState, alpha: number) {
  const b = body.bbox();
  const outline = armOutline(body);
  const { rect, rows } = kit(ctx);
  const U = U0 * 1.4; // props read better a little larger than the face pixels
  const k = k0 * 1.4;
  const full = PIXEL * view.k;
  const g = full / 2; // every prop is drawn in whole grid cells
  const ease = (x: number) => x * x * (3 - 2 * x);
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const line = (x1: number, y1: number, x2: number, y2: number, u: number) => {
    const n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / (u * 0.6)));
    for (let i = 0; i <= n; i++) rect(x1 + ((x2 - x1) * i) / n - u / 2, y1 + ((y2 - y1) * i) / n - u / 2, u, u);
  };
  const H = b.bottom - b.top;
  // Arms grow out of the body's side: they are drawn as body blocks, after the props.
  const grow = ease(clamp(t / 350));
  const arms: [number, number, number, number][] = [];
  const edge = (s: number, f: number) => outline.edge(s, b.top + f * H);
  const arm = (s: number, f: number, x: number, y: number) => arms.push([s, b.top + f * H, x, y]);
  const boxes = face.boxes ?? [];
  const sq = face.squash ?? { sx: 1, sy: 1 };

  let forge: { s: 1 | -1; x: number; y: number; hx: number; tx: number; ty: number } | null = null;

  inLayer(ctx, { alpha, seed: 5 }, () => {
    if (kind === 'hammer') {
      // Forges a glowing blade on a real anvil: tongs in one glove, a sledge in the other.
      const blk = boxes.find((x) => x.id.startsWith('anvil') && !x.dying);
      if (!blk || !blk.grounded) return;
      const s: 1 | -1 = blk.x > ax ? 1 : -1;
      const top = blk.y - blk.h / 2;
      const face = blk.x - s * g; // the flat of the anvil; the horn is on the far side
      drawPiece(ctx, face, top, g, now, t, s);
      const tx = edge(s, 0.6).x + s * g;
      forge = { s, x: edge(s, 0.4).x + s * 4 * g, y: top - 6.5 * g, hx: face, tx, ty: top + g };
      ctx.fillStyle = '#5c6762';
      line(tx, top + g, face - s * 4 * g, top - 1.5 * g, g);
      arm(s, 0.7, tx - s * 2 * g, top + g);
      arm(s, 0.38, forge.x - s * 2 * g, forge.y);
    } else if (kind === 'build') {
      // The blocks themselves are real (drawn with the other boxes); the hand reaches to place them.
      const r = face.busyReach;
      if (r) arm(Math.sign(r.x - ax) || side, 0.5, r.x, r.y);
    } else if (kind === 'cube') {
      // Solves a cube held out to the side, admires it, then mixes it up again.
      const { i, solved } = cubePhase(t);
      const x = Math.round((side > 0 ? b.right + 4 * g : b.left - 17 * g) / g) * g;
      const y = Math.round(b.bottom / g - 13 - (solved ? 3 + Math.sin(now / 160) : 0)) * g;
      drawCube(ctx, x, y, g, t);
      const dip = !solved && i % 2 ? 2 : 0; // the hand moves between turns
      arm(side, 0.6, side > 0 ? x - g : x + 14 * g, y + (4 + dip) * g);
      if (solved && face.emit && every('cube', 260, now)) face.emit('spark', x + Math.random() * 13 * g, y - 2 * g, (Math.random() * 160 - 80) * k0, -220 * k0, '#f7e69a');
    } else if (kind === 'matrix') {
      // Taps away at a terminal of falling code (the shades are part of the face).
      const w = TERMINAL.w * g;
      const floor = Math.round(b.bottom / g) * g;
      const x = Math.round((side > 0 ? b.right + 5 * g : b.left - 5 * g - w) / g) * g;
      drawTerminal(ctx, x, floor - TERMINAL.h * g, g, t);
      const kx = side > 0 ? x - 3 * g : x + w - 4 * g;
      ctx.fillStyle = '#8e9a94';
      rect(kx, floor - 5 * g, 7 * g, g);
      ctx.fillStyle = '#5c6762';
      rect(kx, floor - 4 * g, 7 * g, g);
      arm(side, 0.62, side > 0 ? kx + g : kx + 6 * g, floor - (Math.floor(now / 110) % 2 ? 8 : 7) * g);
    } else if (kind === 'joystick') {
      const w = STICK.w * g;
      const x = Math.round((side > 0 ? b.right + 6 * g : b.left - 6 * g - w) / g) * g;
      const hand = drawJoystick(ctx, x, Math.round(b.bottom / g) * g, g, t, side, ink);
      arm(side, 0.5, hand.x - side * 2.5 * g, hand.y);
      if (face.emit && every('score', 2300, now)) for (let i = 0; i < 5; i++) face.emit('spark', x + w / 2, b.bottom - 8 * g, (Math.random() * 240 - 120) * k0, -(180 + Math.random() * 160) * k0, '#f7e69a');
    } else if (kind === 'pace') {
      // A hand to the chin while it paces (the steps themselves come from the app).
      arm(side, 0.62, side > 0 ? b.right + 2 * k0 : b.left - 2 * k0, eyeY + 8 * k0);
    } else if (kind === 'scroll') {
      // A long scroll unrolls downward as it reads, then rolls back up. It floats, so it trails a little.
      const fo = face.float ?? { x: 0, y: 0 };
      const p = (t % 4200) / 4200;
      const len = Math.round((p < 0.85 ? ease(p / 0.85) : 1 - (p - 0.85) / 0.15) * 12) + 1;
      const C = g;
      const sx = (side > 0 ? b.right + 6 * k : b.left - 6 * k - 9 * C) + fo.x * 0.5;
      const sy = b.top - 4 * k + fo.y * 0.5;
      ctx.fillStyle = 'rgba(236, 242, 237, 0.94)';
      rect(sx, sy, 9 * C, len * C);
      ctx.fillStyle = 'rgba(16, 23, 19, 0.6)';
      for (let r = 1; r < len - 1; r += 2) rect(sx + C, sy + r * C, (r * 7) % 4 === 3 ? 4 * C : 7 * C, C);
      ctx.fillStyle = '#9aa7a0';
      rect(sx - C, sy - 2 * C, 11 * C, 2 * C);
      rect(sx - C, sy + len * C, 11 * C, 2 * C);
      arm(side, 0.4, side > 0 ? sx : sx + 9 * C, Math.min(sy + len * C, b.top + 0.6 * H));
    }
  });

  if (kind === 'type') {
    // Typing: a tiny keyboard held in front, squashing with the body; the hands tap it.
    // Squashes a little with the body, but stays close to whole cells so the keys read.
    const kx2 = Math.min(1.12, Math.max(0.9, sq.sx));
    inLayer(ctx, { xf: affine(ax, b.bottom, 0, kx2, 1), alpha, seed: 9 }, () => {
      const kx = Math.round(ax / g) * g - 7.5 * g;
      const ky = Math.max(b.bottom - 4 * g, eyeY + 2.5 * g);
      ctx.fillStyle = '#d4dcd6';
      rect(kx, ky, 15 * g, 5 * g);
      const tick = Math.floor(now / 95);
      ctx.fillStyle = 'rgba(16, 23, 19, 0.35)';
      for (let r = 0; r < 2; r++)
        for (let c = 0; c < 7; c++) {
          const hit = (tick * 7 + r * 11 + c * 5) % 13 === 0; // a key goes down
          if (!hit) rect(kx + (1 + c * 2) * g, ky + (1 + r * 2) * g, g, g);
        }
      // Tap the outside keys from the two lower corners.
      for (const s of [-1, 1]) {
        const tap = (tick + Number(s > 0)) % 2;
        arm(s, 0.76, ax + s * 7 * g * kx2, ky + (tap ? 1 : -1) * g);
      }
    });
  }

  if (arms.length)
    inLayer(ctx, { cell: full, shade: false, alpha }, () => {
      ctx.fillStyle = color;
      for (const [side, y, x2, y2] of arms) outline.draw(ctx, side, y, x2, y2, grow);
    });

  // The sledge swings about the glove that holds it, in front of the arms.
  const fg = forge as { s: 1 | -1; x: number; y: number; hx: number; tx: number; ty: number } | null;
  if (fg) {
    const { swing, hit, cooling } = forgePhase(t);
    inLayer(ctx, { xf: affine(fg.x, fg.y, -fg.s * swing * 1.15), alpha, seed: 6 }, () => drawSledge(ctx, fg.x, fg.y, g, Math.abs(fg.hx - fg.x), fg.s));
    inLayer(ctx, { alpha, seed: 7 }, () => {
      drawGlove(ctx, fg.x, fg.y, g, fg.s);
      drawGlove(ctx, fg.tx, fg.ty, g, fg.s);
    });
    if (hit && face.emit && every('hammer', 400, now))
      for (let i = 0; i < 8; i++) face.emit('spark', fg.hx + (Math.random() * 8 - 4) * g, fg.ty - 4 * g, (Math.random() * 320 - 160) * k0, -(120 + Math.random() * 240) * k0, i % 3 ? '#ff9a6b' : '#fff0b8');
    if (cooling && face.emit && every('steam', 120, now)) face.emit('spark', fg.hx + (Math.random() * 10 - 5) * g, fg.ty - 5 * g, (Math.random() * 40 - 20) * k0, -170 * k0, 'rgba(226, 236, 231, 0.8)');
  }
}
