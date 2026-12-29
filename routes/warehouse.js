const express = require('express');
const multer = require('multer');
const path = require('path');
const { uploadToCloudinary } = require('../lib/upload');
const { insertRow, patchRow, trimmed } = require('../lib/rows');
const { storageToDepartment, returnStorageCustody, refused } = require('../lib/moves');
const { rejectQtyChange } = require('../lib/qty');
const router = express.Router();

const ALLOWED_EXT = /\.(jpg|jpeg|png|webp)$/i;
const ALLOWED_MIME = /^image\/(jpeg|jpg|png|webp)$/i;

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (ALLOWED_EXT.test(path.extname(file.originalname)) && ALLOWED_MIME.test(file.mimetype)) {
            return cb(null, true);
        }
        cb(new Error('Only JPG, JPEG, PNG, or WEBP images are allowed'));
    }
});

function uploadImage(req, res, next) {
    upload.single('image')(req, res, (err) => {
        if (!err) return next();
        if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Image exceeds the 5 MB limit' });
        return res.status(400).json({ error: err.message || 'Upload failed' });
    });
}

module.exports = function (db) {

    // ========== Zones ==========
    router.get('/', async (req, res) => {
        const result = await db.execute(`
            SELECT z.*, COUNT(wi.id) AS item_count, COALESCE(SUM(wi.qty), 0) AS total_qty,
                   COALESCE(SUM(CASE WHEN wi.qty <= wi.min_stock THEN 1 ELSE 0 END), 0) AS low_stock_count,
                   (SELECT COUNT(*) FROM warehouse_areas wa WHERE wa.zone_id = z.id) AS area_count
            FROM warehouse_zones z
            LEFT JOIN warehouse_items wi ON wi.zone_id = z.id
            GROUP BY z.id ORDER BY z.id
        `);
        res.json(result.rows);
    });

    // Everything on the zone page in one round trip; items are grouped per area here.
    router.get('/:id', async (req, res) => {
        const id = req.params.id;
        const [zone, areas, items] = await db.batch([
            { sql: 'SELECT * FROM warehouse_zones WHERE id = ?', args: [id] },
            { sql: 'SELECT * FROM warehouse_areas WHERE zone_id = ? ORDER BY created_at, id', args: [id] },
            {
                sql: `SELECT wi.*, ch.id AS custody_id, ch.to_employee_id AS custody_emp_id, e.name AS custody_emp_name,
                             ch.to_department_id AS custody_dept_id, d.name AS custody_dept_name,
                             ch.start_date AS custody_start, ch.end_date AS custody_end
                      FROM warehouse_items wi
                      LEFT JOIN covenant_history ch ON ch.item_id = wi.id AND ch.entity_type = 'warehouse_item' AND ch.status = 'active'
                      LEFT JOIN employees e ON e.id = ch.to_employee_id
                      LEFT JOIN departments d ON d.id = ch.to_department_id
                      WHERE wi.zone_id = ? ORDER BY wi.created_at, wi.id`,
                args: [id]
            },
        ], 'read');
        if (zone.rows.length === 0) return res.status(404).json({ error: 'Zone not found' });
        const seen = new Set();
        const unique = items.rows.filter(i => !seen.has(i.id) && seen.add(i.id)); // several open records on one item repeat it
        res.json({
            ...zone.rows[0],
            items: unique,
            areas: withItems(areas.rows, items.rows),
            unassigned_items: items.rows.filter(i => !Number(i.area_id))
        });
    });

    function withItems(areas, items) {
        const byArea = new Map(areas.map(a => [Number(a.id), []]));
        for (const i of items) { const list = byArea.get(Number(i.area_id)); if (list) list.push(i); }
        return areas.map(a => {
            const list = byArea.get(Number(a.id));
            return { ...a, items: list, item_count: list.length, total_qty: list.reduce((s, i) => s + Number(i.qty), 0) };
        });
    }

    router.post('/', async (req, res) => {
        const { name, location, description, color } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ error: 'Zone name required' });
        res.status(201).json(await insertRow(db, 'warehouse_zones', { name: name.trim(), location: location || '', description: description || '', color: color || '#7b2ff7' }));
    });

    router.put('/:id', async (req, res) => {
        const { name, location, description, color, image } = req.body;
        res.json(await patchRow(db, 'warehouse_zones', req.params.id, { name: trimmed(name), location, description, color, image }));
    });

    router.delete('/:id', async (req, res) => {
        await db.batch([
            { sql: 'DELETE FROM warehouse_items WHERE zone_id = ?', args: [req.params.id] },
            { sql: 'DELETE FROM warehouse_areas WHERE zone_id = ?', args: [req.params.id] },
            { sql: 'DELETE FROM warehouse_zones WHERE id = ?', args: [req.params.id] },
        ], 'write');
        res.json({ success: true });
    });

    // Zone image
    router.post('/:id/image', uploadImage, async (req, res) => {
        if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
        const cloudResult = await uploadToCloudinary(req.file.buffer, 'warehouse/zones');
        await db.execute({ sql: 'UPDATE warehouse_zones SET image = ? WHERE id = ?', args: [cloudResult.secure_url, req.params.id] });
        const updated = await db.execute({ sql: 'SELECT * FROM warehouse_zones WHERE id = ?', args: [req.params.id] });
        res.json(updated.rows[0]);
    });

    // ========== Areas ==========
    router.get('/:zoneId/areas', async (req, res) => {
        const [areas, items] = await db.batch([
            { sql: 'SELECT * FROM warehouse_areas WHERE zone_id = ? ORDER BY created_at, id', args: [req.params.zoneId] },
            { sql: 'SELECT * FROM warehouse_items WHERE zone_id = ? ORDER BY created_at, id', args: [req.params.zoneId] },
        ], 'read');
        res.json(withItems(areas.rows, items.rows));
    });

    router.post('/:zoneId/areas', async (req, res) => {
        const { name, description } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ error: 'Area name required' });
        res.status(201).json(await insertRow(db, 'warehouse_areas', { zone_id: req.params.zoneId, name: name.trim(), description: description || '' }));
    });

    router.put('/areas/:id', async (req, res) => {
        const { name, description, image } = req.body;
        res.json(await patchRow(db, 'warehouse_areas', req.params.id, { name: trimmed(name), description, image }));
    });

    router.delete('/areas/:id', async (req, res) => {
        await db.batch([
            { sql: 'UPDATE warehouse_items SET area_id = NULL WHERE area_id = ?', args: [req.params.id] },
            { sql: 'DELETE FROM warehouse_areas WHERE id = ?', args: [req.params.id] },
        ], 'write');
        res.json({ success: true });
    });

    // Area image
    router.post('/areas/:id/image', uploadImage, async (req, res) => {
        if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
        const cloudResult = await uploadToCloudinary(req.file.buffer, 'warehouse/areas');
        await db.execute({ sql: 'UPDATE warehouse_areas SET image = ? WHERE id = ?', args: [cloudResult.secure_url, req.params.id] });
        const updated = await db.execute({ sql: 'SELECT * FROM warehouse_areas WHERE id = ?', args: [req.params.id] });
        res.json(updated.rows[0]);
    });

    // ========== Zone items ==========
    // 'repairable' was added in v5 alongside 'maintenance' so the warehouse and
    // departments modules share the same condition vocabulary.
    const VALID_CONDITIONS = new Set(['new', 'used', 'damaged', 'maintenance', 'repairable']);
    const normalizeCondition = (v) => VALID_CONDITIONS.has(v) ? v : 'new';

    router.post('/:id/items', async (req, res) => {
        const { name, qty, description, min_stock, image, area_id, condition } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ error: 'Item name required' });
        res.status(201).json(await insertRow(db, 'warehouse_items', {
            zone_id: req.params.id, area_id: area_id || null, name: name.trim(), qty: Math.max(0, parseInt(qty) || 0), min_stock: parseInt(min_stock) || 5,
            image: image || '', description: description || '', condition: normalizeCondition(condition)
        }));
    });

    // Single-item fetch — used by the custody dialog to read a live qty
    // regardless of which page it was opened from (it may not have the
    // zone's item list cached, e.g. when opened from an employee page).
    router.get('/items/:id', async (req, res) => {
        const result = await db.execute({ sql: 'SELECT * FROM warehouse_items WHERE id = ?', args: [req.params.id] });
        if (result.rows.length === 0) return res.status(404).json({ error: 'Item not found' });
        res.json(result.rows[0]);
    });

    router.put('/items/:id', async (req, res) => {
        const { name, qty, description, min_stock, image, area_id, condition } = req.body;
        if (qty !== undefined && await rejectQtyChange(db, req, res, 'warehouse_item', { qty: Math.max(0, parseInt(qty)) })) return;
        res.json(await patchRow(db, 'warehouse_items', req.params.id, {
            name: trimmed(name), description, image, area_id,
            min_stock: min_stock === undefined ? undefined : Math.max(0, parseInt(min_stock) || 0),
            condition: condition === undefined ? undefined : normalizeCondition(condition)
        }));
    });

    router.delete('/items/:id', async (req, res) => {
        await db.execute({ sql: 'DELETE FROM warehouse_items WHERE id = ?', args: [req.params.id] });
        res.json({ success: true });
    });

    // Transfer an item to another zone / area. Validates the zone exists, and
    // — if an area is provided — that the area actually lives in that zone,
    // so we never end up with cross-zone area_id pointers.
    router.patch('/items/:id/transfer', async (req, res) => {
        const itemId = req.params.id;
        const zoneId = parseInt(req.body.zone_id);
        const rawArea = req.body.area_id;
        const areaId = (rawArea === null || rawArea === undefined || rawArea === '' || rawArea === 0) ? null : parseInt(rawArea);

        if (!zoneId) return res.status(400).json({ error: 'Target zone is required' });

        const item = await db.execute({ sql: 'SELECT * FROM warehouse_items WHERE id = ?', args: [itemId] });
        if (item.rows.length === 0) return res.status(404).json({ error: 'Item not found' });

        const zone = await db.execute({ sql: 'SELECT id FROM warehouse_zones WHERE id = ?', args: [zoneId] });
        if (zone.rows.length === 0) return res.status(404).json({ error: 'Target zone not found' });

        if (areaId !== null) {
            const area = await db.execute({ sql: 'SELECT id, zone_id FROM warehouse_areas WHERE id = ?', args: [areaId] });
            if (area.rows.length === 0) return res.status(404).json({ error: 'Target area not found' });
            if (Number(area.rows[0].zone_id) !== zoneId) {
                return res.status(400).json({ error: 'Target area does not belong to the target zone' });
            }
        }

        await db.execute({
            sql: 'UPDATE warehouse_items SET zone_id = ?, area_id = ? WHERE id = ?',
            args: [zoneId, areaId, itemId]
        });
        const updated = await db.execute({ sql: 'SELECT * FROM warehouse_items WHERE id = ?', args: [itemId] });
        res.json(updated.rows[0]);
    });

    router.post('/items/:id/image', uploadImage, async (req, res) => {
        if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
        const cloudResult = await uploadToCloudinary(req.file.buffer, 'warehouse');
        await db.execute({ sql: 'UPDATE warehouse_items SET image = ? WHERE id = ?', args: [cloudResult.secure_url, req.params.id] });
        const updated = await db.execute({ sql: 'SELECT * FROM warehouse_items WHERE id = ?', args: [req.params.id] });
        res.json(updated.rows[0]);
    });

    // ========== Bulk transfer (zone or area as source) ==========
    // Both endpoints accept the same destination shape so the client can reuse one dialog:
    //   { destination_type: 'department', department_id }
    //   { destination_type: 'warehouse',  zone_id, area_id? }   // area_id optional
    // The source's items are MOVED (not copied). Quantities, names, descriptions,
    // images, and conditions are preserved verbatim. We use db.batch with mode='write'
    // so the whole move runs as a single libsql transaction — partial moves are
    // impossible. Idempotency: if the source has no items, we return moved=0
    // without erroring, so retries after a successful move are no-ops.
    async function performBulkTransfer({ sourceType, sourceId, dest }) {
        if (sourceType !== 'zone' && sourceType !== 'area') throw new Error('Invalid source type');
        const sourceIdNum = parseInt(sourceId);
        if (!sourceIdNum) throw new Error('Source id required');

        // Resolve the items belonging to the source
        const itemsResult = sourceType === 'zone'
            ? await db.execute({ sql: 'SELECT * FROM warehouse_items WHERE zone_id = ?', args: [sourceIdNum] })
            : await db.execute({ sql: 'SELECT * FROM warehouse_items WHERE area_id = ?', args: [sourceIdNum] });
        const items = itemsResult.rows;

        // Validate the destination once before we touch anything.
        if (!dest || !dest.destination_type) throw new Error('Destination required');

        if (dest.destination_type === 'department') {
            const deptId = parseInt(dest.department_id);
            if (!deptId) throw new Error('Target department required');
            const depCheck = await db.execute({ sql: 'SELECT id FROM departments WHERE id = ?', args: [deptId] });
            if (depCheck.rows.length === 0) throw new Error('Target department not found');

            if (items.length === 0) return { moved: 0, destination: 'department', destination_id: deptId };

            // Copied by the database inside the transaction, so an item added after
            // the read above is moved too instead of being deleted unseen.
            const where = sourceType === 'zone' ? 'zone_id = ?' : 'area_id = ?';
            await db.batch([
                {
                    sql: `INSERT INTO department_items (department_id, name, description, qty, image, condition)
                          SELECT ?, name, COALESCE(description, ''), COALESCE(qty, 0), COALESCE(image, ''), COALESCE(condition, 'new')
                          FROM warehouse_items WHERE ${where} ORDER BY id`,
                    args: [deptId, sourceIdNum]
                },
                { sql: `DELETE FROM warehouse_items WHERE ${where}`, args: [sourceIdNum] },
            ], 'write');

            return { moved: items.length, destination: 'department', destination_id: deptId };
        }

        if (dest.destination_type === 'warehouse') {
            const targetZoneId = parseInt(dest.zone_id);
            if (!targetZoneId) throw new Error('Target zone required');
            const zoneCheck = await db.execute({ sql: 'SELECT id FROM warehouse_zones WHERE id = ?', args: [targetZoneId] });
            if (zoneCheck.rows.length === 0) throw new Error('Target zone not found');

            let targetAreaId = null;
            if (dest.area_id !== null && dest.area_id !== undefined && dest.area_id !== '') {
                targetAreaId = parseInt(dest.area_id);
                const areaCheck = await db.execute({ sql: 'SELECT id, zone_id FROM warehouse_areas WHERE id = ?', args: [targetAreaId] });
                if (areaCheck.rows.length === 0) throw new Error('Target area not found');
                if (Number(areaCheck.rows[0].zone_id) !== targetZoneId) {
                    throw new Error('Target area does not belong to the target zone');
                }
            }

            // No-op when source == destination so retries don't churn the DB.
            if (sourceType === 'zone' && sourceIdNum === targetZoneId && targetAreaId === null) {
                return { moved: 0, destination: 'warehouse', zone_id: targetZoneId, area_id: null };
            }
            if (sourceType === 'area' && targetAreaId !== null && sourceIdNum === targetAreaId) {
                return { moved: 0, destination: 'warehouse', zone_id: targetZoneId, area_id: targetAreaId };
            }

            if (items.length === 0) {
                return { moved: 0, destination: 'warehouse', zone_id: targetZoneId, area_id: targetAreaId };
            }

            // Reparent the rows in place — IDs and history are preserved, which
            // matters for any covenant_history references pointing at them.
            const sql = sourceType === 'zone'
                ? 'UPDATE warehouse_items SET zone_id = ?, area_id = ? WHERE zone_id = ?'
                : 'UPDATE warehouse_items SET zone_id = ?, area_id = ? WHERE area_id = ?';
            await db.execute({ sql, args: [targetZoneId, targetAreaId, sourceIdNum] });

            return { moved: items.length, destination: 'warehouse', zone_id: targetZoneId, area_id: targetAreaId };
        }

        throw new Error('Unknown destination type');
    }

    router.post('/zones/:id/transfer', async (req, res) => {
        try {
            const result = await performBulkTransfer({ sourceType: 'zone', sourceId: req.params.id, dest: req.body });
            res.json({ success: true, source_type: 'zone', source_id: Number(req.params.id), ...result });
        } catch (e) {
            res.status(400).json({ error: e.message });
        }
    });

    router.post('/areas/:id/transfer', async (req, res) => {
        try {
            const result = await performBulkTransfer({ sourceType: 'area', sourceId: req.params.id, dest: req.body });
            res.json({ success: true, source_type: 'area', source_id: Number(req.params.id), ...result });
        } catch (e) {
            res.status(400).json({ error: e.message });
        }
    });

    // ========== Warehouse item custody ==========
    router.get('/items/:id/custody', async (req, res) => {
        try {
            const result = await db.execute({
                sql: `SELECT ch.*, e.name AS to_employee_name, e.photo AS employee_photo, e.job_title,
                      d.name AS to_department_name
                      FROM covenant_history ch
                      LEFT JOIN employees e ON e.id = ch.to_employee_id
                      LEFT JOIN departments d ON d.id = ch.to_department_id
                      WHERE ch.item_id = ? AND ch.entity_type = 'warehouse_item'
                      ORDER BY ch.created_at DESC`,
                args: [req.params.id]
            });
            res.json(result.rows);
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Custody transfer = a REAL move: the quantity leaves the warehouse (row deleted
    // once empty) and lands as a normal row in department_items.
    router.post('/items/:id/custody', async (req, res) => {
        const r = await storageToDepartment(db, 'warehouse_item', req.params.id, req.body);
        if (refused(res, r)) return;
        res.status(201).json({ ...r.item, warehouse_item_deleted: r.remaining <= 0, warehouse_item_remaining_qty: Math.max(0, r.remaining) });
    });

    router.post('/items/:id/custody/return', async (req, res) => {
        try {
            const { return_condition, return_notes } = req.body;
            await db.execute({ sql: `UPDATE covenant_history SET status='returned', return_condition=?, return_notes=?, end_date=? WHERE item_id=? AND entity_type='warehouse_item' AND status='active'`, args: [return_condition || '', return_notes || '', new Date().toISOString().split('T')[0], req.params.id] });
            res.json({ success: true });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Edit the currently active custody entry in place — same field set as
    // creating a transfer (qty, dates, condition, notes), but distinct from
    // /custody/return (which closes it out) and POST /custody (which creates
    // a brand new entry). Lets a manager correct/update an in-progress
    // temporary custody hold without starting over.
    router.patch('/items/:id/custody', async (req, res) => {
        try {
            const { qty, start_date, end_date, condition, condition_notes, notes } = req.body;
            // Lowering the held quantity needs a reason — that goes through /api/qty.
            if (qty !== undefined) {
                const lower = await db.execute({
                    sql: "SELECT id FROM covenant_history WHERE item_id=? AND entity_type='warehouse_item' AND status='active' AND qty IS NOT NULL AND qty > ?",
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
                await db.execute({ sql: `UPDATE covenant_history SET ${sets.join(', ')} WHERE item_id=? AND entity_type='warehouse_item' AND status='active'`, args });
            }
            res.json({ success: true });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Return an active custody entry to a chosen locker or warehouse spot — a real
    // move, unlike /custody/return which always leaves the stock where it is.
    router.post('/items/:id/custody/return-to', async (req, res) => {
        if (refused(res, await returnStorageCustody(db, 'warehouse_item', req.params.id, req.body))) return;
        res.json({ success: true });
    });

    return router;
};
