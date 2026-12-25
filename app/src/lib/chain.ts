// Two modes, chosen at build time:
//  - local (default): anvil, with its public test keys standing in for wallets, and a LOCAL
//    contract whose attestor is the dev server's stand-in signer. Nothing here is safe for real money.
//  - live (VITE_NETWORK=bsc-testnet): BNB Smart Chain testnet, the visitor's browser wallet, and
//    the contract that trusts only Primus.
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  formatUnits,
  http,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet, foundry } from "viem/chains";
import abis from "../abi.json";

export const abi = abis as unknown as { Tremor: readonly unknown[]; DemoToken: readonly unknown[] };

export type Deployment = { chainId: number; token: Address; tremor: Address; block?: number };

export const LIVE = import.meta.env.VITE_NETWORK === "bsc-testnet";
const CHAIN = LIVE ? bscTestnet : foundry;
// Free public RPCs run out of quota or time out, so a failed call moves on to the next one.
const RPCS: string[] = import.meta.env.VITE_RPC
  ? [import.meta.env.VITE_RPC]
  : LIVE
    ? ["https://97.rpc.thirdweb.com", "https://bsc-testnet-rpc.publicnode.com", "https://bsc-testnet.drpc.org", "https://bsc-testnet-dataseed.bnbchain.org"]
    : ["http://127.0.0.1:8548"];
const RPC = RPCS[0];
// The RPCs disagree (0.05 or 0.1 gwei); every transaction so far went through at 0.1.
const MIN_GAS_PRICE = 100_000_000n;
export const EXPLORER = "https://testnet.bscscan.com";
export const pub = createPublicClient({ chain: CHAIN, transport: fallback(RPCS.map((u) => http(u, { timeout: 6_000, retryCount: 0 })), { retryCount: 2 }), batch: LIVE ? { multicall: { wait: 16 } } : undefined });

// anvil accounts 1 and 2; worthless anywhere else
const KEYS = {
  buyer: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  backer: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
} as const satisfies Record<string, Hex>;
export type Persona = keyof typeof KEYS;
export const PERSONAS = Object.keys(KEYS) as Persona[];
const local = Object.fromEntries(Object.entries(KEYS).map(([r, k]) => [r, privateKeyToAccount(k)])) as Record<
  Persona,
  ReturnType<typeof privateKeyToAccount>
>;
export const localAddress = (p: Persona) => local[p].address;

type Eip1193 = { request(a: { method: string; params?: unknown[] }): Promise<unknown>; on?(e: string, f: () => void): void };
const injected = () => (globalThis as { ethereum?: Eip1193 }).ethereum;

/** Who is acting: a local persona, or (live) the connected wallet. */
export type Actor = { address: Address; persona?: Persona };

/** Live only: asks the browser wallet for an account on BSC testnet. */
export async function connect(): Promise<Address> {
  const eth = injected();
  if (!eth) throw new Error("No browser wallet found. Install one, such as MetaMask or Rabby, and reload.");
  const [a] = (await eth.request({ method: "eth_requestAccounts" })) as Address[];
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x61" }] });
  } catch (e) {
    if ((e as { code?: number }).code !== 4902) throw new Error("Switch your wallet to BNB Smart Chain testnet and try again.");
    await eth.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: "0x61", chainName: "BNB Smart Chain Testnet", nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 }, rpcUrls: [RPC], blockExplorerUrls: [EXPLORER] }],
    });
  }
  eth.on?.("accountsChanged", () => location.reload());
  eth.on?.("chainChanged", () => location.reload());
  return a;
}

const deployments = import.meta.glob<{ default: Deployment }>("../deployments/*.json", { eager: true });

export async function loadDeployment(): Promise<Deployment | null> {
  try {
    if (LIVE) return deployments["../deployments/97.json"]?.default ?? null;
    const r = await fetch("/deployment.json", { cache: "no-store" });
    if (!r.ok) return null;
    const d = (await r.json()) as Deployment;
    const code = await pub.getCode({ address: d.tremor });
    return code && code !== "0x" ? d : null;
  } catch {
    return null;
  }
}

