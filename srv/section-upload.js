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
 *  - Field Name: the field's Technical Name. Given in several rows with different
 *    sections, the field is put into each of them: the further sections get a copy of
 *    it (same technical name, own Field ID — see field-sections.js).
 *
 * UploadRoleFields (BP Roles page) — see uploadRoleFields below.
 *
 * Full (mode FULL): the fields of the file's Master Data Types that sit in a section but
 * are not in the file are taken out of their section (a further copy of a field in the
 * file is deleted instead). A field that a BP role uses is kept and reported.
 *
 * Rows without a field name are skipped (a data download lists empty
 * sections that way). The whole file is checked first; with any error nothing is
 * saved. Changes go through the service, so the checks and the field's Change
 * History work as for a change made on screen.
 */
const { copyField, moveField, placeOf, deleteByKey } = require('./field-sections');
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

    return {
        placement, fields: (sField) => mByTech.get(sField) || [],
        // Master Data Type (Business Partner for Customer …) of a row / of a section
        rowFamily: (r) => { const m = mMdt[norm(text(r.master_data_type))]; return m ? m.master_data_type_id : null; },
        groupFamily: (sId) => { const g = mGroup.get(sId); return g ? family(g.master_data_type_master_data_type_id) : null; }
    };
};

// error collector for one row
const rowErrors = (errors, iRow) => {
    const err = (m) => errors.push({ row: iRow, message: m });
    err.count = () => errors.length;
    return err;
};

const rejected = (errors, extra) => Object.assign({
    success: false, errors,
    message: `Nothing was saved: ${new Set(errors.map(e => e.row)).size} row(s) of the file have errors. ` +
        'Correct them and upload the file again.'
}, extra);

// does the field sit in the section of the place { main, sub }?
const isAt = (f, p) => placeOf(f) === (p.sub || p.main);

/*
 * Puts one SAP field into the sections aPlaces [{ main, sub, row }].
 *   aSame: all fields with its technical name; aMove: those of them that may move;
 *   oFrom: the field a copy is made from.
 * A section that already has the field is left alone, the others get a field of aMove,
 * then copies. → { moved, copied, unchanged } (throws with the row on failure)
 */
const savePlaces = async (srv, aSame, aMove, oFrom, aPlaces) => {
    const n = { moved: 0, copied: 0, unchanged: 0 };
    const aFree = aMove.slice();
    for (const p of aPlaces) {
        const oHere = aSame.find(f => isAt(f, p));
        try {
            if (oHere && (oHere.main_group_group_id || null) === p.main) { n.unchanged++; continue; }
            const f = oHere || aFree.shift();       // oHere: only its main section is out of date
            if (f) {
                await moveField(srv, f.field_id, p);
                f.main_group_group_id = p.main; f.sub_group_group_id = p.sub;
                n.moved++;
            } else {
                const sNew = await copyField(srv, oFrom.field_id, p);
                aSame.push({ field_id: sNew, technical_name: oFrom.technical_name, main_group_group_id: p.main, sub_group_group_id: p.sub });
                n.copied++;
            }
        } catch (e) {
            e.message = `Row ${p.row} (field ${oFrom.technical_name || oFrom.field_id}): ${e.message}`;
            throw e;
        }
    }
    return n;
};

/*
 * UploadSections (Sections page) — sheet: Section ID | Master Data Type | Label | Parent Section | Field ID
 * One row per section, or one row per field of a section (the section columns repeated):
 *  - Section ID: an existing Section ID updates that section (Label, Parent Section).
 *    Empty, or a key of your own (e.g. NEW1): the saved section with the same Master Data
 *    Type, Parent Section and Label is updated; if there is none a new section is created
 *    and its real ID is generated (BS0001 …). The key lets other rows of the file name it as their parent.
 *  - Master Data Type (required for a new section): description or ID. The Master Data
 *    Type of an existing section is not changed by the upload.
 *  - Label (required for a new section).
 *  - Parent Section (optional; empty = a parent section, or for an existing section: keep
 *    its parent): an existing Section ID, the label
 *    of a parent section of that Master Data Type, or a Section ID / key / label of a
 *    section in the same file.
 *  - Field ID (optional): the field is put into the section (a field's Field ID, or its
 *    Technical Name when that is unique). Given for several sections, the further ones
 *    get a copy of the field (same technical name, own Field ID).
 * New sections are added active, at the end of their level. All rows are checked first
 * and everything is saved in one transaction: with any error nothing is saved. Sections
 * are created through the service, so the checks of the Sections screen apply.
 * Full (mode FULL): an empty Parent Section makes an existing section a parent section,
 * and the sections of the Master Data Types in the file that are not in the file are
 * deleted - kept when fields are still in them, or a sub section of them is kept.
 */
