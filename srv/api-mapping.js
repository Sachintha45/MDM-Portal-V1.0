'use strict';
/**
 * Screen Setup > API Mappings: which S/4HANA API_BUSINESS_PARTNER property a
 * portal field is sent to (mdm.portal.APIFieldMapping).
 *
 * APIFieldList          the API field list for the download: every saved mapping,
 *                       else the built-in suggestion (SUGGESTED_FIELDS below),
 *                       plus API properties not mapped yet.
 * UploadAPIMappings     the edited list back: replaces the saved mappings.
 * APIMappingFieldNames  the field names a mapping may use (Maintain Fields).
 * SaveAPIMapping        detail page: field name of one mapping.
 *
 * A mapping may have no field name yet (API property not mapped to a field): the
 * upload saves such rows, the field is picked later on the detail page.
 *
 * The key of the list is API Entity + Segment + API Property: one mapping per API
 * property (the entity follows from the segment). mapping_id is only the internal
 * key of the table (detail page, Change History) and not part of the Excel file.
 *
 * Every create / change / delete is written to the Change History (AuditLog).
 * The integration service uses the saved mappings when a request is posted to S/4
 * and when an existing BP is read (resolveTarget). A field without a saved, active
 * mapping is not sent.
 */
const cds = require('@sap/cds');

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
const entityOf = (sSegment) => SEGMENTS[sSegment] || '';

