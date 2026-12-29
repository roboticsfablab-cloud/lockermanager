const express = require('express');
const { loadTarget, changeQty } = require('../lib/qty');
const { isManager, isAdmin, isEmployee } = require('../middleware/permissions');

// Mirrors the guards on the item routes themselves: locker/warehouse stock is
// readable by everyone but writable by managers only; department items and
// equipment belong to managers, admins, and employees of that department.
function isAllowed(user, entity, target, write) {
    if (isManager(user)) return true;
    if (entity === 'item' || entity === 'equipment') {
        if (isAdmin(user)) return true;
        return isEmployee(user) && user.department_id != null && target.department_id != null
            && Number(target.department_id) === Number(user.department_id);
    }
    return !write;
}

module.exports = function (db) {
    const router = express.Router();

    async function resolve(req, res, write) {
        const target = await loadTarget(db, req.params.entity, req.params.id);
        if (!target) { res.status(404).json({ error: 'Item not found' }); return null; }
        if (!isAllowed(req.user, req.params.entity, target, write)) {
            res.status(403).json({ error: 'You do not have permission to do this' });
            return null;
        }
        return target;
    }

    // Current quantity + the latest changes
    router.get('/:entity/:id', async (req, res, next) => {
        try {
            const target = await resolve(req, res, false);
            if (!target) return;
            const log = await db.execute({
                sql: `SELECT id, action, delta, qty_before, qty_after, reason, used_by, username, created_at, returnable, returned
                      FROM qty_log WHERE entity_type = ? AND item_id = ? ORDER BY id DESC LIMIT 50`,
                args: [req.params.entity, req.params.id]
            });
            res.json({ qty: Number(target.qty) || 0, log: log.rows });
        } catch (e) { next(e); }
    });

    // { delta, reason, used_by, returnable } — delta is negative to reduce;
    // returnable: what is taken out will be brought back
    router.post('/:entity/:id', async (req, res, next) => {
        try {
            if (!await resolve(req, res, true)) return;
            const { delta, reason, used_by, returnable } = req.body || {};
            if (!Number.isInteger(delta) || delta === 0) return res.status(400).json({ error: 'Quantity must be a whole number', code: 'QTY_INVALID' });
            const r = await changeQty(db, req.user, req.params.entity, req.params.id, { delta, reason, used_by, returnable });
            if (r.error) return res.status(r.status).json({ error: r.error, code: r.code });
            res.json(r);
        } catch (e) { next(e); }
    });

    return router;
};
