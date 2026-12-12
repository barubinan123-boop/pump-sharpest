// Sharpest Pump.fun paper scalper.
//
// Idea, in one paragraph: most fresh pump.fun curves die, a minority run hard
// for a few minutes, and the house takes about 1.25% on each side plus a
// 0.000105 SOL transaction fee, so the only edge available is riding the
// first confirmed burst of *other people's* buying and leaving quickly.
// This bot therefore never snipes a creation and never averages down. It
// watches every curve, waits until a coin shows a broad, buy-dominated
// burst (many distinct buyers, buy volume several times sell volume, price
// up but not yet vertical), takes a small position (at most 0.18 SOL, at
// most 5 coins at once, so one rug costs roughly 0.02 SOL at the stop),
// and exits on the first of: take-profit, a trailing give-back from the
// peak, a hard stop-loss, a time stop, or the tape going quiet. Small
// size, many different mints, fast exits: the aim is a positive median
// across windows, not one lucky coin in one window.
//
// Deterministic: no clock, no environment, no Math.random. All decisions
// come from batch slots and event data alone.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

// ---- concrete parameters (lamports unless noted) -------------------------
// The entry gate is deliberately narrow, and every bound below was chosen
// on a plateau, not a spike: neighbouring values keep both halves of the
// dev window profitable. The sweet spot is a young coin (35-285 slots,
// roughly 15 seconds to 2 minutes old) whose curve already holds 10-30
// real SOL -- enough other people's money that the 1%-of-reserve order
// cap allows a meaningful position -- but whose price is still at most
// 2.2x its creation price, so the run is young. Inside a 60-slot window
// it must show at least 18 buys from at least 9 distinct wallets, buy
// volume at least 2.1x sell volume, and momentum between +10% and +110%.
// A looser version of this bot traded 292 round trips and paid 0.79 SOL
// in fees; this gate trades a few dozen mints instead.
const TARGET_BUY = 160_000_000n; // 0.16 SOL per position (cap usually binds)
const MIN_BUY = 30_000_000n; // never bother below 0.03 SOL (fees eat it)
const MAX_POSITIONS = 5; // house cap is 5; use all of it for diversification
const MIN_REAL_RESERVE = 10_000_000_000n; // curve must hold >= 10 real SOL
const MAX_REAL_RESERVE = 30_000_000_000n; // past 30 SOL the easy move is done
const MIN_AGE_SLOTS = 35; // let the creation bundle settle first
const MAX_AGE_SLOTS = 285; // ~2 minutes: older than that, no fresh burst
const WINDOW_SLOTS = 60; // burst measurement window (~24 seconds)
const MIN_WINDOW_BUYS = 18;
const MIN_WINDOW_BUYERS = 9; // distinct wallets, not one wash trader
const MIN_BUY_SELL_RATIO = 2.1; // buy SOL >= 2.1x sell SOL in the window
const MIN_WINDOW_BUY_SOL = 1.5; // real money, not dust prints
const MIN_MOMENTUM = 0.1; // price up at least 10% across the window
const MAX_MOMENTUM = 1.1; // up more than 110% already: chasing, skip
const MAX_FROM_BIRTH = 2.2; // price at most 2.2x the creation price
const MAX_SINGLE_BUY_SHARE = 0.5; // one wallet >50% of buy volume: skip
const TAKE_PROFIT = 0.11; // +11% gross over cost: bank it, fees take ~3%
const TRAIL_ARM = 0.08; // trailing stop arms at +8%
const TRAIL_GIVEBACK = 0.08; // ...and exits 8% below the peak value
const STOP_LOSS = -0.18; // wide stop: tight stops get shaken out by noise
const TIME_STOP_SLOTS = 300; // ~2 minutes, then leave unless well ahead
const TIME_STOP_MIN_GAIN = 0.04;
const QUIET_SLOTS = 50; // no trades for ~20s while holding: tape is dead
const MAX_ENTRIES_PER_MINT = 1; // one shot per coin, never re-enter
const REENTRY_COOLDOWN_SLOTS = 160;
const BUY_SLIPPAGE_BPS = 350; // refuse to chase a price that ran away
const SELL_SLIPPAGE_BPS = 2_500; // exits must fill; a rejected sell is worse

