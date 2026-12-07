'use strict';
/**
 * Field assignment by Excel upload.
 *
 * UploadSectionFields (Sections page) — sheet: Master Data Type | Parent Section | Sub Section | Field Name
 * One row per field; the row is the field's complete placement:
 *  - Parent Section (required): a main section of that Master Data Type, by its
 *    description or its Section ID.
 *  - Sub Section (optional): a sub section of that Parent Section, by description
 *    or Section ID. Empty = the field sits directly in the Parent Section (a sub
 *    section it had before is cleared).
 *  - Field Name: the field's Technical Name. A field may only appear once in a
 *    file (or several times with the same placement).
 *
 * UploadRoleFields (BP Roles page) — the same sheet plus Role
 *  - Role (required): the BP role's Technical Name (or its BP Role ID).
 *  - A field may be in several roles: one row per role.
 *  - Parent / Sub Section are optional here; when a Parent Section is given the
 *    field's section is set as on the Sections upload.
 *  - New assignments are added as Optional, at the end of the role; assignments
 *    that already exist are kept as they are.
 *
 * Both: rows without a field name are skipped (a data download lists empty
 * sections that way). The whole file is checked first; with any error nothing is
 * saved. Changes go through the service, so the checks and the field's Change
 * History work as for a change made on screen.
 */
