// One-off: fold portal-only BP roles into real S/4HANA roles, then delete them.
// Dry run by default; `node migrate_bproles_live.js --apply` writes in one tx.
const cds = require('@sap/cds');
const { SELECT, INSERT, DELETE } = cds.ql;
const APPLY = process.argv.includes('--apply');
const low = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]));
const all = (r) => (r || []).map(low);
const MAP = { BUT000: '000000', GEN_DATA: '000000', CUST_GEN: 'FLCU01', CUST_SLS: 'FLCU01', CUST_FI: 'FLCU00', ZSALES: 'FLCU01' };
const DROP = [];                               // roles with no S/4 twin at all
const NEW = {
    '000000': ['Business Partner General', 'BOTH', 1],
    FLCU00: ['Customer (General)', 'CUSTOMER', 3]
};
const out = [];
const say = (s) => { out.push(s); console.log('[mig] ' + s); };

(async () => {
    const db = await cds.connect.to('db');
    const roles = all(await db.run(SELECT.from('mdm.portal.BPRole')));
    const have = new Set(roles.map((r) => r.role_id));
    const legacy = Object.keys(MAP).filter((k) => have.has(k));
    const dead = DROP.filter((k) => have.has(k));
    say('roles: ' + roles.map((r) => r.role_id).join(','));
    say('fold: ' + legacy.map((k) => k + '->' + MAP[k]).join(', ') + (dead.length ? ' | drop: ' + dead.join(',') : ''));
    if (!legacy.length && !dead.length) { return say('nothing to do'); }

    // ── plan ─────────────────────────────────────────────────────────────
    const mkRoles = Array.from(new Set(legacy.map((k) => MAP[k]))).filter((t) => !have.has(t));
    const fld = all(await db.run(SELECT.from('mdm.portal.BPRoleField')));
    const pre = all(await db.run(SELECT.from('mdm.portal.BPRolePrereqField')));
    const crr = all(await db.run(SELECT.from('mdm.portal.CRBPRole')));
    const crv = all(await db.run(SELECT.from('mdm.portal.CRFieldValue')));
    const dep = all(await db.run(SELECT.from('mdm.portal.BPRoleDependency')));

    const haveField = new Set(fld.map((r) => r.role_role_id + '|' + r.field_field_id));
    const moveF = [];
    const delF = [];
    fld.filter((r) => MAP[r.role_role_id]).forEach((r) => {
        delF.push(r);
        const k = MAP[r.role_role_id] + '|' + r.field_field_id;
        if (haveField.has(k)) { return say('dup field ' + k); }
        haveField.add(k);
        moveF.push({ role_role_id: MAP[r.role_role_id], field_field_id: r.field_field_id, field_status: r.field_status, sequence: r.sequence, default_value: r.default_value, read_only: !!r.read_only });
    });
    const havePre = new Set(pre.map((r) => r.role_role_id + '|' + r.field_field_id));
    const moveP = [];
    const delP = [];
    pre.filter((r) => MAP[r.role_role_id]).forEach((r) => {
        delP.push(r);
        const k = MAP[r.role_role_id] + '|' + r.field_field_id;
        if (havePre.has(k)) { return; }
        havePre.add(k);
        moveP.push({ role_role_id: MAP[r.role_role_id], field_field_id: r.field_field_id, sequence: r.sequence });
    });

    // change requests already in flight
    const moveR = [];
    const delR = [];
    const seenR = new Set(crr.map((r) => r.cr_cr_id + '|' + r.role_role_id + '|' + r.instance_no));
    crr.forEach((r) => {
        const t = MAP[r.role_role_id];
        if (!t) { return; }
        delR.push(r);
        const k = r.cr_cr_id + '|' + t + '|' + r.instance_no;
        if (seenR.has(k)) { return; }
        seenR.add(k);
        moveR.push({ cr_cr_id: r.cr_cr_id, role_role_id: t, instance_no: r.instance_no, auto_pulled: !!r.auto_pulled });
    });
    const moveV = [];
    const delV = [];
    const seenV = new Set(crv.map((v) => [v.cr_cr_id, v.role_id, v.instance_no, v.field_field_id, v.column_name, v.counter].join('|')));
    crv.forEach((v) => {
        const t = MAP[v.role_id];
        if (!t) { return; }
        delV.push(v);
        const k = [v.cr_cr_id, t, v.instance_no, v.field_field_id, v.column_name, v.counter].join('|');
        if (seenV.has(k)) { return; }
        seenV.add(k);
        moveV.push(Object.assign({}, v, { role_id: t }));
    });

    // roles with no S/4 twin: only removed when they carry no values at all
    const emptyDead = dead.filter((d) => !crv.some((v) => v.role_id === d) && !fld.some((f) => f.role_role_id === d));
    const stuckDead = dead.filter((d) => !emptyDead.includes(d));
    const delDeadR = crr.filter((r) => emptyDead.includes(r.role_role_id));
    const delDeadD = dep.filter((d) => emptyDead.includes(d.role_role_id) || emptyDead.includes(d.prerequisite_role_role_id));

    const moveD = [];
    const delD = [];
    dep.forEach((d) => {
        const a = MAP[d.role_role_id] || d.role_role_id;
        const b = MAP[d.prerequisite_role_role_id] || d.prerequisite_role_role_id;
        if (a === b) { delD.push(d); return; }
        if (a !== d.role_role_id || b !== d.prerequisite_role_role_id) {
            delD.push(d);
            moveD.push({ role_role_id: a, prerequisite_role_role_id: b, auto_pull: !!d.auto_pull });
        }
    });

    say(`fields ${moveF.length} moved/${delF.length} dropped | prereq ${moveP.length} | CR roles ${moveR.length} | CR values ${moveV.length} | deps ${delD.length}`);
    say('new roles: ' + (mkRoles.join(',') || '-') + ' | delete: ' + Array.from(new Set([...legacy, ...emptyDead])).join(','));
    if (stuckDead.length) { say('KEEP (referenced, no S/4 twin): ' + stuckDead.join(',')); }
    if (!APPLY) { return say('DRY RUN'); }

    const tx = await cds.tx();
    try {
        for (const t of mkRoles) {
            const [d, s, q] = NEW[t];
            await tx.run(INSERT.into('mdm.portal.BPRole').entries([{ role_id: t, description: d, master_data_type_master_data_type_id: 'BUSINESS PARTNER', account_scope: s, initial_bp_required: false, sequence: q, active: true }]));
        }
        for (const chunk of [moveF.slice(0, 500), moveF.slice(500)]) {
            if (chunk.length) { await tx.run(INSERT.into('mdm.portal.BPRoleField').entries(chunk)); }
        }
        if (moveP.length) { await tx.run(INSERT.into('mdm.portal.BPRolePrereqField').entries(moveP)); }
        if (moveD.length) { await tx.run(INSERT.into('mdm.portal.BPRoleDependency').entries(moveD)); }
        for (const r of moveR) { await tx.run(INSERT.into('mdm.portal.CRBPRole').entries([r])); }
        for (const v of moveV) {
            await tx.run(INSERT.into('mdm.portal.CRFieldValue').entries([{
                cr_cr_id: v.cr_cr_id, role_id: v.role_id, instance_no: v.instance_no, field_field_id: v.field_field_id,
                column_name: v.column_name, counter: v.counter, old_value: v.old_value, new_value: v.new_value,
                source_level: v.source_level, prereq_indicator: !!v.prereq_indicator
            }]));
        }
        const kill = async (entity, where) => tx.run(DELETE.from('mdm.portal.' + entity).where(where));
        for (const r of crr.filter((x) => MAP[x.role_role_id] || emptyDead.includes(x.role_role_id))) { await kill('CRBPRole', { cr_cr_id: r.cr_cr_id, role_role_id: r.role_role_id, instance_no: r.instance_no }); }
        for (const v of crv.filter((x) => MAP[x.role_id])) { await kill('CRFieldValue', { cr_cr_id: v.cr_cr_id, role_id: v.role_id, instance_no: v.instance_no, field_field_id: v.field_field_id, column_name: v.column_name, counter: v.counter }); }
        for (const r of fld.filter((x) => MAP[x.role_role_id])) { await kill('BPRoleField', { role_role_id: r.role_role_id, field_field_id: r.field_field_id }); }
        for (const r of pre.filter((x) => MAP[x.role_role_id])) { await kill('BPRolePrereqField', { role_role_id: r.role_role_id, field_field_id: r.field_field_id }); }
        for (const d of dep.filter((x) => MAP[x.role_role_id] || MAP[x.prerequisite_role_role_id] || emptyDead.includes(x.role_role_id))) { await kill('BPRoleDependency', { role_role_id: d.role_role_id, prerequisite_role_role_id: d.prerequisite_role_role_id }); }
        for (const t of Array.from(new Set([...legacy, ...emptyDead]))) { await kill('BPRole', { role_id: t }); }
        await tx.commit();
        say('APPLIED');
    } catch (e) {
        await tx.rollback();
        say('FAILED, rolled back: ' + e.message);
        process.exitCode = 1;
    }
    const after = all(await db.run(SELECT.from('mdm.portal.BPRole')));
    const f2 = all(await db.run(SELECT.from('mdm.portal.BPRoleField')));
    for (const r of after) { console.log(' AFTER ' + r.role_id + ' | ' + r.description + ' | ' + r.account_scope + ' | fields=' + f2.filter((x) => x.role_role_id === r.role_id).length); }
})().catch((e) => { console.log('[mig] ERROR ' + e.message); process.exitCode = 1; });
