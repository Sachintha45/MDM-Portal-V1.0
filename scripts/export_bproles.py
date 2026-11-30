#!/usr/bin/env python3
"""Write db/data BPRole*.csv from a `migrate_bproles.js --dump` JSON payload.

Keeps the repo seed files in step with the live (post-migration) role master, so
the next `cf deploy` cannot re-insert the legacy portal-only roles.
"""
import csv, json, sys

ENTITY_FILE = {'BPRolePrereqField': 'BPRolePreReqField'}

FIELDS = {
    'BPRole': ['role_id', 'description', 'master_data_type_master_data_type_id',
               'account_scope', 'initial_bp_required', 'sequence', 'active'],
    'BPRoleField': ['role_role_id', 'field_field_id', 'field_status', 'sequence',
                    'default_value', 'read_only'],
    'BPRolePrereqField': ['role_role_id', 'field_field_id', 'sequence'],
    'BPRoleDependency': ['role_role_id', 'prerequisite_role_role_id', 'auto_pull'],
}

def main(dump_path):
    raw = open(dump_path).read()
    payload = json.loads(raw.split('###JSON###', 1)[1])
    for entity, cols in FIELDS.items():
        rows = payload[entity]
        order = {'BPRole': 'role_id', 'BPRoleField': 'role_role_id'}.get(entity, 'role_role_id')
        rows.sort(key=lambda r: (str(r.get(order, '')), r.get('sequence', 0) or 0, str(r.get('field_field_id', ''))))
        path = f'db/data/mdm.portal-{ENTITY_FILE.get(entity, entity)}.csv'
        with open(path, 'w', newline='', encoding='utf-8') as f:
            w = csv.DictWriter(f, fieldnames=cols, extrasaction='ignore', lineterminator='\n')
            w.writeheader()
            for r in rows:
                out = {c: r.get(c) for c in cols}
                for c in ('active', 'initial_bp_required', 'read_only', 'auto_pull'):
                    if c in out and out[c] is not None:
                        out[c] = 'true' if out[c] in (True, 1, '1', 'true') else 'false'
                for c in cols:
                    if out[c] is None:
                        out[c] = ''
                w.writerow(out)
        print(f'{path}: {len(rows)} row(s)')

if __name__ == '__main__':
    main(sys.argv[1])
