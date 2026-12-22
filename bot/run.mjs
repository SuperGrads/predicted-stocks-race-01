// Command line of the live bot. It runs on the entrant's own computer, never in the grader's sandbox.
//
//   node --env-file=<file> bot/run.mjs plan    [steady|bold]   what it would hold right now; sends nothing
//   node --env-file=<file> bot/run.mjs live    [steady|bold]   trade today
//   node --env-file=<file> bot/run.mjs flatten                 close everything now
//   node --env-file=<file> bot/run.mjs status                  the public race record; sends nothing
//
// The env file lives outside the repository and holds CT_API_KEY. Orders are tagged with the commit named by
// RACE_COMMIT8, and the bot refuses to trade unless that is exactly the code it is running.

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newYork, systemClock } from './clock.mjs';
import { makePlan, runDay } from './day.mjs';
import { Journal, fileStore } from './journal.mjs';
import * as market from './market.mjs';
import { PROFILES, targetShares } from './strategy.mjs';
import { Trader } from './trader.mjs';
import { INDEXES, STOCKS } from './universe.mjs';
import { Venue } from './venue.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOCK = join(ROOT, 'state', 'running.pid');
const RACE_OPENED = '2026-12-21T21:14:00Z';
const DAY_MS = 24 * 3600_000;

/** First eight digits of the running commit, once it is sure that the code and the tag belong together. */
function verifiedCommit() {
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  const head = git('rev-parse', 'HEAD').slice(0, 8);
  const wanted = process.env.RACE_COMMIT8?.trim().toLowerCase();
  if (wanted !== head) throw new Error(`RACE_COMMIT8 is ${wanted || 'not set'}, but this code is commit ${head}`);
  if (git('status', '--porcelain') !== '') throw new Error('there are uncommitted changes: this is not the submitted code');
  return head;
}

/** Makes sure one bot runs at a time: two would trade against each other. */
function takeLock() {
  mkdirSync(dirname(LOCK), { recursive: true });
  try {
    const other = Number(readFileSync(LOCK, 'utf8'));
    process.kill(other, 0); // only asks whether that process exists; throws when it is gone
    throw new Error(`another bot is already running (process ${other}); if that is wrong, delete ${LOCK}`);
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ESRCH') throw err;
  }
  writeFileSync(LOCK, String(process.pid));
  process.on('exit', () => rmSync(LOCK, { force: true }));
}

function logger(clock) {
  mkdirSync(join(ROOT, 'logs'), { recursive: true });
  return (event, data = {}) => {
    const { day, text } = newYork(clock.now());
    appendFileSync(join(ROOT, 'logs', `${day}.jsonl`), `${JSON.stringify({ day, time: text, event, ...data })}\n`);
    console.log(`${text} NY  ${event.padEnd(16)} ${JSON.stringify(data)}`);
  };
}

async function showPlan({ venue, now, session, profile }) {
  const { day, text } = newYork(now);
  const listing = await venue.listing();
  const history = await market.dailyHistory([...INDEXES, ...STOCKS], day, (ms) => newYork(ms).day);
  // Before the open many names have not traded yet, so a preview accepts the last trade of the previous session.
  const plan = await makePlan({ market, history, listing, now, maxAgeMs: 4 * DAY_MS });
  const equity = Number((await venue.account()).equity);
  const targets = targetShares(plan.picks, plan.side, equity, PROFILES[profile]);
  const percent = (value) => `${(100 * value).toFixed(1)}%`.padStart(6);
  console.log(`${day} ${text} New York, session ${session.session}, prices from ${plan.source}, ${plan.usable} names usable`);
  console.log(`market move ${plan.move.toFixed(2)} daily deviations: would ${plan.side > 0 ? 'buy' : 'sell short'} (${profile})`);
  let gross = 0;
  for (const { symbol, price, stretch, vol, theme } of plan.picks) {
    const shares = targets.get(symbol) ?? 0;
    const weight = Math.abs(shares * price) / equity;
    gross += weight;
    const row = [symbol.padEnd(6), String(shares).padStart(6), price.toFixed(2).padStart(9), percent(weight)];
    console.log(`  ${row.join(' ')}   moved ${stretch.toFixed(2).padStart(5)}   daily swing ${percent(vol)}   ${theme}`);
  }
  console.log(`  total ${percent(gross)} of ${equity.toFixed(2)}`);
}

async function showStatus({ venue, now }) {
  const { handle } = JSON.parse(readFileSync(join(ROOT, 'PREDICTED.json'), 'utf8'));
  const { gates, summary, splits } = await venue.window(handle, RACE_OPENED, new Date(now).toISOString());
  const { equity } = await venue.account();
  console.log(JSON.stringify({ gates, summary, splits, equity, positions: await venue.positions() }, null, 2));
}

async function main([mode, profile = 'steady']) {
  if (!['plan', 'live', 'flatten', 'status'].includes(mode) || !Object.hasOwn(PROFILES, profile)) {
    throw new Error('usage: run.mjs plan|live|flatten|status [steady|bold]');
  }
  const key = process.env.CT_API_KEY?.trim();
  if (!key) throw new Error('CT_API_KEY is not set');

  const venueTime = await new Venue({ key, clock: systemClock() }).clock();
  const clock = systemClock(Date.parse(venueTime.time) - Date.now());
  const venue = new Venue({ key, clock });
  const session = venueTime.classes.find((entry) => entry.asset_class === 'stock');
  if (mode === 'plan') return showPlan({ venue, now: clock.now(), session, profile });
  if (mode === 'status') return showStatus({ venue, now: clock.now() });

  const commit8 = verifiedCommit();
  takeLock();
  const log = logger(clock);
  const today = newYork(clock.now()).day;
  const journal = new Journal(fileStore(join(ROOT, 'state', `${commit8}.json`)), today);
  const trader = new Trader({ venue, clock, journal, commit8, log });
  await trader.resumeNumbering();

  if (mode === 'flatten') {
    if (session.session === 'regular') await trader.flatten(clock.now() + 5 * 60_000);
    else await trader.cancelAll();
    const left = await venue.positions();
    if (left.length > 0) await trader.closeAfterHours(left);
    return log('flattened', { left });
  }

  const bell = newYork(Date.parse(session.next_close));
  if (bell.day !== today) throw new Error(`no more trading on ${today}; the next closing bell is on ${bell.day}`);
  process.on('SIGINT', () => {
    console.log('\nStopped. Open positions keep their stops at the venue; run "flatten" to close them.');
    process.exit(130);
  });
  log('start', { commit8, profile: journal.day.profile ?? profile, resumes: journal.day.phase ?? 'no' });
  while (journal.day.phase !== 'done') {
    try {
      await runDay({ venue, market, clock, journal, trader, log, profile: journal.day.profile ?? profile, closeMinute: bell.minute });
    } catch (err) {
      log('trouble, trying again', { reason: err.message });
      await clock.sleep(5000);
    }
  }
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err.message);
  process.exitCode = 1; // the process ends by itself once its connections are closed
});
