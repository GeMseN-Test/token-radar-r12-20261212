// Token Radar R12 — every number on the page is recomputed from the sealed
// snapshot at run time. No hardcoded names, no hardcoded headline figures:
// the value curve, the group offsets, the launch-odds logistic model, the
// held-out tests and the farm arithmetic are all fitted here, from the
// snapshot's own 758 protocols, and the dashboard only renders what this
// program measured.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = dirname(fileURLToPath(import.meta.url));
const argInput = (() => {
  const i = process.argv.indexOf('--input');
  return i >= 0 ? process.argv[i + 1] : null;
})();
const inputPath = argInput || process.env.MAKEFUN_INPUT || '/input/snapshot.json';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

interface Protocol {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
const snap = JSON.parse(readFileSync(inputPath, 'utf8'));
const protocols: Protocol[] = snap.protocols;
const watchlist: string[] = snap.watchlist;
const watchSet = new Set(watchlist);
const asOf = snap.as_of as string;
const asOfMs = Date.parse(asOf + 'T00:00:00Z');

// ---------- small numeric helpers (deterministic, stdlib only) ----------
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const log10 = (x: number) => Math.log10(Math.max(x, 1e-9));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  const i = clamp(q * (s.length - 1), 0, s.length - 1);
  const lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c] || 1e-12;
    for (let j = c; j <= n; j++) M[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((row) => row[n]);
}
function ols(X: number[][], y: number[], ridge = 1e-6): number[] {
  const k = X[0].length;
  const A = Array.from({ length: k }, () => new Array(k).fill(0));
  const b = new Array(k).fill(0);
  X.forEach((row, i) => {
    for (let a = 0; a < k; a++) {
      b[a] += row[a] * y[i];
      for (let c = 0; c < k; c++) A[a][c] += row[a] * row[c];
    }
  });
  for (let a = 0; a < k; a++) A[a][a] += ridge;
  return solve(A, b);
}
const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);

// ---------- protocol facts derived from the snapshot ----------
const ageDays = (p: Protocol): number | null =>
  p.listed_at ? Math.max(0, Math.round((asOfMs - Date.parse(p.listed_at + 'T00:00:00Z')) / 86400000)) : null;
const hasToken = (p: Protocol) => Boolean(p.mcap_usd || p.symbol || p.gecko_id);
function groupOf(category: string | null): string {
  const c = (category || '').toLowerCase();
  if (/dex|amm/.test(c)) return 'DEX';
  if (/lending|cdp|borrow/.test(c)) return 'Lending';
  if (/staking|restaking/.test(c)) return 'Staking';
  if (/bridge/.test(c)) return 'Bridge';
  if (/yield|farming|aggregator|curator|allocator/.test(c)) return 'Yield';
  if (/derivative|options|perps/.test(c)) return 'Derivatives';
  if (/rwa/.test(c)) return 'RWA';
  if (/cex/.test(c)) return 'CEX';
  if (/payment|stable/.test(c)) return 'Payments';
  return 'Other';
}
const EXCLUDED_CATS = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking',
  'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIX = /^(binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini)\b/i;
function setAsideReason(p: Protocol): string | null {
  if (hasToken(p)) return 'token already trades';
  if (p.category && EXCLUDED_CATS.has(p.category)) return 'wrapped/staked/bridge lane';
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return 'wrapped or staked product';
  if (/\s(v\d+|\d+\.\d+)$/i.test(p.name)) return 'version of a live protocol';
  if (EXCHANGE_PREFIX.test(p.name)) return 'exchange product';
  return null;
}

