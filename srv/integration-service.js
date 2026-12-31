// =============================================================================
//  SAP MDM Portal — S/4HANA Integration Service
//
//  Everything that talks to S/4HANA lives in this one file, so
//  mdm-service.js only decides WHEN to integrate (e.g. on final approval)
//  and what to do with the result — never how the call itself is made.
//
//  Business Partner maintenance through S/4's standard
//  API_BUSINESS_PARTNER OData V2 service (SAP Business Accelerator Hub):
//
//    createBusinessPartner(cr)           CREATE request → new BP, returns its number
//    updateBusinessPartner(cr)           CHANGE / EXTEND request → updates the
//                                        existing BP, adds roles, company codes,
//                                        sales areas, purchasing orgs …
//    markBusinessPartnerForDeletion(cr)  DELETE request → sets the BP's
//                                        archiving flag + customer/supplier
//                                        deletion indicators
//    readBusinessPartner(bp, expand)     reads one BP with its child data
//    searchBusinessPartners(criteria)    BP search for the Create BP screen
//    readBusinessPartnerSummary(bp)      general data of one BP, incl. every
//                                        mapped field value (change/extend pre-fill)
//    readBPRoleInstances(bp, role)       company codes / sales areas /
//                                        purchasing orgs a BP already has
//                                        for one role (extend mode)
//    buildBusinessPartnerPayload()       CR data → A_BusinessPartner payload
//                                        (pure — no DB or HTTP access)
//    extractS4Error(err)                 readable message from a failed S/4 call
//
//  All of them throw on failure — the caller (_postApprovedCr in
//  mdm-service.js) records the outcome on the change request.
//
//  The S/4 connection itself is configured in package.json under
//  cds.requires.API_BUSINESS_PARTNER (destination DOX_SBX + service path).
// =============================================================================

const cds = require('@sap/cds');
const { SELECT } = cds.ql;
const { SEGMENTS, findSegment, propertyType } = require('./bp-api-segments');

// Name of the cds.requires entry in package.json that points at S/4HANA.
const S4_BP_SERVICE = 'API_BUSINESS_PARTNER';

// Debug log of every S/4 request and failed response. Silent by default;
// switch on with the environment variable DEBUG=s4 (or DEBUG=s4,remote to
// also see CAP's own HTTP-level log incl. the resolved destination URL).
const LOG = cds.log('s4');

// BPCategory.category_id (upper-cased) → BusinessPartnerCategory
const BP_CATEGORY = { PERSON: '1', ORGANIZATION: '2', GROUP: '3' };

// BusinessPartnerCategory → BPCategory.category_id (the reverse, for reads)
const BP_CATEGORY_ID = { 1: 'Person', 2: 'Organization', 3: 'Group' };

// Segments that only ever produce ONE row per Business Partner — every
// value mapped to one of these is merged into the same object regardless
// of which role/instance it was captured under.
const SINGLE_ROW_SEGMENTS = ['header', 'address', 'phone', 'mobile', 'fax', 'email',
    'customerGeneral', 'supplierGeneral'];

// Segments keyed by role + instance: one row per prerequisite-field
// combination (e.g. FLCU01 extended to company codes 1000 and 2000 → 2 rows).
const ROLE_INSTANCE_SEGMENTS = ['company', 'sales', 'purchasing'];

// Partner functions every new customer sales area gets with the new customer itself
// as partner, unless the request already has a row for them. SP (sold-to party) is
// mandatory in S/4HANA, BP (bill-to), PY (payer) and SH (ship-to) are sent with it.
const OWN_PARTNER_FUNCTIONS_ON_CREATE = ['SP', 'BP', 'PY', 'SH'];

// The partner of these customer partner functions is not a customer: an employee
// (personnel number, e.g. SE sales employee, which S/4HANA can make mandatory per
// sales area) or a contact person. The screen has one partner number column (KTONR),
// sent as BPCustomerNumber; for these functions it is sent in their own property.
// Add the system's own employee / contact person functions (Z…) here.
const PERSONNEL_PARTNER_FUNCTIONS = ['SE', 'VE', 'ZM', 'ER'];
// Partner-function fields that older S/4 releases do not have; their value then goes
// into BPCustomerNumber (see keepKnownProps).
const PARTNER_NUMBER_ALIASES = ['PersonnelNumber', 'ContactPerson'];
const CONTACT_PARTNER_FUNCTIONS   = ['CP', 'AP'];

// The personnel number field of a customer sales area (technical name or source field).
// When it has a value, the sales area gets partner function SE (sales employee) with
// that personnel number, unless the Partner Functions grid already has an SE row.
const PERSONNEL_NUMBER_FIELD = 'PERSON_NUM';
const SALES_EMPLOYEE_FUNCTION = 'SE';

// Moves the partner number of a customer partner function row to the property
// its partner type uses in S/4HANA (PersonnelNumber / ContactPerson).
function routePartnerNumber(oRow) {
    const sFn = String(oRow.PartnerFunction || '').trim().toUpperCase();
    const sProp = PERSONNEL_PARTNER_FUNCTIONS.includes(sFn) ? 'PersonnelNumber'
        : CONTACT_PARTNER_FUNCTIONS.includes(sFn) ? 'ContactPerson' : '';
    if (!sProp || !oRow.BPCustomerNumber || oRow[sProp]) { return; }
    oRow[sProp] = oRow.BPCustomerNumber;
    delete oRow.BPCustomerNumber;
}

// Segments whose rows belong to ONE company code / sales area / purchasing org
// row of the same role + instance, several rows each. Per side (customer /
// supplier): the parent segment, the navigation property on it, the entity set
// and the properties that make a row unique below its parent.
//   required : a row without one of these cannot be created in S/4
//   optional : key properties that may stay empty
//   notHere  : properties of the segment that only the other side has
// An S/4 entity of this kind is added by one more entry here, its name in
// SEGMENT_ORDER (api-mapping.js) and in the segment filter of the API Mappings screen.
const CHILD_SEGMENTS = {
    partnerFunction: {
        customer: { parent: 'sales', nav: 'to_PartnerFunction', set: 'A_CustSalesPartnerFunc',
            required: ['PartnerFunction'], optional: ['PartnerCounter'],
            // the partner is a customer, supplier, employee or contact person
            oneOf: ['BPCustomerNumber', 'Supplier', 'PersonnelNumber', 'ContactPerson'],
            notHere: ['ReferenceSupplier', 'SupplierSubrange', 'Plant'] },
        supplier: { parent: 'purchasing', nav: 'to_PartnerFunction', set: 'A_SupplierPartnerFunc',
            required: ['PartnerFunction', 'ReferenceSupplier'], optional: ['SupplierSubrange', 'Plant', 'PartnerCounter'],
            notHere: ['BPCustomerNumber', 'CustomerPartnerDescription'] },
        // numbers the rows of one partner function; given by us when it is not mapped
        counter: 'PartnerCounter',
        // the partner's number (customer: oneOf, supplier: ReferenceSupplier). On a create
        // it may be left out: the new BP does not have a number yet, S/4HANA then puts
        // the new customer / supplier itself in as the partner (e.g. SP, SH, BP, PY).
        numberOptionalOnCreate: ['BPCustomerNumber', 'Supplier', 'PersonnelNumber', 'ContactPerson', 'ReferenceSupplier']
    },
    salesTax: {
        customer: { parent: 'sales', nav: 'to_SalesAreaTax', set: 'A_CustomerSalesAreaTax',
            required: ['DepartureCountry', 'CustomerTaxCategory'], optional: [] }
    },
    dunning: {
        customer: { parent: 'company', nav: 'to_CustomerDunning', set: 'A_CustomerDunning', required: [], optional: ['DunningArea'] },
        supplier: { parent: 'company', nav: 'to_SupplierDunning', set: 'A_SupplierDunning', required: [], optional: ['DunningArea'] }
    },
    withholdingTax: {
        customer: { parent: 'company', nav: 'to_WithHoldingTax', set: 'A_CustomerWithHoldingTax', required: ['WithholdingTaxType'], optional: [],
            notHere: ['IsWithholdingTaxSubject', 'RecipientType'] },
        supplier: { parent: 'company', nav: 'to_SupplierWithHoldingTax', set: 'A_SupplierWithHoldingTax', required: ['WithholdingTaxType'], optional: [],
            notHere: ['WithholdingTaxAgent', 'ObligationDateBegin', 'ObligationDateEnd'] }
    }
};

// Entities whose rows are sent one by one when the Business Partner exists, by segment
// code: { name, code, side, given, parent, nav, need, match } — see bp-api-segments.js.
const AFTER_SEGMENTS = {};
SEGMENTS.filter((o) => o.after).forEach((o) => { AFTER_SEGMENTS[o.code] = Object.assign({}, o, o.after); });

// Field → [segment, API property, value type].
//
// The keys are S/4 names, never portal IDs (BPF001 …): a field is looked up by
// its technical_name, a grid column by its column_name. A field that has no
// Field Master record is stored under its S/4 name, so that is used as it is.
//
// Looked up in this order (first hit wins):
//   1. "<source_table>.<name>"  — needed where the same ABAP field name
//      means something different per table (ZTERM, COUNTRY, WAERS …)
//   2. "<name>"
//   3. "<source_table>.<source_field>", then "<source_field>" — fallback for
//      technical names that are not S/4 names themselves because they had to
//      be made unique (ZTERM_KNVV, TEL_NUMBER_SZA11_0100, BANK_KEY …)
//
// Anything not listed here is NOT sent to S/4 — it is reported back as a
// warning on the posting result instead of failing the whole request, so
// add a line here whenever a new field is introduced in Field Master.
// const FIELD_MAP = {
//     // ── General data (BUT000) ────────────────────────────────────────────
//     PARTNER          : ['header', 'BusinessPartner'],
//     BU_PARTNER       : ['header', 'BusinessPartner'],
//     NAME_ORG1        : ['header', 'OrganizationBPName1'],
//     NAME_ORG2        : ['header', 'OrganizationBPName2'],
//     NAME_ORG3        : ['header', 'OrganizationBPName3'],
//     NAME_ORG4        : ['header', 'OrganizationBPName4'],
//     NAME_GRP1        : ['header', 'GroupBusinessPartnerName1'],
//     NAME_GRP2        : ['header', 'GroupBusinessPartnerName2'],
//     NAME_FIRST       : ['header', 'FirstName'],
//     VORNA            : ['header', 'FirstName'],
//     NAME_LAST        : ['header', 'LastName'],
//     NACHN            : ['header', 'LastName'],
//     NAMEMIDDLE       : ['header', 'MiddleName'],
//     MIDNM            : ['header', 'MiddleName'],
//     BIRTHDT          : ['header', 'BirthDate', 'date'],
//     GBDAT            : ['header', 'BirthDate', 'date'],
//     // NAME1..NAME4 depend on the BP category — resolved in resolveTarget
//     NAME1            : ['name', 1],
//     NAME2            : ['name', 2],
//     NAME3            : ['name', 3],
//     NAME4            : ['name', 4],
//     TITLE            : ['header', 'FormOfAddress'],
//     TITLE_MEDI       : ['header', 'FormOfAddress'],
//     BU_SORT1         : ['header', 'SearchTerm1'],
//     BU_SORT1_TXT     : ['header', 'SearchTerm1'],
//     BU_SORT2         : ['header', 'SearchTerm2'],
//     BU_SORT2_TXT     : ['header', 'SearchTerm2'],
//     LEGAL_ENTY       : ['header', 'LegalForm'],
//     LEGAL_FORM       : ['header', 'LegalForm'],
//     FOUND_DAT        : ['header', 'OrganizationFoundationDate', 'date'],
//     LIQUID_DAT       : ['header', 'OrganizationLiquidationDate', 'date'],
//     LOCATION_1       : ['header', 'InternationalLocationNumber1'],
//     LOCATION_2       : ['header', 'InternationalLocationNumber2'],
//     LOCATION_3       : ['header', 'InternationalLocationNumber3'],
//     BPKIND           : ['header', 'BusinessPartnerType'],
//     AUGRP            : ['header', 'AuthorizationGroup'],
//     NATPERS          : ['header', 'IsNaturalPerson', 'flag'],
//     BU_LANGU         : ['header', 'CorrespondenceLanguage'],

//     // ── Standard address (ADDR1_DATA) ────────────────────────────────────
//     STREET           : ['address', 'StreetName'],
//     HOUSE_NUM1       : ['address', 'HouseNumber'],
//     HOUSE_NUM2       : ['address', 'HouseNumberSupplementText'],
//     STR_SUPPL1       : ['address', 'StreetPrefixName'],
//     STR_SUPPL2       : ['address', 'AdditionalStreetPrefixName'],
//     STR_SUPPL3       : ['address', 'StreetSuffixName'],
//     LOCATION         : ['address', 'AdditionalStreetSuffixName'],
//     CITY1            : ['address', 'CityName'],
//     CITY             : ['address', 'CityName'],
//     CITY2            : ['address', 'District'],
//     HOME_CITY        : ['address', 'HomeCityName'],
//     POST_CODE1       : ['address', 'PostalCode'],
//     POST_CODE2       : ['address', 'POBoxPostalCode'],
//     POST_CODE3       : ['address', 'CompanyPostalCode'],
//     COUNTRY          : ['address', 'Country'],
//     REGION           : ['address', 'Region'],
//     LANGU            : ['address', 'Language'],
//     NAME_CO          : ['address', 'CareOfName'],
//     PO_BOX           : ['address', 'POBox'],
//     PO_BOX_LOC       : ['address', 'POBoxDeviatingCityName'],
//     PO_BOX_REG       : ['address', 'POBoxDeviatingRegion'],
//     PO_BOX_CTY       : ['address', 'POBoxDeviatingCountry'],
//     PO_BOX_LOBBY     : ['address', 'POBoxLobbyName'],
//     PO_BOX_NUM       : ['address', 'POBoxIsWithoutNumber', 'flag'],
//     DELI_SERV_TYPE   : ['address', 'DeliveryServiceTypeCode'],
//     DELI_SERV_NUMBER : ['address', 'DeliveryServiceNumber'],
//     TIME_ZONE        : ['address', 'AddressTimeZone'],
//     TRANSPZONE       : ['address', 'TransportZone'],
//     TAXJURCODE       : ['address', 'TaxJurisdiction'],

//     // ── Communication (children of the address) ──────────────────────────
//     TEL_NUMBER       : ['phone', 'PhoneNumber'],
//     TELEPHONE        : ['phone', 'PhoneNumber'],
//     TEL_EXTENS       : ['phone', 'PhoneNumberExtension'],
//     TEL_COUNTR       : ['phone', 'DestinationLocationCountry'],
//     MOB_NUMBER       : ['mobile', 'PhoneNumber'],
//     MOB_COUNTR       : ['mobile', 'DestinationLocationCountry'],
//     FAX_NUMBER       : ['fax', 'FaxNumber'],
//     FAX_EXTENS       : ['fax', 'FaxNumberExtension'],
//     FAX_COUNTR       : ['fax', 'FaxCountry'],
//     SMTP_ADDR        : ['email', 'EmailAddress'],
//     EMAIL            : ['email', 'EmailAddress'],

//     // ── Tax numbers ──────────────────────────────────────────────────────
//     TAXTYPE          : ['tax', 'BPTaxType'],
//     TAXNUM           : ['tax', 'BPTaxNumber'],
//     TAXNUMXL         : ['tax', 'BPTaxNumber'],
//     // KNA1/LFA1-style tax fields carry no tax category of their own — the
//     // category is derived from the address country (see kna1Tax below).
//     STCEG            : ['kna1Tax', '0'],
//     STCD1            : ['kna1Tax', '1'],
//     STCD2            : ['kna1Tax', '2'],
//     STCD3            : ['kna1Tax', '3'],
//     STCD4            : ['kna1Tax', '4'],
//     STCD5            : ['kna1Tax', '5'],

//     // ── Identification numbers (BUT0ID) ──────────────────────────────────
//     'VBUT0ID.TYPE'      : ['ident', 'BPIdentificationType'],
//     'VBUT0ID.COUNTRY'   : ['ident', 'Country'],
//     'VBUT0ID.REGION'    : ['ident', 'Region'],
//     IDNUMBER            : ['ident', 'BPIdentificationNumber'],
//     INSTITUTE           : ['ident', 'BPIdnNmbrIssuingInstitute'],
//     BU_ENTRYDATESTR     : ['ident', 'BPIdentificationEntryDate', 'date'],
//     BU_DATEFROMSTR_ID   : ['ident', 'ValidityStartDate', 'date'],
//     BU_DATETOSTR_ID     : ['ident', 'ValidityEndDate', 'date'],

//     // ── Industries (BUT0IS) ──────────────────────────────────────────────
//     ISTYPE           : ['industry', 'IndustrySystemType'],
//     ISEC             : ['industry', 'IndustrySector'],
//     ISDEF            : ['industry', 'IsStandardIndustry', 'flag'],

