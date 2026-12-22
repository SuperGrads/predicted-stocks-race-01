// What the bot must still know after a restart: the next order number and how far the trading day has got.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Keeps the journal in one small file, replaced whole so that a crash never leaves half of it. */
export function fileStore(path) {
  mkdirSync(dirname(path), { recursive: true });
  return {
    read() {
      try {
        return JSON.parse(readFileSync(path, 'utf8'));
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    },
    write(value) {
      writeFileSync(`${path}.new`, JSON.stringify(value, null, 2));
      renameSync(`${path}.new`, path);
    },
  };
}

export class Journal {
  #store;
  #book;
  #date;

  constructor(store, date) {
    this.#store = store;
    this.#date = date;
    this.#book = store.read() ?? { nextOrder: 1, days: {} };
    this.#book.days[date] ??= {};
  }

  /** Everything recorded about today. */
  get day() {
    return this.#book.days[this.#date];
  }

  save(changes) {
    Object.assign(this.day, changes);
    this.#store.write(this.#book);
  }

  /** The next order number, written down before it is used so that it is never used twice. */
  takeNumber() {
    const number = this.#book.nextOrder++;
    this.#store.write(this.#book);
    return number;
  }

  /** Skips past numbers the venue has already seen, in case the journal file was lost. */
  skipPast(number) {
    if (number >= this.#book.nextOrder) {
      this.#book.nextOrder = number + 1;
      this.#store.write(this.#book);
    }
  }
}
