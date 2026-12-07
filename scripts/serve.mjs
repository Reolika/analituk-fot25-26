import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';

const root = process.cwd();
const port = Number(process.env.PORT) || 8765;
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.csv': 'text/csv; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

// Базовые заголовки безопасности. inline-стили в проекте используются,
// поэтому style-src оставляет 'unsafe-inline'; скрипты — только свои файлы.
const CSP = [
  "default-src 'self'",
  "img-src 'self' https: data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self' https://aehvmcpszveuathludyl.supabase.co wss://aehvmcpszveuathludyl.supabase.co",
  "font-src 'self' data:",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': CSP
};

createServer(async (req, res) => {
  let file;
  try {
    file = decodeURIComponent((req.url || '/').split('?')[0]).replace(/\\/g, '/');
  } catch {
    // битый процентный escape (%%) — это ошибка клиента, а не падение сервера
    res.writeHead(400, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, securityHeaders));
    res.end('bad request');
    return;
  }
  if (file === '/') file = '/index.html';
  // запрещаем выход за пределы каталога сайта
  const safe = normalize(file).replace(/\\/g, '/');
  if (!safe.startsWith('/') || safe.includes('..')) {
    res.writeHead(400, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, securityHeaders));
    res.end('bad request');
    return;
  }
  try {
    const data = await readFile(join(root, safe));
    const type = types[extname(safe).toLowerCase()] || 'application/octet-stream';
    const headers = Object.assign({ 'Content-Type': type }, securityHeaders);
    headers['Cache-Control'] = type.startsWith('text/html') ? 'no-cache' : 'public, max-age=300';
    res.writeHead(200, headers);
    res.end(data);
  } catch {
    res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, securityHeaders));
    res.end('not found');
  }
}).listen(port, '127.0.0.1', () => console.log('http://localhost:' + port + '/'));
