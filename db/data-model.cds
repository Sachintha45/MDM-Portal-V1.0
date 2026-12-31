namespace mdm.portal;
using { managed, cuid } from '@sap/cds/common';
using { mdm.portal } from '../db/data-model';


entity MetaDataType {
    key code        : String(20);
        description : String(60) not null;
        sequence    : Integer default 99;
}



entity MetaFieldStatus {
    key code        : String(10);
        description : String(60) not null;
        sequence    : Integer default 99;
}

entity MetaTriggerOn {
    key code        : String(10);
        description : String(60) not null;
        sequence    : Integer default 99;
}

entity MetaAccountType {
    key code        : String(10);
        description : String(60) not null;
        sequence    : Integer default 99;
}

entity MetaAssignMode {
    key code        : String(10);
        description : String(60) not null;
        sequence    : Integer default 99;
}

entity MetaCRStatus {
    key code        : String(20);
        description : String(60) not null;
        sequence    : Integer default 99;
}

entity MetaCRPriority {
    key code        : String(10);
        description : String(60) not null;
        sequence    : Integer default 99;
}

entity MetaObjectClass {
    key code        : String(20);
        description : String(60) not null;
        sequence    : Integer default 99;
}

type MasterDataObjectClass  : String(20) @assert.range enum { BP; MATERIAL; };
type DisplayType            : String(20) @assert.range enum { INPUT; DROPDOWN; SEARCH_HELP; CHECKBOX; DATEPICKER; GRID_TABLE; };
type DataType               : String(20) @assert.range enum { STRING; INTEGER; DECIMAL; DATE; BOOLEAN; };
type FieldStatus            : String(10) @assert.range enum { REQUIRED; OPTIONAL; SUPPRESS; };
// search help fields on the BP screens: the value description shown beside the input or not
type DescDisplay            : String(10) @assert.range enum { NONE; BESIDE; };
type ActiveStatus           : String(10) @assert.range enum { ACTIVE; INACTIVE; };
type TriggerOn              : String(10) @assert.range enum { FIELD; SAVE; };
type ValidationMode         : String(10) @assert.range enum { RULE; SAP; };
type MessageType            : String(15) @assert.range enum { INFORMATION; WARNING; ERROR; };
type AccountType            : String(10) @assert.range enum { CUSTOMER; VENDOR; BP; };
type AccountScope           : String(10) @assert.range enum { CUSTOMER; VENDOR; BOTH; };
type AssignmentMode         : String(10) @assert.range enum { INTERNAL; EXTERNAL; };
type AssignmentType         : String(10) @assert.range enum { USER; GROUP; };
type ScopeType              : String(20) @assert.range enum { BP_ROLE; MATERIAL_VIEW; FIELD_GROUP; };
type StrategyDataType       : String(20) @assert.range enum { STRING; INTEGER; };
type ReplicationStatus      : String(10) @assert.range enum { RUNNING; SUCCESS; FAILED; };
type OverallApprovalStatus  : String(20) @assert.range enum { IN_PROGRESS; APPROVED; REJECTED; CANCELLED; };
type StepStatus             : String(20) @assert.range enum { PENDING; IN_PROGRESS; APPROVED; REJECTED; SENT_BACK; SKIPPED; };
type ApprovalAction         : String(20) @assert.range enum { APPROVE; REJECT; SEND_BACK; REASSIGN; ESCALATE; };
type AuditAction            : String(20) @assert.range enum { CREATE; UPDATE; DELETE; SUBMIT; APPROVE; REJECT; SEND_BACK; POST; ESCALATE; };
type NotificationEvent      : String(30) @assert.range enum { ASSIGNED; APPROVED; REJECTED; SENT_BACK; ESCALATED; POSTED; POSTING_FAILED; };
type NotificationChannel    : String(10) @assert.range enum { EMAIL; IN_APP; };
type NotificationStatus     : String(10) @assert.range enum { PENDING; SENT; FAILED; };
type OperatorType           : String(10) @assert.range enum { EQ; NE; ![IN]; ![ANY]; BETWEEN; };

