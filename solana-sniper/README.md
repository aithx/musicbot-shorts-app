# solana-sniper

A Solana memecoin sniper bot: watches new pump.fun launches and Raydium pool
creations, screens them, buys, and exits on take-profit / stop-loss / trailing
stop / timeout. **Dry-run by default — no transaction is signed or sent unless
you explicitly set `LIVE=true`.**

---

## Read this before you run it

This was written as a learning exercise and a data-collection tool. Please don't
mistake it for an income plan. The honest assessment, from researching the
current state of the game:

**You are almost certainly not fast enough.** Competitive snipers co-locate near
validators (Frankfurt Equinix is common), consume Geyser gRPC / ShredStream
rather than public WebSockets, and submit through Jito bundles, targeting
[sub-40ms end to end](https://dysnix.com/blog/complete-stack-competitive-solana-sniper-bots).
Dedicated nodes for that cost **$2,300–3,800/month**. This bot polls a public
WebSocket feed and public RPC, which puts it hundreds of milliseconds to seconds
behind. That is not "slightly slower" — it is a different competitive tier.

**The launcher has already beaten you, structurally.** Bundlers let a token
creator put creation plus several buys in the
[same Jito bundle](https://alphecca.io/en/blog/pump-fun-bundler), so their own
wallets are the first buyers in block 0. There is no mempool window to
front-run. Retail snipers entering in block N+1 are the exit liquidity the
bundle was constructed to sell into.

**The base rates are punishing.** Roughly
[1% of pump.fun tokens graduate](https://www.cryptopolitan.com/pump-fun-token-graduations-six-month-high/)
the bonding curve. Over half of pump.fun traders lose money, and even
*profitable* snipers reportedly lose on
[60–80% of individual snipes](https://velvosoft.com/blogs/best-sniper-bots-guide/),
making it back on rare 5x+ winners. That demands genuine edge, a large sample,
and the discipline to hold sizing steady through long losing streaks.

**Costs eat thin edges.** Priority fees, Jito tips, ~2% pump.fun fees, heavy
slippage in shallow pools, and failed transactions that still cost fees.

### Risks specific to this strategy

- **Honeypots** — you buy and then cannot sell. The filters here check mint and
  freeze authority, which catches lazy implementations, not good ones. A
  sell-simulation check is the highest-value filter still missing.
- **Rugs mid-position** — liquidity pulled while you hold. Your stop-loss cannot
  fill against an empty pool. **A stop-loss is not a floor.**
- **Hot wallet exposure** — live mode needs an unencrypted key in the memory of
  a running process. Use a burner, never your main wallet.
- **The dry-run flatters reality.** It fills at the quoted price and does not
  model latency at all — the single largest determinant of live results. Good
  paper PnL does **not** predict good live PnL; live will be worse.
- **Tax** — in most jurisdictions every swap is a taxable event.

Nothing here is financial advice. Assume any capital you allocate is lost.

### A note on other people's sniper bots

Be extremely careful with sniper bot repos on GitHub. SlowMist documented a
[malicious Solana trading bot](https://slowmist.medium.com/threat-intelligence-an-analysis-of-a-malicious-solana-open-source-trading-bot-ab580fd3cc89)
that silently harvested private keys from local `.env` files and shipped them to
an attacker's server — dressed up with inflated stars and forks to look
legitimate. For many of these projects, your seed phrase *is* the product.

This is why the pump.fun integration here uses PumpPortal's **local** trade
endpoint, which returns an *unsigned* transaction. Signing never leaves your
machine, and no third party is ever sent a key.

---

## Setup

```bash
npm install
cp .env.example .env      # edit as needed; defaults are dry-run
npm run doctor            # verify config, RPC, Jupiter, wallet
npm start
```

`npm run doctor` checks connectivity and prints your worst-case exposure before
you trust it with anything. Run it first.

### Commands

| Command | Purpose |
| --- | --- |
| `npm start` | Run the bot |
| `npm run doctor` | Validate config and external dependencies |
| `npm run report` | PnL stats and filter effectiveness from the journal |
| `npm test` | Unit tests for the decision logic |
| `npm run typecheck` | Type check without emitting |

## How it works

```
sources/          launch feeds
  pumpfun.ts        PumpPortal websocket: new tokens, migrations, trade prices
  raydium.ts        AMM v4 log subscription for new SOL pools
       |
safety/           screening
  onchain.ts        mint/freeze authority, supply, holder concentration
  filters.ts        pure predicate pipeline; reports ALL failures, not the first
       |
trade/            decisions (pure, unit tested)
  risk.ts           position caps, daily loss limit, balance reserve
  exits.ts          take profit / stop loss / trailing / timeout
  manager.ts        polls prices, advances peaks, fires exits
       |
exec/             execution
  jupiter.ts        quotes and swap transactions for migrated tokens
  pumpportal.ts     unsigned bonding-curve trades for pre-migration tokens
  price.ts          composite feed: curve prices, then Jupiter
  executor.ts       DryRunExecutor (simulated) | LiveExecutor (signs and sends)
       |
store/journal.ts  append-only JSONL log of every open, close, and skip
```

All trading decisions live in pure functions with no IO, which is what makes
them testable — and why the test suite is where the real behaviour is pinned
down. Prices are quoted at the *actual* position size so price impact in thin
pools is included rather than assumed away.

### Design choices worth knowing

- **Risk is checked twice** — once before the RPC screening calls, once after,
  because an async gap can open another position in between.
- **Failed sells keep the position open** so the next tick retries, rather than
  silently dropping a bag.
- **Stop-loss is evaluated before take-profit**, so a candle that trips both
  exits at the protective level instead of assuming the optimistic fill.
- **Threshold comparisons carry an epsilon.** Percentages derived from
  memecoin-scale floats land a few ulps off round numbers — `(2E-1.5E)/2E`
  computes to `24.999999999999996`, which would silently fail a `>= 25`
  trailing stop. See `src/trade/exits.ts`.
- **Filters report every failure**, not just the first, so `npm run report`
  shows which filter is actually doing the work.

## Suggested way to use this

1. Run dry-run for weeks. Leave it alone. Let the journal fill up.
2. `npm run report`. Look at win rate, total PnL, and which filters fire most.
3. Tune filters and exits against that data.
4. If paper PnL is not clearly positive over hundreds of simulated trades, stop
   here — live trading will be materially worse, not better.
5. If you still proceed: burner wallet, `BUY_AMOUNT_SOL=0.01`, a real paid RPC,
   and a `MAX_DAILY_LOSS_SOL` you are genuinely fine losing.

## Status

Dry-run path is implemented and tested. The live path is implemented but
**has never been run against mainnet** — it is unverified, and should be treated
as a starting point for your own review rather than something to trust.
