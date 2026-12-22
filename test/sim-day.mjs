// One simulated trading day for the tests: a made-up market, the stand-in venue, and a bot that can be restarted.

import assert from 'node:assert/strict';
import { newYork } from '../bot/clock.mjs';
import { runDay } from '../bot/day.mjs';
import { Journal } from '../bot/journal.mjs';
import { Trader } from '../bot/trader.mjs';
import { INDEXES, STOCKS } from '../bot/universe.mjs';
import { Venue } from '../bot/venue.mjs';
import { FakeExchange, SimClock } from './fake-exchange.mjs';

const ALL = [...INDEXES, ...STOCKS];
const TAG = /^mf1\.ab12cd34\.(\d+)$/;
const MIDNIGHT = Date.parse('2026-12-22T05:00:00Z'); // in New York

export const minuteAt = (ms) => (ms - MIDNIGHT) / 60_000;

/** Each name gets its own fixed swing, price and morning move, all derived from its place in the list. */
const MADE_UP = new Map(
  ALL.map((symbol, i) => {
    const vol = INDEXES.includes(symbol) ? 0.01 : 0.02 + (i % 25) / 500;
    return [symbol, { vol, prevClose: 20 + ((i * 37) % 400), run: (0.3 + (i % 10) / 10) * vol }];
  }),
);
export const prevClose = (symbol) => MADE_UP.get(symbol).prevClose;
export const swing = (symbol) => MADE_UP.get(symbol).vol;

/**
 * Names run with `morning` until 10:30 and then follow `later(symbol, minute)`; `closes` is the bell. Other
 * options go to the stand-in venue.
 */
export function setUp({ morning = 1, later = () => 0, closes = 960, start = '2026-12-22T14:00:00Z', ...options } = {}) {
  const clock = new SimClock(start);
  const priceOf = (symbol, ms) => {
    const minute = minuteAt(ms);
    const progress = Math.min(1, Math.max(0, (minute - 570) / 60));
    const { prevClose: base, run } = MADE_UP.get(symbol);
    return base * (1 + morning * progress * run) * (1 + later(symbol, minute));
  };
  const exchange = new FakeExchange({ clock, priceOf, symbols: ALL, closes, ...options });
  const quote = (symbol) => ({ price: priceOf(symbol, clock.now()), prevClose: prevClose(symbol), time: clock.now() });
  const history = (symbol) => {
    const { prevClose: last, vol } = MADE_UP.get(symbol);
    return Array.from({ length: 31 }, (_, i) => (i % 2 ? last / (1 + vol) : last));
  };
  const market = {
    liveQuotes: async (symbols) => ({ source: 'test', quotes: new Map(symbols.map((symbol) => [symbol, quote(symbol)])) }),
    secondOpinion: async () => new Map(),
    dailyHistory: async (symbols) => new Map(symbols.map((symbol) => [symbol, history(symbol)])),
  };
  let saved = null;
  const store = { read: () => JSON.parse(saved), write: (value) => { saved = JSON.stringify(value); } };
  const events = [];
  const log = (event, data) => events.push({ event, minute: minuteAt(clock.now()), ...data });

  /** Starts a new bot on the same account and journal, the way a restart does. */
  async function startBot(profile = 'steady') {
    const venue = new Venue({ key: 'test', clock, fetch: exchange.fetch });
    const journal = new Journal(store, newYork(clock.now()).day);
    const trader = new Trader({ venue, clock, journal, commit8: 'ab12cd34', log });
    await trader.resumeNumbering();
    await runDay({ venue, market, clock, journal, trader, log, profile, closeMinute: closes });
  }
  return { clock, exchange, market, events, startBot, plan: () => events.find((entry) => entry.event === 'plan') };
}

/** What must hold at the end of any day, whatever happened during it. */
export function checkRules({ exchange, plan }, label = 'the day') {
  assert.equal(exchange.held.size, 0, `${label} ends flat`);
  assert.deepEqual(exchange.invalid, [], `${label} sends no malformed or conflicting order`);
  assert.ok(exchange.fills.length >= 10, `${label} has only ${exchange.fills.length} fills`);
  assert.ok(exchange.fills.every((fill) => minuteAt(fill.at) < exchange.closes), `${label} is done before the bell`);
  const open = exchange.orders.filter((order) => ['accepted', 'partially_filled'].includes(order.status));
  assert.deepEqual(open.map((order) => order.id), ['bind'], `${label} leaves only the bind order working`);
  const numbers = exchange.stockOrders().map((order) => Number(TAG.exec(order.client_order_id)?.[1]));
  assert.ok(numbers.every((n, i) => n > (numbers[i - 1] ?? 0)), `${label} tags orders in rising order`);
  for (const [symbol, peak] of exchange.peak) {
    const target = symbol === 'SPY' ? 1 : Math.abs(plan().targets[symbol]);
    assert.ok(peak <= target, `${label} holds more ${symbol} than planned (${peak} of ${target})`);
  }
}
