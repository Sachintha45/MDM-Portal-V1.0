'use strict';
/**
 * Screen Setup > API Mappings: which S/4HANA API_BUSINESS_PARTNER property a
 * portal field is sent to (mdm.portal.APIFieldMapping).
 *
 * APIFieldList          the API field list for the download: every saved mapping,
 *                       else the built-in suggestion (SUGGESTED_FIELDS below),
 *                       plus API properties not mapped yet.
 * UploadAPIMappings     the edited list back. Delta: updates and adds mappings. Full: the
 *                       file replaces the saved mappings (same mapping IDs where the key
 *                       is the same; the others are deleted).
 * APIMappingFieldNames  the field names a mapping may use (Maintain Fields).
 * SaveAPIMapping        detail page: field name of one mapping.
 *
 * A mapping may have no field name yet (API property not mapped to a field): the
 * upload saves such rows, the field is picked later on the detail page.
 *
 * The key of the list is API Name (api_entity) + API Segment + API Property (rowKey).
 * API Name is saved exactly as uploaded, the portal has no API names of its own; where a value goes in the S/4 request is decided by segment and property.
 * mapping_id is only the internal key of the table (detail page, Change History) and
 * not part of the Excel file.
 *
 * Every create / change / delete is written to the Change History (AuditLog).
 * The integration service uses the saved mappings when a request is posted to S/4
 * and when an existing BP is read (resolveTarget). A field without a saved, active
 * mapping is not sent.
 */
const cds = require('@sap/cds');
const { SEGMENTS, CATALOG, findSegment, propertyType } = require('./bp-api-segments');

const T = 'mdm.portal.APIFieldMapping';
const text = (s) => String(s === null || s === undefined ? '' : s).trim();

// The segments a mapping may use are the S/4 entities of bp-api-segments.js
// (A_BusinessPartnerAddress …). The short codes of earlier files (address …) mean the
// same segment: segName is its one name, used in every comparison.
const segName = (s) => { const o = findSegment(s); return o ? o.name : text(s); };
const segCode = (s) => { const o = findSegment(s); return o ? o.code : text(s); };
const SEGMENT_POS = new Map(SEGMENTS.map((o, i) => [o.name, i]));
const segPos = (s) => (SEGMENT_POS.has(segName(s)) ? SEGMENT_POS.get(segName(s)) : 999);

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
    ['purchasing', 'PurchasingIsBlockedForSupplier', 'LFM1.SPERM', 'flag'],
    // Partner functions of a sales area (customer role) / purchasing org (supplier role)
    ['partnerFunction', 'PartnerFunction', 'PARVW'],
    ['partnerFunction', 'BPCustomerNumber', 'KTONR'],          // customer side: the partner
    ['partnerFunction', 'ReferenceSupplier', 'LIFN2'],         // supplier side: the partner
    ['partnerFunction', 'CustomerPartnerDescription', 'KNREF'],
    ['partnerFunction', 'DefaultPartner', 'DEFPA', 'flag'],
    ['partnerFunction', 'PartnerCounter', 'PARZA'],
    ['partnerFunction', 'SupplierSubrange', 'LTSNR'],
    ['partnerFunction', 'Plant', 'WYT3.WERKS'],
    // Customer tax classification of a sales area (KNVI)
    ['salesTax', 'DepartureCountry', 'ALAND'],
    ['salesTax', 'CustomerTaxCategory', 'TATYP'],
    ['salesTax', 'CustomerTaxClassification', 'TAXKD'],
    // Dunning data of a company code (KNB5 / LFB5)
    ['dunning', 'DunningArea', 'MABER'],
    ['dunning', 'DunningProcedure', 'MAHNA'],
    ['dunning', 'DunningBlock', 'MANSP'],
    ['dunning', 'DunningRecipient', 'KNRMA'],
    ['dunning', 'DunningLevel', 'MAHNS_SCR'],
    ['dunning', 'DunningClerk', 'KNB5.BUSAB'],
    ['dunning', 'LastDunnedOn', 'MADAT_SCR', 'date'],
    ['dunning', 'LegDunningProcedureOn', 'GMVDT_SCR', 'date'],
    // Withholding tax of a company code (KNBW / LFBW)
    ['withholdingTax', 'WithholdingTaxType', 'WITHT'],
    ['withholdingTax', 'WithholdingTaxCode', 'WT_WITHCD'],
    ['withholdingTax', 'WithholdingTaxNumber', 'WT_WTSTCD'],
    ['withholdingTax', 'WithholdingTaxAgent', 'WT_AGENT', 'flag'],              // customer side only
    ['withholdingTax', 'ObligationDateBegin', 'WT_AGTDF_SCR', 'date'],          // customer side only
    ['withholdingTax', 'ObligationDateEnd', 'WT_AGTDT_SCR', 'date'],            // customer side only
    ['withholdingTax', 'IsWithholdingTaxSubject', 'WT_SUBJCT', 'flag'],         // supplier side only
    ['withholdingTax', 'RecipientType', 'QSREC'],                               // supplier side only
    ['withholdingTax', 'WithholdingTaxCertificate', 'WT_EXNR'],
    ['withholdingTax', 'WithholdingTaxExmptPercent', 'WT_EXRT'],
    ['withholdingTax', 'ExemptionDateBegin', 'WT_EXDF', 'date'],
    ['withholdingTax', 'ExemptionDateEnd', 'WT_EXDT', 'date'],
    ['withholdingTax', 'ExemptionReason', 'WT_WTEXRS']
];

