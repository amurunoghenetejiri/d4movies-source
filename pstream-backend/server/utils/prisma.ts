import { config as loadDotenv } from 'dotenv';

loadDotenv();

import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/client';
import { scopedLogger } from './logger';

const log = scopedLogger('prisma-init');

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
  pool: Pool | undefined;
};

const isSupabase = process.env.DB_PROVIDER === 'supabase';

const resolvedConnectionString = isSupabase
  ? (process.env.DATABASE_URL_SUPABASE ?? process.env.DATABASE_URL)
  : process.env.DATABASE_URL;

try {
  const parsed = resolvedConnectionString ? new URL(resolvedConnectionString) : null;
  log.info('Resolved database connection target', {
    evt: 'db_target',
    dbProvider: process.env.DB_PROVIDER ?? '(unset)',
    usingSupabasePoolerVar: isSupabase && Boolean(process.env.DATABASE_URL_SUPABASE),
    host: parsed?.hostname ?? '(unparseable)',
    port: parsed?.port || '(default)',
  });
} catch (err) {
  log.warn('Could not parse resolved DB connection string for diagnostics', {
    evt: 'db_target_parse_error',
    error: err instanceof Error ? err.message : String(err),
  });
}

const pool =
  globalForPrisma.pool ||
  new Pool({
    connectionString: resolvedConnectionString,
    max: isSupabase ? 10 : 30,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 300000,
  });

const adapter = new PrismaPg(pool);

export const prisma = globalForPrisma.prisma || new PrismaClient({ adapter });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
  globalForPrisma.pool = pool;
}

export { pool };
