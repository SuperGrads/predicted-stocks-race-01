// The bot is killed at every step of a short trading day, and its connection fails in every way it can.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { minuteOf } from '../bot/clock.mjs';
import { checkRules, setUp } from './sim-day.mjs';

class Crash extends Error {}
const SHORT_DAY = { closes: minuteOf('10:50'), start: '2026-12-22T15:28:00Z', shown: () => 60 };

test('a crash at any step is picked up without a double trade or a leftover position', async () => {
  const calm = setUp(SHORT_DAY);
  let steps = 0;
  calm.clock.beforeSleep = () => {
    steps++;
  };
  await calm.startBot();
  checkRules(calm);
  assert.ok(steps > 40, `${steps} steps`);

  for (let step = 1; step <= steps; step++) {
    const day = setUp(SHORT_DAY);
    let slept = 0;
    day.clock.beforeSleep = () => {
      if (++slept === step) throw new Crash();
    };
    await assert.rejects(day.startBot(), Crash);
    day.clock.time += 7000; // it takes a few seconds to start again
    await day.startBot();
    checkRules(day, `crash at step ${step}:`);
  }
});

test('a crash after an order was taken, before its answer arrived, trades it only once', async () => {
  for (let lost = 1; lost <= 24; lost++) {
    const day = setUp({ ...SHORT_DAY, shown: () => 1e6 });
    let posts = 0;
    let crashed = false;
    day.exchange.fault = (method) => (method === 'POST' && ++posts === lost ? 'lost answer' : null);
    day.clock.beforeSleep = () => {
      if (posts < lost || crashed) return;
      crashed = true;
      throw new Crash();
    };
    await assert.rejects(day.startBot(), Crash);
    await day.startBot();
    checkRules(day, `answer ${lost} lost:`);
  }
});

test('an unreliable connection does not change the outcome', async () => {
  for (let seed = 1; seed <= 12; seed++) {
    let state = seed;
    const chance = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const day = setUp({ ...SHORT_DAY, shown: () => 80 });
    day.exchange.fault = () => {
      const roll = chance();
      return roll < 0.06 ? 'lost request' : roll < 0.12 ? 'lost answer' : roll < 0.16 ? 'busy' : null;
    };
    for (let finished = false; !finished; ) {
      finished = await day.startBot().then(() => true, (err) => {
        assert.match(err.message, /fetch failed|rate_limited/);
        return false;
      });
    }
    checkRules(day, `seed ${seed}:`);
  }
});
