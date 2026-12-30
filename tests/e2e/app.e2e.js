// End-to-end checks for the main app flows (Playwright + Chromium).
// Run from the repo root:  node tests/e2e/app.e2e.js
// Same setup as suggestions.e2e.js: set PLAYWRIGHT_PATH / CHROMIUM_PATH if
// Playwright isn't installed locally, and LIB_DIR to a node_modules folder with
// xlsx / jszip if the CDN is blocked. The app runs in Test mode (sample pricing,
// nothing real is touched); no backend or credentials are used. Leads, names
// and emails below are made up.
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const pw = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const { chromium, devices } = pw;

const ROOT = path.resolve(__dirname, '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.JPG': 'image/jpeg', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.csv': 'text/csv' };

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
    catch (e) { results.push(['FAIL', name, e.message.split('\n')[0]]); if (process.env.E2E_STACK) console.log(e.stack); }
}

(async () => {
    const server = await serve();
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
    const errors = [];
    async function open(opts, { signedIn = true, authenticator = false } = {}) {
        const ctx = await browser.newContext({ serviceWorkers: 'block', ...opts });
        await ctx.route('**/*', route => {
            const url = route.request().url();
            const lib = process.env.LIB_DIR && (/xlsx\.full\.min\.js/.test(url) ? 'xlsx/dist/xlsx.full.min.js' : /jszip\.min\.js/.test(url) ? 'jszip/dist/jszip.min.js' : /jspdf\.umd\.min\.js/.test(url) ? 'jspdf/dist/jspdf.umd.min.js' : /html2canvas\.min\.js/.test(url) ? 'html2canvas/dist/html2canvas.min.js' : /pdf-lib\.min\.js/.test(url) ? 'pdf-lib/dist/pdf-lib.min.js' : null);
            if (lib) return route.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(path.join(process.env.LIB_DIR, lib)) });
            return url.startsWith(origin) ? route.continue() : route.abort();
        });
        const page = await ctx.newPage();
        page.on('pageerror', e => errors.push(e.message));
        page.on('dialog', d => d.accept());
        if (authenticator) {
            const cdp = await ctx.newCDPSession(page);
            await cdp.send('WebAuthn.enable');
            await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
        }
        await page.addInitScript(signed => {
            if (sessionStorage.getItem('e2e')) return;
            sessionStorage.setItem('e2e', '1');
            localStorage.setItem('reve-app-mode', 'test');
            localStorage.setItem('reve-suggestions-seeded', JSON.stringify(['sfuture-compare']));
            if (signed) {
                localStorage.setItem('reve-agent-auth', JSON.stringify({ 'Justin Fox': { v: 1, salt: '00', iter: 1, hash: 'test', t: 1 } }));
                localStorage.setItem('reve-agent-session', JSON.stringify({ name: 'Justin Fox', until: Date.now() + 3600000, stamp: 1 }));
            }
        }, signedIn);
        await page.goto(origin + '/index.html');
        await page.waitForTimeout(1500);
        return page;
    }
    const activePanel = p => p.evaluate(() => document.querySelector('.tab-panel.active').id);

    try {
        // ---- Agent Login ----
        let p = await open({ viewport: { width: 1300, height: 900 } }, { signedIn: false });
        await check('Agent Login shows on first load', async () => assert.ok(await p.isVisible('#agentGate')));
        await check('First sign-in sets a password (confirm must match)', async () => {
            await p.selectOption('#agentGateSelect', 'Madi Lillie'); await p.click('#agentGateNext');
            await p.fill('#agentGatePass', 'madi1234'); await p.fill('#agentGatePass2', 'madi9999'); await p.click('#agentGateSignIn');
            assert.match(await p.textContent('#agentGateErr'), /match/);
            await p.fill('#agentGatePass2', 'madi1234'); await p.click('#agentGateSignIn'); await p.waitForTimeout(500);
            assert.ok(!(await p.isVisible('#agentGate')));
            assert.equal(await p.textContent('#agentChip'), 'ML');
            const stored = await p.evaluate(() => localStorage.getItem('reve-agent-auth'));
            assert.ok(!stored.includes('madi1234'), 'password must not be stored');
        });

        // ---- Home + navigation ----
        p = await open({ viewport: { width: 1300, height: 900 } });
        await check('Opens on Home with four section cards', async () => {
            assert.equal(await activePanel(p), 'tab-home');
            assert.deepEqual(await p.$$eval('.home-card .hc-title', e => e.map(x => x.textContent)), ['Turns', 'Leasing', 'Residents', 'Property']);
        });
        await check('Home Updates: warnings first, one app update last', async () => {
            await p.waitForTimeout(500);
            const items = await p.$$eval('.hu-item', e => e.map(x => ({ warn: x.classList.contains('hu-warn'), t: x.textContent })));
            assert.ok(items.filter(x => /App update/.test(x.t)).length <= 1);
            const firstInfo = items.findIndex(x => !x.warn);
            assert.ok(items.slice(firstInfo).every(x => !x.warn), 'warnings come first');
        });
        await check('Section rows: Residents shows WL/Lease/Renewals; Property adds DOOR, Services and Reports; Turns has no second row', async () => {
            const rowOf = async g => { await p.click(`.nav-group[data-group="${g}"]`); return p.$$eval('#navRow2 .top-tab', e => e.filter(x => getComputedStyle(x).display !== 'none').map(x => x.textContent.trim())); };
            assert.deepEqual(await rowOf('property'), ['Sitemap', 'Documents', 'Info', 'DOOR', 'Events', 'Services', 'Reports']);
            assert.deepEqual(await rowOf('residents'), ['Residents', 'WL', 'Lease', 'Renewals']);
            await p.click('.nav-group[data-group="turns"]');
            assert.equal(await activePanel(p), 'tab-turns');
            assert.ok(!(await p.isVisible('#navRow2')));
        });
        await check('Return Home button and R logo go Home', async () => {
            await p.click('#tab-turns > .home-return-wrap .home-return');
            assert.equal(await activePanel(p), 'tab-home');
            await p.click('.nav-group[data-group="property"]'); await p.click('#navHomeBtn');
            assert.equal(await activePanel(p), 'tab-home');
        });

        await check('Leasing always opens on Tour; other sections reopen their last page', async () => {
            await p.click('.nav-group[data-group="leasing"]'); await p.click('#navRow2 [data-tab="waitlist"]');
            await p.click('.nav-group[data-group="residents"]'); await p.click('#navRow2 [data-tab="renewals"]');
            await p.click('.nav-group[data-group="leasing"]');
            assert.equal(await activePanel(p), 'tab-tour');
            await p.click('.nav-group[data-group="residents"]');
            assert.equal(await activePanel(p), 'tab-renewals');
        });

        await check('Rented Lockers lives at Admin › Storage Lockers; Waitlist button returns to the locker waitlist', async () => {
            await p.click('.nav-group[data-group="leasing"]'); await p.click('#navRow2 [data-tab="waitlist"]');
            await p.click('.wl-subtab[data-subtab="lockers"]');
            assert.equal(await activePanel(p), 'tab-admin');
            assert.ok(await p.isVisible('#lockersList'));
            assert.equal(await p.getAttribute('[data-admin-subtab="lockers"]', 'class'), 'wl-subtab active');
            await p.click('#lockersWaitlistBtn');
            assert.equal(await activePanel(p), 'tab-waitlist');
            assert.ok(await p.isVisible('#waitlistStorageView'));
        });

        // ---- Tour: unit setup keeps the best price, custom terms fill the slots ----
        await check('Tour unit setup: best price fixed, up to four picks', async () => {
            await p.click('.nav-group[data-group="leasing"]'); await p.click('#navRow2 [data-tab="tour"]');
            await p.click('#unitSearch'); await p.click('#unitResults .unit-result[data-unit]'); await p.waitForTimeout(300);
            assert.ok(await p.isVisible('.tour-setup'));
            const best = await p.evaluate(() => PRICING_SUMMARY[TOUR_SETUP.unit].bestTerm);
            const avail = await p.$$eval('.ts-term[data-ts-term]', e => e.map(x => +x.dataset.tsTerm));
            for (const n of avail.slice(0, 5)) await p.click(`[data-ts-term="${n}"]`);
            assert.equal(await p.evaluate(() => TOUR_SETUP.picks.length), 4);
            await p.click('[data-ts-go]'); await p.waitForTimeout(300);
            assert.equal(await p.evaluate(() => draft.bestTerm), best);
            assert.equal(await p.evaluate(() => draft.otherTerms.filter(t => t.term).length), 4);
            assert.ok(await p.isVisible('.flyer-body'));
        });
        await check('Tour left menu has four sections', async () => {
            assert.deepEqual(await p.$$eval('.tour-sec .ts2-title', e => e.map(x => x.textContent)), ['Pricing & concession', 'Today’s Tours', 'Find units', 'Pamphlet details']);
        });

        // ---- Prospects ----
        await check('Prospects reads plain wording and "Label: value" leads', async () => {
            const a = await p.evaluate(() => { const f = prospectParse('one bedroom and one bath January'); return [f.bedsList, f.bathsNum, f.moveInDate && f.moveInDate.getMonth()]; });
            assert.deepEqual(a, [[1], 1, 0]);
            const b = await p.evaluate(() => { const f = prospectParse('Name: Riley Stone; Email: riley@example.com; Move-in date: 2027-01-15; Bedroom preference: 2'); return [f.name, f.email, f.bedsList, f.moveIn]; });
            assert.deepEqual(b, ['Riley Stone', 'riley@example.com', [2], '1/15/2027']);
            // Website forms: each label on its own line, value on the next; units asked for by number.
            const c = await p.evaluate(() => { const f = prospectParse('Name\nJamie Rivera\nEmail\njamie.r@example.com\nPhone\n+13035550142\nI am interested in Unit 1332, Studio 4 floor plan and other available 1 Bedroom. I\'d like to schedule a viewing.'); return [f.name, f.email, f.phone, f.unitsAsked]; });
            assert.deepEqual(c, ['Jamie Rivera', 'jamie.r@example.com', '+13035550142', ['1332']]);
        });
        await check('Prospects: Save to Waitlist confirms the agent', async () => {
            await p.click('#navRow2 [data-tab="prospects"]');
            await p.fill('#prText', 'Name: Riley Stone; Email: riley@example.com; Phone: 303-555-0188; 2 bed, budget $3,000, move-in Feb 1');
            await p.waitForTimeout(500);
            assert.ok(await p.locator('.pr-unit.on').count() >= 1, 'units picked');
            await p.click('#prWaitlistBtn'); await p.waitForTimeout(200);
            assert.ok(await p.isVisible('.agent-confirm'));
            await p.click('.agent-confirm .ac-ok'); await p.waitForTimeout(300);
            const w = await p.evaluate(() => { const ids = Object.keys(WAITLIST_ROWS); return WAITLIST_ROWS[ids[ids.length - 1]]; });
            assert.equal(w.prospect, 'Riley Stone'); assert.equal(w.agent, 'Justin Fox'); assert.equal(w.beds, '2');
            await p.click('#prClearAll');
            assert.equal(await p.inputValue('#prText'), '');
        });
        await check('Prospects: every available unit can be picked; saved list with Edit, Last contacted, Add to Waitlist, Applied and Cancel', async () => {
            await p.click('#navRow2 [data-tab="prospects"]');
            await p.fill('#prText', 'Name: Ana Lead; Email: ana@example.com; 1 bed, move-in Mar 1');
            await p.waitForTimeout(500);
            // Every picked unit shows ticked, and every available unit is listed.
            const u = await p.evaluate(() => ({ sel: PR.sel.slice(), ticked: [...document.querySelectorAll('#prUnits [data-pr-unit]:checked')].map(x => x.dataset.prUnit), shown: document.querySelectorAll('#prUnits [data-pr-unit]').length, avail: UNITS.filter(u => PRICING_SUMMARY[u.unit] && isUnitAvailable(u)).length }));
            assert.deepEqual(u.ticked.sort(), u.sel.slice().sort(), 'picked units are all shown ticked');
            assert.equal(u.shown, u.avail, 'all available units listed');
            const other = await p.evaluate(() => PR.others[0] && PR.others[0].u.unit);
            await p.fill('#prUnitFind', other);
            assert.ok(await p.locator(`#prUnits [data-pr-unit="${other}"]`).count() === 1 && await p.locator('#prUnits [data-pr-unit]').count() <= u.sel.length + 1, 'search narrows the list');
            await p.click(`#prUnits [data-pr-unit="${other}"]`);
            assert.ok(await p.evaluate(o => PR.sel.includes(o), other), 'any unit can be ticked');
            await p.click(`#prUnits [data-pr-unsel="${other}"]`);
            assert.ok(await p.evaluate(o => !PR.sel.includes(o), other), 'chip removes it');
            await p.fill('#prUnitFind', '');
            await p.evaluate(() => prListSave(prLeadFromScreen(), PR.sel, false));
            const row = '#prListBox .prl-card:has-text("Ana Lead")';
            assert.equal(await p.locator(row).count(), 1, 'saved to the list');
            // Sending the same person more units adds to theirs and sets the date sent.
            await p.evaluate(() => { prListSave({ name: 'Ana Lead', email: 'ANA@example.com' }, ['1204'], true); });
            assert.equal(await p.locator(row).count(), 1, 'same person, one row');
            assert.ok(await p.locator(row + ' .prl-unit', { hasText: '1204' }).count() === 1, 'units sent');
            assert.match(await p.textContent(row + ' .prl-date'), /\d+\/\d+\/\d{4}/);
            // Edit: change the email, remove a unit, add one (a made-up unit is refused).
            const er = `#prListBox .prl-card[data-row="${await p.evaluate(() => Object.keys(PROSPECT_ROWS).find(k => PROSPECT_ROWS[k].name === 'Ana Lead' && !PROSPECT_ROWS[k].deleted))}"]`;
            await p.click(er + ' [data-prl-act="edit"]');
            await p.fill(er + ' [data-prl="email"]', 'ana.lead@example.com');
            await p.click(er + ' [data-prl-unit-rm="1204"]');
            await p.fill(er + ' [data-prl-unit-add]', '9999'); await p.click(er + ' [data-prl-act="unitadd"]');
            assert.match(await p.textContent(er + ' .prl-msg'), /No unit 9999/);
            await p.fill(er + ' [data-prl-unit-add]', '1435'); await p.press(er + ' [data-prl-unit-add]', 'Enter');
            await p.click(er + ' [data-prl-act="done"]');
            const ed = await p.evaluate(() => Object.values(PROSPECT_ROWS).find(r => r.name === 'Ana Lead' && !r.deleted));
            assert.equal(ed.email, 'ana.lead@example.com'); assert.ok(!ed.units.includes('1204') && ed.units.includes('1435'), JSON.stringify(ed.units));
            await p.fill(row + ' [data-prl="lastContacted"]', '12/12 called');
            assert.equal(await p.evaluate(() => Object.values(PROSPECT_ROWS).find(r => r.name === 'Ana Lead' && !r.deleted).lastContacted), '12/12 called');
            await p.click(row + ' [data-prl-act="waitlist"]'); await p.waitForTimeout(200);
            await p.click('.agent-confirm .ac-ok'); await p.waitForTimeout(300);
            const w = await p.evaluate(() => Object.values(WAITLIST_ROWS).find(x => x.prospect === 'Ana Lead'));
            assert.ok(w && /1435/.test(w.details) && w.followUp === 'Last contacted: 12/12 called', JSON.stringify(w));
            assert.equal(await p.locator(row).count(), 0, 'moved off the list');
            await p.evaluate(() => { prListSave({ name: 'Bo Applied', email: 'bo@example.com', moveIn: '3/15/2027' }, ['1435'], true); prListSave({ name: 'Cy Cancel', email: 'cy@example.com' }, [], false); });
            await p.click('#prListBox .prl-card:has-text("Bo Applied") [data-prl-act="applied"]'); await p.waitForTimeout(200);
            await p.click('.agent-confirm .ac-ok'); await p.waitForTimeout(400);
            const res = await p.evaluate(() => { const r = Object.values(RESIDENT_ROWS).find(x => x.first === 'Bo' && x.last === 'Applied'); return r && [r.moveInDate, !!r.dateApplied, document.getElementById('tab-residents').classList.contains('active')]; });
            assert.deepEqual(res, ['2027-03-15', true, true], 'new Residents row');
            await p.evaluate(() => switchTab('prospects')); await p.waitForTimeout(200);
            assert.equal(await p.locator('#prListBox .prl-card:has-text("Bo Applied")').count(), 0);
            await p.click('#prListBox .prl-card:has-text("Cy Cancel") [data-prl-act="cancel"]');
            await p.click('.vault-modal-foot button[type="submit"]'); await p.waitForTimeout(200);
            assert.equal(await p.locator('#prListBox .prl-card:has-text("Cy Cancel")').count(), 0, 'deleted');
            assert.equal(await p.evaluate(() => Object.values(PROSPECT_ROWS).filter(r => !r.deleted && /Ana|Bo |Cy /.test(r.name)).length), 0);
            // Riley (Save to Waitlist in the check above) is on the list too, tagged Waitlist.
            assert.ok(await p.locator('#prListBox .prl-card:has-text("Riley Stone") .prl-tag.wl').count() === 1, 'Save to Waitlist also saves to the list');
            await p.click('#prClearAll');
        });
        await check('Prospects: a completed tour is saved as Toured; possible duplicates are flagged', async () => {
            await p.evaluate(() => {
                TOURS.list.push({ id: 'e2etoured', name: 'Toni Tour', email: 'toni@example.com', units: ['1204', '1435'], completed: true });
                prListFromTour(TOURS.list[TOURS.list.length - 1]); prListFromTour(TOURS.list[TOURS.list.length - 1]);
                prListSave({ name: 'Toni Tour', email: 'toni.t@example.com' }, [], false);   // same name, another email: a second entry
                prListSave({ name: 'Sam Other', email: 'sam@example.com', phone: '303-555-0199' }, [], false);
                prListSave({ name: 'Samuel Other', email: 'samuel@example.com', phone: '(303) 555-0199' }, [], false);
            });
            const t = await p.evaluate(() => Object.values(PROSPECT_ROWS).filter(r => !r.deleted && r.email === 'toni@example.com'));
            assert.equal(t.length, 1, 'saved once');
            assert.ok(t[0].toured && /Toured \d+\/\d+\/\d{4}/.test(t[0].notes) && t[0].units.includes('1435'), JSON.stringify(t[0]));
            assert.equal(await p.locator('#prListBox .prl-tag.toured').count(), 1);
            assert.equal(await p.locator('#prListBox .prl-card:has-text("Toni Tour") .prl-tag.dup').count(), 2, 'same name flagged');
            assert.equal(await p.locator('#prListBox .prl-card:has-text("Other") .prl-tag.dup').count(), 2, 'same phone flagged');
            assert.ok(await p.locator('#prListBox .prl-card:has-text("Toni Tour") .prl-email').count() >= 1, 'email under the name');
            if (process.env.PRSHOT) await p.screenshot({ path: process.env.PRSHOT, fullPage: true });
            await p.evaluate(() => { Object.keys(PROSPECT_ROWS).forEach(k => { if (/Toni|Sam/.test(PROSPECT_ROWS[k].name)) delete PROSPECT_ROWS[k]; }); TOURS.list = TOURS.list.filter(x => x.id !== 'e2etoured'); toursSave(); prListRender(); });
        });
        await check('Inquiry email uses the signed-in agent and title', async () => {
            const line = await p.evaluate(() => etFill(ET_BUILTIN.find(b => b.id === 'inquiry').body, {}));
            assert.match(line, /My name is Justin Fox and I am the Leasing Manager/);
        });

        // ---- Search ----
        await check('App-wide search finds units and waitlist entries', async () => {
            await p.click('#gsBtn'); await p.fill('#gsInput', 'riley'); await p.waitForTimeout(150);
            assert.ok((await p.textContent('#gsResults')).includes('Riley Stone'));
            await p.fill('#gsInput', '1225'); await p.waitForTimeout(150);
            assert.ok((await p.textContent('#gsResults')).includes('Apt 1225'));
            await p.keyboard.press('Escape');
        });

        // ---- Access ----
        await check('Any signed-in agent opens Admin and Property › Reports, with no other passwords; Admin sub-tabs A–Z with three on the right', async () => {
            await p.click('.nav-group[data-group="admin"]'); await p.waitForTimeout(300);
            assert.ok(await p.isVisible('#adminContent'));
            const labels = sel => p.$$eval(sel, e => e.map(x => x.textContent.trim()));
            assert.deepEqual(await labels('.admin-subnav-main .wl-subtab'), ['Blueprints', 'Inventory', 'Maintenance', 'Passwords', 'Retail']);
            assert.deepEqual(await labels('.admin-subnav-side .wl-subtab'), ['Birthdays', 'Garden Beds', 'Storage Lockers']);
            const tops = await p.$$eval('.admin-subnav-main .wl-subtab', e => [...new Set(e.map(x => Math.round(x.getBoundingClientRect().top)))].length);
            assert.equal(tops, 2, 'two rows');
            await p.click('.nav-group[data-group="property"]'); await p.click('#navRow2 [data-tab="reports"]'); await p.waitForTimeout(300);
            assert.equal(await activePanel(p), 'tab-reports');
            assert.ok(await p.isVisible('#reportsSubtabs'));
            assert.ok(!(await p.isVisible('.sec-lock')), 'no Reports password screen');
            assert.ok(!(await p.isVisible('#adminPasswordsCard')), 'no Admin/Owner password card');
            const r = await p.evaluate(() => {
                let asked = 0; const op = window.prompt; window.prompt = () => { asked++; return null; };
                const ok = promptAdminPassword('upload Residents data');
                window.prompt = op;
                return { ok, asked, agent: agentCanReports('Someone New') };
            });
            assert.deepEqual(r, { ok: true, asked: 0, agent: true });
            // Resetting another agent's sign-in password stays Owner-only.
            const ownerOnly = await p.evaluate(() => { const was = AGENT; AGENT = 'Someone New'; agentAdminRender(); const html = document.getElementById('agentAdminBody').innerHTML; AGENT = was; agentAdminRender(); return { resetBtns: (html.match(/data-ag-reset/g) || []).length, note: /Only the Owner/.test(html) }; });
            assert.deepEqual(ownerOnly, { resetBtns: 0, note: true });
        });

        await check('Quantum Fiber: the Welcome Letter email attaches only the signed-in agent\'s copy; the Owner sets each referral ID in Agents', async () => {
            const r = await p.evaluate(async () => {
                const pick = async who => { const q = await qfMoveInDocs(who); return { qf: q.docs.filter(d => d.referral).map(d => d.referral), made: q.made && q.made.name, drop: q.drop.length, others: q.docs.filter(d => !d.referral).length }; };
                const out = { justin: await pick('Justin Fox'), madi: await pick('Madi Lillie'), david: await pick('David Brooke') };
                // The Owner types an ID in Admin › Agents.
                agentAdminRender();
                const inp = document.querySelector('[data-ag-ref="David Brooke"]');
                out.field = { justin: document.querySelector('[data-ag-ref="Justin Fox"]').value, madi: document.querySelector('[data-ag-ref="Madi Lillie"]').value, david: inp.value };
                inp.value = '555123'; inp.dispatchEvent(new Event('change', { bubbles: true }));
                await new Promise(res => setTimeout(res, 300));
                out.saved = agentReferral('David Brooke');
                const d = await qfMoveInDocs('David Brooke');
                out.newId = { qf: d.docs.filter(x => x.referral).length, made: d.made && d.made.name, drop: d.drop.length };
                const doc = await PDFLib.PDFDocument.load(await d.made.blob.arrayBuffer());
                out.pages = doc.getPageCount();
                AGENT_LIST.referral = {};
                return out;
            });
            assert.deepEqual(r.justin, { qf: ['407306'], made: null, drop: 1, others: r.justin.others });
            assert.deepEqual(r.madi, { qf: ['412096'], made: null, drop: 1, others: r.justin.others });
            assert.deepEqual(r.david.qf, ['407306'], 'no ID: the Owner\'s copy');
            assert.ok(r.justin.others >= 8, 'the other Move-in Docs still go');
            assert.deepEqual(r.field, { justin: '407306', madi: '412096', david: '' });
            assert.equal(r.saved, '555123');
            assert.deepEqual(r.newId, { qf: 0, made: 'Quantum_Fiber_Internet_555123.pdf', drop: 2 });
            assert.equal(r.pages, 1);
        });

        await check('Backend busy ("Lock timeout"): a save waits and tries again; other errors don\'t retry', async () => {
            const r = await p.evaluate(async () => {
                const was = { url: BACKEND_URL, fetch: window.fetch, waits: BACKEND_BUSY_WAITS.slice() };
                BACKEND_BUSY_WAITS.fill(5); BACKEND_URL = 'https://backend.invalid/exec';
                let calls = 0, mode = 'busy';
                window.fetch = async () => { calls++; const busy = mode === 'busy' ? calls <= 2 : true; return new Response(JSON.stringify(busy ? { error: mode === 'busy' ? 'Exception: Lock timeout: another process was holding the lock for too long.' : 'Spreadsheet is full' } : { ok: true })); };
                const out = {};
                try {
                    out.busy = { ok: await backendPushRaw('e2e-busy', 1), calls };
                    calls = 0; mode = 'full';
                    out.full = { ok: await backendPushRaw('e2e-busy', 1), calls };
                } finally { window.fetch = was.fetch; BACKEND_URL = was.url; was.waits.forEach((w, i) => BACKEND_BUSY_WAITS[i] = w); }
                return out;
            });
            assert.deepEqual(r, { busy: { ok: true, calls: 3 }, full: { ok: false, calls: 1 } });
        });

        await check('Services: cards with logos; a card shows the login from Passwords after its passphrase, contacts and How-to buttons', async () => {
            await p.evaluate(() => {
                const L = INFO_LISTS.services;
                L.rows = [{ id: 'e2esvc1', o: 1, t: 1, c: { business: 'Example Forms', website: 'https://www.example.com', support: 'Call 800-555-0100', contact: 'Pat Example' } }, { id: 'e2esvc2', o: 2, t: 1, c: { business: 'Other Co' } }];
                switchTab('admin');
            });
            await p.click('[data-admin-subtab="passwords"]'); await p.waitForTimeout(300);
            await p.fill('#infoPanel-passwords .vault-pass', 'e2e-pass-123'); await p.fill('#infoPanel-passwords .vault-pass2', 'e2e-pass-123');
            await p.click('#infoPanel-passwords .vault-unlock'); await p.waitForTimeout(600);
            await p.evaluate(async () => { const V = VAULTS.passwords; V.rows = [{ id: 'e2epw', t: Date.now(), c: { website: 'Example Forms', link: 'https://example.com', username: 'office@example.com', password: 'Pw-123' } }]; await V.saveNow(); await V.lock(); });
            await p.click('.nav-group[data-group="property"]'); await p.click('#navRow2 [data-tab="services"]'); await p.waitForTimeout(300);
            assert.deepEqual(await p.$$eval('#infoPanel-services .svc-card .svc-name', e => e.map(x => x.textContent)), ['Example Forms', 'Other Co']);
            await p.click('.svc-card[data-svc="e2esvc1"]'); await p.waitForTimeout(200);
            assert.ok(await p.isVisible('.svc-pass'), 'login locked');
            assert.ok(!(await p.locator('.svc-modal').textContent()).includes('office@example.com'));
            assert.ok(await p.locator('.svc-modal a[href^="tel:"]').count() === 1, 'support phone is a link');
            // Older free-text contacts split into name / phone / email; service How-to guides match by website.
            const parts = await p.evaluate(() => ({ others: svcOthers({ contact: 'Pat Example pat@example.com', phone: '303-555-0123', alt: 'Night line 720-555-0199' }), sup: svcSupport({ support: 'Support: 800-555-0100' }),
                bm: svcGuides({ business: 'Blue Moon', website: 'https://www.bluemoonforms.com' }).filter(g => g.startsWith('svc-')).length,
                door: svcGuides({ business: 'DOOR', website: 'manager.door.com' }).filter(g => g.startsWith('svc-door')).length, none: svcGuides({ business: 'Other Co' }).length }));
            assert.deepEqual(parts, { others: [{ name: 'Pat Example', phone: '303-555-0123', email: 'pat@example.com' }, { name: 'Night line', phone: '720-555-0199', email: '' }], sup: { phone: '800-555-0100', email: '', notes: '' }, bm: 3, door: 3, none: 0 });
            await p.fill('.svc-pass', 'wrong-one'); await p.click('.svc-unlock-btn'); await p.waitForTimeout(500);
            assert.match(await p.textContent('.svc-err'), /Incorrect/);
            await p.fill('.svc-pass', 'e2e-pass-123'); await p.click('.svc-unlock-btn'); await p.waitForTimeout(600);
            assert.ok((await p.textContent('.svc-login')).includes('office@example.com'));
            assert.equal(await p.textContent('.svc-pw'), '\u2022'.repeat(8), 'password hidden until Show');
            await p.click('.svc-show'); assert.equal(await p.textContent('.svc-pw'), 'Pw-123');
            // Edit: a logo from an uploaded image (cropped to 2:1) and a How-to button.
            await p.click('.svc-edit'); await p.waitForTimeout(200);
            const png = await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 300; c.height = 300; const g = c.getContext('2d'); g.fillStyle = '#36c'; g.fillRect(40, 100, 220, 100); return c.toDataURL('image/png').split(',')[1]; });
            await p.setInputFiles('.svc-upload input', { name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }); await p.waitForTimeout(400);
            assert.ok(await p.isVisible('.svc-crop-frame'), 'crop frame shown');
            await p.click('.svc-crop-use');
            await p.check('.svc-guide-opt input[value="builtin-welcome-letter"]');
            await p.click('.svc-add-other'); await p.fill('.svc-other:last-child [data-o="name"]', 'Night line'); await p.fill('.svc-other:last-child [data-o="phone"]', '720-555-0199');
            await p.click('.svc-save'); await p.waitForTimeout(300);
            const saved = await p.evaluate(() => { const c = INFO_LISTS.services.rows.find(r => r.id === 'e2esvc1').c; const img = new Image(); return new Promise(res => { img.onload = () => res({ w: img.width, h: img.height, howtos: c.howtos }); img.src = c.logo; }); });
            assert.deepEqual(saved, { w: 400, h: 200, howtos: 'builtin-welcome-letter' });
            assert.deepEqual(await p.evaluate(() => { const c = INFO_LISTS.services.rows.find(r => r.id === 'e2esvc1').c; return [c.supportPhone, c.others, c.contact]; }),
                ['800-555-0100', [{ name: 'Pat Example', phone: '', email: '' }, { name: 'Night line', phone: '720-555-0199', email: '' }], undefined]);
            await p.click('.svc-howto'); await p.waitForTimeout(200);
            assert.equal(await p.textContent('#howtoDetailTitle'), 'Prepare a Welcome Letter');
            await p.click('#howtoDetailCloseBtn');
            // Web services | Vendors, and a Quick Guide saved for later.
            assert.deepEqual(await p.$$eval('.svc-half', h => h.map(x => [x.dataset.kind, [...x.querySelectorAll('.svc-name')].map(n => n.textContent)])), [['web', ['Example Forms', 'Other Co']], ['vendor', []]]);
            await p.click('.svc-card[data-svc="e2esvc2"]'); await p.click('.svc-edit'); await p.check('input[name="svcKind"][value="vendor"]'); await p.click('.svc-save'); await p.click('.svc-done');
            assert.deepEqual(await p.$$eval('.svc-half[data-kind="vendor"] .svc-name', e => e.map(x => x.textContent)), ['Other Co']);
            await p.click('.svc-bar .svc-quick'); await p.fill('.htreq-svc', 'Example Forms'); await p.fill('.htreq-text', 'How to renew a lease'); await p.click('.htreq-save');
            const req = await p.evaluate(() => { const r = htreqLive()[0]; return { svc: r.c.service, text: r.c.text, md: htreqMarkdown(htreqLive()).includes(`(${r.id}) [Example Forms] by Justin Fox: How to renew a lease`) }; });
            assert.deepEqual(req, { svc: 'Example Forms', text: 'How to renew a lease', md: true });
            assert.match(await p.textContent('#htreqBox'), /How to renew a lease/);
            // Vendor type: vendors show in the matching Turns vendor list, after Maint., the techs and ?.
            await p.click('.svc-card[data-svc="e2esvc2"]'); await p.click('.svc-edit');
            assert.ok(await p.isVisible('.svc-vtypes'), 'vendor types shown for a vendor');
            await p.check('.svc-vtype-opt input[value="paint"]'); await p.check('.svc-vtype-opt input[value="clean"]'); await p.click('.svc-save'); await p.click('.svc-done');
            const vend = await p.evaluate(() => ({ paint: turnVendorChoices('paintVendor'), carpet: turnVendorChoices('carpetVendor'), techs: turnList('tech').filter(v => v !== '?') }));
            assert.deepEqual(vend.paint, ['Maint.'].concat(vend.techs, ['?', 'Other Co']));
            assert.deepEqual(vend.carpet, ['Maint.'].concat(vend.techs, ['?']));
            await p.evaluate(async () => { await VAULTS.passwords.lock(); INFO_LISTS.services.rows = []; HTREQ = []; htreqPersist(); htreqRender(); });
        });

        await check('MMR: weekly reports over 3 days old show a notice, and opening MMR asks to upload this week\'s', async () => {
            await p.evaluate(() => { window.__mmrKeep = MMR_REPORTS; MMR_REPORTS = { box: { uploadedAt: new Date(Date.now() - 5 * 86400000).toISOString() } }; mmrStaleAsked = false; reportsSub = 'mmr'; switchTab('reports'); renderMmrReportsStatus(); });
            await p.waitForTimeout(300);
            assert.ok(await p.isVisible('.mmr-stale-modal'), 'prompt shown');
            assert.equal(await p.getAttribute('.mmr-stale-up', 'for'), 'mmrReportsInput');
            await p.click('.mmr-stale-later');
            assert.match(await p.textContent('#mmrReportsStale'), /5 days ago/);
            await p.evaluate(() => { MMR_REPORTS = { box: { uploadedAt: new Date().toISOString() } }; renderMmrReportsStatus(); });
            assert.ok(!(await p.isVisible('#mmrReportsStale')), 'fresh reports: no notice');
            await p.evaluate(() => { MMR_REPORTS = window.__mmrKeep; renderMmrReportsStatus(); });
        });

        await check('Version history opens with each update and its notes', async () => {
            await p.click('#appVersionBtn'); await p.waitForTimeout(800);
            const r = await p.evaluate(() => ({ items: document.querySelectorAll('#versionPanel .vh-item').length, notes: document.querySelectorAll('#versionPanel .vh-notes li').length }));
            assert.ok(r.items > 100 && r.notes > 100, JSON.stringify(r));
            await p.keyboard.press('Escape');
        });
        await check('Today\'s Tours › Inquiry Information sets the filters and units; Proceed steps through each unit\'s terms; Prospects picks terms per pamphlet', async () => {
            await p.evaluate(() => { switchTab('tour'); TOURS.list.push({ id: 'e2einq', name: 'Inq Person' }); toursSave(); renderTourBar(); tourEnter('e2einq'); });
            await p.click('#ttInqBtn');
            await p.fill('#ttInqText', 'Email: inq@example.com; looking for a 1 bed under $2,800, move in Feb 1, 12 months'); await p.waitForTimeout(800);
            const a = await p.evaluate(() => ({ type: activeTypeFilter.slice(), max: document.getElementById('priceMax').value, units: selectedUnits.length, chips: document.querySelectorAll('#ttInqOut [data-ttinq-rm]').length,
                fit: selectedUnits.every(u => prBeds(byUnit[u]) === 1), why: document.querySelectorAll('#ttInqOut .tt-inq-why div').length }));
            // Only units meeting the beds and budget are suggested, each with its reason.
            assert.deepEqual(a.type, ['1-Bed']); assert.equal(a.max, '2800'); assert.ok(a.units >= 1 && a.chips === a.units && a.fit && a.why >= a.units, JSON.stringify(a));
            await p.click('#ttInqProceed'); await p.waitForTimeout(300);
            let steps = 0;
            while (await p.evaluate(() => !!TOUR_SETUP) && steps < 6) { steps++; await p.locator('[data-ts-go]').first().click(); await p.waitForTimeout(200); }
            assert.equal(steps, a.units, 'one setup step per unit');
            const terms = await p.evaluate(() => selectedUnits.map(u => (loadDraft(u).otherTerms || []).map(t => parseInt(t.term, 10))));
            assert.ok(terms.every(t => t.includes(12)), 'the lead\'s 12-month term on every pamphlet: ' + JSON.stringify(terms));
            await p.evaluate(() => { tourExit(); TOURS.list = TOURS.list.filter(t => t.id !== 'e2einq'); toursSave(); renderTourBar(); switchTab('prospects'); });
            await p.fill('#prText', 'Email: ana@example.com; 2 bed, budget $3,500, move-in Mar 1, 12 months'); await p.waitForTimeout(700);
            assert.match(await p.textContent('#prTermsState'), /12 months and the nearest/);
            await p.click('#prTermsProceed'); await p.waitForTimeout(200);
            await p.locator('.pr-steps [data-pts].ts-picked').first().click();   // drop one term on the first pamphlet
            const n = await p.evaluate(() => PR.sel.length);
            for (let k = 0; k < n; k++) await p.click('[data-pts-next]');
            const t = await p.evaluate(() => PR.sel.map(u => (PR.terms[u] || []).length));
            assert.equal(t[0], 3); assert.ok(t.slice(1).every(x => x === 4), JSON.stringify(t));
            await p.click('#prTermsDefault');
            assert.match(await p.textContent('#prTermsState'), /default/);
            await p.click('#prClear');
        });

        await check('Dec 17 suggestions: Events (photo, vendor, shopping list PDF), vendor type priority, commissions in Questions, overdue Maintenance on Turns', async () => {
            // Turns: Maintenance cells go red once the Entry Date has passed and it isn't done.
            const late = await p.evaluate(() => { switchTab('turns'); TURN_ROWS.e2eLate = { unit: '1225', entry: ['2026-01-05'], maintDone: false, moveOut: ['2026-01-01'] }; renderTurnsBody(); const tr = document.querySelector('#turnsBody [data-id="e2eLate"]').closest('tr'); const r = [...tr.querySelectorAll('td.tn-m')].map(td => td.classList.contains('tn-late')); delete TURN_ROWS.e2eLate; renderTurnsBody(); return r; });
            assert.ok(late.length === 3 && late.every(Boolean), JSON.stringify(late));
            // Questions: commission totals by agent and dates.
            const qa = await p.evaluate(() => qaAnswerOne("What is Agent Justin Fox's total unit Commissions earned between August 2023 - November 2026").map(a => a.html.replace(/<[^>]+>/g, ' ')).join(' '));
            assert.match(qa, /Total commissions for\s+Justin Fox/); assert.match(qa, /\$\d/); assert.ok(!/242/.test(qa), qa.slice(0, 120));
            // Services: the main (first) Vendor type decides the vendor's place.
            await p.evaluate(() => { INFO_LISTS.services.rows = [{ id: 'sw', o: 1, t: 1, c: { business: 'Sherwin Example', kind: 'vendor', vtypes: ['flooring', 'paint'] } }, { id: 'zp', o: 2, t: 1, c: { business: 'Zed Paint', kind: 'vendor', vtypes: ['paint'] } }]; switchTab('services'); });
            assert.deepEqual(await p.$$eval('.svc-half[data-kind="vendor"] .svc-name', e => e.map(x => x.textContent)), ['Zed Paint', 'Sherwin Example']);
            await p.click('.svc-card[data-svc="sw"]'); await p.click('.svc-edit');
            await p.click('.svc-vtype-opt[data-vt="paint"] [data-vt-mv="-1"]'); await p.click('.svc-save'); await p.click('.svc-done');
            assert.deepEqual(await p.evaluate(() => INFO_LISTS.services.rows.find(r => r.id === 'sw').c.vtypes), ['paint', 'flooring']);
            assert.deepEqual(await p.$$eval('.svc-half[data-kind="vendor"] .svc-name', e => e.map(x => x.textContent)), ['Sherwin Example', 'Zed Paint']);
            // Events: a new event with a tagged vendor, a photo and a shopping list (printed as a PDF).
            await p.evaluate(() => { INFO_LISTS.events.rows = []; switchTab('events'); });
            await p.click('.ev-add');
            // Event vendors are their own list: "+ Add New Vendor" comes first, then vendors used on earlier events.
            assert.deepEqual(await p.$$eval('.ev-vend-add option:not([hidden])', e => e.map(o => o.textContent)), ['+ Add New Vendor']);
            await p.fill('[data-evf-f="title"]', 'E2E Cookie Swap');
            await p.evaluate(() => { window.__prompt = window.prompt; window.prompt = () => 'Zed Paint'; });
            await p.selectOption('.ev-vend-add', '__new');
            await p.evaluate(() => { window.prompt = window.__prompt; });
            const png = await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 300; c.height = 200; c.getContext('2d').fillRect(10, 10, 100, 100); return c.toDataURL('image/png').split(',')[1]; });
            await p.setInputFiles('.ev-img-up input', { name: 'pic.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }); await p.waitForTimeout(300);
            await p.click('[data-evf="additem"]'); await p.fill('.ev-shop-row:last-child [data-ev-s="item"]', 'Cookies');
            const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-evf="pdf"]')]);
            assert.equal(dl.suggestedFilename(), 'Shopping list - E2E Cookie Swap.pdf');
            await p.click('[data-evf="save"]'); await p.waitForTimeout(200);
            const ev = await p.evaluate(() => { const r = INFO_LISTS.events.rows.find(x => !x.del); return { title: r.c.title, vendors: r.c.vendors.map(v => v.name), imgs: r.c.images.length, inline: r.c.images.some(i => i.data), shop: r.c.shop.map(i => i.item) }; });
            assert.deepEqual(ev, { title: 'E2E Cookie Swap', vendors: ['Zed Paint'], imgs: 1, inline: false, shop: ['Cookies'] });
            assert.equal(await p.locator('.ev-chip:has-text("E2E Cookie Swap")').count(), 1, 'on the calendar');
            assert.match(await p.textContent('.ev-side'), /This Quarter[\s\S]*E2E Cookie Swap/);
            // A vendor used before is offered again in the next event's dropdown.
            await p.click('.ev-add');
            assert.deepEqual(await p.$$eval('.ev-vend-add option:not([hidden])', e => e.map(o => o.textContent)), ['+ Add New Vendor', 'Zed Paint']);
            await p.click('[data-evf="x"]');
            await p.evaluate(() => { INFO_LISTS.events.rows = []; INFO_LISTS.services.rows = []; });
        });

        await check('Dec 19 suggestions: Screen = Denied moves an applicant to the Denied tab; search rings the found document, guide and resident', async () => {
            const r = await p.evaluate(() => {
                const iso = d => d.toISOString().slice(0, 10), mi = iso(new Date(Date.now() + 3 * 864e5));
                RESIDENT_ROWS.e2eDen = { unit: '1308', first: 'Dena', last: 'Denied', moveInDate: mi, screen: 'Denied' };
                switchTab('residents'); resSubTab = 'active'; renderResidents();
                const inActive = !!document.querySelector('#residentsBody tr[data-row="e2eDen"]');
                document.querySelector('[data-res-subtab="denied"]').click();
                return { inActive, inDenied: !!document.querySelector('#residentsBody tr[data-row="e2eDen"]'), checkIn: resCheckInRows().some(x => x.id === 'e2eDen'), count: document.getElementById('resDeniedCount').textContent };
            });
            assert.deepEqual(r, { inActive: false, inDenied: true, checkIn: false, count: '(1)' });
            for (const [q, group, sel] of [['Trash Policies', 'Documents', '.docs-card.gs-spot, .fp-row.gs-spot'], ['Print Documents', 'How-To guides', '.howto-tile.gs-spot'], ['Dena Denied', 'Residents', 'tr.gs-spot[data-row="e2eDen"], .res-card.gs-spot']]) {
                await p.evaluate(() => switchTab('home'));
                await p.click('#gsBtn'); await p.fill('#gsInput', q); await p.waitForTimeout(200);
                const i = await p.evaluate(g => { const h = [...document.querySelectorAll('.gs-group')].find(x => x.textContent === g); return h && h.nextElementSibling.getAttribute('data-gs'); }, group);
                assert.ok(i != null, 'result for ' + q);
                await p.click(`[data-gs="${i}"] .gs-main`);
                await p.waitForSelector(sel, { timeout: 5000 });
            }
            await p.evaluate(() => { delete RESIDENT_ROWS.e2eDen; resSubTab = 'active'; });
        });

        await check('MMR file name "MMR - MM_DD_YYYY - REVE" with Copy; New Resident › Transfer marks the old Active row Transfer to the new unit', async () => {
            const name = await p.evaluate(() => { const d = document.getElementById('mmrDate'), old = d.value; d.value = '2026-12-20'; d.dispatchEvent(new Event('change')); const n = document.getElementById('mmrFileName').textContent; d.value = old; d.dispatchEvent(new Event('change')); return n; });
            assert.equal(name, 'MMR - 12_20_2026 - REVE');
            // Money in any style ("$2,179", "2537.00") reaches the file as numbers; "--" is no concession.
            const rows = await p.evaluate(() => {
                const ids = [mmrNewLeaseController.addRowWithData({ unit: '1339', leaseTerm: '15', marketRent: '2607', effectiveRent: '$2,179', concession: '$4,358' }),
                    mmrNewLeaseController.addRowWithData({ unit: '4246', leaseTerm: '15', marketRent: '3775', effectiveRent: '$3,299', concession: '--' })];
                const out = computeUnitLeasingDataRows().filter(x => x[0] === '1339' || x[0] === '4246').map(x => [x[0], x[8], x[9]]);
                const R = mmrNewLeaseController.getRows(); Object.keys(R).forEach(k => { if (['1339', '4246'].includes(R[k].unit)) delete R[k]; });
                return out;
            });
            assert.deepEqual(rows, [['1339', 2179, 4358], ['4246', 3299, '']]);
            await p.evaluate(() => { RESIDENT_ROWS.e2eOld = { unit: '1204', first: 'Pat', last: 'Mover', moveInDate: '2026-06-01', leaseTerm: '12', movedIn: true }; switchTab('residents'); resSubTab = 'active'; renderResidents(); });
            await p.click('#residentAddBtn');
            const cb = await p.$('.ac-transfer-cb');
            if (cb) { await cb.check(); await p.click('.ac-ok'); } else { await p.evaluate(() => { const id = residentAddRow({ agent: 'TRANSFER' }, 'unit'); RES_TRANSFER_PENDING.add(id); }); }
            const nid = await p.evaluate(() => [...RES_TRANSFER_PENDING][0]);
            assert.equal(await p.evaluate(id => RESIDENT_ROWS[id].agent, nid), 'TRANSFER');
            const row = `#residentsBody tr[data-row="${nid}"]`;
            await p.fill(row + ' [data-field="unit"]', '1310'); await p.fill(row + ' [data-field="first"]', 'pat'); await p.fill(row + ' [data-field="last"]', 'Mover');
            await p.waitForFunction(() => RESIDENT_ROWS.e2eOld.specialStatus === 'TRANSFER', null, { timeout: 5000 });
            assert.equal(await p.evaluate(() => RESIDENT_ROWS.e2eOld.statusDetail), '1310');
            assert.match(await p.textContent('.res-transfer-toast'), /Transfer to 1310/);
            await p.evaluate(id => { delete RESIDENT_ROWS.e2eOld; delete RESIDENT_ROWS[id]; renderResidents(); }, nid);
        });

        await check('Prospects: "Any layout, top floor preferred 1-Bed" suggests only top-floor 1-Beds, each with its reason', async () => {
            const r = await p.evaluate(() => {
                const keep = PRICING_SUMMARY; PRICING_SUMMARY = {};
                UNITS.forEach((u, i) => { if (i % 2) return; const n = Math.round(1500 + (+u.sqft) * 1.4); PRICING_SUMMARY[u.unit] = { available: 'Now', bestPrice: '$' + n, bestTerm: '15 Months', allTerms: { 15: n }, availableSortKey: Date.now() }; });
                const f = prospectParse('Any layout, top floor preferred 1-Bed'), m = prospectMatches(f);
                const out = { floors: f.floorsList, picks: m.picks.map(u => [byUnit[u].floor, prBeds(byUnit[u])]), why: m.ranked[0].why, others: m.others.length > 0, mtn: prospectParse('2 bed with mountain views').viewDirs, notGround: prospectParse('not on the ground floor').floorsList };
                PRICING_SUMMARY = keep; return out;
            });
            assert.deepEqual(r.floors, [4]);
            assert.ok(r.picks.length && r.picks.every(([fl, b]) => fl === '4' && b === 1), JSON.stringify(r.picks));
            assert.deepEqual(r.why, ['1-Bed', 'top floor (4th)']);
            assert.ok(r.others);
            assert.deepEqual(r.mtn, ['west']); assert.deepEqual(r.notGround, [2, 3, 4]);
        });

        await check('DOOR: the all-devices CSV keeps active devices; Battery Replacement (<= 20% + 1%/day, readings under 14 days), Sync Needed (14+ days); Turns links; DOOR Accounts under Passwords', async () => {
            const r = await p.evaluate(() => {
                const csv = 'Door Name,Product Type,Firmware Version,Firmware Upgrade Needed,Device Update Needed,Device Update Reason,Estimated Battery Percentage,Days Since Last Battery Reading,Connection Status,Connection Configuration\n'
                    + '1-348,C1,C 2.4.1,YES,YES,"GUEST ADDED, KEYCARD ACTIVATED",81,2,Offline,None\n4-424,C1,C 2.4.1,YES,NO,,29,9,Offline,None\n3-208,C1,C 2.3.1,NO,NO,,20,0,Offline,None\n'
                    + '1-217,C1,C 2.4.2,NO,YES,,28,21,Offline,None\n4-141,C1,C 2.4.2,NO,NO,,21,0,Offline,None\n'
                    + 'B1 Mailroom,R2,R2 5.1.8,YES,YES,GUEST ADDED,HARDWIRED,N/A,Offline,None\nzzz - OLD Package Room,R2,R2 3.0.1,YES,YES,,HARDWIRED,N/A,Offline,None\n-N/A-,C1,C 2.4.2,NO,YES,,85,797,Offline,None\nxxx - removed - 3301,C1,C 2.4.2,NO,YES,,91,703,Offline,None\n4-326 old,C1,C 2.4.2,NO,YES,,50,965,Offline,None\n';
                const keep = DOOR_UPD;
                DOOR_UPD = doorUpdParse(csv, 'test.csv');
                const out = { active: DOOR_UPD.active, fw: DOOR_UPD.devices.filter(d => d.fwNeeded).map(d => d.name), battery: doorBatteryList().map(d => d.name), sync: doorSyncList().map(d => d.name + (doorMayBeLow(d) ? '*' : '')),
                    bldgFloor: ['4-424', 'B1 Mailroom'].map(n => { const d = DOOR_UPD.devices.find(x => x.name === n); return doorDevBldg(d) + '/' + doorDevFloor(d); }) };
                const kp = PRICING_SUMMARY['1348']; PRICING_SUMMARY['1348'] = { available: 'Now', bestPrice: '$2,000', allTerms: {}, availableSortKey: Date.now() - 864e5 };
                switchTab('turns'); renderDoorUpdates();
                out.links = [...document.querySelectorAll('#dupList [data-dup-go]')].map(x => x.textContent.replace(/\s+/g, ''));
                switchTab('door');
                out.cards = [document.querySelectorAll('#doorBatCard .dc-row').length, document.querySelectorAll('#doorSyncCard .dc-row').length];
                if (kp) PRICING_SUMMARY['1348'] = kp; else delete PRICING_SUMMARY['1348'];
                DOOR_UPD = keep; doorRenderAll();
                out.nav = [...document.querySelectorAll('#navRow2 .top-tab[data-group="property"]')].map(x => x.textContent.trim());
                switchTab('admin'); adminSelect('door');
                out.acc = [adminSubTab, !!document.querySelector('[data-admin-subtab="door"]'), getComputedStyle(document.getElementById('doorAccWrap')).display !== 'none', document.getElementById('doorAccWrap').contains(document.getElementById('infoPanel-door'))];
                return out;
            });
            assert.equal(r.active, 6);
            assert.deepEqual(r.fw, ['1-348', '4-424', 'B1 Mailroom']);
            assert.deepEqual(r.battery, ['3-208', '4-424'], '20% today and 29% after 9 days are on the line; 21% today is fine');
            assert.deepEqual(r.sync, ['1-217*']);
            assert.deepEqual(r.bldgFloor, ['4/4', '1/']);
            assert.deepEqual(r.links, ['UpdateNow1', 'Upcoming0', 'NotAvailable1', 'CommonDoors1', 'BatteryReplacement2', 'SyncNeeded1']);
            assert.deepEqual(r.cards, [2, 1]);
            assert.deepEqual(r.nav.slice(2, 5), ['Info', 'DOOR', 'Events']);
            assert.deepEqual(r.acc, ['passwords', false, true, true]);
        });

        await check('Prospects: Upload list adds new prospects as cards and merges people already listed; email has a Copy button', async () => {
            const r = await p.evaluate(() => {
                const keep = PROSPECT_ROWS; PROSPECT_ROWS = { e2eKeep: { name: 'Jo Example', email: 'jo@example.com', phone: '303-555-0101', notes: 'Called', units: ['1204'], sent: '2026-12-01', created: '2026-12-01' } };
                const rows = [{ 'Prospect Name': 'Jo Example', '# of Beds': '2', Floorplan: 'B5', Timeline: 'Jan-27', Notes: 'Mountain views. [Report: 12/20/26 over 30 days]' },
                    { 'Prospect Name': 'New Person', '# of Beds': '1 or Studio', Floorplan: '', Timeline: 'Feb-27', Notes: 'Top floor. [Report: 12/13/26 over 30 days]' },
                    { 'Prospect Name': '', '# of Beds': '1', Floorplan: '', Timeline: '', Notes: '' }];
                const a = prImportRows(rows), b = prImportRows(rows);
                switchTab('prospects'); prListRender();
                const jo = PROSPECT_ROWS.e2eKeep, np = Object.values(PROSPECT_ROWS).find(x => x.name === 'New Person');
                const out = { a, b, jo: [jo.email, jo.phone, jo.beds, jo.floorplan, jo.notes, jo.units.join()], np: [np.beds, np.moveIn, np.created],
                    cards: document.querySelectorAll('#prListBox .prl-card').length, table: document.querySelectorAll('#prListBox table').length, copy: document.querySelectorAll('#prListBox [data-prl-copy]').length,
                    order: [...document.querySelectorAll('#prListBox .prl-card .prl-info')].map(x => x.textContent).join('|').search(/Units sent[\s\S]*Date sent/) >= 0 };
                PROSPECT_ROWS = keep; prListRender();
                return out;
            });
            assert.deepEqual([r.a.added, r.a.merged, r.a.skipped], [1, 1, 1]);
            assert.deepEqual([r.b.added, r.b.merged, r.b.same], [0, 0, 2], 'the same file again changes nothing');
            assert.deepEqual(r.jo, ['jo@example.com', '303-555-0101', '2', 'B5', 'Called \u00b7 Mountain views. [Report: 12/20/26 over 30 days]', '1204']);
            assert.deepEqual(r.np, ['1 or Studio', 'Feb-27', '2026-12-13']);
            assert.ok(r.cards === 2 && r.table === 0 && r.copy === 1 && r.order, JSON.stringify(r));
        });

        await check('Prospects: filter by beds, timeline and search; sort by move-in', async () => {
            const r = await p.evaluate(() => {
                const keep = PROSPECT_ROWS, kf = Object.assign({}, PRL_F);
                PROSPECT_ROWS = { a: { name: 'Al One', beds: '1', moveIn: 'Jan-27', notes: 'likes A3', created: '2026-12-01' }, b: { name: 'Bo Two', beds: '2 or 3', moveIn: 'Immediate', created: '2026-12-02' },
                    c: { name: 'Cy Both', beds: '1 or 2', moveIn: 'End of October or early November 2026', created: '2026-12-03' }, d: { name: 'Di Studio', beds: 'Studio', moveIn: 'Flexible', created: '2026-12-04' } };
                Object.assign(PRL_F, { q: '', beds: [1], when: '', agent: '', status: '', sort: 'movein' });
                switchTab('prospects'); prListRender();
                const names = () => [...document.querySelectorAll('#prListBox .prl-name b')].map(x => x.textContent);
                const out = { oneBedByMoveIn: names(), whens: ['a', 'b', 'c', 'd'].map(k => prlWhen(PROSPECT_ROWS[k]).key) };
                PRL_F.when = '2027-01'; prListRender(); out.jan = names(); out.shown = document.querySelector('#prListTools .prl-shown').textContent;
                Object.assign(PRL_F, { beds: [], when: '', q: 'a3' }); prListRender(); out.search = names();
                PROSPECT_ROWS = keep; Object.assign(PRL_F, kf); prListRender();
                return out;
            });
            assert.deepEqual(r.oneBedByMoveIn, ['Cy Both', 'Al One']);
            assert.deepEqual(r.whens, ['2027-01', 'now', '2026-10', 'flex']);
            assert.deepEqual(r.jan, ['Al One']); assert.equal(r.shown, 'Showing 1 of 4');
            assert.deepEqual(r.search, ['Al One']);
        });

        await check('Residents: a Term of 11 months or less fills Promo with "--" (promos need 12+ months)', async () => {
            const r = await p.evaluate(async () => {
                RESIDENT_ROWS.e2eShort = { unit: '1204', first: 'Short', last: 'Term', moveInDate: '2027-01-10', leaseTerm: '6', promo: '' };
                RESIDENT_ROWS.e2eKeep = { unit: '1206', first: 'Keep', last: 'Promo', moveInDate: '2027-01-10', leaseTerm: '3', promo: '$500.00' };
                switchTab('residents'); resSubTab = 'active'; renderResidents(); await new Promise(x => setTimeout(x, 500));
                const out = [RESIDENT_ROWS.e2eShort.promo, RESIDENT_ROWS.e2eKeep.promo];
                delete RESIDENT_ROWS.e2eShort; delete RESIDENT_ROWS.e2eKeep; renderResidents();
                return out;
            });
            assert.deepEqual(r, ['--', '$500.00']);
        });

        await check('Tour: pages spread evenly (7 = 3+2+2) and Each downloads one file per unit', async () => {
            assert.equal(await p.evaluate(() => flyerChunks([1, 2, 3, 4, 5, 6, 7]).map(c => c.length).join('+')), '3+2+2');
            assert.equal(await p.evaluate(() => flyerChunks([1, 2, 3, 4]).map(c => c.length).join('+')), '2+2');
            const units = await p.evaluate(() => { switchTab('tour'); const us = UNITS.filter(u => byUnit[u.unit]).slice(0, 3).map(u => u.unit); selectUnit(us[0]); selectedUnits.length = 0; us.forEach(u => selectedUnits.push(u)); TOUR_SETUP = null; renderPreview(); return us; });
            await p.waitForTimeout(500);
            await p.click('#exportEachBtn'); await p.waitForTimeout(150);
            assert.ok(await p.isVisible('#exportEachMenu'), 'menu opens');
            const names = []; const onDl = d => names.push(d.suggestedFilename()); p.on('download', onDl);
            await p.click('[data-each="pdf"]');
            await p.waitForFunction(() => document.querySelector('#exportEachBtn .ibtn-lbl').textContent === 'Each', null, { timeout: 60000 }); await p.waitForTimeout(500);
            p.off('download', onDl);
            assert.deepEqual(names.sort(), units.map(u => `apt-${u}-pamphlet.pdf`).sort());
        });

        // ---- Concession wording ----
        await check('Concession: plain wording qualifies the right units (e.g. vacant one-bed units)', async () => {
            const r = await p.evaluate(() => {
                const units = UNITS.filter(u => byUnit[u.unit]);
                const ones = units.filter(u => unitTypeCategoryPH(u) === '1-Bed'), twos = units.filter(u => unitTypeCategoryPH(u) === '2-Bed');
                const keep = {}; [ones[0], ones[1], twos[0]].forEach(u => { keep[u.unit] = PRICING_SUMMARY[u.unit]; PRICING_SUMMARY[u.unit] = Object.assign({}, PRICING_SUMMARY[u.unit], { available: 'Immediate' }); });
                const hits = q => units.filter(u => unitMatchesConcessionQualifier(u, q)).map(u => u.unit).sort().join(',');
                const saved = CONCESSION_SETTINGS;
                CONCESSION_SETTINGS = { terms: '6-weeks free on vacant one-bed units or 4-weeks free on all else', notes: '', rules: [{ weeks: '', qualifier: '' }, { weeks: '', qualifier: '' }, { weeks: '', qualifier: '' }] };
                const out = {
                    vacantOne: hits('vacant one-bed units'), vacant1: hits('Vacant 1 Bedrooms'), want: [ones[0].unit, ones[1].unit].sort().join(','),
                    oneBed: hits('one bed').split(',').length === ones.length, catchAll: hits('everything else').split(',').length === units.length,
                    fromTerms: concessionRulesFromTerms(CONCESSION_SETTINGS.terms).map(x => x.weeks + ':' + x.qualifier),
                    vacantOneWeeks: (findMatchingConcessionRule(ones[0]) || {}).weeks, twoWeeks: (findMatchingConcessionRule(twos[0]) || {}).weeks
                };
                CONCESSION_SETTINGS = saved;
                Object.keys(keep).forEach(k => { if (keep[k]) PRICING_SUMMARY[k] = keep[k]; else delete PRICING_SUMMARY[k]; });
                return out;
            });
            assert.equal(r.vacantOne, r.want); assert.equal(r.vacant1, r.want);
            assert.ok(r.oneBed && r.catchAll);
            assert.deepEqual(r.fromTerms, ['6:vacant 1-bed units', '4:all else']);
            assert.equal(r.vacantOneWeeks, '6', 'an available 1-bed gets 6 weeks'); assert.equal(r.twoWeeks, '4', 'a vacant 2-bed falls to all else');
        });

        // ---- How-To links ----
        await check('How-To: page names in a guide link to their pages, sub-tabs and sections', async () => {
            const openGuide = async id => { await p.evaluate(id => { switchTab('howto'); showHowToDetail(id); }, id); await p.waitForTimeout(300); };
            const clickLink = async text => { await p.locator('#howtoDetailSteps a.howto-link', { hasText: text }).first().click(); await p.waitForTimeout(500); };
            await openGuide('builtin-lockers');
            assert.ok(await p.locator('#howtoDetailSteps a.howto-link', { hasText: 'Admin' }).count() >= 1, 'Admin is a link');
            await clickLink('Storage Lockers');
            assert.equal(await activePanel(p), 'tab-admin');
            assert.ok(await p.isVisible('#lockersList'), 'Storage Lockers open');
            await openGuide('builtin-commissions');
            await clickLink('Commissions');
            assert.equal(await activePanel(p), 'tab-reports');
            assert.ok(await p.isVisible('#adminPanel-commissions'), 'Commissions sub-tab open');
            await openGuide('builtin-offline');
            await clickLink('Offline Use');
            assert.equal(await activePanel(p), 'tab-settings');
            await openGuide('builtin-info-tables');
            await clickLink('Garden Beds');
            assert.ok(await p.isVisible('#infoPanel-garden'), 'Garden Beds table open');
        });

        await check('Tour: Custom Map picks across floors, Print front/back and 3 pamphlets on a landscape page', async () => {
            await p.evaluate(() => { localStorage.removeItem('reve-tour-custom-map'); CMAP = null; switchTab('tour'); selectedUnits.length = 0; ['1429', '1435', '1335'].forEach(u => selectedUnits.push(u)); currentUnit = '1429'; renderPreview(); });
            await p.waitForTimeout(500);
            await p.click('#cmapBtn'); await p.waitForTimeout(200);
            assert.equal(await p.locator('.cmap-chip').count(), 3, 'pamphlet units picked to start');
            assert.equal(await p.$eval('#cmapFloors .active', e => e.textContent), '4', 'shows the floor most of them are on');
            assert.equal(await p.$$eval('#cmapMap .sitemap-unit-box.available', e => e.length), 2, 'two in orange on the 4th floor');
            assert.match(await p.$eval('#cmapMap .cmap-other', e => e.textContent), /1335 . Available on 3rd floor/);
            assert.ok(await p.$('#cmapMap .cmap-compass'), 'compass on the map');
            assert.equal(await p.inputValue('#cmapTitle'), '3rd & 4th Floors \u00b7 1-Bed Apartments');
            const box = await p.evaluate(() => { const m = document.getElementById('cmapMap').getBoundingClientRect(), f = document.querySelector('.cmap-foot').getBoundingClientRect(); return { h: m.height, fits: f.bottom <= innerHeight }; });
            assert.ok(box.h > 200 && box.fits, 'map and buttons fit the window');
            const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-cmap="save-print"]')]);
            assert.match(dl.suggestedFilename(), /front-back-printable\.pdf$/);
            const fb = fs.readFileSync(await dl.path()).toString('latin1');
            assert.equal((fb.match(/\/Type\s*\/Page[^s]/g) || []).length, 2, 'front + back');
            const pages = await p.evaluate(async () => { const pdf = await buildFlyerPdf(['1429', '1435', '1335', '1443'], true); pdf.setPage(1); const w1 = pdf.internal.pageSize.getWidth(); pdf.setPage(2); return [pdf.getNumberOfPages(), w1, pdf.internal.pageSize.getWidth()]; });
            assert.deepEqual(pages, [2, 792, 792], '4 units spread 2 + 2, both landscape');
            await p.evaluate(() => { CMAP.use = 'email'; });
            assert.match(await p.evaluate(async () => (await cmapEmailFile()).name), /^Map - .*\.png$/);
            await p.evaluate(() => { localStorage.removeItem('reve-tour-custom-map'); CMAP = null; cmapRenderCard(); });
        });

        await check('Tour: a Custom Map is saved with its person in Today\'s Tours and leaves with Done', async () => {
            await p.evaluate(() => { TOURS.list.push({ id: 'e2etour', name: 'Pat Example' }); toursSave(); renderTourBar(); tourEnter('e2etour');
                selectUnit('1429'); });
            await p.waitForTimeout(400);
            await p.evaluate(() => { if (!selectedUnits.includes('1435')) selectedUnits.push('1435'); renderPreview(); tourSaveActive(); });
            await p.waitForTimeout(400);
            await p.click('#cmapBtn'); await p.waitForTimeout(200);
            await p.click('[data-cmap="save-email"]'); await p.waitForTimeout(300);
            assert.match(await p.textContent('#cmapMount .cmap-preview-bar'), /Saved with Pat Example/);
            await p.click('#ttExit'); await p.waitForTimeout(400);
            assert.equal(await p.locator('#cmapMount .cmap-preview').count(), 0, 'Done removes the map from the regular Tour page');
            assert.equal(await p.evaluate(() => CMAP), null);
            await p.evaluate(() => tourEnter('e2etour')); await p.waitForTimeout(400);
            assert.equal(await p.locator('#cmapMount .cmap-preview').count(), 1, 'Edit Tour brings it back');
            const saved = await p.evaluate(() => JSON.parse(localStorage.getItem(TOURS_KEY)).list.find(x => x.id === 'e2etour').customMap);
            assert.deepEqual(saved && saved.units, ['1429', '1435'], 'kept with the tour on this device');
            await p.evaluate(() => { tourExit(); TOURS.list = TOURS.list.filter(x => x.id !== 'e2etour'); toursSave(); renderTourBar(); });
        });

        // ---- DOOR Devices ----
        await check('DOOR Devices: Device identifier finds the reader in a wider photo', async () => {
            // Made-up pictures: a black round reader on a pale wall, drawn twice.
            const box = await p.evaluate(async () => {
                const pic = (w, h, draw) => new Promise(res => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); draw(g); const im = new Image(); im.onload = () => res(im); im.src = c.toDataURL('image/png'); });
                const wall = (g, w, h) => { g.fillStyle = '#cfc8bb'; g.fillRect(0, 0, w, h); g.fillStyle = '#b9b1a3'; for (let y = 0; y < h; y += h / 9) g.fillRect(0, y, w, 2); };
                const reader = (g, x, y, r) => { g.fillStyle = '#151515'; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); g.fillRect(x - r, y, r * 2, r * 1.3); };
                const close = await pic(300, 400, g => { wall(g, 300, 400); reader(g, 150, 180, 50); });
                const wide = await pic(900, 1200, g => { wall(g, 900, 1200); g.fillStyle = '#2b2b2b'; g.fillRect(500, 300, 220, 700); reader(g, 300, 520, 12); });
                return doorIdentify(wide, close);
            });
            assert.ok(box && !box.miss, 'found');
            // The reader is at (300, 520) of 900x1200: its spot in the box matches the close-up (150/300, 180/400).
            assert.ok(Math.abs(box.x + box.w * 0.5 - 300 / 900) < 0.03 && Math.abs(box.y + box.h * 0.45 - 520 / 1200) < 0.03, JSON.stringify(box));
            assert.ok(Math.abs(box.w - (12 / 50) * (300 / 900)) < 0.03, 'sized by the two readers: ' + box.w);
        });
        await check('DOOR Devices: still-needed PDF downloads (one page)', async () => {
            await p.evaluate(() => switchTab('media')); await p.waitForTimeout(300);
            await p.click('[data-sitemap-floor="doors"]'); await p.waitForTimeout(400);
            const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#doorNeededPdfBtn')]);
            assert.match(dl.suggestedFilename(), /^DOOR photos still needed .*\.pdf$/);
            const buf = fs.readFileSync(await dl.path());
            assert.equal((buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length, 1, 'one page');
        });

        await check('Availability: months scroll continuously; ‹ › scroll to the next month; pamphlets show Quote Valid Until', async () => {
            await p.evaluate(() => { switchTab('availability'); });
            await p.waitForTimeout(400);
            const a = await p.evaluate(() => ({ months: [...document.querySelectorAll('#calGrid .cal-month')].map(x => x.dataset.month), label: document.getElementById('calMonthLabel').textContent }));
            assert.ok(a.months.length >= 3, 'several months in one scroll: ' + a.months);
            await p.click('#calNextBtn'); await p.waitForTimeout(900);
            const b = await p.evaluate(() => document.getElementById('calMonthLabel').textContent);
            assert.notEqual(b, a.label, 'label follows the next month');
            assert.equal(await p.evaluate(() => document.querySelectorAll('#calGrid .cal-month').length), a.months.length, 'still one continuous list');
            await p.evaluate(() => { window.scrollTo(0, 0); switchTab('tour'); selectUnit('1225'); });
            await p.waitForTimeout(600);
            const q = await p.evaluate(() => { const r = [...document.querySelectorAll('.flyer-card tr')].find(t => /Quote Valid Until/.test(t.textContent)); return r ? r.textContent.replace(/\s+/g, ' ').trim() : ''; });
            assert.match(q, /Quote Valid Until: \w{3}, \w{3} \d+, \d+:00 (AM|PM)/);
            assert.equal(await p.evaluate(() => quoteValidUntilText(new Date('2026-12-11T09:27:00'))), 'Sun, Dec 13, 10:00 AM', 'rounds up to the hour, plus 48 hours');
        });

        await check('Apply links: each apartment links to its own SecureCafe unit with its move-in date', async () => {
            const r = await p.evaluate(() => {
                const d = new Date(PRICING_SUMMARY['1225'].availableSortKey);
                return { a: applyLinkForUnit(byUnit['1225']), want: `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`, off: applyLinkForUnit(byUnit['1203']), missing: applyLinkForUnit(byUnit['1101']), old1101: APPLY_LINK_MAP['1101'],
                    flyer: (switchTab('tour'), selectUnit('1225'), document.querySelector('.flyer-card .btn-apply').getAttribute('href')) };
            });
            assert.match(r.a, /FloorPlanID=3938390&UnitID=29276259&header=1&MoveInDate=/, r.a);
            assert.ok(r.a.endsWith('MoveInDate=' + r.want), 'available date from the pricing sheet');
            assert.match(r.off, /UnitID=29276225&header=1$/, 'not on the sheet: own link, no date');
            assert.equal(r.missing, r.old1101, 'units not in the feed keep their old link');
            assert.equal(r.flyer, r.a.replace(/&/g, '&'), 'the pamphlet uses it');
        });

        await check('Prospect links: picks, filters and an optional greeting, in the link box, saved rows and emails', async () => {
            const r = await p.evaluate(() => {
                const dec = url => { const code = url.split('#p=')[1], key = new TextEncoder().encode(PROSPECT_LINK_KEY); const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/')); return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c, i) => c.charCodeAt(0) ^ key[i % key.length]))); };
                const base = { name: 'Mary Ann Lee', units: ['1239', '9999', '1308'], bedsList: [1], moveIn: '2027-02-01', max: 2600, term: 12 };
                const plain = prospectLinkUrl(base), named = prospectLinkUrl(Object.assign({}, base, { greet: true }));
                const tour = etFill(ET_BUILTIN.find(b => b.id === 'tour').body, { name: 'Mary', prospectLinkLine: prospectLinkLine(named) });
                const noLink = etFill(ET_BUILTIN.find(b => b.id === 'tour').body, { name: 'Mary' });
                const row = prospectLinkFromRow({ name: 'Bo Example', units: ['1204'], beds: 'Studio or 1', rent: '$2,450', moveIn: '3/15/2027', details: '1 bath \u00b7 12-month lease' });
                return { plain: dec(plain), named: dec(named), url: plain, html: etTextToHtml(tour), noLink: !/Available Apartments/.test(noLink), row };
            });
            assert.ok(r.url.startsWith('https://reveboulder.github.io/prospect/#p='), r.url);
            assert.deepEqual(r.plain, { v: 1, a: ['1239', '1308'], b: [1], mi: '2027-02-01', mx: 2600, t: 12 }, 'no name unless greeting is ticked; unknown units dropped');
            assert.equal(r.named.n, 'Mary');
            assert.match(r.html, /<a href="https:\/\/reveboulder\.github\.io\/prospect\/#p=[A-Za-z0-9_-]+">Available Apartments<\/a>/);
            assert.ok(r.noLink, 'no link line when not included');
            assert.deepEqual([r.row.bedsList, r.row.max, r.row.term, r.row.moveIn], [[0, 1], 2450, 12, '2027-03-15']);
            // The link box: greeting checkbox changes the link.
            await p.evaluate(() => prospectLinkBox({ name: 'Mary Ann', units: ['1239'] }));
            const a = await p.inputValue('#resLinkPop .rlp-url');
            await p.check('#resLinkPop [data-plk-greet]');
            const b = await p.inputValue('#resLinkPop .rlp-url');
            assert.notEqual(a, b, 'greeting changes the link');
            assert.equal(await p.getAttribute('#resLinkPop [data-rlp="open"]', 'href'), b);
            await p.click('#resLinkPop [data-rlp="close"]');
        });

        await check('Tour: Link makes a prospect link from the added units and the filters (a name can be typed; Today\'s Tours uses the tour\'s)', async () => {
            await p.evaluate(() => { switchTab('tour'); });
            await p.evaluate(() => { selectedUnits = ['1225', '1332']; currentUnit = '1225'; activeTypeFilter = ['1-Bed', 'Townhome']; activeFloorFilter = ['2']; activeBldgFilter = []; document.getElementById('priceMax').value = '3,000'; document.getElementById('sqftMin').value = '700'; document.getElementById('moveInDateFilterInput').value = '2027-02-01'; document.getElementById('prospectLinkBtn').disabled = false; });
            await p.click('#prospectLinkBtn');
            const dec = () => p.evaluate(() => { const url = document.querySelector('#resLinkPop .rlp-url').value, code = url.split('#p=')[1], key = new TextEncoder().encode(PROSPECT_LINK_KEY); const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/')); return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c, i) => c.charCodeAt(0) ^ key[i % key.length]))); });
            assert.deepEqual(await dec(), { v: 1, a: ['1225', '1332'], b: [1], mi: '2027-02-01', mx: 3000, fl: '2', sq: 700 });
            assert.ok(await p.isDisabled('#resLinkPop [data-plk-greet]'), 'no name yet');
            await p.fill('#resLinkPop [data-plk-name]', 'Jamie');
            assert.equal((await dec()).n, 'Jamie', 'typed name greets');
            await p.uncheck('#resLinkPop [data-plk-greet]');
            assert.equal((await dec()).n, undefined, 'unticked: no name');
            await p.click('#resLinkPop [data-rlp="close"]');
            const tourName = await p.evaluate(() => { TOURS.list.push({ id: 'e2elinktour', name: 'Robin Tour', units: ['1225'] }); toursSave(); tourEnter('e2elinktour'); selectedUnits = ['1225']; const d = prospectLinkFromTour(); tourExit(); TOURS.list = TOURS.list.filter(x => x.id !== 'e2elinktour'); toursSave(); renderTourBar(); activeTypeFilter = []; activeFloorFilter = []; ['priceMax', 'sqftMin', 'moveInDateFilterInput'].forEach(id => { document.getElementById(id).value = ''; }); return d.name; });
            assert.equal(tourName, 'Robin Tour');
        });

        // ---- Prospect site: today's pricing is published on upload ----
        await check('Prospect site: the pricing snapshot is published to GitHub with the key, and confirmed', async () => {
            const r = await p.evaluate(async () => {
                const calls = [], realFetch = window.fetch, mode = APP_MODE, key = PROSPECT_PUB, meta = PRICING_META, sum = PRICING_SUMMARY;
                try {
                    PRICING_SUMMARY = buildSamplePricingSummary(); PRICING_META = { uploadedAt: '2026-12-11T16:05:00.000Z' };
                    APP_MODE = 'live';
                    // No key: nothing is sent, and the note says how to set it up.
                    PROSPECT_PUB = { token: '', t: 0 };
                    const none = await prospectPublish(true);
                    const noneNote = document.getElementById('prospectPublishNote').textContent;
                    // With a key: GitHub (stood in for here) gets the file.
                    PROSPECT_PUB = { token: 'test-key', t: 1 };
                    window.fetch = async (url, o) => { calls.push({ url, method: (o && o.method) || 'GET', auth: o && o.headers && o.headers.Authorization, body: o && o.body ? JSON.parse(o.body) : null }); return o && o.method === 'PUT' ? new Response('{}', { status: 200 }) : new Response(JSON.stringify({ sha: 'abc' }), { status: 200 }); };
                    const ok = await prospectPublish(true);
                    const dialog = document.querySelector('.door-dialog') ? document.querySelector('.door-dialog').innerText : '';
                    if (document.querySelector('.door-dialog button[type=submit]')) document.querySelector('.door-dialog button[type=submit]').click();
                    const put = calls.find(c => c.method === 'PUT');
                    const snap = put ? JSON.parse(decodeURIComponent(escape(atob(put.body.content)))) : null;
                    // A refused key says so.
                    window.fetch = async () => new Response('{}', { status: 401 });
                    const bad = await prospectPublish(true);
                    const badNote = document.getElementById('prospectPublishNote').textContent;
                    return { none, noneNote, ok, calls: calls.map(c => c.method + ' ' + c.url + ' ' + c.auth), sha: put && put.body.sha, msg: put && put.body.message, snap, dialog, bad, badNote };
                } finally { window.fetch = realFetch; APP_MODE = mode; PROSPECT_PUB = key; PRICING_META = meta; PRICING_SUMMARY = sum; }
            });
            assert.equal(r.none.ok, false); assert.match(r.noneNote, /Admin › Settings › Prospect Site/);
            assert.equal(r.ok.ok, true, JSON.stringify(r));
            assert.deepEqual(r.calls, ['GET https://api.github.com/repos/reveboulder/prospect/contents/pricing.json Bearer test-key', 'PUT https://api.github.com/repos/reveboulder/prospect/contents/pricing.json Bearer test-key']);
            assert.equal(r.sha, 'abc', 'replaces the current file');
            assert.match(r.msg, /^Pricing as of /);
            assert.equal(r.snap.v, 1); assert.equal(r.snap.asOf, '2026-12-11T16:05:00.000Z', 'asOf is the upload time');
            const u = Object.values(r.snap.units)[0];
            assert.ok(u.best && u.best.price > 0 && u.terms['12'] > 0 && /^\d{4}-\d{2}-\d{2}$/.test(u.date), JSON.stringify(u));
            assert.ok(!JSON.stringify(r.snap).match(/commission|mailbox|yardi|first|last|email/i), 'no private fields');
            assert.match(r.dialog, /Prospect site published[\s\S]*pricing as of/);
            assert.equal(r.bad.ok, false); assert.match(r.badNote, /publish key was refused/);
        });

        await check('Prospect site: the Owner sets the publish key in Admin › Settings › Prospect Site', async () => {
            await p.evaluate(() => { document.getElementById('prospectSettingsToggle').scrollIntoView(); document.getElementById('prospectSettingsToggle').click(); });
            await p.waitForTimeout(200);
            assert.ok(await p.locator('#prospectSettingsBody #prospectKeyInput').count() === 1, 'key field for the Owner');
            assert.match(await p.textContent('#prospectSettingsBody'), /48 hours/);
            await p.evaluate(() => document.getElementById('prospectSettingsToggle').click());
        });

        // ---- Residents: personal Resident Guide link ----
        await check('Residents: Resident link shows a link to send, one per resident, with the name and unit in a code', async () => {
            await p.evaluate(() => {
                RESIDENT_ROWS.e2elink = { unit: '1435', first: 'Mary Ann', last: 'Lee', moveInDate: '2026-12-21', leaseTerm: 12 };
                RESIDENT_ROWS.e2elink2 = { unit: '1204', first: 'Sam', last: 'Ortiz', moveInDate: '2026-12-22', leaseTerm: 12 };
                switchTab('residents'); renderResidentsBody();
            });
            await p.click('#residentsBody tr[data-row="e2elink"] .res-link-btn');
            assert.ok(await p.isVisible('#resLinkPop .rlp-url'), 'link box shows');
            const url = await p.inputValue('#resLinkPop .rlp-url');
            assert.equal(await p.getAttribute('#resLinkPop [data-rlp="open"]', 'href'), url, 'Open uses the same link');
            if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
            const got = await p.evaluate(url => {
                const code = url.split('#k=')[1], key = new TextEncoder().encode(RES_LINK_KEY);
                const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
                const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c, i) => c.charCodeAt(0) ^ key[i % key.length])));
                return { data, plain: /Mary|1435/.test(url), same: residentLinkUrl(RESIDENT_ROWS.e2elink, 'e2elink') === url, other: residentLinkUrl(RESIDENT_ROWS.e2elink2, 'e2elink2') };
            }, url);
            assert.ok(url.startsWith('https://reveboulder.github.io/resident/#k='), url);
            assert.equal(got.data.n, 'Mary Ann'); assert.equal(got.data.u, '1435'); assert.equal(got.data.f, 4);
            assert.ok(Array.isArray(got.data.p) && got.data.p.length >= 4, 'carries the unit outline');
            assert.ok(!got.plain, 'name and unit are not plain text in the link');
            assert.equal(got.data.a, '3000 Pearl Parkway'); assert.ok(got.data.mb, 'mailbox'); assert.ok(got.data.im && got.data.sq, 'floor plan image and size');
            assert.deepEqual(got.data.rq, ['lease', 'ins', 'pay'], 'open move-in requirements'); assert.equal(got.data.mi, '2026-12-21');
            const mail = await p.evaluate(() => {
                RESIDENT_ROWS.e2elink.lease = '\u2191'; RESIDENT_ROWS.e2elink.insurance = true; RESIDENT_ROWS.e2elink.miPayment = true;
                const line = resCheckInLinkLine(RESIDENT_ROWS.e2elink, 'e2elink');
                const t = ET_BUILTIN.find(b => b.id === 'checkin');
                const filled = etFill(t.body, { name: 'Mary Ann', unit: '1435', residentLinkLine: line });
                return { html: etTextToHtml(filled), plain: etPlainLinks(filled), done: JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(residentLinkUrl(RESIDENT_ROWS.e2elink, 'e2elink').split('#k=')[1].replace(/-/g, '+').replace(/_/g, '/')), (c, i) => c.charCodeAt(0) ^ new TextEncoder().encode(RES_LINK_KEY)[i % RES_LINK_KEY.length]))).rq };
            });
            assert.match(mail.html, /<a href="https:\/\/reveboulder\.github\.io\/resident\/#k=[A-Za-z0-9_-]+">Resident Information Website<\/a>/, 'email has the named link');
            assert.match(mail.plain, /Resident Information Website: https:\/\/reveboulder\.github\.io\/resident\/#k=/, 'plain-text copy shows the address');
            assert.deepEqual(mail.done, [], 'all requirements done (the site shows them as complete)');
            assert.ok(got.same, 'the same resident always gets the same link');
            assert.notEqual(got.other, url, 'another resident gets another link');
            await p.click('#resLinkPop [data-rlp="close"]');
            assert.equal(await p.locator('#resLinkPop').count(), 0, 'Close removes it');
            await p.evaluate(() => { delete RESIDENT_ROWS.e2elink; delete RESIDENT_ROWS.e2elink2; renderResidentsBody(); });
        });

        // ---- Phones ----
        const phone = await open({ ...devices['iPhone 13'] }, { authenticator: true });
        await check('Phone: top row fits, Residents shows cards', async () => {
            const right = await phone.evaluate(() => document.querySelector('.nav-group[data-group="admin"]').getBoundingClientRect().right);
            assert.ok(right <= 390 + 1, 'Admin within the screen');
            await phone.evaluate(() => { RESIDENT_ROWS.e2e1 = { unit: '1225', first: 'Ana', last: 'Cruz', moveInDate: '2026-12-20', leaseTerm: 12 }; switchTab('residents'); });
            await phone.waitForTimeout(300);
            assert.ok(await phone.locator('.res-card').count() >= 1);
            assert.ok(!(await phone.isVisible('#residentsTable')));
            await phone.click('.res-card[data-res-card="e2e1"] .rc-head'); await phone.waitForTimeout(200);
            assert.ok(await phone.isVisible('.res-card[data-res-card="e2e1"] .res-link-btn'), 'Resident link on the open card');
        });
        await check('Phone: Face ID option offered after a password sign-in', async () => {
            await phone.evaluate(() => { localStorage.removeItem('reve-agent-session'); });
            await phone.reload(); await phone.waitForTimeout(1500);
            await phone.selectOption('#agentGateSelect', 'Justin Fox'); await phone.click('#agentGateNext');
            assert.ok(await phone.isVisible('#agentGatePk .agpk-pkopt'));
        });
    } catch (e) {
        results.push(['FAIL', 'run', e.message]);
    } finally {
        await browser.close();
        server.close();
    }
    if (errors.length) results.push(['FAIL', 'page errors', errors.slice(0, 3).join(' | ')]);
    results.forEach(r => console.log(r[0] === 'ok' ? '  ok  ' : '  FAIL', r[1], r[2] ? '— ' + r[2] : ''));
    const failed = results.filter(r => r[0] !== 'ok').length;
    console.log(failed ? `app e2e: ${failed} failed` : `app e2e: all ${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
})();
