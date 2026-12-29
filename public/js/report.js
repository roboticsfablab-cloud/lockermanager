// ============ Consumption (Manager only) ============
// Two views of the same period and filters:
//   log - everything that entered or left stock, with the reason and the person
//   use - what is really gone: taken out and neither brought back nor replaced,
//         and what is still out and will be brought back, with a button for it
// The server sends everything that entered or left stock in the period; filters
// and grouping happen here, so they respond at once. Loaded before app.js, whose
// helpers (t, escapeHtml, printTable...) are only used when the page is opened.

const REPORT_TZ = 'Asia/Riyadh';
const REPORT_FIRST_YEAR = 2026; // the stock log began in 2026
const REPORT_ROWS_STEP = 100;

var _report = {
    view: 'log', period: 'month', date: '', from: '', to: '',
    place: '', kind: '', search: '', group: 'item', show: 'out',
    rowLimit: REPORT_ROWS_STEP, allGroups: false, data: null, request: 0
};

// ---- Dates: plain YYYY-MM-DD strings, always on the Saudi calendar day ----
function _reportToday() { return new Intl.DateTimeFormat('en-CA', { timeZone: REPORT_TZ }).format(new Date()); }
function _dayAdd(day, n) { var d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function _monthEnd(day) { return new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7), 0)).toISOString().slice(0, 10); }
function _monthAdd(day, n) { return new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 10); }
function _reportLocale() { return currentLang === 'ar' ? 'ar-u-ca-gregory-nu-latn' : 'en-GB'; }
function _reportDate(day, opts) { return new Date(day + 'T00:00:00Z').toLocaleDateString(_reportLocale(), Object.assign({ timeZone: 'UTC' }, opts)); }
// created_at is UTC text; returns the Saudi "YYYY-MM-DDTHH" it falls in.
function _reportLocal(stamp) { return new Date(Date.parse(String(stamp).replace(' ', 'T') + 'Z') + 3 * 36e5).toISOString(); }
function _reportWhen(stamp) {
    return new Date(String(stamp).replace(' ', 'T') + 'Z').toLocaleString(_reportLocale(), { timeZone: REPORT_TZ, dateStyle: 'medium', timeStyle: 'short' });
}

function _reportRange() {
    var d = _report.date;
    if (_report.period === 'day') return { from: d, to: d };
    if (_report.period === 'month') return { from: d.slice(0, 7) + '-01', to: _monthEnd(d) };
    if (_report.period === 'year') return { from: d.slice(0, 4) + '-01-01', to: d.slice(0, 4) + '-12-31' };
    return { from: _report.from, to: _report.to };
}

function _reportPeriodLabel() {
    var r = _reportRange(), long = { day: 'numeric', month: 'long', year: 'numeric' };
    if (_report.period === 'day') return _reportDate(r.from, Object.assign({ weekday: 'long' }, long));
    if (_report.period === 'month') return _reportDate(r.from, { month: 'long', year: 'numeric' });
    if (_report.period === 'year') return r.from.slice(0, 4);
    return t('rpFrom') + ' ' + _reportDate(r.from, long) + ' ' + t('rpTo') + ' ' + _reportDate(r.to, long);
}

// ---- Page ----
function renderReport() {
    if (window.CURRENT_USER && window.CURRENT_USER.role !== 'manager') return navigateTo('home');
    if (!_report.date) {
        _report.date = _report.to = _reportToday();
        _report.from = _dayAdd(_report.date, -6);
    }
    _drawReportPeriod();
    return loadReport();
}

function setReportPeriod(period) {
    if (period === 'custom' && _report.period !== 'custom') {
        // Start from what is on screen.
        var r = _reportRange(), today = _reportToday();
        _report.from = r.from;
        _report.to = r.to > today ? today : r.to;
    }
    _report.period = period;
    _reportPeriodChanged();
}

function setReportView(view) {
    _report.view = view;
    _drawReportPeriod();
    if (_report.data) drawReport();
}

function stepReportPeriod(n) {
    _report.date = _report.period === 'day' ? _dayAdd(_report.date, n) : _monthAdd(_report.date, _report.period === 'year' ? n * 12 : n);
    _reportPeriodChanged();
}

function setReportDate(value) {
    if (!value) return _drawReportPeriod(); // the field was cleared: put the date back
    var today = _reportToday();
    _report.date = value > today ? today : value;
    _reportPeriodChanged();
}

function setReportCustom(which, value) {
    if (!value) return _drawReportPeriod();
    _report[which] = value;
    if (_report.from > _report.to) _report[which === 'from' ? 'to' : 'from'] = value;
    _reportPeriodChanged();
}