//     // ── Bank details (BUT0BK / KNBK / LFBK) ──────────────────────────────
//     BANKS            : ['bank', 'BankCountryKey'],
//     BANKL            : ['bank', 'BankNumber'],
//     BANKN            : ['bank', 'BankAccount'],
//     BKONT            : ['bank', 'BankControlKey'],
//     KOINH            : ['bank', 'BankAccountHolderName'],
//     IBAN             : ['bank', 'IBAN'],

//     // ── Company code data (KNB1 / LFB1) — customer vs. supplier is decided
//     //    by the role the value was captured under ─────────────────────────
//     BUKRS            : ['company', 'CompanyCode'],
//     AKONT            : ['company', 'ReconciliationAccount'],
//     ZTERM            : ['company', 'PaymentTerms'],
//     ZWELS            : ['company', 'PaymentMethodsList'],

//     // ── Sales area data (KNVV) ───────────────────────────────────────────
//     VKORG            : ['sales', 'SalesOrganization'],
//     VTWEG            : ['sales', 'DistributionChannel'],
//     SPART            : ['sales', 'Division'],
//     'KNVV.WAERS'     : ['sales', 'Currency'],
//     'KNVV.ZTERM'     : ['sales', 'CustomerPaymentTerms'],
//     'KNVV.INCO1'     : ['sales', 'IncotermsClassification'],
//     'KNVV.INCO2_L'   : ['sales', 'IncotermsLocation1'],
//     BZIRK            : ['sales', 'SalesDistrict'],
//     KONDA            : ['sales', 'CustomerPriceGroup'],
//     KALKS            : ['sales', 'CustomerPricingProcedure'],
//     VWERK            : ['sales', 'SupplyingPlant'],
//     KTGRD            : ['sales', 'CustomerAccountAssignmentGroup'],
//     KDGRP            : ['sales', 'CustomerGroup'],
//     VSBED            : ['sales', 'ShippingCondition'],

//     // ── Customer / supplier general data (KNA1 / LFA1) ────────────────────
//     // The vendor a customer is linked to (KNA1-LIFNR) and the customer a
//     // supplier is linked to (LFA1-KUNNR) — e.g. for clearing between the two.
//     'KNA1.LIFNR'     : ['customerGeneral', 'Supplier'],
//     'LFA1.KUNNR'     : ['supplierGeneral', 'Customer'],
//     // KUNNR: the linked partner, whichever side the scenario is — on a
//     // customer it is the vendor, on a vendor the customer (see partnerLinkTarget)
//     KUNNR            : ['partnerLink'],

//     // ── Purchasing organization data (LFM1) ──────────────────────────────
//     EKORG            : ['purchasing', 'PurchasingOrganization'],
//     EKGRP            : ['purchasing', 'PurchasingGroup'],
//     'LFM1.WAERS'     : ['purchasing', 'PurchaseOrderCurrency'],
//     'LFM1.ZTERM'     : ['purchasing', 'PaymentTerms'],
//     'LFM1.INCO1'     : ['purchasing', 'IncotermsClassification'],
//     'LFM1.INCO2_L'   : ['purchasing', 'IncotermsLocation1']
// };

// NAME1..NAME4 → category-specific header property
const NAME_BY_CATEGORY = {
    1: ['LastName', 'FirstName'],
    2: ['OrganizationBPName1', 'OrganizationBPName2', 'OrganizationBPName3', 'OrganizationBPName4'],
    3: ['GroupBusinessPartnerName1', 'GroupBusinessPartnerName2']
};

// The field in each role-instance segment that identifies the row — a row
// without it cannot be created in S/4, so it is dropped with a warning.
const SEGMENT_KEY = {
    company   : 'CompanyCode',
    sales     : 'SalesOrganization',
    purchasing: 'PurchasingOrganization'
};

// S/4 name of a field; the ID itself when it has no Field Master record.
function s4FieldName(sFieldId, mFieldMeta) {
    return (mFieldMeta[sFieldId] && mFieldMeta[sFieldId].technical_name) || sFieldId;
}

// For a grid value: the technical name of its grid field (the first part of the
// "<grid>.<column>" mapping name); '' for an ordinary field.
function gridName(oFv, mFieldMeta) {
    return oFv.column_name ? s4FieldName(oFv.field_field_id, mFieldMeta) : '';
}

// The rows of APIFieldMapping, prepared for resolveTarget:
// field name → { target: [segment, property, value type, side], active }
// The segment is the short code of bp-api-segments.js, whichever name the mapping has;
// side is set when the mapping is for a customer or for a supplier only.
function indexApiMappings(aRows) {
    const mByName = new Map();
    (aRows || []).filter((m) => m.field_name).forEach((m) => {
        const oSegment = findSegment(m.segment);
        const aTarget = [oSegment ? oSegment.code : m.segment];
        if (m.api_property) { aTarget[1] = m.api_property; }
        const sKnown = propertyType(m.segment, m.api_property);
        const sType = sKnown === undefined ? m.value_type : sKnown;
        if (sType) { aTarget[2] = sType; }
        if (oSegment && oSegment.side) { aTarget[3] = oSegment.side; }
        // BP number, address ID, company code of the parent row …: set from the request
        if (oSegment && (oSegment.given || []).includes(m.api_property)) { aTarget.given = true; }
        mByName.set(m.field_name.toUpperCase(), { target: aTarget, active: m.active !== false });
    });
    return mByName;
}

async function loadApiMappings() {
    return indexApiMappings(await SELECT.from('mdm.portal.APIFieldMapping'));
}

// Tables whose fields belong to one role-instance segment or one of its child segments.
const TABLE_SEGMENT = {
    KNVV: 'sales', KNB1: 'company', LFB1: 'company', LFM1: 'purchasing',
    KNB5: 'dunning', LFB5: 'dunning', CVIS_KNB5: 'dunning', CVIS_LFB5: 'dunning',
    KNBW: 'withholdingTax', LFBW: 'withholdingTax', CVIS_KNBW: 'withholdingTax', CVIS_LFBW: 'withholdingTax',
    KNVI: 'salesTax', KNVP: 'partnerFunction', WYT3: 'partnerFunction', CVIS_CUST_FUNCTIONS_DYNPRO: 'partnerFunction'
};

// The [segment, property, type] a field is mapped to, or null. The names are tried
// in this order, the first one with a mapping counts (inactive = do not send):
//   1. "<source_table>.<name>"  — needed where the same ABAP field name means
//      something different per table (ZTERM, COUNTRY, WAERS …)
//   2. "<name>"
//   3. "<source_table>.<source_field>", then "<source_field>" — for technical names
//      that are not S/4 names themselves because they had to be made unique
//      (ZTERM_KNVV, TEL_NUMBER_SZA11_0100, BANK_KEY …)
function findTarget(sTable, sName, sField, mMappings) {
    const find = (s) => (s ? mMappings.get(s.toUpperCase()) : undefined);
    let oHit = find(sTable && `${sTable}.${sName}`) || find(sName) || find(sTable && sField && `${sTable}.${sField}`);
    if (!oHit) {
        oHit = find(sField);
        // The plain source field can be the field of another table: ZTERM_KNVV (sales)
        // must not go to the company code payment terms mapped to ZTERM.
        const sExpected = TABLE_SEGMENT[sTable.toUpperCase()];
        if (oHit && sExpected && (ROLE_INSTANCE_SEGMENTS.includes(oHit.target[0]) || CHILD_SEGMENTS[oHit.target[0]]) && oHit.target[0] !== sExpected) { return null; }
    }
    return oHit && oHit.active ? oHit.target : null;
}

// oMeta: the FieldMaster row, or the GridColumn row of a grid value; undefined
// for a field without one.
// oFieldValue: { field_field_id, column_name } of the value.
// mMappings: the saved API mappings (loadApiMappings).
// sGridName: for a grid value, the technical name of the grid field. A grid cell is
// mapped as "<grid technical name>.<column name>" (e.g. BANKD.BANKN for column BANKN
// of grid field BANKD); the older names (column name alone …) are tried after it.
function resolveTarget(oMeta, oFieldValue, sCategory, mMappings, sGridName) {
    const sTable = (oMeta && oMeta.source_table) || '';
    const sField = (oMeta && oMeta.source_field) || '';
    const sName = oFieldValue.column_name ||
        (oMeta && oMeta.technical_name) || oFieldValue.field_field_id;

    let aTarget = null;
    if (oFieldValue.column_name && sGridName) {
        const oHit = mMappings.get(`${sGridName}.${oFieldValue.column_name}`.toUpperCase());
        if (oHit) { aTarget = oHit.active ? oHit.target : null; }
        if (oHit && !aTarget) { return null; }      // mapped but inactive: not sent
    }
    if (!aTarget) { aTarget = findTarget(sTable, sName, sField, mMappings); }

    if (!aTarget) { return null; }

    if (aTarget[0] === 'name') {
        const sProp = (NAME_BY_CATEGORY[sCategory] || [])[aTarget[1] - 1];
        return sProp ? ['header', sProp] : null;
    }
    return aTarget;
}

// OData V2 expects Edm.DateTime as "/Date(<ms since epoch>)/". Accepts the
// YYYY-MM-DD the portal's date pickers produce, plus SAP-internal YYYYMMDD.
function toV2Date(sValue) {
    const aMatch = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(sValue);
    if (!aMatch) { return null; }
    const iMs = Date.UTC(Number(aMatch[1]), Number(aMatch[2]) - 1, Number(aMatch[3]));
    return Number.isNaN(iMs) ? null : `/Date(${iMs})/`;
}

// A captured value as the API expects it (value types: bp-api-catalog.js).
// undefined = not valid for this type, '' = nothing to send.
function toS4Value(sValue, sType) {
    switch (sType) {
        case 'date'  : return toV2Date(sValue) || undefined;
        case 'offset': {
            const sDate = toV2Date(sValue);
            return sDate ? sDate.replace(')/', '+0000)/') : undefined;
        }
        case 'flag'  : return toFlag(sValue);
        case 'xflag' : return toFlag(sValue) ? 'X' : '';
        case 'time'  : {
            const a = /^(\d{2}):?(\d{2}):?(\d{2})?$/.exec(sValue);
            return a && a[1] < 24 && a[2] < 60 && (a[3] || 0) < 60 ? `PT${a[1]}H${a[2]}M${a[3] || '00'}S` : undefined;
        }
        case 'int'    : return /^-?\d+$/.test(sValue) ? Number(sValue) : undefined;
        case 'decimal': return /^-?\d+(\.\d+)?$/.test(sValue) ? sValue : undefined;
        default       : return sValue;
    }
}

function toFlag(sValue) {
    return ['X', 'TRUE', '1', 'YES', 'Y'].includes(String(sValue).toUpperCase());
}

// S/4 knows a role by its technical name (FLCU01), not the portal ID (BPR002).
// A role that has no BPRole record is used as it is.
// S/4 base BP role (Business Partner General) — created automatically by S/4.
const BASE_BP_ROLE = '000000';

function s4RoleName(sRoleId, mRoleMeta) {
    return (mRoleMeta[sRoleId] && mRoleMeta[sRoleId].technical_name) || sRoleId || '';
}

// Customer or supplier side for one BP role. Standard FLCU*/FLVN* roles are
// recognised by their technical name; anything else uses BPRole.account_scope, falling back
// to the CR's own account group type when the role is scoped BOTH.
function sideOfRole(sRoleId, mRoleMeta, oAccountGroup) {
    const sName = s4RoleName(sRoleId, mRoleMeta).toUpperCase();
    if (sName.startsWith('FLCU')) { return 'customer'; }
    if (sName.startsWith('FLVN')) { return 'supplier'; }

    const sScope = mRoleMeta[sRoleId] && mRoleMeta[sRoleId].account_scope;
    if (sScope === 'VENDOR')   { return 'supplier'; }
    if (sScope === 'CUSTOMER') { return 'customer'; }
    return (oAccountGroup && oAccountGroup.type === 'VENDOR') ? 'supplier' : 'customer';
}

// Where the partner-link field (KUNNR) goes for one side of the scenario:
// on a customer it names the linked vendor (A_Customer.Supplier), on a
// supplier the linked customer (A_Supplier.Customer).
function partnerLinkTarget(sSide) {
    return sSide === 'supplier' ? ['supplierGeneral', 'Customer'] : ['customerGeneral', 'Supplier'];
}

// Several partners with the same function in one sales area / purchasing org that is
// created together with them: number the second, third … one (PartnerCounter).
function numberPartners(oParentRow) {
    const mCount = {};
    asArray(oParentRow.to_PartnerFunction).forEach((oRow) => {
        const i = mCount[oRow.PartnerFunction] = (mCount[oRow.PartnerFunction] === undefined ? 0 : mCount[oRow.PartnerFunction] + 1);
        if (i && !oRow.PartnerCounter) { oRow.PartnerCounter = String(i); }
    });
    return oParentRow;
}

// Drops rows that are exact duplicates of an earlier one — the same general
// field (e.g. a bank account) can legitimately be captured under more than
// one role of the same CR.
function uniqueRows(aRows) {
    const oSeen = new Set();
    return aRows.filter((oRow) => {
        const sKey = JSON.stringify(oRow);
        if (oSeen.has(sKey)) { return false; }
        oSeen.add(sKey);
        return true;
    });
}

/**
 * Builds the A_BusinessPartner deep-insert payload for one CREATE request.
 *
 * @param {object}   oInput
 * @param {object}   oInput.cr            CRHeader row
 * @param {object[]} oInput.roles         CRBPRole rows of the CR
 * @param {object[]} oInput.fieldValues   CRFieldValue rows of the CR
 * @param {object}   oInput.fieldMeta     FieldMaster rows keyed by field_id
 * @param {Map}      oInput.apiMappings   saved API mappings (loadApiMappings)
 * @param {object}   oInput.gridMeta      GridColumn rows keyed by "<field_id>::<column_name>"
 * @param {object}   oInput.roleMeta      BPRole rows keyed by role_id
 * @param {object}   [oInput.accountGroup] AccountGroup row of the CR
 * @param {string}   [oInput.mode]        'create' (default) or 'update' — in
 *                   update mode the result describes the desired state of
 *                   an EXISTING BP: no category/grouping/BP number in the
 *                   header and no generated bank IDs (updateBusinessPartner
 *                   compares it with what S/4 already has)
 * @param {string}   [oInput.categoryCode] S/4 BusinessPartnerCategory to use
 *                   instead of deriving it from the CR (update mode passes
 *                   the existing BP's own category)
 * @returns {{payload: object, warnings: string[], after: object[]}} after: the rows
 *          of entities that are sent when the BP exists (see postRowsAfter)
 */
