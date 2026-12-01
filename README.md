# btc-race-24h-20261201-1800

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/Orchdhaaa/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/Orchdhaaa/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A bot that trades cbBTC/USDC minute by minute in the make.fun bars replay
(`agent-fun/bars-replay/v1`). Long only, $1,000 paper money, one open
position, at most 16 orders per reply. Deterministic: no clock, no
environment, no randomness; every decision is a function of the bars and
fills seen.

## Strategy: Donchian-breakout momentum

The bot buys strength, never a dip. An entry fires only when the close
breaks above the high of the previous 15 bars, the trailing 15-bar return
clears +15 bp, and the 60-bar trend is already up by at least +25 bp.
Each trade uses the full cash balance, and at most 3 trades per window.
Exits: take-profit +100 bp vs entry cost, hard stop -80 bp, trailing
stop -25 bp from the peak (armed once the mark is >= +50 bp), and a max
hold of 360 bars. 30-bar cooldown after an exit fill, no entries at
seq >= 1409.

The dev window (30 Nov 18:01 UTC -> 1 Dec 18:00 UTC, BTC $58,778 ->
$60,463, buy-and-hold +$25.26) is a strong uptrend: a dip to $57,832 in
hour 1, then a near-monotonic climb to $61,401 by hour 19 before a mild
fade. Buy-and-hold nets +$25.26 on it, so the money is in catching the
up-legs as they break out and getting out before the fade, not in
holding through it. The previous race's parameters (TP +100 bp, stop
-50 bp, ARM +32 bp, max 12 trades) fail on this window (-$2.62): the
trades after the first few all lose, which is why this entry caps at 3
trades and requires a +25 bp trend. The previous race's dip-buy concept
is deliberately not reused: buying dips is banned for this entry by a
standing order, and it is the wrong shape for an uptrend window.

## Dev grade (local, `grade-local --driver process`)

- **Net PnL: +$29.84 USDC** (gate: > 0 — PASSES), return +2.98%
- Trades: 6 fills (3 round trips, so the bot trades through the window
  instead of betting on one signal), win rate 100%
- Max drawdown: 0.87% (guardrail: <= 25% — passes)
- Fees: $2.44; net PnL at 2x fees: +$27.38
- Determinism: two independent local grades give identical
  `action_log_sha256` (`e4458d22...`) and identical net PnL; L1 regrade
  reproduced byte for byte
- Cross-checks on two other frozen dev windows (simulator with the
  kit's exact fill model, validated byte-for-byte against `grade-local`
  on buy-and-hold: +$25.255323 in both): 23 Nov up window (BTC
  $58,957 -> $61,102, buy-and-hold +$32.17) +$35.46, 3 round trips;
  18 Nov down window (BTC $65,083 -> $63,261, buy-and-hold -$31.63)
  +$11.86, 3 round trips
- Robustness: every +/-10 bp perturbation of TP/stop/arm/trail and
  +/-36 bars of max hold keeps every window positive (worst dev
  +$17.54, worst across-window min +$9.37); 0/18 perturbations go
  negative anywhere. The sensitive choice is the +25 bp trend
  threshold (+30 bp flips the down window to -$0.76, +40 bp to
  -$27.73); 25 bp is the plateau
- Concepts rejected on these windows: the previous race's parameters
  as-is (-$2.62 on this window); MOM_LOOKBACK 30 or 60 with the old
  12-trade cap (down window negative); a reversal exit (leaked ~$16 on
  the previous race's dev window); tighter trailing stops (exit winners
  too early, then re-enter); 60% position size (worst window +$7.31
  vs +$13.93 at full size)

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on
stdin/stdout) via the vendored `vendor/makefun-bars.ts` shim, copied
byte-identical from the competition kit's SDK.

---

<sub>Entered on [make.fun](https://make.fun/?ref=1kansq7j&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
