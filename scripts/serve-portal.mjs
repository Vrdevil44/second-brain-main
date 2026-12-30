#!/usr/bin/env node
// Minimal zero-dependency local HTTP static server for Second Brain UIs.
// Usage: node scripts/serve-portal.mjs [--port 4173] [--dir portal]
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dirArgIdx = process.argv.indexOf('--dir');
const SERVE_DIR = dirArgIdx !== -1 ? path.resolve(ROOT, process.argv[dirArgIdx + 1]) : path.join(ROOT, 'portal');
const portArgIdx = process.argv.indexOf('--port');
const PORT = Number(portArgIdx !== -1 ? process.argv[portArgIdx + 1] : process.env.PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

const server = createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath.replace(/^\/+/, ''));
  const target = path.resolve(SERVE_DIR, rel);
  if (!target.startsWith(SERVE_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const st = statSync(target);
    const file = st.isDirectory() ? path.join(target, 'index.html') : target;
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(readFileSync(file));
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Second Brain portal running at http://127.0.0.1:${PORT}`);
});
