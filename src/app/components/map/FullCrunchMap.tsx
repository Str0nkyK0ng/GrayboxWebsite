'use client';

import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { loadStreets, rasterizeStreets } from './CrunchMap';
import type { BBox } from './CrunchMap';
import { Projects } from '../../projects';
import type { Project } from '../../projects';

/* ---------------------------------------------------------------------------
   FullCrunchMap — a pannable, zoomable CrunchMap. A tiny slippy map.

     <FullCrunchMap className="w-full h-[600px]" />
     <FullCrunchMap zoom={15} center={{ lat: 34.05, lon: -118.25 }} />

   The world is cut into Web-Mercator tiles (like Google/OSM tiles), each one
   rasterized to TILE×TILE crunchy cells with rasterizeStreets. Tiles share
   edges exactly, so panning is seamless. Zoom is continuous: the data level
   is round(zoom), and the cells stretch between levels.

   Every project gets a marker at its coordinates, linking to /<slug>.
   Pass `markerIcon` (a png url) to swap the red dot for an image.

   Lines are drawn in cells too, under the markers:
     <FullCrunchMap connectProjects />            // projects, by launch date
     <FullCrunchMap lines={[{ points: [a, b, c], color: '#ffc500', width: 3 }]} />

   Size it from the parent — it fills its box.
--------------------------------------------------------------------------- */

/** Cells per tile side. */
const TILE = 64;
/** Data levels we rasterize. Outside this range cells just get bigger/smaller. */
const MIN_DATA_Z = 11;
const MAX_DATA_Z = 16;
/** Alleys, service roads and footpaths only appear from this level. */
const MINOR_Z = 16;
/** Same bounds as the street data (build-streets.mjs). */
const LA: BBox = { w: -118.95, s: 33.28, e: -117.64, n: 34.82 };

/** Lowest data level at which each road class is drawn. Unknown → 14. */
const SHOW_FROM: Record<string, number> = {
  motorway: 0,
  trunk: 0,
  primary: 11,
  secondary: 12,
  tertiary: 13,
  motorway_link: 13,
  trunk_link: 13,
  primary_link: 14,
  secondary_link: 14,
  tertiary_link: 14,
};

/* --- Web-Mercator helpers: world coords are [0,1] × [0,1] ----------------- */

const lonToX = (lon: number) => (lon + 180) / 360;
const latToY = (lat: number) =>
  (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
const xToLon = (x: number) => x * 360 - 180;
const yToLat = (y: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));

function tileBox(z: number, tx: number, ty: number): BBox {
  const n = 2 ** z;
  return {
    w: xToLon(tx / n),
    e: xToLon((tx + 1) / n),
    n: yToLat(ty / n),
    s: yToLat((ty + 1) / n),
  };
}

