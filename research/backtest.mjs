// Runs the bot's own strategy code over two years of hourly prices: node research/backtest.mjs [cost in bps a side]
//
// What it leaves out: the guard and the stops are looked at once an hour here and all the time live; every
// order fills in full; and the list of names was chosen in 2026, so it knows which companies became popular.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newYork } from '../bot/clock.mjs';
import { PROFILES, RULES, choose, dailyVol, fadeSide, weigh } from '../bot/strategy.mjs';
import { INDEXES, STOCKS, THEME_OF } from '../bot/universe.mjs';

const COST = Number(process.argv[2] ?? 2) / 10_000; // half the bid-ask spread, paid going in and coming out
const CACHE = join(dirname(fileURLToPath(import.meta.url)), '..', 'state', 'hourly.json');
const BARS = 7; // 9:30 to 16:00: six whole hours and a half one

/** Hourly bars by New York day for one name: { day: [[open, high, low, close], ...] }. */
async function download(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=2y&interval=60m`;
  const headers = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  const { timestamp, indicators } = (await response.json()).chart.result[0];
  const { open, high, low, close } = indicators.quote[0];
  const days = {};
  timestamp.forEach((time, i) => {
    if (close[i] > 0) (days[newYork(time * 1000).day] ??= []).push([open[i], high[i], low[i], close[i]]);
  });
  return days;
}

async function loadPrices() {
  if (existsSync(CACHE)) return JSON.parse(readFileSync(CACHE, 'utf8'));
  const prices = {};
  const queue = [...INDEXES, ...STOCKS];
  const worker = async () => {
    for (let symbol = queue.shift(); symbol; symbol = queue.shift()) {
      prices[symbol] = await download(symbol).catch((err) => console.error(`${symbol} skipped: ${err.message}`) ?? {});
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  mkdirSync(dirname(CACHE), { recursive: true });
  writeFileSync(CACHE, JSON.stringify(prices));
  return prices;
}

/** The day's picks as the bot would have made them at 10:30, or null when too little is known. */
function decide(prices, calendar, today) {
  const past = calendar.slice(today - RULES.volDays - 1, today);
  const known = (symbol) => {
    const bars = prices[symbol][calendar[today]];
    const closes = past.map((day) => prices[symbol][day]?.at(-1)[3]);
    if (bars?.length !== BARS || closes.includes(undefined)) return null;
    return { symbol, theme: THEME_OF.get(symbol), price: bars[0][3], prevClose: closes.at(-1), vol: dailyVol(closes) };
  };
  const indexes = INDEXES.map(known);
  if (indexes.includes(null)) return null;
  const { side } = fadeSide(indexes);
  return { side, picks: choose(STOCKS.map(known).filter(Boolean), side) };
}

/** Return of one day on the account, with the profile's weights, stops and loss guard. */
function trade(prices, day, picks, side, profile) {
  const weights = weigh(picks, profile);
  const gone = new Map(); // names stopped out, with the return they locked in
  let total = 0;
  for (let hour = 1; hour < BARS; hour++) {
    total = 0;
    for (const { symbol, price, vol } of picks) {
      const [open, high, low, close] = prices[symbol][day][hour];
      const stop = price * (1 - side * profile.stopSigmas * vol);
      if (!gone.has(symbol) && (side > 0 ? low <= stop : high >= stop)) {
        const exit = side > 0 ? Math.min(open, stop) : Math.max(open, stop);
        gone.set(symbol, side * (exit / price - 1));
      }
      total += weights.get(symbol) * (gone.get(symbol) ?? side * (close / price - 1));
    }
    if (total <= -profile.guard) break;
  }
  const gross = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
  return total - 2 * gross * COST;
}

function describe(label, returns) {
  const mean = (list) => list.reduce((sum, x) => sum + x, 0) / list.length;
  const deviation = (list) => Math.sqrt(list.reduce((sum, x) => sum + (x - mean(list)) ** 2, 0) / (list.length - 1));
  const tStat = (list) => ((mean(list) / deviation(list)) * Math.sqrt(list.length)).toFixed(1);
  const sorted = [...returns].sort((a, b) => a - b);
  const percent = (x, digits = 2) => `${(100 * x).toFixed(digits)}%`;
  const half = returns.length >> 1;
  return {
    '': label,
    days: returns.length,
    'average day': percent(mean(returns)),
    'typical swing': percent(deviation(returns)),
    't-stat': tStat(returns),
    '1st / 2nd half': `${tStat(returns.slice(0, half))} / ${tStat(returns.slice(half))}`,
    'days up': percent(returns.filter((x) => x > 0).length / returns.length, 0),
    '1 day in 20 below': percent(sorted[Math.floor(returns.length / 20)], 1),
    worst: percent(sorted[0], 1),
    best: percent(sorted.at(-1), 1),
  };
}

const prices = await loadPrices();
const today = newYork(Date.now()).day; // a day that is still running is not a result
const calendar = Object.keys(prices.SPY).filter((day) => day < today && prices.SPY[day].length === BARS).sort();
const rows = Object.fromEntries(Object.keys(PROFILES).flatMap((name) => [[name, []], [`${name}, other side`, []]]));
for (let i = RULES.volDays + 1; i < calendar.length; i++) {
  const plan = decide(prices, calendar, i);
  if (!plan || plan.picks.length === 0) continue;
  for (const [name, profile] of Object.entries(PROFILES)) {
    rows[name].push(trade(prices, calendar[i], plan.picks, plan.side, profile));
    rows[`${name}, other side`].push(trade(prices, calendar[i], plan.picks, -plan.side, profile));
  }
}
console.log(`${calendar[RULES.volDays + 1]} to ${calendar.at(-1)}, cost ${(COST * 10_000).toFixed(1)} bps a side`);
console.table(Object.entries(rows).map(([label, returns]) => describe(label, returns)));
