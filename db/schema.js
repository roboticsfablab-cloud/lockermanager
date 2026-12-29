const { createClient } = require('@libsql/client');
const { ENTITIES } = require('../lib/qty');

const client = createClient({
    url: process.env.TURSO_DATABASE_URL || 'file:local.db',
    authToken: process.env.TURSO_AUTH_TOKEN,
});

let ready = null;

const SCHEMA_VERSION = 11;

// Runs once per process; requests arriving meanwhile share the same check.
function ensureTables() {
    if (!ready) ready = migrate().catch(err => { ready = null; throw err; });
    return ready;
}

async function migrate() {
    // One round trip in the normal case (the table exists and is current).
    try {
        const v = await client.execute('SELECT COALESCE(MAX(version), 0) AS v FROM schema_version');
        if (Number(v.rows[0].v) >= SCHEMA_VERSION) return;
    } catch (e) {
        if (!/no such table/i.test(e.message)) throw e;
        await client.execute('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
    }

    await client.batch([
        `CREATE TABLE IF NOT EXISTS lockers (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL DEFAULT '',
            min_stock INTEGER NOT NULL DEFAULT 5,
            position INTEGER NOT NULL DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            locker_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            qty INTEGER NOT NULL DEFAULT 0,
            min_stock INTEGER NOT NULL DEFAULT 5,
            image TEXT DEFAULT '',
            description TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (locker_id) REFERENCES lockers(id) ON DELETE CASCADE
        )`,
        `CREATE TABLE IF NOT EXISTS warehouse_zones (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            location TEXT DEFAULT '',
            description TEXT DEFAULT '',
            color TEXT DEFAULT '#7b2ff7',
            image TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS warehouse_areas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            zone_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            image TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (zone_id) REFERENCES warehouse_zones(id) ON DELETE CASCADE
        )`,
        `CREATE TABLE IF NOT EXISTS warehouse_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            zone_id INTEGER NOT NULL,
            area_id INTEGER DEFAULT NULL,
            name TEXT NOT NULL,
            qty INTEGER NOT NULL DEFAULT 0,
            min_stock INTEGER NOT NULL DEFAULT 5,
            image TEXT DEFAULT '',
            description TEXT DEFAULT '',
            condition TEXT NOT NULL DEFAULT 'new',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (zone_id) REFERENCES warehouse_zones(id) ON DELETE CASCADE
        )`,
        `CREATE TABLE IF NOT EXISTS departments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            manager TEXT DEFAULT '',
            description TEXT DEFAULT '',
            image TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS department_lockers (
            department_id INTEGER NOT NULL,
            locker_id INTEGER NOT NULL,
            PRIMARY KEY (department_id, locker_id),
            FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE
        )`,
        `CREATE TABLE IF NOT EXISTS employees (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            job_title TEXT DEFAULT '',
            department_id INTEGER DEFAULT NULL,
            photo TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL
        )`,
        `CREATE TABLE IF NOT EXISTS department_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            department_id INTEGER NOT NULL,
            employee_id INTEGER DEFAULT NULL,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            qty INTEGER NOT NULL DEFAULT 1,
            image TEXT DEFAULT '',
            receipt_date TEXT DEFAULT '',
            purpose TEXT DEFAULT '',
            condition TEXT NOT NULL DEFAULT 'new',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE,
            FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL
        )`,
        `CREATE TABLE IF NOT EXISTS responsibility_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            department_id INTEGER NOT NULL,
            employee_id INTEGER NOT NULL,
            start_date TEXT NOT NULL,
            end_date TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            notes TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE,
            FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
        )`,
        `CREATE TABLE IF NOT EXISTS covenant_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_type TEXT NOT NULL DEFAULT 'item',
            item_id INTEGER NOT NULL,
            from_employee_id INTEGER DEFAULT NULL,
            from_department_id INTEGER DEFAULT NULL,
            to_employee_id INTEGER DEFAULT NULL,
            to_department_id INTEGER DEFAULT NULL,
            transfer_date TEXT NOT NULL,
            start_date TEXT DEFAULT '',
            end_date TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            condition TEXT DEFAULT '',
            condition_notes TEXT DEFAULT '',
            return_condition TEXT DEFAULT '',
            return_notes TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS department_equipment (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            department_id INTEGER NOT NULL,
            employee_id INTEGER DEFAULT NULL,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            qty INTEGER NOT NULL DEFAULT 1,
            image TEXT DEFAULT '',
            receipt_date TEXT DEFAULT '',
            purpose TEXT DEFAULT '',
            condition TEXT NOT NULL DEFAULT 'new',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE,
            FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL
        )`,
        `CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('manager','admin','employee')),
            employee_id INTEGER DEFAULT NULL,
            department_id INTEGER DEFAULT NULL,
            active INTEGER NOT NULL DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL,
            FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL
        )`,
        // Schema v9: every manual quantity change. No foreign keys on purpose —
        // the record must outlive the item, employee, and user it mentions.
        `CREATE TABLE IF NOT EXISTS qty_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_type TEXT NOT NULL,
            item_id INTEGER NOT NULL,
            item_name TEXT DEFAULT '',
            department_id INTEGER DEFAULT NULL,
            employee_id INTEGER DEFAULT NULL,
            delta INTEGER NOT NULL,
            qty_before INTEGER NOT NULL,
            qty_after INTEGER NOT NULL,
            reason TEXT DEFAULT '',
            used_by TEXT DEFAULT '',
            user_id INTEGER DEFAULT NULL,
            username TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`
    ], 'write');

    const migrations = [
        `ALTER TABLE items ADD COLUMN description TEXT DEFAULT ''`,
        `ALTER TABLE items ADD COLUMN min_stock INTEGER NOT NULL DEFAULT 5`,
        `ALTER TABLE warehouse_zones ADD COLUMN description TEXT DEFAULT ''`,
        `ALTER TABLE warehouse_zones ADD COLUMN color TEXT DEFAULT '#7b2ff7'`,
        `ALTER TABLE warehouse_zones ADD COLUMN image TEXT DEFAULT ''`,
        `ALTER TABLE warehouse_items ADD COLUMN area_id INTEGER DEFAULT NULL`,
        `ALTER TABLE warehouse_items ADD COLUMN condition TEXT NOT NULL DEFAULT 'new'`,
        `ALTER TABLE warehouse_areas ADD COLUMN image TEXT DEFAULT ''`,
        `ALTER TABLE departments ADD COLUMN description TEXT DEFAULT ''`,
        `ALTER TABLE departments ADD COLUMN image TEXT DEFAULT ''`,
        `ALTER TABLE department_items ADD COLUMN receipt_date TEXT DEFAULT ''`,
        `ALTER TABLE department_items ADD COLUMN purpose TEXT DEFAULT ''`,
        `ALTER TABLE lockers ADD COLUMN description TEXT DEFAULT ''`,
        `ALTER TABLE lockers ADD COLUMN image TEXT DEFAULT ''`,
        `ALTER TABLE covenant_history ADD COLUMN start_date TEXT DEFAULT ''`,
        `ALTER TABLE covenant_history ADD COLUMN end_date TEXT DEFAULT ''`,
        `ALTER TABLE covenant_history ADD COLUMN condition TEXT DEFAULT ''`,
        `ALTER TABLE covenant_history ADD COLUMN condition_notes TEXT DEFAULT ''`,
        `ALTER TABLE covenant_history ADD COLUMN return_condition TEXT DEFAULT ''`,
        `ALTER TABLE covenant_history ADD COLUMN return_notes TEXT DEFAULT ''`,
        `ALTER TABLE covenant_history ADD COLUMN entity_type TEXT NOT NULL DEFAULT 'item'`,
        `ALTER TABLE covenant_history ADD COLUMN to_department_id INTEGER DEFAULT NULL`,
        `ALTER TABLE covenant_history ADD COLUMN from_department_id INTEGER DEFAULT NULL`,
        // Schema v5: condition on department-level items + equipment, mirroring warehouse_items.
        `ALTER TABLE department_items ADD COLUMN condition TEXT NOT NULL DEFAULT 'new'`,
        `ALTER TABLE department_equipment ADD COLUMN condition TEXT NOT NULL DEFAULT 'new'`,
        // Schema v7: expected return date, editable from the employee's Custody Items tab.
        `ALTER TABLE department_items ADD COLUMN end_date TEXT DEFAULT ''`,
        `ALTER TABLE department_equipment ADD COLUMN end_date TEXT DEFAULT ''`,
        // Schema v8: qty on temporary (tag-only locker/warehouse) custody entries, so
        // they can carry the same full field set as a real transfer — informational
        // only, doesn't move stock (unlike department_items.qty).
        `ALTER TABLE covenant_history ADD COLUMN qty INTEGER DEFAULT NULL`,
        // Schema v10: qty_log also records new and deleted items, and where each one was.
        `ALTER TABLE qty_log ADD COLUMN action TEXT NOT NULL DEFAULT 'adjust'`,
        `ALTER TABLE qty_log ADD COLUMN place_type TEXT DEFAULT ''`,
        `ALTER TABLE qty_log ADD COLUMN place_id INTEGER DEFAULT NULL`,
        `ALTER TABLE qty_log ADD COLUMN place_name TEXT DEFAULT ''`,
        `ALTER TABLE qty_log ADD COLUMN holder_name TEXT DEFAULT ''`,
        // Schema v11: stock taken out that will be brought back, and how much has been.
        `ALTER TABLE qty_log ADD COLUMN returnable INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE qty_log ADD COLUMN returned INTEGER NOT NULL DEFAULT 0`,
        // Schema v11: pieces whose condition differs from the item's (lib/pieces.js).
        // Locker items get a general condition too, empty until someone sets it.
        `ALTER TABLE items ADD COLUMN condition TEXT DEFAULT ''`,
        `ALTER TABLE items ADD COLUMN conditions TEXT DEFAULT ''`,
        `ALTER TABLE warehouse_items ADD COLUMN conditions TEXT DEFAULT ''`,
        `ALTER TABLE department_items ADD COLUMN conditions TEXT DEFAULT ''`,
        `ALTER TABLE department_equipment ADD COLUMN conditions TEXT DEFAULT ''`,
    ];
    for (const sql of migrations) {
        try { await client.execute(sql); } catch (e) { /* column exists */ }
    }

    // Migration: relax NOT NULL on covenant_history.to_employee_id (recreate table once)
    try {
        const info = await client.execute("PRAGMA table_info(covenant_history)");
        const toEmpRow = info.rows.find(r => r.name === 'to_employee_id');
        if (toEmpRow && Number(toEmpRow.notnull) === 1) {
            await client.batch([
                `CREATE TABLE covenant_history__new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    entity_type TEXT NOT NULL DEFAULT 'item',
                    item_id INTEGER NOT NULL,
                    from_employee_id INTEGER DEFAULT NULL,
                    from_department_id INTEGER DEFAULT NULL,
                    to_employee_id INTEGER DEFAULT NULL,
                    to_department_id INTEGER DEFAULT NULL,
                    transfer_date TEXT NOT NULL,
                    start_date TEXT DEFAULT '',
                    end_date TEXT DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'active',
                    condition TEXT DEFAULT '',
                    condition_notes TEXT DEFAULT '',
                    return_condition TEXT DEFAULT '',
                    return_notes TEXT DEFAULT '',
                    notes TEXT DEFAULT '',
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )`,
                `INSERT INTO covenant_history__new
                    (id, entity_type, item_id, from_employee_id, from_department_id, to_employee_id, to_department_id, transfer_date, start_date, end_date, status, condition, condition_notes, return_condition, return_notes, notes, created_at)
                 SELECT id, COALESCE(entity_type,'item'), item_id, from_employee_id, NULL, to_employee_id, NULL, transfer_date, COALESCE(start_date,''), COALESCE(end_date,''), status, COALESCE(condition,''), COALESCE(condition_notes,''), COALESCE(return_condition,''), COALESCE(return_notes,''), COALESCE(notes,''), created_at
                 FROM covenant_history`,
                `DROP TABLE covenant_history`,
                `ALTER TABLE covenant_history__new RENAME TO covenant_history`
            ], 'write');
        }
    } catch (e) { /* ignore */ }

    // Migration: relax NOT NULL on department_items/department_equipment.department_id
    // — custody can now land on an employee with no department, so the item's
    // department becomes optional rather than always inherited from the employee.
    for (const table of ['department_items', 'department_equipment']) {
        try {
            const info = await client.execute(`PRAGMA table_info(${table})`);
            const deptRow = info.rows.find(r => r.name === 'department_id');
            if (deptRow && Number(deptRow.notnull) === 1) {
                await client.batch([
                    `CREATE TABLE ${table}__new (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        department_id INTEGER DEFAULT NULL,
                        employee_id INTEGER DEFAULT NULL,
                        name TEXT NOT NULL,
                        description TEXT DEFAULT '',
                        qty INTEGER NOT NULL DEFAULT 1,
                        image TEXT DEFAULT '',
                        receipt_date TEXT DEFAULT '',
                        end_date TEXT DEFAULT '',
                        purpose TEXT DEFAULT '',
                        condition TEXT NOT NULL DEFAULT 'new',
                        conditions TEXT DEFAULT '',
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE,
                        FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL
                    )`,
                    `INSERT INTO ${table}__new
                        (id, department_id, employee_id, name, description, qty, image, receipt_date, end_date, purpose, condition, conditions, created_at)
                     SELECT id, department_id, employee_id, name, COALESCE(description,''), qty, COALESCE(image,''), COALESCE(receipt_date,''), COALESCE(end_date,''), COALESCE(purpose,''), COALESCE(condition,'new'), COALESCE(conditions,''), created_at
                     FROM ${table}`,
                    `DROP TABLE ${table}`,
                    `ALTER TABLE ${table}__new RENAME TO ${table}`
                ], 'write');
            }
        } catch (e) { /* ignore */ }
    }

    const result = await client.execute('SELECT COUNT(*) as c FROM lockers');
    if (Number(result.rows[0].c) === 0) {
        const numbers = [12,13,14,15,16,17,18,19,22,23,24,25,26,27,28,29,32,33,34,35,36,37,38,39];
        const stmts = numbers.map((num, idx) => ({
            sql: 'INSERT INTO lockers (id, name, min_stock, position) VALUES (?, ?, ?, ?)',
            args: [num, '', 5, idx]
        }));
        await client.batch(stmts, 'write');
    }

    // Indexes on hot columns (additive, safe; IF NOT EXISTS is idempotent).
    await client.batch([
        `CREATE INDEX IF NOT EXISTS idx_items_locker_id               ON items(locker_id)`,
        `CREATE INDEX IF NOT EXISTS idx_warehouse_items_zone_id       ON warehouse_items(zone_id)`,
        `CREATE INDEX IF NOT EXISTS idx_warehouse_items_area_id       ON warehouse_items(area_id)`,
        `CREATE INDEX IF NOT EXISTS idx_warehouse_items_condition     ON warehouse_items(condition)`,
        `CREATE INDEX IF NOT EXISTS idx_warehouse_areas_zone_id       ON warehouse_areas(zone_id)`,
        `CREATE INDEX IF NOT EXISTS idx_department_lockers_locker_id  ON department_lockers(locker_id)`,
        `CREATE INDEX IF NOT EXISTS idx_employees_department_id       ON employees(department_id)`,
        `CREATE INDEX IF NOT EXISTS idx_department_items_dept         ON department_items(department_id)`,
        `CREATE INDEX IF NOT EXISTS idx_department_items_employee     ON department_items(employee_id)`,
        `CREATE INDEX IF NOT EXISTS idx_department_equipment_dept     ON department_equipment(department_id)`,
        `CREATE INDEX IF NOT EXISTS idx_department_equipment_employee ON department_equipment(employee_id)`,
        `CREATE INDEX IF NOT EXISTS idx_department_items_condition     ON department_items(condition)`,
        `CREATE INDEX IF NOT EXISTS idx_department_equipment_condition ON department_equipment(condition)`,
        `CREATE INDEX IF NOT EXISTS idx_covenant_item_entity          ON covenant_history(item_id, entity_type)`,
        `CREATE INDEX IF NOT EXISTS idx_covenant_to_employee          ON covenant_history(to_employee_id)`,
        `CREATE INDEX IF NOT EXISTS idx_covenant_from_employee        ON covenant_history(from_employee_id)`,
        `CREATE INDEX IF NOT EXISTS idx_covenant_to_department        ON covenant_history(to_department_id)`,
        `CREATE INDEX IF NOT EXISTS idx_covenant_status               ON covenant_history(status)`,
        `CREATE INDEX IF NOT EXISTS idx_resp_hist_dept                ON responsibility_history(department_id)`,
        `CREATE INDEX IF NOT EXISTS idx_resp_hist_employee            ON responsibility_history(employee_id)`,
        `CREATE INDEX IF NOT EXISTS idx_users_username                ON users(username)`,
        `CREATE INDEX IF NOT EXISTS idx_users_employee_id             ON users(employee_id)`,
        `CREATE INDEX IF NOT EXISTS idx_qty_log_item                  ON qty_log(entity_type, item_id)`,
        `CREATE INDEX IF NOT EXISTS idx_qty_log_created_at            ON qty_log(created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_qty_log_returnable            ON qty_log(created_at) WHERE returnable = 1`,
    ], 'write');

    // Changes logged before v10 get the place their item is in now, if it still exists.
    await client.batch(['locker_item', 'warehouse_item', 'item', 'equipment', 'custody'].map(entity => {
        const e = ENTITIES[entity];
        return `UPDATE qty_log SET (place_type, place_id, place_name, holder_name) =
                    (SELECT ${e.place.type}, ${e.place.id}, ${e.place.name}, ${e.place.holder} FROM ${e.from} WHERE t.id = qty_log.item_id)
                WHERE entity_type = '${entity}' AND COALESCE(place_type, '') = '' AND item_id IN (SELECT id FROM ${e.table})`;
    }), 'write');

    await client.execute({ sql: `INSERT OR IGNORE INTO schema_version (version) VALUES (?)`, args: [SCHEMA_VERSION] });
}

module.exports = { client, ensureTables };
