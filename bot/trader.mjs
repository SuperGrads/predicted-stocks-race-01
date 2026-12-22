// Turns target positions into orders. It works from what the account really holds, not from what was ordered, so
// partial fills, refusals and restarts all end the same way: the gap that is left is traded, and nothing else.

import { VenueError } from './venue.mjs';

const ENTRY_TRIES = 12; // orders per name before an entry is left as it is; closing never gives up early
const FILL_MS = 1800; // half a second of delay, one second of filling, and a little for the venue's books

/** A share count the way the venue wants it: a plain decimal string. */
const amount = (shares) => String(Number(shares.toFixed(9)));

export class Trader {
  constructor({ venue, clock, journal, commit8, log }) {
    Object.assign(this, { venue, clock, journal, commit8, log });
  }

  /** Continues the numbering after the highest tag the venue has on record for this commit. */
  async resumeNumbering() {
    const tag = new RegExp(`^mf1\\.${this.commit8}\\.(\\d+)$`);
    for (const order of await this.venue.orders()) {
      const match = tag.exec(order.client_order_id);
      if (match) this.journal.skipPast(Number(match[1]));
    }
  }

  /** Sends one tagged order and says whether the venue accepted or refused it. */
  async #send(order) {
    const tagged = { client_order_id: `mf1.${this.commit8}.${this.journal.takeNumber()}`, ...order };
    try {
      const accepted = await this.venue.submit(tagged);
      this.log('order', { ...tagged, status: accepted.status });
      return { accepted };
    } catch (err) {
      if (!(err instanceof VenueError)) throw err;
      this.log('refused', { ...tagged, reason: err.reason, detail: err.message });
      return { refused: err };
    }
  }

  /** Waits until working orders are final. Names that are still busy after that must not be traded yet. */
  async #settle(isWaitedFor, firstWait) {
    let working = [];
    for (let i = 0; i < 15; i++) {
      await this.clock.sleep(i === 0 ? firstWait : 1000);
      working = (await this.venue.orders('open')).filter(isWaitedFor);
      if (working.length === 0) break;
    }
    return new Set(working.map((order) => order.symbol));
  }

  /** Trades until every name holds its target or time is up. Returns the names that fell short. */
  async moveTo(targets, until) {
    const tries = new Map();
    const largest = new Map(); // the size a volume cap allowed, for the next order only
    let firstWait = 0; // nothing sent yet, but an order from before a restart may still be working
    for (;;) {
      const busy = await this.#settle((order) => order.type === 'market', firstWait);
      const held = new Map((await this.venue.positions()).map((p) => [p.symbol, p.qty]));
      const gaps = [...targets]
        .map(([symbol, want]) => ({ symbol, want, gap: want - (held.get(symbol) ?? 0) }))
        .filter(({ want, gap }) => (want === 0 ? gap !== 0 : Math.abs(gap) >= Math.max(1, 0.02 * Math.abs(want))));
      const open = gaps.filter(({ symbol, want }) => want === 0 || (tries.get(symbol) ?? 0) < ENTRY_TRIES);
      if (open.length === 0 || this.clock.now() >= until) return gaps;

      for (const { symbol, gap } of open) {
        if (busy.has(symbol)) continue;
        tries.set(symbol, (tries.get(symbol) ?? 0) + 1);
        const qty = amount(Math.min(Math.abs(gap), largest.get(symbol) ?? Infinity));
        largest.delete(symbol);
        const { refused } = await this.#send({ symbol, side: gap > 0 ? 'buy' : 'sell', type: 'market', qty });
        const allowed = Math.floor(Number(refused?.details.max_qty));
        if (allowed > 0) largest.set(symbol, allowed);
      }
      firstWait = FILL_MS;
    }
  }

  /** Leaves a wide stop at the venue behind every position, so losses stay bounded even if this machine dies. */
  async protect(vols, sigmas) {
    const stops = (await this.venue.orders('open')).filter((order) => order.type === 'stop');
    const covered = new Set(stops.map((order) => order.symbol));
    for (const { symbol, qty, cost } of await this.venue.positions()) {
      if (covered.has(symbol) || !vols[symbol]) continue;
      const stopPrice = cost * (1 - Math.sign(qty) * sigmas * vols[symbol]);
      const side = qty > 0 ? 'sell' : 'buy';
      await this.#send({ symbol, side, type: 'stop', stop_price: stopPrice.toFixed(2), qty: amount(Math.abs(qty)) });
    }
  }

  /** Cancels every working stock order. A stop left behind could reopen a position that was just closed. */
  async cancelAll() {
    for (const order of await this.venue.orders('open')) {
      await this.venue.cancel(order.id).catch((err) => {
        if (!(err instanceof VenueError)) throw err; // a final order cannot be cancelled, and need not be
      });
    }
    await this.#settle(() => true, FILL_MS);
  }

  /** Closes every position with market orders. Returns what could not be closed in time. */
  async flatten(until) {
    await this.cancelAll();
    const held = await this.venue.positions();
    await this.moveTo(new Map(held.map((p) => [p.symbol, 0])), until);
    return this.venue.positions();
  }

  /** Last resort after the bell: limits that cross the market, which the venue fills until 20:00 New York time. */
  async closeAfterHours(positions) {
    for (const { symbol, qty, mark } of positions) {
      const limit = (mark * (qty > 0 ? 0.99 : 1.01)).toFixed(2);
      const side = qty > 0 ? 'sell' : 'buy';
      await this.#send({ symbol, side, type: 'limit', limit_price: limit, qty: amount(Math.abs(qty)), extended_hours: true });
    }
  }
}
