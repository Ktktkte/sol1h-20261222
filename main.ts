// Solana 1H Bar Paper Sprint: cross-sectional momentum rotation.
// Deterministic: no clock, network, environment or randomness. Decisions use only
// closes seen so far; orders fill at the next bar's open under the harness model.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, OrderInput } from './vendor/makefun-bars.ts';

const LIQ: Record<string, number> = { SOL: 0, JITOSOL: 1, WETH: 2, RAY: 3, WIF: 4, POPCAT: 5, FARTCOIN: 6 };
// Thin-pool names pay more impact and reverse harder; demand extra momentum from them.
const LIQ_PENALTY: Record<string, number> = { RAY: 0.003, WIF: 0.006, POPCAT: 0.006, FARTCOIN: 0.008 };
const REBALANCE_EVERY = 6;
const STOP = -0.045;
const MAX_SLIP_BPS = 400;

const history = new Map<string, number[]>();
let filled = 0;
let pendingBuys = false;
let forceBuy = false;
const stoppedAt = new Map<string, number>();

function ret(h: number[], bars: number): number {
  if (h.length < 2) return 0;
  const k = Math.min(bars, h.length - 1);
  const base = h[h.length - 1 - k]!;
  return base > 0 ? h[h.length - 1]! / base - 1 : 0;
}

function ema(h: number[], span: number): number {
  const n = Math.min(span, h.length);
  const alpha = 2 / (n + 1);
  let e = h[h.length - n]!;
  for (let i = h.length - n + 1; i < h.length; i++) e += alpha * (h[i]! - e);
  return e;
}

function vol(h: number[]): number {
  const rs: number[] = [];
  for (let i = Math.max(1, h.length - 24); i < h.length; i++) {
    if (h[i - 1]! > 0) rs.push(h[i]! / h[i - 1]! - 1);
  }
  if (rs.length < 3) return 0.01;
  const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
  return Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / rs.length);
}

interface Scored { symbol: string; score: number; aboveEma: boolean; mom12: number }

function scoreAll(state: BarsState): Scored[] {
  const out: Scored[] = [];
  for (const symbol of state.symbols.keys()) {
    const h = history.get(symbol) ?? [];
    if (h.length < 3) continue;
    const trend = Math.max(-0.05, Math.min(0.05, h[h.length - 1]! / ema(h, 24) - 1));
    const score = 0.45 * ret(h, 6) + 0.35 * ret(h, 12) + 0.2 * ret(h, 24) + 0.3 * trend - 1.6 * vol(h) - (LIQ_PENALTY[symbol] ?? 0);
    out.push({ symbol, score, aboveEma: trend > 0, mom12: ret(h, 12) });
  }
  out.sort((a, b) => (b.score - a.score) || ((LIQ[a.symbol] ?? 9) - (LIQ[b.symbol] ?? 9)) || a.symbol.localeCompare(b.symbol));
  return out;
}

function targets(state: BarsState, ranked: Scored[]): Map<string, number> {
  const breadth = ranked.length ? ranked.filter((r) => r.aboveEma).length / ranked.length : 0;
  const moms = ranked.map((r) => r.mom12).sort((a, b) => a - b);
  const medianMom = moms.length ? moms[Math.floor(moms.length / 2)]! : 0;
  // Cash is a position: in a broad downtrend it beats buy-and-hold by itself, so
  // only deploy size when breadth and the median 12h trend agree the tape is up.
  const gross = breadth >= 0.71 && medianMom > 0 ? 0.78
    : breadth >= 0.57 && medianMom > -0.01 ? 0.55
    : breadth >= 0.43 ? 0.32 : 0;
  const maxNames = gross >= 0.7 ? 4 : gross >= 0.5 ? 3 : 2;
  const picked: Scored[] = [];
  for (const r of ranked) {
    if (picked.length >= maxNames) break;
    if (r.score > 0.008 && r.aboveEma && r.mom12 > 0) picked.push(r);
  }
  // Hysteresis: keep a holding that is still near the top instead of churning it out.
  ranked.forEach((r, i) => {
    if (i < 4 && picked.length < 4 && !picked.includes(r) && state.positions.has(r.symbol) && r.score > 0 && gross > 0) picked.push(r);
  });
  const t = new Map<string, number>();
  if (!picked.length) return t;
  const w = Math.min(0.24, gross / picked.length);
  for (const r of picked) t.set(r.symbol, w);
  return t;
}

