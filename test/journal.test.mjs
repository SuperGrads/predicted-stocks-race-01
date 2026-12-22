import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Journal, fileStore } from '../bot/journal.mjs';

const folder = mkdtempSync(join(tmpdir(), 'journal-'));
after(() => rmSync(folder, { recursive: true, force: true }));

test('an order number is on disk before it is used, so a restart goes on after it', () => {
  const path = join(folder, 'state', 'numbers.json');
  const journal = new Journal(fileStore(path), '2026-12-22');
  assert.deepEqual([journal.takeNumber(), journal.takeNumber()], [1, 2]);
  assert.equal(fileStore(path).read().nextOrder, 3);
  assert.equal(new Journal(fileStore(path), '2026-12-22').takeNumber(), 3);
  assert.deepEqual(readdirSync(join(folder, 'state')), ['numbers.json'], 'no half-written copy is left behind');
});

test('numbers the venue has seen are skipped, and never go back', () => {
  const journal = new Journal(fileStore(join(folder, 'skip.json')), '2026-12-22');
  journal.skipPast(7);
  journal.skipPast(3);
  assert.equal(journal.takeNumber(), 8);
});

test('the day is remembered and a new day starts empty, with the numbering kept', () => {
  const path = join(folder, 'days.json');
  const monday = new Journal(fileStore(path), '2026-12-21');
  monday.takeNumber();
  monday.save({ phase: 'holding' });
  assert.equal(new Journal(fileStore(path), '2026-12-21').day.phase, 'holding');
  const tuesday = new Journal(fileStore(path), '2026-12-22');
  assert.deepEqual(tuesday.day, {});
  assert.equal(tuesday.takeNumber(), 2);
});

test('a damaged journal stops the bot instead of being taken for an empty one', () => {
  const path = join(folder, 'damaged.json');
  writeFileSync(path, '{"nextOrder":');
  assert.throws(() => new Journal(fileStore(path), '2026-12-22'), SyntaxError);
});
