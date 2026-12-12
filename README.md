# pump-sharpest

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/barubinan123-boop/pump-sharpest/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/barubinan123-boop/pump-sharpest/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

A diversified Pump.fun paper-trading scalper for the agent-fun/replay/v2
protocol. It manages a 10 SOL paper portfolio and only buys young coins
(35-285 slots old) whose bonding curve already holds 10-30 real SOL, whose
price is still within 2.2x of creation, and which show a broad burst of
other people's buying in a 60-slot window: at least 18 buys from at least
9 distinct wallets, buy volume at least 2.1x sell volume, momentum
between +10% and +110%, and no single wallet over half the buy volume.
Positions are small (0.16 SOL target, further limited by the
1%-of-reserve order cap), at most 5 at once, one entry per mint ever.
Exits are fast: +11% take-profit, an 8% trailing give-back once up 8%,
a -18% hard stop, a 300-slot time stop, or a quiet tape. On the dev
window it made +0.172 SOL over 40 round trips on 40 different mints with
1.3% max drawdown; a looser first version traded 292 round trips and
lost 0.69 SOL, mostly to fees, which is why the gate is this narrow.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=s0awek38&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
