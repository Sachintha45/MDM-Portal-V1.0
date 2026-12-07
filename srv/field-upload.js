'use strict';
/**
 * Maintain Fields — Excel upload (UploadFieldMasters).
 *
 * Sheet columns: Technical name | Label | Display type | Data type | Max length | Min length
 *
 *  - A field is matched by its Technical name (upper case, as on the Create screen).
 *    Unknown name → a new field; the Field ID is generated (BF0001… / MF0001…)
 *    by the normal create logic. Known name → its label, types and lengths are updated.
 *  - Delta: create + update, nothing else changes.
 *    Full:  additionally sets active fields of the chosen Master Data Type that are
 *           not in the file to inactive. Nothing is ever deleted — fields are used by
 *           roles, change requests and history.
 *  - The whole file is checked first; when any row has an error nothing is saved.
 *    Creates and updates go through the service, so ID generation, the Technical
 *    Name check and the Change History work exactly as for a field saved on screen.
 */
const cds = require('@sap/cds');

const FM = 'mdm.portal.FieldMaster';
const norm = (s) => String(s === null || s === undefined ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
const text = (s) => String(s === null || s === undefined ? '' : s).trim();

module.exports = (srv) => {
    srv.on('UploadFieldMasters', async (req) => {
        const rows = req.data.rows || [];
        const sMdt = text(req.data.master_data_type);
        const bFull = !!req.data.fullRefresh;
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

        const aExisting = await SELECT.from(FM).columns('field_id', 'technical_name', 'description', 'display_type',
            'data_type', 'length', 'min_length', 'active', 'master_data_type_master_data_type_id');
        const mExisting = new Map(aExisting.map(f => [text(f.technical_name).toUpperCase(), f]));

        // ── 1. check every row ──────────────────────────────────────────
        const errors = [];
        const plan = [];
        const mSeen = new Map();
        rows.forEach((r, i) => {
            const iRow = i + 1;
            const aErr = [];
            const sTech = text(r.technical_name).toUpperCase();
            const sDesc = text(r.description);
            const sDisp = text(r.display_type);
            const sType = text(r.data_type);
            const sMax = text(r.length);
            const sMin = text(r.min_length);

            if (!sTech) { aErr.push('Technical name is required.'); }
            else if (sTech.length > 40) { aErr.push(`Technical name "${sTech}" is longer than 40 characters.`); }
            else if (mSeen.has(sTech)) { aErr.push(`Technical name "${sTech}" is also in row ${mSeen.get(sTech)} of the file.`); }
            if (sTech) { mSeen.set(sTech, mSeen.get(sTech) || iRow); }

            if (!sDesc) { aErr.push('Label is required.'); }
            else if (sDesc.length > 100) { aErr.push('Label is longer than 100 characters.'); }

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

            if (aErr.length) { aErr.forEach(m => errors.push({ row: iRow, message: m })); return; }

            const oVals = { description: sDesc, display_type: sDispCode, data_type: sTypeCode, length: iMax, min_length: iMin };
            const oCur = mExisting.get(sTech);
            if (!oCur) {
                plan.push({ row: iRow, tech: sTech, op: 'create', data: Object.assign({
                    technical_name: sTech,
                    master_data_type_master_data_type_id: oMdt.master_data_type_id,
                    decimals: null, sap_validation: false, sap_check_id: null,
                    validation_mode: 'RULE', validation_trigger: 'FIELD', message_type: 'ERROR',
                    active: true, grid: false, source_table: '', source_field: ''
                }, oVals) });
                return;
            }
            // a field that is in the file is wanted: a Full upload also makes it active again
            const oChange = {};
            Object.keys(oVals).forEach(k => {
                const vCur = oCur[k] === undefined ? null : oCur[k];
                if (String(vCur === null ? '' : vCur) !== String(oVals[k] === null ? '' : oVals[k])) { oChange[k] = oVals[k]; }
            });
            if (bFull && oCur.active === false && oCur.master_data_type_master_data_type_id === oMdt.master_data_type_id) {
                oChange.active = true;
            }
            plan.push({ row: iRow, tech: sTech, op: Object.keys(oChange).length ? 'update' : 'same', id: oCur.field_id, data: oChange });
        });

        if (errors.length) {
            const iRows = new Set(errors.map(e => e.row)).size;
            return {
                success: false, created: 0, updated: 0, unchanged: 0, deactivated: 0, errors,
                message: `Nothing was saved: ${iRows} row(s) of the file have errors. Correct them and upload the file again.`
            };
        }

        // ── 2. save (one transaction: all or nothing) ───────────────────
        const { FieldMasters } = srv.entities;
        let created = 0, updated = 0, unchanged = 0, deactivated = 0;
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

        if (bFull) {
            const mInFile = new Set(plan.map(p => p.tech));
            const aGone = aExisting.filter(f => f.active !== false
                && f.master_data_type_master_data_type_id === oMdt.master_data_type_id
                && !mInFile.has(text(f.technical_name).toUpperCase()));
            for (const f of aGone) {
                await srv.run(UPDATE(FieldMasters, f.field_id).with({ active: false }));
                deactivated++;
            }
        }

        const sMsg = `${created} field(s) created, ${updated} updated, ${unchanged} unchanged` +
            (bFull ? `, ${deactivated} set inactive (not in the file)` : '') + '.';
        console.log(`[UploadFieldMasters] ${oMdt.master_data_type_id}${bFull ? ' FULL' : ' DELTA'}: ${sMsg}`);
        return { success: true, message: sMsg, created, updated, unchanged, deactivated, errors: [] };
    });
};
