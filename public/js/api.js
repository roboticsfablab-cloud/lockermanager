function _handleUnauthorized(res) {
    if (res.status === 401 && location.pathname !== '/login' && !location.pathname.endsWith('/login.html')) {
        location.href = '/login';
        throw new Error('Not authenticated');
    }
}

// ---- Read cache -------------------------------------------------------------
// Pages show the last known data at once, then check with the server in the
// background; API.onFresh(url) is called only when the answer really changed.
// Anything the user changes empties the cache first, so a read that follows a
// change always comes from the server.
const CACHEABLE = /^\/(lockers|warehouse|departments|employees)(\/\d+)?$|^\/warehouse\/\d+\/areas$|^\/(users|alerts|alerts\/summary|departments\/all-items|employees\/custody-items)$/;
const FRESH_MS = 3000;
const _cache = new Map();     // url -> { text, at }
const _inflight = new Map();  // url -> Promise<text>
let _epoch = 0;

function _dropCache() { _epoch++; _cache.clear(); _inflight.clear(); }

async function _send(url, opts, fallbackMessage) {
    const res = await fetch('/api' + url, Object.assign({ credentials: 'same-origin' }, opts));
    _handleUnauthorized(res);
    const text = await res.text();
    if (!res.ok) {
        let message;
        try { message = JSON.parse(text).error; } catch (e) { /* not JSON */ }
        throw new Error(message || fallbackMessage);
    }
    return text;
}

function _load(url) {
    if (_inflight.has(url)) return _inflight.get(url);
    const epoch = _epoch;
    const early = window.__EARLY__ && window.__EARLY__[url];
    if (early) delete window.__EARLY__[url];
    const p = (async () => {
        const text = (early && await early) || await _send(url, { method: 'GET' }, 'Request failed');
        if (epoch === _epoch) {
            const old = _cache.get(url);
            _cache.set(url, { text, at: Date.now() });
            if (old && old.text !== text && API.onFresh) API.onFresh(url);
        }
        return text;
    })().finally(() => { if (_inflight.get(url) === p) _inflight.delete(url); });
    _inflight.set(url, p);
    return p;
}

