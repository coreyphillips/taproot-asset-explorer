import { fetchLatest, formatSupply, getAsset, loadCatalog, loadOverview, searchAssets } from './data.js';

const $ = id => document.getElementById(id);
const pageSize = 12;
const numbers = new Intl.NumberFormat('en-US');
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const colors = ['#9db3ed', '#e4ab87', '#9fd4a6', '#b8a3dd', '#d6bd82', '#93cace', '#dca0b2'];
let latest = null;
let overview = null;
let catalog = null;
let records = [];
let loading = false;
let started = false;
let indexWanted = false;
let indexPending = false;
let indexFailed = false;
let status = '';
let lastList = '#';
let detailVersion = 0;
let debounce;
let hasOpenedDetail = false;

function node(tag, className, value) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (value != null) el.textContent = value;
  return el;
}

function glyph(path, viewBox = '0 0 24 24') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(ns, 'path');
  shape.setAttribute('d', path);
  svg.append(shape);
  return svg;
}

function face(asset) {
  const seed = (asset.groupKey || asset.id).slice(-64);
  const wrap = node('span', 'asset-face' + (asset.type === 'collectible' ? ' collectible' : ''));
  wrap.style.setProperty('--face', colors[parseInt(seed.slice(-2), 16) % colors.length]);
  let pixels = '';
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 3; x++) {
      if (parseInt(seed[y * 3 + x], 16) >= 7 || (x === 2 && y === 2)) {
        pixels += 'M' + (x + 1) + ' ' + (y + 1) + 'h1v1h-1z';
        if (x < 2) pixels += 'M' + (5 - x) + ' ' + (y + 1) + 'h1v1h-1z';
      }
    }
  }
  wrap.append(glyph(pixels, '0 0 7 7'));
  wrap.setAttribute('aria-hidden', 'true');
  return wrap;
}

function pill(asset) {
  const collectible = asset.type === 'collectible';
  return node('span', 'type-pill' + (collectible ? ' collectible' : ''), collectible ? 'Collectible' : 'Fungible');
}

function mintDate(seconds, full = false) {
  if (!seconds || !Number.isFinite(seconds)) return 'Date unavailable';
  const date = new Date(seconds * 1000);
  return full ? dateTime.format(date) + ' UTC' : dateOnly.format(date);
}

function amount(raw, decimals) {
  return raw == null ? 'Unavailable' : formatSupply(raw, decimals);
}

function row(asset) {
  const tr = node('tr');
  const nameCell = node('td');
  const link = node('a', 'asset-link');
  link.href = '#asset/' + asset.id;
  const identity = node('span', 'asset-identity');
  identity.append(node('strong', '', asset.name), node('small', 'mono', asset.id.slice(0, 8) + '…' + asset.id.slice(-6)));
  link.append(face(asset), identity);
  nameCell.append(link);
  const type = node('td');
  type.append(pill(asset));
  const supply = node('td', 'numeric', amount(asset.groupSupply ?? asset.supply, asset.decimals));
  supply.title = asset.groupKey ? 'Total reported group supply' : 'Reported asset supply';
  const height = node('td', 'block-cell');
  height.append(node('span', 'mono', asset.height ? numbers.format(asset.height) : 'Unknown'), node('small', '', mintDate(asset.timestamp)));
  const action = node('td', 'go-cell');
  const go = node('a', 'row-go');
  go.href = link.href;
  go.tabIndex = -1;
  go.setAttribute('aria-label', 'View ' + asset.name);
  go.append(glyph('M9 5l7 7-7 7'));
  action.append(go);
  tr.append(nameCell, type, supply, height, action);
  return tr;
}

function listRoute() {
  const params = new URLSearchParams(location.hash.startsWith('#?') ? location.hash.slice(2) : '');
  const type = params.get('type');
  return {
    query: params.get('q') || '',
    type: ['normal', 'collectible'].includes(type) ? type : 'all',
    page: Math.max(1, parseInt(params.get('page'), 10) || 1),
  };
}