function buildBusinessPartnerPayload(oInput) {
    const cr            = oInput.cr;
    const aRoles        = oInput.roles || [];
    const aFieldValues  = oInput.fieldValues || [];
    const mFieldMeta    = oInput.fieldMeta || {};
    const mGridMeta     = oInput.gridMeta || {};
    const mRoleMeta     = oInput.roleMeta || {};
    const oAccountGroup = oInput.accountGroup || null;
    const bUpdate       = oInput.mode === 'update';

    const aWarnings = [];

    if (!oInput.apiMappings || !oInput.apiMappings.size) {
        throw new Error('No API mappings are maintained, so no field can be sent to S/4HANA. ' +
            'Upload them in Screen Setup > API Mappings and post the request again.');
    }

    const sCategory = oInput.categoryCode || BP_CATEGORY[String(cr.bp_category_category_id || '').toUpperCase()];
    if (!sCategory) {
        throw new Error(
            `BP category "${cr.bp_category_category_id || ''}" cannot be mapped to an S/4HANA ` +
            'Business Partner category (expected Person, Organization or Group).'
        );
    }
    if (!bUpdate && !cr.account_group_account_group_id) {
        throw new Error('The change request has no BP Account Group — it is needed as the Business Partner grouping.');
    }
    // S/4 knows the grouping by its technical name (0001), not the portal ID (ACG001).
    const sGrouping = oAccountGroup && oAccountGroup.technical_name;
    if (!bUpdate && !sGrouping) {
        throw new Error(
            `BP Account Group "${cr.account_group_account_group_id}" does not exist or has no Technical Name — ` +
            'it is needed as the Business Partner grouping.'
        );
    }

    // ── 1. Sort every captured value into its target segment row ─────────
    const mBuckets  = {};
    const aKna1Tax  = [];
    const aUnmapped = [];
    const aPersonnelNumbers = [];   // PERSON_NUM values → partner function SE (step 10)

    aFieldValues.forEach((oFv) => {
        const sValue = oFv.new_value === null || oFv.new_value === undefined
            ? '' : String(oFv.new_value).trim();
        if (!sValue) { return; }

        const sFieldId = oFv.field_field_id;
        const oMeta = oFv.column_name
            ? mGridMeta[`${sFieldId}::${oFv.column_name}`]
            : mFieldMeta[sFieldId];
        let aTarget = resolveTarget(oMeta, oFv, sCategory, oInput.apiMappings, gridName(oFv, mFieldMeta));
        const sFieldName = s4FieldName(sFieldId, mFieldMeta);
        const sLabel = oFv.column_name ? `${sFieldName}/${oFv.column_name}` : sFieldName;

        if (!oFv.column_name && [sFieldName, oMeta && oMeta.source_field]
            .some((s) => String(s || '').toUpperCase() === PERSONNEL_NUMBER_FIELD)) {
            aPersonnelNumbers.push({ role_id: oFv.role_id || '', instance_no: oFv.instance_no || 1, value: sValue, label: sLabel });
            return;
        }

        if (!aTarget) {
            aUnmapped.push(sLabel);
            return;
        }

        if (aTarget[0] === 'partnerLink') {
            aTarget = partnerLinkTarget(sideOfRole(oFv.role_id || '', mRoleMeta, oAccountGroup));
        }

        const sSegment = aTarget[0];
        if (sSegment === 'kna1Tax') {
            aKna1Tax.push({ suffix: aTarget[1], value: sValue, label: sLabel });
            return;
        }

        if (aTarget.given) {
            aWarnings.push(`Field ${sLabel} is mapped to ${aTarget[1]}, which is set from the request itself — the field was not sent.`);
            return;
        }

        const vValue = toS4Value(sValue, aTarget[2]);
        if (vValue === undefined) {
            const sKind = { date: 'date', offset: 'date', time: 'time (HH:MM)' }[aTarget[2]] || 'number';
            aWarnings.push(`Field ${sLabel}: "${sValue}" is not a valid ${sKind} and was not sent.`);
            return;
        }
        if (vValue === '') { return; }

        const sRoleId = oFv.role_id || '';
        // mapped to the customer (supplier) entity of data that depends on the role
        const oAfter = AFTER_SEGMENTS[sSegment];
        if (aTarget[3] && aTarget[3] !== sideOfRole(sRoleId, mRoleMeta, oAccountGroup) &&
            (ROLE_INSTANCE_SEGMENTS.includes(sSegment) || CHILD_SEGMENTS[sSegment] || (oAfter && ROLE_INSTANCE_SEGMENTS.includes(oAfter.parent)))) {
            aWarnings.push(`Field ${sLabel} (role ${s4RoleName(sRoleId, mRoleMeta) || '(none)'}) not sent — it is mapped to ${aTarget[3]} data.`);
            return;
        }
        const iInstance = oFv.instance_no || 1;
        let sBucketKey;
        if (SINGLE_ROW_SEGMENTS.includes(sSegment)) {
            sBucketKey = sSegment;
        } else if (ROLE_INSTANCE_SEGMENTS.includes(sSegment)) {
            sBucketKey = `${sSegment}|${sRoleId}|${iInstance}`;
        } else {
            // Multi-row segments (tax, ident, industry, bank, CHILD_SEGMENTS): one
            // row per grid row, or one per role instance for plain fields.
            sBucketKey = `${sSegment}|${sRoleId}|${iInstance}|${oFv.column_name ? sFieldId : ''}|${oFv.counter || 0}`;
        }

        if (!mBuckets[sBucketKey]) {
            mBuckets[sBucketKey] = { key: sBucketKey, segment: sSegment, role_id: sRoleId, instance_no: iInstance, props: {}, labels: [], from: {} };
        }
        // two fields mapped to the same place (API Mappings that differ only in API Name)
        const oBucket = mBuckets[sBucketKey];
        const sOther = oBucket.from[aTarget[1]];
        if (sOther && sOther !== sLabel && oBucket.props[aTarget[1]] !== vValue) {
            aWarnings.push(`Fields ${sOther} and ${sLabel} are both mapped to ${sSegment} / ${aTarget[1]} — only the value of ${sLabel} was sent.`);
        }
        oBucket.from[aTarget[1]] = sLabel;
        mBuckets[sBucketKey].props[aTarget[1]] = vValue;
        mBuckets[sBucketKey].labels.push(sLabel);
    });

    const aBuckets = Object.keys(mBuckets).map((sKey) => mBuckets[sKey]);
    const propsOf = (sSegment) => (mBuckets[sSegment] ? mBuckets[sSegment].props : {});
    const rowsOf  = (sSegment) => aBuckets.filter((oBucket) => oBucket.segment === sSegment);

    // ── 2. Header ────────────────────────────────────────────────────────
    const oHeader = Object.assign({}, propsOf('header'));
    // Category and grouping always come from the request's BP category and account
    // group, never from a field mapped to them in API Mappings.
    ['BusinessPartnerCategory', 'BusinessPartnerGrouping'].forEach((sProp) => {
        if (!(sProp in oHeader)) { return; }
        delete oHeader[sProp];
        aWarnings.push(`A field is mapped to ${sProp}, which is set from the BP category / account group — the field was not sent.`);
    });
    // The BP number is only sent for externally numbered account groups;
    // for internal ones S/4 draws it from the number range and returns it.
    // (a BP grouping: numbering_mode, from the customer / vendor grouping that applies)
    if (bUpdate || (oAccountGroup && (oAccountGroup.numbering_mode || oAccountGroup.assignment_mode) === 'INTERNAL')) {
        delete oHeader.BusinessPartner;
    }

    // Category and grouping are fixed once a BP exists in S/4 — only sent
    // on create.
    const oPayload = bUpdate ? oHeader : Object.assign({
        BusinessPartnerCategory: sCategory,
        BusinessPartnerGrouping: sGrouping
    }, oHeader);

    // ── 3. Roles ─────────────────────────────────────────────────────────
    // The base role 000000 (Business Partner General) is assigned by S/4
    // itself on create; posting it explicitly is rejected (R11/555), so it
    // is never sent even when the user picks it in the app.
    const aRoleNames = Array.from(new Set(
        aRoles.map((oRole) => s4RoleName(oRole.role_role_id, mRoleMeta))
            .filter((sRole) => sRole && sRole !== BASE_BP_ROLE)
    ));
    if (aRoleNames.length) {
        // with the validity dates … captured for the role, if mapped
        const mRoleProps = {};
        rowsOf('role').forEach((oBucket) => {
            const sRole = s4RoleName(oBucket.role_id, mRoleMeta);
            mRoleProps[sRole] = Object.assign(mRoleProps[sRole] || {}, oBucket.props);
        });
        oPayload.to_BusinessPartnerRole = aRoleNames.map((sRole) => Object.assign({ BusinessPartnerRole: sRole }, mRoleProps[sRole]));
    }

    // ── 4. Address + communication ───────────────────────────────────────
    const oAddress = Object.assign({}, propsOf('address'));
    const mCommunication = {
        to_PhoneNumber      : propsOf('phone'),
        to_MobilePhoneNumber: propsOf('mobile'),
        to_FaxNumber        : propsOf('fax'),
        to_EmailAddress     : propsOf('email')
    };
    Object.keys(mCommunication).forEach((sNav) => {
        if (Object.keys(mCommunication[sNav]).length) {
            oAddress[sNav] = [mCommunication[sNav]];
        }
    });
    if (Object.keys(oAddress).length) {
        // S/4HANA needs the address language (LANGU): the BP language unless one is captured.
        if (!oAddress.Language && oPayload.Language) { oAddress.Language = oPayload.Language; }
        oPayload.to_BusinessPartnerAddress = [oAddress];
    }
    const sCountry = oAddress.Country || '';

    // ── 5. Tax numbers ───────────────────────────────────────────────────
    const aTax = [];
    rowsOf('tax').forEach((oBucket) => {
        const oRow = Object.assign({}, oBucket.props);
        if (!oRow.BPTaxType || !oRow.BPTaxNumber) {
            aWarnings.push(`Tax number (${oBucket.labels.join(', ')}) needs both a tax category and a number — not sent.`);
            return;
        }
        aTax.push(oRow);
    });
    aKna1Tax.forEach((oTax) => {
        if (!sCountry) {
            aWarnings.push(`Field ${oTax.label}: tax category cannot be derived without an address country — not sent.`);
            return;
        }
        // Standard S/4 tax categories: <country>0 = VAT registration no.,
        // <country>1..5 = tax number 1..5.
        aTax.push({ BPTaxType: `${sCountry}${oTax.suffix}`, BPTaxNumber: oTax.value });
    });
    aTax.forEach((oRow) => {
        // BPTaxNumber holds 20 characters; longer numbers go to the long field.
        if (oRow.BPTaxNumber.length > 20) {
            oRow.BPTaxLongNumber = oRow.BPTaxNumber;
            delete oRow.BPTaxNumber;
        }
    });
    if (aTax.length) { oPayload.to_BusinessPartnerTax = uniqueRows(aTax); }

    // ── 6. Identification numbers ────────────────────────────────────────
    const aIdent = [];
    rowsOf('ident').forEach((oBucket) => {
        if (!oBucket.props.BPIdentificationType || !oBucket.props.BPIdentificationNumber) {
            aWarnings.push(`Identification (${oBucket.labels.join(', ')}) needs both an ID type and a number — not sent.`);
            return;
        }
        aIdent.push(Object.assign({}, oBucket.props));
    });
    if (aIdent.length) { oPayload.to_BuPaIdentification = uniqueRows(aIdent); }

    // ── 7. Industries ────────────────────────────────────────────────────
    const aIndustry = [];
    rowsOf('industry').forEach((oBucket) => {
        if (!oBucket.props.IndustrySystemType || !oBucket.props.IndustrySector) {
            aWarnings.push(`Industry (${oBucket.labels.join(', ')}) needs both an industry system and a sector — not sent.`);
            return;
        }
        aIndustry.push(Object.assign({}, oBucket.props));
    });
    if (aIndustry.length) { oPayload.to_BuPaIndustry = uniqueRows(aIndustry); }

    // ── 8. Bank details ──────────────────────────────────────────────────
    const aBank = [];
    rowsOf('bank').forEach((oBucket) => {
        const oRow = Object.assign({}, oBucket.props);
        if (!oRow.BankCountryKey && sCountry) { oRow.BankCountryKey = sCountry; }
        if (!oRow.BankCountryKey || !(oRow.BankNumber || oRow.IBAN)) {
            aWarnings.push(`Bank details (${oBucket.labels.join(', ')}) need a bank country and a bank key or IBAN — not sent.`);
            return;
        }
        aBank.push(oRow);
    });
    if (aBank.length) {
        // On update the next free BankIdentification depends on the banks
        // the BP already has — assigned by updateBusinessPartner instead.
        oPayload.to_BusinessPartnerBank = bUpdate ? uniqueRows(aBank) : uniqueRows(aBank).map((oRow, iIndex) =>
            Object.assign({ BankIdentification: String(iIndex + 1).padStart(4, '0') }, oRow)
        );
    }

    // ── 9. Customer / supplier company, sales and purchasing data ────────
    const mSide = { customer: { company: [], sales: [] }, supplier: { company: [], purchasing: [] } };
    ROLE_INSTANCE_SEGMENTS.forEach((sSegment) => {
        rowsOf(sSegment).forEach((oBucket) => {
            const sWhere = `role ${s4RoleName(oBucket.role_id, mRoleMeta) || '(none)'} instance ${oBucket.instance_no}`;
            if (!oBucket.props[SEGMENT_KEY[sSegment]]) {
                aWarnings.push(
                    `${oBucket.labels.join(', ')} (${sWhere}) not sent — no ${SEGMENT_KEY[sSegment]} captured for this ${sSegment} data.`
                );
                return;
            }
            const sSide = sideOfRole(oBucket.role_id, mRoleMeta, oAccountGroup);
            if (!mSide[sSide][sSegment]) {
                aWarnings.push(`${oBucket.labels.join(', ')} (${sWhere}) not sent — ${sSegment} data does not apply to a ${sSide} role.`);
                return;
            }
            oBucket.row = Object.assign({}, oBucket.props);   // child segments are added to this row (step 10)
            mSide[sSide][sSegment].push(oBucket.row);
        });
    });

    // ── 10. Rows below a company code / sales area / purchasing org ──────
    Object.keys(CHILD_SEGMENTS).forEach((sSegment) => {
        const oSeen = new Set();
        rowsOf(sSegment).forEach((oBucket) => {
            const sSide = sideOfRole(oBucket.role_id, mRoleMeta, oAccountGroup);
            const sWhat = `${oBucket.labels.join(', ')} (role ${s4RoleName(oBucket.role_id, mRoleMeta) || '(none)'} instance ${oBucket.instance_no})`;
            const oDef = CHILD_SEGMENTS[sSegment][sSide];
            if (!oDef) {
                aWarnings.push(`${sWhat} not sent — ${sSegment} data does not apply to a ${sSide} role.`);
                return;
            }
            const oRow = Object.assign({}, oBucket.props);
            const aOther = (oDef.notHere || []).filter((sProp) => sProp in oRow);
            aOther.forEach((sProp) => { delete oRow[sProp]; });
            if (aOther.length) { aWarnings.push(`${sWhat}: ${aOther.join(', ')} not sent — S/4HANA does not have it for a ${sSide}.`); }
            if (sSegment === 'partnerFunction' && sSide === 'customer') { routePartnerNumber(oRow); }
            // on a create a partner function may come without the partner's number
            const aNoNumberOk = bUpdate ? [] : (CHILD_SEGMENTS[sSegment].numberOptionalOnCreate || []);
            const aMissing = oDef.required.filter((sProp) => !oRow[sProp] && !aNoNumberOk.includes(sProp));
            if (oDef.oneOf && !oDef.oneOf.some((sProp) => oRow[sProp]) && !oDef.oneOf.every((sProp) => aNoNumberOk.includes(sProp))) {
                aMissing.push(oDef.oneOf[0]);
            }
            if (aMissing.length) {
                aWarnings.push(`${sWhat} not sent — ${aMissing.join(' and ')} missing for this ${sSegment} row.`);
                return;
            }
            const oParentBucket = mBuckets[`${oDef.parent}|${oBucket.role_id}|${oBucket.instance_no}`];
            const oParent = oParentBucket && oParentBucket.row;
            if (!oParent) {
                aWarnings.push(`${sWhat} not sent — no ${SEGMENT_KEY[oDef.parent]} captured for this ${sSegment} data.`);
                return;
            }
            const aRows = oParent[oDef.nav] = oParent[oDef.nav] || [];
            const sRow = `${oBucket.role_id}|${oBucket.instance_no}|${JSON.stringify(oRow)}`;
            if (oSeen.has(sRow)) { return; }
            oSeen.add(sRow);
            aRows.push(oRow);
        });
    });
    // Personnel number of a sales area → its sales employee (SE) partner function.
    aPersonnelNumbers.forEach((oPn) => {
        const sWhere = `role ${s4RoleName(oPn.role_id, mRoleMeta) || '(none)'} instance ${oPn.instance_no}`;
        const oSalesBucket = mBuckets[`sales|${oPn.role_id}|${oPn.instance_no}`];
        if (!oSalesBucket || !oSalesBucket.row || sideOfRole(oPn.role_id, mRoleMeta, oAccountGroup) !== 'customer') {
            aWarnings.push(`${oPn.label} (${sWhere}) not sent as partner function SE — no customer sales area captured for it.`);
            return;
        }
        const aPf = oSalesBucket.row.to_PartnerFunction = oSalesBucket.row.to_PartnerFunction || [];
        const oSe = aPf.find((o) => String(o.PartnerFunction || '').toUpperCase() === SALES_EMPLOYEE_FUNCTION);
        if (!oSe) {
            aPf.push({ PartnerFunction: SALES_EMPLOYEE_FUNCTION, PersonnelNumber: oPn.value });
        } else if (!oSe.PersonnelNumber) {
            oSe.PersonnelNumber = oPn.value;
        }
    });
    if (!bUpdate) {
        // S/4HANA refuses a new sales area without its mandatory partner functions
        // ("Mandatory partner function SP is missing for sales area …"). The partners of
        // these functions are the new customer itself, so they are sent without a
        // number and S/4HANA puts the new customer in (see numberOptionalOnCreate).
        mSide.customer.sales.forEach((oSales) => {
            const aPf = oSales.to_PartnerFunction = oSales.to_PartnerFunction || [];
            OWN_PARTNER_FUNCTIONS_ON_CREATE.forEach((sFn) => {
                if (!aPf.some((o) => String(o.PartnerFunction || '').toUpperCase() === sFn)) {
                    aPf.push({ PartnerFunction: sFn });
                }
            });
        });
        mSide.customer.sales.concat(mSide.supplier.purchasing).forEach(numberPartners);
    }

    // Customer-level / supplier-level general data (the linked vendor or
    // customer). On create S/4 only builds the customer/supplier when the CR
    // carries a matching role, so without one the value would be rejected.
    const bHasSide = (sSide) => aRoles.some((oRole) => sideOfRole(oRole.role_role_id, mRoleMeta, oAccountGroup) === sSide);
    const oCustomerGeneral = propsOf('customerGeneral');
    const oSupplierGeneral = propsOf('supplierGeneral');
    if (!bUpdate && Object.keys(oCustomerGeneral).length && !bHasSide('customer')) {
        aWarnings.push(`${mBuckets.customerGeneral.labels.join(', ')} not sent — the request has no customer role (e.g. FLCU01).`);
    }
    if (!bUpdate && Object.keys(oSupplierGeneral).length && !bHasSide('supplier')) {
        aWarnings.push(`${mBuckets.supplierGeneral.labels.join(', ')} not sent — the request has no supplier role (e.g. FLVN01).`);
    }

    const oCustomer = (bUpdate || bHasSide('customer')) ? Object.assign({}, oCustomerGeneral) : {};
    if (mSide.customer.company.length) { oCustomer.to_CustomerCompany = mSide.customer.company; }
    if (mSide.customer.sales.length)   { oCustomer.to_CustomerSalesArea = mSide.customer.sales; }
    if (Object.keys(oCustomer).length) { oPayload.to_Customer = oCustomer; }

    const oSupplier = (bUpdate || bHasSide('supplier')) ? Object.assign({}, oSupplierGeneral) : {};
    if (mSide.supplier.company.length)    { oSupplier.to_SupplierCompany = mSide.supplier.company; }
    if (mSide.supplier.purchasing.length) { oSupplier.to_SupplierPurchasingOrg = mSide.supplier.purchasing; }
    if (Object.keys(oSupplier).length)    { oPayload.to_Supplier = oSupplier; }

    // ── 11. Rows that are sent when the BP exists ────────────────────────
    const aAfter = [];
    const oContactOf = (oBucket) => mBuckets[oBucket.key.replace(/^[^|]*/, 'contact')] ||
        mBuckets[`contact|${oBucket.role_id}|${oBucket.instance_no}||0`];
    Object.keys(AFTER_SEGMENTS).forEach((sSegment) => {
        const oDef = AFTER_SEGMENTS[sSegment];
        const oSeen = new Set();
        rowsOf(sSegment).forEach((oBucket) => {
            const sWhat = `${oBucket.labels.join(', ')} (${oDef.name})`;
            const oRow = Object.assign({}, oBucket.props);
            const aMissing = oDef.need.filter((sProp) => !oRow[sProp]);
            const oItem = { def: oDef, row: oRow, what: sWhat, parentRow: null, person: '' };
            if (ROLE_INSTANCE_SEGMENTS.includes(oDef.parent)) {
                const oParent = mBuckets[`${oDef.parent}|${oBucket.role_id}|${oBucket.instance_no}`];
                oItem.parentRow = oParent && oParent.row;
                if (!oItem.parentRow) { aMissing.push(SEGMENT_KEY[oDef.parent]); }
            } else if (oDef.parent === 'contact') {
                const oContact = oContactOf(oBucket);
                oItem.person = oRow.BusinessPartnerPerson || (oContact && oContact.props.BusinessPartnerPerson) || '';
                delete oRow.BusinessPartnerPerson;
                if (!oItem.person) { aMissing.push('BusinessPartnerPerson'); }
            }
            if (aMissing.length) {
                aWarnings.push(`${sWhat} not sent — ${aMissing.join(' and ')} missing.`);
                return;
            }
            // the same field captured under several roles
            const sRow = JSON.stringify([oRow, oItem.person, oItem.parentRow && INSTANCE_KEY[oDef.parent].map((s) => oItem.parentRow[s])]);
            if (oSeen.has(sRow)) { return; }
            oSeen.add(sRow);
            aAfter.push(oItem);
        });
    });

    if (aUnmapped.length) {
        aWarnings.push(
            `No S/4HANA mapping for field(s) ${Array.from(new Set(aUnmapped)).join(', ')} — not sent (see Screen Setup > API Mappings).`
        );
    }

    return { payload: oPayload, warnings: aWarnings, after: aAfter };
}

