// Copies the ABIs the app needs from the Foundry build into src/abi.json.
import { readFileSync, writeFileSync } from "node:fs";
const files = { Tremor: "Tremor", DemoToken: "DemoToken" };
const out = {};
const code = {};
for (const [n, f] of Object.entries(files)) {
  const file = new URL(`../../contracts/out/${f}.sol/${n}.json`, import.meta.url);
  try { const j = JSON.parse(readFileSync(file, "utf8")); out[n] = j.abi; code[n] = j.bytecode.object; }
  catch {
    // Hosts without Foundry (Vercel) build from the committed src/abi.json.
    try { readFileSync(new URL("../src/abi.json", import.meta.url)); console.log(`no contracts/out for ${n}; keeping the committed abi.json`); process.exit(0); }
    catch { throw new Error(`missing ${n}: run "forge build" in contracts/ first`); }
  }
}
writeFileSync(new URL("../src/abi.json", import.meta.url), JSON.stringify(out));
// Only a local deploy page would use bytecode; it is rebuilt from contracts/out and not committed.
writeFileSync(new URL("../src/bytecode.json", import.meta.url), JSON.stringify(code));
console.log("abi.json written:", Object.keys(files).join(", "));