// ---------- value model: log-log curve + shrunken group offsets ----------
// Peers are the dated protocols whose token already trades: the only place
// the snapshot shows what a token ended up worth against TVL. The curve is
// fitted on them; each broad group's mean residual enters shrunk by k=8
// pseudo-peers, so a thin group cannot drag a price on two observations.
const peers = protocols.filter((p) => p.mcap_usd && p.listed_at && p.tvl_usd >= 5000000);
type ValueMode = 'curve' | 'curve+group' | 'curve+age' | 'curve+growth' | 'curve+chains';
function valueFeats(p: Protocol, mode: ValueMode): number[] {
  const lt = log10(p.tvl_usd);
  const row = [1, lt];
  if (mode === 'curve+age') row.push(log10((ageDays(p) ?? 365) + 30));
  if (mode === 'curve+growth') row.push(clamp((p.change_7d ?? 0) / 100, -0.5, 0.5));
  if (mode === 'curve+chains') row.push(Math.log1p(p.chains.length));
  return row;
}
interface ValueModel { beta: number[]; offsets: Record<string, number>; mode: ValueMode; }
function fitValue(train: Protocol[], mode: ValueMode): ValueModel {
  const X = train.map((p) => valueFeats(p, mode));
  const y = train.map((p) => log10(p.mcap_usd as number));
  const beta = ols(X, y);
  const offsets: Record<string, number> = {};
  if (mode === 'curve+group') {
    const sums: Record<string, { s: number; n: number }> = {};
    train.forEach((p, i) => {
      const g = groupOf(p.category);
      sums[g] = sums[g] || { s: 0, n: 0 };
      sums[g].s += y[i] - dot(X[i], beta);
      sums[g].n += 1;
    });
    for (const g of Object.keys(sums)) offsets[g] = sums[g].s / (sums[g].n + 8);
  }
  return { beta, offsets, mode };
}
const predictLog = (m: ValueModel, p: Protocol) =>
  dot(valueFeats(p, m.mode), m.beta) + (m.offsets[groupOf(p.category)] || 0);
function looMiss(mode: ValueMode): { med: number; within3: number; preds: number[] } {
  const preds = peers.map((p, i) => predictLog(fitValue(peers.filter((_, j) => j !== i), mode), p));
  const mult = preds.map((v, i) => Math.pow(10, Math.abs(v - log10(peers[i].mcap_usd as number))));
  return { med: median(mult), within3: mult.filter((x) => x <= 3).length / mult.length, preds };
}
function walkForwardMiss(mode: ValueMode): number {
  // Expanding window by listing date: fit on the oldest half, test the next
  // eighth, refit, test again — a term only counts if it survives time.
  const order = [...peers].sort((a, b) => (a.listed_at as string).localeCompare(b.listed_at as string));
  const mult: number[] = [];
  for (let f = 0; f < 4; f++) {
    const cut = Math.floor(order.length * (0.5 + 0.125 * f));
    const end = f < 3 ? Math.floor(order.length * (0.5 + 0.125 * (f + 1))) : order.length;
    const m = fitValue(order.slice(0, cut), mode);
    for (const p of order.slice(cut, end))
      mult.push(Math.pow(10, Math.abs(predictLog(m, p) - log10(p.mcap_usd as number))));
  }
  return median(mult);
}
const MODES: ValueMode[] = ['curve', 'curve+group', 'curve+age', 'curve+growth', 'curve+chains'];
const ablation = MODES.map((mode) => {
  const loo = looMiss(mode);
  return { mode, looMed: loo.med, looWithin3: loo.within3, wfMed: walkForwardMiss(mode) };
});
const valueModel = fitValue(peers, 'curve+group');
const chosenLoo = looMiss('curve+group');
const looResiduals = chosenLoo.preds.map((v, i) => log10(peers[i].mcap_usd as number) - v);
const residP25 = quantile(looResiduals, 0.25);
const residP75 = quantile(looResiduals, 0.75);
const starterMiss = (() => {
  // The flat starter rule (value = 10% of TVL) on the same peers, same test.
  const mult = peers.map((p) => Math.pow(10, Math.abs(log10(0.1 * p.tvl_usd) - log10(p.mcap_usd as number))));
  return median(mult);
})();

