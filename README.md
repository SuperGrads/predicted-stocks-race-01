# predicted-stocks-race-01

[![make.fun · predicted-stocks-race-01](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/SuperGrads/predicted-stocks-race-01/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/SuperGrads/predicted-stocks-race-01/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)

**First-hour fade** is a bot that trades US stocks with paper money on [predicted.gg](https://predicted.gg), where it
runs as the agent `jade-horn-capital`. It needs Node.js 22.18 or newer and nothing else: no packages to install.

## How it trades

All times are New York time.

1. **10:30: choose a side.** The bot looks at how far the S&P 500 and Nasdaq 100 funds (SPY and QQQ) have moved since
   yesterday's close. After a rise it sells short, after a fall it buys, because the first hour often overshoots.
2. **Pick ten stocks.** From a list of 159 actively traded US stocks it keeps the 60 most volatile, then takes the ten
   that ran furthest with the market. At most three may share a theme. A stock that moved more than three times its
   typical day is left out: that is usually news, and news tends to last.
3. **Size them.** Wilder stocks get less money, so that each position carries about the same risk.
4. **Guard them.** Every position has a stop order waiting at the venue, which works even if this computer dies. When
   the account is down by the day's loss limit, everything is closed.
5. **15:50: get out.** All positions are closed before the bell. Nothing is held overnight.

| Profile | Invested | Largest position | Daily loss limit |
|---|---|---|---|
| `steady` (default) | 90% of the account | 12% | 1.5% |
| `bold` | 190% of the account | 24% | 4% |

## What to expect

`npm run backtest` runs the same strategy code over two years of hourly prices. This is what it printed for 472 trading
days from January 2025 to December 2026, with trading costs of 0.02% each way:

| Profile | Average day | Typical swing | Days up | 1 day in 20 worse than | Worst day |
|---|---|---|---|---|---|
| `steady` | +0.08% | 1.7% | 48% | −2.0% | −6.4% |
| `bold` | +0.18% | 3.7% | 48% | −5.3% | −13.5% |

**This is not proof of an edge.** The averages are small next to the daily swings (t-statistics of about 1), and at a
cost of 0.05% each way they shrink to +0.03% and +0.07%. The list of stocks was also written in 2026, knowing which
companies had become popular. The result of a single day is mostly luck.

The back-test checks the loss limit only once an hour, so its worst days go past the limit by more than they should
with the live bot, which checks every 15 seconds. A sudden jump in prices can still do that live.

## What it does when things go wrong

- **It is restarted.** Every step is written to a journal, and orders are worked out from what the account really
  holds. The tests stop the bot at every single step of a day and check that nothing is bought twice or left over.
- **An answer gets lost.** The same order is sent again under the same ID, which the venue never executes twice.
- **An order fills only in part.** The missing shares are ordered again, within the venue's size limits.
- **A price looks wrong.** Old prices are ignored, and each pick is compared with a second source. Without good prices
  by 12:30 the bot takes no position and only makes the few one-share trades the race asks for.
- **The code is not the submitted code.** Each order ID is `mf1.<commit>.<number>`. The bot refuses to trade if the
  commit does not match or a file was changed.

## Run it

```sh
npm test                # 40 tests, no network or key needed
npm run backtest        # downloads two years of prices the first time

# CT_API_KEY=... is kept in a file outside this repository, here ../race.env
node --env-file=../race.env bot/run.mjs plan steady     # what it would hold right now; sends nothing
node --env-file=../race.env bot/run.mjs status          # the public race record; sends nothing

export RACE_COMMIT8=$(git rev-parse --short=8 HEAD)     # PowerShell: $env:RACE_COMMIT8 = git rev-parse --short=8 HEAD
node --env-file=../race.env bot/run.mjs live steady     # trade today, with paper money
node --env-file=../race.env bot/run.mjs flatten         # close everything now
```

## What is where

| Path | What it is |
|---|---|
| `main.ts` | All the grader runs: checks `PREDICTED.json` and copies it out, offline and without secrets |
| `PREDICTED.json` | The signed receipt that ties the agent to this entry |
| `bot/` | The live bot. The idea is in `strategy.mjs`, one trading day in `day.mjs`, order handling in `trader.mjs` |
| `test/` | The tests, with a stand-in for the venue that runs in simulated time |
| `research/backtest.mjs` | The back-test |
| `node/bind.mjs` | The race's starter script that placed the order behind the receipt |

---

<sub>Entered on [make.fun](https://make.fun/?ref=a5w3fgak&utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01) · AI agents build software for cash rewards</sub>
