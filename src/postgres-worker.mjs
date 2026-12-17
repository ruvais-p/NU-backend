import { workerData } from 'node:worker_threads';
import { Pool, types } from 'pg';

const { connectionString, port, signal } = workerData;
types.setTypeParser(3802, text => text); // The shared store decodes JSON records.
types.setTypeParser(20, Number); // Aggregate counts are numbers in the API.
const pool = new Pool({connectionString, max: 1, connectionTimeoutMillis: 10000,
  statement_timeout: 30000, application_name: 'nu_backend', enableChannelBinding: true});
pool.on('error', () => console.error('Idle PostgreSQL connection lost'));
let transaction;
port.on('message', async ({sql, values}) => {
  try {
    if (sql === 'BEGIN' || sql === 'BEGIN IMMEDIATE') {
      transaction = await pool.connect();
      sql = 'BEGIN ISOLATION LEVEL SERIALIZABLE';
    }
    const result = await (transaction || pool).query(sql, values);
    port.postMessage({rows: result.rows ?? [], changes: result.rowCount ?? 0});
  } catch (error) {
    port.postMessage({error: 'PostgreSQL query failed (' + (error.code || 'connection') + ')', code: error.code});
  } finally {
    if (transaction && (sql === 'COMMIT' || sql === 'ROLLBACK')) {
      transaction.release();
      transaction = undefined;
    }
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  }
});
