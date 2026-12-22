# Notes for coding agents

What to know before changing this repository. The README explains what the bot does and how to run it.

- **`main.ts` is all the grader runs**, offline and without secrets. It copies `PREDICTED.json` out byte for byte.
  Never edit or reformat `PREDICTED.json`: it is signed.
- **`run.mjs live` and `run.mjs flatten` send real orders** to a public, permanent record. Run them only when the
  owner asks for it. `run.mjs plan`, `run.mjs status`, the tests and the back-test send nothing.
- **The key never enters the repository, a log or a chat.** It is read from `CT_API_KEY`, set by an env file that lives
  somewhere else.
- **Stock orders only, all through `Trader`**, which numbers and tags them. A single fill in crypto or options
  disqualifies the entry.
- **A new commit changes the order tag.** Once a submitted commit has started trading, leave the code alone until the
  race is over.
- **The idea lives in `bot/strategy.mjs`** as pure functions that the bot and the back-test share. After a change there,
  run `npm test` and `npm run backtest`, and update the figures in the README.
- **No dependencies.** Node.js 22.18 or newer, standard library only.
