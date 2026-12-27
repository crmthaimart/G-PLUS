import crypto from 'crypto';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import zlib from 'zlib';
import type Database from 'better-sqlite3';
import type * as PgTypes from 'pg';
import {
  AlertChannelConfig,
  AlertLog,
  FbGroup,
  FbPost,
  IngestionRun,
  KeywordRule,
  MenuKey,
  PermissionLevel,
  PipelineSettings,
  RolePermissionMap,
  SyncRequest,
  UserAccount,
  UserRole,
} from '../src/types.js';
import { DEFAULT_AUTO_REPAIR_SETTINGS, normalizeAutoRepairSettings } from './autoRepair.js';

type SqliteConstructor = typeof Database;
let sqliteChecked = false;
let sqliteCtor: SqliteConstructor | null = null;
let sqliteRuntimeDisabled = false;

function loadSqliteConstructor(): SqliteConstructor | null {
  if (sqliteRuntimeDisabled) return null;
  if (IS_SERVERLESS && process.env.GPLUS_FORCE_SQLITE !== '1') {
    sqliteRuntimeDisabled = true;
    return null;
  }
  if (sqliteChecked) return sqliteCtor;
  sqliteChecked = true;
  try {
    let req: NodeRequire | null = null;
    try {
      const metaUrl = import.meta?.url;
      if (typeof metaUrl === 'string' && metaUrl) {
        req = createRequire(metaUrl);
      }
    } catch {
      // fall through to global require in CJS bundles
    }
    if (!req && typeof require === 'function') {
      req = require;
    }
    if (!req) {
      sqliteRuntimeDisabled = true;
      return null;
    }
    const mod = req('better-sqlite3') as SqliteConstructor & { default?: SqliteConstructor };
    sqliteCtor = (mod?.default || mod) as SqliteConstructor;
    return sqliteCtor;
  } catch (err) {
    console.warn(
      '[G-PLUS] better-sqlite3 unavailable in this runtime, falling back to JSON/remote storage:',
      err instanceof Error ? err.message : String(err)
    );
    sqliteRuntimeDisabled = true;
    sqliteCtor = null;
    return null;
  }
}

export interface StoredUser extends UserAccount {
  passwordHash: string;
}

export interface GPlusDatabase {
  users: StoredUser[];
  rolePermissions: Record<UserRole, RolePermissionMap>;
  groups: FbGroup[];
  posts: FbPost[];
  keywords: KeywordRule[];
  alertChannels: AlertChannelConfig[];
  alertLogs: AlertLog[];
  sentAlertKeys?: string[];
  syncRequests?: SyncRequest[];
  ingestionRuns: IngestionRun[];
  settings: PipelineSettings;
  sessionSigningKey?: string;
}

export type StorageDriverType = 'postgres' | 'upstash_kv' | 'sqlite';

export interface PersistenceDiagnostics {
  storageDriver: StorageDriverType;
  isServerless: boolean;
  remoteDbConfigured: boolean;
  serverlessNoRemoteDb: boolean;
  storageMode: 'remote_postgres' | 'remote_kv' | 'custom_path' | 'local_sqlite' | 'ephemeral_tmp';
  envAdminConfigured: boolean;
  envAdminEmail: string | null;
  envUsersSeedConfigured: boolean;
  seedUserCount: number;
  totalUserCount: number;
  outOfSyncUsers: boolean;
  envExtensionTokenConfigured: boolean;
  envSessionSecretConfigured: boolean;
}

const VALID_MENU_KEYS: MenuKey[] = [
  'dashboard',
  'new_comments',
  'watchlist',
  'sync_requests',
  'trends',
  'insights',
  'monitor',
  'groups',
  'keywords',
  'alerts',
  'extension',
  'docs',
  'users',
];
const VALID_PERMISSION_LEVELS: PermissionLevel[] = ['edit', 'view', 'hidden'];
const SCRYPT_HASH_REGEX = /^[0-9a-f]{32}:[0-9a-f]{128}$/i;
const KV_STATE_KEY = 'gplus:app_state:main';
const KV_VER_KEY = 'gplus:app_state:ver';
const GZIP_PAYLOAD_PREFIX = 'gz:';

export const POST_RETENTION_DAYS = 14;
export const POST_RETENTION_MS = POST_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export function isPostExpiredByRetention(
  postedAt: string | null | undefined,
  scrapedAt?: string | null,
  nowMs = Date.now(),
  retentionDays = POST_RETENTION_DAYS
): boolean {
  const cutoffMs = nowMs - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
  const postedMs = postedAt ? Date.parse(postedAt) : NaN;
  if (!Number.isNaN(postedMs) && postedMs > 0) {
    return postedMs < cutoffMs;
  }
  const scrapedMs = scrapedAt ? Date.parse(scrapedAt) : NaN;
  if (!Number.isNaN(scrapedMs) && scrapedMs > 0) {
    return scrapedMs < cutoffMs;
  }
  return false;
}

export function pruneExpiredPosts(
  db: GPlusDatabase,
  nowMs = Date.now(),
  retentionDays = POST_RETENTION_DAYS
): number {
  if (!Array.isArray(db.posts) || db.posts.length === 0) return 0;
  const before = db.posts.length;
  db.posts = db.posts.filter(
    (post) => !isPostExpiredByRetention(post.postedAt, post.scrapedAt, nowMs, retentionDays)
  );
  return before - db.posts.length;
}

const SEED_DATA_DIR = path.resolve(process.cwd(), 'data');
const SEED_DB_FILE = path.join(SEED_DATA_DIR, 'gplus-db.json');
const TMP_DATA_DIR = path.join('/tmp', 'gplus-data');

export const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME
);

let activeDataDir = IS_SERVERLESS ? TMP_DATA_DIR : SEED_DATA_DIR;

function resolveDbFile(): string {
  if (process.env.GPLUS_DB_PATH) {
    return path.resolve(process.env.GPLUS_DB_PATH);
  }
  const dataDir = process.env.GPLUS_DATA_DIR
    ? path.resolve(process.env.GPLUS_DATA_DIR)
    : activeDataDir;
  return path.join(dataDir, 'gplus.db');
}

let activeDbFile = resolveDbFile();

const SESSION_SECRET_FILE = '.session-secret';
let cachedSessionSecret: string | null = null;

let dbInstance: Database.Database | null = null;
let cachedDb: GPlusDatabase | null = null;
let pgPool: PgTypes.Pool | null = null;
let pgSchemaReady = false;
let pgForceNoSsl = false;
let inFlightPgSchema: Promise<void> | null = null;
let inFlightRemoteSync: Promise<GPlusDatabase> | null = null;
let lastRemoteSyncAt = 0;
let lastRemoteVersionTag: string | null = null;
let pendingRemoteSave: Promise<void> | null = null;
let remoteWriteChain: Promise<void> = Promise.resolve();

function getPostgresConnectionUrl(): string {
  const candidates = [
    process.env.POSTGRES_URL,
    process.env.POSTGRES_PRISMA_URL,
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL_NON_POOLING,
  ];
  for (const raw of candidates) {
    const trimmed = String(raw || '').trim();
    if (/^postgres(ql)?:\/\//i.test(trimmed)) {
      return trimmed;
    }
  }
  return '';
}