function changeList({ query = $('search').value.trim(), type = $('type-filter').value.toLowerCase(), page = 1 } = {}, replace = false) {
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (type !== 'all') params.set('type', type);
  if (page > 1) params.set('page', page);
  const hash = params.size ? '#?' + params : '#';
  if (replace) {
    history.replaceState(null, '', hash);
    renderRoute();
  } else if (location.hash !== hash) {
    location.hash = hash;
  } else {
    renderRoute();
  }
}

function formatFetched(iso) {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? dateTime.format(time) + ' UTC' : 'time unavailable';
}

function updateStatus() {
  const parts = [];
  if (latest) parts.push((latest.source === 'live' ? 'Feed checked ' : 'Saved feed from ') + formatFetched(latest.fetchedAt));
  else if (overview) parts.push('Saved feed from ' + formatFetched(overview.fetchedAt));
  else if (loading) parts.push('Loading recent mints');
  if (catalog || (overview && latest?.source === 'live')) parts.push('Search index from ' + formatFetched((catalog || overview).fetchedAt));
  if (indexPending) parts.push('Loading search index');
  if (indexFailed) parts.push('Index refresh unavailable');
  if (status) parts.push(status);
  $('status').textContent = parts.join(' · ');
}

function mergeCatalog() {
  const byId = new Map();
  const snapshot = catalog || overview;
  for (const item of snapshot?.assets || []) byId.set(item.id, item);
  // A recent live response can include assets minted after the index was built.
  // If the feed also came from disk, prefer whichever snapshot is newer.
  for (const item of latest || []) {
    if (!byId.has(item.id) || latest.source === 'live' || latest.fetchedAt >= snapshot?.fetchedAt) byId.set(item.id, item);
  }
  records = Array.from(byId.values()).sort((a, b) => b.height - a.height || b.timestamp - a.timestamp || a.id.localeCompare(b.id));
  const placeholder = loading || indexPending ? '…' : 'N/A';
  const count = catalog ? records.length : overview?.assetCount;
  const collectibles = catalog ? records.filter(x => x.type === 'collectible').length : overview?.collectibleCount;
  $('asset-count').textContent = count == null ? placeholder : numbers.format(count);
  $('latest-block').textContent = records[0]?.height ? numbers.format(records[0].height) : placeholder;
  $('collectible-count').textContent = collectibles == null ? placeholder : numbers.format(collectibles);
  updateStatus();
  if ($('detail').hidden) renderList();
}

function renderList() {
  const { query, type, page } = listRoute();
  const results = query || type !== 'all' ? searchAssets(records, { query, type }) : records;
  const total = !query && type === 'all' && !catalog && !indexFailed
    ? Math.max(results.length, overview?.assetCount || 0) : results.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const visiblePage = Math.min(page, pages);
  const offset = (visiblePage - 1) * pageSize;
  $('feed-title').textContent = query ? 'Search results' : 'Recent mints';
  const partial = !catalog && (query || type !== 'all' || !overview || indexFailed);
  $('result-count').textContent = (partial ? 'Recent feed · ' : '') + numbers.format(total) + (total === 1 ? ' asset' : ' assets');
  const items = results.slice(offset, offset + pageSize);
  $('feed-body').replaceChildren(...items.map(row));
  const empty = $('empty');
  empty.hidden = items.length > 0;
  empty.textContent = indexPending || (loading && !records.length) ? 'Loading assets…' : !catalog && !records.length
    ? 'Asset data is unavailable. Use Refresh to try again.'
    : !catalog ? 'No matches in the recent feed. Refresh to retry the full search index.'
    : 'No assets match your filters. Try a different name, asset ID or group key.';
  $('page-info').textContent = 'Page ' + numbers.format(visiblePage) + ' of ' + numbers.format(pages);
  $('prev').disabled = visiblePage === 1;
  $('next').disabled = visiblePage >= pages;
  $('prev').dataset.page = String(visiblePage - 1);
  $('next').dataset.page = String(visiblePage + 1);
}