function _reportPeriodChanged() {
    _report.rowLimit = REPORT_ROWS_STEP;
    _report.allGroups = false;
    _drawReportPeriod();
    loadReport();
}

function _drawReportPeriod() {
    document.querySelectorAll('#reportViews button').forEach(function(b) { b.setAttribute('aria-pressed', String(b.dataset.view === _report.view)); });
    document.querySelectorAll('#reportPeriods button').forEach(function(b) { b.setAttribute('aria-pressed', String(b.dataset.period === _report.period)); });
    var p = _report.period, today = _reportToday(), html = '';
    var date = function(id, value, change) {
        return '<input type="date" id="' + id + '" value="' + value + '" min="' + REPORT_FIRST_YEAR + '-01-01" max="' + today + '" onchange="' + change + '"';
    };
    if (p === 'custom') {
        html = '<label for="reportFrom">' + t('rpFrom') + '</label>' + date('reportFrom', _report.from, "setReportCustom('from', this.value)") + '>' +
            '<label for="reportTo">' + t('rpTo') + '</label>' + date('reportTo', _report.to, "setReportCustom('to', this.value)") + '>';
    } else {
        var year = +_report.date.slice(0, 4), month = _report.date.slice(5, 7), years = '', months = '';
        for (var y = Math.max(REPORT_FIRST_YEAR, +today.slice(0, 4)); y >= REPORT_FIRST_YEAR; y--) years += '<option' + (y === year ? ' selected' : '') + '>' + y + '</option>';
        for (var m = 1; m <= 12; m++) {
            var mm = String(m).padStart(2, '0'), future = year + '-' + mm > today.slice(0, 7);
            months += '<option value="' + mm + '"' + (mm === month ? ' selected' : '') + (future ? ' disabled' : '') + '>' + _reportDate('2026-' + mm + '-01', { month: 'long' }) + '</option>';
        }
        var yearSelect = '<select aria-label="' + t('rpYear') + '" onchange="setReportDate(this.value + \'-' + (p === 'year' ? '01' : month) + '-01\')">' + years + '</select>';
        var range = _reportRange();
        var step = function(n, label, off) {
            return '<button type="button" class="report-step" onclick="stepReportPeriod(' + n + ')" title="' + t(label) + '" aria-label="' + t(label) + '"' + (off ? ' disabled' : '') + '>' +
                '<i class="fas fa-chevron-right' + (n < 0 ? ' is-back' : '') + '"></i></button>';
        };
        html = step(-1, 'rpPrev', range.from <= REPORT_FIRST_YEAR + '-01-01') +
            (p === 'day' ? date('reportDay', _report.date, 'setReportDate(this.value)') + ' aria-label="' + t('rpDay') + '">'
                : p === 'month' ? '<select aria-label="' + t('rpMonth') + '" onchange="setReportDate(\'' + year + '-\' + this.value + \'-01\')">' + months + '</select>' + yearSelect
                : yearSelect) +
            step(1, 'rpNext', range.to >= today);
    }
    document.getElementById('reportWhen').innerHTML = html;
}

async function loadReport() {
    var range = _reportRange(), mine = ++_report.request;
    var body = document.getElementById('reportBody');
    body.setAttribute('aria-busy', 'true'); // keeps the old figures, dimmed, until the new ones arrive
    try {
        var data = await API.getConsumption(range.from, range.to);
        if (mine !== _report.request) return;
        _report.data = data;
        _fillReportPlaces();
        drawReport();
    } catch (e) {
        if (mine !== _report.request) return;
        _report.data = null;
        body.innerHTML = '<div class="report-empty"><p>' + t('rpFailed') + '</p><button type="button" class="btn-add" onclick="loadReport()"><i class="fas fa-sync-alt"></i> ' + t('rpRetry') + '</button></div>';
    } finally {
        if (mine === _report.request) body.removeAttribute('aria-busy');
    }
}

// ---- Reading the rows ----
const REPORT_PLACES = [['locker', 'lockers'], ['warehouse', 'warehouse'], ['department', 'departments'], ['employee', 'employees']];

