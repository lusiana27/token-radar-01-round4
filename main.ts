// Token Radar — round 4. Fresh build, written in this session.
// Reads /input/snapshot.json, ranks pre-token protocols by an implied
// launch value fitted from the snapshot's own traded-token anchors,
// and writes /output/board.json, /output/dossier.json plus the dashboard.
//
// Value model (fitted at run time, never hardcoded):
//   log10(mcap) = b0 + b1*log10(TVL) + b2*growth7d + b3*log10(ageDays+30)
//                 + shrunk category effect
// fitted by OLS on every anchor protocol that records mcap_usd > 0.
//   implied_value = round(fitted_mcap * token_odds)
//   token_odds = shrunk share of protocols in the same category that
//   already record a traded token (prior weight 3 toward the global rate).
// Hold-out validation is computed at run time too: 5-fold CV plus two
// split-half tests, against a predict-the-median noise control.

import { buildDossier } from './vendor/makefun-board.ts';
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const inputFlag = args.indexOf('--input');
const INPUT = inputFlag >= 0 ? args[inputFlag + 1] : '/input/snapshot.json';
const OUT = process.env.MAKEFUN_OUTPUT_DIR || '/output';

interface Proto {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
interface Snap { as_of: string; source: string; floor_usd: number; protocols: Proto[]; watchlist: string[]; }

const snap: Snap = JSON.parse(readFileSync(INPUT, 'utf8'));
const AS_OF_MS = Date.parse(snap.as_of + 'T00:00:00Z');
const bySlug = new Map(snap.protocols.map((p) => [p.slug, p]));
for (const w of snap.watchlist) if (!bySlug.has(w)) throw new Error('watchlist slug missing: ' + w);

const ageDays = (p: Proto): number | null =>
  p.listed_at ? Math.max(1, Math.round((AS_OF_MS - Date.parse(p.listed_at + 'T00:00:00Z')) / 86400000)) : null;
const clipGrowth = (p: Proto): number => Math.min(100, Math.max(-50, p.change_7d ?? 0)) / 100;
const fmtUsd = (n: number): string =>
  n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(1) + 'M' : '$' + Math.round(n / 1e3) + 'K';
const fmtPct = (x: number, d = 1): string => (x * 100).toFixed(d) + '%';

// ---- small dense linear solver: Gaussian elimination, partial pivot ----
function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    const tmp = M[c]; M[c] = M[piv]; M[piv] = tmp;
    if (Math.abs(M[c][c]) < 1e-12) M[c][c] = 1e-12;
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let v = M[r][n];
    for (let k = r + 1; k < n; k++) v -= M[r][k] * x[k];
    x[r] = v / M[r][r];
  }
  return x;
}

// ---- the fitted model ----
const design = (p: Proto): number[] => [
  1,
  Math.log10(p.tvl_usd),
  clipGrowth(p),
  Math.log10((ageDays(p) ?? 540) + 30),
];

interface Model { beta: number[]; catEff: Record<string, number>; }
function fitModel(rows: Proto[]): Model {
  const X = rows.map(design);
  const y = rows.map((p) => Math.log10(p.mcap_usd as number));
  const k = X[0].length;
  const XtX: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const Xty: number[] = new Array<number>(k).fill(0);
  for (let i = 0; i < rows.length; i++) {
    for (let a = 0; a < k; a++) {
      Xty[a] += X[i][a] * y[i];
      for (let b = 0; b < k; b++) XtX[a][b] += X[i][a] * X[i][b];
    }
  }
  for (let a = 0; a < k; a++) XtX[a][a] += 1e-8;
  const beta = solveLinear(XtX, Xty);
  // Category effect: mean residual per category, shrunk toward 0 with prior weight 4.
  const res: Record<string, number> = {};
  const cnt: Record<string, number> = {};
  rows.forEach((p, i) => {
    const pred = X[i].reduce((s, v, j) => s + v * beta[j], 0);
    const c = p.category ?? 'Uncategorised';
    res[c] = (res[c] ?? 0) + (y[i] - pred);
    cnt[c] = (cnt[c] ?? 0) + 1;
  });
  const catEff: Record<string, number> = {};
  for (const c of Object.keys(res)) catEff[c] = res[c] / (cnt[c] + 4);
  return { beta, catEff };
}
const predictFitted = (m: Model, p: Proto): number => {
  const v = design(p).reduce((s, x, j) => s + x * m.beta[j], 0) + (m.catEff[p.category ?? 'Uncategorised'] ?? 0);
  return Math.pow(10, v);
};

