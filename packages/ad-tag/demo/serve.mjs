/* global URL, process, console -- a Node script in a browser package */
// Serves the publisher demo pages on http://demo.localhost:4600 (plan 07 G16, plan 14):
//   node demo/serve.mjs
// Every page takes ?site=SITE_ID&server=http://localhost:4000 and the unit ids it shows:
//   /               banner=…&video=…   the tag demo (index.html)
//   /cricket        banner=…           English cricket article (interest: Sports)
//   /recipe         banner=…           paneer recipe (interest: Food)
//   /hindi-cricket  banner=…           Hindi cricket article (interest: Sports)
//   /native         feed=…&recs=…&side=…  a blog in its own font and colours with native units
//   /video          placeholder until the in-stream (VAST) demo of M12 batch 3
// Add &adspherio_test=1 for test ads and &adspherio_debug=1 to see what the tag does.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const index = new URL('./index.html', import.meta.url);
const port = Number(process.env.PORT ?? 4600);

/** Reads the unit ids from the query string and loads the tag (same as index.html). */
const LOADER = `<script>
(function () {
  var params = new URLSearchParams(location.search);
  var server = params.get('server') || 'http://localhost:4000';
  document.querySelectorAll('[data-slot]').forEach(function (slot) {
    var unitId = params.get(slot.getAttribute('data-slot'));
    if (!unitId) return;
    var el = document.createElement('div');
    el.className = 'adspherio-unit';
    el.setAttribute('data-unit', unitId);
    slot.appendChild(el);
  });
  var script = document.createElement('script');
  script.async = true;
  script.src = server + '/tag.js';
  script.setAttribute('data-site', params.get('site') || '');
  document.head.appendChild(script);
})();
</script>`;

const ARTICLE_STYLE = `body{font:17px/1.65 system-ui,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;color:#1f2937}
h1{line-height:1.25}.adspherio-unit{margin:1.5rem 0;outline:1px dashed #cbd5e1;min-height:20px}
.meta{color:#6b7280;font-size:.9rem}`;

function page({ lang = 'en', title, description, keywords, style = ARTICLE_STYLE, body }) {
  const meta = [
    description ? `<meta name="description" content="${description}" />` : '',
    keywords ? `<meta name="keywords" content="${keywords}" />` : '',
  ].join('\n    ');
  return `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    ${meta}
    <style>${style}</style>
  </head>
  <body>
${body}
${LOADER}
  </body>
</html>`;
}

