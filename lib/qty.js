// The stock log. Everything that brings stock into the system or takes it out
// writes one row to qty_log, in the same transaction as the stock itself:
//   adjust - the number on an existing item went up or down
//   create - a new item was entered
//   delete - an item was removed
//   return - something taken out to be used and brought back came back
//   correct - the number was wrong and was retyped in an edit form; no reason needed
// Moves between places (lib/moves.js) are not logged: nothing entered or left.
// Taking stock out always needs a reason and the person it was for (used_by).
// `returnable` marks a row whose stock will be brought back; `returned` counts how
// much of it has been. Clearing the mark makes the rest consumed for good.

const { commit } = require('./rows');
const { columnsAfter } = require('./pieces');

// `from` joins what is needed to write down where the item was, because the
// record must stay readable after the item, locker or department is gone.
const place = (type, id, name, holder) => ({ type, id, name, holder });
const inDepartment = (table) => ({
    table,
    from: `${table} t LEFT JOIN departments d ON d.id = t.department_id LEFT JOIN employees e ON e.id = t.employee_id`,
    name: 't.name', department: 't.department_id', employee: 't.employee_id',
    place: place("CASE WHEN t.department_id IS NULL THEN 'employee' ELSE 'department' END",
        'COALESCE(t.department_id, t.employee_id)', "COALESCE(d.name, e.name, '')", "COALESCE(e.name, '')")
});
const ENTITIES = {
    locker_item: {
        table: 'items', from: 'items t LEFT JOIN lockers l ON l.id = t.locker_id',
        name: 't.name', department: 'NULL', employee: 'NULL',
        place: place("'locker'", 't.locker_id', "COALESCE(l.name, '')", "''")
    },
    warehouse_item: {
        table: 'warehouse_items',
        from: 'warehouse_items t LEFT JOIN warehouse_zones z ON z.id = t.zone_id LEFT JOIN warehouse_areas a ON a.id = t.area_id',
        name: 't.name', department: 'NULL', employee: 'NULL',
        place: place("'warehouse'", 't.zone_id', "COALESCE(z.name, '') || COALESCE(' / ' || a.name, '')", "''")
    },
    item: inDepartment('department_items'),
    equipment: inDepartment('department_equipment'),
    // Quantity on an active temporary-custody record (locker/warehouse stock
    // tagged to an employee or department). Informational; stock is untouched.
    custody: {
        table: 'covenant_history', min: 1,
        from: `covenant_history t
               LEFT JOIN items i            ON t.entity_type = 'locker_item'    AND i.id = t.item_id
               LEFT JOIN lockers l          ON l.id = i.locker_id
               LEFT JOIN warehouse_items wi ON t.entity_type = 'warehouse_item' AND wi.id = t.item_id
               LEFT JOIN warehouse_zones z  ON z.id = wi.zone_id
               LEFT JOIN warehouse_areas a  ON a.id = wi.area_id
               LEFT JOIN employees e        ON e.id = t.to_employee_id
               LEFT JOIN departments d      ON d.id = t.to_department_id`,
        name: "COALESCE(i.name, wi.name, '')", department: 't.to_department_id', employee: 't.to_employee_id',
        place: place("CASE t.entity_type WHEN 'locker_item' THEN 'locker' ELSE 'warehouse' END", 'COALESCE(i.locker_id, wi.zone_id)',
            "COALESCE(l.name, z.name || COALESCE(' / ' || a.name, ''), '')", "COALESCE(e.name, d.name, '')")
    },
};

const MAX_TEXT = 500;
const clean = (v) => (typeof v === 'string' ? v.trim().slice(0, MAX_TEXT) : '');
const REASON_REQUIRED = { status: 400, error: 'A reason and the person using it are required to reduce the quantity', code: 'REASON_REQUIRED' };
const DELETE_REASON_REQUIRED = { status: 400, error: 'A reason and the person responsible are required to delete', code: 'REASON_REQUIRED' };