type CRRequestType          : String(10) @assert.range enum { CREATE; CHANGE; EXTEND; DELETE; };
type CRPriority             : String(10) @assert.range enum { NORMAL; HIGH; };
type CRStatus               : String(20) @assert.range enum { DRAFT; IN_APPROVAL; APPROVED; REJECTED; POSTED; POSTING_FAILED; CANCELLED; SENT_BACK; };



entity MasterDataType : managed {
    key master_data_type_id : String(30);
        description         : String(100)          not null;
        icon                : String(40);
        object_class        : MasterDataObjectClass not null;
        sequence            : Integer               not null;
        active              : Boolean               not null default true;
}

// IDs of FieldGroup, ValueTable, SearchHelp, FieldMaster, BPRole and AccountGroup are generated on create
// (prefix + running number, e.g. BS0001). technical_name holds the S/4HANA
// reference. It is @mandatory rather than NOT NULL so the column can be added
// to HANA tables that already contain rows.
@assert.unique.technicalName: [technical_name]
entity FieldGroup : managed {
    key group_id            : String(100);           // e.g. BS0001 (Business Partner), MG0001 (Material)
        technical_name      : String(100) @mandatory;
        parent_group_id     : Association to FieldGroup;
        master_data_type    : Association to MasterDataType not null;
        description         : String(100) not null;
        icon                : String(40);
        sequence            : Integer     not null;
        active              : Boolean     not null default true;
}

// ── Value Tables and Search Helps (design v2, Dec 2026) ─────────────────────
// A Value Table holds the allowed values (data) for up to 4 fields, together
// with the SAP technical name of each field. A Search Help says how a screen
// field uses a value table: description of each field, which screen fields are
// imported as filters and which are exported back to the screen.
// IDs are generated: RD0001... for value tables, SH0001... for search helps.
entity ValueTable : managed {
    key value_table_id    : String(30);              // e.g. VH001
        description       : String(100) not null;
        backend_table     : String(60);              // SAP reference table, e.g. TVTA + TVKO
        source            : ValueTableSource not null default 'Manual';
        field1_tech_name  : String(30);
        field2_tech_name  : String(30);
        field3_tech_name  : String(30);
        field4_tech_name  : String(30);
        field5_tech_name  : String(30);
        field1_desc       : String(60);
        field2_desc       : String(60);
        field3_desc       : String(60);
        field4_desc       : String(60);
        field5_desc       : String(60);
        is_active         : Boolean not null default true;
        last_loaded_at    : Timestamp;
        entries           : Composition of many ValueTableEntry on entries.value_table = $self;
}

type ValueTableSource : String(10) @assert.range enum { SAP; Manual; };

// One value. Unique key: value_table + all fields that have a technical name (checked in the service).
entity ValueTableEntry : managed {
    key ID            : UUID;
        value_table   : Association to ValueTable not null;
        field1        : String(40);
        field2        : String(40);
        field3        : String(40);
        field4        : String(40);
        field5        : String(40);
        text          : String(120);
        is_active     : Boolean not null default true;
}

entity SearchHelp : managed {
    key search_help_id : String(30);                 // e.g. SH0001
        description    : String(100) not null;
        value_table    : Association to ValueTable not null;
        max_results    : Integer not null default 500;
        is_active      : Boolean not null default true;
        fields         : Composition of many SearchHelpField on fields.search_help = $self;
}

// 4 rows per search help (one per position = Field1..Field4 of the value table).
entity SearchHelpField : managed {
    key search_help    : Association to SearchHelp;
    key position       : Integer;                    // 1..5
        technical_name : String(30);                 // copied from the value table
        description    : String(50);
        is_import      : Boolean not null default false;  // value of the ref screen field narrows the list
        is_export      : Boolean not null default false;  // selected value is written back to the ref screen field
        ref_field      : Association to FieldMaster;      // screen field (Screen Setup > Fields)
}

