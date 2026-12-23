// Vercel function: one real Primus attestation of a PUBLIC USGS earthquake count, bound to
// `recipient` (the wallet that will submit it). The Primus app secret lives only here.
//   POST /api/prove {"zone":{"lat":3568,"lon":13965,"radiusKm":300,"mag":50},"from":17160,"to":20810,"recipient":"0x…"}
// Returns the attestation as Primus gives it. The contract repeats every check.
import { createRequire } from "node:module";
import { url, check, HEADER, RESOLVES } from "./usgs.js";

const ATTESTOR = "0x5ed3176045f68617b0958a61ac1868875c98c14d";
const PROXY = "wss://api2.padolabs.org";
const BASE = "https://api.padolabs.org";

// SDK 0.3.8 shipped pointing at Primus's TEST servers. Refuse unless every endpoint is production.
const origin = (u) => { try { const x = new URL(u); return `${x.protocol}//${x.host}`; } catch { return String(u); } };
function pin(obj, keys, want) {
  for (const k of keys) if (origin(obj?.[k]) !== want) throw new Error(`${k} is not production`);
}

let ready; // one initialised SDK per warm instance
async function sdk() {
  ready ??= (async () => {
    const env = createRequire(import.meta.url)("@primuslabs/zktls-core-sdk/dist/config/env.js");
    pin(env, ["PRIMUS_PROXY_URL", "PRIMUS_MPC_URL", "PROXY_URL"], PROXY);
    pin(env, ["BASE_SERVICE_URL", "BASEAPI"], BASE);
    if (String(env.PADO_ADDRESS).toLowerCase() !== ATTESTOR) throw new Error("unexpected attestor");
    const { default: primus } = await import("@primuslabs/zktls-core-sdk");
    const z = new primus.PrimusCoreTLS();
    await z.init(process.env.PRIMUS_APP_ID, process.env.PRIMUS_APP_SECRET, "wasm");
    pin(z.algoUrls, ["primusProxyUrl", "primusMpcUrl", "proxyUrl"], PROXY); // init() may swap them
    return z;
  })().catch((e) => { ready = undefined; throw e; });
  return ready;
}

/** One attestation. Throws with a readable message. */
export async function attest(q, recipient) {
  const request = { url: url(q.zone, q.from, q.to), method: "GET", header: HEADER, body: "" };
  const z = await sdk();
  const r = z.generateRequestParams(request, RESOLVES, { userAddress: recipient });
  r.setAttMode({ algorithmType: "proxytls" });
  const att = await z.startAttestation(r);
  if (att?.attestors?.[0]?.attestorAddr?.toLowerCase() !== ATTESTOR || att.request?.url !== request.url) {
    throw new Error("Primus returned a proof this app does not expect.");
  }
  return att;
}

// A small brake per warm instance, so one visitor cannot spend the project's Primus quota.
const recent = new Map();
function tooSoon(key) {
  const now = Date.now(), last = recent.get(key) ?? 0;
  if (now - last < 20_000) return true;
  recent.set(key, now);
  if (recent.size > 5000) recent.clear();
  return false;
}

export const readBody = (req) => {
  try { return typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body ?? {}; } catch { return null; }
};

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
  const body = readBody(req);
  if (!body) return res.status(400).json({ error: "Send JSON." });
  const wrong = check(body);
  if (wrong) return res.status(400).json({ error: wrong });
  const missing = ["PRIMUS_APP_ID", "PRIMUS_APP_SECRET"].filter((k) => !process.env[k]?.trim());
  if (missing.length) {
    // Names only, never values.
    return res.status(503).json({ error: `This deployment has no Primus project configured (missing ${missing.join(", ")}).` });
  }
  if (tooSoon(`${req.headers?.["x-forwarded-for"] ?? ""}|${body.recipient.toLowerCase()}`)) {
    return res.status(429).json({ error: "One proof every 20 seconds. Try again shortly." });
  }
  try {
    return res.status(200).json(await attest(body, body.recipient));
  } catch (e) {
    const m = e instanceof Error ? e.message : typeof e === "object" ? JSON.stringify(e) : String(e);
    return res.status(502).json({ error: `Primus could not make the proof: ${m}` });
  }
}
