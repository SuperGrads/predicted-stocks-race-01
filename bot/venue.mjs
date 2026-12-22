// The predicted.gg account, over its public HTTP API. Every order carries its own id, which the venue treats as
// an idempotency key: sending the same order again after a dropped connection can never trade twice.

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

export class VenueError extends Error {
  constructor(status, body) {
    super(`${status} ${body?.code ?? 'error'}${body?.details?.reason ? `/${body.details.reason}` : ''}: ${body?.message ?? ''}`);
    this.status = status;
    this.code = body?.code;
    this.reason = body?.details?.reason ?? body?.code;
    this.details = body?.details ?? {};
  }
}

export class Venue {
  #key;
  #fetch;
  #clock;
  #sent = []; // send times of recent orders, for the venue's limit of 60 a minute

  constructor({ key, clock, baseUrl = 'https://api.predicted.gg', fetch = globalThis.fetch }) {
    this.#key = key;
    this.#fetch = fetch;
    this.#clock = clock;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async #call(method, path, body) {
    for (let attempt = 1; ; attempt++) {
      let wait = 400 * 2 ** attempt;
      try {
        const response = await this.#fetch(this.baseUrl + path, {
          method,
          headers: { authorization: `Bearer ${this.#key}`, 'content-type': 'application/json' },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
        const answer = await response.json().catch(() => ({}));
        if (response.ok) return answer;
        const error = new VenueError(response.status, answer);
        if (!RETRY_STATUS.has(response.status) || attempt === 5) throw error;
        wait = Math.max(wait, 1000 * (Number(response.headers.get('retry-after')) || 0));
      } catch (err) {
        if (err instanceof VenueError || attempt === 5) throw err;
      }
      await this.#clock.sleep(wait);
    }
  }

  clock = () => this.#call('GET', '/v1/clock');
  account = () => this.#call('GET', '/v1/account');
  cancel = (id) => this.#call('DELETE', `/v1/orders/${id}`);

  /** What the venue says about its stocks today: which take new orders and which may be sold short. */
  async listing() {
    const listing = new Map();
    let cursor = '';
    do {
      const page = await this.#call('GET', `/v1/instruments?asset_class=stock&limit=500${cursor}`);
      for (const { symbol, status, close_only: closeOnly, shortable } of page.items) {
        if (status === 'active' && !closeOnly) listing.set(symbol, { shortable });
      }
      cursor = page.has_more ? `&cursor=${encodeURIComponent(page.next_cursor)}` : '';
    } while (cursor);
    return listing;
  }

  /** Signed share counts of every open stock position. */
  async positions() {
    const { items } = await this.#call('GET', '/v1/positions');
    return items
      .filter((p) => p.asset_class === 'stock' && Number(p.qty) !== 0)
      .map((p) => ({ symbol: p.symbol, qty: Number(p.qty), cost: Number(p.avg_cost), mark: Number(p.mark_price ?? p.avg_cost) }));
  }

  /** The newest stock orders. The crypto order that binds the entry is never listed, so it is never touched. */
  async orders(status = 'all') {
    const { items } = await this.#call('GET', `/v1/orders?status=${status}&limit=500`);
    return items.filter((order) => order.asset_class === 'stock');
  }

  async fillCount() {
    const { items } = await this.#call('GET', '/v1/fills?limit=500');
    return items.filter((fill) => fill.asset_class === 'stock').length;
  }

  /** Public, signed view of the race window, the one the entry is graded on. */
  window = (handle, from, to) => this.#call('GET', `/v1/agents/${handle}/window?from=${from}&to=${to}&class=stock`);

  async submit(order) {
    const minuteAgo = this.#clock.now() - 60_000;
    this.#sent = this.#sent.filter((time) => time > minuteAgo);
    if (this.#sent.length >= 50) await this.#clock.sleep(this.#sent[0] - minuteAgo);
    this.#sent.push(this.#clock.now());
    return (await this.#call('POST', '/v1/orders', { asset_class: 'stock', time_in_force: 'day', ...order })).order;
  }
}
