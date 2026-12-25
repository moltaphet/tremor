import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import { abi, chainNow, connect, EXPLORER, LIVE, loadDeployment, localAddress, PERSONAS, pub, send, short, skipDay, toUnits, usd, type Actor, type Deployment } from "./lib/chain";
import { CITIES, count, HISTORY_DAYS, mag, nice, placeName, premiumFor, prove, week, type Quake, type Zone } from "./lib/quakes";
import { Globe, Trace } from "./ui/Globe";
import { Ticket, type Policy } from "./ui/Ticket";
import { Pool, type PoolState } from "./ui/Pool";
import { Note, useTask } from "./ui/parts";

type Snap = PoolState & { now: number; policies: Policy[] };
const read = (d: Deployment, fn: string, args: readonly unknown[] = [], c: "Tremor" | "DemoToken" = "Tremor") =>
  pub.readContract({ address: c === "Tremor" ? d.tremor : d.token, abi: abi[c] as never, functionName: fn as never, args: args as never }) as Promise<any>;

async function snapshot(d: Deployment, me: Address | null): Promise<Snap> {
  const [now, n, assets, locked, total] = await Promise.all([chainNow(), read(d, "count"), read(d, "assets"), read(d, "locked"), read(d, "totalShares")]);
  const raw = await Promise.all(Array.from({ length: Number(n) }, (_, i) => read(d, "get", [BigInt(i)])));
  const [balance, allowance, shares] = me
    ? await Promise.all([read(d, "balanceOf", [me], "DemoToken"), read(d, "allowance", [me, d.tremor], "DemoToken"), read(d, "sharesOf", [me])])
    : [0n, 0n, 0n];
  return { now, assets, locked, total, balance, allowance, shares, policies: raw.map((p, id) => ({ id, ...p })).reverse() };
}

const MAGS = [45, 50, 55, 60, 70];
const DAYS = [1, 7, 30, 90];

