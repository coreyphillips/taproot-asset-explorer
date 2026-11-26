import { readCborMetadata } from './issuer-cbor.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const controlCharacters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;
const maxMetadataBytes = 1024 * 1024;
const ipfsGateway = 'https://ipfs.io/ipfs/';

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

function rasterType(bytes) {
  const header = String.fromCharCode(...bytes.subarray(0, 16));
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif';
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp';
  if (['ftypavif', 'ftypavis'].includes(header.slice(4, 12))) return 'image/avif';
}

function svgDocument(text) {
  return /^\s*(?:<\?xml\b[^?]*\?>\s*)?<svg(?:\s|\/?>)/u.test(text) && !/<!DOCTYPE|<!ENTITY/i.test(text);
}

// Issuer data URLs are used exclusively as <img> sources, including SVG.
// Never insert the decoded markup into the document or an interactive embed.
function inlineImage(bytes, mime) {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return 'data:' + mime + ';base64,' + btoa(binary);
}

function artwork(value) {
  const text = readable(value);
  if (!text || text.length > maxMetadataBytes) return undefined;
  if (/^data:/i.test(text)) {
    const match = /^data:(image\/(?:png|jpeg|gif|webp|avif|svg\+xml))(?:;charset=utf-8)?(;base64)?,/i.exec(text);
    if (!match) return undefined;
    const mime = match[1].toLowerCase();
    const content = text.slice(match[0].length);
    try {
      if (!match[2]) {
        if (mime !== 'image/svg+xml') return undefined;
        const svg = decodeURIComponent(content);
        return svgDocument(svg) ? inlineImage(new TextEncoder().encode(svg), mime) : undefined;
      }
      const bytes = Uint8Array.from(atob(content), char => char.charCodeAt(0));
      const valid = mime === 'image/svg+xml' ? svgDocument(utf8.decode(bytes)) : mime === rasterType(bytes);
      if (valid) return 'data:' + mime + ';base64,' + content;
    } catch {
      // Ignore malformed data and continue looking for another artwork field.
    }
    return undefined;
  }
  if (text.length > 8192 || /[\\\s]/u.test(text)) return undefined;
  if (/^https:\/\//i.test(text)) return website(text);
  const ipfs = /^ipfs:\/\/(?:ipfs\/)?(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{10,120})(\/[^?#]*)?$/u.exec(text);
  if (ipfs) {
    const prefix = ipfsGateway + ipfs[1];
    if (!ipfs[2]) return prefix;
    const url = new URL(prefix + ipfs[2]);
    if (url.href.startsWith(prefix + '/')) return url.href;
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
    image: artwork(value.logo_image) || artwork(value.image) || artwork(value.image_uri) ||
      artwork(value.image_url) || artwork(value.logo_url) || artwork(value.logo),
  };
}

// Opaque metadata can contain an image, UTF-8 text, or a collectible envelope.
export function interpretIssuerData(bytes, type) {
  if (bytes.length > maxMetadataBytes) return {};
  if (type === 'opaque') {
    const raster = rasterType(bytes);
    if (raster) return { image: inlineImage(bytes, raster) };
  }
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
  if (type === 'opaque' && svgDocument(text)) return { image: inlineImage(bytes, 'image/svg+xml') };
  if (type === 'opaque' && /^data:/i.test(text)) return { image: artwork(text) };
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
