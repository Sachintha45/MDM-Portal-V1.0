'use strict';
/**
 * Screen layout of the fields of a BP role (BPRoleField): Line Number, Position,
 * Line label, Description display and Required (= field status).
 * Shared by the role field assignment upload (section-upload.js) and the Field
 * Assignment tab of a BP role (SaveRoleFieldLayout), so both check the same way.
 *
 *  - Line Number / Position: whole numbers greater than 0.
 *  - Fields with the same Line Number share one row of their section; on one line
 *    of a section every field has its own Position (an empty Position takes the
 *    next free one). A Position needs a Line Number.
 *  - Line label: one text per line (the same, or empty, on its other fields).
 *  - The input length is not part of it: it is the field's Max Length (Maintain Fields).
 *  - Description display: None or Beside, for any field.
 *  - The field's sequence follows its line: Line Number × 100 + Position.
 */
const text = (s) => String(s === null || s === undefined ? '' : s).trim();
const posInt = (s) => {
    const t = text(s);
    if (!t) { return null; }
    return /^\d+$/.test(t) && parseInt(t, 10) > 0 ? parseInt(t, 10) : undefined;
};
const yesNo = (s) => {
    const t = text(s).toUpperCase();
    if (!t) { return null; }
    if (['YES', 'Y', 'X', 'TRUE', '1'].includes(t)) { return true; }
    if (['NO', 'N', 'FALSE', '0'].includes(t)) { return false; }
    return undefined;
};
const descDisplay = (s) => {
    const t = text(s).toUpperCase();
    if (!t) { return null; }
    if (t === 'NONE' || t === 'NO') { return 'NONE'; }
    if (t === 'BESIDE') { return 'BESIDE'; }
    return undefined;
};
const STATUSES = ['REQUIRED', 'OPTIONAL', 'SUPPRESS'];
const LAYOUT_COLS = ['line_number', 'line_position', 'line_label', 'desc_display'];

// the layout cells of one row → { line, pos, label, desc } (null = empty);
// a wrong cell is reported through err and comes back undefined
function parseLayout(r, err) {
    const o = {
        line: posInt(r.line_number), pos: posInt(r.line_position), label: text(r.line_label),
        desc: descDisplay(r.desc_display)
    };
    if (o.line === undefined) { err(`Line Number "${text(r.line_number)}" must be a whole number greater than 0.`); }
    if (o.pos === undefined) { err(`Position "${text(r.line_position)}" must be a whole number greater than 0.`); }
    if (o.desc === undefined) { err(`Description field position "${text(r.desc_display)}" must be None or Beside.`); }
    if (o.label.length > 100) { err('Line label is longer than 100 characters.'); }
    if (!o.label) { o.label = null; }
    return o;
}

// a stored BPRoleField as layout { line, pos, label, desc }
const layoutOf = (l) => ({
    line: l.line_number || null, pos: l.line_position || null, label: l.line_label || null,
    desc: l.desc_display || 'NONE'
});

/**
 * Checks the complete layout of one role and fills in empty positions.
 * aItems: [{ fieldId, layout, row }] — every field of the role as it will be saved;
 *         row is where an error is reported (null for a field not in the request:
 *         a clash between two such fields was there before and is not reported).
 * mField: field_id → FieldMaster row (technical_name, main/sub group).
 * err(row, message)
 */
function checkRoleLayout(aItems, mField, err) {
    const mLine = new Map();
    aItems.forEach((it) => {
        const L = it.layout, f = mField.get(it.fieldId) || {};
        const e = (m) => { if (it.row !== null && it.row !== undefined) { err(it.row, `Field ${f.technical_name || it.fieldId}: ${m}`); } };
        if (L.pos && !L.line) { e('Position needs a Line Number.'); }
        if (!L.line) { return; }
        const k = `${f.sub_group_group_id || f.main_group_group_id || ''}|${L.line}`;
        if (!mLine.has(k)) { mLine.set(k, []); }
        mLine.get(k).push(it);
    });
    mLine.forEach((aLine) => {
        const mPos = new Map();
        let sLabel = null, oLabelAt = null;
        aLine.forEach((it) => {
            const L = it.layout;
            if (L.label) {
                if (sLabel && L.label !== sLabel && (it.row || oLabelAt.row)) {
                    err(it.row || oLabelAt.row, `Line ${L.line}: Line label "${L.label}" differs from "${sLabel}" on the same line of the section.`);
                } else if (!sLabel) { sLabel = L.label; oLabelAt = it; }
            }
            if (!L.pos) { return; }
            const oOther = mPos.get(L.pos);
            if (oOther && (it.row || oOther.row)) {
                const a = mField.get(it.fieldId) || {}, b = mField.get(oOther.fieldId) || {};
                err(it.row || oOther.row, `Line ${L.line}, Position ${L.pos} is used by both ${a.technical_name || it.fieldId} and ${b.technical_name || oOther.fieldId} in the same section.`);
            }
            mPos.set(L.pos, it);
        });
        // empty positions: the next free ones, in the order given
        let iNext = Math.max(0, ...mPos.keys());
        aLine.forEach((it) => { if (!it.layout.pos) { it.layout.pos = ++iNext; } });
    });
}

// the sequence a field gets from its line, or null without one
const seqOfLayout = (L) => (L.line ? L.line * 100 + (L.pos || 1) : null);

// the BPRoleField columns of a layout
const layoutCols = (L) => ({
    line_number: L.line || null, line_position: L.line ? (L.pos || null) : null, line_label: L.label || null,
    desc_display: L.desc || 'NONE'
});

