// Lecture Q&A local server — zero dependencies, needs only Node.js 18+.
// Run:  node server.js     (optional: set PORT=8080 first)
// Storage: data.json next to this file, or Redis if UPSTASH_REDIS_REST_URL/TOKEN are set.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { handler, storeKind } = require('./lib/handler');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };

function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  if (p === '/host') p = '/host.html';
  if (p === '/lecturer') p = '/lecturer.html';
  if (p === '/ask') p = '/ask.html';
  if (p === '/present') p = '/present.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) handler(req, res);
  else serveStatic(req, res, url);
}).listen(PORT, '0.0.0.0', () => {
  console.log(`\nLecture Q&A running (storage: ${storeKind}).\n  Lecturer:  http://localhost:${PORT}/lecturer` +
    (process.env.LECTURER_PASSCODE ? '' : '   (no LECTURER_PASSCODE set, so anyone on your network can start a session)'));
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) console.log(`  Students:  http://${i.address}:${PORT}   (same Wi-Fi)`);
  console.log('');
});