// Reads the rows matched by `where` (columns of `t`) and logs one line for each.
// after: the quantity left, or null to record the whole quantity as new stock;
// change: a difference to record instead.
function logStmt(entity, user, { action, after, change, where, args, reason, usedBy, returnable }) {
    const e = ENTITIES[entity];
    const qty = 'COALESCE(t.qty, 0)';
    const [numbers, given] = change !== undefined ? [`?, ${qty}, ${qty} + ?`, [change, change]]
        : after === null ? [`${qty}, 0, ${qty}`, []] : [`? - ${qty}, ${qty}, ?`, [after, after]];
    return {
        sql: `INSERT INTO qty_log (entity_type, item_id, item_name, department_id, employee_id, place_type, place_id, place_name, holder_name,
                                   action, delta, qty_before, qty_after, reason, used_by, user_id, username, returnable)
              SELECT ?, t.id, ${e.name}, ${e.department}, ${e.employee}, ${e.place.type}, ${e.place.id}, ${e.place.name}, ${e.place.holder},
                     ?, ${numbers}, ?, ?, ?, ?, ? FROM ${e.from} WHERE ${where}`,
        args: [entity, action, ...given, reason || '', usedBy || '',
            (user && user.id) || null, (user && user.username) || '', returnable ? 1 : 0, ...args]
    };
}

async function loadTarget(db, entity, id) {
    if (!Object.prototype.hasOwnProperty.call(ENTITIES, entity)) return null;
    const sql = entity === 'custody'
        ? `SELECT t.id, t.qty, t.entity_type, t.to_employee_id AS employee_id, t.to_department_id AS department_id
           FROM covenant_history t
           WHERE t.id = ? AND t.status = 'active' AND t.entity_type IN ('locker_item', 'warehouse_item')`
        : `SELECT * FROM ${ENTITIES[entity].table} WHERE id = ?`;
    const r = await db.execute({ sql, args: [id] });
    return r.rows[0] || null;
}

// change: { qty } for an absolute value or { delta } for a relative one,
// plus reason / used_by, and returnable when it will be brought back. With
// { correct: true } a wrong number is being fixed, which needs no reason.
// Returns the new { qty, condition, conditions } or { status, error, code }.
async function changeQty(db, user, entity, id, change) {
    const row = await loadTarget(db, entity, id);
    if (!row) return { status: 404, error: 'Item not found' };

    const min = ENTITIES[entity].min || 0;
    const before = Number(row.qty) || 0;
    const wanted = change.delta !== undefined ? before + Number(change.delta) : Number(change.qty);
    if (!Number.isInteger(wanted)) return { status: 400, error: 'Quantity must be a whole number', code: 'QTY_INVALID' };
    if (wanted < min) return { status: 400, error: 'Cannot remove more than the available quantity', code: 'QTY_EXCEEDS' };
    if (wanted === before) return { qty: before };

    const reason = clean(change.reason);
    const usedBy = clean(change.used_by);
    if (wanted < before && !change.correct && (!reason || !usedBy)) return REASON_REQUIRED;
    const returnable = change.returnable === true && wanted < before && !change.correct && entity !== 'custody';
    const pieces = row.conditions ? columnsAfter(row, wanted) : null;

    // Both statements are conditional on the quantity we just read and run in
    // one transaction, so a concurrent change can't be overwritten or mis-logged.
    const res = await db.batch([
        logStmt(entity, user, { action: change.correct ? 'correct' : 'adjust', after: wanted, where: 't.id = ? AND COALESCE(t.qty, 0) = ?', args: [id, before], reason, usedBy, returnable }),
        {
            sql: `UPDATE ${ENTITIES[entity].table} SET qty = ?${pieces ? ', condition = ?, conditions = ?' : ''} WHERE id = ? AND COALESCE(qty, 0) = ?`,
            args: [wanted, ...(pieces ? [pieces.condition, pieces.conditions] : []), id, before]
        },
    ], 'write');
    if (!res[1].rowsAffected) return { status: 409, error: 'The quantity was changed by someone else. Try again.', code: 'QTY_CONFLICT' };
    return { qty: wanted, ...pieces };
}

// Used by the item routes: PUT is an edit form, so it passes correct. Returns true when it already
// answered the request with an error.
async function rejectQtyChange(db, req, res, entity, change) {
    const r = await changeQty(db, req.user, entity, req.params.id, { ...change, reason: req.body.reason, used_by: req.body.used_by });
    if (!r.error) return false;
    res.status(r.status).json({ error: r.error, code: r.code });
    return true;
}

