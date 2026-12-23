// Public USGS reads for the page, and proofs from /api/prove shaped for the contract. What the page
// reads here is for display; the contract believes only the proof.
import type { Address, Hex } from "viem";
// @ts-expect-error plain JS, shared with the server so both ask the same question
import { url as rawUrl } from "../../api/usgs.js";

export type Zone = { lat: number; lon: number; radiusKm: number; mag: number };
export const urlFor = rawUrl as (z: Zone, from: number, to: number) => string;

const cache = new Map<string, Promise<number>>();
/** The current USGS answer to the same question the proof will ask. */
export function count(z: Zone, from: number, to: number): Promise<number> {
  const u = urlFor(z, from, to);
  const hit = cache.get(u);
  if (hit) return hit;
  const p = fetch(u).then(async (r) => {
    if (!r.ok) throw new Error(`USGS answered ${r.status}. Try again in a moment.`);
    return Number((await r.json()).count);
  });
  cache.set(u, p);
  p.catch(() => cache.delete(u));
  setTimeout(() => cache.delete(u), 60_000);
  return p;
}

export type Quake = { id: string; mag: number; place: string; time: number; lon: number; lat: number; depth: number };
/** Every M4.5+ quake of the last seven days, newest first. */
export async function week(): Promise<Quake[]> {
  const r = await fetch("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson");
  if (!r.ok) throw new Error(`USGS answered ${r.status}.`);
  const j = await r.json();
  return (j.features as any[])
    .filter((f) => f.properties.type === "earthquake")
    .map((f) => ({
      id: f.id, mag: f.properties.mag, place: f.properties.place ?? "", time: f.properties.time,
      lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], depth: f.geometry.coordinates[2],
    }));
}

export async function prove(zone: Zone, from: number, to: number, recipient: Address) {
  const r = await fetch("/api/prove", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ zone, from, to, recipient }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `The proof service answered ${r.status}.`);
  return {
    recipient: j.recipient as Address,
    request: { url: j.request.url as string, header: j.request.header as string, method: j.request.method as string, body: j.request.body as string },
    reponseResolve: (j.reponseResolve as any[]).map((x) => ({ keyName: x.keyName as string, parseType: x.parseType as string, parsePath: x.parsePath as string })),
    data: j.data as string,
    attConditions: j.attConditions as string,
    timestamp: BigInt(j.timestamp),
    additionParams: j.additionParams as string,
    attestors: (j.attestors as any[]).map((a) => ({ attestorAddr: a.attestorAddr as Address, url: a.url as string })),
    signatures: j.signatures as Hex[],
  };
}

// ---- terms, as the contract computes them -----------------------------------------------------

export const HISTORY_DAYS = 3650;
/** Mirrors Tremor.premiumFor. null means the contract would refuse it as too shaky. */
export function premiumFor(payout: bigint, history: number, days: number): bigint | null {
  const p = (payout * (BigInt(history) * BigInt(days) * 13_000n + 100n * 3650n)) / (3650n * 10_000n);
  return p * 10_000n > payout * 5_000n ? null : p;
}

export const nice = (day: number, year = false) =>
  new Date(day * 86_400_000).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
export const mag = (m: number) => `M${(m / 10).toFixed(1)}`;

// ---- places ------------------------------------------------------------------------------------

export const CITIES: [string, number, number][] = [
  ["Tokyo", 35.68, 139.65], ["Istanbul", 41.01, 28.98], ["Tehran", 35.69, 51.39], ["San Francisco", 37.77, -122.42],
  ["Santiago", -33.45, -70.67], ["Jakarta", -6.21, 106.85], ["Mexico City", 19.43, -99.13], ["Kathmandu", 27.72, 85.32],
  ["Wellington", -41.29, 174.78], ["Manila", 14.6, 120.98], ["Lima", -12.05, -77.04], ["Taipei", 25.03, 121.57],
  ["Athens", 37.98, 23.73], ["Anchorage", 61.22, -149.9], ["Reykjavik", 64.15, -21.94], ["Port Moresby", -9.44, 147.18],
  ["Nuku'alofa", -21.14, -175.2], ["Los Angeles", 34.05, -118.24], ["Vancouver", 49.28, -123.12], ["Delhi", 28.61, 77.21],
  ["Kabul", 34.56, 69.21], ["Rome", 41.9, 12.5], ["Lisbon", 38.72, -9.14], ["Quito", -0.18, -78.47], ["San Jose", 9.93, -84.08],
  ["Petropavlovsk", 53.02, 158.65], ["Honolulu", 21.31, -157.86], ["London", 51.51, -0.13], ["New York", 40.71, -74.01],
  ["Nairobi", -1.29, 36.82], ["Sydney", -33.87, 151.21], ["Suva", -18.14, 178.44], ["Addis Ababa", 9.03, 38.74], ["Tashkent", 41.3, 69.24],
];

export function km(aLat: number, aLon: number, bLat: number, bLon: number) {
  const r = Math.PI / 180, h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function placeName(lat: number, lon: number): string {
  let best = CITIES[0], d = Infinity;
  for (const c of CITIES) { const x = km(lat, lon, c[1], c[2]); if (x < d) { d = x; best = c; } }
  if (d < 60) return best[0];
  if (d < 1800) return `${Math.round(d / 10) * 10} km from ${best[0]}`;
  return `${Math.abs(lat).toFixed(1)}°${lat < 0 ? "S" : "N"} ${Math.abs(lon).toFixed(1)}°${lon < 0 ? "W" : "E"}`;
}
export const inZone = (z: Zone, q: Quake) => q.mag >= z.mag / 10 && km(z.lat / 100, z.lon / 100, q.lat, q.lon) <= z.radiusKm;