const isFull = (req) => text(req.data.mode).toUpperCase() === 'FULL';

const uploadSections = async (srv, req) => {
    const rows = req.data.rows || [];
    if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
    const bFull = isFull(req);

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
            // (Full: becomes a parent section)
            if (s.existing && !bFull) { s.parentId = s.existing.parent_group_id_group_id || null; }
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

    // a row without a known Section ID is the saved section with the same Master Data Type,
    // Parent Section and Label (not one that another row of the file already names by its ID)
    if (!errors.length) {
        const oClaimed = new Set(aSec.filter(s => s.existing).map(s => s.existing.group_id));
        const oSeen = new Set();
        const match = (s) => {
            if (oSeen.has(s)) { return; }
            oSeen.add(s);
            if (s.parentSec) { match(s.parentSec); }
            if (s.existing || (s.parentSec && !s.parentSec.existing)) { return; }
            const sPar = s.parentSec ? s.parentSec.existing.group_id : s.parentId || null;
            let aHit = aGroups.filter(g => (g.parent_group_id_group_id || null) === sPar && !oClaimed.has(g.group_id)
                && family(g.master_data_type_master_data_type_id) === s.mdt && norm(g.description) === norm(s.label));
            // the same label under Business Partner and an older Customer section: the first one
            if (aHit.length > 1) { aHit = aHit.filter(g => g.master_data_type_master_data_type_id === s.mdtStored); }
            if (aHit.length !== 1) { return; }
            s.existing = aHit[0]; s.mdtStored = s.existing.master_data_type_master_data_type_id;
            s.label = s.existing.description;
            oClaimed.add(s.existing.group_id);
        };
        aSec.forEach(match);
    }

    // ── 4. fields and the section(s) each goes to ──────────────────────
    const mFieldPlan = new Map();        // field_id → { field, places: [{ sec, row }] }
    aSec.forEach(s => s.fields.forEach(f => {
        const err = (m) => errors.push({ row: f.row, message: m });
        let oF = mFieldById.get(f.value.toUpperCase());
        if (!oF) {
            const aT = aFields.filter(x => text(x.technical_name).toUpperCase() === f.value.toUpperCase());
            if (aT.length === 1) { oF = aT[0]; }
            else if (aT.length > 1) { return err(`Field "${f.value}" fits ${aT.length} fields (${aT.map(x => x.field_id).join(', ')}); use the Field ID.`); }
            else { return err(`Field "${f.value}" does not exist (Field ID).`); }
        }
        if (!mFieldPlan.has(oF.field_id)) { mFieldPlan.set(oF.field_id, { field: oF, places: [] }); }
        const aPl = mFieldPlan.get(oF.field_id).places;
        if (!aPl.some(p => p.sec === s)) { aPl.push({ sec: s, row: f.row }); }
    }));
    if (errors.length) { return rejected(errors, { created: 0, updated: 0, unchanged: 0, assigned: 0, deleted: 0, kept: [] }); }

    // ── 5. save: parents before children, all in this transaction ───────
    const { FieldGroups } = srv.entities;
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
    let created = 0, updated = 0, unchanged = 0, assigned = 0, copied = 0;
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
            const aPlaces = p.places.map(x => {
                const sId = x.sec.groupId, sPar = x.sec.parentId || null;
                return { main: sPar || sId, sub: sPar ? sId : null, row: x.row };
            });
            const sTech = text(p.field.technical_name).toUpperCase();
            const aSame = sTech ? aFields.filter(x => text(x.technical_name).toUpperCase() === sTech) : [p.field];
            // the field itself moves when none of its sections in the file is where it is now
            const bStays = aPlaces.some(x => isAt(p.field, x));
            const res = await savePlaces(srv, aSame, bStays ? [] : [p.field], p.field, aPlaces);
            assigned += res.moved; copied += res.copied;
        }
    } catch (e) { return req.reject(e.status || 400, `${e.message} Nothing was saved.`); }

    // ── 6. Full: sections of the file's Master Data Types that are not in the file ──
    let deleted = 0; const kept = [];
    if (bFull) {
        const oInFile = new Set(aSec.map(s => s.groupId));
        const oFam = new Set(aSec.map(s => s.mdt).filter(Boolean));
        const aNow = await SELECT.from('mdm.portal.FieldGroup').columns('group_id', 'description', 'parent_group_id_group_id', 'master_data_type_master_data_type_id');
        const aFm = await SELECT.from('mdm.portal.FieldMaster').columns('field_id', 'main_group_group_id', 'sub_group_group_id');
        const mFields = new Map();
        aFm.forEach(f => [f.main_group_group_id, f.sub_group_group_id].filter(Boolean)
            .forEach(g => mFields.set(g, (mFields.get(g) || new Set()).add(f.field_id))));
        let aLeft = aNow.filter(g => oFam.has(family(g.master_data_type_master_data_type_id)) && !oInFile.has(g.group_id));
        const oGone = new Set();
        // children first: a section goes when no field is in it and none of its sub sections stays
        for (let bAgain = true; bAgain;) {
            bAgain = false;
            for (const g of aLeft) {
                if (mFields.has(g.group_id)) { continue; }
                if (aNow.some(c => c.parent_group_id_group_id === g.group_id && !oGone.has(c.group_id))) { continue; }
                try {
                    await DELETE.from('mdm.portal.BPRoleSection').where({ section_id: g.group_id });
                    await deleteByKey(srv, FieldGroups, { group_id: g.group_id });     // the Sections screen's delete checks run
                } catch (e) { return req.reject(e.status || 400, `Section ${g.group_id} (not in the file) could not be deleted: ${e.message} Nothing was saved.`); }
                oGone.add(g.group_id); deleted++; bAgain = true;
            }
            aLeft = aLeft.filter(g => !oGone.has(g.group_id));
        }
        aLeft.forEach(g => {
            const oF = mFields.get(g.group_id);
            kept.push(`${g.group_id} (${g.description}): ` + (oF
                ? `fields ${[...oF].slice(0, 10).join(', ')}${oF.size > 10 ? ', …' : ''} are in it`
                : 'a sub section of it is kept'));
        });
    }

    const sMsg = `${created} section(s) created, ${updated} updated, ${unchanged} unchanged` +
        (bFull ? `, ${deleted} deleted (not in the file)${kept.length ? `, ${kept.length} not in the file kept because they are in use` : ''}` : '') +
        (mFieldPlan.size ? `; ${assigned} field(s) assigned to their section` : '') +
        (copied ? `, ${copied} also added to a further section (copy)` : '') + '.';
    console.log(`[UploadSections] ${sMsg}`);
    return { success: true, message: sMsg, created, updated, unchanged, assigned, deleted, kept, errors: [] };
};

