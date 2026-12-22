import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import Redis from 'ioredis';
import type {createApi} from './api.ts';

const publicCatalogue = /^\/api\/v1\/(?:vehicles(?:\/[\w-]+)?|vehicle-cities|vehicle-filters|vehicle-types|featured-vehicles)$/;
const ttlSeconds = 60;

export function connectRedis(url: string) {
  const redis = new Redis(url, {
    connectTimeout: 1000,
    commandTimeout: 250,
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 0,
  });
  let unavailable = false;
  redis.on('error', () => {
    if (!unavailable) console.warn('Redis cache unavailable. Serving catalogue reads from the database.');
    unavailable = true;
  });
  redis.on('ready', () => { unavailable = false; });
  return redis;
}

export function cacheCatalogue(dispatch: ReturnType<typeof createApi>, db: DatabaseSync, redis: Pick<Redis, 'get' | 'set' | 'status'>, readVersion?: () => Promise<string>) {
  // Rotate the key namespace in the same transaction as each catalogue change.
  // A late cache fill or a Redis outage during a write cannot revive old values.
  if ('postgres' in db) {
    db.exec(`CREATE TABLE IF NOT EXISTS "CatalogueCacheVersion" (id integer PRIMARY KEY, version text NOT NULL);
      INSERT INTO "CatalogueCacheVersion" VALUES(1,gen_random_uuid()::text) ON CONFLICT DO NOTHING;
      CREATE OR REPLACE FUNCTION nu_catalogue_changed() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN UPDATE "CatalogueCacheVersion" SET version=gen_random_uuid()::text WHERE id=1; RETURN NULL; END $$;`);
    for (const table of ['Vehicle', 'VehicleDetail', 'CatalogueSettings']) {
      db.exec(`CREATE OR REPLACE TRIGGER nu_cache_version AFTER INSERT OR UPDATE OR DELETE ON "${table}"
        FOR EACH STATEMENT EXECUTE FUNCTION nu_catalogue_changed()`);
    }
  } else {
    db.exec(`CREATE TABLE IF NOT EXISTS CatalogueCacheVersion (
      id INTEGER PRIMARY KEY CHECK (id = 1), version TEXT NOT NULL
    );
    INSERT OR IGNORE INTO CatalogueCacheVersion VALUES (1, hex(randomblob(16)))`);
    for (const table of ['Vehicle', 'VehicleDetail', 'CatalogueSettings']) {
      for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
        db.exec(`CREATE TRIGGER IF NOT EXISTS cache_${table}_${event} AFTER ${event} ON ${table}
          BEGIN UPDATE CatalogueCacheVersion SET version = hex(randomblob(16)) WHERE id = 1; END`);
      }
    }
  }
  const version = db.prepare('SELECT version FROM CatalogueCacheVersion WHERE id = 1');
  const pending = new Map<string, Promise<unknown>>();
  return async (...args: Parameters<typeof dispatch>) => {
    const [method, url] = args;
    if (method !== 'GET' || !publicCatalogue.test(url.pathname) || redis.status !== 'ready') {
      return dispatch(...args);
    }
    const params = new URLSearchParams(url.searchParams);
    params.sort();
    const hash = createHash('sha256').update(url.pathname + '?' + params.toString()).digest('hex');
    const currentVersion = readVersion ? await readVersion() : version.get()!.version;
    const key = `nu:catalogue:v1:${currentVersion}:${hash}`;
    const existing = pending.get(key);
    if (existing) return existing;
    const request = load(key, args);
    pending.set(key, request);
    try {
      return await request;
    } finally {
      pending.delete(key);
    }
  };

  async function load(key:string, args:Parameters<typeof dispatch>) {
    try {
      const cached = await redis.get(key);
      if (cached !== null) return JSON.parse(cached);
    } catch {
      return dispatch(...args);
    }
    const result = await dispatch(...args);
    try {
      await redis.set(key, JSON.stringify(result), 'EX', ttlSeconds);
    } catch {
      // The catalogue response is still valid if Redis drops the write.
    }
    return result;
  };
}
