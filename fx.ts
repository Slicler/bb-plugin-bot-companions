// Physics for everything around the bot, so it follows the same rules as the
// body: gravity, surfaces, lag and settle.
//
// - Gear: the accessory rides the body on a spring (it lags, tilts and
//   wobbles), can be knocked off by an extreme fling, tumbles and lands, and
//   waits to be picked back up.
// - Floater: overhead things (lightbulb, question mark, z's) hang on a soft,
//   buoyant spring above the head, so they trail when dragged and settle.
// - Bits: falling things (rain, sweat, sparks, gum) fall, land on the body or
//   a surface, splat and crumble like the body's own drops.
// - Boxes: solid little props (busywork blocks) that fall, stack, topple and
//   rest on surfaces, and that the body bumps into.

import type { Rect, SoftBody, World } from './softbody';

const GRAVITY = 1500;

/** The surface directly under (x, y): the top of a solid it is above, or the floor. */
function floorAt(world: World, x: number, y: number, pad = 0): number {
  let floor = world.bounds.bottom;
  for (const s of world.solids) if (x > s.left - pad && x < s.right + pad && y <= s.top + 2 && s.top < floor) floor = s.top;
  return floor;
}

// ── Springs ─────────────────────────────────────────────────────────────
class Spring {
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  ready = false;
  constructor(public stiff: number, public damp: number, public reach: number) {}
  step(h: number, tx: number, ty: number) {
    if (!this.ready) {
      this.x = tx;
      this.y = ty;
      this.ready = true;
    }
    this.vx += (this.stiff * (tx - this.x) - this.damp * this.vx) * h;
    this.vy += (this.stiff * (ty - this.y) - this.damp * this.vy) * h;
    this.x += this.vx * h;
    this.y += this.vy * h;
    // Never trail too far behind: past its reach it is simply carried along.
    const dx = this.x - tx;
    const dy = this.y - ty;
    const d = Math.hypot(dx, dy);
    if (d > this.reach) {
      this.x = tx + (dx / d) * this.reach;
      this.y = ty + (dy / d) * this.reach;
    }
  }
}

/** Overhead things hang on a soft, slow spring above the head. */
export class Floater {
  private s = new Spring(70, 9, 40);
  offset = { x: 0, y: 0 };
  step(h: number, tx: number, ty: number, k: number) {
    this.s.reach = 26 * k;
    this.s.step(h, tx, ty);
    this.offset = { x: this.s.x - tx, y: this.s.y - ty };
  }
}

// ── Gear (the accessory) ────────────────────────────────────────────────
export type GearMode = 'on' | 'flying' | 'resting' | 'fading' | 'forming';
export interface GearPose {
  /** Where the gear's pivot is drawn, in screen px. */
  x: number;
  y: number;
  angle: number;
  sx: number;
  sy: number;
  /** 0..1: forming or crumbling, block by block. */
  alpha: number;
  attached: boolean;
}

export class Gear {
  mode: GearMode = 'on';
  private lag = new Spring(260, 13, 10);
  private angle = 0;
  private spin = 0;
  // Free flight.
  private x = 0;
  private y = 0;
  private vx = 0;
  private vy = 0;
  private rot = 0;
  private av = 0;
  private since = 0;
  private lastPivot = { x: 0, y: 0 };
  /** 'top' hats tip back as they lag; a 'chest' tie swings the other way; 'face' items barely move. */
  constructor(public hang: 'top' | 'chest' | 'face') {}