// The S/4 API properties with their usual SAP field names: field name → [segment,
// API property, value type]. Fills the Excel download while nothing is saved yet and
// the Suggested Field Name column, and gives the value type of a mapping (valueTypeOf).
// Which field is sent where is NOT decided here, only by the saved mappings.
const SUGGESTED_FIELDS = {
    // ── General data (BUT000) ────────────────────────────────────────────
    PARTNER          : ['header', 'BusinessPartner'],
    BU_PARTNER       : ['header', 'BusinessPartner'],
    NAME_ORG1        : ['header', 'OrganizationBPName1'],
    NAME_ORG2        : ['header', 'OrganizationBPName2'],
    NAME_ORG3        : ['header', 'OrganizationBPName3'],
    NAME_ORG4        : ['header', 'OrganizationBPName4'],
    NAME_GRP1        : ['header', 'GroupBusinessPartnerName1'],
    NAME_GRP2        : ['header', 'GroupBusinessPartnerName2'],
    NAME_FIRST       : ['header', 'FirstName'],
    VORNA            : ['header', 'FirstName'],
    NAME_LAST        : ['header', 'LastName'],
    NACHN            : ['header', 'LastName'],
    NAMEMIDDLE       : ['header', 'MiddleName'],
    MIDNM            : ['header', 'MiddleName'],
    BIRTHDT          : ['header', 'BirthDate', 'date'],
    GBDAT            : ['header', 'BirthDate', 'date'],
    // NAME1..NAME4 depend on the BP category — resolved by the integration service
    NAME1            : ['name', 1],
    NAME2            : ['name', 2],
    NAME3            : ['name', 3],
    NAME4            : ['name', 4],
    TITLE            : ['header', 'FormOfAddress'],
    TITLE_MEDI       : ['header', 'FormOfAddress'],
    BU_SORT1         : ['header', 'SearchTerm1'],
    BU_SORT1_TXT     : ['header', 'SearchTerm1'],
    BU_SORT2         : ['header', 'SearchTerm2'],
    BU_SORT2_TXT     : ['header', 'SearchTerm2'],
    LEGAL_ENTY       : ['header', 'LegalForm'],
    LEGAL_FORM       : ['header', 'LegalForm'],
    FOUND_DAT        : ['header', 'OrganizationFoundationDate', 'date'],
    LIQUID_DAT       : ['header', 'OrganizationLiquidationDate', 'date'],
    LOCATION_1       : ['header', 'InternationalLocationNumber1'],
    LOCATION_2       : ['header', 'InternationalLocationNumber2'],
    LOCATION_3       : ['header', 'InternationalLocationNumber3'],
    BPKIND           : ['header', 'BusinessPartnerType'],
    AUGRP            : ['header', 'AuthorizationGroup'],
    NATPERS          : ['header', 'IsNaturalPerson', 'flag'],
    BU_LANGU         : ['header', 'CorrespondenceLanguage'],

    // ── Standard address (ADDR1_DATA) ────────────────────────────────────
    STREET           : ['address', 'StreetName'],
    HOUSE_NUM1       : ['address', 'HouseNumber'],
    HOUSE_NUM2       : ['address', 'HouseNumberSupplementText'],
    STR_SUPPL1       : ['address', 'StreetPrefixName'],
    STR_SUPPL2       : ['address', 'AdditionalStreetPrefixName'],
    STR_SUPPL3       : ['address', 'StreetSuffixName'],
    LOCATION         : ['address', 'AdditionalStreetSuffixName'],
    CITY1            : ['address', 'CityName'],
    CITY             : ['address', 'CityName'],
    CITY2            : ['address', 'District'],
    HOME_CITY        : ['address', 'HomeCityName'],
    POST_CODE1       : ['address', 'PostalCode'],
    POST_CODE2       : ['address', 'POBoxPostalCode'],
    POST_CODE3       : ['address', 'CompanyPostalCode'],
    COUNTRY          : ['address', 'Country'],
    REGION           : ['address', 'Region'],
    LANGU            : ['address', 'Language'],
    NAME_CO          : ['address', 'CareOfName'],
    PO_BOX           : ['address', 'POBox'],
    PO_BOX_LOC       : ['address', 'POBoxDeviatingCityName'],
    PO_BOX_REG       : ['address', 'POBoxDeviatingRegion'],
    PO_BOX_CTY       : ['address', 'POBoxDeviatingCountry'],
    PO_BOX_LOBBY     : ['address', 'POBoxLobbyName'],
    PO_BOX_NUM       : ['address', 'POBoxIsWithoutNumber', 'flag'],
    DELI_SERV_TYPE   : ['address', 'DeliveryServiceTypeCode'],
    DELI_SERV_NUMBER : ['address', 'DeliveryServiceNumber'],
    TIME_ZONE        : ['address', 'AddressTimeZone'],
    TRANSPZONE       : ['address', 'TransportZone'],
    TAXJURCODE       : ['address', 'TaxJurisdiction'],

    // ── Communication (children of the address) ──────────────────────────
    TEL_NUMBER       : ['phone', 'PhoneNumber'],
    TELEPHONE        : ['phone', 'PhoneNumber'],
    TEL_EXTENS       : ['phone', 'PhoneNumberExtension'],
    TEL_COUNTR       : ['phone', 'DestinationLocationCountry'],
    MOB_NUMBER       : ['mobile', 'PhoneNumber'],
    MOB_COUNTR       : ['mobile', 'DestinationLocationCountry'],
    FAX_NUMBER       : ['fax', 'FaxNumber'],
    FAX_EXTENS       : ['fax', 'FaxNumberExtension'],
    FAX_COUNTR       : ['fax', 'FaxCountry'],
    SMTP_ADDR        : ['email', 'EmailAddress'],
    EMAIL            : ['email', 'EmailAddress'],

    // ── Tax numbers ──────────────────────────────────────────────────────
    TAXTYPE          : ['tax', 'BPTaxType'],
    TAXNUM           : ['tax', 'BPTaxNumber'],
    TAXNUMXL         : ['tax', 'BPTaxNumber'],
    // KNA1/LFA1-style tax fields carry no tax category of their own — the
    // category is derived from the address country (see kna1Tax below).
    STCEG            : ['kna1Tax', '0'],
    STCD1            : ['kna1Tax', '1'],
    STCD2            : ['kna1Tax', '2'],
    STCD3            : ['kna1Tax', '3'],
    STCD4            : ['kna1Tax', '4'],
    STCD5            : ['kna1Tax', '5'],

    // ── Identification numbers (BUT0ID) ──────────────────────────────────
    'VBUT0ID.TYPE'      : ['ident', 'BPIdentificationType'],
    'VBUT0ID.COUNTRY'   : ['ident', 'Country'],
    'VBUT0ID.REGION'    : ['ident', 'Region'],
    IDNUMBER            : ['ident', 'BPIdentificationNumber'],
    INSTITUTE           : ['ident', 'BPIdnNmbrIssuingInstitute'],
    BU_ENTRYDATESTR     : ['ident', 'BPIdentificationEntryDate', 'date'],
    BU_DATEFROMSTR_ID   : ['ident', 'ValidityStartDate', 'date'],
    BU_DATETOSTR_ID     : ['ident', 'ValidityEndDate', 'date'],

    // ── Industries (BUT0IS) ──────────────────────────────────────────────
    ISTYPE           : ['industry', 'IndustrySystemType'],
    ISEC             : ['industry', 'IndustrySector'],
    ISDEF            : ['industry', 'IsStandardIndustry', 'flag'],

    // ── Bank details (BUT0BK / KNBK / LFBK) ──────────────────────────────
    BANKS            : ['bank', 'BankCountryKey'],
    BANKL            : ['bank', 'BankNumber'],
    BANKN            : ['bank', 'BankAccount'],
    BKONT            : ['bank', 'BankControlKey'],
    KOINH            : ['bank', 'BankAccountHolderName'],
    IBAN             : ['bank', 'IBAN'],

    // ── Company code data (KNB1 / LFB1) — customer vs. supplier is decided
    //    by the role the value was captured under ─────────────────────────
    BUKRS            : ['company', 'CompanyCode'],
    AKONT            : ['company', 'ReconciliationAccount'],
    ZTERM            : ['company', 'PaymentTerms'],
    ZWELS            : ['company', 'PaymentMethodsList'],

    // ── Sales area data (KNVV) ───────────────────────────────────────────
    VKORG            : ['sales', 'SalesOrganization'],
    VTWEG            : ['sales', 'DistributionChannel'],
    SPART            : ['sales', 'Division'],
    'KNVV.WAERS'     : ['sales', 'Currency'],
    'KNVV.ZTERM'     : ['sales', 'CustomerPaymentTerms'],
    'KNVV.INCO1'     : ['sales', 'IncotermsClassification'],
    'KNVV.INCO2_L'   : ['sales', 'IncotermsLocation1'],
    BZIRK            : ['sales', 'SalesDistrict'],
    KONDA            : ['sales', 'CustomerPriceGroup'],
    KALKS            : ['sales', 'CustomerPricingProcedure'],
    VWERK            : ['sales', 'SupplyingPlant'],
    KTGRD            : ['sales', 'CustomerAccountAssignmentGroup'],
    KDGRP            : ['sales', 'CustomerGroup'],
    VSBED            : ['sales', 'ShippingCondition'],

    // ── Customer / supplier general data (KNA1 / LFA1) ────────────────────
    // The vendor a customer is linked to (KNA1-LIFNR) and the customer a
    // supplier is linked to (LFA1-KUNNR) — e.g. for clearing between the two.
    'KNA1.LIFNR'     : ['customerGeneral', 'Supplier'],
    'LFA1.KUNNR'     : ['supplierGeneral', 'Customer'],
    // KUNNR: the linked partner, whichever side the scenario is — on a
    // customer it is the vendor, on a vendor the customer (see partnerLinkTarget)
    KUNNR            : ['partnerLink'],

    // ── Purchasing organization data (LFM1) ──────────────────────────────
    EKORG            : ['purchasing', 'PurchasingOrganization'],
    EKGRP            : ['purchasing', 'PurchasingGroup'],
    'LFM1.WAERS'     : ['purchasing', 'PurchaseOrderCurrency'],
    'LFM1.ZTERM'     : ['purchasing', 'PaymentTerms'],
    'LFM1.INCO1'     : ['purchasing', 'IncotermsClassification'],
    'LFM1.INCO2_L'   : ['purchasing', 'IncotermsLocation1']
};

