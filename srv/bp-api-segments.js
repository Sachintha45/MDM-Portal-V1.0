'use strict';
/**
 * The API Segments of Screen Setup > API Mappings: every part of S/4HANA's
 * API_BUSINESS_PARTNER a portal field can be sent to.
 *
 * A segment has the name of its S/4 entity (A_BusinessPartnerAddress …) and a short code
 * the integration service works with (address …). In the mapping file both are accepted.
 *
 *   side   the segment only exists for a customer / supplier
 *   given  key properties set by the portal or S/4 from the request itself (BP number,
 *          address ID, company code of the parent row …); a field mapped to one is not sent
 *   after  entities that are not part of the create request: their rows are sent one by
 *          one when the Business Partner exists (postRowsAfter in integration-service.js)
 *     parent  the S/4 row they belong to
 *     nav     navigation property on the parent (the S/4 system's own API definition
 *             is asked first, this name is used when it could not be read)
 *     need    a row without one of these cannot be created
 *     match   further properties that tell existing rows apart (besides need)
 */
const CATALOG = require('./bp-api-catalog');

const ADDRESS_ROW = ['AddressID', 'Person', 'OrdinalNumber'];
const SALES_AREA = ['Customer', 'SalesOrganization', 'DistributionChannel', 'Division'];
const TEXT = ['Language', 'LongTextID'];

