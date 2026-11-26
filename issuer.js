import { readCborMetadata } from './issuer-cbor.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const controlCharacters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;

function readable(value) {
  if (typeof value !== 'string' || controlCharacters.test(value)) return undefined;
  return value.trim() || undefined;
}

function website(value) {
  const text = readable(value);
  if (!text || !/^https?:\/\//i.test(text) || /\s/u.test(text)) return undefined;
  try {
    const url = new URL(text);
    if (!url.username && !url.password) return url.href;
  } catch {
    // A malformed issuer link does not invalidate the description.
  }
}

function fields(value) {
  const issuer = value.issuer;
  return {
    description: readable(value.description),
    name: readable(value.long_name) || readable(value.name),
    ticker: readable(value.ticker) || readable(value.symbol),
    issuer: readable(issuer) || readable(issuer?.name),
    collection: readable(value.collection),
    website: website(value.issuer_url) || website(issuer?.url) || website(value.website) || website(value.external_url),
  };
}

// Metadata can be free-form bytes, including binary documents. Only surface
// readable issuer text and the fields used by wallets and the metadata guide.
export function interpretIssuerData(bytes, type) {
  // Some collectibles use CBOR maps inside opaque Taproot Assets metadata.
  if (type === 'opaque' && (bytes[0] >>> 5) === 5) {
    const record = readCborMetadata(bytes);
    return record ? fields(record) : {};
  }
  let text;
  try {
    text = readable(utf8.decode(bytes));
  } catch {
    return {};
  }
  if (!text) return {};
  if (type === 'json' || ['{', '[', '"'].includes(text[0])) {
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      if (type === 'json') return {};
    }
    if (value !== undefined) {
      if (typeof value === 'string') return { description: readable(value) };
      if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
      return fields(value);
    }
  }
  if (/^(?:%PDF-|data:|<\?xml\b|<!doctype\b|<svg\b|<html\b)/iu.test(text)) return {};
  return { description: text };
}