// More API properties, with the usual SAP field name as the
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
    ['company', 'AccountingClerk', 'KNB1.BUSAB'],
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
    ['sales', 'AccountByCustomer', 'KNVV.EIKTO'],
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
const builtIn = () => Object.keys(SUGGESTED_FIELDS).map((sName) => {
    const a = SUGGESTED_FIELDS[sName];
    return { field_name: sName, segment: a[0], api_property: a[1] === undefined ? '' : String(a[1]),
             value_type: a[2] || '' };
});

const targetKey = (m) => `${m.segment}|${m.api_property || ''}`;

// Value type of a mapping (how the value is converted for S/4: null = text, date,
// flag). Not maintained by the user: known API properties have their type in the
// lists above, for any other the data type of the mapped field decides.
const TYPE_OF_PROPERTY = new Map(MORE_API_FIELDS.map((a) => [targetKey({ segment: a[0], api_property: a[1] }), a[3] || null])
    .concat(builtIn().map((m) => [targetKey(m), m.value_type || null])));
const TYPE_OF_DATA = { DATE: 'date', BOOLEAN: 'flag' };
const valueTypeOf = (m, oName) => {
    const sKey = targetKey(m);
    return TYPE_OF_PROPERTY.has(sKey) ? TYPE_OF_PROPERTY.get(sKey) : (oName && TYPE_OF_DATA[oName.data_type]) || null;
};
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
    'Technical Field Name': m.field_name || '', 'API Entity': m.api_entity || entityOf(m.segment), 'Segment': m.segment,
    'API Property': m.api_property || ''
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
// in front (integration-service resolveTarget). The upload accepts every such
// name of every screen field and grid column; name → { refs, description, data_type }.
const NAME_RE = /^([A-Z0-9_\/]+\.)?[A-Z0-9_\/-]+$/;
async function screenFieldNames() {
    const aF = await SELECT.from('mdm.portal.FieldMaster')
        .columns('field_id', 'technical_name', 'description', 'data_type', 'source_table', 'source_field');
    const aG = await SELECT.from('mdm.portal.GridColumn')
        .columns('field_field_id', 'column_name', 'description', 'data_type', 'source_table', 'source_field');
    const mNames = new Map();
    const add = (sName, sRef, oSrc) => {
        const s = text(sName).toUpperCase();
        // placeholders such as "?" in Maintain Fields are no names a mapping can use
        if (!s || !NAME_RE.test(s)) { return; }
        let o = mNames.get(s);
        if (!o) {
            o = { field_name: s, refs: [], description: text(oSrc.description), data_type: oSrc.data_type };
            mNames.set(s, o);
        }
        if (!o.refs.includes(sRef)) { o.refs.push(sRef); }
    };
    const addAll = (sTech, sRef, oSrc) => {
        const sTable = text(oSrc.source_table).toUpperCase();
        const sField = text(oSrc.source_field).toUpperCase();
        [text(sTech).toUpperCase(), sField].filter(Boolean).forEach((sName) => {
            add(sName, sRef, oSrc);
            if (sTable) { add(`${sTable}.${sName}`, sRef, oSrc); }
        });
    };
    aF.forEach((f) => addAll(f.technical_name, f.field_id, f));
    aG.forEach((g) => addAll(g.column_name, `${g.field_field_id} / ${g.column_name}`, g));
    return mNames;
}

