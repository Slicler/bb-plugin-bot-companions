// bot-companions — the bot that owns a chat lives in that chat as a little
// pixel-block liquid body (see softbody.ts). It sits by the message box and
// chills: watches the box while you type, thinks while the chat is thinking,
// and talks while it replies. It falls and splats under gravity, can be
// grabbed anywhere and hangs from that spot like a water balloon, swinging
// around your cursor, and sheds the odd bit that falls, sticks and crumbles.
// Where it comes to rest after you move it is remembered per chat.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { definePluginApp, experimental_useSidebarThreads, useRpc } from '@get-bb/plugin-sdk/app';
import type { Bot, Friend, Work, rpcContract } from './server';
import { GridLayer, type LayerOptions } from './grid';
import { Bits, Boxes, Floater, Gear, type GearPose } from './fx';
import { sprite, drawAccessory, accessoryFor, drawBits, drawBody, drawBoxes, drawDrops, drawFace, drawMini, drawTank, choreSize, gearHang, gearPivot, restParticles, PASTEL, PIXEL, BUSY, WORK_BUSY, screenScale, view, type AccessoryChoice, type Busy, type Expression, type Mood } from './sprites';
import { SoftBody, type World } from './softbody';
import './style.css';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const STEP = 1 / 180; // fixed physics step
const SPACING = 11.5; // particle spacing in px (about 25% fewer particles than 10)

// ── Power ───────────────────────────────────────────────────────────────
// The sprites only ever draw solid blocks, so each frame is recorded first
// and the canvas is touched only when the blocks actually change. Most idle
// frames change nothing (the breath is far smaller than a block), so the GPU
// gets no new texture at all. The canvas is also only as big as the
// companion, not the whole window.
type Op = number | string;
class FrameRecorder {
  ops: Op[] = [];
  left = Infinity;
  top = Infinity;
  right = -Infinity;
  bottom = -Infinity;
  private scale = 1;
  // An optional squash/shift applied to everything drawn while it is set
  // (puddle nap, stretch, peek-a-boo), and a floor below which nothing shows.
  private warp: { ox: number; oy: number; sx: number; sy: number; dx: number; dy: number } | null = null;
  private clipY: number | null = null;
  setWarp(w: { ox: number; oy: number; sx: number; sy: number; dx: number; dy: number } | null, clipY: number | null = null) {
    this.warp = w;
    this.clipY = clipY;
  }
  private map(x: number, y: number, w: number, h: number): [number, number, number, number] | null {
    const v = this.warp;
    if (v) {
      x = v.ox + (x - v.ox) * v.sx + v.dx;
      y = v.oy + (y - v.oy) * v.sy + v.dy;
      w *= v.sx;
      h *= v.sy;
    }
    if (this.clipY !== null) {
      if (y >= this.clipY) return null;
      if (y + h > this.clipY) h = this.clipY - y;
    }
    return [x, y, w, h];
  }
  reset(scale: number) {
    this.ops.length = 0;
    this.warp = null;
    this.clipY = null;
    this.layer = null;
    this.scale = scale;
    this.left = this.top = Infinity;
    this.right = this.bottom = -Infinity;
  }
  getTransform() {
    return { a: this.scale } as DOMMatrix;
  }
  set fillStyle(v: string) {
    if (this.layer) this.layer.color = v;
    else this.ops.push('s', v);
  }
  set globalAlpha(v: number) {
    if (this.layer) this.layer.alpha = v;
    else this.ops.push('a', v);
  }
  // Grid layers: everything drawn while one is open lands on the body's block grid (see grid.ts).
  private layer: GridLayer | null = null;
  beginLayer(o: LayerOptions) {
    const v = this.warp;
    let xf = o.xf ?? null;
    if (v) {
      // Compose the squash/shift warp after the layer's own transform.
      const X = xf ?? { ox: 0, oy: 0, a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
      xf = {
        ox: X.ox,
        oy: X.oy,
        a: v.sx * X.a,
        b: v.sx * X.b,
        c: v.sy * X.c,
        d: v.sy * X.d,
        tx: v.ox + v.sx * (X.ox + X.tx - v.ox) + v.dx - X.ox,
        ty: v.oy + v.sy * (X.oy + X.ty - v.oy) + v.dy - X.oy,
      };
    }
    this.layer = new GridLayer({ ...o, xf });
  }
  endLayer() {
    const l = this.layer;
    if (!l) return;
    this.layer = null;
    let last = '';
    for (const [color, x, y, w, h0] of l.flush()) {
      let h = h0;
      if (this.clipY !== null) {
        if (y >= this.clipY) continue;
        if (y + h > this.clipY) h = this.clipY - y;
      }
      if (color !== last) this.ops.push('s', (last = color));
      this.ops.push('R', x, y, w, h);
      this.grow(x, y, w, h);
    }
  }
  beginPath() {
    if (!this.layer) this.ops.push('b');
  }
  fill() {
    if (!this.layer) this.ops.push('f');
  }
  rect(x: number, y: number, w: number, h: number) {
    if (this.layer) return this.layer.rect(x, y, w, h);
    const m = this.map(x, y, w, h);
    if (!m) return;
    this.ops.push('r', ...m);
    this.grow(...m);
  }
  fillRect(x: number, y: number, w: number, h: number) {
    if (this.layer) return this.layer.rect(x, y, w, h);
    const m = this.map(x, y, w, h);
    if (!m) return;
    this.ops.push('R', ...m);
    this.grow(...m);
  }
  private grow(x: number, y: number, w: number, h: number) {
    this.left = Math.min(this.left, x);
    this.top = Math.min(this.top, y);
    this.right = Math.max(this.right, x + w);
    this.bottom = Math.max(this.bottom, y + h);
  }
  same(other: Op[]) {
    const a = this.ops;
    if (a.length !== other.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== other[i]) return false;
    return true;
  }
  replay(ctx: CanvasRenderingContext2D) {
    const o = this.ops;
    for (let i = 0; i < o.length; ) {
      switch (o[i++]) {
        case 's': ctx.fillStyle = o[i++] as string; break;
        case 'a': ctx.globalAlpha = o[i++] as number; break;
        case 'b': ctx.beginPath(); break;
        case 'f': ctx.fill(); break;
        case 'r': ctx.rect(o[i++] as number, o[i++] as number, o[i++] as number, o[i++] as number); break;
        case 'R': ctx.fillRect(o[i++] as number, o[i++] as number, o[i++] as number, o[i++] as number); break;
      }
    }
    ctx.globalAlpha = 1;
  }
}
// Canvas edges snap to this many device pixels, so small moves don't resize it.
const TILE = 64;

// One switch for every bot character: the chat companions and the animated
// sidebar avatars. Per device, so energy can be compared on each machine.
// Set OFF_ON_HOST to true to start with them off on the machine that runs bb
// (it shows bb at localhost) and on everywhere else, e.g. to save power on a
// server that nobody sits at. A saved choice always wins.
// They're also off on every device while a rest plugin flags html[data-bb-resting].
const OFF_ON_HOST = false;
const OFF_KEY = 'bot-characters-off';
const RESTING_ATTR = 'data-bb-resting';
const isHost = () => ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(location.hostname);
const readChoice = (): boolean => {
  try {
    const v = localStorage.getItem(OFF_KEY);
    return v === null ? OFF_ON_HOST && isHost() : v === 'true';
  } catch {
    return OFF_ON_HOST && isHost();
  }
};
const isResting = () => document.documentElement.hasAttribute(RESTING_ATTR);
const readOff = () => readChoice() || isResting();
const offListeners = new Set<() => void>();
const subscribeOff = (l: () => void) => {
  offListeners.add(l);
  const onStorage = (e: StorageEvent) => e.key === OFF_KEY && l();
  window.addEventListener('storage', onStorage);
  const rest = new MutationObserver(l);
  rest.observe(document.documentElement, { attributes: true, attributeFilter: [RESTING_ATTR] });
  return () => {
    offListeners.delete(l);
    window.removeEventListener('storage', onStorage);
    rest.disconnect();
  };
};
const setOff = (v: boolean) => {
  try {
    localStorage.setItem(OFF_KEY, String(v));
  } catch {
    // Private mode.
  }
  offListeners.forEach((l) => l());
};

// Accessory choices are device-local, like companion visibility and placement.
const ACCESSORY_KEY = 'bot-companions-accessory-choices';
const ACCESSORIES: { value: AccessoryChoice; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'none', label: 'None' },
  { value: 'hardhat', label: 'Hard hat' },
  { value: 'tie', label: 'Tie' },
  { value: 'bell', label: 'Bell' },
  { value: 'beret', label: 'Beret' },
  { value: 'headphones', label: 'Headphones' },
  { value: 'earbuds', label: 'White earbuds' },
  { value: 'glasses', label: 'Glasses' },
  { value: 'antenna', label: 'Antenna' },
  { value: 'sprout', label: 'Sprout' },
  { value: 'bow', label: 'Bow' },
  { value: 'play', label: 'Play button' },
];
const accessoryListeners = new Set<() => void>();
const accessorySnapshot = () => {
  try {
    return localStorage.getItem(ACCESSORY_KEY) ?? '{}';
  } catch {
    return '{}';
  }
};
const subscribeAccessories = (listener: () => void) => {
  accessoryListeners.add(listener);
  const onStorage = (e: StorageEvent) => e.key === ACCESSORY_KEY && listener();
  window.addEventListener('storage', onStorage);
  return () => {
    accessoryListeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
};
function accessoryChoiceFor(id: string, snapshot = accessorySnapshot()): AccessoryChoice {
  try {
    const value = JSON.parse(snapshot)?.[id];
    return ACCESSORIES.some((choice) => choice.value === value) ? value : 'auto';
  } catch {
    return 'auto';
  }
}
function setAccessoryChoice(id: string, value: AccessoryChoice) {
  try {
    const choices = JSON.parse(accessorySnapshot()) as Record<string, AccessoryChoice>;
    if (value === 'auto') delete choices[id];
    else choices[id] = value;
    localStorage.setItem(ACCESSORY_KEY, JSON.stringify(choices));
  } catch {
    // Private mode.
  }
  accessoryListeners.forEach((listener) => listener());
}

// Personality: how runny each kind of bot is. All of them are liquid in
// motion and only hold their true form at rest; nothing bounces.
function tuningFor(bot: Bot, k: number) {
  const shape = bot.avatar.shape;
  return {
    gravity: 1400 * k, // lengths shrink with the body, so gravity does too (same feel, smaller)
    softness: shape === 'cloud' ? 0.85 : shape === 'triangle' ? 0.55 : 0.7,
    firmness: 0.3,
    stretch: 0.5,
    friction: 0.5,
    bounce: 0,
    tearDistance: 30 * k,
  };
}

// ── Home slots: the mobile bots bar and the sidebar ────────────────────────────────────────────────
// On a phone the Mobile plugin shows a bar of bot faces. The companion jumps
// out of its bot's slot when the chat opens and dives back in when you leave;
// data-bc-out on the slot hides the face there while the companion is out.

// The same goes for the sidebar, on any screen size: the Mobile plugin draws a
// pixel face in each bot row (.sc-side-face). The first slot actually on
// screen wins, so on a phone that's the bar, and on a desktop the sidebar
// (when it's open).
function barSlot(botId: string): HTMLElement | null {
  const id = CSS.escape(botId);
  // A phone's sidebar is a drawer that stays in the page while closed; use it only while open.
  const drawer = matchMedia('(max-width: 767px)').matches && !document.querySelector('[data-testid="sidebar-mobile-backdrop"][data-state="open"]');
  const bar = document.querySelector<HTMLElement>(`.sc-bar-item[data-bot-id="${id}"]`);
  if (bar || drawer) return bar;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(`.sc-bar-item[data-bot-id="${id}"], .sc-side-face[data-bot-id="${id}"]`))) {
    const r = el.getBoundingClientRect();
    if (r.width && r.height && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight) return el;
  }
  return null;
}

