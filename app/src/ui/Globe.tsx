import { useEffect, useRef } from "react";
import { geoCircle, geoDistance, geoGraticule10, geoInterpolate, geoOrthographic, geoPath, geoAzimuthalEqualArea, type GeoPermissibleObjects } from "d3-geo";
import { feature } from "topojson-client";
import topo from "world-atlas/land-110m.json";
import { inZone, type Quake, type Zone } from "../lib/quakes";

const land = feature(topo as any, (topo as any).objects.land) as unknown as GeoPermissibleObjects;
const grid = geoGraticule10();
const KM_PER_DEG = 111.195;
export const circleOf = (z: Zone) => geoCircle().center([z.lon / 100, z.lat / 100]).radius(z.radiusKm / KM_PER_DEG).precision(3)();
const C = { sea: "#0f3532", land: "#8fbfa8", line: "rgba(197,219,208,.13)", quake: "#f0355f", zone: "#ffc93d" };
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The globe: drag to turn, click to move the circle. Real quakes of the last seven days are on it. */
export function Globe({ zone, quakes, onPick }: { zone: Zone; quakes: Quake[]; onPick: (lat: number, lon: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ zone, quakes, onPick });
  const draw = useRef<() => void>(() => {});
  const turnTo = useRef<(lon: number, lat: number) => void>(() => {});
  const skipTurn = useRef(false);
  live.current = { zone, quakes, onPick };

  useEffect(() => {
    const cv = ref.current!, cx = cv.getContext("2d")!;
    const proj = geoOrthographic().clipAngle(90).rotate([-zone.lon / 100, -zone.lat / 100 + 8]);
    const path = geoPath(proj, cx);
    let size = 0, frame = 0, fly = 0, visible = true;

    const paint = (t = performance.now()) => {
      if (!size) return;
      const { zone: z, quakes: qs } = live.current;
      const R = size / 2 - 2, rot = proj.rotate(), mid: [number, number] = [-rot[0], -rot[1]];
      cx.clearRect(0, 0, size, size);
      cx.beginPath(); path({ type: "Sphere" }); cx.fillStyle = C.sea; cx.fill();
      cx.beginPath(); path(grid); cx.strokeStyle = C.line; cx.lineWidth = 1; cx.stroke();
      cx.beginPath(); path(land); cx.fillStyle = C.land; cx.fill();
      const circle = circleOf(z);
      cx.beginPath(); path(circle); cx.fillStyle = "rgba(255,201,61,.3)"; cx.fill();
      cx.strokeStyle = C.zone; cx.lineWidth = 3; cx.stroke();
      // Oldest first, so the newest quakes sit on top.
      for (let i = qs.length - 1; i >= 0; i--) {
        const q = qs[i];
        if (geoDistance([q.lon, q.lat], mid) > Math.PI / 2 - 0.02) continue;
        const [x, y] = proj([q.lon, q.lat])!;
        const r = (1.6 + (q.mag - 4.5) * 3.4) * Math.max(0.75, R / 330);
        const age = (Date.now() - q.time) / 86_400_000;
        cx.globalAlpha = Math.max(0.45, 1 - age / 9);
        cx.beginPath(); cx.arc(x, y, r + 1.5, 0, 7); cx.fillStyle = C.quake; cx.fill();
        if (inZone(z, q)) { cx.globalAlpha = 1; cx.strokeStyle = "#fff"; cx.lineWidth = 2; cx.stroke(); }
        // Only the latest quake keeps ringing.
        if (i === 0 && !calm()) {
          const k = (t % 2600) / 2600;
          cx.globalAlpha = 1 - k; cx.beginPath(); cx.arc(x, y, r + 3 + k * R * 0.13, 0, 7);
          cx.strokeStyle = C.quake; cx.lineWidth = 2; cx.stroke();
        }
        cx.globalAlpha = 1;
      }
    };
    const loop = (t: number) => { paint(t); frame = visible && !calm() ? requestAnimationFrame(loop) : 0; };
    draw.current = () => { if (!frame) paint(); };

    const fit = () => {
      size = cv.clientWidth;
      const d = Math.min(devicePixelRatio || 1, 2);
      cv.width = cv.height = Math.round(size * d);
      cx.setTransform(d, 0, 0, d, 0, 0);
      proj.scale(size / 2 - 2).translate([size / 2, size / 2]);
      paint();
    };
    const ro = new ResizeObserver(fit); ro.observe(cv); fit();
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible && !frame) loop(performance.now()); });
    io.observe(cv);

    turnTo.current = (lon, lat) => {
      cancelAnimationFrame(fly);
      const from = proj.rotate(), path_ = geoInterpolate([-from[0], -from[1]], [lon, Math.max(-60, Math.min(60, lat - 8))]);
      const t0 = performance.now(), ms = calm() ? 0 : 800;
      const step = (t: number) => {
        const k = ms ? Math.min(1, (t - t0) / ms) : 1, p = path_(1 - (1 - k) ** 3);
        proj.rotate([-p[0], -p[1]]); draw.current();
        if (k < 1) fly = requestAnimationFrame(step);
      };
      fly = requestAnimationFrame(step);
    };

    let down: { x: number; y: number; r: [number, number, number]; moved: boolean } | null = null;
    const pd = (e: PointerEvent) => { cancelAnimationFrame(fly); cv.setPointerCapture(e.pointerId); down = { x: e.clientX, y: e.clientY, r: proj.rotate(), moved: false }; };
    const pm = (e: PointerEvent) => {
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (!down.moved && Math.hypot(dx, dy) < 6) return;
      down.moved = true;
      const k = 57.3 / (size / 2);
      proj.rotate([down.r[0] + dx * k, Math.max(-80, Math.min(80, down.r[1] - dy * k))]); draw.current();
    };
    const pu = (e: PointerEvent) => {
      const click = down && !down.moved; down = null;
      if (!click) return;
      const b = cv.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
      if (Math.hypot(x - size / 2, y - size / 2) > size / 2 - 3) return;
      const p = proj.invert!([x, y]);
      if (p) { skipTurn.current = true; live.current.onPick(p[1], p[0]); }
    };
    const pc = () => { down = null; };
    cv.addEventListener("pointerdown", pd); cv.addEventListener("pointermove", pm); cv.addEventListener("pointerup", pu); cv.addEventListener("pointercancel", pc);
    return () => {
      ro.disconnect(); io.disconnect(); cancelAnimationFrame(frame); cancelAnimationFrame(fly);
      cv.removeEventListener("pointerdown", pd); cv.removeEventListener("pointermove", pm); cv.removeEventListener("pointerup", pu); cv.removeEventListener("pointercancel", pc);
    };
    // The canvas reads the latest props through `live`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { draw.current(); }, [zone, quakes]);
  useEffect(() => {
    if (skipTurn.current) skipTurn.current = false;
    else turnTo.current(zone.lon / 100, zone.lat / 100);
  }, [zone.lat, zone.lon]);

  return <canvas ref={ref} className="globe" role="img" aria-label={`Globe with ${quakes.length} quakes of magnitude 4.5 or more from the last seven days, and your circle. Choose a place from the list to move it with the keyboard.`} />;
}

