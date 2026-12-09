// The token radar's model, version radar-2: one snapshot of the protocol universe in, one ranked
// board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and adds every
// rankable pre-token protocol below the watchlist floor: the early rows the radar exists to find. A
// protocol is pre-token when its index entry records no token (no market cap, no CoinGecko id, no
// symbol); the snapshot's live-token protocols are kept apart and shown as the market's own values,
// never mixed into the ranked board.
//
// Implied value follows only from the snapshot's own figures, through five factors:
//
//   category multiple = the median market-cap / TVL of the category's traded protocols,
//                       after dropping ratios above 10 (a single listing's outlier, not a
//                       market), shrunk toward the whole market's median where the category
//                       has few traded tokens, clamped to [0.05, 3.0]; a category with no
//                       traded protocol takes the market median.
//   growth factor     = 1 + 0.5 * sign(g) * log1p(|g|) / log1p(120), g = change_7d in percent
//                       (null change counts as 0). The log scale keeps a +4448% week above a
//                       +120% week instead of clamping them together, and treats a -70% week as
//                       worse than a -17% week.
//   age factor        = 0.5 + 0.5 * sqrt(min(age_days, 1460) / 1460), age_days from listed_at.
//                       A missing listed_at takes the median age of its category's listed
//                       protocols, or the market median age when the category has none: the
//                       model never silently assumes an age.
//   width factor      = min(1.25, 1 + 0.08 * ln(chains.length)), a small bonus for protocols
//                       running on more chains.
//   scale factor      = clamp((tvl_usd / board median TVL) ^ -0.3, 0.2, 3). The traded
//                       market pays a lower multiple for larger protocols (measured
//                       corr(log ratio, log TVL) = -0.417 across the 128
//                       traded protocols), so a protocol far above the board's median TVL
//                       is gently marked down and one far below it is marked up: the exponent is
//                       a conservative half of the measured slope and the clamp keeps the factor inside [0.2, 3].
//   implied           = max(1, round(tvl_usd * category multiple * growth * age * width * scale))
//
// No protocol name is ever special-cased: the same function scores every row.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them. */
export interface ModelConstants {
  shrink_weight: number;
  winsorize_max_ratio: number;
  multiple_min: number;
  multiple_max: number;
  growth_weight: number;
  growth_ref_pct: number;
  age_floor: number;
  age_range: number;
  age_cap_days: number;
  width_weight: number;
  width_max: number;
  scale_beta: number;
  scale_min: number;
  scale_max: number;
}

export const MODEL: ModelConstants = {
  shrink_weight: 8,
  winsorize_max_ratio: 10,
  multiple_min: 0.05,
  multiple_max: 3.0,
  growth_weight: 0.5,
  growth_ref_pct: 120,
  age_floor: 0.5,
  age_range: 0.5,
  age_cap_days: 1460,
  width_weight: 0.08,
  width_max: 1.25,
  scale_beta: -0.3,
  scale_min: 0.2,
  scale_max: 3,
};

/** The model's version label: the dashboard names it and the rules quote it. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    growth_pct: number;
    growth_factor: number;
    age_factor: number;
    width_factor: number;
    scale_factor: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  category_multiple: number;
  growth_factor: number;
  age_factor: number;
  width_factor: number;
  scale_factor: number;
  watchlist: boolean;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  multiples: Record<string, number>;
  global_multiple: number;
  median_ages: Record<string, number>;
  global_median_age: number;
  median_tvl: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Clamp `v` into [lo, hi]. */
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** The median of a non-empty sorted list of numbers. */
function medianOf(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) throw new Error('median of no values');
  return n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/**
 * What the model learned from the snapshot before scoring any row: per-category market multiples
 * and per-category median ages, each with its market-wide fallback.
 */
export interface ModelContext {
  multiples: Record<string, number>;
  globalMultiple: number;
  medianAgeByCategory: Record<string, number>;
  globalMedianAge: number;
}

