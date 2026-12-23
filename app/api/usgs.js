// The one USGS question Tremor asks: how many reviewed quakes in a circle, at or above a magnitude,
// between two UTC dates. The contract writes the same URL. Keep in step with QuakeProof.sol.
const BASE = "https://earthquake.usgs.gov/fdsnws/event/1/count?format=geojson&eventtype=earthquake&reviewstatus=reviewed";

const date = (day) => new Date(day * 86_400_000).toISOString().slice(0, 10);
const fixed2 = (v) => `${v < 0 ? "-" : ""}${Math.floor(Math.abs(v) / 100)}.${String(Math.abs(v) % 100).padStart(2, "0")}`;

/** zone: {lat, lon} in hundredths of a degree, radiusKm, mag in tenths. Days since 1970-01-01. */
export const url = (z, from, to) =>
  `${BASE}&starttime=${date(from)}&endtime=${date(to)}&latitude=${fixed2(z.lat)}&longitude=${fixed2(z.lon)}` +
  `&maxradiuskm=${z.radiusKm}&minmagnitude=${Math.floor(z.mag / 10)}.${z.mag % 10}`;

// Headers are not part of the signed request.
export const HEADER = { Accept: "application/json", "User-Agent": "Tremor/0.1" };
export const RESOLVES = [{ keyName: "count", parseType: "json", parsePath: "$.count" }];

const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/** What is wrong with the request body, or "" when it is a question the contract can use. */
export function check(b) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(b?.recipient ?? "")) return "Send a recipient: the 0x wallet that will submit the proof.";
  const z = b.zone ?? {};
  if (!int(z.lat, -9000, 9000) || !int(z.lon, -18000, 18000)) return "Send a zone with lat and lon in hundredths of a degree.";
  if (!int(z.radiusKm, 50, 1000)) return "The radius must be 50 to 1000 km.";
  if (!int(z.mag, 45, 90)) return "The magnitude must be 4.5 to 9.0, in tenths.";
  if (!int(b.from, 10_000, 40_000) || !int(b.to, 10_000, 40_000) || b.to <= b.from || b.to - b.from > 3650) return "Send from and to as UTC days, at most ten years apart.";
  return "";
}