// For the detail page: every name a mapping may have, with the field(s) behind it.
// Only the portal's own field names (technical name of an active field in Maintain
// Fields) are selectable = offered in the picker, one per field. The other names
// (source field, with table, grid column) come from the Excel upload; the page needs
// them to show the field of such a mapping.
async function apiMappingFieldNames() {
    const mNames = await screenFieldNames();
    const aF = await SELECT.from('mdm.portal.FieldMaster')
        .columns('field_id', 'technical_name', 'description', 'active');
    const mOwn = new Map(aF.filter((f) => f.active !== false).map((f) => [text(f.technical_name).toUpperCase(), f]));
    return Array.from(mNames.values())
        .sort((a, b) => a.field_name.localeCompare(b.field_name))
        .map((o) => {
            const f = mOwn.get(o.field_name);
            return { field_name: o.field_name, field_ids: f ? f.field_id : o.refs.join(', '),
                description: f ? text(f.description) : o.description, selectable: !!f };
        });
}

// The built-in suggestions, one per API property. Where several field names are
// known for a property (CITY, CITY1), the one that exists in Maintain Fields is used.
async function suggestions() {
    const mFieldNames = await screenFieldNames();
    const mBest = new Map();
    builtIn().forEach((m) => {
        const o = mBest.get(targetKey(m));
        if (!o || (!mFieldNames.has(o.field_name) && mFieldNames.has(m.field_name))) { mBest.set(targetKey(m), m); }
    });
    return Array.from(mBest.values());
}

