// Sandbox entrypoint: Node 22, standard library only, no network and no secrets.
//
// The grader reads one file from this repository, the signed bind receipt that ties the predicted.gg
// agent to the entry. This program checks that the committed receipt is well formed and then writes the
// very same bytes to the output folder. The live strategy in bot/ is never started from here.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE = 'PREDICTED.json';
const MAX_BYTES = 16_384;
const NONCE = /^mf1:[a-z2-7]{40}$/;

type Fields = Record<string, unknown>;

const asFields = (value: unknown): Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};

/** Every reason the receipt would be refused, or an empty list when it is sound. */
function findProblems(bytes: Buffer): string[] {
  if (bytes.length > MAX_BYTES) return [`${bytes.length} bytes is over the ${MAX_BYTES} byte limit`];
  const text = bytes.toString('utf8');
  // Decoding replaces broken sequences, so only sound UTF-8 survives the round trip unchanged.
  if (!Buffer.from(text, 'utf8').equals(bytes)) return ['not valid UTF-8'];
  let root: Fields;
  try {
    root = asFields(JSON.parse(text));
  } catch (err) {
    return [`not valid JSON: ${(err as Error).message}`];
  }
  const order = asFields(root.order);
  const receipt = asFields(root.receipt);
  const problems: string[] = [];
  if (typeof root.handle !== 'string' || root.handle === '') problems.push('handle is missing');
  if (!NONCE.test(String(order.client_order_id))) problems.push('order carries no bind nonce');
  if (order.client_order_id !== receipt.client_order_id) problems.push('order and receipt name different nonces');
  if (order.id !== receipt.order_id) problems.push('order and receipt name different orders');
  if (typeof receipt.signature !== 'string' || receipt.signature.length < 80) problems.push('receipt is not signed');
  return problems;
}

const source = join(process.env.MAKEFUN_BOT_DIR ?? '/bot', FILE);
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function refuse(reason: string): never {
  console.error(`${FILE} cannot be entered: ${reason}`);
  process.exit(1);
}

let bytes: Buffer;
try {
  bytes = readFileSync(source);
} catch (err) {
  refuse(`it could not be read (${(err as NodeJS.ErrnoException).code ?? 'unknown error'})`);
}
const problems = findProblems(bytes);
if (problems.length > 0) refuse(problems.join('; '));

mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, FILE), bytes);
console.log(`${FILE}: ${bytes.length} bytes copied unchanged`);