function _placeKey(r) { return r.place_type ? r.place_type + ':' + r.place_id : ''; }
function _placeLabel(r, full) {
    if (!r.place_type) return '—';
    if (r.place_type === 'locker') return t('locker') + ' ' + r.place_id + (r.place_name ? ' — ' + r.place_name : '');
    return (full ? r.place_name : String(r.place_name).split(' / ')[0]) || '—';
}
// Department stock in someone's name is custody; so is a temporary-custody record.
function _reportKind(r) {
    if (r.entity_type === 'equipment') return 'equipment';
    return r.entity_type === 'custody' || r.holder_name || Number(r.held) ? 'custody' : 'item';
}
function _reportItemKey(r) { return (r.entity_type === 'equipment' ? 'e:' : 'i:') + String(r.name).trim().replace(/\s+/g, ' ').toLowerCase(); }
function _inPlace(r) {
    return !_report.place || _report.place === r.place_type || _report.place === _placeKey(r);
}
function _num(n) { return Number(n).toLocaleString('en-US'); }
function _signed(n) { return '\u2066' + (n > 0 ? '+' : n < 0 ? '−' : '') + _num(Math.abs(n)) + '\u2069'; }

function _fillReportPlaces() {
    var labels = {};
    _report.data.loans.concat(_report.data.log, _report.data.stock).forEach(function(r) { if (r.place_type) labels[_placeKey(r)] = _placeLabel(r); }); // present names win
    _report.placeLabels = labels;
    var sel = document.getElementById('reportPlace');
    var html = '<option value="">' + t('rpAllPlaces') + '</option>';
    REPORT_PLACES.forEach(function(p) {
        var keys = Object.keys(labels).filter(function(k) { return k.indexOf(p[0] + ':') === 0; });
        if (!keys.length) return;
        keys.sort(function(a, b) { return p[0] === 'locker' ? a.split(':')[1] - b.split(':')[1] : labels[a].localeCompare(labels[b], currentLang); });
        html += '<optgroup label="' + t(p[1]) + '"><option value="' + p[0] + '">' + t(p[1]) + ' — ' + t('rpAll') + '</option>' +
            keys.map(function(k) { return '<option value="' + k + '">' + escapeHtml(labels[k]) + '</option>'; }).join('') + '</optgroup>';
    });
    // A chosen place with nothing in this period stays chosen.
    if (_report.place && html.indexOf('value="' + _report.place + '"') === -1) html += '<option value="' + _report.place + '">' + escapeHtml(_report.placeLabel || '—') + '</option>';
    sel.innerHTML = html;
    sel.value = _report.place;
}

function setReportFilter(key, value) {
    _report[key] = value;
    if (key === 'place') _report.placeLabel = document.getElementById('reportPlace').selectedOptions[0].textContent;
    if (key !== 'group') _report.rowLimit = REPORT_ROWS_STEP;
    _report.allGroups = false;
    if (!_report.data) return;
    drawReport();
    // The toggles are redrawn with the rest; keep the keyboard where it was.
    if (key === 'group' || key === 'show') document.querySelector('#reportBody .report-seg button[onclick*="\'' + value + '\'"]').focus();
}

function _reportMatches(r, q) {
    return !q || [r.name, r.reason, r.used_by, r.username, r.holder_name].some(function(v) { return String(v || '').toLowerCase().indexOf(q) !== -1; });
}
function _inFilter(r) { return _inPlace(r) && (!_report.kind || _reportKind(r) === _report.kind); }

function _reportView() {
    var q = _report.search.trim().toLowerCase();
    var rows = _report.data.log.filter(function(r) { return _inFilter(r) && _reportMatches(r, q); });
    var v = { outs: [], ins: [], fixes: [], consumed: 0, entered: 0, deleted: 0, custodyOnly: 0, out: 0, back: 0 };
    rows.forEach(function(r) {
        r.amount = Math.abs(Number(r.delta));
        r.back = Number(r.returned) || 0;
        r.out = Number(r.returnable) ? r.amount - r.back : 0; // still to be brought back
        r.used = r.amount - r.back - r.out;
        // Not in the totals: a temporary-custody record (stock is untouched), a
        // number that was only corrected, and what came back after being used.
        r.counts = r.entity_type !== 'custody' && r.action !== 'correct' && r.action !== 'return';
        if (r.action === 'correct') { v.fixes.push(r); return; }
        if (Number(r.delta) > 0) {
            v.ins.push(r);
            if (r.counts) v.entered += r.amount;
            return;
        }
        v.outs.push(r);
        if (r.counts) { v.consumed += r.used; v.out += r.out; v.back += r.back; } else v.custodyOnly++;
        if (r.action === 'delete') v.deleted++;
    });
    v.counted = v.outs.concat(v.ins).filter(function(r) { return r.counts && (r.used || Number(r.delta) > 0); });
    return v;
}

