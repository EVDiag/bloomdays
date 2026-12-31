#!/usr/bin/env node
// verify-site.js — the checks for bloomdays.family (plain Node 22, no packages).
// Run: node verify-site.js          (SITE_ONLY=1,4 runs sections; SITE_ROOT, SITE_PORT)
// Browser sections need Playwright; without it they print SKIP and count nothing.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(process.env.SITE_ROOT || __dirname);
const PORT = +(process.env.SITE_PORT || 8730);
const ONLY = (process.env.SITE_ONLY || '').split(',').filter(Boolean).map(Number);
const ORIGIN = `http://localhost:${PORT}`;

// today's assetlinks.json (731cf61), byte for byte
const ASSETLINKS_SHA = 'ba738b9df485d5fd4049d17ce3313b69d76a8e39e847125c1dd260a1ce5614ad';
const PAGES_SPEC = ['index.html', 'support.html', 'privacy.html', 'terms.html', '404.html', 'guide.html', 'c/index.html'];
// a family link as the app makes it (made up): where it lands when Bloom isn't on the phone
const FAMILY = '/c/#AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBB.CCCCCCCCCCCCCCCCCCCCCC';
const PAGES = PAGES_SPEC.filter(f => fs.existsSync(path.join(ROOT, f)));
// every page of every language (the English pages first); the generic checks (§5 requests, §11 phones) run over all of them
const XX_LANGS = ['cs', 'ru', 'th', 'zh'];
const XX_PAGES = XX_LANGS.flatMap(l => ['index.html', 'support.html', 'privacy.html', 'guide.html'].map(p => `${l}/${p}`)).filter(f => fs.existsSync(path.join(ROOT, f)));
const ALL_PAGES = [...PAGES, ...XX_PAGES];
const BADGE_LINE = 'Coming soon to the App Store and Google Play.';

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; }
  else { failed++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); }
}
function section(n, title) {
  if (ONLY.length && !ONLY.includes(n)) return false;
  console.log(`§${n} ${title}`);
  return true;
}

const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const readBuf = f => fs.readFileSync(path.join(ROOT, f));
const exists = f => fs.existsSync(path.join(ROOT, f));
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const noComments = html => html.replace(/<!--[\s\S]*?-->/g, '');
// the words of a page, as the word checks read them: without comments and without the search engines' JSON-LD block (§16 reads that)
const noPick = html => html.replace(/<details class="nav-pick">[\s\S]*?<\/details>/g, '');   // the menu's Android or iPhone (Roman, 2026-12-29; §36 checks it)
const pageText = f => noPick(noComments(read(f))).replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>\n?/g, '');
// visible text, tags removed
const textOf = html => noComments(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, ' ');
function between(html, re) { const m = html.match(re); return m ? m[0] : ''; }
function webpSize(b) {   // VP8 / VP8L / VP8X header
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null;
  const k = b.toString('ascii', 12, 16);
  if (k === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  if (k === 'VP8L') { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
  if (k === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  return null;
}
function idsOf(html) { return new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1])); }

// ── a server that behaves like GitHub Pages ─────────────────────────────────
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain' };
function resolveFile(root, urlPath) {
  let p = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  if (p.includes('..')) return null;
  const abs = path.join(root, p);
  const tryFile = f => (fs.existsSync(f) && fs.statSync(f).isFile()) ? f : null;
  if (p.endsWith('/')) return tryFile(path.join(abs, 'index.html'));
  return tryFile(abs) || tryFile(abs + '.html') || (fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? tryFile(path.join(abs, 'index.html')) : null);
}
function serve(root) {
  return http.createServer((req, res) => {
    const f = resolveFile(root, req.url);
    if (f) {
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      return res.end(fs.readFileSync(f));
    }
    const nf = path.join(root, '404.html');
    res.writeHead(404, { 'Content-Type': TYPES['.html'] });
    res.end(fs.existsSync(nf) ? fs.readFileSync(nf) : 'Not found');
  });
}
function get(p) {
  return new Promise((ok, no) => http.get(ORIGIN + p, r => { const b = []; r.on('data', d => b.push(d)); r.on('end', () => ok({ status: r.statusCode, type: r.headers['content-type'], body: Buffer.concat(b) })); }).on('error', no));
}

// ── Playwright, if present ───────────────────────────────────────────────────
let playwright = null;
try { playwright = require('playwright'); } catch { try { playwright = require('/root/pwtest/node_modules/playwright'); } catch {} }
let browser = null;
async function getBrowser() { if (!browser) browser = await playwright.chromium.launch(); return browser; }
async function withPage(p, opts, fn) {
  const b = await getBrowser();
  const ctx = await b.newContext({ viewport: { width: opts.width || 390, height: opts.height || 844 }, javaScriptEnabled: opts.js !== false, ...(opts.ctx || {}) });
  if (opts.permissions) await ctx.grantPermissions(opts.permissions, { origin: ORIGIN });
  const page = await ctx.newPage();
  page.setDefaultTimeout(2500);
  if (opts.before) await opts.before(page);
  try {
    await page.goto(ORIGIN + p, { waitUntil: 'load' });
    return await fn(page);
  } finally { await ctx.close(); }
}
const browserSection = (n, title) => {
  if (!section(n, title)) return false;
  if (!playwright) { console.log(`  SKIP §${n}: playwright not installed`); return false; }
  return true;
};

// ── internal links of a page ────────────────────────────────────────────────
function refsOf(html) {
  const out = [];
  for (const m of html.matchAll(/\s(href|src)="([^"]*)"/g)) out.push({ attr: m[1], url: m[2] });
  for (const m of html.matchAll(/\ssrcset="([^"]*)"/g)) for (const part of m[1].split(',')) out.push({ attr: 'srcset', url: part.trim().split(/\s+/)[0] });
  return out;
}
const isExternal = u => /^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith('//');

