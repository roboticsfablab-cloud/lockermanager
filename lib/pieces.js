// Condition of the pieces of one item. `condition` is the general one; the
// `conditions` column holds only the pieces that differ, as JSON counts:
//   qty 10, condition 'new', conditions '{"used":2,"damaged":1}' = 7 new, 2 used, 1 damaged
// Everywhere else the pieces are full counts: { new: 7, used: 2, damaged: 1 }.
// The page has the same reading in itemPieces (public/js/app.js).

const CONDITIONS = ['new', 'used', 'repairable', 'maintenance', 'damaged'];
const normalizeCondition = (v) => (CONDITIONS.includes(v) ? v : 'new');

function parse(v) {
    if (typeof v !== 'string') return v || {};
    try { return JSON.parse(v) || {}; } catch (e) { return {}; }
}

// Never more pieces than the quantity: the quantity is what counts.
function piecesOf({ qty, condition, conditions }) {
    const general = normalizeCondition(condition), odd = parse(conditions), pieces = {};
    let left = Math.max(0, Number(qty) || 0);
    for (const c of CONDITIONS) {
        const n = c === general ? 0 : Math.min(left, Math.max(0, parseInt(odd[c]) || 0));
        if (n) { pieces[c] = n; left -= n; }
    }
    if (left) pieces[general] = left;
    return pieces;
}

// Back to the two columns. When no piece is left in the general condition, the
// most common one takes its place.
function toColumns(pieces, condition) {
    const present = CONDITIONS.filter(c => pieces[c] > 0);
    const general = normalizeCondition(condition);
    const main = !present.length || present.includes(general) ? general : present.reduce((a, b) => (pieces[b] > pieces[a] ? b : a));
    const odd = present.filter(c => c !== main);
    return { condition: main, conditions: odd.length ? JSON.stringify(Object.fromEntries(odd.map(c => [c, pieces[c]]))) : '' };
}

// Takes n pieces out, those in the general condition first.
function split(row, n) {
    const left = piecesOf(row), taken = {}, general = normalizeCondition(row.condition);
    for (const c of [general, ...CONDITIONS.filter(x => x !== general)]) {
        const m = Math.min(n, left[c] || 0);
        if (m) { taken[c] = m; left[c] -= m; n -= m; }
    }
    return { taken, left };
}

function add(a, b) {
    const sum = { ...a };
    for (const c of Object.keys(b)) sum[c] = (sum[c] || 0) + b[c];
    return sum;
}

// The columns for a new item, or for a row whose quantity becomes `qty`.
const pieceColumns = (item) => toColumns(piecesOf(item), item.condition);
function columnsAfter(row, qty) {
    const change = qty - (Number(row.qty) || 0);
    return toColumns(change < 0 ? split(row, -change).left : add(piecesOf(row), { [normalizeCondition(row.condition)]: change }), row.condition);
}

// What an edit form sent: either field may be missing. Returns the columns to
// write, or {} when neither was sent.
async function editedPieces(db, table, id, { condition, conditions }) {
    if (condition === undefined && conditions === undefined) return {};
    const row = (await db.execute({ sql: `SELECT qty, condition, conditions FROM ${table} WHERE id = ?`, args: [id] })).rows[0];
    if (!row) return {};
    return pieceColumns({
        qty: row.qty,
        condition: condition === undefined ? row.condition : condition,
        conditions: conditions === undefined ? row.conditions : conditions
    });
}

module.exports = { normalizeCondition, piecesOf, toColumns, split, add, pieceColumns, columnsAfter, editedPieces };
