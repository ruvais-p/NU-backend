import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Client } from 'pg';

const tables = [
  'Vehicle', 'VehicleDetail', 'wishlist', 'VehicleEnquiry', 'Lead', 'BidLead', 'Branch',
  'StaffRole', 'Staff', 'AdminAccount', 'Register', 'CatalogueSettings', 'Reservation',
  'SalesActivity', 'InventoryTracking', 'InventoryActivity',
];

const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const targetName = (name) => name === 'wishlist' ? 'WishlistEntry' : name;
const schema = readFileSync(new URL('./import-schema.sql', import.meta.url), 'utf8');

async function copyTable(source, target, name) {
  const table = 'public.' + quote(targetName(name));
  const sourceColumns = source.prepare('PRAGMA table_info(' + quote(name) + ')').all().map(c => c.name);
  const columns = sourceColumns.map(c => quote(name === 'wishlist' && c === 'vehicle' ? 'vehicleId' : c)).join(', ');
  await target.query('CREATE TEMP TABLE import_rows ON COMMIT DROP AS SELECT ' + columns + ' FROM ' + table + ' WITH NO DATA');

  // The staging table applies the production column types before comparing rows.
  const select = source.prepare('SELECT * FROM ' + quote(name));
  select.setReadBigInts(true);
  let count = 0;
  let batch = [];
  async function flush() {
    const values = [];
    const tuples = batch.map(row => '(' + sourceColumns.map(c => '$' + values.push(row[c])).join(', ') + ')');
    await target.query('INSERT INTO pg_temp.import_rows (' + columns + ') VALUES ' + tuples.join(', '), values);
    batch = [];
  }
  for (const row of select.iterate()) {
    count++;
    batch.push(row);
    if (batch.length === 100) await flush();
  }
  if (batch.length) await flush();

  const inserted = await target.query('INSERT INTO ' + table + ' (' + columns + ') SELECT ' + columns +
    ' FROM pg_temp.import_rows ON CONFLICT DO NOTHING');
  const check = await target.query('SELECT EXISTS (SELECT ' + columns + ' FROM pg_temp.import_rows EXCEPT SELECT ' +
    columns + ' FROM ' + table + ') AS mismatch');
  if (check.rows[0].mismatch) throw new Error('A production record differs from the source in ' + name + '. Import rolled back.');
  await target.query('DROP TABLE pg_temp.import_rows');
  return {table: name, verified: count, inserted: inserted.rowCount ?? inserted.affectedRows};
}

export async function importDatabase(source, target) {
  const summary = [];
  source.exec('BEGIN');
  try {
    const found = source.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'").all().map(r => r.name);
    if (found.length !== tables.length || found.some(name => !tables.includes(name))) {
      throw new Error('Source schema differs from the supported application tables. Inspect it before importing.');
    }
    await target.query('BEGIN');
    try {
      await target.query("SET LOCAL search_path = public, pg_catalog");
      await target.query("SET LOCAL lock_timeout = '15s'");
      for (const ddl of schema.split(';').map(s => s.trim()).filter(Boolean)) await target.query(ddl);
      const targets = tables.map(name => 'public.' + quote(targetName(name))).join(', ');
      await target.query('LOCK TABLE ' + targets + ' IN SHARE ROW EXCLUSIVE MODE');
      for (const name of tables) summary.push(await copyTable(source, target, name));

      // Explicit source IDs do not advance the destination identity sequence.
      await target.query(`DO $$
        DECLARE seq regclass := pg_get_serial_sequence('public."InventoryActivity"', 'id');
                highest bigint := (SELECT max(id) FROM public."InventoryActivity");
        BEGIN
          IF seq IS NOT NULL AND highest >= coalesce(pg_sequence_last_value(seq), 0) THEN
            EXECUTE format('ALTER SEQUENCE %s RESTART WITH %s', seq, highest + 1);
          END IF;
        END $$`);
      await target.query('COMMIT');
    } catch (error) {
      await target.query('ROLLBACK').catch(() => {});
      throw error;
    }
    return summary;
  } finally {
    source.exec('ROLLBACK');
  }
}

async function main() {
  const root = new URL('../', import.meta.url);
  const context = JSON.parse(readFileSync(new URL('.neon', root), 'utf8'));
  process.loadEnvFile(new URL('.env', root));
  if (context.orgId !== 'org-late-frost-57660803' || context.projectId !== 'blue-darkness-44790275' ||
      context.branch !== 'production' || process.env.NEON_BRANCH !== 'production') {
    throw new Error('Expected the linked NU production branch. Check backend/.neon and backend/.env.');
  }
  const url = new URL(process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL);
  url.searchParams.set('sslmode', 'verify-full');
  const target = new Client({connectionString: url.href,
    application_name: 'nu_sqlite_import', connectionTimeoutMillis: 10000, enableChannelBinding: true});
  const source = new DatabaseSync(new URL('.demo/catalogue.sqlite', root), {readOnly: true});
  try {
    await target.connect();
    const identity = await target.query("SELECT current_setting('neon.branch_id', true) AS branch");
    if (identity.rows[0].branch) {
      if (identity.rows[0].branch !== process.env.NEON_BRANCH_ID) throw new Error('Connected to an unexpected Neon branch.');
    } else {
      // Some computes do not expose a branch ID in SQL. Resolve the endpoint through the linked project instead.
      const args = ['connection-string', context.branch, '--project-id', context.projectId,
        '--database-name', decodeURIComponent(url.pathname.slice(1)), '--role-name', decodeURIComponent(url.username)];
      if (url.hostname.split('.')[0].endsWith('-pooler')) args.push('--pooled');
      let canonical;
      try {
        canonical = new URL(execFileSync('neon', args, {encoding: 'utf8', timeout: 20000, stdio: ['ignore','pipe','pipe']}).trim());
      } catch {
        throw new Error('Could not verify the production endpoint with the Neon CLI.');
      }
      if (canonical.host !== url.host || canonical.pathname !== url.pathname) throw new Error('Connected to an unexpected Neon endpoint.');
    }
    const summary = await importDatabase(source, target);
    console.table(summary);
    console.log('Committed and verified', summary.reduce((n, t) => n + t.verified, 0), 'source rows.');
  } finally {
    source.close();
    await target.end();
  }
}

if (import.meta.main) main().catch(error => {
  // PostgreSQL detail fields can contain customer data. Keep server errors out of the console.
  console.error(error.code ? 'Import failed (' + error.code + ').' : error.message);
  process.exitCode = 1;
});
