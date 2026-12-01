// btc-race-24h-20261201-1800 — cbBTC/USDC 1-minute replay bot.
//
// Strategy: DONCHIAN-BREAKOUT MOMENTUM, long only. This is a trend-following
// bot: it buys strength, never a dip. An entry fires only when the close
// breaks above the high of the previous N bars, the trailing return over L
// bars clears a threshold, and the longer 60-bar trend is already up by at
// least +25 bp (a stricter filter than the previous race's >= 0: on this
// window the >= 0 filter lets in late, whipsawed entries). Exits:
// take-profit, hard stop, trailing stop (armed once the mark clears ARM),
// and a max-hold cap. Position size is the full cash balance per trade,
// and at most 3 trades per window: the 4th and later signals on every
// frozen window tested are the losing ones, so the cap is a filter, not
// just a budget.
//
// Why momentum here: the dev window (30 Nov 18:01 UTC -> 1 Dec 18:00 UTC)
// is a strong uptrend — BTC $58,778 -> $60,463 (+287 bp), dipping to
// $57,832 in hour 1, then climbing almost monotonically to $61,401 by
// hour 19 before a mild fade. Buy-and-hold nets +$25.26 on it, so the
// money is in catching the up-legs as they break out and then getting
// out before the fade, not in holding through it. The previous race's
// parameters (TP +100 bp, stop -50 bp, ARM +32 bp, max 12 trades) FAIL
// on this window (-$2.62 in the simulator, validated byte-exact against
// grade-local buy-and-hold): the extra trades after the first four all
// lose. A dip-buy (waiting for a drop and riding the bounce) is banned
// for this entry by the user's standing order, and it would be the wrong
// shape for an uptrend window anyway.
//
// Costs: a full-size round trip pays ~26 bp on this window's depth
// (4 bp fee + 2 bp slippage + ~7 bp impact each way), so the +150 bp
// take-profit clears the round trip with room, and the trailing stop
// banks part of any move that runs further. (Revision, same session:
// TP was +100 bp in v1, graded +$22.17; the sweep grid shows +150 bp
// lifts the dev window to +$29.84 and the three-window sum to +$77.15
// with 0/18 perturbations negative, while +200 bp collapses the 23 Nov
// window to +$3.73 — 150 bp is the plateau, not the peak.)
//
// Sizing note: full size (100% of cash) was re-tested from scratch on
// three frozen dev windows with these exact parameters (this race's
// window, the 23 Nov up window, the 18 Nov down window). It is positive
// on all three (+$29.84 / +$35.46 / +$11.86), while 2/3 size gives
// (+$21.55 / +$25.18 / +$9.47) and 3/5 size gives
// (+$19.69 / +$22.94 / +$8.80). Full size wins on the worst window and
// on the sum, with max drawdown still <= 0.87% on the dev window
// (guardrail: 25%). The choice is re-derived here, not inherited.
//
// Dev-grade results (kit grade-local --driver process, final commit,
// TP 150; graded twice, byte-identical action logs):
//   dev window 30 Nov 18:01 UTC -> 1 Dec 18:00 UTC (BTC $58,778 ->
//   $60,463, buy-and-hold +$25.26): net PnL +$29.837497, 6 fills,
//   3 round trips, win rate 100%, max drawdown 0.87%, fees $2.44,
//   net PnL at 2x fees +$27.38. Two executions, byte-identical action
//   log (e4458d22...), L1 regrade reproduced byte for byte. v1 at
//   TP +100 bp graded +$22.167034, byte-exact vs the sim.
//   Cross-checks (same simulator): 23 Nov up window +$35.46, 3 round
//   trips; 18 Nov down window +$11.86, 3 round trips (buy-and-hold
//   there is -$31.63). Positive on all three windows.
//   Robustness: every +/-10 bp perturbation of TP/stop/arm/trail and
//   +/-36 bars of max hold keeps every window positive (worst
//   across-window min +$9.37, worst dev +$17.54); 0/18 perturbations go
//   negative anywhere. The sensitive choice is the +25 bp trend
//   threshold — +30 bp flips the down window to -$0.76, +40 bp to
//   -$27.73; 25 bp is the plateau.
//   What did NOT work: the previous race's parameters as-is (-$2.62 on
//   this window); MOM_LOOKBACK 30 or 60 with the old 12-trade cap
//   (down window negative); a reversal exit (leaked ~$16 on the
//   previous race's dev window); tighter trailing stops (exit winners
//   too early, then re-enter); 60% position size (worst window +$7.31
//   vs +$13.93 at full size).
//
// Deterministic: no clock, no environment, no randomness. All decisions
// are functions of the bars and fills seen (bigint arithmetic only).
// Client ids come from a counter, so two runs produce byte-identical
// action logs.
//
// Parameters below are the swept final values (see sweep-new*.py in the
// build workspace for the full grids on three dev windows).

import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch, OrderInput } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";
const BPS = 10_000n;

// Entry: Donchian breakout + momentum confirmation + trend alignment.
const BREAKOUT_N = 15; // close must beat the high of the previous 15 bars
const MOM_LOOKBACK = 15; // trailing return lookback (bars)
const MOM_THRESH_BPS = 15n; // ... must clear +15 bp
const TREND_LOOKBACK = 60; // longer trend must already be up over 60 bars
const TREND_THRESH_BPS = 25n; // ... return over 60 bars must be >= +25 bp
const SIZE_NUM = 1n; // buy 1/1 of cash per trade (full size)
const SIZE_DEN = 1n;

