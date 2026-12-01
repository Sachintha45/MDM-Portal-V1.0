// One-off: adds the new key column `field_code` (BPF001, BPF002 …) to
// db/data/mdm.portal-FieldMaster.csv.  Run from the project root:
//     node add-field-code-to-csv.js
// - A backup is written to mdm.portal-FieldMaster.csv.bak
// - Rows that already have a field_code keep it; the rest are numbered in
//   file order, continuing after the highest existing number per prefix.
// - Prefix = master data type of the row's main group
//   (Business Partner -> BPF, Material -> MTF, other -> 2 letters + F,
//    no main group -> FLD).
const fs = require('fs'), path = require('path');
const dir = path.join(process.cwd(), 'db', 'data');
const read = f => fs.readFileSync(path.join(dir, f), 'utf8');

function parse(text) {                      // minimal RFC-4180 CSV parser
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') { q = false; } else { cur += c; }
    } else if (c === '"') { q = true; }
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') { i++; }
      row.push(cur); cur = ''; rows.push(row); row = [];
    } else { cur += c; }
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0] === ''));
}
const esc = v => /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
const table = f => { const [h, ...r] = parse(read(f)); return r.map(x => Object.fromEntries(h.map((k, i) => [k, x[i] || '']))); };

const cls = {}; table('mdm.portal-MasterDataType.csv').forEach(m => { cls[m.master_data_type_id] = m.object_class; });
const grp = {}; table('mdm.portal-FieldGroup.csv').forEach(g => { grp[g.group_id] = g.master_data_type_master_data_type_id; });
const prefix = c => {
  if (!c) return 'FLD';
  c = c.toUpperCase().replace(/[^A-Z]/g, '');
  if (/^(BP|BUSINESSPARTNER)/.test(c)) return 'BPF';
  if (/^MATERIAL/.test(c)) return 'MTF';
  return c.slice(0, 2) + 'F';
};

const file = path.join(dir, 'mdm.portal-FieldMaster.csv');
const [head, ...body] = parse(read('mdm.portal-FieldMaster.csv'));
let ci = head.indexOf('field_code');
const cols = ci >= 0 ? head : ['field_code', ...head];
const idx = Object.fromEntries(cols.map((k, i) => [k, i]));
const rows = body.map(r => ci >= 0 ? r : ['', ...r]);
const cnt = {};
rows.forEach(r => { const m = /^([A-Z]+)(\d+)$/.exec(r[idx.field_code]); if (m) cnt[m[1]] = Math.max(cnt[m[1]] || 0, +m[2]); });
rows.forEach(r => {
  if (r[idx.field_code]) return;
  const g = r[idx.main_group_group_id];
  const p = g ? prefix(cls[grp[g]] || grp[g]) : 'FLD';
  cnt[p] = (cnt[p] || 0) + 1;
  r[idx.field_code] = p + String(cnt[p]).padStart(3, '0');
});
fs.copyFileSync(file, file + '.bak');
fs.writeFileSync(file, [cols, ...rows].map(r => r.map(esc).join(',')).join('\n') + '\n');
console.log('field_code added to', rows.length, 'rows', JSON.stringify(cnt));