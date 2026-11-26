const statsUrl = 'https://universe.lightning.finance/v1/taproot-assets/universe/stats/assets';
const idPattern = /^[a-f0-9]{64}$/i;
const pageSize = 12000;

function unsigned(value, fallback = '0') {
  if (typeof value === 'string' && /^\d+$/.test(value)) return value;
  if (Number.isSafeInteger(value) && value >= 0) return String(value);
  return fallback;
}

export function formatSupply(raw, decimals = 0) {
  const digits = unsigned(raw, '');
  if (!digits || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return 'Unavailable';
  const padded = digits.padStart(decimals + 1, '0');
  const whole = (decimals ? padded.slice(0, -decimals) : padded).replace(/^0+(?=\d)/, '');
  const fraction = decimals ? padded.slice(-decimals).replace(/0+$/, '') : '';
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? '.' + fraction : '');
}

function normalize(snapshot) {
  const asset = snapshot.asset ?? snapshot.group_anchor;
  if (!asset || !idPattern.test(asset.asset_id) || !Number.isInteger(asset.genesis_height) || asset.genesis_height <= 0) return null;
  const type = { NORMAL: 'normal', COLLECTIBLE: 'collectible' }[asset.asset_type];
  if (!type) return null;
  return {
    id: asset.asset_id.toLowerCase(), name: asset.asset_name || 'Unnamed asset', type,
    height: asset.genesis_height, timestamp: Number(unsigned(asset.genesis_timestamp)),
    supply: unsigned(asset.total_supply), decimals: asset.decimal_display ?? 0,
    groupKey: snapshot.group_key?.toLowerCase() || null,
    groupSupply: snapshot.group_key ? unsigned(snapshot.group_supply) : null,
    genesisPoint: asset.genesis_point || null, anchorPoint: asset.anchor_point || null,
    proofs: unsigned(snapshot.total_proofs), syncs: unsigned(snapshot.total_syncs),
  };
}

function newestFirst(a, b) {
  return b.height - a.height || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

async function json(url, signal, timeout = 12000) {
  const timer = AbortSignal.timeout(timeout);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timer]) : timer });
  if (!response.ok) throw new Error('Request failed (HTTP ' + response.status + ').');
  return response.json();
}

async function page(params, signal, timeout) {
  const url = new URL(statsUrl);
  url.search = new URLSearchParams(params).toString();
  const result = await json(url, signal, timeout);
  if (!Array.isArray(result.asset_stats) || typeof result.has_more !== 'boolean') {
    throw new Error('The Universe returned an unreadable asset page.');
  }
  return result;
}

async function collect(limit, { signal, onProgress, forBuild = false } = {}) {
  const assets = new Map();
  let offset = 0;
  let lastPage;
  const size = forBuild ? pageSize : Math.min(500, limit * 2);
  while (assets.size < limit) {
    const params = {
      sort_by: forBuild ? 'SORT_BY_ASSET_ID' : 'SORT_BY_GENESIS_HEIGHT',
      direction: forBuild ? 'SORT_DIRECTION_ASC' : 'SORT_DIRECTION_DESC',
      limit: size,
    };
    if (offset) params.offset = offset;
    let result;
    for (let attempt = 1; ; attempt++) {
      try {
        result = await page(params, signal, forBuild ? 180000 : 12000);
        break;
      } catch (error) {
        if (!forBuild || attempt >= 3 || signal?.aborted) throw error;
        await new Promise(resolve => setTimeout(resolve, attempt * 1000));
      }
    }
    const rows = result.asset_stats;
    if (result.has_more && !rows.length) throw new Error('The Universe returned an empty intermediate page.');
    // A group anchor may appear more than once, including across a page boundary.
    // Compare whole pages. A single shared anchor is not evidence of a stuck cursor.
    const signature = JSON.stringify(rows);
    if (signature === lastPage) {
      const ids = new Set(rows.map(row => (row.asset ?? row.group_anchor)?.asset_id));
      if (ids.size > 1 || (await page({ ...params, offset: 2147483646, limit: 1 }, signal)).asset_stats.length) {
        throw new Error('The Universe returned the same page for different offsets.');
      }
    }
    lastPage = signature;
    for (const snapshot of rows) {
      const asset = normalize(snapshot);
      if (asset && !assets.has(asset.id)) assets.set(asset.id, asset);
    }
    offset += rows.length;
    onProgress?.(assets.size);
    if (!result.has_more) break;
  }
  return Array.from(assets.values()).sort(newestFirst).slice(0, limit);
}

