import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchLatest, fetchUniverseCatalog, formatSupply, getAsset, loadCatalog, loadOverview, packCatalog, searchAssets } from '../data.js';

const firstId = '12'.repeat(32);
const secondId = 'ff'.repeat(32);
const key = '02' + 'ab'.repeat(32);
const savedAt = '2026-08-01T00:00:00.000Z';

function entry(id, height, grouped = false) {
  const asset = {
    asset_id: id, asset_name: grouped ? 'Golden Leaves' : 'Beignet', asset_type: grouped ? 'COLLECTIBLE' : 'NORMAL',
    total_supply: '900719925474099399', decimal_display: grouped ? 0 : 2,
    genesis_height: height, genesis_timestamp: '1785542222', genesis_point: firstId + ':2', anchor_point: secondId + ':0',
  };
  return {
    asset: grouped ? null : asset, group_anchor: grouped ? asset : null, group_key: grouped ? key : '',
    group_supply: grouped ? '1' : '0', total_proofs: '7', total_syncs: '5',
  };
}

function serve(t, handler) {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    options.signal.throwIfAborted();
    const data = await handler(new URL(url));
    return Response.json(data);
  });
}

test('normalizes grouped and individual confirmed mints, deduplicates anchors, paginates by source row count', async t => {
  const offsets = [];
  serve(t, url => {
    const offset = url.searchParams.get('offset');
    offsets.push(offset);
    assert.equal(url.searchParams.get('sort_by'), 'SORT_BY_ASSET_ID');
    const rows = offset ? [entry(secondId, 200, true)] : [entry(firstId, 110), entry(firstId, 110), entry(secondId, 0)];
    return { asset_stats: rows, has_more: !offset };
  });
  const catalog = await fetchUniverseCatalog();
  assert.deepEqual(offsets, [null, '3']);
  assert.deepEqual(catalog.assets.map(a => a.id), [secondId, firstId]);
  const [group, individual] = catalog.assets;
  assert.equal(group.groupKey, key);
  assert.equal(group.groupSupply, '1');
  assert.equal(group.anchorPoint, secondId + ':0');
  assert.equal(individual.groupKey, null);
  assert.equal(individual.supply, '900719925474099399');
  assert.equal(individual.proofs, '7');
  assert.equal(individual.syncs, '5');
  assert.ok(Number.isFinite(Date.parse(catalog.fetchedAt)));
});

test('an upstream pagination loop cannot become a search catalog', async t => {
  const rows = [entry(firstId, 100), entry(secondId, 110)];
  serve(t, () => ({ asset_stats: rows, has_more: true }));
  await assert.rejects(fetchUniverseCatalog(), /same page/);
});

test('feed dispatches by block height and provides live or saved provenance', async t => {
  let upstreamDown = false;
  serve(t, url => {
    if (url.protocol === 'https:') {
      assert.equal(url.searchParams.get('sort_by'), 'SORT_BY_GENESIS_HEIGHT');
      assert.equal(url.searchParams.get('direction'), 'SORT_DIRECTION_DESC');
      if (upstreamDown) throw new Error('Unavailable');
      return { asset_stats: [entry(firstId, 800), entry(secondId, 900)], has_more: false };
    }
    assert.ok(url.pathname.endsWith('/data/latest.json'));
    return { assets: [{ id: secondId }], assetCount: 10, collectibleCount: 3, fetchedAt: savedAt };
  });
  const live = await fetchLatest();
  assert.deepEqual(live.map(a => a.height), [900, 800]);
  assert.equal(live.source, 'live');
  upstreamDown = true;
  const snapshot = await fetchLatest();
  assert.equal(snapshot.source, 'snapshot');
  assert.equal(snapshot.fetchedAt, savedAt);
  const overview = await loadOverview();
  assert.equal(overview.assetCount, 10);
  assert.equal(overview.collectibleCount, 3);
});

