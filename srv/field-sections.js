'use strict';
/**
 * One SAP field in several sections.
 *
 * A field (FieldMaster) sits in one section: its sub section, else its main section.
 * To have the same SAP field (technical name) in a second section, e.g. Customer No in
 * two child sections, the second section gets a copy of the field: the same technical
 * name and settings under a Field ID of its own. Each copy has its own value on a
 * request and is assigned to BP roles on its own.
 *
 * Rule: a technical name may be used again only in another section — once per section.
 */
const cds = require('@sap/cds');

const FM = 'mdm.portal.FieldMaster';
const text = (s) => String(s === null || s === undefined ? '' : s).trim();
const placeOf = (f) => f.sub_group_group_id || f.main_group_group_id || null;
const PLACE_COLS = ['field_id', 'technical_name', 'main_group_group_id', 'sub_group_group_id'];
// not taken over into a copy
const OWN_COLS = ['field_id', 'createdAt', 'createdBy', 'modifiedAt', 'modifiedBy'];

// puts a copy of the field into the section { main, sub } → the new Field ID
async function copyField(srv, sFieldId, oPlace) {
    const oRow = await SELECT.one.from(FM).where({ field_id: sFieldId });
    if (!oRow) { throw Object.assign(new Error(`Field ${sFieldId} does not exist.`), { status: 404 }); }
    const oNew = Object.assign({}, oRow, { main_group_group_id: oPlace.main, sub_group_group_id: oPlace.sub });
    OWN_COLS.forEach((c) => { delete oNew[c]; });
    // the copy belongs to the Master Data Type of its section (this also decides its Field ID)
    const oSec = await SELECT.one.from('mdm.portal.FieldGroup').columns('master_data_type_master_data_type_id')
        .where({ group_id: oPlace.sub || oPlace.main });
    if (oSec && oSec.master_data_type_master_data_type_id) {
        oNew.master_data_type_master_data_type_id = oSec.master_data_type_master_data_type_id;
    }
    await srv.run(INSERT.into(srv.entities.FieldMasters).entries(oNew));
    const aSame = await SELECT.from(FM).columns(...PLACE_COLS).where({ technical_name: oRow.technical_name });
    const oCopy = aSame.find((f) => f.field_id !== sFieldId && placeOf(f) === (oPlace.sub || oPlace.main));
    if (!oCopy) { throw new Error(`The copy of field ${sFieldId} was not created.`); }
    // grid columns and dropdown values belong to the field
    for (const e of ['mdm.portal.GridColumn', 'mdm.portal.FieldOption', 'mdm.portal.GridColumnOption']) {
        const aRows = await SELECT.from(e).where({ field_field_id: sFieldId });
        if (!aRows.length) { continue; }
        await INSERT.into(e).entries(aRows.map((r) => {
            const o = Object.assign({}, r, { field_field_id: oCopy.field_id });
            OWN_COLS.forEach((c) => { delete o[c]; });
            return o;
        }));
    }
    return oCopy.field_id;
}

// Deletes one record through the service like a delete on screen: the request carries the
// key in data and params, so the delete checks and the Change History of the entity run.
const deleteByKey = (srv, oEntity, oKey) => srv.send({
    event: 'DELETE', query: DELETE.from(oEntity, oKey),      // key in the path: req.subject is this one record
    data: Object.assign({}, oKey), params: [Object.assign({}, oKey)]
});

const moveField = (srv, sFieldId, oPlace) => srv.run(UPDATE(srv.entities.FieldMasters, sFieldId)
    .with({ main_group_group_id: oPlace.main, sub_group_group_id: oPlace.sub }));

module.exports = (srv) => {
    // ── a technical name once per section ───────────────────────────────
    srv.before(['CREATE', 'UPDATE'], 'FieldMasters', async (req) => {
        const bCreate = req.event === 'CREATE';
        for (const d of (Array.isArray(req.data) ? req.data : [req.data || {}])) {
            if (!bCreate && !['technical_name', 'main_group_group_id', 'sub_group_group_id'].some((c) => c in d)) { continue; }
            if (typeof d.technical_name === 'string') { d.technical_name = d.technical_name.trim(); }
            if (!bCreate && 'technical_name' in d && !d.technical_name) { return req.reject(400, 'Technical Name is required.'); }
            const oOld = bCreate ? null : await SELECT.one.from(req.subject).columns(...PLACE_COLS);
            const f = Object.assign({}, oOld, d);
            if (!f.technical_name) { continue; }
            const aSame = (await SELECT.from(FM).columns(...PLACE_COLS).where({ technical_name: f.technical_name }))
                .filter((x) => !oOld || x.field_id !== oOld.field_id);
            if (!aSame.length) { continue; }
            const sPlace = placeOf(f);
            const oHit = aSame.find((x) => placeOf(x) === sPlace);
            if (oHit) {
                return req.reject(409, sPlace
                    ? `Technical Name "${f.technical_name}" is already in section ${sPlace} (Field ID ${oHit.field_id}).`
                    : `Technical Name "${f.technical_name}" already exists without a section (Field ID ${oHit.field_id}).`);
            }
            // a second field of that name is only created in a section
            if (!sPlace && (bCreate || f.technical_name !== oOld.technical_name)) {
                return req.reject(409, `Technical Name "${f.technical_name}" already exists (Field ID ${aSame[0].field_id}). ` +
                    'To use it in another section, open that section and choose Assign Fields.');
            }
        }
    });

    // ── Assign Fields of a section ──────────────────────────────────────
    srv.on('AssignFieldsToSection', async (req) => {
        const sGroup = text(req.data.group_id);
        const aIds = [...new Set((req.data.field_ids || []).map(text).filter(Boolean))];
        const bKeep = !!req.data.keep;
        const oGroup = sGroup && await SELECT.one.from('mdm.portal.FieldGroup')
            .columns('group_id', 'parent_group_id_group_id').where({ group_id: sGroup });
        if (!oGroup) { return req.reject(404, `Section "${sGroup}" does not exist.`); }
        if (!aIds.length) { return req.reject(400, 'Select at least one field.'); }
        const sParent = oGroup.parent_group_id_group_id || null;
        const oPlace = sParent ? { main: sParent, sub: sGroup } : { main: sGroup, sub: null };
        const aFields = await SELECT.from(FM).columns(...PLACE_COLS).where({ field_id: { in: aIds } });
        let moved = 0;
        const created = [];
        for (const sId of aIds) {
            const f = aFields.find((x) => x.field_id === sId);
            if (!f) { return req.reject(404, `Field ${sId} does not exist. Nothing was saved.`); }
            const sAt = placeOf(f);
            if (sAt === sGroup) { continue; }
            try {
                // without a section, or directly in the parent of this section: just moves in
                if (bKeep && sAt && sAt !== sParent) { created.push({ field_id: await copyField(srv, sId, oPlace), copy_of: sId }); }
                else { await moveField(srv, sId, oPlace); moved++; }
            } catch (e) { return req.reject(e.status || Number(e.code) || 400, `${e.message} Nothing was saved.`); }
        }
        return { message: [moved ? `${moved} field(s) assigned to ${sGroup}` : '',
            created.length ? `${created.length} field(s) also added to ${sGroup}` : ''].filter(Boolean).join(', ') + '.', created };
    });
};
Object.assign(module.exports, { copyField, moveField, placeOf, deleteByKey });
