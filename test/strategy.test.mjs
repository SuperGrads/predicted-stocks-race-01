import assert from 'node:assert/strict';
import { test } from 'node:test';
import { minuteOf, newYork } from '../bot/clock.mjs';
import { PROFILES, RULES, choose, dailyVol, fadeSide, targetShares, weigh } from '../bot/strategy.mjs';
import { INDEXES, STOCKS, THEME_OF } from '../bot/universe.mjs';

const near = (actual, expected, margin = 1e-9) => assert.ok(Math.abs(actual - expected) <= margin, `${actual} is not ${expected}`);

/** A name that has moved `stretch` daily deviations since yesterday's close. */
const name = (symbol, stretch, vol = 0.04, theme = symbol) => ({ symbol, theme, vol, prevClose: 100, price: 100 * (1 + stretch * vol) });

test('daily swing is measured on the last completed days only', () => {
  const calm = Array.from({ length: 30 }, () => 500);
  assert.equal(dailyVol(calm), 0);
  const swinging = Array.from({ length: 21 }, (_, i) => (i % 2 ? 102 : 100));
  near(dailyVol([...calm, ...swinging]), Math.log(1.02));
  assert.equal(dailyVol(swinging.slice(1)), null, 'twenty closes give nineteen moves, which is too few');
});

test('it sells after a rise and buys after a fall', () => {
  assert.equal(fadeSide([name('SPY', 0.5), name('QQQ', 0.4)]).side, -1);
  assert.equal(fadeSide([name('SPY', -0.5), name('QQQ', 0.1)]).side, 1);
});

test('it picks the names that ran furthest with the market', () => {
  const names = [name('A', 1), name('B', 2.5), name('C', -2), name('D', 0.2), name('E', 1.7)];
  assert.deepEqual(choose(names, -1).map((pick) => pick.symbol), ['B', 'E', 'A', 'D']);
  assert.deepEqual(choose(names, 1).map((pick) => pick.symbol), ['C']);
});

test('news-sized moves, quiet names and crowded themes are left out', () => {
  assert.deepEqual(choose([name('NEWS', 3.1), name('OK', 2.9)], -1).map((pick) => pick.symbol), ['OK']);

  const wild = Array.from({ length: RULES.poolSize }, (_, i) => name(`W${i}`, 0.5, 0.05));
  assert.ok(!choose([name('QUIET', 2.9, 0.01), ...wild], -1).some((pick) => pick.symbol === 'QUIET'));

  const chips = Array.from({ length: 6 }, (_, i) => name(`CHIP${i}`, 2, 0.04, 'chips'));
  const others = Array.from({ length: 12 }, (_, i) => name(`X${i}`, 1));
  const picks = choose([...chips, ...others], -1);
  assert.equal(picks.length, RULES.names);
  assert.equal(picks.filter((pick) => pick.theme === 'chips').length, RULES.maxPerTheme);
});

test('weights share the risk equally, respect the cap and add up to the gross', () => {
  const picks = [0.02, 0.03, 0.04, 0.05, 0.06, 0.06, 0.07, 0.07, 0.08, 0.08].map((vol, i) => name(`N${i}`, 1, vol));
  for (const profile of Object.values(PROFILES)) {
    const weights = weigh(picks, profile);
    near([...weights.values()].reduce((sum, weight) => sum + weight, 0), profile.gross, 1e-6);
    assert.ok([...weights.values()].every((weight) => weight <= profile.maxWeight + 1e-9));
    near(weights.get('N8') * 0.08, weights.get('N6') * 0.07, 1e-9);
  }
  const few = weigh(picks.slice(0, 3), PROFILES.steady);
  near([...few.values()].reduce((sum, weight) => sum + weight, 0), 3 * PROFILES.steady.maxWeight);
});

test('targets are whole shares on the chosen side', () => {
  const targets = targetShares([name('A', 1), name('B', 2)], -1, 100_000, PROFILES.steady);
  assert.deepEqual([...targets], [['A', -115], ['B', -111]]);
  const tooDear = { ...name('C', 1), price: 1e6 };
  assert.equal(targetShares([tooDear], 1, 100_000, PROFILES.steady).size, 0);
});

test('no profile can break the venue caps', () => {
  for (const { gross, maxWeight } of Object.values(PROFILES)) {
    assert.ok(maxWeight < 0.25, 'one position stays under a quarter of equity');
    assert.ok(gross < 2, 'the whole book stays inside the buying power');
  }
});

test('the list has no duplicates and never holds the index funds', () => {
  assert.equal(new Set(STOCKS).size, STOCKS.length);
  assert.ok(INDEXES.every((symbol) => !THEME_OF.has(symbol)));
});

test('New York time follows daylight saving, whatever this computer is set to', () => {
  assert.deepEqual(newYork(Date.parse('2026-12-22T15:30:00Z')), { day: '2026-12-22', minute: 630, text: '10:30:00' });
  assert.deepEqual(newYork(Date.parse('2026-07-01T14:30:30Z')), { day: '2026-07-01', minute: 630.5, text: '10:30:30' });
  assert.equal(newYork(Date.parse('2026-12-22T04:59:59Z')).day, '2026-12-21');
  assert.equal(minuteOf('16:00'), 960);
});
