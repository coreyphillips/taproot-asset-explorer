import { open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { projectRoot, outputRoot, siteFiles } from './site.mjs';

const { values } = parseArgs({
  options: { built: { type: 'boolean' }, port: { type: 'string' } },
});
const port = Number(values.port ?? process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error('Port must be an integer between 0 and 65535.');
}
const mediaTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

const snapshotPath = /^data\/(?:latest|catalog|details\/[a-f0-9]{2})\.json$/;

const server = createServer(async (request, response) => {
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const path = request.url.split('?')[0];
  const name = path === '/' ? 'index.html' : path.slice(1);
  const isSnapshot = snapshotPath.test(name);
  if (!siteFiles.includes(name) && !isSnapshot) {
    response.writeHead(404).end();
    return;
  }

  const directory = values.built || isSnapshot ? outputRoot : projectRoot;
  let file;
  try {
    file = await open(join(directory, name));
    const { size } = await file.stat();
    response.writeHead(200, {
      'Content-Type': mediaTypes[extname(name)],
      'Content-Length': size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (request.method === 'HEAD') {
      response.end();
    } else {
      await pipeline(file.createReadStream({ autoClose: false }), response);
    }
  } catch (error) {
    if (!response.headersSent) {
      response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    } else {
      response.destroy();
    }
  } finally {
    await file?.close();
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Explorer available at http://127.0.0.1:${server.address().port}/`);
});
