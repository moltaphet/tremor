// Renders submission.html (SHOT=1 first captures the live site to site.png and cover.png) to PDF with headless Chrome, after every web font has loaded.
// Usage: node docs/submission/render.mjs  (Node 22+, for the built-in WebSocket)
import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = 9333;
const proc = spawn(chrome, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "tremor-pdf-"))}`, "about:blank"], { stdio: "ignore" });
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    await new Promise((r) => setTimeout(r, 200));
    target = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((l) => l.find((t) => t.type === "page")).catch(() => null);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (m) => { const j = JSON.parse(m.data); if (j.id && pending.has(j.id)) { pending.get(j.id)(j); pending.delete(j.id); } });
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send("Page.enable");
  if (process.env.SHOT) {
    // A picture of the live site for the PDF, at a desktop size.
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
    await send("Page.navigate", { url: "https://tremor-delta.vercel.app" });
    await new Promise((r) => setTimeout(r, 9000));
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(here, "site.png"), Buffer.from(shot.result.data, "base64"));
    // The open cover and the pool, as any visitor sees them.
    const box = await send("Runtime.evaluate", { returnByValue: true, expression: "(() => { const a = document.querySelector('.covers').getBoundingClientRect(), b = document.querySelector('.pool').getBoundingClientRect(); return { x: 0, y: a.top + scrollY, width: 1280, height: b.bottom - a.top }; })()" });
    const part = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...box.result.result.value, scale: 1 } });
    writeFileSync(join(here, "cover.png"), Buffer.from(part.result.data, "base64"));
    await send("Emulation.clearDeviceMetricsOverride");
  }
  await send("Page.navigate", { url: "file://" + join(here, "submission.html") });
  const fonts = await send("Runtime.evaluate", {
    awaitPromise: true, returnByValue: true,
    expression: `new Promise(r => addEventListener('load', r, { once: true }) || (document.readyState === 'complete' && r())).catch(()=>0)
      .then(() => new Promise(r => setTimeout(r, 1500))).then(() => document.fonts.ready)
      .then(() => [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family + ' ' + f.weight + ' ' + f.stretch))`,
  });
  console.log("loaded fonts:", JSON.stringify(fonts.result?.result?.value));
  if (process.env.PREVIEW) {
    // One PNG per page, for checking the layout with the same fonts the PDF gets.
    await send("Emulation.setDeviceMetricsOverride", { width: 794, height: 1123, deviceScaleFactor: 1.4, mobile: false });
    const boxes = await send("Runtime.evaluate", { returnByValue: true, expression: "[...document.querySelectorAll('.page')].map(p => { const r = p.getBoundingClientRect(); return [r.x + scrollX, r.y + scrollY, r.width, r.height]; })" });
    for (const [i, [x, y, width, height]] of boxes.result.result.value.entries()) {
      const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x, y, width, height, scale: 1 } });
      writeFileSync(join(process.env.PREVIEW, `page-${i + 1}.png`), Buffer.from(shot.result.data, "base64"));
    }
  }
  const pdf = await send("Page.printToPDF", { printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false });
  writeFileSync(join(here, "..", "Tremor-Primus-Builder-Submission.pdf"), Buffer.from(pdf.result.data, "base64"));
  console.log("written");
  ws.close();
} finally {
  proc.kill();
}
