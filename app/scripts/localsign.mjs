// LOCAL DEV ONLY. Stands in for Primus: it reads the same public USGS URL and signs the real answer
// in Primus's format with anvil account 9, the attestor the LOCAL contract trusts. The live contract
// trusts only Primus, so these proofs are worthless anywhere but a local anvil chain.
import { encodePacked, keccak256, concat, toBytes } from "viem";
import { sign, serializeSignature } from "viem/accounts";
import { url, RESOLVES, HEADER } from "../api/usgs.js";

const KEY = "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6"; // anvil 9, public
export const LOCAL_ATTESTOR = "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720";

const RPC = "http://127.0.0.1:8548";
/** The local chain may run in the past, so its clock dates the proof. */
async function chainMs() {
  const r = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["latest", false] }) });
  return Number((await r.json()).result.timestamp) * 1000;
}

export async function localAttest(q0, recipient) {
  const ask = url(q0.zone, q0.from, q0.to);
  const r = await fetch(ask, { headers: HEADER });
  if (!r.ok) throw new Error(`USGS answered ${r.status}.`);
  const resolves = RESOLVES.map((x) => ({ ...x, parseType: "" }));
  const data = JSON.stringify({ count: String((await r.json()).count) });
  const attConditions = JSON.stringify(resolves.map((r) => ({ op: "REVEAL_STRING", field: r.parsePath, reveal_id: r.keyName })));
  const att = {
    recipient,
    request: { url: ask, header: "", method: "GET", body: "" },
    reponseResolve: resolves,
    data,
    attConditions,
    timestamp: await chainMs(),
    additionParams: JSON.stringify({ algorithmType: "proxytls" }),
    attestors: [{ attestorAddr: LOCAL_ATTESTOR, url: "local" }],
  };
  const q = att.request;
  const digest = keccak256(
    encodePacked(
      ["address", "bytes32", "bytes32", "string", "string", "uint64", "string"],
      [
        recipient,
        keccak256(encodePacked(["string", "string", "string", "string"], [q.url, q.header, q.method, q.body])),
        keccak256(resolves.length ? concat(resolves.flatMap((r) => [toBytes(r.keyName), toBytes(r.parseType), toBytes(r.parsePath)])) : "0x"),
        att.data,
        att.attConditions,
        BigInt(att.timestamp),
        att.additionParams,
      ],
    ),
  );
  att.signatures = [serializeSignature(await sign({ hash: digest, privateKey: KEY }))];
  return att;
}