const SEGMENTS = [
    { name: 'A_BusinessPartner', code: 'header' },
    { name: 'A_BusinessPartner (name by BP category)', code: 'name' },
    { name: 'A_BusinessPartnerAddress', code: 'address', given: ['BusinessPartner', 'AddressID'] },
    { name: 'A_BPAddrDepdntIntlLocNumber', code: 'addressLocation', given: ['BusinessPartner', 'AddressID'],
        after: { parent: 'address', nav: 'to_BPAddrDepdntIntlLocNumber', need: [] } },
    { name: 'A_BuPaAddressUsage', code: 'addressUsage', given: ['BusinessPartner', 'AddressID'],
        after: { parent: 'address', nav: 'to_AddressUsage', need: ['AddressUsage'] } },
    { name: 'A_AddressPhoneNumber', code: 'phone', given: ADDRESS_ROW },
    { name: 'A_AddressPhoneNumber (mobile)', code: 'mobile', given: ADDRESS_ROW },
    { name: 'A_AddressFaxNumber', code: 'fax', given: ADDRESS_ROW },
    { name: 'A_AddressEmailAddress', code: 'email', given: ADDRESS_ROW },
    { name: 'A_AddressHomePageURL', code: 'homePage', given: ADDRESS_ROW,
        after: { parent: 'address', nav: 'to_URLAddress', need: ['WebsiteURL'], match: [], matchNeed: false } },
    { name: 'A_BusinessPartnerRole', code: 'role', given: ['BusinessPartner', 'BusinessPartnerRole'] },
    { name: 'A_BusinessPartnerTaxNumber', code: 'tax', given: ['BusinessPartner'] },
    { name: 'A_BusinessPartnerTaxNumber (category from country)', code: 'kna1Tax' },
    { name: 'A_BusPartAddrDepdntTaxNmbr', code: 'addressTax', given: ['BusinessPartner'],
        after: { parent: 'bp', nav: 'to_BusPartAddrDepdntTaxNmbr', need: ['BPTaxType'], match: ['AddressID'] } },
    { name: 'A_BuPaIdentification', code: 'ident', given: ['BusinessPartner'] },
    { name: 'A_BuPaIndustry', code: 'industry', given: ['BusinessPartner'] },
    { name: 'A_BusinessPartnerBank', code: 'bank', given: ['BusinessPartner'] },
    { name: 'A_BusinessPartnerContact', code: 'contact', given: ['BusinessPartnerCompany', 'RelationshipNumber'],
        after: { parent: 'bp', nav: 'to_BusinessPartnerContact', need: ['BusinessPartnerPerson'] } },
    { name: 'A_BPContactToAddress', code: 'contactAddress', given: ['BusinessPartnerCompany', 'RelationshipNumber', 'Person'],
        after: { parent: 'contact', nav: 'to_ContactAddress', need: [] } },
    { name: 'A_BPContactToFuncAndDept', code: 'contactFunction', given: ['BusinessPartnerCompany', 'RelationshipNumber'],
        after: { parent: 'contact', nav: 'to_ContactRelationship', need: [] } },
    { name: 'A_Customer', code: 'customerGeneral', given: ['Customer'] },
    { name: 'A_CustomerText', code: 'customerText', side: 'customer', given: ['Customer'],
        after: { parent: 'customer', nav: 'to_CustomerText', need: TEXT } },
    { name: 'A_CustAddrDepdntExtIdentifier', code: 'customerAddressId', side: 'customer', given: ['Customer'],
        after: { parent: 'customer', nav: 'to_CustAddrDepdntExtIdentifier', need: ['CustomerExternalRefID'], match: ['AddressID'], matchNeed: false } },
    { name: 'A_CustAddrDepdntInformation', code: 'customerAddress', side: 'customer', given: ['Customer'],
        after: { parent: 'customer', nav: 'to_CustAddrDepdntInformation', need: [], match: ['AddressID'] } },
    { name: 'A_CustomerTaxGrouping', code: 'taxGrouping', side: 'customer', given: ['Customer'],
        after: { parent: 'customer', nav: 'to_CustomerTaxGrouping', need: ['CustomerTaxGroupingCode'] } },
    { name: 'A_CustomerUnloadingPoint', code: 'unloadingPoint', side: 'customer', given: ['Customer'],
        after: { parent: 'customer', nav: 'to_CustomerUnloadingPoint', need: ['UnloadingPointName'] } },
    { name: 'A_CustUnldgPtAddrDepdntInfo', code: 'unloadingPointAddress', side: 'customer', given: ['Customer'],
        after: { parent: 'customer', nav: 'to_CustUnldgPtAddrDepdntInfo', need: ['UnloadingPointName'], match: ['AddressID'] } },
    { name: 'A_Supplier', code: 'supplierGeneral', given: ['Supplier'] },
    { name: 'A_SupplierText', code: 'supplierText', side: 'supplier', given: ['Supplier'],
        after: { parent: 'supplier', nav: 'to_SupplierText', need: TEXT } },
    { name: 'A_Customer.Supplier / A_Supplier.Customer', code: 'partnerLink' },
    { name: 'A_CustomerCompany / A_SupplierCompany', code: 'company' },
    { name: 'A_CustomerCompany', code: 'company', side: 'customer', given: ['Customer'] },
    { name: 'A_CustomerCompanyText', code: 'customerCompanyText', side: 'customer', given: ['Customer', 'CompanyCode'],
        after: { parent: 'company', nav: 'to_CompanyText', need: TEXT } },
    { name: 'A_CustomerDunning', code: 'dunning', side: 'customer', given: ['Customer', 'CompanyCode'] },
    { name: 'A_CustomerWithHoldingTax', code: 'withholdingTax', side: 'customer', given: ['Customer', 'CompanyCode'] },
    { name: 'A_SupplierCompany', code: 'company', side: 'supplier', given: ['Supplier'] },
    { name: 'A_SupplierCompanyText', code: 'supplierCompanyText', side: 'supplier', given: ['Supplier', 'CompanyCode'],
        after: { parent: 'company', nav: 'to_CompanyText', need: TEXT } },
    { name: 'A_SupplierDunning', code: 'dunning', side: 'supplier', given: ['Supplier', 'CompanyCode'] },
    { name: 'A_SupplierWithHoldingTax', code: 'withholdingTax', side: 'supplier', given: ['Supplier', 'CompanyCode'] },
    { name: 'A_CustomerSalesArea', code: 'sales', given: ['Customer'] },
    { name: 'A_CustomerSalesAreaTax', code: 'salesTax', given: SALES_AREA },
    { name: 'A_CustomerSalesAreaText', code: 'salesText', side: 'customer', given: SALES_AREA,
        after: { parent: 'sales', nav: 'to_SalesAreaText', need: TEXT } },
    { name: 'A_CustSalesPartnerFunc', code: 'partnerFunction', side: 'customer', given: SALES_AREA },
    { name: 'A_CustSlsAreaAddrDepdntInfo', code: 'salesAddress', side: 'customer', given: SALES_AREA,
        after: { parent: 'sales', nav: 'to_SlsAreaAddrDepdntInfo', need: [], match: ['AddressID'] } },
    { name: 'A_CustSlsAreaAddrDepdntTaxInfo', code: 'salesAddressTax', side: 'customer', given: SALES_AREA,
        after: { parent: 'sales', nav: 'to_SlsAreaAddrDepdntTax', need: ['DepartureCountry', 'CustomerTaxCategory'], match: ['AddressID'] } },
    { name: 'A_SupplierPurchasingOrg', code: 'purchasing', given: ['Supplier'] },
    { name: 'A_SupplierPurchasingOrgText', code: 'purchasingText', side: 'supplier', given: ['Supplier', 'PurchasingOrganization'],
        after: { parent: 'purchasing', nav: 'to_PurchasingOrgText', need: TEXT } },
    { name: 'A_SupplierPartnerFunc', code: 'partnerFunction', side: 'supplier', given: ['Supplier', 'PurchasingOrganization'] },
    // Segments of earlier mapping files, for both sides: the role of the value decides
    { name: 'partnerFunction', code: 'partnerFunction', old: true },
    { name: 'dunning', code: 'dunning', old: true },
    { name: 'withholdingTax', code: 'withholdingTax', old: true }
];

const norm = (s) => String(s === null || s === undefined ? '' : s).toUpperCase().replace(/\s/g, '');
const mByName = new Map();
SEGMENTS.forEach((o) => { mByName.set(norm(o.name), o); });
// the short codes; a code of several segments means the one for both sides, which is listed first
SEGMENTS.forEach((o) => { if (!mByName.has(norm(o.code))) { mByName.set(norm(o.code), o); } });

/** The segment with this name or short code, undefined when there is none. */
const findSegment = (s) => mByName.get(norm(s));

/** Value type the API expects for a property; undefined when the property is not in the catalogue. */
function propertyType(sSegment, sProperty) {
    const o = findSegment(sSegment);
    const mProps = o && CATALOG[o.name];
    return mProps ? mProps[sProperty] : undefined;
}

module.exports = { SEGMENTS, CATALOG, findSegment, propertyType };