async function apiFieldList() {
    const aSaved = await SELECT.from(T);
    const bSaved = aSaved.length > 0;
    const aRows = (bSaved ? aSaved : await suggestions()).map((m) => ({
        field_name: m.field_name || '', segment: m.segment, api_property: m.api_property || '',
        suggested_name: ''
    }));
    const oTaken = new Set(aRows.map(targetKey));
    const oNames = new Set(aRows.map((r) => r.field_name).filter(Boolean));
    // the API catalogue: built-in targets the saved list dropped, then more API properties
    const aMore = (bSaved ? builtIn() : []).concat(MORE_API_FIELDS.map((a) => (
        { field_name: a[2], segment: a[0], api_property: a[1] })));
    // saved rows without a field name get the usual name as suggestion too
    aRows.filter((r) => !r.field_name).forEach((r) => {
        const o = aMore.find((m) => targetKey(m) === targetKey(r) && !oNames.has(m.field_name));
        if (o) { r.suggested_name = o.field_name; }
    });
    aMore.forEach((m) => {
        if (oTaken.has(targetKey(m))) { return; }
        oTaken.add(targetKey(m));
        // the suggestion goes in its own column: uploading the list unchanged
        // saves the property without a field name
        aRows.push({ field_name: '', segment: m.segment, api_property: m.api_property,
            suggested_name: oNames.has(m.field_name) ? '' : m.field_name });
    });
    return sortRows(aRows).map((r) => Object.assign(r, { api_entity: entityOf(r.segment) }));
}

const notAField = (sName) => `Technical Field Name "${sName}" is not a field in Maintain Fields. ` +
    'Use the technical name (or source field) of a screen field or grid column, optionally with its source table in front (KNVV.WAERS).';

