// Every operation that moves stock from one place to another. Each one reads what
// it needs in one round trip, then writes everything in a single transaction: the
// stock leaves the source and arrives at the destination together, or nothing
// happens. All return { status, error } on refusal.

const { commit } = require('./rows');
const { piecesOf, toColumns, split, add, normalizeCondition } = require('./pieces');

const DEPT_TABLE = { item: 'department_items', equipment: 'department_equipment' };
const STORAGE_TABLE = { locker_item: 'items', warehouse_item: 'warehouse_items' };

const today = () => new Date().toISOString().split('T')[0];
const fail = (status, error, code) => ({ status, error, code });

// Aborts the surrounding transaction (see commit) unless the row is
// still there — and, when qty is given, still holds the quantity we read.
function guard(table, id, qty) {
    const cond = qty === undefined ? '' : ' AND COALESCE(qty, 0) = ?';
    return {
        sql: `SELECT json(CASE WHEN EXISTS (SELECT 1 FROM ${table} WHERE id = ?${cond}) THEN '1' ELSE 'changed' END)`,
        args: qty === undefined ? [id] : [id, qty]
    };
}

function amountToMove(available, qty, fallback) {
    const n = parseInt(qty);
    return Math.min(available, Math.max(1, isNaN(n) ? fallback : n));
}

function takeStock(table, it, available, moveQty) {
    if (available - moveQty <= 0) return { sql: `DELETE FROM ${table} WHERE id = ?`, args: [it.id] };
    if (!it.conditions) return { sql: `UPDATE ${table} SET qty = qty - ? WHERE id = ?`, args: [moveQty, it.id] };
    const left = toColumns(split(it, moveQty).left, it.condition);
    return { sql: `UPDATE ${table} SET qty = qty - ?, condition = ?, conditions = ? WHERE id = ?`, args: [moveQty, left.condition, left.conditions, it.id] };
}

function insert(table, fields) {
    const keys = Object.keys(fields);
    return {
        sql: `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING *`,
        args: keys.map(k => fields[k])
    };
}

// itemId null means "the row inserted by the previous statement".
function logCustody(entityType, itemId, fields) {
    const keys = Object.keys(fields);
    return {
        sql: `INSERT INTO covenant_history (entity_type, item_id, ${keys.join(', ')})
              VALUES (?, ${itemId === null ? 'last_insert_rowid()' : '?'}, ${keys.map(() => '?').join(', ')})`,
        args: [entityType, ...(itemId === null ? [] : [itemId]), ...keys.map(k => fields[k])]
    };
}

// Works out where stock is going: the query proving the destination exists, and
// the one finding a same-named row there to merge into (never the source itself).
function planDestination(srcTable, srcId, body, deptTable) {
    const { destination_type, locker_id, zone_id, area_id, department_id, employee_id } = body;
    const sameName = (table, where, args) => ({
        sql: `SELECT id, qty, condition, conditions FROM ${table} WHERE ${where} AND name = (SELECT name FROM ${srcTable} WHERE id = ?)${table === srcTable ? ' AND id <> ?' : ''} ORDER BY id LIMIT 1`,
        args: [...args, srcId, ...(table === srcTable ? [srcId] : [])]
    });

    if (destination_type === 'locker') {
        if (!locker_id) return fail(400, 'Locker required');
        return {
            table: 'items', entity: 'locker_item', missing: 'Locker not found',
            check: { sql: 'SELECT id FROM lockers WHERE id = ?', args: [locker_id] },
            merge: sameName('items', 'locker_id = ?', [locker_id]),
            row: (it, condition) => ({ locker_id, name: it.name, description: it.description || '', image: it.image || '', condition })
        };
    }
    if (destination_type === 'warehouse') {
        if (!zone_id) return fail(400, 'Warehouse zone required');
        const area = area_id || null;
        return {
            table: 'warehouse_items', entity: 'warehouse_item', missing: 'Zone not found',
            check: {
                sql: `SELECT id FROM warehouse_zones WHERE id = ?${area ? ' AND EXISTS (SELECT 1 FROM warehouse_areas WHERE id = ? AND zone_id = ?)' : ''}`,
                args: area ? [zone_id, area, zone_id] : [zone_id]
            },
            merge: sameName('warehouse_items', 'zone_id = ? AND area_id IS ?', [zone_id, area]),
            row: (it, condition) => ({ zone_id, area_id: area, name: it.name, description: it.description || '', image: it.image || '', condition })
        };
    }
    const deptRow = (it, condition) => ({
        name: it.name, description: it.description || '', image: it.image || '',
        receipt_date: it.receipt_date || '', end_date: it.end_date || '', purpose: it.purpose || '', condition
    });
    if (deptTable && destination_type === 'department') {
        if (!department_id) return fail(400, 'Department required');
        return {
            table: deptTable, missing: 'Department not found',
            check: { sql: 'SELECT id FROM departments WHERE id = ?', args: [department_id] },
            merge: sameName(deptTable, 'department_id = ? AND employee_id IS NULL', [department_id]),
            isSource: (it) => !it.employee_id && Number(it.department_id) === Number(department_id),
            row: (it, condition) => ({ department_id, employee_id: null, ...deptRow(it, condition) })
        };
    }
    if (deptTable && destination_type === 'employee') {
        if (!employee_id) return fail(400, 'Employee required');
        return {
            table: deptTable, missing: 'Employee not found',
            check: { sql: 'SELECT id, department_id FROM employees WHERE id = ?', args: [employee_id] },
            merge: sameName(deptTable, 'employee_id = ?', [employee_id]),
            isSource: (it) => Number(it.employee_id) === Number(employee_id),
            row: (it, condition, dest) => ({ department_id: dest.department_id || null, employee_id, ...deptRow(it, condition) })
        };
    }
    return fail(400, deptTable
        ? 'destination_type must be department, employee, locker, or warehouse'
        : 'destination_type must be locker or warehouse');
}

