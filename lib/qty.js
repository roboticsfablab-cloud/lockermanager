// Single place every manual quantity change goes through. Any decrease must say
// why (reason) and who it is for / who used it (used_by); every change, up or
// down, is written to qty_log together with the stock update.

const ENTITIES = {
    locker_item:    { table: 'items' },
    warehouse_item: { table: 'warehouse_items' },
    item:           { table: 'department_items' },
    equipment:      { table: 'department_equipment' },
    // Quantity on an active temporary-custody record (locker/warehouse stock
    // tagged to an employee or department). Informational; stock is untouched.
    custody:        { table: 'covenant_history', min: 1 },
};

const MAX_TEXT = 500;
const clean = (v) => (typeof v === 'string' ? v.trim().slice(0, MAX_TEXT) : '');

async function loadTarget(db, entity, id) {
    if (!Object.prototype.hasOwnProperty.call(ENTITIES, entity)) return null;
    const sql = entity === 'custody'
        ? `SELECT ch.id, ch.qty, ch.entity_type, ch.to_employee_id AS employee_id, ch.to_department_id AS department_id,
                  COALESCE(i.name, wi.name, '') AS name
           FROM covenant_history ch
           LEFT JOIN items i            ON ch.entity_type = 'locker_item'    AND i.id  = ch.item_id
           LEFT JOIN warehouse_items wi ON ch.entity_type = 'warehouse_item' AND wi.id = ch.item_id
           WHERE ch.id = ? AND ch.status = 'active' AND ch.entity_type IN ('locker_item', 'warehouse_item')`
        : `SELECT * FROM ${ENTITIES[entity].table} WHERE id = ?`;
    const r = await db.execute({ sql, args: [id] });
    return r.rows[0] || null;
}

// change: { qty } for an absolute value or { delta } for a relative one,
// plus reason / used_by. Returns { qty } or { status, error, code }.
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
    if (wanted < before && (!reason || !usedBy)) {
        return { status: 400, error: 'A reason and the person using it are required to reduce the quantity', code: 'REASON_REQUIRED' };
    }

    // Both statements are conditional on the quantity we just read and run in
    // one transaction, so a concurrent change can't be overwritten or mis-logged.
    const table = ENTITIES[entity].table;
    const res = await db.batch([
        {
            sql: `INSERT INTO qty_log (entity_type, item_id, item_name, department_id, employee_id, delta, qty_before, qty_after, reason, used_by, user_id, username)
                  SELECT ?, id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM ${table} WHERE id = ? AND COALESCE(qty, 0) = ?`,
            args: [entity, row.name || '', row.department_id || null, row.employee_id || null, wanted - before, before, wanted,
                   reason, usedBy, (user && user.id) || null, (user && user.username) || '', id, before]
        },
        { sql: `UPDATE ${table} SET qty = ? WHERE id = ? AND COALESCE(qty, 0) = ?`, args: [wanted, id, before] },
    ], 'write');
    if (!res[1].rowsAffected) return { status: 409, error: 'The quantity was changed by someone else. Try again.', code: 'QTY_CONFLICT' };
    return { qty: wanted };
}

// Used by the existing PUT/PATCH item routes. Returns true when it already
// answered the request with an error.
async function rejectQtyChange(db, req, res, entity, change) {
    const r = await changeQty(db, req.user, entity, req.params.id, { ...change, reason: req.body.reason, used_by: req.body.used_by });
    if (!r.error) return false;
    res.status(r.status).json({ error: r.error, code: r.code });
    return true;
}

module.exports = { ENTITIES, loadTarget, changeQty, rejectQtyChange };