// What is really gone, by item and place. Read from the oldest row on: stock that
// is entered again makes up for what was missing there before it, never after.
function _reportUse() {
    var q = _report.search.trim().toLowerCase(), map = {};
    _report.data.log.slice().reverse().forEach(function(r) {
        var delta = Number(r.delta);
        if (!_inFilter(r) || r.entity_type === 'custody' || r.action === 'return' || (r.action === 'correct' && delta < 0)) return;
        var key = _reportItemKey(r) + '|' + _placeKey(r);
        var g = map[key] || (map[key] = { key: key, name: r.name, equipment: r.entity_type === 'equipment', place: _report.placeLabels[_placeKey(r)] || '—', consumed: 0, replaced: 0, missing: 0, stock: 0, people: {}, found: false });
        if (delta > 0) {
            var cover = Math.min(g.missing, delta);
            g.missing -= cover;
            g.replaced += cover;
            return;
        }
        var used = -delta - (Number(r.returnable) ? -delta : Number(r.returned) || 0);
        if (!used) return;
        g.consumed += used;
        g.missing += used;
        if (r.used_by) g.people[r.used_by] = true;
        g.found = g.found || _reportMatches(r, q);
    });
    _report.data.stock.forEach(function(s) {
        var g = map[_reportItemKey(s) + '|' + _placeKey(s)];
        if (g) g.stock += Number(s.qty) || 0;
    });
    var u = { rows: [], loans: [], missing: 0, replaced: 0, out: 0 };
    Object.keys(map).forEach(function(k) {
        var g = map[k];
        if (!g.found) return;
        u.replaced += g.replaced;
        if (!g.missing) return;
        u.missing += g.missing;
        u.rows.push(g);
    });
    u.rows.sort(function(a, b) { return b.missing - a.missing || String(a.name).localeCompare(String(b.name), currentLang); });
    _report.data.loans.forEach(function(r) {
        if (!_inFilter(r) || !_reportMatches(r, q)) return;
        r.amount = Math.abs(Number(r.delta));
        r.back = Number(r.returned) || 0;
        r.out = r.amount - r.back;
        u.out += r.out;
        u.loans.push(r);
    });
    return u;
}

// One line per item, place, person or time slot: { label, entered, consumed, stock, count }
function _reportGroups(v) {
    var by = _report.group, map = {};
    var line = function(key, label) { return map[key] || (map[key] = { label: label, entered: 0, consumed: 0, stock: 0, count: 0 }); };
    if (by === 'time') return _reportBuckets(v).filter(function(b) { return b.entered || b.consumed; });
    v.counted.forEach(function(r) {
        var out = Number(r.delta) <= 0;
        if (by === 'person' && !out) return;
        var g = by === 'item' ? line(_reportItemKey(r), r.name + (r.entity_type === 'equipment' ? ' (' + t('rpKind_equipment') + ')' : ''))
            : by === 'place' ? line(_placeKey(r), _report.placeLabels[_placeKey(r)] || '—')
            : line(String(r.used_by || '').trim().toLowerCase(), r.used_by || '—');
        g[out ? 'consumed' : 'entered'] += out ? r.used : r.amount;
        g.count++;
    });
    if (by !== 'person') _report.data.stock.forEach(function(s) {
        if (!_inPlace(s) || (_report.kind && _reportKind(s) !== _report.kind)) return;
        var g = map[by === 'item' ? _reportItemKey(s) : _placeKey(s)];
        if (g) g.stock += Number(s.qty) || 0;
    });
    return Object.keys(map).map(function(k) { return map[k]; }).sort(function(a, b) {
        return b.consumed - a.consumed || b.entered - a.entered || String(a.label).localeCompare(String(b.label), currentLang);
    });
}

// Hours of a day, days of a month, months of a year; future slots are left out.
function _reportBuckets(v) {
    var r = _reportRange(), today = _reportToday(), list = [], len;
    var days = (Date.parse(r.to) - Date.parse(r.from)) / 864e5 + 1;
    if (days === 1) {
        len = 13;
        for (var h = 0; h < 24; h++) { var hh = String(h).padStart(2, '0'); list.push({ key: r.from + 'T' + hh, tick: hh, label: hh + ':00' }); }
    } else if (days <= 62) {
        len = 10;
        for (var d = r.from; d <= r.to; d = _dayAdd(d, 1)) list.push({ key: d, tick: String(+d.slice(8)), label: _reportDate(d, { day: 'numeric', month: 'short' }) });
    } else {
        len = 7;
        for (var m = r.from.slice(0, 7) + '-01'; m <= r.to; m = _monthAdd(m, 1)) list.push({ key: m.slice(0, 7), tick: String(+m.slice(5, 7)), label: _reportDate(m, { month: 'long', year: 'numeric' }) });
    }
    var index = {};
    list.forEach(function(b) { b.entered = b.consumed = b.count = 0; b.future = b.key.slice(0, 10) > today.slice(0, Math.min(len, 10)); index[b.key] = b; });
    v.counted.forEach(function(x) {
        var b = index[_reportLocal(x.created_at).slice(0, len)];
        if (b) { b[Number(x.delta) > 0 ? 'entered' : 'consumed'] += Number(x.delta) > 0 ? x.amount : x.used; b.count++; }
    });
    return list;
}

