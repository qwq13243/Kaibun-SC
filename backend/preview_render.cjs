/**
 * Offline Playwright static frame renderer sharing the EXACT video_stage.html & asset server as video_record.cjs.
 * Never invokes FFmpeg video encoding or paid external APIs.
 *
 * Stdin JSON: { captures: [{ item, segmentIndex, settleMs, outPath }] }
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');

const [root, assets, backgrounds, customChars, dialogueThemes] = process.argv.slice(2);
const { chromium } = require(path.join(root, 'frontend/node_modules/playwright'));
const ts = require(path.join(root, 'frontend/node_modules/typescript'));

const roots = {
  '/src/': path.join(root, 'frontend/src'),
  '/vendor/': path.join(root, 'frontend/public/vendor'),
  '/characters/': path.join(root, 'characters'),
  '/assets/': assets,
  '/backgrounds/': backgrounds,
  ...(customChars ? { '/custom-characters/': customChars } : {}),
  ...(dialogueThemes ? { '/dialogue-themes/': dialogueThemes } : {}),
};

const mime = {
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.atlas': 'text/plain',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
};

const html = require('node:fs').readFileSync(path.join(__dirname, 'video_stage.html'), 'utf8');

const server = http.createServer(async (req, res) => {
  try {
    const url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (url === '/') {
      res.setHeader('content-type', 'text/html');
      return res.end(html);
    }
    const pre = Object.keys(roots).find((p) => url.startsWith(p));
    if (!pre) {
      res.writeHead(404);
      return res.end();
    }
    let file = path.resolve(roots[pre], url.slice(pre.length));
    if (!file.startsWith(roots[pre] + path.sep)) {
      res.writeHead(404);
      return res.end();
    }
    if (pre === '/src/') {
      if (!file.endsWith('.ts')) file += '.ts';
      res.setHeader('content-type', 'text/javascript');
      return res.end(
        ts.transpileModule(await fs.readFile(file, 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      );
    }
    res.setHeader('Cache-Control', 'public,max-age=86400');
    res.setHeader('content-type', mime[path.extname(file)] || 'application/octet-stream');
    res.end(await fs.readFile(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
});

(async () => {
  let input = '';
  for await (const part of process.stdin) input += part;
  const payload = JSON.parse(input);
  const captures = Array.isArray(payload.captures) ? payload.captures : [];
  if (!captures.length) return;

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let browser;
  let context;
  try {
    for (const channel of ['msedge', undefined]) {
      try {
        browser = await chromium.launch({
          ...(channel ? { channel } : {}),
          headless: true,
          args:
            process.env.KAIBUN_SOFTWARE_RENDER === '0'
              ? []
              : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
        });
        break;
      } catch {}
    }
    if (!browser) throw Error('browser unavailable');

    context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    let renderFailure = null;
    page.on('crash', () => {
      renderFailure = 'Preview renderer crashed';
    });
    page.on('pageerror', (err) => {
      renderFailure = err.message;
    });

    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.waitForFunction(() => window.ready);

    // Preload all backgrounds, Spine rigs, portraits, and fonts identically to MP4 export.
    const uniqueItems = captures.map((c) => c.item);
    await page.evaluate((entries) => window.prepare(entries), uniqueItems);

    for (const cap of captures) {
      await page.evaluate(
        async ({ item, segIdx }) => {
          await window.show(item);
          if (Number.isInteger(segIdx) && segIdx > 0 && Array.isArray(item.segments) && segIdx < item.segments.length) {
            window.setSegment(item, segIdx);
          }
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        },
        { item: cap.item, segIdx: cap.segmentIndex ?? 0 },
      );
      const settle = Math.max(250, Math.min(2800, Number(cap.settleMs) || 550));
      await page.waitForTimeout(settle);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      if (renderFailure) throw Error(renderFailure);
      await fs.mkdir(path.dirname(cap.outPath), { recursive: true });
      await page.screenshot({ path: cap.outPath, type: 'png' });
    }
  } finally {
    await context?.close();
    await browser?.close();
    server.close();
  }
})().catch((e) => {
  console.error(e.stack);
  server.close();
  process.exitCode = 1;
});
