'use strict';
/**
 * Value Tables and Search Helps (design v2) - validations and actions.
 *
 *  ValueTables        header: technical names of Field1-5
 *  ValueTableEntries  the values; unique key = all fields that have a technical name
 *  SearchHelps        how a screen field uses a value table (saved through SaveSearchHelp)
 *  SearchHelpFields   up to 5 rows per search help: description, import, export, reference screen field
 */
const cds = require('@sap/cds');

const T = {
    VT: 'mdm.portal.ValueTable', VE: 'mdm.portal.ValueTableEntry',
    SH: 'mdm.portal.SearchHelp', SHF: 'mdm.portal.SearchHelpField',
    FM: 'mdm.portal.FieldMaster', GC: 'mdm.portal.GridColumn'
};
const FIELDS = ['field1', 'field2', 'field3', 'field4', 'field5'];
const clean = (v, n) => {
    if (v === null || v === undefined) { return null; }
    const s = String(v).trim();
    return s === '' ? null : (n ? s.slice(0, n + 1) : s);   // one char more than allowed so a too-long value is still detected
};
const techNames = (vt) => FIELDS.map((f, i) => vt['field' + (i + 1) + '_tech_name']);
const techCount = (vt) => techNames(vt).filter(Boolean).length;

// ── Change History (AuditLog) ─────────────────────────────────────────
// Written in the request's own transaction, so a change that is rolled back leaves no log row.
// Keys of before/after are the readable names shown on the Change History tab.
const audit = async (tx, req, name, key, action, before, after) => {
    try {
        await tx.run(INSERT.into('mdm.portal.AuditLog').entries({
            audit_id: cds.utils.uuid(), entity_name: name, entity_key: key, action,
            actor: (req.user && req.user.id) || 'system', acted_at: new Date(),
            before_value: before ? JSON.stringify(before) : null,
            after_value: after ? JSON.stringify(after) : null
        }));
    } catch (e) { console.error(`[audit] ${name} ${key}:`, e.message); }
};
// "1000 / 10 / 00": the key fields of a value, for the log
const valueKey = (e) => FIELDS.map(f => e[f]).filter(v => v !== null && v !== undefined && v !== '').join(' / ') || '(empty key)';
// search help header and fields as one flat object
async function shSnapshot(tx, id) {
    const h = await tx.run(SELECT.one.from(T.SH).where({ search_help_id: id }));
    if (!h) { return null; }
    const o = { 'Description': h.description, 'Reference Data Table': h.value_table_value_table_id, 'Active': h.is_active !== false };
    const aF = await tx.run(SELECT.from(T.SHF).where({ search_help_search_help_id: id }).orderBy('position'));
    aF.forEach(f => {
        const p = `Field ${f.position} (${f.technical_name})`;
        o[`${p} Description`] = f.description;
        o[`${p} Import`] = !!f.is_import;
        o[`${p} Export`] = !!f.is_export;
        o[`${p} Ref Screen Field`] = f.ref_field_field_id;
    });
    return o;
}
const lim = [40, 40, 40, 40, 40];

// One-time rename of value table IDs (VH### / VT###) -> RD#### (value table, its values and the search helps that use it).
const rdId = (digits) => 'RD' + String(parseInt(digits, 10)).padStart(4, '0');
async function renameLegacyIds() {
    const db = cds.db;
    if (!db) { return; }
    const rows = await db.run(SELECT.from(T.VT).columns('value_table_id'));
    const have = new Set(rows.map(r => r.value_table_id));
    for (const { value_table_id: old } of rows) {
        const m = /^(?:VH|VT)(\d+)$/.exec(old);
        if (!m) { continue; }
        const id = rdId(m[1]);
        if (have.has(id)) { continue; }
        await db.tx(async (tx) => {
            await tx.run(UPDATE(T.VT).set({ value_table_id: id }).where({ value_table_id: old }));
            await tx.run(UPDATE(T.VE).set({ value_table_value_table_id: id }).where({ value_table_value_table_id: old }));
            await tx.run(UPDATE(T.SH).set({ value_table_value_table_id: id }).where({ value_table_value_table_id: old }));
        });
        have.add(id);
    }
    // search help IDs: SH### -> SH#### (same four digits as the other IDs), with everything that points at them
    const shRows = await db.run(SELECT.from(T.SH).columns('search_help_id'));
    const shHave = new Set(shRows.map(r => r.search_help_id));
    for (const { search_help_id: old } of shRows) {
        const m = /^SH(\d{1,3})$/.exec(old);
        if (!m) { continue; }
        const id = 'SH' + String(parseInt(m[1], 10)).padStart(4, '0');
        if (shHave.has(id)) { continue; }
        await db.tx(async (tx) => {
            await tx.run(UPDATE(T.SH).set({ search_help_id: id }).where({ search_help_id: old }));
            await tx.run(UPDATE(T.SHF).set({ search_help_search_help_id: id }).where({ search_help_search_help_id: old }));
            await tx.run(UPDATE(T.FM).set({ search_help_search_help_id: id }).where({ search_help_search_help_id: old }));
            await tx.run(UPDATE(T.GC).set({ search_help_search_help_id: id }).where({ search_help_search_help_id: old }));
            await tx.run(UPDATE('mdm.portal.AuditLog').set({ entity_key: id }).where({ entity_name: 'SearchHelp', entity_key: old }));
        });
        shHave.add(id);
    }
}

