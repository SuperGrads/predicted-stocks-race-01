// A stand-in for predicted.gg that lives in simulated time. It answers the same HTTP requests under the rules the
// bot depends on: the fill delay, partial fills at the size shown, size and volume caps, order ids that work as
// idempotency keys, closed hours. A test can make it lose requests or answers, or refuse an order.

import { newYork } from '../bot/clock.mjs';

const FIELDS = new Set(
  'client_order_id symbol asset_class side type qty limit_price stop_price time_in_force extended_hours'.split(' '),
);
const DECIMAL = /^\d+(\.\d{1,9})?$/;
const isOpen = (order) => order.status === 'accepted' || order.status === 'partially_filled';

/** Time that only moves when somebody sleeps. */
export class SimClock {
  constructor(start) {
    this.time = Date.parse(start);
  }

  now = () => this.time;
  sleep = async (ms) => {
    this.beforeSleep?.();
    this.time += Math.max(0, ms);
  };
}

export class FakeExchange {
  /** `priceOf(symbol, ms)` is the market, `shown(symbol)` the size at the touch, `maxQty(symbol)` the volume cap. */
  constructor({ clock, priceOf, symbols, closes = 960, shown = () => 1e6, maxQty = () => Infinity }) {
    Object.assign(this, { clock, priceOf, symbols, closes, shown, maxQty });
    this.cash = 100_000;
    this.held = new Map();
    this.peak = new Map(); // largest position ever held, by symbol
    this.fills = [];
    this.invalid = []; // requests the real venue would answer with 400 or 409
    this.fault = () => null;
    this.refusal = () => null;
    this.orders = [{ id: 'bind', client_order_id: 'bind', asset_class: 'crypto', symbol: 'BTC-USD', type: 'limit', status: 'accepted' }];
  }

  stockOrders = () => this.orders.filter((order) => order.asset_class === 'stock');
  equity = () => [...this.held].reduce((sum, [symbol, { qty }]) => sum + qty * this.priceOf(symbol, this.clock.now()), this.cash);

  fetch = async (url, { method, headers, body }) => {
    const { pathname, searchParams } = new URL(url);
    if (!/^Bearer .+/.test(headers.authorization)) return this.#answer(401, { code: 'unauthorized' });
    const fault = this.fault(method, pathname);
    if (fault === 'lost request') throw new TypeError('fetch failed');
    if (fault === 'busy') return this.#answer(429, { code: 'rate_limited' }, { 'retry-after': '2' });
    this.#advance();
    const answer = this.#route(method, pathname, searchParams, body && JSON.parse(body));
    if (fault === 'lost answer') throw new TypeError('fetch failed');
    return answer;
  };

  #answer = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });

  #route(method, path, query, body) {
    if (method === 'POST' && path === '/v1/orders') return this.#place(body);
    if (method === 'DELETE') return this.#cancel(path.split('/').at(-1));
    const items = {
      '/v1/account': () => ({ equity: String(this.equity()) }),
      '/v1/positions': () => ({ items: [...this.held].map(([symbol, p]) => this.#position(symbol, p)) }),
      '/v1/fills': () => ({ items: this.fills }),
      '/v1/orders': () => ({ items: this.orders.filter((o) => query.get('status') !== 'open' || isOpen(o)).toReversed() }),
      '/v1/instruments': () => this.#instruments(Number(query.get('cursor') ?? 0)),
    }[path];
    return items ? this.#answer(200, items()) : this.#answer(404, { code: 'not_found' });
  }

  #instruments(from) {
    const items = this.symbols.slice(from, from + 100).map((symbol) => ({ symbol, status: 'active', close_only: false, shortable: true }));
    const more = from + 100 < this.symbols.length;
    return { items, has_more: more, ...(more && { next_cursor: String(from + 100) }) };
  }

  #position(symbol, { qty, cost }) {
    const mark = String(this.priceOf(symbol, this.clock.now()));
    return { asset_class: 'stock', symbol, qty: String(qty), avg_cost: String(cost), mark_price: mark };
  }

