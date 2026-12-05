/* REVE Office: Documents photo/PDF editor and + Create designer.
   Loaded on first use by loadFeature('editors') in app.js. */
/* ---------- Edit Document: photo & PDF editor ----------
   Markup is kept as items in page coordinates (0–1 across and down the
   page as shown), drawn over the page and only flattened on save. The
   Select tool (pointer) picks an item to move or resize; moving snaps to
   the page's center lines and to other items' edges and centers, and
   resizing also snaps to other items' widths/heights (guides show the
   match; Alt = no snapping, Shift = move in a straight line).
   Zoom: Ctrl/⌘ + scroll, trackpad or touch pinch, or the − / Fit / +
   buttons — only the page zooms, never the app.
   Saving never changes the original: it adds "Copy of <name> - edited"
   to the same section.
   - Photos: rotate / flip / crop are baked in (markup moves with them);
     brightness & contrast apply on save.
   - PDFs: pdf-lib keeps the original pages (text stays sharp), applies
     page rotations/deletions and lays each page's markup on top. */
const DE = { doc: null, section: '', kind: '', pages: [], idx: 0, tool: 'select', color: '#d0021b', size: 4, sizes: { base: 4, marker: 24 }, fill: 'none', undo: [], redo: [], bright: 100, contrast: 100, pdfBytes: null, filename: '', mime: '', busy: false, draft: null, crop: null, sel: -1, guides: [], zoom: 1, drag: null };
const DE_COLORS = ['#000000', '#d0021b', '#de5426', '#f5c400', '#2e9d4a', '#1f6f9e', '#ffffff'];
const DE_POINTER_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 3l14 8-6 1.6L16 20l-2.6 1.2-3-7.3L5 18z" fill="currentColor"/></svg>';
const DE_TOOLS = [
    ['select', DE_POINTER_ICON, 'Select — click an item to move or resize it'], ['pen', '\u270e', 'Pen'], ['marker', '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M4 19c4-7 8-11 16-13" stroke="currentColor" stroke-width="5" fill="none" stroke-linecap="round"/></svg>', 'Marker (thick pen)'], ['hl', '\u2585', 'Highlighter'], ['line', '╱', 'Line'], ['arrow', '↗', 'Arrow'],
    ['rect', '▭', 'Box'], ['ellipse', '◯', 'Circle'], ['text', 'T', 'Text'], ['white', '⬜', 'White-out (cover)'], ['erase', '⌫', 'Eraser (click a mark)']
];
const DE_BOX_TYPES = ['rect', 'ellipse', 'white', 'icon', 'img'];
function deEl() {
    let m = document.getElementById('deOverlay');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'deOverlay';
    m.className = 'de-overlay';
    m.innerHTML = `<div class="de-shell" role="dialog" aria-modal="true" aria-label="Edit document">
        <div class="de-top"><b class="de-title" id="deTitle"></b>
            <button type="button" class="de-btn" id="deUndo" title="Undo (Ctrl+Z)">↶ Undo</button><button type="button" class="de-btn" id="deRedo" title="Redo (Ctrl+Y)">↷ Redo</button>
            <span class="de-group"><button type="button" class="de-btn" id="deZoomOut" title="Zoom out (Ctrl + scroll / pinch)">−</button><button type="button" class="de-btn" id="deZoomFit" title="Fit the page">Fit</button><button type="button" class="de-btn" id="deZoomIn" title="Zoom in (Ctrl + scroll / pinch)">+</button><span class="de-zoom" id="deZoomPct">100%</span></span>
            <label class="ds-check"><input type="checkbox" id="deSnap" checked> Snap</label>
            <span class="de-spacer"></span><span class="de-status" id="deStatus"></span>
            <button type="button" class="de-btn" id="deDownload" title="Download a copy with your edits (doesn’t save)">Download copy</button>
            <button type="button" class="de-btn primary" id="deSave" title="Saves your edits as a new document (you choose the name and sub-tab) \u2014 the original is never changed">Save to Documents</button><button type="button" class="de-btn" id="deClose">Close</button></div>
        <div class="de-bar"><span class="de-group" id="deTools">${DE_TOOLS.map(([id, ic, label]) => `<button type="button" class="de-tool" data-de-tool="${id}" title="${label}" aria-label="${label}">${ic}</button>`).join('')}<button type="button" class="de-btn" id="deElementsBtn" title="Add icons">\u2605 Elements</button><button type="button" class="de-btn" id="deQrBtn" title="Add a QR code">\u25a6 QR code</button></span>
            <span class="de-group"><span class="de-lbl" title="Pen, marker and text color; the border of boxes and circles">Color</span>${DE_COLORS.map(c => `<button type="button" class="de-swatch" data-de-color="${c}" style="background:${c}" title="${c}" aria-label="Color ${c}"></button>`).join('')}<input type="color" id="deColor" title="Custom color"></span>
            <span class="de-group" id="deFillGroup" title="Inside of boxes and circles"><span class="de-lbl">Fill</span><input type="color" id="deFill" value="#f5c400" title="Fill color"><label class="ds-check"><input type="checkbox" id="deNoFill" checked> None</label></span>
            <label class="de-group de-size">Size <input type="range" id="deSize" min="1" max="20" step="1"><span id="deSizeVal" class="de-zoom"></span></label>
            <span class="de-group" id="deImgTools"><button type="button" class="de-btn" data-de-op="rotl" title="Rotate left">↺</button><button type="button" class="de-btn" data-de-op="rotr" title="Rotate right">↻</button><button type="button" class="de-btn" data-de-op="flip" title="Flip horizontally">⇄</button><button type="button" class="de-btn" data-de-tool="crop" title="Crop: drag a box, then Apply">✂ Crop</button><button type="button" class="de-btn primary" id="deCropApply" style="display:none;">Apply crop</button>
                <label class="de-size">Brightness <input type="range" id="deBright" min="40" max="160" title="Brightness"></label><label class="de-size">Contrast <input type="range" id="deContrast" min="40" max="160" title="Contrast"></label></span>
            <span class="de-group" id="dePdfTools"><button type="button" class="de-btn" data-de-op="prev" title="Previous page">‹</button><span id="dePage" class="de-page"></span><button type="button" class="de-btn" data-de-op="next" title="Next page">›</button>
                <button type="button" class="de-btn" data-de-op="rotl" title="Rotate page left">↺</button><button type="button" class="de-btn" data-de-op="rotr" title="Rotate page right">↻</button><button type="button" class="de-btn" data-de-op="delpage" title="Delete / restore this page">🗑 Page</button></span>
            <span class="de-group" id="deSelTools" hidden><button type="button" class="de-btn" data-de-op="dup" title="Duplicate (Ctrl+D)">⧉ Duplicate</button><button type="button" class="de-btn" data-de-op="del" title="Delete (Delete key)">🗑 Delete</button></span>
        </div>
        <div class="de-body">
            <div class="de-stage" id="deStage"><div class="de-wrap" id="deWrap"><canvas id="deCanvas"></canvas></div></div>
            <div class="de-side" id="deSide" hidden>
                <div class="ds-row"><b>Elements</b><button type="button" class="de-btn" id="deSideClose" title="Close">✕</button></div>
                <input type="search" id="deIconSearch" placeholder="Search icons (e.g. sink, mouse click)…" autocomplete="off">
                <div class="ds-row"><select id="deIconCat" class="ds-select"><option value="">Popular</option></select><label class="ds-mini">Color <input type="color" id="deIconColor"></label></div>
                <div class="ds-icon-grid de-icon-grid" id="deIconGrid"></div><div class="ds-note" id="deIconNote"></div>
            </div>
            <div class="de-side" id="deQrSide" hidden>
                <div class="ds-row"><b>QR code</b><button type="button" class="de-btn" id="deQrClose" title="Close">\u2715</button></div>
                ${qrFormHtml('deQrForm')}
            </div>
        </div>
    </div>`;
    document.body.appendChild(m);
    deWire(m);
    return m;
}
const deStatus = t => { const el = document.getElementById('deStatus'); if (el) el.textContent = t || ''; };
async function deOpenNow(doc) {
    if (!docsCanPreview(doc)) { alert('Only PDFs and photos (JPG, PNG, GIF, WEBP) can be edited.'); return; }
    const m = deEl();
    Object.assign(DE, { doc, section: docsCurrentSection, pages: [], idx: 0, undo: [], redo: [], bright: 100, contrast: 100, pdfBytes: null, draft: null, crop: null, busy: false, sel: -1, guides: [], zoom: 1, drag: null });
    DE.kind = docsIsImage(doc) ? 'image' : 'pdf';
    DE.filename = doc.filename || (doc.title + (DE.kind === 'pdf' ? '.pdf' : '.png'));
    DE.mime = doc.mime || 'application/pdf';
    document.getElementById('deTitle').textContent = doc.title;
    document.getElementById('deImgTools').style.display = DE.kind === 'image' ? '' : 'none';
    document.getElementById('dePdfTools').style.display = DE.kind === 'pdf' ? '' : 'none';
    document.getElementById('deBright').value = 100; document.getElementById('deContrast').value = 100;
    document.getElementById('deSize').value = DE.size; document.getElementById('deColor').value = DE.color;
    document.getElementById('deIconColor').value = DS.iconColor;
    deSetTool(DE.tool === 'crop' ? 'select' : DE.tool);
    m.style.display = 'flex';
    document.body.style.overflow = 'hidden';
    deStatus('Loading…');
    try {
        const url = await docsUrlFor(doc);
        if (!url) throw new Error('no url');
        if (DE.kind === 'image') {
            const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
            const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
            c.getContext('2d').drawImage(img, 0, 0);
            DE.pages = [{ base: c, anns: [] }];
        } else {
            DE.pdfBytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
            // Made with + Create: reopen the design instead.
            const design = await dsReadDesign(DE.pdfBytes);
            if (design) { deClose(true); dsOpen(design, doc); return; }
            const pdfjsLib = await docsLoadPdfJs();
            const pdf = await pdfjsLib.getDocument({ data: DE.pdfBytes.slice() }).promise;
            DE.pdf = pdf;
            for (let i = 1; i <= pdf.numPages; i++) DE.pages.push({ n: i, rot: 0, anns: [], deleted: false, base: null });
            await deRenderPdfPage(DE.pages[0]);
        }
        deStatus('');
        deDraw();
    } catch (err) {
        console.error(err);
        deStatus('');
        alert('Couldn’t open this document for editing. Check the backend connection and try again.');
        deClose(true);
    }
}
async function deRenderPdfPage(pg) {
    const page = await DE.pdf.getPage(pg.n);
    const rotation = (page.rotate + pg.rot) % 360;
    const v1 = page.getViewport({ scale: 1, rotation });
    const scale = Math.min(3, 2200 / Math.max(v1.width, v1.height));
    const vp = page.getViewport({ scale, rotation });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    pg.base = c; pg.r0 = page.rotate;
}
function deClose(force) {
    if (!force && (DE.undo.length || DE.bright !== 100 || DE.contrast !== 100) && !confirm('Close without saving your edits?')) return;
    const m = document.getElementById('deOverlay'); if (m) m.style.display = 'none';
    document.body.style.overflow = '';
    deCancelText();
    DE.doc = null; DE.pages = []; DE.pdf = null; DE.pdfBytes = null;
}
const dePage = () => DE.pages[DE.idx];
function deSnap(pg) { return { idx: DE.pages.indexOf(pg), anns: JSON.parse(JSON.stringify(pg.anns)), base: pg.base, rot: pg.rot, deleted: pg.deleted }; }
function dePush(pg) { DE.undo.push(deSnap(pg || dePage())); DE.redo = []; }
function deRestore(snap, from, to) {
    const pg = DE.pages[snap.idx];
    to.push(deSnap(pg));
    Object.assign(pg, { anns: snap.anns, base: snap.base, rot: snap.rot, deleted: snap.deleted });
    DE.idx = snap.idx; DE.sel = -1; deDraw();
}
// Marker sizes run much larger than the other tools'; each keeps its own size.
function deSizeGroup(t) { return t === 'marker' ? 'marker' : 'base'; }
function deSyncSize() {
    const el = document.getElementById('deSize'); if (!el) return;
    const g = deSizeGroup(DE.tool);
    el.min = g === 'marker' ? 6 : 1; el.max = g === 'marker' ? 80 : 20;
    DE.size = DE.sizes[g]; el.value = DE.size;
    document.getElementById('deSizeVal').textContent = DE.size;
}
function deSetTool(t) {
    DE.tool = t; DE.crop = null;
    deSyncSize();
    if (t !== 'select') DE.sel = -1;
    document.querySelectorAll('#deOverlay [data-de-tool]').forEach(b => b.classList.toggle('on', b.dataset.deTool === t));
    document.getElementById('deCropApply').style.display = 'none';
    const st = document.getElementById('deStage'); if (st) st.dataset.tool = t;
    deDraw();
}
// ---- drawing ----
const deImgCache = {};
function deImg(src) {
    let im = deImgCache[src];
    if (!im) { im = new Image(); im.onload = () => deDraw(); im.src = src; deImgCache[src] = im; }
    return im.complete && im.naturalWidth ? im : null;
}
const deMeasureCtx = document.createElement('canvas').getContext('2d');
function deDrawAnns(ctx, anns, W, H) {
    const M = Math.min(W, H);
    for (const a of anns) {
        ctx.save();
        ctx.strokeStyle = ctx.fillStyle = a.c; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(1, a.s * M);
        if (a.t === 'pen' || a.t === 'hl' || a.t === 'marker') {
            if (a.t === 'hl') { ctx.globalAlpha = 0.38; ctx.globalCompositeOperation = 'multiply'; ctx.lineWidth = Math.max(4, a.s * M * 4); ctx.lineCap = 'butt'; }
            ctx.beginPath();
            a.pts.forEach(([x, y], i) => i ? ctx.lineTo(x * W, y * H) : ctx.moveTo(x * W, y * H));
            if (a.pts.length === 1) ctx.lineTo(a.pts[0][0] * W + 0.1, a.pts[0][1] * H);
            ctx.stroke();
        } else if (a.t === 'line' || a.t === 'arrow') {
            const x1 = a.x1 * W, y1 = a.y1 * H, x2 = a.x2 * W, y2 = a.y2 * H;
            ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
            if (a.t === 'arrow') {
                const ang = Math.atan2(y2 - y1, x2 - x1), L = Math.max(10, ctx.lineWidth * 4);
                ctx.beginPath(); ctx.moveTo(x2, y2);
                ctx.lineTo(x2 - L * Math.cos(ang - 0.45), y2 - L * Math.sin(ang - 0.45));
                ctx.lineTo(x2 - L * Math.cos(ang + 0.45), y2 - L * Math.sin(ang + 0.45));
                ctx.closePath(); ctx.fill();
            }
        } else if (DE_BOX_TYPES.includes(a.t)) {
            const x = Math.min(a.x1, a.x2) * W, y = Math.min(a.y1, a.y2) * H, w = Math.abs(a.x2 - a.x1) * W, h = Math.abs(a.y2 - a.y1) * H;
            if (a.t === 'white') { ctx.fillStyle = '#ffffff'; ctx.fillRect(x, y, w, h); }
            else if (a.t === 'rect' || a.t === 'ellipse') {
                ctx.beginPath();
                if (a.t === 'rect') ctx.rect(x, y, w, h); else ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
                if (a.f && a.f !== 'none') { ctx.fillStyle = a.f; ctx.fill(); }
                ctx.stroke();
            }
            else if (a.t === 'icon' || a.t === 'img') { const im = deImg(a.src); if (im) { const s = Math.min(w, h); ctx.drawImage(im, x + (w - s) / 2, y + (h - s) / 2, s, s); } }
        } else if (a.t === 'text') {
            const fs = Math.max(6, a.fs * M);
            ctx.font = `${fs}px Arial, Helvetica, sans-serif`; ctx.textBaseline = 'top';
            String(a.text).split('\n').forEach((ln, i) => ctx.fillText(ln, a.x * W, a.y * H + i * fs * 1.2));
        }
        ctx.restore();
    }
}
// An item's box in display pixels.
function deBox(a, W, H) {
    if (a.pts) { const xs = a.pts.map(p => p[0] * W), ys = a.pts.map(p => p[1] * H); const x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; }
    if (a.x1 != null) { const x = Math.min(a.x1, a.x2) * W, y = Math.min(a.y1, a.y2) * H; return { x, y, w: Math.abs(a.x2 - a.x1) * W, h: Math.abs(a.y2 - a.y1) * H }; }
    const fs = Math.max(6, a.fs * Math.min(W, H)), lines = String(a.text).split('\n');
    deMeasureCtx.font = `${fs}px Arial, Helvetica, sans-serif`;
    return { x: a.x * W, y: a.y * H, w: Math.max(...lines.map(l => deMeasureCtx.measureText(l).width)), h: lines.length * fs * 1.2 };
}
function deHandles(b, isText) {
    const { x, y, w, h } = b, cx = x + w / 2, cy = y + h / 2;
    const all = [[x, y, 'nw'], [cx, y, 'n'], [x + w, y, 'ne'], [x + w, cy, 'e'], [x + w, y + h, 'se'], [cx, y + h, 's'], [x, y + h, 'sw'], [x, cy, 'w']];
    return isText ? all.filter(hd => hd[2].length === 2) : all;
}
function deSize() { const pg = dePage(), cv = document.getElementById('deCanvas'); return { W: parseFloat(cv.style.width) || 1, H: parseFloat(cv.style.height) || 1, pg }; }
function deDraw() {
    const pg = dePage(), cv = document.getElementById('deCanvas'), stage = document.getElementById('deStage');
    if (!cv || !stage) return;
    if (DE.kind === 'pdf') {
        const live = DE.pages.filter(p => !p.deleted).length;
        document.getElementById('dePage').textContent = DE.pages.length ? `Page ${DE.idx + 1} of ${DE.pages.length}${pg && pg.deleted ? ' (deleted)' : ''}${live !== DE.pages.length ? ` · ${live} kept` : ''}` : '';
    }
    document.getElementById('deUndo').disabled = !DE.undo.length; document.getElementById('deRedo').disabled = !DE.redo.length;
    document.getElementById('deZoomPct').textContent = Math.round(DE.zoom * 100) + '%';
    document.getElementById('deSelTools').hidden = !(pg && DE.sel >= 0 && pg.anns[DE.sel]);
    if (!pg || !pg.base) { cv.width = cv.height = 0; return; }
    const availW = stage.clientWidth - 24, availH = stage.clientHeight - 24;
    const fit = Math.min(availW / pg.base.width, availH / pg.base.height, 2);
    const k = fit * DE.zoom;
    const W = Math.max(1, Math.round(pg.base.width * k)), H = Math.max(1, Math.round(pg.base.height * k));
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + 'px'; cv.style.height = H + 'px';
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (DE.kind === 'image') ctx.filter = `brightness(${DE.bright}%) contrast(${DE.contrast}%)`;
    ctx.drawImage(pg.base, 0, 0, W, H); ctx.filter = 'none';
    deDrawAnns(ctx, pg.anns.concat(DE.draft ? [DE.draft] : []), W, H);
    if (DE.crop) {
        const x = Math.min(DE.crop.x1, DE.crop.x2) * W, y = Math.min(DE.crop.y1, DE.crop.y2) * H, w = Math.abs(DE.crop.x2 - DE.crop.x1) * W, h = Math.abs(DE.crop.y2 - DE.crop.y1) * H;
        ctx.save(); ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.rect(x, y, w, h); ctx.fill('evenodd');
        ctx.setLineDash([6, 4]); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.strokeRect(x, y, w, h); ctx.restore();
    }
    // Snap guides
    ctx.save(); ctx.strokeStyle = '#e0247d'; ctx.fillStyle = '#e0247d'; ctx.lineWidth = 1;
    DE.guides.forEach(g => {
        ctx.beginPath();
        if (g.x != null) { ctx.moveTo(g.x, 0); ctx.lineTo(g.x, H); }
        else if (g.y != null) { ctx.moveTo(0, g.y); ctx.lineTo(W, g.y); }
        else if (g.dimW) { const b = g.dimW, yy = b.y + b.h + 8; ctx.moveTo(b.x, yy); ctx.lineTo(b.x + b.w, yy); ctx.moveTo(b.x, yy - 4); ctx.lineTo(b.x, yy + 4); ctx.moveTo(b.x + b.w, yy - 4); ctx.lineTo(b.x + b.w, yy + 4); }
        else if (g.dimH) { const b = g.dimH, xx = b.x + b.w + 8; ctx.moveTo(xx, b.y); ctx.lineTo(xx, b.y + b.h); ctx.moveTo(xx - 4, b.y); ctx.lineTo(xx + 4, b.y); ctx.moveTo(xx - 4, b.y + b.h); ctx.lineTo(xx + 4, b.y + b.h); }
        ctx.stroke();
    });
    ctx.restore();
    // Selection
    const a = DE.sel >= 0 && pg.anns[DE.sel];
    if (a) {
        const b = deBox(a, W, H);
        ctx.save(); ctx.strokeStyle = '#1f6f9e'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]); ctx.strokeRect(b.x - 3, b.y - 3, b.w + 6, b.h + 6); ctx.setLineDash([]);
        deHandles({ x: b.x - 3, y: b.y - 3, w: b.w + 6, h: b.h + 6 }, a.t === 'text').forEach(([hx, hy]) => { ctx.fillStyle = '#fff'; ctx.fillRect(hx - 4, hy - 4, 8, 8); ctx.strokeRect(hx - 4, hy - 4, 8, 8); });
        ctx.restore();
    }
    if (pg.deleted) { ctx.save(); ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#c0392b'; ctx.font = 'bold 22px Arial'; ctx.textAlign = 'center'; ctx.fillText('This page will be deleted', W / 2, H / 2); ctx.restore(); }
    if (deTextBox) dePlaceText();
}
// ---- zoom (only the page zooms: Ctrl/⌘ + wheel, pinch, buttons) ----
function deZoomTo(z, clientX, clientY) {
    const stage = document.getElementById('deStage'), cv = document.getElementById('deCanvas');
    z = Math.max(0.25, Math.min(6, z));
    const r = cv.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    const cx = clientX == null ? sr.left + sr.width / 2 : clientX, cy = clientY == null ? sr.top + sr.height / 2 : clientY;
    const fx = r.width ? (cx - r.left) / r.width : 0.5, fy = r.height ? (cy - r.top) / r.height : 0.5;
    DE.zoom = z; deDraw();
    const r2 = cv.getBoundingClientRect();
    stage.scrollLeft += (r2.left + fx * r2.width) - cx; stage.scrollTop += (r2.top + fy * r2.height) - cy;
}
// Shared by Edit Document and Create: Ctrl/⌘+wheel and trackpad/touch pinch zoom the stage, not the page.
function attachStageZoom(stage, getZoom, zoomTo) {
    stage.addEventListener('wheel', e => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        zoomTo(getZoom() * Math.exp(-e.deltaY * 0.0025), e.clientX, e.clientY);
    }, { passive: false });
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(t => stage.addEventListener(t, e => e.preventDefault(), { passive: false }));
    const touches = new Map(); let pinch = null;
    stage.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') return; touches.set(e.pointerId, [e.clientX, e.clientY]); if (touches.size === 2) { const [a, b] = [...touches.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: getZoom() }; stage.dataset.pinching = '1'; } }, true);
    stage.addEventListener('pointermove', e => {
        if (!touches.has(e.pointerId)) return;
        touches.set(e.pointerId, [e.clientX, e.clientY]);
        if (pinch && touches.size === 2) { e.preventDefault(); e.stopPropagation(); const [a, b] = [...touches.values()]; zoomTo(pinch.z * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch.d, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); }
    }, true);
    const up = e => { touches.delete(e.pointerId); if (touches.size < 2) { pinch = null; delete stage.dataset.pinching; } };
    stage.addEventListener('pointerup', up, true); stage.addEventListener('pointercancel', up, true);
}
// ---- page transforms (markup moves with the page) ----
function deMapAnns(anns, f, sizeK) {
    for (const a of anns) {
        if (a.pts) a.pts = a.pts.map(([x, y]) => f(x, y));
        if (a.x1 != null) { [a.x1, a.y1] = f(a.x1, a.y1); [a.x2, a.y2] = f(a.x2, a.y2); }
        if (a.t === 'text') [a.x, a.y] = f(a.x, a.y);
        if (sizeK) { if (a.s) a.s *= sizeK; if (a.fs) a.fs *= sizeK; }
    }
}
function deRotateCanvas(src, dir) {
    const c = document.createElement('canvas'); c.width = src.height; c.height = src.width;
    const ctx = c.getContext('2d');
    ctx.translate(c.width / 2, c.height / 2); ctx.rotate(dir * Math.PI / 2); ctx.drawImage(src, -src.width / 2, -src.height / 2);
    return c;
}
async function deOp(op) {
    const pg = dePage(); if (!pg || DE.busy) return;
    if (op === 'del' || op === 'dup') {
        const a = pg.anns[DE.sel]; if (!a) return;
        dePush(pg);
        if (op === 'del') { pg.anns.splice(DE.sel, 1); DE.sel = -1; }
        else { const c = JSON.parse(JSON.stringify(a)); deMove(c, 0.02, 0.02); pg.anns.push(c); DE.sel = pg.anns.length - 1; }
        deDraw(); return;
    }
    if (op === 'prev' || op === 'next') {
        const i = DE.idx + (op === 'next' ? 1 : -1);
        if (i < 0 || i >= DE.pages.length) return;
        deCommitText(); DE.idx = i; DE.sel = -1;
        if (!DE.pages[i].base) { deStatus('Loading page…'); await deRenderPdfPage(DE.pages[i]); deStatus(''); }
        deDraw(); return;
    }
    if (op === 'delpage') {
        if (!pg.deleted && DE.pages.filter(p => !p.deleted).length === 1) { alert('A PDF needs at least one page.'); return; }
        dePush(pg); pg.deleted = !pg.deleted; deDraw(); return;
    }
    if (op === 'rotl' || op === 'rotr') {
        const dir = op === 'rotr' ? 1 : -1;
        dePush(pg);
        deMapAnns(pg.anns, dir === 1 ? (x, y) => [1 - y, x] : (x, y) => [y, 1 - x]);
        if (DE.kind === 'image') pg.base = deRotateCanvas(pg.base, dir);
        else { pg.rot = (pg.rot + (dir === 1 ? 90 : 270)) % 360; DE.busy = true; await deRenderPdfPage(pg); DE.busy = false; }
        deDraw(); return;
    }
    if (op === 'flip') {
        dePush(pg);
        const c = document.createElement('canvas'); c.width = pg.base.width; c.height = pg.base.height;
        const ctx = c.getContext('2d'); ctx.translate(c.width, 0); ctx.scale(-1, 1); ctx.drawImage(pg.base, 0, 0);
        pg.base = c; deMapAnns(pg.anns, (x, y) => [1 - x, y]); deDraw();
    }
}
function deApplyCrop() {
    const pg = dePage(), r = DE.crop; if (!pg || !r) return;
    const x = Math.min(r.x1, r.x2), y = Math.min(r.y1, r.y2), w = Math.abs(r.x2 - r.x1), h = Math.abs(r.y2 - r.y1);
    if (w < 0.02 || h < 0.02) return;
    dePush(pg);
    const B = pg.base, sx = Math.round(x * B.width), sy = Math.round(y * B.height), sw = Math.max(1, Math.round(w * B.width)), sh = Math.max(1, Math.round(h * B.height));
    const c = document.createElement('canvas'); c.width = sw; c.height = sh;
    c.getContext('2d').drawImage(B, sx, sy, sw, sh, 0, 0, sw, sh);
    const k = Math.min(B.width, B.height) / Math.min(sw, sh);
    deMapAnns(pg.anns, (px, py) => [(px - x) / w, (py - y) / h], k);
    pg.base = c; deSetTool('select');
}
// ---- moving & resizing items ----
function deMove(a, dx, dy) {
    if (a.pts) a.pts = a.pts.map(([x, y]) => [x + dx, y + dy]);
    if (a.x1 != null) { a.x1 += dx; a.x2 += dx; a.y1 += dy; a.y2 += dy; }
    if (a.t === 'text') { a.x += dx; a.y += dy; }
}
// Puts item `a` (a copy of its state at drag start = `o`) into box nb (display px).
function deFit(a, o, ob, nb, W, H) {
    const sx = ob.w ? nb.w / ob.w : 1, sy = ob.h ? nb.h / ob.h : 1;
    const mx = x => (nb.x + (x * W - ob.x) * sx) / W, my = y => (nb.y + (y * H - ob.y) * sy) / H;
    if (o.pts) a.pts = o.pts.map(([x, y]) => [mx(x), my(y)]);
    if (o.x1 != null) { a.x1 = mx(o.x1); a.x2 = mx(o.x2); a.y1 = my(o.y1); a.y2 = my(o.y2); }
    if (o.t === 'text') { a.fs = o.fs * sx; a.x = nb.x / W; a.y = nb.y / H; }
}
function dePt(e) { const r = document.getElementById('deCanvas').getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; }
function dePx(e) { const r = document.getElementById('deCanvas').getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
function deSizeFrac() { return DE.size / 500; }
function deHitIndex(pg, px, py, W, H) {
    for (let i = pg.anns.length - 1; i >= 0; i--) { const b = deBox(pg.anns[i], W, H), t = 6 + (pg.anns[i].s || 0) * Math.min(W, H) / 2; if (px >= b.x - t && px <= b.x + b.w + t && py >= b.y - t && py <= b.y + b.h + t) return i; }
    return -1;
}
// Snap targets (display px): page edges & center lines, other items' edges & centers.
function deTargets(pg, skip, W, H) {
    const xs = [0, W / 2, W], ys = [0, H / 2, H], boxes = [];
    pg.anns.forEach((a, i) => { if (i === skip) return; const b = deBox(a, W, H); boxes.push(b); xs.push(b.x, b.x + b.w / 2, b.x + b.w); ys.push(b.y, b.y + b.h / 2, b.y + b.h); });
    return { xs, ys, boxes };
}
function deSnapVal(vals, targets) { let best = null; vals.forEach(v => targets.forEach(t => { const d = t - v; if (Math.abs(d) <= 6 && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t }; })); return best; }
// ---- text ----
let deTextBox = null;
function deCancelText() { if (deTextBox) { deTextBox.remove(); deTextBox = null; } }
function deCommitText() {
    if (!deTextBox) return;
    const v = deTextBox.value.replace(/\s+$/, ''), at = deTextBox._at; deCancelText();
    if (!v) return;
    const pg = dePage(); dePush(pg);
    pg.anns.push({ t: 'text', c: DE.color, x: at[0], y: at[1], fs: 0.012 + DE.size * 0.004, text: v });
    deDraw();
}
function dePlaceText() {
    const ta = deTextBox, cv = document.getElementById('deCanvas'); if (!ta) return;
    const W = parseFloat(cv.style.width), H = parseFloat(cv.style.height);
    Object.assign(ta.style, { left: ta._at[0] * W + 'px', top: ta._at[1] * H + 'px', fontSize: (0.012 + DE.size * 0.004) * Math.min(W, H) + 'px', color: DE.color });
}
function deStartText(pt) {
    deCommitText();
    const ta = document.createElement('textarea');
    ta.className = 'de-textbox'; ta._at = pt; ta.rows = 1;
    ta.placeholder = 'Type, then Enter';
    ta.addEventListener('keydown', ev => {
        if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); deCommitText(); }
        else if (ev.key === 'Escape') { ev.stopPropagation(); deCancelText(); }
    });
    ta.addEventListener('blur', () => setTimeout(deCommitText, 0));
    document.getElementById('deWrap').appendChild(ta); deTextBox = ta; dePlaceText(); setTimeout(() => ta.focus(), 0);
}
// ---- Elements (icons) — the same library as Create ----
async function deIconsShow() {
    const grid = document.getElementById('deIconGrid'), note = document.getElementById('deIconNote');
    if (!DS.icons) {
        note.textContent = 'Loading the icon library…';
        try {
            const [j, meta] = await Promise.all([fetch(DS_ICON_URL).then(r => r.json()), fetch(DS_ICON_META_URL).then(r => r.json()).catch(() => null)]);
            DS.icons = j; DS.iconMeta = meta; DS.iconNames = Object.keys(j.icons).concat(Object.keys(j.aliases || {}));
        } catch (err) { console.error(err); note.textContent = 'Couldn’t load the icon library — check the internet connection and try again.'; return; }
    }
    const sel = document.getElementById('deIconCat');
    if (sel.options.length < 2 && DS.iconMeta && DS.iconMeta.categories) sel.innerHTML = '<option value="">Popular</option>' + Object.keys(DS.iconMeta.categories).sort().map(c => `<option value="${escapeAttr(c)}">${escapeHtml(c)}</option>`).join('');
    const list = dsIconList(document.getElementById('deIconSearch').value, sel.value);
    const shown = list.slice(0, DE.iconLimit || 160);
    grid.innerHTML = shown.map(n => { const src = dsIconSrc(n, '#24211d'); return src ? `<button type="button" class="ds-icon" data-de-icon="${escapeAttr(n)}" title="${escapeAttr(n.replace(/-/g, ' '))}"><img src="${src}" alt=""></button>` : ''; }).join('')
        + (list.length > shown.length ? `<button type="button" class="de-btn ds-more" id="deIconMore">Show more (${list.length - shown.length})</button>` : '');
    note.textContent = !list.length ? 'No icons match — try another word.' : `${list.length.toLocaleString()} icon${list.length === 1 ? '' : 's'} · click one to add it`;
}
function deAddIcon(name) {
    const pg = dePage(); if (!pg || !pg.base || pg.deleted) return;
    const { W, H } = deSize(), s = Math.min(W, H) * 0.18;
    const color = document.getElementById('deIconColor').value || DS.iconColor;
    dePush(pg);
    pg.anns.push({ t: 'icon', name, c: color, src: dsIconSrc(name, color), x1: (W / 2 - s / 2) / W, y1: (H / 2 - s / 2) / H, x2: (W / 2 + s / 2) / W, y2: (H / 2 + s / 2) / H });
    DE.sel = pg.anns.length - 1; deSetTool('select');
}
function deWire(m) {
    const cv = m.querySelector('#deCanvas'), stage = m.querySelector('#deStage');
    attachStageZoom(stage, () => DE.zoom, deZoomTo);
    cv.addEventListener('pointerdown', e => {
        if (stage.dataset.pinching || (e.pointerType === 'touch' && !e.isPrimary)) return;
        const pg = dePage(); if (!pg || !pg.base || pg.deleted) return;
        const pt = dePt(e), [px, py] = dePx(e), W = cv.getBoundingClientRect().width, H = cv.getBoundingClientRect().height;
        if (DE.tool === 'text') { e.preventDefault(); deStartText(pt); return; }
        if (DE.tool === 'erase') { const i = deHitIndex(pg, px, py, W, H); if (i >= 0) { dePush(pg); pg.anns.splice(i, 1); DE.sel = -1; deDraw(); } return; }
        if (DE.tool === 'select') {
            const cur = DE.sel >= 0 && pg.anns[DE.sel];
            if (cur) {
                const b = deBox(cur, W, H), hd = deHandles({ x: b.x - 3, y: b.y - 3, w: b.w + 6, h: b.h + 6 }, cur.t === 'text').find(([hx, hy]) => Math.abs(px - hx) <= 7 && Math.abs(py - hy) <= 7);
                if (hd) { dePush(pg); DE.drag = { mode: 'resize', hd: hd[2], start: [px, py], o: JSON.parse(JSON.stringify(cur)), ob: b }; cv.setPointerCapture(e.pointerId); return; }
            }
            DE.sel = deHitIndex(pg, px, py, W, H);
            if (DE.sel >= 0) deShowSel(pg.anns[DE.sel]);
            if (DE.sel >= 0) { const a = pg.anns[DE.sel]; DE.drag = { mode: 'move', start: [px, py], o: JSON.parse(JSON.stringify(a)), ob: deBox(a, W, H), pushed: false }; cv.setPointerCapture(e.pointerId); }
            deDraw(); return;
        }
        DE.drawing = true; cv.setPointerCapture(e.pointerId);
        if (DE.tool === 'crop') { DE.crop = { x1: pt[0], y1: pt[1], x2: pt[0], y2: pt[1] }; document.getElementById('deCropApply').style.display = 'none'; }
        else if (DE.tool === 'pen' || DE.tool === 'hl' || DE.tool === 'marker') DE.draft = { t: DE.tool, c: DE.color, s: deSizeFrac(), pts: [pt] };
        else DE.draft = Object.assign({ t: DE.tool, c: DE.color, s: deSizeFrac(), x1: pt[0], y1: pt[1], x2: pt[0], y2: pt[1] }, DE.tool === 'rect' || DE.tool === 'ellipse' ? { f: DE.fill } : {});
        deDraw();
    });
    cv.addEventListener('pointermove', e => {
        if (stage.dataset.pinching) return;
        const pg = dePage(), d = DE.drag;
        if (d && pg) {
            const [px, py] = dePx(e), r = cv.getBoundingClientRect(), W = r.width, H = r.height, a = pg.anns[DE.sel]; if (!a) return;
            let dx = px - d.start[0], dy = py - d.start[1];
            DE.guides = [];
            const snapOn = document.getElementById('deSnap').checked && !e.altKey, T = deTargets(pg, DE.sel, W, H);
            if (d.mode === 'move') {
                if (!d.pushed) { if (Math.abs(dx) + Math.abs(dy) < 3) return; dePush(pg); d.pushed = true; }
                if (e.shiftKey) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; }   // straight line
                const nx = d.ob.x + dx, ny = d.ob.y + dy;
                if (snapOn) {
                    if (!e.shiftKey || dy === 0) { const s = deSnapVal([nx, nx + d.ob.w / 2, nx + d.ob.w], T.xs); if (s) { dx += s.d; DE.guides.push({ x: s.at }); } }
                    if (!e.shiftKey || dx === 0 && dy !== 0) { const s = deSnapVal([ny, ny + d.ob.h / 2, ny + d.ob.h], T.ys); if (s) { dy += s.d; DE.guides.push({ y: s.at }); } }
                }
                deFit(a, d.o, d.ob, { x: d.ob.x + dx, y: d.ob.y + dy, w: d.ob.w, h: d.ob.h }, W, H);
            } else {
                const b = d.ob, hd = d.hd; let x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
                if (hd.includes('w')) x1 += dx; if (hd.includes('e')) x2 += dx; if (hd.includes('n')) y1 += dy; if (hd.includes('s')) y2 += dy;
                if (snapOn) {
                    // The moving edge snaps to a line, or the size to another item's width/height — whichever is closer.
                    const pick = (edgeVal, lines, size, sizes, sign) => {
                        const e1 = deSnapVal([edgeVal], lines);
                        const s1 = sizes.map(o => ({ o, d: (o.v - size) * sign })).filter(z => Math.abs(z.d) <= 6).sort((a1, b1) => Math.abs(a1.d) - Math.abs(b1.d))[0];
                        if (s1 && (!e1 || Math.abs(s1.d) < Math.abs(e1.d))) return { d: s1.d, size: s1.o };
                        return e1 ? { d: e1.d, at: e1.at } : null;
                    };
                    if (hd.includes('w') || hd.includes('e')) {
                        const r = pick(hd.includes('w') ? x1 : x2, T.xs, x2 - x1, T.boxes.map(o => ({ v: o.w, box: o })), hd.includes('w') ? -1 : 1);
                        if (r) { if (hd.includes('w')) x1 += r.d; else x2 += r.d; DE.guides.push(r.size ? { dimW: r.size.box } : { x: r.at }); }
                    }
                    if (hd.includes('n') || hd.includes('s')) {
                        const r = pick(hd.includes('n') ? y1 : y2, T.ys, y2 - y1, T.boxes.map(o => ({ v: o.h, box: o })), hd.includes('n') ? -1 : 1);
                        if (r) { if (hd.includes('n')) y1 += r.d; else y2 += r.d; DE.guides.push(r.size ? { dimH: r.size.box } : { y: r.at }); }
                    }
                }
                let w = Math.max(4, x2 - x1), h = Math.max(4, y2 - y1);
                // Icons & text keep their shape from a corner (Shift = free for icons).
                if (((a.t === 'icon' || a.t === 'img') && !e.shiftKey || a.t === 'text') && hd.length === 2 && b.w && b.h) { const rr = b.w / b.h; if (w / h > rr) w = h * rr; else h = w / rr; if (hd.includes('w')) x1 = x2 - w; if (hd.includes('n')) y1 = y2 - h; }
                const nb = { x: hd.includes('w') ? x2 - w : x1, y: hd.includes('n') ? y2 - h : y1, w, h };
                if (nb.w > 0 && nb.h >= 0) { const ww = nb.w, hh = nb.h; deFit(a, d.o, b, { x: nb.x, y: nb.y, w: ww, h: hh }, W, H); }
                const nb2 = deBox(a, W, H);
                DE.guides.forEach(g => { if (g.dimW) g.dimW2 = nb2; if (g.dimH) g.dimH2 = nb2; });
                DE.guides = DE.guides.concat(DE.guides.filter(g => g.dimW2 || g.dimH2).map(g => g.dimW2 ? { dimW: g.dimW2 } : { dimH: g.dimH2 }));
            }
            deDraw(); return;
        }
        if (!DE.drawing) return;
        const pt = dePt(e);
        if (DE.tool === 'crop' && DE.crop) { DE.crop.x2 = pt[0]; DE.crop.y2 = pt[1]; }
        else if (DE.draft && DE.draft.pts) DE.draft.pts.push(pt);
        else if (DE.draft) {
            if (e.shiftKey) { const r = cv.getBoundingClientRect(), ddx = (pt[0] - DE.draft.x1) * r.width, ddy = (pt[1] - DE.draft.y1) * r.height; if (Math.abs(ddx) >= Math.abs(ddy)) pt[1] = DE.draft.y1; else pt[0] = DE.draft.x1; }
            DE.draft.x2 = pt[0]; DE.draft.y2 = pt[1];
        }
        deDraw();
    });
    const end = () => {
        if (DE.drag) { DE.drag = null; DE.guides = []; deDraw(); return; }
        if (!DE.drawing) return; DE.drawing = false;
        if (DE.tool === 'crop') { document.getElementById('deCropApply').style.display = DE.crop && Math.abs(DE.crop.x2 - DE.crop.x1) > 0.02 && Math.abs(DE.crop.y2 - DE.crop.y1) > 0.02 ? '' : 'none'; return; }
        const d = DE.draft; DE.draft = null;
        if (d && (d.pts || Math.abs(d.x2 - d.x1) + Math.abs(d.y2 - d.y1) > 0.004)) { const pg = dePage(); dePush(pg); pg.anns.push(d); }
        deDraw();
    };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    m.addEventListener('click', e => {
        const t = e.target.closest('[data-de-tool]'); if (t) { deCommitText(); deSetTool(t.dataset.deTool); return; }
        const c = e.target.closest('[data-de-color]'); if (c) { deColorPick(c.dataset.deColor); m.querySelectorAll('.de-swatch').forEach(b => b.classList.toggle('on', b === c)); return; }
        const o = e.target.closest('[data-de-op]'); if (o) { deCommitText(); deOp(o.dataset.deOp); return; }
        const ic = e.target.closest('[data-de-icon]'); if (ic) { deAddIcon(ic.dataset.deIcon); return; }
        if (e.target.id === 'deIconMore') { DE.iconLimit = (DE.iconLimit || 160) + 320; deIconsShow(); }
    });
    m.querySelector('#deElementsBtn').addEventListener('click', () => { const side = m.querySelector('#deSide'); side.hidden = !side.hidden; m.querySelector('#deElementsBtn').classList.toggle('on', !side.hidden); if (!side.hidden) deIconsShow(); deDraw(); });
    m.querySelector('#deSideClose').addEventListener('click', () => m.querySelector('#deElementsBtn').click());
    m.querySelector('#deQrBtn').addEventListener('click', () => { const side = m.querySelector('#deQrSide'); side.hidden = !side.hidden; m.querySelector('#deQrBtn').classList.toggle('on', !side.hidden); deDraw(); });
    m.querySelector('#deQrClose').addEventListener('click', () => m.querySelector('#deQrBtn').click());
    qrWireForm(m.querySelector('#deQrForm'), src => {
        const pg = dePage(); if (!pg || !pg.base || pg.deleted) return;
        const { W, H } = deSize(), s = Math.min(W, H) * 0.22;
        dePush(pg);
        pg.anns.push({ t: 'img', src, x1: (W / 2 - s / 2) / W, y1: (H / 2 - s / 2) / H, x2: (W / 2 + s / 2) / W, y2: (H / 2 + s / 2) / H });
        DE.sel = pg.anns.length - 1; deSetTool('select');
    });
    m.querySelector('#deIconSearch').addEventListener('input', () => { DE.iconLimit = 160; clearTimeout(DE.searchT); DE.searchT = setTimeout(deIconsShow, 150); });
    m.querySelector('#deIconCat').addEventListener('change', () => { DE.iconLimit = 160; m.querySelector('#deIconSearch').value = ''; deIconsShow(); });
    m.querySelector('#deIconColor').addEventListener('input', e => { DS.iconColor = e.target.value; const pg = dePage(), a = pg && pg.anns[DE.sel]; if (a && a.t === 'icon') { if (!DE.colorPushed) { dePush(pg); DE.colorPushed = true; } a.c = e.target.value; a.src = dsIconSrc(a.name, a.c); deDraw(); } });
    m.querySelector('#deIconColor').addEventListener('change', () => { DE.colorPushed = false; });
    m.querySelector('#deColor').addEventListener('input', e => { deColorPick(e.target.value); m.querySelectorAll('.de-swatch').forEach(b => b.classList.remove('on')); });
    m.querySelector('#deSize').addEventListener('input', e => {
        const v = +e.target.value; document.getElementById('deSizeVal').textContent = v;
        // With a pen/marker stroke or shape selected, the slider resizes just that item;
        // otherwise it sets the size for the current tool.
        const pg = dePage(), a = pg && DE.sel >= 0 && pg.anns[DE.sel];
        if (a && a.s != null && a.t !== 'text' && a.t !== 'icon' && a.t !== 'white') { if (!DE.sizePushed) { dePush(pg); DE.sizePushed = true; } a.s = v / 500; deDraw(); }
        else { DE.size = v; DE.sizes[deSizeGroup(DE.tool)] = v; }
    });
    m.querySelector('#deSize').addEventListener('change', () => { DE.sizePushed = false; });
    const fillNow = () => { DE.fill = m.querySelector('#deNoFill').checked ? 'none' : m.querySelector('#deFill').value; };
    m.querySelector('#deFill').addEventListener('input', () => {
        m.querySelector('#deNoFill').checked = false; fillNow();
        const pg = dePage(), a = pg && DE.sel >= 0 && pg.anns[DE.sel];
        if (a && (a.t === 'rect' || a.t === 'ellipse')) { if (!DE.fillPushed) { dePush(pg); DE.fillPushed = true; } a.f = DE.fill; deDraw(); }
    });
    m.querySelector('#deFill').addEventListener('change', () => { DE.fillPushed = false; });
    m.querySelector('#deNoFill').addEventListener('change', () => {
        fillNow();
        const pg = dePage(), a = pg && DE.sel >= 0 && pg.anns[DE.sel];
        if (a && (a.t === 'rect' || a.t === 'ellipse')) { dePush(pg); a.f = DE.fill; deDraw(); }
    });
    m.querySelector('#deBright').addEventListener('input', e => { DE.bright = +e.target.value; deDraw(); });
    m.querySelector('#deContrast').addEventListener('input', e => { DE.contrast = +e.target.value; deDraw(); });
    m.querySelector('#deCropApply').addEventListener('click', deApplyCrop);
    m.querySelector('#deZoomIn').addEventListener('click', () => deZoomTo(DE.zoom * 1.25));
    m.querySelector('#deZoomOut').addEventListener('click', () => deZoomTo(DE.zoom / 1.25));
    m.querySelector('#deZoomFit').addEventListener('click', () => { DE.zoom = 1; deDraw(); });
    m.querySelector('#deUndo').addEventListener('click', () => { deCommitText(); const s = DE.undo.pop(); if (s) deRestore(s, DE.undo, DE.redo); });
    m.querySelector('#deRedo').addEventListener('click', () => { const s = DE.redo.pop(); if (s) deRestore(s, DE.redo, DE.undo); });
    m.querySelector('#deClose').addEventListener('click', () => deClose(false));
    m.querySelector('#deSave').addEventListener('click', () => deSave(false));
    m.querySelector('#deDownload').addEventListener('click', () => deSave(true));
    document.addEventListener('keydown', e => {
        if (m.style.display !== 'flex' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
        const mod = e.ctrlKey || e.metaKey, pg = dePage(), a = pg && DE.sel >= 0 && pg.anns[DE.sel];
        if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); m.querySelector(e.shiftKey ? '#deRedo' : '#deUndo').click(); }
        else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); m.querySelector('#deRedo').click(); }
        else if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); deZoomTo(DE.zoom * 1.25); }
        else if (mod && e.key === '-') { e.preventDefault(); deZoomTo(DE.zoom / 1.25); }
        else if (mod && e.key === '0') { e.preventDefault(); DE.zoom = 1; deDraw(); }
        else if (mod && e.key.toLowerCase() === 'd' && a) { e.preventDefault(); deOp('dup'); }
        else if ((e.key === 'Delete' || e.key === 'Backspace') && a) { e.preventDefault(); deOp('del'); }
        else if (e.key.startsWith('Arrow') && a) {
            e.preventDefault(); const { W, H } = deSize(), st = e.shiftKey ? 10 : 1;
            if (!DE.nudging) { dePush(pg); DE.nudging = true; setTimeout(() => { DE.nudging = false; }, 600); }
            deMove(a, (e.key === 'ArrowRight' ? st : e.key === 'ArrowLeft' ? -st : 0) / W, (e.key === 'ArrowDown' ? st : e.key === 'ArrowUp' ? -st : 0) / H); deDraw();
        }
        else if (e.key === 'Escape') { if (DE.sel >= 0) { DE.sel = -1; deDraw(); } else deClose(false); }
    });
    window.addEventListener('resize', () => { if (m.style.display === 'flex') deDraw(); });
}
// Reflect a selected item's fill and size in the toolbar.
function deShowSel(a) {
    if (!a) return;
    if (a.t === 'rect' || a.t === 'ellipse') {
        const none = !a.f || a.f === 'none';
        document.getElementById('deNoFill').checked = none;
        if (!none) document.getElementById('deFill').value = a.f;
    }
    if (a.s != null && a.t !== 'text' && a.t !== 'icon') {
        const g = a.t === 'marker' ? 'marker' : 'base', el = document.getElementById('deSize');
        el.min = g === 'marker' ? 6 : 1; el.max = g === 'marker' ? 80 : 20;
        el.value = Math.round(a.s * 500); document.getElementById('deSizeVal').textContent = el.value;
    }
}
// A color pick applies to new marks, and recolors the selected item.
function deColorPick(c) {
    DE.color = c; document.getElementById('deColor').value = c;
    const pg = dePage(), a = pg && DE.sel >= 0 && pg.anns[DE.sel];
    if (a && a.t !== 'white' && a.t !== 'img') { dePush(pg); a.c = c; if (a.t === 'icon') a.src = dsIconSrc(a.name, c); deDraw(); }
}
// ---- save (always a new document; the original is never changed) ----
async function deBuildFile() {
    if (DE.kind === 'image') {
        const pg = DE.pages[0], B = pg.base;
        const c = document.createElement('canvas'); c.width = B.width; c.height = B.height;
        const ctx = c.getContext('2d');
        ctx.filter = `brightness(${DE.bright}%) contrast(${DE.contrast}%)`; ctx.drawImage(B, 0, 0); ctx.filter = 'none';
        await deIconsReady(pg.anns);
        deDrawAnns(ctx, pg.anns, c.width, c.height);
        const keep = /^image\/(png|jpeg|webp)$/.test(DE.mime);
        const type = keep ? DE.mime : 'image/png';
        let name = DE.filename;
        if (!keep) name = name.replace(/\.[^.]+$/, '') + '.png';
        const blob = await new Promise(res => c.toBlob(res, type, 0.92));
        return new File([blob], name, { type });
    }
    const PDFLib = await docsLoadPdfLib();
    const out = await PDFLib.PDFDocument.load(DE.pdfBytes, { ignoreEncryption: true });
    const pages = out.getPages();
    for (let i = 0; i < DE.pages.length; i++) {
        const st = DE.pages[i], page = pages[i];
        if (st.deleted || !page) continue;
        const r0 = page.getRotation().angle || 0, T = (r0 + st.rot) % 360;
        if (st.rot) page.setRotation(PDFLib.degrees(T));
        if (!st.anns.length) continue;
        await deIconsReady(st.anns);
        const box = page.getCropBox(), x0 = box.x, y0 = box.y, W = box.width, Hh = box.height;
        const dw = T % 180 ? Hh : W, dh = T % 180 ? W : Hh;   // page size as shown
        const k = Math.min(3, 2400 / Math.max(dw, dh));
        const c = document.createElement('canvas'); c.width = Math.round(dw * k); c.height = Math.round(dh * k);
        deDrawAnns(c.getContext('2d'), st.anns, c.width, c.height);
        const png = await out.embedPng(await new Promise(res => c.toBlob(b => b.arrayBuffer().then(res), 'image/png')));
        // Draw the overlay so it sits upright on the page as displayed.
        const at = { 0: [x0, y0], 90: [x0 + W, y0], 180: [x0 + W, y0 + Hh], 270: [x0, y0 + Hh] }[T];
        page.drawImage(png, { x: at[0], y: at[1], width: dw, height: dh, rotate: PDFLib.degrees(T) });
    }
    for (let i = DE.pages.length - 1; i >= 0; i--) if (DE.pages[i].deleted) out.removePage(i);
    const bytes = await out.save();
    return new File([bytes], DE.filename.replace(/\.[^.]+$/, '') + '.pdf', { type: 'application/pdf' });
}
function deIconsReady(anns) {
    return Promise.all(anns.filter(a => a.t === 'icon' || a.t === 'img').map(a => new Promise(res => { const im = deImg(a.src) || deImgCache[a.src]; if (!im || im.complete) return res(); im.onload = im.onerror = res; })));
}
// Save dialog for the editors: a name (used as both the display name and
// the file name) and the Documents sub-tab to save into. Resolves to
// { name, section, filename(ext) } or null when cancelled.
function docsAskSave(defName, defSection, ext) {
    return new Promise(resolve => {
        const secs = DOC_SECTIONS.filter(x => x.id !== 'floorplans');
        const sel = secs.some(x => x.id === defSection) ? defSection : 'other';
        const m = document.createElement('div');
        m.className = 'vault-modal docs-save-modal'; m.style.display = 'flex'; m.style.zIndex = 4000;
        m.innerHTML = `<form class="vault-modal-card" role="dialog" aria-modal="true" aria-label="Save to Documents">
            <div class="vault-modal-h">Save to Documents</div>
            <label class="docs-edit-field">Name<input type="text" class="dsv-name" autocomplete="off" spellcheck="false"></label>
            <label class="docs-edit-field">Save in<select class="dsv-sec">${secs.map(x => `<option value="${escapeAttr(x.id)}"${x.id === sel ? ' selected' : ''}>Documents \u203a ${escapeHtml(x.label)}</option>`).join('')}</select></label>
            <div class="empty-note dsv-file" style="margin:0;"></div>
            <div class="vault-modal-foot"><button type="button" class="btn small dsv-cancel">Cancel</button><button type="submit" class="btn small primary">Save</button></div>
        </form>`;
        const nameEl = m.querySelector('.dsv-name'), fileEl = m.querySelector('.dsv-file');
        const clean = v => v.trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ');
        const show = () => { fileEl.textContent = `File name: ${clean(nameEl.value) || '\u2026'}${ext}`; };
        nameEl.value = defName; show();
        nameEl.addEventListener('input', show);
        const done = v => { m.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
        const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
        document.addEventListener('keydown', onKey, true);
        m.querySelector('.dsv-cancel').onclick = () => done(null);
        m.querySelector('form').addEventListener('submit', e => {
            e.preventDefault();
            const name = clean(nameEl.value);
            if (!name) { nameEl.focus(); return; }
            done({ name, section: m.querySelector('.dsv-sec').value, filename: name + ext });
        });
        document.body.appendChild(m);
        nameEl.focus(); nameEl.select();
    });
}
// "Copy of <title> - edited" (and the file name to match).
function docsCopyName(title, filename) {
    const ext = (/\.[^.]+$/.exec(filename || '') || ['.pdf'])[0];
    const base = String(filename || title || 'document').replace(/\.[^.]+$/, '');
    return { title: `Copy of ${title || base} - edited`, filename: `Copy of ${base} - edited${ext}` };
}
async function deSave(downloadOnly) {
    if (DE.busy || !DE.doc) return;
    deCommitText();
    DE.busy = true; deStatus(downloadOnly ? 'Preparing…' : 'Saving a copy…');
    try {
        const built = await deBuildFile();
        const names = docsCopyName(DE.doc.title, built.name);
        if (!downloadOnly) {
            // Name (display + file) and sub-tab first; the original is never changed.
            const ext = (/\.[^.]+$/.exec(built.name) || ['.pdf'])[0];
            deStatus('');
            const pick = await docsAskSave(names.title, DE.section || docsCurrentSection, ext);
            if (!pick) return;
            names.title = pick.name; names.filename = pick.filename; DE.saveSection = pick.section;
            deStatus('Saving\u2026');
        }
        const file = new File([built], names.filename, { type: built.type });
        if (downloadOnly) {
            const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name;
            document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
            deStatus('Copy downloaded.');
        } else {
            const section = DE.saveSection || DE.section || docsCurrentSection, print = DE.doc.print;
            deClose(true);
            docsCurrentSection = section; renderDocuments();   // show where it went
            await docsAddNewFile(file, names.title, section, print);
        }
    } catch (err) {
        console.error(err);
        alert('Couldn’t save the edited document. Your edits are still open — try again or download a copy.');
        deStatus('');
    } finally { DE.busy = false; }
}

/* ---------- Create: blank document designer (Documents › + Create) ----------
   A page (letter portrait by default) holding objects — text boxes, images,
   icons, shapes, lines/arrows and drawings — in page pixels (96 per inch).
   Objects move and resize with handles and snap to the page edges, margins,
   center (half-way) lines, the grid and other objects' edges and centers.
   Elements: the Material Design Icons set (~7,600 icons, free license),
   loaded from the CDN on first use, searchable by name and category.
   Saving makes a print-quality PDF in Documents; the design itself is kept
   inside that PDF ("ReveDesign" entry) so the pencil reopens it here. */
const DS_PAGES = { 'letter-p': ['Letter · portrait', 816, 1056], 'letter-l': ['Letter · landscape', 1056, 816], 'half-p': ['Half sheet · 5.5×8.5', 528, 816] };
const DS_FONTS = ['Inter', 'Oswald', 'Montserrat', 'Playfair Display', 'Lato', 'Pacifico', 'Arial', 'Georgia', 'Times New Roman', 'Courier New', 'Verdana'];
const DS_ICON_URL = 'https://cdn.jsdelivr.net/npm/@iconify-json/mdi@1.2.3/icons.json';
const DS_ICON_META_URL = 'https://cdn.jsdelivr.net/npm/@iconify-json/mdi@1.2.3/metadata.json';
const DS_POPULAR = 'home wifi parking paw dog cat trash-can-outline recycle package-variant-closed key-variant door lock phone email-outline calendar clock-outline map-marker cursor-default-click mouse-left-click faucet washing-machine dumbbell pool bike car ev-station bus walk elevator stairs wheelchair-accessibility smoking-off water fire snowflake white-balance-sunny tree flower silverware-fork-knife coffee grill party-popper gift cake-variant music star heart alert information-outline check-circle close-circle arrow-right arrow-down hand-pointing-right bed sofa shower toilet stove fridge microwave dishwasher air-conditioner thermometer lightbulb-outline mailbox truck-delivery hammer-wrench broom account-group basketball tennis fireplace balcony garage'.split(' ');
const DS_SYNONYMS = { pet: 'paw dog cat', pets: 'paw dog cat', bathroom: 'toilet shower bathtub', kitchen: 'stove fridge silverware', laundry: 'washing-machine tumble-dryer', gym: 'dumbbell weight-lifter', fitness: 'dumbbell run', package: 'package truck-delivery', mail: 'email mailbox', trash: 'trash delete recycle', garbage: 'trash delete', parking: 'parking car garage', party: 'party balloon cake glass', food: 'food silverware pizza', drink: 'glass cup coffee', click: 'click cursor', mouse: 'mouse cursor', sink: 'sink faucet', water: 'water faucet', heat: 'fire thermometer radiator', cold: 'snowflake air-conditioner', ac: 'air-conditioner', maintenance: 'wrench hammer tools', repair: 'wrench hammer tools', clean: 'broom spray vacuum', key: 'key lock', security: 'lock shield cctv', wifi: 'wifi router', internet: 'wifi web router', phone: 'phone cellphone', bike: 'bike bicycle', transit: 'bus train', holiday: 'gift pine-tree party', sun: 'sunny weather', rain: 'weather umbrella', warning: 'alert', info: 'information', yes: 'check', no: 'close cancel', arrow: 'arrow', love: 'heart', music: 'music', money: 'cash currency-usd', rent: 'cash home', move: 'truck box', calendar: 'calendar', time: 'clock timer', location: 'map-marker' };
const DS = { objs: [], sel: null, page: 'letter-p', bg: '#ffffff', zoom: 1, grid: false, snap: true, tool: 'select', undo: [], redo: [], title: 'Untitled design', doc: null, guides: [], penColor: '#24211d', penWidth: 4, icons: null, iconMeta: null, iconColor: '#de5426', imgCache: {}, drag: null, editing: null, dirty: false };
const dsId = () => 'o' + Math.random().toString(36).slice(2, 9);
const dsPage = () => DS_PAGES[DS.page] || DS_PAGES['letter-p'];
const dsObj = id => DS.objs.find(o => o.id === id);
function dsLoadFonts() {
    if (document.getElementById('dsFonts')) return;
    const l = document.createElement('link'); l.id = 'dsFonts'; l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=Inter:ital,wght@0,400;0,700;1,400;1,700&family=Oswald:wght@400;600;700&family=Montserrat:ital,wght@0,400;0,700;1,400;1,700&family=Playfair+Display:ital,wght@0,400;0,700;1,400;1,700&family=Lato:ital,wght@0,400;0,700;1,400;1,700&family=Pacifico&display=swap';
    document.head.appendChild(l);
    l.onload = () => { if (document.fonts) document.fonts.ready.then(dsDraw); };
}
function dsEl() {
    let m = document.getElementById('dsOverlay');
    if (m) return m;
    m = document.createElement('div'); m.id = 'dsOverlay'; m.className = 'de-overlay ds-overlay';
    m.innerHTML = `<div class="de-shell ds-shell" role="dialog" aria-modal="true" aria-label="Create a document">
      <div class="de-top"><input type="text" id="dsTitle" class="ds-title" aria-label="Design name">
        <button type="button" class="de-btn" id="dsUndo" title="Undo (Ctrl+Z)">↶ Undo</button><button type="button" class="de-btn" id="dsRedo" title="Redo (Ctrl+Y)">↷ Redo</button>
        <select id="dsPageSize" class="ds-select" title="Page size">${Object.entries(DS_PAGES).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select>
        <label class="ds-check"><input type="checkbox" id="dsGrid"> Grid</label><label class="ds-check"><input type="checkbox" id="dsSnap" checked> Snap</label>
        <button type="button" class="de-btn" id="dsZoomOut" title="Zoom out">−</button><button type="button" class="de-btn" id="dsZoomFit" title="Fit page">Fit</button><button type="button" class="de-btn" id="dsZoomIn" title="Zoom in">+</button>
        <span class="de-spacer"></span><span class="de-status" id="dsStatus"></span>
        <button type="button" class="de-btn" id="dsPng" title="Download as a PNG image">PNG</button><button type="button" class="de-btn" id="dsPdf" title="Download as a PDF">PDF</button>
        <button type="button" class="de-btn primary" id="dsSave" title="Save to Documents as a PDF (re-open it with the pencil to keep editing)">Save to Documents</button><button type="button" class="de-btn" id="dsClose">Close</button></div>
      <div class="de-bar ds-props" id="dsProps"></div>
      <div class="ds-main">
        <div class="ds-side">
          <div class="ds-tabs">${[['elements', '\u2605', 'Elements'], ['logos', '\u24c7', 'Logos'], ['uploads', '\u21ea', 'Uploads'], ['text', 'T', 'Text'], ['shapes', '\u25ef', 'Shapes'], ['draw', '\u270e', 'Draw'], ['qr', '\u25a6', 'QR code']].map(([k, ic, l], i) => `<button type="button" class="ds-tab${i ? '' : ' on'}" data-ds-tab="${k}"><span aria-hidden="true">${ic}</span>${l}</button>`).join('')}</div>
          <div class="ds-panel" data-ds-panel="qr" hidden>${qrFormHtml('dsQrForm')}</div>
          <div class="ds-panel" data-ds-panel="logos" hidden>
            <button type="button" class="de-btn primary ds-wide" id="dsLogoUploadBtn">Upload a new logo</button><input type="file" id="dsLogoInput" accept="image/*,.pdf" hidden>
            <div class="ds-note">New logos are saved to Documents \u203a Other as \u201cLOGO - name\u201d so they\u2019re here next time. Any document with \u201clogo\u201d in its name shows here too.</div>
            <div class="ds-logo-grid" id="dsLogoGrid"></div></div>
          <div class="ds-panel" data-ds-panel="elements">
            <input type="search" id="dsIconSearch" placeholder="Search icons (e.g. sink, mouse click, parking)…" autocomplete="off">
            <div class="ds-row"><select id="dsIconCat" class="ds-select"><option value="">Popular</option></select><label class="ds-mini">Color <input type="color" id="dsIconColor"></label></div>
            <div class="ds-icon-grid" id="dsIconGrid"></div><div class="ds-note" id="dsIconNote"></div></div>
          <div class="ds-panel" data-ds-panel="uploads" hidden>
            <button type="button" class="de-btn primary ds-wide" id="dsUploadBtn">Upload image or PDF</button><input type="file" id="dsUploadInput" accept="image/*,.pdf" multiple hidden>
            <div class="ds-note">From Documents:</div><input type="search" id="dsDocSearch" placeholder="Filter documents…" autocomplete="off"><div class="ds-doc-list" id="dsDocList"></div></div>
          <div class="ds-panel" data-ds-panel="text" hidden>
            <button type="button" class="ds-textbtn" data-ds-text="h1" style="font:700 26px Oswald, sans-serif;">Add a heading</button>
            <button type="button" class="ds-textbtn" data-ds-text="h2" style="font:700 19px Inter, sans-serif;">Add a subheading</button>
            <button type="button" class="ds-textbtn" data-ds-text="body" style="font:400 14px Inter, sans-serif;">Add body text</button>
            <div class="ds-note">Double-click a text box on the page to type in it.</div></div>
          <div class="ds-panel" data-ds-panel="shapes" hidden><div class="ds-shape-grid">
            ${[['rect', '▭', 'Rectangle'], ['round', '▢', 'Rounded box'], ['ellipse', '◯', 'Circle'], ['line', '╱', 'Line'], ['arrow', '↗', 'Arrow'], ['banner', '▬', 'Banner bar']].map(([k, ic, l]) => `<button type="button" class="ds-shape" data-ds-shape="${k}" title="${l}"><span>${ic}</span>${l}</button>`).join('')}</div></div>
          <div class="ds-panel" data-ds-panel="draw" hidden>
            <button type="button" class="de-btn ds-wide" id="dsDrawToggle">✎ Start drawing</button>
            <div class="ds-row"><label class="ds-mini">Color <input type="color" id="dsPenColor"></label><label class="ds-mini">Width <input type="range" id="dsPenWidth" min="1" max="30"></label></div>
            <div class="ds-note">Draw on the page; each stroke becomes its own item you can move, resize or delete.</div></div>
        </div>
        <div class="ds-stage" id="dsStage"><div class="ds-canvas-wrap" id="dsWrap"><canvas id="dsCanvas"></canvas></div></div>
      </div></div>`;
    document.body.appendChild(m);
    dsWire(m);
    return m;
}
const dsStatus = t => { const el = document.getElementById('dsStatus'); if (el) el.textContent = t || ''; };
function dsOpen(design, doc) {
    const m = dsEl(); dsLoadFonts();
    Object.assign(DS, { objs: [], sel: null, page: 'letter-p', bg: '#ffffff', undo: [], redo: [], title: 'Untitled design', doc: doc || null, section: docsCurrentSection, guides: [], tool: 'select', drag: null, editing: null, dirty: false });
    if (design) Object.assign(DS, { objs: design.objs || [], page: design.page || 'letter-p', bg: design.bg || '#ffffff', title: design.title || (doc && doc.title) || 'Untitled design' });
    document.getElementById('dsTitle').value = DS.title;
    document.getElementById('dsPageSize').value = DS.page;
    document.getElementById('dsIconColor').value = DS.iconColor; document.getElementById('dsPenColor').value = DS.penColor; document.getElementById('dsPenWidth').value = DS.penWidth;
    m.style.display = 'flex'; document.body.style.overflow = 'hidden';
    dsSetTool('select'); dsFit(); dsProps(); dsIconsShow(); dsDocList();
}
function dsClose(force) {
    if (!force && DS.dirty && !confirm('Close without saving this design?')) return;
    dsStopEdit(); document.getElementById('dsOverlay').style.display = 'none'; document.body.style.overflow = '';
}
function dsChanged(skipUndo) { DS.dirty = true; dsDraw(); dsProps(); }
function dsPush() { DS.undo.push(JSON.stringify({ objs: DS.objs, page: DS.page, bg: DS.bg })); if (DS.undo.length > 200) DS.undo.shift(); DS.redo = []; DS.dirty = true; }
function dsRestore(from, to) {
    const s = from.pop(); if (!s) return;
    to.push(JSON.stringify({ objs: DS.objs, page: DS.page, bg: DS.bg }));
    const v = JSON.parse(s); DS.objs = v.objs; DS.page = v.page; DS.bg = v.bg; DS.sel = dsObj(DS.sel) ? DS.sel : null;
    document.getElementById('dsPageSize').value = DS.page; dsFit(); dsProps();
}
// ---- images (data URLs only, so a saved design never depends on a link) ----
function dsImg(src) {
    let im = DS.imgCache[src];
    if (!im) { im = new Image(); im.onload = () => dsDraw(); im.src = src; DS.imgCache[src] = im; }
    return im.complete && im.naturalWidth ? im : null;
}
function dsIconSrc(name, color) {
    const j = DS.icons; if (!j) return '';
    const real = j.icons[name] ? name : (j.aliases && j.aliases[name] && j.aliases[name].parent) || name;
    const ic = j.icons[real]; if (!ic) return '';
    const w = ic.width || j.width || 24, h = ic.height || j.height || 24;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w * 8}" height="${h * 8}" style="color:${color}">${ic.body.replace(/currentColor/g, color)}</svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
// ---- drawing ----
function dsWrapText(ctx, o) {
    const out = [];
    String(o.text || '').split('\n').forEach(par => {
        const words = par.split(' '); let line = '';
        words.forEach(w => { const t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > o.w && line) { out.push(line); line = w; } else line = t; });
        out.push(line);
    });
    return out;
}
function dsFont(o) { return `${o.italic ? 'italic ' : ''}${o.bold ? '700' : '400'} ${o.size}px "${o.font}", Arial, sans-serif`; }
function dsDrawObj(ctx, o) {
    ctx.save(); ctx.globalAlpha = o.opacity == null ? 1 : o.opacity;
    const { x, y, w, h } = o;
    if (o.type === 'rect' || o.type === 'ellipse') {
        ctx.beginPath();
        if (o.type === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
        else if (o.radius) { const r = Math.min(o.radius, w / 2, h / 2); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }
        else ctx.rect(x, y, w, h);
        if (o.fill && o.fill !== 'none') { ctx.fillStyle = o.fill; ctx.fill(); }
        if (o.stroke && o.stroke !== 'none' && o.strokeW) { ctx.strokeStyle = o.stroke; ctx.lineWidth = o.strokeW; ctx.stroke(); }
    } else if (o.type === 'path') {
        ctx.strokeStyle = o.stroke; ctx.fillStyle = o.stroke; ctx.lineWidth = o.strokeW; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        const P = o.pts.map(([px, py]) => [x + px * w, y + py * h]);
        ctx.beginPath(); P.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)); if (P.length === 1) ctx.lineTo(P[0][0] + 0.1, P[0][1]); ctx.stroke();
        if (o.arrow && P.length > 1) {
            const [ax, ay] = P[P.length - 2], [bx, by] = P[P.length - 1], ang = Math.atan2(by - ay, bx - ax), L = Math.max(12, o.strokeW * 4);
            ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx - L * Math.cos(ang - 0.45), by - L * Math.sin(ang - 0.45)); ctx.lineTo(bx - L * Math.cos(ang + 0.45), by - L * Math.sin(ang + 0.45)); ctx.closePath(); ctx.fill();
        }
    } else if (o.type === 'image' || o.type === 'icon') {
        const im = dsImg(o.type === 'icon' ? (o.src = o.src || dsIconSrc(o.icon, o.color)) : o.src);
        if (im) ctx.drawImage(im, x, y, w, h);
        else if (o.type === 'image') { ctx.fillStyle = '#eee'; ctx.fillRect(x, y, w, h); }
    } else if (o.type === 'text') {
        if (o.fill && o.fill !== 'none') { ctx.fillStyle = o.fill; ctx.fillRect(x, y, w, h); }
        ctx.font = dsFont(o); ctx.fillStyle = o.color; ctx.textBaseline = 'top';
        const lines = dsWrapText(ctx, o), lh = o.size * (o.lh || 1.25);
        const pad = o.fill && o.fill !== 'none' ? Math.round(o.size * 0.3) : 0;
        lines.forEach((ln, i) => {
            const tw = ctx.measureText(ln).width;
            const tx = o.align === 'center' ? x + (w - tw) / 2 : o.align === 'right' ? x + w - tw : x;
            ctx.fillText(ln, tx, y + pad + i * lh);
        });
        const need = lines.length * lh + pad * 2;
        if (Math.abs(need - h) > 0.5) o.h = need;
    }
    ctx.restore();
}
function dsRender(ctx, k, forExport) {
    const [, PW, PH] = dsPage();
    ctx.save(); ctx.scale(k, k);
    ctx.fillStyle = DS.bg || '#fff'; ctx.fillRect(0, 0, PW, PH);
    if (!forExport && DS.grid) {
        ctx.strokeStyle = 'rgba(31,111,158,.13)'; ctx.lineWidth = 1 / k;
        for (let gx = 24; gx < PW; gx += 24) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, PH); ctx.stroke(); }
        for (let gy = 24; gy < PH; gy += 24) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(PW, gy); ctx.stroke(); }
        ctx.strokeStyle = 'rgba(222,84,38,.35)'; ctx.setLineDash([6 / k, 4 / k]);
        ctx.beginPath(); ctx.moveTo(PW / 2, 0); ctx.lineTo(PW / 2, PH); ctx.moveTo(0, PH / 2); ctx.lineTo(PW, PH / 2); ctx.stroke(); ctx.setLineDash([]);
    }
    DS.objs.forEach(o => { if (forExport || !o._hide) dsDrawObj(ctx, o); });
    if (!forExport) {
        ctx.strokeStyle = '#e0247d'; ctx.lineWidth = 1 / k;
        const dimMark = (b, horiz) => { if (horiz) { const yy = b.y + b.h + 8 / k; ctx.moveTo(b.x, yy); ctx.lineTo(b.x + b.w, yy); ctx.moveTo(b.x, yy - 4 / k); ctx.lineTo(b.x, yy + 4 / k); ctx.moveTo(b.x + b.w, yy - 4 / k); ctx.lineTo(b.x + b.w, yy + 4 / k); } else { const xx = b.x + b.w + 8 / k; ctx.moveTo(xx, b.y); ctx.lineTo(xx, b.y + b.h); ctx.moveTo(xx - 4 / k, b.y); ctx.lineTo(xx + 4 / k, b.y); ctx.moveTo(xx - 4 / k, b.y + b.h); ctx.lineTo(xx + 4 / k, b.y + b.h); } };
        const selO = dsObj(DS.sel);
        DS.guides.forEach(g => {
            ctx.beginPath();
            if (g.dimW) { dimMark(g.dimW, true); if (selO) dimMark(selO, true); }
            else if (g.dimH) { dimMark(g.dimH, false); if (selO) dimMark(selO, false); }
            else if (g.x != null) { ctx.moveTo(g.x, 0); ctx.lineTo(g.x, PH); } else { ctx.moveTo(0, g.y); ctx.lineTo(PW, g.y); }
            ctx.stroke();
        });
        const o = dsObj(DS.sel);
        if (o) {
            ctx.strokeStyle = '#1f6f9e'; ctx.lineWidth = 1.5 / k; ctx.setLineDash([5 / k, 3 / k]); ctx.strokeRect(o.x, o.y, o.w, o.h); ctx.setLineDash([]);
            if (!o.locked) dsHandles(o).forEach(([hx, hy]) => { const s = 8 / k; ctx.fillStyle = '#fff'; ctx.strokeStyle = '#1f6f9e'; ctx.fillRect(hx - s / 2, hy - s / 2, s, s); ctx.strokeRect(hx - s / 2, hy - s / 2, s, s); });
        }
        if (DS.drag && DS.drag.mode === 'draw') { ctx.save(); ctx.strokeStyle = DS.penColor; ctx.lineWidth = DS.penWidth; ctx.lineCap = ctx.lineJoin = 'round'; ctx.beginPath(); DS.drag.pts.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)); ctx.stroke(); ctx.restore(); }
    }
    ctx.restore();
}
function dsHandles(o) {
    const { x, y, w, h } = o, cx = x + w / 2, cy = y + h / 2;
    const all = [[x, y, 'nw'], [cx, y, 'n'], [x + w, y, 'ne'], [x + w, cy, 'e'], [x + w, y + h, 'se'], [cx, y + h, 's'], [x, y + h, 'sw'], [x, cy, 'w']];
    return o.type === 'text' ? all.filter(hd => /^(e|w|ne|nw|se|sw)$/.test(hd[2])) : all;
}
function dsDraw() {
    const cv = document.getElementById('dsCanvas'); if (!cv) return;
    const [, PW, PH] = dsPage(), dpr = window.devicePixelRatio || 1, k = DS.zoom;
    cv.width = Math.round(PW * k * dpr); cv.height = Math.round(PH * k * dpr); cv.style.width = PW * k + 'px'; cv.style.height = PH * k + 'px';
    const ctx = cv.getContext('2d'); ctx.setTransform(1, 0, 0, 1, 0, 0);
    dsRender(ctx, k * dpr, false);
    document.getElementById('dsUndo').disabled = !DS.undo.length; document.getElementById('dsRedo').disabled = !DS.redo.length;
    if (DS.editing) dsPlaceEditor();
}
function dsFit() {
    const st = document.getElementById('dsStage'), [, PW, PH] = dsPage();
    DS.zoom = Math.max(0.2, Math.min((st.clientWidth - 40) / PW, (st.clientHeight - 40) / PH, 2));
    dsDraw();
}
// ---- adding things ----
function dsCenterBox(w, h) { const [, PW, PH] = dsPage(); return { x: Math.round((PW - w) / 2), y: Math.round((PH - h) / 2), w, h }; }
function dsAdd(o, keepTool) { dsPush(); o.id = dsId(); DS.objs.push(o); DS.sel = o.id; if (!keepTool) dsSetTool('select'); dsChanged(); return o; }
function dsAddText(kind) {
    const p = { h1: { text: 'Your heading', font: 'Oswald', size: 56, bold: true, color: '#24211d' }, h2: { text: 'A subheading', font: 'Inter', size: 30, bold: true, color: '#de5426' }, body: { text: 'Add your text here. Double-click to edit.', font: 'Inter', size: 18, bold: false, color: '#24211d' } }[kind];
    const [, PW] = dsPage(), w = kind === 'body' ? Math.round(PW * 0.6) : Math.round(PW * 0.75);
    const o = dsAdd(Object.assign({ type: 'text', align: 'center', italic: false, lh: 1.25, fill: 'none', opacity: 1 }, p, dsCenterBox(w, p.size * 1.3)));
    if (document.fonts) document.fonts.load(dsFont(o)).then(dsDraw).catch(() => {});
}
function dsAddShape(kind) {
    const base = { opacity: 1, fill: '#de5426', stroke: 'none', strokeW: 0 };
    if (kind === 'rect') dsAdd(Object.assign({ type: 'rect' }, base, dsCenterBox(240, 160)));
    else if (kind === 'round') dsAdd(Object.assign({ type: 'rect', radius: 24 }, base, dsCenterBox(240, 160)));
    else if (kind === 'ellipse') dsAdd(Object.assign({ type: 'ellipse' }, base, dsCenterBox(180, 180)));
    else if (kind === 'banner') { const [, PW] = dsPage(); dsAdd(Object.assign({ type: 'rect' }, base, { fill: '#24211d' }, dsCenterBox(PW, 120), { x: 0 })); }
    else dsAdd({ type: 'path', arrow: kind === 'arrow', stroke: '#24211d', strokeW: 5, opacity: 1, pts: [[0, 0.5], [1, 0.5]], ...dsCenterBox(260, 1) });
}
function dsAddIcon(name) {
    const color = DS.iconColor;
    dsAdd({ type: 'icon', icon: name, color, src: dsIconSrc(name, color), opacity: 1, ...dsCenterBox(140, 140) });
}
async function dsFileToDataUrl(blob, name) {
    if (/pdf$/i.test(blob.type) || /\.pdf$/i.test(name || '')) {
        const pdfjsLib = await docsLoadPdfJs();
        const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
        const pg = await pdf.getPage(1), v1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: Math.min(3, 1800 / Math.max(v1.width, v1.height)) });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        const cx = c.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
        await pg.render({ canvasContext: cx, viewport: vp }).promise;
        return c.toDataURL('image/jpeg', 0.9);
    }
    const url = URL.createObjectURL(blob);
    try {
        const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
        const k = Math.min(1, 1800 / Math.max(im.naturalWidth, im.naturalHeight));
        const c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        return /png|gif|webp|svg/.test(blob.type) ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.9);
    } finally { URL.revokeObjectURL(url); }
}
async function dsAddImage(blob, name) {
    dsStatus('Adding image…');
    try {
        const src = await dsFileToDataUrl(blob, name);
        const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
        DS.imgCache[src] = im;
        const [, PW, PH] = dsPage(), k = Math.min(PW * 0.6 / im.naturalWidth, PH * 0.5 / im.naturalHeight, 1);
        dsAdd({ type: 'image', src, opacity: 1, ...dsCenterBox(Math.round(im.naturalWidth * k), Math.round(im.naturalHeight * k)) });
        dsStatus('');
    } catch (err) { console.error(err); dsStatus(''); alert('Couldn’t add that file — use a photo (JPG, PNG, GIF, WEBP) or a PDF.'); }
}
// ---- Elements (icons) ----
async function dsLoadIcons() {
    if (DS.icons) return true;
    if (DS.iconLoading) return DS.iconLoading;
    document.getElementById('dsIconNote').textContent = 'Loading the icon library…';
    DS.iconLoading = Promise.all([fetch(DS_ICON_URL).then(r => r.json()), fetch(DS_ICON_META_URL).then(r => r.json()).catch(() => null)]).then(([j, meta]) => {
        DS.icons = j; DS.iconMeta = meta;
        DS.iconNames = Object.keys(j.icons).concat(Object.keys(j.aliases || {}));
        const sel = document.getElementById('dsIconCat');
        if (meta && meta.categories) sel.innerHTML = '<option value="">Popular</option>' + Object.keys(meta.categories).sort().map(c => `<option value="${escapeAttr(c)}">${escapeHtml(c)}</option>`).join('');
        document.getElementById('dsIconNote').textContent = '';
        return true;
    }).catch(err => { console.error(err); DS.iconLoading = null; document.getElementById('dsIconNote').textContent = 'Couldn’t load the icon library — check the internet connection and try again.'; return false; });
    return DS.iconLoading;
}
async function dsIconsShow() {
    const grid = document.getElementById('dsIconGrid');
    if (!(await dsLoadIcons())) { grid.innerHTML = ''; return; }
    const q = document.getElementById('dsIconSearch').value.trim(), cat = document.getElementById('dsIconCat').value;
    const list = dsIconList(q, cat);
    const shown = list.slice(0, DS.iconLimit || 160);
    grid.innerHTML = shown.map(n => { const src = dsIconSrc(n, '#24211d'); return src ? `<button type="button" class="ds-icon" data-ds-icon="${escapeAttr(n)}" title="${escapeAttr(n.replace(/-/g, ' '))}"><img src="${src}" alt=""></button>` : ''; }).join('')
        + (list.length > shown.length ? `<button type="button" class="de-btn ds-more" id="dsIconMore">Show more (${list.length - shown.length})</button>` : '');
    document.getElementById('dsIconNote').textContent = q && !list.length ? 'No icons match — try another word (e.g. "faucet" for sink, "cursor" for click).' : `${list.length.toLocaleString()} icon${list.length === 1 ? '' : 's'}${q || cat ? '' : ' · search 7,600+ more'}`;
}
// Icons for a search (names + friendly synonyms, best match first), a category, or the popular set.
function dsIconList(qRaw, cat) {
    const q = String(qRaw || '').trim().toLowerCase();
    let list;
    if (q) {
        const terms = q.split(/[\s,]+/).filter(Boolean);
        const expand = terms.flatMap(t => [t].concat((DS_SYNONYMS[t] || '').split(' ').filter(Boolean)));
        const score = n => { const parts = n.split('-'); let s = 0; terms.forEach(t => { if (parts.includes(t)) s += 3; else if (n.includes(t)) s += 2; }); expand.forEach(t => { if (!terms.includes(t) && n.includes(t)) s += 1; }); return s; };
        const seen = new Set();
        list = DS.iconNames.map(n => [n, score(n)]).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).map(([n]) => n)
            .filter(n => { const real = DS.icons.icons[n] ? n : DS.icons.aliases[n].parent; if (seen.has(real)) return false; seen.add(real); return true; });
    } else if (cat && DS.iconMeta) list = DS.iconMeta.categories[cat] || [];
    else list = DS_POPULAR;
    return list;
}
// ---- Logos: the built-in REVE logo + any document named with "logo" ----
function dsLogoItems() {
    const items = [{ title: 'REVE logo (built-in)', get: async () => WATERMARK_IMG_SRC, name: 'reve-logo.png', builtIn: true }];
    DOC_SECTIONS.forEach(sec => docsForSection(sec.id, false).forEach(d => {
        if (docsCanPreview(d) && /logo/i.test(`${d.title || ''} ${d.filename || ''}`)) items.push({ title: (d.title || d.filename).replace(/^LOGO\s*-\s*/i, ''), get: () => docsUrlFor(d), name: d.filename || '', pdf: !docsIsImage(d) });
    }));
    return items;
}
function dsLogoList() {
    const grid = document.getElementById('dsLogoGrid'); if (!grid) return;
    DS.logoItems = dsLogoItems();
    grid.innerHTML = DS.logoItems.map((it, i) => `<button type="button" class="ds-logo" data-ds-logo="${i}" title="Add \u201c${escapeAttr(it.title)}\u201d"><span class="ds-logo-img">${it.pdf ? '<span>PDF</span>' : '<span>\u2026</span>'}</span><b>${escapeHtml(it.title)}</b></button>`).join('');
    // Previews load one by one (uploaded logos come from the backend).
    DS.logoItems.forEach((it, i) => { if (it.pdf) return; it.get().then(u => { const el = grid.querySelector(`[data-ds-logo="${i}"] .ds-logo-img`); if (el && u) el.innerHTML = `<img src="${escapeAttr(u)}" alt="">`; }).catch(() => {}); });
}
async function dsLogoUpload(file) {
    const base = file.name.replace(/\.[^.]+$/, '').replace(/^LOGO\s*-\s*/i, '').replace(/[_-]+/g, ' ').trim();
    const name = prompt('Name for this logo:', base);
    if (name === null) return;
    const clean = (name.trim() || base).replace(/[\\/:*?"<>|]+/g, '-');
    const ext = (/\.[^.]+$/.exec(file.name) || [''])[0];
    const named = new File([file], `LOGO - ${clean}${ext}`, { type: file.type });
    await dsAddImage(named, named.name);
    dsStatus('Saving the logo to Documents\u2026');
    try { await docsAddNewFile(named, `LOGO - ${clean}`, 'other'); }
    finally { dsStatus(''); dsLogoList(); }
}
// ---- Documents list (Uploads tab) ----
function dsDocList() {
    const box = document.getElementById('dsDocList'); if (!box) return;
    const q = (document.getElementById('dsDocSearch').value || '').toLowerCase();
    const items = [];
    DOC_SECTIONS.forEach(sec => docsForSection(sec.id, false).forEach(d => { if (docsCanPreview(d)) items.push({ label: sec.label, title: d.title || d.filename, get: () => docsUrlFor(d), name: d.filename || '', kind: docsIsImage(d) ? 'Photo' : 'PDF' }); }));
    if (typeof fpAllFiles === 'function') fpAllFiles().forEach(f => { const n = fpEffectiveName(f); if (/\.(pdf|jpe?g|png|gif|webp)$/i.test(n)) items.push({ label: 'Floorplans', title: n.replace(/\.[^.]+$/, ''), name: n, kind: /\.pdf$/i.test(n) ? 'PDF' : 'Photo', get: () => f.upload ? docsUrlFor({ uploadId: f.upload.id, fileId: f.upload.fileId, mime: f.upload.mime }) : Promise.resolve(fpUrl(f.name)) }); });
    DS.docItems = items.filter(it => !q || (it.title + ' ' + it.label).toLowerCase().includes(q));
    box.innerHTML = DS.docItems.slice(0, 200).map((it, i) => `<button type="button" class="ds-doc" data-ds-doc="${i}"><b>${escapeHtml(it.title)}</b><span>${escapeHtml(it.label)} · ${it.kind}</span></button>`).join('') || '<div class="ds-note">No photos or PDFs found.</div>';
}
// ---- selection, moving, resizing, snapping ----
function dsPt(e) { const r = document.getElementById('dsCanvas').getBoundingClientRect(); return [(e.clientX - r.left) / DS.zoom, (e.clientY - r.top) / DS.zoom]; }
function dsHitObj(px, py) {
    for (let i = DS.objs.length - 1; i >= 0; i--) {
        const o = DS.objs[i], t = Math.max(4, (o.strokeW || 0) / 2) + 4 / DS.zoom;
        if (px >= o.x - t && px <= o.x + o.w + t && py >= o.y - t && py <= o.y + o.h + t) return o;
    }
    return null;
}
function dsHitHandle(o, px, py) { const s = 7 / DS.zoom; const h = dsHandles(o).find(([hx, hy]) => Math.abs(px - hx) <= s && Math.abs(py - hy) <= s); return h ? h[2] : null; }
// Snap targets: page edges, ½" margins, half-way lines, grid, other objects.
function dsSnapLines(skipId) {
    const [, PW, PH] = dsPage(), xs = [0, 48, PW / 2, PW - 48, PW], ys = [0, 48, PH / 2, PH - 48, PH];
    DS.objs.forEach(o => { if (o.id === skipId) return; xs.push(o.x, o.x + o.w / 2, o.x + o.w); ys.push(o.y, o.y + o.h / 2, o.y + o.h); });
    return { xs, ys };
}
function dsSnap1(vals, targets, gridOn) {
    const th = 6 / DS.zoom; let best = null;
    vals.forEach(v => targets.forEach(t => { const d = t - v; if (Math.abs(d) <= th && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t }; }));
    if (!best && gridOn) vals.forEach(v => { const t = Math.round(v / 24) * 24, d = t - v; if (Math.abs(d) <= th && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: null }; });
    return best;
}
function dsSetTool(t) {
    DS.tool = t;
    const st = document.getElementById('dsStage'); if (st) st.dataset.tool = t;
    const b = document.getElementById('dsDrawToggle'); if (b) { b.textContent = t === 'draw' ? '✓ Drawing — click to stop' : '✎ Start drawing'; b.classList.toggle('on', t === 'draw'); }
}
// ---- text editing ----
function dsPlaceEditor() {
    const o = dsObj(DS.editing && DS.editing.id), ta = DS.editing && DS.editing.ta; if (!o || !ta) return;
    const k = DS.zoom;
    Object.assign(ta.style, { left: o.x * k + 'px', top: o.y * k + 'px', width: Math.max(40, o.w * k) + 'px', minHeight: o.h * k + 'px', font: `${o.italic ? 'italic ' : ''}${o.bold ? '700' : '400'} ${o.size * k}px "${o.font}", Arial, sans-serif`, lineHeight: (o.lh || 1.25), textAlign: o.align, color: o.color });
}
function dsStartEdit(o) {
    dsStopEdit();
    const ta = document.createElement('textarea'); ta.className = 'ds-editor'; ta.value = o.text;
    document.getElementById('dsWrap').appendChild(ta);
    DS.editing = { id: o.id, ta, before: JSON.stringify(DS.objs) };
    ta.addEventListener('input', () => { o.text = ta.value; dsDraw(); });
    ta.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); dsStopEdit(); } });
    ta.addEventListener('blur', () => setTimeout(() => { if (DS.editing && DS.editing.ta === ta) dsStopEdit(); }, 0));
    dsPlaceEditor(); ta.focus(); ta.select();
    o._hide = true;
}
function dsStopEdit() {
    const ed = DS.editing; if (!ed) return;
    DS.editing = null; ed.ta.remove();
    const o = dsObj(ed.id);
    if (o) { delete o._hide; if (!o.text.trim()) { DS.objs = DS.objs.filter(x => x !== o); DS.sel = null; } }
    if (JSON.stringify(DS.objs) !== ed.before) { DS.undo.push(JSON.stringify({ objs: JSON.parse(ed.before), page: DS.page, bg: DS.bg })); DS.redo = []; DS.dirty = true; }
    dsDraw(); dsProps();
}
// ---- properties bar ----
function dsProps() {
    const bar = document.getElementById('dsProps'); if (!bar) return;
    const o = dsObj(DS.sel);
    const color = (k, v, label) => `<label class="ds-mini">${label} <input type="color" data-ds-p="${k}" value="${v && v !== 'none' ? v : '#ffffff'}"></label>`;
    if (!o) { bar.innerHTML = `<span class="ds-hint">Page</span>${color('bg', DS.bg, 'Background')}<span class="ds-hint">Select an item to change it · Delete removes · arrows nudge · Ctrl+D duplicates</span>`; return; }
    let h = '';
    if (o.type === 'text') {
        h += `<select class="ds-select" data-ds-p="font">${DS_FONTS.map(f => `<option${f === o.font ? ' selected' : ''} style="font-family:'${f}'">${f}</option>`).join('')}</select>
            <label class="ds-mini">Size <input type="number" data-ds-p="size" min="6" max="300" value="${o.size}" style="width:58px;"></label>
            <button type="button" class="de-btn${o.bold ? ' on' : ''}" data-ds-toggle="bold"><b>B</b></button><button type="button" class="de-btn${o.italic ? ' on' : ''}" data-ds-toggle="italic"><i>I</i></button>
            ${['left', 'center', 'right'].map(a => `<button type="button" class="de-btn${o.align === a ? ' on' : ''}" data-ds-align="${a}" title="Align ${a}">${{ left: '≡←', center: '≡', right: '→≡' }[a]}</button>`).join('')}
            ${color('color', o.color, 'Text')}${color('fill', o.fill, 'Fill')}<label class="ds-check"><input type="checkbox" data-ds-p="nofill"${!o.fill || o.fill === 'none' ? ' checked' : ''}> No fill</label>`;
    } else if (o.type === 'icon') h += color('color', o.color, 'Color');
    else if (o.type === 'path') h += `${color('stroke', o.stroke, 'Color')}<label class="ds-mini">Width <input type="range" data-ds-p="strokeW" min="1" max="40" value="${o.strokeW}"></label>`;
    else if (o.type === 'rect' || o.type === 'ellipse') {
        h += `${color('fill', o.fill, 'Fill')}<label class="ds-check"><input type="checkbox" data-ds-p="nofill"${!o.fill || o.fill === 'none' ? ' checked' : ''}> No fill</label>${color('stroke', o.stroke, 'Border')}<label class="ds-mini">Border <input type="range" data-ds-p="strokeW" min="0" max="30" value="${o.strokeW || 0}"></label>`;
        if (o.type === 'rect') h += `<label class="ds-mini">Corners <input type="range" data-ds-p="radius" min="0" max="120" value="${o.radius || 0}"></label>`;
    }
    h += `<label class="ds-mini">Opacity <input type="range" data-ds-p="opacity" min="0.1" max="1" step="0.05" value="${o.opacity == null ? 1 : o.opacity}"></label>
        <button type="button" class="de-btn" data-ds-act="center-h" title="Center across the page">↔ Center</button><button type="button" class="de-btn" data-ds-act="center-v" title="Center down the page">↕ Middle</button>
        <button type="button" class="de-btn" data-ds-act="front" title="Bring forward">⬆ Forward</button><button type="button" class="de-btn" data-ds-act="back" title="Send backward">⬇ Back</button>
        <button type="button" class="de-btn" data-ds-act="dup" title="Duplicate (Ctrl+D)">⧉ Duplicate</button><button type="button" class="de-btn" data-ds-act="del" title="Delete">🗑 Delete</button>`;
    bar.innerHTML = h;
}
function dsAct(a) {
    const o = dsObj(DS.sel); if (!o) return;
    const [, PW, PH] = dsPage(), i = DS.objs.indexOf(o);
    dsPush();
    if (a === 'del') { DS.objs.splice(i, 1); DS.sel = null; }
    else if (a === 'dup') { const c = JSON.parse(JSON.stringify(o)); c.id = dsId(); c.x += 20; c.y += 20; DS.objs.push(c); DS.sel = c.id; }
    else if (a === 'front' && i < DS.objs.length - 1) { DS.objs.splice(i, 1); DS.objs.splice(i + 1, 0, o); }
    else if (a === 'back' && i > 0) { DS.objs.splice(i, 1); DS.objs.splice(i - 1, 0, o); }
    else if (a === 'center-h') o.x = Math.round((PW - o.w) / 2);
    else if (a === 'center-v') o.y = Math.round((PH - o.h) / 2);
    dsChanged();
}
// ---- export / save ----
async function dsCanvasOut(scale) {
    if (document.fonts) await document.fonts.ready;
    const [, PW, PH] = dsPage(), c = document.createElement('canvas'); c.width = Math.round(PW * scale); c.height = Math.round(PH * scale);
    const pending = DS.objs.filter(o => (o.type === 'image' || o.type === 'icon') && !dsImg(o.src));
    if (pending.length) await Promise.all(pending.map(o => new Promise(res => { const im = DS.imgCache[o.src]; if (!im) return res(); im.onload = im.onerror = res; })));
    const keepSel = DS.sel, keepG = DS.guides; DS.sel = null; DS.guides = [];
    dsRender(c.getContext('2d'), scale, true);
    DS.sel = keepSel; DS.guides = keepG;
    return c;
}
// The design kept inside a saved PDF, so the pencil can reopen it. Each
// image is stored once (a logo used five times is kept once), and the
// whole thing is gzip-compressed and base64-encoded.
function dsDesignData() {
    const assets = {}, keyOf = {};
    const objs = DS.objs.map(o => {
        const c = Object.assign({}, o); delete c._hide;
        if (c.type === 'icon') delete c.src;
        else if (c.type === 'image' && c.src) {
            if (!keyOf[c.src]) { keyOf[c.src] = 'a' + Object.keys(assets).length; assets[keyOf[c.src]] = c.src; }
            c.srcRef = keyOf[c.src]; delete c.src;
        }
        return c;
    });
    return { v: 2, title: DS.title, page: DS.page, bg: DS.bg, assets, objs };
}
function dsBytesToB64(bytes) { let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(bin); }
async function dsPackDesign() {
    const raw = new TextEncoder().encode(JSON.stringify(dsDesignData()));
    if (typeof CompressionStream === 'function') {
        const gz = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
        return 'gz:' + dsBytesToB64(gz);
    }
    return 'b64:' + dsBytesToB64(raw);
}
async function dsUnpackDesign(str) {
    const [kind, b64] = [str.slice(0, str.indexOf(':')), str.slice(str.indexOf(':') + 1)];
    let bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
    if (kind === 'gz') bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const d = JSON.parse(new TextDecoder().decode(bytes));
    if (d.assets) d.objs.forEach(o => { if (o.srcRef) { o.src = d.assets[o.srcRef]; delete o.srcRef; } });
    return d;
}
// The page as an image: PNG or high-quality JPEG, whichever is smaller
// (flat designs stay PNG-crisp; photo-heavy ones become much lighter).
async function dsBuildPdf() {
    const PDFLib = await docsLoadPdfLib();
    const [, PW, PH] = dsPage(), c = await dsCanvasOut(2.5);   // 240 dpi
    const blobOf = (type, q) => new Promise(res => c.toBlob(b => res(b), type, q));
    const [png, jpg] = await Promise.all([blobOf('image/png'), blobOf('image/jpeg', 0.9)]);
    const pdf = await PDFLib.PDFDocument.create();
    const img = png.size <= jpg.size * 1.15 ? await pdf.embedPng(await png.arrayBuffer()) : await pdf.embedJpg(await jpg.arrayBuffer());
    const page = pdf.addPage([PW * 0.75, PH * 0.75]);
    page.drawImage(img, { x: 0, y: 0, width: PW * 0.75, height: PH * 0.75 });
    pdf.setTitle(DS.title); pdf.setCreator('REVE Boulder app — Create');
    pdf.getInfoDict().set(PDFLib.PDFName.of('ReveDesignZ'), PDFLib.PDFString.of(await dsPackDesign()));
    // No object streams, so the design marker stays findable in the file.
    return pdf.save({ useObjectStreams: false });
}
// A PDF made here carries its design: returns it, or null.
async function dsReadDesign(bytes) {
    const probe = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 4 * 1024 * 1024)));
    if (!probe.includes('ReveDesign') && !new TextDecoder('latin1').decode(bytes.subarray(Math.max(0, bytes.length - 4 * 1024 * 1024))).includes('ReveDesign')) return null;
    try {
        const PDFLib = await docsLoadPdfLib();
        const pdf = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
        const info = pdf.getInfoDict();
        const z = info.lookup(PDFLib.PDFName.of('ReveDesignZ'));
        if (z) return dsUnpackDesign(z.asString ? z.asString() : z.decodeText());
        const v = info.lookup(PDFLib.PDFName.of('ReveDesign'));   // older saves: plain JSON
        return v ? JSON.parse(v.decodeText()) : null;
    } catch (err) { console.error(err); return null; }
}
function dsDownload(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
const dsSafeName = () => (DS.title || 'design').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'design';
async function dsSave() {
    dsStopEdit();
    DS.title = document.getElementById('dsTitle').value.trim() || 'Untitled design';
    // Name (display + file) and sub-tab first. A re-opened design suggests
    // "Copy of … - edited" and always saves as a new document.
    const def = DS.doc ? docsCopyName(DS.doc.title, DS.doc.filename || (DS.doc.title + '.pdf')).title : DS.title;
    const pick = await docsAskSave(def, DS.section || docsCurrentSection, '.pdf');
    if (!pick) return;
    DS.title = pick.name; document.getElementById('dsTitle').value = pick.name;
    dsStatus('Saving\u2026');
    try {
        const file = new File([await dsBuildPdf()], pick.filename, { type: 'application/pdf' });
        dsClose(true);
        docsCurrentSection = pick.section; renderDocuments();   // show where it went
        await docsAddNewFile(file, pick.name, pick.section);
        dsStatus('');
    } catch (err) { console.error(err); dsStatus(''); alert('Couldn’t save the design. Try again, or download it as a PDF.'); }
}
// ---- wiring ----
function dsZoomTo(z, clientX, clientY) {
    const stage = document.getElementById('dsStage'), cv = document.getElementById('dsCanvas');
    z = Math.max(0.2, Math.min(5, z));
    const r = cv.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    const cx = clientX == null ? sr.left + sr.width / 2 : clientX, cy = clientY == null ? sr.top + sr.height / 2 : clientY;
    const fx = (cx - r.left) / r.width, fy = (cy - r.top) / r.height;
    DS.zoom = z; dsDraw();
    const r2 = cv.getBoundingClientRect();
    stage.scrollLeft += (r2.left + fx * r2.width) - cx; stage.scrollTop += (r2.top + fy * r2.height) - cy;
}
function dsWire(m) {
    const cv = m.querySelector('#dsCanvas');
    attachStageZoom(m.querySelector('#dsStage'), () => DS.zoom, dsZoomTo);
    cv.addEventListener('pointerdown', e => {
        if (document.getElementById('dsStage').dataset.pinching || (e.pointerType === 'touch' && !e.isPrimary)) return;
        if (DS.editing) dsStopEdit();
        const [px, py] = dsPt(e);
        if (DS.tool === 'draw') { DS.drag = { mode: 'draw', pts: [[px, py]] }; cv.setPointerCapture(e.pointerId); return; }
        const cur = dsObj(DS.sel), hd = cur && !cur.locked && dsHitHandle(cur, px, py);
        if (hd) { dsPush(); DS.drag = { mode: 'resize', hd, o: cur, start: [px, py], box: { x: cur.x, y: cur.y, w: cur.w, h: cur.h }, size: cur.size }; cv.setPointerCapture(e.pointerId); return; }
        const o = dsHitObj(px, py);
        DS.sel = o ? o.id : null; dsProps();
        if (o) { DS.drag = { mode: 'move', o, start: [px, py], box: { x: o.x, y: o.y }, pushed: false }; cv.setPointerCapture(e.pointerId); }
        dsDraw();
    });
    cv.addEventListener('pointermove', e => {
        const d = DS.drag; if (!d || document.getElementById('dsStage').dataset.pinching) return;
        const [px, py] = dsPt(e);
        if (d.mode === 'draw') { d.pts.push([px, py]); dsDraw(); return; }
        const o = d.o, dx = px - d.start[0], dy = py - d.start[1];
        DS.guides = [];
        if (d.mode === 'move') {
            if (!d.pushed) { if (Math.abs(dx) + Math.abs(dy) < 2) return; dsPush(); d.pushed = true; }
            const lockY = e.shiftKey && Math.abs(dx) >= Math.abs(dy), lockX = e.shiftKey && !lockY;   // Shift = straight line
            let nx = d.box.x + (lockX ? 0 : dx), ny = d.box.y + (lockY ? 0 : dy);
            if (DS.snap && !e.altKey) {
                const L = dsSnapLines(o.id);
                const sx = !lockX && dsSnap1([nx, nx + o.w / 2, nx + o.w], L.xs, DS.grid), sy = !lockY && dsSnap1([ny, ny + o.h / 2, ny + o.h], L.ys, DS.grid);
                if (sx) { nx += sx.d; if (sx.at != null) DS.guides.push({ x: sx.at }); }
                if (sy) { ny += sy.d; if (sy.at != null) DS.guides.push({ y: sy.at }); }
            }
            o.x = Math.round(nx * 10) / 10; o.y = Math.round(ny * 10) / 10;
        } else if (d.mode === 'resize') {
            const b = d.box, hd = d.hd; let x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
            if (hd.includes('w')) x1 += dx; if (hd.includes('e')) x2 += dx; if (hd.includes('n')) y1 += dy; if (hd.includes('s')) y2 += dy;
            if (DS.snap && !e.altKey) {
                // The moving edge snaps to a line, or the size to another item's width/height (dimension
                // marks show it) — whichever is closer.
                const L = dsSnapLines(o.id), others = DS.objs.filter(x => x.id !== o.id), th = 6 / DS.zoom;
                const pick = (edgeVal, lines, size, key, sign) => {
                    const e1 = dsSnap1([edgeVal], lines, DS.grid);
                    const s1 = others.map(x => ({ x, d: (x[key] - size) * sign })).filter(z => Math.abs(z.d) <= th).sort((a1, b1) => Math.abs(a1.d) - Math.abs(b1.d))[0];
                    if (s1 && (!e1 || Math.abs(s1.d) < Math.abs(e1.d))) return { d: s1.d, size: s1.x };
                    return e1 || null;
                };
                if (hd.includes('w') || hd.includes('e')) {
                    const r = pick(hd.includes('w') ? x1 : x2, L.xs, x2 - x1, 'w', hd.includes('w') ? -1 : 1);
                    if (r) { if (hd.includes('w')) x1 += r.d; else x2 += r.d; if (r.size) DS.guides.push({ dimW: r.size }); else if (r.at != null) DS.guides.push({ x: r.at }); }
                }
                if ((hd.includes('n') || hd.includes('s')) && o.type !== 'text') {
                    const r = pick(hd.includes('n') ? y1 : y2, L.ys, y2 - y1, 'h', hd.includes('n') ? -1 : 1);
                    if (r) { if (hd.includes('n')) y1 += r.d; else y2 += r.d; if (r.size) DS.guides.push({ dimH: r.size }); else if (r.at != null) DS.guides.push({ y: r.at }); }
                }
            }
            const minS = o.type === 'path' ? 1 : 10;
            let w = Math.max(minS, x2 - x1), h = Math.max(o.type === 'path' ? 1 : 10, y2 - y1);
            // Photos & icons keep their shape from a corner (Shift = free).
            if ((o.type === 'image' || o.type === 'icon') && hd.length === 2 && !e.shiftKey) { const r = b.w / b.h; if (w / h > r) w = h * r; else h = w / r; if (hd.includes('w')) x1 = x2 - w; if (hd.includes('n')) y1 = y2 - h; }
            if (hd.includes('w')) x1 = Math.min(x1, x2 - minS); if (hd.includes('n') && o.type !== 'text') y1 = Math.min(y1, y2 - minS);
            o.x = x1; o.w = w;
            if (o.type === 'text') { if (hd.length === 2 && d.size) { o.size = Math.max(6, Math.round(d.size * w / b.w)); } }
            else { o.y = y1; o.h = h; }
        }
        dsDraw();
    });
    const end = () => {
        const d = DS.drag; if (!d) return; DS.drag = null; DS.guides = [];
        if (d.mode === 'draw') {
            if (d.pts.length > 1 || true) {
                const xs = d.pts.map(p => p[0]), ys = d.pts.map(p => p[1]), pad = DS.penWidth / 2;
                const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad, w = Math.max(...xs) - x + pad, h = Math.max(...ys) - y + pad;
                dsAdd({ type: 'path', stroke: DS.penColor, strokeW: DS.penWidth, opacity: 1, x, y, w: Math.max(1, w), h: Math.max(1, h), pts: d.pts.map(([px, py]) => [(px - x) / Math.max(1, w), (py - y) / Math.max(1, h)]) }, true);
                DS.sel = null;
            }
        }
        dsDraw(); dsProps();
    };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    cv.addEventListener('dblclick', e => { const [px, py] = dsPt(e); const o = dsHitObj(px, py); if (o && o.type === 'text') { DS.sel = o.id; dsStartEdit(o); } });
    m.addEventListener('click', e => {
        const tab = e.target.closest('[data-ds-tab]');
        if (tab) { m.querySelectorAll('[data-ds-tab]').forEach(b => b.classList.toggle('on', b === tab)); m.querySelectorAll('[data-ds-panel]').forEach(p => { p.hidden = p.dataset.dsPanel !== tab.dataset.dsTab; }); if (tab.dataset.dsTab === 'uploads') dsDocList(); if (tab.dataset.dsTab === 'logos') dsLogoList(); if (tab.dataset.dsTab !== 'draw' && DS.tool === 'draw') dsSetTool('select'); return; }
        const ic = e.target.closest('[data-ds-icon]'); if (ic) { dsAddIcon(ic.dataset.dsIcon); return; }
        if (e.target.id === 'dsIconMore') { DS.iconLimit = (DS.iconLimit || 160) + 320; dsIconsShow(); return; }
        const tx = e.target.closest('[data-ds-text]'); if (tx) { dsAddText(tx.dataset.dsText); return; }
        const sh = e.target.closest('[data-ds-shape]'); if (sh) { dsAddShape(sh.dataset.dsShape); return; }
        const lg = e.target.closest('[data-ds-logo]'); if (lg) { const it = DS.logoItems[+lg.dataset.dsLogo]; dsStatus('Loading\u2026'); it.get().then(u => fetch(u)).then(r => r.blob()).then(b => dsAddImage(b, it.name)).catch(() => { dsStatus(''); alert('Couldn\u2019t load that logo.'); }); return; }
        const dc = e.target.closest('[data-ds-doc]'); if (dc) { const it = DS.docItems[+dc.dataset.dsDoc]; dsStatus('Loading…'); it.get().then(u => fetch(u)).then(r => r.blob()).then(b => dsAddImage(b, it.name)).catch(() => { dsStatus(''); alert('Couldn’t load that document.'); }); return; }
        const tg = e.target.closest('[data-ds-toggle]'); if (tg) { const o = dsObj(DS.sel); if (o) { dsPush(); o[tg.dataset.dsToggle] = !o[tg.dataset.dsToggle]; if (document.fonts) document.fonts.load(dsFont(o)).then(dsDraw).catch(() => {}); dsChanged(); } return; }
        const al = e.target.closest('[data-ds-align]'); if (al) { const o = dsObj(DS.sel); if (o) { dsPush(); o.align = al.dataset.dsAlign; dsChanged(); } return; }
        const ac = e.target.closest('[data-ds-act]'); if (ac) { dsAct(ac.dataset.dsAct); return; }
    });
    const props = m.querySelector('#dsProps');
    props.addEventListener('focusin', e => { if (e.target.dataset.dsP) DS.propStart = true; });
    props.addEventListener('input', e => {
        const k = e.target.dataset.dsP; if (!k) return;
        if (k === 'bg') { if (DS.propStart) { dsPush(); DS.propStart = false; } DS.bg = e.target.value; dsDraw(); return; }
        const o = dsObj(DS.sel); if (!o) return;
        if (DS.propStart !== false) { dsPush(); DS.propStart = false; }
        const v = e.target.value;
        if (k === 'nofill') o.fill = e.target.checked ? 'none' : (o.type === 'text' ? '#ffffff' : '#de5426');
        else if (k === 'size' || k === 'strokeW' || k === 'radius') o[k] = Math.max(0, +v || 0);
        else if (k === 'opacity') o.opacity = +v;
        else if (k === 'color' && o.type === 'icon') { o.color = v; o.src = dsIconSrc(o.icon, v); }
        else o[k] = v;
        if (k === 'font' && document.fonts) document.fonts.load(dsFont(o)).then(dsDraw).catch(() => {});
        if ((k === 'fill' || k === 'stroke') && o.type !== 'text' && k === 'stroke' && !o.strokeW) o.strokeW = 3;
        DS.dirty = true; dsDraw();
        if (k === 'nofill' || k === 'font') dsProps();
    });
    props.addEventListener('change', () => { DS.propStart = true; });
    m.querySelector('#dsIconSearch').addEventListener('input', () => { DS.iconLimit = 160; clearTimeout(DS.searchT); DS.searchT = setTimeout(dsIconsShow, 150); });
    m.querySelector('#dsIconCat').addEventListener('change', () => { DS.iconLimit = 160; m.querySelector('#dsIconSearch').value = ''; dsIconsShow(); });
    m.querySelector('#dsIconColor').addEventListener('input', e => { DS.iconColor = e.target.value; const o = dsObj(DS.sel); if (o && o.type === 'icon') { if (DS.propStart !== false) { dsPush(); DS.propStart = false; } o.color = e.target.value; o.src = dsIconSrc(o.icon, o.color); dsDraw(); } });
    m.querySelector('#dsIconColor').addEventListener('change', () => { DS.propStart = true; });
    m.querySelector('#dsDocSearch').addEventListener('input', dsDocList);
    m.querySelector('#dsUploadBtn').addEventListener('click', () => m.querySelector('#dsUploadInput').click());
    qrWireForm(m.querySelector('#dsQrForm'), src => dsAdd({ type: 'image', src, opacity: 1, ...dsCenterBox(200, 200) }));
    m.querySelector('#dsLogoUploadBtn').addEventListener('click', () => m.querySelector('#dsLogoInput').click());
    m.querySelector('#dsLogoInput').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) dsLogoUpload(f); });
    m.querySelector('#dsUploadInput').addEventListener('change', async e => { const fs = [...e.target.files]; e.target.value = ''; for (const f of fs) await dsAddImage(f, f.name); });
    m.querySelector('#dsDrawToggle').addEventListener('click', () => dsSetTool(DS.tool === 'draw' ? 'select' : 'draw'));
    m.querySelector('#dsPenColor').addEventListener('input', e => { DS.penColor = e.target.value; });
    m.querySelector('#dsPenWidth').addEventListener('input', e => { DS.penWidth = +e.target.value; });
    m.querySelector('#dsPageSize').addEventListener('change', e => { dsPush(); DS.page = e.target.value; dsFit(); });
    m.querySelector('#dsGrid').addEventListener('change', e => { DS.grid = e.target.checked; dsDraw(); });
    m.querySelector('#dsSnap').addEventListener('change', e => { DS.snap = e.target.checked; });
    m.querySelector('#dsZoomFit').addEventListener('click', dsFit);
    m.querySelector('#dsZoomIn').addEventListener('click', () => dsZoomTo(DS.zoom * 1.25));
    m.querySelector('#dsZoomOut').addEventListener('click', () => dsZoomTo(DS.zoom / 1.25));
    m.querySelector('#dsUndo').addEventListener('click', () => { dsStopEdit(); dsRestore(DS.undo, DS.redo); });
    m.querySelector('#dsRedo').addEventListener('click', () => dsRestore(DS.redo, DS.undo));
    m.querySelector('#dsTitle').addEventListener('input', e => { DS.title = e.target.value; DS.dirty = true; });
    m.querySelector('#dsClose').addEventListener('click', () => dsClose(false));
    m.querySelector('#dsSave').addEventListener('click', dsSave);
    m.querySelector('#dsPdf').addEventListener('click', async () => { dsStopEdit(); dsStatus('Preparing…'); try { dsDownload(new Blob([await dsBuildPdf()], { type: 'application/pdf' }), dsSafeName() + '.pdf'); } finally { dsStatus(''); } });
    m.querySelector('#dsPng').addEventListener('click', async () => { dsStopEdit(); dsStatus('Preparing…'); try { const c = await dsCanvasOut(3); c.toBlob(b => dsDownload(b, dsSafeName() + '.png'), 'image/png'); } finally { dsStatus(''); } });
    document.addEventListener('keydown', e => {
        if (m.style.display !== 'flex' || DS.editing || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
        const mod = e.ctrlKey || e.metaKey, o = dsObj(DS.sel);
        if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); m.querySelector(e.shiftKey ? '#dsRedo' : '#dsUndo').click(); }
        else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); m.querySelector('#dsRedo').click(); }
        else if (mod && e.key.toLowerCase() === 'd' && o) { e.preventDefault(); dsAct('dup'); }
        else if ((e.key === 'Delete' || e.key === 'Backspace') && o) { e.preventDefault(); dsAct('del'); }
        else if (e.key === 'Enter' && o && o.type === 'text') { e.preventDefault(); dsStartEdit(o); }
        else if (e.key.startsWith('Arrow') && o) {
            e.preventDefault(); const st = e.shiftKey ? 10 : 1; if (!DS.nudging) { dsPush(); DS.nudging = true; setTimeout(() => { DS.nudging = false; }, 600); }
            if (e.key === 'ArrowLeft') o.x -= st; if (e.key === 'ArrowRight') o.x += st; if (e.key === 'ArrowUp') o.y -= st; if (e.key === 'ArrowDown') o.y += st; dsDraw();
        } else if (e.key === 'Escape') { if (DS.tool === 'draw') dsSetTool('select'); else if (DS.sel) { DS.sel = null; dsDraw(); dsProps(); } else dsClose(false); }
    });
    window.addEventListener('resize', () => { if (m.style.display === 'flex') dsFit(); });
}
// A brand-new file in a Documents section (used by Create).