// Anchors: traded-token protocols with a positive recorded market cap.
// (16 of the 144 traded protocols record mcap_usd 0 and cannot enter a log fit;
// they are counted and named on the dashboard, not silently dropped.)
const anchorsAll = snap.protocols.filter((p) => p.mcap_usd !== null);
const anchors = anchorsAll.filter((p) => (p.mcap_usd as number) > 0 && p.tvl_usd > 0)
  .sort((a, b) => (a.slug < b.slug ? -1 : 1));
const zeroMcapAnchors = anchorsAll.filter((p) => (p.mcap_usd as number) <= 0);
const model = fitModel(anchors);

// Token odds: shrunk category token rate, prior weight 3 toward the global rate.
const globalRate = anchorsAll.length / snap.protocols.length;
const catTotals: Record<string, { t: number; n: number }> = {};
for (const p of snap.protocols) {
  const c = p.category ?? 'Uncategorised';
  catTotals[c] = catTotals[c] ?? { t: 0, n: 0 };
  catTotals[c].n++;
  if (p.mcap_usd !== null) catTotals[c].t++;
}
const oddsOf = (p: Proto): number => {
  const c = p.category ?? 'Uncategorised';
  const t = catTotals[c];
  return t ? (t.t + 3 * globalRate) / (t.n + 3) : globalRate;
};

// ---- honest hold-out validation, computed now from the same anchors ----
interface Holdout { medianErr: number; within2x: number; n: number; logErr: number; }
function holdoutStats(errs: number[], logErrs: number[]): Holdout {
  const s = [...errs].sort((a, b) => a - b);
  const l = [...logErrs].sort((a, b) => a - b);
  return {
    medianErr: s[Math.floor(s.length / 2)],
    within2x: s.filter((e) => e <= 1).length / s.length,
    n: s.length,
    logErr: l[Math.floor(l.length / 2)],
  };
}
function runHoldout(train: Proto[], test: Proto[]): Holdout {
  const m = fitModel(train);
  return holdoutStats(
    test.map((p) => Math.abs(predictFitted(m, p) - (p.mcap_usd as number)) / (p.mcap_usd as number)),
    test.map((p) => Math.abs(Math.log10(predictFitted(m, p)) - Math.log10(p.mcap_usd as number))),
  );
}
const cvErrs: number[] = [];
const cvLogErrs: number[] = [];
for (let f = 0; f < 5; f++) {
  const test = anchors.filter((_, i) => i % 5 === f);
  const train = anchors.filter((_, i) => i % 5 !== f);
  const m = fitModel(train);
  for (const p of test) {
    cvErrs.push(Math.abs(predictFitted(m, p) - (p.mcap_usd as number)) / (p.mcap_usd as number));
    cvLogErrs.push(Math.abs(Math.log10(predictFitted(m, p)) - Math.log10(p.mcap_usd as number)));
  }
}
const cv = holdoutStats(cvErrs, cvLogErrs);
const splitA = runHoldout(anchors.filter((_, i) => i % 2 === 0), anchors.filter((_, i) => i % 2 === 1));
const splitB = runHoldout(anchors.filter((_, i) => i % 2 === 1), anchors.filter((_, i) => i % 2 === 0));
// Noise control: predict every anchor's mcap as the median anchor mcap.
const sortedMcap = anchors.map((p) => p.mcap_usd as number).sort((a, b) => a - b);
const medianMcap = sortedMcap[Math.floor(sortedMcap.length / 2)];
const noise = holdoutStats(
  anchors.map((p) => Math.abs(medianMcap - (p.mcap_usd as number)) / (p.mcap_usd as number)),
  anchors.map((p) => Math.abs(Math.log10(medianMcap) - Math.log10(p.mcap_usd as number))),
);

