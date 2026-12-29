// ============ Condition of each piece ============
// An item has one general condition; pieces that differ are kept beside it as
// counts, e.g. { damaged: 1 }. lib/pieces.js on the server reads them the same way.
// Loaded before app.js, whose helpers are used on call.

const PIECES_ORDER = ['new', 'used', 'repairable', 'maintenance', 'damaged'];
const PIECES_BATCH = 120; // listed at first, and again each time the end is reached

function _oddPieces(v) {
    if (typeof v !== 'string') return v || {};
    try { return JSON.parse(v) || {}; } catch (e) { return {}; }
}

// All the pieces: { new: 7, damaged: 1 }
function itemPieces(item) {
    var general = normalizeCondition(item.condition), odd = _oddPieces(item.conditions), left = Math.max(0, Number(item.qty) || 0), out = {};
    PIECES_ORDER.forEach(function(c) {
        var n = c === general ? 0 : Math.min(left, Math.max(0, parseInt(odd[c]) || 0));
        if (n) { out[c] = n; left -= n; }
    });
    if (left) out[general] = left;
    return out;
}

function hasPieceIn(item, cond) {
    var p = itemPieces(item);
    return Object.keys(p).length ? !!p[cond] : normalizeCondition(item.condition) === cond;
}

function piecesBadgesHtml(item) {
    var p = itemPieces(item), keys = PIECES_ORDER.filter(function(c) { return p[c]; });
    if (keys.length < 2) return conditionBadgeHtml(keys[0] || item.condition);
    return '<span class="pieces-badges">' + keys.map(function(c) { return conditionBadgeHtml(c, p[c]); }).join('') + '</span>';
}

// Locker items had no condition before, so one that was never set says nothing.
function lockerConditionHtml(item) {
    return '<button type="button" class="pieces-line" onclick="editPieces(\'locker_item\',' + item.id + ')" title="' + t('condition') + '">' +
        (item.condition ? piecesBadgesHtml(item) : '<span class="pieces-unset"><i class="fas fa-clipboard-check"></i> ' + t('pcSet') + '</span>') + '<i class="fas fa-pen"></i></button>';
}

function piecesPrint(item) {
    var p = itemPieces(item), keys = PIECES_ORDER.filter(function(c) { return p[c]; });
    if (item.condition === '') return '';
    if (keys.length < 2) return getConditionMeta(keys[0] || item.condition).label;
    var tones = { new: 'green', used: 'blue', repairable: 'orange', maintenance: 'orange', damaged: 'red' };
    return keys.map(function(c) { return { text: getConditionMeta(c).label + ' ' + p[c], tone: tones[c] }; });
}

function _conditionOptions(selected) {
    return PIECES_ORDER.map(function(c) { return '<option value="' + c + '"' + (c === selected ? ' selected' : '') + '>' + getConditionMeta(c).label + '</option>'; }).join('');
}

// ---- The dialog ----
var _pieces = { qty: 0, general: 'new', list: [], mode: 'each', save: null, busy: false };

// opts: { name, item: { qty, condition, conditions }, save({ condition, conditions }) }
function openPieces(opts) {
    var p = itemPieces(opts.item), general = normalizeCondition(opts.item.condition);
    _pieces.qty = Math.max(0, Number(opts.item.qty) || 0);
    _pieces.general = general;
    _pieces.save = opts.save;
    _pieces.busy = false;
    // Pieces look alike, so they are listed by condition, the general one last.
    _pieces.list = [];
    PIECES_ORDER.filter(function(c) { return c !== general; }).concat(general).forEach(function(c) { for (var i = 0; i < (p[c] || 0); i++) _pieces.list.push(c); });
    _pieces.mode = _pieces.qty <= 12 ? 'each' : 'some';
    document.getElementById('piecesName').textContent = opts.name || '';
    document.getElementById('piecesGeneral').innerHTML = _conditionOptions(general);
    document.getElementById('piecesSaveBtn').disabled = false;
    _drawPieces();
    document.getElementById('piecesModal').classList.add('active');
    setTimeout(function() { document.getElementById('piecesGeneral').focus(); }, 60);
}

function _pieceCounts() {
    var n = {};
    _pieces.list.forEach(function(c) { n[c] = (n[c] || 0) + 1; });
    return n;
}

function setPiecesGeneral(value) {
    var old = _pieces.general;
    _pieces.list = _pieces.list.map(function(c) { return c === old ? value : c; });
    _pieces.general = value;
    _drawPieces();
}

function setPiecesMode(mode) { _pieces.mode = mode; _drawPieces(); }

function setPiece(i, sel) {
    _pieces.list[i] = sel.value;
    sel.parentNode.dataset.cond = sel.value;
    _drawPiecesTotal();
}

// "2 of them are damaged": taken from, or given back to, the general condition.
function stepPieces(cond, step) {
    var i = _pieces.list.lastIndexOf(step > 0 ? _pieces.general : cond);
    if (i !== -1) _pieces.list[i] = step > 0 ? cond : _pieces.general;
    _drawPieces();
    var again = document.querySelector('#piecesBody [data-step="' + cond + step + '"]');
    if (again) again.focus();
}

function _pieceRowsHtml(from) {
    return _pieces.list.slice(from, from + PIECES_BATCH).map(function(c, n) {
        var i = from + n;
        return '<label class="piece" data-cond="' + c + '"><span>' + t('pcPiece') + ' ' + (i + 1) + '</span><select onchange="setPiece(' + i + ',this)">' + _conditionOptions(c) + '</select></label>';
    }).join('');
}

// Hundreds of pieces are added as the list is scrolled, so it opens at once.
function _morePieces(grid) {
    if (grid.children.length < _pieces.list.length && grid.scrollTop + grid.clientHeight > grid.scrollHeight - 500) {
        grid.insertAdjacentHTML('beforeend', _pieceRowsHtml(grid.children.length));
    }
}