// The pieces that leave with the stock. A condition chosen while moving, when it
// is not the item's own, is given to all of them.
function movedPieces(it, qty, chosen) {
    return chosen && chosen !== normalizeCondition(it.condition) ? { [normalizeCondition(chosen)]: qty } : split(it, qty).taken;
}

// Adds the stock at the destination: onto the matching row, or as a new one.
function deposit(plan, into, it, qty, pieces, dest) {
    if (!into) {
        const as = toColumns(pieces, it.condition);
        return [insert(plan.table, { ...plan.row(it, as.condition, dest), qty, conditions: as.conditions })];
    }
    const mergeId = Number(into.id);
    const merged = toColumns(add(piecesOf(into), pieces), into.condition);
    // A return date must survive the merge when the receiving row has none.
    const dated = plan.table === 'department_items' || plan.table === 'department_equipment';
    return [
        guard(plan.table, mergeId),
        {
            sql: `UPDATE ${plan.table} SET qty = qty + ?, condition = ?, conditions = ?${dated ? ", end_date = CASE WHEN COALESCE(end_date, '') = '' THEN ? ELSE end_date END" : ''} WHERE id = ?`,
            args: [qty, merged.condition, merged.conditions, ...(dated ? [it.end_date || ''] : []), mergeId]
        }
    ];
}

// Department item / equipment -> department, employee, locker, or warehouse.
async function moveCustody(db, kind, id, body) {
    const srcTable = DEPT_TABLE[kind];
    const label = kind === 'equipment' ? 'Equipment' : 'Item';
    const plan = planDestination(srcTable, id, body, srcTable);
    if (plan.error) return plan;

    const [src, check, merge] = await db.batch([{ sql: `SELECT * FROM ${srcTable} WHERE id = ?`, args: [id] }, plan.check, plan.merge], 'read');
    const it = src.rows[0];
    if (!it) return fail(404, label + ' not found');
    const available = Number(it.qty) || 0;
    if (available < 1) return fail(400, label + ' has no available stock to move');
    // Storage only knows who holds the stock through an active custody record.
    if (plan.entity && !it.employee_id) return fail(400, label + ' must be held by an employee to move to a locker or warehouse');
    const dest = check.rows[0];
    if (!dest) return fail(404, plan.missing);
    if (plan.isSource && plan.isSource(it)) return fail(400, label + ' is already there');

    const qty = amountToMove(available, body.qty, available);
    const condition = body.condition || it.condition || 'new';
    const mergeId = merge.rows[0] ? Number(merge.rows[0].id) : null;
    const day = today();
    const log = plan.entity
        ? logCustody(plan.entity, mergeId, {
            to_employee_id: it.employee_id, transfer_date: day, start_date: it.receipt_date || day, end_date: it.end_date || '',
            status: 'active', qty, condition, notes: 'Moved from Custody Items'
        })
        : logCustody(kind, mergeId, {
            ...(body.destination_type === 'department'
                ? { from_department_id: it.department_id, to_department_id: body.department_id }
                : { from_employee_id: it.employee_id, to_employee_id: body.employee_id }),
            transfer_date: day, end_date: it.end_date || '', status: 'transferred', notes: 'Moved from Custody Items · qty ' + qty
        });

    const put = deposit(plan, merge.rows[0], it, qty, movedPieces(it, qty, body.condition), dest);
    const done = await commit(db, [guard(srcTable, it.id, available), ...put, log, takeStock(srcTable, it, available, qty)]);
    if (done.error) return done;
    return { entity_type: plan.entity || kind, item_id: mergeId || Number(done.rows[1].rows[0].id) };
}

