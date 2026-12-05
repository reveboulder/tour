/* REVE Office: Admin › Blueprints.
   Loaded on first use by loadFeature('blueprints') in app.js. */
/* ============================================================
   Admin › Blueprints — opens a construction drawing set (PDF) right in
   the browser with PDF.js and keeps it there: the file is saved to this
   browser's IndexedDB so it reopens next time, and is never uploaded
   to the repo or the shared backend.
   - PDF check: is the set a vector CAD export with real (searchable)
     text, or a scan? That decides what the other tools can do.
   - Measure: calibrate each sheet (two clicks on a known dimension, or
     the printed scale), then click lengths and room outlines (area).
   - Search: every sheet's text is extracted once and cached; results
     jump to the sheet and highlight the match.
   - Dimensions: text that reads like 29'-6 1/4" is listed per sheet in
     inches; tick several to add up a dimension chain.
   ============================================================ */
const BP_LOCAL_KEY = 'reve-blueprints-state'; // per-file scales + measurements
const BP = {
    pdf: null, fileKey: '', fileName: '', pageNum: 1, zoom: 1, fitZoom: 1,
    tool: 'pan', pending: [], viewport: null, renderTask: null,
    pages: {},            // pageNum -> { lines, dims, label } once extracted
    extractDone: false, highlight: null, dimSel: new Set(), state: { scales: {}, measures: {} },
    loading: false, segs: {}, snapPt: null, hoverSeq: 0
};

// ---- Dimension text: "29'-6 1/4"" -> 354.25 inches ----
const BP_UNICODE_FRAC = { '¼': '1/4', '½': '1/2', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8', '⅓': '1/3', '⅔': '2/3' };
function bpNormalizeDimText(s) {
    return String(s || '')
        .replace(/[’′´`]/g, "'")
        .replace(/[”″“]|''/g, '"')
        .replace(/[‐-―−]/g, '-')
        .replace(/[¼½¾⅛-⅞⅓⅔]/g, ch => ' ' + BP_UNICODE_FRAC[ch])
        .replace(/⁄/g, '/')
        .replace(/\s+/g, ' ');
}
// Feet-and-inches strings inside a piece of text: 29'-6 1/4", 5' - 7 3/4",
// 43'-7", 12', 8 1/2", 3/4". Returns [{ text, inches, index }].
const BP_DIM_RE = /(\d+(?:\.\d+)?)\s*'\s*(?:-?\s*(\d+(?:\.\d+)?)?(?:\s*-?\s*(\d+)\s*\/\s*(\d+))?\s*")?|(?:(\d+(?:\.\d+)?)(?:\s+|\s*-\s*))?(\d+)\s*\/\s*(\d+)\s*"|(\d+(?:\.\d+)?)\s*"/g;
function bpFindDims(text) {
    const s = bpNormalizeDimText(text);
    const out = [];
    let m;
    BP_DIM_RE.lastIndex = 0;
    while ((m = BP_DIM_RE.exec(s))) {
        let inches;
        if (m[1] !== undefined) {
            inches = parseFloat(m[1]) * 12 + (m[2] ? parseFloat(m[2]) : 0) + (m[3] && +m[4] ? m[3] / m[4] : 0);
        } else if (m[6] !== undefined) {
            if (!+m[7]) continue;
            inches = (m[5] ? parseFloat(m[5]) : 0) + m[6] / m[7];
        } else {
            inches = parseFloat(m[8]);
        }
        if (!isFinite(inches) || inches <= 0) continue;
        out.push({ text: m[0].trim(), inches, index: m.index });
    }
    return out;
}
// Typed lengths for calibration: 43'-7", 43' 7 1/2", 523", 43.58', 43 ft 7 in, or a bare number (feet).
function bpParseLength(str) {
    const s = bpNormalizeDimText(str).trim().toLowerCase()
        .replace(/\s*(feet|foot|ft)\b\.?/g, "'").replace(/\s*(inches|inch|in)\b\.?/g, '"');
    if (!s) return null;
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s) * 12;
    const d = bpFindDims(s);
    if (!d.length) return null;
    // "43' 7"" can come back as one match; "43'" + "7"" as two.
    if (d.length === 2 && /'/.test(d[0].text) && !/"/.test(d[0].text)) return d[0].inches + d[1].inches;
    return d[0].inches;
}
// "Round measurements" (saved in this browser): lengths shown rounded
// down to the whole inch, so 43'-3 3/16" reads 43'-3".
let BP_ROUND = false;
try { BP_ROUND = localStorage.getItem('reve-bp-round') === '1'; } catch (e) {}
function bpFmtFtIn(inches) {
    if (!isFinite(inches)) return '';
    if (BP_ROUND) inches = Math.sign(inches) * Math.floor(Math.abs(inches) + 1 / 32);
    const neg = inches < 0;
    let total16 = Math.round(Math.abs(inches) * 16);
    const ft = Math.floor(total16 / (12 * 16));
    total16 -= ft * 12 * 16;
    const whole = Math.floor(total16 / 16);
    let num = total16 % 16, den = 16;
    while (num && num % 2 === 0) { num /= 2; den /= 2; }
    const frac = num ? ` ${num}/${den}` : '';
    return `${neg ? '-' : ''}${ft}'-${whole}${frac}"`;
}
// Paper inches to the nearest 1/32, e.g. 0.25 -> 1/4", 1.5 -> 1 1/2".
function bpFmtPaperIn(inches) {
    const n32 = Math.round(inches * 32);
    const whole = Math.floor(n32 / 32);
    let num = n32 % 32, den = 32;
    while (num && num % 2 === 0) { num /= 2; den /= 2; }
    return (whole ? whole + (num ? ' ' : '') : '') + (num ? `${num}/${den}` : (whole ? '' : '0')) + '"';
}
function bpFmtSqFt(sqIn) { return `${(sqIn / 144).toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} sq ft`; }

// ---- Saved state (scales + measurements per file) ----
function bpLoadState() {
    try {
        const all = JSON.parse(localStorage.getItem(BP_LOCAL_KEY) || '{}');
        BP.state = all[BP.fileKey] || { scales: {}, measures: {} };
    } catch (e) { BP.state = { scales: {}, measures: {} }; }
    BP.state.scales = BP.state.scales || {};
    BP.state.measures = BP.state.measures || {};
    BP.state.takeoffs = BP.state.takeoffs || {};   // pageNum -> [{ name, known, basis, outer, inner }]
    BP.toIdx = {};
}
function bpSaveState() {
    // Stamp what changed for the shared backend (not when applying a sync).
    const changed = !BP.syncApplying && typeof bpSyncMark === 'function' && bpSyncMark();
    if (changed) bpSyncSoon();
    try {
        const all = JSON.parse(localStorage.getItem(BP_LOCAL_KEY) || '{}');
        all[BP.fileKey] = BP.state;
        localStorage.setItem(BP_LOCAL_KEY, JSON.stringify(all));
    } catch (e) {}
}
// Inches of real length per PDF unit (1/72" of paper) on this sheet.
function bpScale(pageNum) { const s = BP.state.scales[pageNum || BP.pageNum]; return s && s.inPerUnit > 0 ? s.inPerUnit : null; }

// ---- IndexedDB: remember the last opened file in this browser only ----
async function bpDbPut(rec) {
    const db = await bpDb();
    await new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite');
        tx.objectStore('files').put(rec, 'current');
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
}
async function bpDbGet() {
    const db = await bpDb();
    return new Promise((resolve, reject) => {
        const req = db.transaction('files').objectStore('files').get('current');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
    });
}

function bpSetStatus(msg) { const el = document.getElementById('bpStatus'); if (el) el.textContent = msg || ''; }

// ---- Open a file ----
// A floorplan image opened like a one-sheet PDF: same viewer, tools and
// takeoff. Its units are image pixels (y down), so it has no printed
// scale; it's sized by calibrating or by a known sq ft.
async function bpImageDoc(blob) {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('not a readable image')); img.src = url; });
    const W = img.naturalWidth, H = img.naturalHeight;
    const viewport = scale => ({
        width: W * scale, height: H * scale, scale,
        convertToViewportPoint: (x, y) => [x * scale, y * scale],
        convertToPdfPoint: (x, y) => [x / scale, y / scale]
    });
    const page = {
        getViewport: ({ scale }) => viewport(scale),
        render: ({ canvasContext: ctx, viewport: vp, transform }) => {
            ctx.save();
            if (transform) ctx.transform(...transform);
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, vp.width, vp.height);
            ctx.drawImage(img, 0, 0, vp.width, vp.height);
            ctx.restore();
            return { promise: Promise.resolve(), cancel() {} };
        },
        getTextContent: async () => ({ items: [] }),
        getOperatorList: async () => ({ fnArray: [], argsArray: [] })
    };
    return { numPages: 1, isImage: true, width: W, height: H, getPage: async () => page, destroy() { URL.revokeObjectURL(url); } };
}
const BP_IMAGE_RE = /\.(jpe?g|png|webp|gif)$/i;
async function bpOpenBlob(blob, name, lastModified, remember) {
    if (BP.loading) return;
    BP.loading = true;
    try {
        const isImage = /^image\//.test(blob.type || '') || BP_IMAGE_RE.test(name);
        bpSetStatus(`Opening ${name}\u2026`);
        if (BP.pdf) { try { BP.pdf.destroy(); } catch (e) {} }
        BP.pdf = null;
        if (isImage) {
            BP.pdf = await bpImageDoc(blob);
        } else {
            bpSetStatus('Loading PDF.js\u2026');
            const pdfjsLib = await docsLoadPdfJs();
            bpSetStatus(`Opening ${name}\u2026`);
            const data = new Uint8Array(await blob.arrayBuffer());
            BP.pdf = await pdfjsLib.getDocument({ data }).promise;
        }
        BP.fileName = name;
        BP.fileKey = `${name}|${blob.size}|${lastModified || ''}`;
        // Shared record for this file: same name + size on every computer.
        BP.syncKey = 'bp-' + bpHash(`${name}|${blob.size}`);
        BP.pages = {}; BP.segs = {}; BP.extractDone = false; BP.highlight = null; BP.dimSel = new Set(); BP.pending = [];
        BP.pageNum = 1;
        bpLoadState();
        document.getElementById('bpFileName').textContent = BP.pdf.isImage
            ? `${name} \u00b7 floorplan image ${BP.pdf.width} \u00d7 ${BP.pdf.height} px`
            : `${name} \u00b7 ${BP.pdf.numPages} sheet${BP.pdf.numPages === 1 ? '' : 's'} \u00b7 ${(blob.size / 1048576).toFixed(1)} MB`;
        document.getElementById('bpLayout').classList.toggle('bp-is-image', !!BP.pdf.isImage);
        document.getElementById('bpLayout').style.display = '';
        document.getElementById('bpSearch').value = '';
        document.getElementById('bpResults').innerHTML = '';
        bpRenderSheetList();
        await bpGoTo(1, { fit: true });
        if (remember) bpDbPut({ name, lastModified: lastModified || 0, blob }).catch(() => {});
        document.getElementById('bpFpSelect').value = '';
        bpSyncSoon(300);  // teammates' traces for this file
        bpExtractAll();   // background: text for search, sheet labels, dimensions
        bpRunCheck();     // background: vector / scan / text verdict
    } catch (err) {
        console.error(err);
        bpSetStatus(`Couldn't open that file (${err.message}). Use a PDF or a JPG/PNG image.`);
    } finally {
        BP.loading = false;
    }
}