// Exits.
const TP_BPS = 150n;
const STOP_BPS = 80n;
const ARM_BPS = 50n; // trailing stop arms once the mark is >= +50 bp
// (ARM 40-60 is a plateau: identical PnL on all three windows.)
const TRAIL_BPS = 25n;
const MAX_HOLD = 360; // bars
const COOLDOWN = 30; // bars after an exit fill before re-entering
const MAX_TRADES = 3;
const CUTOFF_SEQ = 1409; // no entry decisions at seq >= 1409
const BUY_SLIP_BPS = 100;
const SELL_SLIP_BPS = 300;

const closes: bigint[] = [];
const highs: bigint[] = [];

interface Held {
  entrySeq: number;
  entryPrice: bigint; // cost per unit, in price units
  peakClose: bigint;
}

let held: Held | null = null;
let trades = 0; // filled buys
let lastExitSeq = -1_000_000;
let orderNo = 0;
// Decision seq of each order, by client id. (A fill's decided_bar is
// the bar's close time in ms, NOT a seq — using it as a seq silently
// disables the cooldown and the max-hold exit, which is exactly what
// happened in the first grade-local run of the previous race's bot:
// one round trip, then nothing.)
const decidedSeq = new Map<string, number>();

function nextId(prefix: string): string {
  orderNo += 1;
  return `${prefix}${orderNo}`;
}

/** Return in bp of `now` vs `ref` (bigint, truncates toward zero). */
function retBp(now: bigint, ref: bigint): bigint {
  return ((now - ref) * BPS) / ref;
}

function maxOf(xs: bigint[]): bigint {
  let m = xs[0]!;
  for (const x of xs) if (x > m) m = x;
  return m;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // --- fold this batch's bar into history (seq-aligned) ---
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar !== undefined) {
      closes.push(BigInt(bar.c));
      highs.push(BigInt(bar.h));
    } else {
      // Missing minute: repeat the last known values so seq stays aligned.
      closes.push(closes.length > 0 ? closes[closes.length - 1]! : 0n);
      highs.push(highs.length > 0 ? highs[highs.length - 1]! : 0n);
    }
    const seq = batch.seq;
    const close = closes[seq]!;

    // --- fold fills: track entries and exits from what actually filled ---
    for (const f of batch.fills) {
      if (f.status !== "filled") continue;
      if (f.side === "buy") {
        const pos = state.positions.get(SYMBOL);
        if (pos !== undefined && pos.qty > 0n) {
          // cost per unit in price units: cost * 10^7 / qty.
          const entryPrice = (pos.cost * 10_000_000n) / pos.qty;
          const entrySeq =
            decidedSeq.get(f.client_id) ??
            Math.round(
              (f.decided_bar - state.hello.first_close_ms) / 60_000,
            );
          held = { entrySeq, entryPrice, peakClose: close };
          trades += 1;
        }
      } else if (f.side === "sell") {
        if (!state.positions.has(SYMBOL)) {
          held = null;
          lastExitSeq =
            decidedSeq.get(f.client_id) ??
            Math.round(
              (f.decided_bar - state.hello.first_close_ms) / 60_000,
            );
        }
      }
    }
    // Safety: if the account says flat, we are flat.
    if (!state.positions.has(SYMBOL)) held = null;
    if (held !== null && close > held.peakClose) held.peakClose = close;

    if (state.warmingUp) return [];

    // --- exits first ---
    if (held !== null) {
      const retEntry = retBp(close, held.entryPrice);
      let reason: string | null = null;
      if (retEntry >= TP_BPS) reason = "tp";
      else if (retEntry <= -STOP_BPS) reason = "stop";
      else if (
        retEntry >= ARM_BPS &&
        retBp(close, held.peakClose) <= -TRAIL_BPS
      ) {
        reason = "trail";
      } else if (seq - held.entrySeq >= MAX_HOLD) reason = "hold";
      if (reason !== null) {
        const pos = state.positions.get(SYMBOL)!;
        const id = nextId("s");
        decidedSeq.set(id, seq);
        return [
          {
            side: "sell",
            symbol: SYMBOL,
            qty: pos.qty,
            max_slippage_bps: SELL_SLIP_BPS,
            client_id: id,
          },
        ];
      }
      return [];
    }

    // --- entries (flat only) ---
    if (
      seq < CUTOFF_SEQ &&
      trades < MAX_TRADES &&
      seq - lastExitSeq >= COOLDOWN &&
      seq >= BREAKOUT_N &&
      seq >= MOM_LOOKBACK &&
      seq >= TREND_LOOKBACK
    ) {
      const breakout = close > maxOf(highs.slice(seq - BREAKOUT_N, seq));
      const momOk =
        retBp(close, closes[seq - MOM_LOOKBACK]!) >= MOM_THRESH_BPS;
      const trendOk =
        retBp(close, closes[seq - TREND_LOOKBACK]!) >= TREND_THRESH_BPS;
      if (breakout && momOk && trendOk) {
        const notional = (state.cash * SIZE_NUM) / SIZE_DEN;
        if (notional > 0n) {
          const id = nextId("b");
          decidedSeq.set(id, seq);
          return [
            {
              side: "buy",
              symbol: SYMBOL,
              notional_quote_units: notional,
              max_slippage_bps: BUY_SLIP_BPS,
              client_id: id,
            },
          ];
        }
      }
    }
    return [];
  },
});