/** Sends a transaction as `actor` and waits for it. Throws an Error with a plain message. */
export async function send(
  actor: Actor,
  address: Address,
  contract: keyof typeof abi,
  functionName: string,
  args: readonly unknown[] = [],
  say?: (text: string) => void,
) {
  try {
    const account = actor.persona ? local[actor.persona] : actor.address;
    const { request } = await pub.simulateContract({
      account,
      address,
      abi: abi[contract] as never,
      functionName: functionName as never,
      args: args as never,
    });
    const w = actor.persona
      ? createWalletClient({ account: local[actor.persona], chain: CHAIN, transport: http(RPC) })
      : createWalletClient({ account: actor.address, chain: CHAIN, transport: custom(injected()!) });
    // A browser wallet gets gas, price and nonce from our RPC, so its own RPC only has to broadcast:
    // the testnet RPCs wallets ship with often fail or hang on estimation.
    const extra = actor.persona
      ? {}
      : {
          gas: ((await pub.estimateContractGas(request as never)) * 13n) / 10n,
          gasPrice: await pub.getGasPrice().then((g) => (g > MIN_GAS_PRICE ? g : MIN_GAS_PRICE)),
          nonce: await pub.getTransactionCount({ address: actor.address, blockTag: "pending" }),
          type: "legacy" as const,
        };
    if (!actor.persona) say?.("Confirm it in your wallet…");
    const hash = await w.writeContract({ ...(request as object), ...extra } as never);
    say?.("Sent. Waiting for the block…");
    await pub.waitForTransactionReceipt({ hash });
    return hash;
  } catch (e) {
    throw new Error(explain(e));
  }
}

const MESSAGES: Record<string, string> = {
  Bad: "The contract refused these terms.",
  WrongState: "This cover is already settled.",
  NotRecipient: "This price proof was made for a different wallet.",
  StaleProof: "This price proof is over an hour old. Get a new one.",
  TooShaky: "Quakes are too common here for this many days. Try fewer days, a smaller circle or a bigger magnitude.",
  PriceMoved: "USGS updated its list and the price changed. Check the new price and buy again.",
  PoolTooSmall: "The pool cannot take this much right now. Try a smaller amount.",
  NoQuake: "USGS lists no reviewed quake that matches this cover yet.",
  TooEarly: "The claim window is still open.",
  TooLate: "The claim window has closed.",
  WrongRequest: "This proof answers a different question.",
  WrongAttestor: "This proof was not signed by the attestor this contract trusts.",
  WrongConditions: "This proof reveals different fields than the contract needs.",
  BadData: "The proof's data is not in the expected form.",
};

const WALLET_RPC = `Your wallet could not reach BNB Smart Chain testnet through its own RPC. In the wallet's network settings, set the BNB Smart Chain Testnet RPC to ${RPC} and try again.`;

export function explain(e: unknown): string {
  if (e instanceof BaseError) {
    const rev = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (rev instanceof ContractFunctionRevertedError) {
      const name = rev.data?.errorName ?? "";
      return MESSAGES[name] ?? (name ? `Refused by the contract: ${name}.` : rev.shortMessage);
    }
    if (/RPC Request failed|Request timeout|upgrade to paid plan/i.test(e.message)) return WALLET_RPC;
    if (e.message.includes("User rejected") || e.message.includes("User denied")) {
      return LIVE ? `You cancelled it in your wallet. If your wallet showed an RPC error first: ${WALLET_RPC}` : "You cancelled it in your wallet.";
    }
    if (e.message.includes("insufficient funds")) return "Your wallet needs a little tBNB for gas. The BNB Chain testnet faucet gives it free.";
    if (e.message.includes("fetch") || e.message.includes("HTTP request failed")) {
      return LIVE ? "Could not reach BNB Smart Chain testnet. Try again in a moment." : "The local chain is not running. Start it with the command in the README.";
    }
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
}

export const chainNow = async () => Number((await pub.getBlock()).timestamp);
export const usd = (x: bigint) => Number(formatUnits(x, 18)).toLocaleString("en-US", { maximumFractionDigits: 2 });
export const toUnits = (s: string) => parseUnits(s || "0", 18);
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Local chain only: moves its clock forward. */
export async function skipDay() {
  await pub.request({ method: "evm_increaseTime" as never, params: [86400] as never });
  await pub.request({ method: "evm_mine" as never, params: [] as never });
}