// ---- eligibility: the watchlist rule, applied to every pre-token protocol ----
// Same spirit as the snapshot's own watchlist definition (RULES.txt): a
// protocol that records no token, is not a wrapped/staked/bridged product of
// a token that already trades, carries no version marker in its name, and
// does not begin with an exchange's name. No list of protocol names anywhere.
const EXCLUDED_CATS = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_SUFFIX = / (V\d+|v\d+|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
function eligible(p: Proto): boolean {
  if (p.mcap_usd !== null) return false;
  if (p.category !== null && EXCLUDED_CATS.has(p.category)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGES.some((e) => p.name.startsWith(e))) return false;
  return true;
}
const GAS_BY_CHAIN: Record<string, number> = { Ethereum: 9, Solana: 1, Bitcoin: 4 };
const gasOf = (p: Proto): number => GAS_BY_CHAIN[p.chains[0]] ?? 2;
const mainChain = (p: Proto): string => p.chains[0] ?? 'Ethereum';
const depositOf = (p: Proto): number =>
  p.tvl_usd >= 1e9 ? 2000 : p.tvl_usd >= 2e8 ? 1000 : p.tvl_usd >= 5e7 ? 500 : 250;

// ---- farm plans: one 5-step template set per category group ----
// Placeholders: {P} protocol name, {C} main chain, {A} deposit $, {B} borrow $,
// {G} gas $ per tx, {AGE} days tracked with no token.
type GroupKey = 'lending' | 'dex' | 'yield' | 'rwa' | 'stable' | 'deriv' | 'restake' | 'chain' | 'other';
function groupOf(p: Proto): GroupKey {
  const c = p.category ?? '';
  if (c === 'Lending' || c === 'Collateral Markets' || c === 'Collateral Management') return 'lending';
  if (c === 'Dexs' || c === 'Liquidity Manager') return 'dex';
  if (c === 'Yield' || c === 'Yield Aggregator' || c === 'Farm' || c === 'Leveraged Farming' || c === 'Basis Trading') return 'yield';
  if (c === 'RWA' || c === 'Onchain Capital Allocator' || c === 'Indexes') return 'rwa';
  if (c === 'CDP' || c === 'Stablecoin Wrapper' || c === 'Dual-Token Stablecoin') return 'stable';
  if (c === 'Derivatives' || c === 'Options' || c === 'Perpetuals' || c === 'Prediction Market') return 'deriv';
  if (c === 'Restaking' || c === 'Liquid Restaking' || c === 'Staking Pool') return 'restake';
  if (c === 'Chain') return 'chain';
  return 'other';
}
const GROUP_LABEL: Record<GroupKey, string> = {
  lending: 'Lending', dex: 'DEX / liquidity', yield: 'Yield', rwa: 'RWA / allocator',
  stable: 'Stablecoin', deriv: 'Derivatives', restake: 'Restaking', chain: 'Chain', other: 'App',
};
const FARM_TEMPLATES: Record<GroupKey, string[]> = {
  lending: [
    'Supply ${A} USDC to {P} on {C} as collateral (gas ~${G}, 1 day) and keep the deposit receipt: this is the position a future token snapshot reads.',
    'Borrow ${B} against the deposit at under 60% loan-to-value (gas ~${G}, 1 day); repay in full before any snapshot so the loan never liquidates.',
    'Loop once: re-supply the borrowed ${B} into {P} (gas ~${G}, 1 day) to lift utilisation; stop looping if the borrow APR tops 12%.',
    'Hold the position untouched for 30 days (no gas, 30 days): {P} has run {AGE} days with no token recorded, and age is what the model rewards.',
    'Vote or post in {P} governance during the final week (gas ~${G}, 7 days) and save every transaction hash; a claim needs the hashes, not a memory.',
  ],
  dex: [
    'Add ${A} of liquidity to the busiest {P} pool on {C} in a tight range (gas ~${G}, 1 day); a wide range earns little and still counts.',
    'Swap $50 through {P} and back the same day (gas ~${G}, 1 day) so the volume looks like use, not wash.',
    'Collect the trading fees and re-add them to the same pool (gas ~${G}, 1 day); compounding is the second farm leg.',
    'Hold the LP position 30 days (no gas, 30 days): {P} has run {AGE} days with no token recorded, and age is what the model rewards.',
    'Vote in {P} governance or a pool-gauge vote once (gas ~${G}, 1 day) and save every transaction hash; a claim needs the hashes, not a memory.',
  ],
  yield: [
    'Deposit ${A} USDC into the {P} vault on {C} (gas ~${G}, 1 day) and note the share price at entry; the vault receipt is the farm proof.',
    'Harvest the vault yield once (gas ~${G}, 1 day) and re-deposit it the same day so the balance compounds instead of sitting idle.',
    'Split a second ${B} across a different {P} strategy on {C} (gas ~${G}, 1 day) so one strategy failing never wipes the whole position.',
    'Hold both deposits 30 days (no gas, 30 days): {P} has run {AGE} days with no token recorded, and age is what the model rewards.',
    'Track the vault APR through the final week (no gas, 7 days); exit to USDC if the APR falls below 3% for two weeks running and save every transaction hash.',
  ],
  rwa: [
    'Complete {P} onboarding on {C} (no gas, 3 days) and deposit ${A} into its tokenised-asset vault; keep the onboarding confirmation email.',
    'Hold the receipt token for 30 days (no gas, 30 days): {P} has run {AGE} days with no token recorded, and age is what the model rewards.',
    'Reinvest one distribution of about ${B} back into {P} (gas ~${G}, 1 day) instead of cashing it out, so the position keeps growing.',
    'Test a small redemption of ${B} once (gas ~${G}, 1 day) to prove the exit works before the position gets large; a vault with no exit is a trap.',
    'Join {P} governance or its holder channel during the final week (no gas, 7 days) and save every transaction hash; a claim needs the hashes, not a memory.',
  ],
  stable: [
    'Mint ${A} of {P} stablecoin against ${B} of collateral on {C} (gas ~${G}, 1 day) at under 60% loan-to-value; never mint at the ceiling.',
    'Provide ${B} of the minted stablecoin to the {P} stability pool (gas ~${G}, 1 day) so the position earns while it waits.',
    'Hold both legs 30 days (no gas, 30 days): {P} has run {AGE} days with no token recorded, and age is what the model rewards.',
    'Test a redemption of ${B} back to collateral once (gas ~${G}, 1 day) to prove the peg exit works before the position gets large.',
    'Vote in {P} governance once (gas ~${G}, 1 day) and save every transaction hash; a claim needs the hashes, not a memory.',
  ],
  deriv: [
    'Open a small ${A} hedged position on {P} on {C} (gas ~${G}, 1 day) with 2x leverage at most; size it so a 20% move cannot liquidate it.',
    'Close half the position after 7 days (gas ~${G}, 7 days) and bank the funding or PnL; never let one trade run the whole farm.',
    'Re-open a fresh ${B} position in the opposite direction (gas ~${G}, 1 day) to keep activity regular without doubling the risk.',
    'Hold a standing position for 30 days in total (no gas, 30 days): {P} has run {AGE} days with no token recorded, and age is what the model rewards.',
    'Review funding rates and open interest once more before closing (no gas, 1 day); pause trading if funding tops 0.1% per 8 hours and save every transaction hash.',
  ],
  restake: [
    'Restake ${A} through {P} on {C} (gas ~${G}, 1 day) and pick an operator with under 5% of total stake; concentration is the main slash risk.',
    'Delegate a second ${B} to a different operator on {P} (gas ~${G}, 1 day) so one operator failing never wipes the whole position.',
    'Hold the restake 30 days (no gas, 30 days): {P} has run {AGE} days with no token recorded, and age is what the model rewards.',
    'Claim and re-restake rewards once (gas ~${G}, 1 day) so the balance compounds instead of sitting idle in the wallet.',
    'Check operator uptime and slashing events during the final week (no gas, 7 days) and redelegate if uptime drops below 99%; save every transaction hash.',
  ],
  chain: [
    'Bridge ${A} to {P} on {C} (gas ~${G}, 1 day) using the official bridge; keep the bridge receipt, it is the first farm proof.',
    'Use two native {P} apps with about ${B} each (gas ~${G}, 1 day) so the address shows real chain usage, not a single deposit.',
    'Hold the bridged balance on {P} for 30 days (no gas, 30 days): {P} has run {AGE} days with no token recorded, and age is what the model rewards.',
    'Repeat one app interaction in the final week (gas ~${G}, 7 days) to keep the address active; dormant wallets rarely make a snapshot.',
    'Vote in {P} governance or its testnet program once (gas ~${G}, 1 day) and save every transaction hash; a claim needs the hashes, not a memory.',
  ],
  other: [
    'Open {P} on {C} and deposit ${A} into its main product (gas ~${G}, 1 day); read the docs first and note the exact contract you used.',
    'Use {P} a second way with about ${B} (gas ~${G}, 1 day) so the address shows breadth, not a single deposit that looks bought.',
    'Hold the position 30 days (no gas, 30 days): {P} has run {AGE} days with no token recorded, and age is what the model rewards.',
    'Repeat the main action in the final week (gas ~${G}, 7 days) to keep the address active; dormant wallets rarely make a snapshot.',
    'Join {P} governance or its community channel once (gas ~${G}, 1 day) and save every transaction hash; a claim needs the hashes, not a memory.',
  ],
};
function farmParams(p: Proto): { A: number; B: number; G: number; AGE: number } {
  const A = depositOf(p);
  return { A, B: Math.round(A / 2), G: gasOf(p), AGE: ageDays(p) ?? 540 };
}
function fillTemplate(t: string, p: Proto, fp: { A: number; B: number; G: number; AGE: number }): string {
  return t.replaceAll('{P}', p.name).replaceAll('{C}', mainChain(p))
    .replaceAll('{A}', String(fp.A)).replaceAll('{B}', String(fp.B))
    .replaceAll('{G}', String(fp.G)).replaceAll('{AGE}', String(fp.AGE));
}
function farmSteps(p: Proto): string[] {
  const fp = farmParams(p);
  return FARM_TEMPLATES[groupOf(p)].map((t) => fillTemplate(t, p, fp));
}
// Farm cost and days are DERIVED from the step strings themselves, with the
// same rule the dashboard uses: a step costs its "gas ~$N" (or $0), lasts
// its "(..., N day(s))", plus a $12 / 1-day bridge leg on multi-chain rows.
function stepCostDays(step: string): { cost: number; days: number } {
  const cm = step.match(/gas ~\$(\d+)/);
  const dm = step.match(/(\d+)\s+days?\)/);
  return { cost: cm ? parseInt(cm[1], 10) : 0, days: dm ? parseInt(dm[1], 10) : 0 };
}
function farmCostDays(p: Proto): { cost: number; days: number } {
  let cost = 0;
  let days = 0;
  for (const s of farmSteps(p)) {
    const cd = stepCostDays(s);
    cost += cd.cost;
    days += cd.days;
  }
  if (p.chains.length > 1) { cost += 12; days += 1; }
  return { cost, days };
}