  #place(body) {
    const text = JSON.stringify(body);
    const known = this.orders.find((order) => order.client_order_id === body.client_order_id);
    if (known?.text === text) return this.#answer(202, { order: known });
    const badField = Object.keys(body).find((field) => !FIELDS.has(field));
    const prices = [body.qty, body.limit_price ?? '1', body.stop_price ?? '1'];
    if (known || badField || !prices.every((value) => DECIMAL.test(value)) || !(Number(body.qty) > 0)) {
      this.invalid.push(body);
      return this.#answer(known ? 409 : 400, { code: known ? 'idempotency_conflict' : 'invalid_request' });
    }

    const refuse = (reason, details) => this.#answer(422, { code: 'order_refused', message: reason, details: { reason, ...details } });
    const now = this.clock.now();
    const { minute } = newYork(now);
    if (body.type === 'market' && (minute < 570 || minute >= this.closes)) return refuse('market_closed');
    const held = this.held.get(body.symbol)?.qty ?? 0;
    const change = body.side === 'buy' ? Number(body.qty) : -Number(body.qty);
    if (held * change >= 0 || Math.abs(change) > Math.abs(held)) {
      const custom = this.refusal(body);
      if (custom) return refuse(custom);
      if (Math.abs(change) * this.priceOf(body.symbol, now) > 0.25 * this.equity()) return refuse('size_cap');
      const most = this.maxQty(body.symbol);
      if (Math.abs(change) > most) return refuse('volume_cap', { max_qty: String(most) });
    }
    const order = { id: `ord_${this.orders.length}`, status: 'accepted', filled: 0, at: now, text, ...body };
    this.orders.push(order);
    return this.#answer(202, { order });
  }

  #cancel(id) {
    const order = this.orders.find((entry) => entry.id === id);
    if (!order || !isOpen(order)) return this.#answer(409, { code: 'order_final' });
    order.cancelAt = this.clock.now() + 500;
    return this.#answer(202, order);
  }

  /** Brings every working order up to the present moment. */
  #advance() {
    const now = this.clock.now();
    for (const order of this.stockOrders().filter(isOpen)) {
      if (order.type === 'market' && now >= order.at + 500) {
        if (order.filled === 0) this.#fill(order, order.at + 500);
        if (isOpen(order) && now >= order.at + 1500) order.status = 'cancelled';
      } else if (order.type === 'stop') {
        const price = this.priceOf(order.symbol, now);
        const crossed = order.side === 'sell' ? price <= Number(order.stop_price) : price >= Number(order.stop_price);
        if (crossed && newYork(now).minute < this.closes) {
          this.#fill(order, now);
          if (isOpen(order)) order.status = 'cancelled';
        }
      }
      if (isOpen(order) && order.cancelAt <= now) order.status = 'cancelled';
    }
  }

  #fill(order, at) {
    const price = this.priceOf(order.symbol, at);
    const qty = Math.min(Number(order.qty) - order.filled, this.shown(order.symbol));
    const change = order.side === 'buy' ? qty : -qty;
    const before = this.held.get(order.symbol) ?? { qty: 0, cost: price };
    const after = before.qty + change;
    let { cost } = before;
    if (before.qty * after <= 0) cost = price;
    else if (Math.abs(after) > Math.abs(before.qty)) cost = (before.qty * cost + change * price) / after;
    if (after === 0) this.held.delete(order.symbol);
    else this.held.set(order.symbol, { qty: after, cost });
    this.cash -= change * price;
    order.filled += qty;
    order.status = order.filled === Number(order.qty) ? 'filled' : 'partially_filled';
    this.peak.set(order.symbol, Math.max(this.peak.get(order.symbol) ?? 0, Math.abs(after)));
    this.fills.push({ asset_class: 'stock', symbol: order.symbol, side: order.side, qty: String(qty), price: String(price), at });
  }
}
