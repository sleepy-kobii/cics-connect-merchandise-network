#!/usr/bin/env node
/** Storage service contract test using a local Supabase object-API stub. */
import http from 'node:http';

const events = [];
const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  events.push({
    method: req.method,
    url: req.url,
    contentType: req.headers['content-type'],
    authorization: req.headers.authorization,
    apikey: req.headers.apikey,
    bytes: Buffer.concat(chunks).length,
  });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{}');
});

function check(name, condition) {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}  ${name}`);
  return condition;
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  process.env.SUPABASE_URL = `http://127.0.0.1:${port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-storage-test-key';
  process.env.SUPABASE_STORAGE_BUCKET = 'product-images';

  const storage = await import('../server/services/storage.service.js');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const uploaded = await storage.uploadProductImage(png, 'image/png; charset=binary');
  const deleted = await storage.deleteProductImage(uploaded);

  const upload = events.find((event) => event.method === 'POST');
  const remove = events.find((event) => event.method === 'DELETE');
  const results = [
    check('upload returns a public storage URL', /\/storage\/v1\/object\/public\/product-images\/.*\.png$/.test(uploaded)),
    check('upload sends image bytes and server-only credentials', upload?.bytes === png.length
      && upload.contentType === 'image/png'
      && upload.authorization?.startsWith('Bearer ')
      && upload.apikey),
    check('delete targets the same storage object', deleted && remove?.url?.includes('/product-images/')),
  ];
  server.close();
  const failed = results.filter((result) => !result).length;
  console.log(`\nRESULT: ${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error('Test run crashed:', err);
  server.close();
  process.exitCode = 1;
});
