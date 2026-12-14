'use strict';
/**
 * Screen Setup > API Mappings: which S/4HANA API_BUSINESS_PARTNER property a
 * portal field is sent to (mdm.portal.APIFieldMapping).
 *
 * APIFieldList          the API field list for the download: every saved mapping,
 *                       else the built-in suggestion (FIELD_MAP of the integration
 *                       service, read only), plus API properties not mapped yet.
 * UploadAPIMappings     the edited list back: replaces the saved mappings.
 * APIMappingFieldNames  the field names a mapping may use (Maintain Fields).
 * SaveAPIMapping        detail page: field name and active of one mapping.
 *
 * Every create / change / delete is written to the Change History (AuditLog).
 * Only maintains the table — the integration service does not read it yet.
 */
const cds = require('@sap/cds');
const { FIELD_MAP } = require('./integration-service');

const T = 'mdm.portal.APIFieldMapping';
const text = (s) => String(s === null || s === undefined ? '' : s).trim();

// segment → API entity. Stored in APIFieldMapping.api_entity on upload (always
// derived from the segment, never typed in) and shown on the screen.
const SEGMENTS = {
    header         : 'A_BusinessPartner',
    name           : 'A_BusinessPartner (name by BP category)',
    address        : 'A_BusinessPartnerAddress',
    phone          : 'A_AddressPhoneNumber',
    mobile         : 'A_AddressPhoneNumber (mobile)',
    fax            : 'A_AddressFaxNumber',
    email          : 'A_AddressEmailAddress',
    tax            : 'A_BusinessPartnerTaxNumber',
    kna1Tax        : 'A_BusinessPartnerTaxNumber (category from country)',
    ident          : 'A_BuPaIdentification',
    industry       : 'A_BuPaIndustry',
    bank           : 'A_BusinessPartnerBank',
    customerGeneral: 'A_Customer',
    supplierGeneral: 'A_Supplier',
    partnerLink    : 'A_Customer.Supplier / A_Supplier.Customer',
    company        : 'A_CustomerCompany / A_SupplierCompany',
    sales          : 'A_CustomerSalesArea',
    purchasing     : 'A_SupplierPurchasingOrg'
};
const SEGMENT_ORDER = Object.keys(SEGMENTS);
const SEGMENT_BY_NORM = {};
SEGMENT_ORDER.forEach((s) => { SEGMENT_BY_NORM[s.toUpperCase()] = s; });
const VALUE_TYPES = ['', 'date', 'flag'];
const entityOf = (sSegment) => SEGMENTS[sSegment] || '';