function buyOrder(state: BarsState, symbol: string, want: bigint): OrderInput | null {
  let amount = want;
  const room = state.weightRoom(symbol);
  if (amount > room) amount = room;
  if (amount > state.cash) amount = state.cash;
  // Impact guard: shrink until the modelled pool impact is tolerable.
  const impact = state.impactBps(symbol, amount);
  if (impact !== null && impact > 35n && impact > 0n) amount = (amount * 35n) / impact;
  if (amount < 1_000_000n) return null;
  return { side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIP_BPS };
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const meta = state.symbols.get(bar.symbol);
      if (!meta) continue;
      const price = Number(BigInt(bar.c)) / 10 ** meta.price_scale;
      if (!(price > 0)) continue;
      const h = history.get(bar.symbol) ?? [];
      h.push(price);
      if (h.length > 96) h.shift();
      history.set(bar.symbol, h);
    }
    for (const f of batch.fills) if (f.status === 'filled') filled++;
    if (state.warmingUp) return [];

    const barNo = state.seq - state.warmupBars;
    const orders: OrderInput[] = [];
    const equity = Number(state.equity);

    // Hard stop, checked every bar, independent of the rebalance schedule.
    let stopped = false;
    for (const [symbol, pos] of state.positions) {
      const value = state.value(symbol, pos.qty);
      if (pos.cost > 0n && Number(value) / Number(pos.cost) - 1 < STOP) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIP_BPS });
        stoppedAt.set(symbol, barNo);
        stopped = true;
      }
    }
    if (stopped) { pendingBuys = true; return orders; }

    const ranked = scoreAll(state);
    if (ranked.length < 3) return orders;
    const tgt = targets(state, ranked);

    // Follow-up buys the bar after sells (sale proceeds cannot fund same-reply buys),
    // or a forced activity buy to clear the minimum-trades guardrail.
    if (pendingBuys || forceBuy) {
      pendingBuys = false;
      if (forceBuy) {
        forceBuy = false;
        const cand = ranked.find((r) => !state.positions.has(r.symbol) && r.score > -0.02)
          ?? ranked.find((r) => (tgt.get(r.symbol) ?? 0) * equity > Number(state.value(r.symbol, state.positions.get(r.symbol)?.qty ?? 0n)));
        if (cand) {
          const o = buyOrder(state, cand.symbol, state.cash / 2n);
          if (o) orders.push(o);
        }
        return orders;
      }
      for (const [symbol, w] of tgt) {
        if (barNo - (stoppedAt.get(symbol) ?? -99) < 12) continue;
        const held = Number(state.value(symbol, state.positions.get(symbol)?.qty ?? 0n));
        const diff = w * equity - held;
        if (diff > 0.05 * equity) {
          const o = buyOrder(state, symbol, BigInt(Math.floor(diff)));
          if (o) orders.push(o);
        }
      }
      return orders;
    }

    if (barNo < 6 || barNo % REBALANCE_EVERY !== 0) return orders;

    // Guardrail insurance: if activity is too low late in any window, rotate a slice.
    if (barNo >= 44 && filled < 8 && state.positions.size > 0) {
      let worst: string | null = null;
      let worstVal = -1;
      for (const [symbol, pos] of state.positions) {
        const v = Number(state.value(symbol, pos.qty));
        if (v > worstVal) { worstVal = v; worst = symbol; }
      }
      if (worst) {
        const pos = state.positions.get(worst)!;
        orders.push({ side: 'sell', symbol: worst, qty: pos.qty * 3n / 10n, max_slippage_bps: MAX_SLIP_BPS });
        forceBuy = true;
        return orders;
      }
    }

    let sold = false;
    for (const [symbol, pos] of state.positions) {
      const w = tgt.get(symbol) ?? 0;
      const held = Number(state.value(symbol, pos.qty));
      if (w === 0) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIP_BPS });
        sold = true;
      } else if (held - w * equity > 0.06 * equity) {
        const frac = (held - w * equity) / held;
        const qty = BigInt(Math.floor(Number(pos.qty) * Math.min(0.95, frac)));
        if (qty > 0n && held * frac >= 1) {
          orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIP_BPS });
          sold = true;
        }
      }
    }
    // Buys funded only by cash already on hand; the rest next bar via pendingBuys.
    let cashLeft = state.cash;
    for (const [symbol, w] of tgt) {
      if (barNo - (stoppedAt.get(symbol) ?? -99) < 12) continue;
      const held = Number(state.value(symbol, state.positions.get(symbol)?.qty ?? 0n));
      const diff = w * equity - held;
      if (diff > 0.05 * equity && cashLeft > 1_000_000n) {
        const o = buyOrder(state, symbol, BigInt(Math.floor(Math.min(diff, Number(cashLeft)))));
        if (o && o.side === 'buy') { orders.push(o); cashLeft -= BigInt(o.notional_quote_units); }
      }
    }
    if (sold) pendingBuys = true;
    return orders.slice(0, 16);
  },
});
