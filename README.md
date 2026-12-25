# Tremor

Earthquake cover for any circle on Earth, priced by ten years of history and paid out by a proof.
There is no claims office: a smart contract reads what the US Geological Survey (USGS) recorded,
through a Primus zkTLS attestation, and pays.

**Status:** runs end to end on a local chain with real USGS data and a stand-in signer. A real Primus
proof of the USGS endpoint buys cover in the contract tests. Deployed on BNB Smart Chain testnet,
where a first cover was [bought with a real Primus proof](https://testnet.bscscan.com/tx/0xbf5bade9c274dd53679e6fb8072f7a0d132a11d783b0c325bf9c8a46f1e53918)
through the live app. No claim has been paid there yet.

- App: https://tremor-delta.vercel.app
- Tremor: [`0x826cc86711350b275deca47281b7275c9b6f3226`](https://testnet.bscscan.com/address/0x826cc86711350b275deca47281b7275c9b6f3226)
- tUSD (test dollar): [`0xddf2c216a9f0932c62f04e30c6c66b1f80f2575d`](https://testnet.bscscan.com/address/0xddf2c216a9f0932c62f04e30c6c66b1f80f2575d)

1. **Draw a circle.** Pick a point, a radius (50 to 1,000 km), a magnitude (4.5 or more), 1 to 90
   days and a payout.
2. **Get a price.** A proof says how many earthquakes that circle had in the last ten years. The
   contract turns the count into a premium, or refuses if the place is too shaky.
3. **Cover starts at the next UTC midnight,** so nobody can buy after feeling the ground move.
4. **It shakes, it pays.** Anyone submits a proof that the count for the cover dates is at least
   one, and the pool pays the holder.

The other side is a pool. Anyone can put test dollars in and earns a share of the premiums. One
policy can use at most 20% of the pool, all open policies together at most 80%.

## One endpoint does the geography

USGS has a public `count` endpoint that takes a centre, a radius, a magnitude and two dates:

```
https://earthquake.usgs.gov/fdsnws/event/1/count?format=geojson&eventtype=earthquake&reviewstatus=reviewed
  &starttime=2026-12-18&endtime=2026-12-25&latitude=-9.44&longitude=147.18&maxradiuskm=300&minmagnitude=4.5
→ {"count":1,"maxAllowed":20000}
```

The contract rebuilds that URL itself from the policy and compares it with the signed one, so no
distance is ever computed on chain and nobody can prove a different circle. The same request
prices the cover and settles the claim.

## What is proven and what is not

- Proven: the number of reviewed earthquakes USGS reported for that circle and those dates, signed
  by the attestor the contract was deployed with.
- Not proven: any damage. This is parametric cover. It pays because the ground moved.
- USGS can revise its catalogue. Claims stay open for 7 days after the cover ends, for late reviews.
- Known weakness: earthquakes cluster. Right after a large one, aftershocks are far more likely
  than ten years of history suggests, so cover bought then is too cheap and the pool carries that.
- Not audited. Test dollars only. Not an insurance product.

## Layout

| Path | What |
|---|---|
| `contracts/src/QuakeProof.sol` | rebuilds the USGS URL and checks the Primus attestation |
| `contracts/src/Tremor.sol` | the pool, pricing, policies, claims |
| `contracts/src/demo/DemoToken.sol` | a test dollar |
| `app/api/prove.js` | the proof service: holds the Primus secret, pins production endpoints |
| `app/scripts/localsign.mjs` | local only: signs the real USGS answer with a public test key |
| `app/deploy.html` | dev server only: deploys to BNB testnet from a browser wallet and fills the pool; add `?rehearse` to try it on the local chain |
| `app/` | the web app |

## Run it locally

```bash
cd contracts && forge test
```

Start the chain a few days in the past, so there are real earthquakes ahead of it to find:

```bash
anvil --port 8548 --timestamp $(( $(date +%s) - 5*86400 ))
```

```bash
cd contracts && forge script script/Local.s.sol --rpc-url http://127.0.0.1:8548 --broadcast
```

```bash
cd app && npm install && LOCAL_SIGNER=1 npm run dev
```

Every private key in this repository is one of anvil's published test keys.

MIT licensed.