/*
 * UploadRoleFields (BP Roles page) — sheet:
 *   BP Role ID | SAP Role Name | Description | BP Type | BP number required | Sequence no
 *   | Technical Field Name | Line Number | Line label | Position
 *   | Description field position (None/Beside) | Required
 * One row per field of a role (the role columns repeated), or a row without a field
 * for a role on its own.
 *  - The role: by BP Role ID, else by SAP Role Name (technical name). An existing role
 *    is updated with the cells that are filled (empty = keep). An unknown one is
 *    created (SAP Role Name and Description required; Master Data Type Business
 *    Partner; BP Role ID kept when given, else generated).
 *  - BP number required / Required: Yes / No (also Y, N, X, True, False, 1, 0).
 *  - Sequence no: whole number greater than 0.
 *  - Technical Field Name (or the Field ID): a new assignment is added as Optional
 *    (Required Yes: Required). For an existing one the filled cells are updated,
 *    empty ones keep their value; Required No makes a Required field Optional.
 *  - The screen layout cells (Line Number … Description field position) are checked
 *    in role-layout.js; the field's sequence follows its line. Without a line it is
 *    the old Field Sequence Number column when given, else the end of the role.
 * All rows are checked first; everything is saved in one transaction, through the
 * service (so the role screen's checks and the change history apply).
 * Full (mode FULL): an assignment of the file is rewritten (empty layout cells clear the
 * layout, an empty Required makes the field Optional), and the field assignments that are
 * not in the file are deleted, for every BP role. The roles themselves stay.
 */
