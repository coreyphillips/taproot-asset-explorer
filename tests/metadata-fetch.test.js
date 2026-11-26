import test from 'node:test';
import assert from 'node:assert/strict';
import { getAssetMetadata } from '../metadata.js';

const id = '12'.repeat(32);
const otherId = '34'.repeat(32);
const groupKey = '03' + '56'.repeat(32);
const hash = 'ab'.repeat(32);
const txid = '78'.repeat(32);
const scriptKey = '9a'.repeat(32);
const asset = { id, groupKey, anchorPoint: txid + ':3' };
const key = { op_str: asset.anchorPoint, script_key_bytes: scriptKey };

function proof(assetId, type = 'META_TYPE_OPAQUE', content = 'Notes from the issuer') {
  return {
    asset_leaf: { asset: { asset_genesis: { asset_id: assetId, meta_hash: hash } } },
    issuance_data: { meta_reveal: { data: Buffer.from(content).toString('hex'), type, meta_hash: hash } },
  };
}

function mock(t, handler) {
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    signal.throwIfAborted();
    const { pathname, searchParams, origin } = new URL(url);
    assert.equal(origin, 'https://universe.lightning.finance');
    assert.equal(searchParams.get('id.proof_type'), 'PROOF_TYPE_ISSUANCE');
    const path = pathname.split('/universe/')[1];
    paths.push(path);
    const value = handler(path, searchParams);
    return value instanceof Response ? value : Response.json(value);
  });
  return paths;
}

test('reads an individual issuance proof with the returned key and exposes its committed description', async t => {
  const entry = { asset_key: { op: { hash_str: txid, index: 3 }, script_key_str: scriptKey } };
  const paths = mock(t, path => path.startsWith('keys/') ? { entries: [entry] } : proof(id));
  const result = await getAssetMetadata({ id });
  assert.equal(result.format, 'opaque');
  assert.equal(result.hash, hash);
  assert.equal(result.description, 'Notes from the issuer');
  assert.deepEqual(paths, ['keys/asset-id/' + id, 'proofs/asset-id/' + id + '/' + txid + '/3/' + scriptKey]);
});

test('uses grouped keys for older issues and verifies the exact anchor ID before showing JSON', async t => {
  const memberKey = { ...key, script_key_bytes: otherId };
  const paths = mock(t, (path, params) => {
    if (path.startsWith('keys/asset-id/')) return { asset_keys: [] };
    if (path.startsWith('keys/group-key/')) {
      assert.equal(params.get('direction'), 'SORT_DIRECTION_ASC');
      return { asset_keys: [memberKey, key] };
    }
    if (path.endsWith(otherId)) return proof(otherId, 'META_TYPE_OPAQUE', 'Member data');
    return proof(id, 'META_TYPE_JSON', '{"description":"Anchor data","ticker":"ABC"}');
  });
  const result = await getAssetMetadata(asset);
  assert.equal(result.description, 'Anchor data');
  assert.equal(result.ticker, 'ABC');
  assert.equal(result.format, 'json');
  assert.equal(paths.length, 4);
});

test('distinguishes an absent commitment from an unavailable reveal', async t => {
  let result = proof(id);
  result.issuance_data.meta_reveal = null;
  mock(t, path => path.startsWith('keys/') ? { asset_keys: [key] } : result);
  await assert.rejects(getAssetMetadata(asset), /reveal is unavailable/);
  result.asset_leaf.asset.asset_genesis.meta_hash = '0'.repeat(64);
  assert.equal(await getAssetMetadata(asset), null);
});

test('rejects mismatched metadata hashes and malformed payloads', async t => {
  const result = proof(id);
  result.issuance_data.meta_reveal.meta_hash = otherId;
  mock(t, path => path.startsWith('keys/') ? { asset_keys: [key] } : result);
  await assert.rejects(getAssetMetadata(asset), /reveal is unavailable/);
  result.issuance_data.meta_reveal.meta_hash = hash;
  result.issuance_data.meta_reveal.data = '1xz';
  await assert.rejects(getAssetMetadata(asset), /payload/);
});

test('bounds group proof requests and skips unresolved assets without attributing sibling metadata', async t => {
  const paths = mock(t, path => {
    if (path.startsWith('keys/asset-id/')) return { asset_keys: [] };
    if (path.startsWith('keys/group-key/')) return { asset_keys: Array(20).fill(key) };
    return proof(otherId);
  });
  await assert.rejects(getAssetMetadata(asset), /No matching issuance proof/);
  assert.equal(paths.filter(path => path.startsWith('proofs/')).length, 4);
});

test('rejects a malformed key and limits key response bytes before JSON parsing', async t => {
  let result = { asset_keys: [{ ...key, op_str: 'https://example.org' }] };
  const paths = mock(t, () => result);
  await assert.rejects(getAssetMetadata(asset), /Invalid issuance proof key/);
  result = new Response('a'.repeat(64 * 1024 + 1));
  await assert.rejects(getAssetMetadata(asset), /size limit/);
  assert.equal(paths.length, 2);
});