export async function fetchUniverseCatalog(options = {}) {
  const assets = await collect(Infinity, { ...options, forBuild: true });
  if (!assets.length) throw new Error('The Universe returned no confirmed assets.');
  return { assets, fetchedAt: new Date().toISOString(), source: 'live' };
}

// Keep the frequently downloaded search index small. Outpoints and counters
// live in detail shards, which are downloaded only when someone opens an asset.
export function packCatalog({ assets, fetchedAt }) {
  return {
    version: 1, fetchedAt,
    rows: assets.map(a => [a.id, a.name, a.type === 'collectible' ? 1 : 0, a.height,
      a.timestamp, a.supply, a.decimals, ...(a.groupKey ? [a.groupKey, a.groupSupply] : [])]),
  };
}

function staticUrl(name) {
  return new URL('./data/' + name, import.meta.url);
}

export async function loadCatalog({ signal } = {}) {
  const index = await json(staticUrl('catalog.json'), signal, 90000);
  if (index.version !== 1 || !Array.isArray(index.rows) || !index.fetchedAt) throw new Error('The search catalog is unavailable.');
  return {
    assets: index.rows.map(([id, name, collectible, height, timestamp, supply, decimals, groupKey, groupSupply]) => ({
      id, name, type: collectible ? 'collectible' : 'normal', height, timestamp,
      supply, decimals, groupKey: groupKey ?? null, groupSupply: groupSupply ?? null,
    })),
    source: 'snapshot', fetchedAt: index.fetchedAt,
  };
}

function feed(assets, source, fetchedAt) {
  return Object.defineProperties(assets, {
    source: { value: source }, fetchedAt: { value: fetchedAt },
  });
}

export async function loadOverview({ signal } = {}) {
  const snapshot = await json(staticUrl('latest.json'), signal);
  if (!Array.isArray(snapshot.assets) || !snapshot.fetchedAt) throw new Error('The latest asset snapshot is unavailable.');
  return { ...snapshot, source: 'snapshot' };
}

export async function fetchLatest({ limit = 30, signal } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError('Feed limit must be between 1 and 500.');
  try {
    const assets = await collect(limit, { signal });
    return feed(assets, 'live', new Date().toISOString());
  } catch (error) {
    if (signal?.aborted) throw error;
    const snapshot = await loadOverview({ signal });
    return feed(snapshot.assets.slice(0, limit), 'snapshot', snapshot.fetchedAt);
  }
}

export function searchAssets(assets, { query = '', type = 'all' } = {}) {
  const term = query.trim().toLowerCase();
  return assets.filter(asset => {
    if (type === 'grouped' ? !asset.groupKey : type !== 'all' && asset.type !== type) return false;
    return !term || asset.name.toLowerCase().includes(term) || asset.id.includes(term) || asset.groupKey?.includes(term);
  });
}

async function readDetailSnapshot(id, signal) {
  const shard = await json(staticUrl('details/' + id.slice(0, 2) + '.json'), signal);
  const assets = Array.isArray(shard) ? shard : shard.assets;
  if (!Array.isArray(assets)) throw new Error('The asset detail snapshot is unavailable.');
  const asset = assets.find(asset => asset.id === id);
  return asset ? { ...asset, source: 'snapshot', fetchedAt: shard.fetchedAt ?? null } : null;
}

export async function getAsset(id, { signal, onSnapshot } = {}) {
  if (typeof id !== 'string' || !idPattern.test(id)) return null;
  id = id.toLowerCase();
  const bytes = id.match(/../g).map(pair => Number.parseInt(pair, 16));
  const encoded = btoa(String.fromCharCode(...bytes));
  // A copied detail link can render its saved record while the live lookup runs.
  // Once the live request finishes, a late snapshot must not replace its result.
  let waiting = true;
  const preview = onSnapshot && readDetailSnapshot(id, signal).then(asset => {
    if (waiting && asset && !signal?.aborted) onSnapshot(asset);
    return asset;
  }).catch(() => null);
  let liveRead = false;
  try {
    const result = await page({ asset_id_filter: encoded, limit: 10 }, signal, 9000);
    liveRead = true;
    const asset = result.asset_stats.map(normalize).find(asset => asset?.id === id);
    if (asset) return { ...asset, source: 'live', fetchedAt: new Date().toISOString() };
  } catch (error) {
    if (signal?.aborted) throw error;
  } finally {
    waiting = false;
  }
  try {
    const asset = await (preview || readDetailSnapshot(id, signal));
    signal?.throwIfAborted();
    if (asset) return asset;
    if (!liveRead) throw new Error('The Universe is unavailable and the saved catalog has no record of this ID.');
    return null;
  } catch (error) {
    if (!liveRead || signal?.aborted) throw error;
    return null;
  }
}