entity ValidationRule : managed {
    key validation_id   : String(20);
        description     : String(100) not null;
        function_name   : String(80)  not null;
        input_param_1   : String(200);
        input_param_2   : String(200);
        input_param_3   : String(200);
        trigger_on      : TriggerOn   not null;
        error_message   : String(200) not null;
}

// NOTE (2026-12-01): technical_name is NOT unique on FieldMaster - the same S/4
// field name legitimately appears in several field groups (e.g. NAME1, LOEVM, SPRAS).
entity FieldMaster : managed {
    key field_id        : String(40);             // e.g. BPF001 – referenced by all other modules
        technical_name  : String(40) @mandatory;  // S/4HANA field name, e.g. TITLE_MEDI
        master_data_type : Association to MasterDataType;  // chosen when the field is created, not changeable
        description     : String(100)  not null;  // shown as "Label" on the screens
        long_description : String(255);           // shown as "Description": what the field is for
        data_type       : DataType     not null;
        length          : Integer;                // Max Length (required on the screen)
        min_length      : Integer;                // Min Length (optional, <= length)
        decimals        : Integer;
        main_group      : Association to FieldGroup;
        sub_group       : Association to FieldGroup;
        search_help     : Association to SearchHelp;
        display_type    : DisplayType  not null;
        validation      : Association to ValidationRule;
        // Validation tab (Field Validation Setup spec): Input fields choose Rule or SAP;
        // trigger / message type / message are kept on the field itself.
        validation_mode    : ValidationMode default 'RULE';
        validation_trigger : TriggerOn      default 'FIELD';
        message_type       : MessageType    default 'ERROR';
        message_text       : String(200);
        // SAP Level Validation: the value is checked in SAP by the chosen Check ID
        sap_validation     : Boolean        not null default false;
        sap_check_id       : String(30);
        source_table    : String(40);
        source_field    : String(40);
        active          : Boolean      not null default true;
        grid            : Boolean      not null default false;
        is_grid_field   : Boolean      not null default false;  // can be added as a column in a Grid-type field
        grid_columns    : Composition of many GridColumn on grid_columns.field_field_id = $self.field_id;
}

// SAP Level Validation — the portal's MAPPING for one SAP check (guide v2,
// DataCheckMapping): which screen field supplies each input slot Param1–Param5.
// The checks and the names of their slots are owned by SAP and read live from
// ZMDM_VALIDATION_SRV/CheckRegistrySet (service entity SapCheckRegistry).
// The value checked (FieldValue) is the field that carries the Check ID
// (FieldMaster.sap_check_id); its messages are shown on that field (FieldRef).
// e.g. BP_SALES_AREA: value = Division, Param1 (VKORG) -> BPF087, Param2 (VTWEG) -> BPF088
entity SapCheck : managed {
    key check_id     : String(30);                    // CheckRegistrySet.CheckId
        param1_field : Association to FieldMaster;    // screen field for registry Param1
        param2_field : Association to FieldMaster;
        param3_field : Association to FieldMaster;
        param4_field : Association to FieldMaster;
        param5_field : Association to FieldMaster;
}

// Every SAP validation response, kept against the portal request number: SAP keeps
// no log of these calls. One row per check sent.
entity SapCheckResult : cuid, managed {
    request_id  : String(40);     // RequestId sent (CR number, or NEW-... before the first save)
    moment      : String(20);     // SUBMIT | FINAL_APPROVAL
    check_id    : String(30);
    field_ref   : String(60);     // <role>.<field id>[#instance]
    field_value : String(255);
    params      : String(1000);   // Param1–Param5 sent, as JSON
    status      : String(2);      // OK | W | E | T
    msg_class   : String(20);
    msg_no      : String(3);
    message     : String(500);
    mock        : Boolean default false;   // answered by the local mock, not SAP
}

