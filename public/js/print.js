// ============ Printed pages ============
// printDocument() is the paper itself: both logos, the title, page numbers.
// printTable() fills it with one or more tables. Styles are in css/print.css.
// Loaded before app.js, whose helpers (t, escapeHtml, showToast) are used on call.

// Icon beside each column title, by translation key.
const PRINT_ICONS = {
    itemName: 'tag', rpItem: 'tag', category: 'th-large', qty: 'cubes', rpQty: 'cubes', description: 'align-left', minStock: 'shield-alt',
    status: 'check-circle', prCondition: 'clipboard-check', conditionOnReceipt: 'clipboard-check', returnConditionLabel: 'undo',
    location: 'map-marker-alt', rpPlace: 'map-marker-alt', area: 'layer-group', sourceDepartment: 'building',
    receiptDate: 'calendar-alt', rpDate: 'calendar-alt', rpTime: 'calendar-alt', returnDate: 'calendar', custodyPeriod: 'calendar-alt', custodyDuration: 'hourglass-half',
    purpose: 'bullseye', rpReason: 'comment', rpNote: 'sticky-note', notes: 'sticky-note', additionalNotes: 'sticky-note', originalNotes: 'sticky-note', returnNotes: 'sticky-note',
    currentEmployee: 'user', currentlyWith: 'user', employeeName: 'user', rpPerson: 'user', rpPersons: 'users', qtyRecordedBy: 'user-shield',
    rpEntered: 'plus-circle', rpConsumed: 'minus', rpReplaced: 'plus-circle', rpMissing: 'exclamation-triangle', rpNet: 'exchange-alt', rpStockNow: 'warehouse', rpTimes: 'history', rpOut: 'undo', rpFix: 'pen'
};
// Values shown as a coloured label.
const PRINT_TONES = {
    inStock: 'green', lowStock: 'orange', outOfStock: 'red', returned: 'green', active: 'blue', transferred: 'orange', inDept: 'green', outOfDeptCustody: 'orange',
    conditionGood: 'green', conditionNotGood: 'red', conditionNew: 'green', conditionUsed: 'blue', conditionRepairable: 'orange', conditionMaintenance: 'orange', conditionDamaged: 'red'
};
const PRINT_NUMBERS = ['qty', 'minStock'];

function _byLabel(map) {
    var out = Object.create(null);
    Object.keys(map).forEach(function(k) { out[t(k)] = map[k]; });
    return out;
}
// The icons of css/icons.css are masks, which come out with stray lines in a PDF,
// so the drawing itself is put on the paper.
var _printIcons = {};
function _printIcon(name) {
    if (!name) return '';
    if (!_printIcons[name]) {
        var i = document.createElement('i');
        i.className = 'fas fa-' + name;
        document.body.appendChild(i);
        var url = getComputedStyle(i).getPropertyValue('--i');
        i.remove();
        _printIcons[name] = decodeURIComponent(url.slice(url.indexOf(',') + 1, url.lastIndexOf('"'))).replace('<svg ', '<svg class="fas" fill="currentColor" aria-hidden="true" ');
    }
    return _printIcons[name];
}
function _printText(v) { return v === null || v === undefined ? '' : escapeHtml(String(v)); }

