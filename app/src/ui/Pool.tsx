import { useState } from "react";
import { send, toUnits, usd, type Actor, type Deployment } from "../lib/chain";
import { Note, useTask } from "./parts";

export type PoolState = { assets: bigint; locked: bigint; total: bigint; shares: bigint; balance: bigint; allowance: bigint };

export function Pool({ s, dep, actor, onDone }: { s: PoolState; dep: Deployment; actor: Actor | null; onDone: () => void }) {
  const [amt, setAmt] = useState("500");
  const task = useTask();
  const used = s.assets ? Number((s.locked * 1000n) / s.assets) / 10 : 0;
  const mine = s.total ? ((s.assets - s.locked) * s.shares) / s.total : 0n;
  const v = (() => { try { return toUnits(amt); } catch { return 0n; } })();

  const add = () =>
    task.run("Adding to the pool…", async (say) => {
      if (s.allowance < v) await send(actor!, dep.token, "DemoToken", "approve", [dep.tremor, v], (t) => say(`Step 1 of 2, allow the pool to take ${amt} tUSD. ${t}`));
      await send(actor!, dep.tremor, "Tremor", "add", [v], (t) => say(`Step 2 of 2, add the money. ${t}`));
      onDone();
      return `Added ${usd(v)} tUSD to the pool.`;
    });
  const leave = () =>
    task.run("Taking your share out…", async (say) => {
      await send(actor!, dep.tremor, "Tremor", "remove", [s.shares], say);
      onDone();
      return "Your share is back in your wallet.";
    });

  return (
    <section className="pool" aria-labelledby="pool-h">
      <div>
        <h2 id="pool-h">Be the insurer</h2>
        <p>The pool pays every claim and keeps every premium. Add to it and you own a share of both.</p>
      </div>
      <div className="gauge">
        <p><b>{usd(s.assets)}</b> tUSD in the pool, <b>{usd(s.locked)}</b> promised to open cover</p>
        <div className="bar" role="img" aria-label={`${used}% of the pool is promised; the limit is 80%`}><i style={{ width: `${used}%` }} /><em /></div>
        <p className="small">New cover stops at 80%, so the pool can always pay everyone.</p>
      </div>
      {actor && (
        <div className="stake">
          <form className="row" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <label className="field"><span>Amount in tUSD</span>
              <input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} /></label>
            <button className="btn" disabled={task.busy || v < 10n ** 18n || v > s.balance}>Add to the pool</button>
          </form>
          {s.shares > 0n && (
            <p className="small">You could take out {usd(mine)} tUSD now. Leaving is priced as if every open cover gets paid.{" "}
              <button className="link" onClick={leave} disabled={task.busy}>Take it out</button></p>
          )}
          <Note status={task.status} />
        </div>
      )}
    </section>
  );
}