// Pulls a readable message out of a failed S/4 call. SAP Gateway puts the
// useful text in error.message.value plus innererror.errordetails; CAP's
// remote-service wrapper nests the original response under err.reason.
function extractS4Error(err) {
    const oBody =
        (err && err.reason && err.reason.response && err.reason.response.body) ||
        (err && err.response && (err.response.data || err.response.body)) ||
        null;
    const oError = oBody && oBody.error;

    if (!oError) {
        return (err && err.message) || String(err);
    }

    const sMain = (oError.message && (oError.message.value || oError.message)) || err.message || 'Unknown S/4HANA error';
    const aDetails = ((oError.innererror && oError.innererror.errordetails) || [])
        .filter((oDetail) => oDetail && oDetail.message && oDetail.severity !== 'info' && oDetail.message !== sMain)
        .map((oDetail) => oDetail.message);

    const aAll = Array.from(new Set([String(sMain)].concat(aDetails)));
    return aAll.slice(0, 10).join(' | ');
}

// =============================================================================
//  S/4HANA CALLS
// =============================================================================

// Reads everything the payload builder needs for one CR from the portal DB.
async function loadCrData(cr) {
    const sCrId = cr.cr_id;

    const aRoles = await SELECT.from('mdm.portal.CRBPRole').where({ cr_cr_id: sCrId });
    const aFieldValues = await SELECT.from('mdm.portal.CRFieldValue').where({ cr_cr_id: sCrId });

    const aFieldIds = Array.from(new Set(aFieldValues.map((fv) => fv.field_field_id)));
    const aFieldMaster = aFieldIds.length
        ? await SELECT.from('mdm.portal.FieldMaster').where({ field_id: { in: aFieldIds } })
        : [];
    const aGridColumns = aFieldIds.length
        ? await SELECT.from('mdm.portal.GridColumn').where({ field_field_id: { in: aFieldIds } })
        : [];

    const aRoleIds = Array.from(new Set(
        aRoles.map((r) => r.role_role_id).concat(aFieldValues.map((fv) => fv.role_id)).filter(Boolean)
    ));
    const aRoleMeta = aRoleIds.length
        ? await SELECT.from('mdm.portal.BPRole').where({ role_id: { in: aRoleIds } })
        : [];

    const oAccountGroup = cr.account_group_account_group_id
        ? await SELECT.one.from('mdm.portal.AccountGroup')
            .where({ account_group_id: cr.account_group_account_group_id })
        : null;
    // Internal / External numbering of a BP grouping (as on the Create BP screen,
    // CreateBp.controller.js _numberingGroup): picked roles all customer roles -> the
    // Customer grouping of its Customer Account Group decides, all vendor roles -> the
    // Vendor grouping of its Vendor Account Group, otherwise the BP grouping itself.
    if (oAccountGroup && oAccountGroup.type === 'BP') {
        const aSides = [...new Set(aRoles.filter((r) => !r.auto_pulled).map((r) => {
            const oMeta = aRoleMeta.find((m) => m.role_id === r.role_role_id);
            return oMeta && oMeta.account_scope;
        }).filter((s) => s === 'CUSTOMER' || s === 'VENDOR'))];
        let sMode = oAccountGroup.assignment_mode;
        if (aSides.length === 1) {
            const sCode = aSides[0] === 'CUSTOMER' ? oAccountGroup.customer_account_group : oAccountGroup.vendor_account_group;
            const oSide = sCode && await SELECT.one.from('mdm.portal.AccountGroup')
                .columns('assignment_mode').where({ type: aSides[0], technical_name: sCode });
            if (oSide && oSide.assignment_mode) { sMode = oSide.assignment_mode; }
        }
        oAccountGroup.numbering_mode = sMode;
    }

    const mFieldMeta = {};
    aFieldMaster.forEach((f) => { mFieldMeta[f.field_id] = f; });
    const mGridMeta = {};
    aGridColumns.forEach((g) => { mGridMeta[`${g.field_field_id}::${g.column_name}`] = g; });
    const mRoleMeta = {};
    aRoleMeta.forEach((r) => { mRoleMeta[r.role_id] = r; });

    return {
        cr,
        roles: aRoles,
        fieldValues: aFieldValues,
        fieldMeta: mFieldMeta,
        gridMeta: mGridMeta,
        roleMeta: mRoleMeta,
        accountGroup: oAccountGroup,
        apiMappings: await loadApiMappings()
    };
}

// S/4 BP grouping (AccountGroup.technical_name) → portal account group ID.
// A grouping that isn't maintained in the portal is returned unchanged.
async function loadGroupingMapper() {
    const aGroups = await SELECT.from('mdm.portal.AccountGroup').columns('account_group_id', 'technical_name');
    const mIds = new Map(aGroups.map((g) => [g.technical_name, g.account_group_id]));
    return (sGrouping) => mIds.get(sGrouping) || sGrouping || '';
}

// S/4 BP role (BPRole.technical_name) → portal role ID, unmapped ones unchanged.
async function loadRoleMapper() {
    const aRoles = await SELECT.from('mdm.portal.BPRole').columns('role_id', 'technical_name');
    const mIds = new Map(aRoles.map((r) => [r.technical_name, r.role_id]));
    return (sRole) => mIds.get(sRole) || sRole;
}

// Connected on demand rather than at startup so the app still starts (and
// everything except posting still works) while the S/4 destination isn't
// reachable. cds.connect.to caches the connection.
function connectS4() {
    return cds.connect.to(S4_BP_SERVICE);
}

// Every S/4 call goes through here. With DEBUG=s4 the full request
// (method, path, JSON body) is logged before sending, ready to paste into
// /IWFND/GW_CLIENT in S/4 to reproduce a failure there.
// A failed call is always logged (no DEBUG needed): the request with its full
// JSON body, the HTTP status and S/4's raw error body — so a POSTING_FAILED
// in the live system can be analysed from the app log (cf logs mdm-portal-srv --recent).
async function sendToS4(s4, oRequest) {
    const sBody = oRequest.data ? JSON.stringify(oRequest.data, null, 2) : '';
    if (LOG._debug) {
        LOG.debug(`→ ${oRequest.method} ${oRequest.path}` + (sBody ? `\n${sBody}` : ''));
    }
    try {
        return await s4.send(oRequest);
    } catch (err) {
        const oResponse = (err && err.reason && err.reason.response) || (err && err.response) || {};
        LOG.error(`S/4 call failed: ${oRequest.method} ${oRequest.path} → HTTP ${oResponse.status || '?'}` +
            `\n--- request body sent ---\n${sBody || '(none)'}` +
            `\n--- S/4 response ---\n${JSON.stringify(oResponse.body || oResponse.data || (err && err.message), null, 2)}`);
        throw err;
    }
}

// Which API mapping every filled field of a CR uses (Screen Setup > API Mappings),
// resolved with the same rules as the posting. Written when a request is saved
// (logRequestMappings) and again when it is posted; search the server log for
// "[api-mapping] CR <id>". Field values are left out on purpose (bank / tax data).
// oData: the result of loadCrData; sCategory: S/4 BP category code.
function logFieldMappings(oData, sWhen, sCategory) {
    try {
        const mMapped = new Map();     // log line → number of values
        const mUnmapped = new Map();
        const count = (m, s) => m.set(s, (m.get(s) || 0) + 1);
        oData.fieldValues.forEach((oFv) => {
            const sValue = oFv.new_value === null || oFv.new_value === undefined ? '' : String(oFv.new_value).trim();
            if (!sValue) { return; }
            const sFieldId = oFv.field_field_id;
            const oMeta = oFv.column_name ? oData.gridMeta[`${sFieldId}::${oFv.column_name}`] : oData.fieldMeta[sFieldId];
            const sName = s4FieldName(sFieldId, oData.fieldMeta);
            const sLabel = `${sFieldId} ${oFv.column_name ? `${sName}/${oFv.column_name}` : sName}`;
            let aTarget = resolveTarget(oMeta, oFv, sCategory, oData.apiMappings, gridName(oFv, oData.fieldMeta));
            if (!aTarget) { count(mUnmapped, sLabel); return; }
            if (aTarget[0] === 'partnerLink') {
                aTarget = partnerLinkTarget(sideOfRole(oFv.role_id || '', oData.roleMeta, oData.accountGroup));
            }
            const bBad = toS4Value(sValue, aTarget[2]) === undefined;
            count(mMapped, `${sLabel} → ${aTarget[0]} / ${aTarget[1]}` + (bBad ? '  (INVALID VALUE, not sent)' : ''));
        });
        const lines = (m, sMark) => Array.from(m, ([s, n]) => `\n  ${sMark} ${s}${n > 1 ? `  (${n} values)` : ''}`).join('');
        console.log(`[api-mapping] CR ${oData.cr.cr_id} — ${sWhen}: ${oData.apiMappings.size} saved mapping(s) with a field, ` +
            `${mMapped.size} field(s) of the request mapped, ${mUnmapped.size} not mapped` +
            lines(mMapped, 'OK        ') + lines(mUnmapped, 'NOT MAPPED'));
    } catch (e) {
        console.warn('[api-mapping] The mapping check could not be logged:', e.message);   // never stops a request
    }
}

// The filled values of a request (shape of SaveBPChangeRequest's field_values) that
// have no active API mapping, so they would not be sent to S/4HANA. One row per
// role + field (+ grid column), with the number of values. Used on Submit to warn.
async function findUnmappedFields(aFieldValues, sCategoryId) {
    const aFilled = (aFieldValues || []).filter((fv) => {
        const s = fv.new_value === null || fv.new_value === undefined ? '' : String(fv.new_value).trim();
        return s && s !== 'false' && fv.field_id;
    });
    if (!aFilled.length) { return []; }
    const aFieldIds = Array.from(new Set(aFilled.map((fv) => fv.field_id)));
    const [aFieldMaster, aGridColumns, mMappings] = await Promise.all([
        SELECT.from('mdm.portal.FieldMaster').where({ field_id: { in: aFieldIds } }),
        SELECT.from('mdm.portal.GridColumn').where({ field_field_id: { in: aFieldIds } }),
        loadApiMappings()
    ]);
    const mFieldMeta = {};
    aFieldMaster.forEach((f) => { mFieldMeta[f.field_id] = f; });
    const mGridMeta = {};
    aGridColumns.forEach((g) => { mGridMeta[`${g.field_field_id}::${g.column_name}`] = g; });
    const sCategory = BP_CATEGORY[String(sCategoryId || '').toUpperCase()];

    const mOut = new Map();
    aFilled.forEach((fv) => {
        const oFv = { field_field_id: fv.field_id, column_name: fv.column_name || '', role_id: fv.role_id };
        const oMeta = oFv.column_name ? mGridMeta[`${fv.field_id}::${oFv.column_name}`] : mFieldMeta[fv.field_id];
        if (resolveTarget(oMeta, oFv, sCategory, mMappings, gridName(oFv, mFieldMeta))) { return; }
        const sKey = `${fv.role_id || ''}|${fv.field_id}|${oFv.column_name}`;
        const oRow = mOut.get(sKey);
        if (oRow) { oRow.values += 1; return; }
        const oField = mFieldMeta[fv.field_id];
        mOut.set(sKey, {
            role_id: fv.role_id || '',
            field_id: fv.field_id,
            column_name: oFv.column_name,
            description: (oField && oField.description) || fv.field_id,
            column_description: oFv.column_name ? ((oMeta && oMeta.description) || oFv.column_name) : '',
            technical_name: s4FieldName(fv.field_id, mFieldMeta),
            values: 1
        });
    });
    return Array.from(mOut.values());
}

// The same log for a request that was just saved (SaveBPChangeRequest).
async function logRequestMappings(sCrId, sWhen) {
    try {
        const cr = await SELECT.one.from('mdm.portal.CRHeader').where({ cr_id: sCrId });
        if (!cr) { return; }
        logFieldMappings(await loadCrData(cr), sWhen, BP_CATEGORY[String(cr.bp_category_category_id || '').toUpperCase()]);
    } catch (e) {
        console.warn(`[api-mapping] CR ${sCrId} — the mapping check could not be logged:`, e.message);
    }
}

// What a CR posts, before anything is sent: one summary line (the fields that
// most often make S/4 reject a BP) and the complete payload as JSON.
// Logged at info level, so it is in the live app log without DEBUG
// (cf logs mdm-portal-srv --recent); search for "[s4-payload] CR <id>".
function logPayload(cr, sWhat, payload) {
    try {
        const aRoles = (payload.to_BusinessPartnerRole || []).map((r) => r.BusinessPartnerRole);
        LOG.info(`[s4-payload] CR ${cr.cr_id} — ${sWhat}: ` +
            `BusinessPartner=${payload.BusinessPartner || '(not sent: S/4 numbering)'}, ` +
            `Category=${payload.BusinessPartnerCategory || '-'}, Grouping=${payload.BusinessPartnerGrouping || '-'}, ` +
            `Roles=${aRoles.length ? aRoles.join(', ') : '(none)'}` +
            `\n${JSON.stringify(payload, null, 2)}`);
    } catch (e) { /* logging must never stop a posting */ }
}

// OData V2 key predicate, e.g. A_CustomerCompany(Customer='17100001',CompanyCode='1710')
function keyPath(sEntitySet, mKeys) {
    const sKeys = Object.keys(mKeys)
        .map((sKey) => `${sKey}='${encodeURIComponent(String(mKeys[sKey]).replace(/'/g, "''"))}'`)
        .join(',');
    return `/${sEntitySet}(${sKeys})`;
}