// ---- Drawing ----
function _reportColumns() {
    var by = _report.group;
    var cols = [{ label: t({ item: 'rpItem', place: 'rpPlace', person: 'rpPerson', time: 'rpTime' }[by]), value: function(g) { return g.label; }, main: true }];
    if (by !== 'person') cols.push({ label: t('rpEntered'), value: function(g) { return _num(g.entered); }, num: true });
    cols.push({ label: t('rpConsumed'), value: function(g) { return _num(g.consumed); }, num: true });
    if (by !== 'person') cols.push({ label: t('rpNet'), value: function(g) { return _signed(g.entered - g.consumed); }, num: true });
    if (by === 'item' || by === 'place') cols.push({ label: t('rpStockNow'), value: function(g) { return _num(g.stock); }, num: true });
    if (by === 'person') cols.push({ label: t('rpTimes'), value: function(g) { return _num(g.count); }, num: true });
    return cols;
}

function _reportDetailColumns() {
    var out = _report.show === 'out', fix = _report.show === 'fix';
    return [
        { label: t('rpDate'), value: function(r) { return _reportWhen(r.created_at); } },
        { label: t('rpItem'), value: function(r) { return r.name || '—'; }, main: true, tags: function(r) {
            return [t('rpKind_' + _reportKind(r))].concat(r.action === 'delete' ? t('rpDeleted') : r.action === 'create' ? t('rpNew') : r.action === 'return' ? t('rpReturnTag') : r.action === 'correct' ? t('rpFixTag') : [],
                r.entity_type === 'custody' ? t('rpNoStockChange') : [], r.out ? t('rpOutTag').replace('{n}', _num(r.out)) : [], r.back ? t('rpBackTag').replace('{n}', _num(r.back)) : []);
        } },
        { label: t('rpPlace'), value: function(r) { return _placeLabel(r, true) + (r.holder_name ? ' (' + r.holder_name + ')' : ''); } },
        { label: t('rpQty'), value: function(r) { return fix ? _signed(Number(r.delta)) : _num(r.amount); }, num: true }
    ].concat(fix ? [] : [{ label: t(out ? 'rpReason' : 'rpNote'), value: function(r) { return r.reason || '—'; } }], out ? [{ label: t('rpPerson'), value: function(r) { return r.used_by || '—'; } }] : [],
        [{ label: t('qtyRecordedBy'), value: function(r) { return r.username || '—'; } }]);
}

function _reportUseColumns() {
    return [
        { label: t('rpItem'), value: function(g) { return g.name + (g.equipment ? ' (' + t('rpKind_equipment') + ')' : ''); }, main: true },
        { label: t('rpPlace'), value: function(g) { return g.place; } },
        { label: t('rpConsumed'), value: function(g) { return _num(g.consumed); }, num: true },
        { label: t('rpReplaced'), value: function(g) { return _num(g.replaced); }, num: true },
        { label: t('rpMissing'), value: function(g) { return _num(g.missing); }, num: true, strong: true },
        { label: t('rpStockNow'), value: function(g) { return _num(g.stock); }, num: true },
        { label: t('rpPersons'), value: function(g) { return Object.keys(g.people).join(currentLang === 'ar' ? '، ' : ', ') || '—'; } }
    ];
}

function _reportLoanColumns() {
    return [
        { label: t('rpDate'), value: function(r) { return _reportWhen(r.created_at); } },
        { label: t('rpItem'), value: function(r) { return r.name || '—'; }, main: true, tags: function(r) { return [t('rpKind_' + _reportKind(r))].concat(r.back ? t('rpBackTag').replace('{n}', _num(r.back)) : []); } },
        { label: t('rpPlace'), value: function(r) { return _placeLabel(r, true) + (r.holder_name ? ' (' + r.holder_name + ')' : ''); } },
        { label: t('rpOut'), value: function(r) { return _num(r.out); }, num: true, strong: true },
        { label: t('rpReason'), value: function(r) { return r.reason || '—'; } },
        { label: t('rpPerson'), value: function(r) { return r.used_by || '—'; } }
    ];
}