// the built-in suggestions as mapping rows
const builtIn = () => Object.keys(SUGGESTED_FIELDS).map((sName) => {
    const a = SUGGESTED_FIELDS[sName];
    return { field_name: sName, segment: a[0], api_property: a[1] === undefined ? '' : String(a[1]),
             value_type: a[2] || '' };
});

// the place in the S/4 request a mapping sends to
const targetKey = (m) => `${segName(m.segment)}|${m.api_property || ''}`;
// the key of a mapping in the list: API Name (upper / lower case is the same) + target
const rowKey = (m) => `${text(m.api_entity).toUpperCase()}|${targetKey(m)}`;
// the key as shown in messages
const keyText = (m) => [m.api_entity, m.segment, m.api_property].filter(Boolean).join(' / ');

// Value type of a mapping (how the value is converted for S/4: null = text, date,
// flag). Not maintained by the user: known API properties have their type in the
// lists above, for any other the data type of the mapped field decides.
const TYPE_OF_PROPERTY = new Map(MORE_API_FIELDS.map((a) => [targetKey({ segment: a[0], api_property: a[1] }), a[3] || null])
    .concat(builtIn().map((m) => [targetKey(m), m.value_type || null])));
const TYPE_OF_DATA = { DATE: 'date', BOOLEAN: 'flag' };
const valueTypeOf = (m, oName) => {
    const sKnown = propertyType(m.segment, m.api_property);
    if (sKnown !== undefined) { return sKnown || null; }
    const sKey = targetKey(m);
    return TYPE_OF_PROPERTY.has(sKey) ? TYPE_OF_PROPERTY.get(sKey) : (oName && TYPE_OF_DATA[oName.data_type]) || null;
};
const sortRows = (a) => a.sort((x, y) =>
    (segPos(x.segment) - segPos(y.segment)) ||
    (x.api_property || '').localeCompare(y.api_property || '') ||
    (x.api_entity || '').localeCompare(y.api_entity || '') ||
    (x.field_name || '').localeCompare(y.field_name || ''));

// ── Mapping IDs: AM0001, AM0002 … (highest number in the table + 1) ────
const ID_PREFIX = 'AM';
const ID_RE = /^AM(\d+)$/;
const idNumber = (s) => { const m = ID_RE.exec(s || ''); return m ? parseInt(m[1], 10) : 0; };
const formatId = (n) => ID_PREFIX + String(n).padStart(4, '0');

