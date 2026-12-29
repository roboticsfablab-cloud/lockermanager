const express = require('express');
const multer = require('multer');
const path = require('path');
const { uploadToCloudinary } = require('../lib/upload');
const { insertRow, patchRow, trimmed } = require('../lib/rows');
const { createItem } = require('../lib/qty');
const { outsideOwnDepartment } = require('../middleware/permissions');
const { pieceColumns } = require('../lib/pieces');
const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = /\.(jpg|jpeg|png|gif|webp|svg)$/i;
        if (allowed.test(path.extname(file.originalname))) cb(null, true);
        else cb(new Error('Only image files are allowed'));
    }
});

module.exports = function (db) {

    // List all employees (employees scoped to own department)
    router.get('/', async (req, res) => {
        const scopeToDept = req.user && req.user.role === 'employee' ? Number(req.user.department_id) : null;
        const result = await db.execute({
            sql: `SELECT e.*, d.name AS department_name,
                         ((SELECT COUNT(*) FROM department_items di WHERE di.employee_id = e.id) +
                          (SELECT COUNT(*) FROM department_equipment de WHERE de.employee_id = e.id)) AS item_count
                  FROM employees e
                  LEFT JOIN departments d ON d.id = e.department_id
                  ${scopeToDept ? 'WHERE e.department_id = ?' : ''}
                  ORDER BY e.name`,
            args: scopeToDept ? [scopeToDept] : []
        });
        res.json(result.rows);
    });

    // Everything held by every employee, for the "all custody" panel.
    router.get('/custody-items', async (req, res) => {
        const own = req.user.role === 'employee' ? Number(req.user.department_id) : null;
        const held = (table, type) => ({
            sql: `SELECT x.*, d.name AS department_name, '${type}' AS entity_type, e.name AS holder_name, e.photo AS holder_photo
                  FROM ${table} x JOIN employees e ON e.id = x.employee_id LEFT JOIN departments d ON d.id = x.department_id
                  ${own === null ? '' : 'WHERE e.department_id = ?'} ORDER BY e.name, e.id, x.created_at, x.id`,
            args: own === null ? [] : [own]
        });
        const [items, equipment, open] = await db.batch([
            held('department_items', 'item'), held('department_equipment', 'equipment'),
            "SELECT * FROM covenant_history WHERE status = 'active' AND entity_type IN ('item', 'equipment') ORDER BY transfer_date DESC",
        ], 'read');
        const byKey = {};
        for (const c of open.rows) (byKey[c.entity_type + ':' + c.item_id] = byKey[c.entity_type + ':' + c.item_id] || []).push(c);
        res.json([...items.rows, ...equipment.rows].map(i => ({ ...i, covenant_history: byKey[i.entity_type + ':' + i.id] || [] })));
    });

    // Get single employee with items + covenant details
    router.get('/:id', async (req, res) => {
        const id = req.params.id;
        // One round trip for the whole page
        const [emp, items, equipment, history, itemHistRaw, eqHistRaw, covenants, lockerItemCustody, warehouseItemCustody] = await db.batch([
            { sql: 'SELECT e.*, d.name AS department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?', args: [id] },
            {
                sql: `SELECT di.*, d.name AS department_name, 'item' AS entity_type FROM department_items di
                      LEFT JOIN departments d ON d.id = di.department_id
                      WHERE di.employee_id = ? ORDER BY di.created_at`,
                args: [id]
            },
            {
                sql: `SELECT de.*, d.name AS department_name, 'equipment' AS entity_type FROM department_equipment de
                      LEFT JOIN departments d ON d.id = de.department_id
                      WHERE de.employee_id = ? ORDER BY de.created_at`,
                args: [id]
            },
            {
                sql: `SELECT rh.*, d.name AS department_name FROM responsibility_history rh
                      LEFT JOIN departments d ON d.id = rh.department_id
                      WHERE rh.employee_id = ? ORDER BY rh.start_date DESC`,
                args: [id]
            },
            {
                sql: `SELECT ch.*, di.name AS item_name, di.image AS item_image, di.qty AS item_qty,
                             di.department_id AS item_department_id, d.name AS item_department_name,
                             fe.name AS from_employee_name, te.name AS to_employee_name
                      FROM covenant_history ch
                      LEFT JOIN department_items di ON di.id = ch.item_id
                      LEFT JOIN departments d ON d.id = di.department_id
                      LEFT JOIN employees fe ON fe.id = ch.from_employee_id
                      LEFT JOIN employees te ON te.id = ch.to_employee_id
                      WHERE ch.entity_type = 'item' AND ch.to_employee_id = ? AND ch.status <> 'active'`,
                args: [id]
            },
            {
                sql: `SELECT ch.*, de.name AS item_name, de.image AS item_image, de.qty AS item_qty,
                             de.department_id AS item_department_id, d.name AS item_department_name,
                             fe.name AS from_employee_name, te.name AS to_employee_name
                      FROM covenant_history ch
                      LEFT JOIN department_equipment de ON de.id = ch.item_id
                      LEFT JOIN departments d ON d.id = de.department_id
                      LEFT JOIN employees fe ON fe.id = ch.from_employee_id
                      LEFT JOIN employees te ON te.id = ch.to_employee_id
                      WHERE ch.entity_type = 'equipment' AND ch.to_employee_id = ? AND ch.status <> 'active'`,
                args: [id]
            },
            {
                sql: `SELECT ch.*, fe.name AS from_employee_name, te.name AS to_employee_name
                      FROM covenant_history ch
                      LEFT JOIN employees fe ON fe.id = ch.from_employee_id
                      LEFT JOIN employees te ON te.id = ch.to_employee_id
                      WHERE (ch.entity_type = 'item'      AND ch.item_id IN (SELECT id FROM department_items     WHERE employee_id = ?))
                         OR (ch.entity_type = 'equipment' AND ch.item_id IN (SELECT id FROM department_equipment WHERE employee_id = ?))
                      ORDER BY ch.transfer_date DESC`,
                args: [id, id]
            },
            {
                sql: `SELECT ch.*, i.name AS item_name, i.image AS item_image, i.description, l.id AS locker_id, l.name AS locker_name, 'locker_item' AS entity_type
                      FROM covenant_history ch
                      JOIN items i ON i.id = ch.item_id
                      JOIN lockers l ON l.id = i.locker_id
                      WHERE ch.entity_type = 'locker_item' AND ch.to_employee_id = ? AND ch.status = 'active'`,
                args: [id]
            },
            {
                sql: `SELECT ch.*, wi.name AS item_name, wi.image AS item_image, wi.description, wz.id AS zone_id, wz.name AS zone_name, 'warehouse_item' AS entity_type
                      FROM covenant_history ch
                      JOIN warehouse_items wi ON wi.id = ch.item_id
                      JOIN warehouse_zones wz ON wz.id = wi.zone_id
                      WHERE ch.entity_type = 'warehouse_item' AND ch.to_employee_id = ? AND ch.status = 'active'`,
                args: [id]
            },
        ], 'read');
        if (emp.rows.length === 0) return res.status(404).json({ error: 'Employee not found' });
        const covByKey = {};
        for (const row of covenants.rows) {
            const key = row.entity_type + ':' + row.item_id;
            (covByKey[key] = covByKey[key] || []).push(row);
        }
        const itemsWithCovenant = [
            ...items.rows.map(it => ({ ...it, covenant_history: covByKey['item:' + it.id] || [] })),
            ...equipment.rows.map(eq => ({ ...eq, covenant_history: covByKey['equipment:' + eq.id] || [] }))
        ];
        const allHist = [...itemHistRaw.rows, ...eqHistRaw.rows].sort((a, b) => {
            const ad = a.end_date || a.transfer_date || ''; const bd = b.end_date || b.transfer_date || '';
            return bd.localeCompare(ad);
        });
        res.json({ ...emp.rows[0], items: itemsWithCovenant, history: history.rows, custody_history: allHist, incoming_storage_items: [...lockerItemCustody.rows, ...warehouseItemCustody.rows] });
    });

    // Create employee
    router.post('/', async (req, res) => {
        const { name, job_title, department_id } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ error: 'Employee name required' });
        const emp = await insertRow(db, 'employees', { name: name.trim(), job_title: job_title || '', department_id: department_id || null });
        res.status(201).json(await withDepartment(emp.id));
    });

    async function withDepartment(id) {
        const r = await db.execute({ sql: 'SELECT e.*, d.name AS department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?', args: [id] });
        return r.rows[0];
    }

    // Update employee
    router.put('/:id', async (req, res) => {
        const { name, job_title, department_id } = req.body;
        // An employee account may not move people out of (or detach them from) its own department.
        if (department_id !== undefined && await outsideOwnDepartment(db, req, res, { department_id: department_id || 0 })) return;
        await patchRow(db, 'employees', req.params.id, { name: trimmed(name), job_title, department_id: department_id === '' ? null : department_id });
        res.json(await withDepartment(req.params.id));
    });

    // Delete employee
    router.delete('/:id', async (req, res) => {
        const id = req.params.id;
        await db.batch([
            { sql: 'UPDATE department_items SET employee_id = NULL WHERE employee_id = ?', args: [id] },
            { sql: 'UPDATE department_equipment SET employee_id = NULL WHERE employee_id = ?', args: [id] },
            { sql: 'DELETE FROM responsibility_history WHERE employee_id = ?', args: [id] },
            { sql: 'DELETE FROM covenant_history WHERE to_employee_id = ? OR from_employee_id = ?', args: [id, id] },
            { sql: 'DELETE FROM employees WHERE id = ?', args: [id] },
        ], 'write');
        res.json({ success: true });
    });

    // Upload employee photo
    router.post('/:id/photo', upload.single('image'), async (req, res) => {
        if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
        const cloudResult = await uploadToCloudinary(req.file.buffer, 'employees');
        await db.execute({ sql: 'UPDATE employees SET photo = ? WHERE id = ?', args: [cloudResult.secure_url, req.params.id] });
        const updated = await db.execute({ sql: 'SELECT * FROM employees WHERE id = ?', args: [req.params.id] });
        res.json(updated.rows[0]);
    });

    // Add item to employee
    router.post('/:id/items', async (req, res) => {
        const { name, description, department_id, receipt_date, purpose, condition, conditions } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ error: 'Item name required' });
        const qty = Math.max(1, parseInt(req.body.qty) || 1);
        if (department_id && await outsideOwnDepartment(db, req, res, { department_id })) return;
        const emp = await db.execute({ sql: 'SELECT department_id FROM employees WHERE id = ?', args: [req.params.id] });
        const deptId = department_id || (emp.rows[0] ? emp.rows[0].department_id : null) || null;
        res.status(201).json(await createItem(db, req.user, 'item', {
            department_id: deptId, employee_id: req.params.id, name: name.trim(), description: description || '',
            qty, receipt_date: receipt_date || '', purpose: purpose || '', ...pieceColumns({ qty, condition, conditions })
        }));
    });

    return router;
};
