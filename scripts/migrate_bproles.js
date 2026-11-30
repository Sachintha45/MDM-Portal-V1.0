#!/usr/bin/env node
'use strict';
/**
 * One-time BPRole cleanup migration (idempotent).
 *
 * Goal: the role master keeps ONLY real S/4HANA roles. Portal-only "segment"
 * roles are folded into the S/4 role that actually carries their data, then the
 * legacy rows are deleted. Everything that references a legacy role id is
 * re-pointed first, so no change request loses its fields and no FK breaks:
 *
 *   BPRoleField, BPRolePrereqField, BPRoleDependency, CRBPRole, CRFieldValue
 *
 * Legacy role -> S/4 role:
 *   GEN_DATA  -> 000000 (if present) else BUP001     general/header bundle
 *   CUST_GEN  -> FLCU01                               customer general + sales
 *   CUST_SLS  -> FLCU01
 *   CUST_FI   -> FLCU00                               company code / FI
 *   2FCUSTX / ZSALES / anything else -> no equivalent: deleted only when nothing
 *   references them, otherwise deactivated and reported (never break a live CR).
 *
 * Usage (inside the app container, via cf run-task):
 *     node /tmp/migrate_bproles.js            # dry run, prints the plan
 *     node /tmp/migrate_bproles.js --apply    # writes, single transaction
 */

const cds = require('@sap/cds');
const { SELECT, INSERT, UPDATE, DELETE } = cds.ql;

const APPLY = process.argv.includes('--apply');
const DUMP  = process.argv.includes('--dump');

// better-sqlite3 refuses JS booleans (only in local testing — prod is HANA).
// HANA in this app returns UPPERCASE column keys — normalise everything.
const low = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]));
const lowAll = (rows) => (rows || []).map(low);

const bool = (v) => (cds.env.requires.db.kind === 'sqlite' ? (v ? 1 : 0) : !!v);

// Roles that exist in the customer's S/4HANA (SM30/TB003 export).
const S4_ROLE_RE = /^(000000|BUP00[1-5]|FLCU0[01]|FLVN0[01]|TR[A-Z0-9_]*)$/;

// Legacy portal role -> S/4 role. '' = resolved at runtime (general bundle).
const REMAP = {
    GEN_DATA : '',
    CUST_GEN : 'FLCU01',
    CUST_SLS : 'FLCU01',
    CUST_FI  : 'FLCU00'
};

const ROLE_DEFAULTS = {
    FLCU00: { description: 'Customer (General)', account_scope: 'CUSTOMER', sequence: 2, initial_bp_required: false },
    FLCU01: { description: 'Customer (Fin. Accounting)', account_scope: 'CUSTOMER', sequence: 3, initial_bp_required: false },
    BUP001: { description: 'General (Central)', account_scope: 'BOTH', sequence: 1, initial_bp_required: false },
    '000000': { description: 'Business Partner General', account_scope: 'BOTH', sequence: 0, initial_bp_required: false }
};

const log = (...a) => console.log('[migrate]', ...a);
const plan = [];
const warn = [];