// Path of an entity S/4 returned to us — taken from its own OData V2
// metadata URI when CAP kept it (exposed as $metadata), so the key
// predicate is exactly what S/4 expects; built from the keys otherwise.
function entityPath(oEntity, sFallback) {
    const sUri = oEntity && oEntity.$metadata && oEntity.$metadata.uri;
    const sMarker = '/API_BUSINESS_PARTNER/';
    const iAt = sUri ? sUri.indexOf(sMarker) : -1;
    return iAt >= 0 ? `/${sUri.slice(iAt + sMarker.length)}` : sFallback;
}

// Optimistic-locking header for updates — only sent when S/4 gave us an ETag.
function ifMatch(oEntity) {
    const sEtag = oEntity && oEntity.$metadata && oEntity.$metadata.etag;
    return sEtag ? { 'If-Match': sEtag } : {};
}

// Expanded V2 collections arrive as arrays (CAP unwraps { results: [...] }).
function asArray(vValue) {
    if (Array.isArray(vValue)) { return vValue; }
    return (vValue && Array.isArray(vValue.results)) ? vValue.results : [];
}

// Scalar properties only — drops to_* navigation properties.
function scalarProps(oRow) {
    const oResult = {};
    Object.keys(oRow || {}).forEach((sKey) => {
        if (!sKey.startsWith('to_')) { oResult[sKey] = oRow[sKey]; }
    });
    return oResult;
}

// The subset of oDesired that differs from what S/4 already has.
function changedProps(oDesired, oExisting) {
    const oResult = {};
    Object.keys(scalarProps(oDesired)).forEach((sKey) => {
        const vNew = oDesired[sKey];
        const vOld = oExisting ? oExisting[sKey] : undefined;
        if (String(vNew) !== String(vOld === null || vOld === undefined ? '' : vOld)) {
            oResult[sKey] = vNew;
        }
    });
    return oResult;
}

function isNotFound(err) {
    const iStatus =
        (err && err.reason && err.reason.response && err.reason.response.status) ||
        (err && err.reason && err.reason.status) ||
        (err && err.response && err.response.status) ||
        (err && err.status);
    return iStatus === 404;
}

const BP_EXPAND_FULL = [
    'to_BusinessPartnerRole',
    'to_BusinessPartnerAddress/to_PhoneNumber',
    'to_BusinessPartnerAddress/to_MobilePhoneNumber',
    'to_BusinessPartnerAddress/to_FaxNumber',
    'to_BusinessPartnerAddress/to_EmailAddress',
    'to_BusinessPartnerTax',
    'to_BusinessPartnerBank',
    'to_BuPaIdentification',
    'to_BuPaIndustry',
    'to_Customer/to_CustomerCompany',
    'to_Customer/to_CustomerSalesArea',
    'to_Supplier/to_SupplierCompany',
    'to_Supplier/to_SupplierPurchasingOrg'
].join(',');

const BP_EXPAND_CUSTOMER_SUPPLIER = [
    'to_Customer/to_CustomerCompany',
    'to_Customer/to_CustomerSalesArea',
    'to_Supplier/to_SupplierCompany',
    'to_Supplier/to_SupplierPurchasingOrg'
].join(',');

/**
 * Reads one Business Partner from S/4HANA, including the child data named
 * in sExpand (comma-separated $expand list).
 *
 * @returns {Promise<object>} the A_BusinessPartner entity
 */
async function readBusinessPartner(sBpNumber, sExpand) {
    const s4 = await connectS4();
    let aExpand = (sExpand ? sExpand.split(',') : []).filter((s) => !isUnsupportedNav(s));
    for (;;) {
        const sPath = keyPath('A_BusinessPartner', { BusinessPartner: sBpNumber }) +
            (aExpand.length ? `?$expand=${aExpand.join(',')}` : '');
        try {
            return await sendToS4(s4, { method: 'GET', path: sPath });
        } catch (err) {
            // Older API_BUSINESS_PARTNER versions lack some navigations
            // (e.g. to_BuPaIndustry) and answer 404 "Resource not found for
            // the segment '…'" — drop that one and read the rest.
            const sSegment = unsupportedSegment(err);
            if (sSegment && aExpand.some((s) => s.split('/').includes(sSegment))) {
                UNSUPPORTED_NAVS.add(sSegment);
                console.warn(`[s4] API_BUSINESS_PARTNER has no navigation ${sSegment} — read without it`);
                aExpand = aExpand.filter((s) => !s.split('/').includes(sSegment));
                continue;
            }
            if (isNotFound(err)) {
                throw new Error(`Business Partner ${sBpNumber} was not found in S/4HANA.`);
            }
            throw err;
        }
    }
}

// Removes payload parts for navigations the S/4 system doesn't offer
// (see UNSUPPORTED_NAVS), with a warning instead of a failed posting.
function dropUnsupportedNavs(oPayload, aWarnings) {
    Object.keys(oPayload).forEach((sKey) => {
        if (UNSUPPORTED_NAVS.has(sKey)) {
            aWarnings.push(`${sKey} data was not sent — this S/4HANA system's API_BUSINESS_PARTNER does not support it.`);
            delete oPayload[sKey];
        }
    });
}

// Navigation properties the connected S/4 system's API_BUSINESS_PARTNER
// doesn't offer — learnt from its 404 answers, so each is tried only once.
const UNSUPPORTED_NAVS = new Set();

function isUnsupportedNav(sExpandPath) {
    return sExpandPath.split('/').some((s) => UNSUPPORTED_NAVS.has(s));
}

// The segment name of a 404 "Resource not found for the segment 'X'".
function unsupportedSegment(err) {
    if (!isNotFound(err)) { return null; }
    const aMatch = /segment '([^']+)'/.exec(extractS4Error(err));
    return aMatch ? aMatch[1] : null;
}

// Runs a sequence of S/4 write calls one by one, remembering what already
// succeeded so a failure part-way through says exactly how far it got.
// API_BUSINESS_PARTNER has no multi-entity transaction outside $batch, so
// an update is NOT atomic — but every step is an upsert against freshly
// read S/4 data, so simply re-posting the CR after fixing the cause picks
// up where the failed attempt stopped.
function createStepRunner(s4) {
    const aDone = [];
    const run = async (sStep, oRequest) => {
        try {
            await sendToS4(s4, oRequest);
            aDone.push(sStep);
        } catch (err) {
            throw new Error(
                `${sStep} failed: ${extractS4Error(err)}` +
                (aDone.length ? ` — already done in S/4HANA: ${aDone.join('; ')}` : '')
            );
        }
    };
    return {
        done: aDone,
        patch: (sStep, oEntity, sFallbackPath, oData) =>
            run(sStep, { method: 'PATCH', path: entityPath(oEntity, sFallbackPath), data: oData, headers: ifMatch(oEntity) }),
        post: (sStep, sPath, oData) =>
            run(sStep, { method: 'POST', path: sPath, data: oData })
    };
}

// ── The API definition of the connected S/4 system ───────────────────────────
// S/4 rejects a whole request because of one property it does not know, and which
// properties API_BUSINESS_PARTNER has depends on the S/4 release. So its $metadata is
// read (once an hour) and everything it does not offer is left out, with a warning.
// { types: { <entity type>: { props: { <name>: { key, fixed } }, navs: { <nav>: <entity type> } } },
//   sets : { <entity set>: { type, creatable, updatable } } }
let S4_MODEL = null;
let S4_MODEL_READ = 0;
const S4_MODEL_AGE = 60 * 60 * 1000;

async function loadS4Model(s4) {
    if (S4_MODEL && Date.now() - S4_MODEL_READ < S4_MODEL_AGE) { return S4_MODEL; }
    try {
        const vXml = await s4.send({ method: 'GET', path: '/$metadata', headers: { accept: 'application/xml' } });
        const oModel = parseMetadata(Buffer.isBuffer(vXml) ? vXml.toString('utf8') : vXml);
        if (oModel) { S4_MODEL = oModel; S4_MODEL_READ = Date.now(); }
        else { console.warn('[s4] The API definition ($metadata) of API_BUSINESS_PARTNER is not readable — everything is sent unchecked.'); }
    } catch (err) {
        console.warn('[s4] The API definition ($metadata) of API_BUSINESS_PARTNER could not be read — everything is sent unchecked:', err.message);
    }
    return S4_MODEL;
}

function parseMetadata(sXml) {
    if (typeof sXml !== 'string' || !sXml.includes('<EntityType')) { return null; }
    const attr = (s, sName) => { const a = new RegExp(`(?:^|\\s)${sName}="([^"]*)"`).exec(s); return a ? a[1] : ''; };
    const plain = (s) => s.slice(s.lastIndexOf('.') + 1);
    const ATTRS = '((?:[^>"]|"[^"]*")*?)';
    const all = (s, sTag) => Array.from(s.matchAll(new RegExp(`<${sTag}\\s${ATTRS}(?:/>|>([\\s\\S]*?)</${sTag}>)`, 'g')), (a) => ({ a: a[1], body: a[2] || '' }));
    // start tags only: elements that may have content or not
    const tags = (s, sTag) => Array.from(s.matchAll(new RegExp(`<${sTag}\\s${ATTRS}/?>`, 'g')), (a) => a[1]);

    const mEnds = {};
    all(sXml, 'Association').forEach((o) => {
        mEnds[attr(o.a, 'Name')] = Object.fromEntries(tags(o.body, 'End').map((s) => [attr(s, 'Role'), plain(attr(s, 'Type'))]));
    });
    const oModel = { types: {}, sets: {} };
    all(sXml, 'EntityType').forEach((o) => {
        const oKeys = new Set(tags(o.body, 'PropertyRef').map((s) => attr(s, 'Name')));
        const oType = { props: {}, navs: {} };
        tags(o.body, 'Property').forEach((s) => {
            const sName = attr(s, 'Name');
            oType.props[sName] = { key: oKeys.has(sName),
                fixed: attr(s, 'sap:creatable') === 'false' && attr(s, 'sap:updatable') === 'false' };
        });
        tags(o.body, 'NavigationProperty').forEach((s) => {
            oType.navs[attr(s, 'Name')] = (mEnds[plain(attr(s, 'Relationship'))] || {})[attr(s, 'ToRole')] || '';
        });
        oModel.types[attr(o.a, 'Name')] = oType;
    });
    tags(sXml, 'EntitySet').forEach((s) => {
        oModel.sets[attr(s, 'Name')] = { type: plain(attr(s, 'EntityType')),
            creatable: attr(s, 'sap:creatable') !== 'false', updatable: attr(s, 'sap:updatable') !== 'false' };
    });
    return Object.keys(oModel.sets).length ? oModel : null;
}

// Removes from oRow (and the rows below it) what the S/4 system does not know or
// only fills itself. Key properties always stay.
function keepKnownProps(oRow, sSet, oModel, aWarnings) {
    const oSet = oModel && oModel.sets[sSet];
    if (!oSet) { return; }
    const mUnknown = {}, mFixed = {}, mMoved = {};
    const add = (m, sType, s) => { (m[sType] = m[sType] || new Set()).add(s); };
    const walk = (o, sType) => {
        const oType = oModel.types[sType];
        if (!oType) { return; }
        const sEntity = sType.replace(/Type$/, '');
        Object.keys(o).forEach((s) => {
            if (s.startsWith('to_')) {
                if (!(s in oType.navs)) { add(mUnknown, sEntity, s); delete o[s]; return; }
                [].concat(o[s]).forEach((oChild) => walk(oChild, oType.navs[s]));
                return;
            }
            const oProp = oType.props[s];
            // Older S/4 releases have no PersonnelNumber / ContactPerson on a partner
            // function: there BPCustomerNumber is the generic partner number, which S/4
            // reads by the partner function's type (personnel number for SE, etc.).
            if (!oProp && PARTNER_NUMBER_ALIASES.includes(s) && oType.props.BPCustomerNumber) {
                if (o[s] && !o.BPCustomerNumber) {
                    o.BPCustomerNumber = o[s];
                    add(mMoved, sEntity, `${s} → BPCustomerNumber`);
                }
                delete o[s];
                return;
            }
            if (!oProp) { add(mUnknown, sEntity, s); delete o[s]; }
            else if (oProp.fixed && !oProp.key) { add(mFixed, sEntity, s); delete o[s]; }
        });
    };
    walk(oRow, oSet.type);
    const list = (m, sWhy) => Object.keys(m).forEach((s) => {
        aWarnings.push(`${s}: ${Array.from(m[s]).join(', ')} not sent — ${sWhy}.`);
    });
    list(mUnknown, "this S/4HANA system's API_BUSINESS_PARTNER does not have it");
    list(mFixed, 'S/4HANA fills it itself (read-only in API_BUSINESS_PARTNER)');
    Object.keys(mMoved).forEach((s) => {
        console.log(`[s4] ${s}: ${Array.from(mMoved[s]).join(', ')} — this S/4HANA release has no separate field, sent as the partner number.`);
    });
}

/**
 * Sends the rows of AFTER_SEGMENTS for an existing Business Partner: a row S/4
 * already has is updated, the others are added.
 *
 * @param {object[]} aAfter   from buildBusinessPartnerPayload
 * @param {boolean}  bSoft    true: a row that fails becomes a warning (the BP was just
 *                            created and must not be posted again); false: it throws
 */
async function postRowsAfter(s4, oRunner, sBp, aAfter, oModel, aWarnings, bSoft) {
    if (!aAfter.length) { return; }

    let oBp;
    try {
        oBp = await readBusinessPartner(sBp, 'to_BusinessPartnerAddress,to_Customer,to_Supplier');
    } catch (err) {
        if (!bSoft) { throw err; }
        aWarnings.push(`${aAfter.map((o) => o.what).join('; ')} not sent — the new Business Partner could not be read: ${extractS4Error(err)}`);
        return;
    }
    const oAddress = asArray(oBp.to_BusinessPartnerAddress)[0];
    const sAddressId = (oAddress && oAddress.AddressID) || '';
    const sCustomer = (oBp.to_Customer && oBp.to_Customer.Customer) || '';
    const sSupplier = (oBp.to_Supplier && oBp.to_Supplier.Supplier) || '';
    const mHave = {};       // collection path → its rows, read once

    // entity set, key and (for a contact) the row itself of the parent; null = S/4 has none
    const parentOf = async (oItem) => {
        const bSupplier = oItem.def.side === 'supplier';
        const oPartner = bSupplier ? { Supplier: sSupplier } : { Customer: sCustomer };
        const bPartner = !!(bSupplier ? sSupplier : sCustomer);
        const below = (sSet, aKeys) => (bPartner
            ? { set: sSet, keys: Object.assign(oPartner, Object.fromEntries(aKeys.map((s) => [s, oItem.parentRow[s] || '']))) } : null);
        switch (oItem.def.parent) {
            case 'bp'        : return { set: 'A_BusinessPartner', keys: { BusinessPartner: sBp } };
            case 'address'   : return sAddressId ? { set: 'A_BusinessPartnerAddress', keys: { BusinessPartner: sBp, AddressID: sAddressId } } : null;
            case 'customer'  : return below('A_Customer', []);
            case 'supplier'  : return below('A_Supplier', []);
            case 'company'   : return below(bSupplier ? 'A_SupplierCompany' : 'A_CustomerCompany', INSTANCE_KEY.company);
            case 'sales'     : return below('A_CustomerSalesArea', INSTANCE_KEY.sales);
            case 'purchasing': return below('A_SupplierPurchasingOrg', INSTANCE_KEY.purchasing);
            default: {   // contact
                const sList = `${keyPath('A_BusinessPartner', { BusinessPartner: sBp })}/${navOf('A_BusinessPartner', AFTER_SEGMENTS.contact)}`;
                const oContact = asArray(await sendToS4(s4, { method: 'GET', path: sList }))
                    .find((o) => o.BusinessPartnerPerson === oItem.person);
                return oContact ? { set: 'A_BusinessPartnerContact', row: oContact, keys: { RelationshipNumber: oContact.RelationshipNumber,
                    BusinessPartnerCompany: oContact.BusinessPartnerCompany, BusinessPartnerPerson: oContact.BusinessPartnerPerson } } : null;
            }
        }
    };
    // the navigation of the parent that leads to the entity, as the S/4 system calls it; '' = it has none
    const navOf = (sParentSet, oDef) => {
        const oParentSet = oModel && oModel.sets[sParentSet];
        if (!oParentSet) { return oDef.nav; }
        const mNavs = oModel.types[oParentSet.type].navs;
        const sType = (oModel.sets[oDef.name] || {}).type;
        if (oDef.nav in mNavs) { return oDef.nav; }
        return (sType && Object.keys(mNavs).find((s) => mNavs[s] === sType)) || '';
    };

    for (const oItem of aAfter) {
        const oDef = oItem.def;
        try {
            const oSet = oModel && oModel.sets[oDef.name];
            if (oModel && !oSet) {
                aWarnings.push(`${oItem.what} not sent — this S/4HANA system's API_BUSINESS_PARTNER does not have ${oDef.name}.`);
                continue;
            }
            const oParent = await parentOf(oItem);
            if (!oParent) {
                const sMissing = { address: 'address', contact: `contact person ${oItem.person}` }[oDef.parent] || oDef.side;
                aWarnings.push(`${oItem.what} not sent — Business Partner ${sBp} has no ${sMissing} in S/4HANA.`);
                continue;
            }
            const sNav = navOf(oParent.set, oDef);
            if (!sNav) {
                aWarnings.push(`${oItem.what} not sent — this S/4HANA system's API_BUSINESS_PARTNER does not have ${oDef.name}.`);
                continue;
            }

            const oWant = Object.assign({}, oItem.row);
            keepKnownProps(oWant, oDef.name, oModel, aWarnings);
            if (!Object.keys(oWant).length) { continue; }
            // data that depends on the address belongs to the standard address unless another one is given
            if ((oDef.match || []).includes('AddressID') && !oWant.AddressID) {
                if (!sAddressId) {
                    aWarnings.push(`${oItem.what} not sent — Business Partner ${sBp} has no address in S/4HANA.`);
                    continue;
                }
                oWant.AddressID = sAddressId;
            }

            const sParentPath = entityPath(oParent.row, keyPath(oParent.set, oParent.keys));
            const sPath = `${sParentPath}/${sNav}`;
            if (!mHave[sPath]) { mHave[sPath] = await readRows(s4, sPath); }
            const aKey = (oDef.matchNeed === false ? [] : oDef.need).concat(oDef.match || []);
            const oHave = mHave[sPath].find((o) => aKey.every((s) => String(o[s] || '') === String(oWant[s] || '')));
            const sLabel = [oDef.name].concat(aKey.map((s) => oWant[s])).filter(Boolean).join(' ');

            if (oHave) {
                if (oSet && !oSet.updatable) {
                    if (Object.keys(changedProps(oWant, oHave)).length) { aWarnings.push(`${oItem.what} not changed — S/4HANA does not allow to change ${oDef.name} through the API.`); }
                    continue;
                }
                const mKeys = Object.assign({}, oParent.keys);
                aKey.concat(oSet ? Object.keys(oModel.types[oSet.type].props).filter((s) => oModel.types[oSet.type].props[s].key) : [])
                    .forEach((s) => { if (oHave[s] !== undefined) { mKeys[s] = oHave[s]; } });
                await patchChanges(oRunner, `Update ${sLabel}`, oWant, oHave, keyPath(oDef.name, mKeys));
                Object.assign(oHave, oWant);
                continue;
            }
            if (oSet && !oSet.creatable) {
                aWarnings.push(`${oItem.what} not sent — S/4HANA does not allow to add ${oDef.name} through the API.`);
                continue;
            }
            const oNew = Object.assign(oDef.parent === 'contact' || oDef.code === 'contact' ? {} : Object.assign({}, oParent.keys), oWant);
            if (oDef.code === 'contact') { oNew.BusinessPartnerCompany = sBp; }
            if (oSet) {   // e.g. a phone-like row has no BusinessPartner property
                const mProps = oModel.types[oSet.type].props;
                Object.keys(oNew).forEach((s) => { if (!mProps[s]) { delete oNew[s]; } });
            }
            await oRunner.post(`Add ${sLabel}`, sPath, oNew);
            mHave[sPath].push(oNew);
        } catch (err) {
            if (!bSoft) { throw err; }
            aWarnings.push(`${oItem.what} could not be added to the new Business Partner: ${extractS4Error(err)}`);
        }
    }
}