// opts: { title, subtitle, icon, orientation, body } — body is ready HTML.
function printDocument(opts) {
    var rtl = currentLang === 'ar', landscape = opts.orientation === 'landscape';
    var user = window.CURRENT_USER || {};
    var stamp = new Date().toLocaleString(rtl ? 'ar-u-ca-gregory-nu-latn' : 'en-GB', { dateStyle: 'long', timeStyle: 'short' });
    // Page boxes take a CSS string; anything that could end it is dropped.
    var foot = JSON.stringify(String(opts.title).replace(/["\\<>\n\r]/g, ' ')), dir = 'direction:' + (rtl ? 'rtl' : 'ltr') + ';font:600 8pt Cairo,Tahoma,sans-serif;color:#5a6b78;';
    var pages = '"' + t('prPage') + ' " counter(page) " ' + t('prOf') + ' " counter(pages)';
    var page = function(size) {
        return '@page{size:A4 ' + size + ';margin:11mm 11mm 15mm;@bottom-' + (rtl ? 'right' : 'left') + '{' + dir + 'content:' + foot + '}@bottom-' + (rtl ? 'left' : 'right') + '{' + dir + 'content:' + pages + '}}';
    };
    var html = '<!DOCTYPE html><html lang="' + currentLang + '" dir="' + (rtl ? 'rtl' : 'ltr') + '"><head><meta charset="utf-8"><title>' + _printText(opts.title) + '</title>' +
        '<link rel="stylesheet" href="/css/print.css?v=1"><style id="pageRule">' + page(landscape ? 'landscape' : 'portrait') + '</style></head>' +
        '<body class="' + (landscape ? 'is-landscape' : '') + '">' +
        '<div class="no-print"><button type="button" class="primary" id="doPrint">' + _printIcon('print') + ' ' + t('print') + '</button>' +
            '<select id="orSel" aria-label="' + t('prOrientation') + '"><option value="portrait">' + t('prPortrait') + '</option><option value="landscape"' + (landscape ? ' selected' : '') + '>' + t('prLandscape') + '</option></select>' +
            '<button type="button" id="doClose">' + t('prClose') + '</button></div>' +
        '<div class="p-sheet"><div class="p-logos"><img class="is-lab" src="/img/fablab.webp?v=1" alt="FAB LAB ALAHSA"><img class="is-foundation" src="/img/foundation.webp?v=1" alt="Abdulmonem Alrashed Humanitarian Foundation"></div>' +
        '<div class="p-strip"><i></i><i></i><i></i></div>' +
        '<div class="p-title"><span class="p-mark">' + _printIcon(opts.icon || 'clipboard-check') + '</span><div><h1>' + _printText(opts.title) + '</h1>' +
            (opts.subtitle ? '<div class="sub">' + _printText(opts.subtitle) + '</div>' : '') + '</div>' +
            '<div class="p-meta">' + _printIcon('calendar-alt') + t('generatedOn') + ': ' + _printText(stamp) + (user.username ? '<br>' + _printIcon('user') + t('prBy') + ': ' + _printText(user.username) : '') + '</div></div>' +
        opts.body + '</div></body></html>';

    var w = window.open('', '_blank');
    if (!w) { showToast(t('popupBlocked'), 'error'); return; }
    // Attached before the page is written, so a page that is ready at once still prints.
    var started = false, d = w.document;
    var ready = function() {
        if (started) return;
        started = true;
        d.getElementById('doPrint').onclick = function() { w.print(); };
        d.getElementById('doClose').onclick = function() { w.close(); };
        d.getElementById('orSel').onchange = function() {
            d.getElementById('pageRule').textContent = page(this.value);
            d.body.classList.toggle('is-landscape', this.value === 'landscape');
        };
        // The logos and the font must be there first.
        Promise.all([d.fonts.ready].concat(Array.from(d.images).map(function(i) { return i.decode().catch(function() {}); }))).then(function() { w.print(); });
    };
    d.open();
    w.addEventListener('load', ready);
    d.write(html);
    d.close();
    if (d.readyState === 'complete') ready();
}

// columns: { label, value(row), num?, main?, tags?(row) }. A value may be a list of
// { text, tone }. sections: several titled tables; summary: figures above them.
function printTable(opts) {
    var sections = (opts.sections || [{ columns: opts.columns, rows: opts.rows || [] }]).filter(function(s) { return s.rows.length; });
    if (!sections.length) { showToast(t('noData'), 'warning'); return; }
    var icons = _byLabel(PRINT_ICONS), tones = _byLabel(PRINT_TONES), numbers = PRINT_NUMBERS.map(t);
    var pill = function(text, tone) { return '<span class="pill' + (tone ? ' t-' + tone : '') + '">' + _printText(text) + '</span>'; };

    var body = (opts.summary ? '<div class="print-summary">' + opts.summary.map(function(k) {
        return '<div class="t-' + (k.tone || 'blue') + '"><span>' + _printIcon(k.icon) + _printText(k.label) + '</span><b>' + _printText(k.value) + '</b><small>' + _printText(k.sub) + '</small></div>';
    }).join('') + '</div>' : '') + sections.map(function(s) {
        // A column with nothing in it only takes room.
        var cols = s.columns.filter(function(c) { return s.rows.some(function(r) { var v = c.value(r); return v !== '' && v !== null && v !== undefined; }); }).map(function(c) {
            return { col: c, num: c.num || numbers.indexOf(c.label) !== -1, main: c.main || (!opts.sections && c.label === t('itemName')) };
        });
        var cls = function(c) { return (c.num ? 'num' : '') + (c.main ? ' main' : ''); };
        return (s.title ? '<h2>' + _printIcon(s.icon || 'list') + _printText(s.title) + '<em>' + s.rows.length + '</em></h2>' : '') +
            '<table><thead><tr><th class="num">#</th>' + cols.map(function(c) { return '<th class="' + cls(c) + '">' + _printIcon(icons[c.col.label]) + _printText(c.col.label) + '</th>'; }).join('') + '</tr></thead><tbody>' +
            s.rows.map(function(r, i) {
                return '<tr><td class="num idx">' + (i + 1) + '</td>' + cols.map(function(c) {
                    var v = c.col.value(r), tags = c.col.tags ? c.col.tags(r) : [];
                    var cell = Array.isArray(v) ? v.map(function(x) { return pill(x.text, x.tone); }).join('') : tones[v] ? pill(v, tones[v]) : _printText(v);
                    return '<td class="' + cls(c) + '">' + cell + (tags.length ? '<span class="p-tags">' + _printText(tags.join(' · ')) + '</span>' : '') + '</td>';
                }).join('') + '</tr>';
            }).join('') + '</tbody></table>';
    }).join('') + '<div class="print-count">' + _printText(opts.sections ? opts.note : t('prCount') + ': ' + opts.rows.length) + '</div>';

    printDocument({ title: opts.title || t('report'), subtitle: opts.subtitle, icon: opts.icon, orientation: opts.orientation, body: body });
}