function getKvConfig(): { url: string; token: string } | null {
  const url = String(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const token = String(
    process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || ''
  ).trim();
  if (/^https?:\/\//i.test(url) && token.length > 0) {
    return { url, token };
  }
  return null;
}

export function getActiveStorageDriver(): StorageDriverType {
  if (getPostgresConnectionUrl()) return 'postgres';
  if (getKvConfig()) return 'upstash_kv';
  return 'sqlite';
}

export function isRemoteDbConfigured(): boolean {
  return getActiveStorageDriver() !== 'sqlite';
}

async function resetPgPool(): Promise<void> {
  const prev = pgPool;
  pgPool = null;
  pgSchemaReady = false;
  inFlightPgSchema = null;
  if (prev) {
    try {
      await prev.end();
    } catch {
      // ignore pool close errors
    }
  }
}

export function isTransientDbError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '').toUpperCase()
      : '';
  const name = err instanceof Error ? err.name : '';
  return (
    name === 'AbortError' ||
    msg.includes('timeout exceeded when trying to connect') ||
    msg.includes('query read timeout') ||
    msg.includes('statement timeout') ||
    msg.includes('canceling statement due to statement timeout') ||
    msg.includes('connection terminated') ||
    msg.includes('connection ended') ||
    msg.includes('terminating connection') ||
    msg.includes('connection loss') ||
    msg.includes('cannot use a pool after calling end') ||
    msg.includes('client has encountered a connection error') ||
    msg.includes('does not support ssl') ||
    msg.includes('socket hang up') ||
    msg.includes('read econnreset') ||
    msg.includes('network error') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('etimedout') ||
    msg.includes('epipe') ||
    msg.includes('kv read failed with http 5') ||
    msg.includes('kv write failed with http 5') ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === '57014' ||
    code === '53300' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    code === '08001' ||
    code === '08004' ||
    code === '08006' ||
    code === '08003' ||
    code === '08000'
  );
}

function isTransientPgError(err: unknown): boolean {
  return isTransientDbError(err);
}

function isUndefinedTableError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '').toUpperCase()
      : '';
  return code === '42P01' || msg.includes('does not exist');
}

async function getPgPool(): Promise<PgTypes.Pool> {
  if (pgPool) return pgPool;
  const pgMod = (await import('pg')) as unknown as {
    Pool?: typeof PgTypes.Pool;
    default?: { Pool?: typeof PgTypes.Pool };
  };
  const PgPool = pgMod.Pool || pgMod.default?.Pool;
  if (!PgPool) {
    throw new Error('pg Pool constructor could not be loaded');
  }

  const rawConnectionString = getPostgresConnectionUrl();
  const isLocal =
    pgForceNoSsl ||
    rawConnectionString.includes('localhost') ||
    rawConnectionString.includes('127.0.0.1') ||
    rawConnectionString.includes('::1') ||
    rawConnectionString.includes('/cloudsql/') ||
    /[?&]sslmode=disable(?:&|$)/i.test(rawConnectionString) ||
    /[?&]ssl=(?:false|0)(?:&|$)/i.test(rawConnectionString);

  // pg@8.x / pg-connection-string treats ?sslmode=require as verify-full and overwrites pool ssl config.
  // Strip ssl query params so our explicit ssl setting is respected for Supabase/Vercel/Neon poolers.
  let cleanedConnectionString = rawConnectionString;
  try {
    const parsedUrl = new URL(rawConnectionString);
    parsedUrl.searchParams.delete('sslmode');
    parsedUrl.searchParams.delete('uselibpqcompat');
    parsedUrl.searchParams.delete('sslrootcert');
    parsedUrl.searchParams.delete('ssl');
    cleanedConnectionString = parsedUrl.toString();
  } catch {
    cleanedConnectionString = rawConnectionString
      .replace(/([?&])(?:sslmode|uselibpqcompat|sslrootcert|ssl)=[^&]*&?/gi, '$1')
      .replace(/[?&]$/, '');
  }

  pgPool = new PgPool({
    connectionString: cleanedConnectionString,
    max: IS_SERVERLESS ? 4 : 8,
    connectionTimeoutMillis: IS_SERVERLESS ? 8000 : 12000,
    idleTimeoutMillis: IS_SERVERLESS ? 2000 : 15000,
    allowExitOnIdle: IS_SERVERLESS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 5000,
    statement_timeout: IS_SERVERLESS ? 22000 : 40000,
    query_timeout: IS_SERVERLESS ? 25000 : 45000,
    ssl: isLocal ? false : { rejectUnauthorized: false },
  });
  pgPool.on('error', (err) => {
    console.error('[G-PLUS] Postgres pool error:', err.message);
    pgPool = null;
    pgSchemaReady = false;
    inFlightPgSchema = null;
  });
  return pgPool;
}

async function ensurePgTable(pool: PgTypes.Pool): Promise<void> {
  if (pgSchemaReady) return;
  if (inFlightPgSchema) {
    await inFlightPgSchema;
    return;
  }
  inFlightPgSchema = (async () => {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS gplus_app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    );
    pgSchemaReady = true;
  })().finally(() => {
    inFlightPgSchema = null;
  });
  await inFlightPgSchema;
}

