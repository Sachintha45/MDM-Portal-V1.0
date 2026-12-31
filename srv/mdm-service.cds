using { mdm.portal } from '../db/data-model';
using { ZMDM_VALIDATION_SRV as s4val } from './external/ZMDM_VALIDATION_SRV';

// Every request needs a signed-in user (XSUAA on BTP). Locally, the dummy auth
// in package.json (cds.[development].requires.auth) lets requests through
// without a login; it does not apply in production.
@(requires: 'authenticated-user')
service MDMPortalService {

    // =========================================================================
    //  MASTER DATA TYPE & CONFIGURATION
    // =========================================================================
    
    type MasterDataTypeType {
        master_data_type_id: String;
        description: String;
        icon: String;
        object_class: String;
        sequence: Integer;
        active: Boolean;
    }

    entity MasterDataTypes   as projection on portal.MasterDataType;
    entity MetaDisplayTypes  as projection on portal.MetaDisplayType;
    entity MetaDataTypes     as projection on portal.MetaDataType;
    entity MetaFieldStatuses as projection on portal.MetaFieldStatus;
    entity MetaTriggerOns    as projection on portal.MetaTriggerOn;
    entity FieldGroups       as projection on portal.FieldGroup;
    entity FieldMasters as projection on portal.FieldMaster {
        *,
        search_help.search_help_id as search_help_code   : String,
        search_help.value_table.value_table_id as value_table_code   : String,
        search_help.value_table.backend_table  as value_table_source : String,
        validation.validation_id   as validation_code  : String,
        grid_columns : redirected to GridColumns
    };
    entity GridColumns as projection on portal.GridColumn {
        *,
        search_help.search_help_id as search_help_code   : String,
        search_help.value_table.value_table_id as value_table_code   : String,
        search_help.value_table.backend_table  as value_table_source : String,
        validation.validation_id   as validation_code  : String
    };
    // SAP Level Validation:
    //   SapCheckRegistry = the checks and their parameters, read live from SAP
    //                      (ZMDM_VALIDATION_SRV/CheckRegistrySet) — SAP owns them
    //   SapChecks        = the portal's mapping: Check ID -> screen field per input slot
    //   SapCheckResults  = every response SAP gave, kept against the request number
    @readonly
    entity SapCheckRegistry as projection on s4val.CheckRegistrySet;
    entity SapChecks as projection on portal.SapCheck;
    @readonly
    entity SapCheckResults as projection on portal.SapCheckResult;

    // Submit (Create / Change / Extend BP): the filled fields of the request that
    // have no active API mapping, so they are not sent to S/4HANA. Shown as a warning.
    action CheckUnmappedFields(
        bp_category  : String(20),
        field_values : array of {
            role_id     : String(10);
            instance_no : Integer;
            field_id    : String(40);
            column_name : String(20);
            new_value   : String(2000);
        }
    ) returns array of {
        role_id            : String(10);
        field_id           : String(40);
        column_name        : String(40);
        description        : String(100);
        column_description : String(100);
        technical_name     : String(100);
        values             : Integer;
    };

    // Runs the mapped SAP checks of a request in one POST to
    // ZMDM_VALIDATION_SRV/ValidationRequestSet (Save & Create). Same field_values
    // shape as SaveBPChangeRequest. One result per check sent; the caller blocks on
    // E / T and lets the user confirm W.
    action RunSapChecks(
        cr_id        : String(20),
        field_values : array of {
            role_id     : String(10);
            instance_no : Integer;
            field_id    : String(40);
            column_name : String(20);
            new_value   : String(2000);
        }
    ) returns array of {
        check_id    : String(30);
        field_ref   : String(60);
        role_id     : String(10);
        instance_no : Integer;
        field_id    : String(40);
        status      : String(2);
        message     : String(500);
    };
    entity FieldOptions as projection on portal.FieldOption;
    entity GridColumnOptions as projection on portal.GridColumnOption;
    // ── Value Tables and Search Helps ───────────────────────────────────────
    @cds.redirection.target
    entity ValueTables       as projection on portal.ValueTable;
    // No server-side row cap (CAP's default is 1000 per request): value-help
    // popups, typed-value checks and value-table downloads need every entry.
    @cds.query.limit: { max: 0, default: 0 }
    entity ValueTableEntries as projection on portal.ValueTableEntry;
    @cds.redirection.target
    entity SearchHelps      as projection on portal.SearchHelp;
    entity SearchHelpFields  as projection on portal.SearchHelpField;

    // List pages: one row per value table / search help with its counters.
    @readonly
    entity ValueTableOverview as select from portal.ValueTable as v {
        key v.value_table_id,
        v.description, v.backend_table, v.source, v.is_active, v.last_loaded_at,
        v.field1_tech_name, v.field2_tech_name, v.field3_tech_name, v.field4_tech_name, v.field5_tech_name,
        (select count(*) from portal.ValueTableEntry as e where e.value_table.value_table_id = v.value_table_id) as entry_count : Integer,
        (select count(*) from portal.SearchHelp as s where s.value_table.value_table_id = v.value_table_id) as search_help_count : Integer
    };

    @readonly
    entity SearchHelpOverview as select from portal.SearchHelp as h {
        key h.search_help_id,
        h.description, h.max_results, h.is_active,
        h.value_table.value_table_id as value_table_id : String,
        h.value_table.description    as value_table_description : String,
        h.value_table.backend_table  as backend_table : String,
        (select count(*) from portal.FieldMaster as f where f.search_help.search_help_id = h.search_help_id) as field_count : Integer
    };

    // Adds (ID empty) or changes one value of a value table; the key and length rules are checked.
    action SaveValueTableEntry(
        ID          : UUID,
        value_table : String(30),
        field1      : String(100),
        field2      : String(100),
        field3      : String(100),
        field4      : String(100),
        field5      : String(100),
        text        : String(300),
        is_active   : Boolean
    ) returns { ID: UUID; };

    // Excel upload of value table headers: ID, Description, Backend table, Field1-5 (technical names), Source.
    // A new ID creates a value table (active), an existing ID updates it (empty cells keep the saved value).
    // Without an ID the table is found by Backend table + Description. Last load time is set to the upload time.
    // Every row is checked first; if one is wrong nothing is saved and the row-level errors are returned.
    action UploadValueTableHeaders(
        rows : array of {
            value_table_id : String(30);
            description    : String(100);
            backend_table  : String(100);
            field1         : String(30);
            field2         : String(30);
            field3         : String(30);
            field4         : String(30);
            field5         : String(30);
            source         : String(10);
        }
    ) returns {
        success : Boolean;
        message : String;
        created : Integer;
        updated : Integer;
        errors  : array of { row : Integer; message : String; };
    };

    // One file holds header and values together: Backend table, Description, Field1-5 technical names,
    // Field1-5 values, Text, Active. The rows are grouped by Backend table + Description:
    // the group becomes (or updates) a value table, its rows become the entries.
    // A group with any error is skipped as a whole; the other groups are saved.
    action UploadValueTableCombined(
        rows : array of {
            backend_table : String(100);
            description   : String(100);
            name1         : String(30);
            name2         : String(30);
            name3         : String(30);
            name4         : String(30);
            name5         : String(30);
            desc1         : String(60);
            desc2         : String(60);
            desc3         : String(60);
            desc4         : String(60);
            desc5         : String(60);
            field1        : String(100);
            field2        : String(100);
            field3        : String(100);
            field4        : String(100);
            field5        : String(100);
            text          : String(300);
            is_active     : Boolean;
        },
        // All value tables of the file (a large file is sent in parts): a table that is the only one of its
        // backend table in the portal and in the file is updated even when its description is a new one
        fileTables : array of {
            backend_table : String(100);
            description   : String(100);
        },
        // FULL: an empty Text cell clears the saved text. The values and tables that are not in the
        // file are deleted afterwards by RemoveReferenceDataNotInFile.
        mode : String(10)
    ) returns {
        success         : Boolean;
        message         : String;
        tablesCreated   : Integer;
        tablesUpdated   : Integer;
        tablesSkipped   : Integer;
        entriesCreated  : Integer;
        entriesUpdated  : Integer;
        entriesUnchanged : Integer;
        // first row of every value table that was created or changed (1 = first row sent)
        changedRows     : array of Integer;
        errors          : array of { row : Integer; message : String; };
    };

    // Full upload of reference data, last step (after every part of the file was saved without
    // errors): rows = the keys of the whole file. Reference data tables that are not in the file
    // are deleted with their values (kept when a search help uses them); the values of the tables
    // in the file that are not in the file are deleted.
    action RemoveReferenceDataNotInFile(
        rows : array of {
            backend_table : String(100);
            description   : String(100);
            field1        : String(100);
            field2        : String(100);
            field3        : String(100);
            field4        : String(100);
            field5        : String(100);
        }
    ) returns {
        success        : Boolean;
        message        : String;
        tablesDeleted  : Integer;
        entriesDeleted : Integer;
        kept           : array of String;
    };

    // Excel / file upload of values. Rows carry `value_table` (the ID) plus Field1..4, Text, Active.
    // A row with an existing key updates that entry, a new key creates one. Delta: entries that are not
    // in the file stay as they are. Full: they are deleted.
    // Every row is checked first; if any row breaks the key or length rules nothing is saved and the
    // row-level errors are returned.
    action UploadValueTableEntries(
        field_names : array of String(30),
        rows : array of {
            value_table : String(30);
            field1      : String(100);
            field2      : String(100);
            field3      : String(100);
            field4      : String(100);
            field5      : String(100);
            text        : String(300);
            is_active   : Boolean;
        },
        // DELTA (default): existing records are updated, new ones added, nothing is deleted.
        // FULL: the same, and the records that are not in the file are deleted (kept when still in use);
        // with any error in the file nothing is deleted.
        mode : String(10)
    ) returns {
        success  : Boolean;
        message  : String;
        created  : Integer;
        updated  : Integer;
        unchanged : Integer;
        deleted  : Integer;
        errors   : array of { row: Integer; message: String; };
    };

    // Saves a search help with its four field rows in one transaction.
    // An empty search_help_id creates a new one (SH0001...). Every rule of the design (at least one export,
    // reference field for import / export, description for used fields) is checked together.
    action SaveSearchHelp(
        search_help_id : String(30),
        description    : String(100),
        value_table    : String(30),
        max_results    : Integer,
        is_active      : Boolean,
        fields         : array of {
            position    : Integer;
            description : String(40);
            is_import   : Boolean;
            is_export   : Boolean;
            ref_field   : String(40);
        }
    ) returns { search_help_id: String; };

    // One file holds the search help and its fields together: Reference Data Table, Search Help Description,
    // Field Technical name, Import, Export (optional, from older files: Field, Field description, Active).
    // Rows are grouped by Value table + Description; the group becomes (or updates) a search help. The only
    // search help of a value table is updated even when its description is a new one, and keeps its ID.
    // Delta: search helps and fields that are not in the file stay as they are. Full: search helps that are
    // not in the file are deleted (kept when a screen field uses them).
    // A group with any error is skipped as a whole; the other groups are saved.
    action UploadSearchHelps(
        rows : array of {
            value_table       : String(100);
            description       : String(100);
            position          : Integer;
            technical_name    : String(30);
            field_description : String(40);
            is_import         : Boolean;
            is_export         : Boolean;
            ref_field         : String(100);
            is_active         : Boolean;
        },
        // DELTA (default): existing records are updated, new ones added, nothing is deleted.
        // FULL: the same, and the records that are not in the file are deleted (kept when still in use);
        // with any error in the file nothing is deleted.
        mode : String(10)
    ) returns {
        success        : Boolean;
        message        : String;
        helpsCreated   : Integer;
        helpsUpdated   : Integer;
        helpsUnchanged : Integer;
        helpsSkipped   : Integer;
        deleted       : Integer;              // FULL: records deleted because they are not in the file
        kept          : array of String;      // FULL: records not in the file that could not be deleted (why)
        errors         : array of { row : Integer; message : String; };
    };

    // Maintain Fields upload: one row per field. Fields are matched by Technical
    // name — a new name creates a field (Field ID generated, BF…/MF… by the chosen
    // Master Data Type), a known one is updated. Display / data type accept the
    // code or the name. The file is checked first: with any error nothing is saved.
    action UploadFieldMasters(
        rows : array of {
            // only needed when the technical name is used in several sections
            field_id       : String(40);
            technical_name : String(100);
            description    : String(200);
            display_type   : String(60);
            data_type      : String(60);
            length         : String(20);
            min_length     : String(20);
            // Search Help ID; null = column not in the file (search help left as it is),
            // '' = keep the one the field has, an ID = Input field with that search help (Search Help ticked)
            search_help    : String(60);
            // Search Help Description: mapped to an existing search help by its description;
            // null = column not in the file
            search_help_desc : String(200);
            // Description (long text) and Backend table ID (source table, e.g. BUT000);
            // empty or null = the saved value is kept
            long_description : String(500);
            source_table     : String(100);
            // Grid Field: true/false/null (null = column not in the file, leave as is)
            is_grid_field    : Boolean;
        },
        // used for the new fields of the file
        master_data_type : String(40),
        // DELTA (default): fields that are not in the file stay as they are.
        // FULL: the fields of this Master Data Type that are not in the file are deleted
        // (kept when a BP role or a search help uses them); with any error nothing is saved.
        mode : String(10)
    ) returns {
        success     : Boolean;
        message     : String;
        created     : Integer;
        updated     : Integer;
        unchanged   : Integer;
        deleted     : Integer;
        kept        : array of String;
        errors      : array of { row : Integer; message : String; };
    };

    // Assign Fields of a section. keep = true: a field that is already in another section
    // stays there and this section gets a copy of it (same technical name, own Field ID,
    // own value); false: the field moves here. With any error nothing is saved.
    action AssignFieldsToSection(
        group_id  : String(100),
        field_ids : array of String(40),
        keep      : Boolean
    ) returns {
        message : String;
        created : array of { field_id : String; copy_of : String; };
    };

    // Sections upload: puts fields into sections. One row per field: Master Data
    // Type, Parent Section (required), Sub Section (optional) — each by description
    // or Section ID — and Field Name (the field's Technical Name). With any error
    // nothing is saved.
    action UploadSectionFields(
        rows : array of {
            master_data_type : String(100);
            parent_section   : String(100);
            sub_section      : String(100);
            field            : String(100);
        },
        // DELTA (default): existing records are updated, new ones added, nothing is deleted.
        // FULL: the same, and the records that are not in the file are deleted (kept when still in use);
        // with any error in the file nothing is deleted.
        mode : String(10)
    ) returns {
        success   : Boolean;
        message   : String;
        updated   : Integer;
        unchanged : Integer;
        skipped   : Integer;
        deleted       : Integer;              // FULL: records deleted because they are not in the file
        kept          : array of String;      // FULL: records not in the file that could not be deleted (why)
        errors    : array of { row : Integer; message : String; };
    };

    // Sections upload: creates / updates sections. One row per section, or one
    // row per field of a section: Section ID (existing ID = update; empty or a
    // key of your own = the section with the same Master Data Type, Parent Section
    // and Label, else a new one, ID generated), Master Data Type, Label, Parent
    // Section (Section ID, label, or a key from the file) and Field ID
    // Copy a section with its field assignments (child sections are not copied)
    action CopySection(source_group_id : String(100)) returns {
        group_id    : String(100);
        description : String(100);
    };

    // (optional: the field is put into that section). With any error nothing
    // is saved.
    action UploadSections(
        rows : array of {
            section_id       : String(100);
            label            : String(100);
            master_data_type : String(100);
            section_type     : String(20);    // Parent Section / Child Section
            parent_section   : String(100);   // Section ID of the parent (for child sections)
            field            : String(100);   // Technical Field Name
        },
        // DELTA (default): existing records are updated, new ones added, nothing is deleted.
        // FULL: the same, and the records that are not in the file are deleted (kept when still in use);
        // with any error in the file nothing is deleted.
        mode : String(10)
    ) returns {
        success   : Boolean;
        message   : String;
        created   : Integer;
        updated   : Integer;
        unchanged : Integer;
        assigned  : Integer;
        deleted       : Integer;              // FULL: records deleted because they are not in the file
        kept          : array of String;      // FULL: records not in the file that could not be deleted (why)
        errors    : array of { row : Integer; message : String; };
    };

    // BP Roles upload: BP roles, their fields and the fields' screen layout. One row
    // per role field (the role columns repeated), or one row per role without a
    // field: BP Role ID, SAP Role Name, Description, BP Type, BP number required,
    // Sequence no (the role), Technical Field Name (or Field ID), Line Number, Line
    // label, Position, Description field position (None / Beside),
    // Required (the assignment). An existing role / assignment is updated (empty
    // cells keep their value), an unknown one is created; a new assignment is
    // Optional unless Required is Yes. field_sequence: the old Field Sequence
    // Number column, used for a field without a Line Number. With any error
    // nothing is saved.
    action UploadRoleFields(
        rows : array of {
            role_id            : String(100);
            sap_role_name      : String(100);
            description        : String(100);
            bp_type            : String(100);
            bp_number_required : String(20);
            role_sequence      : String(20);
            field              : String(100);
            field_sequence     : String(20);
            line_number        : String(20);
            line_label         : String(200);
            line_position      : String(20);
            desc_display       : String(20);
            required           : String(20);
        },
        // DELTA (default): existing records are updated, new ones added, nothing is deleted.
        // FULL: the same, and the records that are not in the file are deleted (kept when still in use);
        // with any error in the file nothing is deleted.
        mode : String(10)
    ) returns {
        success       : Boolean;
        message       : String;
        rolesCreated  : Integer;
        rolesUpdated  : Integer;
        assigned      : Integer;
        fieldsUpdated : Integer;
        unchanged     : Integer;
        deleted       : Integer;              // FULL: records deleted because they are not in the file
        kept          : array of String;      // FULL: records not in the file that could not be deleted (why)
        errors        : array of { row : Integer; message : String; };
    };

    // Field Assignment tab of a BP role, Save: the screen layout and field status
    // of the changed fields of one role, checked together with the role's other
    // fields (same rules as the upload). With any error nothing is saved.
    // section_order: all section (group) ids of the role in their new order; left
    // out or empty = the stored order is kept.
    // inactive_sections: all deactivated sections of the role; only stored with
    // save_inactive = true (an empty list then activates all of them).
    action SaveRoleFieldLayout(
        role_id : String(10),
        section_order : array of String(100),
        inactive_sections : array of String(100),
        save_inactive : Boolean,
        rows    : array of {
            field_id      : String(40);
            field_status  : String(10);
            line_number   : String(20);
            line_position : String(20);
            line_label    : String(200);
            desc_display  : String(20);
        }
    ) returns {
        success : Boolean;
        message : String;
        updated : Integer;
        errors  : array of { row : Integer; field_id : String; message : String; };
    };

    // S/4HANA API field mappings (Screen Setup > API Mappings) — maintained by
    // upload, and on the detail page through SaveAPIMapping.
    @readonly entity APIFieldMappings as projection on portal.APIFieldMapping;

    // The technical field names a mapping may use: every screen field and grid
    // column of Maintain Fields by technical name / source field, with or
    // without its source table in front (KNVV.WAERS). The upload and SaveAPIMapping
    // accept only these names; the picker of the detail page offers the selectable ones.
    function APIMappingFieldNames() returns array of {
        field_name   : String;
        field_ids    : String;   // the Field Master field(s) behind the name
        description  : String;
        selectable   : Boolean;  // own technical name of a field: offered in the picker
    };

    // Detail page save of one mapping: its field name (a name from
    // APIMappingFieldNames, not used by another mapping; empty = not mapped
    // yet).
    action SaveAPIMapping(
        mapping_id : String(10),
        field_name : String(80)
    ) returns { mapping_id : String; };

    // The S/4HANA API field list with a suggested field name per API property:
    // the saved mappings, else the portal's built-in suggestions, plus API
    // properties nobody is mapped to yet. Source of the API Mappings download.
    function APIFieldList() returns array of {
        field_name   : String;
        api_entity   : String;
        segment      : String;
        api_property : String;
        suggested_name : String; // no field name: the usual SAP field name
    };

    // API Mappings upload. Key: API Name + API Segment + API Property, API
    // Name is saved as uploaded; a row updates the saved mapping with its key or creates one.
    // Rows without a Technical Field Name are saved with an empty field name
    // (not mapped yet). A field name that is filled must be a field of Maintain
    // Fields. Rows with an error are not saved and come back in errors, the others
    // are saved. Delta: saved mappings that are not in the file stay as they are, and an
    // empty cell keeps the saved value. Full: the file replaces the saved mappings (same
    // mapping ID for the same key), only when the whole file is free of errors.
    action UploadAPIMappings(
        rows : array of {
            api_entity   : String(100);
            field_name   : String(100);
            segment      : String(100);
            api_property : String(100);
        },
        // DELTA (default): existing records are updated, new ones added, nothing is deleted.
        // FULL: the same, and the records that are not in the file are deleted (kept when still in use);
        // with any error in the file nothing is deleted.
        mode : String(10)
    ) returns {
        success   : Boolean;
        message   : String;
        created   : Integer;
        updated   : Integer;
        unchanged : Integer;
        skipped   : Integer;
        deleted       : Integer;              // FULL: records deleted because they are not in the file
        kept          : array of String;      // FULL: records not in the file that could not be deleted (why)
        errors    : array of { row : Integer; message : String; };
    };

    // API Mappings "Clear All": deletes every saved API mapping (each delete is in
    // the change history). Until mappings are uploaded again nothing can be sent to S/4HANA.
    action ClearAPIMappings() returns {
        success : Boolean;
        message : String;
        deleted : Integer;
    };

    entity ValidationRules as projection on portal.ValidationRule;

    // =========================================================================
    //  BUSINESS PARTNER CONFIGURATION
    // =========================================================================
    
    entity BPCategories as projection on portal.BPCategory;
    entity BPCategoryFields as projection on portal.BPCategoryField;
    entity BPRoles as projection on portal.BPRole;
    entity BPRoleFields as projection on portal.BPRoleField;
    entity BPRoleSections as projection on portal.BPRoleSection;
    @readonly entity BPRoleInactiveSections as projection on portal.BPRoleInactiveSection;
    entity BPRolePrereqFields as projection on portal.BPRolePrereqField;
    entity BPRoleDependencies as projection on portal.BPRoleDependency;

    // =========================================================================
    //  ACCOUNT ASSIGNMENT GROUPS
    // =========================================================================
    
    entity AccountGroups as projection on portal.AccountGroup;
    entity AccountGroupFields as projection on portal.AccountGroupField;

    // =========================================================================
    //  LOOKUP TABLES (Master Data Replicated from SAP)
    // =========================================================================
    
    entity CompanyCodes as projection on portal.LK_CompanyCode;
    entity SalesOrgs as projection on portal.LK_SalesOrg;
    entity DistChannels as projection on portal.LK_DistChannel;
    entity Divisions as projection on portal.LK_Division;
    entity PurchOrgs as projection on portal.LK_PurchOrg;
    entity PurchGroups as projection on portal.LK_PurchGroup;
    entity Plants as projection on portal.LK_Plant;
    entity PaymentTerms as projection on portal.LK_PaymentTerm;
    entity Countries as projection on portal.LK_Country;
    entity Currencies as projection on portal.LK_Currency;
    entity Industries as projection on portal.LK_Industry;
    entity MaterialTypes as projection on portal.LK_MaterialType;
    entity MaterialGroups as projection on portal.LK_MaterialGroup;
    entity SalesAreas as projection on portal.LK_SalesArea;
    entity ReconAccts      as projection on portal.LK_ReconAcct;
    entity Regions         as projection on portal.LK_Region;
    entity TaxCodes        as projection on portal.LK_TaxCode;
    entity PriceGroups     as projection on portal.LK_PriceGroup;
    entity SalesDistricts  as projection on portal.LK_SalesDistrict;
    entity Incoterms       as projection on portal.LK_Incoterms;
    entity AcctAssmtGrps   as projection on portal.LK_AcctAssmtGrp;
    entity TaxClasses      as projection on portal.LK_TaxClass;
    entity PaymentMethods  as projection on portal.LK_PaymentMethod;
    
    // Replication jobs (read-only)
    entity ReplicationLogs as projection on portal.ReplicationLog;

    // =========================================================================
    //  RELEASE STRATEGY CONFIGURATION
    // =========================================================================
    
    entity StrategyCharacteristics as projection on portal.StrategyCharacteristic {
        *,
        values : redirected to StrategyCharacteristicValues
    };
    entity StrategyCharacteristicValues as projection on portal.StrategyCharacteristicValue;
    entity ReleaseCodes as projection on portal.ReleaseCode {
        *,
        users  : redirected to ReleaseCodeUsers,
        scopes : redirected to ReleaseCodeScopes
    };
    entity ReleaseCodeUsers as projection on portal.ReleaseCodeUser;
    entity ReleaseCodeScopes as projection on portal.ReleaseCodeScope;
    entity ReleaseStrategies as projection on portal.ReleaseStrategy {
        *,
        values : redirected to ReleaseStrategyValues,
        steps  : redirected to ReleaseStrategySteps
    };
    entity ReleaseStrategyValues as projection on portal.ReleaseStrategyValue;
    entity ReleaseStrategySteps as projection on portal.ReleaseStrategyStep;

    // =========================================================================
    //  CHANGE REQUEST (Core Domain)
    // =========================================================================
    
    type ChangeRequestDraft {
        cr_id: String;
        cr_group_id: String;
        request_type: String;
        master_data_type_id: String;
        scenario_code: String;
        reference_object_no: String;
        business_justification: String;
        priority: String;
    }

    entity ChangeRequests as projection on portal.CRHeader {
        *, 
        bp_roles: redirected to CRBPRoles,
        field_values: redirected to CRFieldValues,
        attachments: redirected to CRAttachments
    }
    excluding { DraftAdministrativeData };

    entity CRBPRoles as projection on portal.CRBPRole;
    entity CRFieldValues as projection on portal.CRFieldValue;
    entity CRAttachments as projection on portal.CRAttachment;

    // =========================================================================
    //  RELEASE STRATEGY EXECUTION
    // =========================================================================
    
    entity CRReleaseStrategies as projection on portal.CRReleaseStrategy {
        *,
        steps: redirected to CRReleaseSteps
    };
    
    entity CRReleaseSteps as projection on portal.CRReleaseStep;
    entity CRApprovalDecisions as projection on portal.CRApprovalDecision;

    // =========================================================================
    //  AUDIT & NOTIFICATIONS (Read-Only)
    // =========================================================================
    
    entity AuditLogs as projection on portal.AuditLog;
    entity Notifications as projection on portal.Notification;

    // =========================================================================
    //  EXISTING BUSINESS PARTNER SEARCH & ROLE INSTANCES
    //  Used by Create BP screen in EXTEND mode
    // =========================================================================

    // Lightweight BP search result — returned by SearchExistingBPs
    type ExistingBPResult {
        bp_number    : String(10);
        name         : String(100);
        category     : String(40);
        account_group: String(10);
        country      : String(3);
        city         : String(40);
        status       : String(20);
    }

    // One saved prerequisite-field combination for a role on a specific BP.
    // e.g. FLCU01 extended to Company Code 1000 AND Company Code 2000 → 2 instances.
    type BPRoleInstanceResult {
        instance_no  : Integer;
        key_label    : String(200);      // human-readable: "1000 — Intellect LK"
        key_values   : String(1000);     // JSON by field_id: {"BPF100":"1000"}
        field_values : LargeString;      // JSON by field_id: all field values for this instance
    }

    // Search for existing BPs by number/name/country.
    // Returns a filtered list the user can select from.
    function SearchExistingBPs(
        query      : String,
        country    : String,
        category   : String
    ) returns array of ExistingBPResult;

    // Get the existing role-extension instances for one BP + role.
    // E.g. BP 1000001 extended to FLCU01 for company codes 1000 and 2000 → 2 rows.
    function GetBPRoleInstances(
        bp_number  : String,
        role_id    : String
    ) returns array of BPRoleInstanceResult;

    // Get the general header data of one existing BP (pre-fill for extend mode).
    function GetExistingBPData(
        bp_number  : String
    ) returns {
        bp_number    : String(10);
        name         : String(100);
        name2        : String(100);
        category     : String(40);
        account_group: String(10);
        country      : String(3);
        city         : String(40);
        street       : String(60);
        telephone    : String(30);
        email        : String(100);
        existing_roles : array of String;   // role_ids already assigned to this BP
        // JSON { values: {field_id: value}, grids: {field_id: [{column: value}]} }
        // — every general-data field of the BP, to pre-fill the form
        field_values   : LargeString;
    };

    // =========================================================================
    //  BP CREATION — SAVE TO INTERMEDIATE TABLE
    //  Called by Save Draft (submit=false) and Save & Create (submit=true).
    // =========================================================================
    action SaveBPChangeRequest(
        cr_id                  : String(20),
        request_type           : String(10),
        bp_category            : String(20),
        account_group          : String(10),
        reference_object_no    : String(20),
        bp_number              : String(20),
        business_justification : String(2000),
        priority                : String(10),
        submit                 : Boolean,
        bp_roles               : array of {
            role_id       : String(10);
            instance_no   : Integer;
            auto_pulled   : Boolean;
        },
        field_values           : array of {
            role_id        : String(10);
            instance_no    : Integer;
            field_id       : String(40);
            // Grid-type fields only (FieldMaster.grid = true): which
            // GridColumn a value belongs to, and which row (1-based) —
            // mirrors CRFieldValue's own column_name/counter. Left unset
            // ('' / 0) for ordinary single-value fields.
            column_name    : String(20);
            counter        : Integer;
            new_value      : String(2000);
            source_level   : String(20);
            prereq_indicator : Boolean;
        }
    ) returns {
        cr_id   : String(20);
        status  : String(20);
        message : String(200);
    };

    // =========================================================================
    //  CUSTOM ACTIONS & FUNCTIONS - CHANGE REQUESTS
    // =========================================================================

    // Save one or more attachments against a Change Request
    action SaveCRAttachments(
        cr_id       : String(20),
        attachments : array of {
            file_name       : String(200);
            mime_type       : String(80);
            size_bytes      : Integer64;
            object_store_uri: String(500);
            description     : String(500);
        }
    ) returns {
        success : Boolean;
        message : String;
        saved   : Integer;
    };

    // Delete (DRAFT) or Cancel (IN_APPROVAL) a change request
    action DeleteChangeRequest(
        cr_id   : String,
        reason  : String
    ) returns {
        success : Boolean;
        message : String;
    };

    // Submit a change request for approval
    action submitChangeRequest(
        cr_id: String
    ) returns {
        success: Boolean;
        message: String;
        strategy_id: String;
    };

    // An approver changes the data of the BP roles in their release code's
    // scope before deciding (see the handler in mdm-service.js).
    @(requires: 'Approver')
    action saveApproverChanges(
        cr_id            : String(20),
        step_number      : Integer,
        // modifiedAt of the request as the approver saw it
        seen_modified_at : String,
        field_values     : array of {
            role_id        : String(10);
            instance_no    : Integer;
            field_id       : String(40);
            column_name    : String(20);
            counter        : Integer;
            new_value      : String(2000);
            source_level   : String(20);
            prereq_indicator : Boolean;
        }
    ) returns {
        success     : Boolean;
        message     : String;
        changed     : Integer;
        // the request's modifiedAt after the change: the version the decision is made on
        modified_at : String;
    };

    // Release/Approve a step in the workflow — human decision made inside
    // the app's own UI, so this is gated by the normal Approver scope.
    @(requires: 'Approver')
    action approveReleaseStep(
        cr_id: String,
        step_number: Integer,
        comment: String,
        action: String, // APPROVE | REJECT | SEND_BACK
        // modifiedAt of the request as the approver saw it: the decision is
        // refused when the requester has changed the request since then
        seen_modified_at: String
    ) returns {
        success: Boolean;
        message: String;
        next_step: Integer;
        // Set when this decision was the last approval: the S/4HANA posting
        // is attempted straight away and its outcome is reported here.
        fullyApproved: Boolean;
        postingAttempted: Boolean;
        postingSuccess: Boolean;
        postingMessage: String;
        postedObjectNo: String;
    };

    // Callback for SAP Build Process Automation — called from a Connector
    // step added to the CR_Approval process's Approve/Reject branches, so
    // an approver's decision in BPA's Inbox actually updates this app's
    // own state and (on approval) automatically notifies the next stage's
    // approver(s). Shares its core logic with approveReleaseStep.
    //
    // Deliberately left PUBLIC at the XSUAA layer (`requires: 'any'`)
    // rather than gated by an app scope. BPA's Connector step is a
    // technical caller, not a logged-in user — getting a client-credentials
    // token to reliably carry a custom scope is its own can of worms (see
    // the handler below for the actual protection: a shared secret header,
    // checked in code, independent of XSUAA). If a proper OAuth2 scope-based
    // setup is set up instead, swap this back to a dedicated scope and
    // remove the header check in the handler.
    @(requires: 'any')
    action recordApprovalDecision(
        cr_id: String,
        step_number: Integer,
        decision: String, // APPROVE | REJECT | SEND_BACK
        comment: String,
        actor: String
    ) returns {
        success: Boolean;
        message: String;
        nextStageTriggered: Boolean;
        fullyApproved: Boolean;
        postingAttempted: Boolean;
        postingSuccess: Boolean;
        postingMessage: String;
        postedObjectNo: String;
    };

    // Post a change request to SAP
    action postChangeRequest(
        cr_id: String
    ) returns {
        success: Boolean;
        message: String;
        posted_object_no: String;
    };

    // Get available actions for a CR
    function getAvailableActions(
        cr_id: String
    ) returns {
        actions: array of {
            action: String;
            available: Boolean;
            reason: String;
        };
    };

    // Current logged-in user's ID — used by the frontend (My Approvals inbox)
    // to resolve "my" pending approvals via ReleaseCodeUser without hardcoding
    // a user. Read-only, no side effects.
    function getCurrentUser() returns {
        user_id: String;
    };

    // Get release strategy for a CR
    function determineReleaseStrategy(
        master_data_type_id: String,
        scenario_code: String,
        values: array of {
            characteristic_id: String;
            value: String;
        }
    ) returns {
        strategy_id: String;
        steps_count: Integer;
        estimated_duration_hours: Integer;
    };

    // Replicate lookup tables from SAP
    action syncLookupTable(
        table_name: String
    ) returns {
        success: Boolean;
        message: String;
        rows_synced: Integer;
    };

    // Get field configuration for a role
    function getFieldsForRole(
        role_id: String
    ) returns {
        fields: array of {
            field_id: String;
            description: String;
            status: String; // REQUIRED | OPTIONAL | SUPPRESS
            value_table_id: String;
            display_type: String;
        };
    };

    // =========================================================================
    //  CUSTOM ACTIONS & FUNCTIONS - FIELD MASTER OPERATIONS
    // =========================================================================

    action ActivateField(field_id: String) returns {
        success: Boolean;
        message: String;
    };

    action BulkActivateFields(fieldIds: array of String) returns {
        success: Boolean;
        activated: Integer;
        failed: Integer;
    };

    action DeleteField(field_id: String) returns {
        success: Boolean;
        message: String;
    };

    action BulkDeleteFields(fieldIds: array of String) returns {
        success: Boolean;
        deleted: Integer;
        failed: Integer;
    };

    function GetFieldsByMasterDataType(masterDataTypeId: String) 
        returns array of {
            field_id     : String;
            description  : String;
            data_type    : String;
            display_type : String;
            source_table : String;
        };

    function ValidateField(field_id: String, value: String) returns {
        isValid: Boolean;
        errorMessage: String;
    };
}