async function main() {
    const db = await cds.connect.to('db');

    if (DUMP) {
        const out = {};
        for (const t of ['BPRole', 'BPRoleField', 'BPRolePrereqField', 'BPRoleDependency']) {
            out[t] = lowAll(await db.run(SELECT.from(`mdm.portal.${t}`)));
        }
        console.log('###JSON###' + JSON.stringify(out));
        return;
    }

    const roles = lowAll(await db.run(SELECT.from('mdm.portal.BPRole')));
    const byId = new Map(roles.map((r) => [r.role_id, r]));

    log('roles in master:', roles.map((r) => `${r.role_id}${r.active ? '' : ' (inactive)'}`).join(', '));

    // ── resolve targets ────────────────────────────────────────────────────
    const generalTarget = byId.has('000000') ? '000000' : 'BUP001';
    const map = {};
    for (const [legacy, target] of Object.entries(REMAP)) {
        if (!byId.has(legacy)) { continue; }
        map[legacy] = target || generalTarget;
    }
    const unmapped = roles.filter((r) => !S4_ROLE_RE.test(r.role_id) && !map[r.role_id]).map((r) => r.role_id);

    const targets = Array.from(new Set(Object.values(map)));
    const missingTargets = targets.filter((t) => !byId.has(t));
    for (const t of missingTargets) {
        plan.push(`create role ${t} (missing target)`);
    }
    log('mapping:', Object.entries(map).map(([a, b]) => `${a} -> ${b}`).join(', ') || '(nothing to do)');
    if (unmapped.length) { log('no S/4 equivalent:', unmapped.join(', ')); }

    // ── field / prereq / dependency moves ─────────────────────────────────
    const fieldMoves = {};   // target -> rows to insert
    const dupFields = [];
    const fieldDeletes = [];

    for (const [legacy, target] of Object.entries(map)) {
        const src = lowAll(await db.run(SELECT.from('mdm.portal.BPRoleField').where({ role_role_id: legacy })));
        if (!fieldMoves[target]) {
            const tgt = lowAll(await db.run(SELECT.from('mdm.portal.BPRoleField').where({ role_role_id: target })));
            fieldMoves[target] = [];
            fieldMoves[target]._seen = new Set(tgt.map((r) => r.field_field_id));
            fieldMoves[target]._seq = Math.max(0, ...tgt.map((r) => r.sequence || 0));
        }
        const tgtFields = fieldMoves[target]._seen;
        let seq = fieldMoves[target]._seq;

        for (const row of src) {
            if (tgtFields.has(row.field_field_id)) {
                dupFields.push(`${legacy}.${row.field_field_id} already on ${target}`);
                fieldDeletes.push(row);
                continue;
            }
            tgtFields.add(row.field_field_id);
            seq = Math.max(seq + 1, row.sequence || 0);
            fieldMoves[target]._seq = seq;
            fieldMoves[target].push({
                role_role_id: target,
                field_field_id: row.field_field_id,
                field_status: row.field_status,
                sequence: seq,
                default_value: row.default_value,
                read_only: bool(row.read_only)
            });
            fieldDeletes.push(row);
        }
    }
    for (const [t, rows] of Object.entries(fieldMoves)) {
        plan.push(`move ${rows.length} field(s) -> ${t}`);
    }
    if (dupFields.length) { log(`dropping ${dupFields.length} duplicate field assignment(s)`); }

    // prereq fields
    const prereqDeletes = [];
    const prereqMoves = {};
    const prereqDupes = [];
    for (const [legacy, target] of Object.entries(map)) {
        const src = lowAll(await db.run(SELECT.from('mdm.portal.BPRolePrereqField').where({ role_role_id: legacy })));
        const tgt = lowAll(await db.run(SELECT.from('mdm.portal.BPRolePrereqField').where({ role_role_id: target })));
        const seen = new Set(tgt.map((r) => r.field_field_id));
        let seq = Math.max(0, ...tgt.map((r) => r.sequence || 0));
        for (const row of src) {
            prereqDeletes.push(row);
            if (seen.has(row.field_field_id)) { prereqDupes.push(`${legacy}.${row.field_field_id}`); continue; }
            seen.add(row.field_field_id);
            seq = Math.max(seq + 1, row.sequence || 0);
            prereqMoves[target] = prereqMoves[target] || [];
            prereqMoves[target].push({ role_role_id: target, field_field_id: row.field_field_id, sequence: seq });
        }
    }
    for (const [t, rows] of Object.entries(prereqMoves)) { plan.push(`move ${rows.length} prereq field(s) -> ${t}`); }

    // dependencies: role -> prerequisite_role
    const depRows = lowAll(await db.run(SELECT.from('mdm.portal.BPRoleDependency')));
    const depRewrite = [];
    const depDeletes = [];
    for (const d of depRows) {
        const role = map[d.role_role_id] || d.role_role_id;
        const pre = map[d.prerequisite_role_role_id] || d.prerequisite_role_role_id;
        if (role === pre) { depDeletes.push(d); continue; }          // self dependency after merge
        if (role !== d.role_role_id || pre !== d.prerequisite_role_role_id) {
            depRewrite.push({ role_role_id: role, prerequisite_role_role_id: pre, auto_pull: bool(d.auto_pull) });
            depDeletes.push(d);
        }
    }
    if (depRewrite.length) { plan.push(`rewrite ${depRewrite.length} role dependenc(ies)`); }

    // ── change requests already in flight ─────────────────────────────────
    const crRoles = lowAll(await db.run(SELECT.from('mdm.portal.CRBPRole')));
    const crRoleRewrite = [];
    const crRoleDeletes = [];
    for (const r of crRoles) {
        const target = map[r.role_role_id];
        if (!target) { continue; }
        const clash = crRoles.find((o) => o.cr_ID === r.cr_ID && o.role_role_id === target && o.instance_no === r.instance_no);
        if (clash) { crRoleDeletes.push(r); continue; }
        crRoleRewrite.push({ cr_cr_id: r.cr_cr_id, role_role_id: target, instance_no: r.instance_no, auto_pulled: bool(r.auto_pulled) });
        crRoleDeletes.push(r);
    }
    if (crRoleRewrite.length) { plan.push(`re-point ${crRoleRewrite.length} in-flight CR role row(s)`); }
    if (crRoleDeletes.length - crRoleRewrite.length) { plan.push(`drop ${crRoleDeletes.length - crRoleRewrite.length} duplicate CR role row(s)`); }

    // CRFieldValue has no ID — its key is (cr, role_id, instance_no, field, column, counter).
    const crValues = lowAll(await db.run(SELECT.from('mdm.portal.CRFieldValue')));
    const valueUpdates = [];
    const valueDeletes = [];
    for (const v of crValues) {
        const target = map[v.role_id];
        if (!target) { continue; }
        const clash = crValues.find((o) => o.cr_cr_id === v.cr_cr_id && o.role_id === target
            && o.instance_no === v.instance_no && o.field_field_id === v.field_field_id
            && o.column_name === v.column_name && o.counter === v.counter);
        if (clash) { valueDeletes.push(v); continue; }
        valueUpdates.push({ row: v, target });
    }
    if (valueUpdates.length) { plan.push(`re-point role_id on ${valueUpdates.length} CR field value(s)`); }
    if (valueDeletes.length) { plan.push(`drop ${valueDeletes.length} duplicate CR field value(s)`); }

    // ── which legacy roles can go ─────────────────────────────────────────
    const deletable = [];
    const keep = [];
    for (const legacy of Object.keys(map)) {
        const stillCr = crRoleRewrite.filter((r) => r.role_role_id === legacy).length;
        if (stillCr) { keep.push(`${legacy} (still used by ${stillCr} CR row(s))`); } else { deletable.push(legacy); }
    }
    for (const legacy of unmapped) {
        const refs = crRoles.filter((r) => r.role_role_id === legacy).length;
        if (refs) { keep.push(`${legacy} (referenced by ${refs} CR row(s) — deactivated, not deleted)`); }
        else { deletable.push(legacy); }
    }
    plan.push(`delete role(s): ${deletable.join(', ') || '(none)'}`);
    if (keep.length) { warn.push(...keep.map((k) => `NOT deleting ${k}`)); }

    // ── print + apply ─────────────────────────────────────────────────────
    console.log('\n--- PLAN ---');
    plan.forEach((p) => console.log(' •', p));
    if (warn.length) { console.log('\n--- WARNINGS ---'); warn.forEach((w) => console.log(' !', w)); }
    if (!APPLY) { console.log('\nDRY RUN — nothing written. Re-run with --apply.'); return; }

    let step = '';
    const tx = await cds.tx();
    try {
        step = 'create roles';
        for (const t of missingTargets) {
            const d = ROLE_DEFAULTS[t] || { description: t, account_scope: 'CUSTOMER', sequence: 90, initial_bp_required: false };
            const used = new Set(roles.map((r) => r.sequence));
            await tx.run(INSERT.into('mdm.portal.BPRole').entries([{
                role_id: t,
                description: d.description,
                master_data_type_master_data_type_id: 'BUSINESS PARTNER',
                account_scope: d.account_scope,
                initial_bp_required: bool(d.initial_bp_required),
                sequence: used.has(d.sequence) ? Math.max(0, ...used) + 1 : d.sequence,
                active: bool(true)
            }]));
        }
        step = 'insert BPRoleField';
        for (const [t, rows] of Object.entries(fieldMoves)) { await tx.run(INSERT.into('mdm.portal.BPRoleField').entries(rows)); }
        step = 'insert BPRolePrereqField';
        for (const [t, rows] of Object.entries(prereqMoves)) { await tx.run(INSERT.into('mdm.portal.BPRolePrereqField').entries(rows)); }
        step = 'insert BPRoleDependency';
        for (const d of depRewrite) {
            await tx.run(INSERT.into('mdm.portal.BPRoleDependency').entries([d]));
        }
        step = 'insert CRBPRole';
        for (const r of crRoleRewrite) {
            await tx.run(INSERT.into('mdm.portal.CRBPRole').entries([r]));
        }
        for (const v of valueUpdates) {
            await tx.run(DELETE.from('mdm.portal.CRFieldValue').where({
                cr_cr_id: v.row.cr_cr_id, role_id: v.row.role_id, instance_no: v.row.instance_no,
                field_field_id: v.row.field_field_id, column_name: v.row.column_name, counter: v.row.counter
            }));
            await tx.run(INSERT.into('mdm.portal.CRFieldValue').entries([{
                cr_cr_id: v.row.cr_cr_id, role_id: v.target, instance_no: v.row.instance_no,
                field_field_id: v.row.field_field_id, column_name: v.row.column_name, counter: v.row.counter,
                old_value: v.row.old_value, new_value: v.row.new_value, source_level: v.row.source_level,
                prereq_indicator: bool(v.row.prereq_indicator)
            }]));
        }
        for (const v of valueDeletes) {
            await tx.run(DELETE.from('mdm.portal.CRFieldValue').where({
                cr_cr_id: v.cr_cr_id, role_id: v.role_id, instance_no: v.instance_no,
                field_field_id: v.field_field_id, column_name: v.column_name, counter: v.counter
            }));
        }
        // remove the legacy rows now that everything points elsewhere
        for (const d of depDeletes) {
            await tx.run(DELETE.from('mdm.portal.BPRoleDependency')
                .where({ role_role_id: d.role_role_id, prerequisite_role_role_id: d.prerequisite_role_role_id }));
        }
        for (const r of crRoleDeletes) {
            await tx.run(DELETE.from('mdm.portal.CRBPRole')
                .where({ cr_cr_id: r.cr_cr_id, role_role_id: r.role_role_id, instance_no: r.instance_no }));
        }
        for (const row of prereqDeletes) {
            await tx.run(DELETE.from('mdm.portal.BPRolePrereqField')
                .where({ role_role_id: row.role_role_id, field_field_id: row.field_field_id }));
        }
        for (const row of fieldDeletes) {
            await tx.run(DELETE.from('mdm.portal.BPRoleField')
                .where({ role_role_id: row.role_role_id, field_field_id: row.field_field_id }));
        }
        for (const legacy of deletable) {
            await tx.run(DELETE.from('mdm.portal.BPRole').where({ role_id: legacy }));
        }
        for (const legacy of unmapped) {
            if (!deletable.includes(legacy)) {
                await tx.run(UPDATE('mdm.portal.BPRole').set({ active: false }).where({ role_id: legacy }));
            }
        }
        await tx.commit();
        log('APPLIED.');
    } catch (e) {
        await tx.rollback();
        log('FAILED at [' + step + '], rolled back:', e.message);
        process.exitCode = 1;
    }

    const after = lowAll(await db.run(SELECT.from('mdm.portal.BPRole')));
    console.log('\n--- AFTER ---');
    for (const r of after) {
        const rows = lowAll(await db.run(SELECT.from('mdm.portal.BPRoleField').where({ role_role_id: r.role_id })));
        console.log(` ${r.role_id} | ${r.description} | ${r.account_scope} | ${r.active ? 'Active' : 'Inactive'} | fields=${rows.length}`);
    }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
