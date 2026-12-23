import { defineConfig, type Plugin } from "vite";
import { writeFileSync } from "node:fs";
import react from "@vitejs/plugin-react";

const LIVE = process.env.VITE_NETWORK === "bsc-testnet";

type Res = { status(c: number): Res; json(b: unknown): void; setHeader?(k: string, v: string): void };
const adapt = (res: import("node:http").ServerResponse): Res => {
  const out: Res = {
    status(c) { res.statusCode = c; return out; },
    json(b) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(b)); },
    setHeader(k, v) { res.setHeader(k, v); },
  };
  return out;
};

/**
 * Dev only: serves api/*.js the way Vercel does. /api/prove uses Primus when PRIMUS_* are in the
 * shell; on the LOCAL chain without them it signs with the local attestor instead (see
 * scripts/localsign.mjs). The live build never contains that path.
 */
const api = (): Plugin => ({
  name: "local-api",
  configureServer(server) {
    server.middlewares.use("/api/prove", async (req, res) => {
      let raw = "";
      for await (const c of req) raw += c;
      const usePrimus = LIVE || (process.env.PRIMUS_APP_ID && process.env.LOCAL_SIGNER !== "1");
      if (usePrimus) {
        const { default: handler } = await import("./api/prove.js");
        return handler({ method: req.method, headers: req.headers, body: raw }, adapt(res));
      }
      const out = adapt(res);
      try {
        const { check } = await import("./api/usgs.js");
        const { localAttest } = await import("./scripts/localsign.mjs");
        const b = JSON.parse(raw || "{}");
        const wrong = check(b);
        if (wrong) return out.status(400).json({ error: wrong });
        out.status(200).json(await localAttest(b, b.recipient));
      } catch (e) {
        out.status(400).json({ error: e instanceof Error ? e.message : String(e) });
      }
    });
  },
});

/** Dev only: the /deploy.html page saves the testnet addresses here. Accepts nothing but addresses. */
const save = (): Plugin => ({
  name: "save-deployment",
  configureServer(server) {
    server.middlewares.use("/api/save-deployment", async (req, res) => {
      let raw = "";
      for await (const c of req) raw += c;
      try {
        // Requiring JSON makes browsers ask first, so another site cannot post here.
        if (req.method !== "POST" || !req.headers["content-type"]?.startsWith("application/json")) throw new Error("POST JSON");
        const j = JSON.parse(raw);
        const addr = /^0x[0-9a-fA-F]{40}$/;
        if (j.chainId !== 97 || !Number.isInteger(j.block) || !addr.test(j.tremor) || !addr.test(j.token)) throw new Error("bad deployment");
        const out = { block: j.block, chainId: 97, token: j.token, tremor: j.tremor };
        writeFileSync(new URL("./src/deployments/97.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
        res.end("saved");
      } catch (e) {
        res.statusCode = 400;
        res.end(String(e));
      }
    });
  },
});

export default defineConfig({ plugins: [react(), api(), save()], server: { port: 5191 } });
