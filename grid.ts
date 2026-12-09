// One block grid for everything around the bot.
//
// The body is drawn as blocks on a screen-fixed grid. Accessories, props and
// effects are drawn as little rect patterns, so on their own they would float
// over that grid at their own sizes. A grid layer catches every rect drawn
// while it is open and re-draws it as blocks on the same grid as the body
// (at half-block resolution: the same half-blocks the body's drops crumble
// into, fine enough for a question mark to stay legible). On the way it:
//
// - applies an affine transform (tilt, squash and stretch with the body, a
//   lag offset) before snapping, so moving things still land on the grid;
// - turns transparency into blocks: a cell shows only while the alpha is
//   above that cell's own fixed threshold, so things form and crumble block
//   by block instead of fading;
// - shades the bottom edge of every column a step darker, the same one-tone
//   shading for every item.

export interface Affine {
  /** Pivot the matrix acts around. */
  ox: number;
  oy: number;
  a: number;
  b: number;
  c: number;
  d: number;
  /** Shift after the matrix. */
  tx: number;
  ty: number;
}

export interface LayerOptions {
  /** Cell size in screen px (half a body block). */
  cell: number;
  xf?: Affine | null;
  /** Darken the bottom edge of each column. Default true. */
  shade?: boolean;
  /** Overall opacity of the layer, applied as block dissolve. */
  alpha?: number;
  /** Mixed into the dissolve hash so items that move keep their own pattern. */
  seed?: number;
}

const darker = new Map<string, string>();
let probe: CanvasRenderingContext2D | null = null;
/** The same colour a step darker (cached). Works for any CSS colour. */
export function shadeOf(color: string, f = 0.8): string {
  const hit = darker.get(color);
  if (hit) return hit;
  let out = color;
  try {
    probe ??= document.createElement('canvas').getContext('2d');
    if (probe) {
      probe.fillStyle = '#000';
      probe.fillStyle = color;
      const v = String(probe.fillStyle);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 1;
      const hex = /^#([0-9a-f]{6})$/i.exec(v);
      const rgb = /^rgba?\(([^)]+)\)$/.exec(v);
      if (hex) {
        const n = parseInt(hex[1], 16);
        r = n >> 16;
        g = (n >> 8) & 255;
        b = n & 255;
      } else if (rgb) {
        const p = rgb[1].split(',').map((s) => parseFloat(s));
        [r, g, b] = p;
        a = p[3] ?? 1;
      }
      out = `rgba(${Math.round(r * f)}, ${Math.round(g * f)}, ${Math.round(b * f)}, ${a})`;
    }
  } catch {
    /* keep the colour as is */
  }
  darker.set(color, out);
  return out;
}

const faded = new Map<string, string>();
/** The same colour at a fixed opacity: for things meant to stay dim (not fades, which dissolve). */
export function withAlpha(color: string, alpha: number): string {
  const key = color + '|' + alpha;
  const hit = faded.get(key);
  if (hit) return hit;
  const base = shadeOf(color, 1); // normalised to rgba()
  const m = /^rgba\(([^,]+),([^,]+),([^,]+),([^)]+)\)$/.exec(base);
  const out = m ? `rgba(${m[1]},${m[2]},${m[3]}, ${(parseFloat(m[4]) * alpha).toFixed(3)})` : color;
  faded.set(key, out);
  return out;
}