function _loanButtons(r) {
    return '<span class="loan-actions"><button type="button" class="loan-return" onclick="returnReportLoan(' + r.id + ')"><i class="fas fa-undo"></i> ' + t('rpReturn') + '</button>' +
        '<button type="button" class="loan-keep" onclick="keepReportLoan(' + r.id + ')">' + t('rpKeep') + '</button></span>';
}

// One piece goes straight back; with more, the dialog asks how many.
async function returnReportLoan(id) {
    var r = _report.data.loans.find(function(x) { return x.id === id; });
    if (!r) return;
    var send = async function(data) {
        var res = await API.returnLoan(id, data);
        showToast(t('rpReturned').replace('{n}', _num(res.returned)).replace('{name}', r.name));
        return res;
    };
    if (r.out > 1) { if (!await askReturn({ name: r.name, out: r.out, submit: send })) return; }
    else {
        document.querySelectorAll('.loan-actions button').forEach(function(b) { b.disabled = true; });
        try { await send({ qty: 1 }); } catch (e) { showToast(t(e.message.indexOf('no longer exists') !== -1 ? 'rpPlaceGone' : 'rpReturnFailed'), 'error'); }
    }
    await loadReport();
}

async function keepReportLoan(id) {
    var r = _report.data.loans.find(function(x) { return x.id === id; });
    if (!r || !confirm(t('rpKeepAsk').replace('{n}', _num(r.out)).replace('{name}', r.name))) return;
    try { await API.keepLoan(id); showToast(t('rpKept')); } catch (e) { showToast(t('rpReturnFailed'), 'error'); }
    await loadReport();
}

function _reportTable(columns, rows) {
    return '<div class="report-table-wrap"><table class="report-table"><thead><tr>' +
        columns.map(function(c) { return '<th scope="col" class="' + (c.num ? 'num' : '') + '">' + c.label + '</th>'; }).join('') + '</tr></thead><tbody>' +
        rows.map(function(r) {
            return '<tr>' + columns.map(function(c) {
                return '<td data-label="' + c.label + '" class="' + (c.num ? 'num' : '') + (c.main ? ' main' : '') + (c.strong ? ' strong' : '') + '">' + (c.html ? c.html(r) : '<span>' + escapeHtml(String(c.value(r))) + '</span>') +
                    (c.tags ? '<span class="report-tags">' + c.tags(r).map(function(x) { return '<em>' + x + '</em>'; }).join('') + '</span>' : '') + '</td>';
            }).join('') + '</tr>';
        }).join('') + '</tbody></table></div>';
}

function _reportToggle(key, options) {
    return '<div class="report-seg" role="group">' + options.map(function(o) {
        return '<button type="button" aria-pressed="' + (_report[key] === o[0]) + '" onclick="setReportFilter(\'' + key + '\',\'' + o[0] + '\')">' + t(o[1]) + '</button>';
    }).join('') + '</div>';
}

function _reportTiles(v) {
    return [
        { label: t('rpConsumed'), value: _num(v.consumed), sub: t('rpOperations') + ': ' + _num(v.outs.length) + ' · ' + t('rpDeletions') + ': ' + _num(v.deleted), key: 'out', icon: 'minus', tone: 'red' },
        { label: t('rpEntered'), value: _num(v.entered), sub: t('rpUnits'), key: 'in', icon: 'plus-circle', tone: 'green' },
        { label: t('rpNet'), value: _signed(v.entered - v.consumed), sub: t('rpNetHint'), icon: 'exchange-alt', tone: 'blue' },
        { label: t('rpToReturn'), value: _num(v.out), sub: t('rpBackCount') + ': ' + _num(v.back), icon: 'undo', tone: 'orange' }
    ];
}

function _useTiles(u) {
    return [
        { label: t('rpMissing'), value: _num(u.missing), sub: t('rpUnits'), key: 'out', icon: 'exclamation-triangle', tone: 'red' },
        { label: t('rpMissingItems'), value: _num(u.rows.length), sub: t('rpMissingItemsHint'), icon: 'tag', tone: 'blue' },
        { label: t('rpToReturn'), value: _num(u.out), sub: t('rpLoanCount') + ': ' + _num(u.loans.length), icon: 'undo', tone: 'orange' },
        { label: t('rpReplaced'), value: _num(u.replaced), sub: t('rpReplacedHint'), key: 'in', icon: 'plus-circle', tone: 'green' }
    ];
}

