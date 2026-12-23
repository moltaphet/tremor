// LOCAL ONLY (served by the dev server, not part of the hosted build): puts Tremor on BNB Smart
// Chain testnet from the visitor's browser wallet, so no private key is typed anywhere, then fills
// the pool with test dollars. Saves the addresses to src/deployments/97.json.
// /deploy.html?rehearse does the same against the local anvil chain and saves nothing.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPublicClient, createWalletClient, custom, encodeDeployData, encodeFunctionData, http, parseUnits, type Address, type Hex } from "viem";
import { bscTestnet, foundry } from "viem/chains";
import abis from "./abi.json";
import "./styles.css";

// Flip to true only once a real Primus proof of the USGS count passes contracts/test. The proof
// format is baked into the contract, so deploying before that could waste the deployment.
const PROOF_CHECKED = false;

const REHEARSE = new URLSearchParams(location.search).has("rehearse");
const CHAIN = REHEARSE ? foundry : bscTestnet;
const RPC = REHEARSE ? "http://127.0.0.1:8548" : "https://bsc-testnet.nodereal.io/v1/e9a36765eb8a40b9bd12e680a1fd2bc5";
const PRIMUS: Address = "0x5Ed3176045F68617B0958a61ac1868875C98C14d";
const SEED = parseUnits("20000", 18);

const abi = abis as unknown as Record<string, readonly unknown[]>;
const found = import.meta.glob<{ default: Record<string, Hex> }>("./bytecode.json", { eager: true });
const bytecode: Record<string, Hex> = Object.values(found)[0]?.default ?? {};

// Gas is fixed, because some public RPCs refuse eth_estimateGas. Measured on a local chain, plus a margin.
const STEPS = [
  { key: "token", label: "Create the test dollar (tUSD)", gas: 650_000n },
  { key: "tremor", label: "Create Tremor, trusting only the Primus attestor", gas: 3_600_000n },
  { key: "mint", label: "Mint 20,000 tUSD to your wallet", gas: 120_000n },
  { key: "approve", label: "Let Tremor take them", gas: 80_000n },
  { key: "add", label: "Put them in the pool", gas: 220_000n },
] as const;

