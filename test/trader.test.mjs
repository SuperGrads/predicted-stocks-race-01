import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Journal } from '../bot/journal.mjs';
import { Trader } from '../bot/trader.mjs';
import { Venue } from '../bot/venue.mjs';
import { FakeExchange, SimClock } from './fake-exchange.mjs';

const COMMIT = 'ab12cd34';

/** A journal store that lives in memory and, like a file, only keeps what was written. */
const memoryStore = () => {
  let text = null;
  return { read: () => JSON.parse(text), write: (value) => { text = JSON.stringify(value); } };
};

function setUp(options = {}, store = memoryStore()) {
  const clock = new SimClock('2026-12-22T16:00:00Z'); // 11:00 in New York
  const exchange = new FakeExchange({ clock, priceOf: () => 50, symbols: ['AAA', 'BBB'], ...options });
  const venue = new Venue({ key: 'test', clock, fetch: exchange.fetch });
  const log = [];
  const trader = new Trader({ venue, clock, commit8: COMMIT, journal: new Journal(store, '2026-12-22'), log: (event, data) => log.push({ event, ...data }) });
  return { clock, exchange, venue, trader, log, until: clock.now() + 15 * 60_000 };
}

const held = (exchange) => Object.fromEntries([...exchange.held].map(([symbol, { qty }]) => [symbol, qty]));
const numbers = (exchange) => exchange.stockOrders().map((order) => Number(order.client_order_id.split('.')[2]));

test('partial fills are topped up until the target is held', async () => {
  const { exchange, trader, until } = setUp({ shown: () => 30 });
  const short = await trader.moveTo(new Map([['AAA', 100], ['BBB', -70]]), until);
  assert.deepEqual(short, []);
  assert.deepEqual(held(exchange), { AAA: 100, BBB: -70 });
  assert.deepEqual(Object.fromEntries(exchange.peak), { AAA: 100, BBB: 70 });
  assert.deepEqual(exchange.invalid, []);
});

test('an order over the volume cap is cut to the size the venue allows', async () => {
  const { exchange, trader, until } = setUp({ maxQty: () => 40 });
  assert.deepEqual(await trader.moveTo(new Map([['AAA', -100]]), until), []);
  assert.deepEqual(exchange.stockOrders().map((order) => order.qty), ['40', '40', '20']);
});

test('a name the venue keeps refusing is given up, the others are not', async () => {
  const { exchange, trader, until, log } = setUp();
  exchange.refusal = ({ symbol }) => (symbol === 'AAA' ? 'hard_to_borrow' : null);
  const short = await trader.moveTo(new Map([['AAA', -10], ['BBB', -10]]), until);
  assert.deepEqual(short.map((x) => x.symbol), ['AAA']);
  assert.deepEqual(held(exchange), { BBB: -10 });
  assert.equal(log.filter((entry) => entry.event === 'refused').length, 12);
});

test('a lost answer never trades twice', async () => {
  const { exchange, trader, until } = setUp();
  let posts = 0;
  exchange.fault = (method) => (method === 'POST' && ++posts <= 3 ? 'lost answer' : null);
  await trader.moveTo(new Map([['AAA', 100]]), until);
  assert.equal(posts, 4, 'the same order was sent again until an answer came');
  assert.equal(exchange.stockOrders().length, 1);
  assert.deepEqual(held(exchange), { AAA: 100 });
});

test('every order is tagged with a number that never repeats, even when the journal is lost', async () => {
  const store = memoryStore();
  const first = setUp({}, store);
  await first.trader.moveTo(new Map([['AAA', 10], ['BBB', 10]]), first.until);

  for (const nextStore of [store, memoryStore()]) {
    const { exchange } = first;
    const venue = new Venue({ key: 'test', clock: first.clock, fetch: exchange.fetch });
    const trader = new Trader({ venue, clock: first.clock, commit8: COMMIT, journal: new Journal(nextStore, '2026-12-22'), log: () => {} });
    await trader.resumeNumbering();
    await trader.moveTo(new Map([['AAA', exchange.held.get('AAA').qty + 5]]), first.until);
  }
  assert.deepEqual(first.exchange.invalid, [], 'no number was tried a second time');
  assert.deepEqual(numbers(first.exchange), [1, 2, 3, 4]);
  assert.ok(first.exchange.stockOrders().every((order) => /^mf1\.ab12cd34\.\d+$/.test(order.client_order_id)));
});

test('an order still working from before a restart is waited for, not repeated', async () => {
  const { exchange, trader, venue, until } = setUp();
  await venue.submit({ client_order_id: `mf1.${COMMIT}.1`, symbol: 'AAA', side: 'buy', type: 'market', qty: '100' });
  await trader.resumeNumbering();
  await trader.moveTo(new Map([['AAA', 100]]), until);
  assert.deepEqual(held(exchange), { AAA: 100 });
  assert.equal(exchange.stockOrders().length, 1);
});

test('stops sit behind every position once, and flatten removes them and the positions', async () => {
  const { exchange, trader, until } = setUp({ shown: () => 60 });
  await trader.moveTo(new Map([['AAA', 100], ['BBB', -100]]), until);
  await trader.protect({ AAA: 0.04, BBB: 0.04 }, 2.5);
  await trader.protect({ AAA: 0.04, BBB: 0.04 }, 2.5);
  const stops = exchange.stockOrders().filter((order) => order.type === 'stop');
  assert.deepEqual(stops.map(({ symbol, side, qty, stop_price: price }) => [symbol, side, qty, price]), [
    ['AAA', 'sell', '100', '45.00'],
    ['BBB', 'buy', '100', '55.00'],
  ]);

  assert.deepEqual(await trader.flatten(until), []);
  assert.deepEqual(held(exchange), {});
  assert.ok(stops.every((order) => order.status === 'cancelled'));
  assert.equal(exchange.orders.find((order) => order.id === 'bind').status, 'accepted', 'the crypto bind order is left alone');
});

test('a busy venue is waited for and the order rate stays under its limit', async () => {
  const { clock, exchange, venue } = setUp();
  let calls = 0;
  exchange.fault = () => (++calls % 7 === 0 ? 'busy' : null);
  const times = [];
  for (let n = 1; n <= 120; n++) {
    await venue.submit({ client_order_id: `mf1.${COMMIT}.${n}`, symbol: 'AAA', side: n % 2 ? 'buy' : 'sell', type: 'market', qty: '1' });
    times.push(clock.now());
  }
  const most = Math.max(...times.map((start) => times.filter((time) => time >= start && time < start + 60_000).length));
  assert.ok(most <= 51, `${most} orders in one minute`);
  assert.equal(exchange.stockOrders().length, 120);
});

test('after the bell what is left is offered as limits that also fill in extended hours', async () => {
  const { exchange, trader, venue } = setUp();
  await trader.closeAfterHours([{ symbol: 'AAA', qty: 10, mark: 50 }, { symbol: 'BBB', qty: -4, mark: 20 }]);
  const sent = (await venue.orders('open')).toReversed();
  assert.deepEqual(sent.map((o) => [o.symbol, o.side, o.type, o.limit_price, o.extended_hours]), [
    ['AAA', 'sell', 'limit', '49.50', true],
    ['BBB', 'buy', 'limit', '20.20', true],
  ]);
  assert.deepEqual(exchange.invalid, []);
});