function _tilesHtml(tiles) {
    return '<div class="report-tiles">' + tiles.map(function(k) {
        return '<div class="report-tile"><span class="report-tile-label">' + (k.key ? '<i class="report-key is-' + k.key + '"></i>' : '') + k.label + '</span><b>' + k.value + '</b><small>' + k.sub + '</small></div>';
    }).join('') + '</div>';
}

function _moreButton(count, onclick) { return '<button type="button" class="report-more" onclick="' + onclick + '">' + t('rpShowMore') + ' (' + _num(count) + ')</button>'; }
function _notesHtml(notes) { return '<div class="report-notes">' + notes.map(function(n) { return '<p>' + escapeHtml(n) + '</p>'; }).join('') + '</div>'; }

function drawReport() {
    document.getElementById('reportTitle').textContent = _reportPeriodLabel();
    if (_report.view === 'use') _drawUse(); else _drawLog();
}

function _drawUse() {
    var u = _reportUse(), shown = u.rows.slice(0, _report.rowLimit);
    var notes = (_report.data.truncated ? [t('rpTruncated')] : []).concat(t('rpUseNote'), t('rpLoanNote') + ' ' + t('rpLoanAll'));
    document.getElementById('reportBody').innerHTML = _tilesHtml(_useTiles(u)) +
        '<section class="report-card" id="reportLoans"><header><h3><i class="fas fa-undo"></i> ' + t('rpToReturn') + '</h3></header>' +
            (u.loans.length ? _reportTable(_reportLoanColumns().concat({ label: t('rpReturn'), html: _loanButtons }), u.loans) : '<div class="report-empty"><p>' + t('rpNoLoans') + '</p></div>') + '</section>' +
        '<section class="report-card" id="reportMissing"><header><h3><i class="fas fa-clipboard-check"></i> ' + t('rpMissingTitle') + '</h3></header>' +
            (u.rows.length ? _reportTable(_reportUseColumns(), shown) + (u.rows.length > shown.length ? _moreButton(u.rows.length - shown.length, '_report.rowLimit+=REPORT_ROWS_STEP;drawReport()') : '')
                : '<div class="report-empty"><p>' + t('rpNothingMissing') + '</p></div>') + '</section>' + _notesHtml(notes);
}

function _drawLog() {
    var v = _reportView(), d = _report.data, body = document.getElementById('reportBody');
    var notes = [];
    if (d.truncated) notes.push(t('rpTruncated'));
    // Before this moment only quantity changes were recorded, not new items.
    if (d.recorded_since && _reportRange().from <= _reportLocal(d.recorded_since).slice(0, 10)) notes.push(t('rpSince').replace('{date}', _reportWhen(d.recorded_since)));
    notes.push(t('rpMovesNote'));
    if (v.custodyOnly) notes.push(t('rpCustodyNote'));
    if (v.out || v.back) notes.push(t('rpLoanNote'));
    if (v.fixes.length) notes.push(t('rpFixNote'));

    var groups = _reportGroups(v), shownGroups = _report.allGroups ? groups : groups.slice(0, 15);
    var list = _reportList(v), shown = list.slice(0, _report.rowLimit), more = _moreButton;

    body.innerHTML =
        _tilesHtml(_reportTiles(v)) +
        '<section class="report-card"><header><h3>' + t('rpCompare') + '</h3>' +
            _reportToggle('group', [['item', 'rpByItem'], ['place', 'rpByPlace'], ['person', 'rpByPerson'], ['time', 'rpByTime']]) + '</header>' +
            (groups.length ? _reportChart(v) + _reportTable(_reportColumns(), shownGroups) + (groups.length > shownGroups.length ? more(groups.length - shownGroups.length, "_report.allGroups=true;drawReport()") : '')
                : '<div class="report-empty"><p>' + t('rpNothing') + '</p></div>') + '</section>' +
        '<section class="report-card"><header><h3>' + t('rpDetails') + '</h3>' +
            _reportToggle('show', [['out', 'rpShowOut'], ['in', 'rpShowIn'], ['fix', 'rpFix']]) + '</header>' +
            (list.length ? _reportTable(_reportDetailColumns(), shown) + (list.length > shown.length ? more(list.length - shown.length, '_report.rowLimit+=REPORT_ROWS_STEP;drawReport()') : '')
                : '<div class="report-empty"><p>' + t({ out: 'rpNothingOut', in: 'rpNothingIn', fix: 'rpNothingFixed' }[_report.show]) + '</p></div>') + '</section>' +
        _notesHtml(notes);
}

