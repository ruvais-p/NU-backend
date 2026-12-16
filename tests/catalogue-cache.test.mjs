import assert from 'node:assert/strict';
import test from 'node:test';
import {createApi} from '../dist/api.js';
import {cacheCatalogue} from '../dist/catalogue-cache.js';
import {editChoices} from '../dist/choices.js';
import {demoStore} from '../dist/demo-store.js';

function fixture(t) {
  const store = demoStore(':memory:');
  t.after(() => store.db.close());
  const entries = new Map();
  const redis = {
    status: 'ready',
    async get(key) { return entries.get(key) ?? null; },
    async set(key, value, mode, ttl) {
      assert.equal(mode, 'EX');
      assert.equal(ttl, 60);
      entries.set(key, value);
    },
  };
  const api = createApi(store, {});
  let loads = 0;
  const dispatch = cacheCatalogue((...args) => { loads++; return api(...args); }, store.db, redis);
  const get = path => dispatch('GET', new URL('/api/v1/' + path, 'http://local'), new Headers(), {}, 'test');
  return {store, redis, entries, get, loads: () => loads};
}

test('public catalogue hits reuse results and keep filters and pages distinct', async t => {
  const {get, loads} = fixture(t);
  for (const path of ['featured-vehicles', 'vehicle-types', 'vehicle-filters', 'vehicles/nu-demo-1']) {
    const first = await get(path);
    assert.deepEqual(await get(path), first);
  }
  const first = await get('vehicles?page=1&limit=2');
  assert.deepEqual(await get('vehicles?limit=2&page=1'), first);
  assert.notDeepEqual(await get('vehicles?page=2&limit=2'), first);
  assert.notDeepEqual(await get('vehicles?fuel=diesel&limit=2'), first);
  assert.equal(loads(), 7);
});

test('private reads bypass Redis and failed public reads never populate it', async t => {
  const {redis, get, entries} = fixture(t);
  let reads = 0;
  redis.get = async () => { reads++; return null; };
  await get('me/wishlist');
  await assert.rejects(get('admin/vehicles'), {status: 401});
  assert.equal(reads, 0);
  await assert.rejects(get('vehicles/missing'), {status: 404});
  await assert.rejects(get('vehicles?page=bad'), {status: 400});
  assert.equal(entries.size, 0);
});

test('catalogue changes invalidate cached results even across a Redis outage', async t => {
  const {store, get, redis, loads} = fixture(t);
  const path = 'vehicles/nu-demo-1';
  const first = await get(path);
  const updatePrice = store.db.prepare("UPDATE Vehicle SET record=json_set(record,'$.price',?) WHERE id=?");
  store.db.exec('BEGIN');
  updatePrice.run(first.price + 1, first.id);
  store.db.exec('ROLLBACK');
  assert.equal((await get(path)).price, first.price);
  assert.equal(loads(), 1);

  redis.status = 'reconnecting';
  updatePrice.run(first.price + 2, first.id);
  assert.equal((await get(path)).price, first.price + 2);
  redis.status = 'ready';
  assert.equal((await get(path)).price, first.price + 2);
  store.db.prepare('UPDATE VehicleDetail SET content=? WHERE vehicleId=?').run('{}', first.id);
  assert.deepEqual((await get(path)).detail, {});
  const filters = await get('vehicle-filters');
  editChoices(store, {action:'add', group:'models', parent:'Citroen', value:'Example'});
  assert.deepEqual((await get('vehicle-filters')).models.Citroen, [...filters.models.Citroen, 'Example']);
  store.db.prepare('DELETE FROM Vehicle WHERE id=?').run(first.id);
  await assert.rejects(get(path), {status: 404});
});

test('Redis command failures still return the catalogue response', async t => {
  const {redis, get} = fixture(t);
  const unavailable = async () => { throw new Error('connection lost'); };
  redis.set = unavailable;
  const result = await get('featured-vehicles');
  redis.get = unavailable;
  assert.deepEqual(await get('featured-vehicles'), result);
  assert.ok(result.items.length);
});