  /** Knock it off with the body's velocity plus a kick upward and a spin. */
  knock(vx: number, vy: number, k: number) {
    if (this.mode !== 'on') return;
    this.mode = 'flying';
    this.x = this.lastPivot.x;
    this.y = this.lastPivot.y;
    // Always far enough sideways that the bot has to go and fetch it.
    const dir = Math.abs(vx) > 60 * k ? Math.sign(vx) : Math.random() < 0.5 ? -1 : 1;
    this.vx = dir * Math.max(Math.abs(vx) * 0.5, (240 + Math.random() * 160) * k);
    this.vy = Math.min(vy * 0.8, 0) - (380 + Math.random() * 200) * k;
    this.rot = this.angle;
    this.av = (Math.random() < 0.5 ? -1 : 1) * (7 + Math.random() * 6);
    this.since = 0;
  }
  /** Put it back on (the bot reached it): it springs from where it lay onto the head. */
  pickUp() {
    if (this.mode !== 'resting') return;
    this.mode = 'on';
    this.lag.x = this.x;
    this.lag.y = this.y;
    this.lag.vx = 0;
    this.lag.vy = -300;
    this.angle = this.rot;
    this.lag.reach = 400;
  }
  /** Out of reach: crumble where it lies and re-form on the head. */
  recall() {
    if (this.mode === 'resting' || this.mode === 'flying') {
      this.mode = 'fading';
      this.since = 0;
    }
  }
  get loose() {
    return this.mode === 'flying' || this.mode === 'resting';
  }
  get where() {
    return { x: this.x, y: this.y };
  }
  get restingFor() {
    return this.mode === 'resting' ? this.since : 0;
  }

  step(h: number, pivot: { x: number; y: number }, body: SoftBody, world: World, k: number): GearPose {
    this.since += h;
    this.lastPivot = pivot;
    // Squash and stretch with the body: its frame without the rotation.
    const f = body.frame;
    const tilt = Math.atan2(f.c, f.a);
    const sx = clamp(Math.hypot(f.a, f.c), 0.65, 1.6);
    const sy = clamp(Math.hypot(f.b, f.d), 0.65, 1.9);
    const squash = { sx: 1 + (sx - 1) * 0.85, sy: 1 + (sy - 1) * 0.85 };

    if (this.mode === 'on' || this.mode === 'forming') {
      if (this.mode === 'forming' && this.since > 0.35) this.mode = 'on';
      this.lag.reach += (10 * k - this.lag.reach) * Math.min(1, h * 4);
      this.lag.step(h, pivot.x, pivot.y);
      const lx = this.lag.x - pivot.x;
      const ly = this.lag.y - pivot.y;
      // Lean: a hat's top trails behind the motion; a tie's tail swings behind it.
      const lean = this.hang === 'face' ? 0 : (this.hang === 'top' ? 1 : -1) * (lx / k) * 0.025;
      const target = tilt * (this.hang === 'face' ? 0.4 : 0.9) + clamp(lean, -0.3, 0.3);
      this.spin += (220 * (target - this.angle) - 12 * this.spin) * h;
      this.angle += this.spin * h;
      const settle = this.hang === 'face' ? 0.35 : 1;
      return {
        x: pivot.x + lx * settle,
        y: pivot.y + ly * settle,
        angle: this.angle,
        sx: squash.sx * (1 - clamp(ly / k, -6, 6) * 0.012),
        sy: squash.sy * (1 + clamp(ly / k, -6, 6) * 0.02),
        alpha: this.mode === 'forming' ? clamp(this.since / 0.35, 0, 1) : 1,
        attached: true,
      };
    }

    if (this.mode === 'fading') {
      if (this.since > 0.3) {
        this.mode = 'forming';
        this.since = 0;
        this.lag.ready = false;
        this.angle = 0;
        this.spin = 0;
      }
      return { x: this.x, y: this.y, angle: this.rot, sx: 1, sy: 1, alpha: 1 - clamp(this.since / 0.3, 0, 1), attached: false };
    }

    // Flying or resting: a little rigid thing under gravity.
    if (this.mode === 'flying') {
      this.vy += GRAVITY * k * h;
      this.x += this.vx * h;
      this.y += this.vy * h;
      this.rot += this.av * h;
      const b = world.bounds;
      if (this.x < b.left + 8 * k) {
        this.x = b.left + 8 * k;
        this.vx = Math.abs(this.vx) * 0.4;
      } else if (this.x > b.right - 8 * k) {
        this.x = b.right - 8 * k;
        this.vx = -Math.abs(this.vx) * 0.4;
      }
      if (this.y < b.top) this.vy = Math.abs(this.vy) * 0.3;
      // Bounce off the sides of solids it isn't above.
      for (const s of world.solids) {
        if (this.y > s.top + 2 && this.y < s.bottom && this.x > s.left - 4 * k && this.x < s.right + 4 * k) {
          this.x = this.vx > 0 ? s.left - 4 * k : s.right + 4 * k;
          this.vx *= -0.4;
        }
      }
      const floor = floorAt(world, this.x, this.y - this.vy * h - 1);
      if (this.y >= floor) {
        this.y = floor;
        if (Math.abs(this.vy) > 160 * k) {
          this.vy *= -0.38; // a bounce
          this.vx *= 0.7;
          this.av *= 0.6;
        } else {
          this.vy = 0;
          this.vx *= 0.8;
          this.av = 0;
          // Settle flat (or upside down) onto the surface.
          const flat = Math.round(this.rot / Math.PI) * Math.PI;
          this.rot += (flat - this.rot) * Math.min(1, h * 10);
          if (Math.abs(this.vx) < 20 * k && Math.abs(flat - this.rot) < 0.05) {
            this.rot = flat;
            this.mode = 'resting';
            this.since = 0;
          }
        }
      }
    } else {
      // Resting: stay on its surface, even if the message box moves.
      const floor = floorAt(world, this.x, this.y - 2);
      if (floor > this.y + 1) {
        this.mode = 'flying';
        this.vx = 0;
        this.vy = 0;
      } else this.y = floor;
    }
    return { x: this.x, y: this.y, angle: this.rot, sx: 1, sy: 1, alpha: 1, attached: false };
  }
}