// Whole row to another department's list, or between the items and equipment lists.
async function transferRecord(db, kind, id, { target_department_id, target_list }) {
    if (!target_department_id) return fail(400, 'Target department required');
    if (target_list !== 'items' && target_list !== 'equipment') return fail(400, 'target_list must be items or equipment');
    const srcTable = DEPT_TABLE[kind];
    const [src, dep] = await db.batch([
        { sql: `SELECT * FROM ${srcTable} WHERE id = ?`, args: [id] },
        { sql: 'SELECT id FROM departments WHERE id = ?', args: [target_department_id] },
    ], 'read');
    const it = src.rows[0];
    if (!it) return fail(404, (kind === 'equipment' ? 'Equipment' : 'Item') + ' not found');
    if (!dep.rows.length) return fail(404, 'Target department not found');

    const qty = Number(it.qty) || 0;
    const done = await commit(db, [
        guard(srcTable, it.id, qty),
        insert(target_list === 'equipment' ? 'department_equipment' : 'department_items', {
            department_id: target_department_id, name: it.name, description: it.description || '', qty, image: it.image || '',
            condition: it.condition || 'new', conditions: it.conditions || '', receipt_date: it.receipt_date || '', end_date: it.end_date || '', purpose: it.purpose || ''
        }),
        logCustody(kind, it.id, {
            from_department_id: it.department_id, to_department_id: target_department_id, transfer_date: today(), end_date: it.end_date || '',
            status: 'transferred', notes: 'Moved to ' + target_list + ' list'
        }),
        { sql: "DELETE FROM covenant_history WHERE entity_type = ? AND item_id = ? AND status = 'active'", args: [kind, it.id] },
        { sql: `DELETE FROM ${srcTable} WHERE id = ?`, args: [it.id] },
    ]);
    if (done.error) return done;
    return { new_id: Number(done.rows[1].rows[0].id), target_list, target_department_id };
}

