// Local component interaction test with synthetic API responses. Never calls a participant sender.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { build } = require('esbuild');
const { chromium } = require('playwright');

(async () => {
    const compiled = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
        import Controls from './components/training-provider/MmsCoursewareControls';
        createRoot(document.getElementById('root')).render(<main style={{maxWidth:1100,margin:'32px auto',padding:16}}><Controls /></main>);`,
        resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, format: 'iife', platform: 'browser',
        define: { 'process.env.NODE_ENV': '"test"', 'process.env': '{}' } });
    const cssDir = '.next/static/css';
    const css = fs.existsSync(cssDir) ? fs.readdirSync(cssDir).filter(x => x.endsWith('.css')).map(x => fs.readFileSync(path.join(cssDir, x), 'utf8')).join('\n') : '';
    let enabled = false, sends = 0;
    const api = { success: true, date: '2026-12-01', classes: [{ run_id: 1, class_id: 'C000001', course_code: 'C926',
        course_title: 'Native MMS class without a trainer', warnings: ['Course time has not been entered.'],
        recipients: [{ name: 'Fixture Learner', email: 'learner@example.test', delivery: 'unsent' }], invalid_recipients: [],
        preview: { subject: 'Course Materials and Class Access - Native MMS class', html: '<p>Dear Learner</p><p>Course Run Code: C000001</p>' } }] };
    const server = http.createServer(async (req, res) => {
        if (req.url.startsWith('/api/admin/mms-courseware')) {
            let input = ''; for await (const chunk of req) input += chunk;
            if (req.method === 'POST') {
                const body = JSON.parse(input);
                if (body.action === 'settings') enabled = body.enabled;
                if (body.action === 'send_unsent') sends++;
            }
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify(req.url.includes('?date=') ? { ...api, enabled } : {
                success: true, enabled, configured: true, today: '2026-12-01', stats: { totalSent: 1, totalSkipped: 0, totalErrors: 0 },
            }));
        }
        if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'application/javascript'); return res.end(compiled.outputFiles[0].text); }
        res.setHeader('Content-Type', 'text/html');
        res.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><body><div id="root"></div><script src="/bundle.js"></script></body></html>`);
    });
    await new Promise((resolve, reject) => server.listen(3003, '127.0.0.1').once('listening', resolve).once('error', reject));
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
        const errors = []; page.on('pageerror', e => { errors.push(e.message); console.error('UI runtime:', e.message); });
        await page.goto('http://127.0.0.1:3003');
        await page.getByRole('button', { name: 'Enable MMS delivery' }).waitFor();
        await page.getByLabel('Class start date (Singapore)').fill('2026-12-01');
        assert.equal(await page.getByRole('button', { name: 'Send today’s unsent emails' }).isEnabled(), false);
        await page.getByRole('button', { name: 'Preview MMS recipients' }).click();
        await page.getByText('No emails sent.', { exact: false }).waitFor(); assert.equal(sends, 0);
        await page.locator('summary').click();
        await page.getByText('Fixture Learner · learner@example.test · unsent').waitFor();
        assert.equal(await page.locator('iframe').getAttribute('sandbox'), '');
        await page.getByRole('button', { name: 'Enable MMS delivery' }).click();
        await page.getByRole('button', { name: 'Disable MMS delivery' }).waitFor();
        await page.getByRole('button', { name: 'Preview MMS recipients' }).click();
        await page.locator('summary').click();
        assert.equal(await page.getByRole('button', { name: 'Send today’s unsent emails' }).isEnabled(), true);
        const out = path.resolve('..', 'verification'); fs.mkdirSync(out, { recursive: true });
        await page.screenshot({ path: path.join(out, 'mms-courseware-controls-desktop.png'), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await page.screenshot({ path: path.join(out, 'mms-courseware-controls-mobile.png'), fullPage: true });
        assert.deepEqual(errors, []); assert.equal(sends, 0);
        console.log('PASS: localhost recipient preview, source toggle, send eligibility, sandboxed email preview, mobile layout and zero participant sends.');
    } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(e => { console.error(e); process.exitCode = 1; });
