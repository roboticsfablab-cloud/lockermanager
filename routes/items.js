const express = require('express');
const multer = require('multer');
const path = require('path');
const { uploadToCloudinary } = require('../lib/upload');
const { insertRow, patchRow, trimmed } = require('../lib/rows');
const { storageToDepartment, returnStorageCustody, refused } = require('../lib/moves');
const { rejectQtyChange } = require('../lib/qty');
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

    // GET all items across all lockers
    router.get('/', async (req, res) => {
        const result = await db.execute(`
            SELECT i.*, l.name AS locker_name
            FROM items i JOIN lockers l ON l.id = i.locker_id
            ORDER BY i.name
        `);
        res.json(result.rows);
    });

    router.get('/locker/:lockerId', async (req, res) => {
        const result = await db.execute({ sql: 'SELECT * FROM items WHERE locker_id = ? ORDER BY created_at', args: [req.params.lockerId] });
        res.json(result.rows);
    });

    router.post('/locker/:lockerId', async (req, res) => {
        const locker = await db.execute({ sql: 'SELECT id FROM lockers WHERE id = ?', args: [req.params.lockerId] });
        if (locker.rows.length === 0) return res.status(404).json({ error: 'Locker not found' });

        const { name, qty, image, description, min_stock } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ error: 'Item name required' });

        res.status(201).json(await insertRow(db, 'items', {
            locker_id: req.params.lockerId, name: name.trim(), qty: Math.max(0, parseInt(qty) || 0), image: image || '',
            description: description || '', min_stock: parseInt(min_stock) || 5
        }));
    });

    // Single-item fetch — used by the custody dialog to read a live qty
    // regardless of which page it was opened from (it may not have the
    // locker's item list cached, e.g. when opened from an employee page).
    router.get('/:id', async (req, res) => {
        const result = await db.execute({ sql: 'SELECT * FROM items WHERE id = ?', args: [req.params.id] });
        if (result.rows.length === 0) return res.status(404).json({ error: 'Item not found' });
        res.json(result.rows[0]);
    });

    router.put('/:id', async (req, res) => {
        const { name, qty, image, description, min_stock } = req.body;
        if (qty !== undefined && await rejectQtyChange(db, req, res, 'locker_item', { qty: Math.max(0, parseInt(qty)) })) return;
        const item = await patchRow(db, 'items', req.params.id, {
            name: trimmed(name), image, description,
            min_stock: min_stock === undefined ? undefined : Math.max(0, parseInt(min_stock) || 0)
        });
        if (!item) return res.status(404).json({ error: 'Item not found' });
        res.json(item);
    });

    router.patch('/:id/move', async (req, res) => {
        const targetId = parseInt(req.body.locker_id);
        if (!targetId) return res.status(400).json({ error: 'Target locker required' });
        const target = await db.execute({ sql: 'SELECT id FROM lockers WHERE id = ?', args: [targetId] });
        if (target.rows.length === 0) return res.status(404).json({ error: 'Target locker not found' });
        const item = await patchRow(db, 'items', req.params.id, { locker_id: targetId });
        if (!item) return res.status(404).json({ error: 'Item not found' });
        res.json(item);
    });

    router.patch('/:id/qty', async (req, res) => {
        const itemResult = await db.execute({ sql: 'SELECT * FROM items WHERE id = ?', args: [req.params.id] });
        if (itemResult.rows.length === 0) return res.status(404).json({ error: 'Item not found' });

        const item = itemResult.rows[0];
        const delta = parseInt(req.body.delta) || 0;
        const newQty = Math.max(0, Number(item.qty) + delta);
        if (await rejectQtyChange(db, req, res, 'locker_item', { qty: newQty })) return;

        const updated = await db.execute({ sql: 'SELECT * FROM items WHERE id = ?', args: [req.params.id] });
        res.json(updated.rows[0]);
    });

    router.delete('/:id', async (req, res) => {
        const itemResult = await db.execute({ sql: 'SELECT * FROM items WHERE id = ?', args: [req.params.id] });
        if (itemResult.rows.length === 0) return res.status(404).json({ error: 'Item not found' });

        await db.execute({ sql: 'DELETE FROM items WHERE id = ?', args: [req.params.id] });
        res.json({ success: true });
    });

    router.post('/:id/image', upload.single('image'), async (req, res) => {
        if (!req.file) return res.status(400).json({ error: 'No image uploaded' });

        const itemResult = await db.execute({ sql: 'SELECT * FROM items WHERE id = ?', args: [req.params.id] });
        if (itemResult.rows.length === 0) return res.status(404).json({ error: 'Item not found' });

        const cloudResult = await uploadToCloudinary(req.file.buffer);
        await db.execute({ sql: 'UPDATE items SET image = ? WHERE id = ?', args: [cloudResult.secure_url, req.params.id] });

        const updated = await db.execute({ sql: 'SELECT * FROM items WHERE id = ?', args: [req.params.id] });
        res.json(updated.rows[0]);
    });

    // ========== Locker item custody ==========
    router.get('/:id/custody', async (req, res) => {
        try {
            const result = await db.execute({
                sql: `SELECT ch.*, e.name AS to_employee_name, e.photo AS employee_photo, e.job_title,
                      d.name AS to_department_name
                      FROM covenant_history ch
                      LEFT JOIN employees e ON e.id = ch.to_employee_id
                      LEFT JOIN departments d ON d.id = ch.to_department_id
                      WHERE ch.item_id = ? AND ch.entity_type = 'locker_item'
                      ORDER BY ch.created_at DESC`,
                args: [req.params.id]
            });
            res.json(result.rows);
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Custody transfer = a REAL move: the quantity leaves the locker (row deleted
    // once empty) and lands as a normal row in department_items.
    router.post('/:id/custody', async (req, res) => {
        const r = await storageToDepartment(db, 'locker_item', req.params.id, req.body);
        if (refused(res, r)) return;
        res.status(201).json({ ...r.item, locker_item_deleted: r.remaining <= 0, locker_item_remaining_qty: Math.max(0, r.remaining) });
    });

    router.post('/:id/custody/return', async (req, res) => {
        try {
            const { return_condition, return_notes } = req.body;
            await db.execute({ sql: `UPDATE covenant_history SET status='returned', return_condition=?, return_notes=?, end_date=? WHERE item_id=? AND entity_type='locker_item' AND status='active'`, args: [return_condition || '', return_notes || '', new Date().toISOString().split('T')[0], req.params.id] });
            res.json({ success: true });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Edit the currently active custody entry in place — same field set as
    // creating a transfer (qty, dates, condition, notes), but distinct from
    // /custody/return (which closes it out) and POST /custody (which creates
    // a brand new entry). Lets a manager correct/update an in-progress
    // temporary custody hold without starting over.
    router.patch('/:id/custody', async (req, res) => {
        try {
            const { qty, start_date, end_date, condition, condition_notes, notes } = req.body;
            // Lowering the held quantity needs a reason — that goes through /api/qty.
            if (qty !== undefined) {
                const lower = await db.execute({
                    sql: "SELECT id FROM covenant_history WHERE item_id=? AND entity_type='locker_item' AND status='active' AND qty IS NOT NULL AND qty > ?",
                    args: [req.params.id, parseInt(qty) || 0]
                });
                if (lower.rows.length) return res.status(400).json({ error: 'A reason and the person using it are required to reduce the quantity', code: 'REASON_REQUIRED' });
            }
            const sets = [];
            const args = [];
            if (qty !== undefined) { sets.push('qty = ?'); args.push(qty === '' || qty === null ? null : (Math.max(1, parseInt(qty)) || null)); }
            if (start_date !== undefined) { sets.push('start_date = ?'); args.push(start_date || ''); }
            if (end_date !== undefined) { sets.push('end_date = ?'); args.push(end_date || ''); }
            if (condition !== undefined) { sets.push('condition = ?'); args.push(condition || ''); }
            if (condition_notes !== undefined) { sets.push('condition_notes = ?'); args.push(condition_notes || ''); }
            if (notes !== undefined) { sets.push('notes = ?'); args.push(notes || ''); }
            if (sets.length) {
                args.push(req.params.id);
                await db.execute({ sql: `UPDATE covenant_history SET ${sets.join(', ')} WHERE item_id=? AND entity_type='locker_item' AND status='active'`, args });
            }
            res.json({ success: true });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Return an active custody entry to a chosen locker or warehouse spot — a real
    // move, unlike /custody/return which always leaves the stock where it is.
    router.post('/:id/custody/return-to', async (req, res) => {
        if (refused(res, await returnStorageCustody(db, 'locker_item', req.params.id, req.body))) return;
        res.json({ success: true });
    });

    return router;
};