// =============================================================================
//  REPORTING SERVICE (Optional - for dashboards)
// =============================================================================

service ReportingService {
    
    // Change Request Dashboard
    type CRSummary {
        total_count: Integer;
        draft_count: Integer;
        in_approval_count: Integer;
        approved_count: Integer;
        rejected_count: Integer;
        posted_count: Integer;
    }

    function getCRSummary(
        date_from: Date,
        date_to: Date
    ) returns CRSummary;

    // Approval Workload by Role
    type ApprovalWorkload {
        role_id: String;
        role_description: String;
        pending_count: Integer;
        overdue_count: Integer;
        average_duration_hours: Decimal;
    }

    function getApprovalWorkload() returns array of ApprovalWorkload;

    // Field Usage Statistics
    type FieldUsageStats {
        field_id: String;
        field_description: String;
        usage_count: Integer;
        most_common_value: String;
    }

    function getFieldUsageStats(
        master_data_type_id: String
    ) returns array of FieldUsageStats;

    // Read-only projections for reporting
    entity CRHeaderReporting as projection on portal.CRHeader;
    entity CRApprovalHistoryReporting as projection on portal.CRApprovalDecision;
    entity AuditLogReporting as projection on portal.AuditLog;
}
// The section's technical name is no longer entered on screen: the server
// fills it with the generated Section ID (FieldGroups before-CREATE in
// mdm-service.js). The column was already nullable in the database.
annotate MDMPortalService.FieldGroups with {
    technical_name @mandatory: false;
};