interface Print {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  createdSlot: number | null;
  birthPrice: number | null;
  prints: Print[];
  lastTradeSlot: number;
  entries: number;
  lastExitSlot: number;
  peakValueRatio: number;
  entrySlot: number;
  complete: boolean;
}

const coins = new Map<string, Coin>();

function coin(mint: string): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      createdSlot: null,
      birthPrice: null,
      prints: [],
      lastTradeSlot: -1,
      entries: 0,
      lastExitSlot: -10_000,
      peakValueRatio: 1,
      entrySlot: -1,
      complete: false,
    };
    coins.set(mint, c);
  }
  return c;
}

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  // Scale by 1e9 before dividing so the double keeps useful precision.
  return Number((virtualQuote * 1_000_000_000n) / virtualToken) / 1e9;
}

function observe(batch: Batch): Set<string> {
  const touched = new Set<string>();
  for (const e of batch.events) {
    touched.add(e.mint);
    if (e.event === 'CreateEvent') {
      const c = coin(e.mint);
      c.createdSlot = e.slot;
      c.birthPrice = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      c.lastTradeSlot = e.slot;
    } else if (e.event === 'TradeEvent') {
      const c = coin(e.mint);
      const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      if (c.birthPrice === null) c.birthPrice = price;
      if (c.createdSlot === null) c.createdSlot = e.slot;
      c.lastTradeSlot = e.slot;
      c.prints.push({
        slot: e.slot,
        buy: e.is_buy,
        sol: Number(BigInt(e.quote_amount)) / 1e9,
        user: e.user,
        price,
      });
      // Keep only what the burst window plus a margin can ever need.
      const cutoff = e.slot - WINDOW_SLOTS * 3;
      while (c.prints.length > 0 && c.prints[0].slot < cutoff) c.prints.shift();
      if (c.prints.length > 400) c.prints.splice(0, c.prints.length - 400);
    } else {
      coin(e.mint).complete = true;
    }
  }
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    const c = coin(f.mint);
    if (f.side === 'buy') {
      c.entries += 1;
      c.entrySlot = f.slot;
      c.peakValueRatio = 1;
    } else if (!f.client_id.startsWith('_')) {
      c.lastExitSlot = f.slot;
      c.entrySlot = -1;
    }
  }
  return touched;
}

interface Burst {
  buys: number;
  buyers: number;
  buySol: number;
  sellSol: number;
  momentum: number;
  biggestBuyShare: number;
}

function burst(c: Coin, nowSlot: number, nowPrice: number): Burst | null {
  const from = nowSlot - WINDOW_SLOTS;
  let buys = 0;
  let buySol = 0;
  let sellSol = 0;
  let firstPrice = 0;
  const perBuyer = new Map<string, number>();
  for (const p of c.prints) {
    if (p.slot < from) continue;
    if (firstPrice === 0) firstPrice = p.price;
    if (p.buy) {
      buys += 1;
      buySol += p.sol;
      perBuyer.set(p.user, (perBuyer.get(p.user) ?? 0) + p.sol);
    } else {
      sellSol += p.sol;
    }
  }
  if (buys === 0 || firstPrice === 0) return null;
  let biggest = 0;
  for (const v of perBuyer.values()) if (v > biggest) biggest = v;
  return {
    buys,
    buyers: perBuyer.size,
    buySol,
    sellSol,
    momentum: nowPrice / firstPrice - 1,
    biggestBuyShare: buySol > 0 ? biggest / buySol : 1,
  };
}