// The rows S/4 has under a navigation; [] when there are none.
async function readRows(s4, sPath) {
    try {
        const v = await sendToS4(s4, { method: 'GET', path: sPath });
        if (Array.isArray(v) || (v && v.results)) { return asArray(v).slice(); }
        return v && typeof v === 'object' && Object.keys(v).length ? [v] : [];   // 0..1 navigation
    } catch (err) {
        if (isNotFound(err) && !unsupportedSegment(err)) { return []; }
        throw err;
    }
}

// The child segments (CHILD_SEGMENTS) of one side that the payload carries.
function childNavsOf(sSide, oPartner) {
    const aParentNavs = sSide === 'customer'
        ? { company: 'to_CustomerCompany', sales: 'to_CustomerSalesArea' }
        : { company: 'to_SupplierCompany', purchasing: 'to_SupplierPurchasingOrg' };
    return Object.keys(CHILD_SEGMENTS)
        .filter((s) => CHILD_SEGMENTS[s][sSide])
        .map((s) => Object.assign({ segment: s, counter: CHILD_SEGMENTS[s].counter }, CHILD_SEGMENTS[s][sSide],
            { parentNav: aParentNavs[CHILD_SEGMENTS[s][sSide].parent] }))
        .filter((o) => asArray(oPartner && oPartner[o.parentNav]).some((oRow) => asArray(oRow[o.nav]).length));
}

// Creates / updates the child rows (partner functions, tax, dunning, withholding
// tax) of one EXISTING company code / sales area / purchasing org row.
//   mParentKeys: its key, e.g. { Customer, CompanyCode }
//   aParentHave: the rows S/4 has, read with the child navigations expanded
async function upsertChildRows(oRunner, aDefs, sParentSet, mParentKeys, oWantParent, aParentHave) {
    const oHaveParent = aParentHave.find((o) => Object.keys(mParentKeys).every((k) => String(o[k] || '') === String(mParentKeys[k] || '')));
    for (const oDef of aDefs) {
        const aHave = asArray(oHaveParent && oHaveParent[oDef.nav]).slice();
        for (const oWant of asArray(oWantParent[oDef.nav])) {
            const aKey = oDef.required.concat((oDef.oneOf || []).filter((k) => oWant[k]), oDef.optional.filter((k) => k !== oDef.counter || oWant[k]));
            const oHave = aHave.find((o) => aKey.every((k) => String(o[k] || '') === String(oWant[k] || '')));
            const sLabel = [oDef.segment].concat(aKey.map((k) => oWant[k])).filter(Boolean).join(' ') +
                ` (${Object.values(mParentKeys).slice(1).join('/')})`;
            if (oHave) {
                const aEntityKey = entityKeyOf(oDef);
                await patchChanges(oRunner, `Update ${sLabel}`, oWant, oHave, keyPath(oDef.set,
                    Object.assign({}, mParentKeys, Object.fromEntries(aEntityKey.map((k) => [k, oHave[k] || ''])))));
                continue;
            }
            const oNew = Object.assign({}, mParentKeys, oWant);
            if (oDef.counter && !oNew[oDef.counter]) {
                // a further partner with the same function: next free number
                const aSame = aHave.filter((o) => o.PartnerFunction === oWant.PartnerFunction);
                if (aSame.length) {
                    oNew[oDef.counter] = String(Math.max(...aSame.map((o) => parseInt(o[oDef.counter], 10) || 0)) + 1);
                }
            }
            await oRunner.post(`Add ${sLabel}`, `${keyPath(sParentSet, mParentKeys)}/${oDef.nav}`, oNew);
            aHave.push(oNew);
        }
    }
}

// Key properties of a child row below its parent. The partner number is needed to
// tell partner rows apart but is not part of their S/4 key.
function entityKeyOf(oDef) {
    return oDef.required.concat(oDef.optional).filter((k) => k !== 'BPCustomerNumber' && k !== 'ReferenceSupplier');
}

// PATCHes oHave with whatever in oWant differs from it — no call at all
// when nothing differs.
async function patchChanges(oRunner, sStep, oWant, oHave, sFallbackPath) {
    const oChanges = changedProps(oWant, oHave);
    if (Object.keys(oChanges).length) {
        await oRunner.patch(sStep, oHave, sFallbackPath, oChanges);
    }
}

/**
 * Creates the Business Partner in S/4HANA for one CREATE change request
 * and returns the number S/4 assigned to it.
 *
 * One deep insert on A_BusinessPartner carries the roles, address, tax/ID
 * numbers, bank details and customer/supplier data, so S/4 either creates
 * the whole BP or nothing.
 *
 * Throws on any failure (mapping problem, destination not reachable, S/4
 * validation error) — the caller (_postApprovedCr in mdm-service.js) turns
 * that into a POSTING_FAILED status.
 *
 * @param {object} cr  CRHeader row
 * @returns {Promise<{bpNumber: string, warnings: string[], changes: string[]}>}
 */
async function createBusinessPartner(cr) {
    const oData = await loadCrData(cr);
    logFieldMappings(oData, 'posting to S/4HANA (create)', BP_CATEGORY[String(cr.bp_category_category_id || '').toUpperCase()]);
    const { payload, warnings, after } = buildBusinessPartnerPayload(oData);
    const s4 = await connectS4();
    const oModel = await loadS4Model(s4);
    keepKnownProps(payload, 'A_BusinessPartner', oModel, warnings);
    dropUnsupportedNavs(payload, warnings);

    if (warnings.length) {
        console.warn(`[s4] CR ${cr.cr_id} — values not sent to S/4HANA:`, warnings);
    }
    logPayload(cr, 'create BP', payload);

    const oResponse = await sendToS4(s4, {
        method: 'POST',
        path: '/A_BusinessPartner',
        data: payload
    });

    // OData V2 wraps a created entity in { d: {...} } — unwrapped already
    // by CAP for odata-v2 services, handled here too in case the raw body
    // comes through.
    const oCreated = (oResponse && oResponse.d) || oResponse || {};
    if (!oCreated.BusinessPartner) {
        throw new Error('S/4HANA accepted the request but returned no Business Partner number.');
    }

    console.log(`[s4] CR ${cr.cr_id} — Business Partner ${oCreated.BusinessPartner} created in S/4HANA`);

    // S/4 gives every new BP the general role 000000 by itself. Make sure
    // the roles the request asked for (e.g. BUP001, FLCU01) are really on
    // the BP — if the deep insert left any out, add them now.
    //
    // The BP already exists at this point, so nothing below may throw: a
    // thrown error would mark the CR POSTING_FAILED, and re-posting a CREATE
    // makes a duplicate BP. Problems are reported as warnings instead.
    const aChanges = ['Business Partner created'];
    const aWantedRoles = (payload.to_BusinessPartnerRole || []).map((r) => r.BusinessPartnerRole);
    if (aWantedRoles.length) {
        try {
            const oBp = await readBusinessPartner(oCreated.BusinessPartner, 'to_BusinessPartnerRole');
            const oHasRole = new Set(asArray(oBp.to_BusinessPartnerRole).map((r) => r.BusinessPartnerRole));
            const sBpPath = keyPath('A_BusinessPartner', { BusinessPartner: oCreated.BusinessPartner });
            const oRunner = createStepRunner(s4);
            for (const sRole of aWantedRoles) {
                if (oHasRole.has(sRole)) { continue; }
                try {
                    await oRunner.post(`Add role ${sRole}`, `${sBpPath}/to_BusinessPartnerRole`,
                        Object.assign({ BusinessPartner: oCreated.BusinessPartner },
                            payload.to_BusinessPartnerRole.find((r) => r.BusinessPartnerRole === sRole)));
                    aChanges.push(`Role ${sRole} added`);
                    console.log(`[s4] CR ${cr.cr_id} — role ${sRole} was missing on BP ${oCreated.BusinessPartner}, added`);
                } catch (eRole) {
                    warnings.push(`Role ${sRole} could not be added to the new Business Partner: ${eRole.message}`);
                }
            }
        } catch (eRead) {
            warnings.push(`The roles of the new Business Partner could not be checked: ${extractS4Error(eRead)}`);
        }
    }

    // Same here: what cannot be added is reported, the BP stays created.
    const oAfterRunner = createStepRunner(s4);
    await postRowsAfter(s4, oAfterRunner, oCreated.BusinessPartner, after, oModel, warnings, true);

    return { bpNumber: oCreated.BusinessPartner, warnings, changes: aChanges.concat(oAfterRunner.done) };
}

/**
 * Applies a CHANGE or EXTEND change request to an EXISTING Business
 * Partner in S/4HANA (the BP number is the CR's reference_object_no).
 *
 * Reads the BP's current data first and then, per segment, updates what
 * differs and creates what is missing:
 *   general data             PATCH A_BusinessPartner
 *   roles                    POST  …/to_BusinessPartnerRole (new roles only)
 *   address + phone/e-mail   PATCH the existing standard address, or POST one
 *   tax / ID / industry /    PATCH the matching row, POST otherwise
 *   bank
 *   customer company code /  PATCH the matching row, POST otherwise
 *   sales area               (= extending the customer)
 *   supplier company code /  same, on the supplier side
 *   purchasing org
 *   partner functions / tax  PATCH the matching row, POST otherwise
 *   classification / dunning (CHILD_SEGMENTS, below the rows above)
 *   / withholding tax
 * Values the CR doesn't carry are left untouched in S/4 — nothing is ever
 * cleared or removed by an update.
 *
 * @param {object} cr  CRHeader row
 * @returns {Promise<{bpNumber: string, warnings: string[], changes: string[]}>}
 */