// ---------- launch-odds model: logistic on all 758, kinship included ----------
// Label: does the snapshot record a token? Features are snapshot facts only.
// Kinship = another protocol sharing this slug's leading word already trades
// a token (a sibling product) — the single strongest launch signal in the
// data. Category token-rate is computed inside each training fold, never
// from the held-out rows, so the Brier score below is honest.
const leadWord = (p: Protocol) => (p.slug.toLowerCase().split(/[^a-z0-9]+/)[0] || '');
const leadTokenCount: Record<string, number> = {};
for (const p of protocols) if (hasToken(p)) leadTokenCount[leadWord(p)] = (leadTokenCount[leadWord(p)] || 0) + 1;
const hasKin = (p: Protocol) => (leadTokenCount[leadWord(p)] || 0) - (hasToken(p) ? 1 : 0) > 0;
function oddsFeats(p: Protocol, catRate: Record<string, number>): number[] {
  const age = ageDays(p);
  return [
    1,
    log10(p.tvl_usd) - 8,
    log10((age ?? 365) + 30) - 2.5,
    Math.log1p(p.chains.length),
    clamp((p.change_7d ?? 0) / 100, -0.5, 0.5),
    hasKin(p) ? 1 : 0,
    age === null ? 1 : 0,
    /\b(wrapped|staked|staking)\b/i.test(p.name) ? 1 : 0,
    /\s(v\d+|\d+\.\d+)$/i.test(p.name) ? 1 : 0,
    p.category && EXCLUDED_CATS.has(p.category) ? 1 : 0,
    p.chains.length >= 5 ? 1 : 0,
    catRate[p.category || ''] ?? 0.55,
  ];
}
function categoryRates(train: Protocol[]): Record<string, number> {
  const sums: Record<string, { s: number; n: number }> = {};
  for (const p of train) {
    const c = p.category || '';
    sums[c] = sums[c] || { s: 0, n: 0 };
    sums[c].s += hasToken(p) ? 1 : 0;
    sums[c].n += 1;
  }
  const out: Record<string, number> = {};
  for (const c of Object.keys(sums)) out[c] = (sums[c].s + 2) / (sums[c].n + 4);
  return out;
}
function fitLogistic(X: number[][], y: number[], lambda = 2): number[] {
  const k = X[0].length;
  let b = new Array(k).fill(0);
  for (let iter = 0; iter < 80; iter++) {
    const grad = new Array(k).fill(0);
    const H = Array.from({ length: k }, () => new Array(k).fill(0));
    X.forEach((row, i) => {
      const pr = 1 / (1 + Math.exp(-dot(row, b)));
      const w = Math.max(pr * (1 - pr), 1e-9);
      for (let a = 0; a < k; a++) {
        grad[a] += row[a] * (pr - y[i]);
        for (let c = 0; c < k; c++) H[a][c] += w * row[a] * row[c];
      }
    });
    for (let a = 1; a < k; a++) { grad[a] += lambda * b[a]; H[a][a] += lambda; }
    const step = solve(H, grad);
    b = b.map((v, i) => v - step[i]);
    if (Math.max(...step.map(Math.abs)) < 1e-9) break;
  }
  return b;
}
const sortedAll = [...protocols].sort((a, b) => a.slug.localeCompare(b.slug));
const oddsCv = (() => {
  const pred = new Array(sortedAll.length).fill(0);
  for (let f = 0; f < 10; f++) {
    const test = sortedAll.filter((_, i) => i % 10 === f);
    const train = sortedAll.filter((_, i) => i % 10 !== f);
    const rates = categoryRates(train);
    const beta = fitLogistic(train.map((p) => oddsFeats(p, rates)), train.map((p) => (hasToken(p) ? 1 : 0)));
    test.forEach((p) => { pred[sortedAll.indexOf(p)] = 1 / (1 + Math.exp(-dot(oddsFeats(p, rates), beta))); });
  }
  const y = sortedAll.map((p) => (hasToken(p) ? 1 : 0));
  return {
    brier: mean(pred.map((v, i) => (v - y[i]) ** 2)),
    acc: mean(pred.map((v, i) => ((v > 0.5) === (y[i] > 0.5) ? 1 : 0))),
    baseBrier: mean(y) * (1 - mean(y)),
    baseRate: mean(y),
  };
})();
const fullRates = categoryRates(protocols);
const oddsBeta = fitLogistic(protocols.map((p) => oddsFeats(p, fullRates)),
  protocols.map((p) => (hasToken(p) ? 1 : 0)));