let outTokens = 0;
function markIn(slot: HTMLElement, token: string) {
  if (slot.getAttribute('data-bc-out') === token) slot.removeAttribute('data-bc-out');
}

/** Throw the body from `from` so it peaks well above `to` and comes down on it. */
function launch(body: SoftBody, from: { x: number; y: number }, to: { x: number; y: number }, gravity: number, k: number, extra = 0) {
  body.wake();
  const peak = Math.min(from.y, to.y) - (110 + extra) * k;
  const flight0 = Math.sqrt((2 * (from.y - peak)) / gravity);
  // Air drag eats roughly a fifth of the climb, so throw harder than the drag-free answer.
  const vy = -Math.sqrt(2 * gravity * (from.y - peak)) * 1.15;
  const flight = flight0 + Math.sqrt((2 * Math.max(0, to.y - peak)) / gravity);
  const vx = ((to.x - from.x) / flight) * 1.15;
  for (const p of body.particles) {
    p.vx = vx;
    p.vy = vy;
  }
}

/** Carry the whole body sideways a little without disturbing how it moves. */
function walkBody(body: SoftBody, dx: number) {
  body.wake();
  body.frame.cx += dx;
  body.faceAt.x += dx;
  for (const p of body.particles) {
    p.x += dx;
    p.gx += dx;
  }
}

/** Shift the whole body by (dx, dy), stopped. */
function moveBody(body: SoftBody, dx: number, dy: number) {
  body.wake();
  body.frame.cx += dx;
  body.frame.cy += dy;
  body.faceAt.x += dx;
  body.faceAt.y += dy;
  for (const p of body.particles) {
    p.x += dx;
    p.y += dy;
    p.gx += dx;
    p.gy += dy;
    p.vx = 0;
    p.vy = 0;
  }
}

/**
 * A quick hop from where the companion stands back into its own slot. The bar
 * reflows while it flies (name pills grow and shrink as the chat changes), so
 * it finds its slot by bot id and re-aims at the face there every frame.
 */