async function withPgRetry<T>(opName: string, fn: (pool: PgTypes.Pool) => Promise<T>): Promise<T> {
  const maxAttempts = IS_SERVERLESS ? 2 : 3;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const pool = await getPgPool();
      return await fn(pool);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (/does not support ssl/i.test(msg)) {
        pgForceNoSsl = true;
      }
      if (attempt < maxAttempts && isTransientPgError(err)) {
        console.warn(`[G-PLUS] Postgres ${opName} retry (${attempt}/${maxAttempts}) after error: ${msg}`);
        await resetPgPool();
        await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
        continue;
      }
      if (isTransientPgError(err)) {
        await resetPgPool();
      }
      throw err;
    }
  }
  throw lastErr;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 20000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function kvCommand<T = unknown>(kv: { url: string; token: string }, args: unknown[], opLabel: string): Promise<T> {
  const maxAttempts = IS_SERVERLESS ? 2 : 3;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchWithTimeout(
        kv.url,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${kv.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(args),
        },
        20000
      );
      if (!res.ok) {
        const err = new Error(`KV ${opLabel} failed with HTTP ${res.status}`);
        if (attempt < maxAttempts && (res.status >= 500 || res.status === 429)) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 250 * attempt));
          continue;
        }
        throw err;
      }
      const data = (await res.json()) as { result?: T };
      return data?.result as T;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && isTransientDbError(err)) {
        await new Promise((r) => setTimeout(r, 250 * attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export function serializeRemotePayload(db: GPlusDatabase): string {
  const json = JSON.stringify(db);
  if (json.length > 4096) {
    try {
      const compressed = zlib.gzipSync(Buffer.from(json, 'utf8'), { level: 6 }).toString('base64');
      if (compressed.length + GZIP_PAYLOAD_PREFIX.length < json.length) {
        return `${GZIP_PAYLOAD_PREFIX}${compressed}`;
      }
    } catch {
      // fall back to uncompressed JSON
    }
  }
  return json;
}

export function deserializeRemotePayload(raw: string): Partial<GPlusDatabase> | null {
  if (!raw || typeof raw !== 'string') return null;
  if (raw.startsWith(GZIP_PAYLOAD_PREFIX)) {
    const b64 = raw.slice(GZIP_PAYLOAD_PREFIX.length);
    const json = zlib.gunzipSync(Buffer.from(b64, 'base64')).toString('utf8');
    return JSON.parse(json) as Partial<GPlusDatabase>;
  }
  return JSON.parse(raw) as Partial<GPlusDatabase>;
}

type RemoteReadResult =
  | { status: 'unchanged' }
  | { status: 'empty' }
  | { status: 'data'; data: Partial<GPlusDatabase>; versionTag: string | null };

async function readRemoteStateRaw(knownVersionTag: string | null): Promise<RemoteReadResult> {
  const driver = getActiveStorageDriver();
  if (driver === 'postgres') {
    return withPgRetry('read', async (pool) => {
      const queryState = async (): Promise<RemoteReadResult> => {
        if (knownVersionTag && cachedDb) {
          const verRes = await pool.query<{ updated_at: string }>(
            'SELECT updated_at FROM gplus_app_state WHERE key = $1 LIMIT 1',
            ['main']
          );
          const remoteTag = verRes.rows[0]?.updated_at;
          if (!remoteTag) return { status: 'empty' };
          if (remoteTag === knownVersionTag) {
            return { status: 'unchanged' };
          }
        }
        const res = await pool.query<{ value: string; updated_at: string }>(
          'SELECT value, updated_at FROM gplus_app_state WHERE key = $1 LIMIT 1',
          ['main']
        );
        pgSchemaReady = true;
        const row = res.rows[0];
        if (!row?.value) return { status: 'empty' };
        const parsed = deserializeRemotePayload(row.value);
        if (!parsed) return { status: 'empty' };
        return { status: 'data', data: parsed, versionTag: row.updated_at || null };
      };

      try {
        return await queryState();
      } catch (err) {
        if (isUndefinedTableError(err)) {
          await ensurePgTable(pool);
          return await queryState();
        }
        throw err;
      }
    });
  }

  if (driver === 'upstash_kv') {
    const kv = getKvConfig();
    if (!kv) return { status: 'empty' };
    let remoteTag: string | null = null;
    if (knownVersionTag && cachedDb) {
      const verVal = await kvCommand<string | null>(kv, ['GET', KV_VER_KEY], 'read').catch(() => null);
      if (typeof verVal === 'string' && verVal === knownVersionTag) {
        return { status: 'unchanged' };
      }
      remoteTag = typeof verVal === 'string' ? verVal : null;
    }
    const raw = await kvCommand<string | null>(kv, ['GET', KV_STATE_KEY], 'read');
    if (!raw) return { status: 'empty' };
    const parsed = deserializeRemotePayload(raw);
    if (!parsed) return { status: 'empty' };
    if (!remoteTag) {
      remoteTag = await kvCommand<string | null>(kv, ['GET', KV_VER_KEY], 'read').catch(() => null);
    }
    return { status: 'data', data: parsed, versionTag: typeof remoteTag === 'string' ? remoteTag : null };
  }

  return { status: 'empty' };
}

async function writeRemoteStateRaw(db: GPlusDatabase): Promise<void> {
  const driver = getActiveStorageDriver();
  const serialized = serializeRemotePayload(db);
  const versionTag = `${new Date().toISOString()}#${crypto.randomBytes(4).toString('hex')}`;

  if (driver === 'postgres') {
    await withPgRetry('write', async (pool) => {
      const execWrite = async () => {
        await pool.query(
          `INSERT INTO gplus_app_state (key, value, updated_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (key) DO UPDATE SET
             value = EXCLUDED.value,
             updated_at = EXCLUDED.updated_at`,
          ['main', serialized, versionTag]
        );
        pgSchemaReady = true;
      };
      try {
        await execWrite();
      } catch (err) {
        if (isUndefinedTableError(err)) {
          await ensurePgTable(pool);
          await execWrite();
          return;
        }
        throw err;
      }
    });
    lastRemoteVersionTag = versionTag;
    lastRemoteSyncAt = Date.now();
    return;
  }

  if (driver === 'upstash_kv') {
    const kv = getKvConfig();
    if (!kv) return;
    await kvCommand(kv, ['SET', KV_STATE_KEY, serialized], 'write');
    await kvCommand(kv, ['SET', KV_VER_KEY, versionTag], 'write').catch(() => {});
    lastRemoteVersionTag = versionTag;
    lastRemoteSyncAt = Date.now();
  }
}

function enqueueRemoteWrite(db: GPlusDatabase): Promise<void> {
  const nextWrite = remoteWriteChain
    .catch(() => {
      // keep chain alive even if an earlier background write failed
    })
    .then(() => writeRemoteStateRaw(db));
  remoteWriteChain = nextWrite.catch(() => {});
  pendingRemoteSave = nextWrite;
  return nextWrite;
}

function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function switchToTmpStorage() {
  activeDataDir = TMP_DATA_DIR;
  activeDbFile = path.join(TMP_DATA_DIR, 'gplus.db');
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    dbInstance = null;
  }
}

function getJsonFallbackFile(): string {
  return path.join(path.dirname(activeDbFile), 'gplus-state.json');
}

function readJsonFallbackFile(): Partial<GPlusDatabase> | null {
  try {
    const file = getJsonFallbackFile();
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw) as Partial<GPlusDatabase>;
  } catch {
    return null;
  }
}

function writeJsonFallbackFile(db: GPlusDatabase): void {
  try {
    const file = getJsonFallbackFile();
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify(db), 'utf8');
  } catch {
    // keep in-memory cache if filesystem is completely read-only
  }
}

function openDb(): Database.Database | null {
  if (dbInstance) return dbInstance;
  const SqliteDb = loadSqliteConstructor();
  if (!SqliteDb) return null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      ensureDir(path.dirname(activeDbFile));
      const db = new SqliteDb(activeDbFile, { timeout: 5000 });
      db.pragma('journal_mode = WAL');
      db.pragma('foreign_keys = ON');
      db.exec(
        `CREATE TABLE IF NOT EXISTS app_state (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`
      );
      dbInstance = db;
      return db;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (
        attempt === 0 &&
        activeDataDir !== TMP_DATA_DIR &&
        (code === 'SQLITE_CANTOPEN' ||
          code === 'EACCES' ||
          code === 'EPERM' ||
          code === 'EROFS' ||
          code === 'ENOENT')
      ) {
        switchToTmpStorage();
        continue;
      }
      console.warn(
        '[G-PLUS] SQLite open failed, switching to JSON fallback:',
        err instanceof Error ? err.message : String(err)
      );
      sqliteRuntimeDisabled = true;
      return null;
    }
  }

  return null;
}