// API properties not in FIELD_MAP yet, with the usual SAP field name as the
// suggestion: [segment, property, suggested field name, value type]
const MORE_API_FIELDS = [
    ['header', 'BusinessPartnerGrouping', 'BU_GROUP'],
    ['header', 'BusinessPartnerIsBlocked', 'XBLCK', 'flag'],
    ['header', 'IsMarkedForArchiving', 'XDELE', 'flag'],
    ['header', 'AcademicTitle', 'TITLE_ACA1'],
    ['header', 'GenderCodeName', 'XSEXF'],
    ['header', 'Industry', 'IND_SECTOR'],
    ['header', 'Language', 'BU_LANGU_NAT'],
    ['header', 'NameCountry', 'NAMCOUNTRY'],
    ['header', 'BusinessPartnerBirthplaceName', 'BIRTHPL'],
    ['address', 'Building', 'BUILDING'],
    ['address', 'Floor', 'FLOOR'],
    ['address', 'RoomNumber', 'ROOMNUMBER'],
    ['address', 'AddressIDByExternalSystem', 'ADEXT'],
    ['email', 'IsDefaultEmailAddress', 'FLGDEFAULT_EMAIL', 'flag'],
    ['bank', 'BankName', 'BANKA'],
    ['bank', 'SWIFTCode', 'SWIFT'],
    ['bank', 'BankAccountReferenceText', 'BKREF'],
    ['bank', 'CollectionAuthInd', 'XEZER', 'flag'],
    ['customerGeneral', 'CustomerAccountGroup', 'KTOKD'],
    ['customerGeneral', 'CustomerClassification', 'KUKLA'],
    ['customerGeneral', 'Industry', 'KNA1.BRSCH'],
    ['customerGeneral', 'NielsenRegion', 'NIELS'],
    ['customerGeneral', 'OrderIsBlockedForCustomer', 'KNA1.AUFSD'],
    ['customerGeneral', 'DeliveryIsBlocked', 'KNA1.LIFSD'],
    ['customerGeneral', 'BillingIsBlockedForCustomer', 'KNA1.FAKSD'],
    ['customerGeneral', 'PostingIsBlocked', 'KNA1.SPERR', 'flag'],
    ['customerGeneral', 'DeletionIndicator', 'KNA1.LOEVM', 'flag'],
    ['supplierGeneral', 'SupplierAccountGroup', 'KTOKK'],
    ['supplierGeneral', 'PaymentIsBlockedForSupplier', 'SPERZ', 'flag'],
    ['supplierGeneral', 'PostingIsBlocked', 'LFA1.SPERR', 'flag'],
    ['supplierGeneral', 'PurchasingIsBlocked', 'LFA1.SPERM', 'flag'],
    ['supplierGeneral', 'DeletionIndicator', 'LFA1.LOEVM', 'flag'],
    ['supplierGeneral', 'Industry', 'LFA1.BRSCH'],
    ['company', 'AccountingClerk', 'BUSAB'],
    ['company', 'PaymentBlockingReason', 'ZAHLS'],
    ['company', 'HouseBank', 'HBKID'],
    ['company', 'InterestCalculationCode', 'VZSKZ'],
    ['company', 'CashPlanningGroup', 'FDGRV'],
    ['company', 'LayoutSortingRule', 'ZUAWA'],
    ['company', 'AlternativePayerAccount', 'KNRZE'],
    ['company', 'DeletionIndicator', 'KNB1.LOEVM', 'flag'],
    ['sales', 'SalesGroup', 'VKGRP'],
    ['sales', 'SalesOffice', 'VKBUR'],
    ['sales', 'PriceListType', 'PLTYP'],
    ['sales', 'CustomerStatisticsGroup', 'VERSG'],
    ['sales', 'InvoiceDate', 'PERFK'],
    ['sales', 'ExchangeRateType', 'KURST'],
    ['sales', 'AccountByCustomer', 'EIKTO'],
    ['sales', 'DeliveryPriority', 'LPRIO'],
    ['sales', 'OrderCombinationIsAllowed', 'KZAZU', 'flag'],
    ['sales', 'PartialDeliveryIsAllowed', 'KZTLF'],
    ['sales', 'OrderIsBlockedForCustomer', 'KNVV.AUFSD'],
    ['sales', 'DeliveryIsBlockedForCustomer', 'KNVV.LIFSD'],
    ['sales', 'BillingIsBlockedForCustomer', 'KNVV.FAKSD'],
    ['purchasing', 'MinimumOrderAmount', 'MINBW'],
    ['purchasing', 'CalculationSchemaGroupCode', 'KALSK'],
    ['purchasing', 'InvoiceIsGoodsReceiptBased', 'WEBRE', 'flag'],
    ['purchasing', 'SupplierPhoneNumber', 'TELF1'],
    ['purchasing', 'SupplierRespSalesPersonName', 'VERKF'],
    ['purchasing', 'ShippingCondition', 'LFM1.VSBED'],
    ['purchasing', 'PurOrdAutoGenerationIsAllowed', 'KZAUT', 'flag'],
    ['purchasing', 'PurchasingIsBlockedForSupplier', 'LFM1.SPERM', 'flag']
];

// the built-in suggestions as mapping rows
const builtIn = () => Object.keys(FIELD_MAP).map((sName) => {
    const a = FIELD_MAP[sName];
    return { field_name: sName, segment: a[0], api_property: a[1] === undefined ? '' : String(a[1]),
             value_type: a[2] || '', active: true };
});

const targetKey = (m) => `${m.segment}|${m.api_property || ''}`;
const sortRows = (a) => a.sort((x, y) =>
    (SEGMENT_ORDER.indexOf(x.segment) - SEGMENT_ORDER.indexOf(y.segment)) ||
    (x.api_property || '').localeCompare(y.api_property || '') ||
    (x.field_name || '').localeCompare(y.field_name || ''));

// ── Mapping IDs: AM0001, AM0002 … (highest number in the table + 1) ────
const ID_PREFIX = 'AM';
const ID_RE = /^AM(\d+)$/;
const idNumber = (s) => { const m = ID_RE.exec(s || ''); return m ? parseInt(m[1], 10) : 0; };
const formatId = (n) => ID_PREFIX + String(n).padStart(4, '0');