async function readIndex() {
  if (indexPending) return;
  indexWanted = true;
  indexPending = true;
  indexFailed = false;
  updateStatus();
  try {
    catalog = await loadCatalog();
  } catch {
    indexFailed = true;
  } finally {
    indexPending = false;
    mergeCatalog();
  }
}

async function refresh() {
  if (loading) return;
  loading = true;
  started = true;
  $('refresh').disabled = true;
  $('refresh').setAttribute('aria-busy', 'true');
  status = '';
  updateStatus();
  await Promise.all([
    loadOverview().then(result => { overview = result; }).catch(() => {
      // A source-only preview still has access to the live feed.
    }).finally(mergeCatalog),
    fetchLatest({ limit: 40 }).then(result => { latest = result; }).catch(() => {
      status = 'Latest feed unavailable';
    }).finally(mergeCatalog),
    indexWanted ? readIndex() : null,
  ]);
  loading = false;
  $('refresh').disabled = false;
  $('refresh').removeAttribute('aria-busy');
  mergeCatalog();
}

function copyButton(value, label) {
  const button = node('button', 'copy-button', 'Copy');
  button.type = 'button';
  button.setAttribute('aria-label', 'Copy ' + label);
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = 'Copied';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(button.previousElementSibling);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = 'Selected';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 1700);
  });
  return button;
}

function field(list, label, value, { copy = false, href = '' } = {}) {
  const line = node('div', 'detail-line');
  const dd = node('dd');
  const text = node(href ? 'a' : 'span', copy ? 'mono' : '', value ?? 'Unavailable');
  if (href) {
    text.href = href;
    text.target = '_blank';
    text.rel = 'noopener noreferrer';
  }
  dd.append(text);
  if (copy && value) dd.append(copyButton(value, label));
  line.append(node('dt', '', label), dd);
  list.append(line);
}

function detailCard(title, grid) {
  const section = node('section', 'detail-card');
  const list = node('dl', 'detail-list');
  section.append(node('h2', '', title), list);
  grid.append(section);
  return list;
}

function txUrl(point) {
  return /^[a-f0-9]{64}:\d+$/i.test(point) ? 'https://mempool.space/tx/' + point.split(':')[0] : '';
}

function showDetail(asset, note = '') {
  const header = node('div', 'detail-head');
  const title = node('div', 'detail-title');
  title.append(pill(asset), node('h1', '', asset.name));
  header.append(face(asset), title);
  const grid = node('div', 'detail-grid');
  const issuance = detailCard('Issuance', grid);
  field(issuance, 'Genesis block', asset.height ? numbers.format(asset.height) : 'Unavailable');
  field(issuance, 'Minted', mintDate(asset.timestamp, true));
  field(issuance, asset.groupKey ? 'Anchor asset supply' : 'Asset supply', amount(asset.supply, asset.decimals));
  if (asset.groupKey) field(issuance, 'Group supply', amount(asset.groupSupply, asset.decimals));
  field(issuance, 'Decimal places', asset.decimals);
  const identities = detailCard('Identifiers', grid);
  field(identities, 'Asset ID', asset.id, { copy: true });
  if (asset.groupKey) field(identities, 'Group key', asset.groupKey, { copy: true });
  field(identities, 'Genesis outpoint', asset.genesisPoint, { copy: true, href: txUrl(asset.genesisPoint) });
  field(identities, 'Anchor outpoint', asset.anchorPoint, { copy: true, href: txUrl(asset.anchorPoint) });
  const content = $('detail-content');
  content.replaceChildren(header, grid);
  if (asset.groupKey) content.append(node('p', 'detail-note', 'This Universe lists the group by its anchor asset. The mint date refers to that anchor.'));
  if (note) content.append(node('p', 'detail-note', note));
  document.title = asset.name + ' | Taproot Atlas';
}

