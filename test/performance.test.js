import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat, readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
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

test('Persian pages link to the matching local language pages when drafts exist', async () => {
  const html=await (await fetch(`${origin}/about-us/`)).text();
  for(const locale of ['en','ar','de']) {
    assert.ok(html.includes(`href="/${locale}/about-us/index.html"`));
    assert.ok(!html.includes(`https://${locale}.filfilworld.com/`));
    assert.ok(html.includes(`hreflang="${locale}" href="https://filfilworld.com/${locale}/about-us/"`));
  }
});

test('localized pages and search results resolve within each language', async () => {
  const terms={en:'Products',ar:'المنتجات',de:'Produkte'};
  for(const [locale,term] of Object.entries(terms)) {
    const page=await fetch(`${origin}/${locale}/`);
    assert.equal(page.status,200);
    const html=await page.text();
    assert.match(html,new RegExp(`<html lang="${locale}"`));
    for(const target of ['en','ar','de']) assert.ok(html.includes(`href="/${target}/index.html"`));
    const results=await (await fetch(`${origin}/${locale}/search/?q=${encodeURIComponent(term)}`)).text();
    assert.match(results,new RegExp(`href="/${locale}/`));
    assert.doesNotMatch(results,/href="\/products\/index\.html"/);
  }
});

test('localized contact forms show a translated confirmation', async () => {
  const script=await readFile('server-client.js','utf8');
  const confirmations={en:'Your message was received.',ar:'تم استلام رسالتك.',de:'Ihre Nachricht wurde empfangen.'};
  const required={en:'Please complete the required fields.',ar:'يرجى إكمال الحقول المطلوبة.',de:'Bitte füllen Sie die Pflichtfelder aus.'};
  for(const [locale,expected] of Object.entries(confirmations)) {
    let submit,status;
    const form={action:`${origin}/Contact/SendComment`,addEventListener(type,fn){if(type==='submit') submit=fn;},append(node){if(node.tagName==='P') status=node;},reset(){}};
    const context={window:{addEventListener(type,callback){if(type==='DOMContentLoaded')callback();}},
      document:{querySelectorAll(selector){return selector==='form[action]'?[form]:[];},querySelector(){return null;},createElement(tag){return {tagName:tag.toUpperCase(),style:{},setAttribute(){}};}},
      location:{pathname:`/${locale}/contact-us/`}, URL,
      FormData:class{set(){}},
      fetch:async()=>({ok:true,json:async()=>({message:'پیام شما ثبت شد.'})})};
    runInNewContext(script,context);
    await submit({preventDefault(){},stopImmediatePropagation(){}});
    assert.equal(status.textContent,expected);
    context.fetch=async()=>({ok:false,json:async()=>({error:'Please complete the required fields'})});
    await submit({preventDefault(){},stopImmediatePropagation(){}});
    assert.equal(status.textContent,required[locale]);
  }
});

test('search form navigation stays in the current language', async () => {
  const script=await readFile('server-client.js','utf8');
  for(const locale of ['fa','en','ar','de']) {
    let submit;
    const form={action:`${origin}/Search/Index`, addEventListener(type,fn){ if(type==='submit') submit=fn; }};
    const location={pathname:locale==='fa'?'/':`/${locale}/`,href:''};
    const document={
      querySelectorAll(selector){return selector==='form[action]'?[form]:[];},
      querySelector(){return null;}
    };
    runInNewContext(script,{
      window:{addEventListener(type,callback){if(type==='DOMContentLoaded')callback();}},
      document,location,URL,FormData:class{get(){return 'avocado sauce';}}
    });
    submit({preventDefault(){},stopImmediatePropagation(){}});
    assert.equal(location.href,`${locale==='fa'?'':`/${locale}`}/search/?q=avocado%20sauce`);
  }
});

test('directory URLs redirect to their slash-terminated page', async () => {
  const response = await fetch(`${origin}/about-us`, { redirect:'manual' });
  assert.equal(response.status, 301);
  assert.equal(response.headers.get('location'), '/about-us/');
});

test('localized search pages keep their language and route', async () => {
  const labels = { en:'Search', ar:'بحث', de:'Suche' };
  for (const [locale,label] of Object.entries(labels)) {
    const response = await fetch(`${origin}/${locale}/search/?q=avocado`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, new RegExp(`<html lang="${locale}"`));
    assert.ok(html.includes(`<h1>${label}</h1>`));
    assert.ok(html.includes(`action="/${locale}/search/"`));
  }
  const response = await fetch(`${origin}/Search/Index`, {
    method:'POST', redirect:'manual', headers:{ 'content-type':'application/x-www-form-urlencoded', referer:`${origin}/en/` },
    body:'search=avocado'
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/en/search/?q=avocado');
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

test('serves robots.txt, sitemap.xml and redirects index.html to clean directory URLs', async () => {
  const robots = await fetch(`${origin}/robots.txt`);
  assert.equal(robots.status, 200);
  assert.equal(await robots.text(), 'User-agent: *\nAllow: /\n\nSitemap: https://filfilworld.com/sitemap.xml\n');

  const sitemap = await fetch(`${origin}/sitemap.xml`);
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get('content-type') || '', /application\/xml/);
  const xml = await sitemap.text();
  assert.match(xml, /<loc>https:\/\/filfilworld\.com\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/filfilworld\.com\/en\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/filfilworld\.com\/ar\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/filfilworld\.com\/de\/<\/loc>/);
  assert.doesNotMatch(xml, /index\.html|--9cf12da165/);

  for (const [from, to] of [
    ['/index.html', '/'],
    ['/index.html?q=1&b=2', '/?q=1&b=2'],
    ['/en/index.html?x=1', '/en/?x=1'],
    ['/about-us/index.html', '/about-us/'],
  ]) {
    const res = await fetch(`${origin}${from}`, { redirect: 'manual' });
    assert.equal(res.status, 301);
    assert.equal(res.headers.get('location'), to);
  }
});