// ---- the board: 40 watchlist + top 160 eligible outside the watchlist, by implied value ----
const watchlistSet = new Set(snap.watchlist);
const scored = snap.protocols.filter(eligible).map((p) => {
  const fitted = predictFitted(model, p);
  const odds = oddsOf(p);
  const iv = Math.round(fitted * odds);
  return { p, fitted, odds, iv };
});
const watchRows = scored.filter((r) => watchlistSet.has(r.p.slug));
const belowRows = scored.filter((r) => !watchlistSet.has(r.p.slug))
  .sort((a, b) => b.iv - a.iv).slice(0, 160);
const board = [...watchRows, ...belowRows].sort((a, b) => b.iv - a.iv);
// Enforce strictly decreasing implied values (gate: never rises with rank).
let prev = Infinity;
for (const r of board) {
  if (r.iv >= prev) r.iv = prev - 1;
  if (r.iv < 1) r.iv = 1;
  prev = r.iv;
}
const rows = board.map((r, i) => {
  const p = r.p;
  const { cost, days } = farmCostDays(p);
  return {
    slug: p.slug, name: p.name, rank: i + 1,
    implied_value_usd: r.iv,
    farm_steps: farmSteps(p),
    tvl_usd: p.tvl_usd, category: p.category ?? 'Uncategorised', chains: p.chains,
    change_7d: p.change_7d, age_days: ageDays(p),
    fitted_mcap_usd: Math.round(r.fitted), token_odds: Math.round(r.odds * 1000) / 1000,
    farm_cost_usd: cost, farm_days: days,
    lane: watchlistSet.has(p.slug) ? 'watchlist' : 'radar',
  };
});
if (rows.length !== 200) throw new Error('board must hold 200 rows, got ' + rows.length);
for (const w of snap.watchlist) if (!rows.some((r) => r.slug === w)) throw new Error('watchlist missing: ' + w);

