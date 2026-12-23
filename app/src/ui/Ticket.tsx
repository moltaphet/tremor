import { useEffect, useState } from "react";
import { LIVE, send, short, usd, type Actor, type Deployment } from "../lib/chain";
import { count, mag, nice, placeName, prove, type Zone } from "../lib/quakes";
import { MiniMap } from "./Globe";
import { Note, useTask } from "./parts";

export type Policy = { id: number; holder: `0x${string}`; payout: bigint; premium: bigint; fromDay: number; toDay: number; state: number; zone: Zone };
const CLAIM_DAYS = 7;

export function Ticket({ p, dep, actor, now, onDone }: { p: Policy; dep: Deployment; actor: Actor | null; now: number; onDone: () => void }) {
  const today = Math.floor(now / 86400);
  const [hits, setHits] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const task = useTask();
  const started = today >= p.fromDay;
  const upTo = Math.min(p.toDay, today + 1);

  useEffect(() => {
    if (p.state !== 1 || !started) return;
    let on = true;
    const look = () => count(p.zone, p.fromDay, upTo).then((n) => { if (on) { setHits(n); setFailed(false); } }, () => on && setFailed(true));
    look();
    const t = setInterval(look, 60_000);
    return () => { on = false; clearInterval(t); };
  }, [p.id, p.state, started, upTo]);

  const closed = now >= (p.toDay + CLAIM_DAYS) * 86400;
  const kind = p.state === 2 ? "paid" : p.state === 3 ? "over" : closed ? "closed" : !started ? "waiting" : hits ? "hit" : today >= p.toDay ? "quiet" : "watching";
  const mine = actor?.address.toLowerCase() === p.holder.toLowerCase();
  const line = {
    paid: `Paid ${usd(p.payout)} tUSD`,
    over: "Ended without a quake",
    closed: "Claim window closed",
    waiting: `Starts ${nice(p.fromDay)}, 00:00 UTC`,
    hit: `${hits} quake${hits === 1 ? "" : "s"} hit. ${mine ? "You are" : "The holder is"} owed ${usd(p.payout)} tUSD`,
    quiet: `No quake listed. Late reviews still count until ${nice(p.toDay + CLAIM_DAYS)}`,
    watching: failed ? "Could not reach USGS. Trying again soon" : hits === null ? "Asking USGS…" : `No quake so far, ${p.toDay - today} day${p.toDay - today === 1 ? "" : "s"} left`,
  }[kind];

  const claim = () =>
    task.run(LIVE ? "Primus is reading USGS. About 15 seconds…" : "Making a local test proof…", async (say) => {
      const a = await prove(p.zone, p.fromDay, p.toDay, actor!.address);
      say("Proof ready. Claiming…");
      await send(actor!, dep.tremor, "Tremor", "claim", [BigInt(p.id), a], say);
      onDone();
    });
  const expire = () =>
    task.run("Closing it…", async (say) => {
      await send(actor!, dep.tremor, "Tremor", "expire", [BigInt(p.id)], say);
      onDone();
    });

  return (
    <article className={`ticket ${kind}`}>
      <MiniMap zone={p.zone} />
      <div className="body">
        <h3>{placeName(p.zone.lat / 100, p.zone.lon / 100)}</h3>
        <p className="terms">{mag(p.zone.mag)} or more within {p.zone.radiusKm} km, {nice(p.fromDay)} to {nice(p.toDay - 1)}</p>
        <p className="state">{line}</p>
        {kind === "hit" && actor && <button className="btn hot" onClick={claim} disabled={task.busy}>Prove it and get paid</button>}
        {kind === "closed" && actor && <button className="btn" onClick={expire} disabled={task.busy}>Release the pool's money</button>}
        <Note status={task.status} />
      </div>
      <div className="stub">
        <span className="amount">{usd(p.payout)}</span>
        <span>tUSD if it shakes</span>
        <span className="cost">cost {usd(p.premium)}{mine ? "" : `, held by ${short(p.holder)}`}</span>
      </div>
    </article>
  );
}
