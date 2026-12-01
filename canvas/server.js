#!/usr/bin/env node
/**
 * a2e canvas — zero-dependency static server + A2E API proxy.
 *
 * The browser never talks to api.a2e.ai directly: that would expose the token
 * to any script on the page and hit CORS. Instead the page posts to
 * /api/a2e/<path> and this server adds `Authorization: Bearer <token>`.
 *
 * Token sources, in order:
 *   1. `X-A2E-Token` request header (what the UI sends; user pastes it in-app)
 *   2. A2E_API_TOKEN environment variable (nothing leaves the server)
 *
 * Usage:  node canvas/server.js [port]
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.argv[2] || process.env.PORT || 8787);
const HOST = '0.0.0.0';
const ROOT = path.join(__dirname);
const API_ORIGIN = 'https://api.a2e.ai';
const TOKEN_ENV = process.env.A2E_API_TOKEN || '';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Only measured, documented A2E paths are proxyable. */
function isAllowedApiPath(p) {
  if (!p.startsWith('/v1/')) return false;
  if (p.includes('..') || p.includes('//')) return false;
  return /^\/v1\/[A-Za-z0-9_\-/.{}]+$/.test(p);
}

async function proxy(req, res, targetPath) {
  const token = (req.headers['x-a2e-token'] || TOKEN_ENV || '').toString().trim();
  if (!token) {
    sendJson(res, 401, {
      code: 401,
      message: 'No A2E token. Paste one in the canvas top bar, or start the server with A2E_API_TOKEN.',
    });
    return;
  }

  let body;
  if (req.method !== 'GET' && req.method !== 'DELETE') {
    try {
      body = await readBody(req);
    } catch {
      sendJson(res, 413, { code: 413, message: 'Request body too large.' });
      return;
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  const started = Date.now();

  try {
    const upstream = await fetch(API_ORIGIN + targetPath, {
      method: req.method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: body || undefined,
      signal: controller.signal,
    });
    const text = await upstream.text();
    console.log(
      `[a2e] ${req.method} ${targetPath} -> ${upstream.status} (${Date.now() - started}ms)`
    );
    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-proxy-duration-ms': String(Date.now() - started),
    });
    res.end(text);
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    console.error(`[a2e] ${req.method} ${targetPath} -> ${aborted ? 'timeout' : 'network error'}`);
    sendJson(res, aborted ? 504 : 502, {
      code: aborted ? 504 : 502,
      message: aborted
        ? 'A2E did not answer within 120s. The task may still be running — poll its detail endpoint.'
        : `Could not reach ${API_ORIGIN}: ${err.message}`,
    });
  } finally {
    clearTimeout(timer);
  }
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(ROOT, path.normalize(rel));
  // Keep the server inside canvas/.
  if (!filePath.startsWith(ROOT + path.sep) && filePath !== path.join(ROOT, 'index.html')) {
    sendJson(res, 403, { message: 'Forbidden' });
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      sendJson(res, 404, { message: `Not found: ${rel}` });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  // Split the raw request target ourselves: `new URL('/', base)` resolves to
  // the protocol-relative "//" and throws. The proxy path needs the query
  // string, everything else only needs the pathname.
  const target = req.url || '/';
  const qIndex = target.indexOf('?');
  const pathname = qIndex === -1 ? target : target.slice(0, qIndex);
  const search = qIndex === -1 ? '' : target.slice(qIndex);

  if (!pathname.startsWith('/')) {
    sendJson(res, 400, { message: 'Bad request path' });
    return;
  }

  if (pathname === '/api/health') {
    sendJson(res, 200, { ok: true, live: Boolean(TOKEN_ENV), upstream: API_ORIGIN });
    return;
  }

  if (pathname.startsWith('/api/a2e/')) {
    const targetPath = '/' + pathname.slice('/api/a2e/'.length) + search;
    if (!isAllowedApiPath(targetPath)) {
      sendJson(res, 400, { code: 400, message: `Path not allowed: ${targetPath}` });
      return;
    }
    await proxy(req, res, targetPath);
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { message: 'Method not allowed' });
    return;
  }
  serveStatic(req, res, pathname);
});

// A thrown handler must not kill a long-running canvas.
process.on('uncaughtException', (err) => {
  console.error('[a2e canvas] uncaught:', err && err.message);
});
process.on('unhandledRejection', (err) => {
  console.error('[a2e canvas] unhandled rejection:', err && err.message);
});

server.on('clientError', (err, socket) => {
  try {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  } catch {
    /* ignore */
  }
});

server.listen(PORT, HOST, () => {
  console.log(`a2e canvas  http://localhost:${PORT}`);
  console.log(`proxy       /api/a2e/*  ->  ${API_ORIGIN}`);
  console.log(`token       ${TOKEN_ENV ? 'A2E_API_TOKEN from environment' : 'paste one in the UI (stored in this browser only)'}`);
});