export function getOrCreateSessionSecret(): string {
  if (cachedDb?.sessionSigningKey && cachedDb.sessionSigningKey.length >= 32) {
    return cachedDb.sessionSigningKey;
  }
  if (cachedSessionSecret) return cachedSessionSecret;

  const secretPath = path.join(activeDataDir, SESSION_SECRET_FILE);
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) {
        cachedSessionSecret = existing;
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    ensureDir(activeDataDir);
    fs.writeFileSync(secretPath, generated, { encoding: 'utf8', mode: 0o600 });
    cachedSessionSecret = generated;
    return generated;
  } catch {
    cachedSessionSecret = crypto.randomBytes(32).toString('hex');
    return cachedSessionSecret;
  }
}

export const DEFAULT_ROLE_PERMISSIONS: Record<UserRole, RolePermissionMap> = {
  admin: {
    dashboard: 'edit',
    new_comments: 'edit',
    watchlist: 'edit',
    sync_requests: 'edit',
    trends: 'edit',
    insights: 'edit',
    monitor: 'edit',
    groups: 'edit',
    keywords: 'edit',
    alerts: 'edit',
    extension: 'edit',
    docs: 'edit',
    users: 'edit',
  },
  viewer: {
    dashboard: 'view',
    new_comments: 'view',
    watchlist: 'view',
    sync_requests: 'view',
    trends: 'view',
    insights: 'view',
    monitor: 'view',
    groups: 'view',
    keywords: 'view',
    alerts: 'view',
    extension: 'hidden',
    docs: 'view',
    users: 'hidden',
  },
};

export function isValidScryptHash(value: unknown): value is string {
  return typeof value === 'string' && SCRYPT_HASH_REGEX.test(value.trim());
}

export function sanitizeStoredUser(raw: unknown): StoredUser | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim().slice(0, 120) : '';
  const name = typeof item.name === 'string' ? item.name.trim().slice(0, 120) : '';
  const email = typeof item.email === 'string' ? item.email.trim().toLowerCase().slice(0, 200) : '';
  const role: UserRole = item.role === 'admin' ? 'admin' : item.role === 'viewer' ? 'viewer' : 'viewer';
  const passwordHash = typeof item.passwordHash === 'string' ? item.passwordHash.trim() : '';

  if (!id || !name || !email || !email.includes('@') || !isValidScryptHash(passwordHash)) {
    return null;
  }
  const createdAt =
    typeof item.createdAt === 'string' && !Number.isNaN(Date.parse(item.createdAt))
      ? new Date(item.createdAt).toISOString()
      : new Date().toISOString();
  const lastLoginAt =
    typeof item.lastLoginAt === 'string' && !Number.isNaN(Date.parse(item.lastLoginAt))
      ? new Date(item.lastLoginAt).toISOString()
      : null;

  return {
    id,
    name,
    email,
    role,
    isActive: typeof item.isActive === 'boolean' ? item.isActive : true,
    passwordHash,
    createdAt,
    lastLoginAt,
  };
}

export function sanitizeRolePermissions(
  raw: unknown,
  fallback: Record<UserRole, RolePermissionMap> = DEFAULT_ROLE_PERMISSIONS
): Record<UserRole, RolePermissionMap> {
  const next: Record<UserRole, RolePermissionMap> = {
    admin: { ...fallback.admin, users: 'edit' },
    viewer: { ...fallback.viewer },
  };
  if (!raw || typeof raw !== 'object') return next;
  const obj = raw as Record<string, unknown>;
  for (const role of ['admin', 'viewer'] as UserRole[]) {
    const patch = obj[role];
    if (!patch || typeof patch !== 'object') continue;
    for (const menu of VALID_MENU_KEYS) {
      const level = (patch as Record<string, unknown>)[menu];
      if (typeof level === 'string' && VALID_PERMISSION_LEVELS.includes(level as PermissionLevel)) {
        next[role][menu] = role === 'admin' && menu === 'users' ? 'edit' : (level as PermissionLevel);
      }
    }
  }
  next.admin.users = 'edit';
  return next;
}

export interface ParsedUsersSeed {
  users: StoredUser[];
  rolePermissions: Record<UserRole, RolePermissionMap> | null;
}

export function parseUsersSeedPayload(rawInput: string): ParsedUsersSeed | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const candidates: string[] = [];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    candidates.push(trimmed);
  } else {
    try {
      candidates.push(Buffer.from(trimmed, 'base64url').toString('utf8'));
    } catch {
      // ignore
    }
    try {
      candidates.push(Buffer.from(trimmed, 'base64').toString('utf8'));
    } catch {
      // ignore
    }
  }

  for (const jsonText of candidates) {
    try {
      const parsed = JSON.parse(jsonText) as unknown;
      const rawUsers = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { users?: unknown }).users)
          ? (parsed as { users: unknown[] }).users
          : null;
      if (!rawUsers) continue;

      const users: StoredUser[] = [];
      const seenEmails = new Set<string>();
      for (const item of rawUsers) {
        const clean = sanitizeStoredUser(item);
        if (!clean || seenEmails.has(clean.email)) continue;
        seenEmails.add(clean.email);
        users.push(clean);
      }

      const rolePermissions =
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed as { rolePermissions?: unknown }).rolePermissions
          ? sanitizeRolePermissions((parsed as { rolePermissions?: unknown }).rolePermissions)
          : null;

      return { users, rolePermissions };
    } catch {
      // try next candidate
    }
  }

  return null;
}

export function encodeUsersSeedPayload(db: GPlusDatabase): string {
  const payload = {
    v: 1,
    users: db.users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email.trim().toLowerCase(),
      role: u.role,
      isActive: u.isActive,
      passwordHash: u.passwordHash,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
    })),
    rolePermissions: sanitizeRolePermissions(db.rolePermissions),
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function computeUsersDigest(
  users: StoredUser[],
  rolePermissions: Record<UserRole, RolePermissionMap> | null
): string {
  const normalizedUsers = [...users]
    .map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email.trim().toLowerCase(),
      role: u.role,
      isActive: u.isActive,
      passwordHash: u.passwordHash,
    }))
    .sort((a, b) => a.email.localeCompare(b.email));

  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ users: normalizedUsers, rolePermissions }))
    .digest('hex');
}