const API = {
    onFresh: null,
    has(url) { return _cache.has(url); },
    prefetch(url) {
        const hit = _cache.get(url);
        if (!hit || Date.now() - hit.at > FRESH_MS) _load(url).catch(() => {});
    },

    async request(method, url, body) {
        if (method === 'GET') {
            if (!CACHEABLE.test(url)) return JSON.parse(await _send(url, { method }, 'Request failed'));
            const hit = _cache.get(url);
            if (hit) this.prefetch(url);
            // Parsed on every call: pages edit the objects they are given.
            return JSON.parse(hit ? hit.text : await _load(url));
        }
        return this._change(url, {
            method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
        }, 'Request failed');
    },
    async upload(url, file) {
        const form = new FormData();
        form.append('image', file);
        return this._change(url, { method: 'POST', body: form }, 'Upload failed');
    },
    async _change(url, opts, fallbackMessage) {
        _dropCache();
        try { return JSON.parse(await _send(url, opts, fallbackMessage)); }
        finally { _dropCache(); }
    },

    // Auth
    me()                 { return this.request('GET', '/auth/me'); },
    logout()             { return this.request('POST', '/auth/logout'); },
    changeOwnPassword(current_password, new_password) { return this.request('PUT', '/auth/password', { current_password, new_password }); },

    // Users (manager only)
    getUsers()                          { return this.request('GET', '/users'); },
    createUser(data)                    { return this.request('POST', '/users', data); },
    updateUser(id, data)                { return this.request('PUT', '/users/' + id, data); },
    resetUserPassword(id, password)     { return this.request('POST', '/users/' + id + '/password', { password }); },
    deleteUser(id)                      { return this.request('DELETE', '/users/' + id); },

    // Lockers
    getLockers()           { return this.request('GET', '/lockers'); },
    getLocker(id)          { return this.request('GET', '/lockers/' + id); },
    createLocker(data)     { return this.request('POST', '/lockers', data); },
    updateLocker(id, data) { return this.request('PUT', '/lockers/' + id, data); },
    deleteLocker(id, why)       { return this.request('DELETE', '/lockers/' + id, why); },
    uploadLockerImage(id, f) { return this.upload('/lockers/' + id + '/image', f); },

    // Items
    getAllItems()           { return this.request('GET', '/items'); },
    getItem(id)             { return this.request('GET', '/items/' + id); },
    addItem(lid, data)     { return this.request('POST', '/items/locker/' + lid, data); },
    updateItem(id, data)   { return this.request('PUT', '/items/' + id, data); },
    changeQty(id, delta)   { return this.request('PATCH', '/items/' + id + '/qty', { delta }); },
    moveItem(id, lockerId) { return this.request('PATCH', '/items/' + id + '/move', { locker_id: lockerId }); },
    deleteItem(id, why)         { return this.request('DELETE', '/items/' + id, why); },
    uploadImage(id, file)  { return this.upload('/items/' + id + '/image', file); },

    // Quantity changes (entity: locker_item | warehouse_item | item | equipment | custody)
    getQtyLog(entity, id)       { return this.request('GET', '/qty/' + entity + '/' + id); },
    getConsumption(from, to)    { return this.request('GET', '/reports/consumption?from=' + from + '&to=' + to); },
    returnLoan(id, data)        { return this.request('POST', '/reports/loans/' + id + '/return', data); },
    keepLoan(id)                { return this.request('POST', '/reports/loans/' + id + '/keep'); },
    adjustQty(entity, id, data) { return this.request('POST', '/qty/' + entity + '/' + id, data); },

    // Alerts
    getAlerts()            { return this.request('GET', '/alerts'); },
    getAlertSummary()      { return this.request('GET', '/alerts/summary'); },

    // Search
    search(q)              { return this.request('GET', '/search?q=' + encodeURIComponent(q)); },

    // Warehouse Zones
    getZones()             { return this.request('GET', '/warehouse'); },
    getZone(id)            { return this.request('GET', '/warehouse/' + id); },
    createZone(data)       { return this.request('POST', '/warehouse', data); },
    updateZone(id, data)   { return this.request('PUT', '/warehouse/' + id, data); },
    deleteZone(id, why)         { return this.request('DELETE', '/warehouse/' + id, why); },
    uploadZoneImage(id, f) { return this.upload('/warehouse/' + id + '/image', f); },

    // Warehouse Areas
    getAreas(zoneId)         { return this.request('GET', '/warehouse/' + zoneId + '/areas'); },
    createArea(zoneId, data) { return this.request('POST', '/warehouse/' + zoneId + '/areas', data); },
    updateArea(id, data)     { return this.request('PUT', '/warehouse/areas/' + id, data); },
    deleteArea(id)           { return this.request('DELETE', '/warehouse/areas/' + id); },
    uploadAreaImage(id, f)   { return this.upload('/warehouse/areas/' + id + '/image', f); },

    // Warehouse Items
    getWarehouseItem(id)   { return this.request('GET', '/warehouse/items/' + id); },
    addZoneItem(zid, data) { return this.request('POST', '/warehouse/' + zid + '/items', data); },
    updateZoneItem(id, d)  { return this.request('PUT', '/warehouse/items/' + id, d); },
    deleteZoneItem(id, why)     { return this.request('DELETE', '/warehouse/items/' + id, why); },
    transferZoneItem(id, data) { return this.request('PATCH', '/warehouse/items/' + id + '/transfer', data); },
    uploadZoneItemImage(id, file) { return this.upload('/warehouse/items/' + id + '/image', file); },

    // Bulk transfer (warehouse zone or area as the source)
    transferZoneBulk(zoneId, data) { return this.request('POST', '/warehouse/zones/' + zoneId + '/transfer', data); },
    transferAreaBulk(areaId, data) { return this.request('POST', '/warehouse/areas/' + areaId + '/transfer', data); },

    // Departments
    getDepartments()         { return this.request('GET', '/departments'); },
    getDepartment(id)        { return this.request('GET', '/departments/' + id); },
    createDepartment(data)   { return this.request('POST', '/departments', data); },
    updateDepartment(id, d)  { return this.request('PUT', '/departments/' + id, d); },
    getAllDeptItems()        { return this.request('GET', '/departments/all-items'); },
    deleteDepartment(id, why)     { return this.request('DELETE', '/departments/' + id, why); },
    uploadDeptImage(id, f)   { return this.upload('/departments/' + id + '/image', f); },

    // Department Items (العهدة)
    getDeptItems(did)             { return this.request('GET', '/departments/' + did + '/items'); },
    addDeptItem(did, data)        { return this.request('POST', '/departments/' + did + '/items', data); },
    updateDeptItem(id, data)      { return this.request('PUT', '/departments/items/' + id, data); },
    deleteDeptItem(id, why)            { return this.request('DELETE', '/departments/items/' + id, why); },
    uploadDeptItemImage(id, file) { return this.upload('/departments/items/' + id + '/image', file); },
    moveDeptItem(id, data) { return this.request('POST', '/departments/items/' + id + '/move-custody', data); },

    // Covenant History
    getCovenantHistory(itemId)          { return this.request('GET', '/departments/items/' + itemId + '/covenant'); },
    addCovenantHistory(itemId, data)    { return this.request('POST', '/departments/items/' + itemId + '/covenant', data); },
    updateCovenantHistory(id, data)     { return this.request('PUT', '/departments/covenant/' + id, data); },
    deleteCovenantHistory(id)           { return this.request('DELETE', '/departments/covenant/' + id); },
    returnCustody(itemId, data)         { return this.request('POST', '/departments/items/' + itemId + '/return-custody', data || {}); },

    // Department Equipment (separate from Items)
    getDeptEquipment(did)               { return this.request('GET', '/departments/' + did + '/equipment'); },
    addDeptEquipment(did, data)         { return this.request('POST', '/departments/' + did + '/equipment', data); },
    updateDeptEquipment(id, data)       { return this.request('PUT', '/departments/equipment/' + id, data); },
    deleteDeptEquipment(id, why)             { return this.request('DELETE', '/departments/equipment/' + id, why); },
    uploadDeptEquipmentImage(id, file)  { return this.upload('/departments/equipment/' + id + '/image', file); },
    getEquipmentCovenant(id)            { return this.request('GET', '/departments/equipment/' + id + '/covenant'); },
    addEquipmentCovenant(id, data)      { return this.request('POST', '/departments/equipment/' + id + '/covenant', data); },
    returnEquipmentCustody(id, data)    { return this.request('POST', '/departments/equipment/' + id + '/return-custody', data || {}); },
    moveDeptEquipment(id, data) { return this.request('POST', '/departments/equipment/' + id + '/move-custody', data); },

    // Department transfer (move row to another dept and/or swap items↔equipment list type)
    transferDeptItem(itemId, data)      { return this.request('POST', '/departments/items/' + itemId + '/transfer-record', data); },
    transferDeptEquipment(eqId, data)   { return this.request('POST', '/departments/equipment/' + eqId + '/transfer-record', data); },

    // Responsibility History
    getDeptHistory(did)           { return this.request('GET', '/departments/' + did + '/history'); },
    addDeptHistory(did, data)     { return this.request('POST', '/departments/' + did + '/history', data); },
    updateDeptHistory(id, data)   { return this.request('PUT', '/departments/history/' + id, data); },
    deleteDeptHistory(id)         { return this.request('DELETE', '/departments/history/' + id); },

    // Employees
    getEmployees()              { return this.request('GET', '/employees'); },
    getEmployee(id)             { return this.request('GET', '/employees/' + id); },
    createEmployee(data)        { return this.request('POST', '/employees', data); },
    updateEmployee(id, data)    { return this.request('PUT', '/employees/' + id, data); },
    getAllCustodyItems()        { return this.request('GET', '/employees/custody-items'); },
    deleteEmployee(id)          { return this.request('DELETE', '/employees/' + id); },
    uploadEmployeePhoto(id, f)  { return this.upload('/employees/' + id + '/photo', f); },
    addEmployeeItem(id, data)   { return this.request('POST', '/employees/' + id + '/items', data); },

    // Locker item custody
    getLockerItemCustody(id)          { return this.request('GET', '/items/' + id + '/custody'); },
    addLockerItemCustody(id, data)    { return this.request('POST', '/items/' + id + '/custody', data); },
    returnLockerItemCustody(id, data) { return this.request('POST', '/items/' + id + '/custody/return', data); },
    updateLockerItemCustody(id, data) { return this.request('PATCH', '/items/' + id + '/custody', data); },
    returnLockerItemCustodyTo(id, data) { return this.request('POST', '/items/' + id + '/custody/return-to', data); },

    // Warehouse item custody
    getWarehouseItemCustody(id)          { return this.request('GET', '/warehouse/items/' + id + '/custody'); },
    addWarehouseItemCustody(id, data)    { return this.request('POST', '/warehouse/items/' + id + '/custody', data); },
    returnWarehouseItemCustody(id, data) { return this.request('POST', '/warehouse/items/' + id + '/custody/return', data); },
    updateWarehouseItemCustody(id, data) { return this.request('PATCH', '/warehouse/items/' + id + '/custody', data); },
    returnWarehouseItemCustodyTo(id, data) { return this.request('POST', '/warehouse/items/' + id + '/custody/return-to', data); },
};
