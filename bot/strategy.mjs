// The trading idea as pure functions: no clock, no network, no account. The live bot and the back-test both
// call this file, so what was tested is what trades.
//
// Idea: the first hour often overshoots. At 10:30 New York time the bot takes the other side of the market's
// move since yesterday's close, using the volatile names that ran furthest along with it, and is flat again
// before the closing bell.

/** Choices that do not depend on how much risk is taken. */
export const RULES = {
  volDays: 20, // completed days behind each volatility estimate
  poolSize: 60, // only the most volatile names: in quiet ones the move is smaller than the cost
  names: 10, // positions held at once
  maxPerTheme: 3, // positions that may share a theme
  maxStretch: 3, // a move past three daily deviations is news, and news is not faded
};

/** How much risk is taken. Fractions are of account equity. */
export const PROFILES = {
  steady: { gross: 0.9, maxWeight: 0.12, guard: 0.015, stopSigmas: 2.5 },
  bold: { gross: 1.9, maxWeight: 0.24, guard: 0.04, stopSigmas: 2.5 },
};

/** Typical daily move: root mean square log return of the last completed days, or null without enough of them. */
export function dailyVol(closes, days = RULES.volDays) {
  const recent = closes.slice(-(days + 1));
  if (recent.length <= days) return null;
  let sum = 0;
  for (let i = 1; i < recent.length; i++) sum += Math.log(recent[i] / recent[i - 1]) ** 2;
  return Math.sqrt(sum / days);
}

/** Move since the previous close, counted in the name's own typical daily moves. */
export const stretch = ({ price, prevClose, vol }) => (price / prevClose - 1) / vol;

/** Which side to take: -1 sells short after a rise, +1 buys after a fall. */
export function fadeSide(indexes) {
  const move = indexes.reduce((sum, index) => sum + stretch(index), 0) / indexes.length;
  return { side: move > 0 ? -1 : 1, move };
}

/** The names that ran furthest against `side`, most stretched first, with at most a few from any theme. */
export function choose(names, side, rules = RULES) {
  const pool = [...names].sort((a, b) => b.vol - a.vol || (a.symbol < b.symbol ? -1 : 1)).slice(0, rules.poolSize);
  const ranked = pool
    .map((name) => ({ ...name, stretch: stretch(name) }))
    .filter((name) => side * name.stretch < 0 && Math.abs(name.stretch) <= rules.maxStretch)
    .sort((a, b) => side * (a.stretch - b.stretch));
  const perTheme = new Map();
  const picks = [];
  for (const name of ranked) {
    const used = perTheme.get(name.theme) ?? 0;
    if (used >= rules.maxPerTheme) continue;
    perTheme.set(name.theme, used + 1);
    picks.push(name);
    if (picks.length === rules.names) break;
  }
  return picks;
}

/** Weights that give every pick the same expected daily swing, each held under the cap. */
export function weigh(picks, { gross, maxWeight }) {
  const weights = new Map(picks.map((pick) => [pick.symbol, 0]));
  let open = picks;
  let left = gross;
  while (open.length > 0 && left > 1e-9) {
    const total = open.reduce((sum, pick) => sum + 1 / pick.vol, 0);
    const handOut = left;
    const stillOpen = [];
    left = 0;
    for (const pick of open) {
      const weight = weights.get(pick.symbol) + handOut / pick.vol / total;
      weights.set(pick.symbol, Math.min(weight, maxWeight));
      if (weight >= maxWeight) left += weight - maxWeight;
      else stillOpen.push(pick);
    }
    open = stillOpen;
  }
  return weights;
}

/** Signed whole-share targets for the picks. */
export function targetShares(picks, side, equity, profile) {
  const weights = weigh(picks, profile);
  return new Map(
    picks
      .map((pick) => [pick.symbol, side * Math.floor((equity * weights.get(pick.symbol)) / pick.price)])
      .filter(([, shares]) => shares !== 0),
  );
}