// Values offered by a field whose display_type is DROPDOWN.
entity FieldOption : managed {
    key field_field_id : String(40) not null;   // FieldMaster.field_id
    key option_key     : String(60);
        option_text    : String(100) not null;
        sequence       : Integer;
}

// Values offered by a grid column whose display_type is DROPDOWN
// (same idea as FieldOption for a normal field).
entity GridColumnOption : managed {
    key field_field_id : String(40) not null;   // GridColumn.field_field_id
    key column_name    : String(40) not null;   // GridColumn.column_name
    key option_key     : String(60);
        option_text    : String(100) not null;
        sequence       : Integer;
}

// Column definitions for a field whose display_type is maintained as a grid
// (FieldMaster.grid = true). Each row is one column of that grid, carrying
// its own data_type/display_type/validation the same way FIELD_MASTER does
// for a normal single-value field.
entity GridColumn : managed {
    key field_field_id : String(40) not null;
        field          : Association to FieldMaster on field.field_id = field_field_id;
    key column_name     : String(40);
        data_type       : DataType     not null;
        length          : Integer;
        decimals        : Integer;
        description     : String(100)  not null;
        display_type    : DisplayType  not null;
        search_help     : Association to SearchHelp;
        validation      : Association to ValidationRule;
        source_table    : String(40);
        source_field    : String(40);
        active          : Boolean      not null default true;
}

entity BPCategory : managed {
    key category_id     : String(20);
        description     : String(100) not null;
        icon            : String(40);
        sequence        : Integer     not null;
        active          : Boolean     not null default true;
        fields          : Composition of many BPCategoryField on fields.category = $self;
}

entity BPCategoryField : managed {
    key category        : Association to BPCategory  not null;
    key field_field_id : String(40) not null;
        field          : Association to FieldMaster on field.field_id = field_field_id;
        field_status    : FieldStatus not null;
        sequence        : Integer     not null;
        default_value   : String(200);
        multiple_values : Boolean     not null default false;
}

@assert.unique.technicalName: [technical_name]
entity BPRole : managed {
    key role_id             : String(10);            // e.g. BPR001
        technical_name      : String(10) @mandatory; // S/4HANA BP role, e.g. FLCU01
        description         : String(100) not null;
        master_data_type    : Association to MasterDataType not null;
        account_scope       : AccountScope not null default 'CUSTOMER';
        initial_bp_required : Boolean     not null default false;
        sequence            : Integer     not null;
        active              : Boolean     not null default true;
        // set by the BP role field assignment upload; use to be defined
        bp_type             : String(40);
        bp_number_required  : Boolean     default false;
        fields              : Composition of many BPRoleField on fields.role = $self;
        prereq_fields       : Composition of many BPRolePrereqField on prereq_fields.role = $self;
        dependencies        : Composition of many BPRoleDependency on dependencies.role = $self;
        sections            : Composition of many BPRoleSection on sections.role = $self;
        inactive_sections   : Composition of many BPRoleInactiveSection on inactive_sections.role = $self;
}

// Order of the sections (groups) on the role's Create BP screen, set by dragging the
// group headers in the Field Assignment tab. section_id = FieldGroup the fields are
// assigned to (the sub group, or the main group itself for fields without one).
// No rows = the order follows FieldGroup.sequence.
entity BPRoleSection : managed {
    key role        : Association to BPRole not null;
    key section_id  : String(100) not null;
        sequence    : Integer     not null;
}

// Sections deactivated for a role in the Field Assignment tab: their fields are not
// shown on Create / Change / Extend BP. One row = inactive, no row = active. section_id
// is the group the fields are assigned to, as in BPRoleSection.
entity BPRoleInactiveSection : managed {
    key role        : Association to BPRole not null;
    key section_id  : String(100) not null;
}

