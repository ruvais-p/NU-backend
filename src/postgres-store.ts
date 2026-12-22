import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { decodeCatalogueChoices } from './choices.ts';
import { catalogueStore } from './demo-store.ts';

// The register, permissions and booking code use synchronous transactions.
// Keep the pg client and its network event loop on a separate thread.
export function postgresStore(connectionString: string) {
  const {port1, port2} = new MessageChannel();
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(new URL('./postgres-worker.mjs', import.meta.url), {
    workerData: {connectionString, port: port2, signal}, transferList: [port2],
  });
  let closed = false;
  function query(sql: string, values: unknown[] = []) {
    if (closed) throw new Error('PostgreSQL connection closed');
    Atomics.store(signal, 0, 0);
    port1.postMessage({sql, values});
    if (Atomics.wait(signal, 0, 0, 45000) === 'timed-out') {
      closed = true;
      void worker.terminate();
      // An interrupted transaction must never resume on a different connection.
      throw new Error('PostgreSQL worker timed out. Restart the backend.');
    }
    const result = receiveMessageOnPort(port1)!.message;
    if (result.error) throw Object.assign(new Error(result.error), {code: result.code});
    return result;
  }
  const db = {
    postgres: true,
    exec: (sql: string) => query(sql),
    prepare(statement: string) {
      const sql = postgresStatement(statement);
      const rows = (...params) => query(sql, params).rows;
      return {all: rows, iterate: rows, get: (...params) => rows(...params)[0],
        run: (...params) => ({changes: query(sql, params).changes})};
    },
    close() { closed = true; port1.close(); void worker.terminate(); },
  };
  try {
    query('BEGIN');
    query("SELECT pg_advisory_xact_lock(hashtext('nu_application_schema'))");
    query(readFileSync(new URL('../scripts/import-schema.sql', import.meta.url), 'utf8'));
    query('COMMIT');
    const store = catalogueStore(db);
    const pool = new Pool({connectionString, max: 4, connectionTimeoutMillis: 10000,
      statement_timeout: 30000, application_name: 'nu_catalogue', enableChannelBinding: true});
    pool.on('error', () => console.error('Idle catalogue database connection lost'));
    const closeWorker = db.close;
    db.close = () => { closeWorker(); void pool.end(); };
    return {...store, publicReads: {
      async list() {
        const result = await pool.query('SELECT record FROM "Vehicle" ORDER BY "catalogueOrder"');
        return result.rows.map(row => row.record);
      },
      async get(id: string) {
        const result = await pool.query('SELECT record FROM "Vehicle" WHERE id=$1', [id]);
        return result.rows[0]?.record;
      },
      async detailsFor(cars) {
        if (!cars.length) return new Map();
        const result = await pool.query('SELECT "vehicleId", content FROM "VehicleDetail" WHERE "vehicleId"=ANY($1::text[])', [cars.map(car => car.id)]);
        return new Map(result.rows.map(row => [row.vehicleId, row.content]));
      },
      async choices() {
        const result = await pool.query('SELECT content FROM "CatalogueSettings" WHERE id=1');
        return decodeCatalogueChoices(result.rows[0]);
      },
      async cacheVersion() {
        const result = await pool.query('SELECT version FROM "CatalogueCacheVersion" WHERE id=1');
        return result.rows[0].version;
      },
    }};
  } catch (error) {
    db.close();
    throw error;
  }
}

// Map the shared store's SQL to the quoted identifiers in the imported schema.
export function postgresStatement(statement: string) {
  let sql = statement
    .replaceAll("strftime('%Y-%m-%dT%H:%M:%SZ',e.createdAt)", `to_char(e.createdAt,'YYYY-MM-DD"T"HH24:MI:SS"Z"')`)
    .replaceAll("json_set(record,'$.status',?)", "jsonb_set(record,'{status}',to_jsonb(?::text))")
    .replace(/json_extract\(([\w.]+),'\$\.(\w+)'\)/g, "($1::jsonb->>'$2')")
    .replace("json_extract(a.recordId,'$[0]')", "(a.recordId::jsonb->>0)")
    .replaceAll('e.rowid DESC', 'e.vehicleId DESC,e.kind DESC,e.phone DESC')
    .replaceAll('b.rowid DESC', 'b.vehicleId DESC,b.phone DESC,b.amount DESC')
    .replace('Vehicle ORDER BY rowid', 'Vehicle ORDER BY "catalogueOrder"')
    .replace('ORDER BY lastVerifiedAt DESC', 'ORDER BY lastVerifiedAt DESC NULLS LAST')
    .replaceAll('username=? AND', 'lower(username)=lower(?) AND');
  if (/\bwishlist\b/.test(sql)) sql = sql.replace(/\bwishlist\b/g, 'WishlistEntry').replace(/\bvehicle\b/g, 'vehicleId');
  let parameter = 0;
  return sql.replace(/'(?:''|[^'])*'|"[^"]*"|\?|\b[A-Za-z_]\w*\b/g, token => {
    if (token === '?') return '$' + ++parameter;
    if (/^[a-zA-Z_]\w*$/.test(token) && /[a-z]/.test(token) && /[A-Z]/.test(token)) return '"' + token + '"';
    return token;
  });
}
