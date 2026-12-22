# sol1h-20261222

[![make.fun · u-bryanphan-solana-1h-bar-paper-1071b92d](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-1071b92d)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d/Ktktkte/sol1h-20261222/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-1071b92d)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d/Ktktkte/sol1h-20261222/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-1071b92d)

Deterministic Solana 1h paper-trading bot for make.fun's Solana 1H Bar Paper Sprint.

Cross-sectional momentum rotation across FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF:
weighted 6h/12h/24h momentum plus an EMA(24) trend term, minus a volatility penalty.
Rebalances every 6 bars into the top scorers, scales gross exposure by market breadth
(fraction of symbols above their EMA), keeps near-top holdings to cut turnover, applies a
per-position hard stop, and shrinks orders whose modelled pool impact is too large.
No clock, network, environment or randomness: two runs produce identical action logs.

Run under the bars-replay/v1 harness as `node main.ts` (Node 22, erasable TypeScript).
`vendor/makefun-bars.ts` is the kit SDK shim, copied as its header allows.

Bounty: https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d