async function updateBusinessPartner(cr) {
    const sBp = cr.reference_object_no;
    if (!sBp) {
        throw new Error(`CR ${cr.cr_id} has no Business Partner number (reference_object_no) to update.`);
    }

    const s4 = await connectS4();
    let oBp = await readBusinessPartner(sBp, BP_EXPAND_FULL);

    const oData = await loadCrData(cr);
    logFieldMappings(oData, `posting to S/4HANA (update BP ${sBp})`, oBp.BusinessPartnerCategory);
    const { payload, warnings, after } = buildBusinessPartnerPayload(Object.assign(oData, {
        mode: 'update',
        categoryCode: oBp.BusinessPartnerCategory
    }));
    const oModel = await loadS4Model(s4);
    keepKnownProps(payload, 'A_BusinessPartner', oModel, warnings);
    // readBusinessPartner above has learnt which navigations S/4 lacks
    dropUnsupportedNavs(payload, warnings);
    logPayload(cr, `update BP ${sBp}`, payload);

    const oRunner = createStepRunner(s4);
    const sBpPath = keyPath('A_BusinessPartner', { BusinessPartner: sBp });
    const withBp = (oRow) => Object.assign({ BusinessPartner: sBp }, oRow);

    // ── General data ─────────────────────────────────────────────────────
    await patchChanges(oRunner, 'Update general data', payload, oBp, sBpPath);

    // ── Roles — first, because adding FLCU01/FLVN01 is what creates the
    //    customer/supplier that company, sales and purchasing data need ──
    let bRoleAdded = false;
    for (const oRole of (payload.to_BusinessPartnerRole || [])) {
        const oHaveRole = asArray(oBp.to_BusinessPartnerRole).find((r) => r.BusinessPartnerRole === oRole.BusinessPartnerRole);
        if (!oHaveRole && cr.request_type === 'CHANGE') {
            // a change never adds a role to the BP, that is what Extend BP is for
            console.log(`[s4] CR ${cr.cr_id} is a change request: role ${oRole.BusinessPartnerRole} is not on BP ${sBp} and is not added`);
        } else if (!oHaveRole) {
            await oRunner.post(`Add role ${oRole.BusinessPartnerRole}`, `${sBpPath}/to_BusinessPartnerRole`, withBp(oRole));
            bRoleAdded = true;
        } else {
            await patchChanges(oRunner, `Update role ${oRole.BusinessPartnerRole}`, oRole, oHaveRole,
                keyPath('A_BusinessPartnerRole', { BusinessPartner: sBp, BusinessPartnerRole: oRole.BusinessPartnerRole }));
        }
    }

    // ── Address + communication ──────────────────────────────────────────
    const oWantAddress = (payload.to_BusinessPartnerAddress || [])[0];
    if (oWantAddress) {
        const oAddress = asArray(oBp.to_BusinessPartnerAddress)[0];
        if (!oAddress) {
            await oRunner.post('Add address', `${sBpPath}/to_BusinessPartnerAddress`, withBp(oWantAddress));
        } else {
            const sAddressPath = keyPath('A_BusinessPartnerAddress', { BusinessPartner: sBp, AddressID: oAddress.AddressID });
            await patchChanges(oRunner, 'Update address', oWantAddress, oAddress, sAddressPath);

            const mComm = {
                to_PhoneNumber      : ['A_AddressPhoneNumber', 'phone number'],
                to_MobilePhoneNumber: ['A_AddressPhoneNumber', 'mobile number'],
                to_FaxNumber        : ['A_AddressFaxNumber', 'fax number'],
                to_EmailAddress     : ['A_AddressEmailAddress', 'e-mail address']
            };
            for (const sNav of Object.keys(mComm)) {
                const oWant = (oWantAddress[sNav] || [])[0];
                if (!oWant) { continue; }
                const oHave = asArray(oAddress[sNav])[0];
                const [sSet, sLabel] = mComm[sNav];
                if (!oHave) {
                    await oRunner.post(`Add ${sLabel}`, `${sAddressPath}/${sNav}`, oWant);
                } else {
                    await patchChanges(oRunner, `Update ${sLabel}`, oWant, oHave,
                        keyPath(sSet, { AddressID: oHave.AddressID, Person: oHave.Person || '', OrdinalNumber: oHave.OrdinalNumber }));
                }
            }
        }
    }

    // ── Tax numbers — one per tax category ───────────────────────────────
    for (const oWant of (payload.to_BusinessPartnerTax || [])) {
        const oHave = asArray(oBp.to_BusinessPartnerTax).find((t) => t.BPTaxType === oWant.BPTaxType);
        if (!oHave) {
            await oRunner.post(`Add tax number ${oWant.BPTaxType}`, `${sBpPath}/to_BusinessPartnerTax`, withBp(oWant));
        } else {
            await patchChanges(oRunner, `Update tax number ${oWant.BPTaxType}`, oWant, oHave,
                keyPath('A_BusinessPartnerTaxNumber', { BusinessPartner: sBp, BPTaxType: oWant.BPTaxType }));
        }
    }

    // ── Identification numbers — matched on type + number ───────────────
    for (const oWant of (payload.to_BuPaIdentification || [])) {
        const oHave = asArray(oBp.to_BuPaIdentification).find((i) =>
            i.BPIdentificationType === oWant.BPIdentificationType &&
            i.BPIdentificationNumber === oWant.BPIdentificationNumber);
        const sLabel = `identification ${oWant.BPIdentificationType} ${oWant.BPIdentificationNumber}`;
        if (!oHave) {
            await oRunner.post(`Add ${sLabel}`, `${sBpPath}/to_BuPaIdentification`, withBp(oWant));
        } else {
            await patchChanges(oRunner, `Update ${sLabel}`, oWant, oHave,
                keyPath('A_BuPaIdentification', {
                    BusinessPartner: sBp,
                    BPIdentificationType: oWant.BPIdentificationType,
                    BPIdentificationNumber: oWant.BPIdentificationNumber
                }));
        }
    }

    // ── Industries — matched on system type + sector ─────────────────────
    for (const oWant of (payload.to_BuPaIndustry || [])) {
        const oHave = asArray(oBp.to_BuPaIndustry).find((i) =>
            i.IndustrySystemType === oWant.IndustrySystemType && i.IndustrySector === oWant.IndustrySector);
        const sLabel = `industry ${oWant.IndustrySystemType}/${oWant.IndustrySector}`;
        if (!oHave) {
            await oRunner.post(`Add ${sLabel}`, `${sBpPath}/to_BuPaIndustry`, withBp(oWant));
        } else {
            await patchChanges(oRunner, `Update ${sLabel}`, oWant, oHave,
                keyPath('A_BuPaIndustry', {
                    IndustrySector: oWant.IndustrySector,
                    IndustrySystemType: oWant.IndustrySystemType,
                    BusinessPartner: sBp
                }));
        }
    }

    // ── Bank details — matched on IBAN, or bank country + key + account ──
    const aHaveBanks = asArray(oBp.to_BusinessPartnerBank);
    let iNextBankId = aHaveBanks.reduce((iMax, b) => Math.max(iMax, parseInt(b.BankIdentification, 10) || 0), 0) + 1;
    for (const oWant of (payload.to_BusinessPartnerBank || [])) {
        const oHave = aHaveBanks.find((b) =>
            (oWant.IBAN && b.IBAN === oWant.IBAN) ||
            (b.BankCountryKey === oWant.BankCountryKey && b.BankNumber === oWant.BankNumber &&
                String(b.BankAccount || '') === String(oWant.BankAccount || '')));
        if (!oHave) {
            const sBankId = String(iNextBankId++).padStart(4, '0');
            await oRunner.post(`Add bank ${oWant.BankNumber || oWant.IBAN}`, `${sBpPath}/to_BusinessPartnerBank`,
                withBp(Object.assign({ BankIdentification: sBankId }, oWant)));
        } else {
            await patchChanges(oRunner, `Update bank ${oHave.BankIdentification}`, oWant, oHave,
                keyPath('A_BusinessPartnerBank', { BusinessPartner: sBp, BankIdentification: oHave.BankIdentification }));
        }
    }

    // ── Customer / supplier data ─────────────────────────────────────────
    // A role added above has just created the customer/supplier in S/4 —
    // re-read so its number is known.
    if (bRoleAdded && ((payload.to_Customer && !oBp.to_Customer) || (payload.to_Supplier && !oBp.to_Supplier))) {
        const oFresh = await readBusinessPartner(sBp, BP_EXPAND_CUSTOMER_SUPPLIER);
        oBp = Object.assign({}, oBp, { to_Customer: oFresh.to_Customer, to_Supplier: oFresh.to_Supplier });
    }

    // Partner functions, tax classification, dunning, withholding tax: what S/4 has
    // of them is only read when the request carries such rows.
    const mChildDefs = { customer: childNavsOf('customer', payload.to_Customer), supplier: childNavsOf('supplier', payload.to_Supplier) };
    const aChildExpand = mChildDefs.customer.map((o) => `to_Customer/${o.parentNav}/${o.nav}`)
        .concat(mChildDefs.supplier.map((o) => `to_Supplier/${o.parentNav}/${o.nav}`));
    let oBpChildren = {};
    if (aChildExpand.length) {
        oBpChildren = await readBusinessPartner(sBp, aChildExpand.join(','));
        ['customer', 'supplier'].forEach((sSide) => {
            mChildDefs[sSide] = mChildDefs[sSide].filter((o) => {
                if (!UNSUPPORTED_NAVS.has(o.nav)) { return true; }
                warnings.push(`${o.segment} data was not sent — this S/4HANA system's API_BUSINESS_PARTNER does not support it.`);
                asArray(payload[sSide === 'customer' ? 'to_Customer' : 'to_Supplier'][o.parentNav]).forEach((oRow) => { delete oRow[o.nav]; });
                return false;
            });
        });
    }
    const childRowsOf = (sPartnerNav, sParentNav) => asArray(oBpChildren[sPartnerNav] && oBpChildren[sPartnerNav][sParentNav]);
    const defsFor = (sSide, sParentNav) => mChildDefs[sSide].filter((o) => o.parentNav === sParentNav);

    const sDoneSoFar = () => (oRunner.done.length ? ` Already done in S/4HANA: ${oRunner.done.join('; ')}` : '');

    if (payload.to_Customer) {
        const oCustomer = oBp.to_Customer;
        if (!oCustomer || !oCustomer.Customer) {
            throw new Error(
                `Business Partner ${sBp} has no customer in S/4HANA — the request needs a customer role ` +
                `(e.g. FLCU01) to add company code or sales area data.${sDoneSoFar()}`
            );
        }
        const sCustomer = oCustomer.Customer;
        const sCustomerPath = keyPath('A_Customer', { Customer: sCustomer });

        // Customer-level fields, e.g. the linked vendor (Supplier)
        await patchChanges(oRunner, `Update customer ${sCustomer}`, payload.to_Customer, oCustomer, sCustomerPath);

        for (const oWant of (payload.to_Customer.to_CustomerCompany || [])) {
            const oHave = asArray(oCustomer.to_CustomerCompany).find((c) => c.CompanyCode === oWant.CompanyCode);
            if (!oHave) {
                await oRunner.post(`Extend customer to company code ${oWant.CompanyCode}`,
                    `${sCustomerPath}/to_CustomerCompany`, Object.assign({ Customer: sCustomer }, oWant));
            } else {
                await patchChanges(oRunner, `Update customer company code ${oWant.CompanyCode}`, oWant, oHave,
                    keyPath('A_CustomerCompany', { Customer: sCustomer, CompanyCode: oWant.CompanyCode }));
                await upsertChildRows(oRunner, defsFor('customer', 'to_CustomerCompany'), 'A_CustomerCompany',
                    { Customer: sCustomer, CompanyCode: oWant.CompanyCode }, oWant, childRowsOf('to_Customer', 'to_CustomerCompany'));
            }
        }

        for (const oWant of (payload.to_Customer.to_CustomerSalesArea || [])) {
            const oHave = asArray(oCustomer.to_CustomerSalesArea).find((s) =>
                s.SalesOrganization === oWant.SalesOrganization &&
                s.DistributionChannel === oWant.DistributionChannel &&
                s.Division === oWant.Division);
            const sArea = `${oWant.SalesOrganization}/${oWant.DistributionChannel}/${oWant.Division}`;
            if (!oHave) {
                // A new sales area needs its mandatory partner functions (SP, BP, PY, SH);
                // their partner is this customer itself.
                const aPf = oWant.to_PartnerFunction = asArray(oWant.to_PartnerFunction);
                OWN_PARTNER_FUNCTIONS_ON_CREATE.forEach((sFn) => {
                    if (!aPf.some((o) => String(o.PartnerFunction || '').toUpperCase() === sFn)) {
                        aPf.push({ PartnerFunction: sFn, BPCustomerNumber: sCustomer });
                    }
                });
                await oRunner.post(`Extend customer to sales area ${sArea}`,
                    `${sCustomerPath}/to_CustomerSalesArea`, Object.assign({ Customer: sCustomer }, numberPartners(oWant)));
            } else {
                await patchChanges(oRunner, `Update customer sales area ${sArea}`, oWant, oHave,
                    keyPath('A_CustomerSalesArea', {
                        Customer: sCustomer,
                        SalesOrganization: oWant.SalesOrganization,
                        DistributionChannel: oWant.DistributionChannel,
                        Division: oWant.Division
                    }));
                await upsertChildRows(oRunner, defsFor('customer', 'to_CustomerSalesArea'), 'A_CustomerSalesArea', {
                    Customer: sCustomer,
                    SalesOrganization: oWant.SalesOrganization,
                    DistributionChannel: oWant.DistributionChannel,
                    Division: oWant.Division
                }, oWant, childRowsOf('to_Customer', 'to_CustomerSalesArea'));
            }
        }
    }

    if (payload.to_Supplier) {
        const oSupplier = oBp.to_Supplier;
        if (!oSupplier || !oSupplier.Supplier) {
            throw new Error(
                `Business Partner ${sBp} has no supplier in S/4HANA — the request needs a supplier role ` +
                `(e.g. FLVN01) to add company code or purchasing data.${sDoneSoFar()}`
            );
        }
        const sSupplier = oSupplier.Supplier;
        const sSupplierPath = keyPath('A_Supplier', { Supplier: sSupplier });

        // Supplier-level fields, e.g. the linked customer (Customer)
        await patchChanges(oRunner, `Update supplier ${sSupplier}`, payload.to_Supplier, oSupplier, sSupplierPath);

        for (const oWant of (payload.to_Supplier.to_SupplierCompany || [])) {
            const oHave = asArray(oSupplier.to_SupplierCompany).find((c) => c.CompanyCode === oWant.CompanyCode);
            if (!oHave) {
                await oRunner.post(`Extend supplier to company code ${oWant.CompanyCode}`,
                    `${sSupplierPath}/to_SupplierCompany`, Object.assign({ Supplier: sSupplier }, oWant));
            } else {
                await patchChanges(oRunner, `Update supplier company code ${oWant.CompanyCode}`, oWant, oHave,
                    keyPath('A_SupplierCompany', { Supplier: sSupplier, CompanyCode: oWant.CompanyCode }));
                await upsertChildRows(oRunner, defsFor('supplier', 'to_SupplierCompany'), 'A_SupplierCompany',
                    { Supplier: sSupplier, CompanyCode: oWant.CompanyCode }, oWant, childRowsOf('to_Supplier', 'to_SupplierCompany'));
            }
        }

        for (const oWant of (payload.to_Supplier.to_SupplierPurchasingOrg || [])) {
            const oHave = asArray(oSupplier.to_SupplierPurchasingOrg).find((p) =>
                p.PurchasingOrganization === oWant.PurchasingOrganization);
            if (!oHave) {
                await oRunner.post(`Extend supplier to purchasing org ${oWant.PurchasingOrganization}`,
                    `${sSupplierPath}/to_SupplierPurchasingOrg`, Object.assign({ Supplier: sSupplier }, numberPartners(oWant)));
            } else {
                await patchChanges(oRunner, `Update supplier purchasing org ${oWant.PurchasingOrganization}`, oWant, oHave,
                    keyPath('A_SupplierPurchasingOrg', { Supplier: sSupplier, PurchasingOrganization: oWant.PurchasingOrganization }));
                await upsertChildRows(oRunner, defsFor('supplier', 'to_SupplierPurchasingOrg'), 'A_SupplierPurchasingOrg',
                    { Supplier: sSupplier, PurchasingOrganization: oWant.PurchasingOrganization }, oWant,
                    childRowsOf('to_Supplier', 'to_SupplierPurchasingOrg'));
            }
        }
    }

    // ── Texts, unloading points, home page, contacts … ───────────────────
    await postRowsAfter(s4, oRunner, sBp, after, oModel, warnings, false);

    if (!oRunner.done.length) {
        warnings.push(`Business Partner ${sBp} already had every value in the request — nothing was changed in S/4HANA.`);
    }
    if (warnings.length) {
        console.warn(`[s4] CR ${cr.cr_id} — update warnings:`, warnings);
    }

    console.log(`[s4] CR ${cr.cr_id} — Business Partner ${sBp} updated in S/4HANA:`, oRunner.done);
    return { bpNumber: sBp, warnings, changes: oRunner.done };
}

/**
 * "Deletes" the Business Partner of a DELETE change request.
 *
 * API_BUSINESS_PARTNER cannot physically delete a Business Partner — in
 * S/4 that only happens through archiving (SARA, archiving object
 * CA_BUPA), which picks up BPs that carry the archiving flag. So this sets
 * exactly what the deletion flag in transaction BP sets:
 *   A_BusinessPartner.IsMarkedForArchiving = true
 *   A_Customer.DeletionIndicator           = true  (if the BP is a customer)
 *   A_Supplier.DeletionIndicator           = true  (if the BP is a supplier)
 *
 * @param {object} cr  CRHeader row
 * @returns {Promise<{bpNumber: string, warnings: string[], changes: string[]}>}
 */
async function markBusinessPartnerForDeletion(cr) {
    const sBp = cr.reference_object_no;
    if (!sBp) {
        throw new Error(`CR ${cr.cr_id} has no Business Partner number (reference_object_no) to delete.`);
    }

    const s4 = await connectS4();
    const oBp = await readBusinessPartner(sBp, 'to_Customer,to_Supplier');
    const oRunner = createStepRunner(s4);
    const aWarnings = [];

    if (oBp.IsMarkedForArchiving === true) {
        aWarnings.push(`Business Partner ${sBp} was already marked for deletion.`);
    } else {
        await oRunner.patch('Mark Business Partner for deletion', oBp,
            keyPath('A_BusinessPartner', { BusinessPartner: sBp }), { IsMarkedForArchiving: true });
    }

    const oCustomer = oBp.to_Customer;
    if (oCustomer && oCustomer.Customer && oCustomer.DeletionIndicator !== true) {
        await oRunner.patch(`Mark customer ${oCustomer.Customer} for deletion`, oCustomer,
            keyPath('A_Customer', { Customer: oCustomer.Customer }), { DeletionIndicator: true });
    }

    const oSupplier = oBp.to_Supplier;
    if (oSupplier && oSupplier.Supplier && oSupplier.DeletionIndicator !== true) {
        await oRunner.patch(`Mark supplier ${oSupplier.Supplier} for deletion`, oSupplier,
            keyPath('A_Supplier', { Supplier: oSupplier.Supplier }), { DeletionIndicator: true });
    }

    console.log(`[s4] CR ${cr.cr_id} — Business Partner ${sBp} marked for deletion in S/4HANA:`, oRunner.done);
    return { bpNumber: sBp, warnings: aWarnings, changes: oRunner.done };
}

// =============================================================================
//  BP SEARCH / DISPLAY  (Create BP screen, EXTEND / CHANGE / DELETE mode)
// =============================================================================

// Search results are capped — the dialog is a picker, not a report.
const SEARCH_TOP = 50;
// Country lives on the address, and OData V2 cannot filter a BP on a
// property of an expanded collection — so a country search reads more BPs
// and filters them here.
const SEARCH_TOP_WITH_COUNTRY = 200;

// OData V2 string literal: quotes doubled, then URL-encoded with the rest
// of the $filter.
function odataString(sValue) {
    return `'${String(sValue).replace(/'/g, "''")}'`;
}

/**
 * Searches Business Partners in S/4HANA.
 *
 * query matches the BP number exactly, or appears in the full name (as
 * typed — Gateway's substringof is case-sensitive) or in search term 1
 * (upper-cased, as S/4 stores it). BPs marked for deletion are left out.
 *
 * @param {object} oCriteria
 * @param {string} [oCriteria.query]
 * @param {string} [oCriteria.country]   ISO country of the BP's address
 * @param {string} [oCriteria.category]  BPCategory.category_id (Person, Organization, Group)
 * @returns {Promise<object[]>} rows shaped like ExistingBPResult in mdm-service.cds
 */
