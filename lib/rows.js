// Each call to the database is a network round trip, so these do their work in one.

// Inserts and returns the created row. Column names come from code, never from the request.
async function insertRow(db, table, fields) {
    const keys = Object.keys(fields);
    const r = await db.execute({
        sql: `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING *`,
        args: keys.map(k => fields[k])
    });
    return r.rows[0];
}

// Updates only the fields that are not undefined and returns the fresh row (undefined if missing).
async function patchRow(db, table, id, fields) {
    const keys = Object.keys(fields).filter(k => fields[k] !== undefined);
    const select = { sql: `SELECT * FROM ${table} WHERE id = ?`, args: [id] };
    if (!keys.length) return (await db.execute(select)).rows[0];
    const r = await db.batch([
        { sql: `UPDATE ${table} SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`, args: [...keys.map(k => fields[k]), id] },
        select,
    ], 'write');
    return r[1].rows[0];
}

const trimmed = (v) => (v === undefined ? undefined : String(v).trim());

module.exports = { insertRow, patchRow, trimmed };