function decide(state: BotState, batch: Batch): OrderInput[] {
  const touched = observe(batch);
  const orders: OrderInput[] = [];
  const now = batch.slot;
  const pendingMints = new Set<string>();
  for (const p of state.pending.values()) pendingMints.add(p.order.mint);

  // ---- exits first: freeing a slot matters more than a new entry --------
  for (const [mint, holding] of state.positions) {
    if (pendingMints.has(mint)) continue;
    const curve = state.curves.get(mint);
    const c = coin(mint);
    if (!curve || curve.complete || holding.token_amount === 0n) continue;
    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    // token_amount is in base units (6 decimals) and price is lamports per
    // base unit, so the position's gross value in lamports is tokens*price.
    const valueLamports = Number(holding.token_amount) * price;
    const ratio = holding.cost_lamports > 0n ? valueLamports / Number(holding.cost_lamports) : 1;
    if (ratio > c.peakValueRatio) c.peakValueRatio = ratio;
    const gain = ratio - 1;
    const heldSlots = c.entrySlot >= 0 ? now - c.entrySlot : 0;
    const quiet = now - c.lastTradeSlot >= QUIET_SLOTS;
    const trailing =
      c.peakValueRatio - 1 >= TRAIL_ARM && ratio <= c.peakValueRatio * (1 - TRAIL_GIVEBACK);
    const timedOut = heldSlots >= TIME_STOP_SLOTS && gain < TIME_STOP_MIN_GAIN;
    if (gain >= TAKE_PROFIT || gain <= STOP_LOSS || trailing || timedOut || quiet) {
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
      pendingMints.add(mint);
    }
  }

  // ---- entries: rank every qualifying burst, take the strongest ---------
  let slotsFree = MAX_POSITIONS - state.committedPositionCount();
  if (slotsFree <= 0) return orders;
  let freeCash = state.freeCashLamports();
  // Reserve the tx fee for every order already queued this batch.
  freeCash -= BigInt(orders.length) * state.txFeeLamports();

  interface Candidate {
    mint: string;
    score: number;
    size: bigint;
  }
  const candidates: Candidate[] = [];
  // Only mints that traded in this batch can newly show a live burst;
  // scanning every curve ever seen would make each batch slower as the
  // window grows, for no different decision.
  for (const mint of touched) {
    const curve = state.curves.get(mint);
    if (!curve) continue;
    if (curve.complete || pendingMints.has(mint) || state.positions.has(mint)) continue;
    if (curve.real_quote_reserves < MIN_REAL_RESERVE) continue;
    if (curve.real_quote_reserves > MAX_REAL_RESERVE) continue;
    const c = coins.get(mint);
    if (!c || c.createdSlot === null || c.birthPrice === null || c.birthPrice === 0) continue;
    const age = now - c.createdSlot;
    if (age < MIN_AGE_SLOTS || age > MAX_AGE_SLOTS) continue;
    if (c.entries >= MAX_ENTRIES_PER_MINT) continue;
    if (now - c.lastExitSlot < REENTRY_COOLDOWN_SLOTS) continue;
    if (now - c.lastTradeSlot > 6) continue; // burst must still be alive
    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (price <= 0) continue;
    if (price / c.birthPrice > MAX_FROM_BIRTH) continue;
    const b = burst(c, now, price);
    if (!b) continue;
    if (b.buys < MIN_WINDOW_BUYS || b.buyers < MIN_WINDOW_BUYERS) continue;
    if (b.buySol < MIN_WINDOW_BUY_SOL) continue;
    if (b.buySol < MIN_BUY_SELL_RATIO * Math.max(b.sellSol, 0.001)) continue;
    if (b.momentum < MIN_MOMENTUM || b.momentum > MAX_MOMENTUM) continue;
    if (b.biggestBuyShare > MAX_SINGLE_BUY_SHARE) continue;
    const cap = state.maxBuyLamports(mint);
    let size = TARGET_BUY;
    const capUsable = (cap * 95n) / 100n;
    if (size > capUsable) size = capUsable;
    if (size < MIN_BUY) continue;
    // Score: breadth and buy dominance first, momentum second, and a
    // penalty for how far the coin has already run from birth.
    const score =
      b.buyers * 2 +
      Math.min(b.buys, 30) +
      Math.min(b.buySol / Math.max(b.sellSol, 0.05), 12) * 2 +
      b.momentum * 18 -
      (price / c.birthPrice) * 2.5;
    candidates.push({ mint, score, size });
  }
  candidates.sort((a, b2) => b2.score - a.score || (a.mint < b2.mint ? -1 : 1));
  for (const cand of candidates) {
    if (slotsFree <= 0) break;
    const needed = cand.size + state.txFeeLamports();
    if (needed > freeCash) continue;
    orders.push({
      side: 'buy',
      mint: cand.mint,
      quote_lamports: cand.size,
      max_slippage_bps: BUY_SLIPPAGE_BPS,
    });
    freeCash -= needed;
    slotsFree -= 1;
  }
  return orders.slice(0, state.hello.caps.max_orders_per_batch);
}

await runBot({
  onBatch(state: BotState, batch: Batch) {
    return decide(state, batch);
  },
});