async function searchBusinessPartners(oCriteria) {
    const sQuery    = String((oCriteria && oCriteria.query) || '').trim();
    const sCountry  = String((oCriteria && oCriteria.country) || '').trim().toUpperCase();
    const sCategory = String((oCriteria && oCriteria.category) || '').trim();

    const aFilter = ['IsMarkedForArchiving eq false'];
    if (sCategory) {
        const sCode = BP_CATEGORY[sCategory.toUpperCase()];
        if (!sCode) { return []; }
        aFilter.push(`BusinessPartnerCategory eq ${odataString(sCode)}`);
    }
    if (sQuery) {
        aFilter.push('(' + [
            `BusinessPartner eq ${odataString(sQuery)}`,
            `substringof(${odataString(sQuery)},BusinessPartnerFullName)`,
            `substringof(${odataString(sQuery.toUpperCase())},SearchTerm1)`
        ].join(' or ') + ')');
    }

    const sSelect = [
        'BusinessPartner', 'BusinessPartnerFullName', 'BusinessPartnerName',
        'BusinessPartnerCategory', 'BusinessPartnerGrouping', 'BusinessPartnerIsBlocked',
        'to_BusinessPartnerAddress/Country', 'to_BusinessPartnerAddress/CityName'
    ].join(',');
    const iTop = sCountry ? SEARCH_TOP_WITH_COUNTRY : SEARCH_TOP;
    const sPath = '/A_BusinessPartner' +
        `?$filter=${encodeURIComponent(aFilter.join(' and '))}` +
        `&$select=${sSelect}&$expand=to_BusinessPartnerAddress` +
        `&$orderby=BusinessPartner&$top=${iTop}`;

    const s4 = await connectS4();
    const aBps = asArray(await sendToS4(s4, { method: 'GET', path: sPath }));
    const toAccountGroupId = await loadGroupingMapper();

    return aBps
        .map((oBp) => {
            const oAddress = asArray(oBp.to_BusinessPartnerAddress)[0] || {};
            return {
                bp_number    : oBp.BusinessPartner,
                name         : oBp.BusinessPartnerFullName || oBp.BusinessPartnerName || oBp.BusinessPartner,
                category     : BP_CATEGORY_ID[oBp.BusinessPartnerCategory] || oBp.BusinessPartnerCategory || '',
                account_group: toAccountGroupId(oBp.BusinessPartnerGrouping),
                country      : oAddress.Country || '',
                city         : oAddress.CityName || '',
                status       : oBp.BusinessPartnerIsBlocked ? 'Blocked' : 'Active'
            };
        })
        .filter((oRow) => !sCountry || oRow.country === sCountry)
        .slice(0, SEARCH_TOP);
}

// Every child entity a BP's general (non role-instance) data lives in —
// read to pre-fill the Create BP form when an existing BP is changed.
const BP_EXPAND_GENERAL = [
    'to_BusinessPartnerRole',
    'to_BusinessPartnerAddress/to_PhoneNumber',
    'to_BusinessPartnerAddress/to_MobilePhoneNumber',
    'to_BusinessPartnerAddress/to_FaxNumber',
    'to_BusinessPartnerAddress/to_EmailAddress',
    'to_BusinessPartnerTax',
    'to_BusinessPartnerBank',
    'to_BuPaIdentification',
    'to_BuPaIndustry'
].join(',');

// S/4 rows of the multi-row general segments — one per tax number,
// identification, industry or bank account.
const GENERAL_ROWS = {
    tax     : (oBp) => asArray(oBp.to_BusinessPartnerTax),
    ident   : (oBp) => asArray(oBp.to_BuPaIdentification),
    industry: (oBp) => asArray(oBp.to_BuPaIndustry),
    bank    : (oBp) => asArray(oBp.to_BusinessPartnerBank)
};

// The S/4 row a single-row segment's properties are read from.
function singleRow(oBp, sSegment) {
    const oAddress = asArray(oBp.to_BusinessPartnerAddress)[0] || {};
    switch (sSegment) {
        case 'header' : return oBp;
        case 'address': return oAddress;
        case 'phone'  : return asArray(oAddress.to_PhoneNumber)[0] || {};
        case 'mobile' : return asArray(oAddress.to_MobilePhoneNumber)[0] || {};
        case 'fax'    : return asArray(oAddress.to_FaxNumber)[0] || {};
        case 'email'  : return asArray(oAddress.to_EmailAddress)[0] || {};
        case 'customerGeneral': return oBp.to_Customer || {};
        case 'supplierGeneral': return oBp.to_Supplier || {};
        default       : return {};
    }
}

// Edm.DateTime as S/4 / CAP hand it over ("/Date(ms)/", ISO string or a
// Date) → the YYYY-MM-DD the portal's date pickers use (see toV2Date).
function fromV2Date(vValue) {
    if (vValue instanceof Date) {
        return Number.isNaN(vValue.getTime()) ? '' : vValue.toISOString().slice(0, 10);
    }
    const sValue = String(vValue);
    const aMs = /\/Date\((-?\d+)/.exec(sValue);
    if (aMs) { return new Date(Number(aMs[1])).toISOString().slice(0, 10); }
    const aIso = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(sValue);
    return aIso ? `${aIso[1]}-${aIso[2]}-${aIso[3]}` : '';
}

// One S/4 property value → what the form shows. Flags become booleans
// (CheckBox binding) — grid cells turn them into 'X' / '' themselves.
function fromS4Value(oRow, sProp, sType) {
    let vValue = oRow ? oRow[sProp] : undefined;
    // Tax numbers over 20 characters live in the long field (see step 5
    // of buildBusinessPartnerPayload).
    if (sProp === 'BPTaxNumber' && !vValue && oRow) { vValue = oRow.BPTaxLongNumber; }
    if (sType === 'flag' || sType === 'xflag') { return vValue === true || (vValue !== false && vValue !== null && vValue !== undefined && toFlag(vValue)); }
    if (vValue === null || vValue === undefined) { return ''; }
    if (sType === 'date' || sType === 'offset') { return fromV2Date(vValue); }
    return String(vValue);
}

/**
 * The general data of an existing BP as Create BP form values — the
 * reverse of buildBusinessPartnerPayload, through the same mappings.
 *
 * S/4 properties are found by technical_name, but the result is keyed by
 * field_id (BPF001 …) because that is what the form is keyed by.
 *
 *   values: { <field_id>: value }               plain fields
 *   grids : { <field_id>: [{ <column>: value }] } grid fields, one row per
 *                                                 S/4 row of the segment
 *
 * Company code, sales area and purchasing data (role-instance segments)
 * are not included — readBPRoleInstances supplies those per role.
 * Fields that resolve to nothing in S/4 are left out, so the form keeps
 * them blank.
 */
async function mapBusinessPartnerToFieldValues(oBp) {
    const aAllFields = await SELECT.from('mdm.portal.FieldMaster')
        .columns('field_id', 'technical_name', 'source_table', 'source_field', 'grid', 'active');
    const aFields = aAllFields.filter((oField) => oField.active);
    const aColumns = await SELECT.from('mdm.portal.GridColumn')
        .columns('field_field_id', 'column_name', 'source_table', 'source_field');

    const mMappings = await loadApiMappings();
    if (!mMappings.size) { console.warn('[s4] No API mappings maintained — the fields of an existing Business Partner stay empty.'); }

    const sCategory = oBp.BusinessPartnerCategory;
    const sCountry = singleRow(oBp, 'address').Country || '';
    const aTaxRows = GENERAL_ROWS.tax(oBp);
    const isGeneral = (aTarget) => aTarget &&
        (SINGLE_ROW_SEGMENTS.includes(aTarget[0]) || GENERAL_ROWS[aTarget[0]] ||
            aTarget[0] === 'kna1Tax' || aTarget[0] === 'partnerLink');

    // Role fields without a Field Master record (e.g. NAME1, CITY) still
    // resolve through their own name when posted, if it is mapped — so they're
    // pre-filled the same way. An inactive field uses its own record, so its
    // source table still counts and the value lands under its field_id.
    const oKnown = new Set(aFields.map((oField) => oField.technical_name));
    const mFieldByName = new Map(aAllFields.map((oField) => [oField.technical_name, oField]));
    const aPlainFields = aFields.filter((oField) => !oField.grid).concat(
        Array.from(mMappings.keys())
            .filter((sKey) => !sKey.includes('.') && !oKnown.has(sKey))
            .map((sKey) => mFieldByName.get(sKey) || { field_id: sKey, technical_name: sKey, unregistered: true })
    );

    const mValues = {};
    aPlainFields.forEach((oField) => {
        const aTarget = resolveTarget(oField.unregistered ? undefined : oField,
            { field_field_id: oField.field_id }, sCategory, mMappings);
        if (!isGeneral(aTarget)) { return; }

        let vValue;
        if (aTarget[0] === 'partnerLink') {
            // the linked vendor of the customer, else the linked customer of the supplier
            vValue = fromS4Value(oBp.to_Customer, 'Supplier') || fromS4Value(oBp.to_Supplier, 'Customer');
        } else if (aTarget[0] === 'kna1Tax') {
            const oTax = aTaxRows.find((t) => t.BPTaxType === `${sCountry}${aTarget[1]}`);
            vValue = fromS4Value(oTax, 'BPTaxNumber');
        } else if (GENERAL_ROWS[aTarget[0]]) {
            // A plain field on a multi-row segment shows the first row.
            vValue = fromS4Value(GENERAL_ROWS[aTarget[0]](oBp)[0], aTarget[1], aTarget[2]);
        } else {
            vValue = fromS4Value(singleRow(oBp, aTarget[0]), aTarget[1], aTarget[2]);
        }
        if (vValue !== '' && vValue !== false) { mValues[oField.field_id] = vValue; }
    });

    const mGrids = {};
    aFields.filter((oField) => oField.grid).forEach((oField) => {
        const aCols = aColumns
            .filter((oCol) => oCol.field_field_id === oField.field_id)
            .map((oCol) => ({
                name  : oCol.column_name,
                target: resolveTarget(oCol, { field_field_id: oField.field_id, column_name: oCol.column_name }, sCategory, mMappings, oField.technical_name)
            }))
            .filter((oCol) => oCol.target && GENERAL_ROWS[oCol.target[0]]);
        if (!aCols.length) { return; }

        // All columns of one grid describe the same S/4 segment (a bank
        // grid, a tax grid …) — the first mapped column decides which.
        const sSegment = aCols[0].target[0];
        const aRows = GENERAL_ROWS[sSegment](oBp).map((oRow) => {
            const oGridRow = {};
            aCols.filter((oCol) => oCol.target[0] === sSegment).forEach((oCol) => {
                const vValue = fromS4Value(oRow, oCol.target[1], oCol.target[2]);
                oGridRow[oCol.name] = typeof vValue === 'boolean' ? (vValue ? 'X' : '') : vValue;
            });
            return oGridRow;
        });
        if (aRows.length) { mGrids[oField.field_id] = aRows; }
    });

    return { values: mValues, grids: mGrids };
}

/**
 * General data of one Business Partner, used to pre-fill the Create BP
 * form when an existing BP is extended or changed.
 *
 * @returns {Promise<object>} shaped like GetExistingBPData's result in mdm-service.cds
 */
async function readBusinessPartnerSummary(sBpNumber) {
    const oBp = await readBusinessPartner(sBpNumber, BP_EXPAND_GENERAL);
    const toAccountGroupId = await loadGroupingMapper();
    const toRoleId = await loadRoleMapper();

    // NAME1/NAME2 mean different properties per category — same mapping
    // the payload builder uses, read in the other direction.
    const aNameProps = NAME_BY_CATEGORY[oBp.BusinessPartnerCategory] || [];
    const oAddress = asArray(oBp.to_BusinessPartnerAddress)[0] || {};
    const oPhone = asArray(oAddress.to_PhoneNumber)[0] || {};
    const oEmail = asArray(oAddress.to_EmailAddress)[0] || {};

    return {
        bp_number     : oBp.BusinessPartner,
        name          : (aNameProps[0] && oBp[aNameProps[0]]) || oBp.BusinessPartnerFullName || oBp.BusinessPartner,
        name2         : (aNameProps[1] && oBp[aNameProps[1]]) || '',
        category      : BP_CATEGORY_ID[oBp.BusinessPartnerCategory] || oBp.BusinessPartnerCategory || '',
        account_group : toAccountGroupId(oBp.BusinessPartnerGrouping),
        country       : oAddress.Country || '',
        city          : oAddress.CityName || '',
        street        : oAddress.StreetName || '',
        telephone     : oPhone.PhoneNumber || '',
        email         : oEmail.EmailAddress || '',
        existing_roles: Array.from(new Set(asArray(oBp.to_BusinessPartnerRole).map((r) => toRoleId(r.BusinessPartnerRole)))),
        field_values  : JSON.stringify(await mapBusinessPartnerToFieldValues(oBp))
    };
}

// The S/4 properties that identify one instance of a role-instance segment
// — e.g. a sales area is sales org + distribution channel + division.
const INSTANCE_KEY = {
    company   : ['CompanyCode'],
    sales     : ['SalesOrganization', 'DistributionChannel', 'Division'],
    purchasing: ['PurchasingOrganization']
};

// S/4 rows of one role-instance segment on the customer or supplier side.
const SEGMENT_ROWS = {
    customer: { company: (c) => c.to_CustomerCompany, sales: (c) => c.to_CustomerSalesArea },
    supplier: { company: (s) => s.to_SupplierCompany, purchasing: (s) => s.to_SupplierPurchasingOrg }
};

/**
 * The combinations an existing Business Partner is already extended to for
 * one role — one instance per company code, sales area or purchasing org
 * in S/4HANA, with the role's portal fields filled from that S/4 row.
 *
 * Which S/4 segment(s) a role covers is derived from the role's own fields
 * (BPRoleField + BPRolePrereqField) through the mappings, so a role whose
 * fields include VKORG lists sales areas, one with BUKRS company codes.
 *
 * @returns {Promise<object[]>} shaped like BPRoleInstanceResult in mdm-service.cds
 */
async function readBPRoleInstances(sBpNumber, sRoleId) {
    const oRole = await SELECT.one.from('mdm.portal.BPRole').where({ role_id: sRoleId });
    const aRoleFields = await SELECT.from('mdm.portal.BPRoleField').columns('field_field_id').where({ role_role_id: sRoleId });
    const aPrereqFields = await SELECT.from('mdm.portal.BPRolePrereqField').columns('field_field_id').where({ role_role_id: sRoleId });
    const aFieldIds = Array.from(new Set(aPrereqFields.concat(aRoleFields).map((f) => f.field_field_id).filter(Boolean)));
    if (!aFieldIds.length) { return []; }

    const aFieldMaster = await SELECT.from('mdm.portal.FieldMaster').where({ field_id: { in: aFieldIds } });
    const mFieldMeta = {};
    aFieldMaster.forEach((f) => { mFieldMeta[f.field_id] = f; });
    const mMappings = await loadApiMappings();

    const oBp = await readBusinessPartner(sBpNumber, BP_EXPAND_CUSTOMER_SUPPLIER);
    const sSide = sideOfRole(sRoleId, oRole ? { [sRoleId]: oRole } : {}, null);
    const oPartner = sSide === 'supplier' ? oBp.to_Supplier : oBp.to_Customer;
    if (!oPartner) { return []; }

    // field_id → S/4 property (found by technical_name), grouped by the
    // segment it belongs to; the results below stay keyed by field_id
    const mSegmentFields = {};
    aFieldIds.forEach((sFieldId) => {
        const aTarget = resolveTarget(mFieldMeta[sFieldId], { field_field_id: sFieldId }, oBp.BusinessPartnerCategory, mMappings);
        if (!aTarget || !SEGMENT_ROWS[sSide][aTarget[0]] || (aTarget[3] && aTarget[3] !== sSide)) { return; }
        (mSegmentFields[aTarget[0]] = mSegmentFields[aTarget[0]] || []).push({ fieldId: sFieldId, prop: aTarget[1] });
    });

    const aInstances = [];
    Object.keys(mSegmentFields).forEach((sSegment) => {
        const aFields = mSegmentFields[sSegment];
        // A role that captures none of the segment's key fields (e.g. only
        // a currency) cannot tell its instances apart — not listed.
        if (!aFields.some((f) => INSTANCE_KEY[sSegment].includes(f.prop))) { return; }
        asArray(SEGMENT_ROWS[sSide][sSegment](oPartner)).forEach((oRow) => {
            const mValues = {};
            aFields.forEach((f) => {
                const vValue = oRow[f.prop];
                mValues[f.fieldId] = vValue === null || vValue === undefined ? '' : String(vValue);
            });
            const mKeys = {};
            aFields.filter((f) => INSTANCE_KEY[sSegment].includes(f.prop))
                .forEach((f) => { mKeys[f.fieldId] = mValues[f.fieldId]; });

            aInstances.push({
                instance_no : aInstances.length + 1,
                key_label   : INSTANCE_KEY[sSegment].map((sProp) => oRow[sProp] || '—').join(' / '),
                key_values  : JSON.stringify(mKeys),
                field_values: JSON.stringify(mValues)
            });
        });
    });
    return aInstances;
}

module.exports = {
    createBusinessPartner,
    updateBusinessPartner,
    markBusinessPartnerForDeletion,
    readBusinessPartner,
    searchBusinessPartners,
    readBusinessPartnerSummary,
    readBPRoleInstances,
    buildBusinessPartnerPayload,
    extractS4Error,
    findUnmappedFields,
    indexApiMappings,
    logRequestMappings,
    resolveTarget
 };