/** A small still map of one circle. */
export function MiniMap({ zone }: { zone: Zone }) {
  const S = 132;
  const proj = geoAzimuthalEqualArea().rotate([-zone.lon / 100, -zone.lat / 100]).clipAngle(60)
    .translate([S / 2, S / 2]).scale((S * 0.3 * 57.3) / Math.max(zone.radiusKm / KM_PER_DEG, 1.6));
  const path = geoPath(proj.clipExtent([[0, 0], [S, S]]));
  return (
    <svg className="mini" viewBox={`0 0 ${S} ${S}`} aria-hidden="true">
      <rect width={S} height={S} fill={C.sea} />
      <path d={path(land) ?? ""} fill={C.land} />
      <path d={path(circleOf(zone)) ?? ""} fill="rgba(255,201,61,.3)" stroke={C.zone} strokeWidth="2.5" />
    </svg>
  );
}

/** The week as a seismograph line: one spike per quake, taller for stronger, bright inside the circle. */
export function Trace({ quakes, zone }: { quakes: Quake[]; zone: Zone }) {
  const W = 1000, H = 90, now = Date.now(), span = 7 * 86_400_000;
  const hits = quakes.filter((q) => inZone(zone, q)).length;
  const items = [...quakes].reverse().map((q) => ({ x: ((q.time - (now - span)) / span) * W, h: 7 + (q.mag - 4.5) * 24, on: inZone(zone, q), q })).filter((s) => s.x > 0);
  return (
    <figure className="trace">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" x2={W} y1={H / 2} y2={H / 2} />
        {items.map(({ x, h, on, q }) => (
          <path key={q.id} className={on ? "on" : ""} d={`M${x - 5} ${H / 2}L${x - 2.5} ${H / 2 - h * 0.6}L${x} ${H / 2 + Math.min(h, 43)}L${x + 2} ${H / 2 - Math.min(h, 43)}L${x + 4.5} ${H / 2 + h * 0.35}L${x + 6} ${H / 2}`} />
        ))}
      </svg>
      <figcaption>
        <span>Seven days ago</span>
        <span>{quakes.length ? `${quakes.length} quakes of M4.5 or more this week, ${hits} that would have counted in your circle` : "Reading USGS…"}</span>
        <span>Now</span>
      </figcaption>
    </figure>
  );
}
