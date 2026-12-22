// Whole trading days in simulated time: normal ones, losing ones, and one without any prices.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { minuteOf } from '../bot/clock.mjs';
import { PROFILES } from '../bot/strategy.mjs';
import { INDEXES, THEME_OF } from '../bot/universe.mjs';
import { checkRules, minuteAt, prevClose, setUp, swing } from './sim-day.mjs';

for (const profile of Object.keys(PROFILES)) {
  test(`a normal ${profile} day: in at 10:30, spread out, flat before the bell`, async () => {
    const day = setUp({ shown: () => 150 });
    await day.startBot(profile);
    checkRules(day);
    const { targets, side } = day.plan();
    assert.equal(side, 'short');
    assert.equal(Object.keys(targets).length, 10);
    assert.ok(Object.values(targets).every((shares) => shares < 0));
    const themes = Object.keys(targets).map((symbol) => THEME_OF.get(symbol));
    assert.ok(themes.every((theme) => themes.filter((other) => other === theme).length <= 3));
    const worth = Object.entries(targets).map(([symbol, shares]) => Math.abs(shares) * prevClose(symbol));
    assert.ok(Math.max(...worth) <= PROFILES[profile].maxWeight * 100_000);
    const times = day.exchange.fills.map((fill) => minuteAt(fill.at));
    assert.ok(times[0] >= 630 && times[0] < 631, `first fill at minute ${times[0]}`);
    assert.ok(times.at(-1) >= 950 && times.at(-1) < 955, `last fill at minute ${times.at(-1)}`);
    for (const symbol of Object.keys(targets)) {
      assert.equal(day.exchange.peak.get(symbol), Math.abs(targets[symbol]), `${symbol} reached its target`);
    }
  });
}

test('after a falling morning it buys', async () => {
  const day = setUp({ morning: -1, closes: minuteOf('11:00') });
  await day.startBot();
  checkRules(day);
  assert.equal(day.plan().side, 'buy');
  assert.ok(Object.values(day.plan().targets).every((shares) => shares > 0));
});

test('started late it still trades, started too late it does not', async () => {
  const late = setUp({ start: '2026-12-22T17:00:00Z' }); // noon
  await late.startBot();
  checkRules(late);
  assert.ok(late.plan());

  const tooLate = setUp({ start: '2026-12-22T18:00:00Z' }); // 13:00
  await tooLate.startBot();
  checkRules(tooLate);
  assert.equal(tooLate.plan(), undefined);
});

test('the loss guard closes everything and stays out', async () => {
  const day = setUp({ later: (symbol, minute) => (minute > 660 && !INDEXES.includes(symbol) ? 0.03 : 0) });
  await day.startBot();
  checkRules(day);
  const guard = day.events.find((entry) => entry.event === 'loss guard');
  assert.ok(guard.minute < 661, `the guard acted at minute ${guard.minute}`);
  assert.ok(day.exchange.fills.every((fill) => minuteAt(fill.at) < 662));
  assert.ok(day.exchange.cash > 97_000);
});

test('a stop that fills only in part is followed by another, and the name is not traded again', async () => {
  let victim;
  // Past the stop of this one name, yet too little to wake the loss guard of the whole account.
  const later = (symbol, minute) => (symbol === victim && minute > 700 ? 2.8 * swing(symbol) : 0);
  const day = setUp({ later, shown: (symbol) => (symbol === victim ? 40 : 1e6) });
  day.exchange.refusal = ({ symbol }) => {
    victim ??= symbol; // the first name it trades
    return null;
  };
  await day.startBot('bold');
  checkRules(day);
  const after = day.exchange.fills.filter((fill) => fill.symbol === victim && minuteAt(fill.at) > 700);
  assert.ok(after.length > 1, `${after.length} fills`);
  assert.ok(after.every((fill) => fill.side === 'buy'));
  assert.ok(!day.events.some((entry) => entry.event === 'loss guard'));
  assert.ok(minuteAt(after.at(-1).at) < 720, `closed at minute ${minuteAt(after.at(-1).at)}, long before the exit`);
  assert.equal(after.reduce((sum, fill) => sum + Number(fill.qty), 0), Math.abs(day.plan().targets[victim]));
});

test('without usable prices it takes no position and only meets the activity floor', async () => {
  const day = setUp();
  day.market.liveQuotes = async () => {
    throw new Error('no live quotes');
  };
  await day.startBot();
  checkRules(day);
  assert.equal(day.plan(), undefined);
  assert.equal(day.exchange.fills.length, 12);
  assert.ok(day.exchange.fills.every((fill) => fill.symbol === 'SPY' && fill.qty === '1'));
});