type Eip1193 = { request(a: { method: string; params?: unknown[] }): Promise<unknown> };
const wallet = (): Eip1193 | undefined =>
  REHEARSE
    ? { request: (a) => createPublicClient({ chain: foundry, transport: http(RPC) }).request(a as never) } // anvil's unlocked accounts
    : (globalThis as { ethereum?: Eip1193 }).ethereum;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function Deploy() {
  const [me, setMe] = useState<Address | null>(null);
  const [done, setDone] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<Record<string, unknown> | null>(null);
  const locked = !PROOF_CHECKED && !REHEARSE;

  async function connect() {
    setError("");
    const e = wallet();
    if (!e) return setError("No browser wallet found. Open this page in the browser that has your wallet.");
    try {
      const [a] = (await e.request({ method: REHEARSE ? "eth_accounts" : "eth_requestAccounts" })) as Address[];
      if (!REHEARSE) {
        try {
          await e.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x61" }] });
        } catch (x) {
          if ((x as { code?: number }).code !== 4902) throw x;
          await e.request({
            method: "wallet_addEthereumChain",
            params: [{ chainId: "0x61", chainName: "BNB Smart Chain Testnet", nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 }, rpcUrls: [RPC], blockExplorerUrls: ["https://testnet.bscscan.com"] }],
          });
        }
      }
      setMe(a);
    } catch (x) {
      setError(x instanceof Error ? x.message : ((x as { message?: string })?.message ?? String(x)));
    }
  }

  async function deploy() {
    if (!me || locked) return;
    if (!bytecode.Tremor || !bytecode.DemoToken) return setError("No contract bytecode. Run forge build in contracts, then npm run abi in app.");
    setBusy(true);
    setError("");
    setDone(0);
    try {
      const w = createWalletClient({ account: me, chain: CHAIN, transport: custom(wallet()!) });
      const p = createPublicClient({ chain: CHAIN, transport: http(RPC) });
      if ((await w.getChainId()) !== CHAIN.id) throw new Error(`Your wallet is not on ${CHAIN.name}.`);
      // Price and nonce come from our RPC, so the wallet's own RPC only has to broadcast.
      const gasPrice = await p.getGasPrice();
      let nonce = await p.getTransactionCount({ address: me, blockTag: "pending" });
      // Progress is kept per wallet, so a cancelled step resumes instead of deploying again.
      const KEY = `tremor-deploy-${CHAIN.id}-${me.toLowerCase()}`;
      const got: Record<string, string> = JSON.parse(localStorage.getItem(KEY) ?? "{}");

      const run = async (i: number, tx: () => { to?: Address; data: Hex }) => {
        const s = STEPS[i];
        if (!got[s.key]) {
          // A sent transaction is remembered before waiting, so a reload cannot send it twice.
          const pending = got[`${s.key}Tx`] as Hex | undefined;
          const hash = pending ?? (await w.sendTransaction({ ...tx(), gas: s.gas, gasPrice, nonce, type: "legacy" } as never));
          if (!pending) nonce++;
          got[`${s.key}Tx`] = hash;
          localStorage.setItem(KEY, JSON.stringify(got));
          const r = await p.waitForTransactionReceipt({ hash });
          if (r.status !== "success") {
            delete got[`${s.key}Tx`];
            localStorage.setItem(KEY, JSON.stringify(got));
            throw new Error(`"${s.label}" failed on chain in ${hash}`);
          }
          got[s.key] = r.contractAddress ?? hash;
          got[`${s.key}Block`] = String(r.blockNumber);
          localStorage.setItem(KEY, JSON.stringify(got));
        }
        setDone(i + 1);
        return got[s.key] as Address;
      };
      const create = (name: string, args: unknown[]) => () => ({ data: encodeDeployData({ abi: abi[name], bytecode: bytecode[name], args } as never) });
      const call = (to: Address, name: string, functionName: string, args: unknown[]) => () => ({ to, data: encodeFunctionData({ abi: abi[name], functionName, args } as never) });

      const token = await run(0, create("DemoToken", []));
      const tremor = await run(1, create("Tremor", [token, PRIMUS]));

      // Read back what matters before any money goes in.
      const read = (functionName: string) => p.readContract({ address: tremor, abi: abi.Tremor as never, functionName: functionName as never });
      const [att, tok] = (await Promise.all([read("attestor"), read("token")])) as [Address, Address];
      if (!same(att, PRIMUS) || !same(tok, token)) throw new Error("Deployed, but the contract's settings read back wrong. Do not use it.");

      await run(2, call(token, "DemoToken", "mint", [me, SEED]));
      await run(3, call(token, "DemoToken", "approve", [tremor, SEED]));
      await run(4, call(tremor, "Tremor", "add", [SEED]));
      const assets = (await p.readContract({ address: tremor, abi: abi.Tremor as never, functionName: "assets" as never, blockNumber: BigInt(got.addBlock) } as never)) as bigint;
      if (assets < SEED) throw new Error("The pool does not hold the 20,000 tUSD it should.");

      const out = { block: Number(got.tremorBlock), chainId: CHAIN.id, token, tremor };
      if (!REHEARSE) {
        const r = await fetch("/api/save-deployment", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(out) });
        if (!r.ok) throw new Error(`Deployed, but saving the addresses failed: ${await r.text()}`);
      }
      localStorage.removeItem(KEY);
      setSaved(out);
    } catch (x) {
      const m = x instanceof Error ? x.message : String(x);
      setError(/User (rejected|denied)/i.test(m) ? "You cancelled it in your wallet. Start again when ready; finished steps are kept." : m);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="wrap" style={{ maxWidth: 760, paddingBlock: 56, display: "grid", gap: 22, justifyItems: "start" }}>
      <a className="mark" href="/"><i aria-hidden="true" />Tremor</a>
      <h2>{REHEARSE ? "Rehearse the deployment on your local chain" : "Deploy to BNB Chain testnet"}</h2>
      <p>Five transactions, each approved in your wallet. They cost well under 0.01 test BNB in total. No key is typed on this page.</p>
      <ol style={{ margin: 0, paddingLeft: 22, display: "grid", gap: 8 }}>
        {STEPS.map((s, i) => (
          <li key={s.key} style={{ fontWeight: busy && done === i ? 700 : 400, color: done > i ? "var(--mid)" : undefined }}>
            {s.label}{done > i ? ": done" : busy && done === i ? ": waiting for your wallet" : ""}
          </li>
        ))}
      </ol>
      {saved ? (
        <div className="note">
          {REHEARSE ? "The rehearsal worked. Nothing was saved." : "Deployed, checked and saved to app/src/deployments/97.json. Tell Claude it is done."}
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontWeight: 400 }}>{JSON.stringify(saved, null, 2)}</pre>
        </div>
      ) : locked ? (
        <p className="note err">Locked until a real Primus proof of the USGS count has been checked against the contract.</p>
      ) : !me ? (
        <button className="btn hot" onClick={connect}>Connect wallet</button>
      ) : (
        <button className="btn hot" disabled={busy} onClick={deploy}>
          {busy ? "Approve each transaction in your wallet…" : `Deploy from ${me.slice(0, 6)}…${me.slice(-4)}`}
        </button>
      )}
      {error && <p className="note err" role="alert" style={{ overflowWrap: "anywhere" }}>{error}</p>}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Deploy /></StrictMode>);