const RL = require('./role-layout');
const { yesNo, posInt } = RL;

const uploadRoleFields = async (srv, req) => {
    const rows = req.data.rows || [];
    if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
    const bFull = isFull(req);

    const aRoles = await SELECT.from('mdm.portal.BPRole').columns('role_id', 'technical_name', 'description',
        'sequence', 'bp_type', 'bp_number_required');
    const aLinks = await SELECT.from('mdm.portal.BPRoleField').columns('role_role_id', 'field_field_id', 'sequence',
        'field_status', ...RL.LAYOUT_COLS);
    const aFields = await SELECT.from('mdm.portal.FieldMaster').columns(...RL.FIELD_COLS);
    const aMdt = await SELECT.from('mdm.portal.MasterDataType').columns('master_data_type_id', 'description');
    const oBp = aMdt.find(m => BP_ALIASES.includes(norm(m.master_data_type_id)) || BP_ALIASES.includes(norm(m.description)));
    const mFieldById = new Map(aFields.map(f => [f.field_id.toUpperCase(), f]));
    const mField = new Map(aFields.map(f => [f.field_id, f]));
    const mLink = new Map(aLinks.map(l => [l.role_role_id + '|' + l.field_field_id, l]));

    const errors = [];
    const aRoleSec = []; const mRole = new Map();

    // ── 1. group rows by role and check them ────────────────────────────
    rows.forEach((r, i) => {
        const iRow = i + 1;
        const err = (m) => errors.push({ row: iRow, message: m });
        const o = { id: text(r.role_id), tech: text(r.sap_role_name), desc: text(r.description),
            bpType: text(r.bp_type), bpNo: yesNo(r.bp_number_required), seq: posInt(r.role_sequence),
            field: text(r.field), fseq: posInt(r.field_sequence), req: yesNo(r.required) };
        const bLayout = RL.LAYOUT_COLS.some(k => text(r[k]));
        if (!o.id && !o.tech && !o.desc && !o.bpType && o.bpNo === null && o.seq === null && !o.field &&
            o.fseq === null && o.req === null && !bLayout) { return; }
        if (!o.id && !o.tech) { return err('BP Role ID or SAP Role Name is required.'); }
        if (o.bpNo === undefined) { err(`BP number required "${text(r.bp_number_required)}" must be Yes or No.`); }
        if (o.req === undefined) { err(`Required "${text(r.required)}" must be Yes or No.`); }
        if (o.seq === undefined) { err(`Sequence no "${text(r.role_sequence)}" must be a whole number greater than 0.`); }
        if (o.fseq === undefined) { err(`Field Sequence Number "${text(r.field_sequence)}" must be a whole number greater than 0.`); }
        if (o.tech.length > 10) { err(`SAP Role Name "${o.tech}" is longer than 10 characters.`); }
        if (o.id.length > 10) { err(`BP Role ID "${o.id}" is longer than 10 characters.`); }
        if (o.desc.length > 100) { err('Description is longer than 100 characters.'); }
        if (o.bpType.length > 40) { err('BP Type is longer than 40 characters.'); }
        const L = RL.parseLayout(r, err);

        const oExist = (o.id && aRoles.find(x => x.role_id.toUpperCase() === o.id.toUpperCase()))
            || (!o.id && aRoles.find(x => text(x.technical_name).toUpperCase() === o.tech.toUpperCase())) || null;
        const k = oExist ? 'E|' + oExist.role_id : 'N|' + (o.id || o.tech).toUpperCase();
        let s = mRole.get(k);
        if (!s) {
            s = { key: k, row: iRow, existing: oExist, id: oExist ? oExist.role_id : o.id.toUpperCase(),
                tech: o.tech, desc: o.desc, bpType: o.bpType, bpNo: o.bpNo, seq: o.seq, fields: [] };
            mRole.set(k, s); aRoleSec.push(s);
        } else {
            const clash = (a, b) => a !== null && a !== undefined && a !== '' && b !== null && b !== undefined && b !== '' &&
                String(a).toUpperCase() !== String(b).toUpperCase();
            if (clash(o.tech, s.tech) || clash(o.desc, s.desc) || clash(o.bpType, s.bpType) || clash(o.bpNo, s.bpNo) || clash(o.seq, s.seq)) {
                err(`Role ${s.id || s.tech} is also in row ${s.row} with different role values (SAP Role Name, Description, BP Type, BP number required or Sequence no).`);
            }
            s.tech = s.tech || o.tech; s.desc = s.desc || o.desc; s.bpType = s.bpType || o.bpType;
            if (s.bpNo === null) { s.bpNo = o.bpNo; }
            if (s.seq === null) { s.seq = o.seq; }
        }
        if (o.field) { s.fields.push({ value: o.field, seq: o.fseq, req: o.req, layout: L, row: iRow }); }
        else if (o.fseq || o.req !== null || bLayout) { err('Field layout values are given but Technical Field Name is empty.'); }
    });

    // ── 2. role checks ──────────────────────────────────────────────────
    aRoleSec.forEach(s => {
        const err = (m) => errors.push({ row: s.row, message: m });
        if (s.existing) {
            if (s.tech && s.tech.toUpperCase() !== text(s.existing.technical_name).toUpperCase()) {
                const oDup = aRoles.find(x => x !== s.existing && text(x.technical_name).toUpperCase() === s.tech.toUpperCase());
                if (oDup) { err(`SAP Role Name ${s.tech} is already used by BP role ${oDup.role_id}.`); }
            }
        } else {
            if (!s.tech) { err(`BP role ${s.id} does not exist; SAP Role Name is required to create it.`); }
            if (!s.desc) { err(`BP role ${s.id || s.tech} does not exist; Description is required to create it.`); }
            if (s.tech && aRoles.find(x => text(x.technical_name).toUpperCase() === s.tech.toUpperCase())) {
                err(`SAP Role Name ${s.tech} is already used by another BP role; put that role's BP Role ID in the row.`);
            }
            if (!oBp) { err('No Business Partner master data type is maintained; a new BP role cannot be created.'); }
        }
        // fields of the role: a field once per role
        const mSeen = new Map();
        s.fields.forEach(f => {
            const ferr = (m) => errors.push({ row: f.row, message: m });
            let oF = mFieldById.get(f.value.toUpperCase());
            if (!oF) {
                const aT = aFields.filter(x => text(x.technical_name).toUpperCase() === f.value.toUpperCase());
                if (aT.length === 1) { oF = aT[0]; }
                else if (aT.length > 1) { return ferr(`Technical Field Name "${f.value}" fits ${aT.length} fields (${aT.map(x => x.field_id).join(', ')}); use the Field ID.`); }
                else { return ferr(`Field "${f.value}" does not exist (Technical Field Name).`); }
            }
            const oPrev = mSeen.get(oF.field_id);
            if (oPrev) { return ferr(`Field ${oF.technical_name || oF.field_id} is also in row ${oPrev.row} for this role; put it in one row only.`); }
            f.fieldId = oF.field_id;
            mSeen.set(oF.field_id, f);
        });
        s.fields = [...mSeen.values()];

        // the role's complete layout after the upload (file cells over the stored ones)
        const sRoleId = s.existing ? s.existing.role_id : null;
        const aItems = [];
        const oInFile = new Set(s.fields.map(f => f.fieldId));
        if (sRoleId && !bFull) {        // Full: the assignments that are not in the file go
            aLinks.filter(l => l.role_role_id === sRoleId && !oInFile.has(l.field_field_id))
                .forEach(l => aItems.push({ fieldId: l.field_field_id, layout: RL.layoutOf(l), row: null }));
        }
        s.fields.forEach(f => {
            const l = sRoleId && mLink.get(sRoleId + '|' + f.fieldId);
            const B = l && !bFull ? RL.layoutOf(l) : { line: null, pos: null, label: null, desc: 'NONE' };
            const F = f.layout;
            // a new line without a Position: the next free position on it (checkRoleLayout)
            const bNewLine = F.line && F.line !== B.line;
            f.final = { line: F.line || B.line, pos: F.pos || (bNewLine ? null : B.pos), label: F.label || B.label,
                desc: F.desc || B.desc };
            aItems.push({ fieldId: f.fieldId, layout: f.final, row: f.row });
        });
        RL.checkRoleLayout(aItems, mField, (iRow, m) => errors.push({ row: iRow, message: m }));
    });
    if (errors.length) { return rejected(errors, { rolesCreated: 0, rolesUpdated: 0, assigned: 0, fieldsUpdated: 0, unchanged: 0, deleted: 0, kept: [] }); }

    // ── 3. save (one transaction: all or nothing) ───────────────────────
    const { BPRoles, BPRoleFields } = srv.entities;
    let rolesCreated = 0, rolesUpdated = 0, assigned = 0, fieldsUpdated = 0, unchanged = 0, deleted = 0;
    let iMaxRoleSeq = aRoles.reduce((n, x) => Math.max(n, x.sequence || 0), 0);
    const mMaxSeq = {};
    aLinks.forEach(l => { mMaxSeq[l.role_role_id] = Math.max(mMaxSeq[l.role_role_id] || 0, l.sequence || 0); });
    try {
        for (const s of aRoleSec) {
            try {
                if (s.existing) {
                    const e = s.existing, set = {};
                    if (s.tech && s.tech !== e.technical_name) { set.technical_name = s.tech.toUpperCase(); }
                    if (s.desc && s.desc !== e.description) { set.description = s.desc; }
                    if (s.bpType && s.bpType !== (e.bp_type || '')) { set.bp_type = s.bpType; }
                    if (s.bpNo !== null && s.bpNo !== !!e.bp_number_required) { set.bp_number_required = s.bpNo; }
                    if (s.seq !== null && s.seq !== e.sequence) { set.sequence = s.seq; }
                    if (Object.keys(set).length) { await srv.run(UPDATE(BPRoles, e.role_id).with(set)); rolesUpdated++; }
                    s.roleId = e.role_id;
                } else {
                    const oNew = {
                        technical_name: s.tech.toUpperCase(), description: s.desc,
                        master_data_type_master_data_type_id: oBp.master_data_type_id,
                        sequence: s.seq || ++iMaxRoleSeq, active: true,
                        bp_type: s.bpType || null, bp_number_required: s.bpNo === null ? false : s.bpNo
                    };
                    iMaxRoleSeq = Math.max(iMaxRoleSeq, oNew.sequence);
                    if (s.id) { oNew.role_id = s.id; }
                    await srv.run(INSERT.into(BPRoles).entries(oNew));
                    const oRead = await SELECT.one.from('mdm.portal.BPRole').columns('role_id')
                        .where({ technical_name: oNew.technical_name });
                    if (!oRead) { throw new Error('the role was not created'); }
                    s.roleId = oRead.role_id;
                    rolesCreated++;
                }
            } catch (e) { e.message = `Row ${s.row} (BP role ${s.id || s.tech}): ${e.message}`; throw e; }

            for (const f of s.fields) {
                const oLink = mLink.get(s.roleId + '|' + f.fieldId);
                const set = RL.layoutCols(f.final);
                const iSeq = RL.seqOfLayout(f.final) || f.seq;
                try {
                    if (oLink) {
                        if (iSeq) { set.sequence = iSeq; }
                        if (f.req === true) { set.field_status = 'REQUIRED'; }
                        else if ((f.req === false || (bFull && f.req === null)) && oLink.field_status === 'REQUIRED') { set.field_status = 'OPTIONAL'; }
                        const bSame = Object.keys(set).every(k => (oLink[k] === undefined ? null : oLink[k]) === set[k] ||
                            (k === 'desc_display' && !oLink[k] && set[k] === 'NONE'));
                        if (bSame) { unchanged++; continue; }
                        await srv.run(UPDATE(BPRoleFields, { role_role_id: s.roleId, field_field_id: f.fieldId }).with(set));
                        fieldsUpdated++;
                    } else {
                        set.sequence = iSeq || ((mMaxSeq[s.roleId] || 0) + 10);
                        mMaxSeq[s.roleId] = Math.max(mMaxSeq[s.roleId] || 0, set.sequence);
                        await srv.run(INSERT.into(BPRoleFields).entries(Object.assign(set, {
                            role_role_id: s.roleId, field_field_id: f.fieldId,
                            field_status: f.req ? 'REQUIRED' : 'OPTIONAL', read_only: false
                        })));
                        assigned++;
                    }
                } catch (e) { e.message = `Row ${f.row} (field ${f.fieldId}, BP role ${s.roleId}): ${e.message}`; throw e; }
            }
        }
        // Full: every field assignment that is not in the file
        if (bFull) {
            const oKeep = new Set();
            aRoleSec.forEach(s => s.fields.forEach(f => oKeep.add(s.roleId + '|' + f.fieldId)));
            for (const l of aLinks.filter(x => !oKeep.has(x.role_role_id + '|' + x.field_field_id))) {
                try { await deleteByKey(srv, BPRoleFields, { role_role_id: l.role_role_id, field_field_id: l.field_field_id }); }
                catch (e) { e.message = `Field ${l.field_field_id} of BP role ${l.role_role_id} (not in the file) could not be removed: ${e.message}`; throw e; }
                deleted++;
            }
        }
    } catch (e) { return req.reject(e.status || 400, `${e.message} Nothing was saved.`); }

    const sMsg = `BP roles: ${rolesCreated} created, ${rolesUpdated} updated. Fields: ${assigned} assigned, ` +
        `${fieldsUpdated} updated, ${unchanged} unchanged` + (bFull ? `, ${deleted} removed (not in the file).` : '.');
    console.log(`[UploadRoleFields] ${sMsg}`);
    return { success: true, message: sMsg, rolesCreated, rolesUpdated, assigned, fieldsUpdated, unchanged, deleted, kept: [], errors: [] };
};