// Adds a new item and records its quantity as incoming stock. Returns the row.
// Column names come from code, never from the request.
async function createItem(db, user, entity, fields) {
    const keys = Object.keys(fields);
    const res = await db.batch([
        {
            sql: `INSERT INTO ${ENTITIES[entity].table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING *`,
            args: keys.map(k => fields[k])
        },
        logStmt(entity, user, { action: 'create', after: null, where: 't.id = last_insert_rowid() AND t.qty > 0', args: [] }),
    ], 'write');
    return res[0].rows[0];
}

// Department stock carries its custody history with it. Ids repeat across lists,
// so the history has to be matched by type as well.
function deleteStmts(entity, where, args) {
    const table = ENTITIES[entity].table;
    return [
        ...(entity === 'item' || entity === 'equipment'
            ? [{ sql: `DELETE FROM covenant_history WHERE entity_type = '${entity}' AND item_id IN (SELECT t.id FROM ${table} t WHERE ${where})`, args }] : []),
        { sql: `DELETE FROM ${table} AS t WHERE ${where}`, args },
    ];
}

// Deletes one item with a reason. Answers the request.
async function deleteItem(db, req, res, entity) {
    const reason = clean(req.body && req.body.reason);
    const usedBy = clean(req.body && req.body.used_by);
    if (!reason || !usedBy) return res.status(400).json({ error: DELETE_REASON_REQUIRED.error, code: DELETE_REASON_REQUIRED.code });
    const args = [req.params.id];
    const done = await db.batch([
        logStmt(entity, req.user, { action: 'delete', after: 0, where: 't.id = ?', args, reason, usedBy }),
        ...deleteStmts(entity, 't.id = ?', args),
    ], 'write');
    if (!done[0].rowsAffected) return res.status(404).json({ error: 'Item not found' });
    res.json({ success: true });
}

// Deletes a locker, zone or department together with the stock inside it, which
// then needs a reason like any other deletion. contents: { entity: column of t }.
async function deleteWithContents(db, req, res, contents, statements) {
    const id = req.params.id;
    const reason = clean(req.body && req.body.reason);
    const usedBy = clean(req.body && req.body.used_by);
    const entries = Object.entries(contents);
    if (!reason || !usedBy) {
        const found = await db.batch(entries.map(([entity, column]) => ({
            sql: `SELECT 1 FROM ${ENTITIES[entity].table} WHERE ${column} = ? LIMIT 1`, args: [id]
        })), 'read');
        if (found.some(r => r.rows.length)) return res.status(400).json({ error: DELETE_REASON_REQUIRED.error, code: DELETE_REASON_REQUIRED.code });
    }
    await db.batch([
        ...entries.map(([entity, column]) => logStmt(entity, req.user, { action: 'delete', after: 0, where: `t.${column} = ?`, args: [id], reason, usedBy })),
        ...entries.flatMap(([entity, column]) => deleteStmts(entity, `t.${column} = ?`, [id])),
        ...statements.map(sql => ({ sql, args: [id] })),
    ], 'write');
    res.json({ success: true });
}

// ---- Stock taken out to be brought back ----
// Where it goes back to when the item's own row is gone (moved or deleted since).
const HOME = {
    locker_item: { parent: 'lockers', columns: (r) => ({ locker_id: r.place_id }) },
    warehouse_item: { parent: 'warehouse_zones', columns: (r) => ({ zone_id: r.place_id }) },
    item: { columns: (r) => ({ department_id: r.department_id, employee_id: r.employee_id }) },
    equipment: { columns: (r) => ({ department_id: r.department_id, employee_id: r.employee_id }) },
};

async function openLoan(db, id) {
    const row = (await db.execute({ sql: 'SELECT * FROM qty_log WHERE id = ? AND returnable = 1', args: [id] })).rows[0];
    const out = row ? -Number(row.delta) - Number(row.returned) : 0;
    return out > 0 ? { row, out } : null;
}
const LOAN_CLOSED = { status: 409, error: 'This was already returned', code: 'LOAN_CLOSED' };

