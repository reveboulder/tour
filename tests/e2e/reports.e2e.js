// End-to-end checks for the downloads and shared saving (Playwright + Chromium):
// MMR (fresh and from an uploaded template), Commissions, PCard, the Deposit
// Accounting email, and Residents and Prospects saving between two devices.
// Run from the repo root:  node tests/e2e/reports.e2e.js
// Same setup as app.e2e.js: set PLAYWRIGHT_PATH / CHROMIUM_PATH if Playwright
// isn't installed locally, and LIB_DIR to a node_modules folder with xlsx /
// jszip (used by the page when the CDN is blocked, and here to read the files
// back). Everything below is made up; the shared backend is a stand-in that
// lives only in this test.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');
const pw = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const XLSX = require(process.env.LIB_DIR ? path.join(process.env.LIB_DIR, 'xlsx') : 'xlsx');
const { chromium } = pw;

const ROOT = path.resolve(__dirname, '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'reve-reports-'));
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.JPG': 'image/jpeg', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.csv': 'text/csv' };
const BACKEND = 'https://script.google.com/macros/s/E2E-STAND-IN/exec';

function serve() {
    const server = http.createServer((req, res) => {
        const file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
        if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

const results = [];
async function check(name, fn) {
    try { await fn(); results.push(['ok', name]); }
    catch (e) { results.push(['FAIL', name, e.message.split('\n')[0]]); }
}
// A workbook written here (made-up template files the app is given).
function writeBook(file, sheets) {
    const wb = XLSX.utils.book_new();
    sheets.forEach(([name, ws]) => XLSX.utils.book_append_sheet(wb, ws, name));
    XLSX.writeFile(wb, file, { bookSST: true });   // text as shared strings, the way Excel saves it
    return file;
}
async function download(page, action) {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
    const file = path.join(TMP, dl.suggestedFilename());
    await dl.saveAs(file);
    return file;
}
const sheetOf = (file, name) => XLSX.readFile(file).Sheets[name];
const cellV = (ws, ref) => ws && ws[ref] ? ws[ref].v : undefined;

(async () => {
    const server = await serve();
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
    const errors = [];
    const store = {};   // the stand-in shared backend (key -> value)
    async function open({ live = false, viewport = { width: 1400, height: 950 } } = {}) {
        const ctx = await browser.newContext({ serviceWorkers: 'block', viewport, acceptDownloads: true });
        await ctx.route('**/*', route => {
            const req = route.request(), url = req.url();
            if (url.startsWith(BACKEND)) {
                const cors = { 'Access-Control-Allow-Origin': '*' };
                if (req.method() === 'POST') {
                    const j = JSON.parse(req.postData() || '{}');
                    if (j.action) return route.fulfill({ headers: cors, contentType: 'application/json', body: '{"ok":false,"error":"unknown action"}' });
                    if (j.key) store[j.key] = j.value;
                    return route.fulfill({ headers: cors, contentType: 'application/json', body: '{"ok":true}' });
                }
                const k = new URL(url).searchParams.get('key');
                return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ value: store[k] === undefined ? null : store[k] }) });
            }
            const lib = process.env.LIB_DIR && (/xlsx\.full\.min\.js/.test(url) ? 'xlsx/dist/xlsx.full.min.js' : /jszip\.min\.js/.test(url) ? 'jszip/dist/jszip.min.js' : null);
            if (lib) return route.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(path.join(process.env.LIB_DIR, lib)) });
            return url.startsWith(origin) ? route.continue() : route.abort();
        });
        const page = await ctx.newPage();
        page.on('pageerror', e => errors.push(e.message));
        page.on('dialog', d => d.accept());
        await page.addInitScript(([isLive, backend]) => {
            if (sessionStorage.getItem('e2e')) return;
            sessionStorage.setItem('e2e', '1');
            if (isLive) localStorage.setItem('reve-backend-url', backend);
            else localStorage.setItem('reve-app-mode', 'test');
            localStorage.setItem('reve-agent-auth', JSON.stringify({ 'Justin Fox': { v: 1, salt: '00', iter: 1, hash: 'test', t: 1 } }));
            localStorage.setItem('reve-agent-session', JSON.stringify({ name: 'Justin Fox', until: Date.now() + 3600000, stamp: 1 }));
        }, [live, BACKEND]);
        await page.goto(origin + '/index.html');
        await page.waitForTimeout(1500);
        return page;
    }
    async function openReports(p, sub) {
        await p.evaluate(() => switchTab('admin'));
        await p.click('[data-admin-subtab="reports"]');
        await p.click(`[data-reports-sub="${sub}"]`);
        await p.waitForTimeout(300);
    }

    try {
        let p = await open();

        // ---- MMR ----
        await openReports(p, 'mmr');
        await p.fill('#mmrDate', '2026-11-29');
        const stats = { mmrTotalVacant: '12', mmrVacantRented: '4', mmrTotalNotices: '9', mmrNoticeRented: '3', mmrRentReady: '6', mmrWeeklyRentals: '2', mmrLeasesExpiring: '10', mmrLeasesRenewed: '7' };
        for (const [id, v] of Object.entries(stats)) { await p.fill('#' + id, v); await p.dispatchEvent('#' + id, 'change'); }
        // Weekly Traffic Detail: three complete "First Last is ..." sentences = 3 shows.
        await p.click('[data-mmr-subtab="traffic"]');
        await p.locator('.traffic-comment').nth(0).fill('Avery Example is looking for a one bedroom. Jordan Sample is looking for a view.');
        await p.locator('.traffic-comment').nth(4).fill('Casey Placeholder is looking for a two bedroom.');
        await p.waitForTimeout(400);
        const shownTotal = Number(await p.textContent('#mmrTrafficTotal'));
        await p.click('[data-mmr-subtab="weekly"]');
        await p.fill('#mmrWeeklyTraffic', String(shownTotal)); await p.dispatchEvent('#mmrWeeklyTraffic', 'change');

        await check('MMR shows the traffic total on screen (3 shows)', async () => assert.equal(shownTotal, 3));
        await check('MMR download (no template): Weekly Stats and Weekly Traffic TOTAL match the screen', async () => {
            const file = await download(p, () => p.click('#mmrExportBtn'));
            const ws = sheetOf(file, 'Weekly Stats');
            assert.equal(cellV(ws, 'B4'), 12); assert.equal(cellV(ws, 'B5'), 4); assert.equal(cellV(ws, 'B7'), 9);
            assert.equal(cellV(ws, 'B13'), 3); assert.equal(cellV(ws, 'B14'), 2);
            const tr = XLSX.utils.sheet_to_json(sheetOf(file, 'Weekly Traffic Detail'), { header: 1, defval: '' });
            const total = tr.find(r => /^total$/i.test(String(r[0]).trim()));
            assert.ok(total, 'TOTAL row'); assert.equal(total[2], shownTotal);
            assert.equal(tr.find(r => r[0] === 'Amenities lacking')[2], 2);
        });
        await check('MMR download (uploaded template): every row\'s shows and a plain TOTAL equal to the screen', async () => {
            // Made-up template: Weekly Stats with empty value cells, and a traffic sheet
            // whose first reason row has no C cell and whose TOTAL is a stale formula.
            const statsWs = XLSX.utils.aoa_to_sheet(Array.from({ length: 20 }, (_, i) => ['Row ' + (i + 1), 0]));
            const reasons = await p.evaluate(() => MMR_TRAFFIC_REASONS);
            const trWs = XLSX.utils.aoa_to_sheet([['Weekly Traffic Detail'], ['Reason', '', 'Shows', 'Comments'], ...reasons.map((r, i) => i === 0 ? [r] : [r, '', 0, '']), ['TOTAL', '', 99]]);
            const totalRef = 'C' + (reasons.length + 3);
            trWs[totalRef] = { t: 'n', v: 99, f: `SUM(C3:C${reasons.length + 2})` };
            const tpl = writeBook(path.join(TMP, 'mmr-template.xlsx'), [['Weekly Stats', statsWs], ['Weekly Traffic Detail', trWs]]);
            await p.setInputFiles('#mmrTemplateUpload', tpl);
            await p.waitForTimeout(800);
            // The upload may move the Date on a week; the traffic comments stay.
            const file = await download(p, () => p.click('#mmrExportBtn'));
            const ws = sheetOf(file, 'Weekly Traffic Detail');
            assert.equal(cellV(ws, 'C3'), 2, 'first reason (had no C cell) gets its 2 shows');
            assert.equal(cellV(ws, totalRef), shownTotal, 'TOTAL is the on-screen count');
            assert.ok(!(ws[totalRef] && ws[totalRef].f), 'TOTAL is a plain number, not a formula');
            assert.equal(cellV(sheetOf(file, 'Weekly Stats'), 'B4'), 12);
        });

        // ---- Commissions ----
        await openReports(p, 'commissions');
        await check('Commissions export: every Move-In and Renewal on screen, with the same values', async () => {
            const screen = await p.evaluate(() => {
                const live = rows => Object.values(rows).filter(r => !r.deleted);
                return { moveIns: live(commMoveInController.getRows()), renewals: live(commRenewalController.getRows()) };
            });
            assert.ok(screen.moveIns.length && screen.renewals.length, 'example rows present');
            const file = await download(p, () => p.click('#commExportBtn'));
            const wb = XLSX.readFile(file);
            const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
            const flat = aoa.map(r => r.join('|')).join('\n');
            assert.match(flat, new RegExp(`MOVE - INS\\s+\\(${screen.moveIns.length}\\)`));
            assert.match(flat, new RegExp(`RENEWALS\\s+\\(${screen.renewals.length}\\)`));
            screen.moveIns.concat(screen.renewals).forEach(r => {
                const row = aoa.find(x => String(x[1]) === String(r.unit) && x[3] === r.resident);
                assert.ok(row, 'row for unit ' + r.unit);
                assert.equal(Number(row[6]), Number(String(r.rent).replace(/[$,]/g, '')), 'rent for ' + r.unit);
            });
        });

        // ---- PCard ----
        await openReports(p, 'pcard');
        await check('PCard export: new items land in the file\'s item rows with the right amounts', async () => {
            // Made-up PCard Reconciliation: header at row 5, items 6-15, total at 16, approval below.
            const aoa = Array.from({ length: 20 }, () => []);
            aoa[4] = ['', 'Date', 'GL Code', 'To', 'Amount', 'For', 'Total', 'Notes'];
            aoa[15] = ['', '', '', 'Total of expenses', '', '', 0];
            aoa[17] = ['', 'Manager Approval'];
            const ws = XLSX.utils.aoa_to_sheet(aoa);
            ws.G16 = { t: 'n', v: 0, f: 'SUM(G6:G15)' };
            const tpl = writeBook(path.join(TMP, 'pcard-template.xlsx'), [['PCard', ws]]);
            await p.setInputFiles('#pcardTemplateUpload', tpl);
            await p.waitForTimeout(800);
            await p.click('#pcardAddBtn');
            await p.evaluate(() => {
                const rows = pcardController.getRows();
                const id = Object.keys(rows).find(k => !rows[k].deleted);
                Object.assign(rows[id], { date: '2026-11-20', gl: '5817', to: 'Example Hardware', amount: '$42.50', for: 'Lobby bulbs' });
                pcardController.render();
            });
            const file = await download(p, () => p.click('#pcardExportBtn'));
            const out = XLSX.readFile(file);
            const sh = out.Sheets[out.SheetNames[0]];
            const items = XLSX.utils.sheet_to_json(sh, { header: 1, defval: '', range: 'B6:H15' }).filter(r => r.some(v => v !== ''));
            assert.equal(items.length, 1, 'one item written');
            assert.ok(items[0].includes('Example Hardware'), 'vendor');
            assert.ok(items[0].some(v => Number(v) === 42.5), 'amount 42.50');
        });

        // ---- Deposit Accounting ----
        await openReports(p, 'deposit');
        await check('Deposit Accounting: prorated charges, total and the email draft agree', async () => {
            await p.fill('#depUnit', '9999'); await p.fill('#depResident', 'Avery Example'); await p.fill('#depEmail', 'avery@example.com');
            await p.fill('#depDate', '2026-11-15'); await p.fill('#depRent', '3000');
            for (const inp of await p.$$('[data-dep-fee]')) await inp.fill('0');
            await p.locator('[data-dep-fee="garage"]').fill('150');
            await p.waitForTimeout(200);
            // November has 30 days: 15 days of $3,000 rent = $1,500; of $150 garage = $75.
            const results = await p.textContent('#depResults');
            assert.match(results, /\$1,500\.00/); assert.match(results, /\$75\.00/); assert.match(results, /TOTAL\s*\$1,575\.00/);
            assert.match(await p.textContent('#depPreview'), /Total Amount Due on November 1st = \$1,575\.00/);
            const href = await p.evaluate(() => new Promise(res => {
                const orig = HTMLAnchorElement.prototype.click;
                HTMLAnchorElement.prototype.click = function () { HTMLAnchorElement.prototype.click = orig; res(this.href); };
                document.getElementById('depDraftBtn').click();
            }));
            assert.ok(href.startsWith('mailto:avery@example.com?subject='), 'mailto to the resident');
            assert.match(decodeURIComponent(href), /Total Amount Due on November 1st = \$1,575\.00/);
        });
        await p.context().close();

        // ---- Residents saving between two devices (stand-in shared backend) ----
        const mk = (unit, first) => ({ agent: '', unit, first, last: 'Example', dateApplied: '', moveInDate: '2026-06-01', leaseTerm: 12, rate: 2500, promo: '--', screen: '↑', idCheck: true, welcomeLetter: true, lease: '↑', deposit: '✓', pet: 'N/A', parking: 'N/A', insurance: true, miPayment: true, inventoryConditions: '↑', miFolder: true, walkThrough: true, movedIn: true, latch: true, specialStatus: '', statusDetail: '', _ts: {} });
        store.residents = { res_e2e_a: mk('9001', 'Avery'), res_e2e_b: mk('9002', 'Jordan'), res_e2e_c: mk('9003', 'Casey') };
        const A = await open({ live: true }), B = await open({ live: true });
        const pull = async pg => { await pg.evaluate(() => pullResidentsFromBackend()); await pg.waitForTimeout(300); };
        const sync = async pg => { await pg.evaluate(() => residentSyncNow()); await pg.waitForTimeout(300); };
        const edit = (pg, id, field, value) => pg.evaluate(([id, field, value]) => { RESIDENT_ROWS[id][field] = value; residentTouch(RESIDENT_ROWS[id], field); RESIDENT_DIRTY.add(id); residentPersistLocal(); }, [id, field, value]);
        await pull(A); await pull(B);
        await check('Residents: both devices load the shared list', async () => {
            for (const pg of [A, B]) assert.equal(await pg.evaluate(() => Object.keys(RESIDENT_ROWS).filter(k => k.startsWith('res_e2e_')).length), 3);
        });
        await check('Residents: an edit on one device shows on the other', async () => {
            await edit(A, 'res_e2e_a', 'rate', 2600); await sync(A); await pull(B);
            assert.equal(await B.evaluate(() => RESIDENT_ROWS.res_e2e_a.rate), 2600);
        });
        await check('Residents: two devices editing different fields of one resident keep both edits', async () => {
            await edit(A, 'res_e2e_b', 'parking', 'TWO');
            await edit(B, 'res_e2e_b', 'pet', 'ONE');
            await sync(A); await sync(B); await pull(A);
            assert.equal(store.residents.res_e2e_b.parking, 'TWO'); assert.equal(store.residents.res_e2e_b.pet, 'ONE');
            assert.equal(await A.evaluate(() => RESIDENT_ROWS.res_e2e_b.pet), 'ONE');
        });
        await check('Residents: a removal on one device removes it on the other', async () => {
            await edit(A, 'res_e2e_c', 'deleted', true); await sync(A); await pull(B);
            assert.equal(await B.evaluate(() => !!RESIDENT_ROWS.res_e2e_c.deleted), true);
        });
        await check('Residents: an add-only upload adds new residents and changes no one else', async () => {
            const before = JSON.stringify(store.residents);
            const file = path.join(TMP, 'add-only.json');
            fs.writeFileSync(file, JSON.stringify({ mode: 'add', residents: { res_e2e_new: mk('9004', 'Riley'), res_e2e_dup: mk('9001', 'Avery') } }));
            const [fc] = await Promise.all([B.waitForEvent('filechooser'), B.evaluate(() => { switchTab('residents'); document.getElementById('residentsUploadBtn').click(); })]);
            await fc.setFiles(file);
            await B.waitForTimeout(1500);
            const after = store.residents, prev = JSON.parse(before);
            assert.ok(after.res_e2e_new, 'new resident saved'); assert.ok(!after.res_e2e_dup, 'duplicate (same unit and name) skipped');
            Object.keys(prev).forEach(id => assert.equal(JSON.stringify(after[id]), JSON.stringify(prev[id]), 'unchanged: ' + id));
        });
        await check('Prospects: a saved prospect, its Last contacted note and a Cancel reach the other device', async () => {
            await A.evaluate(() => { prListSave({ name: 'Pat Example', email: 'pat@example.com', want: '2-Bed' }, ['1204'], true); });
            await A.evaluate(() => prListPush()); await A.waitForTimeout(300);
            await B.evaluate(() => pullProspectsFromBackend()); await B.waitForTimeout(300);
            const idB = await B.evaluate(() => Object.keys(PROSPECT_ROWS).find(k => PROSPECT_ROWS[k].email === 'pat@example.com'));
            assert.ok(idB, 'shows on the other device');
            await B.evaluate(id => { PROSPECT_ROWS[id].lastContacted = '12/12 called'; prListTouch(id); return prListPush(); }, idB); await B.waitForTimeout(300);
            await A.evaluate(() => pullProspectsFromBackend()); await A.waitForTimeout(300);
            assert.equal(await A.evaluate(id => PROSPECT_ROWS[id].lastContacted, idB), '12/12 called');
            await A.evaluate(id => { prListRemove(id); return prListPush(); }, idB); await A.waitForTimeout(300);
            await B.evaluate(() => pullProspectsFromBackend()); await B.waitForTimeout(300);
            assert.equal(await B.evaluate(id => !!PROSPECT_ROWS[id].deleted, idB), true, 'cancel reaches the other device');
            assert.equal(await B.locator('#prListBox tr:has-text("Pat Example")').count(), 0);
        });
    } finally {
        await browser.close();
        server.close();
        fs.rmSync(TMP, { recursive: true, force: true });
    }
    const failed = results.filter(r => r[0] === 'FAIL');
    results.forEach(r => console.log(`  ${r[0] === 'ok' ? 'ok  ' : 'FAIL'} ${r[1]}${r[2] ? ' — ' + r[2] : ''}`));
    if (errors.length) console.log('page errors:', errors.slice(0, 5));
    console.log(failed.length || errors.length ? `reports e2e: ${failed.length} failed${errors.length ? `, ${errors.length} page error(s)` : ''}` : `reports e2e: all ${results.length} checks passed`);
    process.exit(failed.length || errors.length ? 1 : 0);
})();