// ── Change History (AuditLog, entity APIFieldMapping, key = mapping_id) ──
// Keys of the snapshot are the labels shown on the Change History tab.
const snapshot = (m) => (m ? {
    'Technical Field Name': m.field_name || '', 'API Name': m.api_entity || '', 'API Segment': m.segment,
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
    // a grid column is mapped as "<grid technical name>.<column name>", e.g. BANKD.BANKN
    const mTech = new Map(aF.map((f) => [f.field_id, text(f.technical_name).toUpperCase()]));
    aG.forEach((g) => {
        const sGrid = mTech.get(g.field_field_id);
        if (sGrid) { add(`${sGrid}.${text(g.column_name).toUpperCase()}`, `${g.field_field_id} / ${g.column_name}`, g); }
    });
    return mNames;
}

// "<grid technical name>.<column name>" of every grid column of an active grid field
async function gridColumnNames() {
    const aF = await SELECT.from('mdm.portal.FieldMaster').columns('field_id', 'technical_name', 'active');
    const aG = await SELECT.from('mdm.portal.GridColumn').columns('field_field_id', 'column_name');
    const mTech = new Map(aF.filter((f) => f.active !== false).map((f) => [f.field_id, text(f.technical_name).toUpperCase()]));
    const mOut = new Map();
    aG.forEach((g) => {
        const sGrid = mTech.get(g.field_field_id);
        if (sGrid) { mOut.set(`${sGrid}.${text(g.column_name).toUpperCase()}`, g.field_field_id); }
    });
    return mOut;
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
    const mGridCols = await gridColumnNames();      // BANKD.BANKN: offered in the picker too
    return Array.from(mNames.values())
        .sort((a, b) => a.field_name.localeCompare(b.field_name))
        .map((o) => {
            const f = mOwn.get(o.field_name);
            return { field_name: o.field_name, field_ids: f ? f.field_id : o.refs.join(', '),
                description: f ? text(f.description) : o.description, selectable: !!f || mGridCols.has(o.field_name) };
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
        field_name: m.field_name || '', api_entity: m.api_entity || '', segment: segName(m.segment),
        api_property: m.api_property || '', suggested_name: ''
    }));
    const oTaken = new Set(aRows.map(targetKey));
    const oNames = new Set(aRows.map((r) => r.field_name).filter(Boolean));
    // the API catalogue: built-in targets the saved list dropped, then more API properties
    const aKnown = builtIn().concat(MORE_API_FIELDS.map((a) => ({ field_name: a[2], segment: a[0], api_property: a[1] })));
    // … and every other property of the S/4 API that the portal does not fill itself.
    // Dunning, withholding tax and partner functions are one segment each for customer
    // and supplier: the usual field name is found by the short code.
    const mUsual = new Map(aKnown.map((m) => [`${segCode(m.segment)}|${m.api_property}`, m.field_name]));
    const isOld = (m) => (findSegment(m.segment) || {}).old;
    const aMore = (bSaved ? aKnown : aKnown.slice(builtIn().length)).filter((m) => !isOld(m));
    SEGMENTS.forEach((o) => Object.keys(CATALOG[o.name] || {}).filter((s) => !(o.given || []).includes(s)).forEach((s) => {
        aMore.push({ field_name: mUsual.get(`${o.code}|${s}`) || '', segment: o.name, api_property: s });
    }));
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
        aRows.push({ field_name: '', api_entity: '', segment: segName(m.segment), api_property: m.api_property,
            suggested_name: oNames.has(m.field_name) ? '' : m.field_name });
    });
    return sortRows(aRows);
}

const notAField = (sName) => `Technical Field Name "${sName}" is not a field in Maintain Fields. ` +
    'Use the technical name (or source field) of a screen field or grid column, optionally with its source table in front (KNVV.WAERS).';

