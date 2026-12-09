/**
 * Database migrations (DB-03, decision E7). Works like migrate-mongo (changelog collection, lock,
 * up / down / status), but migrations are TypeScript modules listed in `src/migrations/index.ts`,
 * so they are type-checked and bundled with the API build.
 *
 * Rules for writing a migration:
 * - Use the raw driver `db` (not Mongoose models): a migration must keep working after models change.
 * - Make `up` safe to run again (upserts with `$setOnInsert`, `createIndex`), in case a run stops
 *   halfway. `down` undoes `up` where that is possible.
 * - Never edit a migration that has run anywhere; add a new one.
 */
import { hostname } from 'node:os';

import type { ClientSession, Db, MongoClient } from 'mongodb';
import type { Model } from 'mongoose';

import { logger } from '@/lib/logger';

export interface MigrationContext {
  db: Db;
  client: MongoClient;
  /** Session for multi-document transactions (optional to use). */
  session: ClientSession;
}

export interface Migration {
  /** `YYYYMMDD-NNN-short-name`. Sorted by name, so the date prefix sets the order. */
  name: string;
  up(context: MigrationContext): Promise<void>;
  down?(context: MigrationContext): Promise<void>;
}

export const CHANGELOG_COLLECTION = 'migrations';
export const LOCK_COLLECTION = 'migrationLocks';
const LOCK_ID = 'migrate';
/** A crashed run leaves its lock; MongoDB deletes it after this many seconds. */
const LOCK_TTL_SECONDS = 10 * 60;
export const MIGRATION_NAME_PATTERN = /^\d{8}-\d{3}-[a-z0-9-]+$/;

interface ChangelogEntry {
  _id: string;
  appliedAt: Date;
  durationMs: number;
}

interface LockDocument {
  _id: string;
  lockedAt: Date;
  host: string;
}

export interface MigrationStatus {
  name: string;
  appliedAt: Date | null;
}

export class MigrationLockedError extends Error {
  constructor(since: Date) {
    super(
      `Another migration run holds the lock (since ${since.toISOString()}). ` +
        `If no run is active, it expires by itself after ${LOCK_TTL_SECONDS / 60} minutes.`,
    );
    this.name = 'MigrationLockedError';
  }
}

/** Throws if names are malformed, duplicated or out of order. */
export function validateMigrations(migrations: readonly Migration[]): void {
  const seen = new Set<string>();
  let previous = '';
  for (const { name } of migrations) {
    if (!MIGRATION_NAME_PATTERN.test(name)) throw new Error(`Bad migration name: ${name}`);
    if (seen.has(name)) throw new Error(`Duplicate migration: ${name}`);
    if (name < previous) throw new Error(`Migration out of order: ${name} comes after ${previous}`);
    seen.add(name);
    previous = name;
  }
}

export class Migrator {
  constructor(
    private readonly db: Db,
    private readonly client: MongoClient,
    private readonly migrations: readonly Migration[],
  ) {
    validateMigrations(migrations);
  }

  private get changelog() {
    return this.db.collection<ChangelogEntry>(CHANGELOG_COLLECTION);
  }

  private get locks() {
    return this.db.collection<LockDocument>(LOCK_COLLECTION);
  }

  async status(): Promise<MigrationStatus[]> {
    const applied = new Map(
      (await this.changelog.find().toArray()).map((entry) => [entry._id, entry.appliedAt]),
    );
    return this.migrations.map(({ name }) => ({ name, appliedAt: applied.get(name) ?? null }));
  }

  /** Runs every pending migration in order. Returns the names that ran. */
  async up(): Promise<string[]> {
    return this.withLock(async () => {
      const pending = (await this.status()).filter((item) => !item.appliedAt);
      const ran: string[] = [];
      for (const { name } of pending) {
        const migration = this.migrations.find((item) => item.name === name)!;
        const started = Date.now();
        logger.info({ migration: name }, 'migration up: start');
        await this.run(migration, 'up');
        const durationMs = Date.now() - started;
        await this.changelog.insertOne({ _id: name, appliedAt: new Date(), durationMs });
        logger.info({ migration: name, durationMs }, 'migration up: done');
        ran.push(name);
      }
      return ran;
    });
  }

  /** Rolls back the last `steps` applied migrations (newest first). Returns the names rolled back. */
  async down(steps = 1): Promise<string[]> {
    return this.withLock(async () => {
      const applied = (await this.status()).filter((item) => item.appliedAt).reverse();
      const rolledBack: string[] = [];
      for (const { name } of applied.slice(0, steps)) {
        const migration = this.migrations.find((item) => item.name === name)!;
        if (!migration.down) throw new Error(`Migration ${name} has no down step`);
        logger.info({ migration: name }, 'migration down: start');
        await this.run(migration, 'down');
        await this.changelog.deleteOne({ _id: name });
        logger.info({ migration: name }, 'migration down: done');
        rolledBack.push(name);
      }
      return rolledBack;
    });
  }

  private async run(migration: Migration, direction: 'up' | 'down'): Promise<void> {
    const session = this.client.startSession();
    try {
      await migration[direction]!({ db: this.db, client: this.client, session });
    } catch (error) {
      throw new Error(`Migration ${migration.name} ${direction} failed`, { cause: error });
    } finally {
      await session.endSession();
    }
  }

  private async withLock<T>(work: () => Promise<T>): Promise<T> {
    await this.locks.createIndex({ lockedAt: 1 }, { expireAfterSeconds: LOCK_TTL_SECONDS });
    try {
      await this.locks.insertOne({
        _id: LOCK_ID,
        lockedAt: new Date(),
        host: hostname(),
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        const lock = await this.locks.findOne({ _id: LOCK_ID });
        throw new MigrationLockedError(lock?.lockedAt ?? new Date());
      }
      throw error;
    }
    try {
      return await work();
    } finally {
      await this.locks.deleteOne({ _id: LOCK_ID });
    }
  }
}

export interface IndexReport {
  collection: string;
  /** Declared in the model but missing in the database (created now). */
  created: string[];
  /** In the database but no longer declared. Logged only; drop them in a migration on purpose. */
  extra: string[];
}

/**
 * Creates every declared index that is missing (decision E8). Never drops indexes: an index that
 * is no longer declared is reported, so removing one is always a deliberate migration.
 */
export async function ensureIndexes(models: readonly Model<never>[]): Promise<IndexReport[]> {
  const reports: IndexReport[] = [];
  for (const model of models) {
    // Wait for Mongoose's own start-up work (autoCreate / autoIndex locally), so the diff below
    // is not racing it.
    await model.init();
    await model.createCollection();
    const diff = await model.diffIndexes();
    const created = diff.toCreate.map((spec) => JSON.stringify(spec));
    if (created.length) await model.createIndexes();
    const extra = diff.toDrop.map(String);
    if (extra.length) {
      logger.warn(
        { collection: model.collection.name, indexes: extra },
        'indexes in the database that no model declares (not dropped)',
      );
    }
    reports.push({ collection: model.collection.name, created, extra });
  }
  return reports;
}