// Locker / warehouse stock -> a department or employee, where it becomes a normal
// department item. Both ends get a closed ('transferred') history record.
async function storageToDepartment(db, entity, id, body) {
    const { to_employee_id, to_department_id, transfer_date, start_date, end_date, condition, condition_notes, notes } = body;
    if (!to_employee_id && !to_department_id) return fail(400, 'Target employee or department required');
    const srcTable = STORAGE_TABLE[entity];
    const [src, dest, place] = await db.batch([
        { sql: `SELECT * FROM ${srcTable} WHERE id = ?`, args: [id] },
        to_employee_id
            ? { sql: 'SELECT id, department_id FROM employees WHERE id = ?', args: [to_employee_id] }
            : { sql: 'SELECT id, id AS department_id FROM departments WHERE id = ?', args: [to_department_id] },
        entity === 'locker_item'
            ? { sql: 'SELECT l.id, l.name FROM items i JOIN lockers l ON l.id = i.locker_id WHERE i.id = ?', args: [id] }
            : { sql: 'SELECT z.name, a.name AS area FROM warehouse_items w JOIN warehouse_zones z ON z.id = w.zone_id LEFT JOIN warehouse_areas a ON a.id = w.area_id WHERE w.id = ?', args: [id] },
    ], 'read');
    const it = src.rows[0];
    if (!it) return fail(404, 'Item not found');
    const available = Number(it.qty) || 0;
    if (available < 1) return fail(400, 'Item has no available stock to transfer');
    if (!dest.rows.length) return fail(404, to_employee_id ? 'Employee not found' : 'Target department not found');

    const qty = amountToMove(available, body.qty, available);
    const deptId = dest.rows[0].department_id || null;
    const receiptDate = start_date || transfer_date || today();
    const p = place.rows[0] || {};
    const from = entity === 'locker_item'
        ? 'Locker: ' + (p.name || ('Locker ' + (p.id || '')))
        : 'Warehouse: ' + (p.name || '') + (p.area ? ' / ' + p.area : '');
    const record = {
        to_employee_id: to_employee_id || null, to_department_id: to_employee_id ? null : deptId, transfer_date: transfer_date || today(),
        start_date: receiptDate, end_date: end_date || '', status: 'transferred', condition: condition || '', condition_notes: condition_notes || ''
    };
    const label = to_employee_id ? 'employee #' + to_employee_id : 'department #' + deptId;

    const done = await commit(db, [
        guard(srcTable, it.id, available),
        // A record still open on this stock would otherwise point at what just left.
        { sql: "UPDATE covenant_history SET status = 'transferred' WHERE item_id = ? AND entity_type = ? AND status = 'active'", args: [it.id, entity] },
        insert('department_items', {
            department_id: deptId, employee_id: to_employee_id || null, name: it.name, description: it.description || '', qty, image: it.image || '',
            ...toColumns(split(it, qty).taken, it.condition), receipt_date: receiptDate, end_date: end_date || '', purpose: notes || ''
        }),
        logCustody('item', null, { ...record, notes: 'Received from ' + from + ' · qty ' + qty }),
        logCustody(entity, it.id, { ...record, notes: 'Transferred to ' + label + ' · qty ' + qty + (notes ? ' — ' + notes : '') }),
        takeStock(srcTable, it, available, qty),
    ]);
    if (done.error) return done;
    return { item: done.rows[2].rows[0], remaining: available - qty };
}

// Closes the active custody on locker / warehouse stock and puts the quantity in
// the chosen locker or zone (staying put when that is where it already is).
async function returnStorageCustody(db, entity, id, body) {
    const srcTable = STORAGE_TABLE[entity];
    const plan = planDestination(srcTable, id, body, null);
    if (plan.error) return plan;
    const [src, active, check, merge] = await db.batch([
        { sql: `SELECT * FROM ${srcTable} WHERE id = ?`, args: [id] },
        { sql: "SELECT * FROM covenant_history WHERE item_id = ? AND entity_type = ? AND status = 'active' ORDER BY id DESC LIMIT 1", args: [id, entity] },
        plan.check, plan.merge,
    ], 'read');
    const it = src.rows[0];
    if (!it) return fail(404, 'Item not found');
    const cov = active.rows[0];
    if (!cov) return fail(400, 'No active custody to return');
    const available = Number(it.qty) || 0;
    if (available < 1) return fail(400, 'No stock available to return');
    if (!check.rows.length) return fail(404, plan.missing);

    const stays = plan.entity === entity && (entity === 'locker_item'
        ? Number(body.locker_id) === Number(it.locker_id)
        : Number(body.zone_id) === Number(it.zone_id) && (Number(body.area_id) || 0) === (Number(it.area_id) || 0));
    const qty = amountToMove(available, body.qty, Number(cov.qty) || available);
    const done = await commit(db, [
        ...(stays ? [] : [
            guard(srcTable, it.id, available),
            ...deposit(plan, merge.rows[0], it, qty, split(it, qty).taken),
            takeStock(srcTable, it, available, qty),
        ]),
        {
            sql: "UPDATE covenant_history SET status = 'returned', return_condition = ?, return_notes = ?, end_date = ? WHERE id = ?",
            args: [body.return_condition || '', body.return_notes || '', today(), cov.id]
        },
    ]);
    return done.error ? done : {};
}

// Sends a refusal and returns true, or returns false when the move went through.
function refused(res, r) {
    if (!r.error) return false;
    res.status(r.status).json({ error: r.error, code: r.code });
    return true;
}

module.exports = { moveCustody, transferRecord, storageToDepartment, returnStorageCustody, refused, today };