// Aborts the transaction unless the loan is still as we read it, so a double
// click or two people returning the same thing can't add it twice.
const loanUnchanged = (row) => ({
    sql: "SELECT json(CASE WHEN EXISTS (SELECT 1 FROM qty_log WHERE id = ? AND returnable = 1 AND returned = ?) THEN '1' ELSE 'changed' END)",
    args: [row.id, row.returned]
});

// Puts qty (all of what is still out, unless given) back where it was taken from.
async function returnLoan(db, user, id, qty) {
    const loan = await openLoan(db, id);
    if (!loan) return LOAN_CLOSED;
    const { row, out } = loan;
    const n = qty === undefined ? out : Number(qty);
    if (!Number.isInteger(n) || n < 1) return { status: 400, error: 'Quantity must be a whole number', code: 'QTY_INVALID' };
    if (n > out) return { status: 400, error: 'More than what was taken out', code: 'QTY_EXCEEDS' };

    const entity = row.entity_type, table = ENTITIES[entity].table, home = HOME[entity];
    const columns = home.columns(row), keys = Object.keys(columns);
    const [same, alike, parent] = await db.batch([
        { sql: `SELECT id FROM ${table} WHERE id = ?`, args: [row.item_id] },
        { sql: `SELECT id FROM ${table} WHERE name = ? AND ${keys.map(k => k + ' IS ?').join(' AND ')} ORDER BY id LIMIT 1`, args: [row.item_name, ...keys.map(k => columns[k])] },
        home.parent ? { sql: `SELECT id FROM ${home.parent} WHERE id = ?`, args: [row.place_id] } : {
            sql: 'SELECT (SELECT id FROM departments WHERE id = ?) AS department_id, (SELECT id FROM employees WHERE id = ?) AS employee_id',
            args: [row.department_id, row.employee_id]
        },
    ], 'read');
    const target = same.rows[0] || alike.rows[0];
    const log = (where) => logStmt(entity, user, { action: 'return', reason: row.reason, usedBy: row.used_by, ...where });
    const mark = (itemId) => ({
        sql: `UPDATE qty_log SET returned = returned + ?, item_id = ${itemId === null ? 'last_insert_rowid()' : '?'} WHERE id = ?`,
        args: itemId === null ? [n, row.id] : [n, itemId, row.id]
    });

    let stmts;
    if (target) {
        stmts = [
            { sql: `SELECT json(CASE WHEN EXISTS (SELECT 1 FROM ${table} WHERE id = ?) THEN '1' ELSE 'changed' END)`, args: [target.id] },
            log({ change: n, where: 't.id = ?', args: [target.id] }),
            { sql: `UPDATE ${table} SET qty = COALESCE(qty, 0) + ? WHERE id = ?`, args: [n, target.id] },
            mark(target.id),
        ];
    } else {
        // A department or employee that no longer exists is left out of the new row.
        const at = home.parent ? columns : { department_id: parent.rows[0].department_id, employee_id: parent.rows[0].employee_id };
        if (home.parent ? !parent.rows.length : !at.department_id && !at.employee_id) {
            return { status: 409, error: 'The place it was taken from no longer exists', code: 'PLACE_GONE' };
        }
        const fields = { ...at, name: row.item_name, qty: n, condition: 'used' }, names = Object.keys(fields);
        stmts = [
            { sql: `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, args: names.map(k => fields[k]) },
            mark(null),
            log({ after: null, where: 't.id = last_insert_rowid()', args: [] }),
        ];
    }
    const done = await commit(db, [loanUnchanged(row), ...stmts]);
    return done.error ? LOAN_CLOSED : { returned: n, left: out - n };
}

// It will not come back after all: what is still out counts as consumed.
async function keepLoan(db, id) {
    const loan = await openLoan(db, id);
    if (!loan) return LOAN_CLOSED;
    const done = await db.execute({ sql: 'UPDATE qty_log SET returnable = 0 WHERE id = ? AND returnable = 1 AND returned = ?', args: [id, loan.row.returned] });
    return done.rowsAffected ? { consumed: loan.out } : LOAN_CLOSED;
}

module.exports = { ENTITIES, returnLoan, keepLoan, loadTarget, changeQty, rejectQtyChange, createItem, deleteItem, deleteWithContents };