// Delta: a row updates the saved mapping of its key with the filled cells (an empty cell keeps
// the saved value) or adds a new one; saved mappings that are not in the file stay as they are.
// Full: a row rewrites the saved mapping of its key (an empty cell clears the value), and the
// saved mappings that are not in the file are deleted - only when the whole file is free of
// errors (a row with a typo must not delete the mapping it was meant for).
// Rows with an error are left out and reported, the others are saved.
async function uploadAPIMappings(req) {
    const rows = req.data.rows || [];
    if (!rows.length) { return req.reject(400, 'The file contains no rows.'); }
    const bFull = text(req.data.mode).toUpperCase() === 'FULL';

    const aOld = await SELECT.from(T);
    const mOldById = new Map(aOld.map((m) => [m.mapping_id, m]));
    const mFieldNames = await screenFieldNames();

    // ── 1. check every row ──────────────────────────────────────────────
    const errors = [];
    let aPlan = [];                // { row, id, mapping }
    const mNameRow = new Map();    // field_name → row
    const mKeys = new Map();       // rowKey of the good rows so far → all of them have a field name
    const oFileKeys = new Set();   // rowKey of every row, also of those with an error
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
        const sSeg = findSegment(sSegIn) && segCode(sSegIn);
        if (!sSegIn) { err('API Segment is required.'); }
        else if (!sSeg) { err(`Unknown API Segment "${sSegIn}". Use the segment names of Download API Field List (A_BusinessPartner, A_BusinessPartnerAddress …).`); }
        // API Name is taken over as it is in the file
        const sEntity = text(r.api_entity);
        if (sEntity.length > 80) { err(`API Name "${sEntity}" is longer than 80 characters.`); }

        const sProp = text(r.api_property);
        if (sSeg === 'partnerLink') {
            if (sProp) { err(`API Segment ${segName(sSeg)} takes no API Property (leave it empty).`); }
        } else if (sSeg === 'name') {
            if (!/^[1-4]$/.test(sProp)) { err(`API Segment ${segName(sSeg)}: API Property must be the name number 1-4.`); }
        } else if (sSeg === 'kna1Tax') {
            if (!/^[0-5]$/.test(sProp)) { err(`API Segment ${segName(sSeg)}: API Property must be the tax number digit 0-5.`); }
        } else if (sSeg && !sProp) { err('API Property is required.'); }
        else if (sProp && !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(sProp)) { err(`API Property "${sProp}" is not a valid property name.`); }

        if (sName && mNameRow.has(sName)) { err(`Technical Field Name "${sName}" is already in row ${mNameRow.get(sName)} — a field maps to one API property only.`); }
        const oKey = { api_entity: sEntity, segment: segName(sSegIn), api_property: sProp };
        const sKey = rowKey(oKey);
        if (sSeg) { oFileKeys.add(sKey); }
        // Several fields may go to the same API property (BIRTHDT and GBDAT): the filled
        // one is sent. A second row without a field has no meaning.
        if (sSeg && mKeys.has(sKey) && !(sName && mKeys.get(sKey))) {
            err(`${keyText(oKey)} is in the file more than once. Each of these rows needs its own Technical Field Name, else keep one row.`);
        }
        if (errors.length > iBefore) { return; }
        mKeys.set(sKey, !!sName);
        if (sName) { mNameRow.set(sName, iRow); }
        const oMapping = { field_name: sName || null, api_entity: sEntity || null, segment: segName(sSegIn),
            api_property: sProp || null, active: true };
        oMapping.value_type = valueTypeOf(oMapping, mFieldNames.get(sName));
        aPlan.push({ row: iRow, id: '', mapping: oMapping });
    });
    if (!aPlan.length && !errors.length) { return req.reject(400, 'The file contains no API mappings. Nothing was saved.'); }

    // ── 2. which saved mapping each row updates ─────────────────────────
    // The saved mapping with the same key: first the one with the same field name, then
    // the rows left over take the ones left over (one without a field name first).
    const oUsed = new Set();
    const take = (p, aSame) => {
        const aFree = aSame.filter((m) => !oUsed.has(m.mapping_id));
        const o = aFree.find((m) => (m.field_name || null) === p.mapping.field_name) || aFree.find((m) => !m.field_name) || aFree[0];
        if (o) { p.id = o.mapping_id; oUsed.add(o.mapping_id); }
    };
    const mOldByKey = new Map();
    aOld.forEach((m) => { mOldByKey.set(rowKey(m), (mOldByKey.get(rowKey(m)) || []).concat(m)); });
    const sameKey = (p) => mOldByKey.get(rowKey(p.mapping)) || [];
    aPlan.forEach((p) => take(p, sameKey(p).filter((m) => (m.field_name || null) === p.mapping.field_name)));
    aPlan.filter((p) => !p.id).forEach((p) => take(p, sameKey(p)));
    // Only the API Name was changed in the file: the saved mapping of the same segment
    // and property whose own key is not in the file any more. It keeps its ID and
    // Change History. Everything else is a new mapping.
    const sameTarget = (p) => aOld.filter((m) => targetKey(m) === targetKey(p.mapping) && !oFileKeys.has(rowKey(m)));
    aPlan.filter((p) => !p.id).forEach((p) => take(p, sameTarget(p).filter((m) => (m.field_name || null) === p.mapping.field_name)));
    aPlan.filter((p) => !p.id).forEach((p) => take(p, sameTarget(p)));
    // Full without errors: every saved mapping that no row takes is deleted
    const bRemove = bFull && !errors.length;
    // A field maps to one API property: a row cannot take a field name that a saved mapping
    // outside the file still has. Leaving such a row out keeps its own saved mapping too,
    // so this is repeated until nothing clashes.
    for (let bAgain = !bRemove; bAgain;) {
        bAgain = false;
        const oClaimed = new Set(aPlan.map((p) => p.id).filter(Boolean));
        const mKept = new Map(aOld.filter((m) => m.field_name && !oClaimed.has(m.mapping_id))
            .map((m) => [m.field_name.toUpperCase(), m]));
        const aClash = aPlan.filter((p) => p.mapping.field_name && mKept.has(p.mapping.field_name));
        if (aClash.length) {
            aClash.forEach((p) => {
                const m = mKept.get(p.mapping.field_name);
                errors.push({ row: p.row, message: `Technical Field Name "${p.mapping.field_name}" is still used by the saved mapping of ` +
                    `${keyText(m)} (${m.mapping_id}). Clear it there first, or put that row in the file without the field name.` });
            });
            aPlan = aPlan.filter((p) => !aClash.includes(p));
            bAgain = true;
        }
    }
    // Delta: empty cells keep the saved value. A saved field name only goes when another row
    // of the file takes it over. Full: the file is taken as it is.
    const oTaken = new Set(aPlan.map((p) => p.mapping.field_name).filter(Boolean));
    aPlan.filter((p) => p.id && !bFull).forEach((p) => {
        const o = mOldById.get(p.id), m = p.mapping;
        if (!m.api_entity) { m.api_entity = o.api_entity || null; }
        const sOld = text(o.field_name).toUpperCase();
        if (!m.field_name && sOld && !oTaken.has(sOld)) { m.field_name = o.field_name; m.value_type = o.value_type || null; }
    });
    errors.sort((a, b) => a.row - b.row);
    const iBad = new Set(errors.map((e) => e.row)).size;
    if (!aPlan.length) {
        return { success: false, errors, created: 0, updated: 0, unchanged: 0, skipped, deleted: 0, kept: [],
            message: `Nothing was saved: all ${iBad} row(s) of the file have errors.` };
    }

    // ── 3. save (one transaction) ───────────────────────────────────────
    const oClaimed = new Set(aPlan.map((p) => p.id).filter(Boolean));
    const aGone = bRemove ? aOld.filter((m) => !oClaimed.has(m.mapping_id)) : [];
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
            (o.api_entity || null) === m.api_entity) { unchanged++; continue; }
        await UPDATE(T).set(m).where({ mapping_id: p.id });
        // nothing to show when only the value type was corrected by the server
        if (JSON.stringify(snapshot(o)) !== JSON.stringify(snapshot(m))) { await audit(req, p.id, 'UPDATE', snapshot(o), snapshot(m)); }
        updated++;
    }

    const iEmpty = aPlan.filter((p) => !p.mapping.field_name).length;
    const sMsg = `API mappings saved: ${created} new, ${updated} changed, ${unchanged} unchanged` +
        (bRemove ? `, ${aGone.length} deleted (not in the file)` : '') +
        (iEmpty ? `; ${iEmpty} without a Technical Field Name` : '') + '.' +
        (iBad ? ` ${iBad} row(s) with errors were not saved.` : '') +
        (bFull && !bRemove ? ' Full Upload: nothing was deleted because the file has errors.' : '');
    console.log(`[UploadAPIMappings] ${sMsg}`);
    return { success: !errors.length, message: sMsg, created, updated, unchanged, skipped, deleted: aGone.length, kept: [], errors };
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
        const oOther = await SELECT.one.from(T).columns('mapping_id', 'api_entity', 'segment', 'api_property')
            .where({ field_name: sName, mapping_id: { '!=': sId } });
        if (oOther) {
            return req.reject(400, `Technical Field Name "${sName}" is already used for ` +
                `${keyText(oOther)} (${oOther.mapping_id}).`);
        }
    }

    if ((o.field_name || '') === sName) { return { mapping_id: sId }; }
    await UPDATE(T).set({ field_name: sName || null, value_type: valueTypeOf(o, mFieldNames.get(sName)), active: true }).where({ mapping_id: sId });
    await audit(req, sId, 'UPDATE', snapshot(o), snapshot(Object.assign({}, o, { field_name: sName })));
    return { mapping_id: sId };
}

// "Clear All": every saved mapping is deleted, each one written to the change history.
async function clearAPIMappings(req) {
    const aOld = await SELECT.from(T);
    if (aOld.length) {
        await DELETE.from(T);
        for (const m of aOld) { await audit(req, m.mapping_id, 'DELETE', snapshot(m), null); }
    }
    return {
        success: true, deleted: aOld.length,
        message: aOld.length
            ? `${aOld.length} API mapping(s) deleted. Upload the API mappings again before requests are sent to S/4HANA.`
            : 'There were no API mappings to delete.'
    };
}

module.exports = (srv) => {
    srv.on('APIFieldList', () => apiFieldList());
    srv.on('APIMappingFieldNames', () => apiMappingFieldNames());
    srv.on('UploadAPIMappings', uploadAPIMappings);
    srv.on('SaveAPIMapping', saveAPIMapping);
    srv.on('ClearAPIMappings', clearAPIMappings);
};
