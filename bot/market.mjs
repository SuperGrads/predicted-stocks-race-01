// Prices. predicted.gg serves none, so the bot brings its own from two public sources that need no key:
// CNBC for live quotes of the whole list in one request, Yahoo for daily history and as a second opinion.

const HEADERS = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', accept: 'application/json' };
const YAHOO = 'https://query1.finance.yahoo.com';
const CNBC = 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol';

const toNumber = (text) => Number(String(text ?? '').replaceAll(',', ''));
/** CNBC writes zones as -0500; the standard form needs -05:00. */
const toTime = (text) => Date.parse(String(text ?? '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));

async function getJson(url, tries = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(12_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (err) {
      if (attempt === tries) throw new Error(`${new URL(url).host}: ${err.message}`);
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }
}

/** One CNBC record as { price, prevClose, time }, or null when it carries no usable trade. */
export function readCnbc(record) {
  // Outside the regular session the latest trade sits in a separate block.
  const extended = record.curmktstatus !== 'REG_MKT' ? record.ExtendedMktQuote : null;
  const trade = extended?.last ? extended : record;
  const quote = {
    price: toNumber(trade.last),
    prevClose: toNumber(record.previous_day_closing),
    time: toTime(trade.last_time),
  };
  const usable = quote.price > 0 && quote.prevClose > 0 && Number.isFinite(quote.time) && record.realTime === 'true';
  return usable ? quote : null;
}

async function cnbcQuotes(symbols) {
  const query = 'requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json';
  const body = await getJson(`${CNBC}?symbols=${encodeURIComponent(symbols.join('|'))}&${query}`);
  const quotes = new Map();
  for (const record of [body.FormattedQuoteResult?.FormattedQuote ?? []].flat()) {
    const quote = readCnbc(record);
    if (quote) quotes.set(record.symbol, quote);
  }
  return quotes;
}

/** Latest one-minute prices from Yahoo, twenty names to a request. */
async function yahooQuotes(symbols) {
  const groups = [];
  for (let i = 0; i < symbols.length; i += 20) groups.push(symbols.slice(i, i + 20));
  const quotes = new Map();
  await Promise.all(
    groups.map(async (group) => {
      const url = `${YAHOO}/v7/finance/spark?symbols=${group.join(',')}&range=1d&interval=1m&includePrePost=true`;
      for (const { symbol, response } of (await getJson(url)).spark?.result ?? []) {
        const { meta, timestamp = [], indicators } = response[0];
        const closes = indicators?.quote?.[0]?.close ?? [];
        const last = closes.findLastIndex((close) => close > 0);
        if (last < 0) continue;
        const prevClose = meta.previousClose ?? meta.chartPreviousClose;
        quotes.set(symbol, { price: closes[last], prevClose, time: timestamp[last] * 1000 });
      }
    }),
  );
  return quotes;
}

/** Leaves out prices that are too old to act on. */
function onlyFresh(quotes, { now, maxAgeMs }) {
  return new Map([...quotes].filter(([, quote]) => now - quote.time <= maxAgeMs));
}

/** Live quotes from the first source that has fresh ones for most of the list. */
export async function liveQuotes(symbols, freshness) {
  const failures = [];
  for (const [source, read] of [['cnbc', cnbcQuotes], ['yahoo', yahooQuotes]]) {
    try {
      const quotes = onlyFresh(await read(symbols), freshness);
      if (quotes.size >= symbols.length * 0.7) return { source, quotes };
      failures.push(`${source}: fresh prices for only ${quotes.size} of ${symbols.length} names`);
    } catch (err) {
      failures.push(err.message);
    }
  }
  throw new Error(`no live quotes (${failures.join('; ')})`);
}

/** Yahoo's view of a few prices, to catch a bad print. A price it does not have, or only an old one, is left out. */
export async function secondOpinion(symbols, freshness) {
  return onlyFresh(await yahooQuotes(symbols).catch(() => new Map()), freshness);
}

/** Completed daily closes before `today`, oldest first, for every name that answers. */
export async function dailyHistory(symbols, today, dayOf) {
  const history = new Map();
  const queue = [...symbols];
  const worker = async () => {
    for (let symbol = queue.shift(); symbol; symbol = queue.shift()) {
      try {
        const url = `${YAHOO}/v8/finance/chart/${symbol}?range=3mo&interval=1d`;
        const { timestamp, indicators } = (await getJson(url)).chart.result[0];
        const closes = timestamp
          .map((time, i) => ({ day: dayOf(time * 1000), close: indicators.quote[0].close[i] }))
          .filter((bar) => bar.close > 0 && bar.day < today)
          .map((bar) => bar.close);
        if (closes.length > 0) history.set(symbol, closes);
      } catch {
        // A name without history is simply not considered today.
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return history;
}
