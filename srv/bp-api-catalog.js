'use strict';
/**
 * The properties of S/4HANA's API_BUSINESS_PARTNER per API Segment, with the value type
 * the API expects. Taken from the "API Property Reference" sheet of the API mapping file
 * (docs/API_Field_Mappings_Latest_1.xlsx). Add a property here when S/4HANA gets a new one.
 *
 *   ''       text               'date'    Edm.DateTime        'flag'   Edm.Boolean
 *   'xflag'  text, "X" or empty  'offset'  Edm.DateTimeOffset  'time'   Edm.Time
 *   'int'    whole number       'decimal' Edm.Decimal
 */
module.exports = {
    'A_BusinessPartner': {
        AcademicTitle: '', AdditionalLastName: '', AuthorizationGroup: '', BirthDate: 'date', BusinessPartner: '',
        BusinessPartnerBirthDateStatus: '', BusinessPartnerBirthName: '', BusinessPartnerBirthplaceName: '',
        BusinessPartnerCategory: '', BusinessPartnerDeathDate: 'date', BusinessPartnerFullName: '',
        BusinessPartnerGrouping: '', BusinessPartnerIDByExtSystem: '', BusinessPartnerIsBlocked: 'flag',
        BusinessPartnerName: '', BusinessPartnerOccupation: '', BusinessPartnerPrintFormat: '',
        BusinessPartnerSupplementName: '', BusinessPartnerType: '', BusinessPartnerUUID: '', BusPartMaritalStatus: '',
        BusPartNationality: '', CorrespondenceLanguage: '', CreatedByUser: '', CreationDate: 'date',
        CreationTime: 'time', Customer: '', ETag: '', FirstName: '', FormOfAddress: '', GenderCodeName: '',
        GroupBusinessPartnerName1: '', GroupBusinessPartnerName2: '', IndependentAddressID: '', Industry: '',
        Initials: '', InternationalLocationNumber1: '', InternationalLocationNumber2: '',
        InternationalLocationNumber3: '', IsFemale: 'flag', IsMale: 'flag', IsMarkedForArchiving: 'flag',
        IsNaturalPerson: 'xflag', IsSexUnknown: 'flag', Language: '', LastChangeDate: 'date', LastChangedByUser: '',
        LastChangeTime: 'time', LastName: '', LastNamePrefix: '', LastNameSecondPrefix: '', LegalForm: '',
        MiddleName: '', NameCountry: '', NameFormat: '', NaturalPersonEmployerName: '', OrganizationBPName1: '',
        OrganizationBPName2: '', OrganizationBPName3: '', OrganizationBPName4: '', OrganizationFoundationDate: 'date',
        OrganizationLiquidationDate: 'date', PersonFullName: '', PersonNumber: '', SearchTerm1: '', SearchTerm2: '',
        Supplier: '', TradingPartner: ''
    },
    'A_BusinessPartnerAddress': {
        AdditionalStreetPrefixName: '', AdditionalStreetSuffixName: '', AddressID: '', AddressIDByExternalSystem: '',
        AddressTimeZone: '', AddressUUID: '', AuthorizationGroup: '', Building: '', BusinessPartner: '',
        CareOfName: '', CityCode: '', CityName: '', CompanyPostalCode: '', Country: '', County: '', CountyCode: '',
        DeliveryServiceNumber: '', DeliveryServiceTypeCode: '', District: '', Floor: '', FormOfAddress: '',
        FullName: '', HomeCityName: '', HouseNumber: '', HouseNumberSupplementText: '', Language: '', Person: '',
        POBox: '', POBoxDeviatingCityName: '', POBoxDeviatingCountry: '', POBoxDeviatingRegion: '',
        POBoxIsWithoutNumber: 'flag', POBoxLobbyName: '', POBoxPostalCode: '', PostalCode: '',
        PrfrdCommMediumType: '', Region: '', RoomNumber: '', StreetName: '', StreetPrefixName: '',
        StreetSuffixName: '', TaxJurisdiction: '', TownshipCode: '', TownshipName: '', TransportZone: '',
        ValidityEndDate: 'offset', ValidityStartDate: 'offset'
    },
    'A_BPAddrDepdntIntlLocNumber': {
        AddressID: '', BusinessPartner: '', InternationalLocationNumber1: '', InternationalLocationNumber2: '',
        InternationalLocationNumber3: ''
    },
    'A_BuPaAddressUsage': {
        AddressID: '', AddressUsage: '', AuthorizationGroup: '', BusinessPartner: '', StandardUsage: 'flag',
        ValidityEndDate: 'offset', ValidityStartDate: 'offset'
    },
    'A_AddressPhoneNumber': {
        AddressCommunicationRemarkText: '', AddressID: '', DestinationLocationCountry: '',
        InternationalPhoneNumber: '', IsDefaultPhoneNumber: 'flag', OrdinalNumber: '', Person: '', PhoneNumber: '',
        PhoneNumberExtension: '', PhoneNumberType: ''
    },
    'A_AddressPhoneNumber (mobile)': {
        DestinationLocationCountry: '', PhoneNumber: ''
    },
    'A_AddressFaxNumber': {
        AddressCommunicationRemarkText: '', AddressID: '', FaxCountry: '', FaxNumber: '', FaxNumberExtension: '',
        InternationalFaxNumber: '', IsDefaultFaxNumber: 'flag', OrdinalNumber: '', Person: ''
    },
    'A_AddressEmailAddress': {
        AddressCommunicationRemarkText: '', AddressID: '', EmailAddress: '', IsDefaultEmailAddress: 'flag',
        OrdinalNumber: '', Person: '', SearchEmailAddress: ''
    },
    'A_AddressHomePageURL': {
        AddressCommunicationRemarkText: '', AddressID: '', IsDefaultURLAddress: 'flag', OrdinalNumber: '', Person: '',
        SearchURLAddress: '', URLFieldLength: 'int', ValidityStartDate: 'date', WebsiteURL: ''
    },
    'A_BusinessPartnerRole': {
        AuthorizationGroup: '', BusinessPartner: '', BusinessPartnerRole: '', ValidFrom: 'offset', ValidTo: 'offset'
    },
    'A_BusinessPartnerTaxNumber': {
        AuthorizationGroup: '', BPTaxLongNumber: '', BPTaxNumber: '', BPTaxType: '', BusinessPartner: ''
    },
    'A_BusPartAddrDepdntTaxNmbr': {
        AddressID: '', AuthorizationGroup: '', BPTaxLongNumber: '', BPTaxNumber: '', BPTaxType: '',
        BusinessPartner: ''
    },
    'A_BuPaIdentification': {
        AuthorizationGroup: '', BPIdentificationEntryDate: 'date', BPIdentificationNumber: '',
        BPIdentificationType: '', BPIdnNmbrIssuingInstitute: '', BusinessPartner: '', Country: '', Region: '',
        ValidityEndDate: 'date', ValidityStartDate: 'date'
    },
    'A_BuPaIndustry': {
        BusinessPartner: '', IndustryKeyDescription: '', IndustrySector: '', IndustrySystemType: '',
        IsStandardIndustry: 'xflag'
    },
    'A_BusinessPartnerBank': {
        AuthorizationGroup: '', BankAccount: '', BankAccountHolderName: '', BankAccountName: '',
        BankAccountReferenceText: '', BankControlKey: '', BankCountryKey: '', BankIdentification: '', BankName: '',
        BankNumber: '', BusinessPartner: '', CityName: '', CollectionAuthInd: 'flag', IBAN: '',
        IBANValidityStartDate: 'date', SWIFTCode: '', ValidityEndDate: 'offset', ValidityStartDate: 'offset'
    },
    'A_BusinessPartnerContact': {
        BusinessPartnerCompany: '', BusinessPartnerPerson: '', IsStandardRelationship: 'flag',
        RelationshipCategory: '', RelationshipNumber: '', ValidityEndDate: 'date', ValidityStartDate: 'date'
    },
    'A_BPContactToAddress': {
        AdditionalStreetPrefixName: '', AdditionalStreetSuffixName: '', AddressID: '', AddressNumber: '',
        AddressRepresentationCode: '', AddressTimeZone: '', BusinessPartnerCompany: '', BusinessPartnerPerson: '',
        CareOfName: '', CityCode: '', CityName: '', CompanyPostalCode: '', ContactPersonBuilding: '',
        ContactPersonPrfrdCommMedium: '', ContactRelationshipDepartment: '', ContactRelationshipFunction: '',
        CorrespondenceShortName: '', Country: '', County: '', DeliveryServiceNumber: '', DeliveryServiceTypeCode: '',
        District: '', Floor: '', FormOfAddress: '', FullName: '', HomeCityName: '', HouseNumber: '',
        HouseNumberSupplementText: '', InhouseMail: '', Language: '', Person: '', POBox: '',
        POBoxDeviatingCityName: '', POBoxDeviatingCountry: '', POBoxDeviatingRegion: '', POBoxIsWithoutNumber: 'flag',
        POBoxLobbyName: '', POBoxPostalCode: '', PostalCode: '', PrfrdCommMediumType: '', Region: '',
        RelationshipNumber: '', RoomNumber: '', StreetName: '', StreetPrefixName: '', StreetSuffixName: '',
        TaxJurisdiction: '', TransportZone: '', ValidityEndDate: 'date'
    },
    'A_BPContactToFuncAndDept': {
        BusinessPartnerCompany: '', BusinessPartnerPerson: '', ContactPersonDepartment: '', ContactPersonFunction: '',
        EmailAddress: '', FaxNumber: '', FaxNumberExtension: '', PhoneNumber: '', PhoneNumberExtension: '',
        RelationshipCategory: '', RelationshipNumber: '', ValidityEndDate: 'date'
    },
    'A_Customer': {
        AuthorizationGroup: '', BillingIsBlockedForCustomer: '', CityCode: '', County: '', CreatedByUser: '',
        CreationDate: 'date', Customer: '', CustomerAccountGroup: '', CustomerClassification: '',
        CustomerCorporateGroup: '', CustomerFullName: '', CustomerName: '', DeletionIndicator: 'flag',
        DeliveryIsBlocked: '', ExpressTrainStationName: '', FiscalAddress: '', Industry: '', IndustryCode1: '',
        IndustryCode2: '', IndustryCode3: '', IndustryCode4: '', IndustryCode5: '', InternationalLocationNumber1: '',
        NFPartnerIsNaturalPerson: 'xflag', NielsenRegion: '', OrderIsBlockedForCustomer: '', PostingIsBlocked: 'flag',
        ResponsibleType: '', Supplier: '', TaxNumber1: '', TaxNumber2: '', TaxNumber3: '', TaxNumber4: '',
        TaxNumber5: '', TaxNumberType: '', TrainStationName: '', VATRegistration: ''
    },
    'A_CustomerText': {
        Customer: '', Language: '', LongText: '', LongTextID: ''
    },
    'A_CustAddrDepdntExtIdentifier': {
        AddressID: '', Customer: '', CustomerExternalRefID: ''
    },
    'A_CustAddrDepdntInformation': {
        AddressID: '', CityCode: '', County: '', Customer: '', ExpressTrainStationName: '', TrainStationName: ''
    },
    'A_CustomerTaxGrouping': {
        Customer: '', CustomerTaxGroupingCode: '', CustTaxGroupExemptionEndDate: 'date',
        CustTaxGroupExemptionRate: 'decimal', CustTaxGroupExemptionStartDate: 'date',
        CustTaxGroupSubjectedEndDate: 'date', CustTaxGroupSubjectedStartDate: 'date',
        CustTaxGrpExemptionCertificate: ''
    },
    'A_CustomerUnloadingPoint': {
        BPGoodsReceivingHoursCode: '', Customer: '', CustomerFactoryCalenderCode: '',
        FridayAfternoonClosingTime: 'time', FridayAfternoonOpeningTime: 'time', FridayMorningClosingTime: 'time',
        FridayMorningOpeningTime: 'time', IsDfltBPUnloadingPoint: 'flag', MondayAfternoonClosingTime: 'time',
        MondayAfternoonOpeningTime: 'time', MondayMorningClosingTime: 'time', MondayMorningOpeningTime: 'time',
        SaturdayAfternoonClosingTime: 'time', SaturdayAfternoonOpeningTime: 'time',
        SaturdayMorningClosingTime: 'time', SaturdayMorningOpeningTime: 'time', SundayAfternoonClosingTime: 'time',
        SundayAfternoonOpeningTime: 'time', SundayMorningClosingTime: 'time', SundayMorningOpeningTime: 'time',
        ThursdayAfternoonClosingTime: 'time', ThursdayAfternoonOpeningTime: 'time',
        ThursdayMorningClosingTime: 'time', ThursdayMorningOpeningTime: 'time', TuesdayAfternoonClosingTime: 'time',
        TuesdayAfternoonOpeningTime: 'time', TuesdayMorningClosingTime: 'time', TuesdayMorningOpeningTime: 'time',
        UnloadingPointName: '', WednesdayAfternoonClosingTime: 'time', WednesdayAfternoonOpeningTime: 'time',
        WednesdayMorningClosingTime: 'time', WednesdayMorningOpeningTime: 'time'
    },
    'A_CustUnldgPtAddrDepdntInfo': {
        AddressID: '', BPGoodsReceivingHoursCode: '', Customer: '', CustomerFactoryCalenderCode: '',
        FridayAfternoonClosingTime: 'time', FridayAfternoonOpeningTime: 'time', FridayMorningClosingTime: 'time',
        FridayMorningOpeningTime: 'time', IsDfltBPUnloadingPoint: 'flag', MondayAfternoonClosingTime: 'time',
        MondayAfternoonOpeningTime: 'time', MondayMorningClosingTime: 'time', MondayMorningOpeningTime: 'time',
        SaturdayAfternoonClosingTime: 'time', SaturdayAfternoonOpeningTime: 'time',
        SaturdayMorningClosingTime: 'time', SaturdayMorningOpeningTime: 'time', SundayAfternoonClosingTime: 'time',
        SundayAfternoonOpeningTime: 'time', SundayMorningClosingTime: 'time', SundayMorningOpeningTime: 'time',
        ThursdayAfternoonClosingTime: 'time', ThursdayAfternoonOpeningTime: 'time',
        ThursdayMorningClosingTime: 'time', ThursdayMorningOpeningTime: 'time', TuesdayAfternoonClosingTime: 'time',
        TuesdayAfternoonOpeningTime: 'time', TuesdayMorningClosingTime: 'time', TuesdayMorningOpeningTime: 'time',
        UnloadingPointName: '', WednesdayAfternoonClosingTime: 'time', WednesdayAfternoonOpeningTime: 'time',
        WednesdayMorningClosingTime: 'time', WednesdayMorningOpeningTime: 'time'
    },
    'A_Supplier': {
        AlternativePayeeAccountNumber: '', AuthorizationGroup: '', BirthDate: 'date', BR_TaxIsSplit: 'flag',
        ConcatenatedInternationalLocNo: '', CreatedByUser: '', CreationDate: 'date', Customer: '',
        DataExchangeInstructionKey: '', DeletionIndicator: 'flag', FiscalAddress: '', Industry: '',
        InternationalLocationNumber1: '', InternationalLocationNumber2: '', InternationalLocationNumber3: '',
        IsNaturalPerson: 'xflag', PaymentIsBlockedForSupplier: 'flag', PostingIsBlocked: 'flag',
        PurchasingIsBlocked: 'flag', ResponsibleType: '', SuplrProofOfDelivRlvtCode: '',
        SuplrQltyInProcmtCertfnValidTo: 'date', SuplrQualityManagementSystem: '', Supplier: '',
        SupplierAccountGroup: '', SupplierCorporateGroup: '', SupplierFullName: '', SupplierName: '',
        SupplierProcurementBlock: '', TaxNumber1: '', TaxNumber2: '', TaxNumber3: '', TaxNumber4: '', TaxNumber5: '',
        TaxNumberResponsible: '', TaxNumberType: '', VATRegistration: ''
    },
    'A_SupplierText': {
        Language: '', LongText: '', LongTextID: '', Supplier: ''
    },
    'A_CustomerCompany / A_SupplierCompany': {
        AccountingClerk: '', AccountingClerkFaxNumber: '', AccountingClerkPhoneNumber: '',
        AlternativePayerAccount: '', APARToleranceGroup: '', AuthorizationGroup: '', CashPlanningGroup: '',
        CompanyCode: '', DeletionIndicator: 'flag', HouseBank: '', InterestCalculationCode: '',
        InterestCalculationDate: 'date', IntrstCalcFrequencyInMonths: '', IsToBeLocallyProcessed: 'flag',
        ItemIsToBePaidSeparately: 'flag', LayoutSortingRule: '', PaymentBlockingReason: '', PaymentMethodsList: '',
        PaymentTerms: '', ReconciliationAccount: ''
    },
    'A_CustomerCompany': {
        AccountByCustomer: '', AccountingClerkInternetAddress: '', AlternativePayerAccount: '',
        CollectiveInvoiceVariant: '', Customer: '', CustomerAccountGroup: '', CustomerAccountNote: '',
        CustomerHeadOffice: '', CustomerSupplierClearingIsUsed: 'flag', KnownOrNegotiatedLeave: '',
        PaytAdviceIsSentbyEDI: 'flag', PhysicalInventoryBlockInd: 'flag', RecordPaymentHistoryIndicator: 'flag',
        UserAtCustomer: '', ValueAdjustmentKey: ''
    },
    'A_CustomerCompanyText': {
        CompanyCode: '', Customer: '', Language: '', LongText: '', LongTextID: ''
    },
    'A_CustomerDunning': {
        AuthorizationGroup: '', CompanyCode: '', Customer: '', CustomerAccountGroup: '', DunningArea: '',
        DunningBlock: '', DunningClerk: '', DunningLevel: '', DunningProcedure: '', DunningRecipient: '',
        LastDunnedOn: 'date', LegDunningProcedureOn: 'date'
    },
    'A_CustomerWithHoldingTax': {
        AuthorizationGroup: '', CompanyCode: '', Customer: '', ExemptionDateBegin: 'date', ExemptionDateEnd: 'date',
        ExemptionReason: '', ObligationDateBegin: 'date', ObligationDateEnd: 'date', WithholdingTaxAgent: 'flag',
        WithholdingTaxCertificate: '', WithholdingTaxCode: '', WithholdingTaxExmptPercent: 'decimal',
        WithholdingTaxNumber: '', WithholdingTaxType: ''
    },
    'A_SupplierCompany': {
        AlternativePayee: '', BillOfExchLmtAmtInCoCodeCrcy: 'decimal', CheckPaidDurationInDays: 'decimal',
        ClearCustomerSupplier: 'flag', CompanyCodeName: '', Currency: '', IsToBeCheckedForDuplicates: 'flag',
        MinorityGroup: '', PaymentIsToBeSentByEDI: 'flag', Supplier: '', SupplierAccountGroup: '',
        SupplierAccountNote: '', SupplierCertificationDate: 'date', SupplierClerk: '', SupplierClerkIDBySupplier: '',
        SupplierClerkURL: '', SupplierHeadOffice: '', SupplierIsBlockedForPosting: 'flag', WithholdingTaxCountry: ''
    },
    'A_SupplierCompanyText': {
        CompanyCode: '', Language: '', LongText: '', LongTextID: '', Supplier: ''
    },
    'A_SupplierDunning': {
        AuthorizationGroup: '', CompanyCode: '', DunningArea: '', DunningBlock: '', DunningClerk: '',
        DunningLevel: '', DunningProcedure: '', DunningRecipient: '', LastDunnedOn: 'date',
        LegDunningProcedureOn: 'date', Supplier: '', SupplierAccountGroup: ''
    },
    'A_SupplierWithHoldingTax': {
        AuthorizationGroup: '', CompanyCode: '', ExemptionDateBegin: 'date', ExemptionDateEnd: 'date',
        ExemptionReason: '', IsWithholdingTaxSubject: 'flag', RecipientType: '', Supplier: '',
        WithholdingTaxCertificate: '', WithholdingTaxCode: '', WithholdingTaxExmptPercent: 'decimal',
        WithholdingTaxNumber: '', WithholdingTaxType: ''
    },
    'A_CustomerSalesArea': {
        AccountByCustomer: '', AdditionalCustomerGroup1: '', AdditionalCustomerGroup2: '',
        AdditionalCustomerGroup3: '', AdditionalCustomerGroup4: '', AdditionalCustomerGroup5: '',
        AuthorizationGroup: '', BillingIsBlockedForCustomer: '', CompleteDeliveryIsDefined: 'flag', Currency: '',
        Customer: '', CustomerABCClassification: '', CustomerAccountAssignmentGroup: '', CustomerAccountGroup: '',
        CustomerGroup: '', CustomerPaymentTerms: '', CustomerPriceGroup: '', CustomerPricingProcedure: '',
        CustomerStatisticsGroup: '', DeletionIndicator: 'flag', DeliveryIsBlockedForCustomer: '',
        DeliveryPriority: '', DistributionChannel: '', Division: '', ExchangeRateType: '',
        IncotermsClassification: '', IncotermsLocation1: '', IncotermsLocation2: '', IncotermsTransferLocation: '',
        IncotermsVersion: '', InvoiceDate: '', InvoiceListSchedule: '', ItemOrderProbabilityInPercent: '',
        OrderCombinationIsAllowed: 'flag', OrderIsBlockedForCustomer: '', PartialDeliveryIsAllowed: '',
        PaymentGuaranteeProcedure: '', PriceListType: '', SalesDistrict: '', SalesGroup: '', SalesOffice: '',
        SalesOrganization: '', ShippingCondition: '', SupplyingPlant: ''
    },
    'A_CustomerSalesAreaTax': {
        Customer: '', CustomerTaxCategory: '', CustomerTaxClassification: '', DepartureCountry: '',
        DistributionChannel: '', Division: '', SalesOrganization: ''
    },
    'A_CustomerSalesAreaText': {
        Customer: '', DistributionChannel: '', Division: '', Language: '', LongText: '', LongTextID: '',
        SalesOrganization: ''
    },
    'A_CustSalesPartnerFunc': {
        AddressID: '', AuthorizationGroup: '', BPCustomerNumber: '', ContactPerson: '', Customer: '',
        CustomerPartnerDescription: '', DefaultPartner: 'flag', DistributionChannel: '', Division: '',
        PartnerCounter: '', PartnerFunction: '', PersonnelNumber: '', SalesOrganization: '', Supplier: ''
    },
    'A_CustSlsAreaAddrDepdntInfo': {
        AddressID: '', Customer: '', DeliveryIsBlocked: '', DistributionChannel: '', Division: '',
        IncotermsClassification: '', IncotermsLocation1: '', IncotermsLocation2: '', IncotermsVersion: '',
        SalesGroup: '', SalesOffice: '', SalesOrganization: '', ShippingCondition: '', SupplyingPlant: ''
    },
    'A_CustSlsAreaAddrDepdntTaxInfo': {
        AddressID: '', Customer: '', CustomerTaxCategory: '', CustomerTaxClassification: '', DepartureCountry: '',
        DistributionChannel: '', Division: '', SalesOrganization: ''
    },
    'A_SupplierPurchasingOrg': {
        AuthorizationGroup: '', CalculationSchemaGroupCode: '', DeletionIndicator: 'flag',
        IncotermsClassification: '', IncotermsLocation1: '', IncotermsLocation2: '', IncotermsTransferLocation: '',
        IncotermsVersion: '', InvoiceIsGoodsReceiptBased: 'flag', IsOrderAcknRqd: 'flag',
        MaterialPlannedDeliveryDurn: 'decimal', MinimumOrderAmount: 'decimal', PaymentTerms: '',
        PricingDateControl: '', PurchaseOrderCurrency: '', PurchasingGroup: '',
        PurchasingIsBlockedForSupplier: 'flag', PurchasingOrganization: '', PurOrdAutoGenerationIsAllowed: 'flag',
        ShippingCondition: '', Supplier: '', SupplierABCClassificationCode: '', SupplierAccountGroup: '',
        SupplierConfirmationControlKey: '', SupplierPhoneNumber: '', SupplierRespSalesPersonName: ''
    },
    'A_SupplierPurchasingOrgText': {
        Language: '', LongText: '', LongTextID: '', PurchasingOrganization: '', Supplier: ''
    },
    'A_SupplierPartnerFunc': {
        AuthorizationGroup: '', CreatedByUser: '', CreationDate: 'date', DefaultPartner: 'flag', PartnerCounter: '',
        PartnerFunction: '', Plant: '', PurchasingOrganization: '', ReferenceSupplier: '', Supplier: '',
        SupplierSubrange: ''
    }
};
