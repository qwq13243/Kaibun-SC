const fs=require('node:fs/promises'), path=require('node:path'), http=require('node:http');
const [root,assets,backgrounds,out,customChars,dialogueThemes]=process.argv.slice(2);
const {chromium}=require(path.join(root,'frontend/node_modules/playwright'));
const ts=require(path.join(root,'frontend/node_modules/typescript'));
const roots={'/src/':path.join(root,'frontend/src'),'/vendor/':path.join(root,'frontend/public/vendor'),'/characters/':path.join(root,'characters'),'/assets/':assets,'/backgrounds/':backgrounds,...(customChars?{'/custom-characters/':customChars}:{}),...(dialogueThemes?{'/dialogue-themes/':dialogueThemes}:{})};
const mime={'.js':'text/javascript','.json':'application/json','.atlas':'text/plain','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ttf':'font/ttf','.otf':'font/otf','.woff2':'font/woff2'};
const html=require('node:fs').readFileSync(path.join(__dirname,'video_stage.html'),'utf8');
const server=http.createServer(async(req,res)=>{try{const url=decodeURIComponent(new URL(req.url,'http://localhost').pathname);if(url==='/'){res.setHeader('content-type','text/html');return res.end(html)}const pre=Object.keys(roots).find(p=>url.startsWith(p));if(!pre){res.writeHead(404);return res.end()}let file=path.resolve(roots[pre],url.slice(pre.length));if(!file.startsWith(roots[pre]+path.sep)){res.writeHead(404);return res.end()}if(pre==='/src/'){if(!file.endsWith('.ts'))file+='.ts';res.setHeader('content-type','text/javascript');return res.end(ts.transpileModule(await fs.readFile(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText)}res.setHeader('Cache-Control','public,max-age=86400');res.setHeader('content-type',mime[path.extname(file)]||'application/octet-stream');res.end(await fs.readFile(file))}catch{res.writeHead(404);res.end()}});

const SOFTWARE_WEBGL_ARGS = ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'];
const viewport = {width: 1920, height: 1080};

async function webglRenderer(browser, software) {
    const probe = await browser.newPage();
    try {
        return await probe.evaluate(allowSoftware => {
            const gl = document.createElement('canvas').getContext('webgl', {
                failIfMajorPerformanceCaveat: !allowSoftware,
            });
            if (!gl || gl.isContextLost()) return null;
            const info = gl.getExtension('WEBGL_debug_renderer_info');
            const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
            gl.getExtension('WEBGL_lose_context')?.loseContext();
            if (!allowSoftware && /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render driver/i.test(renderer)) return null;
            return renderer;
        }, software);
    } finally {
        await probe.close();
    }
}

async function launchRecorder(needsWebgl) {
    const mode = process.env.KAIBUN_SOFTWARE_RENDER;
    const modes = mode === '1' ? [true] : mode === '0' ? [false] : [false, true];
    const failures = [];
    for (const software of modes) {
        for (const channel of ['msedge', undefined]) {
            let browser;
            try {
                browser = await chromium.launch({
                    channel,
                    headless: true,
                    args: software ? SOFTWARE_WEBGL_ARGS : [],
                });
                const renderer = needsWebgl ? await webglRenderer(browser, software) : 'no WebGL required';
                if (renderer) return {browser, renderer};
                failures.push(`${channel ?? 'chromium'}: no usable ${software ? 'software' : 'hardware'} WebGL`);
            } catch (error) {
                failures.push(`${channel ?? 'chromium'}: ${error.message.split('\n', 1)[0]}`);
            }
            await browser?.close().catch(() => {});
        }
    }
    throw Error(`Export browser unavailable: ${failures.join('; ')}`);
}

async function record() {
    let input = '';
    for await (const part of process.stdin) input += part;
    const entries = JSON.parse(input);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const needsWebgl = entries.some(item => item.actors.some(actor => actor.outfit));
    const {browser, renderer} = await launchRecorder(needsWebgl);
    let context;
    try {
        context = await browser.newContext({
            viewport,
            deviceScaleFactor: 1,
            recordVideo: {dir: out, size: viewport},
        });
        const page = await context.newPage();
        let failure;
        page.on('crash', () => { failure = 'Export renderer crashed'; });
        page.on('pageerror', error => { failure = error.message; });
        page.on('console', message => {
            if (message.type() !== 'log') return;
            try {
                const progress = JSON.parse(message.text());
                if (Number.isInteger(progress.progress)) console.log(JSON.stringify(progress));
            } catch {}
        });
        const video = page.video();
        await page.goto('http://127.0.0.1:' + server.address().port);
        await page.waitForFunction(() => window.ready);
        await page.evaluate(() => window.installCalibration());
        await page.evaluate(items => window.prepare(items), entries);
        await page.waitForTimeout(200);
        const timing = await page.evaluate(items => window.renderStory(items), entries);
        if (failure) throw Error(failure);
        await context.close();
        context = null;
        await fs.rename(await video.path(), path.join(out, 'record.webm'));
        await fs.writeFile(path.join(out, 'offsets.json'), JSON.stringify({...timing, renderer}));
    } finally {
        try {
            await context?.close();
        } finally {
            await browser.close();
        }
    }
}

record().catch(error => {
    console.error(error.stack);
    process.exitCode = 1;
}).finally(() => server.close());