/** A fixed pseudo-random threshold per cell, 0..1. */
function hash(ix: number, iy: number, seed: number) {
  let h = (ix * 374761393 + iy * 668265263 + seed * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export class GridLayer {
  private cells = new Map<number, { ix: number; iy: number; color: string }>();
  color = '#000';
  alpha = 1;
  constructor(public o: LayerOptions) {}

  /** Rasterize one rect: every cell whose centre falls inside it (or, if none, the cell under its centre). */
  rect(x: number, y: number, w: number, h: number) {
    if (w <= 0 || h <= 0) return;
    const a = this.alpha * (this.o.alpha ?? 1);
    if (a <= 0.02) return;
    const g = this.o.cell;
    const t = this.o.xf;
    const seed = this.o.seed ?? 0;
    const put = (ix: number, iy: number) => {
      if (a < 0.98 && hash(ix, iy, seed) > a) return;
      this.cells.set(iy * 100003 + ix, { ix, iy, color: this.color });
    };
    if (!t) {
      const x0 = Math.ceil(x / g - 0.5);
      const x1 = Math.floor((x + w) / g - 0.5);
      const y0 = Math.ceil(y / g - 0.5);
      const y1 = Math.floor((y + h) / g - 0.5);
      if (x1 < x0 || y1 < y0) {
        put(Math.floor((x + w / 2) / g), Math.floor((y + h / 2) / g));
        return;
      }
      for (let iy = y0; iy <= y1; iy++) for (let ix = x0; ix <= x1; ix++) put(ix, iy);
      return;
    }
    // Transformed: walk the cells under the transformed rect and test each
    // centre against the original rect through the inverse transform.
    const fwd = (px: number, py: number) => {
      const dx = px - t.ox;
      const dy = py - t.oy;
      return [t.ox + t.a * dx + t.b * dy + t.tx, t.oy + t.c * dx + t.d * dy + t.ty];
    };
    const det = t.a * t.d - t.b * t.c;
    if (Math.abs(det) < 1e-6) return;
    const corners = [fwd(x, y), fwd(x + w, y), fwd(x, y + h), fwd(x + w, y + h)];
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    const ix0 = Math.floor(Math.min(...xs) / g);
    const ix1 = Math.floor(Math.max(...xs) / g);
    const iy0 = Math.floor(Math.min(...ys) / g);
    const iy1 = Math.floor(Math.max(...ys) / g);
    let any = false;
    for (let iy = iy0; iy <= iy1; iy++)
      for (let ix = ix0; ix <= ix1; ix++) {
        const qx = (ix + 0.5) * g - t.ox - t.tx;
        const qy = (iy + 0.5) * g - t.oy - t.ty;
        const lx = t.ox + (t.d * qx - t.b * qy) / det;
        const ly = t.oy + (-t.c * qx + t.a * qy) / det;
        if (lx >= x && lx < x + w && ly >= y && ly < y + h) {
          put(ix, iy);
          any = true;
        }
      }
    if (!any) {
      const [cx, cy] = fwd(x + w / 2, y + h / 2);
      put(Math.floor(cx / g), Math.floor(cy / g));
    }
  }

  /** The finished blocks, as runs of same-coloured cells: [color, x, y, w, h][]. */
  flush(): [string, number, number, number, number][] {
    const g = this.o.cell;
    const shade = this.o.shade !== false;
    const out: [string, number, number, number, number][] = [];
    const rows = new Map<number, { ix: number; color: string }[]>();
    for (const c of this.cells.values()) {
      let color = c.color;
      // One-tone shading: the lowest cell of a column at least two cells tall.
      if (shade && !this.cells.has((c.iy + 1) * 100003 + c.ix) && this.cells.has((c.iy - 1) * 100003 + c.ix)) color = shadeOf(color);
      const row = rows.get(c.iy) ?? [];
      row.push({ ix: c.ix, color });
      rows.set(c.iy, row);
    }
    for (const [iy, row] of rows) {
      row.sort((p, q) => p.ix - q.ix);
      let start = row[0];
      let len = 1;
      for (let i = 1; i <= row.length; i++) {
        const c = row[i];
        if (c && c.ix === start.ix + len && c.color === start.color) {
          len++;
          continue;
        }
        out.push([start.color, start.ix * g, iy * g, len * g, g]);
        if (c) {
          start = c;
          len = 1;
        }
      }
    }
    this.cells.clear();
    return out;
  }
}

/** A tilt-and-squash matrix about a pivot, as an Affine. */
export function affine(ox: number, oy: number, angle: number, sx = 1, sy = 1, tx = 0, ty = 0): Affine {
  const cs = Math.cos(angle);
  const sn = Math.sin(angle);
  return { ox, oy, a: cs * sx, b: -sn * sy, c: sn * sx, d: cs * sy, tx, ty };
}