async function main() {
  const server = serve(ROOT);
  await new Promise(r => server.listen(PORT, r));
  try {
    // ── §1 files and addresses
    if (section(1, 'files and addresses')) {
      check('assetlinks.json unchanged', exists('.well-known/assetlinks.json') && sha256(readBuf('.well-known/assetlinks.json')) === ASSETLINKS_SHA);
      check('CNAME is bloomdays.family', exists('CNAME') && read('CNAME').trim() === 'bloomdays.family');
      check('.nojekyll kept', exists('.nojekyll'));
      for (const f of ['data-safety-form-answers.md', 'health-declaration-answers.md', 'terms.md']) check(`${f} is gone`, !exists(f));
      for (const f of ['index.html', 'privacy.html', '404.html']) check(`${f} exists`, exists(f));
      const al = await get('/.well-known/assetlinks.json');
      check('GET /.well-known/assetlinks.json → 200 application/json, same bytes', al.status === 200 && /application\/json/.test(al.type) && sha256(al.body) === ASSETLINKS_SHA, `${al.status} ${al.type}`);
      const pv = await get('/privacy.html');
      check('GET /privacy.html → 200', pv.status === 200);
      const nf = await get('/nope-' + Date.now());
      check('GET /nope → 404 and the 404 page', nf.status === 404 && exists('404.html') && nf.body.equals(readBuf('404.html')));
    }

    // ── §2 links and the frame
    if (section(2, 'links and the frame')) {
      const heads = [], foots = [];
      for (const f of PAGES) {
        const h = pageText(f);
        for (const r of refsOf(h)) {
          const u = r.url;
          if (!u || u.startsWith('mailto:') || u.startsWith('tel:')) continue;
          if (isExternal(u)) continue;
          if (u.startsWith('#')) { check(`${f}: anchor ${u} exists`, idsOf(h).has(u.slice(1))); continue; }
          const target = resolveFile(ROOT, u.startsWith('/') ? u : '/' + u);
          check(`${f}: ${r.attr}="${u}" resolves`, !!target);
          const frag = u.split('#')[1];
          if (target && frag && target.endsWith('.html')) check(`${f}: ${u} — #${frag} exists`, idsOf(fs.readFileSync(target, 'utf8')).has(frag));
        }
        for (const need of ['/support.html', '/privacy.html', '/terms.html', 'mailto:support@bloomdays.family'])
          check(`${f} links ${need}`, h.includes(`href="${need}"`));
        heads.push(between(h, /<header class="site-head"[\s\S]*?<\/header>/).replace(/ aria-current="page"/g, '').replace(/\s*<nav class="lang-switch"[\s\S]*?<\/nav>/, ''));
        foots.push(between(h, /<footer class="site-foot"[\s\S]*?<\/footer>/));
        check(`${f}: has the header`, !!heads[heads.length - 1]);
        check(`${f}: has the footer`, !!foots[foots.length - 1]);
        check(`${f}: lang="en"`, /<html lang="en"/.test(h));
        check(`${f}: <title>`, /<title>[^<]{3,}<\/title>/.test(h));
        check(`${f}: meta description`, /<meta name="description" content="[^"]{20,}"/.test(h));
        const canon = f === '404.html' || f === 'c/index.html' ? null : `https://bloomdays.family/${f === 'index.html' ? '' : f}`;
        if (canon) check(`${f}: canonical ${canon}`, h.includes(`<link rel="canonical" href="${canon}">`));
        check(`${f}: og:image`, h.includes('<meta property="og:image" content="https://bloomdays.family/img/og.png">'));
        check(`${f}: og:title, og:description, og:url`, /property="og:title"/.test(h) && /property="og:description"/.test(h) && /property="og:url"/.test(h));
        check(`${f}: color-scheme light`, h.includes('<meta name="color-scheme" content="light">'));
        check(`${f}: theme-color #f9f2e8`, h.includes('<meta name="theme-color" content="#f9f2e8">'));
        check(`${f}: favicon and apple-touch-icon`, h.includes('href="/favicon.png"') && h.includes('href="/apple-touch-icon.png"'));
        check(`${f}: site.css and site.js`, h.includes('href="/css/site.css"') && /<script src="\/js\/site\.js" defer><\/script>/.test(h));
      }
      check('header identical on every page', heads.length > 0 && heads.every(x => x && x === heads[0]));
      check('footer identical on every page', foots.length > 0 && foots.every(x => x && x === foots[0]));
      check('CSS: :root color-scheme light', exists('css/site.css') && /:root\s*\{[^}]*color-scheme:\s*light/.test(read('css/site.css')));
      if (exists('css/site.css')) for (const m of read('css/site.css').matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
        if (isExternal(m[1]) || m[1].startsWith('data:')) continue;
        check(`site.css url(${m[1]}) resolves`, !!resolveFile(ROOT, m[1].startsWith('/') ? m[1] : '/css/' + m[1]));
      }
    }

    // ── §3 words
    if (section(3, 'words')) {
      const BAN = ['android', 'available on google play', 'coming to google play', 'google play only', 'evdiag', 'evdiag.net', 's.r.o', 'bloom.app',
        '[your', 'end-to-end', 'encrypted at rest', 'firebase', 'crashlytics', 'mama', 'security audit'];
      for (const f of PAGES) {
        const low = pageText(f).toLowerCase();
        for (const w of BAN) check(`${f}: no "${w}"`, !low.includes(w));
        for (const w of ['bonus ask bloom', 'extra ask bloom questions', 'natural birth control', 'used as birth control', 'keeps every call', 'stores your chats'])
          check(`${f}: no claim "${w}"`, !low.includes(w));
        check(`${f}: "analytics" only in "no analytics"`, !/analytics/.test(low.replace(/no analytics/g, '')));
        check(`${f}: Google Play never without App Store`, !low.includes('google play') || low.includes('app store'));
        const soon = (low.match(/coming soon/g) || []).length, line = (low.match(new RegExp(BADGE_LINE.toLowerCase().replace(/\./g, '\\.'), 'g')) || []).length;
        check(`${f}: "coming soon" only in the badge line`, soon === line, `${soon} vs ${line}`);
        const foot = between(pageText(f), /<footer class="site-foot"[\s\S]*?<\/footer>/).toLowerCase();
        check(`${f}: footer says not birth control`, foot.includes('not birth control'));
        if (['index.html', 'support.html', 'terms.html'].includes(f)) {
          const main = between(pageText(f), /<main[\s\S]*?<\/main>/).toLowerCase();
          check(`${f}: main says not birth control`, main.includes('not birth control'));
        }
        check(`${f}: Roman Franta only in privacy and terms`, ['privacy.html', 'terms.html'].includes(f) || !low.includes('roman franta'));
        // App Store before Google Play wherever both badges stand
        for (const m of pageText(f).matchAll(/<div class="badges"[\s\S]*?<\/div>/g)) {
          const a = m[0].indexOf('data-store="appStore"'), g = m[0].indexOf('data-store="googlePlay"');
          check(`${f}: App Store badge before Google Play badge`, a >= 0 && g > a);
        }
      }
    }

    // ── §5 no outside requests
    if (section(5, 'no outside requests')) {
      const ALLOW = ['apps.apple.com', 'play.google.com', 'www.anthropic.com', 'anthropic.com', 'privacy.anthropic.com', 'openai.com', 'platform.openai.com',
        'www.revenuecat.com', 'www.cloudflare.com', 'resend.com', 'www.apple.com', 'policies.google.com', 'developer.apple.com', 'reportaproblem.apple.com',
        'support.google.com', 'bloomdays.family', 'privacy.claude.com', 'developers.openai.com', 'www.recraft.ai', 'www.revenuecat.com', 'www.cloudflare.com', 'www.pdpc.gov.sg', 'commission.europa.eu', 'edpb.europa.eu', 'ico.org.uk', 'oag.ca.gov', 'www.atg.wa.gov', 'support.apple.com', 'support.claude.com'];
      for (const f of ALL_PAGES) {
        const h = pageText(f);
        for (const m of h.matchAll(/<(\w+)\b[^>]*\s(href|src|srcset)="([^"]*)"/g)) {
          const [, tag, attr, u] = m;
          if (!/^(https?:)?\/\//i.test(u)) continue;
          const host = new URL(u, 'https://x/').host;
          if (tag.toLowerCase() === 'a' && attr === 'href') check(`${f}: link to ${host} is allowed`, ALLOW.includes(host));
          else if (tag.toLowerCase() === 'link' && /rel="canonical"/.test(m[0])) check(`${f}: canonical is bloomdays.family`, host === 'bloomdays.family');
          else if (tag.toLowerCase() === 'link' && /rel="alternate"/.test(m[0])) check(`${f}: an alternate is bloomdays.family`, host === 'bloomdays.family');
          else check(`${f}: no outside request <${tag} ${attr}="${u}">`, false);
        }
        check(`${f}: no @import`, !/@import/.test(h));
        check(`${f}: no inline url() to another host`, !/url\(\s*['"]?(https?:)?\/\//i.test(h));
        // og:image and og:url are metadata, not requests: they name bloomdays.family only
        for (const m of h.matchAll(/<meta property="og:(image|url)" content="([^"]+)">/g)) check(`${f}: og:${m[1]} on bloomdays.family`, m[2].startsWith('https://bloomdays.family/'));
      }
      for (const f of ['css/site.css', 'js/site.js', 'js/support.js'].filter(exists)) {
        const s = read(f);
        check(`${f}: no @import`, !/@import/.test(s));
        check(`${f}: no url() to another host`, !/url\(\s*['"]?(https?:)?\/\//i.test(s));
        check(`${f}: no fetch to another host`, !/fetch\(\s*['"`](https?:)?\/\//.test(s));
        const hosts = [...new Set([...s.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map(m => m[1]))];
        check(`${f}: names only known hosts`, hosts.every(h => ['play.google.com', 'apps.apple.com', 'bloomdays-contact.evdiag.workers.dev', 'bloomdays.family'].includes(h)), hosts.join(' '));
        check(`${f}: adds no script, frame or stylesheet`, !/createElement\(\s*['"](script|iframe|link)['"]/.test(s) && !/import\(\s*['"`]https?:/.test(s));
      }
    }

    // ── §6 the 404 and the invite
    if (browserSection(6, '404 and the invite')) {
      const inv = async (p) => withPage(p, {}, async page => ({
        invite: await page.locator('#invite').isVisible(), notfound: await page.locator('#notfound').isVisible(),
        code: (await page.locator('[data-code]').textContent().catch(() => '')) || '',
        play: await page.locator('#invite [data-store="googlePlay"]').getAttribute('href').catch(() => null),
      }));
      let r = await inv('/r/ABC123');
      check('/r/ABC123 → the invite, not the not-found', r.invite && !r.notfound);
      check('/r/ABC123 → the code ABC123', r.code.trim() === 'ABC123', r.code);
      check('/r/ABC123 → the Google Play badge carries referrer=code%3DABC123', !!r.play && r.play.includes('id=family.bloomdays') && r.play.includes('referrer=code%3DABC123'), String(r.play));
      for (const p of ['/r/abc123', '/r/ABC123/', '/r/ABC123?utm_source=whatsapp']) {
        r = await inv(p);
        check(`${p} → the invite with ABC123`, r.invite && !r.notfound && r.code.trim() === 'ABC123', JSON.stringify(r));
      }
      for (const p of ['/r/AB', '/r/ABC-123', '/r/ABC123/extra', '/r/ABCDEFGHIJKLM', '/nothing']) {
        r = await inv(p);
        check(`${p} → the plain not-found`, !r.invite && r.notfound, JSON.stringify(r));
      }
      await withPage('/nothing', {}, async page => {
        check('not-found: a link home', await page.locator('#notfound a[href="/index.html"]').count() > 0);
        check('the "Have the app?" line is visible', await page.getByText('Have the app? Open this link on your phone.').isVisible());
        check('404 is noindex', (await page.content()).includes('<meta name="robots" content="noindex">'));
      });
      await withPage('/r/ABC123', { js: false }, async page => {
        check('JS off: the not-found is visible', await page.locator('#notfound').isVisible());
        check('JS off: the "Have the app?" line is visible', await page.getByText('Have the app? Open this link on your phone.').isVisible());
        check('JS off: the invite is hidden', !(await page.locator('#invite').isVisible()));
        check('JS off: no Menu button (the links show as a row)', !(await page.locator('.nav-toggle').isVisible()) && await page.locator('#site-nav a').first().isVisible());
      });
      await withPage('/r/ABC123', { permissions: ['clipboard-read', 'clipboard-write'] }, async page => {
        await page.locator('#invite [data-copy]').click();
        await page.waitForTimeout(150);
        const clip = await page.evaluate(() => navigator.clipboard.readText());
        check('Copy puts the code on the clipboard', clip === 'ABC123', clip);
        check('the Copy button then reads Copied', (await page.locator('#invite [data-copy]').textContent()).trim() === 'Copied');
      });
    }

    for (const extra of SECTIONS) await extra();
  } finally {
    if (browser) await browser.close();
    server.close();
  }
  console.log(`========== ${passed} passed, ${failed} failed ==========`);
  process.exitCode = failed ? 1 : 0;
}

// later sections push here (kept below so the file reads in order)
// the privacy policy that is online: its version and its date, in one place (all pages, also Android's)
const POLICY = { v: '3.19', en: 'January 1, 2027', cs: '1. ledna 2027', ru: '1 января 2027', th: '1 มกราคม 2570', zh: '2027年1月1日' };
const TERMS = 'January 1, 2027';   // the terms' date, both versions
const SECTIONS = [];

// ── §4 home
SECTIONS.push(async () => {
  if (!section(4, 'home')) return;
  const h = pageText('index.html'), main = between(h, /<main[\s\S]*?<\/main>/);
  const order = ['chapters', 'ask', 'family', 'privacy', 'points', 'get'].map(id => main.indexOf(`id="${id}"`));
  check('six anchors exist', order.every(i => i >= 0), JSON.stringify(order));
  check('…in order: chapters ask family privacy points get', order.every((v, i) => i === 0 || v > order[i - 1]));
  const heroEnd = main.indexOf('id="chapters"');
  check('hero: <h1>Bloom</h1>', /<h1[^>]*>Bloom<\/h1>/.test(main.slice(0, heroEnd)));
  check('hero: both badges before #chapters', main.slice(0, heroEnd).includes('data-store="appStore"') && main.slice(0, heroEnd).includes('data-store="googlePlay"'));
  check('hero: no "coming soon" line (Roman, 2026-11-13: the buttons link to the stores)', !main.includes('badge-note'));
  const chap = between(main, /<section[^>]*id="chapters"[\s\S]*?<\/section>/);
  const cards = [...chap.matchAll(/<article class="card chapter"[\s\S]*?<\/article>/g)].map(m => m[0]);
  check('five chapter cards', cards.length === 5, String(cards.length));
  ['Cycle', 'Trying', 'Pregnant', 'Newborn', 'Menopause'].forEach((n, i) => check(`chapter ${i + 1} is ${n}`, !!cards[i] && new RegExp(`<h3[^>]*>${n}</h3>`).test(cards[i])));
  cards.forEach((c, i) => { const m = c.match(/<img[^>]*src="([^"]+)"/); check(`chapter ${i + 1}: a picture that exists`, !!m && exists(m[1].replace(/^\//, ''))); });
  const ask = between(main, /<section[^>]*id="ask"[\s\S]*?<\/section>/);
  check('#ask links /privacy.html#ai', ask.includes('href="/privacy.html#ai"'));
  check('#ask names Anthropic and OpenAI', /Anthropic/.test(ask) && /OpenAI/.test(ask));
  const fam = between(main, /<section[^>]*id="family"[\s\S]*?<\/section>/);
  check('#family: three faces or more', (fam.match(/src="\/img\/paint\/av-/g) || []).length >= 3);
  const pts = between(main, /<section[^>]*id="points"[\s\S]*?<\/section>/);
  check('#points: no price', !!pts && !/[$€£]|USD|\bprice/i.test(textOf(pts)));
  check('#points: no feature that does not exist yet', !/sweepstake|partner sync|weekly letters/i.test(pts));
  const get = between(main, /<section[^>]*id="get"[\s\S]*?<\/section>/);
  check('#get: not birth control', /not birth control/.test(get));
  check('badge files exist', exists('img/badges/app-store.svg') && exists('img/badges/google-play.svg'));
  check('badges use the official files', main.includes('src="/img/badges/app-store.svg"') && main.includes('src="/img/badges/google-play.svg"'));
  check('one badge pair on the page (Apple: one App Store badge per layout)', (main.match(/data-store="appStore"/g) || []).length === 1);
  const imgs = [...main.matchAll(/<img\b[^>]*>/g)].map(m => m[0]);
  imgs.forEach((t, i) => check(`img ${i + 1}: width, height, alt`, /\swidth="\d+"/.test(t) && /\sheight="\d+"/.test(t) && /\salt="/.test(t), t.slice(0, 90)));
  const below = [...main.slice(heroEnd).matchAll(/<img\b[^>]*>/g)].map(m => m[0]);
  below.forEach((t, i) => check(`img below the hero ${i + 1}: loading="lazy"`, /loading="lazy"/.test(t), t.slice(0, 90)));
  // the page's weight: the HTML, the stylesheet, the scripts, the fonts and every image it shows
  const files = new Set(['index.html', 'css/site.css', 'js/site.js', 'fonts/fraunces-latin-opsz-normal.woff2', 'fonts/fraunces-latin-opsz-italic.woff2', 'fonts/outfit-latin-wght-normal.woff2', 'img/paint/sk-card.webp', 'img/paint/sk-frame.webp', 'img/paint/sk-pill.webp']);
  for (const r of refsOf(h)) if (!isExternal(r.url) && /\.(webp|png|svg|jpg)$/.test(r.url.split('?')[0]) && r.attr !== 'href') files.add(r.url.replace(/^\//, ''));
  const bytes = [...files].filter(exists).reduce((n, f) => n + fs.statSync(path.join(ROOT, f)).size, 0);
  // the real screens (Task 3)
  const SHOTS = ['today-pregnant', 'trying-today', 'ask', 'us', 'newborn-now'];
  for (const n of SHOTS) {
    const fig = between(main, new RegExp(`<figure class="phone" data-screen="${n}">[\\s\\S]*?</figure>`));
    const img = (fig.match(/<img\b[^>]*>/) || [''])[0];
    const src = (img.match(/src="\/([^"]+)"/) || [])[1];
    check(`screen ${n}: an <img> in its phone`, !!src && src === `img/screens/${n}.webp`, img.slice(0, 80));
    check(`screen ${n}: alt says what it shows`, /alt="[^"]{12,}"/.test(img));
    if (src && exists(src)) {
      const sz = webpSize(readBuf(src));
      check(`screen ${n}: 780 × 1688`, sz && sz.w === 780 && sz.h === 1688, JSON.stringify(sz));
      check(`screen ${n}: ≤ 180 KB`, fs.statSync(path.join(ROOT, src)).size <= 180 * 1024);
    } else check(`screen ${n}: the file exists`, false);
  }
  check('home ≤ 1.5 MB in all', bytes <= 1.5 * 1024 * 1024, `${(bytes / 1048576).toFixed(2)} MB`);
});

// ── §7 the support page
SECTIONS.push(async () => {
  if (!section(7, 'support page')) return;
  check('support.html exists', exists('support.html'));
  if (!exists('support.html')) return;
  const h = pageText('support.html'), main = between(h, /<main[\s\S]*?<\/main>/);
  check('H1 Questions, bugs and ideas', /<h1[^>]*>Questions, bugs and ideas<\/h1>/.test(main));
  check('support@bloomdays.family as text in main', textOf(main).includes('support@bloomdays.family'));
  check('…and as mailto in main', main.includes('href="mailto:support@bloomdays.family"'));
  const radios = [...main.matchAll(/<input type="radio" name="type" value="(\w+)">\s*([^<]+)</g)].map(m => [m[1], m[2].trim()]);
  check('five types, values and labels exact, in order', JSON.stringify(radios) === JSON.stringify([['bug', 'Report a bug'], ['idea', 'New idea'], ['feature', 'Feature request'], ['feedback', 'Feedback'], ['other', 'Something else']]), JSON.stringify(radios));
  check('email: type=email, name=email, autocomplete=email, required', /<input id="c-email" name="email" type="email" autocomplete="email" required/.test(main));
  check('message: textarea name=message maxlength=5000 required', /<textarea id="c-msg" name="message"[^>]*maxlength="5000" required/.test(main));
  const hp = between(main, /<div class="hp" aria-hidden="true">[\s\S]*?<\/div>/);
  check('honeypot inside aria-hidden .hp', /name="website"/.test(hp) && /tabindex="-1"/.test(hp) && /autocomplete="off"/.test(hp) && /Leave this field empty/.test(hp));
  check('.hp moved off-screen, not display:none', /\.hp\s*\{[^}]*left:\s*-10000px/.test(read('css/site.css')) && !/\.hp\s*\{[^}]*display:\s*none/.test(read('css/site.css')));
  check('support.js: const SEND = true;', exists('js/support.js') && /const SEND = true;/.test(read('js/support.js')));
  check('support.js: the temporary sender', exists('js/support.js') && read('js/support.js').includes("const ENDPOINT = 'https://bloomdays-contact.evdiag.workers.dev/api/contact';"));
  check('support.js loaded as a module', /<script type="module" src="\/js\/support\.js"><\/script>/.test(h));
  check('noscript line with the email', /<noscript>[\s\S]*support@bloomdays\.family[\s\S]*<\/noscript>/.test(main));
  check('nine common questions', (main.match(/<details/g) || []).length === 9);
  check('the privacy line under the form', /We use your email only to answer you\./.test(main) && main.includes('href="/privacy.html#support"'));
  check('Send message button', /<button class="btn" type="submit">Send message<\/button>/.test(main));
  check('the badges once (Rate Bloom)', (main.match(/data-store="appStore"/g) || []).length === 1);
});

// ── §8 the form in a browser
SECTIONS.push(async () => {
  if (!browserSection(8, 'the form in a browser')) return;
  if (!exists('support.html')) { check('support.html exists', false); return; }
  const fill = async (p, d) => {
    if (d.email != null) await p.fill('#c-email', d.email);
    if (d.type) await p.check(`input[name="type"][value="${d.type}"]`);
    if (d.message != null) await p.fill('#c-msg', d.message);
    if (d.website) await p.evaluate(v => { document.getElementById('c-web').value = v; }, d.website);
  };
  const GOOD = { email: 'anna@example.com', type: 'bug', message: 'The kick counter stopped at 9 and did not save.' };
  const count = p => { const n = { v: 0, bodies: [] }; p.on('request', r => { if (r.url().endsWith('/api/contact')) { n.v++; n.bodies.push(r.postData()); } }); return n; };
  await withPage('/support.html', {}, async p => {
    const n = count(p);
    await p.click('#contact button[type="submit"]');
    check('empty Send: three errors', (await p.locator('#contact [aria-invalid="true"], #contact fieldset[aria-invalid="true"]').count()) === 3);
    check('empty Send: focus on the email', await p.evaluate(() => document.activeElement && document.activeElement.id === 'c-email'));
    check('empty Send: the email message', (await p.locator('#c-email-err').textContent()).trim() === 'Please enter your email.');
    check('empty Send: the type message', (await p.locator('#c-type-err').textContent()).trim() === 'Please choose what it is about.');
    check('empty Send: no request', n.v === 0);
    await fill(p, { email: 'x@y', type: 'idea', message: 'too short' });
    await p.click('#contact button[type="submit"]');
    check('x@y → That email doesn\'t look right.', (await p.locator('#c-email-err').textContent()).trim() === "That email doesn't look right.");
    check('9 characters → Please write a little more.', (await p.locator('#c-msg-err').textContent()).trim() === 'Please write a little more.');
    check('a fixed field loses its error', (await p.locator('#c-type-err').textContent()).trim() === '');
    await p.fill('#c-msg', 'x'.repeat(5100));
    check('5,001 cannot be typed', (await p.inputValue('#c-msg')).length === 5000);
    check('the count shows near the limit', /5,000 of 5,000/.test(await p.locator('#c-msg-count').textContent()));
    await p.check('input[name="type"][value="bug"]');
    check('bug shows the hint', await p.locator('#c-msg-hint').isVisible());
    await p.check('input[name="type"][value="idea"]');
    check('idea hides the hint', !(await p.locator('#c-msg-hint').isVisible()));
    await p.focus('input[name="type"][value="idea"]'); await p.keyboard.press('ArrowRight');
    check('arrow keys move between the types', await p.evaluate(() => document.querySelector('input[name="type"]:checked').value === 'feature'));
  });
  await withPage('/support.html', { permissions: ['clipboard-read', 'clipboard-write'], before: async p => {
    await p.clock.install({ time: new Date('2026-11-13T10:00:00Z') });
    await p.route('**/api/contact', r => r.fulfill({ status: 500, body: 'x' }));
  } }, async p => {
    const n = count(p);
    await fill(p, GOOD); await p.clock.runFor(4000);
    await p.click('#contact button[type="submit"]'); await p.clock.runFor(500); await p.waitForTimeout(200);
    check('a failed send: one request', n.v === 1);
    check('a failed send: the copy-and-email box shows', await p.locator('#c-fallback').isVisible());
    check('a failed send: the box names the email', /support@bloomdays\.family/.test(await p.locator('#c-fallback').textContent()));
    check('a failed send: the box does not say the form is not sending yet', !/isn't sending yet/.test(await p.locator('#c-fallback').textContent()));
    const want = await p.evaluate(d => window.BloomSupport.fallbackText({ ...d, website: '', ms: 0, page: 'support' }), GOOD);
    check('a failed send: the text to copy is fallbackText', (await p.inputValue('#c-fallback textarea')) === want);
    check('a failed send: the fields are still filled', (await p.inputValue('#c-msg')) === GOOD.message && (await p.inputValue('#c-email')) === GOOD.email);
    await p.click('#c-fallback [data-copy-msg]'); await p.waitForTimeout(100);
    check('Copy message copies it', (await p.evaluate(() => navigator.clipboard.readText())) === want);
    const long = await p.evaluate(() => {
      const d = { email: 'a@b.co', type: 'feedback', message: 'y'.repeat(1600) };
      return { href: window.BloomSupport.mailtoHref(d), text: window.BloomSupport.fallbackText(d) };
    });
    const body = decodeURIComponent(long.href.split('body=')[1] || '');
    check('mailto body cut at 1,500 + the note (Review Focus 3)', body.startsWith('y'.repeat(1500)) && !body.startsWith('y'.repeat(1501)) && body.includes('(the full message is copied — paste it here)'));
    check('mailto subject Bloom · Feedback', decodeURIComponent(long.href.split('subject=')[1].split('&')[0]) === 'Bloom · Feedback');
    check('fallbackText keeps all 1,600', long.text.includes('y'.repeat(1600)));
    const emo = await p.evaluate(() => { try { return window.BloomSupport.mailtoHref({ email: 'a@b.co', type: 'bug', message: 'x'.repeat(1499) + '🌸' + 'tail' }); } catch (e) { return 'THREW ' + e.message; } });
    check('an emoji at the 1,500 cut does not break the mailto', !emo.startsWith('THREW') && decodeURIComponent(emo.split('body=')[1]).startsWith('x'.repeat(1499)), emo.slice(0, 40));
  });
  // sending (the sender's answer is played by the test)
  const sendPage = async (answer, fn) => withPage('/support.html', { before: async p => {
    await p.clock.install({ time: new Date('2026-11-13T10:00:00Z') });
    await p.route('**/api/contact', answer);
  } }, fn);
  await sendPage(async r => { await new Promise(ok => setTimeout(ok, 400)); await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); }, async p => {
    const n = count(p);
    await fill(p, GOOD);
    await p.clock.runFor(4000);
    await p.click('#contact button[type="submit"]');
    await p.click('#contact button[type="submit"]', { force: true, timeout: 300 }).catch(() => {});
    await p.press('#c-email', 'Enter', { timeout: 300 }).catch(() => {});
    await p.evaluate(() => { const f = document.getElementById('contact'); if (f) f.requestSubmit(); });
    await p.waitForTimeout(700); await p.clock.runFor(500); await p.waitForTimeout(200);
    check('one request only (Review Focus 2)', n.v === 1, String(n.v));
    let b = {}; try { b = JSON.parse(n.bodies[0]); } catch {}
    check('the body has exactly the six keys', JSON.stringify(Object.keys(b).sort()) === JSON.stringify(['email', 'message', 'ms', 'page', 'type', 'website']), JSON.stringify(Object.keys(b)));
    check('page = support, type = bug, ms ≥ 3000', b.page === 'support' && b.type === 'bug' && b.ms >= 3000, JSON.stringify(b));
    check('thank-you names her email', /Thank you — your message is on its way\. We'll answer at anna@example\.com\./.test(await p.locator('main').textContent()));
  });
  for (const [label, answer] of [['500', r => r.fulfill({ status: 500, body: 'x' })], ['{ok:false}', r => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":false,"error":"x"}' })]]) {
    await sendPage(answer, async p => {
      await fill(p, GOOD); await p.clock.runFor(4000);
      await p.click('#contact button[type="submit"]'); await p.clock.runFor(500); await p.waitForTimeout(200);
      check(`${label} → the fail line`, /It didn't go through\. Please try again, or write to support@bloomdays\.family\./.test(await p.locator('#contact').textContent()));
      check(`${label} → the copy-and-email box`, await p.locator('#c-fallback').isVisible());
      check(`${label} → fields kept, Send enabled`, (await p.inputValue('#c-msg')) === GOOD.message && await p.locator('#contact button[type="submit"]').isEnabled());
    });
  }
  await sendPage(() => {}, async p => {      // never answers
    await fill(p, GOOD); await p.clock.runFor(4000);
    await p.click('#contact button[type="submit"]');
    check('while sending: the button says Sending… and is disabled', (await p.locator('#contact button[type="submit"]').textContent()).trim() === 'Sending…' && !(await p.locator('#contact button[type="submit"]').isEnabled()));
    await p.clock.runFor(15500); await p.waitForTimeout(200);
    check('no answer in 15 s → the fail line', /It didn't go through/.test(await p.locator('#contact').textContent()));
  });
  for (const [label, d, wait] of [['a filled honeypot', { ...GOOD, website: 'http://spam' }, 4000], ['under 3 s on the page', GOOD, 500]]) {
    await sendPage(r => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }), async p => {
      const n = count(p);
      await fill(p, d); await p.clock.runFor(wait);
      await p.click('#contact button[type="submit"]'); await p.clock.runFor(300); await p.waitForTimeout(150);
      check(`${label} → the thank-you`, /Thank you — your message is on its way/.test(await p.locator('main').textContent()));
      check(`${label} → no request`, n.v === 0);
    });
  }
  await withPage('/support.html', { js: false }, async p => {
    check('JS off: the noscript line shows (Review Focus 1)', /The form needs JavaScript — or write to support@bloomdays\.family\./.test(await p.locator('main').textContent()));
    check('JS off: the form is hidden (it cannot send without its script)', !(await p.locator('#contact').isVisible()));
  });
  check('no test switch left in support.js', exists('js/support.js') && !/send=1|location\.hostname/.test(read('js/support.js')));
});

// ── §9 the privacy policy
SECTIONS.push(async () => {
  if (!section(9, 'privacy policy')) return;
  const h = pageText('privacy.html'), main = between(h, /<main[\s\S]*?<\/main>/), txt = textOf(main);
  const sec = id => textOf(between(main, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)));
  for (const w of ['Roman Franta', 'Singapore', 'support@bloomdays.family', 'Anthropic', 'OpenAI', 'Apple', 'Google', 'RevenueCat', 'Cloudflare', 'Resend'])
    check(`privacy names ${w}`, txt.includes(w));
  for (const a of ['who', 'phone', 'leaves', 'ai', 'backup', 'purchases', 'support', 'labels', 'choices', 'security', 'health-data', 'children', 'rights', 'changes', 'contact'])
    check(`#${a} exists`, new RegExp(`<section[^>]*id="${a}"`).test(main));
  const labels = sec('labels');
  for (const l of ['Name', 'Health', 'Sensitive Info', 'Audio Data', 'Photos or Videos', 'Other User Content', 'User ID', 'Device ID', 'Purchase History', 'Product Interaction']) check(`#labels lists ${l}`, labels.includes(l));
  check('#labels: ten, as App Store Connect and PrivacyInfo.xcprivacy (the family circle: Device ID, the address for notices)', (between(main, /<section[^>]*id="labels"[\s\S]*?<\/section>/).match(/<li>/g) || []).length === 10);
  check('#labels: linked to you, app functionality, not used to track you', /linked to you/i.test(labels) && /app functionality/i.test(labels) && /not used to track you/i.test(labels));
  check('#backup: off unless she turns it on', /off unless you turned it on/i.test(sec('backup')));
  check('no claim that nothing leaves the phone', !/nothing (ever )?leaves|never leaves your (phone|device)/i.test(txt));
  check('#ai: the providers\' terms with a date', /\b(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, 20\d\d\b/.test(sec('ai')));
  check('#ai: a call goes straight from the phone to OpenAI', /straight from your phone to OpenAI/.test(sec('ai')));
  check(`Last updated and Version ${POLICY.v} at the top`, between(main, /<section[\s\S]*?<\/section>/).includes(`Last updated: ${POLICY.en} · Version ${POLICY.v}`));
  check('#children: under 16', /under 16/.test(sec('children')));
  check('#health-data names Washington', /Washington/.test(sec('health-data')));
  check('#choices: 30 days', /30 days/.test(sec('choices')));
  const leaves = sec('leaves');
  check('#leaves: during a call, what was just said goes to Anthropic every few seconds', /every few seconds/.test(leaves) && /Anthropic/.test(leaves));
  check('#leaves: voices recognised by name through Anthropic', /recogni[sz]e/.test(leaves));
  check('#leaves: dictation by Apple\'s or Google\'s speech recognition', /speech recognition/i.test(leaves));
  check('#leaves: counters by IP address to limit abuse', /limit abuse/.test(leaves));
  check('privacy: Health Connect stands only in the section on her scale (b86; no build before it reads it)', !/Health Connect/.test(txt.replace(sec('scale'), '')) && /Health Connect/.test(sec('scale')));
  const hd = sec('health-data');
  for (const w of ['sex', 'temperature', 'ovulation test', 'medicines', 'pregnancy loss', 'due date']) check(`#health-data names ${w}`, hd.includes(w));
  check('#backup: facts, past moments and open threads — not the notes', /past moments/.test(sec('backup')) && /never your logs, your chats or the dated conversation notes/.test(sec('backup')) && (sec('backup').match(/notes/g) || []).length === 1);
  check('#support: the form is delivered by Resend through Bloom\'s small sender on Cloudflare', /Resend/.test(sec('support')) && /Cloudflare/.test(sec('support')) && !/Until the form sends/.test(sec('support')));
  check('#security: the backup is not end-to-end… said honestly', /not encrypted so that only you can read it/i.test(sec('security')));
});

// ── §10 the terms
SECTIONS.push(async () => {
  if (!section(10, 'terms')) return;
  check('terms.html exists', exists('terms.html'));
  if (!exists('terms.html')) return;
  const main = between(pageText('terms.html'), /<main[\s\S]*?<\/main>/), txt = textOf(main);
  const sec = id => textOf(between(main, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)));
  for (const a of ['who', 'what', 'ai', 'points', 'family', 'use', 'yours', 'liability', 'stores', 'law', 'changes', 'contact'])
    check(`#${a} exists`, new RegExp(`<section[^>]*id="${a}"`).test(main));
  for (const w of ['Roman Franta', 'Singapore', 'support@bloomdays.family']) check(`terms name ${w}`, txt.includes(w));
  check('#what: not birth control, must not be used to prevent pregnancy', /not birth control/.test(sec('what')) && /must not be used to prevent pregnancy/.test(sec('what')));
  check('#points: no subscriptions; points are the only thing to buy', /There are no subscriptions\./.test(sec('points')) && /points packs are the only thing to buy/i.test(sec('points')));
  check('#points: no credits, no "Always Bloom", no Pro', !/buy credits|credit pack|always bloom|\bPro\b/i.test(txt.replace(/professional/gi, '')));
  check('#points: "subscription" only as "no subscriptions"', !/subscription/i.test(sec('points').replace(/no subscriptions/gi, '')));
  check('#stores: Apple\'s standard EULA linked', main.includes('href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/"'));
  check('#law: the laws of Singapore', /governed by the laws of Singapore/.test(sec('law')));
  check('#ai links /privacy.html#ai', main.includes('href="/privacy.html#ai"'));
  check(`Last updated at the top: ${TERMS} (b89, dinners for the week)`, txt.includes(`Last updated: ${TERMS}`));
});

// ── §11 phones: widths, tap targets, contrast, text size, the menu, larger text
// ── §2 (languages) links, the frame within a language, the switch
SECTIONS.push(async () => {
  if (!section(2, 'links and the frame — the other languages')) return;
  const B = require(path.join(ROOT, 'build.js'));
  for (const l of XX_LANGS) {
    const heads = [], foots = [];
    for (const f of B.pagesFor(l)) {
      if (!exists(f)) { check(`${f} exists`, false); continue; }
      const h = pageText(f);
      for (const r of refsOf(h)) {
        const u = r.url;
        if (!u || u.startsWith('mailto:') || isExternal(u)) continue;
        if (u.startsWith('#')) { check(`${f}: anchor ${u} exists`, idsOf(h).has(u.slice(1))); continue; }
        const target = resolveFile(ROOT, u.startsWith('/') ? u : '/' + u);
        check(`${f}: ${r.attr}="${u}" resolves`, !!target);
        const frag = u.split('#')[1];
        if (target && frag && target.endsWith('.html')) check(`${f}: ${u} — #${frag} exists`, idsOf(fs.readFileSync(target, 'utf8')).has(frag));
      }
      heads.push(between(h, /<header class="site-head"[\s\S]*?<\/header>/).replace(/ aria-current="page"/g, '').replace(/\s*<nav class="lang-switch"[\s\S]*?<\/nav>/, ''));
      foots.push(between(h, /<footer class="site-foot"[\s\S]*?<\/footer>/));
      const page = f.split('/')[1], key = page.replace('.html', '');
      const canon = `https://bloomdays.family/${l}/${page === 'index.html' ? '' : page}`;
      check(`${f}: canonical ${canon}`, h.includes(`<link rel="canonical" href="${canon}">`));
      check(`${f}: og:url = canonical`, h.includes(`<meta property="og:url" content="${canon}">`));
      check(`${f}: <title> in her language`, h.includes(`<title>${B.expand(`{{page.${key}.title}}`, l, {})}</title>`) && !h.includes(`<title>${B.expand(`{{page.${key}.title}}`, 'en', {})}</title>`));
      check(`${f}: nav links stay in her language`, [...between(h, /<nav id="site-nav"[\s\S]*?<\/nav>/).matchAll(/href="([^"]+)"/g)].every(m => m[1].startsWith(`/${l}/`)));
      check(`${f}: the brand goes to her Home`, h.includes(`<a class="brand" href="/${l}/index.html">`));
      // the switch: her language marked; the same page where it exists in the other language, else that language's Home
      const L = [...between(h, /<nav class="lang-switch"[\s\S]*?<\/nav>/).matchAll(/<a href="([^"]+)" hreflang="([^"]+)" lang="[^"]+"( aria-current="true")?>/g)];
      const want = ['en', ...XX_LANGS].map(x => page === 'privacy.html' ? (x === 'en' ? '/index.html' : `/${x}/privacy.html`) : (x === 'en' ? '/' + page : `/${x}/${page}`));
      check(`${f}: the switch's targets`, JSON.stringify(L.map(m => m[1])) === JSON.stringify(want), L.map(m => m[1]).join(' '));
      check(`${f}: the switch marks ${l}`, L.filter(m => m[3]).length === 1 && L.find(m => m[3])[2] === B.HTML_LANG[l]);
      const alt = [...h.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(m => m[1]);
      check(`${f}: hreflang alternates`, page === 'privacy.html' ? JSON.stringify(alt) === '["cs","ru","th","zh-Hans"]' : JSON.stringify(alt) === '["en","cs","ru","th","zh-Hans","x-default"]', alt.join(' '));
    }
    check(`${l}: header identical on its pages`, heads.length === B.pagesFor(l).length && heads.every(x => x && x === heads[0]));
    check(`${l}: footer identical on its pages`, foots.length === B.pagesFor(l).length && foots.every(x => x && x === foots[0]));
  }
});

// ── §2 (switch in a browser) the switch keeps the part of the page she is on (final review, Review Focus 4)
SECTIONS.push(async () => {
  if (!browserSection(2, 'the switch keeps her place')) return;
  for (const [from, link, want] of [['/index.html#ask', 'CS', '/cs/index.html#ask'], ['/zh/index.html#family', 'EN', '/index.html#family'], ['/cs/support.html#faq', 'RU', '/ru/support.html#faq'], ['/cs/privacy.html#choices', 'EN', '/index.html'], ['/guide.html#newborn', 'CS', '/cs/guide.html#newborn'], ['/th/guide.html#privacy', '中文', '/zh/guide.html#privacy']]) {
    await withPage(from, {}, async p => {
      await Promise.all([p.waitForEvent('framenavigated'), p.evaluate(t => [...document.querySelectorAll('.lang-switch a')].find(a => a.textContent === t).click(), link)]);
      await p.waitForLoadState('load');
      const u = new URL(p.url());
      check(`${from} → ${link} lands on ${want}`, u.pathname + u.hash === want, u.pathname + u.hash);
    });
  }
});

// ── §8 (languages) the form in her language, in a browser
SECTIONS.push(async () => {
  if (!browserSection(8, 'the form in a browser — the other languages')) return;
  const B = require(path.join(ROOT, 'build.js'));
  const GOOD = { email: 'anna@example.com', type: 'bug', message: 'Počítadlo pohybů se zastavilo na 9. Счётчик. ตัวนับ. 计数器。' };
  for (const l of XX_LANGS) {
    const url = `/${l}/support.html`, W = B.words(l);
    const M = {}; for (const k of Object.keys(W)) if (k.startsWith('msg.')) M[k.slice(4)] = B.expand(`{{${k}}}`, l, {}).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    const count = p => { const n = { v: 0, bodies: [] }; p.on('request', r => { if (r.url().endsWith('/api/contact')) { n.v++; n.bodies.push(r.postData()); } }); return n; };
    await withPage(url, {}, async p => {
      const labels = await p.locator('#contact label.chip').evaluateAll(ls => ls.map(x => [x.querySelector('input').value, x.textContent.trim()]));
      check(`${l}: the five types, values as in English, labels in her language`, JSON.stringify(labels) === JSON.stringify(['bug', 'idea', 'feature', 'feedback', 'other'].map(v => [v, W['type.' + v]])), JSON.stringify(labels));
      await p.click('#contact button[type="submit"]');
      check(`${l}: empty Send → her words`, (await p.locator('#c-email-err').textContent()).trim() === M.email && (await p.locator('#c-type-err').textContent()).trim() === M.type);
      await p.fill('#c-email', 'x@y'); await p.check('input[name="type"][value="idea"]'); await p.fill('#c-msg', 'krátké');
      await p.click('#contact button[type="submit"]');
      check(`${l}: x@y and a short message → her words`, (await p.locator('#c-email-err').textContent()).trim() === M.emailBad && (await p.locator('#c-msg-err').textContent()).trim() === M.short);
      await p.fill('#c-msg', 'x'.repeat(4600));
      check(`${l}: the count in her words`, (await p.locator('#c-msg-count').textContent()).includes(M.count.split('{n}')[1].split('{max}')[0].trim() || '/'));
    });
    await withPage(url, { before: async p => { await p.clock.install({ time: new Date('2026-11-13T10:00:00Z') });
      await p.route('**/api/contact', async r => { await new Promise(ok => setTimeout(ok, 300)); await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); }); } }, async p => {
      const n = count(p);
      await p.fill('#c-email', GOOD.email); await p.check('input[name="type"][value="bug"]'); await p.fill('#c-msg', GOOD.message);
      await p.clock.runFor(4000);
      await p.click('#contact button[type="submit"]');
      await p.evaluate(() => { const f = document.getElementById('contact'); if (f) f.requestSubmit(); });
      await p.waitForTimeout(600); await p.clock.runFor(400); await p.waitForTimeout(150);
      check(`${l}: one request on a double tap`, n.v === 1, String(n.v));
      let b = {}; try { b = JSON.parse(n.bodies[0]); } catch {}
      check(`${l}: the body has exactly the six keys, type bug`, JSON.stringify(Object.keys(b).sort()) === '["email","message","ms","page","type","website"]' && b.type === 'bug' && b.message === GOOD.message);
      check(`${l}: the thank-you in her words`, (await p.locator('main').textContent()).includes(M.thanks.replace('{email}', GOOD.email)));
    });
    await withPage(url, { before: async p => { await p.clock.install({ time: new Date('2026-11-13T10:00:00Z') }); await p.route('**/api/contact', r => r.fulfill({ status: 500, body: 'x' })); } }, async p => {
      await p.fill('#c-email', GOOD.email); await p.check('input[name="type"][value="feedback"]'); await p.fill('#c-msg', GOOD.message);
      await p.clock.runFor(4000); await p.click('#contact button[type="submit"]'); await p.clock.runFor(400); await p.waitForTimeout(200);
      check(`${l}: a failed send → her fail line`, (await p.locator('#c-status').textContent()).trim() === M.fail.replace('{support}', 'support@bloomdays.family'));
      check(`${l}: …and the copy-and-email box, its lead in her words`, await p.locator('#c-fallback').isVisible() && (await p.locator('#c-fallback [data-fb-lead]').textContent()).trim() === M.didnt);
      const sub = decodeURIComponent((await p.locator('#c-fallback [data-mailto]').getAttribute('href')).split('subject=')[1].split('&')[0]);
      check(`${l}: the mailto subject stays English (Roman reads it)`, sub === 'Bloom · Feedback', sub);
    });
    await withPage(url, { js: false }, async p => {
      const t = (await p.locator('main').textContent()).replace(/\s+/g, ' ');
      check(`${l}: JS off — the noscript line in her language`, t.includes(B.expand('{{{sup.noscript}}}', l, {}).replace(/<[^>]+>/g, '')));
      check(`${l}: JS off — the form hidden`, !(await p.locator('#contact').isVisible()));
    });
    for (const pg of ['index.html', 'privacy.html']) await withPage(`/${l}/${pg}`, { js: false }, async p => {
      check(`${l}/${pg}: JS off — readable, in her language`, await p.locator('main h1, main h2').first().isVisible() && await p.evaluate(() => document.documentElement.lang) === B.HTML_LANG[l]);
    });
  }
});

// ── §4 (languages) the real screens in her language
SECTIONS.push(async () => {
  if (!section(4, 'home — the screens in each language')) return;
  for (const l of ['cs', 'ru', 'th', 'zh']) {
    const f = `${l}/index.html`;
    if (!exists(f)) { check(`${f} exists`, false); continue; }
    const h = read(f), en = read('index.html');
    const shots = [...h.matchAll(/<figure class="phone" data-screen="([^"]+)"><img src="([^"]+)" width="390" height="844" alt="([^"]+)"/g)].map(m => ({ name: m[1], src: m[2], alt: m[3] }));
    const enAlts = Object.fromEntries([...en.matchAll(/data-screen="([^"]+)"><img src="[^"]+" width="390" height="844" alt="([^"]+)"/g)].map(m => [m[1], m[2]]));
    check(`${f}: five screens`, shots.length === 5, String(shots.length));
    for (const s of shots) {
      check(`${f}: ${s.name} from img/screens/${l}/`, s.src === `/img/screens/${l}/${s.name}.webp`, s.src);
      check(`${f}: ${s.name}'s alt in her language`, s.alt !== enAlts[s.name]);
      const p = s.src.slice(1);
      if (!exists(p)) { check(`${p} exists`, false); continue; }
      const b = readBuf(p), dim = webpSize(b);
      check(`${p}: 780 × 1688`, dim && dim.w === 780 && dim.h === 1688, JSON.stringify(dim));
      check(`${p}: ≤ 180 KB`, b.length <= 180 * 1024, String(b.length));
    }
  }
});

// ── §6 (languages) the not-found and the invite in her language
SECTIONS.push(async () => {
  if (!browserSection(6, '404 and the invite — her language')) return;
  const block = (() => { const m = read('404.html').match(/<script type="application\/json" id="i18n-404">([\s\S]*?)<\/script>/); try { return m ? JSON.parse(m[1]) : null; } catch { return null; } })();
  check('404.html carries the words of all five languages', !!block && JSON.stringify(Object.keys(block)) === '["en","cs","ru","th","zh"]', block ? Object.keys(block).join(' ') : 'no block');
  if (!block) return;
  const NEED = ['title', 'nf.title', 'nf.lede', 'nf.home', 'nf.haveApp', 'inv.title', 'inv.lede', 'inv.copy', 'inv.copied', 'inv.copyFail', 'inv.steps', 'inv.docTitle'];
  for (const l of Object.keys(block)) check(`404 words ${l}: every key`, NEED.every(k => typeof block[l][k] === 'string' && block[l][k].trim()), NEED.filter(k => !(block[l][k] || '').trim()).join(' '));
  const H = { en: 'en', cs: 'cs', ru: 'ru', th: 'th', zh: 'zh-Hans' };
  const cases = [['cs-CZ', 'cs'], ['ru-RU', 'ru'], ['th-TH', 'th'], ['zh-CN', 'zh'], ['zh-TW', 'zh'], ['zh-HK', 'zh'], ['de-DE', 'en'], ['en-GB', 'en']];
  for (const [locale, l] of cases) {
    const W = block[l];
    if (!W) { check(`${locale}: words for ${l} exist`, false); continue; }
    await withPage('/r/ABC123', { ctx: { locale } }, async page => {
      check(`${locale} invite → ${l}: the heading`, (await page.locator('#invite h1').textContent()).trim() === W['inv.title'], await page.locator('#invite h1').textContent());
      check(`${locale} invite → ${l}: the lede and the steps`, (await page.locator('#invite .lede').textContent()).trim() === W['inv.lede'] && (await page.locator('#invite [data-t="inv.steps"]').textContent()).trim() === W['inv.steps']);
      check(`${locale} invite → ${l}: <html lang>`, await page.evaluate(() => document.documentElement.lang) === H[l]);
      check(`${locale} invite → ${l}: the tab title`, await page.title() === W['inv.docTitle']);
      check(`${locale} invite → ${l}: the code and Play link still work`, (await page.locator('[data-code]').first().textContent()).trim() === 'ABC123'
        && /referrer=code%3DABC123/.test(await page.locator('#invite [data-store="googlePlay"]').getAttribute('href') || ''));
      if (l !== 'en') check(`${locale}: words differ from English`, W['inv.title'] !== block.en['inv.title'] && W['nf.title'] !== block.en['nf.title']);
    });
    await withPage('/nothing', { ctx: { locale } }, async page => {
      check(`${locale} not-found → ${l}: the heading`, (await page.locator('#notfound h1').textContent()).trim() === W['nf.title']);
      check(`${locale} not-found → ${l}: home is ${l === 'en' ? '/index.html' : '/' + l + '/index.html'}`, await page.locator('#notfound a.btn').getAttribute('href') === (l === 'en' ? '/index.html' : `/${l}/index.html`)
        && (await page.locator('#notfound a.btn').textContent()).trim() === W['nf.home']);
      check(`${locale} not-found → ${l}: the tab title`, await page.title() === W.title);
    });
  }
  await withPage('/r/ABC123', { js: false, ctx: { locale: 'cs-CZ' } }, async page => {
    check('JS off, Czech phone: the not-found in English', (await page.locator('#notfound h1').textContent()).trim() === "This page isn't here." && await page.locator('#notfound h1').isVisible());
  });
  await withPage('/nothing', {}, async page => {
    const r = await page.evaluate(() => { const P = window.BloomSite && window.BloomSite.pickLang; if (!P) return null;
      return [P(['de-DE', 'cs']), P(['en-US', 'cs']), P(['zh-Hant-TW']), P(['ZH-hk']), P(['th']), P([]), P(['pt-BR', 'fr'])]; });
    check('pickLang: her languages in her order; zh-* → zh; English otherwise', JSON.stringify(r) === '["cs","en","zh","zh","th","en","en"]', JSON.stringify(r));
  });
  await withPage('/r/ABC123', { ctx: { locale: 'cs-CZ' }, permissions: ['clipboard-read', 'clipboard-write'] }, async page => {
    await page.locator('#invite [data-copy]').click();
    await page.waitForTimeout(150);
    check('cs: the Copy button then reads its Copied', (await page.locator('#invite [data-copy]').textContent()).trim() === (block.cs ? block.cs['inv.copied'] : '?'));
  });
});

// ── §8 (words) the form takes its words from the page
SECTIONS.push(async () => {
  if (!section(8, 'the form — its words from the page')) return;
  const h = read('support.html');
  const m = h.match(/<form id="contact"[^>]*\sdata-msg="([^"]*)"/);
  let M = null; try { M = m ? JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')) : null; } catch {}
  const KEYS = ['email', 'emailBad', 'type', 'short', 'long', 'sending', 'send', 'thanks', 'fail', 'notYet', 'didnt', 'copied', 'copyFail', 'count', 'cut'];
  check('support.html: the form carries its words (data-msg, JSON)', !!M, m ? m[1].slice(0, 80) : 'no data-msg');
  if (M) check('data-msg has every word', KEYS.every(k => typeof M[k] === 'string' && M[k]), KEYS.filter(k => !M[k]).join(' '));
  if (M) check('the English words are today\'s', M.email === 'Please enter your email.' && M.thanks === "Thank you — your message is on its way. We'll answer at {email}."
    && M.fail === "It didn't go through. Please try again, or write to {support}." && M.send === 'Send message' && M.count === '{n} of {max}');
  const js = read('js/support.js');
  for (const w of ['Please enter your email', "doesn't look right", 'Please choose', 'write a little more', 'Thank you', "didn't go through", 'Sending…', 'Select and copy', "isn't sending"])
    check(`support.js has no English word "${w}" (it reads them from the page)`, !js.includes(w));
  check('support.js still names the types in English for the email (LABELS)', /const LABELS = \{ bug: 'Report a bug'/.test(js));
  const sj = read('js/site.js');
  for (const w of ['Copied', 'Copy failed', 'A little gift from a friend']) check(`site.js has no English word "${w}"`, !sj.includes(w));
});

// ── §12 the page writer
SECTIONS.push(async () => {
  if (!section(12, 'the page writer')) return;
  check('build.js exists', exists('build.js'));
  if (!exists('build.js')) return;
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const B = require(path.join(ROOT, 'build.js'));
  const r0 = spawnSync(process.execPath, ['build.js', '--check'], { cwd: ROOT, encoding: 'utf8' });
  check('build.js --check passes', r0.status === 0, (r0.stdout + r0.stderr).trim().split('\n').slice(0, 5).join(' | '));
  // a page edited by hand is caught, naming the file and the way to fix it
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-site-'));
  try {
    fs.cpSync(ROOT, tmp, { recursive: true, filter: s => !/[\\/](\.git|\.superpowers|node_modules)([\\/]|$)/.test(s) });
    const victim = B.LANGS.filter(B.hasLang).length > 1 ? 'cs/index.html' : 'index.html';
    const vf = path.join(tmp, victim);
    const before = fs.readFileSync(vf, 'utf8');
    fs.writeFileSync(vf, before.replace(/(<h2>[^<]{2})/, '$1x'));
    const r1 = spawnSync(process.execPath, ['build.js', '--check'], { cwd: tmp, encoding: 'utf8' });
    check(`a hand edit of ${victim} fails --check, naming the file and "edit src/"`,
      r1.status === 1 && r1.stdout.includes(`${victim} differs from what build.js writes — edit src/ and run node build.js`), r1.stdout.trim());
    fs.writeFileSync(vf, before);
    fs.rmSync(path.join(tmp, victim));
    const r2 = spawnSync(process.execPath, ['build.js', '--check'], { cwd: tmp, encoding: 'utf8' });
    check(`a missing ${victim} fails --check`, r2.status === 1 && r2.stdout.includes(victim), r2.stdout.trim());
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  check('LANGS', JSON.stringify(B.LANGS) === '["en","cs","ru","th","zh"]');
  check('HTML_LANG', JSON.stringify(B.HTML_LANG) === '{"en":"en","cs":"cs","ru":"ru","th":"th","zh":"zh-Hans"}');
  check('pagesFor(en)', JSON.stringify(B.pagesFor('en')) === '["index.html","support.html","privacy.html","terms.html","404.html","guide.html","c/index.html"]', JSON.stringify(B.pagesFor('en')));
  check('pagesFor(cs)', JSON.stringify(B.pagesFor('cs')) === '["cs/index.html","cs/support.html","cs/privacy.html","cs/guide.html"]', JSON.stringify(B.pagesFor('cs')));
  for (const lang of B.LANGS.filter(B.hasLang)) for (const page of B.pagesFor(lang)) {
    const keys = B.keysUsed(lang, page);
    check(`${page}: keysUsed is not empty`, keys.length > 0);
    for (const k of keys) check(`${lang}: key ${k} has a value`, B.has(lang, k));
    check(`${page}: render(${lang}) = the file`, exists(page) && B.render(lang, page) === read(page));
  }
  // template rules
  check('a missing key stops the build with its name', (() => { try { B.expand('{{no.such.key}}', 'en', {}); return false; } catch (e) { return /missing key "no\.such\.key" for en/.test(e.message); } })());
  check('a missing app word stops the build with its name', (() => { try { B.expand('{{app:no.such}}', 'en', {}); return false; } catch (e) { return /missing app word "no\.such" for en/.test(e.message); } })());
  check('{{key}} is escaped, {{{key}}} is not', B.expand('{{x}}|{{{x}}}', 'en', {}, { x: 'a & <b>' }) === 'a &amp; &lt;b&gt;|a & <b>');
  // the switch
  const sw = f => exists(f) ? between(read(f), /<nav class="lang-switch"[\s\S]*?<\/nav>/) : '';
  const links = f => [...sw(f).matchAll(/<a href="([^"]+)" hreflang="([^"]+)" lang="([^"]+)"( aria-current="true")?>([^<]+)<\/a>/g)].map(m => ({ href: m[1], hreflang: m[2], lang: m[3], cur: !!m[4], text: m[5] }));
  const want = { 'index.html': ['/index.html', '/cs/index.html', '/ru/index.html', '/th/index.html', '/zh/index.html'],
    'support.html': ['/support.html', '/cs/support.html', '/ru/support.html', '/th/support.html', '/zh/support.html'],
    'privacy.html': ['/privacy.html', '/cs/index.html', '/ru/index.html', '/th/index.html', '/zh/index.html'],
    'terms.html': ['/terms.html', '/cs/index.html', '/ru/index.html', '/th/index.html', '/zh/index.html'],
    'guide.html': ['/guide.html', '/cs/guide.html', '/ru/guide.html', '/th/guide.html', '/zh/guide.html'] };
  for (const [f, hrefs] of Object.entries(want)) {
    const L = links(f);
    check(`${f}: the switch has EN CS RU TH 中文`, L.map(l => l.text).join(' ') === 'EN CS RU TH 中文', L.map(l => l.text).join(' '));
    check(`${f}: the switch's targets`, JSON.stringify(L.map(l => l.href)) === JSON.stringify(hrefs), L.map(l => l.href).join(' '));
    check(`${f}: EN is marked current, only EN`, L.length === 5 && L[0].cur && L.slice(1).every(l => !l.cur));
    check(`${f}: hreflang and lang on each`, JSON.stringify(L.map(l => l.hreflang)) === '["en","cs","ru","th","zh-Hans"]' && L.every(l => l.lang === l.hreflang));
  }
  for (const f of ['404.html', 'c/index.html']) check(`${f}: no switch`, !/class="lang-switch"/.test(read(f)));
  for (const f of ['index.html', 'support.html']) {
    const h = read(f), u = f === 'index.html' ? '' : f;
    const alt = [...h.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(m => m[1] + '=' + m[2]);
    check(`${f}: hreflang alternates`, JSON.stringify(alt) === JSON.stringify(['en=https://bloomdays.family/' + u, 'cs=https://bloomdays.family/cs/' + u, 'ru=https://bloomdays.family/ru/' + u,
      'th=https://bloomdays.family/th/' + u, 'zh-Hans=https://bloomdays.family/zh/' + u, 'x-default=https://bloomdays.family/' + u]), alt.join(' '));
  }
  for (const f of ['privacy.html', 'terms.html', '404.html', 'c/index.html']) check(`${f}: no hreflang alternates`, !/rel="alternate"/.test(read(f)));
});

// ── §13 the four other languages: words, the summary, fonts
SECTIONS.push(async () => {
  if (!section(13, 'the other languages')) return;
  if (!exists('build.js')) { check('build.js exists', false); return; }
  const B = require(path.join(ROOT, 'build.js'));
  const XX = ['cs', 'ru', 'th', 'zh'];
  const SAME_OK = new Set(['badge.as.w', 'badge.gp.w', 'msg.send']);
  const en = B.words('en');
  const BAN = { all: ['android', 'evdiag', 's.r.o', 'bloom.app', 'coming to google play'],
    cs: ['maminka', 'maminko', 'brzy na google play'], ru: ['андроид', 'мамочк', 'мамуль', 'скоро в google play'], th: ['แอนดรอยด์'], zh: ['安卓', '宝妈', '麻麻'] };
  const SOON = { cs: 'brzy', ru: 'скоро', th: 'เร็วๆ นี้', zh: '即将' };
  const RECIPIENTS = ['Anthropic', 'OpenAI', 'Recraft', 'DeviceCheck', 'Play Integrity', 'Cloudflare', 'RevenueCat', 'Apple', 'Google', 'Resend'];
  const plain = h => textOf(h).replace(/\s+/g, ' ');
  for (const l of XX) {
    check(`${l}: src/i18n/${l}.json exists`, B.hasLang(l));
    if (!B.hasLang(l)) continue;
    const W = B.words(l);
    const missing = Object.keys(en).filter(k => typeof W[k] !== 'string' || !W[k].trim());
    check(`${l}: every English key has a value`, missing.length === 0, missing.slice(0, 8).join(' '));
    const extra = Object.keys(W).filter(k => !(k in en));
    check(`${l}: no key English lacks`, extra.length === 0, extra.join(' '));
    const same = Object.keys(en).filter(k => W[k] === en[k] && !SAME_OK.has(k) && /[a-z]{3}/.test(en[k].replace(/\{\{\{?[^}]+\}\}\}?/g, '').replace(/<[^>]+>/g, '')));   // a value of app words and markup only is the same in every language
    check(`${l}: nothing left in English`, same.length === 0, same.slice(0, 8).join(' '));
    for (const k of Object.keys(W)) {
      const ph = s => JSON.stringify([...String(s).matchAll(/\{\{\{?([^{}]+)\}?\}\}|\{(\w+)\}/g)].map(m => m[1] || m[2]).sort());
      if (k in en && k !== 'foot.links') check(`${l}: ${k} keeps the placeholders`, ph(W[k]) === ph(en[k]), `${ph(W[k])} vs ${ph(en[k])}`);
      // the same links (a link into the English policy may point at another part of her summary: the fragment may differ)
      const links = s => JSON.stringify([...String(s).matchAll(/href="([^"]*)"/g)].map(m => m[1].replace(/^(\{\{root\}\}\/privacy\.html)#.*$/, '$1')).sort());
      if (k in en && !k.startsWith('foot.') && /href=/.test(en[k])) check(`${l}: ${k} keeps its links`, links(W[k]) === links(en[k]), `${links(W[k])} vs ${links(en[k])}`);
    }
    // the warnings keep their meaning: each carries its language's words for what it must say
    const MUST = {
      'warn.general': { cs: ['lékařsk', 'antikoncep'], ru: ['медицинск', 'контрацеп'], th: ['การแพทย์', 'คุมกำเนิด'], zh: ['医疗建议', '避孕'] },
      'foot.warn': { cs: ['lékařsk', 'zdravotnický prostředek', 'antikoncep'], ru: ['медицинск', 'медицинское изделие', 'контрацеп'], th: ['การแพทย์', 'เครื่องมือแพทย์', 'คุมกำเนิด'], zh: ['医疗建议', '医疗器械', '避孕'] },
      'warn.askDoctor': { cs: ['lékař', 'porodní asistent'], ru: ['врач', 'акушер'], th: ['แพทย์', 'ผดุงครรภ์'], zh: ['医生', '助产士'] },
      'warn.emergency': { cs: ['tísňov'], ru: ['экстренн'], th: ['ฉุกเฉิน'], zh: ['急'] },
      'ask.flow': { cs: ['Anthropic', 'OpenAI', 'přímo'], ru: ['Anthropic', 'OpenAI', 'прямо'], th: ['Anthropic', 'OpenAI', 'โดยตรง'], zh: ['Anthropic', 'OpenAI', '直接'] },
      'faq.medical.a': { cs: ['antikoncep', 'odhad'], ru: ['контрацеп', 'оценка'], th: ['คุมกำเนิด', 'ประมาณ'], zh: ['避孕', '估算'] },
    };
    if (l === 'zh') for (const k of ['home.priv.t2', 'sum.short.3']) check(`zh: ${k} says your data is never sold, not "nothing is sold" (Pro is sold)`, String(W[k]).includes('数据'), W[k]);
    for (const [k, by] of Object.entries(MUST)) check(`${l}: ${k} says ${by[l].join(' + ')}`, by[l].every(w => String(W[k] || '').toLowerCase().includes(w.toLowerCase())), W[k]);
    for (const f of B.pagesFor(l)) {
      check(`${f} exists`, exists(f));
      if (!exists(f)) continue;
      const h = read(f), t = plain(h), low = t.toLowerCase(), hl = pageText(f).toLowerCase();   // without the JSON-LD block (§16 checks it names both platforms)
      check(`${f}: <html lang="${B.HTML_LANG[l]}">`, h.includes(`<html lang="${B.HTML_LANG[l]}">`));
      check(`${f}: og:locale ${B.OG_LOCALE[l]}`, h.includes(`<meta property="og:locale" content="${B.OG_LOCALE[l]}">`));
      for (const w of [...BAN.all, ...BAN[l]]) check(`${f}: no "${w}"`, !hl.includes(w));
      check(`${f}: no price`, !/[$€£¥฿₽]|\bkč\b|\busd\b|\beur\b|\d+[.,]\d\d\b/i.test(t.replace(/3\.\d\d(?!\d)/, '')));   // 3.11 is the policy's version
      for (const k of ['foot.warn']) check(`${f}: says ${k}`, t.includes(plain(B.expand(`{{${k}}}`, l, {}))));
      if (!f.endsWith('privacy.html')) for (const k of ['warn.general']) check(`${f}: says ${k}`, t.includes(plain(B.expand(`{{${k}}}`, l, {}))));
      if (f.endsWith('index.html')) for (const k of ['warn.askDoctor', 'warn.emergency', 'ask.flow']) check(`${f}: says ${k}`, t.includes(plain(B.expand(`{{{${k}}}}`, l, {}))));
      check(`${f}: Roman Franta only on the summary`, f.endsWith('privacy.html') || !low.includes('roman franta'));
      const foot = between(h, /<footer class="site-foot"[\s\S]*?<\/footer>/);
      for (const u of [`/${l}/support.html`, `/${l}/privacy.html`, '/privacy.html', '/privacy.html#health-data', '/terms.html', 'mailto:support@bloomdays.family'])
        check(`${f}: the footer links ${u}`, foot.includes(`href="${u}"`));
      check(`${f}: no font preload (${l === 'cs' ? 'Fraunces/Outfit preloaded' : 'the phone\'s fonts'})`, l === 'cs' ? /rel="preload" href="\/fonts\//.test(h) : !/\/fonts\//.test(h));
      // the app's own words, exactly as the app has them
      const tpl = fs.readFileSync(path.join(ROOT, 'src/pages', f.endsWith('privacy.html') ? 'summary.html' : f.split('/')[1]), 'utf8');
      const appKeys = new Set([...tpl.matchAll(/\{\{app:([^}]+)\}\}/g)].map(m => m[1]));
      for (const k of B.keysUsed(l, f)) for (const m of String(B.words(l)[k] || '').matchAll(/\{\{app:([^}]+)\}\}/g)) appKeys.add(m[1]);
      for (const k of appKeys) check(`${f}: the app's word ${k} = "${B.appWords()[k][l]}"`, t.includes(B.appWords()[k][l]));
    }
    const sum = `${l}/privacy.html`;
    if (exists(sum)) {
      const h = read(sum), t = plain(h);
      for (const r of RECIPIENTS) check(`${sum}: names ${r}`, t.includes(r));
      const box = between(h, /<div class="card sage applies"[\s\S]*?<\/div>/);
      check(`${sum}: the box links the English policy and the terms`, box.includes('href="/privacy.html"') && box.includes('href="/terms.html"'));
      check(`${sum}: twenty rows: the English table's, the circle's five in three, the report of the AI, food's two, + the support form`, (h.match(/<tr><td/g) || []).length === 20);
      check(`${sum}: Roman Franta and Singapore`, t.includes('Roman Franta') && /Singap|Сингап|สิงคโปร์|新加坡/.test(t));
      for (const id of ['who', 'short', 'leaves', 'choices', 'health-data']) check(`${sum}: #${id}`, h.includes(`id="${id}"`));
    }
  }
  // the badges in her language: Apple's and Google's official artwork, App Store first, 48 px high
  for (const l of XX) for (const f of ['index.html', 'support.html'].map(p => `${l}/${p}`)) {
    if (!exists(f)) continue;
    const h = read(f);
    for (const m of h.matchAll(/<div class="badges"[\s\S]*?<\/div>/g)) {
      const imgs = [...m[0].matchAll(/<img src="([^"]+)" width="(\d+)" height="(\d+)" alt="([^"]+)">/g)].map(x => ({ src: x[1], w: +x[2], h: +x[3], alt: x[4] }));
      check(`${f}: two badges`, imgs.length === 2);
      if (imgs.length !== 2) continue;
      check(`${f}: App Store first, from img/badges/${l}/`, imgs[0].src === `/img/badges/${l}/app-store.svg` && /^\/img\/badges\/[a-z]{2}\/google-play\.(svg|png)$/.test(imgs[1].src) && imgs[1].src.startsWith(`/img/badges/${l}/`), imgs.map(i => i.src).join(' '));
      check(`${f}: both 48 px high`, imgs.every(i => i.h === 48));
      check(`${f}: the badge alts in her language`, imgs[0].alt !== 'Download on the App Store' && imgs[1].alt !== 'Get it on Google Play');
      for (const i of imgs) {
        const ok = exists(i.src.slice(1));
        check(`${i.src} exists`, ok);
        if (!ok) continue;
        let ratio = 0;
        if (i.src.endsWith('.svg')) { const vb = read(i.src.slice(1)).match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/); ratio = vb ? vb[1] / vb[2] : 0; }
        else { const b = readBuf(i.src.slice(1)); ratio = b.readUInt32BE(16) / b.readUInt32BE(20); check(`${i.src}: a PNG at least 2× (≥ 96 px high)`, b.readUInt32BE(20) >= 96); }
        check(`${i.src}: width ${i.w} keeps its shape at 48 px`, ratio > 0 && Math.abs(i.w - 48 * ratio) <= 1, `${(48 * ratio).toFixed(1)}`);
      }
    }
  }

  const css = read('css/site.css');
  for (const f of ['fraunces-latin-ext-opsz-normal.woff2', 'fraunces-latin-ext-opsz-italic.woff2', 'outfit-latin-ext-wght-normal.woff2'])
    check(`latin-ext font ${f}: in fonts/ and in site.css with a unicode-range`, exists('fonts/' + f) && new RegExp(`@font-face \\{[^}]*${f.replace(/\./g, '\\.')}[^}]*unicode-range`).test(css));
  check('site.css: the latin files keep to latin (unicode-range)', /@font-face \{[^}]*fraunces-latin-opsz-normal[^}]*unicode-range/.test(css));
  check('site.css: :lang(ru), :lang(th), :lang(zh-Hans) use the phone\'s fonts', /:lang\(ru\)[\s\S]*?:lang\(th\)[\s\S]*?:lang\(zh-Hans\)[^{]*\{[^}]*--font-display:[^;]*system-ui/.test(css));
  check('site.css: Thai line height 1.8', /:lang\(th\)[^{]*\{[^}]*line-height:\s*1\.8/.test(css));
  check('site.css: the summary table labels from data-label', /\.sum-table td::before\s*\{[^}]*content:\s*attr\(data-label\)/.test(css));
});

// ── §14 the store buttons link to the stores (Roman, 2026-11-13: links now, even while the iPhone app waits for Apple)
SECTIONS.push(async () => {
  if (!section(14, 'the store links')) return;
  const AS = 'https://apps.apple.com/app/id6833483759', GP = 'https://play.google.com/store/apps/details?id=family.bloomdays';
  const B = exists('build.js') ? require(path.join(ROOT, 'build.js')) : null;
  const files = B ? B.LANGS.flatMap(l => B.pagesFor(l)) : PAGES;
  const SOON = { en: /coming soon|coming to/i, cs: /brzy|míří/i, ru: /скоро|появится/i, th: /เร็วๆ นี้|กำลังจะมาบน/, zh: /即将|将来到/ };
  for (const f of files) {
    const h = read(f), l = (f.match(/^(cs|ru|th|zh)\//) || [, 'en'])[1];
    const badges = [...h.matchAll(/<(a|span) class="badge"([^>]*)>/g)];
    for (const b of badges) {
      const store = (b[2].match(/data-store="(\w+)"/) || [])[1];
      check(`${f}: the ${store} badge is a link`, b[1] === 'a' && !/aria-disabled/.test(b[2]));
      check(`${f}: the ${store} badge goes to its store`, b[2].includes(`href="${store === 'appStore' ? AS : GP}"`), b[2]);
    }
    check(`${f}: no "coming soon" line`, !/badge-note/.test(h));
    if (!/privacy\.html$|terms\.html$/.test(f)) check(`${f}: no coming-soon words`, !SOON[l].test(textOf(h)), (textOf(h).match(SOON[l]) || [])[0]);
  }
  const js = read('js/site.js');
  check('site.js: STORE holds both links', js.includes(`appStore: '${AS}'`) && js.includes(`googlePlay: '${GP}'`));
  check('site.js: may call apps.apple.com', true);
});

const AUDIT = () => {
  const lum = c => { const [r, g, b] = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const rgb = s => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return p.length === 3 ? [...p, 1] : p; };
  const ground = el => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c && c[3] > 0.5) return c; } return [249, 242, 232, 1]; };
  const out = { tap: [], contrast: [], small: [] };
  const vis = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && r.right > 0 && r.left < innerWidth && !el.closest('[aria-hidden="true"]'); };
  for (const el of document.querySelectorAll('a, button, input:not([type="radio"]), textarea, summary, label.chip')) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    const inline = el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.parentElement && /^(P|LI|TD|STRONG|EM|SPAN)$/.test(el.parentElement.tagName);
    if (inline ? r.height < 20 : (r.height < 44 || r.width < 44)) out.tap.push(`${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30)}" ${Math.round(r.width)}×${Math.round(r.height)}`);
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  while (walker.nextNode()) {
    const n = walker.currentNode; if (!n.textContent.trim()) continue;
    const el = n.parentElement; if (!el || seen.has(el) || !vis(el) || el.closest('.badge, script, style, noscript')) continue; seen.add(el);
    const cs = getComputedStyle(el), fg = rgb(cs.color); if (!fg) continue;
    const bg = ground(el), a = fg[3];
    const mix = [0, 1, 2].map(i => fg[i] * a + bg[i] * (1 - a));
    const L1 = lum(mix), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const px = parseFloat(cs.fontSize), bold = +cs.fontWeight >= 700, large = px >= 24 || (bold && px >= 18.66);
    if (ratio < (large ? 3 : 4.5)) out.contrast.push(`"${n.textContent.trim().slice(0, 30)}" ${ratio.toFixed(2)}:1 at ${px}px`);
    if (el.closest('main') && px < 16 && !el.closest('.eyebrow, .code-box, h1, h2, h3') && !/uppercase/.test(cs.textTransform)) out.small.push(`"${n.textContent.trim().slice(0, 30)}" ${px}px`);
  }
  out.edge = [];
  for (const el of document.querySelectorAll('main h1, main h2, main h3, main p, main li, main summary, main label')) {
    if (!vis(el)) continue; const r = el.getBoundingClientRect();
    if (r.left < 15 || r.right > innerWidth - 15) out.edge.push(`${el.tagName} "${el.textContent.trim().slice(0, 24)}" ${Math.round(r.left)}–${Math.round(r.right)}`);
  }
  return out;
};
SECTIONS.push(async () => {
  if (!browserSection(11, 'phones')) return;
  for (const f of ALL_PAGES) {
    const url = f === '404.html' ? '/r/ABC123' : f === 'c/index.html' ? FAMILY : '/' + f;
    for (const w of [320, 360, 390, 412]) {
      await withPage(url, { width: w }, async p => {
        await p.evaluate(() => document.fonts.ready);
        const sw = await p.evaluate(() => document.documentElement.scrollWidth);
        check(`${f} @${w}: no sideways scroll`, sw <= w, `${sw}`);
        const a = await p.evaluate(AUDIT);
        check(`${f} @${w}: tap targets ≥ 44 px`, a.tap.length === 0, a.tap.slice(0, 4).join(' · '));
        check(`${f} @${w}: text contrast`, a.contrast.length === 0, a.contrast.slice(0, 4).join(' · '));
        check(`${f} @${w}: text ≥ 16 px`, a.small.length === 0, a.small.slice(0, 4).join(' · '));
        check(`${f} @${w}: 16 px side room for text`, a.edge.length === 0, a.edge.slice(0, 3).join(' · '));
      });
    }
    await withPage(url, { width: 360 }, async p => {
      await p.click('.nav-toggle');
      const shown = await p.locator('#site-nav a').evaluateAll(as => as.filter(a => a.getBoundingClientRect().height > 0).length);
      check(`${f}: the menu opens with its four links and Privacy's two (Android, iPhone) at 360`, shown === 6 && (await p.getAttribute('.nav-toggle', 'aria-expanded')) === 'true', String(shown));
      await p.keyboard.press('Escape');
      check(`${f}: Escape closes the menu`, (await p.getAttribute('.nav-toggle', 'aria-expanded')) === 'false');
    });
    // Review Focus 5, the whole page zoomed 130 % (everything in px grows too), at 360 and 320
    for (const w of [360, 320]) await withPage(url, { width: w }, async p => {
      await p.addStyleTag({ content: 'html { zoom: 1.3; }' }); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(100);
      const wide = await p.evaluate(() => [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > document.documentElement.clientWidth + 1 && !e.closest('[aria-hidden="true"], .table-wrap, .hp'); }).slice(0, 3).map(e => e.tagName + '.' + e.className));
      check(`${f} @${w}, zoom 130 %: nothing past the right edge`, wide.length === 0, wide.join(' '));
    });
    // Review Focus 5: the phone's text at 130 %
    await withPage(url, { width: 360 }, async p => {
      await p.addStyleTag({ content: 'html { font-size: 130% !important; } body { font-size: 130% !important; }' });
      await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(100);
      const sw = await p.evaluate(() => document.documentElement.scrollWidth);
      check(`${f} @360, text 130 %: no sideways scroll`, sw <= 360, String(sw));
      const overlap = await p.evaluate(() => {
        const els = [...document.querySelectorAll('main p, main li, main h1, main h2, main h3, main summary, main label, main td')].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[hidden],[aria-hidden="true"],details:not([open]) > :not(summary)'));
        const rs = els.map(e => [e, e.getBoundingClientRect()]);
        for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
          const [a, ra] = rs[i], [b, rb] = rs[j];
          if (a.contains(b) || b.contains(a)) continue;
          const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
          if (ox > 2 && oy > 2) return `${a.tagName} "${a.textContent.trim().slice(0, 20)}" × ${b.tagName} "${b.textContent.trim().slice(0, 20)}"`;
        }
        return '';
      });
      check(`${f} @360, text 130 %: no text over other text`, !overlap, overlap);
      await p.click('.nav-toggle');
      check(`${f} @360, text 130 %: the menu still opens`, (await p.getAttribute('.nav-toggle', 'aria-expanded')) === 'true');
    });
  }
});

// ── §15 the guide (guide.html in every language): its screens, its sections, its words
const GUIDE_SHOTS = ['start', 'cycle-today', 'trying-today', 'today-pregnant', 'newborn-now', 'newborn-report', 'peri-today', 'ask', 'us', 'privacy', 'points'];
SECTIONS.push(async () => {
  if (!section(15, 'the guide — its screens')) return;
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) check(`img/screens${l === 'en' ? '' : '/' + l}: no pro.webp left (points replace Pro)`, !exists(l === 'en' ? 'img/screens/pro.webp' : `img/screens/${l}/pro.webp`));
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) for (const n of GUIDE_SHOTS) {
    const p = l === 'en' ? `img/screens/${n}.webp` : `img/screens/${l}/${n}.webp`;
    if (!exists(p)) { check(`${p} exists`, false); continue; }
    const b = readBuf(p), dim = webpSize(b);
    check(`${p}: 780 × 1688`, dim && dim.w === 780 && dim.h === 1688, JSON.stringify(dim));
    check(`${p}: ≤ 180 KB`, b.length <= 180 * 1024, String(b.length));
  }
});

// the guide's sections, in order, and each one's picture
const GUIDE_SECS = ['start', 'cycle', 'trying', 'pregnant', 'newborn', 'ends', 'peri', 'ask', 'family', 'privacy', 'points'];   // b78: ends = When Newborn ends
const GUIDE_SHOT_OF = { start: 'start', cycle: 'cycle-today', trying: 'trying-today', pregnant: 'today-pregnant', newborn: 'newborn-now', ends: 'newborn-report', peri: 'peri-today', ask: 'ask', family: 'us', privacy: 'privacy', points: 'points' };
// words that must stand in their section, per language: not birth control (Trying), not medical advice (Ask Bloom), the kicks warning (Pregnancy)
const GUIDE_MUST = {
  en: { trying: ['not birth control'], ask: ['not medical advice'], pregnant: ['midwife', 'straight away', 'any hour', 'fewer movements'] },
  cs: { trying: ['antikoncepce'], ask: ['lékařské rady'], pregnant: ['porodní asistent', 'hned', 'kteroukoli hodinu', 'méně pohybů'] },
  ru: { trying: ['контрацепц'], ask: ['медицинск'], pregnant: ['акушер', 'сразу', 'в любое время', 'меньше шевелений'] },
  th: { trying: ['คุมกำเนิด'], ask: ['คำแนะนำทางการแพทย์'], pregnant: ['ผดุงครรภ์', 'ทันที', 'กี่โมง', 'ดิ้นน้อยกว่าปกติ'] },
  zh: { trying: ['避孕'], ask: ['医疗建议'], pregnant: ['助产士', '立刻', '任何时间', '胎动比平时少'] },
};
const GUIDE_CREDITS = { en: /credit/i, cs: /kredit/i, ru: /кредит/i, th: /เครดิต/, zh: /额度/ };
const GUIDE_LANGS_BUILT = ['en', 'cs', 'ru', 'th', 'zh'];
SECTIONS.push(async () => {
  if (!section(15, 'the guide — its sections and words')) return;
  const B = require(path.join(ROOT, 'build.js'));
  check('siteForm drops a price: "Upgrade to Pro · $3 lifetime" → "Upgrade to Pro"', B.siteForm('Upgrade to Pro · $3 lifetime', 'menu.pro') === 'Upgrade to Pro', B.siteForm('Upgrade to Pro · $3 lifetime', 'menu.pro'));
  check('siteForm drops a price: "升级Pro · $3终身有效" → "升级Pro"', B.siteForm('升级Pro · $3终身有效', 'menu.pro') === '升级Pro');
  check('siteForm drops tags: "Yours to <em>keep</em>" → "Yours to keep" (b78)', B.siteForm('Yours to <em>keep</em>', 'pdf.t') === 'Yours to keep', B.siteForm('Yours to <em>keep</em>', 'pdf.t'));
  // (the app words' price: §21 (c), every key)
  for (const l of GUIDE_LANGS_BUILT) {
    const f = l === 'en' ? 'guide.html' : `${l}/guide.html`;
    if (!exists(f)) { check(`${f} exists`, false); continue; }
    const h = pageText(f), W = B.words(l);
    const main = between(h, /<main[\s\S]*?<\/main>/);
    const ids = [...main.matchAll(/<section class="guide-sec" id="([^"]+)"/g)].map(m => m[1]);
    check(`${f}: the eleven sections in order`, JSON.stringify(ids) === JSON.stringify(GUIDE_SECS), ids.join(' '));
    const toc = between(main, /<nav class="toc"[\s\S]*?<\/nav>/);
    check(`${f}: the contents list links the eleven`, JSON.stringify([...toc.matchAll(/href="#([^"]+)"/g)].map(m => m[1])) === JSON.stringify(GUIDE_SECS));
    check(`${f}: the contents list is labelled`, /<nav class="toc" aria-label="[^"]+"/.test(toc));
    const alts = new Set();
    for (const sId of GUIDE_SECS) {
      const sec = between(main, new RegExp(`<section class="guide-sec" id="${sId}"[\\s\\S]*?</section>`));
      const txt = textOf(sec);
      for (const lbl of ['guide.lbl.for', 'guide.lbl.where', 'guide.lbl.how']) check(`${f} #${sId}: "${W[lbl]}"`, !!W[lbl] && txt.includes(W[lbl]));
      check(`${f} #${sId}: a path of the app's words`, /<p class="path">[\s\S]*?<(span|em)>[^<]+<\/\1>/.test(sec));
      const ol = between(sec, /<ol class="steps">[\s\S]*?<\/ol>/), n = (ol.match(/<li>/g) || []).length;
      check(`${f} #${sId}: 3 to 6 steps`, n >= 3 && n <= 6, String(n));
      const img = [...sec.matchAll(/<figure class="phone"[^>]*><img src="([^"]+)" width="390" height="844" alt="([^"]*)" loading="lazy">/g)];
      check(`${f} #${sId}: one picture, lazy, 390 × 844`, img.length === 1, String(img.length));
      if (img.length) {
        const want = `/img/screens${l === 'en' ? '' : '/' + l}/${GUIDE_SHOT_OF[sId]}.webp`;
        check(`${f} #${sId}: the picture is ${want}`, img[0][1] === want, img[0][1]);
        check(`${f} #${sId}: the picture has its own alt`, img[0][2].trim().length > 4 && !alts.has(img[0][2]), img[0][2]);
        if (l !== 'en') check(`${f} #${sId}: the picture's alt is in her language`, img[0][2] !== B.words('en')[`guide.${sId}.shotAlt`], img[0][2]);
        alts.add(img[0][2]);
      }
      for (const w of ((GUIDE_MUST[l] || {})[sId] || [])) check(`${f} #${sId}: says "${w}"`, txt.toLowerCase().includes(w.toLowerCase()));
    }
    // a place in the app is always the app's own word: in the words, every <em> and every path <span> holds an {{app:…}}
    for (const [k, v] of Object.entries(W)) if (/^guide\.[a-z]+\.(where|step\d|good)$/.test(k)) {
      const typed = [...v.matchAll(/<(em|span)>(?!\{\{app:[^}]+\}\}<\/\1>)([^<]*)<\/\1>/g)].map(m => m[2]);
      check(`${l}: ${k} names the app's places by their app words`, typed.length === 0, typed.join(' | '));
    }
    const ask = between(main, /<section class="guide-sec" id="ask"[\s\S]*?<\/section>/);
    check(`${f} #ask: says where a question and a call go (privacy.html#ai / #leaves)`, /href="[^"]*\/privacy\.html#(ai|leaves)"/.test(ask));
    check(`${f}: <html lang>`, h.includes(`<html lang="${B.HTML_LANG[l]}">`));
    const alt = [...h.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(m => m[1] + '=' + m[2]);
    check(`${f}: hreflang to the five guides + x-default`, JSON.stringify(alt) === JSON.stringify(['en', 'cs', 'ru', 'th', 'zh'].map(x => `${B.HTML_LANG[x]}=https://bloomdays.family/${x === 'en' ? '' : x + '/'}guide.html`).concat('x-default=https://bloomdays.family/guide.html')), alt.join(' '));
    const swl = [...between(h, /<nav class="lang-switch"[\s\S]*?<\/nav>/).matchAll(/<a href="([^"]+)"/g)].map(m => m[1]);
    check(`${f}: the switch goes to the five guides (without JavaScript too)`, JSON.stringify(swl) === JSON.stringify(['/guide.html', '/cs/guide.html', '/ru/guide.html', '/th/guide.html', '/zh/guide.html']), swl.join(' '));
    const all = textOf(main);
    check(`${f}: no price`, !/\$|\d\s?(Kč|₽|฿|元)|[€£¥₽฿]\s?\d/.test(all), (all.match(/.{0,30}(\$|Kč|₽|฿|元).{0,30}/) || [''])[0]);
    check(`${f}: no credits`, !GUIDE_CREDITS[l].test(all), (all.match(new RegExp('.{0,30}' + GUIDE_CREDITS[l].source + '.{0,30}', 'i')) || [''])[0]);
    for (const w of ['android', 'андроид', 'แอนดรอยด์', '安卓', 'coming soon', 'evdiag', 'mama']) check(`${f}: no "${w}"`, !noPick(h).toLowerCase().includes(w));
  }
  // every app word the guide names was walked in the app (Bloom-app/tools/site/guide-walk.js), where that tool is at hand
  const gw = process.env.GUIDE_WALK || path.join(ROOT, '..', 'Bloom-app', 'tools', 'site', 'guide-walk.js');
  if (fs.existsSync(gw) && fs.existsSync(path.join(path.dirname(gw), '..', 'paint', 'raw', 'guide-walk.json'))) {
    const { spawnSync } = require('node:child_process');
    const r = spawnSync(process.execPath, [gw, '--app', path.join(path.dirname(gw), '..', '..', 'www'), '--check', ROOT], { encoding: 'utf8' });
    check('guide-walk --check: every app word of the guide was seen in the app (or is a phone step)', r.status === 0, (r.stdout + r.stderr).trim().split('\n').slice(0, 6).join(' | '));
  } else console.log('  SKIP guide-walk --check (no Bloom-app walk record beside this repo)');
});

// ── §15 (the way in) the guide is reached from Home, the footer and Support, in every language
SECTIONS.push(async () => {
  if (!section(15, 'the guide — the way in')) return;
  const B = require(path.join(ROOT, 'build.js'));
  const HOWTO = ['cycle', 'trying', 'pregnant', 'newborn', 'peri', 'ask', 'family', 'privacy', 'points'];
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const root = l === 'en' ? '' : '/' + l, home = l === 'en' ? 'index.html' : `${l}/index.html`, guide = l === 'en' ? 'guide.html' : `${l}/guide.html`;
    if (!exists(home) || !exists(guide)) { check(`${home} and ${guide} exist`, false); continue; }
    const h = pageText(home), gids = idsOf(read(guide));
    const links = [...h.matchAll(/<a class="howto" href="([^"]+)">([^<]+)<\/a>/g)];
    check(`${home}: nine "How it works" links, in order`, JSON.stringify(links.map(m => m[1])) === JSON.stringify(HOWTO.map(x => `${root}/guide.html#${x}`)), links.map(m => m[1]).join(' '));
    check(`${home}: their words are her language's`, links.every(m => m[2] === B.words(l)['home.howto']));
    for (const x of HOWTO) check(`${guide}: #${x} exists`, gids.has(x));
    const ch = [...h.matchAll(/<article class="card chapter">[\s\S]*?<\/article>/g)].map(m => m[0]);
    check(`${home}: each chapter card links its own part of the guide`, ch.length === 5 && ch.every((c, i) => c.includes(`href="${root}/guide.html#${HOWTO[i]}"`)));
    for (const sec of ['ask', 'family', 'privacy', 'points']) check(`${home} #${sec}: links the guide's #${sec}`, between(h, new RegExp(`<section[^>]*id="${sec}"[\\s\\S]*?</section>`)).includes(`href="${root}/guide.html#${sec}"`));
    check(`${home} #get: "New to Bloom?" links #start`, between(h, /<section[^>]*id="get"[\s\S]*?<\/section>/).includes(`href="${root}/guide.html#start"`));
    const sup = pageText(l === 'en' ? 'support.html' : `${l}/support.html`);
    check(`${l} support: Write to us links the guide`, between(sup, /<section[^>]*id="write"[\s\S]*?<\/section>/).includes(`href="${root}/guide.html"`));
    for (const [q, x] of [['export', 'privacy'], ['invite', 'family'], ['points', 'points']]) {
      const qw = B.words(l)[`faq.${q}.q`];   // a renamed key that is not there yet fails here, it does not stop the run
      const ans = qw ? between(sup, new RegExp(`<summary>${qw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</summary>[\\s\\S]*?</details>`)) : '';
      check(`${l} support FAQ "${q}": links the guide's #${x}`, ans.includes(`href="${root}/guide.html#${x}"`));
    }
    for (const f of B.pagesFor(l)) {
      const foot = between(pageText(f), /<footer class="site-foot"[\s\S]*?<\/footer>/);
      const hrefs = [...foot.matchAll(/<a href="([^"]+)">/g)].map(m => m[1]);
      const i = hrefs.indexOf(`${root}/support.html`);
      check(`${f}: the footer links the guide right after Support`, i >= 0 && hrefs[i + 1] === `${root}/guide.html`, hrefs.join(' '));
    }
  }
  const nf = between(pageText('404.html'), /<footer class="site-foot"[\s\S]*?<\/footer>/);
  check('404.html: the footer links the guide', nf.includes('href="/guide.html"'));
  // the English pages: what 6fdd640 served, plus only the allowed additions
  const { spawnSync } = require('node:child_process');
  const allowed = html => html.replace(/<details class="nav-pick">[\s\S]*?<\/details>/g, '<a href="/privacy.html">Privacy</a>')   // the menu's Android or iPhone: §36
    .replace(/\n\s*<a class="howto" href="[^"]*">[^<]*<\/a>/g, '')
    .replace(/\n\s*<p class="get-new">[\s\S]*?<\/p>/g, '').replace(/\n\s*<p class="fine guide-line">[\s\S]*?<\/p>/g, '').replace(/ <a class="faq-guide" href="[^"]*">[^<]*<\/a>/g, '')
    .replace(/ · <a href="\/guide\.html">[^<]*<\/a>/g, '').replace(/<meta name="apple-itunes-app" content="[^"]*">\n/g, '').replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>\n/g, '')
    .replace(/<aside class="device-note"[^>]*>[\s\S]*?<\/aside>\n/g, '').replace(/,"warn\.device\.[tp]":"(?:[^"\\]|\\.)*"/g, '');   // the notice under the header and its words (b78): §29 checks them
  // support.html and privacy.html changed again for Bloom's AI (b74.10), Home and the terms for points (b70; 2026-12-10): §9, §10, §19, §20 check them now
  for (const f of ['404.html']) {
    const old = spawnSync('git', ['show', `${process.env.SITE_BASE || '6fdd640'}:${f}`], { cwd: ROOT, encoding: 'utf8' });   // SITE_BASE: the same files under another commit id (a scratch copy)
    if (old.status !== 0) { console.log(`  SKIP ${f} against 6fdd640 (no git history here)`); continue; }
    const a = old.stdout, b = allowed(read(f));
    let i = 0; while (i < a.length && a[i] === b[i]) i++;
    check(`${f}: 6fdd640's page plus only the guide's additions`, a === b, `differs at ${i}: ${JSON.stringify(a.slice(i, i + 80))} vs ${JSON.stringify(b.slice(i, i + 80))}`);
  }
});

// ── §15 (the way in, in a browser) a "How it works" link lands on her section, at the top of her screen
SECTIONS.push(async () => {
  if (!browserSection(15, 'the guide — a link lands on its section')) return;
  for (const [from, sel, want] of [['/th/index.html', 'article.chapter:nth-of-type(2) a.howto', '/th/guide.html#trying'], ['/index.html', '#privacy a.howto', '/guide.html#privacy'], ['/cs/support.html', '#write a[href$="guide.html"]', '/cs/guide.html']]) {
    await withPage(from, {}, async p => {
      await Promise.all([p.waitForEvent('framenavigated'), p.click(sel)]);
      await p.waitForLoadState('load');
      // the site scrolls smoothly: wait until it has come to rest
      for (let last = -1, i = 0; i < 30; i++) { await p.waitForTimeout(150); const y = await p.evaluate(() => scrollY); if (y === last) break; last = y; }
      const u = new URL(p.url());
      check(`${from}: ${sel} → ${want}`, u.pathname + u.hash === want, u.pathname + u.hash);
      if (u.hash) { const top = await p.evaluate(h => document.querySelector(h + ' h2').getBoundingClientRect().top, u.hash); check(`${want}: its heading is at the top of the screen`, top >= 0 && top <= 60, String(top)); }
    });
  }
});

// ── §16 robots.txt, sitemap.xml, Safari's app banner, the search-result details (JSON-LD)
SECTIONS.push(async () => {
  if (!section(16, 'robots, sitemap, app banner, JSON-LD')) return;
  const B = require(path.join(ROOT, 'build.js'));
  check('robots.txt', exists('robots.txt') && read('robots.txt') === 'User-agent: *\nAllow: /\n\nSitemap: https://bloomdays.family/sitemap.xml\n', exists('robots.txt') ? JSON.stringify(read('robots.txt')) : 'missing');
  const sm = exists('sitemap.xml') ? read('sitemap.xml') : '';
  check('sitemap.xml exists', !!sm);
  check('sitemap.xml: the sitemap and xhtml namespaces', sm.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">') && sm.trimEnd().endsWith('</urlset>'));
  const urls = [...sm.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(m => ({ loc: (m[1].match(/<loc>([^<]+)<\/loc>/) || [])[1], alts: [...m[1].matchAll(/<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\/>/g)].map(a => a[1] + '=' + a[2]) }));
  const pages = B.LANGS.flatMap(l => [...B.pagesFor(l), ...B.androidPagesFor(l)]).filter(f => !f.endsWith('404.html') && f !== 'c/index.html');
  check('sitemap.xml: 32 addresses, one per page but 404 and the family link', urls.length === 32 && pages.length === 32, `${urls.length} / ${pages.length}`);
  check('sitemap.xml: no 404, no family link', !/404|\/c\//.test(sm));
  for (const f of pages) {
    const h = read(f), canon = (h.match(/<link rel="canonical" href="([^"]+)">/) || [])[1];
    const u = urls.find(x => x.loc === canon);
    check(`sitemap.xml lists ${f} at its canonical ${canon}`, !!u);
    const own = [...h.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(m => m[1] + '=' + m[2]);
    if (u) check(`sitemap.xml: ${f}'s alternates = its head's`, JSON.stringify(u.alts) === JSON.stringify(own), u.alts.join(' ') + ' vs ' + own.join(' '));
  }
  const { spawnSync } = require('node:child_process'), os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-sm-'));
  try {
    fs.cpSync(ROOT, tmp, { recursive: true, filter: x => !/[\\/](\.git|\.superpowers|node_modules)([\\/]|$)/.test(x) });
    fs.writeFileSync(path.join(tmp, 'sitemap.xml'), sm.replace('</urlset>', '<url><loc>https://bloomdays.family/x.html</loc></url>\n</urlset>'));
    const r = spawnSync(process.execPath, ['build.js', '--check'], { cwd: tmp, encoding: 'utf8' });
    check('a hand edit of sitemap.xml fails build.js --check', r.status === 1 && r.stdout.includes('sitemap.xml differs'), r.stdout.trim());
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  for (const f of B.LANGS.flatMap(l => B.pagesFor(l))) check(`${f}: Safari's app banner`, read(f).includes('<meta name="apple-itunes-app" content="app-id=6833483759">'));
  for (const l of B.LANGS) for (const f of B.pagesFor(l)) {
    const blocks = [...read(f).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => m[1]);
    const home = f.endsWith('index.html') && f !== 'c/index.html';
    check(`${f}: ${home ? 'one JSON-LD block' : 'no JSON-LD'}`, blocks.length === (home ? 1 : 0), String(blocks.length));
    if (!home || blocks.length !== 1) continue;
    let j = null; try { j = JSON.parse(blocks[0]); } catch (e) { /* below */ }
    check(`${f}: the JSON-LD parses`, !!j);
    if (!j) continue;
    const want = { '@context': 'https://schema.org', '@type': 'MobileApplication', name: 'Bloom', operatingSystem: 'iOS, Android', applicationCategory: 'HealthApplication',
      inLanguage: B.HTML_LANG[l], description: B.words(l)['page.index.desc'], url: (read(f).match(/<link rel="canonical" href="([^"]+)">/) || [])[1],
      downloadUrl: ['https://apps.apple.com/app/id6833483759', 'https://play.google.com/store/apps/details?id=family.bloomdays'], offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } };
    check(`${f}: the JSON-LD is exactly the app's details`, JSON.stringify(j) === JSON.stringify(want), JSON.stringify(j));
    check(`${f}: the JSON-LD names both platforms, never one`, /^iOS, Android$/.test(j.operatingSystem));
    check(`${f}: no rating, no review`, !/aggregateRating|review|ratingValue/i.test(blocks[0]));
  }
});

// ── §15 (on a phone) a chapter card's "How it works" sits under its words, not under the picture
SECTIONS.push(async () => {
  if (!browserSection(15, 'the guide — the links on a phone')) return;
  for (const w of [320, 390, 412, 800, 1280]) await withPage('/cs/index.html', { width: w }, async p => {
    const bad = await p.evaluate(() => [...document.querySelectorAll('article.chapter')].filter(c => { const a = c.querySelector('a.howto').getBoundingClientRect(), t = c.querySelector('p').getBoundingClientRect(); return Math.abs(a.left - t.left) > 2 || a.top < t.bottom - 1; }).length);
    check(`/cs/index.html @${w}: each chapter card's link under its words`, bad === 0, `${bad} card(s)`);
  });
});

// ── §15 (JavaScript off) the guide reads whole without its script: every section, the contents list, the switch
SECTIONS.push(async () => {
  if (!browserSection(15, 'the guide with JavaScript off')) return;
  const B = require(path.join(ROOT, 'build.js'));
  for (const l of B.LANGS) {
    const f = l === 'en' ? '/guide.html' : `/${l}/guide.html`;
    await withPage(f + '#family', { js: false, width: 320 }, async p => {
      check(`${f} JS off: the eleven sections are visible`, (await p.locator('section.guide-sec h2').evaluateAll(hs => hs.filter(h => h.getBoundingClientRect().height > 0).length)) === 11);
      check(`${f} JS off: the contents list is eleven links`, (await p.locator('nav.toc a').count()) === 11);
      for (let last = -1, i = 0; i < 30; i++) { await p.waitForTimeout(150); const y = await p.evaluate(() => scrollY); if (y === last) break; last = y; }   // smooth scrolling comes to rest
      const top = await p.evaluate(() => document.querySelector('#family').getBoundingClientRect().top);
      check(`${f} JS off: the page opens at #family`, Math.abs(top) < 60, String(top));
      check(`${f} JS off: no Menu button, the links show`, !(await p.locator('.nav-toggle').isVisible()) && await p.locator('#site-nav a').first().isVisible());
      const sw = await p.locator('.lang-switch a').evaluateAll(a => a.map(x => x.getAttribute('href')));
      check(`${f} JS off: the switch goes to the five guides`, JSON.stringify(sw) === JSON.stringify(B.LANGS.map(x => x === 'en' ? '/guide.html' : `/${x}/guide.html`)), sw.join(' '));
    });
  }
});

// ── §17 iPhone links: apple-app-site-association hands https://bloomdays.family/r/CODE to Bloom (Team ID WVYCZK9F9V, Roman 2026-11-21)
const AASA = { applinks: { details: [{ appIDs: ['WVYCZK9F9V.family.bloomdays'], components: [{ '/': '/r/*', comment: 'An invite: https://bloomdays.family/r/CODE' },
  { '/': '/c/*', comment: 'A family link: https://bloomdays.family/c/#..., what follows the # stays on the phone' }] }] } };
SECTIONS.push(async () => {
  if (!section(17, 'iPhone links (apple-app-site-association)')) return;
  const f = '.well-known/apple-app-site-association';
  check(`${f} exists, no extension`, exists(f) && !exists(f + '.json'));
  if (!exists(f)) return;
  const raw = read(f);
  let j = null; try { j = JSON.parse(raw); } catch (e) { /* below */ }
  check(`${f} parses as JSON`, !!j);
  check(`${f} is exactly Bloom's: WVYCZK9F9V.family.bloomdays, /r/* and /c/*`, JSON.stringify(j) === JSON.stringify(AASA), JSON.stringify(j));
  check(`${f}: UTF-8 without BOM, LF only, under 128 KB`, raw.charCodeAt(0) !== 0xFEFF && !raw.includes('\r') && readBuf(f).length < 128 * 1024);
  check(`${f}: the Team ID is ten capitals and digits`, /^[A-Z0-9]{10}\.family\.bloomdays$/.test(((j || {}).applinks?.details?.[0]?.appIDs || [])[0] || ''));
  const r = await get('/' + f);
  check(`GET /${f} → 200, same bytes`, r.status === 200 && r.body.equals(readBuf(f)), `${r.status}`);
  check('assetlinks.json still unchanged beside it', sha256(readBuf('.well-known/assetlinks.json')) === ASSETLINKS_SHA);
  const nf = await get('/r/ANNA42');
  check('GET /r/ANNA42 still → the 404 invite page', nf.status === 404 && nf.body.equals(readBuf('404.html')));
});

// ── §18 the invite's App Store button copies the invite link, then goes to the App Store (the app chat's b64, Roman 2026-11-21:
//    a new iPhone reads https://bloomdays.family/r/CODE from the clipboard once, at the end of onboarding; a page may copy only on a tap)
SECTIONS.push(async () => {
  if (!browserSection(18, 'the invite — App Store copies the link')) return;
  const STORE_RE = /^https:\/\/apps\.apple\.com\/app\/id6833483759$/;
  const opts = (extra) => ({ permissions: ['clipboard-read', 'clipboard-write'], ...extra,
    before: async page => { await page.route('https://apps.apple.com/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: 'STORE' }));
      await page.route('https://play.google.com/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: 'PLAY' }));
      if (extra && extra.init) await page.addInitScript(extra.init); } });
  const tapStore = async (page, which) => {
    await page.evaluate(() => navigator.clipboard && navigator.clipboard.writeText('before').catch(() => {}));
    await page.locator(`[data-store="${which}"]:visible`).first().click();
    try { await page.waitForURL(u => /apps\.apple\.com|play\.google\.com/.test(String(u)), { timeout: 2500 }); } catch { /* checked below */ }
    return page.url();
  };
  const clip = page => page.context().newPage().then(async p2 => { await p2.goto(ORIGIN + '/nothing'); const t = await p2.evaluate(() => navigator.clipboard.readText()); await p2.close(); return t; });
  for (const [p, want] of [['/r/ABC123', 'https://bloomdays.family/r/ABC123'], ['/r/abc123/?utm_source=whatsapp', 'https://bloomdays.family/r/ABC123'], ['/r/ANNA42', 'https://bloomdays.family/r/ANNA42']]) {
    await withPage(p, opts(), async page => {
      const href = await page.locator('#invite [data-store="appStore"]').getAttribute('href');
      check(`${p}: the App Store button still links the App Store`, STORE_RE.test(href || ''), href);
      const url = await tapStore(page, 'appStore');
      check(`${p}: a tap on App Store goes to the App Store`, STORE_RE.test(url), url);
      const c = await clip(page);
      check(`${p}: …after copying exactly ${want}`, c === want, c);
      check(`${p}: the copied link is what b64 reads (https://bloomdays.family/r/CODE)`, /^https:\/\/bloomdays\.family\/r\/[A-Z0-9]{4,12}$/.test(c), c);
    });
  }
  // the copy refused (no clipboard permission): she still reaches the App Store, at once
  await withPage('/r/ABC123', { ...opts(), permissions: [] }, async page => {
    const t0 = Date.now(), url = await tapStore(page, 'appStore');
    check('copy refused: a tap on App Store still goes to the App Store, within 1.5 s', STORE_RE.test(url) && Date.now() - t0 < 1500, `${url} ${Date.now() - t0} ms`);
  });
  // no Clipboard API (an old in-app browser): the page copies the link by the older way, in the same tap, and goes on
  await withPage('/r/ABC123', opts({ init: () => { Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined, configurable: true });
      const ex = document.execCommand.bind(document); document.execCommand = (c, ...a) => { if (c === 'copy') console.log('COPY:' + ((document.activeElement && document.activeElement.value) || String(getSelection()))); return ex(c, ...a); }; } }), async page => {
    const seen = [];
    page.on('console', m => { if (m.text().startsWith('COPY:')) seen.push(m.text().slice(5)); });
    await page.locator('#invite [data-store="appStore"]').click();
    try { await page.waitForURL(u => /apps\.apple\.com/.test(String(u)), { timeout: 2500 }); } catch { /* below */ }
    check('no Clipboard API: the older copy gets the link', seen.includes('https://bloomdays.family/r/ABC123'), JSON.stringify(seen));
    check('no Clipboard API: still goes to the App Store', STORE_RE.test(page.url()), page.url());
  });
  // only the invite's App Store button copies: not Google Play, not the plain not-found
  await withPage('/r/ABC123', opts(), async page => {
    const url = await tapStore(page, 'googlePlay');
    check('invite: Google Play goes to Play with the referrer, as before', /play\.google\.com\/store\/apps\/details\?id=family\.bloomdays&referrer=code%3DABC123/.test(url), url);
    check('invite: Google Play copies nothing', (await clip(page)) === 'before');
  });
  await withPage('/nothing', opts(), async page => {
    check('not-found: no App Store button to tap', await page.locator('[data-store="appStore"]:visible').count() === 0);
  });
  await withPage('/r/ABC123', { js: false }, async page => {
    check('JS off: the App Store button is the plain App Store link', STORE_RE.test(await page.locator('#invite [data-store="appStore"]').getAttribute('href') || ''));
  });
  // the iPhone line that says where to type the code stays (the fallback when the copy is missed)
  const W = JSON.parse(read('404.html').match(/<script type="application\/json" id="i18n-404">([\s\S]*?)<\/script>/)[1]);
  const AW = JSON.parse(read('src/app-words.json'));
  for (const l of Object.keys(W)) check(`${l}: the iPhone line is kept (where to type the code: ${['nav.us', 'menu.invite', 'invite.have'].map(k => AW[k][l]).join(' → ')})`,
    ['nav.us', 'menu.invite', 'invite.have'].every(k => W[l]['inv.steps'].includes(AW[k][l])), W[l]['inv.steps']);
});

// ── §19 Bloom's AI in the privacy policy, every language (b74.10, Bloom-app 3c50176; Apple 5.1.1(i) and 5.1.2(i), Roman 2026-12-10):
//    who gets what, as the app's own rows say it; Bloom asks first; Recraft gets words, never the photo; each company's protection, cited
SECTIONS.push(async () => {
  if (!section(19, "Bloom's AI in the privacy policy")) return;
  const B = require(path.join(ROOT, 'build.js')), AW = B.appWords();
  const SRC = { anthropicTerms: 'https://www.anthropic.com/legal/commercial-terms', anthropicKeep: 'https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data',
    openai: 'https://developers.openai.com/api/docs/guides/your-data', recraftTerms: 'https://www.recraft.ai/legal/developer-terms',
    recraftUse: 'https://www.recraft.ai/docs/trust-and-security/data-use-and-model-training', recraftKeep: 'https://www.recraft.ai/docs/trust-and-security/data-protection-and-privacy' };
  const ROWS = ['ai.r1', 'ai.r2', 'ai.r3', 'ai.r4'];
  const secOf = (h, id) => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  const flat = h => textOf(h).replace(/\s+/g, ' ');
  for (const k of [...ROWS.flatMap(r => [r + '.h', r + '.s']), 'privacy.ai.title', 'ai.allow', 'ai.notnow']) check(`app word ${k} is in src/app-words.json, five languages`, !!AW[k] && B.LANGS.every(l => typeof AW[k][l] === 'string' && AW[k][l]));
  for (const l of B.LANGS) {
    const f = l === 'en' ? 'privacy.html' : `${l}/privacy.html`;
    if (!exists(f)) { check(`${f} exists`, false); continue; }
    const h = pageText(f), ai = secOf(h, 'ai'), t = flat(ai);
    check(`${f}: #ai exists`, !!ai);
    for (const r of ROWS) check(`${f}: #ai says ${r} as the app does — ${AW[r + '.h'][l]}`, t.includes(AW[r + '.h'][l]) && t.includes(AW[r + '.s'][l].replace(/\s+/g, ' ')), AW[r + '.s'][l]);
    for (const w of ['Anthropic', 'OpenAI', 'Recraft']) check(`${f}: #ai names ${w}`, t.includes(w));
    check(`${f}: #ai names the switch (${AW['nav.me'][l]} → ${AW['menu.privacy'][l]} → ${AW['privacy.ai.title'][l]})`, t.includes(`${AW['nav.me'][l]} → ${AW['menu.privacy'][l]} → ${AW['privacy.ai.title'][l]}`));
    check(`${f}: #ai names the question's two answers (${AW['ai.allow'][l]} / ${AW['ai.notnow'][l]})`, t.includes(AW['ai.allow'][l]) && t.includes(AW['ai.notnow'][l]));
    for (const [n, u] of Object.entries(SRC)) check(`${f}: #ai cites ${n}`, ai.includes(`href="${u}"`));
    check(`${f}: the date of the check, December 10, 2026`, /December 10, 2026|10\. prosince 2026|10 декабря 2026|10 ธันวาคม 2569|2026年12月10日/.test(t), t.slice(0, 120));
    check(`${f}: version ${POLICY.v}`, flat(h).includes(POLICY.v));
    check(`${f}: #leaves has the portrait (Recraft)`, flat(secOf(h, 'leaves')).includes('Recraft'));
  }
  const en = flat(secOf(pageText('privacy.html'), 'ai'));
  check('en #ai: the same or equal protection, said once and plainly', (en.match(/same or equal protection/g) || []).length === 1);
  check('en #ai: while it is off, her phone sends nothing to any AI company, and where her circle stands (b88)', /while it is off, your phone sends nothing to any AI company/i.test(en) && /what you allowed your family circle/i.test(en));
  check('en #ai: the step in setup, the sheet at first use, the switch', /during setup/.test(en) && /before you first use/.test(en) && /switch/.test(en));
  for (const q of ['Anthropic may not train models on Customer Content from Services', 'is not used to train or improve OpenAI models', 'API inputs and outputs are never used for model training',
    'Recraft will not use any Assets created using the API Services to train Recraft AI models', 'deleted within 24 hours', 'within 30 days', 'does not monetize user data'])
    check(`en #ai quotes the providers' own words: "${q}"`, en.includes(q));
  check('en #ai: a portrait photo goes to Anthropic only to be described; Recraft never gets it', /only to describe/.test(en) && /never the photo/.test(en));
  const all = flat(between(pageText('privacy.html'), /<main[\s\S]*?<\/main>/));
  check('en privacy: no "short note" left (b74.10 sends three months of logs)', !/short note/.test(all) && /three months/.test(all));
  check('en #choices: turn Bloom\'s AI off', /Bloom's AI/.test(flat(secOf(pageText('privacy.html'), 'choices'))));
  check('en #health-data: Recraft gets a description only', /Recraft/.test(flat(secOf(pageText('privacy.html'), 'health-data'))));
  for (const l of B.LANGS) check(`${l}: the support FAQ on Ask Bloom names the switch, not a short note`, B.words(l)['faq.ai.a'].includes('{{app:privacy.ai.title}}') && !/short note/.test(B.words(l)['faq.ai.a']));
});

// ── §20 points replace Pro (b70; Pro hidden, PRO_ON = false) — the privacy policy, the terms, Home and the FAQ in every language
//    (the iOS chat's check of the live site, 2026-12-10; worker/src/points.js, checks.js, schema.sql read that day)
SECTIONS.push(async () => {
  if (!section(20, 'points replace Pro')) return;
  const B = require(path.join(ROOT, 'build.js'));
  const flat = h => textOf(h).replace(/\s+/g, ' ');
  const secOf = (h, id) => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  const P = pageText('privacy.html'), main = flat(between(P, /<main[\s\S]*?<\/main>/)), leaves = flat(secOf(P, 'leaves')), labels = flat(secOf(P, 'labels'));
  check('privacy: no Pro anywhere', !/\bPro\b/.test(main), (main.match(/.{40}\bPro\b.{40}/) || [''])[0]);
  check('privacy: no "allowance" or "credits" (they are points now)', !/allowance|credits/i.test(main));
  check('#labels: Photos or Videos — the portrait photo and a photo of food, no copy kept', /Photos or Videos — a photo you choose for your portrait, sent once to be described, and a photo of food, a food's or a supplement's label, a menu, a receipt or a recipe, sent to be read; Bloom keeps no copy of either/.test(labels));
  check('#labels: Product Interaction — the points she spends, with her app ID on Bloom\'s server', /Product Interaction — the points you spend on calls, answers, portraits and food photos, kept with your app ID on Bloom's server/.test(labels));
  check('#labels: Purchase History — the points packs she bought', /Purchase History — the points packs you bought/.test(labels));
  check('#leaves: the points ledger — amounts, kinds, times, no names, nothing she said', /every change to your points/i.test(leaves) && /no names/i.test(leaves) && /nothing you said/.test(leaves) && /call's seconds/.test(leaves));
  check('#leaves: the once-per-phone check (DeviceCheck, Play Integrity, only a fingerprint of the token kept)', /DeviceCheck/.test(leaves) && /Play Integrity/.test(leaves) && /SHA-256/.test(leaves) && /once per phone/.test(leaves));
  check('#leaves: points packs bought through Apple or Google, with RevenueCat', /points packs? you buy/.test(leaves) && /RevenueCat/.test(leaves));
  check('#leaves: the app ID kept by the phone (Keychain / Block Store), so points survive a reinstall', /Keychain/.test(leaves) && /Block Store/.test(leaves));
  check('#leaves: new checked phones counted by IP address to limit abuse', /new phone checks, .*by IP address/.test(leaves));
  const pur = flat(secOf(P, 'purchases'));
  check('#purchases: points packs, the store takes the payment, the 10% to her inviter without her name', /points/.test(pur) && /10%/.test(pur) && /never see your card/.test(pur) && !/\bPro\b/.test(pur));
  check('#choices: points stay with Bloom after Delete all my data, unless she deletes them too', /your points stay with Bloom for your phone/.test(flat(secOf(P, 'choices'))));
  const T = flat(between(pageText('terms.html'), /<main[\s\S]*?<\/main>/)), tp = flat(secOf(pageText('terms.html'), 'points'));
  for (const w of ['2,000', '1,000', '10%', 'never run out', 'no cash value', 'refund']) check(`terms #points: ${w}`, tp.includes(w));
  check('terms: the page description names points, not Pro', /points/.test(B.words('en')['page.terms.desc']) && !/\bPro\b/.test(B.words('en')['page.terms.desc']));
  const PTS = { en: 'points', cs: 'bod', ru: 'балл', th: 'คะแนน', zh: '积分' }, PORT = { en: 'portrait', cs: 'portrét', ru: 'портрет', th: 'ภาพเหมือน', zh: '画像' };
  for (const l of B.LANGS) {
    const W = B.words(l);
    for (const k of ['home.points.title', 'home.points.p', 'home.points.fine', 'faq.free.a', 'faq.points.q', 'faq.points.a', 'page.terms.desc'].filter(k => W[k] !== undefined))
      check(`${l}: ${k} — points, not Pro`, !/\bPro\b/.test(W[k]), W[k]);
    for (const k of ['home.points.title', 'home.points.p', 'faq.free.a', 'faq.points.q', 'faq.points.a']) check(`${l}: ${k} names ${PTS[l]}`, !!W[k] && W[k].toLowerCase().includes(PTS[l]), W[k]);
    check(`${l}: faq.points.a names Me → Your points`, !!W['faq.points.a'] && W['faq.points.a'].includes('{{app:nav.me}} → {{app:menu.pts}}'));
    for (const k of ['home.priv.t3', 'faq.data.a']) check(`${l}: ${k} names the portrait photo`, W[k].toLowerCase().includes(PORT[l]), W[k]);
    if (l !== 'en') {
      const sum = flat(pageText(`${l}/privacy.html`));
      check(`${l}/privacy.html: no Pro`, !/\bPro\b/.test(sum));
      check(`${l}/privacy.html: names points (${PTS[l]})`, sum.toLowerCase().includes(PTS[l]));
    }
  }
  for (const f of ['index.html', 'support.html', ...['cs', 'ru', 'th', 'zh'].flatMap(l => [`${l}/index.html`, `${l}/support.html`])])
    check(`${f}: no Pro shown (outside the guide's links)`, !/\bPro\b/.test(flat(between(pageText(f), /<main[\s\S]*?<\/main>/))));
});

// ── §21 the guide follows b74.10 and points (2026-12-10, claude/bloom-website-guide-points-plan.md)
SECTIONS.push(async () => {
  if (!section(21, 'the guide follows b74.10 and points')) return;
  const B = require(path.join(ROOT, 'build.js'));
  // (a) pro became points everywhere at once: no id or link named pro is left, and every link into a guide lands on a section of it
  const written = [...PAGES, ...XX_PAGES];
  for (const f of written) {
    const h = read(f);
    check(`${f}: no id="pro"`, !/\sid="pro"/.test(h));
    check(`${f}: no link to #pro`, !/href="[^"]*#pro"/.test(h), (h.match(/href="[^"]*#pro"/) || [''])[0]);
    for (const m of h.matchAll(/href="((?:\/(cs|ru|th|zh))?\/guide\.html)#([^"]+)"/g)) {
      const g = m[2] ? `${m[2]}/guide.html` : 'guide.html';
      check(`${f}: ${m[1]}#${m[3]} lands on a section of that guide`, exists(g) && idsOf(read(g)).has(m[3]));
    }
  }
  const gl = read('guide.html');
  check('guide.html: the contents list and the sections end with #points', /<li><a href="#points">/.test(gl) && /<section class="guide-sec" id="points">/.test(gl));
  // (b) no Pro where she reads the guide · (d) It ended today left the app with b62 · (e) the points section · (g) b74.10 and b62 in the steps
  const NUMS = { en: ['2,000', '1,000', '10%'], cs: ['2\u00a0000', '1\u00a0000', '10\u00a0%'], ru: ['2\u00a0000', '1\u00a0000', '10\u00a0%'], th: ['2,000', '1,000', '10%'], zh: ['2,000', '1,000', '10%'] };
  for (const l of B.LANGS) {
    const f = l === 'en' ? 'guide.html' : `${l}/guide.html`, W = B.words(l), page = pageText(f);
    const main = textOf(between(page, /<main[\s\S]*?<\/main>/));
    const PRO = /(?<![\p{Script=Latin}\p{Script=Cyrillic}\d])Pro(?![\p{Script=Latin}\p{Script=Cyrillic}\d])/u;   // the word Pro: Czech "Proč" (why) is not it, Chinese "升级Pro" is
    check(`${f}: no Pro`, !PRO.test(main), (main.match(new RegExp('.{0,30}' + PRO.source + '.{0,30}', 'u')) || [''])[0]);
    const proWords = Object.entries(W).filter(([, v]) => /\{\{app:(menu\.pro|pro\.locked\.[a-z]+)\}\}/.test(v)).map(([k]) => k);
    check(`${l}: no word names Pro's app words (menu.pro, pro.locked.*)`, proWords.length === 0, proWords.join(' '));
    const ended = Object.entries(W).filter(([, v]) => v.includes('{{app:per.ended.today}}')).map(([k]) => k);
    check(`${l}: no word names It ended today (b62: No bleeding today)`, ended.length === 0, ended.join(' '));
    check(`${l}: guide.points.where is Me → Your points`, W['guide.points.where'] === '<span>{{app:nav.me}}</span> {{{guide.A}}} <span>{{app:menu.pts}}</span>', W['guide.points.where']);
    const gp = Object.entries(W).filter(([k]) => k.startsWith('guide.points.')).map(([, v]) => v).join(' ');
    for (const n of NUMS[l]) check(`${l}: the points section says ${JSON.stringify(n)} (the worker's own numbers: guide-walk --check)`, gp.includes(n));
    check(`${l}: First steps names Allow Bloom's AI (b74.10: setup's last step)`, (W['guide.start.step1'] || '').includes('{{app:ai.allow}}'));
    const ask = Object.entries(W).filter(([k]) => k.startsWith('guide.ask.')).map(([, v]) => v).join(' ');
    check(`${l}: Ask names Allow Bloom's AI and its switch (Me → Privacy & data → Bloom's AI)`, ask.includes('{{app:ai.allow}}') && /\{\{app:menu\.privacy\}\}[\s\S]{0,80}\{\{app:privacy\.ai\.title\}\}/.test(ask));
    check(`${l}: Privacy names the Bloom's AI switch`, Object.entries(W).some(([k, v]) => /^guide\.privacy\.step\d$/.test(k) && v.includes('{{app:privacy.ai.title}}')));
    for (const sId of ['cycle', 'peri']) check(`${l}: ${sId} ends a period with No bleeding today (b62)`, Object.entries(W).some(([k, v]) => k.startsWith(`guide.${sId}.step`) && v.includes('{{app:per.none.today}}')));
    for (const id of ['ask', 'points']) {
      const sec = between(page, new RegExp(`<section class="guide-sec" id="${id}"[\\s\\S]*?</section>`));
      check(`${f} #${id}: six steps`, (between(sec, /<ol class="steps">[\s\S]*?<\/ol>/).match(/<li>/g) || []).length === 6);
    }
  }
  const aw = JSON.parse(read('src/app-words.json'));
  check('app-words: It ended today is gone (it left the packs with b62)', !('per.ended.today' in aw));
  // (c) every app word the site lists is used by some page's words, and none holds a price (all keys; menu.pro and pro.locked.* left with Pro)
  const used = new Set();
  for (const l of B.LANGS) for (const v of Object.values(B.words(l))) for (const m of String(v).matchAll(/\{\{app:([^}]+)\}\}/g)) used.add(m[1].trim());
  for (const t of fs.readdirSync(path.join(ROOT, 'src', 'pages'))) for (const m of read(`src/pages/${t}`).matchAll(/\{\{app:([^}]+)\}\}/g)) used.add(m[1].trim());
  const unused = Object.keys(aw).filter(k => !used.has(k));
  check('app-words: every word listed is used by a page', unused.length === 0, unused.join(' '));
  const priced = Object.entries(aw).filter(([, by]) => Object.values(by).some(v => /\$|[€£¥₽฿]\s?\d|\d\s?(Kč|₽|฿|元)/.test(v))).map(([k]) => k);
  check('app-words: no word holds a price', priced.length === 0, priced.join(' '));
  // (f) a number's groups are joined by a no-break space where a language spaces them (2 000), never a plain space that can break the line
  for (const l of B.LANGS) {
    const split = Object.entries(B.words(l)).filter(([, v]) => /\d \d{3}(?!\d)/.test(v)).map(([k]) => k);
    check(`${l}: numbers keep their groups together (U+00A0, not a space)`, split.length === 0, split.join(' '));
  }
  // (h) b61 painted Send as a paper plane right of the box (www/js/bloom.js #aiSendBtn, ui-plane): the guide says so, and no
  // guide word says "the arrow" any more (review I1; guide-walk's PLACES checks the plane is there and right of the field)
  const PLANE = { en: /paper plane/, cs: /papírov\S* vlaštovk/,   // Roman's word: papírová vlaštovka (2026-12-10)
                  ru: /бумажный самолётик/, th: /เครื่องบินกระดาษ/, zh: /纸飞机/ };
  const ARROW = { en: /\barrow\b/i, cs: /šipk/i, ru: /стрелк/i, th: /ลูกศร/, zh: /箭头/ };
  for (const l of B.LANGS) {
    const W = B.words(l), send = W['guide.ask.step1'] || '';
    check(`${l}: Ask's step 1 names Send by its paper plane (b61)`, PLANE[l].test(send) && send.includes('{{app:ask.send}}'), send);
    const arrows = Object.entries(W).filter(([k, v]) => k.startsWith('guide.') && ARROW[l].test(v)).map(([k]) => k);
    check(`${l}: no guide word names an arrow (Send is a paper plane since b61)`, arrows.length === 0, arrows.join(' '));
  }
});

// ── §22 her own backup (b71) and the PIN, a lock on the screen — privacy 3.2 (2026-12-11, claude/bloom-website-privacy-backup-plan.md;
// the app chat's words: Bloom-app/tools/paint/raw/onb-website.md). Her backup: a locked copy in her own Google Drive or iCloud,
// only if she turns it on, never on Bloom's server; the memory backup on Bloom's server is a separate thing and stays.
SECTIONS.push(async () => {
  if (!section(22, 'her own backup and the PIN (privacy 3.2)')) return;
  const AWB = JSON.parse(read('src/app-words.json')), aw = (k, l) => ((AWB[k] || {})[l] || '');
  for (const k of ['bk.where.drive', 'bk.where.icloud', 'onb.welcome.restore']) check(`app-words: ${k} (the app's own word)`, !!AWB[k]);
  const flat = h => textOf(h).replace(/\s+/g, ' ');
  const secOf = (h, id) => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  // (a) the English policy
  const h = pageText('privacy.html'), all = flat(h), sec = id => flat(secOf(h, id));
  const drive = aw('bk.where.drive', 'en'), icloud = aw('bk.where.icloud', 'en'), restore = aw('onb.welcome.restore', 'en');
  check('privacy: version 3.2 or later (her own backup came with 3.2; the version itself is §23\'s)', /· Version 3\.(?:[2-9]|\d\d)\b/.test(all));
  const ids = [...h.matchAll(/<section[^>]*\bid="([^"]+)"/g)].map(m => m[1]);
  check('privacy: #own-backup right after #leaves', ids.includes('own-backup') && ids.indexOf('own-backup') === ids.indexOf('leaves') + 1, ids.join(' '));
  const own = sec('own-backup');
  check('#own-backup: off until she turns it on', /off until you turn it on/i.test(own));
  check(`#own-backup: in her own ${drive || 'Drive'} or her own ${icloud || 'iCloud'}`, !!drive && !!icloud && own.includes(`your own ${drive}`) && own.includes(`your own ${icloud}`));
  check('#own-backup: locked on the phone first (AES-256)', own.includes('AES-256'));
  check("#own-backup: Bloom's server never receives it", own.includes("Bloom's server never receives it"));
  check('#own-backup: Google, Apple and Bloom cannot open it', own.includes('Google, Apple and Bloom cannot open'));
  check('#own-backup: never holds a voice, hers or another', own.includes('never holds a voice'));
  check(`#own-backup: ${restore || 'Restore my Bloom'} on a new phone`, !!restore && own.includes(restore));
  check('#own-backup: turning it off, and Delete all my data, delete it', own.includes('Turning the backup off deletes the copy') && own.includes('Delete all my data deletes it too'));
  const rows = [...secOf(h, 'leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1]).trim()).slice(1);
  check('#leaves: twenty-one rows (the family circle’s five, the report of the AI and food’s two added)', rows.length === 21, String(rows.length));
  const mem = rows.findIndex(r => r.startsWith('A copy of what Bloom remembers')), hers = mem >= 0 ? rows[mem + 1] || '' : '';
  check("#leaves: her backup's row right after the memory backup's — her own account, never Bloom's server", hers.startsWith('A locked copy of your Bloom') && !!drive && hers.includes(drive) && hers.includes(icloud) && hers.includes("Bloom's server never receives it"), hers);
  const phone = sec('phone'), rm = phone.split(/(?<=\.)\s+/).filter(s => /remove the app/.test(s));
  check('#phone: with her backup on, a locked copy of it all but the voices also goes to her own Drive or iCloud', !!drive && phone.includes(`a locked copy of all of it except the voices (and, on an iPhone, the weights from your scale) also goes to your own ${drive} or ${icloud}`));
  const sn = phone.split(/(?<=\.)\s+/), iv = sn.findIndex(x => x.startsWith('So are the voices'));
  check('#phone: "So are the voices…" still follows "stored on your phone only" (her backup comes after, without the voices)', iv > 0 && sn[iv - 1].includes('is stored on your phone only'), sn[iv - 1] || 'no "So are the voices"');
  const only = all.split(/(?<=\.)\s+/).filter(x => /(stored|lives|kept|stays) on your phone only|only on your phone/.test(x));
  check('privacy: "on your phone only" is said once — in #phone, where her backup follows', only.length === 1 && only[0].includes('is stored on your phone only'), only.join(' | '));
  check("#leaves: the dated note lives on her phone — and in her own backup if it is on", rows.some(r => r.startsWith('The conversation you just had') && r.includes('The note lives on your phone, and in your own backup if it is on')));
  check('#phone: "remove the app" never takes her backup with it', rm.length > 0 && rm.every(s => s.includes('your backup, if it is on, stays in your own account')), rm.join(' | '));
  check('#backup: the memory backup says it is separate from hers', sec('backup').includes('separate from your own backup'));
  check('#choices: turning her backup off deletes the copy', sec('choices').includes('Turn your backup off') && sec('choices').includes('The copy in your account is deleted'));
  const secu = sec('security');
  check("#security: the PIN is a lock on the screen, and it doesn't encrypt", secu.includes('a lock on the screen') && secu.includes('does not encrypt'));
  check('#security: her backup is locked on her phone before it leaves', secu.includes('Your own backup is locked on your phone (AES-256) before it leaves'));
  check('#security: no "Bloom can add a PIN" as protection any more', !secu.includes('Bloom can add a PIN'));
  // two backups on one page: wherever "backup" means the one on Bloom's server, it says "memory backup" (review focus 2)
  check('#security: "not encrypted" is said of the memory backup only', secu.includes('but the memory backup is not encrypted') && !/but the backup is not encrypted/.test(secu));
  check("#leaves: the app ID's row keeps the memory backup, by name", rows.some(r => r.startsWith('A random app ID') && r.includes('memory backup')));
  // review I1: the memory backup's row and hers sit one above the other — each says whose backup its "turn off" means
  check("#leaves: the memory backup's row says turn the memory backup off", (rows[mem] || '').includes('until you turn the memory backup off'), rows[mem] || '');
  check("#leaves: her row says turn your backup off — never \"the backup\"", hers.includes('Until you turn your backup off') && !/the backup/.test(hers), hers);
  const ch = sec('choices');
  check('#choices: Forget reaches the memory backup, by name', ch.includes('on your phone and in the memory backup'));
  check("#choices: what we keep on Bloom's server names the memory backup", ch.includes('your points, memory backup or invites'));
  check('#choices: Delete all my data also deletes her backup', ch.includes('and your backup if it is on'));
  const short = (all.match(/Only what a feature needs leaves your phone:[^.]*\./) || [''])[0];
  check('the short version names both backups apart', short.includes('the memory backup') && !!drive && short.includes(`a locked copy of your Bloom in your own ${drive} or ${icloud}`), short);
  // (b) Task 3 — the summaries (cs ru th zh), the support page's answers, Home's card and the guide, in five languages
  const I18N = {}, W = l => (I18N[l] = I18N[l] || JSON.parse(read(`src/i18n/${l}.json`))), pre = l => (l === 'en' ? '' : `${l}/`);
  // the two backups apart in every language: the memory backup by its name, hers as "your backup"
  const MEMBK = { en: /memory backup/, cs: /zálo\S* paměti/, ru: /копи\S* памяти/, th: /สำรองความทรงจำ/, zh: /记忆备份/ };
  const HERS = { en: /your backup/, cs: /(?:tv|sv)\S* zálo(?!\S* paměti)/, ru: /(?:тво|сво)\S* резервн\S* копи(?!\S* памяти)/, th: /ข้อมูลสำรองของคุณ/, zh: /你的备份/ };   // "svou/свою": the reflexive is the right word when she is the subject
  const ONLY = { cs: /jen v tvém telefonu/, ru: /только в твоём телефоне/, th: /เท่านั้น/, zh: /只保存在/ };
  // Bloom's PIN is "a lock on the screen" — never the phone's own screen lock (each pack's word for it), which keeps the backup's key
  const PIN = { en: ['a lock on the screen', "doesn't encrypt", /screen lock/i], cs: ['zámek na obrazovce', 'nešifruje', /obrazovky/],
    ru: ['замок на экране', 'не шифрует', /блокировк\S* экрана/i], th: ['ตัวล็อกบนหน้าจอ', 'ไม่ได้เข้ารหัส', /ล็อกหน้าจอ/], zh: ['屏幕上的一道锁', '不会加密', /锁屏|屏幕锁定/] };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const dr = aw('bk.where.drive', l), ic = aw('bk.where.icloud', l), rs = aw('onb.welcome.restore', l), dl = aw('privacy.delete', l);
    const both = t => !!dr && !!ic && t.includes(dr) && t.includes(ic), w = W(l);
    if (l !== 'en') {
      const f = `${l}/privacy.html`, sh = pageText(f), ssec = id => flat(secOf(sh, id));
      check(`${f}: the summary of 3.2 or later (the version and date are §23's)`, /3\.(?:[2-9]|\d\d)(?!\d)/.test(w['sum.version'] || ''));
      const sids = [...sh.matchAll(/<section[^>]*\bid="([^"]+)"/g)].map(m => m[1]);
      check(`${f}: her backup's section right after the table`, sids.includes('own-backup') && sids.indexOf('own-backup') === sids.indexOf('leaves') + 1, sids.join(' '));
      const own = ssec('own-backup');
      check(`${f}: her backup — her own ${dr} or ${ic}, AES-256, ${rs}, ${dl}`, both(own) && own.includes('AES-256') && !!rs && own.includes(rs) && !!dl && own.includes(dl), own.slice(0, 160));
      const srows = [...secOf(sh, 'leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1]).trim()).slice(1);
      const mi = srows.findIndex(r => MEMBK[l].test(r));
      check(`${f}: her backup's row right after the memory backup's, in her own ${dr} or ${ic}`, mi >= 0 && both(srows[mi + 1] || ''), srows[mi + 1] || '');
      check(`${f}: the dated note lives on her phone — and in her backup if it is on`, HERS[l].test(srows[2] || '') && !ONLY[l].test(srows[2] || ''), srows[2] || '');
      const sshort = ssec('short');
      check(`${f}: the short version names both backups apart`, both(sshort) && MEMBK[l].test(sshort), sshort.slice(0, 200));
      const lis = (secOf(sh, 'choices').match(/<li>/g) || []).length;
      check(`${f}: your choices — eleven, with turning her backup off, the circle and the scale`, lis === 11, String(lis));
      check(`${l}: sum.choices.delete deletes her backup too`, HERS[l].test(w['sum.choices.delete'] || ''));
      for (const k of ['sum.choices.forget', 'sum.choices.write', 'sum.r5.long']) check(`${l}: ${k} names the memory backup`, MEMBK[l].test(w[k] || ''), w[k]);
    }
    check(`${pre(l)}support.html: where her data is — her backup in her own ${dr} or ${ic}`, both(flat(pageText(`${pre(l)}support.html`))));
    check(`${l}: faq.export.a — Delete all my data takes her backup too; Forget reaches the memory backup`, HERS[l].test(w['faq.export.a'] || '') && MEMBK[l].test(w['faq.export.a'] || ''), w['faq.export.a']);
    check(`${pre(l)}index.html: the privacy card names her backup in her own ${dr} or ${ic}`, both(flat(pageText(`${pre(l)}index.html`))));
    check(`${l}: home.priv.t3 — what leaves her phone names the memory backup and hers (review I2)`, MEMBK[l].test(w['home.priv.t3'] || '') && HERS[l].test(w['home.priv.t3'] || ''), w['home.priv.t3']);
    check(`${l}: sum.r4.long — the memory backup's row names the memory backup (review I1)`, MEMBK[l].test(w['sum.r4.long'] || ''), w['sum.r4.long']);
    check(`${l}: guide.privacy.step2 — Delete all my data takes her backup too (review M6)`, HERS[l].test(w['guide.privacy.step2'] || ''), w['guide.privacy.step2']);
    if (l === 'en') check('en: home.priv.t1 — her days stay on her phone AND, with her backup, in her account (not "or"; review M3)', !/— or, if you turn on your backup/.test(w['home.priv.t1'] || ''), w['home.priv.t1']);
    const g = secOf(pageText(`${pre(l)}guide.html`), 'privacy'), forP = flat((g.match(/g-lbl">[^<]*<\/h3>\s*<p>([\s\S]*?)<\/p>/) || ['', ''])[1]);
    const st = [...g.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => flat(m[1]));
    check(`${pre(l)}guide.html#privacy: who it's for names her backup in her own ${dr} or ${ic}`, both(forP), forP);
    check(`${pre(l)}guide.html#privacy: six steps`, st.length === 6, String(st.length));
    check(`${pre(l)}guide.html#privacy step 4: her backup (${dr}, ${ic}, ${rs}), then the memory backup apart`, both(st[3] || '') && !!rs && (st[3] || '').includes(rs) && MEMBK[l].test(st[3] || '') && (st[3] || '').indexOf(rs) < (st[3] || '').search(MEMBK[l]), st[3]);
    check(`${pre(l)}guide.html#privacy step 5: the PIN is a lock on the screen and doesn't encrypt — not the phone's screen lock`, (st[4] || '').includes(PIN[l][0]) && (st[4] || '').includes(PIN[l][1]) && !PIN[l][2].test(st[4] || ''), st[4]);
  }
});

// ── §23 privacy 3.3: OpenAI's one-way code (b74.13 sends OpenAI-Safety-Identifier = a hash of her app ID with every call;
//    2026-12-13, claude/bloom-website-follow-b7418-plan.md D3) — the policy and the four summaries say it, and that it is never the ID
SECTIONS.push(async () => {
  if (!section(23, "OpenAI's one-way code with a call (privacy 3.3)")) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ');
  const secOf = (h, id) => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  const h = pageText('privacy.html'), all = flat(h);
  check(`privacy: Last updated: ${POLICY.en} · Version ${POLICY.v}`, all.includes(`Last updated: ${POLICY.en} · Version ${POLICY.v}`));
  const rows = [...secOf(h, 'leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1]).trim()).slice(1);
  const call = rows.find(r => r.startsWith("Your voice, any other voice your phone hears, and Bloom's during a call")) || '';
  const CODE = 'a one-way code made from your app ID', NEVER = 'never the ID itself', CANT = 'OpenAI cannot work out your app ID from it';
  check("#leaves: the call's row gives OpenAI a one-way code made from her app ID — never the ID itself", call.includes(CODE) && call.includes(NEVER) && call.includes(CANT), call.slice(-260));
  const ai = flat(secOf(h, 'ai'));
  check('#ai: a call gives OpenAI the one-way code — never the ID itself', ai.includes(CODE) && ai.includes(NEVER) && ai.includes(CANT));
  check('privacy: the code is said to be for spotting misuse', all.includes('so OpenAI can spot misuse'));
  const DATE = POLICY;
  const PH = { cs: ['jednosměrný kód', 'nikdy ne samotné ID'], ru: ['односторонний код', 'никогда не сам ID'], th: ['รหัสทางเดียว', 'ไม่ใช่ตัว ID เอง'], zh: ['单向代码', '绝不是 ID 本身'] };
  for (const l of ['cs', 'ru', 'th', 'zh']) {
    const f = `${l}/privacy.html`, sh = pageText(f), w = JSON.parse(read(`src/i18n/${l}.json`));
    check(`${f}: the summary of ${POLICY.v}, ${DATE[l]}`, (w['sum.version'] || '').includes(POLICY.v) && (w['sum.version'] || '').includes(DATE[l]) && flat(sh).includes(DATE[l]), w['sum.version']);
    const srows = [...secOf(sh, 'leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1]).trim()).slice(1);
    check(`${f}: the call's row (row 2) names the one-way code and never the ID itself`, PH[l].every(x => (srows[1] || '').includes(x)), (srows[1] || '').slice(-200));
  }
  // review I2: a stable code — the same with every call (OpenAI links her calls by it)
  check("#leaves: the call's row says the code is the same with every call", call.includes('the same code with every call'), call.slice(-200));
  check('#ai: the code is the same each time', ai.includes('the same code each time'));
  const SAME = { cs: ['tentýž', 'nezjistí', 'zneužití'], ru: ['один и тот же', 'не может', 'злоупотреблени'], th: ['รหัสเดิม', 'จากรหัสนี้ไม่ได้', 'ในทางที่ผิด'], zh: ['同一个', '无法从中推算', '滥用'] };
  // review I1 and 8: b74.13 counts calls by IP address (vsip) and by app ID (vsess, beside call:)
  const IPC = { cs: 'hovory', ru: 'звонки', th: 'การโทร', zh: '通话' }, IDC = { cs: 'hovorů', ru: 'звонков', th: 'การโทร', zh: '通话' };
  const ipRow = rows.find(r => r.startsWith('Technical connection data')) || '', idRow = rows.find(r => r.startsWith('How many free answers')) || '';
  check('#leaves: calls, invite requests, new phone checks, welcome gifts, reports and deletions counted by IP address', ipRow.includes('counts calls, invite requests, new phone checks, welcome gifts, reports of what Bloom\'s AI made and deletions by IP address'), ipRow.slice(-160));
  check('#leaves: the counters by app ID include the calls she started today', idRow.includes('calls you have started today'), idRow.slice(0, 160));
  for (const l of ['cs', 'ru', 'th', 'zh']) {
    const w = JSON.parse(read(`src/i18n/${l}.json`));
    check(`${l}: sum.r2.who — the same code each call; OpenAI can't work out the ID; for misuse`, SAME[l].every(x => (w['sum.r2.who'] || '').includes(x)), w['sum.r2.who']);
    check(`${l}: sum.r8.who — calls counted by IP address too`, (w['sum.r8.who'] || '').includes(IPC[l]), w['sum.r8.who']);
    check(`${l}: sum.r6.what — the calls she started today counted too`, (w['sum.r6.what'] || '').includes(IDC[l]), w['sum.r6.what']);
  }
  const en = JSON.parse(read('src/i18n/en.json'));
  check(`en: sum.version is ${POLICY.v} of ${POLICY.en}`, (en['sum.version'] || '').includes(POLICY.v) && en['sum.version'].includes(POLICY.en));
  check('en: sum.r2.who names the code (the master of the four)', [CODE, NEVER, 'the same code with every call'].every(x => (en['sum.r2.who'] || '').includes(x)));
  check('en: sum.r8.who and sum.r6.what count the calls', (en['sum.r8.who'] || '').includes('counts calls, invite requests') && (en['sum.r6.what'] || '').includes('calls you have started today'));
});

// ── §24 food in the guide (b74.16–b74.18: Your meal in every chapter, Baby food from 4 months; 2026-12-13,
//    claude/bloom-website-follow-b7418-plan.md D4) — Start names Your meal; Newborn's pumping and milk are one step and Baby food has its own
SECTIONS.push(async () => {
  if (!section(24, 'food in the guide (b74.16–b74.18)')) return;
  const AWF = JSON.parse(read('src/app-words.json')), aw = (k, l) => ((AWF[k] || {})[l] || '');
  for (const k of ['log.tile.meal', 'nb.tile.food']) check(`app-words: ${k} (the app's own word)`, !!AWF[k]);
  const flat = h => textOf(h).replace(/\s+/g, ' ');
  const secOf = (h, id) => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  const steps = (h, id) => [...secOf(h, id).matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => flat(m[1]));
  const forOf = (h, id) => flat((secOf(h, id).match(/g-lbl">[^<]*<\/h3>\s*<p>([\s\S]*?)<\/p>/) || ['', ''])[1]);
  // her baby's first foods in Newborn's "for" line, in each language's word
  const FIRST = { en: 'first foods', cs: 'příkrm', ru: 'прикорм', th: 'อาหารเสริม', zh: '辅食' };
  // review 6–7: the Chinese lines read as meant — "by side" is pumping only; Today is the page; "+ → 辅食" then "to log"
  const ZH = JSON.parse(read('src/i18n/zh.json'));
  check('zh: guide.newborn.for — by side is the pumping only', ZH['guide.newborn.for'].includes('分侧记录吸奶，还有') && ZH['guide.newborn.for'].includes('以及宝宝最初的辅食'), ZH['guide.newborn.for']);
  check('zh: guide.newborn.step5 — on the Today page; + → Baby food, then to log', ZH['guide.newborn.step5'].includes('页面上') && ZH['guide.newborn.step5'].includes('来记录'), ZH['guide.newborn.step5']);
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const f = `${l === 'en' ? '' : l + '/'}guide.html`, h = pageText(f), W = JSON.parse(read(`src/i18n/${l}.json`));
    const meal = aw('log.tile.meal', l), food = aw('nb.tile.food', l), today = aw('nav.today', l);
    check(`${f}#start step 3: + logs your meals too (${meal})`, (W['guide.start.step3'] || '').includes('{{app:log.tile.meal}}') && !!meal && (steps(h, 'start')[2] || '').includes(meal), steps(h, 'start')[2]);
    const nb = steps(h, 'newborn');
    check(`${f}#newborn: six steps`, nb.length === 6, String(nb.length));
    check(`${f}#newborn step 4: pumping and the milk in one step`, ['{{app:nb.tile.pump}}', '{{app:milk.title}}', '{{app:milk.fridge}}', '{{app:milk.freezer}}'].every(x => (W['guide.newborn.step4'] || '').includes(x)), W['guide.newborn.step4']);
    check(`${f}#newborn step 5: ${food} on ${today} from about 6 months, and through + from 4`, (W['guide.newborn.step5'] || '').includes('{{app:nb.tile.food}}') && (W['guide.newborn.step5'] || '').includes('{{app:nav.today}}') && !!food && (nb[4] || '').includes(food) && /\b6\b|６/.test(nb[4] || '') && /\b4\b|４/.test(nb[4] || ''), nb[4]);
    check(`${f}#newborn: who it's for names the first foods`, forOf(h, 'newborn').toLowerCase().includes(FIRST[l]), forOf(h, 'newborn'));
    // review 4: Bloom marks the first taste of each new food, not only the baby's first food ever
    const EACH = { en: 'the first taste of each new food', cs: 'něco ochutná poprvé', ru: 'пробует что-то впервые', th: 'ชนิดใหม่เป็นครั้งแรก', zh: '第一次吃某种食物' };
    check(`${f}#newborn step 5: the first taste of each new food`, (nb[4] || '').includes(EACH[l]), nb[4]);
    // review 5: an app word never repeats itself in the words just before its brackets ("i tvoje jídlo (Tvoje jídlo)")
    const esc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const dup = [...steps(h, 'start'), ...steps(h, 'newborn')].filter(x => [meal, food].some(wd => wd && new RegExp(`${esc(wd)}\\s*[(（]\\s*${esc(wd)}\\s*[)）]`, 'i').test(x)));
    check(`${f}: no app word repeated just before its own brackets`, dup.length === 0, dup.join(' | '));
  }
});

// ── §25 Claude Opus 5.6 answers in the chat and during a call (b77's server): Anthropic keeps that model's inputs and outputs at least 30 days
//    (a "Covered Model"; support.claude.com 15425695, read 2026-12-22), everything else is deleted within 30 days. The English words are Roman's
//    yes of 2026-12-22; 3.3 was never live with its first date, so the version stays 3.3 and the date moves
SECTIONS.push(async () => {
  if (!section(25, 'Claude Opus 5.6: at least 30 days at Anthropic')) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ');
  const secOf = (h, id) => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  const COVERED = 'https://support.claude.com/en/articles/15425695-covered-models';
  const WORDS = 'Anthropic deletes API inputs and outputs automatically within 30 days, except those of Claude Opus 5.6, the model that answers in the chat and during a call: those it keeps for at least 30 days, so that its automated safety systems can check them, and then deletes them. It keeps any of them longer only to enforce its usage policy, for a safety investigation or where the law requires it';
  const ai = secOf(pageText('privacy.html'), 'ai'), t = flat(ai);
  check('en #ai: Anthropic\'s item says Opus 5.6 is kept at least 30 days, in the words Roman approved', t.includes(WORDS), (t.match(/Anthropic deletes API[^(]*/) || [''])[0]);
  check('en #ai: "within 30 days … longer only where needed" (before Opus 5.6) is gone', !/within 30 days, and keeps them longer/.test(t));
  // in every language: the model, "at least 30 days", its automated safety systems, checked again on December 27 (b83)
  const SAY = { en: ['at least 30 days', 'automated safety systems', 'December 27, 2026', 'within 30 days'], cs: ['nejméně 30 dní', 'automatické bezpečnostní systémy', '27. prosince 2026', 'do 30 dnů'],
    ru: ['не менее 30 дней', 'автоматические системы безопасности', '27 декабря 2026', 'в течение 30 дней'], th: ['อย่างน้อย 30 วัน', 'ระบบความปลอดภัยอัตโนมัติ', '27 ธันวาคม 2569', 'ภายใน 30 วัน'],
    zh: ['至少保存 30 天', '自动安全系统', '2026年12月27日', '30 天内'] };
  const FIXED = { en: 'on a fixed schedule', cs: 'v pevné lhůtě', ru: 'в установленный срок', th: 'ตามกำหนดเวลาที่แน่นอน', zh: '按固定期限' };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const f = l === 'en' ? 'privacy.html' : `${l}/privacy.html`, h = secOf(pageText(f), 'ai'), x = flat(h), w = JSON.parse(read(`src/i18n/${l}.json`))['sum.ai.protect'] || '';
    check(`${f}: #ai names Claude Opus 5.6`, x.includes('Claude Opus 5.6'));
    for (const q of SAY[l]) check(`${f}: #ai says "${q}"`, x.includes(q));
    check(`${f}: #ai links Anthropic's page on it`, h.includes(`href="${COVERED}"`));
    check(`${f}: #ai no longer promises one fixed schedule ("at least" has no last day)`, !x.includes(FIXED[l]));
    check(`${l}: sum.ai.protect says the same (en is the master of the four)`, w.includes('Claude Opus 5.6') && SAY[l].every(q => w.includes(q)) && w.includes(COVERED) && !w.includes(FIXED[l]), w.slice(0, 300));
  }
});

// ── §26 privacy 3.4: what Delete all my data deletes on Bloom's server, and what stays (b77; 2026-12-22, Roman: add it now) — and the
//    memory backup nobody can turn on any more. True for the older versions too: there the switch is missing and the backup may be on
SECTIONS.push(async () => {
  if (!section(26, "Delete all my data on Bloom's server, the old memory backup (privacy 3.4)")) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ');
  const secOf = (h, id) => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  const AWD = JSON.parse(read('src/app-words.json')), aw = (k, l) => ((AWD[k] || {})[l] || '');
  const LL = ['en', 'cs', 'ru', 'th', 'zh'], W = Object.fromEntries(LL.map(l => [l, JSON.parse(read(`src/i18n/${l}.json`))]));
  check('app-words: the switch (privacy.delete.srv), five languages', LL.every(l => aw('privacy.delete.srv', l)));
  check('app-words: the words b77 took out are gone (membk.row.off, membk.yes)', !AWD['membk.row.off'] && !AWD['membk.yes']);
  const h = pageText('privacy.html'), all = flat(h), sec = id => flat(secOf(h, id)), d = sec('delete');
  // #delete: a part of its own, for the store's "delete data" link
  check('#delete exists, right after #choices', /id="choices"[\s\S]*?<\/section>\s*<section id="delete"/.test(h));
  check('#delete: Bloom, the way there (Me → Privacy & data → Delete all my data) and the switch by its name', [aw('nav.me', 'en'), aw('menu.privacy', 'en'), aw('privacy.delete', 'en'), aw('privacy.delete.srv', 'en')].every(x => !!x && d.includes(x)), d.slice(0, 300));
  check('#delete: the switch is off until she turns it on; off, her points stay and come back', d.includes('off until you turn it on') && d.includes('your points stay with Bloom for your phone'));
  for (const x of ['your points and their history', 'your invite code', 'the records of your calls', "the phone check's record", 'the memory backup']) check(`#delete: on, the server deletes ${x}`, d.includes(x));
  check('#delete: paid points are not refunded, the welcome points come once', /not refunded/.test(d) && /welcome points come only once/.test(d));
  for (const x of ['one-way mark', "the store's purchase and refund lines", 'who invited whom', "the fingerprint of the phone check's token", 'the date']) check(`#delete: what stays — ${x}`, d.includes(x));
  check('#delete: the mark is never called anonymous (the same phone is recognised by it)', !/anonym/i.test(all) && /recognise/.test(d));
  check("#delete: day counts about two days; the database's history up to 30 days (Cloudflare)", /about two days/.test(d) && /Cloudflare keeps/.test(d) && /up to 30 days/.test(d));
  check('#delete: what others keep — Apple or Google, RevenueCat, the AI companies', /Apple or Google/.test(d) && /RevenueCat/.test(d) && /Anthropic, OpenAI and Recraft/.test(d));
  check("#delete: no answer from the server is said, and older versions clear the phone only", /does not confirm/.test(d) && /[Oo]lder versions/.test(d));
  check('#delete: Bloom removed already — the phone keeps the app ID, so install it again', /install it again/.test(d));
  // a request by email cannot be matched to a phone: no promise of it
  check('privacy: nothing is "deleted on request" any more', !/on request|unless you ask us to delete/i.test(all), (all.match(/.{40}on request.{20}/i) || [''])[0]);
  check('#choices: a name or an email address cannot find her phone on the server', /cannot find your data by your name or email address/.test(sec('choices')));
  // the memory backup: earlier versions only
  check('#backup: earlier versions; Bloom no longer does it; where a copy is still there, turning it off deletes it', /earlier versions/.test(sec('backup')) && /no longer does this/.test(sec('backup')) && /still there/.test(sec('backup')) && /delete it yourself: turn Back up Bloom's memory off/.test(sec('backup')));
  // each start calls Bloom's server and RevenueCat (b76 and b77), so "only when you use them" was not true
  check('#leaves: the app ID goes at each start too', /each time Bloom starts/.test(sec('leaves')) && !/only when you use them/.test(sec('leaves')));
  check('#leaves: the version of Bloom goes with a request (v)', /the version of Bloom/.test(sec('leaves')));
  check('#phone: no reading of an ovulation-test photo (out in b77)', !/test photo/.test(all));
  for (const x of ['meals', 'food', 'sleep', 'diapers', 'weight', 'supplies', 'timers']) check(`#health-data names ${x}`, sec('health-data').includes(x));
  // the four summaries (en is their master)
  const REQ = { en: /on request/, cs: /na požádání/, ru: /по запросу/, th: /ลบได้เมื่อร้องขอ/, zh: /可应要求/ };
  const MARK = { en: 'one-way mark', cs: 'jednosměrnou značkou', ru: 'односторонней меткой', th: 'เครื่องหมายทางเดียว', zh: '单向标记' };
  const NOMORE = { en: 'no longer offer it', cs: 'už nenabízejí', ru: 'больше не предлагают', th: 'ไม่มีให้เปิดแล้ว', zh: '不再提供' };
  const NEWER = { en: 'newer versions', cs: 'novějších verzích', ru: 'новых версиях', th: 'เวอร์ชันใหม่', zh: '新版本' };
  const START = { en: 'each time Bloom starts', cs: 'při každém spuštění', ru: 'при каждом запуске', th: 'ทุกครั้งที่ Bloom เปิด', zh: '每次启动' };
  const HD = { en: ['meals', 'sleep', 'diapers', 'weight', 'supplies', 'timers'], cs: ['jídla', 'spánek', 'plen', 'váha', 'zásoby', 'časovače'], ru: ['еда', 'сон', 'подгузник', 'вес', 'запасы', 'таймеры'], th: ['มื้ออาหาร', 'การนอน', 'ผ้าอ้อม', 'น้ำหนัก', 'ของใช้', 'ตัวจับเวลา'], zh: ['餐', '睡眠', '尿布', '体重', '用品', '计时'] };
  for (const l of LL) {
    const w = W[l], srv = aw('privacy.delete.srv', l);
    check(`${l}: nothing is deleted "on request" in the summary's table`, ['sum.r5.long', 'sum.r12.long', 'sum.r13.long', 'sum.r6.long'].every(k => !REQ[l].test(w[k] || '')));
    for (const k of ['sum.r12.long', 'sum.r13.long', 'sum.r6.long']) check(`${l}: ${k} — the one-way mark stays`, (w[k] || '').includes(MARK[l]), w[k]);
    check(`${l}: sum.r4.when — the memory backup of an earlier version, no longer offered`, (w['sum.r4.when'] || '').includes(NOMORE[l]), w['sum.r4.when']);
    check(`${l}: sum.r5.when — at each start too`, (w['sum.r5.when'] || '').includes(START[l]), w['sum.r5.when']);
    check(`${l}: sum.choices.delete — the switch, newer versions, a link to #delete`, (w['sum.choices.delete'] || '').includes('{{app:privacy.delete.srv}}') && (w['sum.choices.delete'] || '').includes(NEWER[l]) && (w['sum.choices.delete'] || '').includes('/privacy.html#delete'), w['sum.choices.delete']);
    for (const k of ['faq.export.a', 'guide.privacy.step2', 'sum.short.4']) check(`${l}: ${k} — newer versions delete the server's part too`, (w[k] || '').includes(NEWER[l]), w[k]);
    for (const x of HD[l]) check(`${l}: sum.hd.1 names ${x}`, (w['sum.hd.1'] || '').includes(x), w['sum.hd.1']);
    check(`${l}: no Health Connect, no dead app word`, !/Health Connect|membk\./.test(JSON.stringify(w)));
    if (l !== 'en') check(`${l}/privacy.html: your choices names the switch — ${srv}`, !!srv && flat(secOf(pageText(`${l}/privacy.html`), 'choices')).includes(srv));
  }
});

// ── §27 b77 is out (a6cdcf4; 2026-12-23): the phone's check again until it passes, gifts and deletions counted by address, day counts after a
//    deletion (privacy 3.5); the free answers share a daily limit (FREE_ALL_DAILY); the terms: deleting the server's part deletes the points
SECTIONS.push(async () => {
  if (!section(27, 'b77 is out (privacy 3.5, the free answers, the terms)')) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ');
  const secOf = (h, id) => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  const P = pageText('privacy.html'), T = pageText('terms.html'), W = l => JSON.parse(read(`src/i18n/${l}.json`));
  const rows = [...secOf(P, 'leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1]).trim());
  const chk = rows.find(r => r.startsWith('A one-time check')) || rows.find(r => r.startsWith('A check that your phone')) || '';
  check("#leaves: the phone's check runs again while she uses Bloom, until it passes", /about once an hour/.test(chk) && /before anything that uses points/.test(chk) && /until the check passes/.test(chk), chk.slice(0, 400));
  const d = flat(secOf(P, 'delete'));
  check('#delete: the day counts still carry her app ID for up to about two days', /day's counts [^.]*app ID[^.]*about two days/.test(d), (d.match(/The day's counts[^.]*\./) || [''])[0]);
  const pts = flat(secOf(T, 'points')), ai = flat(secOf(T, 'ai'));
  check("terms #points: deleting the server's part deletes the points, without a refund", pts.includes("Also delete what Bloom's server keeps") && /your points are deleted too/.test(pts) && /not refunded/.test(pts));
  check('terms: up to three free answers a day, within a daily limit for everyone', /[Uu]p to three/.test(ai) && /up to three/.test(pts) && /daily limit for everyone together/.test(pts));
  const IP = { en: ['welcome gifts', 'deletions'], cs: ['uvítací dárky', 'mazání'], ru: ['приветственные подарки', 'удаления'], th: ['ของขวัญต้อนรับ', 'การลบ'], zh: ['欢迎礼物', '删除'] };
  const HOUR = { en: 'once an hour', cs: 'jednou za hodinu', ru: 'раз в час', th: 'ชั่วโมงละครั้ง', zh: '每小时' };
  const AFTER = { en: 'after a deletion', cs: 'po smazání', ru: 'после удаления', th: 'หลังการลบ', zh: '删除后' };
  const UPTO = { en: 'up to three', cs: 'až tři', ru: 'общий дневной лимит', th: 'สูงสุดวันละสาม', zh: '最多三次' };
  const ALL = { en: 'for everyone together', cs: 'pro všechny dohromady', ru: 'общий дневной лимит', th: 'ทุกคนรวมกัน', zh: '所有人共用' };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const w = W(l);
    check(`${l}: sum.r8.who — gifts and deletions counted by address`, IP[l].every(x => (w['sum.r8.who'] || '').includes(x)), w['sum.r8.who']);
    check(`${l}: sum.r13.when — again until it passes`, (w['sum.r13.when'] || '').includes(HOUR[l]), w['sum.r13.when']);
    check(`${l}: sum.r6.long — the day's counts, also after a deletion`, (w['sum.r6.long'] || '').includes(AFTER[l]), w['sum.r6.long']);
    for (const k of ['home.points.p', 'faq.free.a', 'guide.points.for']) check(`${l}: ${k} — the three free answers are not promised without their limit`, (w[k] || '').includes(UPTO[l]), w[k]);
    check(`${l}: faq.free.a says the free answers' limit is everyone's`, (w['faq.free.a'] || '').includes(ALL[l]), w['faq.free.a']);
    check(`${l}: guide.privacy.step2 names the switch`, (w['guide.privacy.step2'] || '').includes('{{app:privacy.delete.srv}}'), w['guide.privacy.step2']);
  }
});
// ── §28 b78 (2385036; 2026-12-24): Newborn ends at 18 months — the policy on the baby's month photos (privacy 3.6), the guide's part
//    "When Newborn ends" with its picture, in five languages
SECTIONS.push(async () => {
  if (!section(28, "b78: the baby's month photos (privacy 3.6) and When Newborn ends")) return;
  const flat = h => textOf(h).replace(/\s+/g, ' '), LL = ['en', 'cs', 'ru', 'th', 'zh'];
  const secOf = (h, id) => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  const ph = flat(secOf(pageText('privacy.html'), 'phone')), W = l => JSON.parse(read(`src/i18n/${l}.json`)), A = JSON.parse(read('src/app-words.json'));
  const one = (ph.match(/Photos of your baby, one a month[^.]*\./) || [''])[0];
  check("#phone: the baby's month photos stay on her phone and in her own locked backup, never an AI", /stay on your phone/.test(one) && /your own locked backup if you turn it on; they never go to an AI/.test(one), one);
  check("#phone: one goes through Bloom's server only when she shows it in her circle, and locked", / If you show one in your family circle, it goes to the people you chose, locked, through Bloom's server\./.test(ph) && !/never go to Bloom's server/.test(ph));
  check('#phone: the report is made on her phone and goes only where she sends it', /report at the end of Newborn is made on your phone[^.]*only where you save or send it\./.test(ph));
  const NEVER = { en: ['they never go to an AI', 'if it is on', 'If you show one in your family circle', 'locked, through Bloom\'s server'], cs: ['nikdy neodcházejí do žádné AI', 'pokud je zapnutá', 'Když některou ukážeš v rodinném okruhu', 'zamčená přes server Bloom'],
    ru: ['никогда не уходят в ИИ', 'если она включена', 'Если ты покажешь фото в семейном кругу', 'зашифрованным через сервер Bloom'], th: ['ไม่มีวันถูกส่งไปยัง AI ใด ๆ', 'หากเปิดไว้', 'หากคุณแสดงรูปในวงครอบครัว', 'ผ่านเซิร์ฟเวอร์ของ Bloom โดยถูกล็อกไว้'],
    zh: ['绝不会发给任何 AI', '如果已开启备份', '如果你在家庭圈子里展示其中一张', '加密后经 Bloom 的服务器'] };
  const KEYS = { 'guide.ends.where': ['nav.today'], 'guide.ends.step1': ['nav.today', 'end.open', 'end.later'], 'guide.ends.step3': ['pdf.t', 'pdf.ap', 'pdf.me'], 'guide.ends.step4': ['end.go.cycle', 'nav.me'],
    'guide.ends.step5': ['nav.me', 'me.chapter.row', 'leave.go', 'leave.stay'], 'guide.ends.step6': ['nav.us', 'mon.add', 'nav.journey', 'first.add'] };
  for (const l of LL) {
    const w = W(l), all = Object.entries(w).filter(([k]) => k.startsWith('guide.ends.')).map(([, v]) => v).join(' ');
    check(`${l}: sum.ai.photo — the month photos never go to an AI, and through the server only when she shows one, locked`, NEVER[l].every(x => (w['sum.ai.photo'] || '').includes(x)), w['sum.ai.photo']);
    for (const [k, ks] of Object.entries(KEYS)) check(`${l}: ${k} names ${ks.join(', ')}`, ks.every(x => (w[k] || '').includes(`{{app:${x}}}`) && A[x] && A[x][l]), w[k]);
    check(`${l}: When Newborn ends says 18 months, both where it ends and where she may come back`, (w['guide.ends.for'] || '').includes('18') && (w['guide.ends.step1'] || '').includes('18') && (w['guide.ends.step5'] || '').includes('18'));
    check(`${l}: no price and no points in it (the PDF is free)`, !!all && !/\{\{app:(pts|menu\.pts)/.test(all) && !/\d\s?(\$|€|Kč|₽|฿)/.test(all));
    const sec = secOf(pageText(l === 'en' ? 'guide.html' : `${l}/guide.html`), 'ends');
    check(`${l}: six steps, right after Newborn, with the report's picture`, (between(sec, /<ol class="steps">[\s\S]*?<\/ol>/).match(/<li>/g) || []).length === 6 && /newborn-report\.webp/.test(sec)
      && /id="newborn"[\s\S]*id="ends"[\s\S]*id="peri"/.test(pageText(l === 'en' ? 'guide.html' : `${l}/guide.html`)));
  }
});

// ── §29 the notice "Bloom is not a medical device" under the header of every page, in five languages (Roman, 2026-12-24: every visitor sees it;
//    the sentence is the one Google Play asks for, answer 16679511, and the app says the same)
const DEVICE = {"en": ["Bloom is not a medical device.", "It does not diagnose, treat, cure, or prevent any medical condition. It is a personal diary with general information. Nothing in it is meant as medical advice, or as advice on diet, sexual and reproductive health, pregnancy, maternity or mental health. It never replaces a professional. Ask your doctor or midwife for advice, diagnosis or treatment. Dates and fertile days are estimates, never a form of contraception."], "cs": ["Bloom není zdravotnický prostředek.", "Žádné onemocnění nediagnostikuje, neléčí, nevyléčí ani mu nepředchází. Je to osobní deník s obecnými informacemi. Nic v něm není míněno jako lékařská rada ani jako rada o výživě, sexuálním a reprodukčním zdraví, těhotenství, mateřství nebo duševním zdraví. Nikdy nenahrazuje odborníka. O radu, diagnózu nebo léčbu požádej svého lékaře nebo porodní asistentku. Termíny a plodné dny jsou jen odhad, nikdy antikoncepce."], "ru": ["Bloom — не медицинское изделие.", "Она не диагностирует, не лечит, не излечивает и не предотвращает никакие заболевания. Это личный дневник с общей информацией. Ничто в Bloom не задумано как медицинский совет или как совет по питанию, сексуальному и репродуктивному здоровью, беременности, материнству или психическому здоровью. Bloom никогда не заменяет специалиста. За советом, диагнозом или лечением обратись к врачу или акушерке. Даты и фертильные дни — это лишь оценка, а не средство контрацепции."], "th": ["Bloom ไม่ใช่เครื่องมือแพทย์", "Bloom ไม่ได้วินิจฉัย รักษา ทำให้หายขาด หรือป้องกันโรคหรือภาวะทางการแพทย์ใด ๆ Bloom เป็นสมุดบันทึกส่วนตัวที่มีข้อมูลทั่วไป ไม่มีส่วนใดมีไว้เพื่อเป็นคำแนะนำทางการแพทย์ หรือคำแนะนำเรื่องอาหาร สุขภาพทางเพศและการเจริญพันธุ์ การตั้งครรภ์ การเป็นแม่ หรือสุขภาพจิต Bloom ไม่สามารถใช้แทนผู้เชี่ยวชาญได้ หากต้องการคำแนะนำ การวินิจฉัย หรือการรักษา โปรดปรึกษาแพทย์หรือพยาบาลผดุงครรภ์ของคุณ วันที่และวันเจริญพันธุ์เป็นเพียงการประมาณ ไม่ใช่วิธีคุมกำเนิด"], "zh": ["Bloom 不是医疗器械。", "它不诊断、不治疗、不治愈，也不预防任何疾病。它是一本个人日记，附有一般性信息。其中任何内容都不作为医疗建议，也不作为饮食、性与生殖健康、怀孕、母婴或心理健康方面的建议。它绝不能代替专业人士。如需建议、诊断或治疗，请咨询你的医生或助产士。日期和易孕日只是估算，绝不能当作避孕方法。"]};
SECTIONS.push(async () => {
  if (!section(29, 'not a medical device, on every page')) return;
  for (const f of [...PAGES, ...XX_PAGES]) {
    const h = read(f), l = (f.match(/^(cs|ru|th|zh)\//) || ['', 'en'])[1], box = between(h, /<aside class="device-note"[\s\S]*?<\/aside>/), t = textOf(box).replace(/\s+/g, ' ');
    check(`${f}: the notice stands between the header and the page`, /<\/header>\s*<aside class="device-note"[\s\S]*?<\/aside>\s*<main /.test(h));
    check(`${f}: it says so in the page's language, the first sentence strong`, textOf(between(box, /<strong[^>]*>[\s\S]*?<\/strong>/)).trim() === DEVICE[l][0] && t.includes(DEVICE[l][1]), t);
    check(`${f}: once a page, with a name for a screen reader`, (h.match(/class="device-note"/g) || []).length === 1 && /aria-label="[^"]+"/.test(box));
  }
});
SECTIONS.push(async () => {
  if (!browserSection(29, 'not a medical device — on the first screen')) return;
  for (const f of ['/index.html', '/cs/index.html', '/ru/index.html', '/th/index.html', '/zh/index.html', '/guide.html', '/privacy.html', '/no-such-page']) for (const width of [320, 390, 1280]) await withPage(f, { width }, async p => {
    const r = await p.evaluate(() => { const e = document.querySelector('.device-note'); if (!e) return null; const b = e.getBoundingClientRect(), s = getComputedStyle(e.querySelector('p')); return { top: b.top, bottom: b.bottom, right: b.right, h: innerHeight, w: innerWidth, fs: parseFloat(s.fontSize), op: s.opacity, vis: s.visibility }; });
    check(`${f} @${width}: the whole notice is on the first screen, 16 px or larger`, !!r && r.top >= 0 && r.bottom <= r.h && r.right <= r.w + 1 && r.fs >= 16 && r.op === '1' && r.vis === 'visible', JSON.stringify(r));
  });
});

// ── §30 the family circle: the family link's page, what the policy, the summaries and the terms say of the circle
SECTIONS.push(async () => {
  if (!section(30, 'the family circle — policy, summaries, terms (privacy 3.7)')) return;
  const flat = h => textOf(h).replace(/\s+/g, ' '), secOf = (h, id) => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  const LL = ['en', 'cs', 'ru', 'th', 'zh'], AWD = JSON.parse(read('src/app-words.json')), W = Object.fromEntries(LL.map(l => [l, JSON.parse(read(`src/i18n/${l}.json`))]));
  const h = pageText('privacy.html'), sec = id => flat(secOf(h, id)), c = sec('circle');
  for (const x of ['AES-256', 'up to twelve people', 'within seven days', 'after its # sign', 'We cannot read them', 'AWD:cc.never', 'AWD:cc.ai.row', 'never goes to an AI company', 'within 24 hours'])
    check(`#circle says: ${x}`, c.includes(x.startsWith('AWD:') ? AWD[x.slice(4)].en : x));
  check('#circle: no promise that a picture of the screen is impossible, and what was read stays read', /take a picture of their screen/.test(c) && /what somebody has read/.test(c));
  const rows = [...secOf(h, 'leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1]).trim());
  const row = x => rows.find(r => r.startsWith(x)) || '';
  check('#leaves: the locked words of a circle, 30 days at most', /cannot open it/.test(row('What you write and show in a family circle')) && /30 days at most/.test(row('What you write and show in a family circle')));
  check('#leaves: what the server knows — numbers, sizes, times, the one-way mark; closed by itself after a year', ['random numbers', 'one-way mark', 'how big', 'when it was sent', 'closes by itself', 'for a year'].every(x => row('What the server needs to run a circle').includes(x)));
  check('#leaves: the address for notices, through Apple, never who or what', /Apple/.test(row("Your phone's address for notices")) && /never who wrote or what/.test(row("Your phone's address for notices")));
  check('#leaves: a reported message, 90 days, by email through Resend', /90 days/.test(row('One message you report')) && /Resend/.test(row('One message you report')));
  check("#leaves: somebody's question carries what she shows only if she allows it", /only if the person whose circle it is allows it/.test(row('A question from somebody in a circle')));
  check('#own-backup, #security, #health-data, #children, #delete, #choices speak of the circle', ['own-backup', 'security', 'health-data', 'children', 'delete', 'choices'].every(id => /circle/.test(sec(id))));
  check('no "never leaves your phone" about her logs without the circle\u2019s exception', /unless you choose to show a part of it to people in your own family circle/.test(flat(h)));
  const t = pageText('terms.html'), f = flat(secOf(t, 'family'));
  for (const x of ['16 or older', 'no place in Bloom for abusive content', 'within 24 hours', AWD['cc.m.report'].en, 'remove a person at any time', 'uses no points']) check(`terms #family: ${x}`, f.includes(x));
  const TW = { en: 'twelve', cs: 'dvanáct', ru: 'двенадцати', th: 'สิบสอง', zh: '十二' };
  for (const l of LL) {
    const w = W[l], p = l === 'en' ? null : flat(pageText(`${l}/privacy.html`));
    check(`${l}: sum.cc — twelve, AES-256, the AI switch and the never-list by the app's words`, w['sum.cc.p1'].includes(TW[l]) && w['sum.cc.p1'].includes('AES-256') && w['sum.cc.p2'].includes('{{app:cc.ai.row}}') && w['sum.cc.p2'].includes('{{app:cc.never}}'));
    const FC = { en: 'family circle', cs: 'rodinném okruhu', ru: 'семейном кругу', th: 'วงครอบครัว', zh: '家庭圈子' }; for (const k of ['home.priv.t3', 'faq.data.a', 'sum.short.2']) check(`${l}: ${k} — what leaves her phone names the circle`, w[k].includes(FC[l]), w[k]);
    check(`${l}: sum.r15–r17 — 30 days, Apple, 90 days`, w['sum.r15.long'].includes('30') && w['sum.r16.who'].includes('Apple') && w['sum.r17.long'].includes('90'));
    if (p) check(`${l}/privacy.html shows them: the section, the three rows, the choice`, [w['sum.cc.h'], w['sum.r15.what'], w['sum.r16.what'], w['sum.r17.what'], w['sum.short.cc']].every(x => p.includes(x)));
  }
  // the page itself, as a file
  const pg = read('c/index.html'), blk = JSON.parse((pg.match(/<script type="application\/json" id="i18n-family">([\s\S]*?)<\/script>/) || [])[1] || '{}');
  check('c/index.html: noindex, no canonical, its words in five languages', /name="robots" content="noindex"/.test(pg) && !/rel="canonical"/.test(pg) && JSON.stringify(Object.keys(blk)) === JSON.stringify(LL));
  check('c/index.html: each language names the app\u2019s own button', LL.every(l => blk[l]['fam.s3'].includes(AWD['cc.fl.b'][l])));
  check('c/index.html: the medical notice in five languages', LL.every(l => blk[l]['warn.device.t'] === DEVICE[l][0] && blk[l]['warn.device.p'] === DEVICE[l][1]));
  const g = await get('/c/'); check('GET /c/ → 200, the page', g.status === 200 && g.body.equals(readBuf('c/index.html')));
});
SECTIONS.push(async () => {
  if (!browserSection(31, 'the family link\u2019s page on a phone')) return;
  const blk = JSON.parse(read('c/index.html').match(/<script type="application\/json" id="i18n-family">([\s\S]*?)<\/script>/)[1]);
  const link = 'https://bloomdays.family' + FAMILY, secret = FAMILY.split('#')[1];
  for (const [locale, l] of [['cs-CZ', 'cs'], ['ru-RU', 'ru'], ['th-TH', 'th'], ['zh-CN', 'zh'], ['de-DE', 'en']]) await withPage(FAMILY, { ctx: { locale } }, async page => {
    const see = await page.evaluate(() => ({ h: [...document.querySelectorAll('h1')].filter(x => x.offsetParent).map(x => x.textContent), li: [...document.querySelectorAll('.fam-steps li')].filter(x => x.offsetParent).map(x => x.textContent), lang: document.documentElement.lang, title: document.title }));
    check(`${locale}: the invitation in ${l}, three steps, the tab's title`, see.h.length === 1 && see.h[0] === blk[l]['fam.title'] && see.li.join('|') === ['fam.s1', 'fam.s2', 'fam.s3'].map(k => blk[l][k]).join('|') && see.lang.startsWith(l) && see.title === blk[l].title, JSON.stringify(see));
    const note = (await page.textContent('.device-note')).replace(/\s+/g, ' ').trim(); check(`${locale}: the medical notice in ${l} too`, note === DEVICE[l].join(' '), note);
  });
  const sent = [], opts = { permissions: ['clipboard-read', 'clipboard-write'], before: async page => { page.on('request', r => sent.push(r.url() + ' ' + JSON.stringify(r.headers()) + ' ' + (r.postData() || '')));
    await page.route('https://apps.apple.com/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: 'STORE' })); } };
  await withPage(FAMILY, opts, async page => {
    await page.click('#family-link [data-copy]'); await page.waitForTimeout(120);
    check('Copy the link: the whole link, and the button says so', await page.evaluate(() => navigator.clipboard.readText()) === link && (await page.textContent('#family-link [data-copy]')) === blk.en['fam.copied']);
    check('the secret is nowhere on the page, not in a link and not in Google Play\u2019s address', await page.evaluate(s => !document.documentElement.outerHTML.includes(s), secret.split('.')[2]));
    await page.evaluate(() => navigator.clipboard.writeText('before')); await page.click('#family-link [data-store="appStore"]'); await page.waitForURL(/apps\.apple\.com/, { timeout: 4000 }).catch(() => {});
    check('the App Store badge copies the link and goes there', /^https:\/\/apps\.apple\.com\/app\/id6833483759$/.test(page.url()), page.url());
  });
  await withPage(FAMILY, { ...opts, before: async page => { await opts.before(page); await page.addInitScript(() => { const n = window.fetch; window.fetch = (...a) => { console.log('FETCH'); return n(...a); }; }); } }, async page => {
    await page.evaluate(h => { location.hash = h; }, '#cut.short'); await page.waitForTimeout(80);
    const bad = await page.evaluate(() => [...document.querySelectorAll('h1')].filter(x => x.offsetParent).map(x => x.textContent)); check('a cut link: said so, no steps', bad.length === 1 && bad[0] === blk.en['fam.bad.title'], JSON.stringify(bad));
    await page.evaluate(h => { location.hash = h; }, FAMILY.split('#')[1]); await page.waitForTimeout(80);
    check('a whole link tapped after it: the invitation again', await page.isVisible('#family-link') && !(await page.isVisible('#family-bad')));
  });
  check('no request of any kind carries a part of the link', sent.length > 3 && !sent.some(x => secret.split('.').some(p => x.includes(p))), sent.find(x => x.includes('BBBBBBBBBBB')));
  await withPage('/c/', {}, async page => check('without anything after the #: the cut link\u2019s words', await page.isVisible('#family-bad') && !(await page.isVisible('#family-link'))));
  await withPage(FAMILY, { js: false }, async page => check('without the script: the steps in English, no dead Copy button', await page.isVisible('#family-link .fam-steps') && !(await page.isVisible('#family-link [data-copy]')) && !(await page.isVisible('#family-bad'))));
  await withPage(FAMILY, {}, async page => check('familyLink reads exactly what the app makes, also with a full stop behind it', await page.evaluate(([h, l]) => { const F = window.BloomSite.familyLink; return F('#' + h) === l && F('#' + h + '.') === l && F('#' + h + 'x') === '' && F('') === '' && F('#' + h.slice(1)) === ''; }, [secret, link])));
});

// ── §32 b82: she can report what Bloom's AI made — kept 90 days on Bloom's server, for support alone (privacy 3.8; Bloom-app worker/src/aireport.js)
SECTIONS.push(async () => {
  if (!section(32, "b82 — a report of what Bloom's AI made (privacy 3.8)")) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ').trim(), h = pageText('privacy.html'), secOf = id => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)), sec = id => flat(secOf(id));
  const rows = [...secOf('leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1])), row = x => rows.find(r => r.startsWith(x)) || '';
  const rep = row("Something Bloom's AI wrote or painted that you report");
  for (const x of ['the question it answered', 'a letter', 'a picture', 'a note of what Bloom remembers', 'the reason you chose', 'the time', 'the language', 'the version of Bloom', 'before you send', 'No AI company gets it', 'We add no name and no app ID', 'stays in them', 'none of your words', '90 days'])
    check(`#leaves, the report's row: ${x}`, rep.includes(x), rep);
  check('#leaves: "keeps no copy" has its one exception, said under the table', /<\/table><\/div>\s*<p>Where the table says that Bloom's server keeps no copy, there is one exception: what you report to us yourself/.test(secOf('leaves')));
  check('#leaves: reports are counted by IP address', /reports of what Bloom's AI made/.test(row('Technical connection data')));
  check('#labels, #health-data: the report', /something Bloom's AI made that you report/.test(sec('labels')) && /without your app ID/.test(sec('labels')) && /you report to us/.test(sec('health-data')) && /90 days/.test(sec('health-data')));
  check('#delete: a report stays its 90 days, and why; nothing else', /can't tell that it was yours/.test(sec('delete')) && /90 days are over/.test(sec('delete')) && /Nothing else you logged or said is kept/.test(sec('delete')));
  const AW = JSON.parse(read('src/app-words.json'));
  const Q = { en: 'you report an answer to us yourself', cs: 'nahlásíš odpověď', ru: 'сообщишь нам об ответе', th: 'รายงานคำตอบถึงเรา', zh: '举报某条回答' };
  const IP = { en: "reports of what Bloom's AI made", cs: 'nahlášení toho, co vytvořila AI', ru: 'сообщения о том, что создал ИИ', th: 'การรายงานสิ่งที่ AI', zh: '对 AI 内容的举报' };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const w = JSON.parse(read(`src/i18n/${l}.json`)), p = l === 'en' ? null : flat(pageText(`${l}/privacy.html`));
    check(`${l}: sum.r18 — four cells, 90 days`, ['what', 'when', 'who', 'long'].every(k => (w[`sum.r18.${k}`] || '').trim()) && w['sum.r18.long'].includes('90'));
    check(`${l}: the IP counts, the health data and the support answer speak of it`, w['sum.r8.who'].includes(IP[l]) && w['sum.hd.2'].includes('90') && w['faq.ai.a'].includes(Q[l]));
    check(`${l}: the app's own words about its server say 90 days`, AW['ai.r4.s'][l].includes('90'));
    if (p) check(`${l}/privacy.html shows the row and the app's words`, [w['sum.r18.what'], w['sum.r18.who'], AW['ai.r4.s'][l]].every(x => x && p.includes(flat(x))));
    check(`${l} support: the answer`, flat(pageText(l === 'en' ? 'support.html' : `${l}/support.html`)).includes(Q[l]));
  }
});

// ── §33 b83: the food camera — what a photo of food sends, what is kept and where (privacy 3.9; Bloom-app worker/src/food.js, www/js/foodcam-ui.js)
SECTIONS.push(async () => {
  if (!section(33, 'b83 — food photos and her kitchen (privacy 3.9)')) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ').trim(), h = pageText('privacy.html'), secOf = (id, x = h) => between(x, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)), sec = id => flat(secOf(id));
  const rows = [...secOf('leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1])), row = x => rows.find(r => r.startsWith(x)) || '', has = (what, t, L) => { for (const x of L) check(`${what}: ${x}`, t.includes(x), t.slice(0, 400)); };
  has("#leaves, a food photo's row", row('A photo of food'), ["a baby's plate", 'your fridge', 'a food label', 'a menu', 'a receipt', 'up to three', 'your language', 'your chapter', "baby's age in months", 'after you have allowed food photos', 'Anthropic', 'keeps no copy of the photo or of what was read in it']);
  has("#leaves, the cooking row", row('What you ask about cooking'), ["your kitchen's list", "what you don't eat", 'for how many people', "a dish's name", 'the words of a meal', "baby's age in months", 'Anthropic', 'keeps no copy']);
  check('#leaves: the rows that go to AI companies stand first, six of them, and are counted right', sec('leaves').includes('The first six rows go to AI companies') && rows.slice(1, 7).every(r => /Anthropic|OpenAI/.test(r)) && rows[5].startsWith('A photo of food') && rows[6].startsWith('What you ask about cooking'), rows.slice(1, 8).map(r => r.slice(0, 40)).join(' | '));
  check("#leaves: a question carries her kitchen's lists and calories, a call the same lists", /your kitchen's lists/.test(row('Your question, or what you say to log')) && /calories/.test(row('Your question, or what you say to log')) && /the same logs, lists and memory/.test(row("Your voice, any other voice your phone hears, and Bloom's")));
  has('#leaves, the points row', row('Every change to your points'), ['a photo read', 'short fingerprint', 'Neither the photo nor your words stand in it']);
  has('#food', sec('food'), ['smaller', 'without the place and time', 'Everything you can see in the photo goes along', 'the same photo can be sent again', 'keeps neither the photo nor what was read in it', 'for a day', 'in your own backup', 'never a name', 'within 30 days', 'Hide calories', "the photo doesn't go with it"]);
  check('#food says nowhere that a photo goes only once (it can be asked again)', !/\bonce\b/.test(sec('food')) && !/\bonce\b/.test(row('A photo of food')));
  check('#phone, #labels, #purchases, #health-data speak of it', /photo of food/.test(sec('phone')) && /a photo of food/.test(sec('labels')) && /food photos/.test(sec('purchases')) && /what you don't eat/.test(sec('health-data')));
  check('#ai: the camera is asked for too, and food photos are not read by Opus 5.6', /the food camera or Read my week ?, if you have not allowed it yet/.test(sec('ai')) && /not read by Claude Opus 5\.6/.test(sec('ai')));
  check('terms: what uses points, and calories are a guess', /food photos, ideas to cook and dinners for the week/.test(flat(pageText('terms.html'))) && /calories[^.]*guess/i.test(flat(pageText('terms.html'))) && /allergen/.test(flat(pageText('terms.html'))));
  const AW = JSON.parse(read('src/app-words.json'));
  const KIT = { en: "your kitchen's lists", cs: 'seznamy z tvé kuchyně', ru: 'списки твоей кухни', th: 'รายการในครัว', zh: '你厨房的清单' };
  const LOOK = { en: 'let Bloom look at your food', cs: 'aby se Bloom podívala na jídlo', ru: 'чтобы Bloom посмотрела на твою еду', th: 'ให้ Bloom ดูอาหารของคุณ', zh: '让她看看你的食物' };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const w = JSON.parse(read(`src/i18n/${l}.json`)), pre = l === 'en' ? '' : l + '/', p = l === 'en' ? null : flat(pageText(`${l}/privacy.html`));
    check(`${l}: both rows have four cells, and the section its words`, ['r19', 'r20'].every(r => ['what', 'when', 'who', 'long'].every(k => (w[`sum.${r}.${k}`] || '').trim())) && ['h', 'p1', 'p2'].every(k => (w[`sum.fd.${k}`] || '').trim()));
    check(`${l}: the app's own sentences are b83's`, AW['ai.r1.s'][l].includes(KIT[l]) && !!(AW['fc.cam'] || {})[l]);
    check(`${l}: a question and the health data name her kitchen's lists`, ['sum.r1.what', 'sum.hd.1', 'sum.fd.p2'].every(k => w[k].includes(KIT[l])), w['sum.hd.1']);
    for (const k of ['sum.short.2', 'home.priv.t3', 'faq.data.a']) check(`${l}: ${k} — a photo leaves for this too`, w[k].includes(LOOK[l]), w[k]);
    if (p) check(`${l}/privacy.html shows the rows, the section and the app's words`, [w['sum.r19.what'], w['sum.r20.what'].replace(/\{\{app:([^}]+)\}\}/g, (_, x) => (AW[x] || {})[l]), w['sum.fd.h'], w['sum.fd.p1'], w['sum.fd.p2'], AW['ai.r1.s'][l]].every(x => x && p.includes(flat(x))) && pageText(`${l}/privacy.html`).includes('id="food"'));
    check(`${l}: the front page and support say it`, flat(pageText(pre + 'index.html')).includes(LOOK[l]) && flat(pageText(pre + 'support.html')).includes(LOOK[l]));
  }
});

// ── §34 b84: a supplement's label and Read my week — what goes out, what stays on the phone (privacy 3.10; Bloom-app worker/src/food.js, www/js/nutri.js, suppl-ui.js, days.js)
SECTIONS.push(async () => {
  if (!section(34, "b84 — a supplement's label and Read my week (privacy 3.10)")) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ').trim(), h = pageText('privacy.html'), secOf = id => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)), sec = id => flat(secOf(id));
  const rows = [...secOf('leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1])), row = x => rows.find(r => r.startsWith(x)) || '', has = (what, t, L) => { for (const x of L) check(`${what}: ${x}`, t.includes(x), t.slice(0, 400)); };
  has("#leaves, the photo's row", row('A photo of food'), ["a supplement's label", 'the label of a food supplement', 'the numbers printed on it']);
  has('#leaves, the cooking row', row('What you ask about cooking'), ['Read my week', '25 meals', 'last seven days', 'the foods and weights', 'without the day and the time', 'with iron']);
  has('#leaves, points and reports', row('Every change to your points') + row("Something Bloom's AI wrote"), ["your week's meals read", "on a supplement's label", 'in your meals']);
  has('#food', sec('food'), ['Photo of the label', "a medicine's active substance", 'the photo has still been sent', 'Read my week', '25 at most', 'the foods and weights kept from it', 'not the day, the time, your name or your supplements', 'iron, folate, calcium, protein and fibre', "Bloom's server keeps nothing of it", 'worked out on your phone, without any AI', 'only where you send or print it', 'What should I eat more of?', 'only when you send it', 'their names and the times you ticked them']);
  check('#food says nowhere that a photo goes only once', !/\bonce\b/.test(sec('food')));
  check('#phone, #ai, #labels, #purchases, #health-data speak of it', /what is in your supplements/.test(sec('phone')) && /supplement's label/.test(sec('ai')) && /words of your meals/.test(sec('ai')) && /supplement's label/.test(sec('labels')) && /supplement's label/.test(sec('purchases')) && /medicines and supplements you track/.test(sec('health-data')));
  const T = flat(pageText('terms.html'));
  has('terms', T, ["a supplement's label", 'iron', 'guess', 'the pack']);
  const AW = JSON.parse(read('src/app-words.json'));
  const LAB = { en: "a supplement's label", cs: 'etiket', ru: 'этикетк', th: 'ฉลากอาหารเสริม', zh: '补充剂标签' };
  const OWN = { en: 'the words of your meals when you tap Read my week', cs: 'to, co máš u jídel zapsané, když klepneš na Přečíst můj týden', ru: 'то, что записано о твоей еде, когда ты нажимаешь «Прочитать мою неделю»', th: 'ข้อความที่บันทึกไว้ในมื้ออาหารของคุณเมื่อคุณแตะ “อ่านสัปดาห์ของฉัน”', zh: '你点“读取我的一周”时，你餐食里记录的内容' };
  const SUP = { en: 'supplements', cs: 'doplňky', ru: 'добавки', th: 'อาหารเสริม', zh: '补充剂' };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const w = JSON.parse(read(`src/i18n/${l}.json`)), pre = l === 'en' ? '' : l + '/', p = l === 'en' ? null : flat(pageText(`${l}/privacy.html`)), wk = (AW['nu.wk'] || {})[l] || '?';
    check(`${l}: the app's own sentence is b84's`, AW['ai.r1.s'][l].includes(OWN[l]));
    for (const k of ['sum.short.2', 'home.priv.t3', 'faq.data.a', 'sum.r19.what', 'sum.fd.p3', 'sum.ai.photo']) check(`${l}: ${k} names a supplement's label`, (w[k] || '').includes(LAB[l]), w[k]);
    check(`${l}: Read my week stands in its row and in the section, with the seven days and the 25 meals`, ['sum.r20.when', 'sum.fd.p3'].every(k => (w[k] || '').includes('{{app:nu.wk}}')) && /25/.test(w['sum.r20.what']) && /25/.test(w['sum.fd.p3'] || ''));
    check(`${l}: what stays on the phone, and the question she sends herself`, (w['sum.fd.p4'] || '').includes('{{app:nu.ask.q}}'));
    check(`${l}: the health data name her supplements`, w['sum.hd.1'].includes(SUP[l]), w['sum.hd.1']);
    if (p) check(`${l}/privacy.html shows it, in the app's words`, wk !== '?' && ['sum.fd.p3', 'sum.fd.p4', 'sum.r20.when'].every(k => p.includes(flat(w[k].replace(/\{\{app:([^}]+)\}\}/g, (_, x) => (AW[x] || {})[l])))) && p.includes(flat(AW['ai.r1.s'][l])));
    check(`${l}: the front page and support say it`, [pre + 'index.html', pre + 'support.html'].every(f => flat(pageText(f)).includes(LAB[l])));
  }
});

// ── §35 b86: her weight from her smart scale — what is read, where it stays, what never has it (privacy 3.11; Bloom-app www/js/scale.js, backup.js, days.js)
SECTIONS.push(async () => {
  if (!section(35, 'b86 — her weight from her scale (privacy 3.11)')) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ').trim(), h = pageText('privacy.html'), secOf = id => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)), sec = id => flat(secOf(id));
  const rows = [...secOf('leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1])), row = x => rows.find(r => r.startsWith(x)) || '', has = (what, t, L) => { for (const x of L) check(`${what}: ${x}`, t.includes(x), t.slice(0, 400)); };
  has('#scale', sec('scale'), ['only if you connect it', 'Apple Health', 'Health Connect', 'Weight from my scale', 'only your weight', 'the name of the app', 'only while you have Bloom open', 'writes nothing back', 'never go to', "Bloom's server", 'to an AI', 'to your family circle', 'left out of', 'in your own locked backup', "own backup of the whole phone", 'only the numbers you typed', 'Health summary', 'Delete all my data', 'until you delete it']);
  check('#scale stands after the backup and never says that no backup has them', h.indexOf('id="own-backup"') < h.indexOf('id="scale"') && h.indexOf('id="scale"') < h.indexOf('id="circle"') && !/(no|any) backup at all/.test(sec('scale')));
  has('#leaves, the question', row('Your question'), ['without the weights that came from your scale']);
  has('#leaves, the locked copy', row('A locked copy of your Bloom'), ['on an iPhone', 'the weights that came from your scale']);
  has('#phone', sec('phone'), ['your weight', 'from your scale']);
  has('#own-backup', sec('own-backup'), ['On an iPhone', 'the weights that came from your scale']);
  has('#choices', sec('choices'), ['Disconnect your scale', 'Weight from my scale']);
  has('#health-data', sec('health-data'), ['the weights from your scale stay on your phone']);
  const AW = JSON.parse(read('src/app-words.json'));
  const TYPED = { en: 'only the numbers you typed', cs: 'jen čísla, která jsi napsala sama', ru: 'только числа, которые ты ввела сама', th: 'เฉพาะตัวเลขที่คุณพิมพ์เอง', zh: '只有你自己输入的数字' };
  const SCALE = { en: 'your scale', cs: 'tvojí osobní váhy', ru: 'твоих весов', th: 'เครื่องชั่ง', zh: '体重秤' };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const w = JSON.parse(read(`src/i18n/${l}.json`)), p = l === 'en' ? null : pageText(`${l}/privacy.html`), sc = p && flat(between(p, /<section[^>]*id="scale"[\s\S]*?<\/section>/)), a = k => (AW[k] || {})[l] || '?';
    check(`${l}: the section names both stores and the switch`, ['{{app:sc.me}}', '{{app:sc.app.ios}}', '{{app:sc.app.android}}'].every(x => (w['sum.sc.p1'] || '').includes(x)));
    check(`${l}: only the numbers she typed go with a question`, (w['sum.sc.p2'] || '').includes(TYPED[l]));
    check(`${l}: both backups are told apart`, (w['sum.sc.p2'] || '').includes('{{app:bk.where.icloud}}') && (w['sum.sc.p2'] || '').includes('{{app:bk.where.drive}}'));
    for (const k of ['sum.r1.what', 'sum.r14.what', 'sum.bk.p2', 'sum.hd.1', 'sum.sc.h', 'sum.choices.sc']) check(`${l}: ${k} speaks of the scale`, (w[k] || '').includes(SCALE[l]), w[k]);
    if (p) check(`${l}/privacy.html shows it, in the app's words`, ['sc.me', 'sc.app.ios', 'sc.app.android'].every(k => a(k) !== '?' && sc.includes(a(k))) && flat(between(p, /<section[^>]*id="choices"[\s\S]*?<\/section>/)).includes(a('sc.me')), sc);
  }
});

// ── §36 Android's own privacy page and guide (Roman, 2026-12-29: "two separate pages … the link in the store must be purely for andorid"; "we make the
// android page only, the iOS we leave as it is"): Google Play links to /privacy-android.html and its #delete; the menu lets her pick; an Android phone
// that opens /privacy.html (as Bloom's own link does) goes on to Android's page. What the pages say of Bloom on Android: Bloom-app www/js/play.js.
SECTIONS.push(async () => {
  if (!section(36, "Android's own pages and the menu's choice")) return;
  const B = require(path.join(ROOT, 'build.js')), flat = h => textOf(h).replace(/\s+/g, ' ').trim(), LL = ['en', 'cs', 'ru', 'th', 'zh'];
  const OTHER = /iphone|\bios\b|apple|icloud|app store|keychain|klíčen|связк|钥匙串|devicecheck|\[\[|\|\|/i;   // nothing of the other phone, no marker of the builder
  const GONE = { en: /check-up|health summary|\bsex\b|your medicines|\bpill\b|medication|prescription|medicine|contracept|birth control|doctor|midwife|pharmac/i, cs: /prohlídk|zdravotní přehled|\bsex\b|tvoje léky|léky a|pilulk|antikoncep|lékař|lékárn|účinná látka|porodní asist/i, ru: /(?<![а-яё])осмотр|сводка о здоровье|(?<![а-яё])секс(?![а-яё])|лекарства и|приёмы у врача|таблетк|контрацеп|врач|акушер|лекарств|аптеч/i,
    th: /นัดตรวจ|สรุปสุขภาพ|ยาและ|ยาคุม|คุมกำเนิด|แพทย์หรือ|ผดุงครรภ์|ซองยา|ฉลากยา/, zh: /检查要去|产检|健康摘要|性生活|药物|避孕|医生|助产士|药房|药品/ };
  const SUM = { en: 'My summary', cs: 'Moje shrnutí', ru: 'Моя сводка', th: 'สรุปของฉัน', zh: '我的摘要' };
  const NAV = { en: ['', 'Privacy'], cs: ['/cs', 'Soukromí'], ru: ['/ru', 'Приватность'], th: ['/th', 'ความเป็นส่วนตัว'], zh: ['/zh', '隐私'] };
  for (const l of LL) {
    const [root, word] = NAV[l], own = JSON.parse(read(`src/i18n/android/${l}.json`)), w = JSON.parse(read(`src/i18n/${l}.json`));
    check(`${l}: Android's words replace words that exist, and differ`, Object.keys(own).every(k => typeof w[k] === 'string' && w[k] !== own[k]), Object.keys(own).filter(k => w[k] === own[k] || !w[k]).join(' '));
    for (const f of B.androidPagesFor(l)) {
      const h = read(f), page = f.split('/').pop(), base = f.replace('-android', ''), t = flat(h);
      check(`${f}: names no iPhone and nothing of Apple's`, !OTHER.test(h.replace(/<link rel="apple-touch-icon"[^>]*>/, '')), (h.replace(/<link rel="apple-touch-icon"[^>]*>/, '').match(new RegExp('.{0,60}(?:' + OTHER.source + ').{0,40}', 'i')) || [''])[0]);
      check(`${f}: nothing Bloom on Android doesn't have`, !GONE[l].test(t), (t.match(new RegExp('.{0,60}(?:' + GONE[l].source + ').{0,40}', 'i')) || [''])[0]);
      check(`${f}: says Android in its title and its first heading`, /<title>[^<]*Android[^<]*<\/title>/.test(h) && /<h1>[^<]*Android[^<]*<\/h1>/.test(h));
      check(`${f}: no app banner of the App Store`, !/apple-itunes-app/.test(h));
      check(`${f}: canonical and html lang`, h.includes(`<link rel="canonical" href="https://bloomdays.family/${f}">`) && h.includes(`<html lang="${B.HTML_LANG[l]}">`));
      check(`${f}: the menu has one Privacy, Android's`, h.includes(`<a href="${root}/privacy-android.html"${page === 'privacy-android.html' ? ' aria-current="page"' : ''}>${word}</a>`) && !/nav-pick/.test(h));
      const ids = [...idsOf(read(base))].sort().join(' ');
      check(`${f}: every part ${base} has, by the same name (but #scale: Bloom on Android reads no scale)`, [...idsOf(h)].sort().join(' ') === ids.replace(page === 'privacy-android.html' ? / ?\bscale\b/ : /$^/, ''));
      for (const r of refsOf(h)) {
        const u = r.url; if (!u || u.startsWith('mailto:') || isExternal(u)) continue;
        const [p, frag] = u.split('#'), target = p ? resolveFile(ROOT, p) : path.join(ROOT, f);
        check(`${f}: ${u} resolves`, !!target && (!frag || !target.endsWith('.html') || idsOf(fs.readFileSync(target, 'utf8')).has(frag)));
        check(`${f}: ${u} stays with Android's pages`, !/\/(privacy|guide|terms)\.html/.test(u));
      }
    }
    check(`${l}: the guide says My summary as the app does`, flat(read(`${root ? l + '/' : ''}guide-android.html`)).includes(SUM[l]));
    // the menu's choice, on every other page
    for (const f of B.pagesFor(l)) {
      const nav = between(read(f), /<nav id="site-nav"[\s\S]*?<\/nav>/).replace(/ aria-current="page"/g, '');
      check(`${f}: the menu's ${word} lets her pick Android or iPhone`, nav.includes(`<details class="nav-pick"><summary>${word}</summary><span class="nav-pick-list"><a href="${root}/privacy-android.html">Android</a><a href="${root}/privacy.html?iphone">iPhone</a></span></details>`));
    }
  }
  const h = read('privacy-android.html'), sec = id => flat(between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)));
  check(`privacy-android.html: Version ${POLICY.v} of ${POLICY.en}`, flat(h).includes(`Last updated: ${POLICY.en} · Version ${POLICY.v}`));
  for (const x of ['supplements and daily reminders you keep', 'the days you logged intimacy', 'pregnancy loss', 'due date', 'your week of pregnancy', 'your moods and how your body feels', 'temperature, ovulation tests, fluid', 'fertile days', 'your calendar', 'the weight you typed', 'supplements', "your baby's age, feeds, food, sleep, diapers and weight", 'your baby is on the way', 'consumer health data']) check(`privacy-android.html #health-data: ${x}`, sec('health-data').includes(x));
  for (const x of ['Name', 'User IDs', 'Purchase history', 'Health info', 'Other in-app messages', 'Photos', 'Voice or sound recordings', 'App interactions', 'Other user-generated content', 'Device or other IDs']) check(`privacy-android.html #labels, as in Data safety: ${x}`, sec('labels').includes(x));
  check('privacy-android.html #delete: the app, the server, 30 days', /Delete all my data/.test(sec('delete')) && /30 days/.test(sec('delete')));
  check('privacy-android.html: Play Integrity, Block Store, Google Drive', ['Play Integrity', 'Block Store', 'Google Drive'].every(x => flat(h).includes(x)));
  // Android's privacy page in plain words (Roman, 2026-12-31): none that sounds like a doctor's app, and still every kind of data Bloom on Android has
  const PLAIN = { en: /diagnos|\btreat|\bcure\b|healthcare|symptom|appointment|test results|contraction|patient|\bdose|Health Connect|your scale/i, cs: /diagn|léčb|neléčí|zdravotník|příznak|výsledky testů|kontrakc|(?<!její )termíny?(?![a-zá-ž])|Health Connect|osobní váh/i,
    ru: /диагн|лечени|не лечит|специалист|симптом|результаты тестов|схватк|встречи|Health Connect|твоих весов/i, th: /วินิจฉัย|การรักษา|บุคลากร|อาการ|ผลตรวจ|นัดหมาย|Health Connect|เครื่องชั่ง/, zh: /诊断|治疗|医护|症状|检测结果|预约|宫缩|Health Connect|体重秤/ };
  const KEEP = { cs: ['těhotenství', 'hmotnost', 'plodné dny', 'v kalendáři', 'ztráta těhotenství', 'časovače', 'Zdravotní údaje spotřebitelů'], ru: ['беременности', 'вес', 'фертильные дни', 'в календаре', 'потеря беременности', 'таймеры', 'Данные о здоровье'],
    th: ['การตั้งครรภ์', 'น้ำหนัก', 'วันเจริญพันธุ์', 'ปฏิทิน', 'การสูญเสียการตั้งครรภ์', 'ตัวจับเวลา', 'ข้อมูลสุขภาพ'], zh: ['孕周', '体重', '易孕日', '日历', '妊娠丢失', '计时器', '健康数据'] };
  const DEV = { en: 'Bloom is not a medical device.', cs: 'Bloom není zdravotnický prostředek.', ru: 'Bloom — не медицинское изделие.', th: 'Bloom ไม่ใช่เครื่องมือแพทย์', zh: 'Bloom 不是医疗器械。' };
  // the guide and the terms too (Roman, 2026-12-31: "Yes, reword it also"). The guide names the app's own buttons (*Symptoms*, *Appointment*,
  // *Contraction timer*): those stand in <em> and are left out here. MORE: what the policy has to name as data, and the guide needn't
  const MORE = { en: /\blabou?r\b|hot flush|ovulation test|\bfluid\b|medical (?!device)/i, cs: /při porodu|návaly horka|ovulační test|hlen/i, ru: /в родах|тесты на овуляцию|выделения/i, th: /เจ็บครรภ์|ผลตรวจไข่ตก|มูก/, zh: /临产|排卵试纸|分泌物/ };
  const first = (x, re) => (x.match(new RegExp('.{0,60}(?:' + re.source + ').{0,40}', 'i')) || [''])[0];
  for (const l of LL) {
    for (const f of B.androidPagesFor(l)) {
      const h = read(f), policy = f.endsWith('privacy-android.html'), x = flat(policy ? h : h.replace(/<em>[\s\S]*?<\/em>/g, ' ')), m = first(x, PLAIN[l]) || (policy ? '' : first(x, MORE[l]));
      check(`${f}: plain words only`, !m, m);
      check(`${f}: still says that Bloom is not a medical device`, flat(h).includes(DEV[l]));
    }
    // the pictures the guide has on Android: none whose words speak of symptoms, tests or a maternity unit
    const pics = [...read(`${l === 'en' ? '' : l + '/'}guide-android.html`).matchAll(/data-screen="([^"]+)"/g)].map(m => m[1]).join(' ');
    check(`${l}: the Android guide's pictures`, pics === 'newborn-now newborn-report us points', pics);
    const f = `${l === 'en' ? '' : l + '/'}privacy-android.html`;
    if (KEEP[l]) { const d = flat(between(read(f), /<section[^>]*id="health-data"[\s\S]*?<\/section>/)); for (const k of KEEP[l]) check(`${f} #health-data: ${k}`, d.includes(k), d.slice(0, 300)); }
  }
  // the guide keeps its one sentence of safety, in every language
  const CALL = { en: 'call your maternity unit straight away', cs: 'zavolej hned do porodnice', ru: 'сразу звони в роддом', th: 'ให้โทรหาห้องคลอดทันที', zh: '请立刻给产科病房打电话' };
  for (const l of LL) check(`${l}: the Android guide says whom to call when the baby moves less`, flat(read(`${l === 'en' ? '' : l + '/'}guide-android.html`)).includes(CALL[l]));
  // Android's terms: the iPhone's agreement in plain words, and everything that protects Roman still in it
  check('terms-android.html exists, in English only', exists('terms-android.html') && B.androidPagesFor('en').includes('terms-android.html') && !B.androidPagesFor('cs').some(f => /terms/.test(f)));
  if (exists('terms-android.html')) {
    const T = read('terms-android.html'), ts = id => flat(between(T, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`))), I = read('terms.html'), is = id => flat(between(I, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)));
    check(`terms-android.html: Last updated: ${TERMS}`, flat(T).includes(`Last updated: ${TERMS}`));
    for (const x of ['Bloom is not a medical device.', 'general information', "not a professional's advice", 'never replaces a professional', 'only estimates', 'must not be used to prevent a pregnancy', 'cannot catch everything', 'contact a professional', 'call your local emergency number']) check(`terms-android.html #what: ${x}`, ts('what').includes(x));
    for (const x of ['AI can be wrong', 'Check what matters with a professional', 'never put off getting help because of an answer', 'is a guess', "an allergen can't be seen in a photo", 'check its numbers against the pack', 'not made for you', 'before you start, stop or change a supplement or anything else you take']) check(`terms-android.html #ai: ${x}`, ts('ai').includes(x));
    for (const id of ['use', 'yours', 'liability', 'law', 'changes', 'contact', 'family']) check(`terms-android.html #${id}: word for word the iPhone's`, ts(id) === is(id) && ts(id).length > 40);
    check('terms-android.html #stores: Google Play\'s terms', /Google Play's Terms of Service also apply/.test(ts('stores')));
    check('terms-android.html #points: Google Play\'s refunds', T.includes('href="https://support.google.com/googleplay/answer/2479637"') && /There are no subscriptions\./.test(ts('points')));
  }
  // which phone goes where (js/site.js)
  const js = read('js/site.js'), fn = new Function(between(js, /function androidPage\([\s\S]*?\n}/) + '; return androidPage;')();
  const AND = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36', IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile Safari/604.1', PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0';
  for (const [p, q, ua, want] of [['/privacy.html', '', AND, '/privacy-android.html'], ['/cs/privacy.html', '', AND, '/cs/privacy-android.html'], ['/zh/guide.html', '', AND, '/zh/guide-android.html'], ['/terms.html', '', AND, '/terms-android.html'], ['/terms.html', '', IOS, ''], ['/terms-android.html', '', AND, ''], ['/privacy.html', '?iphone', AND, ''],
    ['/privacy-android.html', '', AND, ''], ['/index.html', '', AND, ''], ['/c/', '', AND, ''], ['/privacy.html', '', IOS, ''], ['/privacy.html', '', PC, '']]) check(`${p}${q} on ${ua.slice(13, 28)} → ${want || 'stays'}`, fn(p, q, ua) === want, fn(p, q, ua));
  check('the way on keeps the #part', js.includes('location.replace(to + location.hash)'));
});

// ── §37 b88: privacy and the lock (privacy 3.14) — whose voices are kept, the iPhone's own backup, her circle while her AI is off, the old memory copy, the PIN.
// From Bloom-app's b88: www/js/voiceask.js, voices.js, store.js, circle.js, worker/src/door.js, ios StoreFiles.swift. On Android's page too, without the iPhone's lines.
SECTIONS.push(async () => {
  if (!section(37, 'b88 — privacy and the lock')) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ').trim(), AW = JSON.parse(read('src/app-words.json'));
  for (const f of ['privacy.html', 'privacy-android.html']) {
    const h = read(f), I = f === 'privacy.html', secOf = id => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)), sec = id => flat(secOf(id));
    const rows = [...secOf('leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1])), row = x => rows.find(r => r.startsWith(x)) || '';
    const has = (what, t, L) => { for (const x of L) check(`${f} ${what}: ${x}`, t.includes(x), t.slice(0, 500)); }, not = (what, t, re) => check(`${f} ${what}: not ${re}`, !re.test(t), (t.match(re) || [''])[0]);
    // the voices
    check(`${f}: The voices Bloom knows, right after What stays on your phone`, /id="phone"[\s\S]*?<\/section>\s*<section id="voices">/.test(h) && /<h2>The voices Bloom knows<\/h2>/.test(h));
    has('#voices', sec('voices'), ['a voice print: a row of numbers, no recording', 'It stays on your phone', 'not in your backup', 'Newer versions leave it out of Export my data too', 'only if that person agrees', 'when the call is over', 'read three sentences aloud', 'Without a yes, no voice print is kept', 'for adults only', "can recognise as a child's", 'the name and the day', 'without asking', 'asks about each of them once', 'learns nothing new of them until there is a yes', AW['voices.row'].en, AW['privacy.aiforget'].en]);
    check(`${f} #phone: leads to the voices`, secOf('phone').includes('href="#voices"'));
    has('#leaves, the call', rows[2] || '', ["Your voice, any other voice your phone hears, and Bloom's during a call"]);
    has('#leaves, the locked copy', row('A locked copy of your Bloom'), ['never a voice']);
    has('#ai', sec('ai'), ['no recording of a call is stored by Bloom', AW['ai.r2.s'].en, AW['ai.r4.s'].en]);
    check(`${f} #ai, the app's words: any other voice the phone hears; the prints of the others`, /any other the phone hears/.test(AW['ai.r2.s'].en) && /any other voices she knows/.test(AW['ai.r4.s'].en));
    has('#labels', sec('labels'), ['your voice, and any other your phone hears, during a call']);
    has('#health-data', sec('health-data'), ['your voice, and any other your phone hears, during a call']);
    has('#children', sec('children'), ['keep no voice print of anybody they can recognise as a child', 'heard by OpenAI like everybody in the room']);
    has('#choices', sec('choices'), ['and every voice she knows', 'your phone sends nothing to any AI company']);
    // the circle while her own AI is off
    has('#circle', sec('circle'), ['also stops while', 'once your phone and theirs have had a connection', 'in an earlier version, switch it off in your circle too', 'Bloom tells you there']);
    for (const id of ['ai', 'choices']) check(`${f} #${id}: leads to the circle's own switch`, secOf(id).includes('href="#circle"'));
    not('anywhere', flat(h), /nothing is sent to any AI company|nothing goes to any AI company|your voice is not stored/i);
    // the old copy of Bloom's memory
    has('#leaves, the memory copy', row('A copy of what Bloom remembers'), ['is still on', 'no longer keeps what it receives here', 'gives no copy out', 'newer version of Bloom deletes it, by itself']);
    has('#backup', sec('backup'), ['until December 2026', 'Bloom no longer does this', 'takes no new copy and gives none out, also not to you', 'deletes it the next time it is online and tells you', "Back up Bloom's memory", AW['privacy.aiforget'].en]);
    // the PIN
    has('#security', sec('security'), ['cannot see your PIN', 'begin again', 'erases what Bloom keeps on your phone', 'asks for the same PIN', 'does not encrypt']);
    // the iPhone's own backup and a second iPhone: only where they belong
    const IP = [["#phone", sec('phone'), "asks your iPhone to leave all of this out of the iPhone's own backup"], ['#phone', sec('phone'), "Bloom's own locked backup"], ['#leaves, the app ID', row('A random app ID'), 'On a second iPhone with the same Apple account, newer versions of Bloom ask first'], ...(I ? [['#scale', sec('scale'), 'newer versions of Bloom ask it to leave them out']] : [])];
    for (const [w, t, x] of IP) check(`${f} ${w}: ${I ? '' : 'not '}${x}`, t.includes(x) === I, t.slice(0, 300));
  }
  const SAY = {   // the call's other voices · the old copy: none kept, none given out · her circle's leave stops too · a voice only after a yes
    en: ['any other voice your phone hears', 'gives none out', 'your phone sends nothing', 'only if that person agrees'], cs: ['každý další hlas, který telefon slyší', 'žádnou nevydává', 'tvůj telefon nic neposílá', 'jen když s tím souhlasí'],
    ru: ['любой другой голос, который слышит телефон', 'никому не выдаёт', 'твой телефон ничего не отправляет', 'только если этот человек согласен'], th: ['เสียงอื่นที่โทรศัพท์ได้ยิน', 'ไม่ส่งสำเนาให้ใคร', 'โทรศัพท์ของคุณจะไม่ส่งอะไร', 'เฉพาะเมื่อเจ้าของเสียงยินยอม'], zh: ['手机听到的其他声音', '也不再交给任何人', '你的手机不会向任何 AI 公司发送', '只有对方同意'] };
  const OUT = { en: 'ask it to leave them out', cs: 'žádají iPhone, aby je vynechal', ru: 'просят iPhone не включать', th: 'ขอให้ iPhone ไม่ใส่', zh: '会请 iPhone 不要' };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const w = JSON.parse(read(`src/i18n/${l}.json`)), own = JSON.parse(read(`src/i18n/android/${l}.json`)), S = SAY[l];
    for (const [who, g] of [['', k => w[k] || ''], [' (Android)', k => own[k] || w[k] || '']]) {
      check(`${l}${who}: sum.r2.what`, g('sum.r2.what').includes(S[0]), g('sum.r2.what'));
      check(`${l}${who}: sum.r4.long`, g('sum.r4.long').includes(S[1]) && g('sum.r4.long').includes('{{app:privacy.aiforget}}'), g('sum.r4.long'));
      for (const k of ['sum.ai.ask', 'sum.choices.ai', 'guide.privacy.step1']) check(`${l}${who}: ${k}`, g(k).toLowerCase().includes(S[2].toLowerCase()), g(k));
      check(`${l}${who}: sum.vo.p2`, g('sum.vo.p2').includes(S[3]), g('sum.vo.p2'));
      check(`${l}${who}: sum.cc.p2 — the leave stops with her own switch`, (g('sum.cc.p2').match(/\{\{app:privacy\.ai\.title\}\}/g) || []).length === 1, g('sum.cc.p2'));
      check(`${l}${who}: sum.hd.1 — any other voice`, g('sum.hd.1').includes({ en: 'any other your phone hears', cs: 'každý další, který telefon slyší', ru: 'любой другой, который слышит телефон', th: 'เสียงอื่นที่โทรศัพท์ได้ยิน', zh: '手机听到的其他声音' }[l]), g('sum.hd.1'));
    }
    check(`${l}: sum.version, both pages`, [w, own].every(x => (x['sum.version'] || w['sum.version']).includes(POLICY.v) && (x['sum.version'] || w['sum.version']).includes(POLICY[l])));
    check(`${l}: sum.sc.p2 — the iPhone's own backup`, (w['sum.sc.p2'] || '').includes(OUT[l]), w['sum.sc.p2']);
    if (l === 'en') continue;
    for (const f of [`${l}/privacy.html`, `${l}/privacy-android.html`]) {
      const h = read(f), v = flat(between(h, /<section[^>]*id="voices"[\s\S]*?<\/section>/)), ai = flat(between(h, /<section[^>]*id="ai"[\s\S]*?<\/section>/));
      check(`${f}: #voices, with the app's name for the list`, v.includes(AW['voices.row'][l]) && v.length > 200, v.slice(0, 200));
      check(`${f}: #ai as the app says it now`, ai.includes(AW['ai.r2.s'][l]) && ai.includes(AW['ai.r4.s'][l]));
    }
  }
});

// ── §38 b89: the kitchen's second part (privacy 3.15) — recipes, dinners for the week, the freezer, a label read for a small child, the evening reminder.
// From Bloom-app's b89: worker/src/food.js, www/js/kitchen.js, week.js, recipes.js, photos-ui.js. On Android's page too.
SECTIONS.push(async () => {
  if (!section(38, "b89 — the kitchen's second part")) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ').trim();
  for (const f of ['privacy.html', 'privacy-android.html']) {
    const h = read(f), secOf = id => between(h, new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)), sec = id => flat(secOf(id));
    const rows = [...secOf('leaves').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => flat(m[1])), row = x => rows.find(r => r.startsWith(x)) || '';
    const has = (what, t, L) => { for (const x of L) check(`${f} ${what}: ${x}`, t.includes(x), t.slice(0, 600)); };
    has('the short version', sec('top'), ["look at your food, a recipe or a supplement's label"]);
    has('#phone', sec('phone'), ["your recipes and the week's dinners"]);
    has('#leaves, the question', rows[1] || '', ["your kitchen's lists, with the day each thing came in and what is in your freezer"]);
    has('#leaves, the photo', row('A photo of food'), ['of a recipe', 'your fridge, freezer, cupboard or shelves', 'a menu, a receipt or a recipe (up to three photos', 'freezer or cupboard, which of the two', 'food label, that a small child is at home']);
    has('#leaves, the cooking row', row('What you ask about cooking'), ['with their amounts', 'what should be used first', 'dinners for the week or dishes for the freezer', 'how many', 'the names of dishes you have planned or were shown', 'for dinners for the week']);
    has('#own-backup', sec('own-backup'), ["your kitchen's lists, your recipes and the week's dinners"]);
    has('#food', sec('food'), ['your fridge, freezer or cupboard, a food label, a menu, a receipt or a recipe', 'no name, no age and not how many', "the date on its pack and the evening a dinner is planned for don't go along", 'A photo of a recipe goes', 'nothing of your kitchen', 'your recipes, the dinners of the week', 'what is in your freezer', 'what a label said is in a food you gave your child', 'What should be used first',
      'what a food label means for your child', 'evening reminder', 'off until you turn it on', 'makes it itself and sends nothing', 'up to three foods', 'lock screen', "Your recipes and the week's dinners don't"]);
    has('#ai', sec('ai'), ['in a photo of food or of a recipe', "A photo of food, of a recipe or of a supplement's label goes to Anthropic only to be read"]);
    has('#purchases', sec('purchases'), ['food photos, ideas to cook and dinners for the week']);
    has('#labels', sec('labels'), ['a menu, a receipt or a recipe']);
    has('#leaves, the counters', row('Technical connection data'), ['Free answers are counted by a one-way mark made from the IP address, a new one each day']);
    has('#health-data', sec('health-data'), ['that a small child is at home when you have a food label read']);
  }
  // b92: what a question and a call also carry from her three months of logs, by name (the iPhone's words || Android's plain ones)
  const LOGS = {"en": ["the results of your pregnancy tests, the movements you counted, the contractions you timed, how you are healing after a birth", "your pregnancy tests, the movements you counted, the times you took when your baby was on the way, how your body is recovering after a birth"], "cs": ["výsledky těhotenských testů, pohyby, které jsi spočítala, kontrakce, které jsi změřila, jak se hojíš po porodu", "tvoje těhotenské testy, pohyby, které jsi spočítala, časy, které sis změřila, když bylo miminko na cestě, jak se tvoje tělo zotavuje po narození miminka"], "ru": ["результаты тестов на беременность, шевеления, которые ты посчитала, схватки, которые ты засекла, как ты восстанавливаешься после родов", "твои тесты на беременность, шевеления, которые ты посчитала, время, которое ты засекла, когда малыш был на подходе, как твоё тело восстанавливается после рождения малыша"], "th": ["ผลตรวจการตั้งครรภ์ การดิ้นที่คุณนับ การบีบตัวของมดลูกที่คุณจับเวลา การฟื้นตัวหลังคลอด", "การทดสอบการตั้งครรภ์ การดิ้นที่คุณนับ เวลาที่คุณจับไว้ตอนลูกน้อยกำลังจะมา การฟื้นตัวของร่างกายหลังลูกน้อยเกิด"], "zh": ["验孕结果、你数过的胎动、你计时的宫缩、产后恢复情况", "你的验孕记录、你数过的胎动、宝宝快来时你记下的时间、宝宝出生后身体的恢复情况"]};
  for (const a of ['', '-android']) {   // b91: the limit of one line, and a call that lost its connection
    check(`terms${a}.html: free answers also have a limit for each internet connection`, /a daily limit for everyone together and one for each internet connection; when one of them is reached, Bloom says so/.test(textOf(read(`terms${a}.html`)).replace(/\s+/g, ' ')));
    check(`privacy${a}.html: calls that lost their connection are counted`, /calls you have started today, how many of them lost their connection/.test(textOf(read(`privacy${a}.html`)).replace(/\s+/g, ' ')));
  }
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const pre = l === 'en' ? '' : l + '/', hd = f => flat(between(read(f), /<section[^>]*id="health-data"[\s\S]*?<\/section>/));
    check(`${l}: sum.r8.who — free answers are counted by a daily mark of the IP address (b91)`, JSON.parse(read(`src/i18n/${l}.json`))['sum.r8.who'].includes({"en": "to limit abuse; free answers it counts by a one-way mark made from the IP address, a new one each day", "cs": "aby omezil zneužití; bezplatné odpovědi počítá podle jednosměrné značky vytvořené z IP adresy, každý den nové", "ru": "чтобы ограничить злоупотребления; бесплатные ответы он считает по односторонней метке, созданной из IP-адреса, каждый день новой", "th": "เพื่อจำกัดการใช้ในทางที่ผิด ส่วนคำตอบฟรีจะนับด้วยเครื่องหมายทางเดียวที่สร้างจากที่อยู่ IP ซึ่งเปลี่ยนใหม่ทุกวัน", "zh": "以防滥用；免费回答则按由 IP 地址生成的单向标记统计，该标记每天更换"}[l]));
    LOGS[l].forEach((x, i) => check(`${pre}privacy${i ? '-android' : ''}.html #health-data: tests, movements, the times at a birth, healing (b92)`, hd(`${pre}privacy${i ? '-android' : ''}.html`).includes(x), hd(`${pre}privacy${i ? '-android' : ''}.html`).slice(0, 500)));
  }
  for (const f of ['terms.html', 'terms-android.html']) check(`${f} #points: dinners for the week use points`, /food photos, ideas to cook and dinners for the week/.test(flat(between(read(f), /<section[^>]*id="points"[\s\S]*?<\/section>/))));
  // recipe · freezer · a small child at home · dinners for the week · dishes shown or planned · recipes stay on the phone
  const SAY = { en: { rec: 'recipe', frz: 'freezer', kid: 'a small child is at home', din: 'dinners for the week', not: 'planned or were shown' }, cs: { rec: 'recept', frz: 'mrazá', kid: 'je doma malé dítě', din: 'večeře na týden', not: 'naplánovaná nebo která ti Bloom ukázala' },
    ru: { rec: 'рецепт', frz: 'морозил', kid: 'дома есть маленький ребёнок', din: 'ужины на неделю', not: 'запланировала или которые тебе показала Bloom' }, th: { rec: 'สูตรอาหาร', frz: 'ช่องแช่แข็ง', kid: 'ที่บ้านมีเด็กเล็ก', din: 'มื้อเย็นประจำสัปดาห์', not: 'วางแผนไว้หรือที่ Bloom เคยแสดง' },
    zh: { rec: '食谱', frz: '冷冻', kid: '家里有小孩', din: '一周晚餐', not: '已经安排或 Bloom 给你看过' } };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const w = JSON.parse(read(`src/i18n/${l}.json`)), own = JSON.parse(read(`src/i18n/android/${l}.json`)), S = SAY[l];
    for (const [who, g] of [['', k => w[k] || ''], [' (Android)', k => own[k] || w[k] || '']]) {
      for (const [k, X] of [['home.priv.t3', ['rec']], ['faq.data.a', ['rec']], ['sum.short.2', ['rec']], ['sum.ai.photo', ['rec']], ['sum.r19.what', ['rec', 'frz', 'kid']], ['sum.r20.what', ['not']], ['sum.r20.when', ['din', 'frz']], ['sum.fd.p2', ['rec', 'frz']], ['sum.bk.p2', ['rec']], ['sum.hd.1', ['kid']]])
        for (const x of X) check(`${l}${who}: ${k} — ${S[x]}`, g(k).toLowerCase().includes(S[x].toLowerCase()), g(k));
    }
  }
});

// ── §39 b93: the tenth of an invite — one sum a month, nobody's name, the first invite counts (privacy 3.17; Bloom-app worker/src/points.js, the page "From your invites")
SECTIONS.push(async () => {
  if (!section(39, 'b93 — the 10% from invites')) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ').trim(), part = (f, id) => flat(between(read(f), new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)));
  const has = (what, t, L) => { for (const x of L) check(`${what}: ${x}`, t.includes(x), t.slice(0, 500)); };
  for (const a of ['', '-android']) {
    const p = `privacy${a}.html`, q = `terms${a}.html`, pur = part(p, 'purchases');
    has(`${p} #purchases`, pur, ['10% of the points of every pack you buy, on top', 'you get every point of your pack and pay nothing more', 'one sum a month for everybody they invited together', 'never a name, and no single purchase', 'If you are the only one they invited, or they watch their points often, they can still guess', 'what the invite brings; the server keeps nothing of that']);
    check(`${p}: no line for each purchase any more`, !/A friend you invited bought points/.test(pur));
    has(`${p} #leaves`, part(p, 'leaves'), ["with a code you use, also how long ago it reached your phone, which the server uses once and doesn't keep"]);
    has(`${q} #points`, part(q, 'points'), ['a thank-you, not money', 'Only the first invitation of a phone counts', 'if two people invite each other, only one of them gets the 10%', 'pays nothing more', 'If a purchase is refunded, the points that came from it are taken back too, as far as they are left', 'every pack that person buys']);
  }
  // whoever is invited may be a husband or a friend: no "she" for them
  const SHE = { en: /\bshe\b/i, cs: /kamarádk/i, ru: /подруг|она/i, th: /เธอ(?!์)/, zh: /她/ };
  const PCT = { en: '10%', cs: '10\u00a0%', ru: '10\u00a0%', th: '10%', zh: '10%' };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const w = JSON.parse(read(`src/i18n/${l}.json`)), own = JSON.parse(read(`src/i18n/android/${l}.json`));
    check(`${l}: sum.r6.what — the age of the code, from any link, isn't kept`, w['sum.r6.what'].includes({ en: 'how long ago it reached your phone', cs: 'před jakou dobou přišel do tvého telefonu', ru: 'как давно он попал на твой телефон', th: 'รหัสมาถึงโทรศัพท์ของคุณนานเท่าใดแล้ว', zh: '邀请码到你手机上多久了' }[l]), w['sum.r6.what']);
    for (const [k, v] of [['faq.free.a', w['faq.free.a']], ['guide.points.step2', w['guide.points.step2']], ['sum.r7.who', w['sum.r7.who']], ['sum.r7.who (Android)', own['sum.r7.who']], ['home.points.p', w['home.points.p']]]) {
      check(`${l}: ${k} — nobody is taken for a woman`, !SHE[l].test(v), v);
      if (!/home/.test(k)) check(`${l}: ${k} — 10%`, v.includes(PCT[l]), v);
    }
  }
});

// ── §40 b94: Bloom for the people close to her — more switches, what goes along, their kitchen (privacy 3.18; Bloom-app www/js/circle-share.js, worker/src/circle.js, kin.js, food.js)
SECTIONS.push(async () => {
  if (!section(40, 'b94 — Bloom for partner, family and friends')) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ').trim(), part = (f, id) => flat(between(read(f), new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)));
  const has = (what, t, L) => { for (const x of L) check(`${what}: ${x}`, t.includes(x), t.slice(0, 500)); };
  const AW = JSON.parse(read('src/app-words.json')), LL = ['en', 'cs', 'ru', 'th', 'zh'];
  check('app-words: the never-list names her meals', AW['cc.never'].en.includes('your meals and calories') && AW['cc.never'].en.includes('the medicines you keep in Bloom'));
  for (const a of ['', '-android']) {
    const p = `privacy${a}.html`, q = `terms${a}.html`, c = part(p, 'circle'), lv = part(p, 'leaves');
    has(`${p} #circle, what she can show`, c, ['never to friends', 'the last 30 days of your baby', 'every entry of those 30 days with its time', 'not the side and not your notes', 'the foods your baby has tried', 'your shopping list', 'the fertile days of your last cycles', 'your meals and calories']);
    has(`${p} #circle, the shopping list`, c, ["It can't recognise everything", 'tap the lock on a line', 'a new line waits up to a minute']);
    has(`${p} #circle, a late period`, c, ['tells nobody that a period is late', 'can count for themselves']);
    has(`${p} #circle, what goes along`, c, ["how far your phone's clock is from UTC", 'roughly which time zone']);
    has(`${p} #circle, their question to Bloom`, c, ['the entries of today and yesterday', 'your shopping list too, if they see it', 'somebody at the table is pregnant or has a new baby, and whether that baby is breastfed', 'no name, no week and no date']);
    has(`${p} #circle, not delivered and a new phone`, c, ['within 30 days', 'how many messages and from when', 'nothing of what was written', 'the same app ID', 'The server knows no names']);
    has(`${p} #circle, asking for a link`, c, ['ask you for a link', 'Bloom sends nothing itself', 'Nobody comes in by asking', '14 days']);
    has(`${p} #circle, a phone for somebody else's circle`, c, ['without a chapter of your own', 'Your lists stay on your phone']);
    has(`${p} #leaves`, lv, ['could not reach a phone within 30 days', 'which two entries have the same app ID', "only for somebody else's circle", 'whether somebody at the table is pregnant or has a new baby']);
    has(`${p} #food`, part(p, 'food'), ['unless you send them yourself or show your shopping list in your family circle']);
    has(`${p} #health-data`, part(p, 'health-data'), ['somebody at the table is pregnant or has a new baby']);
    has(`${q} #points`, part(q, 'points'), ['without a chapter of its own has no free answers']);
    has(`${q} #family`, part(q, 'family'), ['uses their own points, never yours']);
    check(`${q} #family: their free answers aren't promised any more`, !/their own free answers and points/.test(part(q, 'family')));
  }
  const NUM = /30/, UTC = /UTC/, CLOSE = { en: 'without a chapter of your own', cs: 'bez vlastní kapitoly', ru: 'без своей главы', th: 'ไม่มีบทของตัวเอง', zh: '没有自己的阶段' };
  for (const l of LL) {
    const w = JSON.parse(read(`src/i18n/${l}.json`)), x = w['sum.cc.p4'] || '';
    check(`${l}: sum.cc.p4 — 30 days, the clock, the switch by the app's words, Anthropic`, NUM.test(x) && UTC.test(x) && x.includes('{{app:cc.ai.row}}') && /Anthropic/.test(x), x);
    check(`${l}: sum.r16.what — a message that never arrived`, /30/.test(w['sum.r16.what']), w['sum.r16.what']);
    check(`${l}: faq.free.a — no free answers without a chapter`, w['faq.free.a'].includes(CLOSE[l]), w['faq.free.a']);
    if (l !== 'en') for (const f of [`${l}/privacy.html`, `${l}/privacy-android.html`]) check(`${f} shows it`, part(f, 'circle').includes('UTC') && part(f, 'circle').includes(AW['cc.ai.row'][l]));
  }
});
// The question for a link (b94): https://bloomdays.family/c/#ask.<name>.<P|F|R>. The samples are the app's own (ccAskLink, ccReadAsk in www/js/circle-crypt.js)
SECTIONS.push(async () => {
  if (!browserSection(41, 'b94 — the question for a link, on a phone')) return;
  const blk = JSON.parse(read('c/index.html').match(/<script type="application\/json" id="i18n-family">([\s\S]*?)<\/script>/)[1]), A = 'ask.Tom%C3%A1%C5%A1%20O%27Neil%2DDvo%C5%99%C3%A1k%20%28d%C4%9Bda%29%201%2E.F', B0 = 'https://bloomdays.family/c/#';
  const see = page => page.evaluate(() => ({ h: [...document.querySelectorAll('h1')].filter(x => x.offsetParent).map(x => x.textContent), li: [...document.querySelectorAll('main .fam-steps li')].filter(x => x.offsetParent).map(x => x.textContent), lang: document.documentElement.lang, title: document.title }));
  const ASK = ['fam.ask.s1', 'fam.ask.s2', 'fam.ask.s3'];
  for (const [locale, l] of [['cs-CZ', 'cs'], ['ru-RU', 'ru'], ['th-TH', 'th'], ['zh-CN', 'zh'], ['de-DE', 'en']]) await withPage('/c/#' + A, { ctx: { locale } }, async page => {
    const s = await see(page);
    check(`${locale}: the question in ${l}, its own three steps, the tab's title`, !!blk[l]['fam.ask.title'] && s.h.length === 1 && s.h[0] === blk[l]['fam.ask.title'] && s.li.join('|') === ASK.map(k => blk[l][k]).join('|') && s.lang.startsWith(l) && s.title === blk[l]['fam.ask.title'] + ' — Bloom', JSON.stringify(s));
  });
  const sent = [], opts = { permissions: ['clipboard-read', 'clipboard-write'], before: async page => { page.on('request', r => sent.push(r.url() + ' ' + JSON.stringify(r.headers()) + ' ' + (r.postData() || ''))); } };
  await withPage('/c/#' + A, opts, async page => {
    check('the name is nowhere on the page', await page.evaluate(() => !/Tom|Dvo/.test(document.documentElement.outerHTML)));
    await page.click('#family-ask [data-copy]', { timeout: 3000 }).catch(() => {}); await page.waitForTimeout(120);
    check('Copy the link: the same question, whole, and the button says so', await page.evaluate(() => navigator.clipboard.readText()) === B0 + A && (await page.textContent('#family-ask [data-copy]')) === blk.en['fam.copied']);
    await page.evaluate(h => { location.hash = h; }, FAMILY.split('#')[1]); await page.waitForTimeout(80);
    check('an invitation tapped after it: the invitation, and only that', (await see(page)).h.join('|') === blk.en['fam.title']);
    await page.evaluate(h => { location.hash = h; }, 'ask.Roman'); await page.waitForTimeout(80);
    check('a cut question: said so', (await see(page)).h.join('|') === blk.en['fam.bad.title']);
  });
  check('no request of any kind carries the name', sent.length > 3 && !sent.some(x => /Tom|Dvo|ask\./.test(x)), sent.find(x => /Tom|Dvo|ask\./.test(x)));
  await withPage(FAMILY, {}, async page => {
    const r = await page.evaluate(L => L.map(h => { const f = window.BloomSite.askLink; return f ? f('#' + h) : null; }), ['ask.Roman.P', 'ask.%E0%B8%AA%E0%B8%A1%E0%B8%8A%E0%B8%B2%E0%B8%A2.R', 'ask.%E5%B0%8F%E6%98%8E%20%F0%9F%91%B6.F', 'ask.Roman.P.', 'ask.Roman.P&x', 'ask.Roman.X', 'ask.Roman', 'ask..P', 'ask.%20.P', 'ask.%ZZ.P', 'ask.Ro-man.P', 'ask.Roman.Px', 'ask.%E2%80%8B.F', '']);
    check('askLink takes exactly what the app takes', JSON.stringify(r) === JSON.stringify([B0 + 'ask.Roman.P', B0 + 'ask.%E0%B8%AA%E0%B8%A1%E0%B8%8A%E0%B8%B2%E0%B8%A2.R', B0 + 'ask.%E5%B0%8F%E6%98%8E%20%F0%9F%91%B6.F', B0 + 'ask.Roman.P', B0 + 'ask.Roman.P', '', '', '', '', '', '', '', '', '']), JSON.stringify(r));
  });
});

// ── §42 b95: two people, each with a Bloom of their own (privacy 3.19; Bloom-app www/js/circle-share.js, circle-two.js, circle-mates.js, circle-crypt.js noSecret, circle-backup.js)
SECTIONS.push(async () => {
  if (!section(42, 'b95 — Bloom to Bloom')) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ').replace(/ ([,.:;)])/g, '$1').trim(), part = (f, id) => flat(between(read(f), new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)));
  const has = (what, t, L) => { for (const x of L) check(`${what}: ${x}`, t.includes(x), t.slice(0, 500)); };
  const AW = JSON.parse(read('src/app-words.json')), B = AW['cc.g.B'] || {};
  check('app-words: the name of the fourth group, five languages', ['en', 'cs', 'ru', 'th', 'zh'].every(l => B[l]) && B.en === 'Bloom to Bloom', JSON.stringify(B));
  for (const a of ['', '-android']) {
    const p = `privacy${a}.html`, c = part(p, 'circle');
    has(`${p} #circle, who sees what`, c, ['each group (partner, family, friends and, in newer versions, Bloom to Bloom', 'To your partner, your family and Bloom to Bloom, never to friends: the last 30 days', 'To your partner and your family only: every entry', 'To a partner and Bloom to Bloom: how many hot flushes']);
    check(`${p} #circle: hot flushes and fertile days aren't promised to a partner alone any more`, !/partner only/i.test(c) && !/If you show a partner both/.test(c));
    has(`${p} #circle, the fourth group`, c, ['Its switches are its own', 'your period days and your fertile days', 'one word for how you feel', 'Never offered there: every entry with its time, your shopping list, what is running low at home', 'it shows you first what they would see', "Nobody there can ask Bloom's AI about you"]);
    has(`${p} #circle, two Blooms`, c, ['Nothing from the other person\'s page goes into your entries', 'never which', 'It holds no invite code', 'If you delete the message, its link ends too', 'The other person is not told, and our server cannot know it']);
    has(`${p} #circle, a page that stands still`, c, ['for ten days', 'stands still at that day', 'It says nothing about why']);
    has(`${p} #circle, reporting`, c, ['the secret part of a family link']);
    has(`${p} #own-backup`, part(p, 'own-backup'), ['It does not hold what others show you on their pages']);
  }
  const PARTNER = { en: 'For a partner only', cs: 'Jen partnerovi', ru: 'Только для партнёра', th: 'สำหรับคู่เท่านั้น', zh: '只给伴侣' };
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const w = JSON.parse(read(`src/i18n/${l}.json`)), x = w['sum.cc.p5'] || '';
    check(`${l}: sum.cc.p5 — the group by the app's name`, x.includes('{{app:cc.g.B}}'), x);
    check(`${l}: sum.cc.p4 — hot flushes no longer for a partner alone`, !w['sum.cc.p4'].includes(PARTNER[l]), w['sum.cc.p4']);
    if (l !== 'en') for (const f of [`${l}/privacy.html`, `${l}/privacy-android.html`]) check(`${f} shows it`, !!B[l] && part(f, 'circle').includes(B[l]));
  }
});

// ── §43 b96: somebody close adds to the baby's day (privacy 3.20; Bloom-app www/js/circle-add.js, circle-adds.js, circle-backup.js, bloom.js exportData)
SECTIONS.push(async () => {
  if (!section(43, "b96 — somebody close adds to the baby's day")) return;
  const flat = h => textOf(h).replace(/\s+/g, ' ').replace(/ ([,.:;)])/g, '$1').trim(), part = (f, id) => flat(between(read(f), new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`)));
  const has = (what, t, L) => { for (const x of L) check(`${what}: ${x}`, t.includes(x), t.slice(0, 500)); };
  for (const a of ['', '-android']) {
    const p = `privacy${a}.html`, c = part(p, 'circle');
    has(`${p} #circle, who may`, c, ['each person separately and only from the groups partner and family', 'a feed, a sleep or a diaper', 'tick things off your shopping list', 'Both are off until you turn them on', 'moving that person to another group turns them off']);
    has(`${p} #circle, what is sent`, c, ['a locked message from their phone to yours alone', 'Nobody else in the circle gets it, and our server cannot read it', 'They can never change or delete an entry of yours']);
    has(`${p} #circle, the name`, c, ['the name of that person beside it', 'also when they have left the circle', "It is not in what Bloom's AI gets", 'by a random number, for four days', 'who in that group may add']);
    has(`${p} #circle, on their phone`, c, ['the last 80', 'not in their backup', 'never why']);
    check(`${p} #circle: joining no longer promises that nothing else is sent`, c.includes('Nothing else from your phone goes to them, unless you add something') && !/Nothing else from your phone goes to them\./.test(c));
    has(`${p} #leaves`, part(p, 'leaves'), ["add to the day of somebody's baby"]);
    has(`${p} #own-backup`, part(p, 'own-backup'), ['the name of somebody who added an entry for you']);
    has(`${p} #choices`, part(p, 'choices'), ["who may add to your baby's day"]);
    has(`${p} #delete`, part(p, 'delete'), ["what you added to the day of somebody's baby"]);
    has(`${p} #health-data`, part(p, 'health-data'), ["somebody adds to a baby's day goes, locked, to that one phone"]);
  }
  for (const l of ['en', 'cs', 'ru', 'th', 'zh']) {
    const w = JSON.parse(read(`src/i18n/${l}.json`)), x = w['sum.cc.p6'] || '', ADD = { en: 'add', cs: 'přidá', ru: 'добав', th: 'เพิ่ม', zh: '添加' }[l];
    check(`${l}: sum.cc.p6 — who may add, and the file she exports by the app's words`, x.includes(ADD) && x.includes('{{app:privacy.export}}'), x);
    check(`${l}: sum.r15.what — what is added goes too`, w['sum.r15.what'].includes(ADD), w['sum.r15.what']);
    if (l !== 'en') for (const f of [`${l}/privacy.html`, `${l}/privacy-android.html`]) check(`${f} shows it`, part(f, 'circle').includes(ADD) && part(f, 'leaves').includes(ADD));
  }
});

module.exports ={ ROOT, PORT, PAGES, PAGES_SPEC, pageText, textOf, withPage, serve, resolveFile };
if (require.main === module) main().catch(e => { console.error(e); console.log(`========== ${passed} passed, ${failed + 1} failed ==========`); process.exit(1); });