function parseHex(hex: string): [number, number, number] {
  const h = hex.trim().replace(/^#/, '');
  const full =
    h.length === 3
      ? h
          .split('')
          .map((c) => c + c)
          .join('')
      : h;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function paintTile(mask: Uint8Array, color: string): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = cv.height = TILE;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(TILE, TILE);
  const [r, g, b] = parseHex(color);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const o = i * 4;
    img.data[o] = r;
    img.data[o + 1] = g;
    img.data[o + 2] = b;
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

interface Tile {
  ready: boolean;
  mask: Uint8Array | null;
  /** null once ready means the tile has no streets. */
  canvas: HTMLCanvasElement | null;
}

/** A polyline drawn in crunchy cells over the streets. */
export interface MapLine {
  points: { lat: number; lon: number }[];
  /** Hex colour. Default: the map's lineColor. */
  color?: string;
  /** Thickness in cells. Odd values centre exactly. Default: lineWidth. */
  width?: number;
}

interface View {
  /** Centre in world coords. */
  cx: number;
  cy: number;
  /** Continuous zoom. */
  zoom: number;
}

/* ========================================================================= */

export interface FullCrunchMapProps {
  /** Projects to mark. Default: every project. */
  projects?: Project[];
  /** Initial centre. Default: the middle of the projects. */
  center?: { lat: number; lon: number };
  /** Initial zoom. 14 ≈ a neighbourhood, 11 ≈ the whole basin. Default 14. */
  zoom?: number;
  minZoom?: number;
  maxZoom?: number;
  /** CSS px per cell at an integer zoom. Default 8. */
  cellSize?: number;
  /** Street colour, hex. Background is transparent. Default "#ffffff". */
  color?: string;
  /** Dot colour when no markerIcon is given. Default "#ff0000". */
  markerColor?: string;
  /** Image url to use instead of the dot. */
  markerIcon?: string;
  /** Marker size in CSS px. Default 12. */
  markerSize?: number;
  /** Load alleys/service roads/footpaths at the closest zoom. Default true. */
  minors?: boolean;
  /** Where build-streets.mjs wrote its output. Default "/streets". */
  dataUrl?: string;
  /** Lines to draw between points. */
  lines?: MapLine[];
  /** Also join the projects with a line, in launch-date order. Default false. */
  connectProjects?: boolean;
  /** Default line colour, hex. Default "#ff0000". */
  lineColor?: string;
  /** Default line thickness in cells. Default 1. */
  lineWidth?: number;
  className?: string;
  style?: CSSProperties;
  onError?: (err: Error) => void;
}

interface Engine {
  zoomBy: (dz: number, px?: number, py?: number) => void;
  redraw: () => void;
  resetTiles: () => void;
  recolor: () => void;
}

export default function FullCrunchMap({
  projects = Projects,
  center,
  zoom = 14,
  minZoom = 10,
  maxZoom = 18,
  cellSize = 8,
  color = '#ffffff',
  markerColor = '#ff0000',
  markerIcon = 'graphics/pfp_transparent.png',
  markerSize = 50,
  minors = true,
  dataUrl = '/streets',
  lines = [],
  connectProjects = false,
  lineColor = '#FFC500',
  lineWidth = 0.25,
  className = '',
  style,
  onError,
}: FullCrunchMapProps) {
  const allLines: MapLine[] = connectProjects
    ? [
        ...lines,
        {
          points: [...projects]
            .sort((a, b) => a.launchDate.getTime() - b.launchDate.getTime())
            .map((p) => ({ lat: p.coordinates.lat, lon: p.coordinates.long })),
        },
      ]
    : lines;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const markerRefs = useRef<(HTMLAnchorElement | null)[]>([]);
  const engineRef = useRef<Engine | null>(null);

  /* latest props, read by the engine without re-creating it */
  const cfg = useRef({
    projects,
    cellSize,
    color,
    markerSize,
    minors,
    dataUrl,
    minZoom,
    maxZoom,
    onError,
    lines: allLines,
    lineColor,
    lineWidth,
  });
  cfg.current = {
    projects,
    cellSize,
    color,
    markerSize,
    minors,
    dataUrl,
    minZoom,
    maxZoom,
    onError,
    lines: allLines,
    lineColor,
    lineWidth,
  };

  /* initial view, computed once */
  const initial = useRef<View | null>(null);
  if (!initial.current) {
    let lat = center?.lat;
    let lon = center?.lon;
    if (lat === undefined || lon === undefined) {
      let p = projects[0];
      lat = p.coordinates.lat;
      lon = p.coordinates.long;
    }
    initial.current = { cx: lonToX(lon), cy: latToY(lat), zoom };
  }

  /* the engine: all the imperative pan/zoom/tile work, created once */
  useEffect(() => {
    const host = hostRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    const view: View = { ...initial.current! };
    const tiles = new Map<string, Tile>();
    let gen = 0; // bumped to drop in-flight tiles after a reset/unmount
    let raf = 0;
    let anim = 0;

    const dataZoom = (z: number) =>
      clamp(Math.round(z), MIN_DATA_Z, MAX_DATA_Z);
    /** CSS px per world unit. */
    const scaleOf = (z: number) => 2 ** z * TILE * cfg.current.cellSize;

    const clampView = () => {
      view.zoom = clamp(view.zoom, cfg.current.minZoom, cfg.current.maxZoom);
      view.cx = clamp(view.cx, lonToX(LA.w), lonToX(LA.e));
      view.cy = clamp(view.cy, latToY(LA.n), latToY(LA.s));
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };

    /* --- tiles --- */

    const ensureTile = (z: number, tx: number, ty: number) => {
      const key = `${z}/${tx}/${ty}`;
      if (tiles.has(key)) return;
      const entry: Tile = { ready: false, mask: null, canvas: null };
      tiles.set(key, entry);

      const box = tileBox(z, tx, ty);
      if (box.e < LA.w || box.w > LA.e || box.n < LA.s || box.s > LA.n) {
        entry.ready = true;
        return;
      }
      const { minors, dataUrl } = cfg.current;
      const myGen = gen;
      loadStreets(box, {
        minors: minors && z >= MINOR_Z,
        dataUrl,
        allowRemote: false,
      })
        .then(({ roads }) => {
          if (myGen !== gen) return;
          const shown = roads.filter((r) => (SHOW_FROM[r.kind] ?? 14) <= z);
          if (shown.length) {
            entry.mask = rasterizeStreets({
              roads: shown,
              box,
              res: TILE,
              weight: z <= 12 ? 0.6 : 1,
            });
            entry.canvas = paintTile(entry.mask, cfg.current.color);
          }
          entry.ready = true;
          schedule();
        })
        .catch((e: unknown) => {
          if (myGen !== gen) return;
          entry.ready = true;
          cfg.current.onError?.(e instanceof Error ? e : new Error(String(e)));
        });
    };

    const readyTile = (z: number, tx: number, ty: number) => {
      const t = tiles.get(`${z}/${tx}/${ty}`);
      return t && t.ready ? t : null;
    };

    /* --- render --- */

    function draw() {
      raf = 0;
      const w = host.clientWidth;
      const h = host.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      const bw = Math.round(w * dpr);
      const bh = Math.round(h * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, bw, bh);
      ctx.imageSmoothingEnabled = false;

      const scale = scaleOf(view.zoom);
      const left = view.cx * scale - w / 2;
      const top = view.cy * scale - h / 2;
      const z = dataZoom(view.zoom);
      const n = 2 ** z;
      const tileCss = scale / n;

      const tx0 = clamp(Math.floor(left / tileCss), 0, n - 1);
      const tx1 = clamp(Math.floor((left + w) / tileCss), 0, n - 1);
      const ty0 = clamp(Math.floor(top / tileCss), 0, n - 1);
      const ty1 = clamp(Math.floor((top + h) / tileCss), 0, n - 1);

      /* device-pixel edges, rounded so neighbouring tiles never seam */
      const edgeX = (wx: number) => Math.round((wx * scale - left) * dpr);
      const edgeY = (wy: number) => Math.round((wy * scale - top) * dpr);
      const blit = (
        src: HTMLCanvasElement,
        sx: number,
        sy: number,
        ss: number,
        wx0: number,
        wy0: number,
        wx1: number,
        wy1: number,
      ) => {
        const x0 = edgeX(wx0),
          y0 = edgeY(wy0);
        ctx.drawImage(
          src,
          sx,
          sy,
          ss,
          ss,
          x0,
          y0,
          edgeX(wx1) - x0,
          edgeY(wy1) - y0,
        );
      };

      /* centre-first, so the middle of the screen fills in first */
      const mx = (tx0 + tx1) / 2;
      const my = (ty0 + ty1) / 2;
      const want: [number, number][] = [];
      for (let ty = ty0; ty <= ty1; ty++)
        for (let tx = tx0; tx <= tx1; tx++) want.push([tx, ty]);
      want.sort(
        (a, b) =>
          Math.hypot(a[0] - mx, a[1] - my) - Math.hypot(b[0] - mx, b[1] - my),
      );

      for (const [tx, ty] of want) {
        ensureTile(z, tx, ty);
        const t = readyTile(z, tx, ty);
        if (t) {
          if (t.canvas)
            blit(
              t.canvas,
              0,
              0,
              TILE,
              tx / n,
              ty / n,
              (tx + 1) / n,
              (ty + 1) / n,
            );
          continue;
        }

        /* not ready: show the four children if we have them (zooming out)… */
        if (z < MAX_DATA_Z) {
          const kids = [0, 1, 2, 3].map((k) =>
            readyTile(z + 1, tx * 2 + (k & 1), ty * 2 + (k >> 1)),
          );
          if (kids.every(Boolean)) {
            const cn = n * 2;
            kids.forEach((kt, k) => {
              if (!kt!.canvas) return;
              const cx = tx * 2 + (k & 1);
              const cy = ty * 2 + (k >> 1);
              blit(
                kt!.canvas,
                0,
                0,
                TILE,
                cx / cn,
                cy / cn,
                (cx + 1) / cn,
                (cy + 1) / cn,
              );
            });
            continue;
          }
        }

        /* …otherwise a stretched piece of the nearest ready ancestor (zooming in) */
        for (let d = 1; d <= 4 && z - d >= MIN_DATA_Z; d++) {
          const p = readyTile(z - d, tx >> d, ty >> d);
          if (!p) continue;
          if (p.canvas) {
            const sub = TILE / 2 ** d;
            const sx = (tx - ((tx >> d) << d)) * sub;
            const sy = (ty - ((ty >> d) << d)) * sub;
            blit(
              p.canvas,
              sx,
              sy,
              sub,
              tx / n,
              ty / n,
              (tx + 1) / n,
              (ty + 1) / n,
            );
          }
          break;
        }
      }

      const cells = n * TILE;
      const cellCss = scale / cells;

      /* lines, stamped cell by cell on the same grid as the streets */
      const vx0 = Math.floor(left / cellCss) - 1;
      const vx1 = Math.ceil((left + w) / cellCss) + 1;
      const vy0 = Math.floor(top / cellCss) - 1;
      const vy1 = Math.ceil((top + h) / cellCss) + 1;
      const cellX = (gx: number) => Math.round((gx * cellCss - left) * dpr);
      const cellY = (gy: number) => Math.round((gy * cellCss - top) * dpr);
      const toCell = (p: { lat: number; lon: number }) => [
        Math.floor(lonToX(p.lon) * cells),
        Math.floor(latToY(p.lat) * cells),
      ];

      for (const line of cfg.current.lines) {
        const r = Math.max(
          0,
          Math.floor(((line.width ?? cfg.current.lineWidth) - 1) / 2),
        );
        ctx.fillStyle = line.color ?? cfg.current.lineColor;
        const stamp = (gx: number, gy: number) => {
          if (gx < vx0 - r || gx > vx1 + r || gy < vy0 - r || gy > vy1 + r)
            return;
          const x0 = cellX(gx - r);
          const y0 = cellY(gy - r);
          ctx.fillRect(x0, y0, cellX(gx + r + 1) - x0, cellY(gy + r + 1) - y0);
        };
        const pts = line.points.map(toCell);
        if (pts.length === 1) stamp(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) {
          const [ax, ay] = pts[i - 1];
          const [bx, by] = pts[i];
          const dx = bx - ax;
          const dy = by - ay;
          /* step along the major axis, only across the visible range; each
             cell comes from the line equation, so it holds still while panning */
          if (Math.abs(dx) >= Math.abs(dy)) {
            const lo = Math.max(Math.min(ax, bx), vx0 - r);
            const hi = Math.min(Math.max(ax, bx), vx1 + r);
            for (let x = lo; x <= hi; x++)
              stamp(x, dx ? ay + Math.round(((x - ax) * dy) / dx) : ay);
          } else {
            const lo = Math.max(Math.min(ay, by), vy0 - r);
            const hi = Math.min(Math.max(ay, by), vy1 + r);
            for (let y = lo; y <= hi; y++)
              stamp(ax + Math.round(((y - ay) * dx) / dy), y);
          }
        }
      }

      /* markers, snapped to the centre of their cell */
      const half = cfg.current.markerSize / 2;
      cfg.current.projects.forEach((p, i) => {
        const el = markerRefs.current[i];
        if (!el) return;
        const gx = Math.floor(lonToX(p.coordinates.long) * cells) + 0.5;
        const gy = Math.floor(latToY(p.coordinates.lat) * cells) + 0.5;
        const x = gx * cellCss - left - half;
        const y = gy * cellCss - top - half;
        el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      });
    }

    /* --- interaction --- */

    /** Zoom by dz, keeping the point (px, py) — host-relative CSS px — fixed. */
    const zoomAround = (dz: number, px: number, py: number) => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      const s0 = scaleOf(view.zoom);
      const wx = view.cx + (px - w / 2) / s0;
      const wy = view.cy + (py - h / 2) / s0;
      view.zoom = clamp(
        view.zoom + dz,
        cfg.current.minZoom,
        cfg.current.maxZoom,
      );
      const s1 = scaleOf(view.zoom);
      view.cx = wx - (px - w / 2) / s1;
      view.cy = wy - (py - h / 2) / s1;
      clampView();
      schedule();
    };

    const panBy = (dx: number, dy: number) => {
      const s = scaleOf(view.zoom);
      view.cx -= dx / s;
      view.cy -= dy / s;
      clampView();
      schedule();
    };

    /** Eased zoom, for buttons, double-click and keys. */
    const zoomBy = (
      dz: number,
      px = host.clientWidth / 2,
      py = host.clientHeight / 2,
    ) => {
      cancelAnimationFrame(anim);
      const start = performance.now();
      let done = 0;
      const step = (t: number) => {
        const k = Math.min(1, (t - start) / 220);
        const e = 1 - (1 - k) ** 3;
        zoomAround(dz * e - done, px, py);
        done = dz * e;
        if (k < 1) anim = requestAnimationFrame(step);
      };
      anim = requestAnimationFrame(step);
    };

    const local = (e: { clientX: number; clientY: number }) => {
      const r = host.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    /* drag to pan, two fingers to pinch */
    const pointers = new Map<number, { x: number; y: number }>();
    const onDown = (e: PointerEvent) => {
      if ((e.target as Element).closest('[data-marker],[data-ui]')) return;
      host.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, local(e));
      host.style.cursor = 'grabbing';
      cancelAnimationFrame(anim);
    };
    const onMove = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      const cur = local(e);
      if (pointers.size === 1) {
        panBy(cur.x - prev.x, cur.y - prev.y);
      } else if (pointers.size === 2) {
        const other = Array.from(pointers.entries()).find(
          ([id]) => id !== e.pointerId,
        )![1];
        const d0 = Math.hypot(prev.x - other.x, prev.y - other.y);
        const d1 = Math.hypot(cur.x - other.x, cur.y - other.y);
        const m0 = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
        const m1 = { x: (cur.x + other.x) / 2, y: (cur.y + other.y) / 2 };
        panBy(m1.x - m0.x, m1.y - m0.y);
        if (d0 > 0 && d1 > 0) zoomAround(Math.log2(d1 / d0), m1.x, m1.y);
      }
      pointers.set(e.pointerId, cur);
    };
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (!pointers.size) host.style.cursor = 'grab';
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelAnimationFrame(anim);
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      const { x, y } = local(e);
      zoomAround(clamp(-e.deltaY * unit * 0.002, -1, 1), x, y);
    };

    const onDbl = (e: MouseEvent) => {
      if ((e.target as Element).closest('[data-marker],[data-ui]')) return;
      const { x, y } = local(e);
      zoomBy(e.shiftKey ? -1 : 1, x, y);
    };

    const onKey = (e: KeyboardEvent) => {
      const step = 100;
      switch (e.key) {
        case 'ArrowLeft':
          panBy(step, 0);
          break;
        case 'ArrowRight':
          panBy(-step, 0);
          break;
        case 'ArrowUp':
          panBy(0, step);
          break;
        case 'ArrowDown':
          panBy(0, -step);
          break;
        case '+':
        case '=':
          zoomBy(1);
          break;
        case '-':
        case '_':
          zoomBy(-1);
          break;
        default:
          return;
      }
      e.preventDefault();
    };

    host.addEventListener('pointerdown', onDown);
    host.addEventListener('pointermove', onMove);
    host.addEventListener('pointerup', onUp);
    host.addEventListener('pointercancel', onUp);
    host.addEventListener('wheel', onWheel, { passive: false });
    host.addEventListener('dblclick', onDbl);
    host.addEventListener('keydown', onKey);
    const ro = new ResizeObserver(schedule);
    ro.observe(host);

    engineRef.current = {
      zoomBy,
      redraw: schedule,
      resetTiles: () => {
        gen++;
        tiles.clear();
        schedule();
      },
      recolor: () => {
        tiles.forEach((t) => {
          if (t.mask) t.canvas = paintTile(t.mask, cfg.current.color);
        });
        schedule();
      },
    };

    clampView();
    schedule();

    return () => {
      gen++;
      cancelAnimationFrame(raf);
      cancelAnimationFrame(anim);
      ro.disconnect();
      host.removeEventListener('pointerdown', onDown);
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerup', onUp);
      host.removeEventListener('pointercancel', onUp);
      host.removeEventListener('wheel', onWheel);
      host.removeEventListener('dblclick', onDbl);
      host.removeEventListener('keydown', onKey);
      engineRef.current = null;
    };
  }, []);

  /* prop changes that the engine has to react to */
  useEffect(() => {
    engineRef.current?.recolor();
  }, [color]);
  useEffect(() => {
    engineRef.current?.resetTiles();
  }, [minors, dataUrl]);
  useEffect(() => {
    engineRef.current?.redraw();
  }, [
    projects,
    cellSize,
    markerSize,
    minZoom,
    maxZoom,
    lines,
    connectProjects,
    lineColor,
    lineWidth,
  ]);

  const btn =
    'w-8 h-8 flex items-center justify-center bg-offBlack text-offWhite ' +
    'hover:text-grayboxYellow font-[Inter] text-lg leading-none';

  return (
    <div
      ref={hostRef}
      tabIndex={0}
      aria-label='Map of project locations'
      className={`relative overflow-hidden select-none touch-none outline-none ${className}`}
      style={{ cursor: 'grab', ...style }}
    >
      <canvas
        ref={canvasRef}
        className='absolute inset-0 w-full h-full'
        style={{ imageRendering: 'pixelated' }}
      />

      {projects.map((p, i) => (
        <a
          key={p.slug}
          href={`/${p.slug}`}
          data-marker
          ref={(el) => {
            markerRefs.current[i] = el;
          }}
          aria-label={`${p.workName} — ${p.venue}`}
          className='group absolute left-0 top-0 block'
          style={{
            width: markerSize,
            height: markerSize,
            transform: 'translate(-9999px, -9999px)',
          }}
        >
          {markerIcon ? (
            <img
              src={markerIcon}
              alt=''
              draggable={false}
              className='block w-full h-full'
              style={{ imageRendering: 'pixelated' }}
            />
          ) : (
            <span
              className='block w-full h-full rounded-full'
              style={{ background: markerColor }}
            />
          )}
          <span className='pointer-events-none absolute left-1/2 bottom-full mb-1 -translate-x-1/2 whitespace-nowrap bg-offBlack px-2 py-0.5 text-sm font-[Redaction] text-offWhite opacity-0 group-hover:opacity-100 group-focus:opacity-100'>
            {p.venue}
          </span>
        </a>
      ))}

      <div data-ui className='absolute bottom-2 right-2 flex flex-col gap-px'>
        <button
          type='button'
          className={btn}
          aria-label='Zoom in'
          onClick={() => engineRef.current?.zoomBy(1)}
        >
          +
        </button>
        <button
          type='button'
          className={btn}
          aria-label='Zoom out'
          onClick={() => engineRef.current?.zoomBy(-1)}
        >
          −
        </button>
      </div>
    </div>
  );
}