/** The market multiples and median ages, derived only from the snapshot's own figures. */
export function buildContext(snapshot: Snapshot, model: ModelConstants = MODEL): ModelContext {
  const ratiosByCategory = new Map<string, number[]>();
  const allRatios: number[] = [];
  const agesByCategory = new Map<string, number[]>();
  const allAges: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd !== null && p.tvl_usd > 0) {
      const r = p.mcap_usd / p.tvl_usd;
      // Winsorize: a ratio above the cap is one listing's outlier (a thin market, a
      // mis-tagged token), not the category's market. Drop it before the median, or a
      // single-protocol category takes the outlier as its whole multiple.
      if (Number.isFinite(r) && r > 0 && r <= model.winsorize_max_ratio) {
        allRatios.push(r);
        const key = p.category ?? 'Uncategorized';
        const list = ratiosByCategory.get(key) ?? [];
        list.push(r);
        ratiosByCategory.set(key, list);
      }
    }
    const age = ageDays(snapshot.as_of, p.listed_at);
    if (age !== null) {
      allAges.push(age);
      const key = p.category ?? 'Uncategorized';
      const list = agesByCategory.get(key) ?? [];
      list.push(age);
      agesByCategory.set(key, list);
    }
  }
  allRatios.sort((a, b) => a - b);
  allAges.sort((a, b) => a - b);
  const globalMultiple = medianOf(allRatios);
  const globalMedianAge = medianOf(allAges);
  const multiples: Record<string, number> = {};
  for (const [cat, list] of ratiosByCategory) {
    list.sort((a, b) => a - b);
    const med = medianOf(list);
    const shrunk = (list.length * med + model.shrink_weight * globalMultiple) / (list.length + model.shrink_weight);
    multiples[cat] = Math.round(clamp(shrunk, model.multiple_min, model.multiple_max) * 10000) / 10000;
  }
  const medianAgeByCategory: Record<string, number> = {};
  for (const [cat, list] of agesByCategory) {
    list.sort((a, b) => a - b);
    medianAgeByCategory[cat] = medianOf(list);
  }
  return { multiples, globalMultiple, medianAgeByCategory, globalMedianAge };
}

/** The category multiple one protocol gets: its category's shrunk median, or the market median. */
export function categoryMultiple(p: SnapshotProtocol, ctx: ModelContext): number {
  const key = p.category ?? 'Uncategorized';
  return ctx.multiples[key] ?? ctx.globalMultiple;
}

/** The age the model uses for a protocol: its own, or its category's median age, or the market median. */
export function ageForModel(p: SnapshotProtocol, asOf: string, ctx: ModelContext): { age: number; known: boolean } {
  const own = ageDays(asOf, p.listed_at);
  if (own !== null) return { age: own, known: true };
  const key = p.category ?? 'Uncategorized';
  return { age: ctx.medianAgeByCategory[key] ?? ctx.globalMedianAge, known: false };
}

/** The scale factor for one TVL against the board's median TVL: larger protocols are marked down, smaller ones marked up, gently. */
export function scaleFactor(tvlUsd: number, medianTvl: number, model: ModelConstants = MODEL): number {
  return clamp(Math.pow(tvlUsd / medianTvl, model.scale_beta), model.scale_min, model.scale_max);
}

/** The five factors and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  ctx: ModelContext,
  medianTvl: number,
  model: ModelConstants = MODEL,
): { implied: number; catMultiple: number; growthPct: number; growthFactor: number; ageFactor: number; widthFactor: number; scaleFactor: number; age: number | null } {
  const catMultiple = categoryMultiple(protocol, ctx);
  const growthPct = finite(protocol.change_7d, 0);
  const g = Math.abs(growthPct);
  const growthFactor = 1 + model.growth_weight * Math.sign(growthPct) * (Math.log1p(g) / Math.log1p(model.growth_ref_pct));
  const { age, known } = ageForModel(protocol, asOf, ctx);
  const ageFactor = model.age_floor + model.age_range * Math.sqrt(Math.min(Math.max(age, 0), model.age_cap_days) / model.age_cap_days);
  const nChains = Math.max(1, protocol.chains.length);
  const widthFactor = Math.min(model.width_max, 1 + model.width_weight * Math.log(nChains));
  const scale = scaleFactor(protocol.tvl_usd, medianTvl, model);
  const implied = Math.max(1, Math.round(protocol.tvl_usd * catMultiple * growthFactor * ageFactor * widthFactor * scale));
  return { implied, catMultiple, growthPct, growthFactor, ageFactor, widthFactor, scaleFactor: scale, age: known ? age : null };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const ctx = buildContext(snapshot, model);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries (it cannot, but
  // the board's coverage is the gate's row and is never gambled on a missing record).
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every rankable pre-token protocol below the watchlist floor. Never a replacement
  // for a watchlist row: a chosen protocol stays chosen.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  for (const p of early) chosen.set(p.slug, p);

  // The board's median TVL is the scale factor's reference: it depends only on which
  // protocols the board ranks, never on their implied values, so it is fixed before scoring.
  const tvls = [...chosen.values()].map((p) => p.tvl_usd).sort((a, b) => a - b);
  const medianTvl = medianOf(tvls);

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, ctx, medianTvl, model);
    return { p, v };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    age_days: s.v.age,
    implied_value_usd: s.v.implied,
    model: {
      category_multiple: s.v.catMultiple,
      growth_pct: s.v.growthPct,
      growth_factor: round4(s.v.growthFactor),
      age_factor: round4(s.v.ageFactor),
      width_factor: round4(s.v.widthFactor),
      scale_factor: round4(s.v.scaleFactor),
      age_days: s.v.age,
    },
    farm_steps: farmSteps(s.p, s.v.age).map(stepText),
  }));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The gas a single transaction costs on a chain: mainnet is dear, rollups and fast chains are cheap. */
