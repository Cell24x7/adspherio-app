/* global URL, process, console -- a Node script in a browser package */
// Serves the demo page on http://demo.localhost:4600 (plan 07 G16): node demo/serve.mjs
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const page = new URL('./index.html', import.meta.url);
const port = Number(process.env.PORT ?? 4600);
createServer((req, res) => {
  if (req.url?.startsWith('/ads.txt')) {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`adspherio.com, ${process.env.SELLER_ID ?? 'SELLER_ID'}, DIRECT\n`);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(readFileSync(page));
  // eslint-disable-next-line no-console -- tells the developer where the page is
}).listen(port, () => console.log(`demo page on http://demo.localhost:${port}/`));
