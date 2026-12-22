import assert from 'node:assert/strict';
import test from 'node:test';
import {createApi} from '../dist/api.js';
import {catalogueChoices} from '../dist/choices.js';
import {demoStore} from '../dist/demo-store.js';

test('public catalogue requests can finish while another database read is pending', async t => {
  const store = demoStore(':memory:');
  t.after(() => store.db.close());
  const gate = Promise.withResolvers();
  let reads = 0;
  const publicReads = {
    async list() {
      reads++;
      if (reads === 1) await gate.promise;
      return store.list();
    },
    async get(id) { return store.get(id); },
    async detailsFor(cars) { return store.detailsFor(cars); },
    async choices() { return catalogueChoices(store.db); },
  };
  const dispatch = createApi({...store, publicReads}, {});
  const reference = createApi(store, {});
  const get = (handler, path) => handler('GET', new URL('/api/v1/' + path, 'http://local'), new Headers(), {}, 'test');
  const pending = get(dispatch, 'featured-vehicles');
  try {
    for (const path of ['vehicle-types', 'vehicle-filters', 'vehicles?limit=2', 'vehicles/nu-demo-1']) {
      assert.deepEqual(await get(dispatch, path), await get(reference, path));
    }
  } finally {
    gate.resolve();
  }
  assert.ok(reads >= 5);
  assert.deepEqual(await pending, await get(reference, 'featured-vehicles'));
});
