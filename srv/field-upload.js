'use strict';
/**
 * Maintain Fields — Excel upload (UploadFieldMasters).
 *
 * Sheet columns: Technical Name | Label | Description | Display Type | Data Type | Max Length | Min Length
 *                | Backend table ID
 * Older files may also have Search Help and Search Help Description.
 *
 *  - Description (optional): the field's long text (long_description). Empty → saved text is kept.
 *  - Backend table ID (optional): the SAP table of the field, e.g. BUT000 (source_table).
 *    Empty → the saved table is kept: the S/4 mapping and the value lookups read it.
 *  - Search Help Description (optional column): the description of an existing search help,
 *    mapped to its ID (case and extra spaces ignored). Either column may be used; when both
 *    are filled they must name the same search help. A description shared by several
 *    search helps needs the ID.
 *  - Search Help (Search Help ID, optional column): filled → the field becomes an Input
 *    field with that search help (stored as display type SEARCH_HELP, i.e. "Search Help"
 *    ticked on the detail screen; Data Check is switched off, a field has one or the other).
 *    Empty, or column not in the file → left as it is (cleared on the field's screen).
 *
 *  - A field is matched by its Technical name (upper case, as on the Create screen).
 *    Unknown name → a new field; the Field ID is generated (BF0001… / MF0001…)
 *    by the normal create logic. Known name → its label, types and lengths are updated.
 *  - Delta (default): create + update, nothing else changes: fields that are not in the
 *    file stay as they are, and an empty optional cell (Min length …) keeps the saved value.
 *  - Full: the fields are rewritten with the file (an empty Min length, Description or
 *    Backend table ID cell clears the value; a column that is not in the file is left
 *    alone), and the fields of the chosen Master Data Type that are not in the file are
 *    deleted. A field that a BP role or a search help uses is kept and reported.
 *  - The whole file is checked first; when any row has an error nothing is saved.
 *    Creates and updates go through the service, so ID generation, the Technical
 *    Name check and the Change History work exactly as for a field saved on screen.
 */
const cds = require('@sap/cds');
const { deleteByKey } = require('./field-sections');