module.exports = (srv) => {
    srv.on('UploadSections', (req) => uploadSections(srv, req));

    srv.on('UploadSectionFields', async (req) => {
        const rows = req.data.rows || [];
        if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
        const ctx = await loadContext();

        // ── 1. check every row ──────────────────────────────────────────
        const errors = [];
        const mPlan = new Map();      // technical name → its sections in the file [{ main, sub, row }]
        let skipped = 0;
        rows.forEach((r, i) => {
            const iRow = i + 1;
            const sField = text(r.field).toUpperCase();
            if (!sField) { skipped++; return; }               // no field: nothing to assign
            const err = rowErrors(errors, iRow);
            const iBefore = errors.length;
            const oPlace = ctx.placement(r, err);
            if (!ctx.fields(sField).length) { err(`Field "${sField}" does not exist (Field Name = the field's Technical Name).`); }
            if (errors.length > iBefore) { return; }
            if (!mPlan.has(sField)) { mPlan.set(sField, []); }
            const aPl = mPlan.get(sField);
            if (!aPl.some(p => p.main === oPlace.main && p.sub === oPlace.sub)) { aPl.push({ main: oPlace.main, sub: oPlace.sub, row: iRow }); }
        });
        // a name in several sections: which of its fields moves must be clear
        const mMove = new Map();
        mPlan.forEach((aPl, sField) => {
            const aF = ctx.fields(sField);
            const aFree = aF.filter(f => !aPl.some(p => isAt(f, p)));
            const aOpen = aPl.filter(p => !aF.some(f => isAt(f, p)));
            if (aOpen.length && aFree.length > aOpen.length) {
                errors.push({ row: aOpen[0].row, message: `Field ${sField} is in several sections (` +
                    aF.map(f => `${f.field_id}: ${placeOf(f) || 'no section'}`).join(', ') +
                    '); list all its sections in the file, one row each.' });
            }
            mMove.set(sField, aOpen.length ? aFree : []);
        });
        if (errors.length) { return rejected(errors, { updated: 0, unchanged: 0, skipped, deleted: 0, kept: [] }); }

        // ── 2. save (one transaction: all or nothing) ───────────────────
        const res = { updated: 0, unchanged: 0, copied: 0 };
        try {
            for (const [sField, aPl] of mPlan) {
                const aF = ctx.fields(sField);
                const r = await savePlaces(srv, aF, mMove.get(sField), aF[0], aPl);
                res.updated += r.moved; res.unchanged += r.unchanged; res.copied += r.copied;
            }
        } catch (e) { return req.reject(e.status || 400, `${e.message} Nothing was saved.`); }

        // ── 3. Full: assignments of the file's Master Data Types that are not in the file ──
        let removed = 0, copiesDeleted = 0; const kept = [];
        if (isFull(req)) {
            const oFam = new Set(rows.map(ctx.rowFamily).filter(Boolean));
            const oAt = new Set();
            mPlan.forEach((aPl, sField) => ctx.fields(sField).forEach(f => { if (aPl.some(p => isAt(f, p))) { oAt.add(f.field_id); } }));
            const aNow = await SELECT.from('mdm.portal.FieldMaster').columns('field_id', 'technical_name', 'main_group_group_id', 'sub_group_group_id');
            const aOut = aNow.filter(f => placeOf(f) && !oAt.has(f.field_id) &&
                oFam.has(ctx.groupFamily(f.sub_group_group_id || f.main_group_group_id)));
            const aIds = aOut.map(f => f.field_id);
            const mUsed = new Map();
            const use = (id, s) => mUsed.set(id, [...new Set((mUsed.get(id) || []).concat(s))]);
            for (let i = 0; i < aIds.length; i += 500) {
                const aPart = aIds.slice(i, i + 500);
                (await SELECT.from('mdm.portal.BPRoleField').columns('role_role_id', 'field_field_id').where({ field_field_id: { in: aPart } }))
                    .forEach(x => use(x.field_field_id, `BP role ${x.role_role_id}`));
                (await SELECT.from('mdm.portal.BPRolePrereqField').columns('role_role_id', 'field_field_id').where({ field_field_id: { in: aPart } }))
                    .forEach(x => use(x.field_field_id, `BP role ${x.role_role_id} (prerequisite)`));
            }
            // a technical name may be without a section once: a further field of that name is a copy, and goes
            const oFree = new Set(aNow.filter(f => !placeOf(f)).map(f => text(f.technical_name).toUpperCase()));
            const aShRef = await SELECT.from('mdm.portal.SearchHelpField').columns('search_help_search_help_id', 'ref_field_field_id')
                .where({ ref_field_field_id: { '!=': null } });
            const mShRef = new Map(aShRef.map(x => [x.ref_field_field_id, x.search_help_search_help_id]));
            const aSorted = aOut.slice().sort((a, b) => (oAt.has(a.field_id) ? 1 : 0) - (oAt.has(b.field_id) ? 1 : 0) || a.field_id.localeCompare(b.field_id));
            try {
                for (const f of aSorted) {
                    const sTech = text(f.technical_name).toUpperCase();
                    const sWhere = placeOf(f);
                    if (mUsed.has(f.field_id)) { kept.push(`${f.field_id} (${f.technical_name}) in ${sWhere}: used by ${mUsed.get(f.field_id).join(', ')}`); continue; }
                    // another field of that name is in the file, or already without a section: this one is a copy
                    const bCopy = oFree.has(sTech) || ctx.fields(sTech).some(x => oAt.has(x.field_id));
                    if (!bCopy) {
                        await moveField(srv, f.field_id, { main: null, sub: null });
                        oFree.add(sTech); removed++;
                        continue;
                    }
                    if (mShRef.has(f.field_id)) { kept.push(`${f.field_id} (${f.technical_name}) in ${sWhere}: reference field of search help ${mShRef.get(f.field_id)}`); continue; }
                    await DELETE.from('mdm.portal.GridColumnOption').where({ field_field_id: f.field_id });
                    await DELETE.from('mdm.portal.GridColumn').where({ field_field_id: f.field_id });
                    await deleteByKey(srv, srv.entities.FieldMasters, { field_id: f.field_id });
                    copiesDeleted++;
                }
            } catch (e) { return req.reject(e.status || 400, `${e.message} Nothing was saved.`); }
        }
        const sMsg = `${res.updated} field(s) assigned to their section, ${res.unchanged} already there` +
            (res.copied ? `, ${res.copied} added to a further section (copy with its own Field ID)` : '') +
            (isFull(req) ? `; not in the file: ${removed} field(s) taken out of their section` +
                (copiesDeleted ? `, ${copiesDeleted} further copies deleted` : '') +
                (kept.length ? `, ${kept.length} kept because they are in use` : '') : '') +
            (skipped ? `; ${skipped} row(s) without a field name skipped` : '') + '.';
        console.log(`[UploadSectionFields] ${sMsg}`);
        return { success: true, message: sMsg, updated: res.updated + res.copied, unchanged: res.unchanged, skipped,
            deleted: removed + copiesDeleted, kept, errors: [] };
    });

    srv.on('UploadRoleFields', (req) => uploadRoleFields(srv, req));
    srv.on('SaveRoleFieldLayout', (req) => RL.saveRoleFieldLayout(srv, req));
};