function gasFor(chain: string): { tx: string; weekly: string } {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { tx: '$15–40 of gas', weekly: 'about $10 of gas a week' };
  if (c === 'solana') return { tx: 'under $0.10 of gas', weekly: 'under $1 of gas a week' };
  return { tx: '$1–5 of gas', weekly: 'about $2 of gas a week' };
}

/** The wallet a farmer opens on a chain: the common one for EVM chains and Solana, none named elsewhere. */
function walletFor(chain: string): string {
  const c = chain.toLowerCase();
  if (c === 'solana') return 'Phantom';
  if (['ethereum', 'arbitrum', 'base', 'binance', 'optimism', 'polygon', 'avalanche', 'fantom', 'gnosis', 'linea', 'scroll', 'blast', 'mode', 'zksync', 'mantle', 'celo', 'moonbeam', 'aurora', 'cronos', 'kava', 'boba', 'metis'].includes(c)) return 'MetaMask';
  return '';
}

/** The chain's display name: BNB Chain for Binance, otherwise the slug with a capital first letter. */
function chainDisplay(chain: string): string {
  if (chain.toLowerCase() === 'binance') return 'BNB Chain';
  return chain.charAt(0).toUpperCase() + chain.slice(1);
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  if (c.includes('basis')) return `Deposit $${capital} of USDC into ${name}'s basis vault on ${chain} and keep the shares.`;
  if (c.includes('cede')) return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
  if (c.includes('payment')) return `Pay $${capital} through ${name} on ${chain} and keep the receipt.`;
  if (c.includes('governance')) return `Lock $${capital} of the chain's asset in ${name}'s governance on ${chain}.`;
  if (c.includes('option')) return `Deposit $${capital} of USDC as collateral and open one small option position on ${name}.`;
  if (c.includes('launchpad')) return `Stake $${capital} through ${name} on ${chain} to qualify for its launches.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The weekly action a farmer repeats, in the category's own words. */
function weeklyActionFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Check the borrow rate and your collateral ratio once a week.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Make one small swap or add a little liquidity once a week.`;
  if (c.includes('bridge')) return `Bridge a small amount once a week so the route stays active.`;
  if (c.includes('staking') || c.includes('restak')) return `Check your staking rewards once a week and restake them if the protocol allows it.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Review your margin and open interest once a week.`;
  if (c.includes('prediction')) return `Place one small market position each week.`;
  if (c.includes('curator') || c.includes('allocator')) return `Review the vault's positions once a week and rebalance only if the vault's own page flags a change.`;
  if (c.includes('stable')) return `Check the stable asset's peg and your balance once a week.`;
  if (c.includes('rwa')) return `Check the yield asset's price and distributions once a week.`;
  if (c.includes('insurance')) return `Check your cover's expiry and terms once a week.`;
  if (c.includes('basis')) return `Check the basis vault's funding rate once a week.`;
  if (c.includes('cede')) return `Check your deposit and the platform's rates once a week.`;
  if (c.includes('payment')) return `Make one small payment through the protocol each week.`;
  if (c.includes('governance')) return `Vote on one proposal each week if one is open.`;
  if (c.includes('option')) return `Review your option positions once a week.`;
  if (c.includes('launchpad')) return `Check for new launches once a week.`;
  return `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`;
}