function diveHome(bot: Bot, box: { left: number; top: number; right: number; bottom: number }, token: string) {
  const size = Math.max(24, box.right - box.left);
  const img = document.createElement('img');
  img.src = sprite(bot);
  img.alt = '';
  img.setAttribute('aria-hidden', 'true');
  Object.assign(img.style, {
    position: 'fixed', left: '0', top: '0', width: `${size}px`, height: `${size}px`,
    imageRendering: 'pixelated', pointerEvents: 'none', zIndex: '45', transformOrigin: '50% 50%',
  });
  document.body.appendChild(img);
  const from = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
  let to = from;
  const DURATION = 520;
  const start = performance.now();
  const finish = () => {
    img.remove();
    const slot = barSlot(bot.id);
    if (slot) markIn(slot, token);
  };
  const frame = (now: number) => {
    const slot = barSlot(bot.id);
    const face = slot?.querySelector('svg') ?? slot;
    if (face) {
      const r = face.getBoundingClientRect();
      // The face is shrunk while its companion is out; its centre is still the target.
      if (r.width || r.height) to = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    const t = Math.min(1, (now - start) / DURATION);
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2; // ease in-out
    // A quadratic arc over the top, ending on wherever the slot is now.
    const cx = (from.x + to.x) / 2;
    const cy = Math.min(from.y, to.y) - 90;
    const x = (1 - e) ** 2 * from.x + 2 * (1 - e) * e * cx + e * e * to.x;
    const y = (1 - e) ** 2 * from.y + 2 * (1 - e) * e * cy + e * e * to.y;
    const scale = 1 + (30 / size - 1) * e;
    const squash = t < 0.15 ? 0.85 : t < 0.5 ? 1.1 : 1;
    img.style.transform = `translate(${x - size / 2}px, ${y - size / 2}px) scale(${scale}) scaleY(${squash})`;
    if (t < 1 && img.isConnected) requestAnimationFrame(frame);
    else finish();
  };
  requestAnimationFrame(frame);
}

// ── Trying animations ───────────────────────────────────────────────────────
// Buttons in the Bot characters panel play one on every companion on screen.
interface Trick { id: string; label: string; ms: number }
const TRICKS: { title: string; items: Trick[] }[] = [
  { title: 'Working', items: [
    { id: 'thinking', label: 'Thinking', ms: 4000 },
    { id: 'talking', label: 'Talking', ms: 4000 },
    { id: 'bulb', label: 'Lightbulb', ms: 1400 },
    { id: 'run', label: 'Command', ms: 4000 },
    { id: 'read', label: 'Reading', ms: 4000 },
    { id: 'tool', label: 'Gears', ms: 4000 },
  ] },
  { title: 'Busywork', items: [
    { id: 'cube', label: "Rubik's cube", ms: 5600 },
    { id: 'matrix', label: 'Matrix', ms: 6000 },
    { id: 'tank', label: 'Spice tank', ms: 7000 },
    { id: 'joystick', label: 'Joystick', ms: 5500 },
    { id: 'hammer', label: 'Forging', ms: 6300 },
    { id: 'build', label: 'Blocks', ms: 5500 },
    { id: 'pace', label: 'Pacing', ms: 7500 },
    { id: 'scroll', label: 'Scroll', ms: 4200 },
    { id: 'type', label: 'Typing', ms: 4000 },
  ] },
  { title: 'Reactions', items: [
    { id: 'needs', label: 'Needs you', ms: 4000 },
    { id: 'done', label: 'Finished', ms: 2800 },
    { id: 'failed', label: 'Failed', ms: 3500 },
    { id: 'rain', label: 'Rain cloud', ms: 5000 },
    { id: 'sweat', label: 'Sweat', ms: 5000 },
    { id: 'hearts', label: 'Heart eyes', ms: 3500 },
    { id: 'tower', label: 'Bot tower', ms: 5000 },
  ] },
  { title: 'Play', items: [
    { id: 'bubble', label: 'Bubblegum', ms: 3100 },
    { id: 'peek', label: 'Peek-a-boo', ms: 4100 },
    { id: 'knock', label: 'Fling', ms: 6000 },
    { id: 'dizzy', label: 'Dizzy', ms: 3000 },
    { id: 'sleeping', label: 'Puddle nap', ms: 7000 },
    { id: 'stretch', label: 'Stretch', ms: 1500 },
  ] },
];
const trick = { now: null as string | null, all: false, timer: 0, listeners: new Set<() => void>() };
const trickSnapshot = () => (trick.all ? 'all:' : '') + (trick.now ?? '');
const subscribeTricks = (l: () => void) => {
  trick.listeners.add(l);
  return () => void trick.listeners.delete(l);
};
/** Play these one after another; an empty list stops. */
function playTricks(queue: Trick[], all = false, delay = 0) {
  window.clearTimeout(trick.timer);
  const [next, ...rest] = queue;
  trick.now = delay ? null : next?.id ?? null;
  trick.all = all && !!next;
  // A short rest between two, so one clears before the next starts.
  if (next) trick.timer = window.setTimeout(() => {
    if (delay) return playTricks(queue, all);
    trick.now = null;
    if (rest.length) playTricks(rest, all, 500);
    else playTricks([]);
  }, delay || next.ms);
  trick.listeners.forEach((l) => l());
}

// ── Per-bot size ─────────────────────────────────────────────────────────────
const TOUR = ['talking', 'bulb', 'hammer', 'build', 'pace', 'scroll', 'type', 'cube', 'matrix', 'tank', 'joystick', 'sweat', 'rain', 'failed', 'tower', 'hearts', 'dizzy', 'bubble', 'peek', 'chase', 'sleeping', 'stretch'];
const SIZE_KEY = 'bc-size-';
const clampSize = (n: number) => Math.min(2.2, Math.max(0.5, n));
function readBotSize(botId: string): number {
  try {
    const n = Number(localStorage.getItem(SIZE_KEY + botId));
    return n > 0 ? clampSize(n) : 1;
  } catch {
    return 1;
  }
}
function saveBotSize(botId: string, n: number) {
  try {
    if (Math.abs(n - 1) < 0.02) localStorage.removeItem(SIZE_KEY + botId);
    else localStorage.setItem(SIZE_KEY + botId, n.toFixed(3));
  } catch {
    // Private mode: the size lasts until the page reloads.
  }
}

function Companion({ threadId, projectId }: { threadId: string; projectId: string | null }) {
  const rpc = useRpc<typeof rpcContract>();
  const off = useSyncExternalStore(subscribeOff, readOff);
  const accessoryState = useSyncExternalStore(subscribeAccessories, accessorySnapshot);
  const [bot, setBot] = useState<Bot | null>(null);
  const accessory = bot ? accessoryChoiceFor(bot.id, accessoryState) : 'auto';
  // Size follows the screen: full on desktop, smaller on tablets and phones.
  const [scale, setScale] = useState(screenScale);
  useEffect(() => {
    let timer = 0;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setScale(screenScale()), 200);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.clearTimeout(timer);
    };
  }, []);
  // Your size for this bot (scroll over it, or pinch it), on top of the screen size. Saved per bot.
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const size = bot ? sizes[bot.id] ?? readBotSize(bot.id) : 1;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  // A resize rebuilds the body; this carries it over in place instead of diving home and jumping out again.
  const carry = useRef<{ x: number; bottom: number; half: number; size: number; perch: number | null; out: { slot: HTMLElement; token: string } | null } | null>(null);
  const [shown, setShown] = useState(() => {
    try {
      return localStorage.getItem('bot-companions-hidden') !== 'true';
    } catch {
      return true;
    }
  });
  const anchor = useRef<HTMLButtonElement>(null);
  const actor = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const input = useRef<{ down: boolean; x: number; y: number; startX: number; startY: number; t: number; moved: boolean; greet: number; reset: boolean; drop: boolean }>({
    down: false, x: 0, y: 0, startX: 0, startY: 0, t: 0, moved: false, greet: 0, reset: false, drop: false,
  });
  const bodyRef = useRef<SoftBody | null>(null);
  // Is the chat working right now? (Thinking vs. talking is read from the
  // page: talking while new reply text is appearing.)
  const { threads } = experimental_useSidebarThreads();
  const status = threads.find((t) => t.id === threadId)?.status;
  const busy = useRef(false);
  busy.current = status === 'starting' || status === 'active';
  // What the sidebar knows: a question waiting for you, sub-threads at work, who else is busy.
  const info = useRef({ pending: false, helpers: 0, busyIds: new Set<string>() });
  const isLive = (t: { status: string }) => t.status === 'starting' || t.status === 'active';
  info.current = {
    pending: !!threads.find((t) => t.id === threadId)?.hasPendingInteraction,
    helpers: threads.filter((t) => t.parentThreadId === threadId && isLive(t)).length,
    busyIds: new Set(threads.filter(isLive).map((t) => t.id)),
  };
  const friendsRef = useRef<Friend[]>([]);
  const refreshPose = useRef<(() => void) | null>(null);
  const needsInput = info.current.pending;
  // Native thread status stays live even when animation and tool polling sleep.
  useEffect(() => { refreshPose.current?.(); }, [status, needsInput]);

  useEffect(() => {
    if (off) return;
    let live = true, shared = false, generation = 0;
    let timer = 0;
    const show = (value: Bot | null) => setBot(old => JSON.stringify(old) === JSON.stringify(value) ? old : value);
    const refresh = () => {
      if (shared || document.hidden) return;
      const seq = ++generation;
      rpc.call('owner', { threadId, projectId }).then(
        v => { if (live && generation === seq) show(v); }, () => {},
      );
      rpc.call('bots', {}).then(
        v => { if (live && generation === seq) friendsRef.current = v; }, () => {},
      );
      timer = window.setTimeout(refresh, 15_000);
    };
    type Roster = {
      bots: Bot[];
      threadBindings: { threadId: string; botId: string }[];
      projectOwners: { projectId: string; botId: string }[];
    };
    const receive = (event: Event) => {
      const data = (event as CustomEvent<Roster>).detail;
      if (!data?.bots || !data.threadBindings || !data.projectOwners) return;
      shared = true;
      generation++;
      clearTimeout(timer);
      const { bots, threadBindings, projectOwners } = data;
      const id = threadBindings.find(t => t.threadId === threadId)?.botId
        ?? bots.find(b => b.mainThreadId === threadId)?.id
        ?? projectOwners.find(p => p.projectId === projectId)?.botId;
      friendsRef.current = bots.map(({ id, name, avatar, mainThreadId }) => ({
        id, name, color: avatar.color, shape: avatar.shape, mainThreadId,
      }));
      const owner = bots.find(b => b.id === id);
      show(owner ? { id: owner.id, name: owner.name, avatar: owner.avatar, mainThreadId: owner.mainThreadId } : null);
    };
    const connect = () => {
      clearTimeout(timer);
      shared = false;
      if (document.hidden) return;
      window.dispatchEvent(new Event('sc:roster:read:v1'));
      // Allow Mobile's initial read to finish. Standalone installs keep their RPC path.
      if (!shared) timer = window.setTimeout(refresh, 350);
    };
    window.addEventListener('sc:roster:v1', receive);
    window.addEventListener('sc:roster:offline:v1', connect);
    document.addEventListener('visibilitychange', connect);
    connect();
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener('sc:roster:v1', receive);
      window.removeEventListener('sc:roster:offline:v1', connect);
      document.removeEventListener('visibilitychange', connect);
    };
  }, [rpc, threadId, projectId, off]);

  useEffect(() => {
    if (!bot || !shown || off) return;
    const k = scale * size;
    view.k = k;
    const spacing = SPACING * k;
    const tune = tuningFor(bot, k);
    const key = 'bc-place-' + threadId;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const canvas = document.createElement('canvas');
    canvas.className = 'bc-trail';
    canvas.dataset.thread = threadId;
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d')!;
    const rec = new FrameRecorder();
    let shownOps: Op[] = [];
    let place = '';
    let actorBox = '';
    let nextWork = 0;
    let asleep = false;
    let raf = 0;
    let nap = 0;
    let last = 0;
    let acc = 0;
    let nextMeasure = 0;
    let world: World | null = null;
    // Recovery hops temporarily cross the composer before landing on top.
    let launching = 0;
    let perch: number | null = null;
    let perchAt = -Infinity;
    let entranceAt = -Infinity;
    let glance: Animation | undefined;
    let awaitingEntrance = false;
    let lastLayout = '';
    let quietUntil = 0;
    let spoke = false;
    let launchTo = { x: 0, y: 0 };
    let tries = 0;
    let stuckSince = 0;
    let out: { slot: HTMLElement; token: string } | null = null;
    let home = { x: 0, y: 0 };
    // Idle expressions: every several seconds it glances, widens, squints or
    // smiles for a moment, and blinks at random intervals.
    let expr: Expression = 'base';
    let exprUntil = 0;
    let nextExpr = performance.now() + 4000 + Math.random() * 4000;
    let nextBlink = performance.now() + 2500 + Math.random() * 4000;
    let blinkUntil = 0;
    const IDLE_EXPRESSIONS: Expression[] = ['lookL', 'lookR', 'lookUp', 'wide', 'narrow', 'happy', 'dot'];
    let typedAt = 0;
    let caret: { x: number; y: number } | null = null;
    let grewAt = 0;
    let watched: Element | null = null;
    // The message box grows and shrinks as you click in and type: re-measure
    // on the very next frame so the body never sits inside a box that moved.
    let boxed: Element | null = null;
    const boxWatcher = new ResizeObserver(() => {
      nextMeasure = 0;
      if (asleep) refreshPose.current?.();
    });
    let forced: string | null = null;
    // What the agent is doing (running, reading, searching...), asked of the
    // backend about once a second and only while the chat is working.
    let work: { kind: Work | null; until: number } = { kind: null, until: 0 };
    const live = { failed: 0, context: null as number | null, queued: 0, demo: null as string | null };
    let outcome: { at: number; turn: 'ok' | 'failed' | 'interrupted' | 'none' } | null = null;
    let asking = false;
    const askWork = () => {
      if (!busy.current || !document.hasFocus() || document.hidden || document.documentElement.hasAttribute('data-calm') || asking) return;
      asking = true;
      rpc.call('activity', { threadId }).then(
        (v) => {
          asking = false;
          live.failed = v.failed;
          live.queued = v.queued;
          live.demo = v.demo;
          if (v.context !== null) live.context = v.context;
          if (v.kind !== 'none') work = { kind: v.kind, until: performance.now() + 1850 };
        },
        () => {
          asking = false;
        },
      );
    };
    let nextActivity = performance.now() + 1500;
    // Seed once on the first focused frame, including idle chats.
    let seeded = false;
    const seed = () => rpc.call('activity', { threadId }).then(
      (v) => {
        if (v.context !== null) live.context = v.context;
      },
      () => {},
    );
    let prevBusy = busy.current;
    let prevMood: Mood = 'idle';
    let lastActive = performance.now();
    let wakeUntil = 0;
    let nextHop = 0;
    let nextShake = 0;
    let lastStress = 0;
    let reliefUntil = 0;
    let lastQueued = 0;
    let chewUntil = 0;
    // Antics (picked from the Bot antics previews, 2026-12-03).
    const rand = (a: number, b: number) => a + Math.random() * (b - a);
    let bubbleAt = 0; // bubblegum, now and then when idle
    let nextBubble = performance.now() + rand(240000, 540000);
    let peekAt = 0; // peek-a-boo behind the message box, now and then when idle
    let nextPeek = performance.now() + rand(180000, 420000);
    let bulbUntil = 0; // a lightbulb the moment thinking turns into writing
    let bulbTurn = false;
    let prevAwake: Mood = 'idle';
    let flung = false; // flung in an extreme way: dizzy when it lands
    let tossed = false; // any other throw or fall from your hand: wheee, then a grin
    let releasedAt = -Infinity;
    let grinUntil = 0;
    const shakes: number[] = []; // times the held bot's direction flipped
    let hand = { x: 0, y: 0, dx: 0, dy: 0 };
    let dizzyUntil = 0;
    let heartsUntil = 0; // you said thanks
    let lastDraft = '';
    let workKind: Work | null = null; // busywork through a long command
    let chore: Busy | null = null;
    let choreFromWork = false; // it belongs to a search, the web or an edit
    // Physics for everything around the bot (fx.ts).
    const floater = new Floater();
    const bits = new Bits();
    const boxes = new Boxes();
    let gear: Gear | null = null;
    let gearKind: string | null = null;
    let gearPose: GearPose | null = null;
    let nextFetch = 0;
    let knockAt = -Infinity;
    let lastChoreSince = -1;
    let choreAnchorX = 0;
    let buildCycle = -1;
    let knockedCycle = -1;
    let busyReach: { x: number; y: number } | null = null;
    let busySince = 0;
    let busyNext = Math.floor(Math.random() * BUSY.length);
    let paceWait = 0;
    let paceLevel = 0; // 0..1, up on its feet
    let walked = 0; // distance, for the stride
    let tankLevel = 0; // 0..1, the Navigator's tank forming around it
    let tankSize = { hw: 0, h: 0 };
    let paceDir = 1;
    let paceHome = 0;
    let workSince = 0;
    let lookAt = 0; // cursor chase
    let nextChase = 0;
    let chaseHops = 0;
    let puddle = 0; // 0..1, melting into a nap
    const THANKS = /\b(thanks|thank you|thank u|thx|ty|tysm|appreciate it|cheers)\b/i;
    const arrived = new Map<string, number>();
    // Watch the reply grow without reading the whole transcript: only the nodes
    // that were added or removed are measured, and only while the chat is working.
    const watcher = new MutationObserver((records) => {
      if (asleep || !busy.current) return;
      let grown = 0;
      for (const m of records) {
        if (m.type === 'characterData') grown += (m.target.nodeValue?.length ?? 0) - (m.oldValue?.length ?? 0);
        else {
          m.addedNodes.forEach((n) => (grown += n.textContent?.length ?? 0));
          m.removedNodes.forEach((n) => (grown -= n.textContent?.length ?? 0));
        }
      }
      if (grown > 2) grewAt = performance.now();
    });
    const onType = (e: Event) => {
      const t = e.target instanceof Element ? e.target : null;
      const box = t?.closest('[data-promptbox]');
      if (!box || !anchor.current?.closest('[data-split-pane-id], main')?.contains(box)) return;
      typedAt = performance.now();
      const sel = window.getSelection();
      const r = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
      const b = box.getBoundingClientRect();
      caret = r && r.width + r.height > 0 ? { x: r.right, y: r.top + r.height / 2 } : { x: b.left + 40, y: b.top + 24 };
    };
    document.addEventListener('input', onType, true);
    document.addEventListener('keyup', onType, true);
    // Kinetic scroll energy stays inside this companion's own pane and uses
    // the existing collision world, so a flick cannot bypass the composer.
    const scrollPositions = new WeakMap<Element, { top: number; at: number }>();
    let scrollIntent = 0;
    const onScrollIntent = (e: Event) => { if (e.target instanceof Element && e.target.closest('[data-thread-window]')) scrollIntent = performance.now(); };
    document.addEventListener('wheel', onScrollIntent, { capture: true, passive: true });
    document.addEventListener('touchmove', onScrollIntent, { capture: true, passive: true });
    let scrollKick = 0;
    let scrollAt = 0;
    const onScroll = (event: Event) => {
      const el = event.target;
      if (!(el instanceof HTMLElement) || !el.closest('[data-thread-window]') || !anchor.current?.closest('[data-split-pane-id]')?.contains(el)) return;
      const now = performance.now(), last = scrollPositions.get(el);
      scrollPositions.set(el, { top: el.scrollTop, at: now });
      if (now - scrollIntent > 1500 || !last || now - last.at > 200 || !document.documentElement.hasAttribute('data-kinetic') || reduced.matches || document.documentElement.hasAttribute('data-calm')) return;
      const speed = (el.scrollTop - last.top) / Math.max(16, now - last.at);
      if (Math.abs(speed) > .6) { scrollKick = Math.max(-1, Math.min(1, speed / 5)); scrollAt = now; }
    };
    document.addEventListener('scroll', onScroll, true);
    let settleSince = 0;
    let wasMoved = false;
    let look: { x: number; y: number } | null = null;
    const onLook = (e: PointerEvent) => {
      look = { x: e.clientX, y: e.clientY };
      lookAt = performance.now();
    };
    window.addEventListener('pointermove', onLook, { passive: true });

    const spawn = (at: { x: number; y: number }) => {
      bodyRef.current = new SoftBody(restParticles(bot.avatar.shape, spacing, k), at, spacing, tune);
    };
    const saved = (): { u: number; v: number; perch?: number } | null => {
      try {
        const p = JSON.parse(localStorage.getItem(key) || 'null');
        return p && Number.isFinite(p.u) && Number.isFinite(p.v) ? p : null;
      } catch {
        return null;
      }
    };

    const requestFrame = () => {
      nap = 0;
      raf = requestAnimationFrame(loop);
    };
    // At most one frame is outstanding, including during a focus/visibility pair.
    const resume = () => {
      cancelAnimationFrame(raf);
      clearTimeout(nap);
      asleep = document.hidden || !document.hasFocus();
      nextMeasure = nextWork = 0;
      last = performance.now();
      if (!document.hidden) requestFrame();
    };
    const pause = () => {
      asleep = true;
      cancelAnimationFrame(raf);
      clearTimeout(nap);
      watcher.disconnect();
      watched = null;
      // A partially completed entrance must not leave the actor invisible.
      if (!document.hidden && (!place || awaitingEntrance)) resume();
    };
    const visibility = () => document.hidden ? pause() : resume();
    const loop = (now: number) => {
      if (document.hidden) return;
      asleep = !document.hasFocus();
      const calm = document.documentElement.hasAttribute('data-calm');
      const still = asleep || reduced.matches || bot.avatar.motion === 'still' || calm;
      const due = now >= nextWork - 1;
      const interval = 1000 / (still && !input.current.down ? 12 : 60);
      if (due) nextWork = now - nextWork >= interval ? now + interval : nextWork + interval;
      // In a background window draw once on a real status/geometry change.
      if (!asleep) {
        const delay = calm ? 250 : nextWork - performance.now() - 10;
        if (delay > 1 && still) nap = window.setTimeout(requestFrame, delay);
        else requestFrame();
      }
      const btn = actor.current;
      if (!btn || !anchor.current || !due) return;
      if (!asleep && !calm && !seeded) {
        seeded = true;
        nextActivity = now + 1500;
        if (busy.current) askWork();
        else void seed();
      } else if (!asleep && busy.current && now >= nextActivity) {
        nextActivity = now + 1500;
        askWork();
      }
      const dt = asleep ? 0 : Math.min(0.05, (now - last) / 1000 || 0);
      last = now;

      // Measure the chat pane and the message box a few times a second.
      if (now > nextMeasure) {
        nextMeasure = now + 150;
        const pane = anchor.current.closest('[data-split-pane-id]') ?? anchor.current.closest('main');
        const r = pane?.getBoundingClientRect();
        if (!r || r.width < 120 || r.height < 200) {
          btn.style.display = 'none';
          return;
        }
        const composerEl = pane?.querySelector('[data-promptbox]') ?? null;
        if (composerEl !== boxed) {
          boxWatcher.disconnect();
          boxed = composerEl;
          if (composerEl) boxWatcher.observe(composerEl);
        }
        const composer = composerEl?.getBoundingClientRect();
        // A sent message clears the draft: a thank-you gets heart eyes.
        const editor = composerEl?.querySelector<HTMLElement>('textarea, [contenteditable="true"]') ?? null;
        const draft = editor ? (editor instanceof HTMLTextAreaElement ? editor.value : editor.textContent ?? '') : '';
        if (lastDraft.trim() && !draft.trim() && THANKS.test(lastDraft) && performance.now() - typedAt < 8000) heartsUntil = performance.now() + 3500;
        lastDraft = draft;
        // Bottom padding is space other plugins reserve (the mobile bots bar), not floor.
        const floor = Math.min(innerHeight, r.bottom - (parseFloat(getComputedStyle(pane!).paddingBottom) || 0));
        // Watch the reply text grow, to tell talking from thinking.
        const thread = asleep ? null : pane?.querySelector('[data-thread-window]') ?? null;
        if (thread !== watched) {
          watcher.disconnect();
          watched = thread;
          if (thread) watcher.observe(thread, { childList: true, characterData: true, characterDataOldValue: true, subtree: true });
        }
        // localStorage 'bc-debug-mood' forces a mood, for screenshots and testing.
        try {
          forced = localStorage.getItem('bc-debug-mood') ?? trick.now ?? (busy.current ? live.demo : null);
          // 'tour' plays every antic in turn, 4.5 s each (for demos and recordings).
          if (forced === 'tour') forced = TOUR[Math.floor(performance.now() / 4500) % TOUR.length];
        } catch {
          forced = trick.now;
        }
        world = {
          bounds: { left: Math.max(0, r.left) + 4, top: Math.max(0, r.top) + 52, right: Math.min(innerWidth, r.right) - 4, bottom: floor - 2 },
          solids: composer ? [{ left: composer.left, top: composer.top, right: composer.right, bottom: composer.bottom }] : [],
        };
        const layout = JSON.stringify(world);
        if (layout !== lastLayout) {
          bodyRef.current?.wake();
          lastLayout = layout;
        }
        home = composer ? { x: composer.left + 70 * k, y: composer.top - 60 * k } : { x: r.left + 80 * k, y: floor - 80 * k };
        btn.style.display = 'block';
        const carried = carry.current;
        if (!bodyRef.current && carried) {
          carry.current = null;
          perch = carried.perch;
          // Grow or shrink where it stood, feet on the same spot.
          spawn({ x: carried.x, y: carried.bottom - carried.half * (size / carried.size) });
          out = carried.out;
        }
        if (!bodyRef.current) {
          const p = saved();
          const b = world.bounds;
          let to = p ? { x: b.left + p.u * (b.right - b.left), y: b.top + p.v * (b.bottom - b.top) - 20 } : home;
          // Never aim at a spot under or inside the message box.
          const box = world.solids[0];
          if (box && to.y > box.top - 30 * k && to.x > box.left && to.x < box.right) to = home;
          const slot = barSlot(bot.id);
          const sr = slot?.getBoundingClientRect();
          if (box && typeof p?.perch === 'number' && Number.isFinite(p.perch)) {
            perch = clamp(p.perch, 0, 1);
            to = { x: box.left + perch * (box.right - box.left), y: home.y };
          }
          spawn(to);
          if (box && (!p || perch !== null)) {
            const arriving = bodyRef.current!;
            moveBody(arriving, 0, box.top - spacing * 0.45 - arriving.bbox().bottom);
          }
          if (slot && sr?.width && !still) {
            const eyes = slot.querySelector('.sc-pixel-eyes');
            const dir = Math.sign(to.x - sr.left - sr.width / 2);
            glance = eyes?.animate([{ translate: '0' }, { translate: `${dir * 0.65}px 0` }], { duration: 190, fill: 'forwards' });
            entranceAt = now;
            awaitingEntrance = true;
            out = { slot, token: String(++outTokens) };
          }
        }
      }
      const body = bodyRef.current;
      if (!body || !world) return;
      if (asleep && awaitingEntrance) entranceAt = -Infinity;
      const ui = input.current;
      if (out && awaitingEntrance && now - entranceAt >= 190) {
        awaitingEntrance = false;
        out.slot.setAttribute('data-bc-out', out.token);
      }
      const ledge = world.solids[0];
      if (!ledge || (ui.down && ui.moved) || ui.reset) perch = null;
      if (ui.drop) {
        ui.drop = false;
        const bounds = body.bbox();
        if (ledge && ui.x >= ledge.left && ui.x <= ledge.right &&
            Math.abs(bounds.bottom - ledge.top) < 32 * k && Math.hypot(body.velocity().vx, body.velocity().vy) < 500 * k) {
          perch = clamp((body.center.x - ledge.left) / Math.max(1, ledge.right - ledge.left), 0, 1);
          perchAt = now;
          wasMoved = true;
        }
      }
      if (perch !== null && ledge && !ui.down) {
        const bounds = body.bbox();
        const half = Math.min((bounds.right - bounds.left) / 2, (ledge.right - ledge.left) / 2);
        const x = clamp(ledge.left + perch * (ledge.right - ledge.left), ledge.left + half, ledge.right - half);
        const dx = x - body.center.x;
        const dy = ledge.top - spacing * 0.45 - bounds.bottom;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || now === perchAt) moveBody(body, dx, dy);
      }
      if (scrollKick && !still && !body.held && !ui.down && !launching && now - scrollAt < 160) {
        perch = null;
        body.wake();
        for (const particle of body.particles) {
          particle.vx = Math.max(-220, Math.min(220, particle.vx + scrollKick * 65));
          particle.vy = Math.max(-420, particle.vy - Math.abs(scrollKick) * (body.grounded ? 320 : 18));
        }
        scrollKick = 0;
      }

      if (ui.reset) {
        ui.reset = false;
        try {
          localStorage.removeItem(key);
        } catch {
          // Private mode.
        }
        spawn({ x: home.x, y: home.y - 80 });
      }

      // Mood: what the chat (and you) are doing right now.
      const isBusy = busy.current;
      // A turn ending: ask once how it went, then react for a moment.
      if (prevBusy && !isBusy) {
        if (spoke) quietUntil = now + 2800;
        outcome = { at: now, turn: 'none' };
        const mine = outcome;
        if (!asleep) rpc.call('activity', { threadId }).then(
          (v) => {
            mine.turn = v.turn;
            if (v.context !== null) live.context = v.context;
          },
          () => {},
        );
        live.queued = 0;
        live.failed = 0;
        work = { kind: null, until: 0 };
      } else if (!prevBusy && isBusy) {
        outcome = null;
        spoke = false;
        quietUntil = 0;
      }
      prevBusy = isBusy;
      const stress = forced === 'rain' ? 2 : isBusy ? Math.min(3, live.failed) : 0;
      if (lastStress > 0 && stress === 0 && isBusy) reliefUntil = now + 1400;
      lastStress = stress;
      if (live.queued < lastQueued) chewUntil = now + 800;
      lastQueued = live.queued;
      const pending = info.current.pending;
      const forcedWork = forced === 'run' || forced === 'read' || forced === 'tool' ? forced : null;
      const working = isBusy && now < work.until;
      const ended = outcome && now - outcome.at < 2800 ? outcome.turn : 'none';
      // Mood: what the chat (and you) are doing right now.
      const awake: Mood = forced === 'thinking' || forced === 'talking' || forced === 'failed' || forced === 'done' || forced === 'needs' ? forced : forcedWork ? 'working' : forced === 'bubble' || forced === 'peek' ? 'idle' : body.held
        ? 'held'
        : pending
          ? 'needs'
          : working
            ? 'working'
            : isBusy && now - grewAt < 600
              ? 'talking'
              : isBusy
                ? 'thinking'
                : ended === 'ok'
                  ? 'done'
                  : ended === 'failed'
                    ? 'failed'
                    : now - typedAt < 1500
                      ? 'watching'
                      : 'idle';
      // After a while with nothing going on it dozes off (sooner at night).
      if (awake !== 'idle' || ui.down || now < ui.greet) lastActive = now;
      const hour = new Date().getHours();
      const mood: Mood = forced === 'sleeping' ? 'sleeping' : awake === 'idle' && now - lastActive > (hour >= 23 || hour < 6 ? 120000 : 360000) ? 'sleeping' : awake;
      if (mood === 'talking' && isBusy) spoke = true;
      const handoff = (now < quietUntil || forced === 'handoff') && !pending && !body.held && ended !== 'failed' && ended !== 'interrupted';
      if (prevMood === 'sleeping' && mood !== 'sleeping') wakeUntil = now + 1400;
      // Lightbulb: the first time a turn goes from thinking to writing.
      if (!isBusy) bulbTurn = false;
      if (prevAwake === 'thinking' && awake === 'talking' && !bulbTurn && !still) {
        bulbTurn = true;
        bulbUntil = now + 1500;
      }
      prevAwake = awake;
      if (mood !== prevMood) {
        if (mood === 'done' && !handoff && perch === null && !still) body.impulse(0, -340 * k);
        prevMood = mood;
      }
      if (mood === 'needs' && perch === null && !still && now >= nextHop && body.grounded) {
        body.impulse(0, -260 * k);
        nextHop = now + 1500;
      }
      if (mood === 'working' && stress >= 3 && now >= nextShake) {
        body.impulse((Math.random() - 0.5) * 160 * k, -60 * k);
        nextShake = now + 900;
      }
      // Friends nearby: sub-threads of this chat and other bots that are busy right now.
      const guests = forced === 'tower' ? friendsRef.current.filter((f) => f.id !== bot.id).slice(0, 3) : isBusy || pending ? friendsRef.current.filter((f) => f.id !== bot.id && f.mainThreadId && info.current.busyIds.has(f.mainThreadId)).slice(0, 3) : [];
      const helpers = Math.min(3, info.current.helpers);
      // Talking: a syllable rhythm (two beating waves) drives the mouth and
      // a little pulse through the body.
      const talk = mood === 'talking' ? Math.max(0, Math.sin(now / 85) * 0.6 + Math.sin(now / 211) * 0.5 + 0.15) : 0;
      // Life at rest is a slow, shallow breath (about one every 6 s).
      const breath = Math.sin(now / 950);
      body.restScale = still
        ? 1
        : 1 + (mood === 'idle' || mood === 'watching' ? 0.01 : 0.016) * breath + Math.min(1, talk) * 0.05 + (mood === 'working' ? 0.018 * Math.sin(now / 130) : 0);
      if (!still) {
        if (mood === 'failed') body.restScale *= 0.94;
        else if (mood === 'sleeping') body.restScale = 1 + 0.025 * Math.sin(now / 1500);
        else if (now < wakeUntil) body.restScale += 0.05;
      }
      const v = body.velocity();
      const speed = Math.hypot(v.vx, v.vy);
      if (now < ui.greet) {
        body.restScale += 0.06; // a happy little swell when tapped
      }
      // Expression timing (idle only; other moods set their own faces).
      if (now > nextBlink) {
        blinkUntil = now + 140;
        nextBlink = now + 2500 + Math.random() * 5500;
      }
      if (mood !== 'idle') {
        expr = 'base';
        nextExpr = Math.max(nextExpr, now + 2500);
      } else if (expr !== 'base' && now > exprUntil) {
        expr = 'base';
        nextExpr = now + 4000 + Math.random() * 6000;
      } else if (expr === 'base' && now > nextExpr && !still) {
        expr = IDLE_EXPRESSIONS[Math.floor(Math.random() * IDLE_EXPRESSIONS.length)];
        exprUntil = now + 1200 + Math.random() * 2200;
      }
      if (now < ui.greet) expr = 'happy';
      if (now < wakeUntil) expr = now < wakeUntil - 500 ? 'blink' : 'wide';

      // ── Antics ──
      const idleNow = mood === 'idle' && !handoff && (perch === null || forced === 'bubble' || forced === 'peek') && !still && !ui.down && !body.held && !launching;
      const msgTop = world.solids[0];
      // Bubblegum.
      if (bubbleAt && (now - bubbleAt > 3400 || !idleNow)) bubbleAt = 0;
      if (!bubbleAt && idleNow && body.grounded && now > nextBubble) {
        bubbleAt = now;
        nextBubble = now + rand(240000, 540000);
      } else if (!idleNow) nextBubble = Math.max(nextBubble, now + 60000);
      const gum = bubbleAt ? (now - bubbleAt) / 3400 : null;
      // Peek-a-boo: sink behind the message box, peek out, duck, come back up.
      if (peekAt && !idleNow) peekAt = 0;
      if (!peekAt && idleNow && body.grounded && !bubbleAt && now > nextPeek) {
        peekAt = now;
        nextPeek = now + rand(180000, 420000);
      } else if (!idleNow) nextPeek = Math.max(nextPeek, now + 60000);
      let depth = 0;
      if (peekAt) {
        const p = (now - peekAt) / 4400;
        const e = (x: number) => x * x * (3 - 2 * x);
        depth = p < 0.16 ? e(p / 0.16) : p < 0.3 ? 1 : p < 0.4 ? 1 - 0.5 * e((p - 0.3) / 0.1) : p < 0.66 ? 0.5 : p < 0.72 ? 0.5 + 0.5 * e((p - 0.66) / 0.06) : p < 0.8 ? 1 : p < 1 ? 1 - e((p - 0.8) / 0.2) : 0;
        if (p >= 1) peekAt = 0;
        if (p > 0.42 && p < 0.66) expr = p < 0.54 ? 'lookL' : 'lookR';
      }
      // Cursor chase: hop after a pointer that moves close by, a few hops at a time.
      if (idleNow && perch === null && body.grounded && look && now - lookAt < 1200 && now > nextChase && !peekAt) {
        const dx = look.x - body.center.x;
        const dy = look.y - body.center.y;
        // Stay on the surface it's on: along the top of the message box, or on the floor beside it.
        const solid = world.solids[0];
        const cb = body.bbox();
        const half = (cb.right - cb.left) / 2;
        const nx = body.center.x + Math.sign(dx) * 45 * k;
        const onTop = !!solid && cb.bottom <= solid.top + 8 * k;
        const fits = !solid || (onTop ? nx - half > solid.left && nx + half < solid.right : nx + half < solid.left - 4 * k || nx - half > solid.right + 4 * k);
        if (fits && Math.abs(dx) > 46 * k && Math.abs(dx) < 200 * k && Math.abs(dy) < 160 * k) {
          body.impulse(Math.sign(dx) * 150 * k, -220 * k);
          nextChase = now + 650;
          if (++chaseHops >= 4) {
            chaseHops = 0;
            nextChase = now + 20000;
          }
        }
      }
      // Dizzy after a hard throw.
      // Dizzy only after something extreme from you: a hard shake while held, or a very
      // fast throw. Ordinary throws and falls are fun: wheee in the air, a grin on landing.
      if (body.held || ui.down) {
        const mx = ui.x - hand.x;
        const my = ui.y - hand.y;
        if (Math.hypot(mx, my) > 10 * k) {
          if ((mx * hand.dx + my * hand.dy) < 0) shakes.push(now); // reversed direction
          hand = { x: ui.x, y: ui.y, dx: mx, dy: my };
        }
        while (shakes.length && now - shakes[0] > 1600) shakes.shift();
        flung = shakes.length >= 6;
        if (flung && gear && !still) gear.knock(v.vx, v.vy, k);
        tossed = true;
        releasedAt = now;
      } else if (!launching && now - releasedAt < 2500) {
        if (!body.grounded) {
          if (now - releasedAt < 300 && speed > 1700 * k) {
            flung = true;
            if (gear && !still) gear.knock(v.vx, v.vy, k);
          }
        } else if (now - releasedAt > 120 && (flung || tossed)) {
          if (flung && !still) dizzyUntil = now + 2600;
          else grinUntil = now + 900;
          flung = tossed = false;
          shakes.length = 0;
        }
      } else {
        flung = tossed = false;
        shakes.length = 0;
      }
      const wheee = tossed && !body.held && !ui.down && !body.grounded && !still;
      // Track how long the current kind of work has been running.
      if (!isBusy || work.kind !== workKind) {
        workKind = isBusy ? work.kind : null;
        workSince = now;
      }
      // Searches, the web and edits have their own animation straight away; a command gets
      // busywork once it has been running a while, a different job each time.
      const forcedBusy = forced && (BUSY as readonly string[]).includes(forced) ? (forced as Busy) : forced === 'chore' ? BUSY[Math.floor(now / 4500) % BUSY.length] : null;
      const ownBusy = mood === 'working' && !forcedWork && work.kind ? WORK_BUSY[work.kind] : undefined;
      // Quick steps come and go in a blink, so once started it plays for a few seconds.
      const keepBusy = chore && !forced && choreFromWork && (mood === 'working' || mood === 'thinking') && now - busySince < 4000 ? chore : null;
      const nextBusy: Busy | null = forcedBusy ?? keepBusy ?? (forced ? null : ownBusy) ?? (!forced && mood === 'working' && !forcedWork && work.kind === 'run' && now - workSince > 6000 ? (choreFromWork ? null : chore) ?? BUSY[busyNext] : null);
      if (nextBusy !== chore) {
        if (nextBusy && !forcedBusy && !chore) busyNext = (busyNext + 1 + Math.floor(Math.random() * (BUSY.length - 1))) % BUSY.length;
        chore = nextBusy;
        choreFromWork = !!nextBusy && !forcedBusy && nextBusy === ownBusy;
        busySince = now;
      }
      // Busywork goes on whichever side has room: away from the message box and the window edge.
      let choreSide: 1 | -1 = 1;
      if (chore) {
        const solid = world.solids[0];
        const cb = body.bbox();
        const room = (chore === 'matrix' ? 92 : chore === 'hammer' ? 100 : chore === 'joystick' ? 80 : 70) * k;
        const blockedR = innerWidth - cb.right < room || (!!solid && cb.bottom > solid.top + 8 * k && cb.right <= solid.left + 4 * k && solid.left - cb.right < room);
        const blockedL = cb.left < room || (!!solid && cb.bottom > solid.top + 8 * k && cb.left >= solid.right - 4 * k && cb.left - solid.right < room);
        if (blockedR && !blockedL) choreSide = -1;
      }
      // Busywork props are real objects: they drop in, rest, get knocked over and crumble.
      if (busySince !== lastChoreSince) {
        lastChoreSince = busySince;
        boxes.clear();
        buildCycle = knockedCycle = -1;
        if (chore) {
          const cb = body.bbox();
          const S = choreSize(k);
          choreAnchorX = choreSide > 0 ? cb.right + 22 * k : cb.left - 22 * k;
          if (chore === 'hammer') boxes.add(choreSide > 0 ? 'anvil' : 'anvil-left', choreSide > 0 ? cb.right + S.anvil.reach : cb.left - S.anvil.reach, cb.top, S.anvil.w, S.anvil.h, '#7d8a85');
        }
      }
      busyReach = null;
      if (chore === 'build' && !still) {
        // Stack three blocks, wobble, knock them over, let them crumble, again.
        const S = choreSize(k);
        const t = (now - busySince) % 5600;
        const cyc = Math.floor((now - busySince) / 5600);
        if (cyc !== buildCycle) {
          buildCycle = cyc;
          boxes.clear();
        }
        const ids = [0, 1, 2].map((i) => `b${cyc}-${i}`);
        ids.forEach((id, i) => {
          const at = 400 + i * 700;
          const prev = i ? boxes.get(ids[i - 1]) : null;
          const y = prev ? prev.y - prev.h / 2 - S.block / 2 - 18 * k : body.bbox().top;
          if (t >= at - 260 && t < at + 60) busyReach = { x: choreAnchorX, y };
          if (t >= at && !boxes.get(id)) boxes.add(id, choreAnchorX, y, S.block, S.block, PASTEL[i]);
        });
        const base = boxes.get(ids[0]);
        if (t >= 3150 && t < 3450 && base) busyReach = { x: base.x, y: base.y };
        if (t >= 3400 && knockedCycle !== cyc) {
          knockedCycle = cyc;
          ids.forEach((id, i) => {
            const b = boxes.get(id);
            if (!b) return;
            b.vx = choreSide * (120 + i * 80) * k;
            b.vy = -(100 + i * 90) * k;
            b.av = choreSide * (3 + i * 2);
          });
        }
        if (t >= 4900) boxes.clear();
      }
      // Pacing: a steady walk back and forth, stopping to think at each end, then back home.
      const free = body.grounded && !body.held && !ui.down && !still && !launching;
      if (!paceHome && chore === 'pace' && free) {
        paceHome = body.center.x;
        paceWait = now + 350;
      }
      if (body.held || ui.down || ui.reset) paceHome = 0;
      let walking = 0;
      if (paceHome && free && (chore === 'pace' || !chore)) {
        const off = body.center.x - paceHome;
        if (chore !== 'pace') {
          if (Math.abs(off) < 2 * k) paceHome = 0;
          else paceDir = off > 0 ? -1 : 1;
        }
        if (paceHome && now > paceWait) {
          let dx = paceDir * 62 * k * dt;
          if (chore !== 'pace') dx = Math.sign(dx) * Math.min(Math.abs(dx), Math.abs(off));
          const solid = world.solids[0];
          const cb = body.bbox();
          const half = (cb.right - cb.left) / 2;
          const nx = body.center.x + dx;
          const onTop = !!solid && cb.bottom <= solid.top + 8 * k;
          const inside = nx - half > world.bounds.left + 2 && nx + half < world.bounds.right - 2;
          const fits = inside && (!solid || (onTop ? nx - half > solid.left && nx + half < solid.right : nx + half < solid.left - 4 * k || nx - half > solid.right + 4 * k));
          if (!fits && chore !== 'pace') paceHome = 0; // can't get back there: stay put
          else if (!fits || (chore === 'pace' && off * paceDir > 62 * k)) {
            paceDir = paceDir > 0 ? -1 : 1;
            paceWait = now + 650;
          } else {
            walking = dx;
            walked += Math.abs(dx);
            if (perch !== null && solid) perch = clamp(perch + dx / Math.max(1, solid.right - solid.left), 0, 1);
            else walkBody(body, dx);
          }
        }
      }
      paceLevel = clamp(paceLevel + (paceHome && free && (chore === 'pace' || !chore) ? dt / 0.25 : -dt / 0.2), 0, 1);
      // The Navigator's tank forms around it (and crumbles when something else needs the room).
      const inTank = chore === 'tank' && !still && !body.held && !ui.down && stress < 2 && now >= dizzyUntil && now >= heartsUntil;
      if (inTank && tankLevel === 0) {
        const cb = body.bbox();
        tankSize = { hw: (cb.right - cb.left) / 2, h: cb.bottom - cb.top };
      }
      tankLevel = clamp(tankLevel + (inTank ? dt / 0.6 : -dt / 0.3), 0, 1);
      // Puddle nap: melt while asleep.
      puddle += ((mood === 'sleeping' && !still ? 1 : 0) - puddle) * Math.min(1, dt * 2.2);
      if (puddle < 0.002) puddle = 0;
      // localStorage 'bc-debug-mood' can also force an antic, for screenshots and testing.
      if (forced === 'bubble' && !bubbleAt) bubbleAt = now;
      if (forced === 'peek' && !peekAt) peekAt = now;
      if (forced === 'bulb' && now > bulbUntil + 700) bulbUntil = now + 1500;
      if (forced === 'hearts') heartsUntil = now + 500;
      if (forced === 'dizzy') dizzyUntil = now + 500;
      // Demo: a hard toss that knocks the accessory off, then the fetch.
      if (forced !== 'knock') knockAt = -Infinity;
      else if ((!gear || gear.mode === 'on') && body.grounded && now - knockAt > 9000) {
        knockAt = now;
        const dir = Math.random() < 0.5 ? -1 : 1;
        body.impulse(dir * 160 * k, -520 * k);
        gear?.knock(dir * 300 * k, -400 * k, k);
        dizzyUntil = now + 2600;
      }
      if (forced === 'stretch' && now > wakeUntil + 900) wakeUntil = now + 1400;
      const stretch = now < wakeUntil && !still ? Math.sin(Math.PI * Math.min(1, (1400 - (wakeUntil - now)) / 1400)) : 0;

      // Physics at a fixed step, however fast the screen refreshes.
      // Bound catch-up after a slow frame.
      acc = Math.min(acc + dt, STEP * 10);
      const msgBox = world.solids[0];
      if (launching) {
        const box = body.bbox();
        const ground = msgBox?.top ?? world.bounds.bottom;
        const falling = body.particles.reduce((v, p) => v + p.vy, 0) / body.particles.length > 0;
        if (box.bottom < ground - 1 && box.top > world.bounds.top) {
          // Cleared the message box: ordinary physics from here, so it lands on top.
          launching = 0;
        } else if (now > launching || (falling && box.bottom > ground + 4 && (box.top + box.bottom) / 2 > ground)) {
          // Came back down short: hop again, higher, and after a few tries just set it on top.
          const at = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
          if (++tries <= 3 && now <= launching) launch(body, at, launchTo, tune.gravity, k, tries * 50);
          else {
            const bottom = Math.min(launchTo.y + (box.bottom - box.top) / 2, ground - 4);
            moveBody(body, launchTo.x - at.x, bottom - box.bottom);
            launching = 0;
          }
        }
      } else if (msgBox && !body.held && !ui.down) {
        // Stuck under (or inside) the message box: after a moment, hop back out on top.
        const box = body.bbox();
        const cx = (box.left + box.right) / 2;
        // Overlapping it at all counts: the box tends to squeeze it out into the gap at its side.
        const under = (box.top + box.bottom) / 2 > msgBox.top + 4 && box.right > msgBox.left && box.left < msgBox.right;
        if (!under) stuckSince = 0;
        else if (!stuckSince) stuckSince = now;
        else if (now - stuckSince > 350) {
          stuckSince = 0;
          launchTo = home;
          tries = 0;
          launch(body, { x: cx, y: (box.top + box.bottom) / 2 }, home, tune.gravity, k);
          launching = now + 2500;
        }
      }
      // Mid-jump it may be below the floor or crossing the message box, so neither stops it,
      // but the bottom of the screen always does.
      const stepWorld: World = launching ? { bounds: { ...world.bounds, bottom: innerHeight - 2 }, solids: [] } : world;
      const stage: World = launching ? { bounds: { ...world.bounds, bottom: innerHeight }, solids: [] } : world;
      // Resting busywork props are solid for the body, the hat and the rain too.
      const propSolids = boxes.solids();
      const fxWorld: World = propSolids.length ? { bounds: stepWorld.bounds, solids: [...stepWorld.solids, ...propSolids] } : stepWorld;
      const kindNow = accessoryFor(bot, accessory);
      if (kindNow !== gearKind) {
        gearKind = kindNow;
        gear = kindNow ? new Gear(gearHang(kindNow)) : null;
      }
      const cellPx = PIXEL * k;
      const resting = body.settled && !ui.down && !launching && now >= ui.greet && !boxes.list.length &&
        (mood === 'idle' || mood === 'watching' || mood === 'sleeping' || handoff);
      if (btn.dataset.physics !== (resting ? 'asleep' : 'awake')) btn.dataset.physics = resting ? 'asleep' : 'awake';
      while (acc >= STEP) {
        if (!resting) body.step(STEP, fxWorld);
        if (gear && kindNow) gearPose = gear.step(STEP, gearPivot(bot, kindNow, body), body, fxWorld, k);
        floater.step(STEP, body.faceAt.x, body.bbox().top, k);
        if (bits.list.length) bits.step(STEP, fxWorld, body, cellPx, k);
        if (boxes.list.length) boxes.step(STEP, stepWorld, body, k);
        acc -= STEP;
      }
      if (still) {
        body.drops.length = 0;
        bits.list.length = 0;
      }
      // Builder blocks wobble once the tower is up.
      if (chore === 'build') {
        const t = (now - busySince) % 5600;
        if (t > 2600 && t < 3400) boxes.list.forEach((b, i) => b.grounded && !b.dying && (b.angle = Math.sin(now / 70) * 0.05 * (i % 3)));
      }
      // Knocked-off gear: once the dizziness wears off, hop over and put it back on.
      if (gear && gear.mode === 'resting' && !body.held && !ui.down && body.grounded && !launching && now > dizzyUntil && now > nextFetch) {
        const w = gear.where;
        const cb = body.bbox();
        const dx = w.x - body.center.x;
        if (still || Math.abs(w.y - cb.bottom) > 24 * k || gear.restingFor > 8) gear.recall();
        else if (Math.abs(dx) < (cb.right - cb.left) / 2 + 6 * k) {
          gear.pickUp();
          body.impulse(0, -160 * k);
          nextFetch = now + 800;
        } else {
          body.impulse(Math.sign(dx) * Math.min(150, 60 + Math.abs(dx) / k) * k, -200 * k);
          nextFetch = now + 650;
        }
      }

      // Remember where it settles after you've moved it.
      if (ui.down && ui.moved) wasMoved = true;
      if (wasMoved && !body.held && body.grounded && speed < 8) {
        if (!settleSince) settleSince = now;
        if (now - settleSince > 500) {
          const b = world.bounds;
          const c = body.center;
          try {
            localStorage.setItem(key, JSON.stringify({ u: clamp((c.x - b.left) / (b.right - b.left), 0, 1), v: clamp((c.y - b.top) / (b.bottom - b.top), 0, 1), perch }));
          } catch {
            // Private mode.
          }
          wasMoved = false;
          settleSince = 0;
        }
      } else settleSince = 0;

      // Draw: drops, body, face — all on the same screen-fixed block grid.
      {
        const ratio = devicePixelRatio || 1;
        rec.reset(ratio);
        const r = rec as unknown as CanvasRenderingContext2D;
        if (body.drops.length) {
          rec.beginLayer({ cell: (PIXEL * k) / 2, shade: false });
          drawDrops(r, body.drops, bot.avatar.color);
          rec.endLayer();
        }
        if (boxes.list.length) drawBoxes(r, boxes.list);
        // Squash or shift the drawing (not the physics) for the nap, the stretch and peek-a-boo.
        const box0 = body.bbox();
        const sx = 1 + 0.5 * puddle - 0.18 * stretch;
        const settle = handoff && !still ? clamp(1 - (now - (quietUntil - 2800)) / 450, 0, 1) : 0;
        const breathing = resting && !still && !handoff ? breath * 0.012 : 0;
        const sy = 1 + breathing - 0.55 * puddle + 0.34 * stretch - 0.06 * settle;
        const entering = !still ? clamp(1 - (now - entranceAt - 190) / 450, 0, 1) : 0;
        const pullingUp = perch !== null && !still ? clamp(1 - (now - perchAt) / 360, 0, 1) : 0;
        if (perch !== null && ledge && tankLevel < 0.5 && paceLevel === 0) {
          const g = PIXEL * k / 2;
          r.fillStyle = bot.avatar.color;
          for (const side of [-1, 1]) {
            if (pullingUp > 0) {
              const handX = Math.round((body.center.x + side * (box0.right - box0.left) * 0.42) / g) * g;
              r.fillRect(handX - g, ledge.top - g, 2 * g, g);
            }
            const x = Math.round(body.center.x / g + side * 2) * g;
            const y = ledge.top - g;
            const length = (still ? 2 : 2 + Number(Math.sin(now / 420) * side > 0.5)) * g;
            r.fillRect(x, y, g, length);
            r.fillRect(x, y + length, 2 * g, g);
          }
        }
        const sink = Math.max(depth, entering, pullingUp * 0.38) * (box0.bottom - box0.top + 6 * k);
        // Floating: up off the floor of the tank, with a slow bob and sway.
        const afloat = tankLevel * tankLevel * (3 - 2 * tankLevel);
        const cell = (PIXEL * k) / 2;
        const stride = walked / (9 * k);
        const lift = afloat * (4.5 + 1.5 * Math.sin(now / 800)) * cell + paceLevel * (2 + (walking ? Math.abs(Math.sin(stride)) * 1.2 : 0)) * cell;
        const sway = afloat * Math.sin(now / 1250) * 2 * k;
        const tank = { cx: body.center.x, bottom: box0.bottom, ...tankSize };
        if (tankLevel > 0) drawTank(r, 'back', tank, now, tankLevel);
        if (paceLevel > 0.2) {
          // Two little feet, stepping in turn while it walks.
          const ground = Math.round(box0.bottom / cell) * cell;
          r.fillStyle = bot.avatar.color;
          for (const side of [-1, 1]) {
            const swing = walking ? Math.sin(stride + (side > 0 ? Math.PI : 0)) : 0;
            const up = walking && Math.cos(stride + (side > 0 ? Math.PI : 0)) * paceDir > 0.35 ? 1 : 0;
            const fx = Math.round(body.center.x / cell + side * 3.5 + swing * 2) * cell;
            r.fillRect(fx - cell, ground - (4 + up) * cell, 2 * cell, 4 * cell);
            r.fillRect(fx - (paceDir > 0 ? 1 : 2) * cell, ground - (1 + up) * cell, 3 * cell, cell);
          }
        }
        const warped = sx !== 1 || sy !== 1 || sink > 0 || lift > 0;
        const cx = body.center.x;
        // Peek-a-boo sinks into whatever it stands on: the message box or the floor.
        const clipY = sink > 0 ? box0.bottom : null;
        if (warped) rec.setWarp({ ox: cx, oy: box0.bottom, sx, sy, dx: sway, dy: sink - lift }, clipY);
        drawBody(r, body, bot.avatar.color, stage.solids, stretch, resting);
        // The face moves with the body but keeps its shape.
        if (warped) rec.setWarp({ ox: 0, oy: 0, sx: 1, sy: 1, dx: sway, dy: (box0.bottom + (body.center.y - box0.bottom) * sy + sink - lift) - body.center.y }, clipY);
        const gaze = handoff ? look ?? { x: cx, y: box0.top - 60 * k } : mood === 'watching' ? caret : look;
        drawFace(r, bot, body, { handoff, mood: handoff ? 'idle' : mood, expr: handoff ? 'base' : now < blinkUntil && mood !== 'held' ? 'blink' : expr, gaze, talk: Math.min(1, talk), now, work: mood === 'working' ? forcedWork ?? work.kind : null, stress, relief: now < reliefUntil, context: forced === 'sweat' ? 0.9 : live.context, queued: live.queued, chewing: now < chewUntil, waking: now < wakeUntil, accessory,
          wheee, grin: now < grinUntil && !still, humming: !still && ((isBusy && !pending && now - grewAt < 2500) || forced === 'talking'), bubble: gum, bulb: now < bulbUntil, hearts: now < heartsUntil && !still, busy: still ? null : chore, busySince, busySide: chore === 'pace' ? (paceDir as 1 | -1) : choreSide, gear: gearPose, float: floater.offset, boxes: boxes.list, busyReach, emit: (kind, x, y, vx, vy, c) => !still && bits.emit(kind, x, y, vx, vy, c), dizzy: now < dizzyUntil && mood !== 'needs', sleepy: puddle });
        rec.setWarp(null);
        if (tankLevel > 0) drawTank(r, 'front', tank, now, tankLevel);
        drawBits(r, bits.list);
        // Visitors walk in from the right; this chat's own sub-threads stand on the left.
        const room = world.bounds;
        const baseY = (world.solids[0]?.top ?? room.bottom) - 3;
        const present = new Set(guests.map((f) => f.id));
        for (const id of arrived.keys()) if (!present.has(id)) arrived.delete(id);
        guests.forEach((f, i) => {
          if (!arrived.has(f.id)) arrived.set(f.id, now);
          const since = now - (arrived.get(f.id) ?? now);
          const walk = Math.min(1, since / 1200);
          // Bot tower: busy friends stack up on each other and wobble together.
          const target = room.right - 24 * k;
          const climb = i === 0 ? 0 : Math.min(1, Math.max(0, (since - 1200) / 450));
          const wobble = still ? 0 : Math.sin(now / 420) * i * 2.5 * k;
          const x = target + (1 - walk) ** 2 * (room.right + 20 * k - target) + wobble * climb;
          const y = baseY - i * 36 * k * climb;
          drawMini(r, x, y, f.shape, f.color, k, now, i * 1.7, i === 0 && (walk < 1 || isBusy));
        });
        for (let i = 0; i < helpers; i++) drawMini(r, room.left + (24 + i * 30) * k, baseY, bot.avatar.shape, bot.avatar.color, k, now, i * 2.3, true);
        // Only the companion's own area, clipped to the pane, in device pixels.
        const b = stage.bounds;
        const L = Math.floor((Math.max(rec.left, b.left) * ratio) / TILE) * TILE;
        const T = Math.floor((Math.max(rec.top, b.top) * ratio) / TILE) * TILE;
        const R = Math.ceil((Math.min(rec.right, b.right) * ratio) / TILE) * TILE;
        const B = Math.ceil((Math.min(rec.bottom, b.bottom) * ratio) / TILE) * TILE;
        const w = Math.max(0, R - L);
        const h = Math.max(0, B - T);
        const where = `${L},${T},${w},${h},${ratio}`;
        if (where !== place || !rec.same(shownOps)) {
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
            canvas.style.width = `${w / ratio}px`;
            canvas.style.height = `${h / ratio}px`;
          }
          if (where !== place) canvas.style.transform = `translate(${L / ratio}px, ${T / ratio}px)`;
          place = where;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, w, h);
          ctx.setTransform(ratio, 0, 0, ratio, -L, -T);
          ctx.imageSmoothingEnabled = false;
          ctx.save();
          ctx.beginPath();
          ctx.rect(b.left, b.top, b.right - b.left, b.bottom - b.top);
          ctx.clip();
          rec.replay(ctx);
          ctx.restore();
          shownOps = rec.ops.slice();
          const drops = String(body.drops.length);
          if (canvas.dataset.drops !== drops) canvas.dataset.drops = drops;
        }
      }

      // Move the hit area without laying out the page on every physics tick.
      // Undo the scale for the label, which stays at its original text size.
      const box = body.bbox(PIXEL * k);
      const sx = (box.right - box.left) / 100;
      const sy = (box.bottom - box.top) / 100;
      const nextBox = `translate(${box.left}px, ${box.top}px) scale(${sx}, ${sy})`;
      if (nextBox !== actorBox) {
        actorBox = nextBox;
        btn.style.transform = nextBox;
        if (bubble.current) bubble.current.style.scale = `${1 / sx} ${1 / sy}`;
      }
      const pose = body.held ? 'held' : perch !== null ? 'perched' : body.grounded ? 'resting' : 'airborne';
      if (btn.dataset.pose !== pose) btn.dataset.pose = pose;
      if (bubble.current) {
        const greeting = now < ui.t + 1400 && !ui.moved && !ui.down;
        const text = greeting ? '♥' : bot.name;
        if (bubble.current.textContent !== text) bubble.current.textContent = text;
        if (bubble.current.dataset.visible !== String(greeting)) bubble.current.dataset.visible = String(greeting);
      }
    };
    refreshPose.current = () => { if (asleep && !document.hidden) resume(); };
    window.addEventListener('focus', resume);
    window.addEventListener('blur', pause);
    window.addEventListener('resize', refreshPose.current);
    document.addEventListener('visibilitychange', visibility);
    resume();
    return () => {
      window.removeEventListener('focus', resume);
      window.removeEventListener('blur', pause);
      window.removeEventListener('resize', refreshPose.current!);
      refreshPose.current = null;
      document.removeEventListener('visibilitychange', visibility);
      cancelAnimationFrame(raf);
      clearTimeout(nap);
      watcher.disconnect();
      boxWatcher.disconnect();
      window.removeEventListener('pointermove', onLook);
      document.removeEventListener('input', onType, true);
      document.removeEventListener('keyup', onType, true);
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('wheel', onScrollIntent, true);
      document.removeEventListener('touchmove', onScrollIntent, true);
      glance?.cancel();
      canvas.remove();
      const resized = carry.current?.size === -1 ? bodyRef.current : null;
      if (resized) {
        const box = resized.bbox();
        carry.current = { x: resized.center.x, bottom: box.bottom, half: box.bottom - resized.center.y, size, perch, out };
        out = null;
      } else carry.current = null;
      if (out) {
        const body = bodyRef.current;
        const slot = barSlot(bot.id);
        if (body && slot && !asleep && !reduced.matches && !document.documentElement.hasAttribute('data-calm')) diveHome(bot, body.bbox(), out.token);
        else markIn(slot ?? out.slot, out.token);
      }
      bodyRef.current = null;
    };
  }, [rpc, bot, shown, off, threadId, scale, size, accessory]);

  // Resizing: scroll over the companion on desktop (a trackpad pinch arrives
  // as ctrl+wheel), or pinch with two fingers on it on touch screens.
  useEffect(() => {
    const el = actor.current;
    if (!bot || !shown || off || !el) return;
    let pending = 0;
    let target = sizeRef.current;
    const apply = (next: number) => {
      target = clampSize(next);
      if (pending) return;
      // At most one rebuild per frame or so; the last value always lands.
      pending = window.setTimeout(() => {
        pending = 0;
        if (Math.abs(target - sizeRef.current) < 0.005) return;
        carry.current = { x: 0, bottom: 0, half: 0, size: -1, perch: null, out: null }; // ask the teardown to carry the body over
        sizeRef.current = target;
        setSizes((all) => ({ ...all, [bot.id]: target }));
        saveBotSize(bot.id, target);
      }, 40);
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      apply(target * Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.0015)));
    };
    let pinch: { distance: number; start: number } | null = null;
    const span = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      const onActor = Array.from(e.touches).some((t) => t.target instanceof Node && el.contains(t.target));
      if (!onActor) return;
      pinch = { distance: Math.max(1, span(e.touches)), start: target };
      // A pinch isn't a pick-up: let go of the body.
      input.current.down = false;
      bodyRef.current?.release();
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      apply(pinch.start * (span(e.touches) / pinch.distance));
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    document.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    document.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    document.addEventListener('touchend', onTouchEnd, true);
    document.addEventListener('touchcancel', onTouchEnd, true);
    return () => {
      window.clearTimeout(pending);
      el.removeEventListener('wheel', onWheel);
      document.removeEventListener('touchstart', onTouchStart, true);
      document.removeEventListener('touchmove', onTouchMove, true);
      document.removeEventListener('touchend', onTouchEnd, true);
      document.removeEventListener('touchcancel', onTouchEnd, true);
    };
  }, [bot?.id, shown, off]);

  if (!bot || off) return null;
  const ui = input.current;

  return (
    <>
      <button
        ref={anchor}
        className="bc-toggle"
        title={`${shown ? 'Hide' : 'Show'} ${bot.name}'s pixel companion`}
        aria-label={`${shown ? 'Hide' : 'Show'} ${bot.name}'s pixel companion`}
        aria-pressed={shown}
        onClick={() =>
          setShown((v) => {
            try {
              localStorage.setItem('bot-companions-hidden', String(v));
            } catch {
              // Private mode.
            }
            return !v;
          })
        }
      >
        <img src={sprite(bot)} alt="" />
      </button>
      {shown &&
        createPortal(
          <button
            ref={actor}
            className="bc-actor"
            data-thread={threadId}
            aria-label={`${bot.name} companion. Tap to greet, drag to pick up and throw, Escape to send home.`}
            title={`${bot.name} · drag to pick up · double-click to send home`}
            onDoubleClick={() => (ui.reset = true)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') ui.reset = true;
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              Object.assign(ui, { down: true, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, t: performance.now(), moved: false });
              e.currentTarget.setPointerCapture(e.pointerId);
              bodyRef.current?.grab(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (!ui.down) return;
              ui.x = e.clientX;
              ui.y = e.clientY;
              ui.moved ||= Math.hypot(ui.x - ui.startX, ui.y - ui.startY) > 5;
              bodyRef.current?.moveHand(e.clientX, e.clientY);
            }}
            onPointerUp={(e) => {
              if (!ui.down) return;
              ui.down = false;
              ui.drop = ui.moved;
              ui.x = e.clientX;
              ui.y = e.clientY;
              bodyRef.current?.release();
              if (!ui.moved && performance.now() - ui.t < 350) ui.greet = performance.now() + 700;
              if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
            }}
            onPointerCancel={() => {
              ui.down = false;
              bodyRef.current?.release();
            }}
            onLostPointerCapture={() => {
              ui.down = false;
              bodyRef.current?.release();
            }}
          >
            <span ref={bubble} className="bc-bubble" />
          </button>,
          document.body,
        )}
    </>
  );
}

function CharactersIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 19c-1.5-1-2-3-2-5 0-5 4-9 9-9s9 4 9 9c0 2-.5 4-2 5Z" />
      <path d="M9 12h.01M15 12h.01" />
    </svg>
  );
}

/** Every animation as a button; the one playing is lit, and pressing it again stops it. */
function TrickButtons() {
  const state = useSyncExternalStore(subscribeTricks, trickSnapshot);
  const playing = state.replace('all:', '');
  const [note, setNote] = useState('');
  const start = (items: Trick[], all = false) => {
    // On a phone the sidebar covers the chat: slide it away first, then play.
    const cover = matchMedia('(max-width: 767px)').matches ? document.querySelector<HTMLElement>('[data-testid="sidebar-mobile-backdrop"][data-state="open"], [data-persistent-drawer-backdrop]') : null;
    const still = document.documentElement.hasAttribute('data-calm') || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const shown = Array.from(document.querySelectorAll<HTMLElement>('.bc-actor')).some((el) => el.offsetWidth > 0);
    if (!shown) return setNote(readOff() ? 'Turn Bot characters on first.' : "Open a bot's chat first, so there's a companion to play it.");
    setNote(still ? 'Calm or Reduce Motion is on, so most of these stay still.' : '');
    cover?.click();
    playTricks(items, all, cover ? 450 : 0);
  };
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-foreground">Animations</span>
        <button type="button" className="bc-trick" data-on={state ? '' : undefined} onClick={() => (state ? playTricks([]) : start(TRICKS.flatMap((g) => g.items), true))}>{state ? 'Stop' : 'Play all'}</button>
      </div>
      {note && <p role="status" className="text-[11px] text-muted-foreground">{note}</p>}
      {TRICKS.map((group) => (
        <div key={group.title} role="group" aria-label={group.title}>
          <div className="mb-1 text-[11px] text-muted-foreground">{group.title}</div>
          <div className="flex flex-wrap gap-1">
            {group.items.map((item) => (
              <button key={item.id} type="button" className="bc-trick" aria-pressed={playing === item.id} data-on={playing === item.id ? '' : undefined} onClick={() => (playing === item.id ? playTricks([]) : start([item]))}>{item.label}</button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function CharactersPanel({ dismiss }: { dismiss: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  useSyncExternalStore(subscribeOff, readOff);
  const accessoryState = useSyncExternalStore(subscribeAccessories, accessorySnapshot);
  const [bots, setBots] = useState<Friend[]>([]);
  const [selectedBotId, setSelectedBotId] = useState('');
  useEffect(() => {
    let live = true;
    rpc.call('bots', {}).then((rows) => live && setBots(rows), () => {});
    return () => { live = false; };
  }, [rpc]);
  useEffect(() => {
    if (bots.length && !bots.some((bot) => bot.id === selectedBotId)) setSelectedBotId(bots[0].id);
  }, [bots, selectedBotId]);
  const selectedBot = bots.find((bot) => bot.id === selectedBotId);
  const off = readChoice();
  const resting = isResting();
  const chip = 'rounded-full border border-border px-3 py-1 text-xs text-foreground hover:bg-accent data-[on]:border-primary data-[on]:bg-accent';
  return (
    <div className="space-y-3 p-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-foreground">Bot characters</span>
        <button type="button" className="text-sm text-muted-foreground hover:text-foreground" onClick={dismiss}>Done</button>
      </div>
      <div className="flex gap-1.5" role="radiogroup" aria-label="Bot characters">
        <button type="button" role="radio" aria-checked={!off} data-on={!off ? '' : undefined} className={chip} onClick={() => setOff(false)}>On</button>
        <button type="button" role="radio" aria-checked={off} data-on={off ? '' : undefined} className={chip} onClick={() => setOff(true)}>Off</button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {resting ? 'bb is resting, so they\'re off everywhere until it wakes. ' : ''}
        Off removes the chat companions and freezes the sidebar avatars, so you can compare energy use. Saved on this device
        {OFF_ON_HOST && isHost() ? '; off by default here on the bb server.' : '.'}
      </p>
      <TrickButtons />
      <div className="space-y-2 border-t border-border pt-3">
        <div>
          <div className="text-sm font-medium text-foreground">Accessories</div>
          <p className="text-[11px] text-muted-foreground">Choose a bot and its look. Automatic uses name-based defaults; changes are saved on this device.</p>
        </div>
        {bots.length === 0 ? <p className="text-xs text-muted-foreground">No bots found.</p> : (
          <div className="space-y-2">
            <label className="flex items-center justify-end gap-3 text-xs text-foreground">
              <select
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground"
                aria-label="Bot to customize"
                value={selectedBotId}
                onChange={(e) => setSelectedBotId(e.target.value)}
              >
                {bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
              </select>
            </label>
            {selectedBot && <label className="flex items-center justify-between gap-3 text-xs text-foreground">
              <span>Accessory</span>
              <select
                className="max-w-[70%] rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground"
                aria-label={`Accessory for ${selectedBot.name}`}
                value={accessoryChoiceFor(selectedBot.id, accessoryState)}
                onChange={(e) => setAccessoryChoice(selectedBot.id, e.target.value as AccessoryChoice)}
              >
                {ACCESSORIES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
              </select>
            </label>}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Accessories for the Mobile plugin's bots bar ────────────────────────
// The bar draws its own pixel faces on a grid of companion blocks (at phone
// size) and asks here for each bot's accessory, so the two always agree,
// including choices made in Bot characters. It listens for CHANGE_EVENT.
const CHANGE_EVENT = 'bb-companions-change';
const PHONE_K = 0.6;
type Geometry = { left: number; top: number; right: number; bottom: number; ax: number; eyeY: number; eyeX: number };
type Block = { x: number; y: number; w: number; h: number; fill: string };

function accessoryBlocks(bot: { id: string; name: string }, g: Geometry): Block[] {
  const kind = accessoryFor({ name: bot.name } as Bot, accessoryChoiceFor(bot.id));
  if (!kind) return [];
  const px = PIXEL * PHONE_K; // one block, in companion pixels
  const out: Block[] = [];
  // A stand-in canvas that records rectangles; a large scale keeps kit()'s snapping out of the way.
  const recorder = {
    fillStyle: '#000',
    getTransform: () => ({ a: 1000 }),
    fillRect(x: number, y: number, w: number, h: number) {
      out.push({ x: x / px, y: y / px, w: w / px, h: h / px, fill: String(this.fillStyle) });
    },
  };
  drawAccessory(
    recorder as unknown as CanvasRenderingContext2D,
    kind,
    { left: g.left * px, top: g.top * px, right: g.right * px, bottom: g.bottom * px },
    g.ax * px, g.eyeY * px, g.eyeX * px,
    3.125 * PHONE_K, PHONE_K, 0,
  );
  return out;
}

function publishAccessories(): () => void {
  const api = { accessoryBlocks, accessoryKind: (bot: { id: string; name: string }) => accessoryFor({ name: bot.name } as Bot, accessoryChoiceFor(bot.id)) };
  const w = window as unknown as { bbCompanions?: typeof api };
  w.bbCompanions = api;
  const notify = () => window.dispatchEvent(new Event(CHANGE_EVENT));
  const unsubscribe = subscribeAccessories(notify);
  notify();
  return () => {
    unsubscribe();
    delete w.bbCompanions;
    notify();
  };
}

export default definePluginApp((app) => {
  app.slots.experimental_threadHeaderAction({ id: 'companion', title: 'Bot companion', component: Companion });
  app.experimental_icons.register({ name: 'bot-companions/characters', component: CharactersIcon });
  app.experimental_sidebarFooter.register({
    id: 'bot-characters',
    label: 'Bot characters',
    icon: 'bot-companions/characters',
    kind: 'disclosure',
    component: CharactersPanel,
  });
  // Off also freezes the sidebar avatars (html[data-bot-characters-off]; see style.css).
  app.contentScripts.register({
    id: 'bot-characters-off',
    mount(context) {
      const sync = () => document.documentElement.toggleAttribute('data-bot-characters-off', readOff());
      sync();
      const unsubscribe = subscribeOff(sync);
      const unpublish = publishAccessories();
      const dispose = () => {
        unsubscribe();
        unpublish();
        document.documentElement.removeAttribute('data-bot-characters-off');
      };
      context.signal.addEventListener('abort', dispose, { once: true });
      return dispose;
    },
  });
});
