/**
 * Creates the first super admin (DB-03).
 *   Local:      pnpm --filter @adspherio/api db:seed:admin --email you@example.com
 *   Production: node dist/seed-admin.js --email you@example.com   (in the Render shell)
 * Email: --email or SEED_ADMIN_EMAIL. Password: SEED_ADMIN_PASSWORD, or typed at a hidden prompt.
 * The password is never printed or logged.
 */
import './instrument';

import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

import { env } from '@/config/env';
import { connectDb, disconnectDb } from '@/lib/db';
import { logger } from '@/lib/logger';
import { SeedRefusedError, seedSuperAdmin } from '@/seeds/superAdmin';

function prompt(question: string, hidden: boolean): Promise<string> {
  if (!process.stdin.isTTY) {
    return Promise.reject(new Error('No terminal to ask in. Set SEED_ADMIN_PASSWORD instead.'));
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    // Echo nothing while the password is typed.
    (rl as unknown as { _writeToOutput: (text: string) => void })._writeToOutput = (text) => {
      if (text.startsWith(question)) process.stdout.write(question);
    };
  }
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { email: { type: 'string' }, name: { type: 'string' } },
    strict: true,
  });
  const email = values.email ?? env.SEED_ADMIN_EMAIL ?? (await prompt('Admin email: ', false));
  let password = env.SEED_ADMIN_PASSWORD;
  if (!password) {
    password = await prompt('Password (min 8, a letter and a number): ', true);
    const again = await prompt('Repeat password: ', true);
    if (again !== password) throw new SeedRefusedError('Passwords do not match.');
  }

  await connectDb(env.MONGODB_URI, 5);
  const admin = await seedSuperAdmin({ email, password, name: values.name });
  logger.info(
    { email: admin.email, id: admin.id },
    'super admin created; set up 2FA at first login',
  );
}

main()
  .then(async () => {
    await disconnectDb();
    process.exit(0);
  })
  .catch(async (error: unknown) => {
    if (error instanceof SeedRefusedError) logger.warn(error.message);
    else logger.error({ err: error }, 'seed admin failed');
    await disconnectDb().catch(() => undefined);
    process.exit(1);
  });
