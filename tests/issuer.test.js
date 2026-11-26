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
      website: 'https://mint.example/', collection: undefined, image: undefined, description: 'Issued for the annual market.',
    });
  }
});

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ90AAAAASUVORK5CYII=';
const svgText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><circle r="1"/></svg>';
const svg = 'data:image/svg+xml;base64,' + Buffer.from(svgText).toString('base64');

test('reads image metadata from JSON, opaque image files and image data URLs', () => {
  for (const [input, type, expected] of [
    [encode(JSON.stringify({ logo_image: svg })), 'json', svg],
    [encode(JSON.stringify({ image_uri: png })), 'opaque', png],
    [encode(png), 'opaque', png],
    [Buffer.from(png.split(',')[1], 'base64'), 'opaque', png],
    [encode(svgText), 'opaque', svg],
    [encode('data:image/svg+xml,' + encodeURIComponent(svgText)), 'opaque', svg],
    [encode(JSON.stringify({ image: 'https://mint.example/asset.webp' })), 'json', 'https://mint.example/asset.webp'],
  ]) {
    assert.equal(interpretIssuerData(input, type).image, expected);
  }
});

test('ignores unsupported schemes, spoofed media and IPFS paths leaving the CID', () => {
  const cid = 'bafybeihhhqvuta3q3p7mn62lglfpgoyh5zbrapgzkmqpkyhw475wccsgru';
  const record = image => interpretIssuerData(encode(JSON.stringify({ description: 'Art', image })), 'json');
  assert.equal(record('ipfs://' + cid + '/thumb.png').image, 'https://ipfs.io/ipfs/' + cid + '/thumb.png');
  for (const input of [
    'https://user:password@mint.example/p.png', 'javascript:alert(1)', 'file:///tmp/art',
    'data:text/html;base64,PGh0bWw+', 'data:image/png;base64,PGh0bWw+', 'data:image/png;base64,!!!',
    'ipfs://' + cid + '/../other.png', 'ipfs://unknown/art',
  ]) {
    assert.equal(record(input).image, undefined);
    assert.equal(record(input).description, 'Art');
  }
  assert.equal(interpretIssuerData(new Uint8Array(1024 * 1024 + 1), 'opaque').image, undefined);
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