// ── Change History (AuditLog, entity APIFieldMapping, key = mapping_id) ──
// Keys of the snapshot are the labels shown on the Change History tab.
const snapshot = (m) => (m ? {
    'Technical Field Name': m.field_name, 'API Entity': m.api_entity || entityOf(m.segment), 'Segment': m.segment,
    'API Property': m.api_property || '', 'Value Type': m.value_type || 'text', 'Active': m.active !== false
} : null);
const audit = (req, key, action, before, after) => INSERT.into('mdm.portal.AuditLog').entries({
    audit_id: cds.utils.uuid(), entity_name: 'APIFieldMapping', entity_key: key, action,
    actor: (req.user && req.user.id) || 'system', acted_at: new Date(),
    before_value: before ? JSON.stringify(before) : null,
    after_value: after ? JSON.stringify(after) : null
});

// ── Field names a mapping may use (Maintain Fields) ─────────────────────
// The S/4 posting finds a field's mapping by its technical name (a grid
// column: its column name) or source field, with or without the source table
// in front (integration-service resolveTarget). Every such name of every
// screen field and grid column is offered; name → { field_ids, description,
// source_table, kind }.
async function screenFieldNames() {
    const aF = await SELECT.from('mdm.portal.FieldMaster')
        .columns('field_id', 'technical_name', 'description', 'source_table', 'source_field');
    const aG = await SELECT.from('mdm.portal.GridColumn')
        .columns('field_field_id', 'column_name', 'description', 'source_table', 'source_field');
    const mNames = new Map();
    const add = (sName, sRef, oSrc, sKind) => {
        const s = text(sName).toUpperCase();
        if (!s) { return; }
        let o = mNames.get(s);
        if (!o) {
            o = { field_name: s, refs: [], description: text(oSrc.description), source_table: text(oSrc.source_table).toUpperCase(), kind: sKind };
            mNames.set(s, o);
        }
        if (!o.refs.includes(sRef)) { o.refs.push(sRef); }
    };
    const addAll = (sTech, sRef, oSrc, sKind) => {
        const sTable = text(oSrc.source_table).toUpperCase();
        const sField = text(oSrc.source_field).toUpperCase();
        [text(sTech).toUpperCase(), sField].filter(Boolean).forEach((sName) => {
            add(sName, sRef, oSrc, sKind);
            if (sTable) { add(`${sTable}.${sName}`, sRef, oSrc, sKind); }
        });
    };
    aF.forEach((f) => addAll(f.technical_name, f.field_id, f, 'Field'));
    aG.forEach((g) => addAll(g.column_name, `${g.field_field_id} / ${g.column_name}`, g, 'Grid column'));
    return mNames;
}

async function apiMappingFieldNames() {
    const mNames = await screenFieldNames();
    return Array.from(mNames.values())
        .sort((a, b) => a.field_name.localeCompare(b.field_name))
        .map((o) => ({ field_name: o.field_name, field_ids: o.refs.join(', '), description: o.description,
            source_table: o.source_table, kind: o.kind }));
}

async function apiFieldList() {
    const aSaved = await SELECT.from(T);
    const bSaved = aSaved.length > 0;
    const aRows = (bSaved ? aSaved : builtIn()).map((m) => ({
        mapping_id: m.mapping_id || '',
        field_name: m.field_name, segment: m.segment, api_property: m.api_property || '',
        value_type: m.value_type || '', active: m.active !== false, status: bSaved ? 'Saved' : 'Suggested',
        suggested_name: ''
    }));
    const oTaken = new Set(aRows.map(targetKey));
    const oNames = new Set(aRows.map((r) => r.field_name));
    // the API catalogue: built-in targets the saved list dropped, then more API properties
    const aMore = (bSaved ? builtIn() : []).concat(MORE_API_FIELDS.map((a) => (
        { field_name: a[2], segment: a[0], api_property: a[1], value_type: a[3] || '', active: true })));
    aMore.forEach((m) => {
        if (oTaken.has(targetKey(m))) { return; }
        oTaken.add(targetKey(m));
        // the suggestion goes in its own column: uploading the list unchanged maps nothing new
        aRows.push(Object.assign({}, m, { mapping_id: '', field_name: '', status: 'Not mapped',
            suggested_name: oNames.has(m.field_name) ? '' : m.field_name }));
    });
    return sortRows(aRows).map((r) => Object.assign(r, { api_entity: entityOf(r.segment) }));
}

const yesNo = (s) => {
    const v = text(s).toUpperCase();
    if (!v) { return true; }
    if (['YES', 'Y', 'X', 'TRUE', '1', 'ACTIVE'].includes(v)) { return true; }
    if (['NO', 'N', 'FALSE', '0', 'INACTIVE'].includes(v)) { return false; }
    return undefined;
};