test('compact catalog round-trips searchable fields with substring, ID and group-key matching', async t => {
  let packed;
  serve(t, url => url.protocol === 'https:'
    ? { asset_stats: [entry(firstId, 600), entry(secondId, 900, true)], has_more: false }
    : packed);
  const live = await fetchUniverseCatalog();
  packed = packCatalog(live);
  const catalog = await loadCatalog();
  assert.equal(catalog.assets[0].supply, live.assets[0].supply);
  assert.equal(catalog.fetchedAt, live.fetchedAt);
  assert.equal(catalog.source, 'snapshot');
  for (const query of ['lden l', secondId, key.toUpperCase(), key.slice(0, 16)]) {
    assert.deepEqual(searchAssets(catalog.assets, { query, type: 'collectible' }).map(a => a.id), [secondId]);
  }
  assert.deepEqual(searchAssets(catalog.assets, { query: 'gNe', type: 'normal' }).map(a => a.id), [firstId]);
  assert.deepEqual(searchAssets(catalog.assets, { query: 'Leaves', type: 'normal' }), []);
});

test('exact ID uses base64, validates the returned group anchor and reads only its matching static shard', async t => {
  let mode = 'live';
  let shardRows = [{ id: secondId }];
  serve(t, url => {
    if (url.protocol !== 'https:') {
      assert.ok(url.pathname.endsWith('/details/ff.json'));
      return { assets: shardRows, fetchedAt: savedAt };
    }
    assert.equal(url.searchParams.get('asset_id_filter'), Buffer.from(secondId, 'hex').toString('base64'));
    if (mode === 'down') throw new Error('Offline');
    return { asset_stats: [entry(mode === 'live' ? secondId : firstId, 500, true)], has_more: false };
  });
  assert.equal(await getAsset('invalid'), null);
  assert.equal((await getAsset(secondId.toUpperCase())).source, 'live');
  mode = 'wrong anchor';
  const saved = await getAsset(secondId);
  assert.equal(saved.source, 'snapshot');
  assert.equal(saved.fetchedAt, savedAt);
  shardRows = [];
  assert.equal(await getAsset(secondId), null);
  mode = 'down';
  await assert.rejects(getAsset(secondId), /unavailable/);
});

test('preview renders during a slow live lookup and reuses its shard when the Universe fails', async t => {
  let reads = 0;
  let failLive;
  serve(t, url => {
    if (url.protocol === 'https:') return new Promise((resolve, reject) => { failLive = reject; });
    reads++;
    return { assets: [{ id: firstId }], fetchedAt: savedAt };
  });
  let seen;
  const previewed = new Promise(resolve => { seen = resolve; });
  const detail = getAsset(firstId, { onSnapshot: seen });
  assert.equal((await previewed).source, 'snapshot');
  failLive(new Error('Offline'));
  assert.equal((await detail).source, 'snapshot');
  assert.equal(reads, 1);
});

test('a late snapshot never replaces an already displayed live detail', async t => {
  let resolveShard;
  let callbacks = 0;
  serve(t, url => url.protocol === 'https:'
    ? { asset_stats: [entry(firstId, 10)], has_more: false }
    : new Promise(resolve => { resolveShard = resolve; }));
  assert.equal((await getAsset(firstId, { onSnapshot: () => callbacks++ })).source, 'live');
  resolveShard({ assets: [{ id: firstId }], fetchedAt: savedAt });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(callbacks, 0);
});

test('decimal display preserves large integer precision and fractional units', () => {
  assert.equal(formatSupply('900719925474099399', 2), '9,007,199,254,740,993.99');
  assert.equal(formatSupply('1', 8), '0.00000001');
  assert.equal(formatSupply('12300000', 6), '12.3');
  assert.equal(formatSupply('0', 6), '0');
  assert.equal(formatSupply('29000'), '29,000');
  assert.equal(formatSupply('bogus', 2), 'Unavailable');
});