// Rows with an error are left out and reported, the others are saved. Saved mappings
// that are not in the file are only removed when the whole file is free of errors (a
// row with a typo must not delete the mapping it was meant for).
async function uploadAPIMappings(req) {
    const rows = req.data.rows || [];
    if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }

    const aOld = await SELECT.from(T);
    const mOldById = new Map(aOld.map((m) => [m.mapping_id, m]));
    const mFieldNames = await screenFieldNames();

    // ── 1. check every row ──────────────────────────────────────────────
    const errors = [];
    let aPlan = [];                // { row, id, mapping }
    const mNameRow = new Map();    // field_name → row
    const oKeys = new Set();       // segment|api_property of the rows so far
    let skipped = 0;
    rows.forEach((r, i) => {
        const iRow = i + 1;
        const err = (m) => errors.push({ row: iRow, message: m });
        const sName = text(r.field_name).toUpperCase();
        // nothing in the row at all
        if (!sName && !text(r.api_entity) && !text(r.segment) && !text(r.api_property)) { skipped++; return; }
        const iBefore = errors.length;

        // an empty field name is allowed: the API property is not mapped yet
        if (!sName) { /* picked later on the detail page */ }
        else if (sName.length > 80) { err(`Technical Field Name "${sName}" is longer than 80 characters.`); }
        else if (!NAME_RE.test(sName)) {
            err(`Technical Field Name "${sName}": use letters, digits and _ only, optionally with a table in front (KNVV.WAERS).`);
        } else if (!mFieldNames.has(sName)) { err(notAField(sName)); }
        const sSegIn = text(r.segment);
        const sSeg = SEGMENT_BY_NORM[sSegIn.toUpperCase().replace(/\s/g, '')];
        if (!sSegIn) { err('Segment is required.'); }
        else if (!sSeg) { err(`Unknown Segment "${sSegIn}". Allowed: ${SEGMENT_ORDER.join(', ')}.`); }
        // API Entity may be left empty; a filled one must be the entity of the segment
        const sEntity = text(r.api_entity);
        if (sSeg && sEntity && sEntity.toUpperCase() !== entityOf(sSeg).toUpperCase()) {
            err(`API Entity "${sEntity}" does not belong to Segment ${sSeg}. Use "${entityOf(sSeg)}" or leave it empty.`);
        }

        const sProp = text(r.api_property);
        if (sSeg === 'partnerLink') {
            if (sProp) { err('Segment partnerLink takes no API Property (leave it empty).'); }
        } else if (sSeg === 'name') {
            if (!/^[1-4]$/.test(sProp)) { err('Segment name: API Property must be the name number 1-4.'); }
        } else if (sSeg === 'kna1Tax') {
            if (!/^[0-5]$/.test(sProp)) { err('Segment kna1Tax: API Property must be the tax number digit 0-5.'); }
        } else if (sSeg && !sProp) { err('API Property is required.'); }
        else if (sProp && !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(sProp)) { err(`API Property "${sProp}" is not a valid property name.`); }

        if (sName && mNameRow.has(sName)) { err(`Technical Field Name "${sName}" is already in row ${mNameRow.get(sName)} — a field maps to one API property only.`); }
        const sKey = targetKey({ segment: sSeg, api_property: sProp });
        if (sSeg && oKeys.has(sKey)) {
            err(`${[sSeg, sProp].filter(Boolean).join(' / ')} is in the file more than once. API Entity, Segment and API Property are the key: keep one row per API property.`);
        }
        if (errors.length > iBefore) { return; }
        oKeys.add(sKey);
        if (sName) { mNameRow.set(sName, iRow); }
        const oMapping = { field_name: sName || null, api_entity: entityOf(sSeg), segment: sSeg,
            api_property: sProp || null, active: true };
        oMapping.value_type = valueTypeOf(oMapping, mFieldNames.get(sName));
        aPlan.push({ row: iRow, id: '', mapping: oMapping });
    });
    if (!aPlan.length && !errors.length) { return req.reject(400, 'The file contains no API mappings. Nothing was saved.'); }

    // ── 2. which saved mapping each row updates ─────────────────────────
    // The saved mapping of the same API property (segment + property). Should
    // older data have several for one property: the one with the same field
    // name, else the first; the others are removed. No saved one: new mapping.
    aPlan.forEach((p) => {
        const aSame = aOld.filter((m) => targetKey(m) === targetKey(p.mapping));
        const o = aSame.find((m) => (m.field_name || null) === p.mapping.field_name) || aSame[0];
        if (o) { p.id = o.mapping_id; }
    });
    // Mappings that go: replaced by a row of the file for the same API property; and,
    // without errors, everything that is not in the file.
    const goneOf = () => {
        const oClaimed = new Set(aPlan.map((p) => p.id).filter(Boolean));
        const oInFile = new Set(aPlan.map((p) => targetKey(p.mapping)));
        return aOld.filter((m) => !oClaimed.has(m.mapping_id) && (!errors.length || oInFile.has(targetKey(m))));
    };
    // With errors some saved mappings stay as they are: a row cannot take a field name
    // one of them still has. Leaving such a row out keeps its own saved mapping too,
    // so this is repeated until nothing clashes.
    for (let bAgain = errors.length > 0; bAgain;) {
        bAgain = false;
        const oGone = new Set(goneOf().map((m) => m.mapping_id));
        const oClaimed = new Set(aPlan.map((p) => p.id).filter(Boolean));
        const mKept = new Map(aOld.filter((m) => m.field_name && !oGone.has(m.mapping_id) && !oClaimed.has(m.mapping_id))
            .map((m) => [m.field_name.toUpperCase(), m]));
        const aClash = aPlan.filter((p) => p.mapping.field_name && mKept.has(p.mapping.field_name));
        if (aClash.length) {
            aClash.forEach((p) => {
                const m = mKept.get(p.mapping.field_name);
                errors.push({ row: p.row, message: `Technical Field Name "${p.mapping.field_name}" is still used by the saved mapping of ` +
                    `${[m.segment, m.api_property].filter(Boolean).join(' / ')}, which this upload did not change. Correct the other errors and upload again.` });
            });
            aPlan = aPlan.filter((p) => !aClash.includes(p));
            bAgain = true;
        }
    }
    errors.sort((a, b) => a.row - b.row);
    const iBad = new Set(errors.map((e) => e.row)).size;
    if (!aPlan.length) {
        return { success: false, errors, created: 0, updated: 0, unchanged: 0, removed: 0, skipped,
            message: `Nothing was saved: all ${iBad} row(s) of the file have errors.` };
    }

    // ── 3. save (one transaction) ───────────────────────────────────────
    const aGone = goneOf();
    if (aGone.length) {
        await DELETE.from(T).where({ mapping_id: { in: aGone.map((m) => m.mapping_id) } });
        for (const m of aGone) { await audit(req, m.mapping_id, 'DELETE', snapshot(m), null); }
    }
    // field names that move between mappings: park them first, so the
    // one-mapping-per-field-name rule holds after every single update
    const aRenamed = aPlan.filter((p) => p.id && (mOldById.get(p.id).field_name || null) !== p.mapping.field_name);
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
        if ((o.field_name || null) === m.field_name && (o.segment || null) === m.segment && (o.api_property || null) === m.api_property &&
            (o.value_type || null) === m.value_type && (o.active !== false) === m.active &&
            (o.api_entity || '') === m.api_entity) { unchanged++; continue; }
        await UPDATE(T).set(m).where({ mapping_id: p.id });
        // nothing to show when only the value type was corrected by the server
        if (JSON.stringify(snapshot(o)) !== JSON.stringify(snapshot(m))) { await audit(req, p.id, 'UPDATE', snapshot(o), snapshot(m)); }
        updated++;
    }

    const iEmpty = aPlan.filter((p) => !p.mapping.field_name).length;
    const sMsg = `API mappings saved: ${created} new, ${updated} changed, ${unchanged} unchanged` +
        (aGone.length ? `, ${aGone.length} removed (${errors.length ? 'second mapping of the same API property' : 'not in the file'})` : '') +
        (iEmpty ? `; ${iEmpty} without a Technical Field Name` : '') + '.' +
        (iBad ? ` ${iBad} row(s) with errors were not saved; saved mappings that are not in the file were kept.` : '');
    console.log(`[UploadAPIMappings] ${sMsg}`);
    return { success: !errors.length, message: sMsg, created, updated, unchanged, removed: aGone.length, skipped, errors };
}