const notAField = (sName) => `Technical Field Name "${sName}" is not a field in Maintain Fields. ` +
    'Use the technical name (or source field) of a screen field or grid column, optionally with its source table in front (KNVV.WAERS).';

async function uploadAPIMappings(req) {
    const rows = req.data.rows || [];
    if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }

    const aOld = await SELECT.from(T);
    const mOldById = new Map(aOld.map((m) => [m.mapping_id, m]));
    const mFieldNames = await screenFieldNames();

    // ── 1. check every row ──────────────────────────────────────────────
    const errors = [];
    const mPlan = new Map();       // field_name → { row, id, mapping }
    const mIdRow = new Map();      // mapping_id → row
    let skipped = 0;
    rows.forEach((r, i) => {
        const iRow = i + 1;
        const err = (m) => errors.push({ row: iRow, message: m });
        const sName = text(r.field_name).toUpperCase();
        if (!sName) { skipped++; return; }    // API property nobody is mapped to
        const iBefore = errors.length;

        const sId = text(r.mapping_id).toUpperCase();
        if (sId) {
            if (!mOldById.has(sId)) { err(`Mapping ID "${sId}" does not exist. Leave Mapping ID empty for a new mapping.`); }
            else if (mIdRow.has(sId)) { err(`Mapping ID "${sId}" is already in row ${mIdRow.get(sId)}.`); }
        }

        if (sName.length > 80) { err(`Technical Field Name "${sName}" is longer than 80 characters.`); }
        else if (!/^([A-Z0-9_\/]+\.)?[A-Z0-9_\/-]+$/.test(sName)) {
            err(`Technical Field Name "${sName}": use letters, digits and _ only, optionally with a table in front (KNVV.WAERS).`);
        } else if (!mFieldNames.has(sName)) { err(notAField(sName)); }
        const sSegIn = text(r.segment);
        const sSeg = SEGMENT_BY_NORM[sSegIn.toUpperCase().replace(/\s/g, '')];
        if (!sSegIn) { err('Segment is required.'); }
        else if (!sSeg) { err(`Unknown Segment "${sSegIn}". Allowed: ${SEGMENT_ORDER.join(', ')}.`); }

        const sProp = text(r.api_property);
        if (sSeg === 'partnerLink') {
            if (sProp) { err('Segment partnerLink takes no API Property (leave it empty).'); }
        } else if (sSeg === 'name') {
            if (!/^[1-4]$/.test(sProp)) { err('Segment name: API Property must be the name number 1-4.'); }
        } else if (sSeg === 'kna1Tax') {
            if (!/^[0-5]$/.test(sProp)) { err('Segment kna1Tax: API Property must be the tax number digit 0-5.'); }
        } else if (sSeg && !sProp) { err('API Property is required.'); }
        else if (sProp && !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(sProp)) { err(`API Property "${sProp}" is not a valid property name.`); }

        const sType = text(r.value_type).toLowerCase();
        const sTypeN = (sType === 'text' || sType === 'string') ? '' : sType;
        if (!VALUE_TYPES.includes(sTypeN)) { err(`Value Type "${text(r.value_type)}": use Text (or empty), date or flag.`); }

        const bActive = yesNo(r.active);
        if (bActive === undefined) { err(`Active "${text(r.active)}": use Yes or No.`); }

        if (mPlan.has(sName)) { err(`Technical Field Name "${sName}" is already in row ${mPlan.get(sName).row} — a field maps to one API property only.`); }
        if (errors.length > iBefore) { return; }
        if (sId) { mIdRow.set(sId, iRow); }
        mPlan.set(sName, { row: iRow, id: sId, mapping: { field_name: sName, api_entity: entityOf(sSeg), segment: sSeg,
            api_property: sProp || null, value_type: sTypeN || null, active: bActive } });
    });
    if (errors.length) {
        return { success: false, errors, created: 0, updated: 0, unchanged: 0, removed: 0, skipped,
            message: `Nothing was saved: ${new Set(errors.map((e) => e.row)).size} row(s) of the file have errors. ` +
                'Correct them and upload the file again.' };
    }
    if (!mPlan.size) { return req.reject(400, 'No row of the file has a Technical Field Name. Nothing was saved.'); }

    // ── 2. which saved mapping each row updates ─────────────────────────
    // A row with a Mapping ID updates that mapping. A row without one takes
    // the saved mapping of its field name, unless another row claims that
    // mapping by its ID; otherwise it becomes a new mapping.
    const aPlan = Array.from(mPlan.values());
    const oClaimed = new Set(aPlan.filter((p) => p.id).map((p) => p.id));
    const mOldByName = new Map(aOld.map((m) => [m.field_name, m]));
    aPlan.filter((p) => !p.id).forEach((p) => {
        const o = mOldByName.get(p.mapping.field_name);
        if (o && !oClaimed.has(o.mapping_id)) { p.id = o.mapping_id; oClaimed.add(o.mapping_id); }
    });

    // ── 3. save: the file replaces the saved list (one transaction) ─────
    const aGone = aOld.filter((m) => !oClaimed.has(m.mapping_id));
    if (aGone.length) {
        await DELETE.from(T).where({ mapping_id: { in: aGone.map((m) => m.mapping_id) } });
        for (const m of aGone) { await audit(req, m.mapping_id, 'DELETE', snapshot(m), null); }
    }
    // field names that move between mappings: park them first, so the
    // one-mapping-per-field-name rule holds after every single update
    const aRenamed = aPlan.filter((p) => p.id && mOldById.get(p.id).field_name !== p.mapping.field_name);
    for (const p of aRenamed) {
        await UPDATE(T).set({ field_name: `~${p.id}` }).where({ mapping_id: p.id });
    }
    let created = 0, updated = 0, unchanged = 0;
    let iNext = aOld.reduce((n, m) => Math.max(n, idNumber(m.mapping_id)), 0);
    for (const p of aPlan.sort((a, b) => a.row - b.row)) {
        const m = p.mapping;
        if (!p.id) {
            const sId = formatId(++iNext);
            await INSERT.into(T).entries(Object.assign({ mapping_id: sId }, m));
            await audit(req, sId, 'CREATE', null, snapshot(m));
            created++;
            continue;
        }
        const o = mOldById.get(p.id);
        if (o.field_name === m.field_name && (o.segment || null) === m.segment && (o.api_property || null) === m.api_property &&
            (o.value_type || null) === m.value_type && (o.active !== false) === m.active &&
            (o.api_entity || '') === m.api_entity) { unchanged++; continue; }
        await UPDATE(T).set(m).where({ mapping_id: p.id });
        await audit(req, p.id, 'UPDATE', snapshot(o), snapshot(m));
        updated++;
    }

    const sMsg = `API mappings saved: ${created} new, ${updated} changed, ${unchanged} unchanged` +
        (aGone.length ? `, ${aGone.length} removed (not in the file)` : '') +
        (skipped ? `; ${skipped} row(s) without a Technical Field Name skipped` : '') + '.';
    console.log(`[UploadAPIMappings] ${sMsg}`);
    return { success: true, message: sMsg, created, updated, unchanged, removed: aGone.length, skipped, errors: [] };
}