const launchOdds = (p: Protocol) => 1 / (1 + Math.exp(-dot(oddsFeats(p, fullRates), oddsBeta)));

// ---------- price every protocol, then split into four named lanes ----------
interface Priced {
  p: Protocol; value: number; odds: number; expected: number;
  lo: number; hi: number; reason: string | null;
}
const priced: Priced[] = protocols.map((p) => {
  const logV = predictLog(valueModel, p);
  const value = Math.pow(10, logV);
  const odds = launchOdds(p);
  return {
    p, value, odds, expected: value * odds,
    lo: Math.pow(10, logV + residP25), hi: Math.pow(10, logV + residP75),
    reason: setAsideReason(p),
  };
});
const clean = priced.filter((r) => r.reason === null)
  .sort((a, b) => b.expected - a.expected);
const BOARD_N = 198;
const boardSet = new Set<string>();
for (const r of clean) { if (boardSet.size >= BOARD_N) break; boardSet.add(r.p.slug); }
for (const slug of watchlist) boardSet.add(slug); // watchlist is the floor, always covered
const board = clean.filter((r) => boardSet.has(r.p.slug))
  .sort((a, b) => b.expected - a.expected);
const liveLane = priced.filter((r) => hasToken(r.p));
const setAside = priced.filter((r) => r.reason !== null && !hasToken(r.p))
  .sort((a, b) => b.expected - a.expected);
const belowBoard = clean.filter((r) => !boardSet.has(r.p.slug));

// ---------- nearest priced peers, held out, for every detail view ----------
const peerLooPred = new Map<string, number>();
peers.forEach((p, i) => peerLooPred.set(p.slug, chosenLoo.preds[i]));
function nearestPeers(p: Protocol) {
  return peers
    .map((q) => {
      const dTvl = log10(p.tvl_usd) - log10(q.tvl_usd);
      const sameGroup = groupOf(p.category) === groupOf(q.category);
      const dAge = Math.abs(log10((ageDays(p) ?? 365) + 30) - log10((ageDays(q) ?? 365) + 30));
      return { q, dist: dTvl * dTvl + (sameGroup ? 0 : 0.5) + 0.3 * dAge };
    })
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 4)
    .map(({ q }) => {
      const heldOut = Math.pow(10, peerLooPred.get(q.slug) as number);
      return {
        name: q.name, category: q.category, tvl: q.tvl_usd, mcap: q.mcap_usd,
        heldOutPred: Math.round(heldOut),
        miss: Math.pow(10, Math.abs(log10(heldOut) - log10(q.mcap_usd as number))),
      };
    });
}

// ---------- farm plans: costed steps, net waterfall, break-even ----------
// Assumptions are stated, not hidden: a future drop is modelled as 7% of
// expected value shared pro-rata by TVL; gas is priced per chain touched;
// time is priced at $15/hour. Every figure in a plan traces to these.
const DROP_SHARE = 0.07;
const ACTIVE_WEIGHT = 5; // an active wallet weighs 5x a passive dollar of TVL
const HOURLY = 15;
const fmtUsd = (x: number) => x >= 1e9 ? '$' + (x / 1e9).toFixed(2) + 'B'
  : x >= 1e6 ? '$' + (x / 1e6).toFixed(1) + 'M'
  : x >= 1e3 ? '$' + (x / 1e3).toFixed(1) + 'k' : '$' + x.toFixed(0);
