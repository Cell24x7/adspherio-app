/**
 * Writes the SDK contract v1 (SDK-01, plan 15 C2, C3) to `sdks/contract/v1`: JSON Schemas from
 * `src/schemas/sdk.ts` and the test vectors. Run after changing the contract, and commit the files:
 *   pnpm --filter @adspherio/shared sdk:contract
 * The drift test (`sdkContract.test.ts`) fails when the committed files differ.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSdkContractFiles } from './sdkContract';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
for (const [path, content] of await buildSdkContractFiles()) {
  const target = resolve(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
  process.stdout.write(`${path}\n`);
}