/** Why the hold lasts: the reason the position must span several snapshots, in the category's words. */
function holdReasonFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `the loan stays open across several snapshots`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `the liquidity stays through several snapshots`;
  if (c.includes('bridge')) return `the bridged funds are counted in several snapshots`;
  if (c.includes('staking') || c.includes('restak')) return `the stake accrues across several snapshots`;
  if (c.includes('perpetual') || c.includes('derivative')) return `the margin account is counted in several snapshots`;
  if (c.includes('prediction')) return `the market position spans several snapshots`;
  if (c.includes('curator') || c.includes('allocator')) return `the vault is counted across several snapshots`;
  if (c.includes('stable')) return `the stable balance is counted in several snapshots`;
  if (c.includes('rwa')) return `the yield asset is held across several snapshots`;
  if (c.includes('insurance')) return `the cover stays active across several snapshots`;
  if (c.includes('basis')) return `the basis position is counted in several snapshots`;
  if (c.includes('cede')) return `the deposit is counted in several snapshots`;
  if (c.includes('payment')) return `the payment history spans several snapshots`;
  if (c.includes('governance')) return `the locked governance stake is counted in several snapshots`;
  if (c.includes('option')) return `the option position is counted in several snapshots`;
  if (c.includes('launchpad')) return `the staked qualification spans several snapshots`;
  return `the activity is counted in more than one snapshot`;
}

/** What the farm log records: the category's own moving parts, so the log is useful for this protocol. */
function logFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'the collateral ratio and every borrow or repayment';
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return 'the pool and every swap or liquidity change';
  if (c.includes('bridge')) return 'the route and every bridge transfer';
  if (c.includes('staking') || c.includes('restak')) return 'the stake and every reward claim';
  if (c.includes('perpetual') || c.includes('derivative')) return 'the margin and every trade';
  if (c.includes('prediction')) return 'the market and every position';
  if (c.includes('curator') || c.includes('allocator')) return 'the vault and every deposit or withdrawal';
  if (c.includes('stable')) return 'the peg and every mint or deposit';
  if (c.includes('rwa')) return 'the yield asset and every distribution';
  if (c.includes('insurance')) return 'the cover and every premium payment';
  if (c.includes('basis')) return 'the funding rate and every vault action';
  if (c.includes('cede')) return 'the deposit and every rate change';
  if (c.includes('payment')) return 'the payment and every receipt';
  if (c.includes('governance')) return 'the locked stake and every vote';
  if (c.includes('option')) return 'the option position and every trade';
  if (c.includes('launchpad')) return 'the staked qualification and every launch';
  return 'every transaction';
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time. The plan is derived from
 * the protocol's own record (category, chains, TVL, age), never from a hand-written list of names.
 * One wallet only: the plan never tells anyone to run several wallets.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const gas = gasFor(chain);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  const weekly = weeklyActionFor(p);
  const reason = holdReasonFor(p);
  const log = logFor(p);
  const wallet = chain === 'its main chain' ? '' : walletFor(chain);
  const chainName = chain === 'its main chain' ? '' : chainDisplay(chain);
  const walletText = wallet
    ? `Use one fresh ${wallet} wallet on ${chainName} that holds only the funds you plan to farm, and keep its seed phrase offline.`
    : chainName
      ? `Use one fresh wallet on ${chainName} that holds only the funds you plan to farm, and keep its seed phrase offline.`
      : `Use one fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`;
  return [
    {
      text: walletText,
      cost: `${gas.tx} for the first transaction`,
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about ${gas.tx}`,
      time: '15 minutes to set up',
    },
    {
      text: weekly,
      cost: gas.weekly,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so ${reason}.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open ${p.name}'s own points or rewards page and claim only from the link it publishes; never pay anyone to claim for you.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and ${log} in a farm log for ${p.name} so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow, watchlist: Set<string>): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    category_multiple: row.model.category_multiple,
    growth_factor: row.model.growth_factor,
    age_factor: row.model.age_factor,
    width_factor: row.model.width_factor,
    scale_factor: row.model.scale_factor,
    watchlist: watchlist.has(row.slug),
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const ctx = buildContext(snapshot, model);
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  // The same median TVL buildBoard scored against, recomputed from the board rows so the
  // dashboard's recompute uses the identical reference.
  const tvls = board.map((r) => r.tvl_usd).sort((a, b) => a - b);
  const medianTvl = medianOf(tvls);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    multiples: ctx.multiples,
    global_multiple: ctx.globalMultiple,
    median_ages: ctx.medianAgeByCategory,
    global_median_age: ctx.globalMedianAge,
    median_tvl: medianTvl,
    rows: board.map((r) => radarRow(r, new Set(snapshot.watchlist))),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
