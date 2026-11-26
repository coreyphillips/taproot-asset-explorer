import test from 'node:test';
import assert from 'node:assert/strict';
import { readCborMetadata } from '../issuer-cbor.js';

const bytes = hex => Buffer.from(hex.replace(/\s/g, ''), 'hex');

// A small envelope in the shape used for grouped collectibles. The content
// section carries binary media data and a decoy description outside metadata.
const envelope = bytes(`
  a3 64 74797065 6b 636f6c6c65637469626c65
     67 636f6e74656e74 a2
       65 6d65646961 81 44 00ff00ff
       6b 6465736372697074696f6e 65 6f74686572
     68 6d65746164617461 a4
       64 6e616d65 63 4f6e65
       6b 6465736372697074696f6e 67 4120746f6b656e
       6a 636f6c6c656374696f6e 64 41746c73
       6c 65787465726e616c5f75726c 78 19 68747470733a2f2f6578616d706c652e6f72672f626f617264
`);

test('reads only the nested collectible display fields from a CBOR envelope', () => {
  assert.deepEqual(readCborMetadata(envelope), {
    name: 'One', description: 'A token', collection: 'Atls', external_url: 'https://example.org/board',
  });
  assert.equal(readCborMetadata(bytes('a1646e616d65634f6e65')), null);
});

test('unsupported or malformed CBOR cannot yield partial metadata', () => {
  for (const input of [
    envelope.subarray(0, -1), Buffer.concat([envelope, bytes('00')]),
    bytes('bfff'), bytes('a2616101616102'), bytes('a161615bffffffffffffffff'),
    bytes('a1616161ff'), bytes('a1616101' + '00'.repeat(1024 * 1024)),
    bytes('a16161' + '81'.repeat(20) + '00'), bytes('a16161991000' + '00'.repeat(4096)),
  ]) {
    assert.equal(readCborMetadata(input), null);
  }
});

test('selects image content from a collectible media list', () => {
  const record = bytes(`
    a2 64 74797065 6b 636f6c6c65637469626c65
       67 636f6e74656e74 a1 65 6d65646961 82
         a2 63 757269 67 762e7765626d31 6c 636f6e74656e745f74797065 6a 766964656f2f7765626d
         a2 63 757269 75 68747470733a2f2f6578616d706c652e6f72672f61
            6c 636f6e74656e745f74797065 69 696d6167652f706e67
  `);
  assert.deepEqual(readCborMetadata(record), { image: 'https://example.org/a' });
});
