import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';

let server, origin, dataDir;
const site = path.resolve('filfil-site');

before(async () => {
  dataDir = await mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'filfil-perf-'));
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT: String(port), FILFIL_DATA_DIR: dataDir },
    stdio: 'ignore'
  });
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error(`server exited: ${server.exitCode}`);
    try { if ((await fetch(`${origin}/health`)).ok) return; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('server did not start');
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise(resolve => server.once('exit', resolve));
  }
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

test('hero slides have no captured desktop coordinates before Swiper starts', async () => {
  const html = await (await fetch(origin)).text();
  const hero = html.split('<div class="slider-section">')[1]?.split('<div class="products-section"')[0] || '';
  const styles = [...hero.matchAll(/<div class="swiper-slide[^"]*"\s*style="([^"]*)"/g)];
  assert.equal(styles.length, 0, 'server HTML must not pin slide widths, offsets or opacity from the captured viewport');
});

test('homepage prioritizes the first slide and defers offscreen images', async () => {
  const html = await (await fetch(origin)).text();
  const images = [...html.matchAll(/<img\b[^>]*>/gi)].map(match => match[0]);
  assert.match(images[1], /fetchpriority="high"/);
  assert.doesNotMatch(images[1], /loading="lazy"/);
  assert.ok(images.slice(2).every(img => /loading="lazy"/.test(img)), 'offscreen images must load lazily');
  assert.ok(images.slice(2).every(img => /\bwidth="\d+"/.test(img) && /\bheight="\d+"/.test(img)), 'offscreen images need intrinsic dimensions');
});

test('homepage card images use smaller, existing WebP files', async () => {
  const html = await (await fetch(origin)).text();
  const cards = [...html.matchAll(/<(?:div|ul) class="(?:popular-section-list|news-section__list)[^>]*>[\s\S]*?(?=<\/main>)/g)][0]?.[0] || html;
  const urls = [...cards.matchAll(/<img\b[^>]*?src="([^"]+)"/g)].map(match => match[1]);
  const optimized = urls.filter(url => url.startsWith('/content/uploads/images/home/') && url.endsWith('.webp'));
  assert.ok(optimized.length >= 13, `expected 13 optimized recipe/article images, got ${optimized.length}`);
  for (const url of optimized) {
    const local = path.join(site, decodeURIComponent(url));
    assert.ok((await stat(local)).size < 150_000, `${url} is too large`);
    assert.equal((await fetch(origin + encodeURI(url))).status, 200);
  }
});

test('product carousel uses small WebP images', async () => {
  const html = await (await fetch(origin)).text();
  const carousel = html.split('<div class="products-section"')[1]?.split('<div class="about-section"')[0] || '';
  const urls = [...carousel.matchAll(/<img\b[^>]*?src="([^"]+)"/g)].map(match => match[1]);
  assert.equal(urls.length, 15);
  assert.ok(urls.every(url => /^\/content\/uploads\/images\/home\/product-\d+\.webp$/.test(url)));
  for (const url of urls) assert.ok((await stat(path.join(site, decodeURIComponent(url)))).size < 100_000);
});

test('assets have reusable cache headers while HTML stays revalidated', async () => {
  const image = await fetch(origin + '/Content/images/logo.png');
  assert.match(image.headers.get('cache-control') || '', /max-age=[1-9]\d*/);
  const page = await fetch(origin);
  assert.match(page.headers.get('cache-control') || '', /no-cache/);
});

test('font faces render without hiding text', async () => {
  const css = await (await fetch(origin + '/Content/css/main.css')).text();
  const faces = [...css.matchAll(/@font-face\s*\{[^}]*\}/g)].map(match => match[0]);
  assert.ok(faces.length > 0);
  assert.ok(faces.every(face => /font-display:\s*swap/.test(face)), 'each font needs a swap fallback');
});

test('pages expose absolute canonical URLs and allow mobile zoom', async () => {
  for (const route of ['/', '/about-us/', '/mag/detail/Reduce stress with avocado/']) {
    const html = await (await fetch(origin + route)).text();
    const canonical = html.match(/<link rel="canonical"\s+href="([^"]+)"/i)?.[1];
    assert.equal(canonical, `https://filfilworld.com${route.replaceAll(' ', '%20')}`);
    const viewport = html.match(/<meta name="viewport"\s+content="([^"]+)"/i)?.[1];
    assert.ok(viewport && !/maximum-scale|user-scalable=no/i.test(viewport));
  }
});
