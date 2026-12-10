import mysql from 'mysql2/promise';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const IDLE_TIMEOUT_MS = 240_000;
const CONNECTION_LOST_CODES = new Set(['PROTOCOL_CONNECTION_LOST', 'ECONNRESET', 'EPIPE']);
let pool: mysql.Pool | null = null;
let schemaPromise: Promise<void> | null = null;

export function getPool() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not configured');
  if (!pool) {
    pool = mysql.createPool({
      uri: process.env.DATABASE_URL,
      connectionLimit: 10,
      maxIdle: 5,
      idleTimeout: IDLE_TIMEOUT_MS,
      enableKeepAlive: true,
    });
  }
  return pool;
}

export async function query(sql: string, values: unknown[] = []): Promise<any[]> {
  const db = getPool();
  try {
    const [rows] = await db.query(sql, values as any);
    return rows as any[];
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (CONNECTION_LOST_CODES.has(code ?? '') && /^\s*(select|show)/i.test(sql)) {
      const [rows] = await db.query(sql, values as any);
      return rows as any[];
    }
    throw error;
  }
}

export async function execute(sql: string, values: unknown[] = []) {
  return getPool().query(sql, values as any);
}

export async function ensureSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const migrationPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations/001_phase1.sql');
      const migration = await readFile(migrationPath, 'utf8');
      for (const statement of migration.split(';').map(item => item.trim()).filter(Boolean)) {
        await execute(statement);
      }
      console.log('[Database] Phase 1 schema is ready');
    })().catch(error => {
      schemaPromise = null;
      throw error;
    });
  }
  return schemaPromise;
}

export async function closePool() {
  if (pool) await pool.end();
  pool = null;
  schemaPromise = null;
}
