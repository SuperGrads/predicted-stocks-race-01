// One trading day from start to finish. Each step is written to the journal before the next begins, so a bot
// that is restarted at any moment picks up where it was instead of trading twice.

import { minuteOf, newYork } from './clock.mjs';
import { PROFILES, choose, dailyVol, fadeSide, targetShares } from './strategy.mjs';
import { INDEXES, STOCKS, THEME_OF } from './universe.mjs';

const DECIDE = minuteOf('10:30');
const LAST_ENTRY = minuteOf('12:30'); // a late start may still enter until here
const ENTRY_MS = 15 * 60_000;
const EXIT_BEFORE_CLOSE = 10; // minutes
const CHECK_MS = 15_000;
const FRESH_MS = 180_000; // a price older than this is not acted on
const FILL_FLOOR = 12; // the race asks for 10 fills; two spare

/** Reads the market and decides what to hold. Throws when the data is not good enough to act on. */
export async function makePlan({ market, history, listing, now, maxAgeMs = FRESH_MS }) {
  const { source, quotes } = await market.liveQuotes([...INDEXES, ...STOCKS], { now, maxAgeMs });
  const known = (symbol) => {
    const quote = quotes.get(symbol);
    const closes = history.get(symbol);
    const vol = closes && dailyVol(closes);
    if (!quote || !vol) return null;
    // Two sources that disagree about yesterday's close mean a split or a bad record: skip the name today.
    if (Math.abs(quote.prevClose / closes.at(-1) - 1) > 0.01) return null;
    return { symbol, theme: THEME_OF.get(symbol), price: quote.price, prevClose: quote.prevClose, vol };
  };
  const indexes = INDEXES.map(known);
  if (indexes.includes(null)) throw new Error('no fresh index prices');
  const { side, move } = fadeSide(indexes);

  const tradable = (symbol) => (side > 0 ? listing.has(symbol) : listing.get(symbol)?.shortable);
  let names = STOCKS.filter(tradable).map(known).filter(Boolean);
  for (;;) {
    if (names.length < 100) throw new Error(`only ${names.length} names have usable prices`);
    const picks = choose(names, side);
    const second = await market.secondOpinion(picks.map((pick) => pick.symbol), { now, maxAgeMs: FRESH_MS });
    const wrong = picks.filter(({ symbol, price }) => Math.abs((second.get(symbol)?.price ?? price) / price - 1) > 0.02);
    if (wrong.length === 0) return { source, side, move, usable: names.length, picks };
    names = names.filter((name) => !wrong.some((pick) => pick.symbol === name.symbol));
  }
}

export async function runDay({ venue, market, clock, journal, trader, log, profile: profileName, closeMinute }) {
  const profile = PROFILES[profileName];
  const minute = () => newYork(clock.now()).minute;
  const momentOf = (target) => clock.now() + (target - minute()) * 60_000;
  const exit = closeMinute - EXIT_BEFORE_CLOSE;
  const today = journal.day;

  async function decide() {
    const { day } = newYork(clock.now());
    let history = new Map();
    let plan = null;
    for (;;) {
      if (history.size < 120) history = await market.dailyHistory([...INDEXES, ...STOCKS], day, (ms) => newYork(ms).day);
      if (minute() < DECIDE) {
        log('waiting', { names: history.size, until: '10:30 New York' });
        while (minute() < DECIDE) await clock.sleep(Math.min(30_000, (DECIDE - minute()) * 60_000 + 20));
      }
      if (minute() > LAST_ENTRY) break;
      try {
        const listing = await venue.listing();
        plan = await makePlan({ market, history, listing, now: clock.now() });
        break;
      } catch (err) {
        log('no plan yet', { reason: err.message });
        await clock.sleep(20_000);
      }
    }
    if (!plan || plan.picks.length === 0) {
      log('no trade today', { reason: plan ? 'nothing stretched enough' : 'no usable prices in time' });
      journal.save({ phase: 'closing' });
      return;
    }
    const startEquity = Number((await venue.account()).equity);
    const targets = targetShares(plan.picks, plan.side, startEquity, profile);
    log('plan', { side: plan.side > 0 ? 'buy' : 'short', marketMove: plan.move, profile: profileName, targets: Object.fromEntries(targets) });
    journal.save({
      phase: 'entering',
      profile: profileName,
      startEquity,
      targets: Object.fromEntries(targets),
      vols: Object.fromEntries(plan.picks.map((pick) => [pick.symbol, pick.vol])),
      enterUntil: clock.now() + ENTRY_MS,
    });
  }

  async function watch() {
    let nextNote = 0;
    while (minute() < exit) {
      await trader.protect(today.vols, profile.stopSigmas); // also covers what a half-filled stop left behind
      const change = Number((await venue.account()).equity) / today.startEquity - 1;
      if (change <= -profile.guard) {
        log('loss guard', { change });
        return;
      }
      if (clock.now() >= nextNote) {
        log('holding', { change });
        nextNote = clock.now() + 10 * 60_000;
      }
      await clock.sleep(CHECK_MS);
    }
  }

  async function reachFillFloor() {
    const until = momentOf(closeMinute - 1);
    for (let i = 0; i < FILL_FLOOR && clock.now() < until && (await venue.fillCount()) < FILL_FLOOR; i++) {
      await trader.moveTo(new Map([['SPY', 1]]), until);
      await trader.moveTo(new Map([['SPY', 0]]), until);
    }
  }

  if (!today.phase) await decide();
  if (today.phase === 'entering') {
    const short = await trader.moveTo(new Map(Object.entries(today.targets)), today.enterUntil);
    if (short.length > 0) log('entered in part', { missing: Object.fromEntries(short.map((x) => [x.symbol, x.gap])) });
    journal.save({ phase: 'holding' });
  }
  if (today.phase === 'holding') {
    await watch();
    journal.save({ phase: 'closing' });
  }
  if (today.phase === 'closing') {
    const left = await trader.flatten(momentOf(closeMinute) - 20_000);
    if (left.length > 0) {
      log('still open at the bell', { positions: left });
      await trader.closeAfterHours(left);
    }
    await reachFillFloor();
    journal.save({ phase: 'done' });
  }
  const equity = Number((await venue.account()).equity);
  log('day done', { equity, change: today.startEquity ? equity / today.startEquity - 1 : 0, fills: await venue.fillCount() });
}
