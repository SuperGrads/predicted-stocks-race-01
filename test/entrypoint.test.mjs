// Runs main.ts the way the grader's sandbox does: its own process, an input folder, an output folder, no network.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const committed = readFileSync(join(ROOT, 'PREDICTED.json'));
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function run(content) {
  const folder = mkdtempSync(join(tmpdir(), 'entry-'));
  folders.push(folder);
  if (content !== undefined) writeFileSync(join(folder, 'PREDICTED.json'), content);
  const output = join(folder, 'out');
  const env = { MAKEFUN_BOT_DIR: folder, MAKEFUN_OUTPUT_DIR: output, SystemRoot: process.env.SystemRoot };
  const { status, stderr } = spawnSync(process.execPath, [join(ROOT, 'main.ts')], { env, encoding: 'utf8' });
  const written = join(output, 'PREDICTED.json');
  return { status, stderr, bytes: existsSync(written) ? readFileSync(written) : null };
}

test('the committed receipt is copied byte for byte, every time', () => {
  for (let i = 0; i < 2; i++) {
    const { status, stderr, bytes } = run(committed);
    assert.equal(status, 0, stderr);
    assert.ok(committed.equals(bytes));
  }
});

test('anything that is not a complete receipt is refused and nothing is written', () => {
  const changed = (edit) => {
    const value = JSON.parse(committed);
    edit(value);
    return JSON.stringify(value);
  };
  const cases = {
    missing: undefined,
    empty: '',
    'cut short': committed.subarray(0, committed.length >> 1),
    'no real nonce': changed((value) => { value.order.client_order_id = value.receipt.client_order_id = 'mf1:placeholder'; }),
    'another nonce': changed((value) => { value.order.client_order_id = `mf1:${'a'.repeat(40)}`; }),
    'another order': changed((value) => { value.order.id = 'ord_other'; }),
    'no receipt': changed((value) => { delete value.receipt; }),
    'too large': changed((value) => { value.note = 'x'.repeat(20_000); }),
  };
  for (const [label, content] of Object.entries(cases)) {
    const { status, stderr, bytes } = run(content);
    assert.equal(status, 1, `${label}: ${stderr}`);
    assert.match(stderr, /^PREDICTED\.json cannot be entered: /, label);
    assert.equal(bytes, null, label);
  }
});