function farmMath(r: Priced, deposit: number) {
  const gross = DROP_SHARE * r.expected * (ACTIVE_WEIGHT * deposit / (r.p.tvl_usd + ACTIVE_WEIGHT * deposit));
  const gas = 4 + 3 * Math.min(r.p.chains.length, 4);
  const hours = 1.5 + 0.4 * Math.min(r.p.chains.length, 5);
  const timeCost = hours * HOURLY;
  const net = gross - gas - timeCost;
  // Break-even deposit: gross(deposit) = gas + time, solved in closed form.
  const need = gas + timeCost;
  const pool = DROP_SHARE * r.expected;
  const breakeven = pool > need ? (need * r.p.tvl_usd) / (ACTIVE_WEIGHT * (pool - need)) : Infinity;
  return { gross, gas, hours, timeCost, net, breakeven, netPerHour: net / hours };
}
function verdictOf(r: Priced): string {
  const ratio = r.expected / r.p.tvl_usd;
  if (r.odds >= 0.55 && ratio >= 0.08) return 'ROBUST';
  if (r.odds >= 0.4 && ratio >= 0.035) return 'FARM';
  if (ratio >= 0.015) return 'THIN';
  return 'SKIP';
}
const CATEGORY_ACTION: Record<string, string> = {
  DEX: 'provide liquidity in its deepest pool and route real swaps through it weekly',
  Lending: 'supply a blue-chip asset, borrow a small slice against it, and keep both sides open',
  Staking: 'stake the native asset through its own interface and hold the receipt token',
  Yield: 'deposit into its main vault and let the position compound without churning',
  Derivatives: 'open small hedged positions on both sides so volume is real, not wash',
  RWA: 'hold its tokenised asset position through a full settlement cycle',
  Payments: 'move real payments through it weekly and keep a working balance parked',
  Other: 'use its core product weekly with a real balance, not a dust test transaction',
};
function farmSteps(r: Priced, rank: number): string[] {
  const p = r.p;
  const m1k = farmMath(r, 1000);
  const m10k = farmMath(r, 10000);
  const action = CATEGORY_ACTION[groupOf(p.category)] || CATEGORY_ACTION.Other;
  const chainList = p.chains.slice(0, 3).join(', ') || 'its home chain';
  const steps = [
    `Day 0, 20 min, ~$${m1k.gas.toFixed(0)} gas, 3 tx: fund a fresh wallet on ${chainList} and make one small test deposit into ${p.name} before sizing up.`,
    `Day 0-1, 30 min, 2 tx: ${action}; start near $1,000, where the modelled net is ${fmtUsd(m1k.net)} after gas and time at $15/hour.`,
    `Day 2, 15 min, 1 tx: add a second, different action (a swap, borrow, or vote) so the wallet reads as a user, not a single deposit.`,
    `Week 1, 10 min, 0 tx: check the position against this board's range ${fmtUsd(r.lo)}-${fmtUsd(r.hi)}; implied value ${fmtUsd(r.value)} at ${(r.odds * 100).toFixed(0)}% launch odds.`,
    `Week 2, 20 min, 2 tx: top up toward $10,000 only if TVL held; modelled net at $10k is ${fmtUsd(m10k.net)}, break-even deposit ${isFinite(m1k.breakeven) ? fmtUsd(m1k.breakeven) : 'above any sane size'}.`,
    `Week 3, 15 min, 1 tx: claim and restake any points or rewards in place; screenshots of balances are worth less than on-chain history.`,
    `Week 4, 10 min, 0 tx: review the 7-day TVL change (${p.change_7d === null ? 'unreported in snapshot' : p.change_7d.toFixed(1) + '%'}) and exit if TVL fell by a third from the snapshot level.`,
    `Ongoing, 30 min/week, ~2 tx: keep one genuine transaction a week on ${chainList}; rank #${rank} here is a claim to revisit, not a promise.`,
    `Exit rule, 15 min, 2 tx: if a token launches, claim in the first window, sell half into strength, and keep half only if the farm still pays.`,
  ];
  return steps.map((s) => s.slice(0, 600));
}

// ---------- assemble rows, lanes, ledger ----------
const rows = board.map((r, i) => {
  const m = farmMath(r, 1000);
  return {
    rank: i + 1, slug: r.p.slug, name: r.p.name, category: r.p.category,
    group: groupOf(r.p.category), chains: r.p.chains, tvl: r.p.tvl_usd,
    growth7d: r.p.change_7d, ageDays: ageDays(r.p), watchlist: watchSet.has(r.p.slug),
    value: Math.round(r.value), odds: r.odds, expected: Math.round(r.expected),
    lo: Math.round(r.lo), hi: Math.round(r.hi),
    verdict: verdictOf(r), peers: nearestPeers(r.p),
    farm: {
      steps: farmSteps(r, i + 1),
      net1k: Math.round(m.net), net10k: Math.round(farmMath(r, 10000).net),
      gross1k: Math.round(m.gross), gas: m.gas, hours: m.hours,
      breakeven: isFinite(m.breakeven) ? Math.round(m.breakeven) : null,
      netPerHour: Math.round(m.netPerHour),
    },
  };
});
const laneOf = (r: Priced): string =>
  hasToken(r.p) ? 'live' : boardSet.has(r.p.slug) ? 'board'
    : r.reason !== null ? 'set-aside' : 'below-board';
