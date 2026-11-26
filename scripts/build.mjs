import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { outputRoot, projectRoot, siteFiles } from './site.mjs';

const { values } = parseArgs({ options: { 'static-only': { type: 'boolean' } } });
const staging = await mkdtemp(join(projectRoot, '.dist-'));

async function writeSnapshot() {
  const { fetchUniverseCatalog, packCatalog } = await import('../data.js');
  const catalog = await fetchUniverseCatalog({
    onProgress: count => console.log(`Read ${count} unique assets from the Universe.`),
  });
  if (!catalog.assets.length) {
    throw new Error('The Universe returned an empty catalog. Keeping the previous build.');
  }

  const directory = join(staging, 'data');
  await mkdir(join(directory, 'details'), { recursive: true });
  const compact = JSON.stringify(packCatalog(catalog));
  const latest = {
    assets: catalog.assets.slice(0, 40),
    fetchedAt: catalog.fetchedAt,
    source: 'snapshot',
    assetCount: catalog.assets.length,
    collectibleCount: catalog.assets.filter(asset => asset.type === 'collectible').length,
  };
  await writeFile(join(directory, 'catalog.json'), compact);
  await writeFile(join(directory, 'latest.json'), JSON.stringify(latest));

  const buckets = new Map();
  for (const asset of catalog.assets) {
    const prefix = asset.id.slice(0, 2);
    if (!/^[0-9a-f]{2}$/.test(prefix)) throw new Error('Invalid snapshot asset ID.');
    if (!buckets.has(prefix)) buckets.set(prefix, []);
    buckets.get(prefix).push(asset);
  }
  for (const [prefix, assets] of buckets) {
    const shard = { fetchedAt: catalog.fetchedAt, assets };
    await writeFile(join(directory, 'details', prefix + '.json'), JSON.stringify(shard));
  }

  const mib = bytes => (bytes / 1048576).toFixed(1);
  console.log(`Indexed ${catalog.assets.length} assets in ${buckets.size} detail files.`);
  console.log(`Search index is ${mib(Buffer.byteLength(compact))} MiB (${mib(gzipSync(compact).length)} MiB gzipped).`);
}

try {
  if (!values['static-only']) await writeSnapshot();
  for (const name of siteFiles) {
    await copyFile(join(projectRoot, name), join(staging, name));
  }
  await rm(outputRoot, { recursive: true, force: true });
  await rename(staging, outputRoot);
  console.log('Built the public site in dist/.');
} finally {
  await rm(staging, { recursive: true, force: true });
}