// Detail page: field name (from Maintain Fields, not used by another mapping) and active.
async function saveAPIMapping(req) {
    const sId = text(req.data.mapping_id).toUpperCase();
    const o = sId ? await SELECT.one.from(T).where({ mapping_id: sId }) : null;
    if (!o) { return req.reject(404, `API mapping ${sId} does not exist.`); }
    const sName = text(req.data.field_name).toUpperCase();
    if (!sName) { return req.reject(400, 'Technical Field Name is required.'); }
    const mFieldNames = await screenFieldNames();
    if (!mFieldNames.has(sName)) { return req.reject(400, notAField(sName)); }
    const oOther = await SELECT.one.from(T).columns('mapping_id').where({ field_name: sName, mapping_id: { '!=': sId } });
    if (oOther) { return req.reject(400, `Technical Field Name "${sName}" is already used by API mapping ${oOther.mapping_id}.`); }

    const bActive = req.data.active === undefined || req.data.active === null ? o.active !== false : !!req.data.active;
    if (o.field_name === sName && (o.active !== false) === bActive) { return { mapping_id: sId }; }
    await UPDATE(T).set({ field_name: sName, active: bActive }).where({ mapping_id: sId });
    await audit(req, sId, 'UPDATE', snapshot(o), snapshot(Object.assign({}, o, { field_name: sName, active: bActive })));
    return { mapping_id: sId };
}

module.exports = (srv) => {
    srv.on('APIFieldList', () => apiFieldList());
    srv.on('APIMappingFieldNames', () => apiMappingFieldNames());
    srv.on('UploadAPIMappings', uploadAPIMappings);
    srv.on('SaveAPIMapping', saveAPIMapping);
    // rows saved before the api_entity column existed: show it from the segment
    // until the next upload stores it
    srv.after('READ', 'APIFieldMappings', (result) => {
        (Array.isArray(result) ? result : [result]).forEach((r) => {
            if (r && !r.api_entity && r.segment) { r.api_entity = entityOf(r.segment); }
        });
    });
};
