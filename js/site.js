// bloomdays.family — the small shared script: the phone menu, the store badges, the not-found, the invite and the family link in her language.
'use strict';
document.documentElement.classList.add('js');

// Bloom on Android opens /privacy.html#ai, and older links go to /privacy.html and /guide.html: an Android phone goes on to Android's page,
// with the same #part. Picked in the menu as iPhone (?iphone), the page stays.
function androidPage(pathname, search, ua) {
  const m = /Android/i.test(ua || '') && !/[?&]iphone\b/.test(search || '') && String(pathname || '').match(/^((?:\/(?:cs|ru|th|zh))?\/(?:privacy|guide|terms))\.html$/);
  return m ? m[1] + '-android.html' : '';
}
{ const to = androidPage(location.pathname, location.search, navigator.userAgent); if (to) location.replace(to + location.hash); }

// The two listing URLs (the pages carry them too, from build.js). The App Store one answers once Apple approves Bloom.
const STORE = { appStore: 'https://apps.apple.com/app/id6833483759', googlePlay: 'https://play.google.com/store/apps/details?id=family.bloomdays' };
const PLAY_ID = 'family.bloomdays';

function inviteCode(pathname) {
  const m = String(pathname || '').match(/^\/r\/([A-Za-z0-9]{4,12})\/?$/);
  return m ? m[1].toUpperCase() : '';
}

// The not-found and invite page (404.html) carries its words in five languages; the phone's languages choose one (English otherwise).
const HTML_LANG = { en: 'en', cs: 'cs', ru: 'ru', th: 'th', zh: 'zh-Hans' };
function pickLang(languages, have) {
  have = have || Object.keys(HTML_LANG);
  for (const tag of languages || []) { const p = String(tag).toLowerCase().split('-')[0]; if (have.includes(p)) return p; }
  return 'en';
}
let W404 = null;
function applyLang(lang, W) {
  document.documentElement.lang = HTML_LANG[lang] || lang;
  document.querySelectorAll('[data-t]').forEach(el => { if (W[el.dataset.t]) el.textContent = W[el.dataset.t]; });
  const home = document.querySelector('#notfound a.btn');
  if (home) home.setAttribute('href', lang === 'en' ? '/index.html' : `/${lang}/index.html`);
  if (W.title) document.title = W.title;
}
function landingWords(id) {
  const el = document.getElementById(id);
  if (!el) return null;
  let all; try { all = JSON.parse(el.textContent); } catch { return null; }
  const langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language];
  const lang = pickLang(langs, Object.keys(all));
  const W = all[lang] || all.en;
  applyLang(lang, W);
  return W;
}
function init404() { W404 = landingWords('i18n-404'); }

function setBadge(el, href) {
  if (href) {
    if (el.tagName !== 'A') {
      const a = document.createElement('a');
      for (const at of el.attributes) if (at.name !== 'aria-disabled') a.setAttribute(at.name, at.value);
      a.innerHTML = el.innerHTML;
      el.replaceWith(a);
      el = a;
    }
    el.setAttribute('href', href);
    el.removeAttribute('aria-disabled');
  }
  return el;
}

function initBadges(root) {
  (root || document).querySelectorAll('[data-store]').forEach(el => setBadge(el, STORE[el.dataset.store] || ''));
}

function initMenu() {
  const btn = document.querySelector('.nav-toggle'), nav = document.getElementById('site-nav');
  if (!btn || !nav) return;
  const close = () => { nav.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', () => {
    const open = !nav.classList.contains('open');
    nav.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
  });
  nav.addEventListener('click', e => { if (e.target.closest('a')) close(); });
  const pick = nav.querySelector('.nav-pick');
  if (pick) document.addEventListener('click', e => { if (pick.open && !pick.contains(e.target)) pick.open = false; });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && pick && pick.open) { pick.open = false; pick.querySelector('summary').focus(); return; } if (e.key === 'Escape' && nav.classList.contains('open')) { close(); btn.focus(); } });
}

const INVITE_BASE = 'https://bloomdays.family/r/';
// Copies text inside her tap: the Clipboard API, or the older way where a browser has none. Settles either way.
function copyText(text) {
  try { if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text); } catch { /* the older way */ }
  return new Promise((ok, no) => {
    const t = document.createElement('textarea');
    t.value = text;
    t.setAttribute('readonly', '');
    t.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
    document.body.appendChild(t);
    t.select();
    t.setSelectionRange(0, text.length);
    let done = false;
    try { done = document.execCommand('copy'); } catch { done = false; }
    t.remove();
    if (done) ok(); else no(new Error('copy'));
  });
}