const FIELD_COLS = ['field_id', 'technical_name',
    'main_group_group_id', 'sub_group_group_id'];

/*
 * SaveRoleFieldLayout (Field Assignment tab of a BP role, Save): the layout and
 * status of the changed fields of one role. All are checked first, together with
 * the role's other fields; with any error nothing is saved.
 */
async function saveRoleFieldLayout(srv, req) {
    const sRole = text(req.data.role_id);
    const rows = req.data.rows || [];
    if (!sRole) { return req.reject(400, 'BP Role ID is required.'); }
    const aOrder = [...new Set((req.data.section_order || []).map(text).filter(Boolean))];
    if (!rows.length && !aOrder.length) { return { success: true, message: 'Nothing to save.', updated: 0, errors: [] }; }

    const aLinks = await SELECT.from('mdm.portal.BPRoleField')
        .columns('field_field_id', 'field_status', 'sequence', ...LAYOUT_COLS).where({ role_role_id: sRole });
    const aFields = await SELECT.from('mdm.portal.FieldMaster').columns(...FIELD_COLS)
        .where({ field_id: { in: aLinks.map((l) => l.field_field_id).concat(['']) } });
    const mField = new Map(aFields.map((f) => [f.field_id, f]));
    const mLink = new Map(aLinks.map((l) => [l.field_field_id, l]));

    const errors = [];
    const mRow = new Map();          // field_id → { layout, status }
    rows.forEach((r, i) => {
        const sField = text(r.field_id);
        const f = mField.get(sField);
        const err = (m) => errors.push({ row: i + 1, field_id: sField, message: `Field ${(f && f.technical_name) || sField}: ${m}` });
        if (!mLink.has(sField)) { return err('is not assigned to this role.'); }
        const L = parseLayout(r, err);
        const sStatus = text(r.field_status).toUpperCase();
        if (sStatus && !STATUSES.includes(sStatus)) { err(`Field Status "${r.field_status}" must be Required, Optional or Suppress.`); }
        mRow.set(sField, { layout: Object.assign(L, { desc: L.desc || 'NONE' }), status: sStatus || null, row: i + 1 });
    });
    if (!errors.length) {
        const aItems = aLinks.map((l) => {
            const o = mRow.get(l.field_field_id);
            return { fieldId: l.field_field_id, layout: o ? o.layout : layoutOf(l), row: o ? o.row : null };
        });
        checkRoleLayout(aItems, mField, (iRow, m) => errors.push({ row: iRow, field_id: rows[iRow - 1].field_id, message: m }));
    }
    if (errors.length) {
        return { success: false, updated: 0, errors,
            message: 'Nothing was saved: correct the field layout and save again.' };
    }

    const { BPRoleFields } = srv.entities;
    let updated = 0;
    for (const [sField, o] of mRow) {
        const l = mLink.get(sField);
        const set = layoutCols(o.layout);
        const iSeq = seqOfLayout(o.layout);
        if (iSeq) { set.sequence = iSeq; }
        if (o.status) { set.field_status = o.status; }
        const bSame = Object.keys(set).every((k) => (l[k] === undefined ? null : l[k]) === set[k]);
        if (bSame) { continue; }
        await srv.run(UPDATE(BPRoleFields, { role_role_id: sRole, field_field_id: sField }).with(set));
        updated++;
    }
    if (aOrder.length) { await saveSectionOrder(srv, req, sRole, aOrder); }
    return { success: true, message: `${updated} field(s) saved.`, updated, errors: [] };
}

// stores the order of the role's sections (BPRoleSection) and logs the change
async function saveSectionOrder(srv, req, sRole, aOrder) {
    if (!(await SELECT.one.from('mdm.portal.BPRole').columns('role_id').where({ role_id: sRole }))) {
        return req.reject(404, `BP Role ${sRole} does not exist.`);
    }
    const aGroups = await SELECT.from('mdm.portal.FieldGroup').columns('group_id', 'description')
        .where({ group_id: { in: aOrder } });
    const mGroup = new Map(aGroups.map((g) => [g.group_id, g.description || g.group_id]));
    // TEMPORARY (14/12/2026): keep every section id the screen sends, even when the
    // FieldGroup row is missing. FieldMaster still points at group ids that do not
    // exist as rows (e.g. BPG036/BPG037/BPG038 for BPR001), so the filter below
    // dropped most sections and the dragged order was lost on save. Put the filter
    // back once the FieldGroup data is fixed:
    // const aNew = aOrder.filter((s) => mGroup.has(s));
    const aNew = aOrder;
    const aOld = (await SELECT.from('mdm.portal.BPRoleSection').columns('section_id', 'sequence')
        .where({ role_role_id: sRole }).orderBy('sequence')).map((o) => o.section_id);
    if (!aNew.length || aNew.join('|') === aOld.join('|')) { return; }
    const { BPRoleSections } = srv.entities;
    await DELETE.from(BPRoleSections).where({ role_role_id: sRole });
    await INSERT.into(BPRoleSections).entries(aNew.map((s, i) => ({ role_role_id: sRole, section_id: s, sequence: i + 1 })));
    const names = (a) => ({ section_order: a.map((s) => mGroup.get(s) || s).join(', ') });
    await srv.createAuditLog('BPRole', sRole, 'UPDATE', req.user && req.user.id, aOld.length ? names(aOld) : null, names(aNew));
}

module.exports = { text, posInt, yesNo, parseLayout, layoutOf, checkRoleLayout, seqOfLayout, layoutCols,
    LAYOUT_COLS, FIELD_COLS, saveRoleFieldLayout };