// ── Bits: rain, sweat, sparks ───────────────────────────────────────────
export type BitKind = 'drop' | 'spark';
export interface Bit {
  kind: BitKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  age: number;
  life: number;
  /** Landed: 0 while falling; then it lies there and crumbles. */
  landed: boolean;
  /** Running off the body's surface, this way. */
  sliding: number;
}

export class Bits {
  list: Bit[] = [];
  emit(kind: BitKind, x: number, y: number, vx: number, vy: number, color: string) {
    if (this.list.length > 60) return;
    this.list.push({ kind, x, y, vx, vy, color, age: 0, life: kind === 'spark' ? 0.35 + Math.random() * 0.2 : 1.6, landed: false, sliding: 0 });
  }
  step(h: number, world: World, body: SoftBody, cell: number, k: number) {
    const occupied = (x: number, y: number) => body.cells.has(Math.floor(y / cell) * 100003 + Math.floor(x / cell));
    for (let i = this.list.length - 1; i >= 0; i--) {
      const q = this.list[i];
      q.age += h;
      if (q.age > q.life + (q.landed ? 0.9 : 0)) {
        this.list.splice(i, 1);
        continue;
      }
      if (q.landed) continue;
      if (q.kind === 'spark') {
        q.vy += GRAVITY * 0.7 * k * h;
        q.x += q.vx * h;
        q.y += q.vy * h;
        continue;
      }
      // Drops: fall; land on the body and run off its sides; splat on surfaces.
      if (q.sliding) {
        q.x += q.sliding * 70 * k * h;
        if (occupied(q.x, q.y + cell * 0.5)) {
          let n = 0;
          while (occupied(q.x, q.y) && n++ < 4) q.y -= cell * 0.5;
        } else {
          q.sliding = 0; // off the edge: fall again
          q.vy = 0;
          q.vx = Math.sign(q.x - body.center.x) * 30 * k;
        }
        continue;
      }
      q.vy += GRAVITY * k * h;
      q.x += q.vx * h;
      q.y += q.vy * h;
      if (q.vy > 0 && occupied(q.x, q.y)) {
        // Hit the body: sit on top and run off toward the nearer side.
        let n = 0;
        while (occupied(q.x, q.y) && n++ < 4) q.y -= cell * 0.5;
        q.sliding = q.x < body.center.x ? -1 : 1;
        q.vy = 0;
        continue;
      }
      const floor = floorAt(world, q.x, q.y - q.vy * h - 1);
      if (q.y >= floor) {
        q.y = floor - 1;
        q.landed = true;
        q.age = q.life; // start the splat-and-crumble
      }
    }
  }
}