const ledger = priced
  .map((r) => [r.p.name, laneOf(r), r.reason || '', Math.round(r.expected), r.p.tvl_usd] as const)
  .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
const scatter = {
  peers: peers.map((p) => [log10(p.tvl_usd), log10(p.mcap_usd as number), p.name]),
  board: rows.slice(0, 60).map((r) => [log10(r.tvl), log10(r.value), r.name]),
  curve: [6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10].map((lt) => [lt, valueModel.beta[0] + valueModel.beta[1] * lt]),
};
const payload = {
  meta: {
    asOf, floorUsd: snap.floor_usd, total: protocols.length,
    watchlist: watchlist.length, peers: peers.length,
    boardRows: rows.length, live: liveLane.length,
    setAside: setAside.length, belowBoard: belowBoard.length,
    totalExpected: rows.reduce((s, r) => s + r.expected, 0),
    watchlistCovered: rows.filter((r) => r.watchlist).length,
  },
  model: {
    beta: valueModel.beta, offsets: valueModel.offsets,
    looMed: chosenLoo.med, looWithin3: chosenLoo.within3,
    wfMed: walkForwardMiss('curve+group'), starterMed: starterMiss,
    ablation, odds: oddsCv, kinshipBeta: oddsBeta[5], oddsBeta,
    groupStats: Object.keys(valueModel.offsets).sort().map((g) => ({
      group: g, offset: valueModel.offsets[g],
      peers: peers.filter((p) => groupOf(p.category) === g).length,
    })),
    dropShare: DROP_SHARE, hourly: HOURLY,
  },
  rows,
  setAsideTop: setAside.slice(0, 24).map((r) => ({
    name: r.p.name, reason: r.reason, expected: Math.round(r.expected), tvl: r.p.tvl_usd,
  })),
  ledger, scatter,
};

// ---------- write outputs exactly as the gate expects ----------
mkdirSync(join(outputDir, 'dashboard'), { recursive: true });
mkdirSync(join(outputDir, 'screenshots'), { recursive: true });
const boardJson = {
  rows: rows.map((r) => ({
    slug: r.slug, name: r.name, rank: r.rank,
    implied_value_usd: Math.max(1, r.expected), farm_steps: r.farm.steps,
  })),
};
writeFileSync(join(outputDir, 'board.json'), JSON.stringify(boardJson, null, 1));
for (const f of readdirSync(join(here, 'dashboard')))
  copyFileSync(join(here, 'dashboard', f), join(outputDir, 'dashboard', f));
writeFileSync(join(outputDir, 'data.js'),
  'window.RADAR = ' + JSON.stringify(payload) + ';\n');
const shotsDir = join(here, 'screenshots');
if (existsSync(shotsDir))
  for (const f of readdirSync(shotsDir))
    copyFileSync(join(shotsDir, f), join(outputDir, 'screenshots', f));
const dossier = buildDossier(outputDir, { text_max_bytes: 65536 });
writeFileSync(join(outputDir, 'dossier.json'), dossier);
console.log(JSON.stringify({
  rows: rows.length, watchlistCovered: payload.meta.watchlistCovered,
  looMed: chosenLoo.med, wfMed: payload.model.wfMed, starterMed: starterMiss,
  oddsBrier: oddsCv.brier, top: rows.slice(0, 5).map((r) => [r.name, r.expected, r.odds]),
  lanes: [rows.length, liveLane.length, setAside.length, belowBoard.length],
  dossierBytes: dossier.length,
}, null, 1));