// S/4HANA API field mapping (Screen Setup > API Mappings): which API property a
// portal field is sent to. The list has one row per API property: segment
// (= api_entity) + api_property, checked by the upload. mapping_id is only the
// internal key, generated by the server (AM0001, AM0002 …: highest number + 1).
// field_name is a screen field's technical name in Maintain Fields, or "<source table>.<name>" where the same name means
// something different per table (KNVV.WAERS); one mapping per field name.
// Empty = the API property is not mapped to a field yet (picked on the detail page).
// segment names the API part (header, address, sales …); api_property the
// property in it (for segment name: 1-4, kna1Tax: the tax number digit 0-5,
// partnerLink: empty). api_entity is the API_BUSINESS_PARTNER entity of the
// segment (A_CustomerSalesArea …), set by the server from the segment.
// Maintained by upload; the field name also on the detail page.
@assert.unique.fieldName: [field_name]
entity APIFieldMapping : managed {
    key mapping_id   : String(10);
        field_name   : String(80);            // null = not mapped yet
        api_entity   : String(80);
        segment      : String(80)  not null;         // name of the S/4 entity (srv/bp-api-segments.js)
        api_property : String(80);
        value_type   : String(10);            // empty = text, date, flag; set by the server (api-mapping.js)
        active       : Boolean     not null default true;   // not maintained on the screen or in the file
}

entity BPRoleField : managed {
    key role            : Association to BPRole      not null;
    key field_field_id : String(40) not null;
        field          : Association to FieldMaster on field.field_id = field_field_id;
        field_status    : FieldStatus not null;
        sequence        : Integer     not null;
        default_value   : String(200);
        read_only       : Boolean     not null default false;
        // Screen layout of the field on this role's BP screen, within its section
        // (role field assignment upload / Field Assignment tab). Fields with the
        // same line number share one row; empty = a row of its own, by sequence.
        line_number     : Integer;
        line_position   : Integer;               // order on the line: 1, 2 …
        line_label      : String(100);           // one per line: label of the whole line; different ones: each in front of its field; none: the field labels joined with " / "
        desc_display    : DescDisplay default 'NONE';   // fields with a search help: description beside the input
}

entity BPRolePrereqField : managed {
    key role            : Association to BPRole      not null;
    key field_field_id : String(40) not null;
        field          : Association to FieldMaster on field.field_id = field_field_id;
        sequence        : Integer not null;
}

entity BPRoleDependency : managed {
    key role                : Association to BPRole not null;
    key prerequisite_role   : Association to BPRole not null;
        auto_pull           : Boolean not null default true;
}

@assert.unique.technicalName: [technical_name]
entity AccountGroup : managed {
    key account_group_id    : String(10);            // e.g. ACG001
        technical_name      : String(10) @mandatory; // S/4HANA BP grouping, e.g. 0001
        bp_account_group    : String(10);            // earlier single BP account group (no longer shown; kept for old records)
        // the S/4HANA account groups of this grouping, shown for information (not sent to
        // S/4HANA): at least one of the two is filled; each with its description as picked
        customer_account_group : String(10);         // T077D-KTOKD
        customer_ag_description: String(120);
        vendor_account_group   : String(10);         // T077K-KTOKK
        vendor_ag_description  : String(120);
        description         : String(100)    not null;
        type                : AccountType    not null;
        number_range_id     : String(10)     not null;
        assignment_mode     : AssignmentMode not null;
        one_time            : Boolean        not null default false;
        active              : Boolean        not null default true;
        fields              : Composition of many AccountGroupField on fields.account_group = $self;
}

entity AccountGroupField : managed {
    key account_group   : Association to AccountGroup  not null;
    key field_field_id : String(40) not null;
        field          : Association to FieldMaster on field.field_id = field_field_id;
        field_status    : FieldStatus not null;
        sequence        : Integer     not null;
        default_value   : String(200);
}