const norm = (s) => String(s === null || s === undefined ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
const text = (s) => String(s === null || s === undefined ? '' : s).trim();
// Customer / Vendor sections and fields are Business Partner ones
const BP_ALIASES = ['CUSTOMER', 'VENDOR', 'SUPPLIER', 'BP', 'BUSINESSPARTNER'];

// master data reads + the per-row checks shared by both uploads
const loadContext = async () => {
    const aMdt = await SELECT.from('mdm.portal.MasterDataType').columns('master_data_type_id', 'description');
    const mMdt = {};
    aMdt.forEach(m => { mMdt[norm(m.master_data_type_id)] = m; mMdt[norm(m.description)] = m; });
    const oBp = aMdt.find(m => BP_ALIASES.includes(norm(m.master_data_type_id)) || BP_ALIASES.includes(norm(m.description)));
    if (oBp) { BP_ALIASES.forEach(k => { if (!mMdt[k]) { mMdt[k] = oBp; } }); }
    // the master data type a stored id belongs to (CUSTOMER → Business Partner)
    const family = (sId) => { const m = mMdt[norm(sId)]; return m ? m.master_data_type_id : sId; };

    const aGroups = await SELECT.from('mdm.portal.FieldGroup')
        .columns('group_id', 'description', 'parent_group_id_group_id', 'master_data_type_master_data_type_id');

    const aFields = await SELECT.from('mdm.portal.FieldMaster').columns('field_id', 'technical_name',
        'main_group_group_id', 'sub_group_group_id');
    const mByTech = new Map();
    aFields.forEach(f => {
        const k = text(f.technical_name).toUpperCase();
        if (!mByTech.has(k)) { mByTech.set(k, []); }
        mByTech.get(k).push(f);
    });

    // the main section a section sits under, at any depth (a sub may have its own subs)
    const mGroup = new Map(aGroups.map(g => [g.group_id, g]));
    const rootOf = (g) => {
        const seen = new Set();
        while (g && g.parent_group_id_group_id && mGroup.has(g.parent_group_id_group_id) && !seen.has(g.group_id)) {
            seen.add(g.group_id); g = mGroup.get(g.parent_group_id_group_id);
        }
        return g;
    };

    // a section by description, else by Section ID, among aPool
    const findSection = (aPool, sIn) => {
        let aHit = aPool.filter(g => norm(g.description) === norm(sIn));
        if (!aHit.length) { aHit = aPool.filter(g => g.group_id.toUpperCase() === sIn.toUpperCase()); }
        return aHit;
    };

    // → { main, sub } or null (errors reported through err)
    const placement = (r, err) => {
        const sMdtIn = text(r.master_data_type);
        const sParentIn = text(r.parent_section);
        const sSubIn = text(r.sub_section);
        const iBefore = err.count();

        const oMdt = mMdt[norm(sMdtIn)];
        if (!sMdtIn) { err('Master Data Type is required.'); }
        else if (!oMdt) { err(`Master Data Type "${sMdtIn}" is not known. Use one of: ${aMdt.map(m => m.description).join(', ')}.`); }
        if (!sParentIn) { err('Parent Section is required.'); }

        let oParent = null, oSub = null;
        if (oMdt && sParentIn) {
            const aMains = aGroups.filter(g => family(g.master_data_type_master_data_type_id) === oMdt.master_data_type_id
                && !g.parent_group_id_group_id);
            const aHit = findSection(aMains, sParentIn);
            if (!aHit.length) { err(`No Parent Section "${sParentIn}" for ${oMdt.description}.`); }
            else if (aHit.length > 1) {
                err(`"${sParentIn}" fits ${aHit.length} Parent Sections of ${oMdt.description} (${aHit.map(g => g.group_id).join(', ')}). ` +
                    'Put the Section ID in the cell instead.');
            } else { oParent = aHit[0]; }
        }
        if (oParent && sSubIn) {
            const aSubs = aGroups.filter(g => g.parent_group_id_group_id && rootOf(g) === oParent);
            const aHit = findSection(aSubs, sSubIn);
            if (!aHit.length) { err(`No Sub Section "${sSubIn}" under Parent Section "${oParent.description}" (${oParent.group_id}).`); }
            else if (aHit.length > 1) {
                err(`"${sSubIn}" fits ${aHit.length} Sub Sections of ${oParent.group_id} (${aHit.map(g => g.group_id).join(', ')}). ` +
                    'Put the Section ID in the cell instead.');
            } else { oSub = aHit[0]; }
        }
        return err.count() > iBefore ? null : { main: oParent.group_id, sub: oSub ? oSub.group_id : null };
    };

    const field = (sField, err) => {
        const aF = mByTech.get(sField) || [];
        if (!aF.length) { err(`Field "${sField}" does not exist (Field Name = the field's Technical Name).`); return null; }
        if (aF.length > 1) { err(`Field "${sField}" exists more than once (${aF.map(f => f.field_id).join(', ')}).`); return null; }
        return aF[0];
    };

    return { placement, field };
};

// error collector for one row
const rowErrors = (errors, iRow) => {
    const err = (m) => errors.push({ row: iRow, message: m });
    err.count = () => errors.length;
    return err;
};

// one placement per field in a file: records it in mPlan, or reports a conflict
const planPlacement = (mPlan, oField, oPlace, iRow, sField, err) => {
    const oPrev = mPlan.get(oField.field_id);
    if (!oPrev) { mPlan.set(oField.field_id, { row: iRow, main: oPlace.main, sub: oPlace.sub, field: oField }); return; }
    if (oPrev.main !== oPlace.main || oPrev.sub !== oPlace.sub) {
        err(`Field ${sField} is also in row ${oPrev.row} with a different section ` +
            `(${oPrev.main}${oPrev.sub ? ' / ' + oPrev.sub : ''}).`);
    }
};

const rejected = (errors, extra) => Object.assign({
    success: false, errors,
    message: `Nothing was saved: ${new Set(errors.map(e => e.row)).size} row(s) of the file have errors. ` +
        'Correct them and upload the file again.'
}, extra);

// save the section placements of mPlan → { updated, unchanged } (throws with the row on failure)
const savePlacements = async (srv, mPlan) => {
    const { FieldMasters } = srv.entities;
    let updated = 0, unchanged = 0;
    for (const p of mPlan.values()) {
        const f = p.field;
        if ((f.main_group_group_id || null) === p.main && (f.sub_group_group_id || null) === p.sub) { unchanged++; continue; }
        try {
            await srv.run(UPDATE(FieldMasters, f.field_id).with({ main_group_group_id: p.main, sub_group_group_id: p.sub }));
        } catch (e) {
            e.message = `Row ${p.row} (field ${f.field_id}): ${e.message}`;
            throw e;
        }
        updated++;
    }
    return { updated, unchanged };
};


module.exports = (srv) => {
    srv.on('UploadSectionFields', async (req) => {
        const rows = req.data.rows || [];
        if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
        const ctx = await loadContext();

        // ── 1. check every row ──────────────────────────────────────────
        const errors = [];
        const mPlan = new Map();      // field_id → { row, main, sub, field }
        let skipped = 0;
        rows.forEach((r, i) => {
            const iRow = i + 1;
            const sField = text(r.field).toUpperCase();
            if (!sField) { skipped++; return; }               // no field: nothing to assign
            const err = rowErrors(errors, iRow);
            const iBefore = errors.length;
            const oPlace = ctx.placement(r, err);
            const oField = ctx.field(sField, err);
            if (errors.length > iBefore) { return; }
            planPlacement(mPlan, oField, oPlace, iRow, sField, err);
        });
        if (errors.length) { return rejected(errors, { updated: 0, unchanged: 0, skipped }); }

        // ── 2. save (one transaction: all or nothing) ───────────────────
        let res;
        try { res = await savePlacements(srv, mPlan); }
        catch (e) { return req.reject(e.status || 400, `${e.message} Nothing was saved.`); }
        const sMsg = `${res.updated} field(s) assigned to their section, ${res.unchanged} already there` +
            (skipped ? `; ${skipped} row(s) without a field name skipped` : '') + '.';
        console.log(`[UploadSectionFields] ${sMsg}`);
        return { success: true, message: sMsg, updated: res.updated, unchanged: res.unchanged, skipped, errors: [] };
    });

    srv.on('UploadRoleFields', async (req) => {
        const rows = req.data.rows || [];
        if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
        const ctx = await loadContext();

        const aRoles = await SELECT.from('mdm.portal.BPRole').columns('role_id', 'technical_name', 'description', 'account_scope');
        const aLinks = await SELECT.from('mdm.portal.BPRoleField').columns('role_role_id', 'field_field_id', 'sequence');
        const mHave = new Set(aLinks.map(l => l.role_role_id + '|' + l.field_field_id));
        const mMaxSeq = {};
        aLinks.forEach(l => { mMaxSeq[l.role_role_id] = Math.max(mMaxSeq[l.role_role_id] || 0, l.sequence || 0); });

        // ── 1. check every row ──────────────────────────────────────────
        const errors = [];
        const mPlan = new Map();      // field_id → placement (rows that give a Parent Section)
        const mAssign = new Map();    // role|field → { row, role, field }
        let skipped = 0;
        rows.forEach((r, i) => {
            const iRow = i + 1;
            const sField = text(r.field).toUpperCase();
            if (!sField) { skipped++; return; }
            const err = rowErrors(errors, iRow);
            const iBefore = errors.length;

            const sRoleIn = text(r.role);
            let oRole = null;
            if (!sRoleIn) { err('Role is required (the BP role\'s Technical Name).'); }
            else {
                oRole = aRoles.find(o => text(o.technical_name).toUpperCase() === sRoleIn.toUpperCase())
                    || aRoles.find(o => o.role_id.toUpperCase() === sRoleIn.toUpperCase()) || null;
                if (!oRole) { err(`BP role "${sRoleIn}" does not exist (Role = the role's Technical Name).`); }
            }

            const bSection = !!(text(r.parent_section) || text(r.sub_section));
            const oPlace = bSection ? ctx.placement(r, err) : null;
            const oField = ctx.field(sField, err);
            if (errors.length > iBefore) { return; }

            if (oPlace) { planPlacement(mPlan, oField, oPlace, iRow, sField, err); }
            const k = oRole.role_id + '|' + oField.field_id;
            if (!mAssign.has(k)) { mAssign.set(k, { row: iRow, role: oRole, field: oField }); }
        });
        if (errors.length) { return rejected(errors, { assigned: 0, unchanged: 0, sectioned: 0, skipped }); }

        // ── 2. save (one transaction: all or nothing) ───────────────────
        const { BPRoleFields } = srv.entities;
        let assigned = 0, unchanged = 0, res;
        try {
            res = await savePlacements(srv, mPlan);
            for (const a of mAssign.values()) {
                if (mHave.has(a.role.role_id + '|' + a.field.field_id)) { unchanged++; continue; }
                mMaxSeq[a.role.role_id] = (mMaxSeq[a.role.role_id] || 0) + 10;
                try {
                    await srv.run(INSERT.into(BPRoleFields).entries({
                        role_role_id: a.role.role_id, field_field_id: a.field.field_id,
                        field_status: 'OPTIONAL', sequence: mMaxSeq[a.role.role_id], read_only: false
                    }));
                } catch (e) {
                    e.message = `Row ${a.row} (field ${a.field.field_id}, role ${a.role.technical_name}): ${e.message}`;
                    throw e;
                }
                assigned++;
            }
        } catch (e) { return req.reject(e.status || 400, `${e.message} Nothing was saved.`); }

        const sMsg = `${assigned} field(s) assigned to BP roles, ${unchanged} already assigned` +
            (res.updated ? `; ${res.updated} field(s) moved to their section` : '') +
            (skipped ? `; ${skipped} row(s) without a field name skipped` : '') + '.';
        console.log(`[UploadRoleFields] ${sMsg}`);
        return { success: true, message: sMsg, assigned, unchanged, sectioned: res.updated, skipped, errors: [] };
    });
};
