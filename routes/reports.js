const express = require('express');

// created_at is stored in UTC; a "day" in the reports is a day in Saudi Arabia,
// which is UTC+3 all year.
const TO_UTC = '-3 hours';
const MAX_ROWS = 10000;

const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    && !isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;

module.exports = function (db) {
    const router = express.Router();

    // Everything that entered or left stock between two days (both included),
    // and what is in stock now to compare it with. The page does the grouping,
    // so changing a filter needs no request.
    router.get('/consumption', async (req, res) => {
        const { from, to } = req.query;
        if (!isDay(from) || !isDay(to) || from > to) return res.status(400).json({ error: 'A valid period is required', code: 'PERIOD_INVALID' });

        const stock = (entity, table, placeType, placeId, placeName, join, held) =>
            `SELECT '${entity}' AS entity_type, t.name, ${placeType} AS place_type, ${placeId} AS place_id, ${placeName} AS place_name,
                    ${held} AS held, SUM(t.qty) AS qty
             FROM ${table} t ${join} GROUP BY t.name, 3, 4, 5, 6`;
        const inDepartment = (entity, table) => stock(entity, table,
            "CASE WHEN t.department_id IS NULL THEN 'employee' ELSE 'department' END", 'COALESCE(t.department_id, t.employee_id)',
            "COALESCE(d.name, e.name, '')", 'LEFT JOIN departments d ON d.id = t.department_id LEFT JOIN employees e ON e.id = t.employee_id',
            't.employee_id IS NOT NULL');

        const [log, now, since] = await db.batch([
            {
                // The item's present name when it still exists, so a renamed item stays one item.
                sql: `SELECT q.id, q.entity_type, q.action, q.delta, q.qty_after, q.reason, q.used_by, q.username, q.created_at,
                             q.place_type, q.place_id, q.place_name, q.holder_name,
                             COALESCE(i.name, w.name, di.name, de.name, q.item_name) AS name
                      FROM qty_log q
                      LEFT JOIN items i                 ON q.entity_type = 'locker_item'    AND i.id  = q.item_id
                      LEFT JOIN warehouse_items w       ON q.entity_type = 'warehouse_item' AND w.id  = q.item_id
                      LEFT JOIN department_items di     ON q.entity_type = 'item'           AND di.id = q.item_id
                      LEFT JOIN department_equipment de ON q.entity_type = 'equipment'      AND de.id = q.item_id
                      WHERE q.created_at >= datetime(?, '${TO_UTC}') AND q.created_at < datetime(?, '+1 day', '${TO_UTC}')
                      ORDER BY q.created_at DESC, q.id DESC LIMIT ${MAX_ROWS + 1}`,
                args: [from, to]
            },
            [
                stock('locker_item', 'items', "'locker'", 't.locker_id', "COALESCE(l.name, '')", 'LEFT JOIN lockers l ON l.id = t.locker_id', '0'),
                stock('warehouse_item', 'warehouse_items', "'warehouse'", 't.zone_id', "COALESCE(z.name, '')", 'LEFT JOIN warehouse_zones z ON z.id = t.zone_id', '0'),
                inDepartment('item', 'department_items'),
                inDepartment('equipment', 'department_equipment'),
            ].join(' UNION ALL '),
            // When new items and deletions started being recorded (schema v10).
            'SELECT applied_at FROM schema_version WHERE version = 10',
        ], 'read');

        res.json({
            log: log.rows.slice(0, MAX_ROWS),
            truncated: log.rows.length > MAX_ROWS,
            stock: now.rows,
            recorded_since: since.rows[0] ? since.rows[0].applied_at : null
        });
    });

    return router;
};