function detailMessage(title, message, retry) {
  const content = $('detail-content');
  content.replaceChildren(node('h1', 'detail-message', title), node('p', 'detail-note', message));
  if (retry) {
    const button = node('button', 'copy-button', 'Retry');
    button.type = 'button';
    button.addEventListener('click', renderRoute);
    content.append(button);
  }
}

async function renderRoute() {
  const version = ++detailVersion;
  const isDetail = location.hash.startsWith('#asset/');
  $('catalog').hidden = isDetail;
  $('detail').hidden = !isDetail;
  if (!isDetail) {
    document.title = 'Taproot Atlas | Taproot Asset Explorer';
    lastList = location.hash || '#';
    const { query, type, page } = listRoute();
    if ($('search').value.trim() !== query) $('search').value = query;
    $('type-filter').value = type.toUpperCase();
    $('clear-search').hidden = !query;
    if (!started) refresh();
    if ((query || type !== 'all' || page > 1) && !indexWanted) readIndex();
    renderList();
    if (hasOpenedDetail) $('feed-title').focus({ preventScroll: true });
    hasOpenedDetail = false;
    return;
  }
  hasOpenedDetail = true;
  clearTimeout(debounce);
  $('back-link').href = lastList;
  $('back-link').focus({ preventScroll: true });
  window.scrollTo(0, 0);
  const id = location.hash.slice(7).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(id)) {
    detailMessage('Invalid asset ID', 'An asset ID contains 64 hexadecimal characters.');
    return;
  }
  const cached = latest?.find(asset => asset.id === id) || overview?.assets.find(asset => asset.id === id);
  if (cached) showDetail(cached);
  else detailMessage('Loading asset…', 'Looking up the asset in the mainnet Universe.');
  try {
    const asset = await getAsset(id, { onSnapshot(snapshot) {
      if (version === detailVersion && !cached) showDetail(snapshot, 'Saved Universe record from ' + formatFetched(snapshot.fetchedAt) + '.');
    } });
    if (version !== detailVersion) return;
    if (asset) showDetail(asset, asset.source === 'snapshot' ? 'Saved Universe record from ' + formatFetched(asset.fetchedAt) + '.' : '');
    else if (!cached) detailMessage('Asset not found', 'This Universe has no indexed record for that ID.');
  } catch {
    if (version !== detailVersion) return;
    const fallback = cached || records.find(item => item.id === id);
    if (fallback) showDetail(fallback, 'The detail service is unavailable. Showing available index data.');
    else detailMessage('Asset lookup unavailable', 'The Universe and saved detail record could not be reached.', true);
  }
}

$('search-form').addEventListener('submit', event => {
  event.preventDefault();
  clearTimeout(debounce);
  changeList({}, true);
});
$('search').addEventListener('input', () => {
  clearTimeout(debounce);
  $('clear-search').hidden = !$('search').value;
  debounce = setTimeout(() => changeList({}, true), 160);
});
$('clear-search').addEventListener('click', () => {
  clearTimeout(debounce);
  $('search').value = '';
  changeList({}, true);
  $('search').focus();
});
$('type-filter').addEventListener('change', () => { clearTimeout(debounce); changeList(); });
for (const id of ['prev', 'next']) {
  $(id).addEventListener('click', () => {
    changeList({ page: Number($(id).dataset.page) });
    $('feed-title').scrollIntoView({ block: 'start' });
  });
}
$('refresh').addEventListener('click', refresh);
$('feed-title').tabIndex = -1;
document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.target.closest('input,select,textarea,[contenteditable]')) return;
  event.preventDefault();
  if (!$('detail').hidden) changeList();
  requestAnimationFrame(() => $('search').focus());
});
window.addEventListener('hashchange', renderRoute);
document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  $('main').focus();
});
renderRoute();