// ---- Text extraction: each sheet once, merged into lines ----
// Text items that sit on the same baseline (in their own rotation) and
// nearly touch are joined into one line, so dimension pieces split
// across items ("29'-6", "1/4"", "\"") read as one string.
function bpBuildLines(items) {
    const frags = [];
    items.forEach(it => {
        if (!it.str || !it.str.trim()) return;
        const [a, b, c, d, e, f] = it.transform;
        const size = Math.hypot(c, d) || it.height || 1;
        let ang = Math.atan2(b, a);
        const q = Math.round(ang / (Math.PI / 2));
        if (Math.abs(ang - q * Math.PI / 2) < 0.03) ang = q * Math.PI / 2;
        const ux = Math.cos(ang), uy = Math.sin(ang);
        frags.push({
            str: it.str, size, ang, ux, uy,
            along: e * ux + f * uy, base: -e * uy + f * ux,
            len: it.width || it.str.length * size * 0.5
        });
    });
    // Group by angle, then baseline (within half a text height).
    frags.sort((p, q) => (p.ang - q.ang) || (p.base - q.base) || (p.along - q.along));
    const groups = [];
    frags.forEach(fr => {
        const g = groups.length && groups[groups.length - 1];
        if (g && Math.abs(g.ang - fr.ang) < 0.01 && Math.abs(fr.base - g.base) <= Math.max(g.size, fr.size) * 0.55) g.items.push(fr);
        else groups.push({ ang: fr.ang, base: fr.base, size: fr.size, items: [fr] });
    });
    const lines = [];
    groups.forEach(g => {
        g.items.sort((p, q) => p.along - q.along);
        let cur = null;
        g.items.forEach(fr => {
            const gapLimit = Math.max(fr.size, cur ? cur.size : 0) * 0.6;
            if (cur && fr.along - cur.end <= gapLimit) {
                const gap = fr.along - cur.end;
                cur.text += (gap > fr.size * 0.2 && !/[\s\-\/]$/.test(cur.text) && !/^[\s"'\/]/.test(fr.str) ? ' ' : '') + fr.str;
                cur.end = Math.max(cur.end, fr.along + fr.len);
                cur.baseMin = Math.min(cur.baseMin, fr.base); cur.baseMax = Math.max(cur.baseMax, fr.base + fr.size);
                cur.size = Math.max(cur.size, fr.size);
            } else {
                if (cur) lines.push(cur);
                cur = { text: fr.str, ang: fr.ang, ux: fr.ux, uy: fr.uy, start: fr.along, end: fr.along + fr.len, baseMin: fr.base, baseMax: fr.base + fr.size, size: fr.size };
            }
        });
        if (cur) lines.push(cur);
    });
    lines.forEach(l => { l.text = l.text.replace(/\s+/g, ' ').trim(); });
    return lines.filter(l => l.text);
}
// Corners of a line's box in PDF space (handles rotated text).
function bpLineCorners(l, from, to) {
    const s = from === undefined ? l.start : from, e = to === undefined ? l.end : to;
    const pt = (al, bs) => [al * l.ux - bs * l.uy, al * l.uy + bs * l.ux];
    const pad = l.size * 0.15;
    return [pt(s - pad, l.baseMin - pad), pt(e + pad, l.baseMin - pad), pt(e + pad, l.baseMax + pad), pt(s - pad, l.baseMax + pad)];
}
// Sheet number such as A1-109, A3-101A, A5.1 or S2.03: the largest one
// on the sheet (the title block's), not room or door tags.
const BP_SHEET_RE = /^[A-Z]{1,2}\d{0,2}[-.]?\d{1,4}(?:\.\d{1,3})?[A-Z]?$/;
function bpSheetLabel(lines) {
    let best = null;
    lines.forEach(l => { if (BP_SHEET_RE.test(l.text) && (!best || l.size > best.size)) best = l; });
    return best ? best.text : '';
}
// Dimension strings on a sheet. Skips scale notes (1/8" = 1'-0"), sizes
// mentioned inside notes ("PROVIDE 4' HIGH RAILING"), and graphic scale
// bar labels (0' 4' 8' 16' 32').
function bpSheetDims(lines) {
    const dims = [];
    lines.forEach((l, li) => {
        if (/scale|=/i.test(l.text)) return;
        const t = bpNormalizeDimText(l.text).trim();
        bpFindDims(t).forEach(d => { if (d.text.length >= t.length * 0.6) dims.push({ ...d, line: li }); });
    });
    const bare = dims.filter(d => /^\d+\s*'$/.test(d.text));
    const barVals = new Set(bare.map(d => d.inches / 12));
    if ([2, 4, 8, 16, 32, 64].filter(v => barVals.has(v)).length >= 3) {
        return dims.filter(d => !(/^\d+\s*'$/.test(d.text) && [2, 4, 8, 16, 32, 64].indexOf(d.inches / 12) !== -1));
    }
    return dims;
}
// Printed scales on a sheet, e.g. 1/8" = 1'-0" -> paper inches per foot.
function bpFoundScales(lines) {
    const found = {};
    lines.forEach(l => {
        const t = bpNormalizeDimText(l.text);
        const re = /(?:^|[^\d\/])((?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)|(\d+(?:\.\d+)?))\s*"\s*=\s*1\s*'\s*-?\s*0?\s*"?/g;
        let m;
        while ((m = re.exec(t))) {
            const paperIn = m[5] !== undefined ? parseFloat(m[5]) : (m[2] ? +m[2] : 0) + m[3] / m[4];
            if (paperIn > 0 && paperIn <= 12) found[paperIn] = (m[1].replace(/\s+/g, ' ')) + '" = 1\'-0"';
        }
    });
    return Object.keys(found).map(Number).sort((a, b) => a - b).map(v => ({ paperIn: v, label: found[v] }));
}
async function bpExtractPage(n) {
    if (BP.pages[n]) return BP.pages[n];
    const page = await BP.pdf.getPage(n);
    const tc = await page.getTextContent();
    const lines = bpBuildLines(tc.items);
    BP.pages[n] = { lines, dims: bpSheetDims(lines), label: bpSheetLabel(lines), scales: bpFoundScales(lines), itemCount: tc.items.length };
    return BP.pages[n];
}
async function bpExtractAll() {
    const pdf = BP.pdf;
    for (let n = 1; n <= pdf.numPages; n++) {
        if (BP.pdf !== pdf) return;   // another file was opened
        bpSetStatus(`Reading sheet text ${n} of ${pdf.numPages}…`);
        try { await bpExtractPage(n); } catch (e) { BP.pages[n] = { lines: [], dims: [], label: '', scales: [], itemCount: 0 }; }
        if (n % 5 === 0 || n === pdf.numPages) bpRenderSheetList();
        if (n === BP.pageNum) { bpRenderDims(); bpDrawOverlay(); }
    }
    BP.extractDone = true;
    const totalLines = Object.values(BP.pages).reduce((t, p) => t + p.lines.length, 0);
    bpSetStatus(totalLines ? `Text ready on ${pdf.numPages} sheet${pdf.numPages === 1 ? '' : 's'} — search is available.` : 'No searchable text found in this file — measuring still works.');
    bpRenderSheetList();
    bpRunSearch();
}

// ---- PDF check (the three tests: real text, vector lines, searchable) ----
async function bpRunCheck() {
    const pdf = BP.pdf, box = document.getElementById('bpCheck');
    box.style.display = '';
    if (pdf.isImage) {
        box.innerHTML = '<b>Floorplan image</b> &mdash; under \u201cUnit area takeoff\u201d, trace the unit\'s <b>outer boundary</b> and enter its known sq ft; every wall length is worked out from that. (Or Calibrate on a dimension you know.)';
        return;
    }
    box.innerHTML = '<b>Checking how this PDF was made…</b>';
    const OPS = window.pdfjsLib.OPS;
    const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintJpegXObject].filter(v => v !== undefined));
    const sample = [];
    const n = pdf.numPages;
    [1, 2, Math.ceil(n / 3), Math.ceil(n / 2), Math.ceil(2 * n / 3), n].forEach(p => { if (p >= 1 && p <= n && sample.indexOf(p) === -1) sample.push(p); });
    let paths = 0, images = 0, textItems = 0, dimCount = 0;
    for (const p of sample) {
        if (BP.pdf !== pdf) return;
        try {
            const page = await pdf.getPage(p);
            const ops = await page.getOperatorList();
            ops.fnArray.forEach(fn => { if (fn === OPS.constructPath) paths++; else if (imageOps.has(fn)) images++; });
            const info = await bpExtractPage(p);
            textItems += info.itemCount;
            dimCount += info.dims.length;
        } catch (e) {}
    }
    if (BP.pdf !== pdf) return;
    const per = k => Math.round(k / sample.length);
    const vector = paths / sample.length > 200;
    const scanned = !vector && images > 0;
    const hasText = textItems / sample.length >= 5;
    const items = [];
    items.push(vector
        ? `<li><span class="bp-ok">Vector drawing</span> &mdash; ~${per(paths).toLocaleString()} drawn paths per sheet, so lines stay sharp at any zoom (a CAD/Revit export).</li>`
        : scanned ? `<li><span class="bp-bad">Looks scanned</span> &mdash; sheets are mostly images. Measuring works after calibrating; text search won't.</li>`
            : `<li><span class="bp-warn">Few drawn lines found</span> &mdash; ~${per(paths)} paths per sheet.</li>`);
    items.push(hasText
        ? `<li><span class="bp-ok">Real text</span> &mdash; ~${per(textItems).toLocaleString()} text pieces per sheet, so search works.</li>`
        : `<li><span class="bp-bad">Little or no real text</span> &mdash; ${vector ? 'letters are probably drawn as line strokes (common in AutoCAD exports), so search and dimension reading won\'t find much.' : 'search won\'t find much.'} Measuring still works.</li>`);
    items.push(dimCount
        ? `<li><span class="bp-ok">Dimension strings readable</span> &mdash; ${dimCount} found on the ${sample.length} sampled sheets (e.g. ${escapeHtml(bpFirstDimSample() || '')}).</li>`
        : `<li><span class="bp-warn">No dimension strings recognized</span> on the sampled sheets.</li>`);
    box.innerHTML = `<b>PDF check</b> <span class="empty-note" style="margin:0;">(sampled ${sample.length} of ${n} sheets)</span><ul>${items.join('')}</ul>`;
}
function bpFirstDimSample() {
    for (const k of Object.keys(BP.pages)) { const d = BP.pages[k].dims.find(x => /'/.test(x.text)); if (d) return d.text; }
    for (const k of Object.keys(BP.pages)) { if (BP.pages[k].dims[0]) return BP.pages[k].dims[0].text; }
    return '';
}

// ---- Sheet list ----
function bpRenderSheetList() {
    if (!BP.pdf) return;
    const n = BP.pdf.numPages;
    document.getElementById('bpSheetCount').textContent = `(${n})`;
    let html = '';
    for (let p = 1; p <= n; p++) {
        const info = BP.pages[p];
        const label = info && info.label ? info.label : '';
        const sc = bpScale(p) ? ' · scaled' : '';
        html += `<button type="button" class="bp-sheet${p === BP.pageNum ? ' active' : ''}" data-bp-page="${p}">Sheet ${p}${label ? ` — <b>${escapeHtml(label)}</b>` : ''}<small>${sc}</small></button>`;
    }
    const el = document.getElementById('bpSheets');
    el.innerHTML = html;
    el.querySelectorAll('[data-bp-page]').forEach(b => b.addEventListener('click', () => bpGoTo(+b.getAttribute('data-bp-page'), { fit: true })));
}

// ---- Rendering ----
// Only the part of the sheet in view (plus a margin) is drawn, at screen
// resolution, so zoom isn't limited by the browser's canvas size.
const BP_MAX_ZOOM = 32;          // 3200%
const BP_MAX_CANVAS_PX = 20e6;   // pixels in the drawn window
async function bpGoTo(n, opts) {
    if (!BP.pdf) return;
    n = Math.max(1, Math.min(BP.pdf.numPages, n));
    const changed = n !== BP.pageNum;
    BP.pageNum = n;
    if (changed) { BP.pending = []; BP.dimSel = new Set(); }
    const page = await BP.pdf.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const vp = document.getElementById('bpViewport');
    BP.fitZoom = Math.max(0.05, Math.min((vp.clientWidth - 28) / base.width, (vp.clientHeight - 28) / base.height));
    if (opts && opts.fit) BP.zoom = BP.fitZoom;
    await bpRender(page);
    document.getElementById('bpPageLabel').textContent = `${n} / ${BP.pdf.numPages}`;
    document.querySelectorAll('#bpSheets .bp-sheet').forEach(b => b.classList.toggle('active', +b.getAttribute('data-bp-page') === n));
    const act = document.querySelector('#bpSheets .bp-sheet.active');
    if (act && changed) act.scrollIntoView({ block: 'nearest' });
    bpUpdateScaleUi();
    bpRenderMeasures();
    bpExtractPage(n).then(() => { if (BP.pageNum === n) { bpRenderDims(); bpDrawOverlay(); bpUpdateScaleUi(); } }).catch(() => {});
    if (!BP.pdf.isImage) bpLoadSegs(n).catch(() => {});
    bpRenderTakeoff();
}
// Sizes the sheet for the current zoom, then draws the visible part.
// `beforeDraw` runs after sizing (e.g. to set the scroll position).
async function bpRender(page, beforeDraw) {
    page = page || await BP.pdf.getPage(BP.pageNum);
    const base = page.getViewport({ scale: 1 });
    BP.zoom = Math.max(0.05, Math.min(BP.zoom, BP_MAX_ZOOM));
    const css = page.getViewport({ scale: BP.zoom });
    BP.viewport = css;
    BP.v1 = base;
    BP.page = page;
    const stage = document.getElementById('bpStage');
    stage.style.width = Math.floor(css.width) + 'px'; stage.style.height = Math.floor(css.height) + 'px';
    const svg = document.getElementById('bpOverlay');
    svg.setAttribute('width', Math.floor(css.width)); svg.setAttribute('height', Math.floor(css.height));
    document.getElementById('bpZoomLabel').textContent = Math.round(BP.zoom * 100) + '%';
    // Until the sharp version is drawn, stretch the current drawing to the
    // new zoom so the view never goes blank.
    const R = BP.rendered, old = document.getElementById('bpCanvas');
    if (R && R.page === page && R.zoom !== BP.zoom) {
        const f = BP.zoom / R.zoom;
        old.style.left = (R.x0 * f) + 'px'; old.style.top = (R.y0 * f) + 'px';
        old.style.width = ((R.x1 - R.x0) * f) + 'px'; old.style.height = ((R.y1 - R.y0) * f) + 'px';
    } else if (!R || R.page !== page) {
        old.style.width = '0px'; old.style.height = '0px';
    }
    bpDrawOverlay();
    bpPlaceLayout();
    if (beforeDraw) beforeDraw();
    await bpRenderVisible(true);
}
// Draws the part of the sheet that's on screen (plus a margin), at
// device resolution. Called again when scrolling leaves that area.
async function bpRenderVisible(force) {
    if (!BP.page || !BP.viewport) return;
    const vp = document.getElementById('bpViewport'), stage = document.getElementById('bpStage');
    const W = BP.viewport.width, H = BP.viewport.height;
    const vx0 = vp.scrollLeft - stage.offsetLeft, vy0 = vp.scrollTop - stage.offsetTop;
    const vx1 = vx0 + vp.clientWidth, vy1 = vy0 + vp.clientHeight;
    const R = BP.rendered;
    if (!force && R && R.zoom === BP.zoom && R.page === BP.page && vx0 >= R.x0 - 1 && vy0 >= R.y0 - 1 && Math.min(vx1, W) <= R.x1 + 1 && Math.min(vy1, H) <= R.y1 + 1) return;
    const mx = vp.clientWidth * 0.35, my = vp.clientHeight * 0.35;
    const x0 = Math.max(0, Math.floor(vx0 - mx)), y0 = Math.max(0, Math.floor(vy0 - my));
    const x1 = Math.min(W, Math.ceil(vx1 + mx)), y1 = Math.min(H, Math.ceil(vy1 + my));
    if (x1 <= x0 || y1 <= y0) return;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    dpr = Math.max(0.5, Math.min(dpr, Math.sqrt(BP_MAX_CANVAS_PX / ((x1 - x0) * (y1 - y0)))));
    if (BP.renderTask) { try { BP.renderTask.cancel(); } catch (e) {} }
    // Draw into a fresh canvas and swap it in when done, so the old view
    // stays up (no white flash) while the new one renders.
    const canvas = document.createElement('canvas');
    canvas.width = Math.round((x1 - x0) * dpr); canvas.height = Math.round((y1 - y0) * dpr);
    const page = BP.page, zoom = BP.zoom;
    const dev = page.getViewport({ scale: zoom * dpr });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    const task = page.render({ canvasContext: ctx, viewport: dev, transform: [1, 0, 0, 1, -x0 * dpr, -y0 * dpr] });
    BP.renderTask = task;
    try { await task.promise; } catch (e) { if (e && e.name !== 'RenderingCancelledException') console.error(e); return; }
    if (BP.renderTask !== task || BP.zoom !== zoom || BP.page !== page) return;
    const old = document.getElementById('bpCanvas');
    canvas.id = 'bpCanvas';
    canvas.style.left = x0 + 'px'; canvas.style.top = y0 + 'px';
    canvas.style.width = (x1 - x0) + 'px'; canvas.style.height = (y1 - y0) + 'px';
    old.replaceWith(canvas);
    BP.rendered = { x0, y0, x1, y1, zoom, page };
}
// Zoom keeping the point under (cx, cy) of the viewport still.
async function bpZoomBy(factor, cx, cy) {
    if (!BP.pdf || !BP.viewport) return;
    const vp = document.getElementById('bpViewport'), stage = document.getElementById('bpStage');
    if (cx === undefined) { cx = vp.clientWidth / 2; cy = vp.clientHeight / 2; }
    const sx = vp.scrollLeft + cx - stage.offsetLeft, sy = vp.scrollTop + cy - stage.offsetTop;
    const pdfPt = BP.viewport.convertToPdfPoint(sx, sy);
    BP.zoom *= factor;
    await bpRender(null, () => {
        const [nx, ny] = BP.viewport.convertToViewportPoint(pdfPt[0], pdfPt[1]);
        vp.scrollLeft = nx + stage.offsetLeft - cx;
        vp.scrollTop = ny + stage.offsetTop - cy;
    });
}

// ---- Overlay: measurements, in-progress clicks, search/dimension highlights ----
function bpToCss(p) { return BP.viewport.convertToViewportPoint(p[0], p[1]); }
function bpMeasureValue(m, pageNum) {
    const sc = bpScale(pageNum);
    if (m.type === 'length') {
        const d = Math.hypot(m.pts[1][0] - m.pts[0][0], m.pts[1][1] - m.pts[0][1]);
        return sc ? bpFmtFtIn(d * sc) : `${d.toFixed(1)} units (calibrate first)`;
    }
    let a = 0, per = 0;
    m.pts.forEach((p, i) => {
        const q = m.pts[(i + 1) % m.pts.length];
        a += p[0] * q[1] - q[0] * p[1];
        per += Math.hypot(q[0] - p[0], q[1] - p[1]);
    });
    a = Math.abs(a) / 2;
    return sc ? `${bpFmtSqFt(a * sc * sc)} · perimeter ${bpFmtFtIn(per * sc)}` : `${a.toFixed(0)} sq units (calibrate first)`;
}
function bpDrawOverlay() {
    const svg = document.getElementById('bpOverlay');
    if (!svg || !BP.viewport) return;
    const parts = [];
    const poly = pts => pts.map(p => bpToCss(p).map(v => v.toFixed(1)).join(',')).join(' ');
    const label = (p, text) => { const [x, y] = bpToCss(p); return `<text class="bp-m-label" x="${x + 6}" y="${y - 6}">${escapeHtml(text)}</text>`; };
    const info = BP.pages[BP.pageNum];
    if (info) {
        // Dimension highlights (selected = darker) and the search hit.
        info.dims.forEach((d, i) => {
            if (!BP.dimSel.has(i)) return;
            parts.push(`<polygon class="bp-hit bp-hit-dim bp-hit-sel" points="${poly(bpLineCorners(info.lines[d.line]))}"/>`);
        });
        if (BP.highlight && BP.highlight.page === BP.pageNum) {
            const l = info.lines[BP.highlight.line];
            if (l) parts.push(`<polygon class="bp-hit${BP.highlight.dim ? ' bp-hit-dim' : ''}" points="${poly(bpLineCorners(l))}"/>`);
        }
    }
    bpDrawTakeoffs(parts, poly);
    bpDrawAlignMarks(parts);
    (BP.state.measures[BP.pageNum] || []).forEach(m => {
        const cls = m.type === 'area' ? 'bp-m-area' : 'bp-m-line';
        parts.push(m.type === 'area' ? `<polygon class="${cls}" points="${poly(m.pts)}"/>` : `<polyline class="${cls}" points="${poly(m.pts)}"/>`);
        m.pts.forEach(p => { const [x, y] = bpToCss(p); parts.push(`<circle class="bp-m-pt" cx="${x}" cy="${y}" r="3"/>`); });
        parts.push(label(m.type === 'area' ? m.pts[0] : m.pts[1], bpMeasureValue(m, BP.pageNum).split(' · ')[0]));
    });
    const sc = BP.state.scales[BP.pageNum];
    if (sc && sc.pts) {
        parts.push(`<polyline class="bp-m-cal" points="${poly(sc.pts)}"/>`);
        parts.push(label(sc.pts[1], `cal ${bpFmtFtIn(sc.known)}`));
    }
    if (BP.pending.length) {
        const cls = BP.tool === 'calibrate' ? 'bp-m-cal' : BP.tool === 'outer' ? 'bp-to-outer' : BP.tool === 'inner' ? 'bp-to-inner' : 'bp-m-line';
        const pts = BP.hover ? BP.pending.concat([BP.hover]) : BP.pending;
        parts.push(`<polyline class="${cls}" points="${poly(pts)}"/>`);
        BP.pending.forEach(p => { const [x, y] = bpToCss(p); parts.push(`<circle class="bp-m-pt" cx="${x}" cy="${y}" r="3.5"/>`); });
        if (BP.hover && BP.tool === 'length' && BP.pending.length === 1) parts.push(label(BP.hover, bpMeasureValue({ type: 'length', pts: [BP.pending[0], BP.hover] }, BP.pageNum)));
    }
    bpDrawEditHandles(parts);
    if (BP.snapPt && BP.tool !== 'pan') {
        const [x, y] = bpToCss(BP.snapPt);
        parts.push(`<rect class="bp-snap-mark" x="${x - 6}" y="${y - 6}" width="12" height="12"/>`);
    }
    svg.innerHTML = parts.join('');
}

// ---- Snap: line endpoints drawn on the sheet ----
// Walks the sheet's drawing operators (tracking save/restore/transform)
// and buckets every line end into a 6pt grid for quick lookup.
const BP_SNAP_CELL = 6;
async function bpLoadSegs(n) {
    if (BP.segs[n]) return BP.segs[n];
    const pdf = BP.pdf;
    const p = (async () => {
        const page = await pdf.getPage(n);
        const ops = await page.getOperatorList();
        const O = window.pdfjsLib.OPS;
        let m = [1, 0, 0, 1, 0, 0];
        const stack = [], pts = new Map();
        const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
        // Count how many line ends meet at each point: corners and
        // dimension ends are shared by several lines, tick tips aren't.
        const add = (x, y) => {
            const key = Math.round(x * 20) + ',' + Math.round(y * 20);
            const e = pts.get(key);
            if (e) e[2]++; else pts.set(key, [x, y, 1]);
        };
        for (let i = 0; i < ops.fnArray.length; i++) {
            const fn = ops.fnArray[i], a = ops.argsArray[i];
            if (fn === O.save) stack.push(m);
            else if (fn === O.restore) m = stack.pop() || m;
            else if (fn === O.transform) m = mul(m, a);
            else if (fn === O.constructPath) {
                const pops = a[0], c = a[1];
                let k = 0;
                const pt = (x, y) => add(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
                for (const op of pops) {
                    if (op === O.moveTo || op === O.lineTo) { pt(c[k], c[k + 1]); k += 2; }
                    else if (op === O.curveTo) { pt(c[k + 4], c[k + 5]); k += 6; }
                    else if (op === O.curveTo2 || op === O.curveTo3) { pt(c[k + 2], c[k + 3]); k += 4; }
                    else if (op === O.rectangle) {
                        const [x, y, w, h] = [c[k], c[k + 1], c[k + 2], c[k + 3]];
                        pt(x, y); pt(x + w, y); pt(x + w, y + h); pt(x, y + h); k += 4;
                    }
                }
            }
        }
        const grid = new Map();
        pts.forEach(([x, y, deg]) => {
            const key = Math.floor(x / BP_SNAP_CELL) + ',' + Math.floor(y / BP_SNAP_CELL);
            let b = grid.get(key);
            if (!b) grid.set(key, b = []);
            b.push(x, y, deg);
        });
        return grid;
    })();
    BP.segs[n] = p;
    p.catch(() => { if (BP.segs[n] === p) delete BP.segs[n]; });
    return p;
}
// Drawn point within ~10 screen pixels, or null. Points where three or
// more lines meet win over a slightly nearer loose line end.
async function bpSnap(p, e) {
    if (!document.getElementById('bpSnap').checked || bpNoSnapKey(e) || !BP.pdf || BP.pdf.isImage) return null;
    if (BP.align && BP.align.step === 'L') return null;
    let grid;
    try { grid = await bpLoadSegs(BP.pageNum); } catch (err) { return null; }
    const r = 10 / BP.zoom;
    let best = null, bestScore = Infinity;
    const cx0 = Math.floor((p[0] - r) / BP_SNAP_CELL), cx1 = Math.floor((p[0] + r) / BP_SNAP_CELL);
    const cy0 = Math.floor((p[1] - r) / BP_SNAP_CELL), cy1 = Math.floor((p[1] + r) / BP_SNAP_CELL);
    for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
        const b = grid.get(cx + ',' + cy);
        if (!b) continue;
        for (let i = 0; i < b.length; i += 3) {
            const d = Math.hypot(b[i] - p[0], b[i + 1] - p[1]);
            if (d > r) continue;
            const deg = b[i + 2];
            const score = d - (deg >= 3 ? r * 0.6 : deg === 2 ? r * 0.25 : 0);
            if (score < bestScore) { bestScore = score; best = [b[i], b[i + 1]]; }
        }
    }
    return best;
}

// Preview of the next point (snapped / straightened) and the snap marker.
function bpHoverUpdate(ev) {
    if (BP.tool === 'pan' || !BP.viewport) return;
    const vp = document.getElementById('bpViewport');
    if (BP.tool === 'move') { vp.style.cursor = 'move'; return; }
    if (BP.tool === 'edit' && !BP.redraw) {
        vp.style.cursor = bpHitVertex(ev) ? 'move' : '';
        if (BP.snapPt || BP.hover) { BP.snapPt = null; BP.hover = null; bpDrawOverlay(); }
        return;
    }
    vp.style.cursor = '';
    const raw = bpEventPdfPoint(ev), seq = ++BP.hoverSeq;
    const prev = BP.pending.length ? BP.pending[BP.pending.length - 1] : null;
    bpConstrain(raw, prev, ev).then(r => {
        if (seq !== BP.hoverSeq) return;
        BP.snapPt = r.snap;
        BP.hover = BP.pending.length ? r.p : null;
        bpDrawOverlay();
    });
}
// ---- Tools ----
function bpSetTool(tool) {
    BP.tool = tool; BP.pending = []; BP.hover = null; BP.snapPt = null;
    if (tool !== 'align' && BP.align) { BP.align = null; bpPlaceLayout(); }
    BP.vsel = null; BP.redraw = null; BP.vdrag = null;
    document.querySelectorAll('[data-bp-tool]').forEach(b => b.classList.toggle('active', b.getAttribute('data-bp-tool') === tool));
    const vp = document.getElementById('bpViewport');
    vp.classList.toggle('bp-crosshair', tool !== 'pan');
    const hints = {
        pan: 'Drag to move around; Ctrl/⌘ + scroll to zoom.',
        calibrate: 'Click both ends of a dimension you know (e.g. 43\'-7"), then type its length.',
        length: 'Click two points. The green square shows a snap to a drawn corner or line end. Hold Ctrl to move freely (no snap); hold Shift for a perfectly straight line; Ctrl+Shift for both.',
        area: 'Click each corner of the room; click the first point (or press Enter) to finish. Ctrl = no snap, Shift = straight line. Esc cancels.',
        align: '',
        move: 'Move unit: drag the unit into place \u2014 its nearest corner snaps to the drawn lines (hold Ctrl for no snap). Arrow keys nudge (Shift = 10\u00d7).',
        outer: 'Outer boundary: click around the OUTSIDE of the unit\'s walls, corner by corner; click the first point (or press Enter) to close. Esc cancels.',
        inner: 'Inner boundary: click along the INSIDE face of the walls (in and out around kitchen/appliance alcoves as drawn); click the first point (or Enter) to close.'
    };
    document.getElementById('bpHint').textContent = hints[tool] || '';
    bpEditHint();
    bpDrawOverlay();
}
function bpEventPdfPoint(e) {
    const stage = document.getElementById('bpStage');
    const r = stage.getBoundingClientRect();
    return BP.viewport.convertToPdfPoint(e.clientX - r.left, e.clientY - r.top);
}
function bpAddMeasure(m) {
    (BP.state.measures[BP.pageNum] = BP.state.measures[BP.pageNum] || []).push(m);
    bpSaveState(); bpRenderMeasures(); bpDrawOverlay();
}
const BP_POLY_TOOLS = ['area', 'outer', 'inner'];
function bpFinishArea() {
    const pts = BP.pending.slice();
    BP.pending = []; BP.hover = null;
    if (pts.length >= 3) {
        if (BP.tool === 'outer' || BP.tool === 'inner') {
            const t = bpActiveTakeoff(true);
            t[BP.tool] = pts;
            bpSaveState();
            // Outer first, then straight on to the inner trace if it's still empty.
            bpSetTool(BP.tool === 'outer' && !t.inner && !BP.pdf.isImage ? 'inner' : 'pan');
            bpRenderTakeoff();
        } else {
            bpAddMeasure({ type: 'area', pts });
        }
    }
    bpDrawOverlay();
}
async function bpStageClick(e) {
    if (!BP.viewport || BP.tool === 'pan') return;
    if (BP.tool === 'align') { bpAlignClick(e); return; }
    if (BP.tool === 'edit') { bpEditClick(e); return; }
    const p = (await bpConstrain(bpEventPdfPoint(e), BP.pending[BP.pending.length - 1], e)).p;
    if (BP_POLY_TOOLS.indexOf(BP.tool) !== -1 && BP.pending.length >= 3) {
        const a = bpToCss(BP.pending[0]), b = bpToCss(p);
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 10) { bpFinishArea(); return; }
    }
    BP.pending.push(p);
    if ((BP.tool === 'length' || BP.tool === 'calibrate') && BP.pending.length === 2) {
        const pts = BP.pending.slice();
        BP.pending = []; BP.hover = null;
        if (BP.tool === 'length') bpAddMeasure({ type: 'length', pts });
        else bpCalibrate(pts);
        return;
    }
    bpDrawOverlay();
}
function bpCalibrate(pts) {
    const units = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
    bpDrawOverlay();
    if (units < 1) return;
    const typed = prompt('Real length between those two points (e.g. 43\'-7" or 523"):', '');
    if (typed === null) return;
    const inches = bpParseLength(typed);
    if (!inches) { alert('Couldn\'t read that length. Try a format like 43\'-7" or 523".'); return; }
    BP.state.scales[BP.pageNum] = { inPerUnit: inches / units, pts, known: inches, how: 'calibrated' };
    bpSaveState(); bpUpdateScaleUi(); bpRenderMeasures(); bpDrawOverlay(); bpRenderSheetList();
    bpSetTool('length');
}
function bpUpdateScaleUi() {
    const el = document.getElementById('bpScaleLabel');
    const s = BP.state.scales[BP.pageNum];
    if (s && s.inPerUnit) {
        // Equivalent printed scale, e.g. 1/4" = 1'-0".
        const paperInPerFoot = 12 / (s.inPerUnit * 72);
        el.textContent = `Scale: ${s.how === 'printed' ? s.label : `calibrated (≈ ${bpFmtPaperIn(paperInPerFoot)} = 1'-0")`}`;
        el.classList.remove('none');
    } else {
        el.textContent = 'Not calibrated — use Calibrate or pick the printed scale:';
        el.classList.add('none');
    }
    const sel = document.getElementById('bpScaleSelect');
    const info = BP.pages[BP.pageNum];
    const found = info && info.scales ? info.scales : [];
    let grp = sel.querySelector('optgroup[data-bp-found]');
    if (grp) grp.remove();
    if (found.length) {
        grp = document.createElement('optgroup');
        grp.label = 'Printed on this sheet';
        grp.setAttribute('data-bp-found', '1');
        found.forEach(f => { const o = document.createElement('option'); o.value = 'f' + f.paperIn; o.textContent = f.label; grp.appendChild(o); });
        sel.insertBefore(grp, sel.options[1]);
    }
    sel.value = s && s.how === 'printed' ? (found.some(f => f.paperIn === s.paperIn) ? 'f' + s.paperIn : String(s.paperIn)) : '';
    if (sel.selectedIndex < 0) sel.value = '';
}
function bpRenderMeasures() {
    const list = document.getElementById('bpMeasureList');
    const ms = BP.state.measures[BP.pageNum] || [];
    if (!ms.length) { list.innerHTML = '<div class="bp-empty">Use Length or Area on the sheet; results show here.</div>'; return; }
    list.innerHTML = ms.map((m, i) => `<div class="bp-row"><span>${m.type === 'area' ? 'Area' : 'Length'} ${i + 1}</span><span class="bp-val">${escapeHtml(bpMeasureValue(m, BP.pageNum))}</span><button type="button" class="bp-x" data-bp-del="${i}" title="Remove">&times;</button></div>`).join('');
    list.querySelectorAll('[data-bp-del]').forEach(b => b.addEventListener('click', () => {
        ms.splice(+b.getAttribute('data-bp-del'), 1);
        bpSaveState(); bpRenderMeasures(); bpDrawOverlay();
    }));
}

// ---- Dimensions on the current sheet ----
function bpRenderDims() {
    const list = document.getElementById('bpDimList');
    const info = BP.pages[BP.pageNum];
    if (!info) { list.innerHTML = '<div class="bp-empty">Reading this sheet…</div>'; return; }
    document.getElementById('bpDimCount').textContent = `(${info.dims.length})`;
    if (!info.dims.length) { list.innerHTML = '<div class="bp-empty">No dimension strings found on this sheet.</div>'; bpRenderDimSum(); return; }
    // Top-to-bottom, left-to-right as printed.
    const order = info.dims.map((d, i) => i).sort((a, b) => {
        const la = info.lines[info.dims[a].line], lb = info.lines[info.dims[b].line];
        const pa = bpLineCorners(la)[0], pb = bpLineCorners(lb)[0];
        return (pb[1] - pa[1]) || (pa[0] - pb[0]);
    });
    list.innerHTML = order.map(i => {
        const d = info.dims[i];
        return `<div class="bp-row"><input type="checkbox" data-bp-dim-sel="${i}"${BP.dimSel.has(i) ? ' checked' : ''} title="Add to the total"><span class="bp-dim-text" data-bp-dim="${i}" title="Show on sheet">${escapeHtml(d.text)}</span><span class="bp-val">${(+d.inches.toFixed(3))}"</span></div>`;
    }).join('');
    list.querySelectorAll('[data-bp-dim]').forEach(el => el.addEventListener('click', () => {
        const i = +el.getAttribute('data-bp-dim');
        BP.highlight = { page: BP.pageNum, line: info.dims[i].line, dim: true };
        bpDrawOverlay(); bpScrollToLine(info.lines[info.dims[i].line]);
    }));
    list.querySelectorAll('[data-bp-dim-sel]').forEach(cb => cb.addEventListener('change', () => {
        const i = +cb.getAttribute('data-bp-dim-sel');
        if (cb.checked) BP.dimSel.add(i); else BP.dimSel.delete(i);
        bpRenderDimSum(); bpDrawOverlay();
    }));
    bpRenderDimSum();
}
function bpRenderDimSum() {
    const el = document.getElementById('bpDimSum');
    const info = BP.pages[BP.pageNum];
    if (!info || !BP.dimSel.size) { el.innerHTML = '<span class="empty-note" style="margin:0;">Tick dimensions to add up a chain.</span>'; return; }
    const total = [...BP.dimSel].reduce((t, i) => t + (info.dims[i] ? info.dims[i].inches : 0), 0);
    el.innerHTML = `<b>${BP.dimSel.size} selected: ${bpFmtFtIn(total)}</b> (${+total.toFixed(3)}") <button type="button" class="bp-btn bp-small" id="bpDimClear">Clear</button>`;
    document.getElementById('bpDimClear').addEventListener('click', () => { BP.dimSel = new Set(); bpRenderDims(); bpDrawOverlay(); });
}
function bpScrollToLine(l) {
    const vp = document.getElementById('bpViewport'), stage = document.getElementById('bpStage');
    const c = bpLineCorners(l).map(bpToCss);
    const cx = c.reduce((t, p) => t + p[0], 0) / 4, cy = c.reduce((t, p) => t + p[1], 0) / 4;
    vp.scrollLeft = cx + stage.offsetLeft - vp.clientWidth / 2;
    vp.scrollTop = cy + stage.offsetTop - vp.clientHeight / 2;
}

// ---- Search ----
function bpRunSearch() {
    const q = document.getElementById('bpSearch').value.trim();
    const box = document.getElementById('bpResults');
    if (!q || !BP.pdf) { box.innerHTML = ''; return; }
    const norm = s => bpNormalizeDimText(s).toLowerCase();
    const nq = norm(q);
    const hits = [];
    Object.keys(BP.pages).map(Number).sort((a, b) => a - b).forEach(p => {
        BP.pages[p].lines.forEach((l, li) => { if (norm(l.text).indexOf(nq) !== -1) hits.push({ p, li, text: l.text, dim: BP.pages[p].dims.some(d => d.line === li) }); });
    });
    const pending = BP.extractDone ? '' : `<div class="bp-empty">Still reading sheets (${Object.keys(BP.pages).length} of ${BP.pdf.numPages})…</div>`;
    if (!hits.length) { box.innerHTML = pending + '<div class="bp-empty">No matches.</div>'; return; }
    const shown = hits.slice(0, 300);
    const mark = t => { const i = norm(t).indexOf(nq); return i === -1 ? escapeHtml(t) : escapeHtml(t.slice(0, i)) + '<mark>' + escapeHtml(t.slice(i, i + q.length)) + '</mark>' + escapeHtml(t.slice(i + q.length)); };
    box.innerHTML = pending + `<div class="bp-empty">${hits.length} match${hits.length === 1 ? '' : 'es'}${hits.length > shown.length ? ` (first ${shown.length} shown)` : ''}</div>` +
        shown.map((h, i) => `<button type="button" class="bp-result" data-bp-hit="${i}"><small>Sheet ${h.p}${BP.pages[h.p].label ? ' · ' + escapeHtml(BP.pages[h.p].label) : ''}</small><br>${mark(h.text.length > 80 ? h.text.slice(0, 80) + '…' : h.text)}</button>`).join('');
    box.querySelectorAll('[data-bp-hit]').forEach(b => b.addEventListener('click', async () => {
        const h = shown[+b.getAttribute('data-bp-hit')];
        BP.highlight = { page: h.p, line: h.li, dim: h.dim };
        if (h.p !== BP.pageNum) await bpGoTo(h.p, { fit: true });
        // Zoom in enough to read the text, centered on it.
        const l = BP.pages[h.p].lines[h.li];
        if (BP.zoom < BP.fitZoom * 3) { BP.zoom = BP.fitZoom * 3; await bpRender(); }
        bpDrawOverlay(); bpScrollToLine(l);
    }));
}

// ---- Unit area takeoff: outer + inner boundary vs. a known sq ft ----
// The outer trace follows the outside of the unit's walls; the inner trace
// follows the inside face (around kitchen and appliance alcoves). A known
// sq ft (e.g. the marketing figure) can size the drawing on its own: the
// boundary it's measured to gets exactly that area, and every wall length
// follows. With a sheet scale too, the table shows which boundary the
// known figure really matches.
function bpPolyAreaUnits(pts) {
    if (!pts || pts.length < 3) return 0;
    let a = 0;
    pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; });
    return Math.abs(a) / 2;
}
function bpPolyPerimUnits(pts) {
    if (!pts || pts.length < 2) return 0;
    return pts.reduce((t, p, i) => { const q = pts[(i + 1) % pts.length]; return t + Math.hypot(q[0] - p[0], q[1] - p[1]); }, 0);
}
function bpTakeoffs(pageNum) {
    const k = pageNum || BP.pageNum;
    return (BP.state.takeoffs[k] = BP.state.takeoffs[k] || []);
}
function bpActiveTakeoff(create) {
    const list = bpTakeoffs();
    let i = BP.toIdx[BP.pageNum];
    if (i === undefined || !list[i]) i = list.length - 1;
    if (i < 0 && create) { list.push({ name: '', known: '', basis: 'outer', outer: null, inner: null }); i = 0; bpSaveState(); }
    BP.toIdx[BP.pageNum] = i;
    return i >= 0 ? list[i] : null;
}
// Area (in PDF units²) of the boundary the known sq ft is measured to.
function bpBasisUnits(t) {
    const o = bpPolyAreaUnits(t.outer), n = bpPolyAreaUnits(t.inner);
    if (t.basis === 'inner') return n;
    if (t.basis === 'mid') return o && n ? (o + n) / 2 : 0;
    return o;
}
// Real inches per PDF unit for this takeoff: from the known sq ft when
// given (and its boundary is traced), otherwise the sheet's scale.
function bpTakeoffScale(t) {
    const known = parseFloat(String(t.known || '').replace(/[^0-9.]/g, ''));
    const units = bpBasisUnits(t);
    if (known > 0 && units > 0) return { inPerUnit: Math.sqrt(known * 144 / units), from: 'known', known };
    const sc = bpScale();
    return sc ? { inPerUnit: sc, from: 'sheet', known: known > 0 ? known : 0 } : { inPerUnit: 0, from: '', known: known > 0 ? known : 0 };
}
// Feet-inches rounded to 1/4" for labels.
function bpFmtFtInQ(inches) { return BP_ROUND ? bpFmtFtIn(inches) : bpFmtFtIn(Math.round(inches * 4) / 4); }
function bpPointInPoly(pt, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}
// Edge length labels for a traced boundary, in screen/canvas coordinates:
// outer labels sit outside the outline, inner labels inside, rotated along
// the wall and kept upright. `toXY` maps a PDF point to the target space.
function bpEdgeLabels(pts, inPerUnit, toXY, outward, minPx) {
    const out = [];
    if (!pts || pts.length < 2 || !inPerUnit) return out;
    const xy = pts.map(toXY);
    xy.forEach((a, i) => {
        const b = xy[(i + 1) % xy.length];
        const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
        const inches = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * inPerUnit;
        const lenPx = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (inches < 6 || lenPx < (minPx || 18)) return;
        const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
        let nx = -(b[1] - a[1]) / lenPx, ny = (b[0] - a[0]) / lenPx;
        const probeIn = bpPointInPoly([mx + nx * 3, my + ny * 3], xy);
        if (probeIn === outward) { nx = -nx; ny = -ny; }
        let ang = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
        if (ang > 90) ang -= 180; else if (ang < -90) ang += 180;
        out.push({ x: mx, y: my, nx, ny, ang, i, text: bpFmtFtInQ(inches) });
    });
    return out;
}
function bpDrawTakeoffs(parts, poly) {
    const list = BP.state.takeoffs && BP.state.takeoffs[BP.pageNum];
    if (!list || !list.length) return;
    const active = bpActiveTakeoff(false);
    list.forEach(t => {
        if (t === active) return;
        if (t.outer) parts.push(`<polygon class="bp-to-faint" points="${poly(t.outer)}"/>`);
    });
    if (!active) return;
    const sc = bpTakeoffScale(active).inPerUnit;
    [['outer', true], ['inner', false]].forEach(([k, outward]) => {
        const pts = active[k];
        if (!pts) return;
        parts.push(`<polygon class="bp-to-${k}" points="${poly(pts)}"/>`);
        bpEdgeLabels(pts, sc, bpToCss, outward, 26).forEach(l => {
            const off = outward ? 9 : 8;
            const x = l.x + l.nx * off, y = l.y + l.ny * off;
            parts.push(`<text class="bp-edge-label bp-edge-${k}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" transform="rotate(${l.ang.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})">${escapeHtml(l.text)}</text>`);
        });
    });
}
const BP_BASIS_LABEL = { outer: 'outer boundary', inner: 'inner boundary', mid: 'wall centers' };
function bpRenderTakeoff() {
    if (!BP.pdf) return;
    bpFillLoadSelect();
    const list = bpTakeoffs();
    const t = bpActiveTakeoff(false);
    const sel = document.getElementById('bpToSelect');
    sel.innerHTML = list.length
        ? list.map((x, i) => `<option value="${i}"${x === t ? ' selected' : ''}>${escapeHtml(x.name || `Unit ${i + 1}`)}</option>`).join('')
        : '<option value="">No units traced on this sheet</option>';
    document.getElementById('bpToName').value = t ? t.name || '' : '';
    document.getElementById('bpToKnown').value = t ? t.known || '' : '';
    document.getElementById('bpToBasis').value = t ? t.basis || 'outer' : 'outer';
    bpLoadLayout(t).then(bpRenderLayoutUi).catch(() => {});
    bpRenderLayoutUi();
    const box = document.getElementById('bpToResults');
    if (!t || (!t.outer && !t.inner)) {
        box.innerHTML = `<div class="bp-to-note">Click <b>Trace outer boundary</b> and click around the outside of the unit's walls${BP.pdf.isImage ? '' : ', then <b>Trace inner boundary</b> along the inside face of the walls'}. Enter the known sq ft to size everything from it.</div>`;
        return;
    }
    const sheet = bpScale();
    const S = bpTakeoffScale(t);
    const oU = bpPolyAreaUnits(t.outer), iU = bpPolyAreaUnits(t.inner);
    const sqft = (units, sc) => units && sc ? units * sc * sc / 144 : 0;
    const fmt = v => v ? v.toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) : '—';
    const pct = (v, k) => v && k ? `${v >= k ? '+' : ''}${((v - k) / k * 100).toFixed(1)}%` : '';
    const rows = [];
    const head = `<tr><th></th>${sheet ? '<th>At sheet scale</th><th>vs. known</th>' : ''}${S.from === 'known' ? '<th>Sized from known sq ft</th>' : ''}</tr>`;
    const row = (label, units, perimUnits, noPct) => {
        const a = sqft(units, sheet), b = S.from === 'known' ? sqft(units, S.inPerUnit) : 0;
        const per = perimUnits && (S.from === 'known' ? S.inPerUnit : sheet) ? ` <small>(perimeter ${bpFmtFtInQ(perimUnits * (S.from === 'known' ? S.inPerUnit : sheet))})</small>` : '';
        rows.push(`<tr><td>${label}${per}</td>${sheet ? `<td class="num">${fmt(a)} sq ft</td><td class="num">${noPct ? '' : pct(a, S.known)}</td>` : ''}${S.from === 'known' ? `<td class="num">${fmt(b)} sq ft</td>` : ''}</tr>`);
    };
    if (t.outer) row('<span class="bp-dot bp-dot-outer"></span>Outer boundary', oU, bpPolyPerimUnits(t.outer));
    if (t.outer && t.inner) row('Wall centers (approx.)', (oU + iU) / 2);
    if (t.inner) row('<span class="bp-dot bp-dot-inner"></span>Inner boundary', iU, bpPolyPerimUnits(t.inner));
    if (t.outer && t.inner) row('Walls (outer \u2212 inner)', oU - iU, 0, true);
    const notes = [];
    if (S.from === 'known') {
        notes.push(`Sized so the <b>${BP_BASIS_LABEL[t.basis || 'outer']}</b> is exactly <b>${fmt(S.known)} sq ft</b>; wall lengths on the sheet and in the image use this.`);
        if (sheet) {
            const ratio = S.inPerUnit / sheet;
            notes.push(`That is ${ratio >= 1 ? '+' : ''}${((ratio - 1) * 100).toFixed(1)}% in length vs. the sheet's scale${Math.abs(ratio - 1) > 0.02 ? ' — the known figure is probably measured to a different boundary (compare the vs. known column), or includes space outside the traced outline (e.g. a balcony or storage).' : ' — the two agree closely.'}`);
            const cands = [['outer boundary', oU], ['wall centers', t.outer && t.inner ? (oU + iU) / 2 : 0], ['inner boundary', iU]].filter(c => c[1]);
            if (cands.length > 1) {
                const best = cands.map(c => [c[0], sqft(c[1], sheet)]).sort((x, y) => Math.abs(x[1] - S.known) - Math.abs(y[1] - S.known))[0];
                notes.push(`At the sheet scale, the known ${fmt(S.known)} sq ft is closest to the <span class="bp-to-best">${best[0]}</span> (${fmt(best[1])} sq ft).`);
            }
        }
    } else if (S.from === 'sheet') {
        notes.push('Using the sheet scale. Enter the known sq ft to size from it instead and compare.');
    } else {
        notes.push('Enter the known sq ft (or set the sheet scale) to get areas and wall lengths.');
    }
    if (t.basis === 'inner' && !t.inner) notes.push('Trace the inner boundary to size from it.');
    if (t.basis === 'mid' && !(t.outer && t.inner)) notes.push('Trace both boundaries to size from the wall centers.');
    box.innerHTML = `<table>${head}${rows.join('')}</table><div class="bp-to-note">${notes.join(' ')}</div>`;
}
// ---- Blank floorplan from the traces ----
// Draws the unit as a plain line floorplan: the outer trace as thick
// walls, the inner trace as thinner lines, and the part of the inner
// trace outside the outer one (the balcony) labeled "Balcony". It's made
// straight from the trace coordinates, so when it's used as the unit's
// floorplan the traced shape sits exactly on its lines. Room labels and
// appliances added in the editor (t.blankItems) are drawn on top.
const BP_BLANK_MAX = 1800;   // longest side of the drawing, px
function bpMakeBlankBase(t) {
    const shapes = bpPlShapes(t);
    const all = [].concat(...shapes.map(s => s.P));
    const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
    const s = BP_BLANK_MAX / Math.max(w, h);
    const pad = 110;
    const W = Math.round(w * s + pad * 2), H = Math.round(h * s + pad * 2);
    const toImg = P => [(P[0] - x0) * s + pad, (P[1] - y0) * s + pad];
    const fromImg = q => [(q[0] - pad) / s + x0, (q[1] - pad) / s + y0];
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#000'; ctx.lineJoin = 'miter'; ctx.lineCap = 'square';
    const path = P => { ctx.beginPath(); P.map(toImg).forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])); ctx.closePath(); };
    const inner = shapes.find(x => x.key === 'inner'), outer = shapes.find(x => x.key === 'outer');
    if (inner) { ctx.lineWidth = 4; path(inner.P); ctx.stroke(); }
    if (outer) { ctx.lineWidth = 8; path(outer.P); ctx.stroke(); }
    // Balcony: the part of the inner trace that's outside the outer trace.
    let balcony = null;
    if (inner && outer) {
        let n = 0, sx = 0, sy = 0, insideInner = 0;
        const step = Math.max(w, h) / 160;
        for (let x = x0; x <= x0 + w; x += step) for (let y = y0; y <= y0 + h; y += step) {
            if (!bpPointInPoly([x, y], inner.P)) continue;
            insideInner++;
            if (bpPointInPoly([x, y], outer.P)) continue;
            n++; sx += x; sy += y;
        }
        if (n > insideInner * 0.01) {
            // Label at the balcony point farthest from its edges near the centroid.
            let c = [sx / n, sy / n];
            if (!bpPointInPoly(c, inner.P) || bpPointInPoly(c, outer.P)) {
                let best = null, bd = Infinity;
                for (let x = x0; x <= x0 + w; x += step) for (let y = y0; y <= y0 + h; y += step) {
                    if (!bpPointInPoly([x, y], inner.P) || bpPointInPoly([x, y], outer.P)) continue;
                    const d = Math.hypot(x - c[0], y - c[1]);
                    if (d < bd) { bd = d; best = [x, y]; }
                }
                c = best || c;
            }
            balcony = c;   // its "Balcony" label is a movable item (bpBlankEnsureBalcony)
        }
    }
    // Image pixels per real inch (for true-size appliances); without any
    // scale, assume the unit is about 40 ft across.
    const sc = bpTakeoffScale(t);
    const ppi = sc.inPerUnit > 0 ? s / sc.inPerUnit : BP_BLANK_MAX / 480;
    // Where the traced shape sits on this image (see bpPlMap): scale s,
    // no rotation, its center c at the matching image point.
    const cImg = toImg(bpPlCenter(shapes));
    return { canvas, toImg, fromImg, ppi, center: cImg, balcony, place: { s, rot: 0, mirror: false, tx: cImg[0], ty: cImg[1] } };
}
// ---- Room labels and appliances ----
// Each item: { id, kind, text, x, y, rot, k } with x/y its center in the
// unit's page points (so it stays put on the walls), rot in degrees and
// k a size factor for labels. Appliances are drawn to true size.
const BP_BLANK_FONT = Math.round(Math.max(28, BP_BLANK_MAX / 40));
const BP_BLANK_ROOMS = ['Primary Bedroom', 'Bedroom', 'Bedroom 2', 'Bedroom 3', 'Living Room', 'Kitchen', 'Dining', 'Primary Bath', 'Bath', 'Half Bath', 'W/I Closet', 'Closet', 'Entry', 'Laundry', 'Pantry', 'Den', 'Office', 'Storage', 'Patio'];
const BP_BLANK_APPL = {
    wd:     { label: 'W/D (stackable)', w: 29, h: 29 },        // 2'5" × 2'5"
    wd2:    { label: 'W + D (side by side)', w: 58, h: 29 },   // two of those
    // resize: true = drag a corner (width and length); 'len' = drag an
    // end (length only); 'door' = drag an end of the opening (the swing grows with it).
    bath:   { label: 'Bath', w: 60, h: 30, resize: true },
    shower: { label: 'Shower', w: 36, h: 36, resize: true },
    toilet: { label: 'Toilet', w: 20, h: 28 },
    sink:   { label: 'Sink', w: 24, h: 20 },
    sink2:  { label: 'Double Sink', w: 33, h: 22 },
    stove:  { label: 'Stove', w: 30, h: 25 },
    fridge: { label: 'Fridge', w: 36, h: 30 },
    door:   { label: 'Door', w: 32, h: 32, resize: 'door' },
    ldoor:  { label: 'Laundry Doors', w: 60, h: 18, resize: 'ddoor', leaves: 2 },   // two leaves, each opened ~35°
    ldoor1: { label: 'Half Laundry Door', w: 30, h: 18, resize: 'ddoor', leaves: 1 },  // one of those leaves
    slider: { label: 'Sliding glass door', w: 72, h: 6, resize: true },
    // Gray add-ons.
    counter: { label: 'Countertop', w: 96, h: 25, resize: true },
    closet:  { label: 'Closet', w: 72, h: 8, resize: 'len' },     // a dashed line; h is just its grab area
    wicloset: { label: 'W/I Closet', w: 72, h: 60, resize: true }  // dashed U: back and both sides, open at the front
};
const BP_BLANK_GRAY = '#8a8a8a';
// Size of an item in image pixels, unrotated.
// Laundry doors: depth of two half-width leaves opened BP_LDOOR_ANG degrees.
const BP_LDOOR_ANG = 35;
function bpBlankDdoorH(w, leaves) { return w / (leaves || 2) * Math.sin(BP_LDOOR_ANG * Math.PI / 180) + 1; }
function bpBlankLabelLines(ctx, it) {
    const fs = BP_BLANK_FONT * (it.k || 1), text = String(it.text || '');
    ctx.font = `${fs}px Arial, sans-serif`;
    if (!it.bw) return [text];
    const out = [];
    text.split(/\n/).forEach(para => {
        let line = '';
        para.split(/\s+/).filter(Boolean).forEach(word => {
            const t = line ? line + ' ' + word : word;
            if (line && ctx.measureText(t).width > it.bw) { out.push(line); line = word; } else line = t;
        });
        out.push(line);
    });
    return out.length ? out : [''];
}
function bpBlankItemSize(ctx, it, ppi) {
    const A = BP_BLANK_APPL[it.kind];
    if (!A) {
        // Label: one line, or wrapped to its box width (it.bw, image px) when set.
        const fs = BP_BLANK_FONT * (it.k || 1), lines = bpBlankLabelLines(ctx, it);
        const w = it.bw ? it.bw + fs * 0.3 : Math.max(...lines.map(l => ctx.measureText(l).width)) + fs * 0.3;
        return [w, lines.length * fs * 1.2 + fs * 0.05];
    }
    if (!A.resize) return [A.w * ppi, A.h * ppi];
    const w = it.w || A.w;
    return [w * ppi, (A.resize === 'len' ? A.h : A.resize === 'door' ? w : A.resize === 'ddoor' ? bpBlankDdoorH(w, A.leaves) : it.h || A.h) * ppi];
    const fs = BP_BLANK_FONT * (it.k || 1);
    ctx.font = `${fs}px Arial, sans-serif`;
    return [ctx.measureText(it.text || '').width + fs * 0.3, fs * 1.25];
}
// A faucet coming off the back edge at (x, y): its base along the edge and the spout reaching over the basin.
function bpBlankFaucet(ctx, x, y, ppi, lw) {
    ctx.save();
    ctx.lineWidth = Math.max(1.5, lw * 0.6);
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x - 3 * ppi, y + 0.6 * ppi, 6 * ppi, 1.8 * ppi, 0.6 * ppi); else ctx.rect(x - 3 * ppi, y + 0.6 * ppi, 6 * ppi, 1.8 * ppi);
    ctx.fill(); ctx.stroke();
    ctx.lineWidth = Math.max(2, lw * 0.9); ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x, y + 2.4 * ppi); ctx.lineTo(x, y + 5.5 * ppi); ctx.stroke();
    ctx.restore();
}
function bpBlankDrawItem(ctx, it, B) {
    const c = B.toImg([it.x, it.y]);
    const [w, h] = bpBlankItemSize(ctx, it, B.ppi);
    ctx.save();
    ctx.translate(c[0], c[1]);
    ctx.rotate((it.rot || 0) * Math.PI / 180);
    ctx.strokeStyle = '#000'; ctx.fillStyle = '#000';
    ctx.lineJoin = 'miter'; ctx.lineCap = 'butt';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const ppi = B.ppi, lw = Math.max(2, Math.min(4, ppi * 1.2));
    const boxText = (txt, cx, size) => {
        ctx.font = `bold ${Math.round(Math.min(size * 0.34, BP_BLANK_FONT))}px Arial, sans-serif`;
        ctx.fillText(txt, cx, 1);
    };
    if (it.kind === 'label') {
        const fs = BP_BLANK_FONT * (it.k || 1), lines = bpBlankLabelLines(ctx, it);
        lines.forEach((l, i) => ctx.fillText(l, 0, (i - (lines.length - 1) / 2) * fs * 1.2));
    } else if (it.kind === 'wd') {
        ctx.lineWidth = lw;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
        boxText('W/D', 0, h);
    } else if (it.kind === 'wd2') {
        ctx.lineWidth = lw;
        ctx.strokeRect(-w / 2, -h / 2, w / 2, h);
        ctx.strokeRect(0, -h / 2, w / 2, h);
        boxText('W', -w / 4, h);
        boxText('D', w / 4, h);
    } else if (it.kind === 'bath') {
        // Tub: the outer box, the rounded basin inside it and the drain.
        ctx.lineWidth = lw;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
        const m = 3 * ppi, iw = w - 2 * m, ih = h - 2 * m, r = Math.min(ih / 2, 9 * ppi);
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(-iw / 2, -ih / 2, iw, ih, r); else ctx.rect(-iw / 2, -ih / 2, iw, ih);
        ctx.lineWidth = Math.max(1.5, lw * 0.6);
        ctx.stroke();
        ctx.beginPath(); ctx.arc(-iw / 2 + 7 * ppi, 0, Math.max(3, 1.5 * ppi), 0, Math.PI * 2); ctx.stroke();
    } else if (it.kind === 'shower') {
        // Shower: the pan with crossed diagonals and the center drain.
        ctx.lineWidth = lw;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
        ctx.lineWidth = Math.max(1, lw * 0.45);
        ctx.beginPath();
        ctx.moveTo(-w / 2, -h / 2); ctx.lineTo(w / 2, h / 2);
        ctx.moveTo(w / 2, -h / 2); ctx.lineTo(-w / 2, h / 2);
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(0, 0, Math.max(4, 2 * ppi), 0, Math.PI * 2); ctx.fill();
        ctx.lineWidth = Math.max(1.5, lw * 0.6); ctx.stroke();
    } else if (it.kind === 'toilet') {
        // Toilet (tank against the wall at the top): tank and bowl.
        ctx.lineWidth = Math.max(1.5, lw * 0.8);
        const th = 8 * ppi, tw = w;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(-tw / 2, -h / 2, tw, th, 1.5 * ppi); else ctx.rect(-tw / 2, -h / 2, tw, th);
        ctx.stroke();
        const bw = 15 * ppi, bh = h - th - 1 * ppi;
        ctx.beginPath();
        ctx.ellipse(0, -h / 2 + th + bh / 2 + 0.5 * ppi, bw / 2, bh / 2, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(0, -h / 2 + th + bh / 2 + 1.5 * ppi, bw / 2 - 2.5 * ppi, bh / 2 - 3 * ppi, 0, 0, Math.PI * 2);
        ctx.lineWidth = Math.max(1, lw * 0.45); ctx.stroke();
    } else if (it.kind === 'sink') {
        // Sink (back edge at the top): the cut-out, the basin and the faucet.
        ctx.lineWidth = lw;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
        ctx.lineWidth = Math.max(1.5, lw * 0.6);
        ctx.beginPath(); ctx.ellipse(0, 1.5 * ppi, w / 2 - 3 * ppi, h / 2 - 4.5 * ppi, 0, 0, Math.PI * 2); ctx.stroke();
        bpBlankFaucet(ctx, 0, -h / 2, ppi, lw);
    } else if (it.kind === 'sink2') {
        // Double (kitchen) sink: two narrower basins side by side, one faucet between them.
        ctx.lineWidth = lw;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
        ctx.lineWidth = Math.max(1.5, lw * 0.6);
        const m = 2 * ppi, gap = 2 * ppi, top = -h / 2 + 5 * ppi, bh = h / 2 - 2 * ppi - top, bw = (w - 2 * m - gap) / 2, r = Math.min(bw, bh) * 0.18;
        [-w / 2 + m, gap / 2].forEach(x0 => { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x0, top, bw, bh, r); else ctx.rect(x0, top, bw, bh); ctx.stroke(); });
        bpBlankFaucet(ctx, 0, -h / 2, ppi, lw);
    } else if (it.kind === 'stove') {
        // Range: the box, the control strip at the back and four burners.
        // Solid white inside, so a wall or countertop line under it is hidden.
        ctx.fillStyle = '#fff'; ctx.fillRect(-w / 2, -h / 2, w, h);
        ctx.lineWidth = lw;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
        ctx.lineWidth = Math.max(1.5, lw * 0.6);
        ctx.beginPath(); ctx.moveTo(-w / 2, -h / 2 + 3 * ppi); ctx.lineTo(w / 2, -h / 2 + 3 * ppi); ctx.stroke();
        const cy0 = 1.5 * ppi;
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sy]) => {
            const r = (sy < 0 ? 4 : 3.4) * ppi;
            ctx.beginPath(); ctx.arc(sx * w / 4, cy0 + sy * h / 4.6, r, 0, Math.PI * 2); ctx.stroke();
        });
    } else if (it.kind === 'fridge') {
        // Refrigerator: the box, the doors along the front and their handles.
        // Solid white inside, so a wall or countertop line under it is hidden.
        ctx.fillStyle = '#fff'; ctx.fillRect(-w / 2, -h / 2, w, h);
        ctx.lineWidth = lw;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
        ctx.lineWidth = Math.max(1.5, lw * 0.6);
        const fy = h / 2 - 3 * ppi;
        ctx.beginPath();
        ctx.moveTo(-w / 2, fy); ctx.lineTo(w / 2, fy);
        ctx.moveTo(0, fy); ctx.lineTo(0, h / 2);
        ctx.moveTo(-w / 2, -h / 2); ctx.lineTo(w / 2, fy);
        ctx.stroke();
    } else if (it.kind === 'door') {
        // Swinging door: the opening along the top edge, the leaf standing
        // open from the hinge and the arc of its swing. Flip = hinge side.
        if (it.flip) ctx.scale(-1, 1);
        const y0 = -h / 2;
        ctx.lineWidth = Math.max(4, lw * 1.6);     // the door itself, standing open
        ctx.beginPath(); ctx.moveTo(-w / 2, y0); ctx.lineTo(-w / 2, y0 + w); ctx.stroke();
        ctx.lineWidth = Math.max(1, lw * 0.45);    // the swing
        ctx.beginPath(); ctx.arc(-w / 2, y0, w, 0, Math.PI / 2); ctx.stroke();
    } else if (it.kind === 'ldoor') {
        // Laundry doors: two half-width leaves hinged at each end of the
        // opening (top edge), each shown partly open with its swing.
        const y0 = -h / 2, L = w / 2, a = BP_LDOOR_ANG * Math.PI / 180;
        [1, -1].forEach(sx => {
            ctx.save(); ctx.scale(sx, 1);
            ctx.lineWidth = Math.max(4, lw * 1.6);
            ctx.beginPath(); ctx.moveTo(-w / 2, y0); ctx.lineTo(-w / 2 + L * Math.cos(a), y0 + L * Math.sin(a)); ctx.stroke();
            ctx.lineWidth = Math.max(1, lw * 0.45);
            ctx.beginPath(); ctx.arc(-w / 2, y0, L, 0, a); ctx.stroke();
            ctx.restore();
        });
    } else if (it.kind === 'ldoor1') {
        // Half laundry door: one leaf hinged at the left end (Flip = right), partly open.
        if (it.flip) ctx.scale(-1, 1);
        const y0 = -h / 2, a = BP_LDOOR_ANG * Math.PI / 180;
        ctx.lineWidth = Math.max(4, lw * 1.6);
        ctx.beginPath(); ctx.moveTo(-w / 2, y0); ctx.lineTo(-w / 2 + w * Math.cos(a), y0 + w * Math.sin(a)); ctx.stroke();
        ctx.lineWidth = Math.max(1, lw * 0.45);
        ctx.beginPath(); ctx.arc(-w / 2, y0, w, 0, a); ctx.stroke();
    } else if (it.kind === 'slider') {
        // Sliding glass door: the wall is opened up across its width, with
        // two half-width panels on side-by-side tracks overlapping in the middle.
        ctx.fillStyle = '#fff';
        ctx.fillRect(-w / 2, -h / 2 - 6, w, h + 12);
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.moveTo(-w / 2, -h / 2 - 6); ctx.lineTo(-w / 2, h / 2 + 6);
        ctx.moveTo(w / 2, -h / 2 - 6); ctx.lineTo(w / 2, h / 2 + 6);
        ctx.stroke();
        ctx.lineWidth = Math.max(1, lw * 0.4);
        ctx.beginPath(); ctx.moveTo(-w / 2, -h / 2); ctx.lineTo(w / 2, -h / 2); ctx.moveTo(-w / 2, h / 2); ctx.lineTo(w / 2, h / 2); ctx.stroke();
        const ov = Math.min(3 * ppi, w * 0.05), t1 = h * 0.08, t2 = h * 0.34;
        ctx.lineWidth = Math.max(1.5, lw * 0.6);
        ctx.strokeRect(-w / 2, -t2, w / 2 + ov, t2 - t1);
        ctx.strokeRect(-ov, t1, w / 2 + ov, t2 - t1);
    } else if (it.kind === 'counter') {
        ctx.strokeStyle = BP_BLANK_GRAY; ctx.lineWidth = lw;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
    } else if (it.kind === 'closet') {
        ctx.strokeStyle = BP_BLANK_GRAY; ctx.lineWidth = Math.max(2, lw * 0.8);
        ctx.setLineDash([Math.max(8, 4 * ppi), Math.max(6, 3 * ppi)]);
        ctx.beginPath(); ctx.moveTo(-w / 2, 0); ctx.lineTo(w / 2, 0); ctx.stroke();
    } else if (it.kind === 'wicloset') {
        ctx.strokeStyle = BP_BLANK_GRAY; ctx.lineWidth = Math.max(2, lw * 0.8);
        ctx.setLineDash([Math.max(8, 4 * ppi), Math.max(6, 3 * ppi)]);
        ctx.beginPath(); ctx.moveTo(-w / 2, h / 2); ctx.lineTo(-w / 2, -h / 2); ctx.lineTo(w / 2, -h / 2); ctx.lineTo(w / 2, h / 2); ctx.stroke();
    }
    ctx.restore();
}
// The finished image: the walls plus every item.
function bpBlankCompose(B, items, sel) {
    const out = document.createElement('canvas');
    out.width = B.canvas.width; out.height = B.canvas.height;
    const ctx = out.getContext('2d');
    bpBlankPaint(ctx, B, items, sel);
    return out;
}
function bpBlankPaint(ctx, B, items, sel) {
    ctx.drawImage(B.canvas, 0, 0);
    (items || []).forEach(it => bpBlankDrawItem(ctx, it, B));
    const ids = [].concat(sel || []), chosen = (items || []).filter(x => ids.indexOf(x.id) !== -1);
    chosen.forEach(it => {
        const c = B.toImg([it.x, it.y]);
        const [w, h] = bpBlankItemSize(ctx, it, B.ppi);
        ctx.save();
        ctx.translate(c[0], c[1]); ctx.rotate((it.rot || 0) * Math.PI / 180);
        ctx.strokeStyle = '#2e7dd7'; ctx.lineWidth = 3; ctx.setLineDash([10, 6]);
        ctx.strokeRect(-w / 2 - 8, -h / 2 - 8, w + 16, h + 16);
        if (chosen.length === 1 && bpBlankResizable(it)) {
            // Outline-only handles, so the item and walls stay visible through them.
            ctx.setLineDash([]); ctx.lineWidth = 3;
            bpBlankHandles(it).forEach(([sx, sy]) => ctx.strokeRect(sx * w / 2 - 9, sy * h / 2 - 9, 18, 18));
        }
        ctx.restore();
    });
    // Rotation handle: drag it to turn the selection to any angle.
    const rh = chosen.length ? bpBlankRotHandle(chosen) : null;
    if (rh) {
        ctx.save();
        ctx.strokeStyle = '#2e7dd7'; ctx.lineWidth = 3; ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(rh.from[0], rh.from[1]); ctx.lineTo(rh.at[0], rh.at[1]); ctx.stroke();
        ctx.beginPath(); ctx.arc(rh.at[0], rh.at[1], 11, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(rh.at[0], rh.at[1], 5, -Math.PI * 0.9, Math.PI * 0.4); ctx.stroke();
        ctx.restore();
    }
}
// Where the rotation handle sits for the selected items (image px): above a
// single item (turning with it), or above the middle of a group's box.
function bpBlankRotHandle(sel) {
    if (!sel.length || !BP_BL.B) return null;
    const B = BP_BL.B, ctx = document.getElementById('bpModalCanvas').getContext('2d');
    if (sel.length === 1) {
        const it = sel[0], c = B.toImg([it.x, it.y]), [, h] = bpBlankItemSize(ctx, it, B.ppi);
        const a = (it.rot || 0) * Math.PI / 180, ux = Math.sin(a), uy = -Math.cos(a);
        const d0 = h / 2 + 8, d1 = d0 + 36;
        return { pivot: c, from: [c[0] + ux * d0, c[1] + uy * d0], at: [c[0] + ux * d1, c[1] + uy * d1] };
    }
    const bb = bpBlankBox(sel), cx = (bb[0] + bb[2]) / 2;
    return { pivot: [cx, (bb[1] + bb[3]) / 2], from: [cx, bb[1]], at: [cx, bb[1] - 36] };
}
// Turns the selection by deg from where it started (start = [{it, x, y, rot}]) around pivot (page point).
function bpBlankRotateFrom(start, pivot, deg) {
    const a = deg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), many = start.length > 1;
    start.forEach(o => {
        if (many) { const dx = o.x - pivot[0], dy = o.y - pivot[1]; o.it.x = pivot[0] + dx * cos - dy * sin; o.it.y = pivot[1] + dx * sin + dy * cos; }
        o.it.rot = Math.round(((((o.rot || 0) + deg) % 360) + 360) % 360 * 10) / 10;
    });
}
function bpBlankResizable(it) { if (it && it.kind === 'label') return true; const A = it && BP_BLANK_APPL[it.kind]; return !!(A && A.resize); }
// Resize handles: the corners, or just the two ends of a line.
function bpBlankHandles(it) {
    // Labels: corners scale the text, the side squares set the box width (text re-wraps).
    if (it.kind === 'label') return [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, 0], [1, 0]];
    const m = BP_BLANK_APPL[it.kind].resize;
    return m === 'len' ? [[-1, 0], [1, 0]] : (m === 'door' || m === 'ddoor') ? [[-1, -1], [1, -1]] : [[-1, -1], [1, -1], [1, 1], [-1, 1]];
}
// The corner handle of the selected resizable item under an image point.
function bpBlankHitHandle(q) {
    const it = bpBlankSelected();
    if (!bpBlankResizable(it)) return null;
    const ctx = document.getElementById('bpModalCanvas').getContext('2d');
    const c = BP_BL.B.toImg([it.x, it.y]), [w, h] = bpBlankItemSize(ctx, it, BP_BL.B.ppi);
    const a = (it.rot || 0) * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
    for (const [sx, sy] of bpBlankHandles(it)) {
        const lx = sx * w / 2, ly = sy * h / 2;
        const hx = c[0] + lx * cos - ly * sin, hy = c[1] + lx * sin + ly * cos;
        if (Math.abs(q[0] - hx) <= 16 && Math.abs(q[1] - hy) <= 16) {
            // The opposite corner (or other end) stays put while dragging.
            const mode = it.kind === 'label' ? 'label' : BP_BLANK_APPL[it.kind].resize, fx = -lx, fy = mode === true || mode === 'label' ? -ly : ly;
            return { it, sx, sy, a, mode, w0: w, h0: h, k0: it.k || 1, bw0: it.bw || 0, fixed: [c[0] + fx * cos - fy * sin, c[1] + fx * sin + fy * cos] };
        }
    }
    return null;
}
async function bpMakeBlank(t) {
    const B = bpMakeBlankBase(t);
    bpBlankEnsureBalcony(t, B);
    const canvas = bpBlankCompose(B, t.blankItems);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return { blob, place: B.place };
}
// ---- The editor (in the blank floorplan window) ----
const BP_BL = { open: false, t: null, B: null, sel: null, drag: null, zoom: 1 };
// Zoom: 1 = the whole floorplan fits the window.
function bpBlankFitWidth() {
    const st = document.querySelector('#bpModal .bp-modal-stage'), cv = document.getElementById('bpModalCanvas');
    const availW = st.clientWidth - 2, availH = parseFloat(getComputedStyle(st).maxHeight) || st.clientHeight || 600;
    return Math.max(50, Math.min(availW / cv.width, (availH - 4) / cv.height) * cv.width);
}
function bpBlankApplyZoom() {
    const cv = document.getElementById('bpModalCanvas');
    cv.style.width = (bpBlankFitWidth() * BP_BL.zoom).toFixed(1) + 'px';
    document.getElementById('bpBlankZoom').textContent = Math.round(BP_BL.zoom * 100) + '%';
}
// Zooms keeping the image point under (cx, cy) — client coords, default the stage middle — in place.
function bpBlankZoomBy(f, cx, cy) {
    const st = document.querySelector('#bpModal .bp-modal-stage'), cv = document.getElementById('bpModalCanvas');
    const sr = st.getBoundingClientRect();
    if (cx == null) { cx = sr.left + st.clientWidth / 2; cy = sr.top + st.clientHeight / 2; }
    const r0 = cv.getBoundingClientRect(), fx = (cx - r0.left) / r0.width, fy = (cy - r0.top) / r0.height;
    BP_BL.zoom = Math.max(1, Math.min(8, BP_BL.zoom * f));
    bpBlankApplyZoom();
    bpBlankPlaceBar();
    const r1 = cv.getBoundingClientRect();
    st.scrollLeft += (r1.left + fx * r1.width) - cx;
    st.scrollTop += (r1.top + fy * r1.height) - cy;
}
function bpBlankItems() { const t = BP_BL.t; return t ? (t.blankItems = t.blankItems || []) : []; }
// The balcony's label starts where it's drawn automatically and can then be
// moved (or deleted) like any other label.
function bpBlankEnsureBalcony(t, B) {
    if (!B.balcony || t.blankNoBalcony || (t.blankItems || []).some(i => i.auto === 'balcony')) return false;
    (t.blankItems = t.blankItems || []).unshift({ id: 'balcony', auto: 'balcony', kind: 'label', text: 'Balcony', k: 1, rot: 0, x: B.balcony[0], y: B.balcony[1] });
    return true;
}
function bpBlankFlip() { const it = bpBlankSelected(); if (!it || (it.kind !== 'door' && it.kind !== 'ldoor1')) return; it.flip = !it.flip; bpBlankChanged(); }
function bpBlankRedraw() {
    const cv = document.getElementById('bpModalCanvas');
    if (!BP_BL.B) return;
    if (cv.width !== BP_BL.B.canvas.width || cv.height !== BP_BL.B.canvas.height) { cv.width = BP_BL.B.canvas.width; cv.height = BP_BL.B.canvas.height; }
    const sel = bpBlankSelItems();
    bpBlankPaint(cv.getContext('2d'), BP_BL.B, bpBlankItems(), sel.map(x => x.id));
    const it = sel.length === 1 ? sel[0] : null;
    document.getElementById('bpBlankSelTools').style.display = sel.length ? '' : 'none';
    const grouped = sel.length > 1 && sel.every(x => x.g && x.g === sel[0].g);
    document.getElementById('bpBlankSelName').textContent = it ? (it.kind === 'label' ? `“${it.text}”` : BP_BLANK_APPL[it.kind].label) : sel.length ? `${sel.length} items${grouped ? ' (grouped)' : ''}` : '';
    document.getElementById('bpBlankGroup').style.display = sel.length > 1 && !grouped ? '' : 'none';
    document.getElementById('bpBlankUngroup').style.display = sel.some(x => x.g) ? '' : 'none';
    const A = it && BP_BLANK_APPL[it.kind];
    document.getElementById('bpBlankSelSize').textContent = !(A && A.resize) ? '' : A.resize === 'len' || A.resize === 'door' || A.resize === 'ddoor'
        ? `${bpFmtFtIn(it.w || A.w)}${A.resize === 'len' ? ' long' : ' wide'}` : `${bpFmtFtIn(it.w || A.w)} × ${bpFmtFtIn(it.h || A.h)}`;
    document.querySelectorAll('#bpBlankSelTools [data-label-only]').forEach(b => { b.style.display = it && it.kind === 'label' ? '' : 'none'; });
    document.getElementById('bpBlankAngleW').style.display = it ? '' : 'none';
    const ang = document.getElementById('bpBlankAngle');
    if (it && document.activeElement !== ang) ang.value = Math.round((((it.rot || 0) + 180) % 360 - 180) * 10) / 10;
    document.querySelectorAll('#bpBlankSelTools [data-door-only]').forEach(b => { b.style.display = it && (it.kind === 'door' || it.kind === 'ldoor1') ? '' : 'none'; });
    bpBlankPlaceBar();
}
// Puts the edit banner just above the selected item (below it if there's no room).
function bpBlankPlaceBar() {
    const bar = document.getElementById('bpBlankSelTools'), sel = bpBlankSelItems();
    if (!sel.length || bar.style.display === 'none') return;
    // Out of the way while an item is being dragged or resized; back once it's let go.
    const busy = !!(BP_BL.drag && BP_BL.drag.moved && !BP_BL.drag.pan);
    bar.style.visibility = busy ? 'hidden' : '';
    if (busy) return;
    const cv = document.getElementById('bpModalCanvas'), st = cv.parentElement;
    const k = cv.clientWidth / cv.width;
    if (!k) return;
    const bb = bpBlankBox(sel);
    // Keep clear of the rotation handle too, so the bar never covers it.
    const rh = bpBlankRotHandle(sel), t0 = Math.min(bb[1], rh ? rh.at[1] - 14 : bb[1]), b0 = Math.max(bb[3], rh ? rh.at[1] + 14 : bb[3]);
    const cx = cv.offsetLeft + (bb[0] + bb[2]) / 2 * k, top = cv.offsetTop + t0 * k, bottom = cv.offsetTop + b0 * k;
    const bw = bar.offsetWidth, bh = bar.offsetHeight;
    let y = top - bh - 6;
    if (y < st.scrollTop + 2) y = bottom + 6;
    const x = Math.max(st.scrollLeft + 2, Math.min(cx - bw / 2, st.scrollLeft + st.clientWidth - bw - 2));
    bar.style.left = x.toFixed(1) + 'px';
    bar.style.top = y.toFixed(1) + 'px';
}
// Saves the items with the unit (synced like the rest of the trace).
function bpBlankChanged() {
    bpSaveState();
    bpBlankRedraw();
}
// The part of the image currently on screen, in image pixels [x0, y0, x1, y1].
function bpBlankVisRect() {
    const W = BP_BL.B.canvas.width, H = BP_BL.B.canvas.height;
    const cv = document.getElementById('bpModalCanvas'), cr = cv.getBoundingClientRect(), sr = cv.parentElement.getBoundingClientRect();
    const k = cr.width ? W / cr.width : 1;
    let vis = [(Math.max(cr.left, sr.left) - cr.left) * k, (Math.max(cr.top, sr.top) - cr.top) * k, (Math.min(cr.right, sr.right) - cr.left) * k, (Math.min(cr.bottom, sr.bottom) - cr.top) * k];
    if (!(vis[2] - vis[0] > 20 && vis[3] - vis[1] > 20)) vis = [0, 0, W, H];
    return [Math.max(0, vis[0]), Math.max(0, vis[1]), Math.min(W, vis[2]), Math.min(H, vis[3])];
}
// Copy / paste (Ctrl/⌘+C, Ctrl/⌘+V): pastes a copy of the copied items a
// little down and to the right (further each paste), or in the middle of
// the screen if that would be out of view. Groups stay grouped (as a new group).
function bpBlankCopy() {
    const sel = bpBlankSelItems();
    if (!sel.length) return false;
    BP_BL.clip = { items: JSON.parse(JSON.stringify(sel)), n: 0 };
    return true;
}
function bpBlankPaste() {
    const C = BP_BL.clip;
    if (!C || !C.items.length || !BP_BL.B) return false;
    C.n++;
    const B = BP_BL.B, s = B.place.s, off = 24 * C.n / s;
    const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const groups = {};
    const copies = C.items.map(o => {
        const it = JSON.parse(JSON.stringify(o));
        it.id = newId();
        delete it.auto;
        if (it.g) it.g = groups[it.g] = groups[it.g] || 'g' + newId();
        it.x += off; it.y += off;
        return it;
    });
    // Keep the copies on screen.
    const vis = bpBlankVisRect(), bb = bpBlankBox(copies), cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
    if (cx < vis[0] || cx > vis[2] || cy < vis[1] || cy > vis[3]) {
        const dx = ((vis[0] + vis[2]) / 2 - cx) / s, dy = ((vis[1] + vis[3]) / 2 - cy) / s;
        copies.forEach(it => { it.x += dx; it.y += dy; });
    }
    const items = bpBlankItems();
    copies.forEach(it => items.push(it));
    bpBlankSetSel(copies.map(it => it.id));
    bpBlankChanged();
    return true;
}
function bpBlankAdd(kind, text) {
    const items = bpBlankItems();
    const B = BP_BL.B, ctx = document.getElementById('bpModalCanvas').getContext('2d');
    const it = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind, x: 0, y: 0, rot: 0 };
    if (kind === 'label') { it.text = text; it.k = 1; }
    if (kind !== 'label' && bpBlankResizable(it)) { it.w = BP_BLANK_APPL[kind].w; it.h = BP_BLANK_APPL[kind].h; }
    // New items go as near the middle of what's on screen (zoomed in or
    // not) as they can without covering an item that's already there.
    const box = (x, c) => { const [w, h] = bpBlankItemSize(ctx, x, B.ppi), r = (x.rot || 0) % 180 ? [h, w] : [w, h]; return [c[0] - r[0] / 2 - 6, c[1] - r[1] / 2 - 6, c[0] + r[0] / 2 + 6, c[1] + r[1] / 2 + 6]; };
    const taken = items.map(x => box(x, B.toImg([x.x, x.y])));
    const vis = bpBlankVisRect();
    const mid = [(vis[0] + vis[2]) / 2, (vis[1] + vis[3]) / 2], step = Math.max(8, Math.min(40, (vis[2] - vis[0]) / 14));
    const cands = [];
    for (let i = -14; i <= 14; i++) for (let j = -14; j <= 14; j++) cands.push([mid[0] + i * step, mid[1] + j * step]);
    cands.sort((u, v) => Math.hypot(u[0] - mid[0], u[1] - mid[1]) - Math.hypot(v[0] - mid[0], v[1] - mid[1]));
    const spot = cands.find(c => { const r = box(it, c); return r[0] >= vis[0] && r[1] >= vis[1] && r[2] <= vis[2] && r[3] <= vis[3] && !taken.some(q => r[0] < q[2] && q[0] < r[2] && r[1] < q[3] && q[1] < r[3]); }) || mid;
    const P = B.fromImg(spot);
    it.x = P[0]; it.y = P[1];
    items.push(it);
    bpBlankSetSel([it.id]);
    bpBlankChanged();
}
function bpBlankEventImg(e) {
    const cv = document.getElementById('bpModalCanvas'), r = cv.getBoundingClientRect();
    return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height];
}
// Topmost item under an image point.
function bpBlankHit(q) {
    const items = bpBlankItems(), ctx = document.getElementById('bpModalCanvas').getContext('2d');
    for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i], c = BP_BL.B.toImg([it.x, it.y]);
        const [w, h] = bpBlankItemSize(ctx, it, BP_BL.B.ppi);
        const a = -(it.rot || 0) * Math.PI / 180, dx = q[0] - c[0], dy = q[1] - c[1];
        const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
        if (Math.abs(lx) <= w / 2 + 8 && Math.abs(ly) <= h / 2 + 8) return it;
    }
    return null;
}
// Selection: BP_BL.sel is a single item; BP_BL.ids holds several
// (Ctrl/⌘-click, or a group). Clicking a grouped item picks its whole group.
function bpBlankSelected() { return BP_BL.sel ? bpBlankItems().find(x => x.id === BP_BL.sel) || null : null; }
function bpBlankSelIds() { return BP_BL.sel ? [BP_BL.sel] : (BP_BL.ids || []); }
function bpBlankSelItems() { const ids = bpBlankSelIds(); return bpBlankItems().filter(x => ids.indexOf(x.id) !== -1); }
function bpBlankSetSel(ids) {
    ids = Array.from(new Set(ids || []));
    BP_BL.sel = ids.length === 1 ? ids[0] : null;
    BP_BL.ids = ids.length > 1 ? ids : [];
}
function bpBlankGroupOf(it) { return it.g ? bpBlankItems().filter(x => x.g === it.g) : [it]; }
// Image-pixel box [x0, y0, x1, y1] around items (with the selection margin).
function bpBlankBox(list) {
    const ctx = document.getElementById('bpModalCanvas').getContext('2d');
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    list.forEach(it => {
        const c = BP_BL.B.toImg([it.x, it.y]), [w, h] = bpBlankItemSize(ctx, it, BP_BL.B.ppi);
        const a = (it.rot || 0) * Math.PI / 180, cos = Math.abs(Math.cos(a)), sin = Math.abs(Math.sin(a));
        const hw = (w * cos + h * sin) / 2 + 8, hh = (w * sin + h * cos) / 2 + 8;
        b = [Math.min(b[0], c[0] - hw), Math.min(b[1], c[1] - hh), Math.max(b[2], c[0] + hw), Math.max(b[3], c[1] + hh)];
    });
    return b;
}
// Rotates the selection by deg around its middle (each item turns too).
function bpBlankRotate(deg) {
    const sel = bpBlankSelItems();
    if (!sel.length) return;
    const bb = bpBlankBox(sel), pc = BP_BL.B.fromImg([(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2]);
    const a = deg * Math.PI / 180, cos = Math.round(Math.cos(a) * 1e9) / 1e9, sin = Math.round(Math.sin(a) * 1e9) / 1e9;
    sel.forEach(it => {
        if (sel.length > 1) { const dx = it.x - pc[0], dy = it.y - pc[1]; it.x = pc[0] + dx * cos - dy * sin; it.y = pc[1] + dx * sin + dy * cos; }
        it.rot = (((it.rot || 0) + deg) % 360 + 360) % 360;
    });
    bpBlankChanged();
}
function bpBlankGroup() {
    const sel = bpBlankSelItems();
    if (sel.length < 2) return;
    const g = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    sel.forEach(it => { it.g = g; });
    bpBlankChanged();
}
function bpBlankUngroup() { bpBlankSelItems().forEach(it => { delete it.g; }); bpBlankChanged(); }
// Layers: Forward puts the selection above the next item over it, Backward
// below the next item under it (or to the very top / bottom).
function bpBlankLayer(dir) {
    const items = bpBlankItems(), ids = bpBlankSelIds();
    if (!ids.length) return;
    const sel = items.filter(x => ids.indexOf(x.id) !== -1), rest = items.filter(x => ids.indexOf(x.id) === -1);
    const bb = bpBlankBox(sel);
    const overlaps = x => { const o = bpBlankBox([x]); return o[0] < bb[2] && bb[0] < o[2] && o[1] < bb[3] && bb[1] < o[3]; };
    let at;
    if (dir > 0) {
        // The first other item above the topmost selected one that overlaps it.
        const top = Math.max(...sel.map(x => items.indexOf(x)));
        const next = items.slice(top + 1).find(x => ids.indexOf(x.id) === -1 && overlaps(x));
        at = next ? rest.indexOf(next) + 1 : rest.length;
    } else {
        const bottom = Math.min(...sel.map(x => items.indexOf(x)));
        const prev = items.slice(0, bottom).reverse().find(x => ids.indexOf(x.id) === -1 && overlaps(x));
        at = prev ? rest.indexOf(prev) : 0;
    }
    rest.splice(at, 0, ...sel);
    items.splice(0, items.length, ...rest);
    bpBlankChanged();
}
function bpBlankResize(f) { const it = bpBlankSelected(); if (!it || it.kind !== 'label') return; it.k = Math.max(0.4, Math.min(3, (it.k || 1) * f)); bpBlankChanged(); }
function bpBlankDelete() {
    const items = bpBlankItems(), ids = bpBlankSelIds();
    if (!ids.length) return;
    if (items.some(x => x.auto === 'balcony' && ids.indexOf(x.id) !== -1)) BP_BL.t.blankNoBalcony = true;
    items.splice(0, items.length, ...items.filter(x => ids.indexOf(x.id) === -1));
    bpBlankSetSel([]); bpBlankChanged();
}
function bpBlankRename() {
    const it = bpBlankSelected();
    if (!it || it.kind !== 'label') return;
    const v = prompt('Label text:', it.text);
    if (v && v.trim()) { it.text = v.trim(); bpBlankChanged(); }
}
function bpBlankMenu() {
    const el = document.getElementById('bpBlankRooms');
    if (el.childElementCount) return;
    el.innerHTML = BP_BLANK_ROOMS.map(r => `<button type="button" class="bp-blank-item" data-room="${escapeHtml(r)}">${escapeHtml(r)}</button>`).join('');
}
// Shows the modal as the editor (blank floorplan) or as a plain preview.
function bpModalMode(blank) {
    const m = document.getElementById('bpModal');
    m.classList.toggle('bp-blank-mode', !!blank);
    document.getElementById('bpModalUse').style.display = blank ? '' : 'none';
    BP_BL.open = !!blank;
    if (!blank) { BP_BL.t = null; BP_BL.B = null; bpBlankSetSel([]); BP_BL.drag = null; }
}
function bpModalClose() {
    document.getElementById('bpModal').style.display = 'none';
    bpModalMode(false);
}
// Renders the final PNG (items, no selection box) for download / saving.
async function bpBlankFinish() {
    const t = BP_BL.t, B = BP_BL.B;
    if (!t || !B) return;
    const canvas = bpBlankCompose(B, t.blankItems);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    BP.blank = { t, res: { blob, place: B.place } };
    if (BP.lastImage) URL.revokeObjectURL(BP.lastImage.url);
    BP.lastImage = { url: URL.createObjectURL(blob), name: BP.blankName };
}
async function bpTakeoffImage() {
    const t = bpActiveTakeoff(false);
    if (!t || (!t.outer && !t.inner)) { alert('Trace the unit\'s outer and inner boundaries first.'); return; }
    bpSetStatus('Drawing the blank floorplan…');
    const safe = (t.name || 'Unit').replace(/[‐-―]/g, '-').replace(/[\\/:*?"<>|]+/g, '-').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim() || 'Unit';
    BP.blankName = `${safe} blank 2D.png`;
    BP_BL.t = t; BP_BL.B = bpMakeBlankBase(t); bpBlankSetSel([]); BP_BL.drag = null;
    if (bpBlankEnsureBalcony(t, BP_BL.B)) bpSaveState();
    bpBlankMenu();
    bpModalMode(true);
    document.getElementById('bpModalTitle').textContent = `${t.name || 'Unit'} — blank floorplan`;
    document.getElementById('bpModal').style.display = 'flex';
    bpBlankRedraw();
    BP_BL.zoom = 1; bpBlankApplyZoom();
    bpBlankRedraw();
    bpSetStatus('');
}
// Saves the blank floorplan to Documents › Floorplans (shared) and makes
// it this unit's floorplan, with the traced shape placed exactly on it.
async function bpUseBlank() {
    await bpBlankFinish();
    const B = BP.blank;
    if (!B) return;
    const t = B.t, name = BP.lastImage.name;
    const btn = document.getElementById('bpModalUse');
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
        const b64 = await docsReadBase64(B.res.blob);
        const entry = { id: docsNewId(), section: 'floorplans', title: name.replace(/\.png$/i, ''), name, size: B.res.blob.size, mime: 'image/png', print: 'full', added: new Date().toISOString() };
        await docsCachePut(entry.id, b64);
        await docsRunShare(entry, b64, 'Uploading', true);
        if (!DOC_UPLOADS.some(u => u.id === entry.id)) { DOC_UPLOADS.push(Object.assign({ localOnly: true }, entry)); docsPersistLocal(); }
        // Make it the unit's floorplan (the unit must be the active one).
        const list = bpTakeoffs(), i = list.indexOf(t);
        if (i >= 0) BP.toIdx[BP.pageNum] = i;
        await bpSetLayout(new Blob([B.res.blob], { type: 'image/png' }), name, 'site', 'up:' + entry.id);
        if (t.layout && BP.lay) {
            t.layout.place = Object.assign({ key: BP.lay.key, inner: !!t.inner, outer: !t.inner }, B.res.place);
            bpSaveState();
        }
        bpFillFloorplanSelect();
        bpModalClose();
        bpLayStatus(`“${name}” saved to Documents › Floorplans and set as this unit's floorplan — click “Place traced shape on floorplan” to add the measurements.`);
    } catch (err) {
        console.error(err);
        alert('Couldn’t save the blank floorplan (' + err.message + '). You can still download it.');
    } finally {
        btn.disabled = false; btn.textContent = 'Use as this unit’s floorplan';
    }
}
function bpWireBlank() {
    const cv = document.getElementById('bpModalCanvas');
    document.getElementById('bpBlankRooms').addEventListener('click', e => { const b = e.target.closest('[data-room]'); if (b && BP_BL.open) bpBlankAdd('label', b.dataset.room); });
    document.getElementById('bpBlankAppl').addEventListener('click', e => { const b = e.target.closest('[data-appl]'); if (b && BP_BL.open) bpBlankAdd(b.dataset.appl); });
    const custom = document.getElementById('bpBlankCustom');
    const addCustom = () => { const v = custom.value.trim(); if (v && BP_BL.open) { bpBlankAdd('label', v); custom.value = ''; } };
    document.getElementById('bpBlankCustomAdd').addEventListener('click', addCustom);
    custom.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } });
    document.getElementById('bpBlankRotL').addEventListener('click', () => bpBlankRotate(-90));
    document.getElementById('bpBlankRotR').addEventListener('click', () => bpBlankRotate(90));
    document.getElementById('bpBlankSmaller').addEventListener('click', () => bpBlankResize(1 / 1.15));
    document.getElementById('bpBlankLarger').addEventListener('click', () => bpBlankResize(1.15));
    document.getElementById('bpBlankRename').addEventListener('click', bpBlankRename);
    document.getElementById('bpBlankDelete').addEventListener('click', bpBlankDelete);
    document.getElementById('bpBlankFlip').addEventListener('click', bpBlankFlip);
    document.getElementById('bpBlankAngle').addEventListener('change', e => {
        const it = bpBlankSelected(), v = parseFloat(e.target.value);
        if (!it || !isFinite(v)) return;
        it.rot = Math.round((((v % 360) + 360) % 360) * 10) / 10;
        bpBlankChanged();
    });
    // Alt + scroll over the canvas turns the selection 1° a notch (Shift: 15°).
    cv.addEventListener('wheel', e => {
        if (!BP_BL.open || !e.altKey || !bpBlankSelIds().length) return;
        e.preventDefault();
        const step = (e.shiftKey ? 15 : 1) * (e.deltaY > 0 ? 1 : -1);
        const sel = bpBlankSelItems(), rh = bpBlankRotHandle(sel);
        bpBlankRotateFrom(sel.map(it => ({ it, x: it.x, y: it.y, rot: it.rot || 0 })), BP_BL.B.fromImg(rh.pivot), step);
        clearTimeout(BP_BL.wheelSave);
        bpBlankRedraw();
        BP_BL.wheelSave = setTimeout(bpBlankChanged, 400);
    }, { passive: false });
    document.querySelector('#bpModal .bp-modal-stage').addEventListener('scroll', () => { if (BP_BL.open) bpBlankPlaceBar(); });
    cv.addEventListener('pointerdown', e => {
        if (!BP_BL.open || e.button !== 0) return;
        const q = bpBlankEventImg(e);
        const rh = bpBlankRotHandle(bpBlankSelItems());
        if (rh && Math.hypot(q[0] - rh.at[0], q[1] - rh.at[1]) <= 16) {
            BP_BL.drag = { id: bpBlankSelIds()[0], rotate: true, pivotImg: rh.pivot, pivot: BP_BL.B.fromImg(rh.pivot), a0: Math.atan2(q[1] - rh.pivot[1], q[0] - rh.pivot[0]), start: bpBlankSelItems().map(it => ({ it, x: it.x, y: it.y, rot: it.rot || 0 })), moved: false };
            cv.setPointerCapture(e.pointerId);
            e.preventDefault();
            return;
        }
        const hd = bpBlankHitHandle(q);
        if (hd) {
            BP_BL.drag = { id: hd.it.id, resize: hd, moved: false };
            cv.setPointerCapture(e.pointerId);
            e.preventDefault();
            return;
        }
        const it = bpBlankHit(q);
        if (e.ctrlKey || e.metaKey) {
            // Ctrl/⌘-click adds an item (with its group) to the selection, or takes it out.
            if (it) {
                const g = bpBlankGroupOf(it).map(x => x.id), cur = bpBlankSelIds();
                bpBlankSetSel(g.every(id => cur.indexOf(id) !== -1) ? cur.filter(id => g.indexOf(id) === -1) : cur.concat(g));
                e.preventDefault();
            }
            bpBlankRedraw();
            return;
        }
        if (it && !(bpBlankSelIds().length > 1 && bpBlankSelIds().indexOf(it.id) !== -1)) bpBlankSetSel(bpBlankGroupOf(it).map(x => x.id));
        else if (!it) bpBlankSetSel([]);
        if (!it && BP_BL.zoom > 1) {
            // Drag the background to pan.
            const st = document.querySelector('#bpModal .bp-modal-stage');
            BP_BL.drag = { pan: true, x: e.clientX, y: e.clientY, sl: st.scrollLeft, stp: st.scrollTop };
            cv.setPointerCapture(e.pointerId);
            cv.style.cursor = 'grabbing';
            e.preventDefault();
        }
        if (it) {
            // Drags every selected item together.
            BP_BL.drag = { id: it.id, q0: q, start: bpBlankSelItems().map(x => ({ x, p: [x.x, x.y] })), moved: false };
            cv.setPointerCapture(e.pointerId);
            e.preventDefault();
        }
        bpBlankRedraw();
    });
    cv.addEventListener('pointermove', e => {
        const d = BP_BL.drag;
        if (!d) { if (BP_BL.open) { const q = bpBlankEventImg(e); const rh = bpBlankRotHandle(bpBlankSelItems()); const hh = bpBlankHitHandle(q); cv.style.cursor = rh && Math.hypot(q[0] - rh.at[0], q[1] - rh.at[1]) <= 16 ? 'grab' : hh && hh.mode === 'label' && !hh.sy ? 'ew-resize' : hh ? (/^(closet|door|ldoor1?)$/.test(bpBlankSelected().kind) ? 'ew-resize' : 'nwse-resize') : bpBlankHit(q) ? 'move' : BP_BL.zoom > 1 ? 'grab' : 'default'; } return; }
        if (d.pan) {
            const st = document.querySelector('#bpModal .bp-modal-stage');
            st.scrollLeft = d.sl - (e.clientX - d.x); st.scrollTop = d.stp - (e.clientY - d.y);
            return;
        }
        const it = bpBlankItems().find(x => x.id === d.id);
        if (!it) return;
        if (d.rotate) {
            // Free rotation; Shift snaps to 15° steps.
            const q = bpBlankEventImg(e);
            let deg = (Math.atan2(q[1] - d.pivotImg[1], q[0] - d.pivotImg[0]) - d.a0) * 180 / Math.PI;
            if (e.shiftKey) {
                const r0 = d.start.length === 1 ? d.start[0].rot : 0;
                deg = Math.round((r0 + deg) / 15) * 15 - r0;
            }
            bpBlankRotateFrom(d.start, d.pivot, deg);
            d.moved = true;
            bpBlankRedraw();
            return;
        }
        if (d.resize && d.resize.mode === 'label') {
            const r = d.resize, q = bpBlankEventImg(e), cos = Math.cos(r.a), sin = Math.sin(r.a);
            const dx = q[0] - r.fixed[0], dy = q[1] - r.fixed[1];
            const lx = dx * cos + dy * sin, ly = -dx * sin + dy * cos;
            const g = document.getElementById('bpModalCanvas').getContext('2d');
            if (!r.sy) {
                // Side: box width; the text re-wraps to fit.
                const fs = BP_BLANK_FONT * (it.k || 1);
                it.bw = Math.max(fs * 1.5, r.sx * lx - fs * 0.3);
            } else {
                // Corner: scale the whole label.
                const f = Math.max(0.15, ((r.sx * lx) / r.w0 + (r.sy * ly) / r.h0) / 2);
                it.k = Math.max(0.3, Math.min(6, r.k0 * f));
                if (r.bw0) it.bw = r.bw0 * it.k / r.k0;
            }
            const [w, h] = bpBlankItemSize(g, it, BP_BL.B.ppi);
            const mx = r.sx * w / 2, my = r.sy * h / 2;
            const P = BP_BL.B.fromImg([r.fixed[0] + mx * cos - my * sin, r.fixed[1] + mx * sin + my * cos]);
            it.x = P[0]; it.y = P[1]; d.moved = true;
            bpBlankRedraw();
            return;
        }
        if (d.resize) {
            // New size (whole inches, at least 6") from the fixed corner to the pointer.
            const r = d.resize, q = bpBlankEventImg(e), ppi = BP_BL.B.ppi, cos = Math.cos(r.a), sin = Math.sin(r.a);
            const dx = q[0] - r.fixed[0], dy = q[1] - r.fixed[1];
            const lx = dx * cos + dy * sin, ly = -dx * sin + dy * cos;
            const wi = Math.max(6, Math.round(r.sx * lx / ppi));
            const hi = r.mode === true ? Math.max(2, Math.round(r.sy * ly / ppi)) : r.mode === 'door' ? wi : r.mode === 'ddoor' ? bpBlankDdoorH(wi, BP_BLANK_APPL[it.kind].leaves) : it.h;
            const mx = r.sx * wi * ppi / 2, my = r.mode === true ? r.sy * hi * ppi / 2 : (r.mode === 'door' || r.mode === 'ddoor') ? -r.sy * hi * ppi / 2 : 0;
            const P = BP_BL.B.fromImg([r.fixed[0] + mx * cos - my * sin, r.fixed[1] + mx * sin + my * cos]);
            it.w = wi; it.h = hi; it.x = P[0]; it.y = P[1]; d.moved = true;
            bpBlankRedraw();
            return;
        }
        const q = bpBlankEventImg(e), s = BP_BL.B.place.s;
        const dx = (q[0] - d.q0[0]) / s, dy = (q[1] - d.q0[1]) / s;
        d.start.forEach(o => { o.x.x = o.p[0] + dx; o.x.y = o.p[1] + dy; });
        d.moved = true;
        bpBlankRedraw();
    });
    const up = () => { const d = BP_BL.drag; BP_BL.drag = null; if (d && d.pan) cv.style.cursor = 'grab'; if (d && d.moved) bpBlankChanged(); };
    document.getElementById('bpBlankZoomIn').addEventListener('click', () => bpBlankZoomBy(1.25));
    document.getElementById('bpBlankZoomOut').addEventListener('click', () => bpBlankZoomBy(1 / 1.25));
    document.getElementById('bpBlankZoomFit').addEventListener('click', () => { BP_BL.zoom = 1; bpBlankApplyZoom(); bpBlankPlaceBar(); });
    document.querySelector('#bpModal .bp-modal-stage').addEventListener('wheel', e => {
        if (!BP_BL.open || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        bpBlankZoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY);
    }, { passive: false });
    window.addEventListener('resize', () => { if (BP_BL.open) { bpBlankApplyZoom(); bpBlankPlaceBar(); } });
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('dblclick', e => { const it = bpBlankHit(bpBlankEventImg(e)); if (it && it.kind === 'label' && !(e.ctrlKey || e.metaKey)) { bpBlankSetSel([it.id]); bpBlankRedraw(); bpBlankRename(); } });
    cv.addEventListener('contextmenu', e => { if (BP_BL.open) e.preventDefault(); });   // Mac Ctrl-click
    document.getElementById('bpBlankGroup').addEventListener('click', bpBlankGroup);
    document.getElementById('bpBlankUngroup').addEventListener('click', bpBlankUngroup);
    document.getElementById('bpBlankFwd').addEventListener('click', () => bpBlankLayer(1));
    document.getElementById('bpBlankBack').addEventListener('click', () => bpBlankLayer(-1));
    // Keys while the editor is open (ahead of the sheet's own shortcuts).
    document.addEventListener('keydown', e => {
        if (!BP_BL.open) return;
        if (/input|textarea|select/i.test((document.activeElement || {}).tagName || '')) return;
        const it = bpBlankSelIds().length ? bpBlankSelItems() : null;
        if (e.key === '+' || e.key === '=') { bpBlankZoomBy(1.25); e.preventDefault(); e.stopImmediatePropagation(); return; }
        if (e.key === '-' || e.key === '_') { bpBlankZoomBy(1 / 1.25); e.preventDefault(); e.stopImmediatePropagation(); return; }
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && /^[cv]$/i.test(e.key)) {
            if (e.key.toLowerCase() === 'c' ? bpBlankCopy() : bpBlankPaste()) { e.preventDefault(); e.stopImmediatePropagation(); }
            return;
        }
        if (e.key === 'Escape') { if (it) { bpBlankSetSel([]); bpBlankRedraw(); } else bpModalClose(); }
        else if (!it) return;
        else if ((e.ctrlKey || e.metaKey) && (e.key === 'g' || e.key === 'G')) { if (e.shiftKey) bpBlankUngroup(); else bpBlankGroup(); }
        else if (e.key === 'Delete' || e.key === 'Backspace') bpBlankDelete();
        else if (e.key === 'r' || e.key === 'R') bpBlankRotate(e.shiftKey ? -90 : 90);
        else if (/^Arrow/.test(e.key)) {
            const step = (e.shiftKey ? 10 : 1) / BP_BL.B.place.s;
            const m = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
            it.forEach(x => { x.x += m[0]; x.y += m[1]; });
            bpBlankChanged();
        } else return;
        e.preventDefault();
        e.stopImmediatePropagation();
    }, true);
}
// Floorplans already on the site (Documents › Floorplans) to open here.
// Site floorplans: the MEDIA_Floorplans folder plus ones uploaded in
// Documents › Floorplans ("up:<id>"). Fetched as a Blob.
async function bpSiteFetch(ref) {
    let url = null;
    if (/^up:/.test(ref)) {
        const u = DOC_UPLOADS.find(x => 'up:' + x.id === ref);
        if (u) url = await docsUrlFor({ uploadId: u.id, fileId: u.fileId, mime: u.mime });
    } else url = fpUrl(ref);
    if (!url) throw new Error('not available');
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    const u = /^up:/.test(ref) && DOC_UPLOADS.find(x => 'up:' + x.id === ref);
    return u && !blob.type && u.mime ? new Blob([blob], { type: u.mime }) : blob;
}
function bpSiteLabel(ref) { const f = fpAllFiles().find(x => x.name === ref); return f ? fpEffectiveName(f) : ref; }
async function bpFillFloorplanSelect() {
    const sel = document.getElementById('bpFpSelect');
    try { await fpLoadList(false); } catch (e) {}
    const files = fpAllFiles().filter(f => !(DOC_META[fpMetaKey(f)] && DOC_META[fpMetaKey(f)].hidden)).map(f => ({ name: f.name, label: fpEffectiveName(f) }))
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
    const opts = files.map(f => `<option value="${escapeAttr(f.name)}">${escapeHtml(f.label)}</option>`).join('');
    sel.innerHTML = `<option value="">${files.length ? 'Or open a site floorplan\u2026' : 'No site floorplans found'}</option>` + opts;
    // Layout picker: 2D plans first.
    const two = files.filter(f => /(^|[-_ ])2d([-_ .]|$)/i.test(f.label)), rest = files.filter(f => two.indexOf(f) === -1);
    const o = list => list.map(f => `<option value="${escapeAttr(f.name)}">${escapeHtml(f.label)}</option>`).join('');
    document.getElementById('bpLaySelect').innerHTML = `<option value="">${files.length ? 'Choose a site floorplan\u2026' : 'No site floorplans found'}</option>` +
        (two.length ? `<optgroup label="2D plans">${o(two)}</optgroup>` : '') + (rest.length ? `<optgroup label="Other">${o(rest)}</optgroup>` : '');
}
function bpWireTakeoff() {
    const sel = document.getElementById('bpToSelect');
    sel.addEventListener('change', () => { BP.toIdx[BP.pageNum] = +sel.value; bpRenderTakeoff(); bpDrawOverlay(); });
    document.getElementById('bpToNew').addEventListener('click', () => {
        if (!BP.pdf) return;
        const list = bpTakeoffs();
        list.push({ name: '', known: '', basis: 'outer', outer: null, inner: null });
        BP.toIdx[BP.pageNum] = list.length - 1;
        bpSaveState(); bpRenderTakeoff(); bpDrawOverlay();
        document.getElementById('bpToName').focus();
    });
    document.getElementById('bpToDelete').addEventListener('click', () => {
        const list = bpTakeoffs(), t = bpActiveTakeoff(false);
        if (!t || !confirm(`Delete ${t.name || 'this unit'}'s traced boundaries?`)) return;
        list.splice(list.indexOf(t), 1);
        BP.toIdx[BP.pageNum] = list.length - 1;
        bpSaveState(); bpRenderTakeoff(); bpDrawOverlay();
    });
    const field = (id, key) => document.getElementById(id).addEventListener('input', e => {
        if (!BP.pdf) return;
        const t = bpActiveTakeoff(true);
        t[key] = e.target.value;
        bpSaveState();
        if (key === 'name') { const o = sel.options[sel.selectedIndex]; if (o) o.textContent = t.name || 'Unit'; else bpRenderTakeoff(); }
        else bpRenderTakeoff();
        bpDrawOverlay();
    });
    field('bpToName', 'name'); field('bpToKnown', 'known');
    document.getElementById('bpToBasis').addEventListener('change', e => {
        if (!BP.pdf) return;
        const t = bpActiveTakeoff(true);
        t.basis = e.target.value;
        bpSaveState(); bpRenderTakeoff(); bpDrawOverlay();
    });
    document.getElementById('bpToImage').addEventListener('click', () => { if (BP.pdf) bpTakeoffImage().catch(err => { console.error(err); bpSetStatus('Couldn\'t build the image (' + err.message + ').'); }); });
    document.getElementById('bpModalClose').addEventListener('click', bpModalClose);
    document.getElementById('bpModalUse').addEventListener('click', () => bpUseBlank());
    document.getElementById('bpModal').addEventListener('click', e => { if (e.target.id === 'bpModal') bpModalClose(); });
    bpWireBlank();
    document.getElementById('bpModalDownload').addEventListener('click', async () => {
        if (BP_BL.open) await bpBlankFinish();
        if (!BP.lastImage) return;
        const a = document.createElement('a');
        a.href = BP.lastImage.url; a.download = BP.lastImage.name;
        document.body.appendChild(a); a.click(); a.remove();
    });
    document.getElementById('bpFpSelect').addEventListener('change', async e => {
        const ref = e.target.value;
        if (!ref) return;
        const name = bpSiteLabel(ref);
        bpSetStatus(`Downloading ${name}\u2026`);
        try {
            const blob = await bpSiteFetch(ref);
            await bpOpenBlob(blob, name, 0, true);
        } catch (err) {
            bpSetStatus(`Couldn't open ${name} (${err.message}).`);
        }
    });
}