export function App() {
  const [dep, setDep] = useState<Deployment | null | undefined>(undefined);
  const [actor, setActor] = useState<Actor | null>(LIVE ? null : { address: localAddress("buyer"), persona: "buyer" });
  const [snap, setSnap] = useState<Snap | null>(null);
  const [quakes, setQuakes] = useState<Quake[]>([]);
  const [zone, setZone] = useState<Zone>({ lat: 3568, lon: 13965, radiusKm: 300, mag: 50 });
  const [days, setDays] = useState(7);
  const [payout, setPayout] = useState("1000");
  const [history, setHistory] = useState<number | null>(null);
  const [histErr, setHistErr] = useState("");
  const buyTask = useTask();
  const proof = useRef<{ key: string; a: Awaited<ReturnType<typeof prove>>; at: number } | null>(null);
  const topTask = useTask();

  useEffect(() => { loadDeployment().then(setDep); }, []);
  useEffect(() => {
    const go = () => week().then(setQuakes, () => {});
    go();
    const t = setInterval(go, 120_000);
    return () => clearInterval(t);
  }, []);

  const refresh = useCallback(async () => {
    if (!dep) return;
    try { setSnap(await snapshot(dep, actor?.address ?? null)); } catch { /* keep the last good view */ }
  }, [dep, actor]);
  useEffect(() => {
    refresh();
    const look = () => { if (!document.hidden) refresh(); };
    const t = setInterval(look, LIVE ? 10_000 : 3000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", look); };
  }, [refresh]);

  const today = Math.floor((snap?.now ?? Date.now() / 1000) / 86400);
  // The price: ask USGS the same question the proof will, once the controls settle.
  useEffect(() => {
    let on = true;
    setHistory(null); setHistErr("");
    const t = setTimeout(() => count(zone, today - HISTORY_DAYS, today).then((n) => on && setHistory(n), (e) => on && setHistErr(e.message)), 350);
    return () => { on = false; clearTimeout(t); };
  }, [zone, today]);

  const want = useMemo(() => { try { return toUnits(payout); } catch { return 0n; } }, [payout]);
  const price = history === null ? undefined : premiumFor(want, history, days);
  const cap = snap ? (() => { const one = snap.assets / 5n, all = (snap.assets * 8n) / 10n - snap.locked; return one < all ? one : all > 0n ? all : 0n; })() : 0n;
  const problem =
    history === null ? ""
    : price === null ? "Too shaky to insure for this long. Try fewer days, a smaller circle or a bigger magnitude."
    : want < 10n ** 18n ? "Enter a payout of at least 1 tUSD."
    : snap && want > cap ? `The pool can promise up to ${usd(cap)} tUSD on one cover right now.`
    : snap && actor && snap.balance < price! ? "You need more test dollars. Get some at the top of the page."
    : "";
  const where = placeName(zone.lat / 100, zone.lon / 100);
  const pick = (lat: number, lon: number) => setZone((z) => ({ ...z, lat: Math.round(lat * 100), lon: Math.round(lon * 100) }));
  const city = CITIES.findIndex((c) => Math.round(c[1] * 100) === zone.lat && Math.round(c[2] * 100) === zone.lon);

  const wallet = () => topTask.run("Connecting…", async () => { setActor({ address: await connect() }); });
  const mint = () => topTask.run("Getting test dollars…", async (say) => { await send(actor!, dep!.token, "DemoToken", "mint", [actor!.address, toUnits("1000")], say); await refresh(); });
  const buy = () =>
    buyTask.run(LIVE ? "Primus is reading ten years of USGS history. About 15 seconds…" : "Making a local test proof…", async (say) => {
      const cost = price!;
      // A proof is good for an hour, so a cancelled or failed transaction can reuse it.
      const key = JSON.stringify([zone, today, actor!.address]);
      const old = proof.current;
      const a = old?.key === key && Date.now() - old.at < 45 * 60_000 ? old.a : await prove(zone, today - HISTORY_DAYS, today, actor!.address);
      if (a !== old?.a) proof.current = { key, a, at: Date.now() };
      if (snap!.allowance < cost) await send(actor!, dep!.token, "DemoToken", "approve", [dep!.tremor, cost], (t) => say(`Step 1 of 2, allow ${usd(cost)} tUSD. ${t}`));
      await send(actor!, dep!.tremor, "Tremor", "buy", [zone, days, want, cost, today, a], (t) => say(`Step 2 of 2, buy the cover. ${t}`));
      await refresh();
      return `Covered. It starts ${nice(today + 1)} at 00:00 UTC.`;
    });

  const me = actor?.address.toLowerCase();
  const mine = snap?.policies.filter((p) => p.holder.toLowerCase() === me) ?? [];
  const rest = snap?.policies.filter((p) => p.holder.toLowerCase() !== me) ?? [];

  return (
    <>
      <header className="top">
        <a className="mark" href="#top"><i aria-hidden="true" />Tremor</a>
        <div className="me">
          {!LIVE && PERSONAS.map((p) => (
            <button key={p} className="tab" aria-pressed={actor?.persona === p} onClick={() => setActor({ address: localAddress(p), persona: p })}>{p}</button>
          ))}
          {!LIVE && snap && <button className="tab" onClick={() => skipDay().then(refresh)} title="Local chain only">{nice(today, true)}, skip a day</button>}
          {actor && snap && <span>{usd(snap.balance)} tUSD <button className="link" onClick={mint} disabled={topTask.busy}>Get 1,000</button></span>}
          {actor ? <span title={actor.address}>{short(actor.address)}</span> : <button className="btn small" onClick={wallet}>Connect wallet</button>}
        </div>
      </header>
      {topTask.status && <div className="wrap"><Note status={topTask.status} /></div>}

      <main id="top">
        <section className="stage">
          <div className="pitch">
            <h1>If it shakes, you get paid.</h1>
            <p className="lede">Put a circle anywhere on Earth. When a strong enough quake hits inside it, the payout is yours. Nobody inspects anything.</p>

            <form className="builder" onSubmit={(e) => { e.preventDefault(); buy(); }}>
              <label className="field"><span>Place, or click the globe</span>
                <select value={city} onChange={(e) => { const c = CITIES[Number(e.target.value)]; if (c) pick(c[1], c[2]); }}>
                  {city < 0 && <option value={-1}>{where}</option>}
                  {CITIES.map((c, i) => <option key={c[0]} value={i}>{c[0]}</option>)}
                </select></label>
              <label className="field"><span>Within <b>{zone.radiusKm} km</b></span>
                <input type="range" min={50} max={1000} step={50} value={zone.radiusKm} onChange={(e) => setZone((z) => ({ ...z, radiusKm: Number(e.target.value) }))} /></label>
              <Pick label="Magnitude at least" opts={MAGS.map((m) => [m, (m / 10).toFixed(1)])} value={zone.mag} set={(m) => setZone((z) => ({ ...z, mag: m }))} />
              <Pick label="For how many days" opts={DAYS.map((d) => [d, String(d)])} value={days} set={setDays} />
              <label className="field"><span>Payout in tUSD</span>
                <input inputMode="decimal" value={payout} onChange={(e) => setPayout(e.target.value.replace(/[^0-9.]/g, ""))} /></label>

              <div className="quote" aria-live="polite">
                <div className="price"><b>{price === undefined ? "…" : price === null ? "No" : usd(price)}</b><span>{price === null ? "offer here" : "tUSD, once"}</span></div>
                <p>{histErr || (history === null ? "Counting ten years of quakes…" : `${history.toLocaleString("en-US")} quake${history === 1 ? "" : "s"} of ${mag(zone.mag)} or more hit this circle in the last ten years. That sets the price.`)}</p>
              </div>
              {problem && <p className="problem">{problem}</p>}
              {actor
                ? <button className="btn hot wide" disabled={!dep || !snap || !price || !!problem || buyTask.busy}>{city < 0 ? "Cover this circle" : `Cover ${where}`}</button>
                : <button type="button" className="btn hot wide" onClick={wallet}>Connect a wallet to buy</button>}
              {dep === null && <p className="problem">{LIVE ? "This build has no contract address yet." : "No local contract found. Start the local chain and deploy, as the README shows."}</p>}
              <Note status={buyTask.status} />
            </form>
          </div>
          <div className="world">
            <Globe zone={zone} quakes={quakes} onPick={pick} />
          </div>
          <Trace quakes={quakes} zone={zone} />
        </section>

        <div className="wrap">
          {snap && (mine.length > 0 || rest.length > 0) && (
            <section className="covers" aria-labelledby="cov-h">
              <h2 id="cov-h">{mine.length ? "Your cover" : "Open cover"}</h2>
              {(mine.length ? mine : rest).map((p) => <Ticket key={p.id} p={p} dep={dep!} actor={actor} now={snap.now} onDone={refresh} />)}
              {mine.length > 0 && rest.length > 0 && <>
                <h2 className="second">Everyone else's</h2>
                {rest.map((p) => <Ticket key={p.id} p={p} dep={dep!} actor={actor} now={snap.now} onDone={refresh} />)}
              </>}
            </section>
          )}
          {dep && snap && <Pool s={snap} dep={dep} actor={actor} onDone={refresh} />}
          <section className="how" aria-labelledby="how-h">
            <h2 id="how-h">Why nobody has to be trusted</h2>
            <div className="cols">
              <div><h3>The price is proven</h3><p>Primus zkTLS signs what the U.S. Geological Survey says about your exact circle over ten years. The contract turns that count into a price, the same way for everyone.</p></div>
              <div><h3>The quake is proven</h3><p>A claim is the same question asked about your dates. If the signed answer is one or more, the contract pays. Anyone can send it in for you.</p></div>
              <div><h3>The timing is fair</h3><p>Cover starts at the next midnight UTC, so buying after you feel a quake does nothing. USGS has seven days after the end to finish its review.</p></div>
            </div>
            <p className="small">Prices assume the coming days look like the last ten years. Right after a big quake they do not, because aftershocks are more likely. Not affiliated with USGS.</p>
          </section>
        </div>
      </main>
      <footer className="wrap foot">
        <span>Test dollars on BNB Smart Chain testnet. This is a demo, not insurance.</span>
        {LIVE && dep && <a href={`${EXPLORER}/address/${dep.tremor}`} target="_blank" rel="noreferrer">Contract on BscScan</a>}
      </footer>
    </>
  );
}

function Pick({ label, opts, value, set }: { label: string; opts: [number, string][]; value: number; set: (v: number) => void }) {
  return (
    <fieldset className="field"><legend>{label}</legend>
      <div className="seg">{opts.map(([v, t]) => (
        <label key={v}><input type="radio" name={label} checked={v === value} onChange={() => set(v)} /><span>{t}</span></label>
      ))}</div>
    </fieldset>
  );
}
