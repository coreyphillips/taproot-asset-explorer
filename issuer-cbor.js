const decoder = new TextDecoder('utf-8', { fatal: true });
const fields = ['name', 'description', 'collection', 'external_url', 'image', 'image_uri', 'logo_image'];

// Some issuers put a definite-length CBOR envelope in opaque metadata.
// Its display fields are UTF-8 text in the top-level "metadata" map.
export function readCborMetadata(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 1024 * 1024 || bytes[0] >> 5 !== 5) return null;
  let offset = 0;
  let items = 0;

  function take(length) {
    if (length > bytes.length - offset) throw new RangeError('Truncated data');
    const start = offset;
    offset += length;
    return bytes.subarray(start, offset);
  }

  function read(depth) {
    if (depth > 16 || ++items > 4096) throw new RangeError('Envelope is too complex');
    const initial = take(1)[0];
    const major = initial >> 5;
    const argument = initial & 31;
    if (argument >= 28) throw new RangeError('Unsupported CBOR argument');
    const extra = argument < 24 ? null : take(2 ** (argument - 24));
    // Numeric and simple values have no display text; their arguments are consumed above.
    if (major === 7 && argument === 24 && extra[0] < 32) throw new RangeError('Invalid simple value');
    if (major === 0 || major === 1 || major === 7) return null;
    let length = argument;
    if (extra) {
      length = 0;
      for (const byte of extra) length = length * 256 + byte;
    }
    if (length > bytes.length - offset) throw new RangeError('Invalid length');
    if (major === 2) {
      take(length);
      return null;
    }
    if (major === 3) return decoder.decode(take(length));
    if (major === 4) {
      const values = [];
      for (let i = 0; i < length; i++) values.push(read(depth + 1));
      return values;
    }
    if (major !== 5) throw new RangeError('Unsupported CBOR item');
    const map = new Map();
    for (let i = 0; i < length; i++) {
      const key = read(depth + 1);
      if (typeof key !== 'string' || map.has(key)) throw new RangeError('Invalid map key');
      map.set(key, read(depth + 1));
    }
    return map;
  }

  try {
    const envelope = read(0);
    const metadata = envelope.get('metadata');
    if (offset !== bytes.length || typeof envelope.get('type') !== 'string') return null;
    if (metadata !== undefined && !(metadata instanceof Map)) return null;
    const output = {};
    for (const key of fields) {
      const value = metadata?.get(key);
      if (typeof value === 'string') output[key] = value;
    }
    const content = envelope.get('content');
    const media = content instanceof Map && content.get('media');
    if (!output.image && Array.isArray(media)) {
      const picture = media.find(item => item instanceof Map && typeof item.get('uri') === 'string' &&
        /^image\/(?:png|jpeg|gif|webp|avif|svg\+xml)$/i.test(item.get('content_type')));
      if (picture) output.image = picture.get('uri');
    }
    return Object.keys(output).length ? output : null;
  } catch {
    return null;
  }
}