// The App Store's badge: her tap copies `text()` first, then the App Store opens.
function copyOnStore(box, text) {
  const store = box.querySelector('[data-store="appStore"]');
  if (store) store.addEventListener('click', e => {
    const href = store.getAttribute('href'), t = text();
    if (!t) return;
    const copied = copyText(t);
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !href) return;   // a new tab: the link opens as usual
    e.preventDefault();
    let gone = false;
    const go = () => { if (!gone) { gone = true; location.href = href; } };
    copied.then(go, go);
    setTimeout(go, 800);   // a copy that never answers does not keep her here
  });
}

function initInvite() {
  const box = document.getElementById('invite'), nf = document.getElementById('notfound');
  if (!box || !nf || !W404) return;
  const code = inviteCode(location.pathname);
  if (!code) return;
  box.querySelectorAll('[data-code]').forEach(el => { el.textContent = code; });
  const play = box.querySelector('[data-store="googlePlay"]');
  if (play) setBadge(play, `https://play.google.com/store/apps/details?id=${PLAY_ID}&referrer=${encodeURIComponent('code=' + code)}`);
  // App Store: her tap copies the invite link (a page may copy only on a tap), then goes to the App Store.
  // A new iPhone's Bloom reads https://bloomdays.family/r/CODE from the clipboard once, at the end of onboarding (b64).
  copyOnStore(box, () => INVITE_BASE + code);
  const copy = box.querySelector('[data-copy]');
  if (copy) copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(code); copy.textContent = W404['inv.copied']; }
    catch { copy.textContent = W404['inv.copyFail']; }
  });
  nf.hidden = true;
  box.hidden = false;
  document.title = W404['inv.docTitle'];
}

// The family link (c/index.html): https://bloomdays.family/c/#<circle>.<link>.<secret>, made by the app (www/js/circle-crypt.js). What stands
// after the # opens the circle: a browser never sends it, and neither does this page. It is only read here, to see that the link is whole,
// and copied on a tap. Google Play's address never carries it (that would send it to Google).
const FAMILY_BASE = 'https://bloomdays.family/c/#';
function familyLink(hash) {
  const m = String(hash || '').match(/^#([A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{11}\.[A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])/);
  return m ? FAMILY_BASE + m[1] : '';
}
// The question for a link (b94): https://bloomdays.family/c/#ask.<name>.<P|F|R>, made by the app too (ccAskLink). It is taken exactly as the app
// takes it (ccReadAsk). The name is not shown: whoever makes a link could write anything there, and it would stand on Bloom's own page.
function askLink(hash) {
  const m = String(hash || '').match(/^#(ask\.([A-Za-z0-9%]{1,700})\.[PFR])(?![A-Za-z0-9_%-])/);
  if (!m) return '';
  let n = ''; try { n = decodeURIComponent(m[2]); } catch { return ''; }
  return n.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\s]/g, '') ? FAMILY_BASE + m[1] : '';
}
function initFamily() {
  const box = document.getElementById('family-link'), ask = document.getElementById('family-ask'), bad = document.getElementById('family-bad');
  if (!box || !ask || !bad) return;
  const W = landingWords('i18n-family');
  if (!W) return;
  const copies = [[box, familyLink], [ask, askLink]].map(([el, read]) => {
    const b = el.querySelector('[data-copy]');
    b.addEventListener('click', () => copyText(read(location.hash)).then(() => { b.textContent = W['fam.copied']; }, () => { b.textContent = W['fam.copyFail']; }));
    return b;
  });
  const show = () => {
    const ok = !!familyLink(location.hash), q = !ok && !!askLink(location.hash);
    box.hidden = !ok; ask.hidden = !q; bad.hidden = ok || q;
    for (const b of copies) { b.hidden = false; b.textContent = W['fam.copy']; }
    document.title = ok ? W.title : W[q ? 'fam.ask.title' : 'fam.bad.title'] + ' — Bloom';
  };
  copyOnStore(box, () => familyLink(location.hash));
  addEventListener('hashchange', show);   // another link tapped while this page is open
  show();
}

// The language switch keeps the part of the page she is on (#ask, #faq …) when it goes to the same page in another language.
function initSwitch() {
  const here = location.pathname.split('/').pop() || 'index.html';
  document.querySelectorAll('.lang-switch a').forEach(a => a.addEventListener('click', () => {
    const there = a.getAttribute('href').split('#')[0].split('/').pop();
    if (location.hash && there === here) a.setAttribute('href', a.getAttribute('href').split('#')[0] + location.hash);
  }));
}

window.BloomSite = { pickLang, inviteCode, familyLink, askLink };
initBadges();
initMenu();
initSwitch();
init404();
initInvite();
initFamily();