// ---- 2D layout overlay: line a marketing floorplan up with the sheet ----
// The layout (an image, or page 1 of a PDF) is drawn over the sheet with
// an affine matrix M that maps layout pixels to sheet points at scale 1
// (y down, like the screen). Two matched corners give position, size and
// rotation (plus a mirror switch); a third corner also absorbs mirroring
// and any stretch. The traced boundaries are measured on the true-scale
// sheet, then mapped back through M onto the original layout for export.
const BP_LAY_MAX = 2400;  // layout working size (longest side, PDFs)
BP.lay = null;            // { key, name, canvas, W, H } for the loaded layout
BP.align = null;          // { want, step: 'L' | 'S', pairs: [{ L, S }] }
function bpMatApply(M, p) { return [M[0] * p[0] + M[2] * p[1] + M[4], M[1] * p[0] + M[3] * p[1] + M[5]]; }
function bpMatInv(M) {
    const det = M[0] * M[3] - M[1] * M[2];
    if (!det) return null;
    const a = M[3] / det, b = -M[1] / det, c = -M[2] / det, d = M[0] / det;
    return [a, b, c, d, -(a * M[4] + c * M[5]), -(b * M[4] + d * M[5])];
}
// Sheet point (PDF units) <-> page point at scale 1 (y down).
function bpSheetToP(p) { return BP.v1.convertToViewportPoint(p[0], p[1]); }
function bpPToSheet(p) { return BP.v1.convertToPdfPoint(p[0], p[1]); }
// Fit M from matched pairs (layout px -> page point).
function bpFitLayout(pairs, mirror, W) {
    if (pairs.length >= 3) {
        // Affine through three points: solve for both rows.
        const [p1, p2, p3] = pairs;
        const A = [[p1.L[0], p1.L[1], 1], [p2.L[0], p2.L[1], 1], [p3.L[0], p3.L[1], 1]];
        const solve = (r) => {
            const det = m => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
            const D = det(A);
            if (Math.abs(D) < 1e-9) return null;
            return [0, 1, 2].map(k => det(A.map((row, i) => row.map((v, j) => j === k ? r[i] : v))) / D);
        };
        const X = solve([p1.S[0], p2.S[0], p3.S[0]]), Y = solve([p1.S[1], p2.S[1], p3.S[1]]);
        if (X && Y) return [X[0], Y[0], X[1], Y[1], X[2], Y[2]];
    }
    if (pairs.length < 2) return null;
    // Similarity (scale + rotation + move), on mirrored x when asked.
    const f = p => mirror ? [W - p[0], p[1]] : p;
    const l1 = f(pairs[0].L), l2 = f(pairs[1].L), s1 = pairs[0].S, s2 = pairs[1].S;
    const dl = [l2[0] - l1[0], l2[1] - l1[1]], ds = [s2[0] - s1[0], s2[1] - s1[1]];
    const den = dl[0] * dl[0] + dl[1] * dl[1];
    if (!den) return null;
    const ar = (ds[0] * dl[0] + ds[1] * dl[1]) / den, ai = (ds[1] * dl[0] - ds[0] * dl[1]) / den;
    const S = [ar, ai, -ai, ar, s1[0] - (ar * l1[0] - ai * l1[1]), s1[1] - (ai * l1[0] + ar * l1[1])];
    if (!mirror) return S;
    // Compose with the flip x -> W - x.
    return [-S[0], -S[1], S[2], S[3], S[0] * W + S[4], S[1] * W + S[5]];
}
// Initial placement: over the traced outline (or the middle of the view).
function bpLayoutDefaultM(t) {
    const pts = (t.inner || t.outer || []).map(bpSheetToP);
    let x0, y0, w, h;
    if (pts.length) {
        x0 = Math.min(...pts.map(p => p[0])); y0 = Math.min(...pts.map(p => p[1]));
        w = Math.max(...pts.map(p => p[0])) - x0; h = Math.max(...pts.map(p => p[1])) - y0;
    } else {
        const vp = document.getElementById('bpViewport'), st = document.getElementById('bpStage');
        w = vp.clientWidth / 3 / BP.zoom; h = vp.clientHeight / 3 / BP.zoom;
        x0 = (vp.scrollLeft - st.offsetLeft + vp.clientWidth / 3) / BP.zoom; y0 = (vp.scrollTop - st.offsetTop + vp.clientHeight / 3) / BP.zoom;
    }
    const s = Math.min(w / BP.lay.W, h / BP.lay.H);
    return [s, 0, 0, s, x0 + (w - BP.lay.W * s) / 2, y0 + (h - BP.lay.H * s) / 2];
}
// Turns a layout file (image or PDF page 1) into a canvas of fixed size.
async function bpLayoutCanvas(blob, name) {
    const canvas = document.createElement('canvas');
    if (/^image\//.test(blob.type || '') || BP_IMAGE_RE.test(name)) {
        const url = URL.createObjectURL(blob);
        try {
            const img = new Image();
            await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('not a readable image')); img.src = url; });
            canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0);
        } finally { URL.revokeObjectURL(url); }
    } else {
        const pdfjsLib = await docsLoadPdfJs();
        const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
        const page = await doc.getPage(1);
        const v = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: BP_LAY_MAX / Math.max(v.width, v.height) });
        canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        doc.destroy();
    }
    return canvas;
}
async function bpLoadLayout(t) {
    const L = t && t.layout;
    if (!L) { BP.lay = null; bpPlaceLayout(); return; }
    if (BP.lay && BP.lay.key === L.key) { bpPlaceLayout(); return; }
    let blob = null;
    try {
        if (L.src === 'site') blob = await bpSiteFetch(L.ref || L.name);
        else { const rec = await bpDbGetKey('layout:' + L.key); blob = rec && rec.blob; }
    } catch (e) {}
    if (!blob) { bpLayStatus(`Layout “${L.name}” isn't available in this browser — choose it again.`); BP.lay = null; bpPlaceLayout(); return; }
    const canvas = await bpLayoutCanvas(blob, L.name);
    BP.lay = { key: L.key, name: L.name, canvas, W: canvas.width, H: canvas.height };
    bpPlaceLayout();
}
function bpLayStatus(msg) { const el = document.getElementById('bpLayStatus'); if (el) el.textContent = msg || ''; }
// Choose a layout for the active unit.
async function bpSetLayout(blob, name, src, ref) {
    if (!BP.pdf) return;
    const t = bpActiveTakeoff(true);
    bpLayStatus(`Loading ${name}…`);
    try {
        const canvas = await bpLayoutCanvas(blob, name);
        const key = `${name}|${blob.size}`;
        if (src !== 'site') await bpDbPutKey('layout:' + key, { name, blob }).catch(() => {});
        BP.lay = { key, name, canvas, W: canvas.width, H: canvas.height };
        t.layout = { key, name, src, ref: ref || name, pairs: [], mirror: false, opacity: 60, show: true, outer: false, M: null };
        t.layout.M = bpLayoutDefaultM(t);
        bpSaveState();
        bpPlaceLayout(); bpRenderLayoutUi();
        bpLayStatus('Now click \u201cPlace traced shape on floorplan\u201d.');
    } catch (err) {
        console.error(err);
        bpLayStatus(`Couldn't open ${name} (${err.message}).`);
    }
}
// Draws the overlay canvas over the sheet with the current matrix.
function bpPlaceLayout() {
    const stage = document.getElementById('bpStage');
    let el = document.getElementById('bpLayCanvas');
    const t = BP.pdf && bpActiveTakeoff(false);
    const L = t && t.layout;
    if (!BP.lay || !L || !L.M || !BP.viewport || !L.show) { if (el) el.style.display = 'none'; return; }
    if (el !== BP.lay.canvas) {
        if (el) el.remove();
        el = BP.lay.canvas;
        el.id = 'bpLayCanvas';
        el.className = 'bp-lay-canvas';
        el.style.width = BP.lay.W + 'px'; el.style.height = BP.lay.H + 'px';
        stage.insertBefore(el, document.getElementById('bpOverlay'));
    }
    const z = BP.zoom, M = L.M;
    el.style.display = 'block';
    el.style.transform = `matrix(${M[0] * z}, ${M[1] * z}, ${M[2] * z}, ${M[3] * z}, ${M[4] * z}, ${M[5] * z})`;
    let op = (L.opacity == null ? 60 : L.opacity) / 100;
    if (BP.align) op = BP.align.step === 'L' ? 0.9 : 0.25;
    el.style.opacity = op;
}
function bpRenderLayoutUi() {
    const t = BP.pdf && bpActiveTakeoff(false);
    const L = t && t.layout;
    const has = !!(L && BP.lay);
    document.getElementById('bpLayName').textContent = L ? L.name + (L.pairs && L.pairs.length >= 2 ? ` \u00b7 aligned on the blueprint (${L.pairs.length} points)` : '') : 'No floorplan chosen';
    ['bpLayAlign', 'bpLayAlign3', 'bpLayExport', 'bpPlaceBtn'].forEach(id => { document.getElementById(id).disabled = !has; });
    document.getElementById('bpLayAlign3').disabled = !has || !(L.pairs && L.pairs.length >= 2);
    document.getElementById('bpLayMirror').checked = !!(L && L.mirror);
    document.getElementById('bpLayShow').checked = !L || L.show !== false;
    document.getElementById('bpLayOuter').checked = !!(L && L.outer);
    document.getElementById('bpLayOpacity').value = L && L.opacity != null ? L.opacity : 60;
}
// ---- Alignment clicks ----
function bpStartAlign(want) {
    const t = bpActiveTakeoff(false);
    if (!t || !t.layout || !BP.lay) return;
    if (!t.layout.show) { t.layout.show = true; document.getElementById('bpLayShow').checked = true; }
    BP.align = { want, step: 'L', pairs: want === 3 ? (t.layout.pairs || []).slice(0, 2) : [] };
    bpSetTool('align');
    bpAlignHint();
    bpPlaceLayout();
}
function bpAlignHint() {
    const a = BP.align;
    if (!a) return;
    const n = a.pairs.length + 1;
    const ord = ['', 'first', 'second', 'third'][n] || '';
    document.getElementById('bpHint').textContent = a.step === 'L'
        ? `Align step ${a.pairs.length * 2 + 1}: click the ${ord} corner on the LAYOUT (pick a sharp corner far from the others). Esc cancels.`
        : `Align step ${a.pairs.length * 2 + 2}: click the SAME corner on the blueprint (snaps to the drawn lines).`;
}
async function bpAlignClick(e) {
    const t = bpActiveTakeoff(false), a = BP.align;
    if (!t || !t.layout || !a) return;
    let sheetPt = bpEventPdfPoint(e);
    if (a.step === 'L') {
        const inv = bpMatInv(t.layout.M);
        if (!inv) return;
        a.cur = bpMatApply(inv, bpSheetToP(sheetPt));
        a.step = 'S';
    } else {
        sheetPt = (await bpSnap(sheetPt, e)) || sheetPt;
        a.pairs.push({ L: a.cur, S: bpSheetToP(sheetPt) });
        a.step = 'L';
        if (a.pairs.length >= a.want) {
            const M = bpFitLayout(a.pairs, t.layout.mirror, BP.lay.W);
            if (M) { t.layout.M = M; t.layout.pairs = a.pairs; bpSaveState(); }
            BP.align = null;
            bpSetTool('pan');
            bpLayStatus(M ? `Aligned with ${a.pairs.length} points. Check the overlay, then trace the boundaries on the blueprint.` : 'Those points were too close together — try again with corners farther apart.');
            bpRenderLayoutUi(); bpPlaceLayout(); bpDrawOverlay();
            return;
        }
    }
    bpAlignHint(); bpPlaceLayout(); bpDrawOverlay();
}
// Markers for the alignment clicks so far.
function bpDrawAlignMarks(parts) {
    const a = BP.align, t = BP.pdf && bpActiveTakeoff(false);
    if (!a || !t || !t.layout) return;
    const z = BP.zoom;
    const mark = (P, color, label) => parts.push(`<circle cx="${P[0] * z}" cy="${P[1] * z}" r="6" fill="none" stroke="${color}" stroke-width="2.5"/><text class="bp-m-label" x="${P[0] * z + 8}" y="${P[1] * z - 8}">${label}</text>`);
    a.pairs.forEach((p, i) => { mark(bpMatApply(t.layout.M, p.L), '#e0441b', `L${i + 1}`); mark(p.S, '#18a058', `B${i + 1}`); });
    if (a.step === 'S' && a.cur) mark(bpMatApply(t.layout.M, a.cur), '#e0441b', `L${a.pairs.length + 1}`);
}
// ---- Export: the original layout with the measurements drawn on it ----
async function bpExportLayout() {
    const t = bpActiveTakeoff(false);
    const L = t && t.layout;
    if (!L || !BP.lay) { alert('Choose a layout first.'); return; }
    if (!L.pairs || L.pairs.length < 2) { alert('Align the layout first (match two corners).'); return; }
    if (!t.inner && !t.outer) { alert('Trace the inner boundary on the blueprint first.'); return; }
    const S = bpTakeoffScale(t);
    if (!S.inPerUnit) { alert('Enter the known sq ft (or set the sheet scale) first.'); return; }
    const inv = bpMatInv(L.M);
    const src = BP.lay.canvas;
    // Work at >= 1800px wide so text stays crisp on small images.
    const k = Math.max(1, 1800 / src.width);
    const W = Math.round(src.width * k), H = Math.round(src.height * k);
    const strip = Math.round(Math.max(70, W / 22));
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H + strip;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H + strip);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, W, H);
    const toXY = p => { const q = bpMatApply(inv, bpSheetToP(p)); return [q[0] * k, q[1] * k]; };
    const font = Math.round(Math.max(13, W / 95));
    // Dimension line along each wall, offset into the room (or out, for
    // the outer boundary), with end ticks and the length on a white tag.
    const dims = (pts, color, outward) => {
        const xy = pts.map(toXY);
        const off = font * 1.3;
        xy.forEach((a, i) => {
            const b = xy[(i + 1) % xy.length];
            const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
            const inches = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * S.inPerUnit;
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (inches < 6 || len < font * 3.2) return;
            let nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
            const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
            if (bpPointInPoly([mx + nx * 3, my + ny * 3], xy) === outward) { nx = -nx; ny = -ny; }
            const ax = a[0] + nx * off, ay = a[1] + ny * off, bx = b[0] + nx * off, by = b[1] + ny * off;
            const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, tick = font * 0.45;
            ctx.strokeStyle = color; ctx.lineWidth = Math.max(1.2, font / 11);
            ctx.beginPath();
            ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
            [[ax, ay], [bx, by]].forEach(([x, y]) => { ctx.moveTo(x - (ux - nx) * tick, y - (uy - ny) * tick); ctx.lineTo(x + (ux - nx) * tick, y + (uy - ny) * tick); });
            ctx.stroke();
            const text = bpFmtFtInQ(inches);
            let ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
            if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
            ctx.save();
            ctx.translate((ax + bx) / 2, (ay + by) / 2); ctx.rotate(ang);
            ctx.font = `700 ${font}px Arial, sans-serif`;
            const tw = ctx.measureText(text).width + font * 0.6;
            ctx.fillStyle = 'rgba(255,255,255,0.92)';
            ctx.fillRect(-tw / 2, -font * 0.7, tw, font * 1.4);
            ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(text, 0, 1);
            ctx.restore();
        });
    };
    if (t.inner) dims(t.inner, '#c0392b', false);
    if (t.outer && (L.outer || !t.inner)) dims(t.outer, '#1f5fd1', true);
    // Bottom strip: unit, known sq ft and the measured areas.
    const sq = pts => pts ? (bpPolyAreaUnits(pts) * S.inPerUnit * S.inPerUnit / 144).toLocaleString('en-US', { maximumFractionDigits: 0 }) : '';
    ctx.fillStyle = '#f6f4f1'; ctx.fillRect(0, H, W, strip);
    ctx.fillStyle = '#231f20'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const fs = Math.round(strip * 0.3);
    ctx.font = `700 ${fs}px Arial, sans-serif`;
    const bits = [t.name || ''];
    if (S.known) bits.push(`${S.known.toLocaleString('en-US')} sq ft`);
    ctx.fillText(bits.filter(Boolean).join('  ·  '), fs, H + strip * 0.36);
    ctx.font = `${Math.round(fs * 0.72)}px Arial, sans-serif`;
    ctx.fillStyle = '#5f5a55';
    const det = [];
    if (t.inner) det.push(`Interior ${sq(t.inner)} sq ft (red, inside face of walls)`);
    if (t.outer) det.push(`To outside of walls ${sq(t.outer)} sq ft`);
    det.push('Dimensions measured from the construction drawings; approximate');
    ctx.fillText(det.join('  ·  '), fs, H + strip * 0.74);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (BP.lastImage) URL.revokeObjectURL(BP.lastImage.url);
    const url = URL.createObjectURL(blob);
    const base = L.name.replace(/\.[a-z0-9]+$/i, '');
    const safe = `${base} measured`.replace(/[‐-―]/g, '-').replace(/[\\/:*?"<>|]+/g, '-').replace(/[^\x20-\x7e]/g, '').trim();
    BP.lastImage = { url, name: `${safe}.png` };
    document.getElementById('bpModalTitle').textContent = `${L.name} — with measurements`;
    document.getElementById('bpModalImg').src = url;
    bpModalMode(false);
    document.getElementById('bpModal').style.display = 'flex';
}
function bpWireLayout() {
    document.getElementById('bpLaySelect').addEventListener('change', async e => {
        const ref = e.target.value;
        e.target.value = '';
        if (!ref || !BP.pdf) return;
        const name = bpSiteLabel(ref);
        bpLayStatus(`Downloading ${name}\u2026`);
        try {
            await bpSetLayout(await bpSiteFetch(ref), name, 'site', ref);
        } catch (err) { bpLayStatus(`Couldn't open ${name} (${err.message}).`); }
    });
    const file = document.getElementById('bpLayFile');
    file.addEventListener('change', () => {
        const f = file.files && file.files[0];
        file.value = '';
        if (f && BP.pdf) bpSetLayout(f, f.name, 'upload');
    });
    document.getElementById('bpLayAlign').addEventListener('click', () => bpStartAlign(2));
    document.getElementById('bpLayAlign3').addEventListener('click', () => bpStartAlign(3));
    const L = () => { const t = BP.pdf && bpActiveTakeoff(false); return t && t.layout; };
    document.getElementById('bpLayMirror').addEventListener('change', e => {
        const l = L(); if (!l) return;
        l.mirror = e.target.checked;
        // Re-fit from the matched corners (2-point fits use the mirror switch).
        if (l.pairs && l.pairs.length === 2 && BP.lay) { const M = bpFitLayout(l.pairs, l.mirror, BP.lay.W); if (M) l.M = M; }
        else if (BP.lay && (!l.pairs || l.pairs.length < 2)) {
            // Not aligned yet: flip in place around the layout's middle.
            const c = bpMatApply(l.M, [BP.lay.W / 2, BP.lay.H / 2]);
            l.M = [-l.M[0], -l.M[1], l.M[2], l.M[3], 0, 0];
            const c2 = bpMatApply(l.M, [BP.lay.W / 2, BP.lay.H / 2]);
            l.M[4] = c[0] - c2[0]; l.M[5] = c[1] - c2[1];
        }
        bpSaveState(); bpPlaceLayout();
    });
    document.getElementById('bpLayOpacity').addEventListener('input', e => { const l = L(); if (!l) return; l.opacity = +e.target.value; bpSaveState(); bpPlaceLayout(); });
    document.getElementById('bpLayShow').addEventListener('change', e => { const l = L(); if (!l) return; l.show = e.target.checked; bpSaveState(); bpPlaceLayout(); });
    document.getElementById('bpLayOuter').addEventListener('change', e => { const l = L(); if (!l) return; l.outer = e.target.checked; bpSaveState(); });
    document.getElementById('bpLayExport').addEventListener('click', () => bpExportLayout().catch(err => { console.error(err); bpLayStatus('Couldn\'t build the image (' + err.message + ').'); }));
}

// ---- Place the traced shape on the floorplan image ----
// Opens the chosen floorplan full size with the unit's traced outline(s)
// on top, drawn to true scale from the blueprint. The shape can be
// dragged, resized from its corner handle, rotated and mirrored until
// it sits on the floorplan's walls; the export is that floorplan with
// the outline and every wall length drawn on it.
// Placement: image px = R(rot) * F(mirror) * s * (P - c) + (tx, ty),
// where P are page points (scale 1) and c the shape's center.
const BP_PL = { open: false, t: null, k: 1, drag: null };
function bpPlShapes(t) {
    const out = [];
    if (t.inner) out.push({ key: 'inner', pts: t.inner, P: t.inner.map(bpSheetToP) });
    if (t.outer) out.push({ key: 'outer', pts: t.outer, P: t.outer.map(bpSheetToP) });
    return out;
}
function bpPlCenter(shapes) {
    const all = [].concat(...shapes.map(s => s.P));
    const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}
function bpPlMap(pl, c) {
    const a = pl.rot * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
    return p => {
        let x = (p[0] - c[0]) * pl.s, y = (p[1] - c[1]) * pl.s;
        if (pl.mirror) x = -x;
        return [x * cos - y * sin + pl.tx, x * sin + y * cos + pl.ty];
    };
}
// Bounding box of the dark (drawn) pixels of the floorplan image.
function bpPlContentBox(canvas) {
    const k = Math.min(1, 500 / Math.max(canvas.width, canvas.height));
    const w = Math.max(1, Math.round(canvas.width * k)), h = Math.max(1, Math.round(canvas.height * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.drawImage(canvas, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    // Dark pixels only (wall lines), so color bands and light text don't count.
    const dark = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) dark[i] = d[i * 4 + 3] > 30 && (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3 < 125 ? 1 : 0;
    // The biggest block of rows (then columns) with dark pixels, allowing
    // small gaps: the plan itself, not a logo or a phone number off to the side.
    const block = (n, count, gap) => {
        let best = null, cur = null, miss = 0;
        for (let i = 0; i < n; i++) {
            const c = count(i);
            if (c > 0) { if (!cur) cur = { a: i, b: i, sum: 0 }; cur.b = i; cur.sum += c; miss = 0; }
            else if (cur && ++miss > gap) { if (!best || cur.sum > best.sum) best = cur; cur = null; miss = 0; }
        }
        if (cur && (!best || cur.sum > best.sum)) best = cur;
        return best;
    };
    const rowCount = y => { let c = 0; for (let x = 0; x < w; x++) c += dark[y * w + x]; return c > w * 0.004 ? c : 0; };
    const rows = block(h, rowCount, Math.round(h * 0.03));
    if (!rows) return { x: 0, y: 0, w: canvas.width, h: canvas.height };
    const colCount = x => { let c = 0; for (let y = rows.a; y <= rows.b; y++) c += dark[y * w + x]; return c > (rows.b - rows.a + 1) * 0.004 ? c : 0; };
    const cols = block(w, colCount, Math.round(w * 0.03)) || { a: 0, b: w - 1 };
    return { x: cols.a / k, y: rows.a / k, w: (cols.b - cols.a + 1) / k, h: (rows.b - rows.a + 1) / k };
}
// Fit the shape (at its current rotation/mirror) into the drawing.
function bpPlFit(pl, shapes, c, canvas) {
    const box = bpPlContentBox(canvas);
    const unit = Object.assign({}, pl, { s: 1, tx: 0, ty: 0 });
    const f = bpPlMap(unit, c);
    const pts = [].concat(...shapes.map(s => s.P)).map(f);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const sw = Math.max(...xs) - Math.min(...xs), sh = Math.max(...ys) - Math.min(...ys);
    pl.s = Math.min(box.w / sw, box.h / sh);
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2 * pl.s, cy = (Math.max(...ys) + Math.min(...ys)) / 2 * pl.s;
    pl.tx = box.x + box.w / 2 - cx; pl.ty = box.y + box.h / 2 - cy;
}
// From a corner alignment done on the sheet (layout px -> page point M):
// the matching similarity placement page point -> layout px.
function bpPlFromAlign(M, c) {
    const inv = bpMatInv(M);
    if (!inv) return null;
    const det = inv[0] * inv[3] - inv[1] * inv[2];
    const mirror = det < 0;
    const s = Math.sqrt(Math.abs(det));
    // Column for page x: R*F*s*[1,0] = s*[-cos or cos, sin]
    const rot = (mirror ? Math.atan2(-inv[1], -inv[0]) : Math.atan2(inv[1], inv[0])) * 180 / Math.PI;
    const q = bpMatApply(inv, c);
    return { s, rot, mirror, tx: q[0], ty: q[1] };
}
async function bpOpenPlace() {
    const t = bpActiveTakeoff(false);
    if (!t || (!t.inner && !t.outer)) { alert('Trace the unit\'s boundary on the blueprint first.'); return; }
    if (!t.layout || !BP.lay) { alert('Choose the floorplan image first (site floorplan or upload).'); return; }
    const S = bpTakeoffScale(t);
    if (!S.inPerUnit) { alert('Enter the known sq ft (or set the sheet scale) first, so lengths can be worked out.'); return; }
    const shapes = bpPlShapes(t), c = bpPlCenter(shapes);
    const L = t.layout;
    if (!L.place || L.place.key !== BP.lay.key) {
        const fromAlign = L.pairs && L.pairs.length >= 2 && L.M ? bpPlFromAlign(L.M, c) : null;
        L.place = Object.assign({ key: BP.lay.key, inner: true, outer: !t.inner }, fromAlign || { s: 1, rot: 0, mirror: false, tx: 0, ty: 0 });
        if (!fromAlign) bpPlFit(L.place, shapes, c, BP.lay.canvas);
        bpSaveState();
    }
    BP_PL.t = t; BP_PL.shapes = shapes; BP_PL.c = c; BP_PL.S = S;
    const img = document.getElementById('bpPlaceImg'), src = BP.lay.canvas;
    const modal = document.getElementById('bpPlaceModal');
    modal.style.display = 'flex';
    const body = document.getElementById('bpPlaceBody');
    BP_PL.fitK = Math.min((body.clientWidth - 24) / src.width, (body.clientHeight - 24) / src.height, 1.5);
    BP_PL.zoom = 1;
    bpPlSize();
    document.getElementById('bpPlaceInner').checked = L.place.inner !== false && !!t.inner;
    document.getElementById('bpPlaceInner').disabled = !t.inner;
    document.getElementById('bpPlaceOuter').checked = !!L.place.outer && !!t.outer;
    document.getElementById('bpPlaceOuter').disabled = !t.outer;
    document.getElementById('bpPlaceTitle').textContent = `${t.name || 'Unit'} on ${L.name}`;
    BP_PL.open = true;
    bpPlDraw();
}
function bpPlDraw() {
    if (!BP_PL.open) return;
    const t = BP_PL.t, pl = t.layout.place, k = BP_PL.k;
    const f = bpPlMap(pl, BP_PL.c);
    const toDisp = P => { const q = f(P); return [q[0] * k, q[1] * k]; };
    const parts = [];
    const pts = [];
    BP_PL.shapes.forEach(sh => {
        if (!pl[sh.key]) return;
        const xy = sh.P.map(toDisp);
        pts.push(...xy);
        parts.push(`<polygon class="bp-pl-${sh.key}" points="${xy.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ')}"/>`);
        // Labels: page points -> display, but lengths from the sheet.
        const map = sheetPt => toDisp(bpSheetToP(sheetPt));
        const hidden = bpPlHidden(pl, sh.key, sh.pts.length);
        bpEdgeLabels(sh.pts, BP_PL.S.inPerUnit, map, sh.key === 'outer', bpPlLabelMinPx()).forEach(l => {
            const off = 9, x = l.x + l.nx * off, y = l.y + l.ny * off;
            const off2 = hidden.has(l.i);
            parts.push(`<text class="bp-edge-label bp-pl-edge bp-edge-${sh.key === 'outer' ? 'outer' : 'innerred'}${off2 ? ' bp-pl-off' : ''}" data-pl-edge="${sh.key}:${l.i}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" transform="rotate(${l.ang.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})"><title>${off2 ? 'Hidden \u2014 click to show in the download' : 'Click to hide from the download'}</title>${escapeHtml(l.text)}</text>`);
        });
    });
    if (pts.length) {
        const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
        const x0 = Math.min(...xs), y0 = Math.min(...ys), x1 = Math.max(...xs), y1 = Math.max(...ys);
        BP_PL.box = { x0, y0, x1, y1 };
        parts.unshift(`<rect class="bp-pl-hit" x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}"/>`);
        parts.push(`<rect class="bp-pl-handle" data-pl-handle="1" x="${x1 - 7}" y="${y1 - 7}" width="14" height="14"/>`);
        // Rotation handle above the middle of the shape.
        const rx = (x0 + x1) / 2, ry = y0 - 28;
        parts.push(`<line class="bp-pl-rotline" x1="${rx}" y1="${y0}" x2="${rx}" y2="${ry + 8}"/><circle class="bp-pl-rot" data-pl-rot="1" cx="${rx}" cy="${ry}" r="8"><title>Drag to rotate (Shift = 15\u00b0 steps)</title></circle>`);
    }
    document.getElementById('bpPlaceSvg').innerHTML = parts.join('');
    const deg = ((pl.rot % 360) + 360) % 360;
    const ri = document.getElementById('bpPlaceRotInput');
    if (document.activeElement !== ri) ri.value = (deg > 180 ? deg - 360 : deg).toFixed(1);
    document.getElementById('bpPlaceInfo').textContent = pl.mirror ? 'mirrored' : '';
}
function bpPlSave() { bpSaveState(); bpPlDraw(); }
// Sizes the floorplan for the current zoom (fit x zoom). The bitmap is
// capped at 1.5x the floorplan's own pixels; past that it's scaled up.
function bpPlSize() {
    const src = BP.lay.canvas, img = document.getElementById('bpPlaceImg');
    BP_PL.k = BP_PL.fitK * BP_PL.zoom;
    const W = Math.round(src.width * BP_PL.k), H = Math.round(src.height * BP_PL.k);
    const pk = Math.min(BP_PL.k, 1.5) * Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(src.width * pk), ph = Math.round(src.height * pk);
    if (img.width !== pw || img.height !== ph) {
        img.width = pw; img.height = ph;
        const g = img.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, pw, ph);
        g.imageSmoothingQuality = 'high';
        g.drawImage(src, 0, 0, pw, ph);
    }
    img.style.width = W + 'px'; img.style.height = H + 'px';
    const svg = document.getElementById('bpPlaceSvg');
    svg.setAttribute('width', W); svg.setAttribute('height', H);
    document.getElementById('bpPlaceZoom').textContent = Math.round(BP_PL.zoom * 100) + '%';
    bpPlDraw();
}
// Zoom keeping the point under (cx, cy) of the window still.
function bpPlZoomBy(f, cx, cy) {
    const body = document.getElementById('bpPlaceBody'), stage = document.getElementById('bpPlaceStage');
    if (cx === undefined) { cx = body.clientWidth / 2; cy = body.clientHeight / 2; }
    const ox = stage.offsetLeft - body.scrollLeft, oy = stage.offsetTop - body.scrollTop;
    const ix = (cx - ox) / BP_PL.k, iy = (cy - oy) / BP_PL.k;   // floorplan px under the pointer
    BP_PL.zoom = Math.max(0.5, Math.min(12, BP_PL.zoom * f));
    bpPlSize();
    body.scrollLeft = stage.offsetLeft + ix * BP_PL.k - cx;
    body.scrollTop = stage.offsetTop + iy * BP_PL.k - cy;
}
// The same "wall long enough to label" test the download uses, so the
// window shows exactly the lengths that will be exported.
function bpPlLabelMinPx() {
    const src = BP.lay.canvas, ke = Math.max(1, 1800 / src.width);
    const font = Math.round(Math.max(13, src.width * ke / 95));
    return font * 3 / ke * BP_PL.k;
}
// Wall lengths hidden from the download, per outline (by wall number;
// reset if the outline's corners change).
function bpPlHidden(pl, key, n) {
    const h = pl.hide && pl.hide[key];
    return new Set(h && h.n === n ? h.idx : []);
}
function bpPlToggleEdge(ref) {
    const [key, i] = ref.split(':'), P = BP_PL.t.layout.place, sh = BP_PL.shapes.find(s => s.key === key);
    if (!sh) return;
    const set = bpPlHidden(P, key, sh.pts.length), idx = +i;
    if (set.has(idx)) set.delete(idx); else set.add(idx);
    P.hide = P.hide || {};
    P.hide[key] = { n: sh.pts.length, idx: [...set] };
    bpPlSave();
}
function bpPlRotate(deg) {
    const pl = BP_PL.t.layout.place;
    // Rotate about the shape's middle on the image.
    const f = bpPlMap(pl, BP_PL.c), mid = f(BP_PL.c);
    pl.rot += deg;
    const f2 = bpPlMap(pl, BP_PL.c), mid2 = f2(BP_PL.c);
    pl.tx += mid[0] - mid2[0]; pl.ty += mid[1] - mid2[1];
    bpPlSave();
}
// Floorplan image with the outline and measurements, full resolution.
async function bpPlExport() {
    const t = BP_PL.t, L = t.layout, pl = L.place, S = BP_PL.S;
    const src = BP.lay.canvas;
    const k = Math.max(1, 1800 / src.width);
    const W = Math.round(src.width * k), H = Math.round(src.height * k);
    const strip = Math.round(Math.max(70, W / 22));
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H + strip;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H + strip);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, W, H);
    const f = bpPlMap(pl, BP_PL.c);
    const toXY = sheetPt => { const q = f(bpSheetToP(sheetPt)); return [q[0] * k, q[1] * k]; };
    const font = Math.round(Math.max(13, W / 95));
    const colors = { inner: '#c0392b', outer: '#1f5fd1' };
    BP_PL.shapes.forEach(sh => {
        if (!pl[sh.key]) return;
        const xy = sh.pts.map(toXY);
        ctx.beginPath();
        xy.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
        ctx.closePath();
        ctx.fillStyle = sh.key === 'inner' ? 'rgba(192,57,43,0.06)' : 'rgba(31,95,209,0.05)';
        ctx.fill();
        ctx.strokeStyle = colors[sh.key]; ctx.lineWidth = Math.max(2, font / 6); ctx.lineJoin = 'round';
        ctx.stroke();
        const hidden = bpPlHidden(pl, sh.key, sh.pts.length);
        bpEdgeLabels(sh.pts, S.inPerUnit, toXY, sh.key === 'outer', font * 3).forEach(l => {
            if (hidden.has(l.i)) return;   // hidden in the placement window
            const off = font * 0.95, x = l.x + l.nx * off, y = l.y + l.ny * off;
            ctx.save();
            ctx.translate(x, y); ctx.rotate(l.ang * Math.PI / 180);
            ctx.font = `700 ${font}px Arial, sans-serif`;
            const tw = ctx.measureText(l.text).width + font * 0.6;
            ctx.fillStyle = 'rgba(255,255,255,0.92)';
            ctx.fillRect(-tw / 2, -font * 0.7, tw, font * 1.4);
            ctx.fillStyle = colors[sh.key]; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(l.text, 0, 1);
            ctx.restore();
        });
    });
    const sq = pts => pts ? (bpPolyAreaUnits(pts) * S.inPerUnit * S.inPerUnit / 144).toLocaleString('en-US', { maximumFractionDigits: 0 }) : '';
    ctx.fillStyle = '#f6f4f1'; ctx.fillRect(0, H, W, strip);
    const fs = Math.round(strip * 0.3);
    ctx.fillStyle = '#231f20'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${fs}px Arial, sans-serif`;
    ctx.fillText([t.name || '', S.known ? `${S.known.toLocaleString('en-US')} sq ft` : ''].filter(Boolean).join('  ·  '), fs, H + strip * 0.36);
    ctx.font = `${Math.round(fs * 0.72)}px Arial, sans-serif`; ctx.fillStyle = '#5f5a55';
    const det = [];
    if (pl.inner && t.inner) det.push(`Interior (red) ${sq(t.inner)} sq ft`);
    if (pl.outer && t.outer) det.push(`To outside of walls (blue) ${sq(t.outer)} sq ft`);
    det.push('Measured from the construction drawings; approximate');
    ctx.fillText(det.join('  ·  '), fs, H + strip * 0.74);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const base = `${L.name.replace(/\.[a-z0-9]+$/i, '')} ${t.name || ''} measured`;
    a.download = base.replace(/[‐-―]/g, '-').replace(/[\\/:*?"<>|]+/g, '-').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim() + '.png';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
function bpWirePlace() {
    document.getElementById('bpPlaceBtn').addEventListener('click', () => bpOpenPlace().catch(err => { console.error(err); bpLayStatus('Couldn\'t open the floorplan (' + err.message + ').'); }));
    const close = () => { BP_PL.open = false; document.getElementById('bpPlaceModal').style.display = 'none'; };
    document.getElementById('bpPlaceClose').addEventListener('click', close);
    document.getElementById('bpPlaceModal').addEventListener('click', e => { if (e.target.id === 'bpPlaceModal') close(); });
    const pl = () => BP_PL.t.layout.place;
    document.getElementById('bpPlaceFit').addEventListener('click', () => { bpPlFit(pl(), BP_PL.shapes, BP_PL.c, BP.lay.canvas); bpPlSave(); });
    document.getElementById('bpPlaceRotInput').addEventListener('change', e => {
        const v = parseFloat(e.target.value);
        if (isNaN(v)) return;
        const P = pl();
        bpPlRotate(v - P.rot);
    });
    document.getElementById('bpPlaceZoomIn').addEventListener('click', () => bpPlZoomBy(1.4));
    document.getElementById('bpPlaceZoomOut').addEventListener('click', () => bpPlZoomBy(1 / 1.4));
    document.getElementById('bpPlaceZoomFit').addEventListener('click', () => { BP_PL.zoom = 1; bpPlSize(); });
    // Ctrl/⌘ + scroll (or a trackpad pinch) zooms the floorplan, not the page.
    document.getElementById('bpPlaceBody').addEventListener('wheel', e => {
        if (!BP_PL.open || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        bpPlZoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    document.getElementById('bpPlaceRotL').addEventListener('click', () => bpPlRotate(-90));
    document.getElementById('bpPlaceRotR').addEventListener('click', () => bpPlRotate(90));
    document.getElementById('bpPlaceRotL1').addEventListener('click', () => bpPlRotate(-1));
    document.getElementById('bpPlaceRotR1').addEventListener('click', () => bpPlRotate(1));
    document.getElementById('bpPlaceMirror').addEventListener('click', () => {
        const p = pl(), f = bpPlMap(p, BP_PL.c), mid = f(BP_PL.c);
        p.mirror = !p.mirror;
        const mid2 = bpPlMap(p, BP_PL.c)(BP_PL.c);
        p.tx += mid[0] - mid2[0]; p.ty += mid[1] - mid2[1];
        bpPlSave();
    });
    document.getElementById('bpPlaceInner').addEventListener('change', e => { pl().inner = e.target.checked; bpPlSave(); });
    document.getElementById('bpPlaceOuter').addEventListener('change', e => { pl().outer = e.target.checked; bpPlSave(); });
    document.getElementById('bpPlaceDownload').addEventListener('click', () => bpPlExport().catch(err => { console.error(err); alert('Couldn\'t build the image (' + err.message + ').'); }));
    const svg = document.getElementById('bpPlaceSvg');
    const pos = e => { const r = svg.getBoundingClientRect(); return [(e.clientX - r.left) / BP_PL.k, (e.clientY - r.top) / BP_PL.k]; };
    svg.addEventListener('pointerdown', e => {
        if (!BP_PL.open) return;
        const p = pos(e), P = pl();
        const mid = bpPlMap(P, BP_PL.c)(BP_PL.c);
        const edge = e.target.closest && e.target.closest('[data-pl-edge]');
        if (document.activeElement && document.activeElement.id === 'bpPlaceRotInput') document.activeElement.blur();
        if (e.target.getAttribute('data-pl-rot')) {
            BP_PL.drag = { mode: 'rotate', mid, a0: Math.atan2(p[1] - mid[1], p[0] - mid[0]), rot0: P.rot };
        } else if (e.target.getAttribute('data-pl-handle')) {
            BP_PL.drag = { mode: 'scale', s0: P.s, d0: Math.hypot(p[0] - mid[0], p[1] - mid[1]) || 1, mid, t0: [P.tx, P.ty] };
        } else if (edge) {
            // A click on a length hides/shows it; dragging from it still moves the shape.
            BP_PL.drag = { mode: 'move', p0: p, t0: [P.tx, P.ty], edge: edge.getAttribute('data-pl-edge'), x: e.clientX, y: e.clientY };
        } else if (BP_PL.box && p[0] * BP_PL.k >= BP_PL.box.x0 && p[0] * BP_PL.k <= BP_PL.box.x1 && p[1] * BP_PL.k >= BP_PL.box.y0 && p[1] * BP_PL.k <= BP_PL.box.y1) {
            BP_PL.drag = { mode: 'move', p0: p, t0: [P.tx, P.ty] };
        } else return;
        svg.setPointerCapture(e.pointerId);
        e.preventDefault();
    });
    svg.addEventListener('pointermove', e => {
        const d = BP_PL.drag;
        if (!d) return;
        const p = pos(e), P = pl();
        if (d.edge && !d.moved) { if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return; d.moved = true; }
        if (d.mode === 'rotate') {
            let rot = d.rot0 + (Math.atan2(p[1] - d.mid[1], p[0] - d.mid[0]) - d.a0) * 180 / Math.PI;
            if (e.shiftKey) rot = Math.round(rot / 15) * 15;
            P.rot = rot;
            // Turn about the shape's middle, which stays put.
            const mid2 = bpPlMap(P, BP_PL.c)(BP_PL.c);
            P.tx += d.mid[0] - mid2[0]; P.ty += d.mid[1] - mid2[1];
        } else if (d.mode === 'move') { P.tx = d.t0[0] + p[0] - d.p0[0]; P.ty = d.t0[1] + p[1] - d.p0[1]; }
        else {
            // Resize about the shape's middle, which stays put.
            const ratio = Math.max(0.05, Math.hypot(p[0] - d.mid[0], p[1] - d.mid[1]) / d.d0);
            P.s = d.s0 * ratio;
            const mid2 = bpPlMap(P, BP_PL.c)(BP_PL.c);
            P.tx += d.mid[0] - mid2[0]; P.ty += d.mid[1] - mid2[1];
        }
        bpPlDraw();
    });
    const end = () => {
        const d = BP_PL.drag;
        if (!d) return;
        BP_PL.drag = null;
        if (d.edge && !d.moved) { bpPlToggleEdge(d.edge); return; }
        bpSaveState();
    };
    svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
    document.addEventListener('keydown', e => {
        if (!BP_PL.open) return;
        const step = (e.shiftKey ? 10 : 1) / BP_PL.k;
        const P = pl();
        if (e.key === 'ArrowLeft') P.tx -= step; else if (e.key === 'ArrowRight') P.tx += step;
        else if (e.key === 'ArrowUp') P.ty -= step; else if (e.key === 'ArrowDown') P.ty += step;
        else if (e.key === '+' || e.key === '=') { bpPlScaleBy(e.shiftKey ? 1.01 : 1.002); return; }
        else if (e.key === '-' || e.key === '_') { bpPlScaleBy(e.shiftKey ? 1 / 1.01 : 1 / 1.002); return; }
        else if (e.key === 'Escape') { close(); return; }
        else return;
        e.preventDefault(); bpPlSave();
    });
}
function bpPlScaleBy(f) {
    const P = BP_PL.t.layout.place, mid = bpPlMap(P, BP_PL.c)(BP_PL.c);
    P.s *= f;
    const mid2 = bpPlMap(P, BP_PL.c)(BP_PL.c);
    P.tx += mid[0] - mid2[0]; P.ty += mid[1] - mid2[1];
    bpPlSave();
}

// ---- Precise drawing: snapping, straight lines, free movement ----
// Snapping is on by default. Ctrl (or Alt / ⌘) = free movement, no snap.
// Shift = straight line (exactly across or up/down from the previous
// point); with snapping it only sets the length, from the snapped point.
// Ctrl+Shift = free movement on a straight line.
function bpNoSnapKey(e) { return !!(e && (e.ctrlKey || e.altKey || e.metaKey)); }
async function bpConstrain(raw, prev, e) {
    const sp = bpNoSnapKey(e) ? null : await bpSnap(raw, e);
    let p = sp || raw;
    if (e && e.shiftKey && prev) {
        const a = bpToCss(prev), r = bpToCss(raw), q = bpToCss(p);
        // Direction from where the pointer is; length from the (snapped) point.
        const horiz = Math.abs(r[0] - a[0]) >= Math.abs(r[1] - a[1]);
        p = BP.viewport.convertToPdfPoint(horiz ? q[0] : a[0], horiz ? a[1] : q[1]);
    }
    return { p, snap: sp };
}
// ---- Edit tool: drag corners, or redraw a stretch between two corners ----
// Shapes that can be edited on this sheet: the active unit's traced
// boundaries and the sheet's length/area measurements.
function bpEditables() {
    const out = [];
    const t = BP.state.takeoffs && BP.state.takeoffs[BP.pageNum] ? bpActiveTakeoff(false) : null;
    if (t && t.outer) out.push({ id: 'to-outer', pts: t.outer, closed: true });
    if (t && t.inner) out.push({ id: 'to-inner', pts: t.inner, closed: true });
    (BP.state.measures[BP.pageNum] || []).forEach((m, i) => out.push({ id: 'm' + i, pts: m.pts, closed: m.type === 'area' }));
    return out;
}
function bpEditFind(id) { return bpEditables().find(s => s.id === id) || null; }
// Nearest corner within 9 screen pixels. Where corners overlap, the
// outline already picked wins, then closed outlines over lengths.
function bpHitVertex(e) {
    const stage = document.getElementById('bpStage').getBoundingClientRect();
    const x = e.clientX - stage.left, y = e.clientY - stage.top;
    let best = null, bs = Infinity;
    bpEditables().forEach(s => s.pts.forEach((p, i) => {
        const c = bpToCss(p), d = Math.hypot(c[0] - x, c[1] - y);
        if (d >= 9) return;
        const score = d - (BP.vsel && BP.vsel.id === s.id ? 4 : 0) - (s.closed ? 2 : 0) - (/^to-/.test(s.id) ? 1 : 0);
        if (score < bs) { bs = score; best = { id: s.id, idx: i }; }
    }));
    return best;
}
function bpEditChanged() {
    bpSaveState(); bpRenderMeasures(); bpRenderTakeoff(); bpDrawOverlay();
}
// Replaces the stretch of a closed outline between corners a and b with
// the newly clicked points (the shorter way round, by length).
function bpReplaceArc(pts, a, b, mid) {
    const n = pts.length;
    const arcLen = dir => { let L = 0; for (let i = a; i !== b; i = (i + dir + n) % n) { const j = (i + dir + n) % n; L += Math.hypot(pts[j][0] - pts[i][0], pts[j][1] - pts[i][1]); } return L; };
    const dir = arcLen(1) <= arcLen(-1) ? 1 : -1;
    const out = [pts[a]].concat(mid);
    for (let i = b; ; i = (i + dir + n) % n) { if (i === a) break; out.push(pts[i]); }
    return out;
}
function bpEditMouseDown(e) {
    if (BP.tool !== 'edit' || e.button !== 0 || BP.redraw) return false;
    const hit = bpHitVertex(e);
    if (!hit) return false;
    BP.vdrag = { id: hit.id, idx: hit.idx, x: e.clientX, y: e.clientY, moved: false };
    e.preventDefault();
    return true;
}
async function bpEditMouseMove(e) {
    const d = BP.vdrag;
    if (!d) return false;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return true;
    d.moved = true;
    const s = bpEditFind(d.id);
    if (!s) return true;
    const n = s.pts.length;
    const prev = s.closed ? s.pts[(d.idx - 1 + n) % n] : s.pts[d.idx === 0 ? 1 : d.idx - 1];
    const seq = ++BP.hoverSeq;
    const r = await bpConstrain(bpEventPdfPoint(e), prev, e);
    if (seq !== BP.hoverSeq || !BP.vdrag) return true;
    s.pts[d.idx] = r.p;
    BP.snapPt = r.snap;
    bpDrawOverlay();
    return true;
}
function bpEditMouseUp(e) {
    const d = BP.vdrag;
    if (!d) return;
    BP.vdrag = null;
    if (d.moved) { BP.snapPt = null; bpEditChanged(); return; }
    // A click on a corner: pick it, then a second corner on the same
    // closed outline starts redrawing the stretch between them.
    const sel = BP.vsel, s = bpEditFind(d.id);
    if (sel && sel.id === d.id && sel.idx === d.idx) { BP.vsel = null; }
    else if (sel && sel.id === d.id && s && s.closed) {
        BP.redraw = { id: d.id, a: sel.idx, b: d.idx };
        BP.vsel = null;
        BP.pending = [s.pts[sel.idx]];
        bpEditHint();
    } else BP.vsel = { id: d.id, idx: d.idx };
    bpDrawOverlay();
}
// Clicks while redrawing: add corners; clicking the end corner finishes.
async function bpEditClick(e) {
    const R = BP.redraw;
    if (!R) { if (BP.vsel) { BP.vsel = null; bpDrawOverlay(); } return; }
    const s = bpEditFind(R.id);
    if (!s) { BP.redraw = null; BP.pending = []; return; }
    const end = bpToCss(s.pts[R.b]);
    const st = document.getElementById('bpStage').getBoundingClientRect();
    if (Math.hypot(end[0] - (e.clientX - st.left), end[1] - (e.clientY - st.top)) < 10) {
        const mid = BP.pending.slice(1);
        const next = bpReplaceArc(s.pts, R.a, R.b, mid);
        s.pts.splice(0, s.pts.length, ...next);
        BP.redraw = null; BP.pending = []; BP.hover = null; BP.snapPt = null;
        bpEditHint();
        bpEditChanged();
        return;
    }
    const r = await bpConstrain(bpEventPdfPoint(e), BP.pending[BP.pending.length - 1], e);
    BP.pending.push(r.p);
    bpDrawOverlay();
}
function bpEditHint() {
    if (BP.tool !== 'edit') return;
    document.getElementById('bpHint').textContent = BP.redraw
        ? 'Redrawing: click the new corners, then click the 2nd orange point to finish. Esc cancels.'
        : 'Drag an orange point to move it (snaps; hold Ctrl for free, Shift for straight). Or click one point, then another on the same outline, and redraw the stretch between them. Delete removes a selected point.';
}
function bpEditKey(e) {
    if (BP.tool !== 'edit') return false;
    if (e.key === 'Escape' && (BP.redraw || BP.vsel)) { BP.redraw = null; BP.vsel = null; BP.pending = []; BP.hover = null; bpEditHint(); bpDrawOverlay(); return true; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && BP.vsel && !/input|textarea|select/i.test((document.activeElement || {}).tagName || '')) {
        const s = bpEditFind(BP.vsel.id);
        if (s && s.pts.length > (s.closed ? 3 : 2)) { s.pts.splice(BP.vsel.idx, 1); BP.vsel = null; bpEditChanged(); }
        e.preventDefault();
        return true;
    }
    return false;
}
// Orange corner handles while editing.
function bpDrawEditHandles(parts) {
    if (BP.tool !== 'edit') return;
    bpEditables().forEach(s => s.pts.forEach((p, i) => {
        const [x, y] = bpToCss(p);
        const selected = (BP.vsel && BP.vsel.id === s.id && BP.vsel.idx === i) || (BP.redraw && BP.redraw.id === s.id && (BP.redraw.a === i || BP.redraw.b === i));
        parts.push(`<circle class="bp-v-handle${selected ? ' sel' : ''}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${selected ? 6.5 : 5}"/>`);
    }));
}

// ---- Shared backend sync of traced units, scales and measurements ----
// Each blueprint file (matched by name + size, so every agent's copy of
// the same PDF lines up) has one backend record holding items:
//   s:<sheet>          that sheet's scale / calibration
//   m:<sheet>          that sheet's Length/Area measurements
//   t:<sheet>:<id>     one traced unit (outlines, known sq ft, placement)
// Every item carries the time it was last changed; merging keeps the
// newer copy of each item, so agents working on different units never
// overwrite each other, and a deleted item leaves a dated tombstone.
// The PDF itself is never synced.
const BP_SYNC = { busy: false, again: false, timer: null, retry: null };
function bpHash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
}
function bpSyncMeta() {
    const m = BP.state.sync = BP.state.sync || {};
    m.ts = m.ts || {}; m.h = m.h || {}; m.gone = m.gone || {};
    return m;
}
// The state as items (assigning ids/creation times to new units).
function bpSyncItems() {
    const items = {}, st = BP.state;
    Object.keys(st.scales || {}).forEach(pg => { if (st.scales[pg]) items['s:' + pg] = st.scales[pg]; });
    Object.keys(st.measures || {}).forEach(pg => { if ((st.measures[pg] || []).length) items['m:' + pg] = st.measures[pg]; });
    Object.keys(st.takeoffs || {}).forEach(pg => (st.takeoffs[pg] || []).forEach(t => {
        if (!t.id) t.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        if (!t.created) t.created = Date.now();
        items['t:' + pg + ':' + t.id] = t;
    }));
    return items;
}
// Stamps every item that changed (or disappeared) since the last look.
function bpSyncMark() {
    if (!BP.state) return false;
    const meta = bpSyncMeta(), items = bpSyncItems(), now = Date.now();
    let changed = false;
    Object.keys(items).forEach(k => {
        const h = bpHash(JSON.stringify(items[k]));
        if (meta.h[k] !== h || meta.gone[k]) { meta.h[k] = h; meta.ts[k] = now; delete meta.gone[k]; changed = true; }
    });
    Object.keys(meta.h).forEach(k => {
        if (!items[k]) { delete meta.h[k]; meta.gone[k] = true; meta.ts[k] = now; changed = true; }
    });
    return changed;
}
// Rebuilds sheets' scales, measurements and units from items.
function bpSyncApply(items) {
    const keepActive = {};
    Object.keys(BP.state.takeoffs || {}).forEach(pg => { const t = (BP.state.takeoffs[pg] || [])[BP.toIdx[pg]]; if (t && t.id) keepActive[pg] = t.id; });
    const st = { scales: {}, measures: {}, takeoffs: {}, sync: BP.state.sync };
    Object.keys(items).forEach(k => {
        const [kind, pg] = k.split(':');
        if (kind === 's') st.scales[pg] = items[k];
        else if (kind === 'm') st.measures[pg] = items[k];
        else if (kind === 't') (st.takeoffs[pg] = st.takeoffs[pg] || []).push(items[k]);
    });
    Object.keys(st.takeoffs).forEach(pg => st.takeoffs[pg].sort((a, b) => (a.created || 0) - (b.created || 0)));
    BP.state = st;
    BP.toIdx = {};
    Object.keys(keepActive).forEach(pg => { const i = (st.takeoffs[pg] || []).findIndex(t => t.id === keepActive[pg]); if (i >= 0) BP.toIdx[pg] = i; });
}
function bpSyncStatus(msg) { const el = document.getElementById('bpSyncStatus'); if (el) el.textContent = msg || ''; }
function bpSyncSoon(ms) {
    if (!BACKEND_URL || APP_MODE === 'test' || !BP.syncKey) return;
    clearTimeout(BP_SYNC.timer);
    BP_SYNC.timer = setTimeout(bpSyncNow, ms == null ? 1500 : ms);
}
// Mid-drawing/dragging/placing, wait: replacing the shapes underneath
// would lose the edit in progress.
function bpSyncBusyEditing() { return !!(BP.pending.length || BP.vdrag || BP.mdrag || BP.align || (typeof BP_PL !== 'undefined' && BP_PL.open) || (typeof BP_BL !== 'undefined' && BP_BL.open)); }
async function bpSyncNow() {
    if (!BACKEND_URL || APP_MODE === 'test' || !BP.syncKey || !BP.state) return;
    if (BP_SYNC.busy) { BP_SYNC.again = true; return; }
    if (bpSyncBusyEditing()) { bpSyncSoon(3000); return; }
    BP_SYNC.busy = true;
    const key = BP.syncKey;
    try {
        bpSyncMark();
        bpSyncStatus('Syncing…');
        const remote = await backendPullChecked(key);
        if (remote === undefined) { bpSyncStatus('Couldn’t reach the shared backend — will retry.'); clearTimeout(BP_SYNC.retry); BP_SYNC.retry = setTimeout(bpSyncNow, 15000); return; }
        if (key !== BP.syncKey || bpSyncBusyEditing()) { bpSyncSoon(3000); return; }
        const R = (remote && remote.items) || {};
        const meta = bpSyncMeta(), items = bpSyncItems();
        let adopted = false, needPush = false;
        new Set(Object.keys(R).concat(Object.keys(meta.ts))).forEach(k => {
            const r = R[k], lts = meta.ts[k] || 0;
            if (r && r.ts > lts) {
                if (r.deleted) { delete items[k]; delete meta.h[k]; meta.gone[k] = true; }
                else { items[k] = r.data; meta.h[k] = bpHash(JSON.stringify(r.data)); delete meta.gone[k]; }
                meta.ts[k] = r.ts;
                adopted = true;
            } else if (lts && (!r || lts > r.ts)) needPush = true;
        });
        if (adopted) {
            bpSyncApply(items);
            BP.syncApplying = true;
            try { bpSaveState(); } finally { BP.syncApplying = false; }
            bpUpdateScaleUi(); bpRenderMeasures(); bpRenderTakeoff(); bpRenderSheetList(); bpDrawOverlay();
        }
        if (needPush) {
            const out = {};
            Object.keys(meta.ts).forEach(k => {
                out[k] = meta.gone[k] ? { ts: meta.ts[k], deleted: true } : { ts: meta.ts[k], data: items[k] };
            });
            const ok = await backendPush(key, { v: 1, file: BP.fileName, items: out });
            bpSyncStatus(ok ? 'All traces saved to the shared backend.' : 'Saving to the shared backend failed — will retry.');
            if (!ok) { clearTimeout(BP_SYNC.retry); BP_SYNC.retry = setTimeout(bpSyncNow, 15000); }
        } else {
            bpSyncStatus(Object.keys(meta.ts).length ? 'All traces saved to the shared backend.' : '');
        }
    } catch (err) {
        console.error(err);
        bpSyncStatus('Sync error — will retry.');
        clearTimeout(BP_SYNC.retry); BP_SYNC.retry = setTimeout(bpSyncNow, 15000);
    } finally {
        BP_SYNC.busy = false;
        if (BP_SYNC.again) { BP_SYNC.again = false; bpSyncSoon(500); }
    }
}
// Check for teammates' changes while the Blueprints tab is open.
setInterval(() => {
    if (typeof adminSubTab !== 'undefined' && adminSubTab === 'blueprints' && BP.pdf && document.visibilityState !== 'hidden') bpSyncNow();
}, 25000);

// ---- Load a trace: copy a traced unit onto this sheet, then move it ----
// Lists every unit traced in this file (any sheet). Loading one makes a
// new unit on the current sheet with the same outlines (and known sq ft,
// floorplan and hidden lengths), centered in the view; the Move tool then
// drags it into place, snapping its nearest corner to the drawn lines.
function bpAllTraces() {
    const out = [];
    Object.keys(BP.state.takeoffs || {}).forEach(pg => (BP.state.takeoffs[pg] || []).forEach(t => {
        if (t.outer || t.inner) out.push({ pg: +pg, t, label: `${t.name || 'Unnamed unit'} — sheet ${pg}${BP.pages[pg] && BP.pages[pg].label ? ' (' + BP.pages[pg].label + ')' : ''}` });
    }));
    return out.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}
function bpFillLoadSelect() {
    const sel = document.getElementById('bpToLoad');
    if (!sel) return;
    const all = bpAllTraces();
    sel.innerHTML = `<option value="">${all.length ? 'Load a trace…' : 'No traces yet'}</option>` +
        all.map((x, i) => `<option value="${i}">${escapeHtml(x.label)}</option>`).join('');
    sel._list = all;
}
// Applies f (page point -> page point, y down) to the active unit's outlines.
function bpTransformActive(f) {
    const t = bpActiveTakeoff(false);
    if (!t) return;
    ['outer', 'inner'].forEach(k => { if (t[k]) t[k] = t[k].map(p => bpPToSheet(f(bpSheetToP(p)))); });
}
function bpActiveCenterP() {
    const t = bpActiveTakeoff(false);
    const pts = [].concat(t.outer || [], t.inner || []).map(bpSheetToP);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}
async function bpLoadTrace(x) {
    const src = x.t, srcPg = x.pg;
    const copy = JSON.parse(JSON.stringify(src));
    delete copy.id; delete copy.created;
    copy.name = prompt('Name for the loaded unit (e.g. the unit number it’s going on):', src.name ? src.name + ' copy' : '') ;
    if (copy.name === null) return;
    // Keep the real size if the two sheets are drawn at different scales.
    const sSrc = bpScale(srcPg), sDst = bpScale(BP.pageNum);
    const k = sSrc && sDst ? sSrc / sDst : 1;
    // Positions relative to the source shape's middle (in source page points).
    const pts = [].concat(copy.outer || [], copy.inner || []);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    // Center of the current view, in this sheet's PDF units.
    const vp = document.getElementById('bpViewport'), stage = document.getElementById('bpStage');
    const mid = BP.viewport.convertToPdfPoint(vp.scrollLeft - stage.offsetLeft + vp.clientWidth / 2, vp.scrollTop - stage.offsetTop + vp.clientHeight / 2);
    ['outer', 'inner'].forEach(key => { if (copy[key]) copy[key] = copy[key].map(p => [mid[0] + (p[0] - cx) * k, mid[1] + (p[1] - cy) * k]); });
    if (copy.layout) { delete copy.layout.pairs; delete copy.layout.M; }   // sheet-specific alignment
    const list = bpTakeoffs();
    list.push(copy);
    BP.toIdx[BP.pageNum] = list.length - 1;
    bpSaveState(); bpRenderTakeoff(); bpFillLoadSelect();
    bpSetTool('move');
    bpDrawOverlay();
}
// Move tool: drag the active unit; its nearest corner snaps to drawn lines.
async function bpMoveDown(e) {
    if (BP.tool !== 'move' || e.button !== 0) return false;
    const t = bpActiveTakeoff(false);
    if (!t || (!t.outer && !t.inner)) return false;
    BP.mdrag = { start: bpEventPdfPoint(e), outer: t.outer && t.outer.map(p => p.slice()), inner: t.inner && t.inner.map(p => p.slice()) };
    e.preventDefault();
    return true;
}
async function bpMoveMove(e) {
    const d = BP.mdrag;
    if (!d) return false;
    const t = bpActiveTakeoff(false);
    const cur = bpEventPdfPoint(e);
    let dx = cur[0] - d.start[0], dy = cur[1] - d.start[1];
    const seq = ++BP.hoverSeq;
    BP.snapPt = null;
    if (!bpNoSnapKey(e)) {
        // Snap whichever moved corner lands nearest a drawn point.
        let best = null;
        for (const p of [].concat(d.outer || [], d.inner || [])) {
            const q = [p[0] + dx, p[1] + dy];
            const s = await bpSnap(q, e);
            if (seq !== BP.hoverSeq) return true;
            if (s) { const dd = Math.hypot(s[0] - q[0], s[1] - q[1]); if (!best || dd < best.d) best = { d: dd, s, q }; }
        }
        if (best) { dx += best.s[0] - best.q[0]; dy += best.s[1] - best.q[1]; BP.snapPt = best.s; }
    }
    if (seq !== BP.hoverSeq || !BP.mdrag) return true;
    if (d.outer) t.outer = d.outer.map(p => [p[0] + dx, p[1] + dy]);
    if (d.inner) t.inner = d.inner.map(p => [p[0] + dx, p[1] + dy]);
    bpDrawOverlay();
    return true;
}
function bpMoveUp() {
    if (!BP.mdrag) return;
    BP.mdrag = null; BP.snapPt = null;
    bpSaveState(); bpRenderTakeoff(); bpDrawOverlay();
}
function bpMoveKey(e) {
    if (BP.tool !== 'move' || /input|textarea|select/i.test((document.activeElement || {}).tagName || '')) return false;
    const step = (e.shiftKey ? 10 : 1);
    const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const m = map[e.key];
    if (!m) return false;
    // Screen pixels -> page points at this zoom.
    bpTransformActive(p => [p[0] + m[0] / BP.zoom, p[1] + m[1] / BP.zoom]);
    bpSaveState(); bpRenderTakeoff(); bpDrawOverlay();
    e.preventDefault();
    return true;
}
function bpRotateActive(deg) {
    const t = bpActiveTakeoff(false);
    if (!t || (!t.outer && !t.inner)) return;
    const c = bpActiveCenterP(), a = deg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
    bpTransformActive(p => { const x = p[0] - c[0], y = p[1] - c[1]; return [c[0] + x * cos - y * sin, c[1] + x * sin + y * cos]; });
    bpSaveState(); bpRenderTakeoff(); bpDrawOverlay();
}
function bpMirrorActive() {
    const t = bpActiveTakeoff(false);
    if (!t || (!t.outer && !t.inner)) return;
    const c = bpActiveCenterP();
    bpTransformActive(p => [2 * c[0] - p[0], p[1]]);
    bpSaveState(); bpRenderTakeoff(); bpDrawOverlay();
}

// ---- Wiring ----
(function bpInit() {
    const input = document.getElementById('bpFileInput');
    if (!input) return;
    input.addEventListener('change', () => {
        const f = input.files && input.files[0];
        input.value = '';
        if (!f) return;
        if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { alert('Please choose a PDF file.'); return; }
        bpOpenBlob(f, f.name, f.lastModified, true);
    });
    document.getElementById('bpPrev').addEventListener('click', () => bpGoTo(BP.pageNum - 1, { fit: true }));
    document.getElementById('bpNext').addEventListener('click', () => bpGoTo(BP.pageNum + 1, { fit: true }));
    document.getElementById('bpZoomIn').addEventListener('click', () => bpZoomBy(1.4));
    document.getElementById('bpZoomOut').addEventListener('click', () => bpZoomBy(1 / 1.4));
    document.getElementById('bpFit').addEventListener('click', async () => { BP.zoom = BP.fitZoom; await bpRender(); });
    document.querySelectorAll('[data-bp-tool]').forEach(b => b.addEventListener('click', () => bpSetTool(b.getAttribute('data-bp-tool'))));
    document.getElementById('bpClearMeasures').addEventListener('click', () => {
        if (!(BP.state.measures[BP.pageNum] || []).length) return;
        if (!confirm('Remove all measurements on this sheet?')) return;
        BP.state.measures[BP.pageNum] = []; bpSaveState(); bpRenderMeasures(); bpDrawOverlay();
    });
    document.getElementById('bpScaleSelect').addEventListener('change', e => {
        const paperIn = parseFloat(String(e.target.value).replace(/^f/, ''));
        if (!paperIn) return;
        // paperIn inches of paper = 12 real inches; 72 PDF units per paper inch.
        BP.state.scales[BP.pageNum] = { inPerUnit: 12 / (paperIn * 72), how: 'printed', paperIn, label: e.target.options[e.target.selectedIndex].text };
        bpSaveState(); bpUpdateScaleUi(); bpRenderMeasures(); bpDrawOverlay(); bpRenderSheetList();
    });
    document.getElementById('bpScaleAll').addEventListener('click', () => {
        const s = BP.state.scales[BP.pageNum];
        if (!s || !BP.pdf) { alert('Set this sheet\'s scale first.'); return; }
        let n = 0;
        for (let p = 1; p <= BP.pdf.numPages; p++) {
            if (!BP.state.scales[p]) { BP.state.scales[p] = { inPerUnit: s.inPerUnit, how: s.how, paperIn: s.paperIn, label: s.label, known: s.known }; n++; }
        }
        bpSaveState(); bpRenderSheetList();
        bpSetStatus(`Scale copied to ${n} sheet${n === 1 ? '' : 's'} that didn't have one. Check enlarged plans and details — they're usually drawn at a different scale.`);
    });
    const search = document.getElementById('bpSearch');
    search.addEventListener('input', debounce(bpRunSearch, 200));
    addSearchClear(search);

    const vp = document.getElementById('bpViewport'), stage = document.getElementById('bpStage');
    let drag = null;
    vp.addEventListener('mousedown', e => {
        if (BP.tool === 'move') { bpMoveDown(e); return; }
        if (bpEditMouseDown(e)) return;
        if (BP.tool !== 'pan') { if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) e.preventDefault(); return; }
        if (e.button !== 0) return;
        drag = { x: e.clientX, y: e.clientY, sl: vp.scrollLeft, st: vp.scrollTop };
        vp.classList.add('bp-dragging'); e.preventDefault();
    });
    window.addEventListener('mousemove', e => {
        if (drag) { vp.scrollLeft = drag.sl - (e.clientX - drag.x); vp.scrollTop = drag.st - (e.clientY - drag.y); return; }
        BP.lastMouse = { clientX: e.clientX, clientY: e.clientY, inside: stage.contains(e.target) };
        if (BP.mdrag) { bpMoveMove(e); return; }
        if (BP.vdrag) { bpEditMouseMove(e); return; }
        if (BP.lastMouse.inside) bpHoverUpdate(e);
    });
    window.addEventListener('mouseup', e => { drag = null; vp.classList.remove('bp-dragging'); bpEditMouseUp(e); bpMoveUp(); });
    // Pressing or releasing Ctrl/Shift updates the preview right away.
    const modKey = e => {
        if (!/^(Shift|Control|Alt|Meta)$/.test(e.key) || !BP.lastMouse || !BP.lastMouse.inside || adminSubTab !== 'blueprints') return;
        const ev = { clientX: BP.lastMouse.clientX, clientY: BP.lastMouse.clientY, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey };
        if (BP.vdrag && BP.vdrag.moved) bpEditMouseMove(ev); else bpHoverUpdate(ev);
    };
    document.addEventListener('keydown', modKey);
    document.addEventListener('keyup', modKey);
    // On a Mac, Ctrl+click opens the context menu instead of clicking:
    // treat it as a (no-snap) click while drawing.
    stage.addEventListener('contextmenu', e => { if (BP.tool !== 'pan') e.preventDefault(); });
    // Points are placed on mouse release (not "click"), so Ctrl/Shift/
    // Ctrl+Shift clicks work the same in every browser: a Mac turns
    // Ctrl+click into a right-click and sends no click event.
    let downAt = null;
    stage.addEventListener('pointerdown', e => { downAt = { x: e.clientX, y: e.clientY }; });
    stage.addEventListener('pointerup', e => {
        const d = downAt; downAt = null;
        if (!d || BP.tool === 'pan' || BP.tool === 'move' || BP.vdrag) return;
        if (!(e.button === 0 || (e.button === 2 && e.ctrlKey))) return;
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) return;
        bpStageClick(e);
    });
    // Redraw as the view scrolls into parts of the sheet not drawn yet.
    let scrollTimer = null;
    vp.addEventListener('scroll', () => { clearTimeout(scrollTimer); scrollTimer = setTimeout(() => bpRenderVisible(false), 90); });
    window.addEventListener('resize', () => { clearTimeout(scrollTimer); scrollTimer = setTimeout(() => bpRenderVisible(false), 150); });
    stage.addEventListener('dblclick', e => { if (BP_POLY_TOOLS.indexOf(BP.tool) !== -1) { e.preventDefault(); bpFinishArea(); } });
    vp.addEventListener('wheel', e => {
        if (!(e.ctrlKey || e.metaKey) || !BP.pdf) return;
        e.preventDefault();
        const r = vp.getBoundingClientRect();
        bpZoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    document.addEventListener('keydown', e => {
        if (adminSubTab !== 'blueprints' || !BP.pdf) return;
        if (bpEditKey(e)) return;
        if (bpMoveKey(e)) return;
        if (e.key === 'Escape' && BP.align) { bpSetTool('pan'); bpDrawOverlay(); }
        else if (e.key === 'Escape' && BP.pending.length) { BP.pending = []; BP.hover = null; bpDrawOverlay(); }
        else if (e.key === 'Enter' && BP_POLY_TOOLS.indexOf(BP.tool) !== -1 && BP.pending.length >= 3) bpFinishArea();
    });
    bpWireTakeoff();
    document.getElementById('bpToLoad').addEventListener('change', e => {
        const sel = e.target, x = sel._list && sel._list[+sel.value];
        sel.value = '';
        if (x && BP.pdf) bpLoadTrace(x);
    });
    document.getElementById('bpToRot').addEventListener('click', () => bpRotateActive(90));
    document.getElementById('bpToMirror').addEventListener('click', () => bpMirrorActive());
    bpWireLayout();
    bpWirePlace();
    const syncRound = () => document.querySelectorAll('[data-bp-round]').forEach(b => b.setAttribute('aria-pressed', BP_ROUND ? 'true' : 'false'));
    document.querySelectorAll('[data-bp-round]').forEach(btn => btn.addEventListener('click', () => {
        BP_ROUND = !BP_ROUND;
        try { localStorage.setItem('reve-bp-round', BP_ROUND ? '1' : '0'); } catch (e) {}
        syncRound();
        if (!BP.pdf) return;
        bpRenderMeasures(); bpRenderTakeoff(); bpRenderDimSum(); bpUpdateScaleUi(); bpDrawOverlay();
        if (BP_PL.open) bpPlDraw();
    }));
    syncRound();
    bpSetTool('pan');
})();
// ---- Measurements still needed ----
// Every floorplan type + sq ft on the unit list (e.g. A3-767) that has no
// floorplan tagged Measurements in Documents › Floorplans (the site folder
// plus uploads). It updates by itself as measured floorplans are added,
// renamed or hidden.
// Called when the Blueprints sub-tab is shown: reopen the last file.
let bpRestoreTried = false;
function bpOnShowNow() {
    bpFillFloorplanSelect();
    if (typeof fpLoadList === 'function') fpLoadList(false).then(() => bpRenderNeeded()).catch(() => {});
    bpRenderNeeded(true);
    if (BP.pdf) { if (BP.viewport) bpGoTo(BP.pageNum); return; }
    if (bpRestoreTried) return;
    bpRestoreTried = true;
    bpDbGet().then(rec => {
        if (rec && rec.blob && !BP.pdf) bpOpenBlob(rec.blob, rec.name, rec.lastModified, false);
    }).catch(() => {});
}