// =============================================================================
//  LOOKUP ASPECTS
// =============================================================================

aspect LookupBase {
    key code            : String(20);
        description     : String(100) not null;
        active          : Boolean     not null default true;
        last_synced_at  : Timestamp   not null;
}

aspect LookupBaseComposite {
        description     : String(100) not null;
        active          : Boolean     not null default true;
        last_synced_at  : Timestamp   not null;
}

entity LK_CompanyCode   : LookupBase {}
entity LK_SalesOrg      : LookupBase {}
entity LK_DistChannel   : LookupBase {}
entity LK_Division      : LookupBase {}
entity LK_PurchOrg      : LookupBase {}
entity LK_PurchGroup    : LookupBase {}
entity LK_Plant         : LookupBase {}
entity LK_PaymentTerm   : LookupBase {}
entity LK_Country       : LookupBase {}
entity LK_Currency      : LookupBase {}
entity LK_Industry      : LookupBase {}
entity LK_MaterialType  : LookupBase {}
entity LK_MaterialGroup : LookupBase {}
entity LK_PriceGroup    : LookupBase {}
entity LK_SalesDistrict : LookupBase {}
entity LK_Incoterms     : LookupBase {}
entity LK_AcctAssmtGrp  : LookupBase {}
entity LK_TaxClass      : LookupBase {}
entity LK_PaymentMethod : LookupBase {}

entity LK_SalesArea : LookupBaseComposite {
    key sales_org       : String(10) not null;
    key dist_channel    : String(10) not null;
    key division        : String(10) not null;
}

entity LK_ReconAcct : LookupBase {
    key company_code    : String(10) not null;
}

entity LK_Region : LookupBase {
    key country         : String(10) not null;
}

entity LK_TaxCode : LookupBase {
    key country         : String(10) not null;
}

// =============================================================================
//  OPERATIONAL ENTITIES
// =============================================================================

entity ReplicationLog {
    key log_id          : UUID;
        entity_name     : String(40)       not null;
        started_at      : Timestamp        not null;
        finished_at     : Timestamp;
        status          : ReplicationStatus not null;
        rows_read       : Integer;
        rows_inserted   : Integer;
        rows_updated    : Integer;
        rows_deleted    : Integer;
        error_message   : String(1000);
}

entity StrategyCharacteristic : managed {
    key characteristic_id   : String(20);
    key master_data_type    : Association to MasterDataType not null;
        description         : String(100)     not null;
        field_field_id      : String(40) not null;
        field               : Association to FieldMaster on field.field_id = field_field_id;
        data_type           : StrategyDataType not null;
        active              : Boolean          not null default true;
        values              : Composition of many StrategyCharacteristicValue on values.characteristic = $self;
}

@assert.unique.noDuplicateValue: [characteristic, operator, value_from, value_to]
entity StrategyCharacteristicValue : managed {
    key characteristic  : Association to StrategyCharacteristic not null;
    key counter         : Integer      not null;
        operator        : OperatorType not null default 'EQ';
        value_from      : String(200)  not null;
        value_to        : String(200)  not null default '';
        description     : String(100)  not null;
}

entity ReleaseCode : managed {
    key release_code_id     : String(10);
        description         : String(100) not null;
        master_data_type    : Association to MasterDataType;
        sla_hours           : Integer     not null;
        escalation_to       : String(80);
        escalation_hours    : Integer;
        active              : Boolean     not null default true;
        users               : Composition of many ReleaseCodeUser on users.release_code = $self;
        scopes              : Composition of many ReleaseCodeScope on scopes.release_code = $self;
}

entity ReleaseCodeUser : managed {
    key release_code    : Association to ReleaseCode not null;
    key user_id         : String(80)     not null;
        assignment_type : AssignmentType not null;
        active          : Boolean        not null default true;
}

entity ReleaseCodeScope : managed {
    key release_code    : Association to ReleaseCode not null;
    key scope_type      : ScopeType  not null;
    key scope_id        : String(40) not null;
}