// Detail page: the field name (from Maintain Fields, not used by another mapping;
// empty = not mapped yet).
async function saveAPIMapping(req) {
    const sId = text(req.data.mapping_id).toUpperCase();
    const o = sId ? await SELECT.one.from(T).where({ mapping_id: sId }) : null;
    if (!o) { return req.reject(404, `API mapping ${sId} does not exist.`); }
    const sName = text(req.data.field_name).toUpperCase();
    const mFieldNames = await screenFieldNames();
    if (sName) {
        if (!mFieldNames.has(sName)) { return req.reject(400, notAField(sName)); }
        const oOther = await SELECT.one.from(T).columns('mapping_id', 'segment', 'api_property')
            .where({ field_name: sName, mapping_id: { '!=': sId } });
        if (oOther) {
            return req.reject(400, `Technical Field Name "${sName}" is already used for ` +
                `${[oOther.segment, oOther.api_property].filter(Boolean).join(' / ')} (${oOther.mapping_id}).`);
        }
    }

    if ((o.field_name || '') === sName) { return { mapping_id: sId }; }
    await UPDATE(T).set({ field_name: sName || null, value_type: valueTypeOf(o, mFieldNames.get(sName)), active: true }).where({ mapping_id: sId });
    await audit(req, sId, 'UPDATE', snapshot(o), snapshot(Object.assign({}, o, { field_name: sName })));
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