module.exports = function registerValueTables(srv) {
    cds.once('served', () => renameLegacyIds().catch(e => console.error('[MDM] value table ID rename failed:', e.message)));

    const first = (a) => (Array.isArray(a) ? a : [a]);

    // ── ID generation: RD0001 / SH0001 — reuses gaps (deleted IDs) ─────
    const RD_FORMAT = /^RD\d{4}$/;    // an ID given for a new reference data table
    async function nextId(tx, table, key, prefix, extra) {
        const rows = await tx.run(SELECT.from(table).columns(key));
        const re = new RegExp('^' + prefix + '(\\d+)$');
        const used = new Set();
        rows.concat(extra || []).forEach(r => {
            const m = re.exec(typeof r === 'string' ? r : r[key]);
            if (m) { used.add(parseInt(m[1], 10)); }
        });
        // Find the first gap starting from 1
        let n = 1;
        while (used.has(n)) { n++; }
        return prefix + String(n).padStart(4, '0');
    }

    // ── value table header rules ───────────────────────────────────────
    function validateHeader(vt) {
        const names = techNames(vt);
        for (let i = 1; i < 5; i++) {
            if (names[i] && !names[i - 1]) { return `Field ${i + 1} has a technical name but Field ${i} has none. Fill the fields from Field 1 upwards.`; }
        }
        if (!names.some(Boolean)) { return 'Define at least one field (Field 1 technical name).'; }
        if (!clean(vt.description)) { return 'Description is mandatory.'; }
        return null;
    }
    const normHeader = (o) => {
        ['field1_tech_name', 'field2_tech_name', 'field3_tech_name', 'field4_tech_name', 'field5_tech_name'].forEach(f => {
            if (f in o) { const v = clean(o[f], 30); o[f] = v ? v.toUpperCase().slice(0, 30) : null; }
        });
        ['field1_desc', 'field2_desc', 'field3_desc', 'field4_desc', 'field5_desc'].forEach((f, i) => {
            if (f in o) { const v = clean(o[f], 60); o[f] = v && v.slice(0, 60); if (o['field' + (i + 1) + '_tech_name'] === null) { o[f] = null; } }
        });
        if ('description' in o) { o.description = clean(o.description, 100) && clean(o.description, 100).slice(0, 100); }
        if ('backend_table' in o) { const v = clean(o.backend_table, 60); o.backend_table = v && v.slice(0, 60); }
    };

    // ── entry rules ────────────────────────────────────────────────────
    // Returns an error text or null. `e` holds field1..4 / text.
    function checkEntry(vt, e) {
        const names = techNames(vt);
        for (let i = 0; i < 5; i++) {
            const v = e['field' + (i + 1)];
            if (names[i] && !v) { return `Field ${i + 1} (${names[i]}) is mandatory.`; }
            if (!names[i] && v) { return `Field ${i + 1} has no technical name in value table ${vt.value_table_id}. Name it in the file header, for example Field${i + 1} (VKORG).`; }
            if (v && String(v).length > lim[i]) { return `Field ${i + 1} is longer than ${lim[i]} characters.`; }
        }
        if (e.text && String(e.text).length > 120) { return 'Text is longer than 120 characters.'; }
        return null;
    }
    const normEntry = (o) => {
        FIELDS.forEach((f, i) => { if (f in o) { o[f] = clean(o[f], lim[i]); } });
        if ('text' in o) { o.text = clean(o.text, 120); }
    };
    const keyFields = (vt) => FIELDS.filter((f, i) => vt['field' + (i + 1) + '_tech_name']);
    const keyOf = (vt, e) => keyFields(vt).map(f => e[f] === null || e[f] === undefined ? '' : String(e[f])).join('\u0001');
    const keyText = (vt, e) => keyFields(vt).map(f => e[f]).join(' / ');

    // IDs used to start with VH / VT; an old ID in a file or a link still finds the reference data table
    const vtAlias = (id) => (typeof id === 'string' ? id.replace(/^(?:VH|VT)(\d+)$/i, (x, d) => rdId(d)) : id);

    async function loadVt(tx, id) {
        if (!id) { return null; }
        return (await tx.run(SELECT.one.from(T.VT).where({ value_table_id: id })))
            || (vtAlias(id) !== id ? tx.run(SELECT.one.from(T.VT).where({ value_table_id: vtAlias(id).toUpperCase() })) : null);
    }

    // ── ValueTables ────────────────────────────────────────────────────
    srv.before('CREATE', 'ValueTables', async (req) => {
        const o = req.data;
        normHeader(o);
        const err = validateHeader(o);
        if (err) { return req.reject(400, err); }
        if (o.value_table_id) {
            o.value_table_id = String(o.value_table_id).trim().toUpperCase();
            if (!RD_FORMAT.test(o.value_table_id)) { return req.reject(400, `Reference Data Table ID "${o.value_table_id}" must be RD followed by 4 digits, for example RD0001. Leave it empty to have it generated.`); }
            if (await loadVt(cds.tx(req), o.value_table_id)) { return req.reject(409, `Value Table ${o.value_table_id} already exists.`); }
        } else {
            o.value_table_id = await nextId(cds.tx(req), T.VT, 'value_table_id', 'RD');
        }
        if (!o.source) { o.source = 'Manual'; }
        o.is_active = true;    // reference data tables are always active
    });

    srv.before('UPDATE', 'ValueTables', async (req) => {
        const o = req.data;
        if ('is_active' in o) { o.is_active = true; }   // reference data tables are always active
        const tx = cds.tx(req);
        const cur = await loadVt(tx, o.value_table_id);
        if (!cur) { return; }
        normHeader(o);
        const next = Object.assign({}, cur, o);
        const err = validateHeader(next);
        if (err) { return req.reject(400, err); }
        if (o.source && o.source !== cur.source) { return req.reject(400, 'The source of a value table cannot be changed.'); }

        const m = await removalBlock(tx, cur, techNames(next));
        if (m) { return req.reject(409, m); }
    });

    // A field that is removed from a value table must hold no values and be unused by search helps.
    // Returns the reason as text, or null.
    async function removalBlock(tx, cur, namesNext) {
        const namesNow = techNames(cur);
        for (let i = 0; i < 5; i++) {
            // a field is removed, or another field takes its place (fields moved up after a removal)
            if (namesNow[i] && namesNext[i] !== namesNow[i]) {
                const cnt = await tx.run(SELECT.one.from(T.VE).columns('count(*) as n')
                    .where({ value_table_value_table_id: cur.value_table_id, [`field${i + 1}`]: { '!=': null } }));
                if (cnt && cnt.n > 0) { return `Field ${i + 1} (${namesNow[i]}) ${namesNext[i] ? 'would change to ' + namesNext[i] + ' but' : 'is removed but'} still holds values in ${cnt.n} entr${cnt.n === 1 ? 'y' : 'ies'}; remove them first.`; }
                const aShOfVt = (await tx.run(SELECT.from(T.SH).columns('search_help_id')
                    .where({ value_table_value_table_id: cur.value_table_id }))).map(r => r.search_help_id);
                const used = aShOfVt.length ? await tx.run(SELECT.from(T.SHF).columns('search_help_search_help_id', 'is_import', 'is_export')
                    .where({ position: i + 1, search_help_search_help_id: { in: aShOfVt } })) : [];
                const inUse = used.filter(r => r.is_import || r.is_export);
                if (inUse.length) { return `Field ${i + 1} (${namesNow[i]}) is used by search help ${[...new Set(inUse.map(r => r.search_help_search_help_id))].join(', ')}. Change the search help first.`; }
            }
        }
        return null;
    }

    // Search help rows carry a copy of the technical name
    async function syncShNames(tx, vtId) {
        const vt = await loadVt(tx, vtId);
        if (!vt) { return; }
        const aSh = await tx.run(SELECT.from(T.SH).columns('search_help_id').where({ value_table_value_table_id: vt.value_table_id }));
        const names = techNames(vt);
        for (const sh of aSh) {
            for (let i = 0; i < 5; i++) {
                const key = { search_help_search_help_id: sh.search_help_id, position: i + 1 };
                const row = await tx.run(SELECT.one.from(T.SHF).where(key));
                if (names[i] && row) {
                    if (row.technical_name !== names[i]) { await tx.run(UPDATE(T.SHF).set({ technical_name: names[i] }).where(key)); }
                } else if (names[i] && !row) {
                    await tx.run(INSERT.into(T.SHF).entries(Object.assign({}, key, { technical_name: names[i], description: names[i], is_import: false, is_export: false })));
                } else if (!names[i] && row) {
                    await tx.run(DELETE.from(T.SHF).where(key));
                }
            }
        }
    }

    srv.after('UPDATE', 'ValueTables', async (_, req) => {
        const o = req.data;
        if (!o || !o.value_table_id) { return; }
        await syncShNames(cds.tx(req), o.value_table_id);
    });

    srv.before('DELETE', 'ValueTables', async (req) => {
        const id = req.data.value_table_id || (req.params && req.params[0] && (req.params[0].value_table_id || req.params[0]));
        if (!id) { return; }
        const aSh = await cds.tx(req).run(SELECT.from(T.SH).columns('search_help_id').where({ value_table_value_table_id: id }));
        if (aSh.length) { return req.reject(409, `Value Table ${id} is used by search help ${aSh.map(s => s.search_help_id).join(', ')}. Delete those first, or deactivate the value table instead.`); }
    });

    // ── ValueTableEntries ──────────────────────────────────────────────
    async function entryContext(req, data) {
        const tx = cds.tx(req);
        let vtId = data.value_table_value_table_id;
        let cur = null;
        if (data.ID) { cur = await tx.run(SELECT.one.from(T.VE).where({ ID: data.ID })); if (cur) { vtId = cur.value_table_value_table_id; } }
        const vt = await loadVt(tx, vtId);
        return { tx, vt, cur };
    }
    // Shared by the CRUD hooks and the SaveValueTableEntry action. Returns an error text or null.
    async function checkEntryWrite(tx, data, vtId) {
        const o = data;
        let cur = null;
        if (o.ID) { cur = await tx.run(SELECT.one.from(T.VE).where({ ID: o.ID })); }
        const vt = await loadVt(tx, (cur && cur.value_table_value_table_id) || vtId);
        if (!vt) { return 'The value table of the entry is missing or unknown.'; }
        if (vt.source === 'SAP') { return `Value table ${vt.value_table_id} is loaded from SAP and is read-only. Use Upload to load values.`; }
        normEntry(o);
        const next = Object.assign({}, cur || {}, o);
        const err = checkEntry(vt, next);
        if (err) { return err; }
        const aSame = await tx.run(SELECT.from(T.VE).columns('ID', 'field1', 'field2', 'field3', 'field4', 'field5').where({ value_table_value_table_id: vt.value_table_id }));
        const k = keyOf(vt, next);
        if (aSame.some(r => r.ID !== next.ID && keyOf(vt, r) === k)) {
            return `An entry with key ${keyText(vt, next)} already exists in ${vt.value_table_id}.`;
        }
        return null;
    }
    srv.before(['CREATE', 'UPDATE'], 'ValueTableEntries', async (req) => {
        const err = await checkEntryWrite(cds.tx(req), req.data, req.data.value_table_value_table_id);
        if (err) { return req.reject(/already exists/.test(err) || /read-only/.test(err) ? 409 : 400, err); }
    });

    // Add / change one value. Used by the Value Table screen so the user gets the rule message directly.
    srv.on('SaveValueTableEntry', async (req) => {
        const d = req.data;
        const tx = cds.tx(req);
        const o = { ID: d.ID || null, field1: d.field1, field2: d.field2, field3: d.field3, field4: d.field4, field5: d.field5, text: d.text, is_active: d.is_active === undefined || d.is_active === null ? true : !!d.is_active };
        if (o.ID) {
            const cur = await tx.run(SELECT.one.from(T.VE).where({ ID: o.ID }));
            if (!cur) { return req.reject(404, 'The value no longer exists.'); }
        }
        const err = await checkEntryWrite(tx, o, d.value_table);
        if (err) { return req.reject(/already exists/.test(err) || /read-only/.test(err) ? 409 : 400, err); }
        if (o.ID) {
            const id = o.ID; delete o.ID;
            const cur = await tx.run(SELECT.one.from(T.VE).where({ ID: id }));
            await tx.run(UPDATE(T.VE).set(o).where({ ID: id }));
            if (cur) {
                const kb = valueKey(cur), ka = valueKey(o);
                await audit(tx, req, 'ValueTable', cur.value_table_value_table_id, 'UPDATE',
                    { [`Value ${kb}`]: cur.text || '', [`Value ${kb} Active`]: cur.is_active !== false },
                    { [`Value ${ka}`]: o.text || '', [`Value ${ka} Active`]: o.is_active !== false });
            }
            return { ID: id };
        }
        o.ID = cds.utils.uuid(); o.value_table_value_table_id = d.value_table;
        await tx.run(INSERT.into(T.VE).entries(o));
        await audit(tx, req, 'ValueTable', d.value_table, 'UPDATE', null, { [`Value ${valueKey(o)} added`]: o.text || '(no text)' });
        return { ID: o.ID };
    });
    srv.before('DELETE', 'ValueTableEntries', async (req) => {
        const { vt } = await entryContext(req, { ID: req.data.ID });
        if (vt && vt.source === 'SAP') { return req.reject(409, `Value table ${vt.value_table_id} is loaded from SAP and is read-only.`); }
        try {
            const tx = cds.tx(req);
            const cur = await tx.run(SELECT.one.from(T.VE).where({ ID: req.data.ID }));
            if (cur) {
                await audit(tx, req, 'ValueTable', cur.value_table_value_table_id, 'UPDATE',
                    { [`Value ${valueKey(cur)} removed`]: cur.text || '(no text)' }, null);
            }
        } catch (e) { /* the delete itself goes on */ }
    });

    // ── Excel uploads ──────────────────────────────────────────────────
    // Delta upload: a record that exists is updated with the filled cells (an empty cell keeps
    // the saved value) and keeps its ID, a new one is added, and a record that is not in the
    // file stays as it is.
    // Full upload: the same, but the record is rewritten with the file (an empty cell clears
    // the value), and the records that are not in the file are deleted - except those still
    // in use, which are kept and reported. With any error in the file nothing is deleted.
    const isFull = (req) => String(req.data.mode || '').toUpperCase() === 'FULL';
    const same = (a, b) => (a === undefined || a === '' ? null : a) === (b === undefined || b === '' ? null : b);
    // the values of o that differ from the saved record
    const changesOf = (cur, o) => Object.keys(o).reduce((m, k) => { if (!same(cur[k], o[k])) { m[k] = o[k]; } return m; }, {});
    // the filled cells of a value row as a change of the saved value
    const entryChange = (cur, e, bFull) => {
        const o = { };
        FIELDS.forEach(f => { o[f] = e[f]; });
        if (e.text || bFull) { o.text = e.text || null; }
        if (e.is_active !== undefined) { o.is_active = e.is_active; }
        const c = changesOf(cur, o);
        if ('is_active' in c && (cur.is_active !== false && cur.is_active !== 0) === c.is_active) { delete c.is_active; }
        return c;
    };
    const lower = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    // The saved table of a file row: same backend table + description. Is the description a
    // new one, it is still the same table when the backend table has only this one table,
    // both in the portal and in the file (iInFile), and no field has another name.
    function findTable(all, backend, description, names, iInFile) {
        const aBt = all.filter(v => lower(v.backend_table) === lower(backend));
        const aHit = aBt.filter(v => lower(v.description) === lower(description));
        if (aHit.length || !lower(backend) || aBt.length !== 1 || iInFile !== 1) { return aHit; }
        const cur = techNames(aBt[0]);
        return names.some((n, i) => n && cur[i] && n !== cur[i]) ? [] : aBt;
    }

    // ── Upload of value table headers (ID, Description, Backend table, Field1-5, Source) ──
    srv.on('UploadValueTableHeaders', async (req) => {
        const rows = req.data.rows || [];
        if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
        const tx = cds.tx(req);
        const errors = []; const prepared = []; const seen = {};
        const err = (i, m) => errors.push({ row: i + 1, message: m });
        const all = await tx.run(SELECT.from(T.VT));
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const o = {
                description: r.description, backend_table: r.backend_table,
                field1_tech_name: r.field1, field2_tech_name: r.field2, field3_tech_name: r.field3, field4_tech_name: r.field4, field5_tech_name: r.field5
            };
            normHeader(o);
            let id = clean(r.value_table_id) ? String(r.value_table_id).trim().toUpperCase() : null;
            if (!id) {
                const hits = findTable(all, o.backend_table, o.description, techNames(o),
                    rows.filter(x => lower(x.backend_table) === lower(o.backend_table)).length);
                if (hits.length > 1) { err(i, `${o.backend_table || '-'} / ${o.description || '-'} matches several value tables (${hits.map(h => h.value_table_id).join(', ')}): enter the ID.`); continue; }
                if (hits.length) { id = hits[0].value_table_id; }
            }
            if (id && !/^[A-Z0-9_]{1,30}$/.test(id)) { err(i, `ID "${id}" may contain letters, digits and underscore only (max 30).`); continue; }
            if (id && seen[id] !== undefined) { err(i, `ID ${id} appears twice in the file (also row ${seen[id] + 1}).`); continue; }
            if (id) { seen[id] = i; }
            const cur = id ? await loadVt(tx, id) : null;
            if (cur) { Object.keys(o).forEach(k => { if (!o[k]) { o[k] = cur[k]; } }); }   // empty cell: keep
            const m = validateHeader(o);
            if (m) { err(i, m); continue; }
            let src = clean(r.source) ? String(r.source).trim().toUpperCase() : null;
            if (src && src !== 'SAP' && src !== 'MANUAL') { err(i, `Source "${r.source}" must be SAP or Manual.`); continue; }
            src = src ? (src === 'SAP' ? 'SAP' : 'Manual') : null;
            if (id && !cur && !RD_FORMAT.test(id)) { err(i, `ID "${id}" of a new table must be RD followed by 4 digits, for example RD0001. Leave it empty to have it generated.`); continue; }
            if (cur) {
                if (src && src !== cur.source) { err(i, `The source of ${id} is ${cur.source} and cannot be changed.`); continue; }
                const mb = await removalBlock(tx, cur, techNames(o));
                if (mb) { err(i, mb); continue; }
            }
            prepared.push({ id: cur ? cur.value_table_id : id, cur, o, src });
        }
        if (errors.length) {
            return { success: false, message: `${errors.length} row(s) rejected - nothing was saved.`, created: 0, updated: 0, errors: errors.slice(0, 200) };
        }
        const now = new Date().toISOString(); let created = 0, updated = 0; const taken = [];
        for (const p of prepared) {
            if (p.cur) {
                await tx.run(UPDATE(T.VT).set(Object.assign({}, p.o, { last_loaded_at: now })).where({ value_table_id: p.id }));
                await syncShNames(tx, p.id);
                updated++;
            } else {
                const id = p.id || await nextId(tx, T.VT, 'value_table_id', 'RD', taken);
                taken.push(id);
                await tx.run(INSERT.into(T.VT).entries(Object.assign({}, p.o, { value_table_id: id, source: p.src || 'Manual', is_active: true, last_loaded_at: now })));
                created++;
            }
        }
        return { success: true, message: `${created} created, ${updated} updated.`, created, updated, errors: [] };
    });

    // ── Combined upload: header and values in one file ─────────────────
    srv.on('UploadValueTableCombined', async (req) => {
        const rows = req.data.rows || [];
        if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
        const tx = cds.tx(req);
        const errors = [];
        const err = (i, m) => errors.push({ row: i + 1, message: m });
        const norm = lower;
        const bFull = isFull(req);

        // group rows by backend table + description
        const groups = []; const byKey = {};
        rows.forEach((r, i) => {
            const bt = clean(r.backend_table, 60); const ds = clean(r.description, 100);
            const key = norm(bt) + '\u0001' + norm(ds);
            let g = byKey[key];
            if (!g) { g = byKey[key] = { backend: bt, description: ds, rows: [], names: null, bad: false, first: i }; groups.push(g); }
            g.rows.push({ r, i });
        });

        // tables of the whole file per backend table (a large file comes in parts)
        const mInFile = {};
        (req.data.fileTables && req.data.fileTables.length ? req.data.fileTables : groups.map(g => ({ backend_table: g.backend, description: g.description })))
            .forEach(t => { const k = norm(t.backend_table); (mInFile[k] = mInFile[k] || new Set()).add(norm(t.description)); });
        const existing = await tx.run(SELECT.from(T.VT));

        // Validate: no two reference data tables (in the file or in the DB) may share the same SAP Reference Table
        for (const bt of Object.keys(mInFile)) {
            if (!bt) continue;
            // Within-file check: two descriptions for the same backend table in the file
            if (mInFile[bt].size > 1) {
                const descs = [...mInFile[bt]].map(d => '\u201c' + d + '\u201d').join(', ');
                err(0, 'SAP Reference Table "' + bt + '" is used by ' + mInFile[bt].size + ' reference data tables in the file (' + descs + '). Each SAP Reference Table must belong to only one reference data table.');
            }
            // DB check: the file's backend table must not conflict with a different existing table
            // In Full Upload mode, existing tables not in the file will be deleted, so skip this check
            if (!bFull) {
                const fileDescs = mInFile[bt];
                const existingWithBt = existing.filter(v => norm(v.backend_table) === bt);
                for (const ev of existingWithBt) {
                    if (!fileDescs.has(norm(ev.description))) {
                        err(0, 'SAP Reference Table "' + (ev.backend_table || bt) + '" is already used by existing reference data table ' + ev.value_table_id + '. Each SAP Reference Table must belong to only one reference data table.');
                    }
                }
            }
        }
        if (errors.length) {
            return { success: false, message: errors.length + ' error(s) found - nothing was saved.', tablesCreated: 0, tablesUpdated: 0, tablesSkipped: 0, entriesCreated: 0, entriesUpdated: 0, entriesUnchanged: 0, changedRows: [], errors: errors.slice(0, 300) };
        }

        let created = 0, updated = 0, skipped = 0, eNew = 0, eUpd = 0, eSame = 0; const taken = [];
        const aChanged = [];     // first row of every table that was created or changed
        const now = new Date().toISOString();

        for (const g of groups) {
            const gErr = [];
            const gerr = (i, m) => gErr.push({ row: i + 1, message: m });
            const label = `${g.backend || '-'} / ${g.description || '-'}`;
            // header: technical names of the group (every row must agree)
            const names = [null, null, null, null, null];
            g.rows.forEach(({ r, i }) => {
                [r.name1, r.name2, r.name3, r.name4, r.name5].forEach((n, k) => {
                    const v = clean(n, 30) ? clean(n, 30).toUpperCase().slice(0, 30) : null;
                    if (!v) { return; }
                    if (!names[k]) { names[k] = v; }
                    else if (names[k] !== v) { gerr(i, `Field${k + 1} technical name ${v} differs from ${names[k]} used by the other rows of ${label}.`); }
                });
            });
            // field descriptions of the group (first filled value; rows must agree)
            const descs = [null, null, null, null, null];
            g.rows.forEach(({ r, i }) => {
                [r.desc1, r.desc2, r.desc3, r.desc4, r.desc5].forEach((d, k) => {
                    const v = clean(d, 40); if (!v) { return; }
                    if (!descs[k]) { descs[k] = v; }
                    else if (descs[k] !== v) { gerr(i, `Field${k + 1} description "${v}" differs from "${descs[k]}" used by the other rows of ${label}.`); }
                });
            });
            // the saved value table; in Full Upload, match by SAP reference table (backend_table) first
            let hits;
            if (bFull && norm(g.backend)) {
                const aBt = existing.filter(v => norm(v.backend_table) === norm(g.backend));
                console.log(`[MDM] Full match for "${g.backend}": ${aBt.length} existing table(s) with same SAP ref table${aBt.length ? ' (' + aBt.map(v => v.value_table_id).join(', ') + ')' : ''}`);
                hits = aBt.length >= 1 ? [aBt[0]] : [];
            } else {
                hits = findTable(existing, g.backend, g.description, names, (mInFile[norm(g.backend)] || new Set()).size);
            }
            const cur = hits.length === 1 ? hits[0] : null;
            // Delta: keep existing field names when file doesn't specify them; Full: replace everything
            if (cur && !bFull) { techNames(cur).forEach((n, k) => { if (!names[k]) { names[k] = n; } }); }
            const hdr = { description: g.description, backend_table: g.backend,
                          field1_tech_name: names[0], field2_tech_name: names[1], field3_tech_name: names[2], field4_tech_name: names[3], field5_tech_name: names[4] };
            normHeader(hdr);
            const m = validateHeader(hdr);
            if (m) { gerr(g.first, m); }
            descs.forEach((d, k) => { if (d && !names[k]) { gerr(g.first, `Field${k + 1} has a description but no technical name.`); } });
            if (g.backend && g.backend.length > 60) { gerr(g.first, 'Backend table is longer than 60 characters.'); }

            if (hits.length > 1) { gerr(g.first, `${label} matches several value tables (${hits.map(h => h.value_table_id).join(', ')}).`); }
            // description: from the file, else the one already stored
            descs.forEach((d, k) => { hdr['field' + (k + 1) + '_desc'] = names[k] ? (d || (cur && cur['field' + (k + 1) + '_desc']) || null) : null; });
            if (cur && !bFull && !gErr.length) {
                const mb = await removalBlock(tx, cur, techNames(hdr));
                if (mb) { gerr(g.first, `${cur.value_table_id}: ${mb}`); }
            }

            // values (rows with no value at all only define the header)
            const entries = []; const seen = {};
            if (!gErr.length) {
                const vtLike = Object.assign({ value_table_id: cur ? cur.value_table_id : '(new)' }, hdr);
                g.rows.forEach(({ r, i }) => {
                    const e = { field1: r.field1, field2: r.field2, field3: r.field3, field4: r.field4, field5: r.field5, text: r.text };
                    normEntry(e);
                    if (!FIELDS.some(f => e[f]) && !e.text) { return; }
                    const mm = checkEntry(vtLike, e);
                    if (mm) { return gerr(i, mm); }
                    const k = keyOf(vtLike, e);
                    if (seen[k] !== undefined) { return gerr(i, `Duplicate key ${keyText(vtLike, e)} (same as row ${seen[k] + 1}).`); }
                    seen[k] = i;
                    if (r.is_active !== undefined && r.is_active !== null) { e.is_active = !!r.is_active; }
                    entries.push(e);
                });
            }
            if (gErr.length) { skipped++; gErr.forEach(x => errors.push(x)); continue; }

            // save the group
            let id;
            const iBefore = created + eNew + eUpd;
            const bHeader = !!cur && Object.keys(changesOf(cur, hdr)).length > 0;
            if (cur) {
                id = cur.value_table_id;
                await tx.run(UPDATE(T.VT).set(Object.assign({}, hdr, { last_loaded_at: now })).where({ value_table_id: id }));
                Object.assign(cur, hdr);
                await syncShNames(tx, id);
                // Full Upload: delete ALL existing entries first, then insert fresh from the file
                if (bFull) {
                    await tx.run(DELETE.from(T.VE).where({ value_table_value_table_id: id }));
                }
            } else {
                id = await nextId(tx, T.VT, 'value_table_id', 'RD', taken);
                taken.push(id);
                await tx.run(INSERT.into(T.VT).entries(Object.assign({}, hdr, { value_table_id: id, source: 'Manual', is_active: true, last_loaded_at: now })));
                existing.push(Object.assign({ value_table_id: id }, hdr));
                created++;
            }
            if (entries.length) {
                if (bFull) {
                    // Full Upload: insert all entries fresh (existing ones were deleted above)
                    const aAll = entries.map(e => Object.assign({ ID: cds.utils.uuid(), value_table_value_table_id: id, is_active: true }, e));
                    for (let k = 0; k < aAll.length; k += 200) { await tx.run(INSERT.into(T.VE).entries(aAll.slice(k, k + 200))); }
                    eNew += aAll.length;
                } else {
                    // Delta Upload: merge with existing entries
                    const vt = await loadVt(tx, id);
                    const curE = await tx.run(SELECT.from(T.VE).where({ value_table_value_table_id: id }));
                    const mCur = {}; curE.forEach(c => { mCur[keyOf(vt, c)] = c; });
                    const aNew = [];
                    for (const e of entries) {
                        const c = mCur[keyOf(vt, e)];
                        if (c) {
                            const set = entryChange(c, e, false);
                            if (Object.keys(set).length) { await tx.run(UPDATE(T.VE).set(set).where({ ID: c.ID })); eUpd++; } else { eSame++; }
                        } else { aNew.push(Object.assign({ ID: cds.utils.uuid(), value_table_value_table_id: id, is_active: true }, e)); eNew++; }
                    }
                    for (let k = 0; k < aNew.length; k += 200) { await tx.run(INSERT.into(T.VE).entries(aNew.slice(k, k + 200))); }
                }
            }
            if (bHeader || created + eNew + eUpd > iBefore) { aChanged.push(g.first + 1); if (cur) { updated++; } }
        }
        const ok = !errors.length;
        errors.sort((a, b) => a.row - b.row);
        return {
            success: ok,
            message: `${created} value table(s) created, ${updated} updated, ${groups.length - created - updated - skipped} unchanged${skipped ? `, ${skipped} skipped because of errors` : ''}; ${eNew} value(s) created, ${eUpd} updated, ${eSame} unchanged.`,
            tablesCreated: created, tablesUpdated: updated, tablesSkipped: skipped, entriesCreated: eNew, entriesUpdated: eUpd, entriesUnchanged: eSame, changedRows: aChanged,
            errors: errors.slice(0, 300)
        };
    });

    // ── Full upload of reference data, last step ───────────────────────
    // rows: the keys of the whole file (sent once all parts were saved without errors).
    // Tables that are not in the file are deleted with their values, unless a search help
    // uses them; values of the tables in the file that are not in the file are deleted.
    srv.on('RemoveReferenceDataNotInFile', async (req) => {
        const rows = req.data.rows || [];
        if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
        const tx = cds.tx(req);
        const all = await tx.run(SELECT.from(T.VT));

        // Collect all SAP reference tables (backend_table) present in the file
        const fileBts = new Set();
        rows.forEach(r => { const bt = lower(clean(r.backend_table, 60)); if (bt) { fileBts.add(bt); } });

        console.log(`[MDM] RemoveReferenceDataNotInFile: ${all.length} existing tables, ${fileBts.size} SAP ref tables in file`);
        const aSh = await tx.run(SELECT.from(T.SH).columns('search_help_id', 'value_table_value_table_id', 'is_active'));
        let tablesDeleted = 0, entriesDeleted = 0; const kept = [];
        for (const vt of all) {
            const id = vt.value_table_id;
            const vtBt = lower(clean(vt.backend_table, 60));

            // SAP reference table IS in the file → already replaced in UploadValueTableCombined, skip
            if (vtBt && fileBts.has(vtBt)) { continue; }

            // SAP reference table NOT in the file → delete
            console.log(`[MDM] ${id} (${vt.backend_table || '-'}): SAP ref table not in file, checking usage...`);
            const aUse = aSh.filter(s => s.value_table_value_table_id === id && s.is_active !== false).map(s => s.search_help_id);
            if (aUse.length) {
                console.log(`[MDM] ${id}: kept — used by active search help ${aUse.join(', ')}`);
                kept.push(`${id} (${vt.backend_table || '-'} / ${vt.description || '-'}): used by active search help ${aUse.join(', ')}`);
                continue;
            }
            const cnt = await tx.run(SELECT.one.from(T.VE).columns('count(*) as n').where({ value_table_value_table_id: id }));
            const nEntries = (cnt && cnt.n) || 0;
            await tx.run(DELETE.from(T.VE).where({ value_table_value_table_id: id }));
            await tx.run(DELETE.from(T.VT).where({ value_table_id: id }));
            await audit(tx, req, 'ValueTable', id, 'DELETE',
                { 'Backend Table': vt.backend_table, 'Description': vt.description, 'Values': nEntries, 'Reason': 'Full upload: SAP reference table not in the file' }, null);
            tablesDeleted++; entriesDeleted += nEntries;
        }
        return {
            success: true, tablesDeleted, entriesDeleted, kept,
            message: `Not in the file: ${tablesDeleted} reference data table(s) and ${entriesDeleted} value(s) deleted` +
                (kept.length ? `; ${kept.length} table(s) kept because an active search help uses them.` : '.')
        };
    });

    srv.on('UploadValueTableEntries', async (req) => {
        const rows = req.data.rows || [];
        if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
        const tx = cds.tx(req);
        const bFull = isFull(req);
        const errors = []; const byVt = {}; const vts = {};
        const err = (i, m) => errors.push({ row: i + 1, message: m });

        const ids = [...new Set(rows.map(r => String(r.value_table || '').trim().toUpperCase()).filter(Boolean))];
        for (const id of ids) { vts[id] = await loadVt(tx, id); }
        // technical names from the file header (only for a file that holds one value table)
        const hdr = (req.data.field_names || []).map(n => { const v = clean(n, 30); return v ? v.toUpperCase().slice(0, 30) : null; });
        let newNames = null;
        if (hdr.some(Boolean) && ids.length === 1 && vts[ids[0]]) {
            const vt = vts[ids[0]]; const cur = techNames(vt); const merged = cur.slice();
            for (let i = 0; i < 5; i++) {
                if (!hdr[i]) { continue; }
                if (cur[i] && cur[i] !== hdr[i]) { errors.push({ row: 0, message: `Header Field${i + 1} (${hdr[i]}) does not match the technical name ${cur[i]} of value table ${vt.value_table_id}.` }); }
                else { merged[i] = hdr[i]; }
            }
            for (let i = 1; i < 5; i++) { if (merged[i] && !merged[i - 1]) { errors.push({ row: 0, message: `Header: Field${i + 1} has a name but Field${i} has none.` }); break; } }
            if (!errors.length && merged.join('|') !== cur.join('|')) {
                newNames = merged;
                vts[ids[0]] = Object.assign({}, vt, { field1_tech_name: merged[0], field2_tech_name: merged[1], field3_tech_name: merged[2], field4_tech_name: merged[3], field5_tech_name: merged[4] });
            }
        }
        const seen = {};
        rows.forEach((r, i) => {
            const id = String(r.value_table || '').trim().toUpperCase();
            if (!id) { return err(i, 'Value Table is empty.'); }
            const vt = vts[id];
            if (!vt) { return err(i, `Value table ${id} does not exist.`); }
            const e = { field1: r.field1, field2: r.field2, field3: r.field3, field4: r.field4, field5: r.field5, text: r.text };
            normEntry(e);
            const m = checkEntry(vt, e);
            if (m) { return err(i, m); }
            const k = id + '\u0002' + keyOf(vt, e);
            if (seen[k] !== undefined) { return err(i, `Duplicate key ${keyText(vt, e)} (same as row ${seen[k] + 1}).`); }
            seen[k] = i;
            if (r.is_active !== undefined && r.is_active !== null) { e.is_active = !!r.is_active; }
            else if (bFull) { e.is_active = true; }        // Full: no status = active
            (byVt[id] = byVt[id] || []).push(e);
        });
        if (errors.length) {
            return { success: false, message: `${errors.length} row(s) rejected - nothing was saved.`, created: 0, updated: 0, unchanged: 0, deleted: 0, errors: errors.slice(0, 200) };
        }

        let created = 0, updated = 0, unchanged = 0, deleted = 0; const now = new Date().toISOString();
        if (newNames) {
            await tx.run(UPDATE(T.VT).set({ field1_tech_name: newNames[0], field2_tech_name: newNames[1], field3_tech_name: newNames[2], field4_tech_name: newNames[3], field5_tech_name: newNames[4] }).where({ value_table_id: ids[0] }));
        }
        for (const id of Object.keys(byVt)) {
            const vt = vts[id];
            const cur = await tx.run(SELECT.from(T.VE).where({ value_table_value_table_id: id }));
            const mCur = {}; cur.forEach(c => { mCur[keyOf(vt, c)] = c; });
            const aNew = [];
            const n0 = { c: created, u: updated, d: deleted };
            const oInFile = new Set();
            for (const e of byVt[id]) {
                const c = mCur[keyOf(vt, e)];
                if (c) {
                    oInFile.add(c.ID);
                    const set = entryChange(c, e, bFull);
                    if (Object.keys(set).length) { await tx.run(UPDATE(T.VE).set(set).where({ ID: c.ID })); updated++; } else { unchanged++; }
                } else {
                    aNew.push(Object.assign({ ID: cds.utils.uuid(), value_table_value_table_id: id, is_active: true }, e)); created++;
                }
            }
            // Full: the values of this table that are not in the file go
            const aGone = bFull ? cur.filter(c => !oInFile.has(c.ID)) : [];
            for (let i = 0; i < aGone.length; i += 200) {
                await tx.run(DELETE.from(T.VE).where({ ID: { in: aGone.slice(i, i + 200).map(c => c.ID) } }));
            }
            deleted += aGone.length;
            for (let i = 0; i < aNew.length; i += 200) { await tx.run(INSERT.into(T.VE).entries(aNew.slice(i, i + 200))); }
            await tx.run(UPDATE(T.VT).set({ last_loaded_at: now }).where({ value_table_id: id }));
            await audit(tx, req, 'ValueTable', id, 'UPDATE', null, {
                [bFull ? 'Values uploaded (Full)' : 'Values uploaded']: `${created - n0.c} created, ${updated - n0.u} updated` +
                    (bFull ? `, ${deleted - n0.d} deleted (not in the file)` : '')
            });
        }
        return { success: true, message: `${created} created, ${updated} updated, ${unchanged} unchanged` + (bFull ? `, ${deleted} deleted (not in the file).` : '.'),
            created, updated, unchanged, deleted, errors: [] };
    });

    // ── Search helps ───────────────────────────────────────────────────
    srv.on('SaveSearchHelp', async (req) => {
        const d = req.data;
        const tx = cds.tx(req);
        const bad = (m) => req.reject(400, m);
        const desc = clean(d.description, 100);
        if (!desc) { return bad('Description is mandatory.'); }
        const vt = await loadVt(tx, d.value_table);
        if (!vt) { return bad('Select the value table the search help reads.'); }
        const maxRes = d.max_results === undefined || d.max_results === null ? 500 : Number(d.max_results);
        if (!Number.isInteger(maxRes) || maxRes < 1) { return bad('Max Results must be a whole number of at least 1.'); }

        const names = techNames(vt);
        const given = {}; (d.fields || []).forEach(f => { given[f.position] = f; });
        for (const p of Object.keys(given)) {
            if (!names[p - 1]) { return bad(`Position ${p} has no technical name in value table ${vt.value_table_id}.`); }
        }
        const refs = [...new Set((d.fields || []).map(f => clean(f.ref_field)).filter(Boolean))];
        const aRef = refs.length ? await tx.run(SELECT.from(T.FM).columns('field_id').where({ field_id: { in: refs } })) : [];
        const okRef = new Set(aRef.map(r => r.field_id));

        const rowsOut = []; let exports = 0;
        for (let i = 0; i < 5; i++) {
            if (!names[i]) { continue; }
            const f = given[i + 1] || {};
            const row = {
                position: i + 1, technical_name: names[i], description: clean(f.description, 50), is_import: !!f.is_import,
                is_export: !!f.is_export, ref_field_field_id: clean(f.ref_field)
            };
            if (!row.description) { return bad(`Description is mandatory for Field ${i + 1} (${names[i]}).`); }
            if (row.description.length > 50) { return bad(`Description of Field ${i + 1} is longer than 50 characters.`); }
            if (row.is_export) { exports++; }
            rowsOut.push(row);
        }
        if (!exports) { return bad('At least one field must have Export = Yes.'); }
        if (exports > 1) { return bad('Only one field can have Export = Yes.'); }
        // The export field is automatically import and does not need a ref screen field.
        // Other fields: ref screen field is optional (the matching screen field may not exist yet);
        // when it does exist later, the UI auto-fills it on load.
        const allFields = await tx.run(SELECT.from(T.FM).columns('field_id', 'technical_name'));
        const refByTech = {};
        allFields.forEach(f => { const t = (f.technical_name || '').toUpperCase(); if (t && !refByTech[t]) { refByTech[t] = f.field_id; } });
        for (const row of rowsOut) {
            if (row.is_export) { row.is_import = true; row.ref_field_field_id = null; continue; }
            // Auto-fill empty ref_field from matching screen field if available
            if (!row.ref_field_field_id) {
                const match = refByTech[(row.technical_name || '').toUpperCase()];
                if (match) { row.ref_field_field_id = match; }
            }
            if (row.ref_field_field_id && !okRef.has(row.ref_field_field_id) && !allFields.some(f => f.field_id === row.ref_field_field_id)) {
                return bad(`Reference screen field ${row.ref_field_field_id} does not exist.`);
            }
        }

        let id = clean(d.search_help_id);
        const isActive = d.is_active === undefined || d.is_active === null ? true : !!d.is_active;
        // Cannot deactivate a search help that is assigned to a field
        if (!isActive && id) {
            const aUsedByF = await tx.run(SELECT.from(T.FM).columns('field_id').where({ search_help_search_help_id: id }));
            const aUsedByG = await tx.run(SELECT.from(T.GC).columns('field_field_id', 'column_name').where({ search_help_search_help_id: id }));
            if (aUsedByF.length || aUsedByG.length) {
                const aNames = aUsedByF.map(f => f.field_id).concat(aUsedByG.map(g => g.field_field_id + '.' + g.column_name));
                return bad(`Search help cannot be deactivated because it is assigned to: ${aNames.join(', ')}. Remove it from those fields first.`);
            }
        }
        const shBefore = id ? await shSnapshot(tx, id) : null;
        if (id) {
            const cur = await tx.run(SELECT.one.from(T.SH).where({ search_help_id: id }));
            if (!cur) { return req.reject(404, `Search help ${id} does not exist.`); }
            await tx.run(UPDATE(T.SH).set({ description: desc, value_table_value_table_id: vt.value_table_id, max_results: maxRes, is_active: isActive }).where({ search_help_id: id }));
            await tx.run(DELETE.from(T.SHF).where({ search_help_search_help_id: id }));
        } else {
            await dropOrphanFields(tx);
            await dropDanglingRefs(tx);
            id = await nextId(tx, T.SH, 'search_help_id', 'SH');
            await tx.run(INSERT.into(T.SH).entries({ search_help_id: id, description: desc, value_table_value_table_id: vt.value_table_id, max_results: maxRes, is_active: isActive }));
        }
        await tx.run(INSERT.into(T.SHF).entries(rowsOut.map(r => Object.assign({ search_help_search_help_id: id }, r))));
        await audit(tx, req, 'SearchHelp', id, shBefore ? 'UPDATE' : 'CREATE', shBefore, await shSnapshot(tx, id));
        return { search_help_id: id };
    });

    // Field rows whose search help no longer exists (left behind by an earlier delete) would block the id
    // of a new search help (SH0001 ...); they cannot be seen anywhere, so they are removed.
    async function dropOrphanFields(tx) {
        const ids = new Set((await tx.run(SELECT.from(T.SH).columns('search_help_id'))).map(r => r.search_help_id));
        const fieldIds = (await tx.run(SELECT.from(T.SHF).columns('search_help_search_help_id'))).map(r => r.search_help_search_help_id);
        const orphans = [...new Set(fieldIds)].filter(i => i && !ids.has(i));
        if (orphans.length) { await tx.run(DELETE.from(T.SHF).where({ search_help_search_help_id: { in: orphans } })); }
    }

    // Screen fields (and grid columns) that still point at a search help id that does not exist
    // (left over from sample data or an older delete) would silently adopt the next search help
    // that gets that id. Clear those references before a new id is handed out.
    async function dropDanglingRefs(tx) {
        const ids = new Set((await tx.run(SELECT.from(T.SH).columns('search_help_id'))).map(r => r.search_help_id));
        const fm = await tx.run(SELECT.from(T.FM).columns('field_id', 'search_help_search_help_id').where({ search_help_search_help_id: { '!=': null } }));
        const badF = fm.filter(r => !ids.has(r.search_help_search_help_id)).map(r => r.field_id);
        if (badF.length) { await tx.run(UPDATE(T.FM).set({ search_help_search_help_id: null }).where({ field_id: { in: badF } })); }
        const gc = await tx.run(SELECT.from(T.GC).where({ search_help_search_help_id: { '!=': null } }));
        for (const r of gc.filter(r => !ids.has(r.search_help_search_help_id))) {
            await tx.run(UPDATE(T.GC).set({ search_help_search_help_id: null }).where({ field_field_id: r.field_field_id, column_name: r.column_name }));
        }
    }

    // ── Search help upload: header and fields in one file ───────────────
    srv.on('UploadSearchHelps', async (req) => {
        const rows = req.data.rows || [];
        if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
        const tx = cds.tx(req);
        const errors = [];
        const norm = lower;
        const bFull = isFull(req);

        const groups = []; const byKey = {};
        rows.forEach((r, i) => {
            const vtn = clean(r.value_table, 100); const ds = clean(r.description, 100);
            const key = norm(vtn) + '\u0001' + norm(ds);
            let g = byKey[key];
            if (!g) { g = byKey[key] = { vtName: vtn, description: ds, rows: [], first: i }; groups.push(g); }
            g.rows.push({ r, i });
        });

        const vts = await tx.run(SELECT.from(T.VT));
        const helps = await tx.run(SELECT.from(T.SH));
        // Default reference screen field: the screen field with the same technical
        // name (first by Field ID when several share it) - same rule as the screen.
        const screenFields = await tx.run(SELECT.from(T.FM).columns('field_id', 'technical_name').orderBy('field_id'));
        const refByTech = {};
        screenFields.forEach(f => { const t = norm(f.technical_name); if (t && !refByTech[t]) { refByTech[t] = f.field_id; } });
        let created = 0, updated = 0, unchanged = 0, skipped = 0;
        const taken = [];
        const mDone = new Map();       // search help ID → its group of the file

        // the value table of a group: by backend table (or its ID); several with the same backend
        // table -> the one with the same description, else the one whose search help has it
        const tablesOf = (g) => {
            const hits = vts.filter(v => norm(v.backend_table) === norm(g.vtName) || norm(v.value_table_id) === norm(vtAlias(g.vtName)) || norm(v.value_table_id) === norm(g.vtName));
            if (hits.length < 2) { return hits; }
            const same = hits.filter(v => norm(v.description) === norm(g.description));
            if (same.length) { return same; }
            const bySh = hits.filter(v => helps.some(h => h.value_table_value_table_id === v.value_table_id && norm(h.description) === norm(g.description)));
            return bySh.length ? bySh : hits;
        };
        const mGroups = {};            // value table ID → number of its search helps in the file
        groups.forEach(g => {
            g.hits = g.vtName ? tablesOf(g) : [];
            if (g.hits.length === 1) { const k = g.hits[0].value_table_id; mGroups[k] = (mGroups[k] || 0) + 1; }
        });
        // how many search helps the tables had before this upload
        const mSaved = {};
        helps.forEach(h => { mSaved[h.value_table_value_table_id] = (mSaved[h.value_table_value_table_id] || 0) + 1; });

        for (const g of groups) {
            const gErr = [];
            const gerr = (i, m) => gErr.push({ row: i + 1, message: m });
            const label = `${g.vtName || '-'} / ${g.description || '-'}`;
            if (!g.vtName) { gerr(g.first, 'Value table is empty.'); }
            if (!g.description) { gerr(g.first, 'Description is mandatory.'); }

            let vt = null;
            if (g.vtName) {
                const hits = g.hits;
                if (!hits.length) { gerr(g.first, `No value table with backend table ${g.vtName} exists. Upload the value tables first.`); }
                else if (hits.length > 1) { gerr(g.first, `Backend table ${g.vtName} belongs to several value tables (${hits.map(h => h.value_table_id).join(', ')}); name the value table ID in the "Value table" column.`); }
                else { vt = hits[0]; }
            }

            // The saved search help: match by SAP reference table first (same backend_table on the
            // value table), then by description. If the value table has exactly one search help
            // and the file has exactly one for that table, reuse the same search help ID.
            let cur = null; let oldF = [];
            if (vt) {
                const aOfVt = helps.filter(h => h.value_table_value_table_id === vt.value_table_id);
                const aHit = aOfVt.filter(h => norm(h.description) === norm(g.description));
                if (aHit.length > 1) { gerr(g.first, `${label} matches several search helps (${aHit.map(h => h.search_help_id).join(', ')}).`); }
                // Match: 1) exact description, 2) single search help for this SAP ref table in both portal and file
                cur = aHit[0] || (aOfVt.length === 1 && mGroups[vt.value_table_id] === 1 ? aOfVt[0] : null) || null;
                if (cur && mDone.has(cur.search_help_id)) {
                    gerr(g.first, `${label} is search help ${cur.search_help_id}, which is also in row ${mDone.get(cur.search_help_id).first + 1}; use the same Reference Data Table and description in all its rows.`);
                }
                if (cur) { oldF = await tx.run(SELECT.from(T.SHF).where({ search_help_search_help_id: cur.search_help_id })); }
            }

            const rowsOut = []; let exports = 0; const given = {};
            if (vt) {
                const names = techNames(vt);
                g.rows.forEach(({ r, i }) => {
                    const tn = clean(r.technical_name, 30) ? clean(r.technical_name, 30).toUpperCase() : null;
                    if (!tn) { return gerr(i, 'Technical name is empty.'); }
                    const idx = names.indexOf(tn);
                    if (idx < 0) { return gerr(i, `${tn} is not a field of value table ${vt.value_table_id} (${names.filter(Boolean).join(', ')}).`); }
                    if (r.position && Number(r.position) !== idx + 1) { return gerr(i, `${tn} is Field ${idx + 1} of value table ${vt.value_table_id}, not Field ${r.position}.`); }
                    if (given[idx]) { return gerr(i, `${tn} appears twice (row ${given[idx].i + 1}).`); }
                    given[idx] = { r, i };
                });
                if (!gErr.length) {
                    for (let k = 0; k < 5; k++) {
                        if (!names[k]) { continue; }
                        const o = given[k];
                        const dflt = clean(vt['field' + (k + 1) + '_desc'], 40) || names[k];
                        // saved field at this position: a field or cell that is not in the file keeps its value
                        // (Full: it gets the default - description of the table field, Import / Export No)
                        const old = oldF.find(f => f.position === k + 1) || null;
                        const oldSame = old && norm(old.technical_name) === norm(names[k]) && !bFull ? old : null;
                        const flag = (c) => (o && o.r[c] !== undefined && o.r[c] !== null ? !!o.r[c] : !!(oldSame && oldSame[c]));
                        const row = { position: k + 1, technical_name: names[k],
                            description: (o && clean(o.r.field_description, 50)) || (oldSame && oldSame.description) || dflt,
                            is_import: flag('is_import'), is_export: flag('is_export'),
                            ref_field_field_id: (old && old.ref_field_field_id) || refByTech[norm(names[k])] || null };
                        const i = o ? o.i : g.first;
                        if (row.description.length > 50) { gerr(i, `Description of ${names[k]} is longer than 50 characters.`); }
                        // The reference screen field is not part of the upload: it is
                        // maintained on the search help screen (kept on re-upload below).
                        if (row.is_export) { exports++; }
                        rowsOut.push(row);
                    }
                    if (!gErr.length && !exports) { gerr(g.first, 'At least one field must have Export = Yes.'); }
                }
            }
            if (gErr.length) { skipped++; gErr.forEach(x => errors.push(x)); continue; }

            const act = g.rows.map(x => x.r.is_active).filter(a => a !== undefined && a !== null);
            const isActive = act.length ? !!act[0] : null;
            const desc = clean(g.description, 100).slice(0, 100);
            let id;
            if (cur) {
                id = cur.search_help_id;
                const shBefore = await shSnapshot(tx, id);
                const set = changesOf(cur, { description: desc });
                // Full Upload: reactivate deactivated search helps when their SAP ref table is in the file
                if (bFull && (cur.is_active === false || cur.is_active === 0)) { set.is_active = true; }
                else if (isActive !== null && isActive !== (cur.is_active !== false && cur.is_active !== 0)) { set.is_active = isActive; }
                let bChanged = Object.keys(set).length > 0;
                if (bChanged) { await tx.run(UPDATE(T.SH).set(set).where({ search_help_id: id })); cur.description = desc; }
                for (const r of rowsOut) {
                    const old = oldF.find(f => f.position === r.position);
                    if (!old) { await tx.run(INSERT.into(T.SHF).entries(Object.assign({ search_help_search_help_id: id }, r))); bChanged = true; continue; }
                    const ch = changesOf(Object.assign({}, old, { is_import: !!old.is_import, is_export: !!old.is_export }), r);
                    if (!Object.keys(ch).length) { continue; }
                    await tx.run(UPDATE(T.SHF).set(ch).where({ search_help_search_help_id: id, position: r.position }));
                    bChanged = true;
                }
                if (bChanged) { await audit(tx, req, 'SearchHelp', id, 'UPDATE', shBefore, await shSnapshot(tx, id)); updated++; } else { unchanged++; }
            } else {
                if (!taken.length) { await dropOrphanFields(tx); await dropDanglingRefs(tx); }   // before the first new ID
                id = await nextId(tx, T.SH, 'search_help_id', 'SH', taken);
                taken.push(id);
                await tx.run(INSERT.into(T.SH).entries({ search_help_id: id, description: desc, value_table_value_table_id: vt.value_table_id, max_results: 500, is_active: isActive === null ? true : isActive }));
                await tx.run(INSERT.into(T.SHF).entries(rowsOut.map(r => Object.assign({ search_help_search_help_id: id }, r))));
                helps.push({ search_help_id: id, description: desc, value_table_value_table_id: vt.value_table_id, is_active: isActive !== false });
                await audit(tx, req, 'SearchHelp', id, 'CREATE', null, await shSnapshot(tx, id));
                created++;
            }
            mDone.set(id, g);
        }
        // Full Upload delete: for search helps NOT matched to anything in the file:
        //  - If SAP ref table IS in the file → already matched & updated above (reused ID, reactivated)
        //  - If SAP ref table NOT in file AND (inactive OR not assigned to a field) → delete
        //  - If SAP ref table NOT in file AND active AND assigned to a field → keep
        let deleted = 0; const kept = [];
        if (bFull && !errors.length) {
            const vtBtMap = {};
            vts.forEach(v => { vtBtMap[v.value_table_id] = norm(v.backend_table); });

            for (const h of helps.filter(x => !mDone.has(x.search_help_id))) {
                const id = h.search_help_id;
                const bActive = h.is_active !== false && h.is_active !== 0;
                const aF = await tx.run(SELECT.from(T.FM).columns('field_id').where({ search_help_search_help_id: id }));
                const aG = await tx.run(SELECT.from(T.GC).columns('field_field_id', 'column_name').where({ search_help_search_help_id: id }));
                const bAssigned = aF.length > 0 || aG.length > 0;

                // Active AND assigned to a field → keep
                if (bActive && bAssigned) {
                    kept.push(`${id} (${h.description || '-'}): active and used by ${aF.map(f => f.field_id).concat(aG.map(g => g.field_field_id + '.' + g.column_name)).join(', ')}`);
                    continue;
                }

                // Inactive or not assigned → delete
                const shBefore = await shSnapshot(tx, id);
                await tx.run(DELETE.from(T.SHF).where({ search_help_search_help_id: id }));
                await tx.run(DELETE.from(T.SH).where({ search_help_id: id }));
                await audit(tx, req, 'SearchHelp', id, 'DELETE', shBefore, null);
                deleted++;
            }
        }
        errors.sort((a, b) => a.row - b.row);
        return {
            success: !errors.length,
            message: `${created} search help(s) created, ${updated} updated, ${unchanged} unchanged${skipped ? `, ${skipped} skipped because of errors` : ''}` +
                (bFull ? (errors.length ? '. Full Upload: nothing was deleted because the file has errors.'
                    : `, ${deleted} deleted (not in the file)${kept.length ? `, ${kept.length} not in the file kept because they are in use` : ''}.`) : '.'),
            helpsCreated: created, helpsUpdated: updated, helpsUnchanged: unchanged, helpsSkipped: skipped, deleted, kept,
            errors: errors.slice(0, 300)
        };
    });

    srv.before(['CREATE', 'UPDATE'], 'SearchHelpFields', (req) => req.reject(405, 'Search help fields are saved together with the search help (SaveSearchHelp).'));
    srv.before('CREATE', 'SearchHelps', (req) => req.reject(405, 'Create search helps with SaveSearchHelp.'));
    srv.before('UPDATE', 'SearchHelps', (req) => {
        if ('value_table_value_table_id' in req.data || 'value_table' in req.data) { return req.reject(405, 'Use SaveSearchHelp to change the value table.'); }
    });
    srv.before('DELETE', 'SearchHelps', async (req) => {
        const id = req.data.search_help_id;
        if (!id) { return; }
        const tx = cds.tx(req);
        const aF = await tx.run(SELECT.from(T.FM).columns('field_id').where({ search_help_search_help_id: id }));
        const aG = await tx.run(SELECT.from(T.GC).columns('field_field_id', 'column_name').where({ search_help_search_help_id: id }));
        if (aF.length || aG.length) {
            return req.reject(409, `Search help ${id} is used by ${aF.map(f => f.field_id).concat(aG.map(g => g.field_field_id + '.' + g.column_name)).join(', ')}. Remove it from those fields first, or deactivate it.`);
        }
    });

    // deleting a search help deletes its fields too
    srv.after('DELETE', 'SearchHelps', async (_r, req) => {
        const id = req.data && req.data.search_help_id;
        if (id) { await cds.tx(req).run(DELETE.from(T.SHF).where({ search_help_search_help_id: id })); }
    });

    // A screen field that is the reference field of a search help cannot be deleted
    srv.before('DELETE', 'FieldMasters', async (req) => {
        const id = req.data.field_id;
        if (!id) { return; }
        const a = await cds.tx(req).run(SELECT.from(T.SHF).columns('search_help_search_help_id').where({ ref_field_field_id: id }));
        if (a.length) {
            return req.reject(409, `Field ${id} is the reference screen field of search help ${[...new Set(a.map(r => r.search_help_search_help_id))].join(', ')}. Change the search help first.`);
        }
    });
};