function _drawPieces() {
    var counts = _pieceCounts();
    document.querySelectorAll('#piecesModes button').forEach(function(b) {
        b.setAttribute('aria-pressed', String(b.dataset.mode === _pieces.mode));
    });
    document.getElementById('piecesBody').innerHTML = _pieces.mode === 'each'
        ? '<div class="pieces-grid" onscroll="_morePieces(this)">' + _pieceRowsHtml(0) + '</div>'
        : PIECES_ORDER.filter(function(c) { return c !== _pieces.general; }).map(function(c) {
            var n = counts[c] || 0, label = getConditionMeta(c).label;
            var btn = function(step, sign, off) { return '<button type="button" data-step="' + c + step + '" onclick="stepPieces(\'' + c + '\',' + step + ')" aria-label="' + label + ' ' + sign + '1"' + (off ? ' disabled' : '') + '>' + sign + '</button>'; };
            return '<div class="piece-count">' + conditionBadgeHtml(c) + btn(-1, '−', !n) + '<b>' + n + '</b>' + btn(1, '+', !counts[_pieces.general]) + '</div>';
        }).join('');
    _drawPiecesTotal();
}

function _drawPiecesTotal() {
    var counts = _pieceCounts();
    document.getElementById('piecesTotal').innerHTML = '<span>' + t('pcTotal') + '</span>' +
        PIECES_ORDER.filter(function(c) { return counts[c]; }).map(function(c) { return conditionBadgeHtml(c, counts[c]); }).join('');
}

async function savePieces() {
    if (_pieces.busy) return;
    var odd = _pieceCounts();
    delete odd[_pieces.general];
    _pieces.busy = true;
    document.getElementById('piecesSaveBtn').disabled = true;
    try {
        await _pieces.save({ condition: _pieces.general, conditions: odd });
        closePieces();
    } catch (e) {
        showToast(e.message, 'error');
        document.getElementById('piecesSaveBtn').disabled = false;
    } finally { _pieces.busy = false; }
}

function closePieces() { document.getElementById('piecesModal').classList.remove('active'); }

// Closes only this dialog, not the one it was opened from.
document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape' || !document.getElementById('piecesModal').classList.contains('active')) return;
    e.stopImmediatePropagation();
    closePieces();
}, true);

// ---- On an existing item: saved at once ----
function editPieces(entity, id) {
    var lists = entity === 'locker_item' ? [currentLockerData && currentLockerData.items]
        : entity === 'warehouse_item' ? [currentZoneData && currentZoneData.items].concat(((currentZoneData && currentZoneData.areas) || []).map(function(a) { return a.items; }))
        : [currentDeptData && currentDeptData[entity === 'equipment' ? 'equipment' : 'items']];
    var same = [];
    lists.forEach(function(l) { (l || []).forEach(function(x) { if (x.id === id) same.push(x); }); });
    if (!same.length) return;
    openPieces({ name: same[0].name, item: same[0], save: async function(data) {
        var api = { locker_item: 'updateItem', warehouse_item: 'updateZoneItem', equipment: 'updateDeptEquipment', item: 'updateDeptItem' }[entity];
        var saved = await API[api](id, data);
        same.forEach(function(x) { x.condition = saved.condition; x.conditions = saved.conditions; });
        if (entity === 'locker_item') renderItems();
        else if (entity === 'warehouse_item') redrawArea();
        else if (entity === 'equipment') renderEquipmentTab();
        else renderItemsTab();
        showToast(t('itemUpdated'));
    } });
}

// ---- In a form: a button beside the quantity and condition fields ----
// <button class="pieces-btn" data-qty="qtyInputId" data-cond="conditionSelectId" data-name="nameInputId">
// It appears once there is more than one piece, and the form sends formPieces(id).
function _piecesForm(btn) {
    return { qty: document.getElementById(btn.dataset.qty).value, condition: document.getElementById(btn.dataset.cond).value, conditions: btn._odd };
}

function refreshPiecesButton(btn) {
    var form = _piecesForm(btn), p = itemPieces(form), keys = PIECES_ORDER.filter(function(c) { return p[c]; });
    btn.hidden = !(parseInt(form.qty) > 1);
    btn.classList.toggle('is-set', keys.length > 1);
    btn.innerHTML = '<i class="fas fa-clipboard-check"></i> <span>' + (keys.length > 1 ? keys.map(function(c) { return getConditionMeta(c).label + ' ' + p[c]; }).join(currentLang === 'ar' ? '، ' : ', ') : t('pcButton')) + '</span>';
}

function setFormPieces(id, conditions) {
    var btn = document.getElementById(id);
    btn._odd = _oddPieces(conditions);
    refreshPiecesButton(btn);
}

function formPieces(id) {
    var form = _piecesForm(document.getElementById(id));
    return { condition: form.condition, conditions: form.conditions || {} };
}

function openFormPieces(btn) {
    var name = document.getElementById(btn.dataset.name);
    openPieces({ name: name ? name.value || name.textContent.replace(/^ — /, '') : '', item: _piecesForm(btn), save: function(data) {
        document.getElementById(btn.dataset.cond).value = data.condition;
        btn._odd = data.conditions;
        refreshPiecesButton(btn);
    } });
}

function refreshPiecesButtons() { document.querySelectorAll('.pieces-btn[data-qty]').forEach(refreshPiecesButton); }

['input', 'change'].forEach(function(type) {
    document.addEventListener(type, function(e) {
        if (e.target.id) document.querySelectorAll('.pieces-btn[data-qty="' + e.target.id + '"], .pieces-btn[data-cond="' + e.target.id + '"]').forEach(refreshPiecesButton);
    });
});