function createInitialDatabase(): GPlusDatabase {
  const createdAt = new Date().toISOString();

  const initialGroups: FbGroup[] = [
    {
      id: 'grp-772038022637456',
      groupId: '772038022637456',
      name: 'เสียงจากผู้ค้าไทยมาร์ท',
      url: 'https://www.facebook.com/groups/772038022637456',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1414474346845849',
      groupId: '1414474346845849',
      name: 'thaimart.com',
      url: 'https://www.facebook.com/groups/1414474346845849',
      sourceKind: 'group',
      type: 'company',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-931119389669982',
      groupId: '931119389669982',
      name: 'ผู้เสียหายจากแพลตฟอร์ม',
      url: 'https://www.facebook.com/groups/931119389669982',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-sellerthailand',
      groupId: 'sellerthailand',
      name: 'Shopee & Lazada & TikTok Sellers Thailand กลุ่มแลกเปลี่ยนความรู้',
      url: 'https://www.facebook.com/groups/sellerthailand',
      sourceKind: 'group',
      type: 'competitor',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1381882353815658',
      groupId: '1381882353815658',
      name: 'แพลตฟอร์มไทย ShopChill / Amaze / Thaimart / NexGen / Pantip / JY Mall',
      url: 'https://www.facebook.com/groups/1381882353815658',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1597189721822089',
      groupId: '1597189721822089',
      name: 'Thaimart ไทยมาร์ท แชร์ประสบการณ์ แลกเปลี่ยนความรู้ทั่วไป',
      url: 'https://www.facebook.com/groups/1597189721822089/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-thaimart-th',
      groupId: 'thaimart.th',
      name: 'Thaimart',
      url: 'https://www.facebook.com/groups/thaimart.th',
      sourceKind: 'group',
      type: 'company',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-2464050114104287',
      groupId: '2464050114104287',
      name: 'ขายของ Thaimart community Thailand แลกเปลี่ยนความรู้',
      url: 'https://www.facebook.com/groups/2464050114104287',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-thaimartsellertalk',
      groupId: 'thaimartsellertalk',
      name: 'Thaimart-Seller พูดคุย',
      url: 'https://www.facebook.com/groups/thaimartsellertalk/?sorting_setting=CHRONOLOGICAL',
      sourceKind: 'group',
      type: 'company',
      privacy: 'private',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1581494433545183',
      groupId: '1581494433545183',
      name: 'Thaimart รวมร้านค้า และมารีวิวกัน',
      url: 'https://www.facebook.com/groups/1581494433545183/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-990398100718887',
      groupId: '990398100718887',
      name: 'พ่อค้าแม่ค้า Thaimart.com ปรึกษาหารือ แนะนำ',
      url: 'https://www.facebook.com/groups/990398100718887/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-4529199307358028',
      groupId: '4529199307358028',
      name: 'Thaimart ซื้อ-ขาย-เเลกเปลี่ยนความรู้-Marketplace ไทยมาร์ท',
      url: 'https://www.facebook.com/groups/4529199307358028/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-2517033428739052',
      groupId: '2517033428739052',
      name: 'Thaimart แลกเปลี่ยนความรู้',
      url: 'https://www.facebook.com/groups/2517033428739052/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1005356492065240',
      groupId: '1005356492065240',
      name: 'Thaimart รวมพลังพ่อค้าแม่ค้า เติบโตไปด้วยกันกับThaimart',
      url: 'https://www.facebook.com/groups/1005356492065240/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1556778589796251',
      groupId: '1556778589796251',
      name: 'ไทยมาร์ท-ฝากร้านคนไทยด้วยกัน',
      url: 'https://www.facebook.com/groups/1556778589796251',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1136374959088577',
      groupId: '1136374959088577',
      name: 'ครีเอเตอร์ Thaimart Affiliate รวมพลังแชร์สินค้า',
      url: 'https://www.facebook.com/groups/1136374959088577',
      sourceKind: 'group',
      type: 'company',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-2517172171977640',
      groupId: '2517172171977640',
      name: 'Shopee Affiliate Thailand (Official)',
      url: 'https://www.facebook.com/groups/2517172171977640',
      sourceKind: 'group',
      type: 'competitor',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 60,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-903337637114940',
      groupId: '903337637114940',
      name: 'ร้านของชำ ร้านโชห่วย ร้านสะดวกซื้อ ปลีก และ ส่งทั่วไทย',
      url: 'https://www.facebook.com/groups/903337637114940',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 60,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'page-61576477196674',
      groupId: '61576477196674',
      name: 'เพจพี่นอท',
      url: 'https://www.facebook.com/profile.php?id=61576477196674',
      sourceKind: 'page',
      type: 'company',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
  ];

  const initialKeywords: KeywordRule[] = [
    {
      id: 'kw-thaimart',
      keyword: 'Thaimart',
      tagLabel: 'แบรนด์ Thaimart',
      category: 'brand',
      isCrisis: false,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-thaimart-th',
      keyword: 'ไทยมาร์ท',
      tagLabel: 'แบรนด์ไทยมาร์ท',
      category: 'brand',
      isCrisis: false,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-not',
      keyword: 'พี่นอท',
      tagLabel: 'ผู้บริหาร / พี่นอท',
      category: 'brand',
      isCrisis: false,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-affiliate',
      keyword: 'Affiliate',
      tagLabel: 'Thaimart Affiliate',
      category: 'product',
      isCrisis: false,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-victim',
      keyword: 'ผู้เสียหาย',
      tagLabel: 'ประเด็นร้องเรียน / ผู้เสียหาย',
      category: 'crisis',
      isCrisis: true,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-scam',
      keyword: 'โกง',
      tagLabel: 'ความเสี่ยงภาพลักษณ์',
      category: 'crisis',
      isCrisis: true,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-delay',
      keyword: 'ส่งช้า',
      tagLabel: 'ร้องเรียนการจัดส่ง',
      category: 'crisis',
      isCrisis: true,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-withdraw',
      keyword: 'ถอนเงิน',
      tagLabel: 'ระบบการเงิน / ถอนเงิน',
      category: 'complaint',
      isCrisis: true,
      isActive: true,
      createdAt,
    },
  ];

  const envExtensionToken = process.env.GPLUS_EXTENSION_TOKEN?.trim();

  return {
    users: [],
    rolePermissions: structuredClone(DEFAULT_ROLE_PERMISSIONS),
    groups: initialGroups,
    posts: [],
    keywords: initialKeywords,
    alertChannels: [],
    alertLogs: [],
    sentAlertKeys: [],
    syncRequests: [],
    ingestionRuns: [],
    settings: {
      globalFrequencyMinutes: 15,
      engagementUpdateWindowHours: 24,
      maxRetries: 3,
      historyDays: POST_RETENTION_DAYS,
      scraperWindowCount: 3,
      autoApproveSyncRequests: false,
      autoRepairSettings: { ...DEFAULT_AUTO_REPAIR_SETTINGS },
      autoRepairCooldowns: {},
      extensionToken:
        envExtensionToken && envExtensionToken.length >= 16
          ? envExtensionToken
          : crypto.randomBytes(24).toString('hex'),
    },
    sessionSigningKey: crypto.randomBytes(32).toString('hex'),
  };
}

function hydrateParsedDb(parsed: Partial<GPlusDatabase>): GPlusDatabase {
  const initial = createInitialDatabase();
  const envExtensionToken = process.env.GPLUS_EXTENSION_TOKEN?.trim();
  const rawWindowCount = Number(parsed.settings?.scraperWindowCount);
  const scraperWindowCount = Number.isFinite(rawWindowCount) && rawWindowCount >= 1
    ? Math.max(1, Math.min(15, Math.round(rawWindowCount)))
    : 3;
  const rawHistoryDays = Number(parsed.settings?.historyDays);
  const historyDays = Number.isFinite(rawHistoryDays) && rawHistoryDays >= 1
    ? Math.max(1, Math.min(POST_RETENTION_DAYS, Math.round(rawHistoryDays)))
    : POST_RETENTION_DAYS;
  const hydrated: GPlusDatabase = {
    ...initial,
    ...parsed,
    rolePermissions: sanitizeRolePermissions(parsed.rolePermissions, DEFAULT_ROLE_PERMISSIONS),
    settings: {
      ...initial.settings,
      ...(parsed.settings ?? {}),
      historyDays,
      scraperWindowCount,
      autoApproveSyncRequests: Boolean(parsed.settings?.autoApproveSyncRequests),
      spikeCooldowns:
        parsed.settings?.spikeCooldowns && typeof parsed.settings.spikeCooldowns === 'object'
          ? parsed.settings.spikeCooldowns
          : {},
      autoRepairSettings: normalizeAutoRepairSettings(parsed.settings?.autoRepairSettings),
      autoRepairCooldowns:
        parsed.settings?.autoRepairCooldowns && typeof parsed.settings.autoRepairCooldowns === 'object'
          ? parsed.settings.autoRepairCooldowns
          : {},
      ...(envExtensionToken && envExtensionToken.length >= 16
        ? { extensionToken: envExtensionToken }
        : {}),
    },
    sentAlertKeys: Array.isArray(parsed.sentAlertKeys)
      ? parsed.sentAlertKeys.filter((k): k is string => typeof k === 'string' && k.length > 0).slice(0, 10000)
      : [],
    syncRequests: Array.isArray(parsed.syncRequests)
      ? parsed.syncRequests.filter((r): r is SyncRequest => Boolean(r && typeof r === 'object' && r.id)).slice(0, 200)
      : [],
    sessionSigningKey:
      typeof parsed.sessionSigningKey === 'string' && parsed.sessionSigningKey.length >= 32
        ? parsed.sessionSigningKey
        : initial.sessionSigningKey,
  };
  pruneExpiredPosts(hydrated);
  return hydrated;
}

export function extractGroupKeyFromFacebookUrl(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (!parsed.hostname.includes('facebook.com')) return null;
    const grpMatch = parsed.pathname.match(/\/groups\/([^/?#]+)/i);
    if (grpMatch && grpMatch[1]) {
      const seg = grpMatch[1].trim();
      if (seg && !/^(?:feed|discover|joins|notifications|search)$/i.test(seg)) {
        return seg;
      }
    }
    const profileId = parsed.searchParams.get('id');
    if (parsed.pathname.includes('/profile.php') && profileId) {
      return profileId.trim();
    }
    const peopleMatch = parsed.pathname.match(/^\/people\/[^/?#]+\/(\d+)(?:\/|$)/i);
    if (peopleMatch && peopleMatch[1]) {
      return peopleMatch[1].trim();
    }
    const pageMatch = parsed.pathname.match(/^\/([^/?#]+)/);
    if (pageMatch && pageMatch[1]) {
      const seg = pageMatch[1].trim();
      const reserved = new Set([
        'groups',
        'posts',
        'photo.php',
        'photo',
        'watch',
        'reel',
        'video',
        'share',
        'hashtag',
        'search',
        'events',
        'marketplace',
        'gaming',
        'stories',
        'permalink.php',
        'plugins',
        'login',
        'help',
        'policies',
        'privacy',
        'people',
      ]);
      if (!reserved.has(seg.toLowerCase())) {
        return seg;
      }
    }
  } catch {
    const grpMatch = rawUrl.match(/\/groups\/([^/?#]+)/i);
    if (grpMatch && grpMatch[1]) return grpMatch[1].trim();
  }
  return null;
}

export function extractPostOwnerGroupKeyFromUrl(postUrl: string): string | null {
  if (!postUrl || typeof postUrl !== 'string') return null;
  try {
    const parsed = new URL(postUrl.trim());
    if (!parsed.hostname.includes('facebook.com')) return null;
    const m = parsed.pathname.match(/\/groups\/([^/?#]+)\/(?:posts|permalink)\/[^/?#]+/i);
    if (m && m[1]) return m[1].trim();
  } catch {
    const m = postUrl.match(/\/groups\/([^/?#]+)\/(?:posts|permalink)\/[^/?#]+/i);
    if (m && m[1]) return m[1].trim();
  }
  return null;
}

export function reconcilePostGroupMetadata(db: GPlusDatabase): boolean {
  if (!Array.isArray(db.groups) || !Array.isArray(db.posts) || db.groups.length === 0) {
    return false;
  }
  const groupByKey = new Map<string, FbGroup>();
  for (const g of db.groups) {
    if (g.groupId) {
      groupByKey.set(g.groupId.trim().toLowerCase(), g);
    }
    const urlKey = extractGroupKeyFromFacebookUrl(g.url);
    if (urlKey && !groupByKey.has(urlKey.toLowerCase())) {
      groupByKey.set(urlKey.toLowerCase(), g);
    }
  }

  let changed = false;
  for (const post of db.posts) {
    const urlOwnerKey = extractPostOwnerGroupKeyFromUrl(post.postUrl);
    const urlOwnerGroup = urlOwnerKey ? groupByKey.get(urlOwnerKey.toLowerCase()) : undefined;
    const idGroup = post.groupId ? groupByKey.get(post.groupId.trim().toLowerCase()) : undefined;
    const canonicalGroup = urlOwnerGroup || idGroup;
    if (!canonicalGroup) continue;

    if (post.groupId !== canonicalGroup.groupId) {
      post.groupId = canonicalGroup.groupId;
      changed = true;
    }
    if (post.groupName !== canonicalGroup.name) {
      post.groupName = canonicalGroup.name;
      changed = true;
    }
    if (post.groupType !== canonicalGroup.type) {
      post.groupType = canonicalGroup.type;
      changed = true;
    }
  }
  return changed;
}

export function isJunkFacebookAssetUrl(rawUrl: string): boolean {
  const clean = String(rawUrl || '').split('#')[0].trim().toLowerCase();
  if (!clean || (!clean.startsWith('http://') && !clean.startsWith('https://'))) return true;
  if (clean.includes('/rsrc.php/')) return true;
  if (clean.includes('emoji.php') || clean.includes('/images/emoji')) return true;
  if (clean.includes('/reaction/') || clean.includes('/reactions/')) return true;
  if (!clean.includes('/t39.1997-6/') && !clean.includes('/stickers/')) {
    if (
      /(?:^|[/_?&])(?:p|s)(?:16|20|24|28|32|36|40|48|50|56|60)x(?:16|20|24|28|32|36|40|48|50|56|60)(?:[/_&.?]|$)/i.test(
        clean
      )
    ) {
      return true;
    }
    if (/\/c\d+\.\d+\.(?:24|28|32|36|40|48|50|56|60)\.\d+\//i.test(clean)) {
      return true;
    }
  }
  return false;
}

export function purgeJunkMediaFromDb(db: GPlusDatabase): boolean {
  if (!Array.isArray(db.posts)) return false;
  let changed = false;
  for (const post of db.posts) {
    if (Array.isArray(post.mediaUrls)) {
      const next = post.mediaUrls.filter((u) => !isJunkFacebookAssetUrl(u));
      if (next.length !== post.mediaUrls.length) {
        post.mediaUrls = next;
        changed = true;
      }
    }
    if (Array.isArray(post.stickerUrls)) {
      const next = post.stickerUrls.filter((u) => !isJunkFacebookAssetUrl(u));
      if (next.length !== post.stickerUrls.length) {
        post.stickerUrls = next;
        changed = true;
      }
    }
    if (Array.isArray(post.comments)) {
      for (const c of post.comments) {
        if (Array.isArray(c.mediaUrls)) {
          const next = c.mediaUrls.filter((u) => !isJunkFacebookAssetUrl(u));
          if (next.length !== c.mediaUrls.length) {
            c.mediaUrls = next;
            changed = true;
          }
        }
        if (Array.isArray(c.stickerUrls)) {
          const next = c.stickerUrls.filter((u) => !isJunkFacebookAssetUrl(u));
          if (next.length !== c.stickerUrls.length) {
            c.stickerUrls = next;
            changed = true;
          }
        }
      }
    }
  }
  return changed;
}

function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function applyEnvPersistenceOverrides(db: GPlusDatabase, isFreshDb: boolean): boolean {
  let changed = false;

  if (!db.sessionSigningKey || db.sessionSigningKey.length < 32) {
    db.sessionSigningKey = crypto.randomBytes(32).toString('hex');
    changed = true;
  }

  const envToken = process.env.GPLUS_EXTENSION_TOKEN?.trim();
  if (envToken && envToken.length >= 16 && db.settings.extensionToken !== envToken) {
    db.settings.extensionToken = envToken;
    changed = true;
  }

  const rawSeed = process.env.GPLUS_USERS_SEED?.trim();
  if (rawSeed) {
    const parsedSeed = parseUsersSeedPayload(rawSeed);
    if (parsedSeed) {
      if (isFreshDb && parsedSeed.rolePermissions) {
        db.rolePermissions = sanitizeRolePermissions(parsedSeed.rolePermissions, db.rolePermissions);
        changed = true;
      }

      const existingIds = new Set(db.users.map((u) => u.id));
      const existingEmails = new Set(db.users.map((u) => u.email.trim().toLowerCase()));
      for (const seededUser of parsedSeed.users) {
        const emailLower = seededUser.email.trim().toLowerCase();
        if (!existingIds.has(seededUser.id) && !existingEmails.has(emailLower)) {
          db.users.push(seededUser);
          existingIds.add(seededUser.id);
          existingEmails.add(emailLower);
          changed = true;
        }
      }
    }
  }

  const envAdminPass = process.env.GPLUS_ADMIN_PASSCODE?.trim();
  const envAdminEmail = process.env.GPLUS_ADMIN_EMAIL?.trim().toLowerCase();
  const envAdminName = process.env.GPLUS_ADMIN_NAME?.trim() || 'System Admin';
  if (envAdminPass) {
    const targetEmail =
      envAdminEmail && envAdminEmail.includes('@') ? envAdminEmail : 'admin@gplus.local';
    const existingAdmin = db.users.find((u) => u.email.trim().toLowerCase() === targetEmail);
    if (!existingAdmin && (envAdminEmail || !db.users.some((u) => u.role === 'admin' && u.isActive))) {
      db.users.unshift({
        id: 'usr-env-admin',
        name: envAdminName,
        email: targetEmail,
        role: 'admin',
        isActive: true,
        passwordHash: hashPasswordScrypt(envAdminPass),
        createdAt: new Date().toISOString(),
        lastLoginAt: null,
      });
      changed = true;
    }
  }

  return changed;
}

export function getPersistenceDiagnostics(db: GPlusDatabase): PersistenceDiagnostics {
  const storageDriver = getActiveStorageDriver();
  const remoteDbConfigured = storageDriver !== 'sqlite';
  const rawSeed = process.env.GPLUS_USERS_SEED?.trim() || '';
  const parsedSeed = rawSeed ? parseUsersSeedPayload(rawSeed) : null;
  const seedUsers = parsedSeed?.users ?? [];
  const envAdminPass = Boolean(process.env.GPLUS_ADMIN_PASSCODE?.trim());
  const envAdminEmailRaw = process.env.GPLUS_ADMIN_EMAIL?.trim().toLowerCase() || '';
  const envAdminEmail = envAdminEmailRaw && envAdminEmailRaw.includes('@') ? envAdminEmailRaw : null;

  let outOfSyncUsers = false;
  if (!remoteDbConfigured && db.users.length > 0) {
    if (!parsedSeed) {
      const nonEnvUsers = db.users.filter((u) => u.id !== 'usr-env-admin');
      outOfSyncUsers = nonEnvUsers.length > 0 || !envAdminPass;
    } else {
      const liveDigest = computeUsersDigest(db.users, db.rolePermissions);
      const seedPerms = parsedSeed.rolePermissions ?? db.rolePermissions;
      const seedDigest = computeUsersDigest(seedUsers, seedPerms);
      outOfSyncUsers = liveDigest !== seedDigest;
    }
  }

  const storageMode: PersistenceDiagnostics['storageMode'] =
    storageDriver === 'postgres'
      ? 'remote_postgres'
      : storageDriver === 'upstash_kv'
        ? 'remote_kv'
        : process.env.GPLUS_DB_PATH || process.env.GPLUS_DATA_DIR
          ? 'custom_path'
          : activeDataDir === TMP_DATA_DIR
            ? 'ephemeral_tmp'
            : 'local_sqlite';

  return {
    storageDriver,
    isServerless: IS_SERVERLESS,
    remoteDbConfigured,
    serverlessNoRemoteDb: IS_SERVERLESS && !remoteDbConfigured,
    storageMode,
    envAdminConfigured: envAdminPass,
    envAdminEmail,
    envUsersSeedConfigured: Boolean(parsedSeed),
    seedUserCount: seedUsers.length,
    totalUserCount: db.users.length,
    outOfSyncUsers,
    envExtensionTokenConfigured: Boolean(process.env.GPLUS_EXTENSION_TOKEN?.trim()),
    envSessionSecretConfigured: Boolean(process.env.GPLUS_SESSION_SECRET?.trim()),
  };
}

function readBundledSeedSqlite(): Partial<GPlusDatabase> | null {
  const bundledSqlite = path.join(SEED_DATA_DIR, 'gplus.db');
  if (!fs.existsSync(bundledSqlite) || path.resolve(bundledSqlite) === path.resolve(activeDbFile)) {
    return null;
  }
  const SqliteDb = loadSqliteConstructor();
  if (!SqliteDb) return null;
  try {
    const ro = new SqliteDb(bundledSqlite, { readonly: true, timeout: 3000 });
    const row = ro.prepare('SELECT value FROM app_state WHERE key = ?').get('main') as
      | { value: string }
      | undefined;
    ro.close();
    if (row?.value) {
      return JSON.parse(row.value) as Partial<GPlusDatabase>;
    }
  } catch {
    // ignore read-only bundled sqlite failure
  }
  return null;
}

function readLegacyJson(): Partial<GPlusDatabase> | null {
  const candidates = [
    path.join(activeDataDir, 'gplus-db.json'),
    SEED_DB_FILE,
    path.join(TMP_DATA_DIR, 'gplus-db.json'),
  ];

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(raw) as Partial<GPlusDatabase>;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function saveToSqliteOnly(db: GPlusDatabase): void {
  try {
    const instance = openDb();
    if (!instance) {
      writeJsonFallbackFile(db);
      return;
    }
    const now = new Date().toISOString();
    const stmt = instance.prepare(
      `INSERT INTO app_state (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = excluded.updated_at`
    );
    const txn = instance.transaction(() => {
      stmt.run('main', JSON.stringify(db), now);
    });
    txn();
    try {
      instance.pragma('wal_checkpoint(PASSIVE)');
    } catch {
      // ignore checkpoint errors
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (
      activeDataDir !== TMP_DATA_DIR &&
      (code === 'SQLITE_CANTOPEN' ||
        code === 'EACCES' ||
        code === 'EPERM' ||
        code === 'EROFS' ||
        code === 'ENOENT')
    ) {
      switchToTmpStorage();
      saveToSqliteOnly(db);
      return;
    }
    writeJsonFallbackFile(db);
  }
}

export async function ensureRemoteDbSynced(
  force = false,
  allowStaleFallback = false
): Promise<GPlusDatabase> {
  if (!isRemoteDbConfigured()) {
    return loadDb();
  }

  // Wait briefly if a remote write is currently in-flight so read sees latest state without fighting pool connections
  if (pendingRemoteSave) {
    await pendingRemoteSave.catch(() => {});
  }

  const syncWindowMs = IS_SERVERLESS ? 4000 : 6000;
  const shouldFetch = force || !cachedDb || Date.now() - lastRemoteSyncAt > syncWindowMs;
  if (!shouldFetch && cachedDb) {
    return cachedDb;
  }

  if (inFlightRemoteSync && !force) {
    try {
      return await inFlightRemoteSync;
    } catch (err) {
      if (allowStaleFallback && cachedDb) {
        return cachedDb;
      }
      throw err;
    }
  }

  const runSync = async (): Promise<GPlusDatabase> => {
    const remoteRes = await readRemoteStateRaw(force ? null : lastRemoteVersionTag);
    lastRemoteSyncAt = Date.now();
    if (remoteRes.status === 'unchanged' && cachedDb) {
      return cachedDb;
    }
    if (remoteRes.status === 'data') {
      const hydrated = hydrateParsedDb(remoteRes.data);
      const envChanged = applyEnvPersistenceOverrides(hydrated, hydrated.users.length === 0);
      const repaired = reconcilePostGroupMetadata(hydrated) || purgeJunkMediaFromDb(hydrated);
      cachedDb = hydrated;
      lastRemoteVersionTag = remoteRes.versionTag;
      if (envChanged || repaired) {
        await enqueueRemoteWrite(hydrated);
      }
      return cachedDb;
    }

    // First boot on an empty Postgres/KV database: seed from bundled sqlite/legacy/initial
    const fallbackRaw = readBundledSeedSqlite() ?? readLegacyJson();
    const initial = fallbackRaw ? hydrateParsedDb(fallbackRaw) : createInitialDatabase();
    applyEnvPersistenceOverrides(initial, initial.users.length === 0);
    reconcilePostGroupMetadata(initial);
    purgeJunkMediaFromDb(initial);
    cachedDb = initial;
    await enqueueRemoteWrite(initial);
    return cachedDb;
  };

  const syncPromise = runSync();
  inFlightRemoteSync = syncPromise;
  try {
    return await syncPromise;
  } catch (err) {
    if (allowStaleFallback && !force && cachedDb) {
      console.warn(
        '[G-PLUS] Remote DB sync failed, serving cached state for read request:',
        err instanceof Error ? err.message : String(err)
      );
      return cachedDb;
    }
    throw err;
  } finally {
    if (inFlightRemoteSync === syncPromise) {
      inFlightRemoteSync = null;
    }
  }
}

export function resetDbCacheForTests(): void {
  cachedDb = null;
  cachedSessionSecret = null;
  lastRemoteSyncAt = 0;
  lastRemoteVersionTag = null;
  pendingRemoteSave = null;
  remoteWriteChain = Promise.resolve();
  inFlightRemoteSync = null;
  inFlightPgSchema = null;
  pgForceNoSsl = false;
  pgSchemaReady = false;
  if (pgPool) {
    pgPool.end().catch(() => {});
    pgPool = null;
  }
  sqliteRuntimeDisabled = false;
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    dbInstance = null;
  }
  activeDataDir = IS_SERVERLESS ? TMP_DATA_DIR : SEED_DATA_DIR;
  activeDbFile = resolveDbFile();
}

export function loadDb(): GPlusDatabase {
  if (cachedDb) {
    return cachedDb;
  }

  try {
    const db = openDb();
    if (db) {
      const row = db
        .prepare('SELECT value FROM app_state WHERE key = ?')
        .get('main') as { value: string } | undefined;

      if (row?.value) {
        const hydrated = hydrateParsedDb(JSON.parse(row.value) as Partial<GPlusDatabase>);
        const envChanged = applyEnvPersistenceOverrides(hydrated, hydrated.users.length === 0);
        const repaired = reconcilePostGroupMetadata(hydrated) || purgeJunkMediaFromDb(hydrated);
        cachedDb = hydrated;
        if (envChanged || repaired) {
          saveDb(hydrated);
        }
        return cachedDb;
      }
    } else {
      const jsonFallback = readJsonFallbackFile();
      if (jsonFallback) {
        const hydrated = hydrateParsedDb(jsonFallback);
        const envChanged = applyEnvPersistenceOverrides(hydrated, hydrated.users.length === 0);
        const repaired = reconcilePostGroupMetadata(hydrated) || purgeJunkMediaFromDb(hydrated);
        cachedDb = hydrated;
        if (envChanged || repaired) {
          saveDb(hydrated);
        }
        return cachedDb;
      }
    }
  } catch (err) {
    if (activeDataDir !== TMP_DATA_DIR) {
      switchToTmpStorage();
      return loadDb();
    }
    console.warn('[G-PLUS] Local DB read failed, initializing cleanly:', err);
  }

  const seedRaw = readBundledSeedSqlite() ?? readLegacyJson();
  if (seedRaw) {
    const hydrated = hydrateParsedDb(seedRaw);
    applyEnvPersistenceOverrides(hydrated, hydrated.users.length === 0);
    reconcilePostGroupMetadata(hydrated);
    purgeJunkMediaFromDb(hydrated);
    cachedDb = hydrated;
    saveDb(cachedDb);
    return cachedDb;
  }

  const initial = createInitialDatabase();
  applyEnvPersistenceOverrides(initial, true);
  cachedDb = initial;
  saveDb(cachedDb);
  return cachedDb;
}

export function saveDb(db: GPlusDatabase): void {
  cachedDb = db;
  if (!isRemoteDbConfigured()) {
    saveToSqliteOnly(db);
    return;
  }

  // Serialize remote persistence through remoteWriteChain so concurrent writes never collide or saturate pool connections
  enqueueRemoteWrite(db).catch((err) => {
    console.error('[G-PLUS] Remote DB save error:', err);
  });
}

export async function saveDbAsync(db: GPlusDatabase): Promise<void> {
  cachedDb = db;
  if (isRemoteDbConfigured()) {
    await enqueueRemoteWrite(db);
    return;
  }
  saveToSqliteOnly(db);
}

export async function flushPendingDbSaves(): Promise<void> {
  if (pendingRemoteSave) {
    await pendingRemoteSave.catch(() => {});
    pendingRemoteSave = null;
  }
}