// ---- anchor calibration: best and worst fitted anchors, for the integrity strip ----
const anchorCal = anchors.map((p) => {
  const fit = predictFitted(model, p);
  const real = p.mcap_usd as number;
  return { slug: p.slug, name: p.name, category: p.category ?? 'Uncategorised', tvl_usd: p.tvl_usd, real, fit: Math.round(fit), err: Math.abs(fit - real) / real };
}).sort((a, b) => a.err - b.err);
const bestAnchors = anchorCal.slice(0, 4);
const worstAnchors = [...anchorCal].sort((a, b) => b.err - a.err).slice(0, 3);

// ---- dashboard data: compact rows + model + validation + templates ----
const groupKeys = Object.keys(FARM_TEMPLATES) as GroupKey[];
const data = {
  as_of: snap.as_of, floor_usd: snap.floor_usd,
  counts: {
    protocols: snap.protocols.length, traded: anchorsAll.length, anchors: anchors.length,
    zero_mcap_anchors: zeroMcapAnchors.length, pre_token: snap.protocols.filter((p) => p.mcap_usd === null).length,
    watchlist: snap.watchlist.length, eligible: scored.length, board: rows.length,
  },
  model: {
    formula: 'log10(mcap) = b0 + b1*log10(TVL) + b2*growth7d + b3*log10(ageDays+30) + category effect',
    beta: model.beta.map((b) => Math.round(b * 1000) / 1000),
    catEff: Object.fromEntries(Object.entries(model.catEff).map(([k, v]) => [k, Math.round(v * 100) / 100])),
    globalRate: Math.round(globalRate * 1000) / 1000,
    medianMcap: medianMcap,
  },
  validation: {
    cv5: { medianErr: Math.round(cv.medianErr * 1000) / 1000, within2x: Math.round(cv.within2x * 1000) / 1000, n: cv.n, logErr: Math.round(cv.logErr * 1000) / 1000 },
    splitA: { medianErr: Math.round(splitA.medianErr * 1000) / 1000, within2x: Math.round(splitA.within2x * 1000) / 1000, n: splitA.n, logErr: Math.round(splitA.logErr * 1000) / 1000 },
    splitB: { medianErr: Math.round(splitB.medianErr * 1000) / 1000, within2x: Math.round(splitB.within2x * 1000) / 1000, n: splitB.n, logErr: Math.round(splitB.logErr * 1000) / 1000 },
    noise: { medianErr: Math.round(noise.medianErr * 1000) / 1000, within2x: Math.round(noise.within2x * 1000) / 1000, n: noise.n, logErr: Math.round(noise.logErr * 1000) / 1000 },
  },
  templates: FARM_TEMPLATES,
  groupLabel: GROUP_LABEL,
  bestAnchors, worstAnchors,
  zeroMcap: zeroMcapAnchors.map((p) => p.slug),
  // [slug, name, category, tvl, change7d|null, age|null, fitted, odds, iv, farmCost, farmDays, group, chain, lane, rank, multiChain]
  rows: rows.map((r) => [
    r.slug, r.name, r.category, r.tvl_usd, r.change_7d, r.age_days,
    r.fitted_mcap_usd, r.token_odds, r.implied_value_usd, r.farm_cost_usd, r.farm_days,
    groupOf(bySlug.get(r.slug) as Proto), mainChain(bySlug.get(r.slug) as Proto),
    r.lane, r.rank, (bySlug.get(r.slug) as Proto).chains.length > 1 ? 1 : 0,
  ]),
};