@assert.unique.noDuplicatePriority: [master_data_type, priority]
entity ReleaseStrategy : managed {
    key strategy_id     : String(20);
    key master_data_type : Association to MasterDataType not null;
        description     : String(100) not null;
        priority        : Integer     not null;
        active          : Boolean     not null default true;
        valid_from      : Date        not null;
        valid_to        : Date;
        values          : Composition of many ReleaseStrategyValue on values.strategy = $self;
        steps           : Composition of many ReleaseStrategyStep on steps.strategy = $self;
}

entity ReleaseStrategyValue : managed {
    key strategy        : Association to ReleaseStrategy        not null;
    key characteristic  : Association to StrategyCharacteristic not null;
    key counter         : Integer not null;
        operator        : OperatorType not null;
        value_from      : String(200);
        value_to        : String(200);
}

entity ReleaseStrategyStep : managed {
    key strategy        : Association to ReleaseStrategy not null;
    key step_number     : Integer not null;
        release_code    : Association to ReleaseCode not null;
        mandatory       : Boolean not null default true;
        parallel        : Boolean not null default false;
}

// FIX: CRPriority and CRStatus defined as types above
//      so default values can be set without parser errors
entity CRHeader : managed {
    key cr_id               : String(20);
        cr_group_id         : String(20)   not null;
        request_type        : CRRequestType not null;
        master_data_type    : Association to MasterDataType not null;
        scenario_code       : String(10)   not null;
        bp_category         : Association to BPCategory;
        account_group       : Association to AccountGroup;
        reference_object_no : String(20);
        requester           : String(80)   not null;
        priority            : CRPriority   not null default 'NORMAL';
        business_justification : String(2000);
        status              : CRStatus     not null default 'DRAFT';
        strategy            : Association to ReleaseStrategy;
        posted_object_no    : String(20);
        posted_at           : Timestamp;
        // Reason of the last failed S/4HANA posting (status POSTING_FAILED),
        // shown to the requester; cleared again once posting succeeds.
        posting_error       : String(5000);
        submitted_at        : Timestamp;
        bp_roles            : Composition of many CRBPRole on bp_roles.cr = $self;
        field_values        : Composition of many CRFieldValue on field_values.cr = $self;
        attachments         : Composition of many CRAttachment on attachments.cr = $self;
}

entity CRBPRole : managed {
    key cr              : Association to CRHeader not null;
    key role            : Association to BPRole   not null;
    key instance_no     : Integer not null default 1;
        auto_pulled     : Boolean not null default false;
}

entity CRFieldValue : managed {
    key cr              : Association to CRHeader    not null;
    key role_id         : String(10);
    key instance_no     : Integer not null default 1;
    key field_field_id : String(40) not null;
        field          : Association to FieldMaster on field.field_id = field_field_id;
    // Grid-type fields only (FieldMaster.grid = true): column_name identifies
    // which GridColumn this value belongs to, and counter distinguishes rows
    // when the grid holds more than one row for the same field. Both are ''/0
    // for ordinary single-value fields, mirroring the role_id/instance_no
    // pattern already used above for non-role-level rows.
    key column_name     : String(20) default '';
    key counter          : Integer   not null default 0;
        old_value       : String(2000);
        new_value       : String(2000);
        source_level    : String(20) not null @assert.range enum { CATEGORY; ROLE; ACCOUNT_GROUP; };
        prereq_indicator : Boolean not null default false;
}

entity CRAttachment : managed {
    key attachment_id   : UUID;
        cr              : Association to CRHeader not null;
        file_name       : String(200) not null;
        mime_type       : String(80)  not null;
        size_bytes      : Integer64   not null;
        object_store_uri : String(500) not null;
        description     : String(500);
        uploaded_by     : String(80)  not null;
        uploaded_at     : Timestamp   not null;
}

