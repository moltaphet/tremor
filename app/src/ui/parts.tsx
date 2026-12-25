import { useState } from "react";

export type Status = { kind: "busy" | "ok" | "err"; text: string } | null;

/** Browser wallets reject with plain { code, message } objects, not Errors. */
function plain(e: unknown): string {
  const { code, message } = (e ?? {}) as { code?: number; message?: string };
  if (code === 4001) return "You cancelled it in your wallet.";
  if (code === -32002 || /already processing/i.test(message ?? "")) return "Your wallet already has a request open. Open the wallet, answer it, then try again.";
  return message || String(e);
}

/** Runs `fn`, showing progress and a plain-language result. */
export function useTask() {
  const [status, setStatus] = useState<Status>(null);
  const busy = status?.kind === "busy";
  async function run(label: string, fn: (say: (text: string) => void) => Promise<string | void>) {
    setStatus({ kind: "busy", text: label });
    const say = (text: string) => setStatus({ kind: "busy", text });
    try {
      const done = await fn(say);
      setStatus(done ? { kind: "ok", text: done } : null);
    } catch (e) {
      setStatus({ kind: "err", text: plain(e) });
    }
  }
  return { status, busy, run, clear: () => setStatus(null) };
}

export function Note({ status }: { status: Status }) {
  if (!status) return null;
  return (
    <p className={`note ${status.kind}`} role={status.kind === "err" ? "alert" : "status"}>
      {status.kind === "busy" && <span className="spark" aria-hidden="true" />}
      {status.text}
    </p>
  );
}

