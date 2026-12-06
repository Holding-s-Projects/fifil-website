import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';

let server, browser, origin, dataDir;

before(async () => {
  dataDir = await mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'filfil-layout-'));
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT: String(port), FILFIL_DATA_DIR: dataDir }, stdio: 'ignore'
  });
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error(`server exited: ${server.exitCode}`);
    try { if ((await fetch(`${origin}/health`)).ok) break; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  if (browser) await browser.close();
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise(resolve => server.once('exit', resolve));
  }
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

async function measure(locale, route, width) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width, height: 900 });
    await page.setRequestInterception(true);
    page.on('request', request => request.url().startsWith(origin) ? request.continue() : request.abort());
    await page.goto(`${origin}/${locale}/${route}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('header .header-box__r_langlist');
    return await page.evaluate(() => {
      const box = selector => {
        const element = document.querySelector(selector);
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height, visible: getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden' };
      };
      return {
        pageWidth: document.documentElement.scrollWidth,
        header: box('header'), logo: box('.header-box__l_logo'),
        nav: box('.header-box__l_menu'),
        links: Array.from(document.querySelectorAll('.header-box__l_menu > ul > li')).map(li => {
          const { x, y, width } = li.getBoundingClientRect();
          return { x, y, width };
        }),
        search: box('header .header-box__r form'),
        language: box('header .header-box__r_langlist'),
        hamburger: box('.hamburger-menu')
      };
    });
  } finally { await page.close(); }
}

for (const locale of ['en', 'de']) {
  test(`${locale} desktop header keeps navigation on one line`, async () => {
    for (const route of ['', 'about-us/']) for (const width of [1280, 1600]) {
      const layout = await measure(locale, route, width);
      assert.ok(layout.nav.visible, `${locale} ${route} ${width}: navigation hidden`);
      assert.ok(layout.header.height < 105, `${locale} ${route} ${width}: header wraps to ${layout.header.height}px`);
      assert.ok(layout.links.every(link => Math.abs(link.y - layout.links[0].y) < 2), `${locale} ${route} ${width}: links wrap`);
      assert.ok(layout.logo.x + layout.logo.width <= layout.nav.x + 2, `${locale} ${route} ${width}: nav overlaps logo`);
      assert.ok(layout.links.at(-1).x + layout.links.at(-1).width + 4 <= layout.search.x, `${locale} ${route} ${width}: nav overlaps search ${JSON.stringify(layout)}`);
      assert.ok(layout.pageWidth <= width, `${locale} ${route} ${width}: horizontal scroll`);
    }
  });

  test(`${locale} narrow header separates menu, language and search`, async () => {
    for (const route of ['', 'about-us/']) for (const width of [320, 390, 768, 1100]) {
      const layout = await measure(locale, route, width);
      assert.ok(!layout.nav.visible && layout.hamburger.visible, `${locale} ${route} ${width}: navigation should collapse`);
      assert.ok(layout.logo.x + layout.logo.width + 3 <= layout.search.x, `${locale} ${route} ${width}: search overlaps logo`);
      assert.ok(layout.search.x + layout.search.width + 3 <= layout.language.x, `${locale} ${route} ${width}: language overlaps search`);
      assert.ok(layout.language.x + layout.language.width + 3 <= layout.hamburger.x, `${locale} ${route} ${width}: hamburger overlaps language`);
      assert.ok(layout.pageWidth <= width, `${locale} ${route} ${width}: horizontal scroll`);
    }
  });
}