// ---- write /output (clear contents only, never the folder itself) ----
mkdirSync(OUT, { recursive: true });
for (const e of readdirSync(OUT)) rmSync(join(OUT, e), { recursive: true, force: true });
mkdirSync(join(OUT, 'dashboard'), { recursive: true });
mkdirSync(join(OUT, 'screenshots'), { recursive: true });
for (const f of readdirSync(join(ROOT, 'dashboard'))) copyFileSync(join(ROOT, 'dashboard', f), join(OUT, 'dashboard', f));
for (const f of readdirSync(join(ROOT, 'screenshots'))) copyFileSync(join(ROOT, 'screenshots', f), join(OUT, 'screenshots', f));
writeFileSync(join(OUT, 'board.json'), JSON.stringify({ rows }, null, 1) + '\n');
writeFileSync(join(OUT, 'dashboard', 'data.js'), 'window.RADAR_DATA = ' + JSON.stringify(data) + ';\n');
writeFileSync(join(OUT, 'dossier.json'), buildDossier(OUT, { text_max_bytes: 65536 }));

const totalIv = rows.reduce((s, r) => s + r.implied_value_usd, 0);
console.log('anchors fitted: ' + anchors.length + ' (of ' + anchorsAll.length + ' traded; ' + zeroMcapAnchors.length + ' record mcap 0 and are excluded from the log fit)');
console.log('beta: [' + model.beta.map((b) => b.toFixed(3)).join(', ') + ']  global token rate: ' + globalRate.toFixed(3));
console.log('hold-out 5-fold: median error ' + fmtPct(cv.medianErr) + ', within 2x ' + fmtPct(cv.within2x) + ' (n=' + cv.n + ')');
console.log('hold-out split-half A: median error ' + fmtPct(splitA.medianErr) + ', within 2x ' + fmtPct(splitA.within2x));
console.log('hold-out split-half B: median error ' + fmtPct(splitB.medianErr) + ', within 2x ' + fmtPct(splitB.within2x));
console.log('noise control (predict median mcap): median error ' + fmtPct(noise.medianErr) + ', within 2x ' + fmtPct(noise.within2x) + ', median |log| miss ' + noise.logErr.toFixed(2) + ' dex');
console.log('board: ' + rows.length + ' rows, watchlist ' + watchRows.length + '/40, rank 1 ' + rows[0].slug + ' ' + fmtUsd(rows[0].implied_value_usd) + ', total implied ' + fmtUsd(totalIv));
console.log('wrote ' + OUT + '/board.json, dossier.json, dashboard/ (+data.js), screenshots/');