// ── Boxes: solid little props ───────────────────────────────────────────
export interface Box {
  id: string;
  x: number; // centre
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  angle: number;
  av: number;
  color: string;
  grounded: boolean;
  /** 1 = solid; going down to 0 it crumbles away block by block. */
  alpha: number;
  dying: boolean;
}

export class Boxes {
  list: Box[] = [];
  get(id: string) {
    return this.list.find((b) => b.id === id);
  }
  add(id: string, x: number, y: number, w: number, h: number, color: string) {
    const b: Box = { id, x, y, w, h, vx: 0, vy: 0, angle: 0, av: 0, color, grounded: false, alpha: 0, dying: false };
    this.list.push(b);
    return b;
  }
  /** Crumble everything away (the job is over). */
  clear() {
    for (const b of this.list) b.dying = true;
  }
  /** The resting boxes, as solids the body bumps into. */
  solids(): Rect[] {
    return this.list.filter((b) => b.grounded && !b.dying && b.alpha > 0.5).map((b) => ({ left: b.x - b.w / 2, top: b.y - b.h / 2, right: b.x + b.w / 2, bottom: b.y + b.h / 2 }));
  }
  step(h: number, world: World, body: SoftBody, k: number) {
    const bb = body.bbox();
    for (let i = this.list.length - 1; i >= 0; i--) {
      const b = this.list[i];
      b.alpha = b.dying ? b.alpha - h / 0.35 : Math.min(1, b.alpha + h / 0.25);
      if (b.dying && b.alpha <= 0) {
        this.list.splice(i, 1);
        continue;
      }
      b.vy += GRAVITY * k * h;
      b.x += b.vx * h;
      b.y += b.vy * h;
      b.angle += b.av * h;
      b.grounded = false;
      // Floor: the surface under it, or the top of another box.
      let floor = floorAt(world, b.x, b.y + b.h / 2 - b.vy * h - 1, b.w / 2);
      for (const o of this.list) {
        if (o === b || o.dying) continue;
        if (Math.abs(o.x - b.x) < (o.w + b.w) / 2 - 2 && o.y > b.y) floor = Math.min(floor, o.y - o.h / 2);
      }
      if (b.y + b.h / 2 >= floor) {
        b.y = floor - b.h / 2;
        if (b.vy > 220 * k) {
          b.vy *= -0.25;
          b.av *= 0.5;
        } else {
          b.vy = 0;
          b.grounded = true;
        }
        b.vx *= 0.82;
      }
      if (b.grounded) {
        // Tip over onto a side, then lie still.
        const flat = Math.round(b.angle / (Math.PI / 2)) * (Math.PI / 2);
        b.av *= 0.85;
        b.angle += (flat - b.angle) * Math.min(1, h * 8);
      }
      // Walls of the pane, and the body itself.
      const w = world.bounds;
      if (b.x - b.w / 2 < w.left) {
        b.x = w.left + b.w / 2;
        b.vx = Math.abs(b.vx) * 0.3;
      } else if (b.x + b.w / 2 > w.right) {
        b.x = w.right - b.w / 2;
        b.vx = -Math.abs(b.vx) * 0.3;
      }
      if (!b.grounded && b.y + b.h / 2 > bb.top && b.y - b.h / 2 < bb.bottom && b.x + b.w / 2 > bb.left && b.x - b.w / 2 < bb.right) {
        // Bumped the bot: pushed out the way it came.
        b.vx = (b.x < body.center.x ? -1 : 1) * Math.max(40 * k, Math.abs(b.vx) * 0.5);
      }
    }
  }
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}
