require('./lib/async-routes');
const express = require('express');
const fs = require('fs');
const path = require('path');
const cookieParser = require('cookie-parser');
const compression = require('compression');
const { client, ensureTables } = require('./db/schema');
const { requireAuth, htmlAuthGate, readUser } = require('./middleware/auth');
const { managerOnly, readOnlyForNonManager, makeDepartmentsGuard, makeEmployeesGuard, isEmployee } = require('./middleware/permissions');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(compression());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Gate every HTML request behind auth. Static assets and /api/* flow through here;
// /api/* has its own JSON auth layer mounted below.
app.use(htmlAuthGate);

// Clean URL for the login page.
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));

// The app shell with the signed-in user already in it, which saves the page a
// request before it can show anything.
let shell = null;
function sendShell(req, res) {
    if (!shell || !process.env.VERCEL) shell = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
    const me = JSON.stringify(readUser(req) || null).replace(/</g, '\\u003c');
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate').type('html')
        .send(shell.replace('/*ME*/', () => 'window.__ME__=' + me));
}
app.get('/', sendShell);

app.use(express.static(path.join(__dirname, 'public')));

// Needs only the cookie, so it must not wait for the database.
app.get('/api/auth/me', requireAuth, (req, res) => res.json({ user: req.user }));

app.use('/api', async (req, res, next) => {
    try { await ensureTables(); next(); }
    catch (err) { next(err); }
});

app.use('/api/auth', require('./routes/auth')(client));

app.use('/api/users', requireAuth, managerOnly, require('./routes/users')(client));
app.use('/api/reports', requireAuth, managerOnly, require('./routes/reports')(client));

app.use('/api/lockers',    requireAuth, readOnlyForNonManager, require('./routes/lockers')(client));
app.use('/api/items',      requireAuth, readOnlyForNonManager, require('./routes/items')(client));
app.use('/api/alerts',     requireAuth, readOnlyForNonManager, require('./routes/alerts')(client));
app.use('/api/warehouse',  requireAuth, readOnlyForNonManager, require('./routes/warehouse')(client));
app.use('/api/employees',  requireAuth, makeEmployeesGuard(client),  require('./routes/employees')(client));
app.use('/api/departments', requireAuth, makeDepartmentsGuard(client), require('./routes/departments')(client));
app.use('/api/qty', requireAuth, require('./routes/qty')(client)); // does its own per-item permission check

// Global search — DB-side ILIKE across every searchable surface, including the
// three warehouse levels (zone → area → item) so a single query reaches each
// one and returns the parent path for context.
app.get('/api/search', requireAuth, async (req, res) => {
    const raw = (req.query.q || '').trim();
    if (!raw) return res.json({ lockers: [], items: [], zones: [], areas: [], warehouse_items: [], employees: [], departments: [] });
    const term = `%${raw.toLowerCase()}%`;
    // Employee accounts only find people and departments they are allowed to open.
    const own = isEmployee(req.user) ? Number(req.user.department_id) || 0 : null;
    const scope = (col) => (own === null ? '' : ` AND ${col} = ?`);
    const scopeArgs = own === null ? [] : [own];
    const [lockers, items, zones, areas, whItems, employees, departments] = await client.batch([
        {
            sql: `SELECT l.*, COUNT(i.id) AS item_count, COALESCE(SUM(i.qty), 0) AS total_qty
                  FROM lockers l LEFT JOIN items i ON i.locker_id = l.id
                  WHERE LOWER(l.name) LIKE ? OR CAST(l.id AS TEXT) LIKE ?
                  GROUP BY l.id ORDER BY l.id`,
            args: [term, term]
        },
        {
            sql: `SELECT i.*, l.name AS locker_name FROM items i
                  JOIN lockers l ON l.id = i.locker_id
                  WHERE LOWER(i.name) LIKE ? OR LOWER(i.description) LIKE ?
                  ORDER BY i.name`,
            args: [term, term]
        },
        {
            sql: `SELECT * FROM warehouse_zones
                  WHERE LOWER(name) LIKE ? OR LOWER(location) LIKE ? OR LOWER(description) LIKE ?
                  ORDER BY name`,
            args: [term, term, term]
        },
        {
            sql: `SELECT a.*, z.name AS zone_name, z.color AS zone_color
                  FROM warehouse_areas a
                  JOIN warehouse_zones z ON z.id = a.zone_id
                  WHERE LOWER(a.name) LIKE ? OR LOWER(a.description) LIKE ?
                  ORDER BY a.name`,
            args: [term, term]
        },
        {
            sql: `SELECT wi.*, z.name AS zone_name, z.color AS zone_color, a.name AS area_name
                  FROM warehouse_items wi
                  JOIN warehouse_zones z ON z.id = wi.zone_id
                  LEFT JOIN warehouse_areas a ON a.id = wi.area_id
                  WHERE LOWER(wi.name) LIKE ? OR LOWER(wi.description) LIKE ?
                  ORDER BY wi.name`,
            args: [term, term]
        },
        {
            sql: `SELECT e.*, d.name AS department_name FROM employees e
                  LEFT JOIN departments d ON d.id = e.department_id
                  WHERE (LOWER(e.name) LIKE ? OR LOWER(e.job_title) LIKE ?)${scope('e.department_id')}
                  ORDER BY e.name`,
            args: [term, term, ...scopeArgs]
        },
        {
            sql: `SELECT * FROM departments
                  WHERE (LOWER(name) LIKE ? OR LOWER(manager) LIKE ?)${scope('id')}
                  ORDER BY name`,
            args: [term, term, ...scopeArgs]
        },
    ], 'read');
    res.json({
        lockers: lockers.rows,
        items: items.rows,
        zones: zones.rows,
        areas: areas.rows,
        warehouse_items: whItems.rows,
        employees: employees.rows,
        departments: departments.rows,
    });
});

app.get('*', sendShell);

app.use((err, req, res, next) => {
    console.error(err.stack);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: 'Internal server error' });
});

if (!process.env.VERCEL) {
    app.listen(PORT, () => { console.log(`\n  FABY Keeper running at http://localhost:${PORT}\n`); });
}

module.exports = app;