function _reportList(v) { return { out: v.outs, in: v.ins, fix: v.fixes }[_report.show]; }

// Entered next to consumed, one pair of bars per hour, day or month.
function _reportChart(v) {
    var buckets = _reportBuckets(v);
    var max = Math.max.apply(null, buckets.map(function(b) { return Math.max(b.entered, b.consumed); }));
    if (!max) return '';
    var step = 1, sizes = [1, 2, 5];
    for (var i = 0; max / step > 4; i++) step = sizes[(i + 1) % 3] * Math.pow(10, Math.floor((i + 1) / 3));
    var top = Math.ceil(max / step) * step, lines = '';
    for (var y = 0; y <= top; y += step) lines += '<span style="bottom:' + (y / top * 100) + '%"><b>' + _num(y) + '</b></span>';
    var every = Math.ceil(buckets.length / 16);
    return '<div class="report-legend"><span><i class="report-key is-in"></i>' + t('rpEntered') + '</span><span><i class="report-key is-out"></i>' + t('rpConsumed') + '</span></div>' +
        '<div class="report-chart" role="group" aria-label="' + t('rpCompare') + '"><div class="report-grid" aria-hidden="true">' + lines + '</div><div class="report-cols">' +
        buckets.map(function(b, i) {
            var bar = function(n, cls) { return '<i class="' + cls + '" style="height:' + (n / top * 100) + '%"></i>'; };
            var tip = b.label + ' — ' + t('rpEntered') + ': ' + _num(b.entered) + '، ' + t('rpConsumed') + ': ' + _num(b.consumed);
            return '<div class="report-col' + (b.future ? ' is-future' : '') + '"' + (b.future ? '' : ' tabindex="0"') + ' role="img" aria-label="' + escapeHtml(tip) + '">' +
                '<div class="report-bars">' + bar(b.entered, 'is-in') + bar(b.consumed, 'is-out') + '</div>' +
                '<span class="report-tick">' + (i % every ? '' : b.tick) + '</span>' +
                (b.future ? '' : '<div class="report-tip' + (i < buckets.length / 4 ? ' at-start' : i >= buckets.length * 3 / 4 ? ' at-end' : '') + '"><strong>' + escapeHtml(b.label) + '</strong>' +
                    '<span><i class="report-key is-in"></i><b>' + _num(b.entered) + '</b> ' + t('rpEntered') + '</span><span><i class="report-key is-out"></i><b>' + _num(b.consumed) + '</b> ' + t('rpConsumed') + '</span></div>') + '</div>';
        }).join('') + '</div></div>';
}

// Either view can be printed from either one, for the period and filters on screen.
function printReport(view) {
    if (!_report.data) return;
    var filters = [_reportPeriodLabel()];
    if (_report.place) filters.push(_report.placeLabel);
    if (_report.kind) filters.push(t('rpKind_' + _report.kind));
    if (_report.search.trim()) filters.push('"' + _report.search.trim() + '"');
    var paper = { subtitle: filters.join(' · '), orientation: 'landscape' };
    if (view === 'use') {
        var u = _reportUse();
        return printTable(Object.assign(paper, {
            title: t('rpUse'), icon: 'clipboard-check', summary: _useTiles(u),
            sections: [
                { title: t('rpMissingTitle'), icon: 'exclamation-triangle', columns: _reportUseColumns(), rows: u.rows },
                { title: t('rpToReturn'), icon: 'undo', columns: _reportLoanColumns(), rows: u.loans }
            ],
            note: t('rpUseNote') + ' ' + t('rpLoanNote') + ' ' + t('rpLoanAll')
        }));
    }
    var v = _reportView();
    printTable(Object.assign(paper, {
        title: t('rpLog'), icon: 'chart-bar', summary: _reportTiles(v),
        sections: [
            { title: t('rpCompare'), icon: 'exchange-alt', columns: _reportColumns(), rows: _reportGroups(v) },
            { title: t({ out: 'rpShowOut', in: 'rpShowIn', fix: 'rpFix' }[_report.show]), icon: 'list', columns: _reportDetailColumns(), rows: _reportList(v) }
        ],
        note: t('rpMovesNote') + (v.custodyOnly ? ' ' + t('rpCustodyNote') : '') + (v.out || v.back ? ' ' + t('rpLoanNote') : '')
    }));
}
