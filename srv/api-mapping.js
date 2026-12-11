'use strict';
/**
 * Screen Setup > API Mappings: which S/4HANA API_BUSINESS_PARTNER property a
 * portal field is sent to (mdm.portal.APIFieldMapping).
 *
 * APIFieldList       the API field list for the download: every saved mapping,
 *                    else the built-in suggestion (FIELD_MAP of the integration
 *                    service, read only), plus API properties not mapped yet.
 * UploadAPIMappings  the edited list back: replaces the saved mappings.
 *
 * Only maintains the table — the integration service does not read it yet.
 */
const { FIELD_MAP } = require('./integration-service');

const T = 'mdm.portal.APIFieldMapping';
const text = (s) => String(s === null || s === undefined ? '' : s).trim();

// segment → API entity (for the reader; the upload works with the segment)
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

async function apiFieldList() {
    const aSaved = await SELECT.from(T);
    const bSaved = aSaved.length > 0;
    const aRows = (bSaved ? aSaved : builtIn()).map((m) => ({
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
        aRows.push(Object.assign({}, m, { field_name: '', status: 'Not mapped',
            suggested_name: oNames.has(m.field_name) ? '' : m.field_name }));
    });
    return sortRows(aRows).map((r) => Object.assign(r, { api_entity: SEGMENTS[r.segment] || '' }));
}

const yesNo = (s) => {
    const v = text(s).toUpperCase();
    if (!v) { return true; }
    if (['YES', 'Y', 'X', 'TRUE', '1', 'ACTIVE'].includes(v)) { return true; }
    if (['NO', 'N', 'FALSE', '0', 'INACTIVE'].includes(v)) { return false; }
    return undefined;
};

async function uploadAPIMappings(req) {
    const rows = req.data.rows || [];
    if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }

    // ── 1. check every row ──────────────────────────────────────────────
    const errors = [];
    const mPlan = new Map();       // field_name → { row, mapping }
    let skipped = 0;
    rows.forEach((r, i) => {
        const iRow = i + 1;
        const err = (m) => errors.push({ row: iRow, message: m });
        const sName = text(r.field_name).toUpperCase();
        if (!sName) { skipped++; return; }    // API property nobody is mapped to
        const iBefore = errors.length;

        if (sName.length > 80) { err(`Technical Field Name "${sName}" is longer than 80 characters.`); }
        else if (!/^([A-Z0-9_\/]+\.)?[A-Z0-9_\/-]+$/.test(sName)) {
            err(`Technical Field Name "${sName}": use letters, digits and _ only, optionally with a table in front (KNVV.WAERS).`);
        }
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
        mPlan.set(sName, { row: iRow, mapping: { field_name: sName, segment: sSeg, api_property: sProp || null,
            value_type: sTypeN || null, active: bActive } });
    });
    if (errors.length) {
        return { success: false, errors, created: 0, updated: 0, unchanged: 0, removed: 0, skipped,
            message: `Nothing was saved: ${new Set(errors.map((e) => e.row)).size} row(s) of the file have errors. ` +
                'Correct them and upload the file again.' };
    }
    if (!mPlan.size) { return req.reject(400, 'No row of the file has a Technical Field Name. Nothing was saved.'); }

    // ── 2. save: the file replaces the saved list (one transaction) ─────
    const aOld = await SELECT.from(T);
    const mOld = new Map(aOld.map((m) => [m.field_name, m]));
    let created = 0, updated = 0, unchanged = 0;
    for (const { mapping: m } of mPlan.values()) {
        const o = mOld.get(m.field_name);
        if (!o) { await INSERT.into(T).entries(m); created++; continue; }
        if ((o.segment || null) === m.segment && (o.api_property || null) === m.api_property &&
            (o.value_type || null) === m.value_type && (o.active !== false) === m.active) { unchanged++; continue; }
        await UPDATE(T).set({ segment: m.segment, api_property: m.api_property, value_type: m.value_type, active: m.active })
            .where({ field_name: m.field_name });
        updated++;
    }
    const aGone = aOld.filter((m) => !mPlan.has(m.field_name)).map((m) => m.field_name);
    if (aGone.length) { await DELETE.from(T).where({ field_name: { in: aGone } }); }

    const sMsg = `API mappings saved: ${created} new, ${updated} changed, ${unchanged} unchanged` +
        (aGone.length ? `, ${aGone.length} removed (not in the file)` : '') +
        (skipped ? `; ${skipped} row(s) without a Technical Field Name skipped` : '') + '.';
    console.log(`[UploadAPIMappings] ${sMsg}`);
    return { success: true, message: sMsg, created, updated, unchanged, removed: aGone.length, skipped, errors: [] };
}

module.exports = (srv) => {
    srv.on('APIFieldList', () => apiFieldList());
    srv.on('UploadAPIMappings', uploadAPIMappings);
};
