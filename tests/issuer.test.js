import test from 'node:test';
import assert from 'node:assert/strict';
import { interpretIssuerData } from '../issuer.js';

const encode = text => new TextEncoder().encode(text);

test('plain UTF-8 issuer descriptions preserve paragraphs and language', () => {
  const description = 'Café du quartier.\n\nCette édition compte dix exemplaires.';
  assert.equal(interpretIssuerData(encode(description), 'opaque').description, description);
});

test('structured issuer metadata works with both wire types', () => {
  const data = encode(JSON.stringify({
    long_name: 'Community Dollar', name: 'USD', ticker: 'CUSD',
    issuer: 'Community Mint', issuer_url: 'https://mint.example',
    description: 'Issued for the annual market.',
  }));
  for (const type of ['json', 'opaque']) {
    assert.deepEqual(interpretIssuerData(data, type), {
      name: 'Community Dollar', ticker: 'CUSD', issuer: 'Community Mint',
      website: 'https://mint.example/', collection: undefined, description: 'Issued for the annual market.',
    });
  }
});

test('only absolute web URLs without credentials are exposed as issuer links', () => {
  for (const url of ['javascript:alert(1)', 'data:text/plain,issuer', '//mint.example', 'https://user:pass@mint.example/']) {
    const result = interpretIssuerData(encode(JSON.stringify({ description: 'Mint details', issuer_url: url })), 'json');
    assert.equal(result.description, 'Mint details');
    assert.equal(result.website, undefined);
  }
});

test('absent fields, malformed JSON, binary data and attachments do not become descriptions', () => {
  const inputs = [
    [encode('{"decimal_display":6}'), 'json'],
    [encode('{'), 'json'],
    [Uint8Array.of(0xff, 0xd8, 0xff), 'opaque'],
    [encode('PDF\u0000data'), 'opaque'],
    [encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'opaque'],
  ];
  for (const [data, type] of inputs) assert.equal(interpretIssuerData(data, type).description, undefined);
});
