/** Writes a new migration file and adds it to src/migrations/index.ts (local development only). */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { istDayKey } from '@adspherio/shared';

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

function toCamel(slug: string): string {
  return slug.replace(/-([a-z0-9])/g, (_, char: string) => char.toUpperCase());
}

export async function createMigrationFile(rawName: string, now = new Date()): Promise<string> {
  const slug = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) throw new Error('Give a name, for example: db:migrate create add-site-language');
  const day = istDayKey(now).replaceAll('-', '');
  const files = await readdir(MIGRATIONS_DIR);
  const sameDay = files.filter((file) => file.startsWith(`${day}-`)).length;
  const name = `${day}-${String(sameDay + 1).padStart(3, '0')}-${slug}`;
  const exportName = toCamel(slug);

  await writeFile(
    `${MIGRATIONS_DIR}${name}.ts`,
    `import type { Migration } from '@/db/migrator';

/** TODO: say what this migration changes and why. */
export const ${exportName}: Migration = {
  name: '${name}',
  async up({ db }) {
    // Use the raw driver; make it safe to run twice.
    void db;
  },
  async down({ db }) {
    void db;
  },
};
`,
    { flag: 'wx' },
  );

  const indexPath = `${MIGRATIONS_DIR}index.ts`;
  const index = await readFile(indexPath, 'utf8');
  const withImport = index.replace(
    /(import \{ \w+ \} from '\.\/[^']+';\n)(?!import \{ \w+ \} from '\.\/)/,
    `$1import { ${exportName} } from './${name}';\n`,
  );
  const updated = withImport.replace(
    /(\[[^\]]*?)(\s*)\];/,
    (_, list: string) => `${list.replace(/,?\s*$/, '')}, ${exportName}];`,
  );
  await writeFile(indexPath, updated);
  return `src/migrations/${name}.ts`;
}
