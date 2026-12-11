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
 *  - Master Data Type / Parent / Sub Section are for reference only: this upload
 *    never changes a field's section (use the Sections upload for that).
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


/*
 * UploadSections (Sections page) — sheet: Section ID | Master Data Type | Label | Parent Section | Field ID
 * One row per section, or one row per field of a section (the section columns repeated):
 *  - Section ID: an existing Section ID updates that section (Label, Parent Section).
 *    Empty, or a key of your own (e.g. NEW1), creates a new section; its real ID is
 *    generated (BPG0001 …). The key lets other rows of the file name it as their parent.
 *  - Master Data Type (required for a new section): description or ID. The Master Data
 *    Type of an existing section is not changed by the upload.
 *  - Label (required for a new section).
 *  - Parent Section (optional; empty = a parent section, or for an existing section: keep
 *    its parent): an existing Section ID, the label
 *    of a parent section of that Master Data Type, or a Section ID / key / label of a
 *    section in the same file.
 *  - Field ID (optional): the field is put into the section (a field's Field ID, or its
 *    Technical Name when that is unique).
 * New sections are added active, at the end of their level. All rows are checked first
 * and everything is saved in one transaction: with any error nothing is saved. Sections
 * are created through the service, so the checks of the Sections screen apply.
 */
const uploadSections = async (srv, req) => {
    const rows = req.data.rows || [];
    if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }

    const aMdt = await SELECT.from('mdm.portal.MasterDataType').columns('master_data_type_id', 'description');
    const mMdt = {};
    aMdt.forEach(m => { mMdt[norm(m.master_data_type_id)] = m; mMdt[norm(m.description)] = m; });
    const oBp = aMdt.find(m => BP_ALIASES.includes(norm(m.master_data_type_id)) || BP_ALIASES.includes(norm(m.description)));
    if (oBp) { BP_ALIASES.forEach(k => { if (!mMdt[k]) { mMdt[k] = oBp; } }); }
    const family = (sId) => { const m = mMdt[norm(sId)]; return m ? m.master_data_type_id : sId; };

    const aGroups = await SELECT.from('mdm.portal.FieldGroup')
        .columns('group_id', 'description', 'parent_group_id_group_id', 'master_data_type_master_data_type_id', 'sequence');
    const mById = new Map(aGroups.map(g => [g.group_id.toUpperCase(), g]));
    const aFields = await SELECT.from('mdm.portal.FieldMaster')
        .columns('field_id', 'technical_name', 'main_group_group_id', 'sub_group_group_id');
    const mFieldById = new Map(aFields.map(f => [f.field_id.toUpperCase(), f]));

    const errors = [];

    // ── 1. group the rows into sections ─────────────────────────────────
    // key: the Section ID / own key, else Master Data Type + Parent + Label
    const aSec = []; const mSec = new Map();
    rows.forEach((r, i) => {
        const o = { id: text(r.section_id), mdt: text(r.master_data_type), label: text(r.label),
            parent: text(r.parent_section), field: text(r.field), row: i + 1 };
        if (!o.id && !o.mdt && !o.label && !o.parent && !o.field) { return; }
        const k = o.id ? 'ID|' + o.id.toUpperCase() : 'NEW|' + norm(o.mdt) + '|' + norm(o.parent) + '|' + norm(o.label);
        let s = mSec.get(k);
        if (!s) {
            s = { key: k, id: o.id, mdtIn: o.mdt, label: o.label, parentIn: o.parent, row: o.row, fields: [] };
            mSec.set(k, s); aSec.push(s);
        } else {
            // repeated rows of one section must agree on its columns
            const diff = (a, b) => a && b && norm(a) !== norm(b);
            if (diff(o.mdt, s.mdtIn) || diff(o.label, s.label) || diff(o.parent, s.parentIn)) {
                errors.push({ row: o.row, message: `Section ${o.id || o.label} is also in row ${s.row} with a different ` +
                    'Master Data Type, Label or Parent Section.' });
            }
            s.mdtIn = s.mdtIn || o.mdt; s.label = s.label || o.label; s.parentIn = s.parentIn || o.parent;
        }
        if (o.field) { s.fields.push({ value: o.field, row: o.row }); }
    });
    if (!aSec.length) { return req.reject(400, 'The file contains no rows.'); }

    // ── 2. check each section ───────────────────────────────────────────
    aSec.forEach(s => {
        const err = (m) => errors.push({ row: s.row, message: m });
        s.existing = s.id ? mById.get(s.id.toUpperCase()) || null : null;
        if (s.existing) {
            s.mdt = family(s.existing.master_data_type_master_data_type_id);
            const oIn = s.mdtIn ? mMdt[norm(s.mdtIn)] : null;
            if (s.mdtIn && !oIn) { err(`Master Data Type "${s.mdtIn}" is not known. Use one of: ${aMdt.map(m => m.description).join(', ')}.`); }
            else if (oIn && oIn.master_data_type_id !== s.mdt) {
                err(`Section ${s.existing.group_id} belongs to Master Data Type "${s.existing.master_data_type_master_data_type_id}"; ` +
                    'the upload does not change the Master Data Type of a section.');
            }
            s.mdtStored = s.existing.master_data_type_master_data_type_id;
            s.label = s.label || s.existing.description;
        } else {
            const oIn = mMdt[norm(s.mdtIn)];
            if (!s.mdtIn) { err('Master Data Type is required for a new section.'); }
            else if (!oIn) { err(`Master Data Type "${s.mdtIn}" is not known. Use one of: ${aMdt.map(m => m.description).join(', ')}.`); }
            else { s.mdt = oIn.master_data_type_id; s.mdtStored = oIn.master_data_type_id; }
            if (!s.label) { err('Label is required for a new section.'); }
        }
        if (s.label && s.label.length > 100) { err('Label is longer than 100 characters.'); }
    });

    // ── 3. resolve the parents (existing sections or sections of the file) ──
    const mFileKey = new Map();          // Section ID / own key (upper case) → file section
    aSec.forEach(s => { if (s.id) { mFileKey.set(s.id.toUpperCase(), s); } });
    aSec.forEach(s => {
        const err = (m) => errors.push({ row: s.row, message: m });
        s.parentSec = null; s.parentId = null;
        if (!s.parentIn) {
            // empty cell: a new section is a parent section; an existing one keeps its parent
            if (s.existing) { s.parentId = s.existing.parent_group_id_group_id || null; }
            return;
        }
        const sIn = s.parentIn.toUpperCase();
        const oFile = mFileKey.get(sIn);
        if (oFile && oFile !== s) { s.parentSec = oFile; return; }
        const oDb = mById.get(sIn);
        if (oDb) { s.parentId = oDb.group_id; return; }
        // by label: a section of the file, else an existing parent section of the same type
        const aFileHit = aSec.filter(x => x !== s && !x.parentIn && norm(x.label) === norm(s.parentIn) && x.mdt === s.mdt);
        if (aFileHit.length === 1) { s.parentSec = aFileHit[0]; return; }
        const aDbHit = aGroups.filter(g => !g.parent_group_id_group_id && family(g.master_data_type_master_data_type_id) === s.mdt
            && norm(g.description) === norm(s.parentIn));
        if (aDbHit.length === 1) { s.parentId = aDbHit[0].group_id; return; }
        if (aFileHit.length + aDbHit.length > 1) {
            return err(`Parent Section "${s.parentIn}" fits several sections; put the Section ID in the cell instead.`);
        }
        err(`Parent Section "${s.parentIn}" does not exist (use a Section ID, the label of a parent section, or a key from this file).`);
    });
    // parent loops inside the file
    aSec.forEach(s => {
        const seen = new Set([s]);
        for (let p = s.parentSec; p; p = p.parentSec) {
            if (seen.has(p)) { errors.push({ row: s.row, message: `Section ${s.id || s.label} is its own parent (loop in Parent Section).` }); break; }
            seen.add(p);
        }
    });

    // ── 4. fields: one section per field ────────────────────────────────
    const mFieldPlan = new Map();        // field_id → { sec, row }
    aSec.forEach(s => s.fields.forEach(f => {
        const err = (m) => errors.push({ row: f.row, message: m });
        let oF = mFieldById.get(f.value.toUpperCase());
        if (!oF) {
            const aT = aFields.filter(x => text(x.technical_name).toUpperCase() === f.value.toUpperCase());
            if (aT.length === 1) { oF = aT[0]; }
            else if (aT.length > 1) { return err(`Field "${f.value}" fits ${aT.length} fields (${aT.map(x => x.field_id).join(', ')}); use the Field ID.`); }
            else { return err(`Field "${f.value}" does not exist (Field ID).`); }
        }
        const oPrev = mFieldPlan.get(oF.field_id);
        if (oPrev && oPrev.sec !== s) { return err(`Field ${oF.field_id} is also in row ${oPrev.row} with a different section.`); }
        if (!oPrev) { mFieldPlan.set(oF.field_id, { sec: s, row: f.row, field: oF }); }
    }));
    if (errors.length) { return rejected(errors, { created: 0, updated: 0, unchanged: 0, assigned: 0 }); }

    // ── 5. save: parents before children, all in this transaction ───────
    const { FieldGroups, FieldMasters } = srv.entities;
    const mNextSeq = {};
    const nextSeq = (sParent, sMdt) => {
        const k = (sParent || '#') + '|' + sMdt;
        if (mNextSeq[k] === undefined) {
            mNextSeq[k] = aGroups.filter(g => (g.parent_group_id_group_id || null) === (sParent || null)
                && (sParent || family(g.master_data_type_master_data_type_id) === family(sMdt)))
                .reduce((n, g) => Math.max(n, g.sequence || 0), 0);
        }
        return ++mNextSeq[k];
    };
    let created = 0, updated = 0, unchanged = 0, assigned = 0;
    const done = new Set();
    const save = async (s) => {
        if (done.has(s)) { return; }
        if (s.parentSec) { await save(s.parentSec); s.parentId = s.parentSec.groupId; }
        const sParent = s.parentId || null;
        if (s.existing) {
            s.groupId = s.existing.group_id;
            const set = {};
            if (s.label !== s.existing.description) { set.description = s.label; }
            if (sParent !== (s.existing.parent_group_id_group_id || null)) { set.parent_group_id_group_id = sParent; }
            if (Object.keys(set).length) { await srv.run(UPDATE(FieldGroups, s.groupId).with(set)); updated++; }
            else { unchanged++; }
        } else {
            await srv.run(INSERT.into(FieldGroups).entries({
                description: s.label, master_data_type_master_data_type_id: s.mdtStored,
                parent_group_id_group_id: sParent, sequence: nextSeq(sParent, s.mdtStored), active: true
            }));
            // the generated ID: the label is unique at its level
            const aNew = await SELECT.from('mdm.portal.FieldGroup').columns('group_id', 'description')
                .where({ master_data_type_master_data_type_id: s.mdtStored, parent_group_id_group_id: sParent });
            const oNew = aNew.find(g => norm(g.description) === norm(s.label));
            if (!oNew) { throw new Error(`section "${s.label}" was not created`); }
            s.groupId = oNew.group_id;
            created++;
        }
        done.add(s);
    };
    try {
        for (const s of aSec) {
            try { await save(s); }
            catch (e) { e.message = `Row ${s.row} (section ${s.id || s.label}): ${e.message}`; throw e; }
        }
        // fields: a parent section → main group; a child section → its parent as main group
        for (const p of mFieldPlan.values()) {
            const sec = p.sec, sId = sec.groupId, sPar = sec.parentId || null;
            const sMain = sPar || sId, sSub = sPar ? sId : null;
            if ((p.field.main_group_group_id || null) === sMain && (p.field.sub_group_group_id || null) === sSub) { continue; }
            try { await srv.run(UPDATE(FieldMasters, p.field.field_id).with({ main_group_group_id: sMain, sub_group_group_id: sSub })); }
            catch (e) { e.message = `Row ${p.row} (field ${p.field.field_id}): ${e.message}`; throw e; }
            assigned++;
        }
    } catch (e) { return req.reject(e.status || 400, `${e.message} Nothing was saved.`); }

    const sMsg = `${created} section(s) created, ${updated} updated, ${unchanged} unchanged` +
        (mFieldPlan.size ? `; ${assigned} field(s) assigned to their section` : '') + '.';
    console.log(`[UploadSections] ${sMsg}`);
    return { success: true, message: sMsg, created, updated, unchanged, assigned, errors: [] };
};

module.exports = (srv) => {
    srv.on('UploadSections', (req) => uploadSections(srv, req));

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

            const oField = ctx.field(sField, err);     // section columns: reference only, not used
            if (errors.length > iBefore) { return; }

            const k = oRole.role_id + '|' + oField.field_id;
            if (!mAssign.has(k)) { mAssign.set(k, { row: iRow, role: oRole, field: oField }); }
        });
        if (errors.length) { return rejected(errors, { assigned: 0, unchanged: 0, sectioned: 0, skipped }); }

        // ── 2. save (one transaction: all or nothing) ───────────────────
        const { BPRoleFields } = srv.entities;
        let assigned = 0, unchanged = 0;
        try {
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
            (skipped ? `; ${skipped} row(s) without a field name skipped` : '') + '.';
        console.log(`[UploadRoleFields] ${sMsg}`);
        return { success: true, message: sMsg, assigned, unchanged, sectioned: 0, skipped, errors: [] };
    });
};
