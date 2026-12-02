#!/usr/bin/env node
/**
 * Migrates the OLD value list model to the new Value Table / Search Help model.
 *
 *   old                                   new
 *   ValueTable (input_1..3, output_key_*) ValueTable (Field1..5 technical names)
 *   ValueListEntry (Table, Area, 1..5)    ValueTableEntry (Field1..5, text)
 *   FieldSearchHelpParam (IN / OUT)       SearchHelp + SearchHelpField (import / export / ref field)
 *   FieldMaster.value_table               FieldMaster.search_help
 *   GridColumn.value_table                GridColumn.search_help
 *
 * Mapping rules
 *   - Old input_1..3 (the ones that are filled) become Field1..n, the old output key
 *     becomes the next field, so a table with 2 inputs + key has 3 fields and key count 3.
 *     A table without inputs has one field (the key) and key count 1.
 *   - Uploaded row columns 1-3 = inputs, 4 = output key, 5 = output description (-> text).
 *     Rows of the older 2-column layout (key, description) are read as Field1 + text.
 *   - Every field that used a value table gets its own Search Help (SHnnn):
 *     Nth IN parameter  -> import on field N, ref screen field = assigned field
 *     1st OUT parameter -> export on the key field, ref screen field = assigned field,
 *                          or the field itself when nothing was assigned
 *     (the 2nd OUT parameter, the description, is the entry text in the new model)
 *   - Grid columns share one default Search Help per value table (export of the key, no ref field).
 *
 * Usage
 *   node scripts/migrate-legacy-value-data.js csv  [--src <dir>] [--out <dir>]
 *        Old seed CSVs (db/data) -> new seed CSVs. --src defaults to the db/data of git HEAD~ copy
 *        passed with --src; --out defaults to db/data.
 *   node scripts/migrate-legacy-value-data.js export [--file legacy-value-data.json]
 *        BEFORE deploying the new schema: dump the old tables of the connected database to JSON.
 *   node scripts/migrate-legacy-value-data.js import [--file legacy-value-data.json]
 *        AFTER deploying the new schema: write the new rows to the connected database.
 */
'use strict';
const fs = require('fs');
const path = require('path');