const FM = 'mdm.portal.FieldMaster';
const norm = (s) => String(s === null || s === undefined ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
const text = (s) => String(s === null || s === undefined ? '' : s).trim();

module.exports = (srv) => {
    srv.on('UploadFieldMasters', async (req) => {
        const rows = req.data.rows || [];
        const sMdt = text(req.data.master_data_type);
        const bFull = text(req.data.mode).toUpperCase() === 'FULL';
        // a cell of a column that is in the file (null / undefined = no such column)
        const hasCol = (v) => v !== null && v !== undefined;
        if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }

        const oMdt = sMdt && await SELECT.one.from('mdm.portal.MasterDataType').where({ master_data_type_id: sMdt });
        if (!oMdt) { return req.reject(400, 'Choose the Master Data Type of the fields in the file.'); }

        // Display / data type: the code (INPUT) or the name (Input, Search Help …)
        const mDisplay = {};
        (await SELECT.from('mdm.portal.MetaDisplayType').columns('display_type_id', 'display_type_name', 'active'))
            .filter(d => d.active !== false)
            .forEach(d => { mDisplay[norm(d.display_type_id)] = d.display_type_id; mDisplay[norm(d.display_type_name)] = d.display_type_id; });
        const mData = {};
        (await SELECT.from('mdm.portal.MetaDataType').columns('code', 'description'))
            .forEach(d => { mData[norm(d.code)] = d.code; mData[norm(d.description)] = d.code; });
        const sDisplayList = [...new Set(Object.values(mDisplay))].join(', ');
        const sDataList = [...new Set(Object.values(mData))].join(', ');

        // Value tables (reference data) indexed by SAP reference table (backend_table)
        const aVtAll = await SELECT.from('mdm.portal.ValueTable').columns('value_table_id', 'backend_table');
        const mVtByBt = new Map();
        aVtAll.forEach(v => { const k = norm(v.backend_table); if (k) { mVtByBt.set(k, (mVtByBt.get(k) || []).concat(v)); } });

        // Search helps by ID (case ignored) and by description (case and extra spaces ignored)
        const aShAll = await SELECT.from('mdm.portal.SearchHelp').columns('search_help_id', 'description', 'is_active', 'value_table_value_table_id');
        const mSh = new Map(aShAll.map(h => [text(h.search_help_id).toUpperCase(), h]));
        const shDesc = (s) => text(s).toLowerCase().replace(/\s+/g, ' ');
        const mShByDesc = new Map();
        aShAll.forEach(h => {
            const k = shDesc(h.description);
            if (k) { mShByDesc.set(k, (mShByDesc.get(k) || []).concat(h)); }
        });

        const aExisting = await SELECT.from(FM).columns('field_id', 'technical_name', 'description', 'display_type',
            'data_type', 'length', 'min_length', 'active', 'master_data_type_master_data_type_id',
            'long_description', 'source_table', 'grid', 'search_help_search_help_id', 'sap_validation', 'sap_check_id');
        // a technical name can be used in several sections (one field each): the Field ID tells which
        const mExisting = new Map();
        aExisting.forEach(f => {
            const k = text(f.technical_name).toUpperCase();
            mExisting.set(k, (mExisting.get(k) || []).concat(f));
        });
        const bTrue = v => v === true || v === 1 || v === 'true';
        const same = (vCur, vNew) => typeof vNew === 'boolean'
            ? bTrue(vCur) === vNew
            : String(vCur === null || vCur === undefined ? '' : vCur) === String(vNew === null || vNew === undefined ? '' : vNew);

        // ── 1. check every row ──────────────────────────────────────────
        const errors = [];
        const plan = [];
        const mSeen = new Map();
        rows.forEach((r, i) => {
            const iRow = i + 1;
            const aErr = [];
            const sTech = text(r.technical_name).toUpperCase();
            const aSame = (sTech && mExisting.get(sTech)) || [];
            const sId = text(r.field_id).toUpperCase();
            const oCur = aSame.length > 1 ? aSame.find(f => f.field_id.toUpperCase() === sId) : aSame[0];
            const sKey = aSame.length > 1 && oCur ? oCur.field_id : sTech;
            const sDesc = text(r.description);
            const sDisp = text(r.display_type);
            const sType = text(r.data_type);
            const sMax = text(r.length);
            const sMin = text(r.min_length);
            const sLong = text(r.long_description);
            const sTable = text(r.source_table).toUpperCase();

            if (!sTech) { aErr.push('Technical name is required.'); }
            else if (sTech.length > 40) { aErr.push(`Technical name "${sTech}" is longer than 40 characters.`); }
            else if (aSame.length > 1 && !oCur) {
                aErr.push(`Technical name "${sTech}" is used in ${aSame.length} sections (Field IDs ${aSame.map(f => f.field_id).join(', ')}): ` +
                    'add a "Field ID" column with the field to change (Download Data has it).');
            }
            else if (mSeen.has(sKey)) { aErr.push(`Technical name "${sTech}" is also in row ${mSeen.get(sKey)} of the file.`); }
            if (sKey) { mSeen.set(sKey, mSeen.get(sKey) || iRow); }

            if (!sDesc) { aErr.push('Label is required.'); }
            else if (sDesc.length > 100) { aErr.push('Label is longer than 100 characters.'); }

            if (sLong.length > 255) { aErr.push('Description is longer than 255 characters.'); }
            if (sTable.length > 40) { aErr.push('Backend table ID is longer than 40 characters.'); }

            const sDispCode = mDisplay[norm(sDisp)];
            if (!sDisp) { aErr.push('Display type is required.'); }
            else if (!sDispCode) { aErr.push(`Display type "${sDisp}" is not known. Use one of: ${sDisplayList}.`); }

            const sTypeCode = mData[norm(sType)];
            if (!sType) { aErr.push('Data type is required.'); }
            else if (!sTypeCode) { aErr.push(`Data type "${sType}" is not known. Use one of: ${sDataList}.`); }

            let iMax = null;
            let iMin = null;
            if (!sMax) { aErr.push('Max length is required.'); }
            else if (!/^\d+$/.test(sMax) || Number(sMax) <= 0) { aErr.push(`Max length "${sMax}" must be a whole number greater than 0.`); }
            else { iMax = Number(sMax); }
            if (sMin) {
                if (!/^\d+$/.test(sMin)) { aErr.push(`Min length "${sMin}" must be a whole number.`); }
                else {
                    iMin = Number(sMin);
                    if (iMax !== null && iMin > iMax) { aErr.push(`Min length (${iMin}) cannot be greater than the Max length (${iMax}).`); }
                }
            }

            // Search Help: given by its ID and/or its description.
            // undefined = neither column in the file (leave as it is), null = none, else the ID
            let sShId;
            const bShIdCol = r.search_help !== null && r.search_help !== undefined;
            const bShDescCol = r.search_help_desc !== null && r.search_help_desc !== undefined;
            if (bShIdCol || bShDescCol) {
                let sSh = bShIdCol ? text(r.search_help).toUpperCase() : '';
                const sShD = bShDescCol ? text(r.search_help_desc) : '';
                let bShErr = false;
                if (sShD) {
                    const aMatch = mShByDesc.get(shDesc(sShD)) || [];
                    if (!aMatch.length) {
                        aErr.push(`Search help description "${sShD}" does not match any search help.`); bShErr = true;
                    } else if (sSh) {
                        if (!aMatch.some(h => text(h.search_help_id).toUpperCase() === sSh)) {
                            aErr.push(`Search help "${sSh}" does not have the description "${sShD}" ` +
                                `(that description belongs to ${aMatch.map(h => h.search_help_id).join(', ')}).`);
                            bShErr = true;
                        }
                    } else {
                        const aAct = aMatch.filter(h => h.is_active !== false);
                        const aUse = aAct.length ? aAct : aMatch;
                        if (aUse.length > 1) {
                            aErr.push(`Search help description "${sShD}" is used by more than one search help ` +
                                `(${aUse.map(h => h.search_help_id).join(', ')}): enter the Search Help ID.`);
                            bShErr = true;
                        } else { sSh = text(aUse[0].search_help_id).toUpperCase(); }
                    }
                }
                if (bShErr) {
                    // reported above
                } else if (sSh) {
                    const oSh = mSh.get(sSh);
                    if (!oSh) { aErr.push(`Search help "${sSh}" does not exist.`); }
                    else if (oSh.is_active === false) { aErr.push(`Search help "${sSh}" is inactive.`); }
                    else { sShId = oSh.search_help_id; }
                    if (sDispCode && sDispCode !== 'INPUT' && sDispCode !== 'SEARCH_HELP') {
                        aErr.push(`A search help needs Display type Input (the file has "${sDisp}").`);
                    }
                    if (oCur && bTrue(oCur.grid)) {
                        aErr.push(`Field ${oCur.field_id} is a Grid field: set search helps on its grid columns, not on the field.`);
                    }
                } else if (oCur) {
                    // empty cell: the field keeps the search help it has
                    if (sDispCode === 'SEARCH_HELP' && !oCur.search_help_search_help_id) {
                        aErr.push('Search Help (Search Help ID or Search Help Description) is required when the Display type is Search Help.');
                    }
                } else if (sDispCode === 'SEARCH_HELP') {
                    aErr.push('Search Help (Search Help ID or Search Help Description) is required when the Display type is Search Help.');
                } else {
                    sShId = null;
                }
            }

            if (aErr.length) { aErr.forEach(m => errors.push({ row: iRow, message: m })); return; }

            const bGridTable = sDispCode === 'GRID_TABLE';
            const bGridField = r.is_grid_field === true || bGridTable;
            const oVals = { description: sDesc, display_type: sDispCode, data_type: sTypeCode, length: iMax, min_length: iMin, grid: bGridTable };
            // is_grid_field: from the Grid Field column (X), or auto-set for Grid Table fields; null = column not in file
            if (r.is_grid_field !== null && r.is_grid_field !== undefined) { oVals.is_grid_field = bGridField; }
            else if (bGridTable) { oVals.is_grid_field = true; }
            if (sShId) {
                // "Search Help" ticked: Input field with this search help, Data Check off
                Object.assign(oVals, { display_type: 'SEARCH_HELP', search_help_search_help_id: sShId,
                    sap_validation: false, sap_check_id: null });
            } else if (sShId === null) {
                oVals.search_help_search_help_id = null;
            } else if (oCur && oCur.display_type === 'SEARCH_HELP' && sDispCode === 'INPUT') {
                // no Search Help column in the file: such a field is an Input field with
                // "Search Help" ticked (the download lists it as INPUT), so it stays one
                oVals.display_type = 'SEARCH_HELP';
            }
            // Auto-assign search help: if the field has a SAP reference table and there is a
            // reference data table with the same backend_table that has an active search help,
            // make the field a search help field
            if (!oVals.search_help_search_help_id && sTable && sDispCode === 'INPUT') {
                const aVt = mVtByBt.get(norm(sTable)) || [];
                if (aVt.length) {
                    const vtId = aVt[0].value_table_id;
                    const oActiveSh = aShAll.filter(h => h.value_table_value_table_id === vtId && h.is_active !== false)[0];
                    if (oActiveSh) {
                        Object.assign(oVals, { display_type: 'SEARCH_HELP', search_help_search_help_id: oActiveSh.search_help_id });
                    }
                }
            }
            // empty cell: Delta keeps the saved value, Full clears it
            if (oCur && iMin === null && !(bFull && hasCol(r.min_length))) { delete oVals.min_length; }
            if (sLong) { oVals.long_description = sLong; } else if (bFull && oCur && hasCol(r.long_description)) { oVals.long_description = null; }
            if (sTable) { oVals.source_table = sTable; } else if (bFull && oCur && hasCol(r.source_table)) { oVals.source_table = ''; }
            if (!oCur) {
                plan.push({ row: iRow, tech: sTech, op: 'create', data: Object.assign({
                    technical_name: sTech,
                    master_data_type_master_data_type_id: oMdt.master_data_type_id,
                    decimals: null, sap_validation: false, sap_check_id: null,
                    validation_mode: 'RULE', validation_trigger: 'FIELD', message_type: 'ERROR',
                    active: true, grid: false, is_grid_field: false, source_table: '', source_field: ''
                }, oVals) });
                return;
            }
            const oChange = {};
            Object.keys(oVals).forEach(k => {
                if (!same(oCur[k], oVals[k])) { oChange[k] = oVals[k]; }
            });
            plan.push({ row: iRow, tech: sTech, op: Object.keys(oChange).length ? 'update' : 'same', id: oCur.field_id, data: oChange });
        });

        if (errors.length) {
            const iRows = new Set(errors.map(e => e.row)).size;
            return {
                success: false, created: 0, updated: 0, unchanged: 0, deleted: 0, kept: [], errors,
                message: `Nothing was saved: ${iRows} row(s) of the file have errors. Correct them and upload the file again.`
            };
        }

        // ── 2. save (one transaction: all or nothing) ───────────────────
        const { FieldMasters } = srv.entities;
        let created = 0, updated = 0, unchanged = 0;
        for (const p of plan) {
            try {
                if (p.op === 'create') {
                    await srv.run(INSERT.into(FieldMasters).entries(p.data));
                    created++;
                } else if (p.op === 'update') {
                    await srv.run(UPDATE(FieldMasters, p.id).with(p.data));
                    updated++;
                } else {
                    unchanged++;
                }
            } catch (e) {
                return req.reject(e.status || e.code || 400, `Row ${p.row}: ${e.message} Nothing was saved.`);
            }
        }

        // ── 3. Full: ALL fields not in the file are deleted (not just the chosen Master Data Type) ──
        let deleted = 0; const kept = [];
        if (bFull) {
            // Fields in the file: matched by ID or by technical name
            const oInFile = new Set(plan.filter(p => p.id).map(p => p.id));
            const oTechInFile = new Set(plan.map(p => p.tech));
            // Also keep newly created fields (no existing ID yet, matched by tech name)
            const aGone = aExisting.filter(f => !oInFile.has(f.field_id) && !oTechInFile.has(text(f.technical_name).toUpperCase()));
            const aIds = aGone.map(f => f.field_id);
            // Check which fields are still used by existing BP roles or search helps
            const existingRoles = new Set((await SELECT.from('mdm.portal.BPRole').columns('role_id')).map(r => r.role_id));
            const existingShIds = new Set((await SELECT.from('mdm.portal.SearchHelp').columns('search_help_id')).map(r => r.search_help_id));
            const mUsed = new Map();
            const use = (id, s) => mUsed.set(id, [...new Set((mUsed.get(id) || []).concat(s))]);
            for (let i = 0; i < aIds.length; i += 500) {
                const aPart = aIds.slice(i, i + 500);
                (await SELECT.from('mdm.portal.BPRoleField').columns('role_role_id', 'field_field_id').where({ field_field_id: { in: aPart } }))
                    .filter(x => existingRoles.has(x.role_role_id))
                    .forEach(x => use(x.field_field_id, `BP role ${x.role_role_id}`));
                (await SELECT.from('mdm.portal.BPRolePrereqField').columns('role_role_id', 'field_field_id').where({ field_field_id: { in: aPart } }))
                    .filter(x => existingRoles.has(x.role_role_id))
                    .forEach(x => use(x.field_field_id, `BP role ${x.role_role_id} (prerequisite)`));
                (await SELECT.from('mdm.portal.SearchHelpField').columns('search_help_search_help_id', 'ref_field_field_id').where({ ref_field_field_id: { in: aPart } }))
                    .filter(x => existingShIds.has(x.search_help_search_help_id))
                    .forEach(x => use(x.ref_field_field_id, `search help ${x.search_help_search_help_id}`));
                // Clean up orphan role-field references for deleted roles
                const aOrphanRoleRefs = (await SELECT.from('mdm.portal.BPRoleField').columns('role_role_id', 'field_field_id').where({ field_field_id: { in: aPart } }))
                    .filter(x => !existingRoles.has(x.role_role_id));
                for (const x of aOrphanRoleRefs) {
                    await DELETE.from('mdm.portal.BPRoleField').where({ field_field_id: x.field_field_id, role_role_id: x.role_role_id });
                }
                const aOrphanPrereqRefs = (await SELECT.from('mdm.portal.BPRolePrereqField').columns('role_role_id', 'field_field_id').where({ field_field_id: { in: aPart } }))
                    .filter(x => !existingRoles.has(x.role_role_id));
                for (const x of aOrphanPrereqRefs) {
                    await DELETE.from('mdm.portal.BPRolePrereqField').where({ field_field_id: x.field_field_id, role_role_id: x.role_role_id });
                }
                const aOrphanShRefs = (await SELECT.from('mdm.portal.SearchHelpField').columns('search_help_search_help_id', 'ref_field_field_id').where({ ref_field_field_id: { in: aPart } }))
                    .filter(x => !existingShIds.has(x.search_help_search_help_id));
                for (const x of aOrphanShRefs) {
                    await DELETE.from('mdm.portal.SearchHelpField').where({ ref_field_field_id: x.ref_field_field_id, search_help_search_help_id: x.search_help_search_help_id });
                }
            }
            console.log(`[MDM] Full Upload: ${aGone.length} field(s) not in file, ${mUsed.size} in use`);
            for (const f of aGone) {
                if (mUsed.has(f.field_id)) { kept.push(`${f.field_id} (${f.technical_name}): used by ${mUsed.get(f.field_id).join(', ')}`); continue; }
                try {
                    await DELETE.from('mdm.portal.FieldOption').where({ field_field_id: f.field_id });
                    await DELETE.from('mdm.portal.GridColumnOption').where({ field_field_id: f.field_id });
                    await DELETE.from('mdm.portal.GridColumn').where({ field_field_id: f.field_id });
                    await deleteByKey(srv, FieldMasters, { field_id: f.field_id });
                    deleted++;
                } catch (e) {
                    console.error(`[MDM] Could not delete field ${f.field_id}:`, e.message);
                    kept.push(`${f.field_id} (${f.technical_name}): ${e.message}`);
                }
            }
        }

        const sMsg = `${created} field(s) created, ${updated} updated, ${unchanged} unchanged` +
            (bFull ? `, ${deleted} deleted (not in the file)${kept.length ? `, ${kept.length} not in the file kept because they are in use` : ''}.` : '.');
        console.log(`[UploadFieldMasters] ${oMdt.master_data_type_id}: ${sMsg}`);
        return { success: true, message: sMsg, created, updated, unchanged, deleted, kept, errors: [] };
    });
};
