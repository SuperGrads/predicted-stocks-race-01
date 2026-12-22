import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { newYork } from '../bot/clock.mjs';
import { dailyHistory, liveQuotes, readCnbc, secondOpinion } from '../bot/market.mjs';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const now = Date.parse('2026-12-22T15:30:10Z');
const fresh = { now, maxAgeMs: 180_000 };
const names = ['AAA', 'BBB', 'CCC'];

const cnbcRecord = (symbol, last, time) => ({
  symbol, last, last_time: time, previous_day_closing: '1,000.00', realTime: 'true', curmktstatus: 'REG_MKT',
});
const sparkResult = (symbol, price, time) => ({
  symbol,
  response: [{ meta: { previousClose: 1000 }, timestamp: [time / 1000 - 60, time / 1000], indicators: { quote: [{ close: [price, null] }] } }],
});

/** Answers CNBC and Yahoo requests with the given bodies; a missing body is a server error. */
function serve({ cnbc, yahoo }) {
  globalThis.fetch = async (url) => {
    const body = String(url).includes('cnbc.com') ? cnbc : yahoo;
    return body ? Response.json(body) : new Response('', { status: 500 });
  };
}

test('a CNBC record is read in and outside the regular session', () => {
  const regular = readCnbc(cnbcRecord('AAA', '1,012.50', '2026-12-22T10:30:01.000-0500'));
  assert.deepEqual(regular, { price: 1012.5, prevClose: 1000, time: Date.parse('2026-12-22T15:30:01Z') });

  const early = { ...cnbcRecord('AAA', '1,000.00', '2026-12-21'), curmktstatus: 'PRE_MKT' };
  early.ExtendedMktQuote = { last: '990.00', last_time: '2026-12-22T08:00:00.000-0500' };
  assert.deepEqual(readCnbc(early), { price: 990, prevClose: 1000, time: Date.parse('2026-12-22T13:00:00Z') });
});

test('a CNBC record without a usable price is dropped', () => {
  const good = cnbcRecord('AAA', '10.00', '2026-12-22T10:30:01.000-0500');
  assert.ok(readCnbc(good));
  for (const change of [{ last: '0.00' }, { last: 'UNCH' }, { last_time: '' }, { realTime: 'false' }, { previous_day_closing: undefined }]) {
    assert.equal(readCnbc({ ...good, ...change }), null, JSON.stringify(change));
  }
});

test('live quotes come from CNBC while its prices are fresh', async () => {
  serve({ cnbc: { FormattedQuoteResult: { FormattedQuote: names.map((symbol) => cnbcRecord(symbol, '1,010', '2026-12-22T10:30:05.000-0500')) } } });
  const { source, quotes } = await liveQuotes(names, fresh);
  assert.equal(source, 'cnbc');
  assert.equal(quotes.get('BBB').price, 1010);
});

test('stale CNBC prices hand over to Yahoo, and two stale sources stop the plan', async () => {
  const cnbc = { FormattedQuoteResult: { FormattedQuote: names.map((symbol) => cnbcRecord(symbol, '1,010', '2026-12-22T10:20:00.000-0500')) } };
  const yahoo = (time) => ({ spark: { result: names.map((symbol) => sparkResult(symbol, 1020, time)) } });
  serve({ cnbc, yahoo: yahoo(now) });
  const { source, quotes } = await liveQuotes(names, fresh);
  assert.equal(source, 'yahoo');
  assert.deepEqual(quotes.get('AAA'), { price: 1020, prevClose: 1000, time: now - 60_000 });

  serve({ cnbc, yahoo: yahoo(now - 3600_000) });
  await assert.rejects(liveQuotes(names, fresh), /cnbc: fresh prices for only 0 of 3 names; yahoo: fresh prices for only 0 of 3/);
});

test('a second opinion that is old or missing says nothing', async () => {
  serve({ yahoo: { spark: { result: [sparkResult('AAA', 1020, now), sparkResult('BBB', 900, now - 3600_000)] } } });
  assert.deepEqual([...(await secondOpinion(names, fresh)).keys()], ['AAA']);
  serve({});
  assert.equal((await secondOpinion(names, fresh)).size, 0);
});

test('history holds completed days only', async () => {
  const day = (text) => Date.parse(`${text}T14:30:00Z`) / 1000;
  const timestamp = [day('2026-12-17'), day('2026-12-18'), day('2026-12-21'), day('2026-12-22')];
  serve({ yahoo: { chart: { result: [{ timestamp, indicators: { quote: [{ close: [10, null, 12, 99] }] } }] } } });
  const history = await dailyHistory(['AAA'], '2026-12-22', (ms) => newYork(ms).day);
  assert.deepEqual(history.get('AAA'), [10, 12]);
});