// ── tiny CSV helpers ────────────────────────────────────────────────────────
function parseCsv(txt) {
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < txt.length; i++) {
        const c = txt[i];
        if (q) {
            if (c === '"' && txt[i + 1] === '"') { cur += '"'; i++; }
            else if (c === '"') { q = false; } else { cur += c; }
        } else if (c === '"') { q = true; }
        else if (c === ',') { row.push(cur); cur = ''; }
        else if (c === '\n') { row.push(cur.replace(/\r$/, '')); rows.push(row); row = []; cur = ''; }
        else { cur += c; }
    }
    if (cur !== '' || row.length) { row.push(cur.replace(/\r$/, '')); rows.push(row); }
    const head = rows.shift() || [];
    return rows.filter(r => r.length > 1 || r[0] !== '').map(r => {
        const o = {}; head.forEach((h, i) => { o[h] = r[i] === undefined ? '' : r[i]; }); return o;
    });
}
function toCsv(cols, rows) {
    const esc = v => { v = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    return [cols.join(',')].concat(rows.map(r => cols.map(c => esc(r[c])).join(','))).join('\n') + '\n';
}
const pad3 = n => String(n).padStart(3, '0');
const clip = (v, n) => (v === null || v === undefined || v === '') ? '' : String(v).trim().slice(0, n);
const up = v => String(v || '').trim().toUpperCase();

// ── transformation (pure) ───────────────────────────────────────────────────
function transform(src) {
    const out = { valueTables: [], entries: [], searchHelps: [], searchHelpFields: [], fieldSearchHelp: {}, gridSearchHelp: {} };
    const fieldById = {};
    (src.fields || []).forEach(f => { fieldById[f.field_id] = f; });

    // value tables
    const used = new Set(); const idMap = {}; const info = {};
    (src.valueTables || []).forEach(o => {
        const m = /^[A-Z]+0*(\d+)$/.exec(o.value_table_id || '');
        let id = m ? 'VH' + pad3(parseInt(m[1], 10)) : '';
        let n = m ? parseInt(m[1], 10) : 0;
        while (!id || used.has(id)) { n += 1; id = 'VH' + pad3(n); }
        used.add(id); idMap[o.value_table_id] = id;
        const inputs = [o.input_1, o.input_2, o.input_3].map(x => up(x));
        const names = []; const inputIdx = [];
        inputs.forEach((x, i) => { if (x) { names.push(x); inputIdx.push(i); } });
        names.push(up(o.output_key_1 || o.output_key) || 'CODE');
        const tbl = up(o.source_table);
        const rows = (src.valueListEntries || []).filter(r => up(r.table_name) === tbl && tbl);
        const hasNew = rows.some(r => r.field_value_4);
        const entries = []; const seen = new Set(); let last = '';
        rows.forEach(r => {
            let vals, text;
            if (hasNew) {
                vals = inputIdx.map(i => r['field_value_' + (i + 1)]).concat([r.field_value_4]);
                text = r.field_value_5;
            } else { vals = [r.field_value_1]; text = r.field_value_2; }
            vals = vals.map(v => clip(v, 40));
            if (!vals[vals.length - 1]) { return; }
            const k = vals.join('\u0001'); if (seen.has(k)) { return; } seen.add(k);
            entries.push({ ID: null, value_table_value_table_id: id, field1: vals[0] || '', field2: vals[1] || '', field3: vals[2] || '',
                           field4: vals[3] || '', field5: vals[4] || '', text: clip(text, 120), is_active: 'true' });
            if (r.modifiedAt && r.modifiedAt > last) { last = r.modifiedAt; }
        });
        const fieldCount = hasNew || !rows.length ? names.length : 1;
        info[o.value_table_id] = { id, names: hasNew || !rows.length ? names : [names[names.length - 1]], count: fieldCount, inputCount: hasNew || !rows.length ? inputIdx.length : 0 };
        out.valueTables.push({
            value_table_id: id, description: clip(o.description, 100) || id, backend_table: clip(o.source_table, 60),
            source: entries.length ? 'Manual' : 'SAP',
            field1_tech_name: info[o.value_table_id].names[0] || '', field2_tech_name: info[o.value_table_id].names[1] || '',
            field3_tech_name: info[o.value_table_id].names[2] || '', field4_tech_name: info[o.value_table_id].names[3] || '', field5_tech_name: '',
            is_active: o.status === 'INACTIVE' ? 'false' : 'true',
            last_loaded_at: last
        });
        out.entries.push(...entries);
    });

    // search helps
    let shNo = 0;
    const shRow = (vt, desc) => { const id = 'SH' + pad3(++shNo); out.searchHelps.push({ search_help_id: id, description: clip(desc, 100), value_table_value_table_id: info[vt].id, max_results: 500, is_active: 'true' }); return id; };
    const shFields = (shId, vt, imports, exports) => {
        const inf = info[vt];
        inf.names.forEach((name, i) => {
            const pos = i + 1;
            const refImp = imports[pos], refExp = exports[pos];
            const ref = refImp || refExp || '';
            const fm = ref && fieldById[ref];
            out.searchHelpFields.push({
                search_help_search_help_id: shId, position: pos, technical_name: name,
                description: clip((fm && fm.description) || name, 40),
                is_import: refImp ? 'true' : 'false', is_export: refExp ? 'true' : 'false', ref_field_field_id: ref
            });
        });
    };
    const params = {};
    (src.searchHelpParams || []).forEach(p => { (params[p.field_field_id] = params[p.field_field_id] || []).push(p); });
    const bySeq = (a, b) => (Number(a.sequence) || 0) - (Number(b.sequence) || 0);

    (src.fields || []).filter(f => f.old_value_table && info[f.old_value_table]).sort((a, b) => a.field_id < b.field_id ? -1 : 1).forEach(f => {
        const vt = f.old_value_table, inf = info[vt];
        const ps = params[f.field_id] || [];
        const ins = ps.filter(p => p.direction === 'IN').sort(bySeq);
        const outs = ps.filter(p => p.direction === 'OUT').sort(bySeq);
        const imports = {}, exports = {};
        ins.forEach((p, i) => { if (p.assigned_field && i < inf.inputCount) { imports[i + 1] = p.assigned_field; } });
        const keyPos = inf.count;
        exports[keyPos] = (outs[0] && outs[0].assigned_field) || f.field_id;
        const shId = shRow(vt, f.description);
        shFields(shId, vt, imports, exports);
        out.fieldSearchHelp[f.field_id] = shId;
    });
    const gridDefault = {};
    (src.gridColumns || []).filter(g => g.old_value_table && info[g.old_value_table]).forEach(g => {
        const vt = g.old_value_table;
        if (!gridDefault[vt]) {
            gridDefault[vt] = shRow(vt, (src.valueTables.find(o => o.value_table_id === vt) || {}).description);
            shFields(gridDefault[vt], vt, {}, {});
            const last = out.searchHelpFields.filter(x => x.search_help_search_help_id === gridDefault[vt]).pop();
            if (last) { last.is_export = 'true'; }
        }
        out.gridSearchHelp[g.field_field_id + '|' + g.column_name] = gridDefault[vt];
    });
    return out;
}

// ── modes ───────────────────────────────────────────────────────────────────
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };

function runCsv() {
    const src = arg('src', path.join(__dirname, '..', 'db', 'data'));
    const dst = arg('out', path.join(__dirname, '..', 'db', 'data'));
    const rd = f => parseCsv(fs.readFileSync(path.join(src, 'mdm.portal-' + f + '.csv'), 'utf8'));
    const fm = rd('FieldMaster'); const gc = rd('GridColumn');
    const res = transform({
        valueTables: rd('ValueTable'),
        fields: fm.map(r => ({ field_id: r.field_id, description: r.description, old_value_table: r.value_table_value_table_id })),
        gridColumns: gc.map(r => ({ field_field_id: r.field_field_id, column_name: r.column_name, old_value_table: r.value_table_value_table_id }))
    });
    const w = (name, cols, rows) => fs.writeFileSync(path.join(dst, 'mdm.portal-' + name + '.csv'), toCsv(cols, rows));
    w('ValueTable', ['value_table_id', 'description', 'backend_table', 'source', 'field1_tech_name', 'field2_tech_name', 'field3_tech_name', 'field4_tech_name', 'field5_tech_name', 'is_active', 'last_loaded_at'], res.valueTables);
    w('SearchHelp', ['search_help_id', 'description', 'value_table_value_table_id', 'max_results', 'is_active'], res.searchHelps);
    w('SearchHelpField', ['search_help_search_help_id', 'position', 'technical_name', 'description', 'is_import', 'is_export', 'ref_field_field_id'], res.searchHelpFields);
    // FieldMaster / GridColumn: swap the value table column for the search help column
    const swap = (rows, keyFn, map) => rows.map(r => { const o = Object.assign({}, r); delete o.value_table_value_table_id; o.search_help_search_help_id = map[keyFn(r)] || ''; return o; });
    const colsOf = (rows, drop, add) => Object.keys(rows[0]).map(c => c === drop ? add : c);
    const fmNew = swap(fm, r => r.field_id, res.fieldSearchHelp);
    const gcNew = swap(gc, r => r.field_field_id + '|' + r.column_name, res.gridSearchHelp);
    w('FieldMaster', colsOf(fm, 'value_table_value_table_id', 'search_help_search_help_id'), fmNew);
    w('GridColumn', colsOf(gc, 'value_table_value_table_id', 'search_help_search_help_id'), gcNew);
    console.log(`value tables ${res.valueTables.length}, search helps ${res.searchHelps.length}, search help fields ${res.searchHelpFields.length}, ` +
        `fields linked ${Object.keys(res.fieldSearchHelp).length}, grid columns linked ${Object.keys(res.gridSearchHelp).length}`);
}