entity CRReleaseStrategy : managed {
    key cr              : Association to CRHeader        not null;
        strategy        : Association to ReleaseStrategy not null;
        determined_at   : Timestamp            not null;
        overall_status  : OverallApprovalStatus not null;
        current_step    : Integer              not null;
        completed_at    : Timestamp;
        steps           : Composition of many CRReleaseStep on steps.cr = $self;
}

entity CRReleaseStep : managed {
    key cr                      : Association to CRReleaseStrategy not null;
    key step_number             : Integer not null;
    key sequence_within_step    : Integer not null default 1;
        release_code            : Association to ReleaseCode not null;
        // Copied from ReleaseStrategyStep.parallel at snapshot time (see
        // createReleaseStrategySnapshot) — this is what
        // _computeApprovalStages actually groups stages by. Without this
        // field, every step silently defaults to sequential regardless of
        // how the Release Strategy itself was configured.
        parallel                : Boolean not null default false;
        assigned_to             : String(80);
        status                  : StepStatus not null;
        due_at                  : Timestamp;
        acted_by                : String(80);
        acted_at                : Timestamp;
        comment                 : String(2000);
        escalated_at            : Timestamp;
}

entity CRApprovalDecision {
    key decision_id             : UUID;
        cr                      : Association to CRHeader    not null;
        step_number             : Integer        not null;
        sequence_within_step    : Integer        not null;
        release_code            : Association to ReleaseCode not null;
        action                  : ApprovalAction not null;
        acted_by                : String(80)     not null;
        acted_at                : Timestamp      not null;
        comment                 : String(2000);
        affected_groups         : String(500);
}

entity AuditLog {
    key audit_id        : UUID;
        entity_name     : String(60)  not null;
        entity_key      : String(200) not null;
        action          : AuditAction not null;
        actor           : String(80)  not null;
        acted_at        : Timestamp   not null;
        before_value    : LargeString;
        after_value     : LargeString;
        correlation_id  : String(40);
}

entity Notification : managed {
    key notification_id : UUID;
        cr              : Association to CRHeader;
        event_type      : NotificationEvent   not null;
        recipient       : String(200)         not null;
        channel         : NotificationChannel not null;
        subject         : String(200);
        body            : LargeString;
        status          : NotificationStatus  not null default 'PENDING';
        sent_at         : Timestamp;
        external_id     : String(80);
        error_message   : String(500);
}

// Add this to your data model
entity MetaDisplayType {
    key display_type_id: String(20);
    display_type_name: String(50);
    description: String(200);
    editable: Boolean;
    sortable: Boolean;
    filterable: Boolean;
    visible: Boolean;
    sequence: Integer;
    active: Boolean;
    created_at: Timestamp;
    created_by: String(100);
    modified_at: Timestamp;
    modified_by: String(100);
}

// =============================================================================
//  ANNOTATIONS
// =============================================================================

annotate MasterDataType with @(
    title: 'Master Data Type',
    UI.LineItem: [
        { Value: master_data_type_id, Label: 'Type' },
        { Value: description,         Label: 'Description' },
        { Value: object_class,        Label: 'Object Class' },
        { Value: active,              Label: 'Active' }
    ]
);

annotate CRHeader with @(
    title: 'Change Request',
    UI.LineItem: [
        { Value: cr_id,          Label: 'CR Number' },
        { Value: request_type,   Label: 'Type' },
        { Value: status,         Label: 'Status' },
        { Value: requester,      Label: 'Requester' },
        { Value: submitted_at,   Label: 'Submitted' },
        { Value: priority,       Label: 'Priority' }
    ]
);

annotate ReleaseCode     with @(title: 'Release Code');
annotate ReleaseStrategy with @(title: 'Release Strategy');
annotate StrategyCharacteristic with @(title: 'Release Criteria');
annotate BPRole          with @(title: 'BP Role');
annotate FieldMaster     with @(title: 'Field Master');