const PAGES = {
  '/cricket': page({
    title: 'India beat Australia by 6 wickets in the second ODI | Demo Sports',
    description:
      'Virat Kohli scores a century as India chase 289 at the Wankhede stadium. Full scorecard, wickets and highlights of the cricket match.',
    keywords: 'cricket, ODI, India vs Australia, Virat Kohli, scorecard',
    body: `<h1>India beat Australia by 6 wickets in the second ODI</h1>
<p class="meta">Demo Sports · Cricket</p>
<p>Virat Kohli scored his 50th one-day century as India chased 289 with four overs to spare. The bowlers took early wickets and the batting order did the rest.</p>
<div data-slot="banner"></div>
<p>The series is now level at 1–1, with the final match at Eden Gardens on Sunday. The captain praised the fielding and the spinners in the middle overs.</p>`,
  }),
  '/recipe': page({
    title: 'Paneer butter masala recipe: restaurant style at home | Demo Kitchen',
    description:
      'Easy paneer butter masala with tomato gravy, butter, cream and kasuri methi. Step-by-step recipe for a rich curry to serve with naan or rice.',
    keywords: 'recipe, paneer, curry, Indian food, cooking',
    body: `<h1>Paneer butter masala: restaurant style at home</h1>
<p class="meta">Demo Kitchen · Recipes</p>
<p>This recipe makes a rich, mildly spiced curry in 30 minutes. Cook the tomatoes with butter, cashews and spices, blend, then add the paneer and a little cream.</p>
<div data-slot="banner"></div>
<p>Serve hot with butter naan, jeera rice or roti. The gravy keeps well in the fridge for two days.</p>`,
  }),
  '/hindi-cricket': page({
    lang: 'hi',
    title: 'भारत ने ऑस्ट्रेलिया को 6 विकेट से हराया, कोहली का शतक | डेमो खेल',
    description:
      'दूसरे वनडे में विराट कोहली के शतक से भारत ने 289 रन का लक्ष्य हासिल किया। क्रिकेट मैच का पूरा स्कोरकार्ड और विकेट।',
    keywords: 'क्रिकेट, वनडे, भारत बनाम ऑस्ट्रेलिया, विराट कोहली',
    body: `<h1>भारत ने ऑस्ट्रेलिया को 6 विकेट से हराया</h1>
<p class="meta">डेमो खेल · क्रिकेट</p>
<p>विराट कोहली ने वनडे क्रिकेट में अपना 50वां शतक लगाया और भारत ने चार ओवर पहले ही लक्ष्य हासिल कर लिया।</p>
<div data-slot="banner"></div>
<p>सीरीज़ अब 1–1 से बराबर है। आखिरी मैच रविवार को ईडन गार्डन्स में खेला जाएगा।</p>`,
  }),
  // A blog with its own serif font, colours and link colour: native units should blend in.
  '/native': page({
    title: 'Slow Travel Journal: monsoon weekends near Pune | Demo Blog',
    description: 'Travel stories, weekend trips and food stops in the Western Ghats.',
    keywords: 'travel, weekend trips, monsoon, Pune',
    style: `body{font:18px/1.7 Georgia,'Times New Roman',serif;color:#2b2118;background:#fbf7f0;margin:0}
a{color:#1d6b4f}header{background:#1d6b4f;color:#fbf7f0;padding:1rem 2rem}
.wrap{display:grid;grid-template-columns:minmax(0,1fr) 280px;gap:2.5rem;max-width:1100px;margin:2rem auto;padding:0 1.5rem}
@media (max-width:820px){.wrap{grid-template-columns:1fr}}
article{border-bottom:1px solid #e6dccb;padding:0 0 1.2rem;margin:0 0 1.2rem}article h2{margin:.2rem 0;font-size:1.3rem}
.adspherio-unit{outline:1px dashed #d6c7ad}aside h3{font-size:1rem;text-transform:uppercase;letter-spacing:.08em}`,
    body: `<header><strong>Slow Travel Journal</strong></header>
<div class="wrap">
  <main>
    <article><h2><a href="#">Five monsoon waterfalls an hour from Pune</a></h2><p>Bhimashankar, Kune and Thoseghar are at their best in July. Leave early, carry a rain jacket and stop for vada pav on the way back.</p></article>
    <article><h2><a href="#">A weekend in Lonavala without the crowds</a></h2><p>Skip the highway viewpoints and walk the old trails to Rajmachi instead, with a night in a farm stay.</p></article>
    <div data-slot="feed"></div>
    <article><h2><a href="#">Where to eat on the Mumbai–Pune old highway</a></h2><p>From misal in Khopoli to chikki in Lonavala: the stops we come back to every year.</p></article>
    <h3>More to read</h3>
    <div data-slot="recs"></div>
  </main>
  <aside>
    <h3>About this blog</h3>
    <p>Stories from slow weekends in the Western Ghats. <a href="#">Read more</a></p>
    <div data-slot="side"></div>
  </aside>
</div>`,
  }),
  '/video': page({
    title: 'Video demo | Adspherio',
    body: `<h1>In-stream video demo</h1>
<p>The pre-roll and mid-roll demo with Video.js and Google IMA comes with in-stream video (M12 batch 3).
Outstream video units work on the <a href="/">tag demo page</a> with <code>&amp;video=UNIT_ID</code>.</p>`,
  }),
};

createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://demo.localhost').pathname.replace(/\/+$/, '') || '/';
  if (path === '/ads.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`adspherio.com, ${process.env.SELLER_ID ?? 'SELLER_ID'}, DIRECT\n`);
    return;
  }
  const html = Object.hasOwn(PAGES, path) ? PAGES[path] : path === '/' ? readFileSync(index) : null;
  if (html === null) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found\n');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
  // eslint-disable-next-line no-console -- tells the developer where the pages are
}).listen(port, () => console.log(`demo pages on http://demo.localhost:${port}/`));