async function runExport() {
    const cds = require('@sap/cds'); const db = await cds.connect.to('db');
    const q = (t, cols) => db.run(SELECT.from(t).columns(...cols));
    const data = {
        valueTables: await q('mdm.portal.ValueTable', ['value_table_id', 'description', 'source_table', 'input_1', 'input_2', 'input_3', 'output_key_1', 'output_key_2', 'status']),
        valueListEntries: await db.run(SELECT.from('mdm.portal.ValueListEntry')),
        searchHelpParams: await db.run(SELECT.from('mdm.portal.FieldSearchHelpParam')),
        fields: (await q('mdm.portal.FieldMaster', ['field_id', 'description', 'value_table_value_table_id'])).map(r => ({ field_id: r.field_id, description: r.description, old_value_table: r.value_table_value_table_id })),
        gridColumns: (await q('mdm.portal.GridColumn', ['field_field_id', 'column_name', 'value_table_value_table_id'])).map(r => ({ field_field_id: r.field_field_id, column_name: r.column_name, old_value_table: r.value_table_value_table_id }))
    };
    fs.writeFileSync(arg('file', 'legacy-value-data.json'), JSON.stringify(data, null, 1));
    console.log('exported', Object.keys(data).map(k => k + ' ' + data[k].length).join(', '));
    process.exit(0);
}

async function runImport() {
    const cds = require('@sap/cds'); const db = await cds.connect.to('db');
    const res = transform(JSON.parse(fs.readFileSync(arg('file', 'legacy-value-data.json'), 'utf8')));
    const { INSERT, UPDATE } = cds.ql;
    const tx = db.tx();
    try {
        const ins = async (t, rows) => { if (rows.length) { await tx.run(INSERT.into(t).entries(rows)); } };
        const bool = r => Object.assign({}, r);
        await ins('mdm.portal.ValueTable', res.valueTables.map(r => Object.assign({}, r, { is_active: r.is_active === 'true', last_loaded_at: r.last_loaded_at || null })));
        await ins('mdm.portal.ValueTableEntry', res.entries.map(r => { const o = Object.assign({}, r, { is_active: true }); o.ID = cds.utils.uuid(); return o; }));
        await ins('mdm.portal.SearchHelp', res.searchHelps.map(r => Object.assign({}, r, { is_active: true })));
        await ins('mdm.portal.SearchHelpField', res.searchHelpFields.map(r => ({
            search_help_search_help_id: r.search_help_search_help_id, position: r.position, technical_name: r.technical_name, description: r.description,
            is_import: r.is_import === 'true', is_export: r.is_export === 'true', ref_field_field_id: r.ref_field_field_id || null })));
        for (const [fid, sh] of Object.entries(res.fieldSearchHelp)) {
            await tx.run(UPDATE('mdm.portal.FieldMaster').set({ search_help_search_help_id: sh }).where({ field_id: fid }));
        }
        for (const [k, sh] of Object.entries(res.gridSearchHelp)) {
            const [f, c] = k.split('|');
            await tx.run(UPDATE('mdm.portal.GridColumn').set({ search_help_search_help_id: sh }).where({ field_field_id: f, column_name: c }));
        }
        await tx.commit();
    } catch (e) { await tx.rollback(e); throw e; }
    console.log('imported: value tables', res.valueTables.length, 'entries', res.entries.length, 'search helps', res.searchHelps.length);
    process.exit(0);
}

if (require.main === module) {
    const mode = process.argv[2];
    const run = { csv: runCsv, export: runExport, import: runImport }[mode];
    if (!run) { console.error('usage: migrate-legacy-value-data.js csv|export|import'); process.exit(1); }
    Promise.resolve(run()).catch(e => { console.error(e); process.exit(1); });
}
module.exports = { transform, parseCsv, toCsv };
