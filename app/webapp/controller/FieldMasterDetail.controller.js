sap.ui.define(
  [
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/ui/core/format/DateFormat",
    "sap/m/Dialog",
    "sap/m/Button",
    "sap/m/Input",
    "sap/m/Label",
    "sap/m/Select",
    "mdm/portal/control/SearchComboBox",
    "sap/m/Switch",
    "sap/ui/core/Item",
    "sap/ui/layout/form/SimpleForm",
    "mdm/portal/util/TechnicalName",
    "sap/m/Text",
    "sap/m/Table",
    "sap/m/Column",
    "sap/m/ColumnListItem",
    "sap/m/VBox",
    "sap/m/Toolbar",
    "sap/m/Title",
    "sap/m/ToolbarSpacer",
    "sap/m/HBox",
    "sap/ui/layout/Grid",
    "sap/ui/layout/GridData",
    "sap/m/FlexItemData",
    "mdm/portal/util/ChangeHistory",
  ],
  function (
    Controller,
    JSONModel,
    Filter,
    FilterOperator,
    Sorter,
    MessageToast,
    MessageBox,
    DateFormat,
    Dialog,
    Button,
    Input,
    Label,
    Select, SearchComboBox,
    Switch,
    Item,
    SimpleForm,
    TechnicalName,
    Text,
    Table,
    Column,
    ColumnListItem,
    VBox,
    Toolbar,
    Title,
    ToolbarSpacer,
    HBox,
    Grid,
    GridData,
    FlexItemData,
    ChangeHistory,
  ) {
    "use strict";

    var oDateFmt = DateFormat.getDateTimeInstance({ style: "medium" });

    return Controller.extend("mdm.portal.controller.FieldMasterDetail", {
      // ── Formatters ───────────────────────────────────────────────

      // Usage tab field status: same text and colour as the BP Role / Account Group / BP Category screens
      formatStatusText: function (sStatus) {
        if (sStatus === "REQUIRED") { return "Required"; }
        if (sStatus === "OPTIONAL") { return "Optional"; }
        if (sStatus === "SUPPRESS") { return "Suppress"; }
        if (sStatus === "PREREQ")   { return "Prerequisite"; }
        return sStatus || "—";
      },
      // a role that also has the field as a prerequisite field: "Required · Prerequisite"
      formatUsageStatusText: function (sStatus, bPrereq) {
        var sText = this.formatStatusText(sStatus);
        return bPrereq && sStatus !== "PREREQ" ? sText + " · Prerequisite" : sText;
      },
      formatStatusState: function (sStatus) {
        if (sStatus === "REQUIRED" || sStatus === "PREREQ") { return "Warning"; }
        if (sStatus === "SUPPRESS") { return "Error"; }
        return "Information";
      },

      // ── Lifecycle ────────────────────────────────────────────────

      onInit: function () {
        // Role assignments added on the Usage tab, written when the field is saved
        this.getView().setModel(new JSONModel({ items: [], saved: [], rows: [] }), "pend");
        this.getView().setModel(new JSONModel({ items: [] }), "history");
        // Grid columns added to a field that is not saved yet - written with the field
        this.getView().setModel(new JSONModel({ items: [] }), "pendCols");
        // Dropdown values and Search Help wiring being edited on the detail page
        this.getView().setModel(new JSONModel({ options: [] }), "dd");
        this.getView().setModel(new JSONModel({ fields: [], valueTable: "", backendTable: "", maxResults: "", inputFields: "" }), "shInfo");
        // Rows of the Check ID chosen for SAP Level Validation (Validation tab)
        this.getView().setModel(new JSONModel({ items: [] }), "sapChk");
        this._aSapChecks = [];
        this._oViewModel = new JSONModel({
          busy: false,
          isNew: false,
          editMode: false,
          isDirty: false,
          selectedTab: "general",
          displayKey: "",
          searchHelpOn: false,
        });
        this.getView().setModel(this._oViewModel, "view");

        // Load all lookup dropdowns into a separate JSON model
        this._loadLookups();

        var oRouter = this.getOwnerComponent().getRouter();
        oRouter
          .getRoute("fieldMasterDetail")
          .attachPatternMatched(this._onRouteMatched, this);
        this.getView().attachModelContextChange(this._syncDecimals, this);
      },

      // ── Lookup loader ────────────────────────────────────────────

      _loadLookups: function () {
        var oModel = this.getOwnerComponent().getModel();
        var oLookupsModel = new JSONModel({
          displayTypes: [],
          displayTypesField: [],
          valueTables: [],
          validationRules: [],
          validationRulesAll: [],
          dataTypes: [],
          masterDataTypes: [],
          mainGroups: [],
          gridFields: [],
        });
        oLookupsModel.setSizeLimit(10000);   // the default of 100 hides search helps beyond the 100th
        this.getView().setModel(oLookupsModel, "lookups");

        oModel
          .bindList("/MetaDisplayTypes", null, [new Sorter("sequence")])
          .requestContexts(0, 50)
          .then(function (aCtx) {
            var aTypes = aCtx.map(function (c) {
              return {
                key: c.getProperty("display_type_id"),
                text: c.getProperty("display_type_name"),
              };
            });
            oLookupsModel.setProperty("/displayTypes", aTypes);
            // the field's own Display Type list also offers Grid (stored as the field's grid flag).
            // Search Help is not a Display Type of the field any more: it is the "Search Help"
            // check box next to Data Check (an Input field with a search help is still
            // stored as display type SEARCH_HELP, so the BP request screens are unchanged).
            oLookupsModel.setProperty("/displayTypesField", aTypes
              .filter(function (t) { return t.key !== "SEARCH_HELP"; }));
          });

        oModel
          .bindList("/MasterDataTypes", null, [new Sorter("sequence")], [new Filter("active", FilterOperator.EQ, true)])
          .requestContexts(0, 100)
          .then(function (aCtx) {
            oLookupsModel.setProperty(
              "/masterDataTypes",
              aCtx.map(function (c) {
                return {
                  key: c.getProperty("master_data_type_id"),
                  text: c.getProperty("description"),
                };
              }),
            );
          });

        // Fields ticked as Grid Field (the Add Grid Column picker): read fresh each
        // time the dialog opens, see _loadGridFieldList.
        oLookupsModel.setProperty("/gridFields", []);

        oModel
          .bindList("/MetaDataTypes", null, [new Sorter("sequence")])
          .requestContexts(0, 50)
          .then(function (aCtx) {
            oLookupsModel.setProperty(
              "/dataTypes",
              aCtx.map(function (c) {
                return {
                  key: c.getProperty("code"),
                  text: c.getProperty("code"),
                };
              }),
            );
          });

        // Search helps: loaded by _onRouteMatched (each time a field is opened)

        // SAP Level Validation
        //  - checks and their parameters: live from SAP (CheckRegistrySet, one row per
        //    check per parameter) — the dropdown offers each Check ID once
        //  - mapping SAP parameter -> screen field: the portal's own SapChecks table
        //  - all fields, to pick a parameter's Ref screen field from
        this._loadSapCheckRegistry();
        this._loadSapCheckMapping();
        oModel
          .bindList("/FieldMasters", null, [new Sorter("field_id")], [], { $select: "field_id,technical_name,description" })
          .requestContexts(0, 5000)
          .then(function (aCtx) {
            oLookupsModel.setProperty("/allFields", [{ key: "", text: "— Not mapped —" }].concat(aCtx.map(function (c) {
              return { key: c.getProperty("field_id"),
                       text: (c.getProperty("description") || c.getProperty("technical_name")) + " (" + c.getProperty("field_id") + ")" };
            })));
            this._refreshSapCheckDetail();
          }.bind(this))
          .catch(function () { /* the Ref screen field list stays empty */ });

        oModel
          .bindList("/ValidationRules", null, [new Sorter("validation_id")])
          .requestContexts(0, 200)
          .then(function (aCtx) {
            var aItems = [{ key: "", text: "— None —" }];
            aCtx.forEach(function (c) {
              aItems.push({
                key: c.getProperty("validation_id"),
                fn: c.getProperty("function_name"),
                text: c.getProperty("validation_id"),
              });
            });
            oLookupsModel.setProperty("/validationRulesAll", aItems);
            this._syncValidationRules();
          }.bind(this));

        oModel
          .bindList(
            "/FieldGroups",
            null,
            [new Sorter("sequence")],
            [new Filter("parent_group_id_group_id", FilterOperator.EQ, null)],
          )
          .requestContexts(0, 100)
          .then(function (aCtx) {
            oLookupsModel.setProperty(
              "/mainGroups",
              aCtx.map(function (c) {
                return {
                  key: c.getProperty("group_id"),
                  text:
                    c.getProperty("group_id") +
                    " — " +
                    c.getProperty("description"),
                };
              }),
            );
          });
      },

      // ── Route matched ────────────────────────────────────────────

      _onRouteMatched: function (oEvent) {
        var sRaw     = decodeURIComponent(oEvent.getParameter("arguments").fieldId);
        var sFieldId = sRaw === "NEW" ? "NEW" : sRaw.toUpperCase();
        this._oRouteArgs = oEvent.getParameter("arguments");
        // Coming back from a screen opened out of the Usage tab (a BP role): the
        // field is still bound with whatever was being edited - keep it as it is.
        var bBack = this._bOpenedFromUsage;
        this._bOpenedFromUsage = false;
        this._sCurFieldId = sFieldId;
        // no duplicate message left over from the field that was open before
        this._sTechNameCheckToken = null;
        this.byId("inTechnicalName").setValueState("None");
        this.byId("inLength").setValueState("None");
        this.byId("inMinLength").setValueState("None");
        this._loadSearchHelps();   // pick up search helps created since the page was first opened
        if (bBack && sFieldId !== "NEW" && this.getView().getBindingContext()) {
          return;
        }
        // Reset dirty flag on every navigation; an existing field opens read-only
        this._oViewModel.setProperty("/isDirty", false);
        this._oViewModel.setProperty("/editMode", false);
        this.getView().getModel("pend").setProperty("/items", []);
        this.getView().getModel("pendCols").setProperty("/items", []);
        this._oViewModel.setProperty("/gridColumnCount", "");
        this._sVtShown = undefined;   // force the Value Table Details box to refresh
        this.getView().getModel("pend").setProperty("/saved", []);
        this.getView().getModel("pend").setProperty("/prereq", []);
        this._resetDataEntry();
        this._refreshUsageRows();

        if (sFieldId === "NEW") {
          // A new field starts on the General tab with an empty change log -
          // never on the tab / log rows of the field that was open before.
          this._oViewModel.setProperty("/selectedTab", "general");
          var oTabs = this.byId("detailTabs");
          if (oTabs) { oTabs.setSelectedKey("general"); }
          this._oViewModel.setProperty("/clCreatedAt", "—");
          this._oViewModel.setProperty("/clCreatedBy", "—");
          this._oViewModel.setProperty("/clModifiedAt", "—");
          this._oViewModel.setProperty("/clModifiedBy", "—");
          this._createNewField();
        } else {
          this._bindField(sFieldId);
        }
        // data arrives asynchronously: re-check once it has rendered
        [150, 600, 1500].forEach(function (n) { setTimeout(this._syncDecimals.bind(this), n); }.bind(this));
        if (this._oViewModel.getProperty("/selectedTab") === "changelog") {
          setTimeout(this._loadChangeLog.bind(this), 300);
        }
      },

      // ── Binding ──────────────────────────────────────────────────

      _bindField: function (sFieldId) {
        this._oViewModel.setProperty("/isNew", false);
        this._oViewModel.setProperty("/busy", true);

        // Make sure the field exists before binding the page to it.
        this.getView().getModel()
          .bindList("/FieldMasters", null, [],
            [new Filter("field_id", FilterOperator.EQ, sFieldId)], { $select: "field_id" })
          .requestContexts(0, 1)
          .then(function (aCtx) {
            if (!aCtx.length) {
              this._oViewModel.setProperty("/busy", false);
              MessageToast.show("Field not found");
              this.onNavBack();
              return;
            }
            this._bindFieldById(aCtx[0].getProperty("field_id"));
          }.bind(this));
      },

      _bindFieldById: function (sFieldId) {
        var sPath = "/FieldMasters('" + sFieldId + "')";
        this.getView().bindObject({
          path: sPath,
          parameters: {
            $select: [
              "field_id", "technical_name", "description", "long_description", "data_type", "length", "min_length", "decimals",
              "sap_validation", "sap_check_id",
              "master_data_type_master_data_type_id", "display_type", "active", "grid", "source_table", "source_field",
              "main_group_group_id", "sub_group_group_id",
              "search_help_search_help_id", "validation_validation_id",
              "validation_mode", "validation_trigger", "message_type", "message_text"
            ].join(","),
            $expand: [
              "main_group($select=group_id,description)",
              "sub_group($select=group_id,description)",
              "search_help($select=search_help_id,description)",
              "validation($select=validation_id,function_name,description,input_param_1,input_param_2,input_param_3,error_message)",
            ].join(","),
            $$updateGroupId: "fieldMasterUpdate", // holds changes until submitBatch
          },
          events: {
            change: function () {
              // Runs on every (re)bind - also when the data is already cached and
              // dataReceived does not fire - so the Value Table select and the
              // details box always match the field, however late the data arrives.
              var oCtx = this.getView().getBindingContext();
              if (!oCtx) { return; }
              oCtx.requestObject().then(function (oData) {
                if (oData) {
                  this._updateSapCheckDetail(oData.sap_check_id);
                  this._showFieldValueTable(oData);
                  this._loadDataEntry(oData.field_id);
                  // the Usage tab may already be the open tab, so it is not selected
                  // by the user and would otherwise stay empty
                  this._loadUsage();
                }
              }.bind(this));
            }.bind(this),
            dataReceived: function () {
              this._oViewModel.setProperty("/busy", false);
              var oCtx = this.getView().getBindingContext();
              if (!oCtx) {
                MessageToast.show("Field not found");
                this.onNavBack();
                return;
              }
              oCtx.requestObject().then(
                function (oData) {
                  this._updateHeader(oData);
                  this._updateValueTablePreview(oData.search_help_search_help_id);
                  this._updateValidationPreview(oData.validation);
                  this._loadSubGroups(oData.main_group_group_id);
                }.bind(this),
              );
            }.bind(this),
          },
        });
      },

      // ── New field ────────────────────────────────────────────────

      _createNewField: function () {
        this._oViewModel.setProperty("/isNew", true);
        this._oViewModel.setProperty("/editMode", true);
        this._oViewModel.setProperty("/busy", true);

        var oModel = this.getView().getModel();

        Promise.all([
          oModel
            .bindList("/MetaDataTypes", null, [new Sorter("sequence")])
            .requestContexts(0, 1),
          oModel
            .bindList("/MetaDisplayTypes", null, [new Sorter("sequence")])
            .requestContexts(0, 1),
        ])
          .then(
            function (aResults) {
              var sDefaultDataType = aResults[0].length
                ? aResults[0][0].getProperty("code")
                : "";
              var sDefaultDisplayType = aResults[1].length
                ? aResults[1][0].getProperty("display_type_id")
                : "";

              var oListBinding = oModel.bindList("/FieldMasters", null, [], [], {
                $$updateGroupId: "fieldMasterUpdate"
              });
              // Keep a reference so the transient row is not discarded by the
              // OData V4 model before submitBatch sends its POST.
              this._oCreateListBinding = oListBinding;
              var oContext = oListBinding.create({
                technical_name: "",
                master_data_type_master_data_type_id: null,
                description: "",
                long_description: null,
                data_type: sDefaultDataType,
                length: 10,
                min_length: null,
                sap_validation: false,
                sap_check_id: null,
                decimals: null,
                display_type: sDefaultDisplayType,
                validation_mode: "RULE",
                validation_trigger: "FIELD",
                message_type: "ERROR",
                active: true,
                grid: false,
                is_grid_field: false,
                source_table: "",
                source_field: "",
              });
              // If the previous page was an existing field, the view still
              // carries the object binding _bindField set up via bindObject().
              // An object binding's context takes precedence over
              // setBindingContext, so without unbinding it first the form
              // keeps showing that old record's data instead of a blank one —
              // the same issue already fixed in onCopy below.
              this.getView().unbindObject();
              this.getView().setBindingContext(oContext);
              this._clearValueHelp();
              this._updateHeader({ field_id: "New Field", description: "" });
              this._oViewModel.setProperty("/busy", false);
            }.bind(this),
          )
          .catch(
            function () {
              var oListBinding = oModel.bindList("/FieldMasters", null, [], [], {
                $$updateGroupId: "fieldMasterUpdate"
              });
              this._oCreateListBinding = oListBinding;
              var oContext = oListBinding.create({
                technical_name: "",
                description: "",
                long_description: null,
                data_type: "",
                length: 10,
                min_length: null,
                sap_validation: false,
                sap_check_id: null,
                decimals: null,
                display_type: "",
                validation_mode: "RULE",
                validation_trigger: "FIELD",
                message_type: "ERROR",
                active: true,
                grid: false,
                is_grid_field: false,
                source_table: "",
                source_field: "",
              });
              this.getView().unbindObject();
              this.getView().setBindingContext(oContext);
              this._clearValueHelp();
              this._updateHeader({ field_id: "New Field", description: "" });
              this._oViewModel.setProperty("/busy", false);
            }.bind(this),
          );
      },

      // ── Header helpers ───────────────────────────────────────────

      _updateHeader: function (oData) {
        // Guard against late-resolving promises firing after the view has
        // been destroyed or rebound to a different field (route changed,
        // user navigated away/back quickly, etc.) — mirrors the same
        // destroyed-view race-condition fix already applied on the
        // BP Roles detail screen.
        var oView = this.getView();
        if (!oView || oView.bIsDestroyed) { return; }

        var oTitle = this.byId("pageTitle");
        if (!oTitle) { return; }

        var sTitle = oData.field_id
          ? oData.field_id +
            (oData.description ? " — " + oData.description : "")
          : "New Field" + (oData.description ? " — " + oData.description : "");
        oTitle.setText(sTitle);
        var oCrumb = this.byId("pageBreadcrumb");
        if (oCrumb) { oCrumb.setCurrentLocationText(oData.field_id || "New Field"); }

        var oStatus = this.byId("attrStatus");
        if (oStatus) { oStatus.setText(oData.active ? "Active" : "Inactive"); }

        var oCreated = this.byId("attrCreated");
        if (oCreated) { oCreated.setText(oData.createdBy || "—"); }

        var oDate = this.byId("attrDate");
        if (oDate) {
          oDate.setText(
            oData.createdAt ? oDateFmt.format(new Date(oData.createdAt)) : "—",
          );
        }

        var oModified = this.byId("attrModified");
        if (oModified) {
          oModified.setText(
            oData.modifiedAt ? oDateFmt.format(new Date(oData.modifiedAt)) : "—",
          );
        }
      },

      // ── Dirty flag ───────────────────────────────────────────────

      // Length / Decimals take digits only (no e, +, - or decimal point)
      onDigitsChange: function (oEvent) {
        var oIn = oEvent.getSource();
        var sVal = oIn.getValue();
        var sClean = sVal.replace(/\D/g, "");
        if (sClean !== sVal) { oIn.setValue(sClean); }
        this.onFieldChange();
      },

      onFieldChange: function () {
        this._oViewModel.setProperty("/isDirty", true);
        if (this._oViewModel.getProperty("/isNew")) {
          var oCtx = this.getView().getBindingContext();
          var sDesc = oCtx ? oCtx.getProperty("description") : (this.byId("inDescription").getValue() || "");
          this._updateHeader({ field_id: "", description: sDesc });
        }
      },

      // Decimals: digits only, and fewer than the Length (a 30-long decimal can have 0-29 decimals)
      _decimalsError: function () {
        var sDec = (this.byId("inDecimals").getValue() || "").trim();
        if (sDec === "") { return ""; }
        var iDec = Number(sDec);
        var sLen = (this.byId("inLength").getValue() || "").trim();
        if (!Number.isInteger(iDec) || iDec < 0) { return "Decimals must be a whole number of 0 or more."; }
        if (sLen === "") { return "Enter a Max Length when Decimals are set."; }
        if (iDec >= Number(sLen)) { return "Decimals must be smaller than the Max Length (" + sLen + ")."; }
        return "";
      },
      onDecimalsChange: function (oEvent) {
        this.onDigitsChange(oEvent);
        var sErr = this._decimalsError();
        var oIn = this.byId("inDecimals");
        oIn.setValueState(sErr ? "Error" : "None");
        oIn.setValueStateText(sErr);
      },
      onLengthChange: function (oEvent) {
        this.onDigitsChange(oEvent);
        var sErr = this._decimalsError();
        var oIn = this.byId("inDecimals");
        oIn.setValueState(sErr ? "Error" : "None");
        oIn.setValueStateText(sErr);
        this._showLengthState();
      },
      onMinLengthChange: function (oEvent) {
        this.onDigitsChange(oEvent);
        this._showLengthState();
      },

      // Max Length is required (a whole number above 0); Min Length is optional
      // but may not exceed the Max Length. Returns { max: "...", min: "..." } errors.
      _lengthErrors: function () {
        var sMax = (this.byId("inLength").getValue() || "").trim();
        var sMin = (this.byId("inMinLength").getValue() || "").trim();
        var o = { max: "", min: "" };
        if (sMax === "") { o.max = "Max Length is required."; }
        else if (!(Number(sMax) > 0)) { o.max = "Max Length must be greater than 0."; }
        if (sMin !== "" && sMax !== "" && !o.max && Number(sMin) > Number(sMax)) {
          o.min = "Min Length cannot be greater than the Max Length (" + sMax + ").";
        }
        return o;
      },
      _showLengthState: function () {
        var o = this._lengthErrors();
        var oMax = this.byId("inLength"), oMin = this.byId("inMinLength");
        oMax.setValueState(o.max ? "Error" : "None");
        oMax.setValueStateText(o.max);
        oMin.setValueState(o.min ? "Error" : "None");
        oMin.setValueStateText(o.min);
        this._showLengthRuleParams();
      },

      // ── SAP Level Validation ─────────────────────────────────────

      onSapValidationChange: function (oEvent) {
        var oCtx = this.getView().getBindingContext();
        if (!oEvent.getParameter("selected")) {
          this._dropSapValidation();
        }
        this._updateSapCheckDetail(oCtx && oCtx.getProperty("sap_check_id"));
        this.onFieldChange();
      },

      // Data Check off: the field validates as before, no Check ID kept
      _dropSapValidation: function () {
        var oCtx = this.getView().getBindingContext();
        if (oCtx && oCtx.getProperty("sap_check_id")) { oCtx.setProperty("sap_check_id", null); }
        // the Validation tab exists only while SAP Level Validation is ticked
        if (this._oViewModel.getProperty("/selectedTab") === "validation") {
          this._oViewModel.setProperty("/selectedTab", "general");
          this.byId("detailTabs").setSelectedKey("general");
        }
        this._updateSapCheckDetail(null);
      },

      onSapCheckChange: function (oEvent) {
        this._updateSapCheckDetail(oEvent.getSource().getSelectedKey());
        this.onFieldChange();
      },

      // Same source as the Maintain Search Helps list. Read again each time a field
      // is opened, so a search help created meanwhile is offered without a page reload.
      _loadSearchHelps: function () {
        var oLookupsModel = this.getView().getModel("lookups");
        return this.getOwnerComponent().getModel()
          .bindList("/SearchHelps", null, [new Sorter("search_help_id")], [],
            { $select: "search_help_id,description", $$groupId: "$direct" })
          .requestContexts(0, 5000)
          .then(function (aCtx) {
            var aItems = [{ key: "", text: "" }];
            aCtx.forEach(function (c) {
              aItems.push({
                key: c.getProperty("search_help_id"),
                text:
                  c.getProperty("search_help_id") +
                  " \u2014 " + c.getProperty("description"),
              });
            });
            oLookupsModel.setProperty("/searchHelps", aItems);
            oLookupsModel.setProperty("/searchHelpsList", aItems.slice(1));   // without empty entry (Add Grid Column dialog)
            // the open field's own search help stays in the list (added if missing)
            var oCtx = this.getView().getBindingContext();
            var oData = oCtx && oCtx.getObject();
            if (oData) { this._showFieldValueTable(oData); }
          }.bind(this))
          .catch(function (oErr) {
            MessageToast.show("Could not load Search Helps: " + oErr.message);
          });
      },

      // Checks and the names of their input slots, read live from SAP
      // (ZMDM_VALIDATION_SRV/CheckRegistrySet via the service entity SapCheckRegistry):
      // one row per check, inputs in Param1–Param5. Sorted here: the registry is a
      // pass-through to SAP, so ordering is not left to the remote service.
      _loadSapCheckRegistry: function () {
        var oLookups = this.getView().getModel("lookups");
        this.getOwnerComponent().getModel()
          .bindList("/SapCheckRegistry", null, null, null, { $$groupId: "$direct" })
          .requestContexts(0, 5000)
          .then(function (aCtx) {
            this._aSapChecks = aCtx.map(function (c) { return c.getObject(); })
              .filter(function (o) { return !o.Active || o.Active === "X"; })
              .sort(function (a, b) { return a.CheckId.localeCompare(b.CheckId); });
            oLookups.setProperty("/sapCheckIds", this._aSapChecks.map(function (o) {
              return { key: o.CheckId, text: o.CheckId + (o.CheckDesc ? " — " + o.CheckDesc : "") };
            }));
            this._oViewModel.setProperty("/sapRegError", "");
            this._refreshSapCheckDetail();
          }.bind(this))
          .catch(function (oErr) {
            this._aSapChecks = [];
            oLookups.setProperty("/sapCheckIds", []);
            this._oViewModel.setProperty("/sapRegError",
              "The SAP check list could not be read from SAP (ZMDM_VALIDATION_SRV): " + (oErr && oErr.message || "error"));
            this._refreshSapCheckDetail();
          }.bind(this));
      },

      // The portal's mapping: one row per Check ID with the screen field of each
      // input slot (param1_field … param5_field). Kept in a binding of its own
      // update group so a changed mapping is written by _saveSapCheckMapping
      // when the field is saved.
      _loadSapCheckMapping: function () {
        this._oSapMapBinding = this.getOwnerComponent().getModel()
          .bindList("/SapChecks", null, null, null, { $$updateGroupId: "sapCheckMap" });
        this._mSapMapEdits = {};
        return this._oSapMapBinding.requestContexts(0, 5000).then(function (aCtx) {
          this._mSapMap = {};
          aCtx.forEach(function (c) { this._mSapMap[c.getProperty("check_id")] = c; }.bind(this));
          this._refreshSapCheckDetail();
        }.bind(this)).catch(function () { this._mSapMap = {}; }.bind(this));
      },

      _refreshSapCheckDetail: function () {
        var oCtx = this.getView().getBindingContext();
        this._updateSapCheckDetail(oCtx && oCtx.getProperty("sap_check_id"));
      },

      // Rows of the chosen Check ID: its input slots (Param1–Param5) that SAP names,
      // each with the screen field mapped to it, plus slots still mapped but no
      // longer named in SAP. Drift warnings of the guide:
      //   a named slot without a screen field          -> "parameter not mapped"
      //   a mapped slot that is empty in SAP, or a check
      //   that is missing / inactive in SAP            -> "obsolete mapping"
      _updateSapCheckDetail: function (sCheckId) {
        var oM = this.getView().getModel("sapChk");
        if (!oM) { return; }
        var oMapCtx = sCheckId ? (this._mSapMap || {})[sCheckId] : null;
        var mEdits = this._mSapMapEdits || {};
        var oReg = sCheckId ? (this._aSapChecks || []).filter(function (o) { return o.CheckId === sCheckId; })[0] : null;
        var aRows = [];
        if (sCheckId) {
          for (var i = 1; i <= 5; i++) {
            var sKey = sCheckId + "|" + i;
            var sSaved = oMapCtx ? (oMapCtx.getProperty("param" + i + "_field_field_id") || "") : "";
            var sRef = Object.prototype.hasOwnProperty.call(mEdits, sKey) ? mEdits[sKey] : sSaved;
            var sName = oReg ? (oReg["Param" + i] || "") : "";
            if (!sName && !sRef) { continue; }   // slot not used
            var sState = "None", sStateText = "";
            if (sName && !sRef) {
              sState = "Warning"; sStateText = "Parameter not mapped: pick the screen field that supplies " + sName;
            } else if (!sName && oReg) {
              sState = "Warning"; sStateText = "Obsolete mapping: SAP no longer uses slot Param" + i + ". Clear it.";
            }
            aRows.push({
              key: sKey, slot: i, slotText: "Param" + i,
              check_id: sCheckId,
              sap_parameter: sName || "—",
              refId: sRef, refText: this._fieldText(sRef),
              state: sState, stateText: sStateText
            });
          }
        }
        oM.setProperty("/items", aRows);

        var aWarn = [];
        var bRegLoaded = !!(this._aSapChecks && this._aSapChecks.length);
        if (sCheckId && bRegLoaded && !oReg) {
          aWarn.push("Obsolete mapping: Check ID " + sCheckId + " is missing or not active in SAP. Choose another check.");
        }
        var nUnmapped = aRows.filter(function (r) { return r.sap_parameter !== "—" && !r.refId; }).length;
        if (nUnmapped) {
          aWarn.push(nUnmapped + " parameter" + (nUnmapped === 1 ? " is" : "s are") + " not mapped to a screen field.");
        }
        var nObsolete = oReg ? aRows.filter(function (r) { return r.sap_parameter === "—"; }).length : 0;
        if (nObsolete) {
          aWarn.push(nObsolete + " mapped slot" + (nObsolete === 1 ? " is" : "s are") + " no longer used by SAP (obsolete mapping).");
        }
        oM.setProperty("/warning", aWarn.join(" "));
      },

      _fieldText: function (sFieldId) {
        if (!sFieldId) { return "—"; }
        var a = this.getView().getModel("lookups").getProperty("/allFields") || [];
        var o = a.filter(function (x) { return x.key === sFieldId; })[0];
        return o ? o.text : sFieldId;
      },

      onSapRefFieldChange: function (oEvent) {
        var oSrc = oEvent.getSource();
        var oRow = oSrc.getBindingContext("sapChk").getObject();
        var sKey = oSrc.getSelectedKey();
        if (!oSrc.getSelectedItem() && oSrc.getValue()) {   // typed text that is not a field
          oSrc.setValueState("Error");
          oSrc.setValueStateText("Pick a field from the list.");
          return;
        }
        oSrc.setValueState("None");
        this._mSapMapEdits = this._mSapMapEdits || {};
        this._mSapMapEdits[oRow.key] = sKey;
        this._refreshSapCheckDetail();
        this.onFieldChange();
      },

      // Writes the changed slot mappings (shared by every field that uses the same
      // Check ID): one SapCheck row per check. Returns a promise; nothing to do
      // when nothing changed.
      _saveSapCheckMapping: function () {
        var mEdits = this._mSapMapEdits || {};
        var aKeys = Object.keys(mEdits);
        if (!aKeys.length || !this._oSapMapBinding) { return Promise.resolve(); }
        var mByCheck = {};
        aKeys.forEach(function (sKey) {
          var a = sKey.split("|");
          (mByCheck[a[0]] = mByCheck[a[0]] || {})["param" + a[1] + "_field_field_id"] = mEdits[sKey] || null;
        });
        var aCreated = [];
        Object.keys(mByCheck).forEach(function (sCheckId) {
          var mSet = mByCheck[sCheckId];
          var oCtx = (this._mSapMap || {})[sCheckId];
          if (oCtx) {
            Object.keys(mSet).forEach(function (sProp) {
              if ((oCtx.getProperty(sProp) || null) !== mSet[sProp]) { oCtx.setProperty(sProp, mSet[sProp]); }
            });
          } else if (Object.keys(mSet).some(function (p) { return !!mSet[p]; })) {
            var oNew = this._oSapMapBinding.create(Object.assign({ check_id: sCheckId }, mSet));
            aCreated.push(oNew.created());
          }
        }.bind(this));
        return Promise.all([this.getView().getModel().submitBatch("sapCheckMap")].concat(aCreated))
          .then(function () {
            if (this.getView().getModel().hasPendingChanges("sapCheckMap")) {
              throw new Error("the SAP check mapping could not be saved");
            }
            return this._loadSapCheckMapping();
          }.bind(this))
          .catch(function (oErr) {
            this.getView().getModel().resetChanges("sapCheckMap");
            throw oErr;
          }.bind(this));
      },

      // Decimals only make sense for DECIMAL: the input is enabled by an
      // expression binding in the view (enabled="{= ${data_type} === 'DECIMAL' }");
      // here we clear any leftover decimals when switching to another type so
      // a stale value is never saved.
      // Imperative enable/disable (does not depend on binding timing):
      // runs on data type change, whenever the view's binding context or
      // model data changes (load, navigation, new/copy) and after saves.
      _syncDecimals: function () {
        var oIn = this.byId("inDecimals");
        var oSel = this.byId("selDataType");
        if (!oIn || !oSel) { return; }
        var oCtx = this.getView().getBindingContext();
        var sType = oSel.getSelectedKey() || (oCtx && oCtx.getProperty("data_type")) || "";
        oIn.setEnabled(sType === "DECIMAL");
        // Decimals sits beside Length, and only for the Decimal data type
        var oVbDec = this.byId("vbDecimals");
        if (oVbDec) { oVbDec.setVisible(sType === "DECIMAL"); }
        this._syncValidationRules();
        this._syncValueHelp();
      },

      // The Value Table (and its details) only apply to Search Help.
      // For every other display type they are hidden.
      // The "Value Table Details" box (source table / output key / output
      // description) used to be filled only when the field's data was first
      // received. Opening a field whose data was already cached, or coming
      // back to one, skipped that and left the box showing dashes. Check on
      // every sync which value table the field has and refresh when it changed.
      _refreshVtPreview: function () {
        var oCtx = this.getView().getBindingContext();
        var sId = oCtx && oCtx.getProperty("search_help_search_help_id");
        if (sId === this._sVtShown) { return; }
        if (sId === undefined) { return; }            // data not there yet
        this._sVtShown = sId;
        this._updateValueTablePreview(sId || null);
      },

      // Which data types each validation function makes sense for. A rule not
      // listed here (a custom one) is offered for every data type.
      _VALIDATION_TYPES: {
        checkNumeric:     ["INTEGER", "DECIMAL"],
        checkEmailFormat: ["STRING"],
        checkDateRange:   ["DATE"],
        checkMaxLength:   ["STRING"]
      },

      _ruleFits: function (sFn, sType) {
        var a = this._VALIDATION_TYPES[sFn];
        return !a || !sType || a.indexOf(sType) >= 0;
      },

      _currentDataType: function () {
        var oSel = this.byId("selDataType");
        var oCtx = this.getView().getBindingContext();
        return (oSel && oSel.getSelectedKey()) || (oCtx && oCtx.getProperty("data_type")) || "";
      },

      // Offer only the validation rules that fit the field's data type, and
      // drop an already-chosen rule that no longer fits (for example a date
      // check on a Decimal field).
      _syncValidationRules: function (bClear) {
        var oLk = this.getView().getModel("lookups");
        if (!oLk) { return; }
        var sType = this._currentDataType();
        var aAll = oLk.getProperty("/validationRulesAll") || [];
        oLk.setProperty("/validationRules", aAll.filter(function (r) {
          return !r.key || this._ruleFits(r.fn, sType);
        }.bind(this)));
        if (!bClear) { return; }
        var oCtx = this.getView().getBindingContext();
        var sKey = oCtx && oCtx.getProperty("validation_validation_id");
        if (!sKey) { return; }
        var oRule = aAll.filter(function (r) { return r.key === sKey; })[0];
        if (oRule && !this._ruleFits(oRule.fn, sType)) {
          oCtx.setProperty("validation_validation_id", null);
          var oVal = this.byId("selValidation");
          if (oVal) { oVal.setSelectedKey(""); }
          this._clearValidationPreview();
          sap.m.MessageToast.show("Validation rule cleared \u2014 it does not apply to data type " + sType + ".");
        }
      },

      // A brand-new field must start with no value table. The Select keeps
      // showing the previous field's choice when the new record has no value
      // for it, and the details box keeps its old text, so reset both.
      _clearValueHelp: function () {
        var oSel = this.byId("selValueTable");
        if (oSel) { oSel.setSelectedKey(""); }
        this._updateValueTablePreview(null);
        this._sVtShown = null;
        this._syncValueHelp();
        // same for the Validation tab: the rule, trigger and preview of the
        // previous field must not carry over into a new one
        var oVal = this.byId("selValidation");
        if (oVal) { oVal.setSelectedKey(""); }
        var oTrg = this.byId("selTrigger");
        if (oTrg) { oTrg.setSelectedKey("FIELD"); }
        this._clearValidationPreview();
        this._syncValidationRules();
        // nor the Check ID details / length errors
        var oChk = this.byId("selSapCheck");
        if (oChk) { oChk.setSelectedKey(""); }
        this._mSapMapEdits = {};
        this._updateSapCheckDetail(null);
        ["inLength", "inMinLength"].forEach(function (sId) {
          var o = this.byId(sId);
          if (o) { o.setValueState("None"); }
        }.bind(this));
      },

      _isGrid: function () {
        var oCtx = this.getView().getBindingContext();
        return !!(oCtx && oCtx.getProperty("grid") === true);
      },

      _syncValueHelp: function () {
        this._refreshVtPreview();
        // Display Type box: "Grid" stands for the field's grid flag, and a Search Help
        // field shows as Input with the "Search Help" check box ticked
        var oCtxK = this.getView().getBindingContext();
        if (oCtxK) {
          this._oViewModel.setProperty("/displayKey", this._displayKeyOf(oCtxK));
          this._oViewModel.setProperty("/searchHelpOn",
            oCtxK.getProperty("grid") !== true && oCtxK.getProperty("display_type") === "SEARCH_HELP");
        }
        var oSel = this.byId("selDisplayType");
        var oVb = this.byId("vbValueTable");
        var oPn = this.byId("pnlValueTablePreview");
        if (!oSel || !oVb) { return; }
        var bShow = this._displayType() === "SEARCH_HELP";
        oVb.setVisible(bShow);
        if (oPn) { oPn.setVisible(bShow); }
      },

      // Key shown in the Display Type box for a field
      _displayKeyOf: function (oCtx) {
        if (!oCtx) { return ""; }
        var s = oCtx.getProperty("display_type") || "";
        if (s === "GRID_TABLE") { return "GRID_TABLE"; }
        return s === "SEARCH_HELP" ? "INPUT" : s;
      },

      // The field's effective display type as stored: GRID, SEARCH_HELP (Input with the
      // Search Help check box ticked), INPUT, DROPDOWN, ...
      _displayType: function () {
        if (this._isGrid()) { return "GRID"; }
        var oCtx = this.getView().getBindingContext();
        return (oCtx && oCtx.getProperty("display_type")) || this.byId("selDisplayType").getSelectedKey() || "";
      },

      // "Search Help" check box (next to Data Check): an Input field takes its values from
      // a search help. A field uses either Data Check or Search Help, not both.
      onSearchHelpToggle: function (oEvent) {
        var bOn = oEvent.getParameter("selected");
        var oCtx = this.getView().getBindingContext();
        if (!oCtx) { return; }
        if (bOn) {
          oCtx.setProperty("display_type", "SEARCH_HELP");
          this._syncValueHelp();
        } else {
          this._dropSearchHelp();
        }
        this.onFieldChange();
      },

      // Search Help off: the field is a plain Input again, without a search help
      _dropSearchHelp: function () {
        var oCtx = this.getView().getBindingContext();
        if (!oCtx) { return; }
        if (oCtx.getProperty("display_type") === "SEARCH_HELP") { oCtx.setProperty("display_type", "INPUT"); }
        if (oCtx.getProperty("search_help_search_help_id")) { oCtx.setProperty("search_help_search_help_id", null); }
        this.byId("selValueTable").setSelectedKey("");
        this._updateValueTablePreview(null);
        this._oViewModel.setProperty("/searchHelpOn", false);
        if (this._oViewModel.getProperty("/selectedTab") === "valuehelp") {
          this._oViewModel.setProperty("/selectedTab", "general");
          this.byId("detailTabs").setSelectedKey("general");
        }
        this._syncValueHelp();
      },

      onDisplayTypeChange: function () {
        var bGridSel = this.byId("selDisplayType").getSelectedKey() === "GRID";
        var oCtx0 = this.getView().getBindingContext();
        // A field that is not a grid yet may still carry grid columns from an earlier setup.
        // Switching it to Grid must start empty, so the old ones are removed (after asking).
        if (bGridSel && oCtx0 && !this._oViewModel.getProperty("/isNew") && oCtx0.getProperty("grid") !== true) {
          var sFieldId = oCtx0.getProperty("field_id");
          this._staleGridColumns(sFieldId).then(function (aCtx) {
            if (!aCtx.length) { this._applyDisplayType(); return; }
            MessageBox.confirm(
              "This field still has " + aCtx.length + " grid column(s) from an earlier setup. " +
              "Switching to Grid removes them so you start with an empty grid. Continue?", {
                title: "Remove old grid columns",
                onClose: function (sAction) {
                  if (sAction !== MessageBox.Action.OK) {
                    // keep the previous display type
                    this._oViewModel.setProperty("/displayKey", this._displayKeyOf(oCtx0));
                    return;
                  }
                  this._purgeGridColumns(sFieldId, aCtx).then(function () { this._applyDisplayType(); }.bind(this));
                }.bind(this)
              });
          }.bind(this));
          return;
        }
        this._applyDisplayType();
      },

      _staleGridColumns: function (sFieldId) {
        return this.getView().getModel()
          .bindList("/GridColumns", null, [], [new Filter("field_field_id", FilterOperator.EQ, sFieldId)],
            { $select: "column_name", $$groupId: "$direct" })
          .requestContexts(0, 1000)
          .catch(function () { return []; });
      },

      _purgeGridColumns: function (sFieldId, aCtx) {
        var oModel = this.getView().getModel();
        var aNames = aCtx.map(function (c) { return c.getProperty("column_name"); });
        return Promise.all(aCtx.map(function (c) { return c.delete("purgeGrid"); }).concat([oModel.submitBatch("purgeGrid")]))
          .then(function () {
            return aNames.reduce(function (p, n) {
              return p.then(function () { return this._saveGridColOptions(sFieldId, n, []); }.bind(this));
            }.bind(this), Promise.resolve());
          }.bind(this))
          .then(function () {
            var oT = this.byId("gridColumnsTable");
            var oB = oT && oT.getBinding("items");
            if (oB) { oB.refresh(); }
            this._loadGridColumnCount();
          }.bind(this))
          .catch(function (e) {
            MessageBox.error("Could not remove the old grid columns: " + ((e && e.message) || "Unknown error"));
          });
      },

      _applyDisplayType: function () {
        var sType = this.byId("selDisplayType").getSelectedKey();
        var bGridTable = sType === "GRID_TABLE";
        // Input keeps a ticked Search Help (stored as SEARCH_HELP); any other type drops it.
        var oCtxDt = this.getView().getBindingContext();
        if (sType === "INPUT" && oCtxDt && oCtxDt.getProperty("display_type") === "SEARCH_HELP") {
          sType = "SEARCH_HELP";
        }
        this._oViewModel.setProperty("/searchHelpOn", sType === "SEARCH_HELP");
        if (oCtxDt) {
          // Grid Table: set grid flag and is_grid_field automatically
          oCtxDt.setProperty("grid", bGridTable);
          if (bGridTable) { oCtxDt.setProperty("is_grid_field", true); }
          if ((oCtxDt.getProperty("display_type") || "") !== sType) {
            oCtxDt.setProperty("display_type", sType);
          }
        }
        if (sType !== "SEARCH_HELP") {
          // drop any previously chosen value table so a stale link is not saved
          var oCtx = this.getView().getBindingContext();
          if (oCtx && oCtx.getProperty("search_help_search_help_id")) {
            oCtx.setProperty("search_help_search_help_id", null);
          }
          this.byId("selValueTable").setSelectedKey("");
          this._updateValueTablePreview(null);
        }
        this._syncValueHelp();
        // the extra tab belongs to the chosen display type; leave a tab that just vanished
        var sTab = this._oViewModel.getProperty("/selectedTab");
        if ((sTab === "dropdown" && sType !== "DROPDOWN") || (sTab === "valuehelp" && sType !== "SEARCH_HELP") ||
            (sTab === "gridcolumns" && !bGridSel)) {
          this._oViewModel.setProperty("/selectedTab", "general");
          this.byId("detailTabs").setSelectedKey("general");
        }
        if (sType === "DROPDOWN" && !this.getView().getModel("dd").getProperty("/options").length) {
          this.onDropdownAdd();
        }
        this.onFieldChange();
      },

      // ── Dropdown values / Search Help wiring ─────────────────────

      _resetDataEntry: function () {
        this._sDataEntryToken = null;
        this.getView().getModel("dd").setProperty("/options", []);
        this._updateValueTablePreview(null);
      },

      _loadDataEntry: function (sFieldId) {
        if (!sFieldId || this._oViewModel.getProperty("/isNew")) { return; }
        // a rebind of the same, already loaded field must not drop unsaved edits
        if (this._sDataEntryToken === sFieldId) { return; }
        this._sDataEntryToken = sFieldId;
        var oModel = this.getView().getModel();
        var oDd = this.getView().getModel("dd");
        var aFilter = [new Filter("field_field_id", FilterOperator.EQ, sFieldId)];
        oModel.bindList("/FieldOptions", null, [new Sorter("sequence")], aFilter, { $$groupId: "$direct" }).requestContexts(0, 2000)
          .then(function (aCtx) {
            if (this._sDataEntryToken !== sFieldId) { return; }
            oDd.setProperty("/options", aCtx.map(function (c, i) {
              return { seq: i + 1, key: c.getProperty("option_key"), text: c.getProperty("option_text"), keyState: "None" };
            }));
          }.bind(this)).catch(function () {});
      },

      _renumberOptions: function () {
        var oDd = this.getView().getModel("dd");
        var a = oDd.getProperty("/options");
        a.forEach(function (o, i) { o.seq = i + 1; });
        oDd.setProperty("/options", a);
      },
      onDropdownAdd: function () {
        var oDd = this.getView().getModel("dd");
        var a = oDd.getProperty("/options");
        a.push({ seq: a.length + 1, key: "", text: "", keyState: "None" });
        oDd.setProperty("/options", a);
        this.onFieldChange();
      },
      onDropdownEdit: function () { this.onFieldChange(); },
      onDropdownRemove: function (oEvent) {
        var oDd = this.getView().getModel("dd");
        var iIdx = parseInt(oEvent.getSource().getBindingContext("dd").getPath().split("/").pop(), 10);
        var a = oDd.getProperty("/options");
        a.splice(iIdx, 1);
        oDd.setProperty("/options", a);
        this._renumberOptions();
        this.onFieldChange();
      },
      // Returns an error text, or "" when the dropdown values are fine.
      _checkDropdownOptions: function () {
        var a = this.getView().getModel("dd").getProperty("/options");
        if (!a.length) { return "Add at least one value on the Dropdown Values tab."; }
        var mSeen = {}, sErr = "";
        a.forEach(function (o) {
          o.keyState = "None";
          var k = (o.key || "").trim();
          if (!k || !(o.text || "").trim()) { o.keyState = k ? "None" : "Error"; sErr = sErr || "Every dropdown value needs a key and a description."; return; }
          if (mSeen[k.toUpperCase()]) { o.keyState = "Error"; sErr = sErr || "Dropdown key \"" + k + "\" is used more than once."; }
          mSeen[k.toUpperCase()] = true;
        });
        this.getView().getModel("dd").refresh(true);
        return sErr;
      },

      // Replaces the stored dropdown values / search help wiring of the field
      // with what is on screen (only the one that matches the display type).
      _saveDataEntry: function (sFieldId) {
        var oModel = this.getView().getModel();
        var oDd = this.getView().getModel("dd");
        var bGrid = this._isGrid();
        var sType = this._displayType();
        var aOpts = (!bGrid && sType === "DROPDOWN") ? oDd.getProperty("/options") : [];
        var aFilter = [new Filter("field_field_id", FilterOperator.EQ, sFieldId)];
        var sGrp = "fieldDataEntry";
        return oModel.bindList("/FieldOptions", null, [], aFilter, { $$groupId: "$direct" }).requestContexts(0, 2000)
          .then(function (aOld) {
            if (!aOld.length && !aOpts.length) { return; }
            var aDone = aOld.map(function (c) { return c.delete(sGrp); });
            var oLO = oModel.bindList("/FieldOptions", null, [], [], { $$updateGroupId: sGrp });
            aOpts.forEach(function (o, i) {
              aDone.push(oLO.create({ field_field_id: sFieldId, option_key: o.key.trim(), option_text: o.text.trim(), sequence: i + 1 }).created());
            });
            return Promise.all([oModel.submitBatch(sGrp)].concat(aDone));
          }).then(function () {
            this._sDataEntryToken = null;           // re-read what was stored
            this._loadDataEntry(sFieldId);
          }.bind(this)).catch(function (e) {
            try { oModel.resetChanges("fieldDataEntry"); } catch (x) { /* nothing pending */ }
            MessageBox.error("The field was saved, but its dropdown values could not be saved: " +
              ((e && e.message) || "Unknown error") + "\nOpen the field and save again.");
          });
      },

      onDataTypeChange: function () {
        var oCtx = this.getView().getBindingContext();
        var sType = this.byId("selDataType").getSelectedKey();
        if (oCtx && sType !== "DECIMAL" && oCtx.getProperty("decimals") !== null
            && oCtx.getProperty("decimals") !== undefined) {
          oCtx.setProperty("decimals", null);
        }
        this._syncDecimals();
        this._syncValidationRules(true);
        this.onFieldChange();
      },

      // Add/Edit Grid Column dialog: data type decides length / decimals,
      // display type decides whether the value table + source fields apply.
      _onGridDataTypeChange: function (bFromUser) {
        this._syncGridDialog(bFromUser);
      },

      // bFromUser: the user just changed data type / display type, so defaults
      // may be applied. When the dialog is only being filled (false) the
      // stored values are kept and only the visibility is updated.
      _syncGridDialog: function (bFromUser, bDspPicked) {
        var oD = this._oGridColumnDialog;
        if (!oD) { return; }
        var sType = oD._oDataType.getSelectedKey();
        var sDsp  = oD._oDisplayType.getSelectedKey();

        // --- display type defaults that follow the data type ---------------
        if (bFromUser && !bDspPicked) {
          if (sType === "DATE" && (!sDsp || sDsp === "INPUT" || sDsp === "CHECKBOX")) { sDsp = "DATEPICKER"; }
          else if (sType === "BOOLEAN") { sDsp = "CHECKBOX"; }
          else if (sType && sType !== "DATE" && (sDsp === "DATEPICKER" || (sType !== "BOOLEAN" && sDsp === "CHECKBOX"))) { sDsp = "INPUT"; }
          else if (sType && !sDsp) { sDsp = "INPUT"; }
          oD._oDisplayType.setSelectedKey(sDsp);
        }

        // --- length / decimals ------------------------------------------------
        var bLen = !sType || sType === "STRING" || sType === "INTEGER" || sType === "DECIMAL" || sType === "DATE";   // shown from the start
        var bDec = sType === "DECIMAL";
        oD._oLenBox.setVisible(bLen);
        oD._oDecBox.setVisible(bDec);
        oD._oLengthLabel.setVisible(bLen);
        oD._oLengthInput.setVisible(bLen);
        oD._oLengthInput.setEditable(!oD._bLocked && sType !== "DATE");     // a date is always 8; a grid field keeps its length
        oD._oDecimalsLabel.setVisible(bDec);
        oD._oDecimalsInput.setVisible(bDec);
        if (sType === "DATE") { oD._oLengthInput.setValue("8"); }
        else if (bFromUser && !bLen) { oD._oLengthInput.setValue(""); }
        else if (bFromUser && oD._sPrevGridType === "DATE") { oD._oLengthInput.setValue(""); }
        if (!bDec) { oD._oDecimalsInput.setValue(""); }
        oD._sPrevGridType = sType;

        // --- value table + source fields only for lists ------------------------
        var bList = sDsp === "SEARCH_HELP";
        [oD._oValueTableLabel, oD._oValueTable].forEach(function (o) { o.setVisible(bList); });
        var bSh = sDsp === "SEARCH_HELP";
        // a Dropdown column carries its own key / description values
        oD._oOptBox.setVisible(sDsp === "DROPDOWN");
        if (sDsp === "DROPDOWN" && (bFromUser || bDspPicked) && !oD._oOptModel.getProperty("/options").length) {
          oD._oOptModel.setProperty("/options", [{ key: "", text: "" }]);
        }
        [oD._oRefLabel, oD._oRefText, oD._oSapLabel, oD._oSapText].forEach(function (o) { o.setVisible(bSh); });
        oD._oShBox.setVisible(bSh);
        this._updateGridSearchHelpInfo();
        oD._oValueTableLabel.setRequired(bList);
        if (!bList) {
          this._setGridSearchHelp("");
          oD._oSourceTable.setValue("");
          oD._oSourceField.setValue("");
        }

        // --- validation rules that fit the data type ---------------------------
        var oB = oD._oValidation.getBinding("items");
        if (oB) {
          oB.filter(sType ? [new Filter({
            path: "fn",
            test: function (fn) { return !fn || this._ruleFits(fn, sType); }.bind(this)
          })] : []);
        }
        var sRule = oD._oValidation.getSelectedKey();
        if (sRule) {
          var oRule = (this.getView().getModel("lookups").getProperty("/validationRulesAll") || [])
            .filter(function (r) { return r.key === sRule; })[0];
          if (oRule && !this._ruleFits(oRule.fn, sType)) { oD._oValidation.setSelectedKey(""); }
        }
      },

      // Reference Data Table / SAP Reference Table of the search help chosen in the Add Grid Column dialog
      _updateGridSearchHelpInfo: function () {
        var oD = this._oGridColumnDialog;
        if (!oD) { return; }
        var sId = oD._oValueTable.getSelectedKey();
        var fnSet = function (sRef, sSap) { oD._oRefText.setText(sRef || "\u2014"); oD._oSapText.setText(sSap || "\u2014"); };
        fnSet("", "");
        if (!sId) { return; }
        var oB = this.getView().getModel().bindContext("/SearchHelps('" + sId + "')", null,
          { $expand: "value_table($select=value_table_id,description,backend_table)", $$groupId: "$direct" });
        oB.requestObject().then(function (o) {
          if (oD._oValueTable.getSelectedKey() !== sId) { return; }   // changed meanwhile
          var v = o && o.value_table;
          fnSet(v ? v.value_table_id + (v.description ? " \u2014 " + v.description : "") : "", v && v.backend_table);
        }).catch(function () { /* details stay as dashes */ });
      },

      // Active tick in the Grid Columns table: saved straight away (no need to open the row)
      onGridColActiveToggle: function () {
        if (this._oViewModel.getProperty("/isNew")) { return; }     // staged columns are written with the field
        var oModel = this.getOwnerComponent().getModel();
        oModel.submitBatch("gridColumnsUpdate")
          .then(function () { MessageToast.show("Grid column updated."); })
          .catch(function (e) {
            try { oModel.resetChanges("gridColumnsUpdate"); } catch (x) { /* nothing pending */ }
            MessageBox.error("Could not update grid column: " + ((e && e.message) || "Unknown error"));
          });
      },

      onGridSwitchChange: function (oEvent) {
        this.onFieldChange();
      },

      // ── Tab 2: Grouping ──────────────────────────────────────────

      onMainGroupChange: function (oEvent) {
        var sGroupId = oEvent.getSource().getSelectedKey();
        this._loadSubGroups(sGroupId);
        this._oViewModel.setProperty("/isDirty", true); // mark dirty
      },

      _loadSubGroups: function (sMainGroupId) {
        if (!sMainGroupId) {
          return;
        }
        var oSubSel = this.byId("selSubGroup");
        if (!oSubSel) {
          return; // Grouping tab removed — nothing to populate
        }
        var oModel = this.getView().getModel();
        oModel
          .bindList("/FieldGroups", null, null, [
            new Filter(
              "parent_group_id_group_id",
              FilterOperator.EQ,
              sMainGroupId,
            ),
          ])
          .requestContexts()
          .then(function (aContexts) {
            oSubSel.destroyItems();
            aContexts.forEach(function (oCtx) {
              oSubSel.addItem(
                new sap.ui.core.Item({
                  key: oCtx.getProperty("group_id"),
                  text:
                    oCtx.getProperty("group_id") +
                    " — " +
                    oCtx.getProperty("description"),
                }),
              );
            });
          });
      },

      // ── Tab 3: Data Entry ────────────────────────────────────────

      onValueTableChange: function (oEvent) {
        var sKey = oEvent.getSource().getSelectedKey();
        this._oViewModel.setProperty("/isDirty", true); // mark dirty
        this._sVtShown = sKey || null;
        this._updateValueTablePreview(sKey || null);
      },

      // Make sure the Search Help select holds the field's search help (adding it
      // to the list if the lookup did not contain it) and refresh the details.
      _showFieldValueTable: function (oData) {
        var sId = oData.search_help_search_help_id ||
                  (oData.search_help && oData.search_help.search_help_id) || "";
        if (sId) {
          var oLookups = this.getView().getModel("lookups");
          var aItems = oLookups.getProperty("/searchHelps") || [];
          if (!aItems.some(function (i) { return i.key === sId; })) {
            var sDesc = (oData.search_help && oData.search_help.description) || "";
            oLookups.setProperty("/searchHelps", aItems.concat([{ key: sId, text: sId + (sDesc ? " \u2014 " + sDesc : "") }]));
          }
          var oSel = this.byId("selValueTable");
          if (oSel && oSel.getSelectedKey() !== sId && !this._oViewModel.getProperty("/isDirty")) {
            oSel.setSelectedKey(sId);
          }
        }
        this._sVtShown = sId || null;
        this._updateValueTablePreview(sId || null);
      },

      // Read-only details of the chosen search help: value table + its fields.
      _updateValueTablePreview: function (sShId) {
        var oInfo = this.getView().getModel("shInfo");
        if (!sShId) {
          oInfo.setData({ fields: [], valueTable: "\u2014", backendTable: "\u2014", maxResults: "\u2014", inputFields: "\u2014" });
          return;
        }
        this._sShShown = sShId;
        var oModel = this.getView().getModel();
        Promise.all([
          oModel.bindContext("/SearchHelps('" + sShId + "')", null, { $$groupId: "$direct", $expand: "value_table($select=value_table_id,description,backend_table)" }).requestObject(),
          oModel.bindList("/SearchHelpFields", null, [new Sorter("position")],
            [new Filter("search_help_search_help_id", FilterOperator.EQ, sShId)], { $$groupId: "$direct", $expand: "ref_field($select=field_id,technical_name,description)" }).requestContexts(0, 10)
        ]).then(function (r) {
          if (this._sShShown !== sShId) { return Promise.resolve(); }
          var o = r[0] || {}, vt = o.value_table || {};
          oInfo.setData({
            valueTable: vt.value_table_id ? vt.value_table_id + (vt.description ? " \u2014 " + vt.description : "") : "\u2014",
            backendTable: vt.backend_table || "\u2014",
            maxResults: String(o.max_results || "\u2014"),
            fields: r[1].map(function (c) { return c.getObject(); }).filter(function (f) { return f.technical_name; }).map(function (f) {
              var rf = f.ref_field;
              return {
                position: f.position, technical_name: f.technical_name, description: f.description || "",
                imp: !!f.is_import, exp: !!f.is_export,
                ref: rf ? (rf.technical_name || rf.field_id) : "\u2014"   // technical name, as on the Search Help page
              };
            })
          });
          // fields whose value narrows the list = the Input Fields shown on the Validation tab
          var aIn = (oInfo.getProperty("/fields") || []).filter(function (f) { return f.imp; })
            .map(function (f) { return f.technical_name; });
          oInfo.setProperty("/inputFields", aIn.length ? aIn.join(", ") : "\u2014");

          // Search helps saved before the reference screen field became mandatory have none stored:
          // show the screen field of the same technical name from the field list instead.
          var aMiss = (oInfo.getProperty("/fields") || []).filter(function (f) { return f.ref === "\u2014"; });
          if (!aMiss.length) { return; }
          var aFlt = aMiss.map(function (f) { return new Filter("technical_name", FilterOperator.EQ, f.technical_name); });
          return oModel.bindList("/FieldMasters", null, [], [new Filter({ filters: aFlt, and: false })],
            { $$groupId: "$direct", $select: "field_id,technical_name" }).requestContexts(0, 200).then(function (aC) {
            if (this._sShShown !== sShId) { return; }
            var mHave = {};
            aC.forEach(function (c) { mHave[(c.getProperty("technical_name") || "").toUpperCase()] = true; });
            var aAll = oInfo.getProperty("/fields") || [];
            aAll.forEach(function (f) { if (f.ref === "\u2014" && mHave[(f.technical_name || "").toUpperCase()]) { f.ref = f.technical_name; } });
            oInfo.setProperty("/fields", aAll);
          }.bind(this));
        }.bind(this)).catch(function () {});
      },

      // ── Tab 4: Validation ────────────────────────────────────────

      onValidationChange: function (oEvent) {
        var sKey = oEvent.getSource().getSelectedKey();
        this._oViewModel.setProperty("/isDirty", true); // mark dirty
        if (!sKey) {
          this._clearValidationPreview();
          return;
        }
        this.getView()
          .getModel()
          .bindContext("/ValidationRules('" + sKey + "')")
          .requestObject()
          .then(
            function (oData) {
              this._updateValidationPreview(oData);
            }.bind(this),
          );
      },

      _updateValidationPreview: function (oRule) {
        if (!oRule) {
          this._clearValidationPreview();
          return;
        }
        this.byId("valFnName").setText(oRule.function_name || "—");
        this.byId("valDesc").setText(oRule.description || "—");
        this.byId("valParam1").setText(oRule.input_param_1 || "—");
        this.byId("valParam2").setText(oRule.input_param_2 || "—");
        this.byId("valParam3").setText(oRule.input_param_3 || "—");
        this.byId("valErrMsg").setText(oRule.error_message || "—");
        this._sValFn = oRule.function_name || "";
        this._showLengthRuleParams();
      },

      // The length rule (checkMaxLength) checks against this field's own Max / Min
      // Length (General tab), not a fixed parameter: show those as its parameters.
      _showLengthRuleParams: function () {
        if (this._sValFn !== "checkMaxLength") { return; }
        var sMax = (this.byId("inLength").getValue() || "").trim();
        var sMin = (this.byId("inMinLength").getValue() || "").trim();
        this.byId("valParam1").setText("Max Length: " + (sMax || "—") + " (General tab)");
        this.byId("valParam2").setText("Min Length: " + (sMin || "—") + " (General tab)");
      },

      _clearValidationPreview: function () {
        this._sValFn = "";
        [
          "valFnName",
          "valDesc",
          "valParam1",
          "valParam2",
          "valParam3",
          "valErrMsg",
        ].forEach(
          function (sId) {
            this.byId(sId).setText("—");
          }.bind(this),
        );
      },

      // ── Tab 5: Usage ─────────────────────────────────────────────

      onUsageRowPress: function (oEvent) {
        var o = oEvent.getSource().getBindingContext("pend").getObject();
        if (o && !o.pending && o.role_id) {
          // lets the role screen's Back button return to this field
          var sRole = encodeURIComponent(o.role_id.toLowerCase());
          this._bOpenedFromUsage = true;
          this.getOwnerComponent()._oReturnTo = {
            route: "fieldMasterDetail",
            args: { fieldId: encodeURIComponent((this._sCurFieldId || "").toLowerCase()) },
            role: sRole
          };
          this.getOwnerComponent()
            .getRouter()
            .navTo("bpRoleDetail", { roleId: encodeURIComponent(o.role_id.toLowerCase()) });
        }
      },

      // Rebuilds the single usage list: saved assignments + pending ones.
      _refreshUsageRows: function () {
        var oPend = this.getView().getModel("pend");
        // roles that use the field as a prerequisite field (BP Role > Prerequisite Fields)
        var aPrereq = oPend.getProperty("/prereq") || [];
        var mPrereq = {};
        aPrereq.forEach(function (o) { mPrereq[o.role_id] = true; });
        var aSaved = (oPend.getProperty("/saved") || []).map(function (o) {
          return Object.assign({}, o, { prereq: !!mPrereq[o.role_id] });
        });
        var aPrereqOnly = aPrereq.filter(function (o) {
          return !aSaved.some(function (x) { return x.role_id === o.role_id; });
        });
        var aPending = (oPend.getProperty("/items") || []).map(function (o) {
          return Object.assign({}, o, { pending: true });
        });
        var aRows = aSaved.concat(aPrereqOnly, aPending);
        oPend.setProperty("/rows", aRows);
      },

      // Opens the "Assign to BP Role" dialog. Works for new and existing fields:
      // the choice is staged in the "pend" model and written on Save.
      onUsageAssign: function () {
        if (!this._oUsageDlg) {
          var oRole = new SearchComboBox({ width: "100%" });
          var oStatus = new Select({ width: "100%", selectedKey: "OPTIONAL", items: [
            new Item({ key: "REQUIRED", text: "Required" }),
            new Item({ key: "OPTIONAL", text: "Optional" }),
            new Item({ key: "SUPPRESS", text: "Suppress" })
          ] });
          // not shown: the next free sequence is assigned automatically
          var oSeq = new Input({ type: "Number", value: "10" });
          this._oUsageDlg = new Dialog({
            title: "Assign Field to BP Role",
            contentWidth: "28rem",
            content: new SimpleForm({
              editable: true, layout: "ResponsiveGridLayout",
              content: [
                new Label({ text: "BP Role", required: true }), oRole,
                new Label({ text: "Field Status" }), oStatus
              ]
            }),
            beginButton: new Button({ text: "Add", type: "Emphasized",
              press: this._onUsageAssignConfirm.bind(this) }),
            endButton: new Button({ text: "Cancel",
              press: function () { this._oUsageDlg.close(); }.bind(this) })
          });
          this._oUsageDlg._c = { role: oRole, status: oStatus, seq: oSeq };
          this.getView().addDependent(this._oUsageDlg);
        }
        var c = this._oUsageDlg._c;
        // Next free sequence = highest sequence already used by this field
        // (saved assignments and ones added but not saved yet) + 10
        var oPendM = this.getView().getModel("pend");
        var aPend = (oPendM.getProperty("/items") || []).concat(oPendM.getProperty("/saved") || []);
        var iMax = aPend.reduce(function (m, o) { return Math.max(m, parseInt(o.sequence, 10) || 0); }, 0);
        c.seq.setValue(String(iMax + 10));
        c.status.setSelectedKey("OPTIONAL");
        c.role.setSelectedKey("");
        c.role.removeAllItems();
        this.getView().getModel().bindList("/BPRoles", null, [new Sorter("role_id")], [
          new Filter("active", FilterOperator.EQ, true)
        ]).requestContexts(0, 500).then(function (aCtx) {
          aCtx.forEach(function (x) {
            c.role.addItem(new Item({
              key: x.getProperty("role_id"),
              text: x.getProperty("role_id") + " (" + x.getProperty("technical_name") + ") \u2014 " + (x.getProperty("description") || "")
            }));
          });
        });
        this._oUsageDlg.open();
      },

      _onUsageAssignConfirm: function () {
        var c = this._oUsageDlg._c;
        var sRole = c.role.getSelectedKey();
        if (!sRole) { MessageBox.error("Please select a BP Role."); return; }
        var oPend = this.getView().getModel("pend");
        var aItems = oPend.getProperty("/items").slice();
        var bAssigned = (oPend.getProperty("/saved") || []).some(function (x) {
          return x.role_id === sRole;
        });
        if (bAssigned || aItems.some(function (o) { return o.role_id === sRole; })) {
          MessageBox.error("This field is already assigned to role " + sRole + ".");
          return;
        }
        var sText = c.role.getSelectedItem() ? c.role.getSelectedItem().getText() : sRole;
        aItems.push({
          role_id: sRole,
          technical_name: (/ \((.*?)\) \u2014 /.exec(sText) || [])[1] || "",
          description: sText.indexOf(" \u2014 ") >= 0 ? sText.split(" \u2014 ").slice(1).join(" \u2014 ") : "",
          field_status: c.status.getSelectedKey() || "OPTIONAL",
          sequence: parseInt(c.seq.getValue(), 10) || 10,
          read_only: false
        });
        oPend.setProperty("/items", aItems);
        this._refreshUsageRows();
        this._oViewModel.setProperty("/isDirty", true);
        this._oUsageDlg.close();
      },

      onUsagePendingRemove: function (oEvent) {
        var oPend = this.getView().getModel("pend");
        var o = oEvent.getSource().getBindingContext("pend").getObject();
        if (o.pending) {
          // not saved yet: just drop it from the list
          oPend.setProperty("/items", oPend.getProperty("/items").filter(function (x) {
            return x.role_id !== o.role_id;
          }));
          this._refreshUsageRows();
          return;
        }
        // saved assignment: remove it from the role after a confirmation
        var oCtx = this.getView().getBindingContext();
        var sFieldId = oCtx && oCtx.getProperty("field_id");
        if (!sFieldId) { return; }
        MessageBox.confirm("Remove " + sFieldId + " from BP role " + o.role_id + "?", {
          title: "Remove from role",
          actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
          emphasizedAction: MessageBox.Action.OK,
          onClose: function (sAct) {
            if (sAct !== MessageBox.Action.OK) { return; }
            var oModel = this.getView().getModel();
            oModel.bindList("/BPRoleFields", null, [], [
              new Filter("field_field_id", FilterOperator.EQ, sFieldId),
              new Filter("role_role_id", FilterOperator.EQ, o.role_id)
            ], { $$groupId: "$direct" }).requestContexts(0, 1).then(function (aCtx) {
              if (!aCtx.length) { return; }
              return aCtx[0].delete("$auto");
            }).then(function () {
              MessageToast.show("Removed from role " + o.role_id + ".");
              this._loadUsage();
            }.bind(this)).catch(function (e) {
              MessageBox.error("Could not remove the assignment: " + ((e && e.message) || "Unknown error"));
            });
          }.bind(this)
        });
      },

      // Writes the staged role assignments. Called after the field itself has
      // been saved, so for a new field the FieldMaster row already exists.
      _savePendingAssignments: function (sFieldId) {
        var oPend = this.getView().getModel("pend");
        var aItems = oPend.getProperty("/items") || [];
        if (!aItems.length) { return Promise.resolve(); }
        var oModel = this.getView().getModel();
        var oLB = oModel.bindList("/BPRoleFields", null, [], [], { $$updateGroupId: "fieldUsageAssign" });
        aItems.forEach(function (o) {
          oLB.create({
            role_role_id: o.role_id,
            field_field_id: sFieldId,
            field_status: o.field_status,
            sequence: o.sequence,
            read_only: !!o.read_only
          });
        });
        return oModel.submitBatch("fieldUsageAssign").then(function () {
          oPend.setProperty("/items", []);
          this._loadUsage();
          MessageToast.show(aItems.length + " role assignment(s) saved.");
        }.bind(this)).catch(function (e) {
          try { oModel.resetChanges("fieldUsageAssign"); } catch (x) { /* nothing pending */ }
          MessageBox.error("The field was saved, but the role assignment failed: " +
            ((e && e.message) || "Unknown error") + "\nAdd it again from the Usage tab.");
        });
      },

      // ── Save ─────────────────────────────────────────────────────

      // Reusable existence check — used both for live inline feedback
      // (onTechnicalNameBlur) and as the authoritative gate in onSave right
      // before submitting, so a duplicate is caught even if the user
      // never actually left the Technical Name input (typed and hit Save
      // directly).
      _technicalNameExists: function (sName) {
        var oCtx = this.getView().getBindingContext();
        return TechnicalName.exists(this.getOwnerComponent().getModel(), "FieldMasters", sName,
          "field_id", oCtx && oCtx.getProperty("field_id"));
      },

      // Live feedback while filling in the form — fires on blur (not on
      // every keystroke, to avoid a server round trip per character).
      onTechnicalNameBlur: function (oEvent) {
        var oInput = oEvent.getSource();
        var sId = oInput.getValue().trim().toUpperCase();
        if (!sId) { oInput.setValueState("None"); oInput.setValueStateText(""); return; }

        // Tags this specific check with the value it's for, so a slow
        // response for an already-changed value can't overwrite a newer,
        // more current result once it comes back.
        this._sTechNameCheckToken = sId;
        this._technicalNameExists(sId)
          .then(function (bExists) {
            if (this._sTechNameCheckToken !== sId) { return; } // superseded by a later check
            oInput.setValueState(bExists ? "Error" : "None");
            oInput.setValueStateText(bExists ? "Technical Name \"" + sId + "\" already exists." : "");
          }.bind(this))
          .catch(function () {
            // A failed check shouldn't block typing — the authoritative
            // check in onSave (and the server's own constraint) still
            // catch a duplicate before anything is actually saved.
          });
      },

      onSave: function () {
        var sTechName = this.byId("inTechnicalName").getValue().trim().toUpperCase();
        var sDesc = this.byId("inDescription").getValue().trim();

        // The Master Data Type decides the Field ID prefix; it is picked once, when the field is created.
        if (this._oViewModel.getProperty("/isNew")) {
          var oCtxM = this.getView().getBindingContext();
          if (!oCtxM || !oCtxM.getProperty("master_data_type_master_data_type_id")) {
            MessageBox.error("Master Data Type is required.");
            return;
          }
        }
        if (!sTechName) {
          MessageBox.error("Technical Name is required.");
          return;
        }
        if (!sDesc) {
          MessageBox.error("Label is required.");
          return;
        }

        // Max Length is required; Min Length is optional but not above the Max Length
        var oLenErr = this._lengthErrors();
        if (oLenErr.max || oLenErr.min) {
          this._showLengthState();
          MessageBox.error(oLenErr.max || oLenErr.min);
          this._oViewModel.setProperty("/selectedTab", "general");
          this.byId("detailTabs").setSelectedKey("general");
          return;
        }
        var oCtxL = this.getView().getBindingContext();
        if (oCtxL) {
          // stored as numbers; an emptied Min Length is saved as no value
          var sMaxL = String(this.byId("inLength").getValue()).trim();
          var sMinL = String(this.byId("inMinLength").getValue()).trim();
          if (oCtxL.getProperty("length") !== Number(sMaxL)) { oCtxL.setProperty("length", Number(sMaxL)); }
          var vMinL = sMinL === "" ? null : Number(sMinL);
          if (oCtxL.getProperty("min_length") !== vMinL) { oCtxL.setProperty("min_length", vMinL); }
        }

        // A field uses either Data Check or Search Help, not both (also for fields saved earlier)
        var oCtxX = this.getView().getBindingContext();
        if (oCtxX && !this._isGrid() && oCtxX.getProperty("sap_validation") === true &&
            oCtxX.getProperty("display_type") === "SEARCH_HELP") {
          MessageBox.error("Select either Data Check or Search Help for this field, not both.");
          this._oViewModel.setProperty("/selectedTab", "general");
          this.byId("detailTabs").setSelectedKey("general");
          return;
        }

        // SAP Level Validation needs a Check ID; without it the field validates as before
        var oCtxS = this.getView().getBindingContext();
        if (oCtxS && oCtxS.getProperty("sap_validation") === true && !oCtxS.getProperty("sap_check_id")) {
          MessageBox.error("SAP Level Validation is ticked: select a Check ID on the Validation tab.");
          this._oViewModel.setProperty("/selectedTab", "validation");
          this.byId("detailTabs").setSelectedKey("validation");
          return;
        }

        // Decimals must be a sensible number for the Length
        if (this._currentDataType() === "DECIMAL") {
          var sDecErr = this._decimalsError();
          if (sDecErr) {
            this.byId("inDecimals").setValueState("Error");
            this.byId("inDecimals").setValueStateText(sDecErr);
            MessageBox.error(sDecErr);
            this._oViewModel.setProperty("/selectedTab", "general");
            this.byId("detailTabs").setSelectedKey("general");
            return;
          }
        }

        // The validation rule must fit the data type (no date check on a decimal).
        var oCtxV = this.getView().getBindingContext();
        var sValId = oCtxV && oCtxV.getProperty("validation_validation_id");
        if (sValId) {
          var oRuleV = (this.getView().getModel("lookups").getProperty("/validationRulesAll") || [])
            .filter(function (r) { return r.key === sValId; })[0];
          var sTypeV = this._currentDataType();
          if (oRuleV && !this._ruleFits(oRuleV.fn, sTypeV)) {
            MessageBox.error("Validation rule " + sValId + " (" + oRuleV.fn + ") cannot be used with data type " +
              sTypeV + ". Choose a matching rule or remove it on the Validation tab.");
            return;
          }
        }

        // Validation tab: keep only what applies to the Display Type —
        // a Search Help field has no Validation Rule (it is checked against its reference
        // table), and an Input field set to "Validate via SAP" has none either.
        if (oCtxV) {
          var sDispV = this._displayType();
          var sModeV = oCtxV.getProperty("validation_mode") || "RULE";
          if (sDispV === "SEARCH_HELP" && oCtxV.getProperty("validation_validation_id")) {
            oCtxV.setProperty("validation_validation_id", null);
          }
          // The Validation Type choice was removed (SAP checks use SAP Level Validation now):
          // every field validates by rule, also ones saved earlier as "Validate via SAP".
          if (sModeV !== "RULE") { oCtxV.setProperty("validation_mode", "RULE"); }
          // SAP Level Validation replaces the validation rule (the rule is hidden while it is ticked)
          if (oCtxV.getProperty("sap_validation") === true && oCtxV.getProperty("validation_validation_id")) {
            oCtxV.setProperty("validation_validation_id", null);
          }
          if (!oCtxV.getProperty("message_type")) { oCtxV.setProperty("message_type", "ERROR"); }
        }

        // A Search Help display type renders a value list — without a
        // Value Table mapped, it would show with nothing to select. Require one
        // before saving so the field is actually usable once created.
        // Skipped for grid fields: display_type/value_table on this tab describe
        // how the field itself renders as a single value, which no longer applies
        // once the field is maintained as a grid — the Data Entry tab is hidden
        // in that case (see visible="{= !${grid} }" in the view) and each grid
        // column carries its own display_type/value_table instead.
        var bGrid = this._isGrid();
        var sDisplayType = this._displayType();
        var sValueTable  = this.byId("selValueTable").getSelectedKey();
        if (!bGrid && sDisplayType === "SEARCH_HELP" && !sValueTable) {
          MessageBox.error("Search Help is ticked: select a search help on the Search Help tab before saving.");
          this.byId("detailTabs").setSelectedKey("valuehelp");
          return;
        }
        if (!bGrid && sDisplayType === "DROPDOWN") {
          var sDdErr = this._checkDropdownOptions();
          if (sDdErr) {
            MessageBox.error(sDdErr);
            this._oViewModel.setProperty("/selectedTab", "dropdown");
            this.byId("detailTabs").setSelectedKey("dropdown");
            return;
          }
        }

        // A Grid field needs at least one column definition. Counting the saved columns of an
        // existing field needs a request, so Save runs again once the count is known.
        if (bGrid && !this._bGridColsOk) {
          this._countGridColumns().then(function (iCols) {
            if (!iCols) {
              MessageBox.error("Add at least one grid column on the Grid Columns tab before saving.");
              this._oViewModel.setProperty("/selectedTab", "gridcolumns");
              this.byId("detailTabs").setSelectedKey("gridcolumns");
              return;
            }
            this._bGridColsOk = true;
            try { this.onSave(); } finally { this._bGridColsOk = false; }
          }.bind(this));
          return;
        }

        if (!bGrid && !sDisplayType) {
          MessageBox.error("Display Type is required.");
          this.byId("detailTabs").setSelectedKey("general");
          return;
        }

        var bIsNew = this._oViewModel.getProperty("/isNew");
        var oInput = this.byId("inTechnicalName");

        // Authoritative duplicate check — re-run here (not just trusted from
        // onTechnicalNameBlur) so a duplicate is still caught if the user never
        // left the Technical Name input before clicking Save.
        this._technicalNameExists(sTechName)
          .then(function (bExists) {
            if (bExists) {
              oInput.setValueState("Error");
              oInput.setValueStateText("Technical Name \"" + sTechName + "\" already exists.");
              MessageBox.error("Technical Name \"" + sTechName + "\" already exists. Choose a different one, or, to use this field in another section as well, open that section and choose Assign Fields.");
              return;
            }

            this._oViewModel.setProperty("/busy", true);

            var oCtx = this.getView().getBindingContext();

            // field_id is generated by the server; store the upper-cased name
            if (oCtx && oCtx.getProperty("technical_name") !== sTechName) {
              oCtx.setProperty("technical_name", sTechName);
            }

            this.getView()
              .getModel()
              .submitBatch("fieldMasterUpdate")
              .then(
                function () {
                  if (bIsNew && oCtx && typeof oCtx.created === "function") {
                    var pCreated = oCtx.created();
                    if (pCreated && typeof pCreated.then === "function") {
                      return pCreated.then(function () { return true; });
                    }
                    return true;
                  }
                  return false;
                }
              )
              .then(
                function (bWasCreated) {
                  // field row exists now -> write staged role assignments
                  // under its (for a new field: just generated) Field ID
                  var sFieldId = oCtx.getProperty("field_id");
                  return this._savePendingAssignments(sFieldId)
                    .then(function () { return this._savePendingGridColumns(sFieldId); }.bind(this))
                    .then(function () { return this._saveDataEntry(sFieldId); }.bind(this))
                    .then(function () { return this._saveSapCheckMapping(); }.bind(this))
                    .then(function () { return bWasCreated; });
                }.bind(this)
              )
              .then(
                function (bWasCreated) {
                  this._oViewModel.setProperty("/busy", false);
                  this._oViewModel.setProperty("/isDirty", false);
                  MessageToast.show("Field saved successfully.");
                                    // the audit row is written by the server during this save —
                  // re-read the log so the second, third… change shows up
                  this._loadChangeLog();

                  if (bWasCreated) {
                    // Showing the toast and navigating away in the same tick lets the
                    // route change tear the page down before the toast has actually
                    // painted, so it never becomes visible. A short delay lets it
                    // render first; the toast itself still floats above the list
                    // once we're there.
                    this._oViewModel.setProperty("/leaveOk", true);   // saved: leave without asking
                    setTimeout(this.onNavBack.bind(this), 300);
                  } else {
                    this._oViewModel.setProperty("/editMode", false);
                    var oCtx2 = this.getView().getBindingContext();
                    if (oCtx2) {
                      oCtx2.requestObject().then(
                        function (oData) {
                          if (oData) { this._updateHeader(oData); }
                        }.bind(this),
                      );
                    }
                  }
                }.bind(this),
              )
              .catch(
                function (oErr) {
                  this._oViewModel.setProperty("/busy", false);
                  // A failed create is kept by OData V4 and retried on every later
                  // submitBatch, which jams the group. Roll back the pending change
                  // so the app stays usable; the user can correct and save again.
                  try { this.getView().getModel().resetChanges("fieldMasterUpdate"); } catch (e) { /* nothing pending */ }
                  if (bIsNew) { this._oCreateListBinding = null; }

                  // Surface a duplicate Technical Name (UNIQUE constraint) as a
                  // specific, actionable message rather than the raw SQL text.
                  // Kept as a backstop even with the up-front check above, in case
                  // of a race (two people creating the same name at once).
                  var sRaw = (oErr && (oErr.message || (oErr.cause && oErr.cause.message))) || "";
                  if (/technical_?name/i.test(sRaw) && /unique|constraint|primary/i.test(sRaw)) {
                    oInput.setValueState("Error");
                    oInput.setValueStateText("Technical Name \"" + sTechName + "\" already exists.");
                    MessageBox.error(
                      "Technical Name \"" + sTechName + "\" already exists. Choose a different one."
                    );
                    return;
                  }

                  MessageBox.error(
                    "Save failed: " + (sRaw || "Unknown error"),
                  );
                }.bind(this),
              );
          }.bind(this))
          .catch(function () {
            // The existence check itself failed (e.g. offline) — fall back to
            // just attempting the save; the server's own constraint and the
            // .catch() above still protect against an actual duplicate.
            MessageToast.show("Could not verify Technical Name availability — attempting to save anyway.");
          }.bind(this));
      },

      // ── Cancel ───────────────────────────────────────────────────

      onEdit: function () { this._oViewModel.setProperty("/editMode", true); },

      onCancel: function () {
        // new record: going back to the list asks "discard?" once (util/LeaveGuard)
        if (this._oViewModel.getProperty("/isNew")) { this.onNavBack(); return; }
        var fnGoBack = function () {
          this.getView().getModel().resetChanges("fieldMasterUpdate");
          this._mSapMapEdits = {};   // unsaved Ref screen field changes
          this._oViewModel.setProperty("/isDirty", false);
          if (this._oViewModel.getProperty("/isNew")) { this.onNavBack(); return; }
          // existing field: discard the changes and go back to the read-only view
          var oArgs = this._oRouteArgs;
          this._onRouteMatched({ getParameter: function () { return oArgs; } });
        }.bind(this);

        if (this._oViewModel.getProperty("/isDirty")) {
          MessageBox.confirm("Discard unsaved changes?", {
            onClose: function (sAction) {
              if (sAction === MessageBox.Action.OK) {
                fnGoBack();
              }
            },
          });
        } else {
          fnGoBack();
        }
      },

      onCopy: function () {
        var oCtx = this.getView().getBindingContext();
        if (!oCtx) {
          MessageToast.show("No field selected to copy.");
          return;
        }
        // Clear any stale pending create/patch from a previous copy attempt so
        // it cannot keep retrying and colliding on the key.
        this.getView().getModel().resetChanges("fieldMasterUpdate");

        // Read current field data
        oCtx.requestObject().then(
          function (oData) {
            var oModel = this.getView().getModel();

            // Create a new record pre-populated with copied values
            // Technical Name is cleared — user must enter a unique one;
            // the server generates the Field ID.
            // Bound to the deferred update group so it is NOT auto-posted
            // (with $auto, a groupless create posts immediately with empty id).
            var oListBinding = oModel.bindList("/FieldMasters", null, [], [], {
              $$updateGroupId: "fieldMasterUpdate"
            });
            var oNewContext = oListBinding.create({
              technical_name: "",
              description: oData.description + " (Copy)",
              long_description: oData.long_description,
              data_type: oData.data_type,
              length: oData.length,
              min_length: oData.min_length,
              sap_validation: !!oData.sap_validation,
              sap_check_id: oData.sap_check_id || null,
              decimals: oData.decimals,
              display_type: oData.display_type,
              active: false, // new copy starts inactive
              grid: oData.grid,
              source_table: oData.source_table,
              source_field: oData.source_field,
              main_group_group_id: oData.main_group_group_id,
              sub_group_group_id: oData.sub_group_group_id,
              search_help_search_help_id: oData.search_help_search_help_id,
              validation_validation_id: oData.validation_validation_id,
              validation_mode: oData.validation_mode,
              validation_trigger: oData.validation_trigger,
              message_type: oData.message_type,
              message_text: oData.message_text,
            });
            // Keep a reference so the transient list binding is not garbage-collected.
            this._oCreateListBinding = oListBinding;

            // The view still carries the object binding from the record we copied
            // FROM (set by _bindField via bindObject). An object binding's context
            // takes precedence over setBindingContext, so without unbinding it the
            // form keeps showing the original record and the copy appears to do
            // nothing. Unbind first, THEN point the view at the new transient row.
            this.getView().unbindObject();

            // Switch view to the new context
            this.getView().setBindingContext(oNewContext);

            // Reset state flags
            this._oViewModel.setProperty("/isNew", true);
            this._oViewModel.setProperty("/editMode", true);
            this._oViewModel.setProperty("/isDirty", true);

            // Update header to show copy mode
            this._updateHeader({
              field_id: "",
              description: oData.description + " (Copy)",
              active: false,
              createdBy: null,
              createdAt: null,
              modifiedAt: null,
            });

            // Reload sub groups for the copied main group
            this._loadSubGroups(oData.main_group_group_id);

            // Update previews
            this._updateValueTablePreview(oData.search_help_search_help_id);
            this._updateValidationPreview(oData.validation);

            // Switch to General tab so user sees Field ID input first
            this.byId("detailTabs").setSelectedKey("general");

            MessageToast.show(
              "Field copied — enter a new Field Name and press Save.",
            );
          }.bind(this),
        );
      },

      // ── Tab bar ──────────────────────────────────────────────────

      onTabSelect: function (oEvent) {
        var sKey = oEvent.getParameter("key");
        this._oViewModel.setProperty("/selectedTab", sKey);
        if (sKey === "usage") {
          this._loadUsage();
        }
        if (sKey === "changelog") {
          this._loadChangeLog();
        }
        if (sKey === "gridcolumns") {
          this._loadGridColumnCount();
        }
      },

      _loadUsage: function () {
        var oPend = this.getView().getModel("pend");
        // A new (unsaved) field has no saved assignments yet; also avoids
        // showing the previous field's data while the new context settles.
        if (this._oViewModel.getProperty("/isNew")) {
          oPend.setProperty("/saved", []);
          oPend.setProperty("/prereq", []);
          this._refreshUsageRows();
          return;
        }
        var oCtx = this.getView().getBindingContext();
        var sFieldId = oCtx && oCtx.getProperty("field_id");
        if (!sFieldId) { return; }

        this.getView().getModel().bindList("/BPRoleFields", null, [new Sorter("sequence")], [
          new Filter("field_field_id", FilterOperator.EQ, sFieldId)
        ], { $expand: "role($select=role_id,technical_name,description)", $$groupId: "$direct" }).requestContexts(0, 500).then(function (aCtx) {
          oPend.setProperty("/saved", aCtx.map(function (c) {
            return {
              role_id: c.getProperty("role_role_id"),
              technical_name: c.getProperty("role/technical_name") || "",
              description: c.getProperty("role/description") || "",
              field_status: c.getProperty("field_status"),
              sequence: c.getProperty("sequence"),
              read_only: !!c.getProperty("read_only")
            };
          }));
          this._refreshUsageRows();
        }.bind(this)).catch(function () {});

        this.getView().getModel().bindList("/BPRolePrereqFields", null, [new Sorter("sequence")], [
          new Filter("field_field_id", FilterOperator.EQ, sFieldId)
        ], { $expand: "role($select=role_id,technical_name,description)", $$groupId: "$direct" }).requestContexts(0, 500).then(function (aCtx) {
          oPend.setProperty("/prereq", aCtx.map(function (c) {
            return {
              role_id: c.getProperty("role_role_id"),
              technical_name: c.getProperty("role/technical_name") || "",
              description: c.getProperty("role/description") || "",
              field_status: "PREREQ",
              sequence: c.getProperty("sequence")
            };
          }));
          this._refreshUsageRows();
        }.bind(this)).catch(function () {});
      },

      // Change History tab: every change with the parameter, old and new value (server AuditLog)
      _loadChangeLog: function () {
        var oCtx = this.getView().getBindingContext();
        if (!oCtx || this._oViewModel.getProperty("/isNew")) { this.getView().getModel("history").setProperty("/items", []); return; }
        ChangeHistory.loadLog(this.getView(), "FieldMaster", oCtx.getProperty("field_id"));
      },

      // ── Change Log cell text: show only what actually changed ──────
      _LOG_SKIP: ["createdAt", "createdBy", "modifiedAt", "modifiedBy"],

      _logParse: function (s) {
        if (!s) { return null; }
        try { return JSON.parse(s); } catch (e) { return null; }
      },

      _logSame: function (a, b) {
        return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
      },

      _logText: function (oVal, oOther, sAction) {
        if (!oVal) { return ""; }
        var aKeys = Object.keys(oVal).filter(function (k) {
          return this._LOG_SKIP.indexOf(k) < 0;
        }.bind(this));
        if (sAction === "UPDATE" && oOther) {
          aKeys = aKeys.filter(function (k) { return !this._logSame(oVal[k], oOther[k]); }.bind(this));
        }
        return aKeys.map(function (k) {
          var v = oVal[k];
          return k + ": " + (v === null || v === undefined || v === "" ? "\u2014" : v);
        }).join("\n");
      },

      fmtLogBefore: function (sBefore, sAfter, sAction) {
        return this._logText(this._logParse(sBefore), this._logParse(sAfter), sAction);
      },

      fmtLogAfter: function (sBefore, sAfter, sAction) {
        return this._logText(this._logParse(sAfter), this._logParse(sBefore), sAction);
      },

      _fmtDate: function (sVal) {
        if (!sVal) { return "—"; }
        try { return new Date(sVal).toLocaleString(); } catch (e) { return sVal; }
      },

      // ── Grid Columns tab ────────────────────────────────────────────
      // Only relevant when this field's `grid` switch is on (the tab
      // itself is hidden via visible="{grid}" in the view). The table is
      // bound to the live `grid_columns` composition (not suspended, like
      // Change Log/Usage are) — it's always scoped to just this one
      // field's rows via the parent context, so it's cheap to load
      // up front the same way Users/Scope are on Release Code.

      // Reference Table column of the Grid Columns tables: only shown while at
      // least one column is a Search Help column.
      _refreshGridRefColumn: function () {
        ["gridColumnsTable", "gridColumnsPendingTable"].forEach(function (sId) {
          var oT = this.byId(sId);
          if (!oT) { return; }
          var bSh = oT.getItems().some(function (oItem) {
            var oC = oItem.getBindingContext() || oItem.getBindingContext("pendCols");
            return !!oC && oC.getProperty("display_type") === "SEARCH_HELP";
          });
          var oCol = oT.getColumns()[4];
          if (oCol) { oCol.setVisible(bSh); }
        }.bind(this));
      },
      onGridTableUpdated: function () { this._refreshGridRefColumn(); },

      // Active / Inactive status cell (same look as the Fields list); a click flips it while editing
      formatGridColStatusText: function (vActive) { return this._isGridColActive(vActive) ? "Active" : "Inactive"; },
      formatGridColStatusState: function (vActive) { return this._isGridColActive(vActive) ? "Success" : "Error"; },
      onGridColStatusPress: function (oEvent) {
        var oSrc = oEvent.getSource();
        var oCtx = oSrc.getBindingContext() || oSrc.getBindingContext("pendCols");
        if (!oCtx) { return; }
        oCtx.setProperty("active", !this._isGridColActive(oCtx.getProperty("active")));
        this.onGridColActiveToggle();
      },

      _loadGridColumnCount: function () {
        setTimeout(this._refreshGridRefColumn.bind(this), 300);
        if (this._oViewModel.getProperty("/isNew")) {
          this._oViewModel.setProperty("/gridColumnCount",
            String(this.getView().getModel("pendCols").getProperty("/items").length));
          return;
        }
        var oTable = this.byId("gridColumnsTable");
        if (!oTable) { return; }
        var oBinding = oTable.getBinding("items");
        if (!oBinding) { return; }

        var oHeaderCtx = oBinding.getHeaderContext && oBinding.getHeaderContext();
        if (!oHeaderCtx) { return; }
        oHeaderCtx.requestProperty("$count").then(function (iCount) {
          var oView = this.getView();
          if (!oView || oView.bIsDestroyed) { return; }
          this._oViewModel.setProperty("/gridColumnCount", String(iCount || 0));
        }.bind(this)).catch(function () {
          // New/unsaved record has no nav path yet — leave empty, no error.
        });
      },

      // Number of grid columns the field has: the staged ones of a new field, else the saved ones
      // (or the rows on the Grid Columns tab, when more are shown there).
      _countGridColumns: function () {
        var iShown = this._getLoadedGridColumnRows().length;
        if (this._oViewModel.getProperty("/isNew")) { return Promise.resolve(iShown); }
        var oCtx = this.getView().getBindingContext();
        var sFieldId = oCtx && oCtx.getProperty("field_id");
        if (!sFieldId) { return Promise.resolve(iShown); }
        return this.getView().getModel().bindList("/GridColumns", null, [],
          [new Filter("field_field_id", FilterOperator.EQ, sFieldId)], { $select: "column_name", $$groupId: "$direct" })
          .requestContexts(0, 1)
          .then(function (aCtx) { return Math.max(aCtx.length, iShown); })
          .catch(function () { return iShown; });
      },

      _getLoadedGridColumnRows: function () {
        if (this._oViewModel.getProperty("/isNew")) {
          return this.getView().getModel("pendCols").getProperty("/items").slice();
        }
        var oTable = this.byId("gridColumnsTable");
        if (!oTable) { return []; }
        var oBinding = oTable.getBinding("items");
        if (!oBinding) { return []; }
        return oBinding.getAllCurrentContexts().map(function (c) { return c.getObject(); });
      },

      // Boolean 'active' can arrive as true/false, 1/0, or "true"/"false" —
      // same normalisation reasoning as FieldMaster.controller.js's
      // _isActive (a raw `${active} ? … : …}` expression binding is unsafe
      // because the non-empty string "false" is truthy in JS).
      _isGridColActive: function (vActive) {
        if (typeof vActive === "string") {
          var s = vActive.trim().toLowerCase();
          return (s === "yes" || s === "true" || s === "1" || s === "x");
        }
        return vActive === true || vActive === 1;
      },
      formatGridColActiveIcon: function (vActive) {
        return this._isGridColActive(vActive) ? "sap-icon://accept" : "sap-icon://decline";
      },
      formatGridColActiveColor: function (vActive) {
        return this._isGridColActive(vActive) ? "Positive" : "Negative";
      },

      onAddGridColumn: function () {
        this._openGridColumnDialog(null);
      },

      // Fields of the Field Master ticked as "Grid Field": the only fields a grid column can
      // be made from. Read fresh every time (a field ticked a moment ago is offered too).
      // Left out: inactive fields, grid table fields themselves and the field being edited.
      _loadGridFieldList: function () {
        var sSelf = this._gridFieldId();
        return this.getView().getModel()
          .bindList("/FieldMasters", null, [new Sorter("technical_name")],
            [new Filter("is_grid_field", FilterOperator.EQ, true), new Filter("active", FilterOperator.EQ, true)],
            { $select: "field_id,technical_name,description,data_type,length,decimals,display_type,grid," +
                       "search_help_search_help_id,source_table,source_field", $$groupId: "$direct" })
          .requestContexts(0, 5000)
          .then(function (aCtx) {
            return aCtx.map(function (c) { return c.getObject(); })
              .filter(function (o) { return o.field_id !== sSelf && o.grid !== true && o.display_type !== "GRID_TABLE"; })
              .map(function (o) {
                return {
                  key: o.field_id,
                  text: o.technical_name + " — " + (o.description || "") + " (" + o.field_id + ")",
                  technical_name: o.technical_name,
                  description: o.description,
                  data_type: o.data_type,
                  length: o.length,
                  decimals: o.decimals,
                  display_type: o.display_type,
                  search_help: o.search_help_search_help_id || "",
                  source_table: o.source_table || "",
                  source_field: o.source_field || ""
                };
              });
          });
      },

      // When a grid field is picked in the Add Grid Column dialog: the column takes the
      // field's definition (data type, length, display type, search help, dropdown values).
      _onGridFieldPicked: function () {
        if (!this._oGCRefs) { return; }
        var oNameCb = this._oGCRefs.name;
        var sKey = oNameCb.getSelectedKey();
        var aGridFields = this.getView().getModel("lookups").getProperty("/gridFields") || [];
        var oField = aGridFields.filter(function (f) { return f.key === sKey; })[0];
        this._applyGridFieldDef(oField, true);
      },

      // Fills the dialog with the definition of grid field oField and locks those parts
      // (they belong to the field in the Field Master). bDesc: the label is taken over too.
      // No oField: nothing picked, the parts are emptied and stay locked until a pick.
      _applyGridFieldDef: function (oField, bDesc) {
        var oD = this._oGridColumnDialog;
        if (!oD) { return; }
        var fnNum = function (v) { return v !== null && v !== undefined ? String(v) : ""; };
        oD._sGridDefKey = oField ? oField.key : "";
        oD._bLocked = true;
        if (bDesc) { oD._oDescInput.setValue(oField ? (oField.description || "") : ""); }
        oD._oDataType.setSelectedKey(oField ? (oField.data_type || "") : "");
        oD._oLengthInput.setValue(oField ? fnNum(oField.length) : "");
        oD._oDecimalsInput.setValue(oField ? fnNum(oField.decimals) : "");
        oD._oDisplayType.setSelectedKey(oField ? (oField.display_type || "") : "");
        oD._oSourceTable.setValue(oField ? oField.source_table : "");
        oD._oSourceField.setValue(oField ? oField.source_field : "");
        oD._oOptModel.setProperty("/options", []);
        this._syncGridDialog(false);
        // after the sync: it empties the search help of a non search help column
        this._setGridSearchHelp(oField && oField.display_type === "SEARCH_HELP" ? oField.search_help : "");
        this._updateGridSearchHelpInfo();
        oD._oDecimalsInput.setValue(oField ? fnNum(oField.decimals) : "");
        this._setGridDefLocked(true);
        if (oField && oField.display_type === "DROPDOWN") {
          var sKey = oField.key;
          this.getView().getModel().bindList("/FieldOptions", null, [new Sorter("sequence")],
            [new Filter("field_field_id", FilterOperator.EQ, sKey)], { $$groupId: "$direct" })
            .requestContexts(0, 2000).then(function (aCtx) {
              if (oD._sGridDefKey !== sKey) { return; }   // another field picked meanwhile
              oD._oOptModel.setProperty("/options", aCtx.map(function (c) {
                return { key: c.getProperty("option_key"), text: c.getProperty("option_text") };
              }));
            }).catch(function () { /* stays empty */ });
        }
      },

      // Locks (true) the parts of the column that come from the grid field, or unlocks them
      // (an older column that matches no grid field keeps its own, editable definition)
      _setGridDefLocked: function (bLocked) {
        var oD = this._oGridColumnDialog;
        if (!oD) { return; }
        oD._bLocked = bLocked;
        oD._oOptModel.setProperty("/locked", bLocked);
        [oD._oDataType, oD._oDisplayType, oD._oValueTable, oD._oDecimalsInput]
          .forEach(function (o) { o.setEditable(!bLocked); });
        oD._oLengthInput.setEditable(!bLocked && oD._oDataType.getSelectedKey() !== "DATE");
      },

      // ── Grid columns of a field that is not saved yet ──────────────
      // Kept in the "pendCols" model and written together with the field.
      onPendingColumnRowPress: function (oEvent) {
        if (!this._oViewModel.getProperty("/editMode")) { return; }   // read-only until Edit is pressed
        this._openGridColumnDialog(oEvent.getSource().getBindingContext("pendCols"));
      },

      _stagePendingColumn: function (oPayload, sEditingName) {
        var oM = this.getView().getModel("pendCols");
        var aItems = oM.getProperty("/items").slice();
        var oRow = Object.assign({}, oPayload, {
          search_help_code: oPayload.search_help_search_help_id || "",
          validation_code: oPayload.validation_validation_id || ""
        });
        if (sEditingName) {
          aItems = aItems.map(function (o) { return o.column_name === sEditingName ? oRow : o; });
        } else {
          aItems.push(oRow);
        }
        oM.setProperty("/items", aItems);
        this._oViewModel.setProperty("/isDirty", true);
        this._loadGridColumnCount();
      },

      onDeletePendingColumn: function (oEvent) {
        var sName = oEvent.getSource().getBindingContext("pendCols").getProperty("column_name");
        var oM = this.getView().getModel("pendCols");
        oM.setProperty("/items", oM.getProperty("/items").filter(function (o) {
          return o.column_name !== sName;
        }));
        this._loadGridColumnCount();
      },

      // Writes the staged grid columns once the field row exists.
      _savePendingGridColumns: function (sFieldId) {
        var oM = this.getView().getModel("pendCols");
        var aItems = oM.getProperty("/items") || [];
        if (!aItems.length || !this._isGrid()) { return Promise.resolve(); }
        var oModel = this.getView().getModel();
        var oLB = oModel.bindList("/GridColumns", null, [], [], { $$updateGroupId: "gridColsCreate" });
        aItems.forEach(function (o) {
          oLB.create({
            field_field_id: sFieldId,
            column_name: o.column_name,
            description: o.description,
            data_type: o.data_type,
            length: o.length,
            decimals: o.decimals,
            display_type: o.display_type,
            search_help_search_help_id: o.search_help_search_help_id,
            validation_validation_id: o.validation_validation_id,
            source_table: o.source_table,
            source_field: o.source_field,
            active: o.active
          });
        });
        return oModel.submitBatch("gridColsCreate").then(function () {
          // dropdown values of the new columns
          return aItems.reduce(function (p, o) {
            return (o.options && o.options.length)
              ? p.then(function () { return this._saveGridColOptions(sFieldId, o.column_name, o.options); }.bind(this))
              : p;
          }.bind(this), Promise.resolve());
        }.bind(this)).then(function () {
          oM.setProperty("/items", []);
          MessageToast.show(aItems.length + " grid column(s) saved.");
        }).catch(function (e) {
          try { oModel.resetChanges("gridColsCreate"); } catch (x) { /* nothing pending */ }
          MessageBox.error("The field was saved, but the grid columns could not be saved: " +
            ((e && e.message) || "Unknown error") + "\nAdd them again on the Grid Columns tab.");
        });
      },

      onGridColumnRowPress: function (oEvent) {
        if (!this._oViewModel.getProperty("/editMode")) { return; }   // read-only until Edit is pressed
        this._openGridColumnDialog(oEvent.getSource().getBindingContext());
      },

      // oExistingCtx: null → "Add" mode. A row's live context → "Edit"
      // mode — column_name is locked in edit mode, same reasoning as
      // User ID on ReleaseCodeDetail's user dialog: it's part of the
      // row's composite key (field_id + column_name) and OData V4 key
      // properties can't be PATCHed after creation.
      //
      // Data Type / Display Type / Value Table / Validation Rule reuse
      // the exact same "lookups" model this view already loads once in
      // _loadLookups() for the General/Data Entry/Validation tabs — no
      // separate fetch for this dialog.
      _openGridColumnDialog: function (oExistingCtx) {
        var bEdit = !!oExistingCtx;

        if (!this._oGridColumnDialog) {
          var oNameInput   = new SearchComboBox({
            width: "100%", placeholder: "Select a grid field",
            items: { path: "lookups>/gridFields", template: new Item({ key: "{lookups>key}", text: "{lookups>text}" }) },
            selectionChange: function () { this._onGridFieldPicked(); }.bind(this)
          });
          var oDescInput   = new Input({ placeholder: "Display label" });
          var oDataType    = new Select({
            width: "100%", forceSelection: false,
            items: { path: "lookups>/dataTypes", template: new Item({ key: "{lookups>key}", text: "{lookups>text}" }) },
            change: function () { this._onGridDataTypeChange(true); }.bind(this)
          });
          var oLengthLabel   = new Label({ text: "Length" });
          var oLengthInput   = new Input({ placeholder: "Max length", liveChange: function (oEv) { var o = oEv.getSource(), v = o.getValue(), c = v.replace(/\D/g, ""); if (c !== v) { o.setValue(c); } } });
          var oDecimalsLabel = new Label({ text: "Decimals" });
          var oDecimalsInput = new Input({ placeholder: "Decimal places", liveChange: function (oEv) { var o = oEv.getSource(), v = o.getValue(), c = v.replace(/\D/g, ""); if (c !== v) { o.setValue(c); } } });
          var oValueTableLabel = new Label({ text: "Search Help" });
          var oValueTable    = new SearchComboBox({
            width: "100%",
            items: { path: "lookups>/searchHelpsList", template: new Item({ key: "{lookups>key}", text: "{lookups>text}" }) },
            selectionChange: function () { this._updateGridSearchHelpInfo(); }.bind(this)
          });
          // read-only details of the chosen search help (Search Help display type only)
          var oRefLabel = new Label({ text: "Reference Data Table" });
          var oRefText  = new Text({ text: "\u2014" });
          var oSapLabel = new Label({ text: "SAP Reference Table" });
          var oSapText  = new Text({ text: "\u2014" });
          var oDisplayType  = new Select({
            width: "100%", forceSelection: false,
            items: { path: "lookups>/displayTypes", template: new Item({ key: "{lookups>key}", text: "{lookups>text}" }) },
            change: function () { this._syncGridDialog(true, true); }.bind(this)
          });
          var oValidation   = new SearchComboBox({
            width: "100%",
            items: { path: "lookups>/validationRulesAll", template: new Item({ key: "{lookups>key}", text: "{lookups>text}" }) }
          });
          var oSourceTableLabel = new Label({ text: "Source Table" });
          var oSourceTable = new Input({ placeholder: "Source SAP table (optional)" });
          var oSourceFieldLabel = new Label({ text: "Source Field" });
          var oSourceField = new Input({ placeholder: "Source SAP field (optional)" });
          var oActiveSwitch = new Switch({ state: true });

          // key / description values of a Dropdown column (same idea as the Dropdown tab)
          var oOptModel = new JSONModel({ options: [], locked: false });
          var oOptTable = new Table({
            fixedLayout: true, noDataText: "No values yet.",
            columns: [
              new Column({ width: "11rem", header: new Label({ text: "Key", design: "Bold" }) }),
              new Column({ header: new Label({ text: "Description", design: "Bold" }) }),
              new Column({ width: "3rem" })
            ],
            items: {
              path: "gdd>/options",
              template: new ColumnListItem({ cells: [
                new Input({ value: "{gdd>key}", maxLength: 60, width: "100%", editable: "{= !${gdd>/locked} }" }),
                new Input({ value: "{gdd>text}", maxLength: 100, width: "100%", editable: "{= !${gdd>/locked} }" }),
                new Button({ icon: "sap-icon://decline", type: "Transparent", tooltip: "Remove", visible: "{= !${gdd>/locked} }",
                  press: function (oEv) {
                    var oC = oEv.getSource().getBindingContext("gdd");
                    var iIx = parseInt(oC.getPath().split("/").pop(), 10);
                    var a = oOptModel.getProperty("/options").slice();
                    a.splice(iIx, 1);
                    oOptModel.setProperty("/options", a);
                  } })
              ] })
            }
          }).addStyleClass("sapMDMFormalTable mdmCompactRows");
          var oOptBox = new VBox({
            visible: false, width: "100%",
            items: [
              new Toolbar({ style: "Clear", content: [
                new Title({ text: "Dropdown Values", level: "H5" }),
                new ToolbarSpacer(),
                new Button({ text: "Add Value", icon: "sap-icon://add", type: "Transparent", visible: "{= !${gdd>/locked} }",
                  press: function () {
                    var a = oOptModel.getProperty("/options").slice();
                    a.push({ key: "", text: "" });
                    oOptModel.setProperty("/options", a);
                  } })
              ] }),
              oOptTable
            ]
          });
          oOptBox.addStyleClass("mdmGcOpt");

          // ── Layout: two compact columns; wide parts (search help, dropdown values) span both ──
          var fnCell = function (aItems, iSpan, bBreak) {
            var o = new VBox({ items: aItems, width: "100%" });
            o.setLayoutData(new GridData({ span: "XL" + iSpan + " L" + iSpan + " M" + iSpan + " S12", linebreak: !!bBreak }));
            return o;
          };
          var fnGrow = function (aItems, bGap) {
            var o = new VBox({ items: aItems });
            o.setLayoutData(new FlexItemData({ growFactor: 1, baseSize: "0" }));
            if (bGap) { o.addStyleClass("sapUiSmallMarginBegin"); }
            return o;
          };
          var oLenBox = fnGrow([oLengthLabel, oLengthInput]);
          var oDecBox = fnGrow([oDecimalsLabel, oDecimalsInput], true);
          var oShBox = fnCell([
            oValueTableLabel, oValueTable,
            new HBox({ width: "100%", items: [fnGrow([oRefLabel, oRefText]), fnGrow([oSapLabel, oSapText], true)] })
          ], 12);
          oShBox.setVisible(false);
          oOptBox.setLayoutData(new GridData({ span: "XL12 L12 M12 S12" }));
          var oActiveLabel = new Label({ text: "Active" });
          var oActiveBox = new HBox({ alignItems: "Center", items: [oActiveLabel, oActiveSwitch], visible: false });
          oActiveBox.setLayoutData(new GridData({ span: "XL12 L12 M12 S12" }));
          oActiveBox.addStyleClass("mdmGcActive");
          var oForm = new Grid({
            defaultSpan: "XL6 L6 M6 S12", hSpacing: 1, vSpacing: 0.5,
            content: [
              fnCell([new Label({ text: "Column Name", required: true }), oNameInput], 6),
              fnCell([new Label({ text: "Description", required: true }), oDescInput], 6),
              fnCell([new Label({ text: "Data Type", required: true }), oDataType], 6, true),
              fnCell([new HBox({ width: "100%", items: [oLenBox, oDecBox] })], 6),
              fnCell([new Label({ text: "Display Type", required: true }), oDisplayType], 6, true),
              // Validation Rule is not offered for grid columns: the control stays
              // (hidden) so an existing column keeps its saved rule on edit.
              fnCell([new Label({ text: "Validation Rule" }), oValidation], 6).setVisible(false),
              oShBox,
              oOptBox,
              oActiveBox
            ]
          });
          this._ensureGridDialogStyle();

          this._oGridColumnDialog = new Dialog({
            title: "Add Grid Column",
            contentWidth: "34rem",
            content: [oForm],
            beginButton: new Button({
              text: "Add",
              type: "Emphasized",
              press: function () {
                var sFieldKey = oNameInput.getSelectedKey();
                var aGF = this.getView().getModel("lookups").getProperty("/gridFields") || [];
                var oGF = aGF.filter(function (f) { return f.key === sFieldKey; })[0];
                var sName = oGF ? oGF.technical_name : oNameInput.getValue().trim();
                var sDesc    = oDescInput.getValue().trim();
                var sType    = oDataType.getSelectedKey();
                var sDisplay = oDisplayType.getSelectedKey();
                var oCtxBeingEdited = this._oGridColumnDialog._oEditingCtx;

                // a new column is always one of the fields ticked as Grid Field
                if (!oCtxBeingEdited && !oGF) {
                  MessageBox.error("Select a field from the list. Only fields ticked as \"Grid Field\" in the Field Master can be added as grid columns.");
                  return;
                }
                if (!sName || !sDesc || !sType || !sDisplay) {
                  MessageBox.error("Column Name, Description, Data Type, and Display Type are required.");
                  return;
                }
                // Column Name is used directly inside a UI5 binding path in
                // Create BP (e.g. "{form>" + column_name + "}") to read/write
                // each grid cell. "/" is a path SEPARATOR in that syntax, not
                // a literal character — a name like "Postal Code /City" gets
                // parsed as navigating into a nested "City" property inside
                // "Postal Code ", which doesn't exist, so the value silently
                // never displays even though it saves fine underneath. ">"
                // and curly braces are similarly reserved (model-prefix and
                // binding-expression delimiters). None of these are needed
                // in a real column name, so they're blocked here rather than
                // producing a field that looks broken later, in a different
                // screen, for a reason that isn't obvious there.
                if (/[/>{}]/.test(sName)) {
                  MessageBox.error("Column Name can't contain /, >, {, or } \u2014 these have special meaning in how the value is displayed and would prevent it from showing correctly. Try something like \"" + sName.replace(/[/>{}]/g, "") + "\" instead.");
                  return;
                }
                var sGridVal = oValidation.getSelectedKey();
                if (sGridVal) {
                  var oGridRule = (this.getView().getModel("lookups").getProperty("/validationRulesAll") || [])
                    .filter(function (r) { return r.key === sGridVal; })[0];
                  if (oGridRule && !this._ruleFits(oGridRule.fn, oDataType.getSelectedKey())) {
                    MessageBox.error("Validation rule " + sGridVal + " cannot be used with data type " + oDataType.getSelectedKey() + ".");
                    return;
                  }
                }
                if (sDisplay === "SEARCH_HELP" && !oValueTable.getSelectedKey()) {
                  MessageBox.error("Display Type \"Search Help\" requires a Search Help.");
                  return;
                }
                // Dropdown: every value needs a key and a description, keys are unique
                var aOpts = [];
                if (sDisplay === "DROPDOWN") {
                  var aRaw = oOptModel.getProperty("/options") || [];
                  var mSeen = {};
                  for (var i = 0; i < aRaw.length; i++) {
                    var k = (aRaw[i].key || "").trim(), t = (aRaw[i].text || "").trim();
                    if (!k && !t) { continue; }                 // blank rows are ignored
                    if (!k || !t) { MessageBox.error("Every dropdown value needs a key and a description."); return; }
                    if (mSeen[k.toUpperCase()]) { MessageBox.error("Dropdown key \"" + k + "\" is used twice."); return; }
                    mSeen[k.toUpperCase()] = true;
                    aOpts.push({ key: k, text: t });
                  }
                  if (!aOpts.length) { MessageBox.error("Add at least one dropdown value."); return; }
                }
                // Length / decimals must make sense for the data type
                var sLenTxt = oLengthInput.getValue().trim();
                var sDecTxt = oDecimalsInput.getValue().trim();
                var iLen = sLenTxt === "" ? null : Number(sLenTxt);
                var iDec = sDecTxt === "" ? null : Number(sDecTxt);
                if (iLen !== null && (!Number.isInteger(iLen) || iLen < 1)) {
                  MessageBox.error("Length must be a whole number greater than 0.");
                  return;
                }
                if (sType === "DATE" && iLen !== 8) {
                  MessageBox.error("A Date column has a fixed length of 8.");
                  return;
                }
                if (sType === "DECIMAL") {
                  if (iDec !== null && (!Number.isInteger(iDec) || iDec < 0)) {
                    MessageBox.error("Decimals must be a whole number of 0 or more.");
                    return;
                  }
                  if (iDec !== null && iLen === null) {
                    MessageBox.error("Enter a Length when Decimals are set.");
                    return;
                  }
                  if (iDec !== null && iLen !== null && iDec >= iLen) {
                    MessageBox.error("Decimals must be smaller than the Length.");
                    return;
                  }
                }
                if (sType === "BOOLEAN" && sDisplay !== "CHECKBOX") {
                  MessageBox.error("A Boolean column must use the Checkbox display type.");
                  return;
                }
                if (sDisplay === "CHECKBOX" && sType !== "BOOLEAN") {
                  MessageBox.error("The Checkbox display type can only be used with the Boolean data type.");
                  return;
                }
                if (sDisplay === "DATEPICKER" && sType !== "DATE") {
                  MessageBox.error("The Date Picker display type can only be used with the Date data type.");
                  return;
                }

                if (!oCtxBeingEdited) {
                  var bDuplicate = this._getLoadedGridColumnRows().some(function (o) {
                    return (o.column_name || "").toUpperCase() === sName.toUpperCase();
                  });
                  if (bDuplicate) {
                    MessageBox.error("Column \"" + sName + "\" already exists on this field.");
                    return;
                  }
                }

                var oPayload = {
                  column_name: sName,
                  description: sDesc,
                  data_type: sType,
                  length: iLen,
                  decimals: sType === "DECIMAL" ? iDec : null,
                  display_type: sDisplay,
                  search_help_search_help_id: sDisplay === "SEARCH_HELP" ? (oValueTable.getSelectedKey() || null) : null,
                  validation_validation_id: oValidation.getSelectedKey() || null,
                  source_table: oSourceTable.getValue().trim() || null,
                  source_field: oSourceField.getValue().trim() || null,
                  active: oActiveSwitch.getState()
                };

                if (this._oViewModel.getProperty("/isNew")) {
                  this._stagePendingColumn(Object.assign({}, oPayload, { options: aOpts }), oCtxBeingEdited ? oCtxBeingEdited.getProperty("column_name") : null);
                } else if (!oCtxBeingEdited) {
                  this._createGridColumn(oPayload, aOpts);
                } else {
                  this._updateGridColumn(oCtxBeingEdited, oPayload, aOpts);
                }

                this._oGridColumnDialog.close();
              }.bind(this)
            }),
            endButton: new Button({
              text: "Cancel",
              press: function () { this._oGridColumnDialog.close(); }.bind(this)
            })
          });
          this._oGCRefs = { name: oNameInput, desc: oDescInput, dataType: oDataType, length: oLengthInput };
          this._oGridColumnDialog._oNameInput     = oNameInput;
          this._oGridColumnDialog._oDescInput     = oDescInput;
          this._oGridColumnDialog._oDataType      = oDataType;
          this._oGridColumnDialog._oLengthInput   = oLengthInput;
          this._oGridColumnDialog._oDecimalsInput = oDecimalsInput;
          this._oGridColumnDialog._oDisplayType   = oDisplayType;
          this._oGridColumnDialog._oValueTable    = oValueTable;
          this._oGridColumnDialog._oValidation    = oValidation;
          this._oGridColumnDialog._oLengthLabel   = oLengthLabel;
          this._oGridColumnDialog._oDecimalsLabel = oDecimalsLabel;
          this._oGridColumnDialog._oValueTableLabel = oValueTableLabel;
          this._oGridColumnDialog._oRefLabel = oRefLabel;
          this._oGridColumnDialog._oRefText  = oRefText;
          this._oGridColumnDialog._oSapLabel = oSapLabel;
          this._oGridColumnDialog._oSapText  = oSapText;
          this._oGridColumnDialog._oSourceTableLabel = oSourceTableLabel;
          this._oGridColumnDialog._oSourceFieldLabel = oSourceFieldLabel;
          this._oGridColumnDialog._oSourceTable   = oSourceTable;
          this._oGridColumnDialog._oSourceField   = oSourceField;
          this._oGridColumnDialog._oActiveSwitch  = oActiveSwitch;
          this._oGridColumnDialog._oOptBox = oOptBox;
          this._oGridColumnDialog._oShBox = oShBox;
          this._oGridColumnDialog._oLenBox = oLenBox;
          this._oGridColumnDialog._oDecBox = oDecBox;
          this._oGridColumnDialog._oActiveBox = oActiveBox;
          this._oGridColumnDialog._oOptModel = oOptModel;
          this._oGridColumnDialog.setModel(oOptModel, "gdd");
          // same compact sizing and font as the rest of the page
          this._oGridColumnDialog.addStyleClass("sapUiSizeCondensed mdmGridColDialog");
          this.getView().addDependent(this._oGridColumnDialog);
        }

        var oD = this._oGridColumnDialog;
        oD._oEditingCtx = oExistingCtx;

        if (bEdit) {
          oD.setTitle("Edit Grid Column");
          oD._oActiveBox.setVisible(false);     // status is changed in the table, not here
          oD.getBeginButton().setText("Save");
          oD._oNameInput.setValue(oExistingCtx.getProperty("column_name"));
          oD._oNameInput.setEditable(false);
          oD._oDescInput.setValue(oExistingCtx.getProperty("description"));
          oD._oDataType.setSelectedKey(oExistingCtx.getProperty("data_type"));
          oD._oLengthInput.setValue(oExistingCtx.getProperty("length") || "");
          oD._oDecimalsInput.setValue(oExistingCtx.getProperty("decimals") || "");
          oD._oDisplayType.setSelectedKey(oExistingCtx.getProperty("display_type"));
          this._setGridSearchHelp(oExistingCtx.getProperty("search_help_search_help_id") || "");
          oD._oValidation.setSelectedKey(oExistingCtx.getProperty("validation_validation_id") || "");
          oD._oSourceTable.setValue(oExistingCtx.getProperty("source_table") || "");
          oD._oSourceField.setValue(oExistingCtx.getProperty("source_field") || "");
          oD._oActiveSwitch.setState(this._isGridColActive(oExistingCtx.getProperty("active")));
          oD._sPrevGridType = oExistingCtx.getProperty("data_type");
          oD._oOptModel.setProperty("/options", []);
          if (oExistingCtx.getProperty("display_type") === "DROPDOWN") {
            if (this._oViewModel.getProperty("/isNew")) {
              oD._oOptModel.setProperty("/options", (oExistingCtx.getProperty("options") || []).map(function (o) { return { key: o.key, text: o.text }; }));
            } else {
              this._loadGridColOptions(this._gridFieldId(), oExistingCtx.getProperty("column_name")).then(function (a) {
                oD._oOptModel.setProperty("/options", a);
              });
            }
          }
          this._setGridDefLocked(false);
          this._syncGridDialog(false);
          oD._oDecimalsInput.setValue(oExistingCtx.getProperty("decimals") || "");
          // a column made from a grid field keeps that field's definition (only the
          // label can be changed); an older column that matches no grid field stays editable
          var sCol = oExistingCtx.getProperty("column_name");
          this._loadGridFieldList().then(function (aList) {
            if (oD._oEditingCtx !== oExistingCtx) { return; }
            if (aList.some(function (f) { return f.technical_name === sCol; })) { this._setGridDefLocked(true); }
          }.bind(this)).catch(function () { /* stays editable */ });
        } else {
          oD.setTitle("Add Grid Column");
          oD._oActiveBox.setVisible(false);     // a new column is always active
          oD.getBeginButton().setText("Add");
          oD._oNameInput.setValue("");
          oD._oNameInput.setEditable(true);
          oD._oDescInput.setValue("");
          oD._oDataType.setSelectedKey("");
          oD._oLengthInput.setValue("");
          oD._oDecimalsInput.setValue("");
          oD._oDisplayType.setSelectedKey("");
          this._setGridSearchHelp("");
          oD._oValidation.setSelectedKey("");
          oD._oSourceTable.setValue("");
          oD._oSourceField.setValue("");
          oD._oActiveSwitch.setState(true);
          oD._sPrevGridType = "";
          oD._oOptModel.setProperty("/options", []);
          this._syncGridDialog(false);
          // only fields ticked as Grid Field can be picked; their definition is taken over
          oD._sGridDefKey = "";
          this._applyGridFieldDef(null, true);
          var oLookups = this.getView().getModel("lookups");
          oLookups.setProperty("/gridFields", []);
          oD._oNameInput.setBusy(true);
          this._loadGridFieldList().then(function (aList) {
            var mUsed = {};
            this._getLoadedGridColumnRows().forEach(function (o) { mUsed[(o.column_name || "").toUpperCase()] = true; });
            oLookups.setProperty("/gridFields", aList.filter(function (f) { return !mUsed[(f.technical_name || "").toUpperCase()]; }));
          }.bind(this)).catch(function (e) {
            MessageBox.error("Could not load the grid fields: " + ((e && e.message) || "Unknown error"));
          }).finally(function () { oD._oNameInput.setBusy(false); });
        }

        oD.open();
      },

      // Compact, consistent look of the Add / Edit Grid Column dialog (scoped to that dialog only)
      _ensureGridDialogStyle: function () {
        if (document.getElementById("mdmGridColDlgStyle")) { return; }
        var o = document.createElement("style");
        o.id = "mdmGridColDlgStyle";
        o.textContent = [
          "html body .mdmGridColDialog .sapMDialogScrollCont { padding: 0.25rem 1.25rem 0.75rem !important; }",
          "html body .mdmGridColDialog .sapMDialogTitle, html body .mdmGridColDialog .sapMDialogTitleGroup .sapMTitle { font-size: 1rem !important; }",
          "html body .mdmGridColDialog .sapMLabel { display: block; font-size: 0.8125rem !important; font-weight: 600 !important; color: #556b82 !important; padding: 0 0 0.1875rem !important; line-height: 1.125rem !important; }",
          "html body .mdmGridColDialog .sapMLabelRequired::after, html body .mdmGridColDialog .sapMLabelRequired:before { color: #bb0000; }",
          "html body .mdmGridColDialog .sapMInputBase { height: 1.875rem !important; min-height: 1.875rem !important; }",
          "html body .mdmGridColDialog .sapMInputBaseInner { font-size: 0.8125rem !important; height: 1.75rem !important; }",
          "html body .mdmGridColDialog .sapMSlt { height: 1.875rem !important; min-height: 1.875rem !important; max-width: 100% !important; }",
          "html body .mdmGridColDialog .sapMSltLabel, html body .mdmGridColDialog .sapMText { font-size: 0.8125rem !important; }",
          "html body .mdmGridColDialog .sapMSltArrow { height: 1.75rem !important; }",
          "html body .mdmGridColDialog .sapMBtn .sapMBtnInner { min-height: 1.75rem; }",
          "html body .mdmGridColDialog .mdmGcActive { margin-top: 0.25rem; }",
          "html body .mdmGridColDialog .mdmGcActive .sapMLabel { padding: 0 0.75rem 0 0 !important; }",
          "html body .mdmGridColDialog .mdmGcOpt { border: 1px solid #d9dee5; border-radius: 0.5rem; background: #f7f9fb; padding: 0.375rem 0.75rem 0.5rem; margin-top: 0.25rem; box-sizing: border-box; }",
          "html body .mdmGridColDialog .mdmGcOpt .sapMTB { background: transparent !important; border: 0 !important; padding: 0 !important; height: 2rem !important; min-height: 0 !important; }",
          "html body .mdmGridColDialog .mdmGcOpt .sapMTitle { font-size: 0.875rem !important; font-weight: 700 !important; }",
          "html body .mdmGridColDialog .mdmGcOpt .sapMListTbl { background: transparent !important; }",
          "html body .mdmGridColDialog .mdmGcOpt .sapMListTbl th { background: transparent !important; padding: 0.125rem 0.25rem !important; height: 1.75rem !important; }",
          "html body .mdmGridColDialog .mdmGcOpt .sapMListTbl td { padding: 0.125rem 0.25rem !important; border-bottom: 0 !important; }",
          "html body .mdmGridColDialog .mdmGcOpt .sapMLIB { background: transparent !important; height: 2.25rem !important; border: 0 !important; }"
        ].join("\n");
        document.head.appendChild(o);
      },

      // Sets / clears the Search Help box of the grid dialog ("" = nothing chosen, list stays complete)
      _setGridSearchHelp: function (sKey) {
        var o = this._oGridColumnDialog && this._oGridColumnDialog._oValueTable;
        if (!o) { return; }
        if (sKey) { o.setSelectedKey(sKey); }
        else { o.setSelectedItem(null); o.setValue(""); }
      },

      _gridFieldId: function () {
        var oCtx = this.getView().getBindingContext();
        return oCtx ? oCtx.getProperty("field_id") : "";
      },

      // Dropdown values of one grid column
      _loadGridColOptions: function (sFieldId, sColumn) {
        return this.getView().getModel()
          .bindList("/GridColumnOptions", null, [new Sorter("sequence")], [
            new Filter("field_field_id", FilterOperator.EQ, sFieldId),
            new Filter("column_name", FilterOperator.EQ, sColumn)
          ], { $$groupId: "$direct" })
          .requestContexts(0, 2000)
          .then(function (aCtx) {
            return aCtx.map(function (c) { return { key: c.getProperty("option_key"), text: c.getProperty("option_text") }; });
          }).catch(function () { return []; });
      },

      // Replaces what is stored for the column with aOpts (empty = remove all)
      _saveGridColOptions: function (sFieldId, sColumn, aOpts) {
        var oModel = this.getView().getModel();
        var sGrp = "gridColOptions";
        return oModel.bindList("/GridColumnOptions", null, [], [
            new Filter("field_field_id", FilterOperator.EQ, sFieldId),
            new Filter("column_name", FilterOperator.EQ, sColumn)
          ], { $$groupId: "$direct" }).requestContexts(0, 2000)
          .then(function (aOld) {
            if (!aOld.length && !(aOpts || []).length) { return; }
            var aDone = aOld.map(function (c) { return c.delete(sGrp); });
            var oLB = oModel.bindList("/GridColumnOptions", null, [], [], { $$updateGroupId: sGrp });
            (aOpts || []).forEach(function (o, i) {
              aDone.push(oLB.create({ field_field_id: sFieldId, column_name: sColumn, option_key: o.key, option_text: o.text, sequence: i + 1 }).created());
            });
            return Promise.all([oModel.submitBatch(sGrp)].concat(aDone));
          }).catch(function (e) {
            try { oModel.resetChanges("gridColOptions"); } catch (x) { /* nothing pending */ }
            MessageBox.error("The grid column was saved, but its dropdown values could not be saved: " +
              ((e && e.message) || "Unknown error") + "\nOpen the column and save again.");
          });
      },

      _createGridColumn: function (oPayload, aOpts) {
        var oTable = this.byId("gridColumnsTable");
        if (!oTable) { return; }
        var oListBinding = oTable.getBinding("items");
        if (!oListBinding) { return; }

        // Created through the table's own LIVE binding (relative to this
        // field's context), not a freshly manufactured bindList — field_id
        // is inherited implicitly from the grid_columns composition, same
        // pattern as ReleaseCodeUser rows under ReleaseCodeDetail.
        oListBinding.create(oPayload);

        var oModel = this.getOwnerComponent().getModel();
        oModel.submitBatch("gridColumnsUpdate")
          .then(function () {
            return this._saveGridColOptions(this._gridFieldId(), oPayload.column_name, aOpts);
          }.bind(this))
          .then(function () {
            MessageToast.show("Grid column added.");
            this._loadGridColumnCount();
          }.bind(this))
          .catch(function (e) {
            MessageBox.error("Could not add grid column: " + (e.message || "Unknown error"));
          });
      },

      _updateGridColumn: function (oCtx, oPayload, aOpts) {
        Object.keys(oPayload).forEach(function (sKey) {
          if (sKey === "column_name") { return; } // key field, not patchable
          oCtx.setProperty(sKey, oPayload[sKey]);
        });

        var oModel = this.getOwnerComponent().getModel();
        oModel.submitBatch("gridColumnsUpdate")
          .then(function () {
            return this._saveGridColOptions(this._gridFieldId(), oCtx.getProperty("column_name"), aOpts);
          }.bind(this))
          .then(function () {
            MessageToast.show("Grid column updated.");
          }.bind(this))
          .catch(function (e) {
            MessageBox.error("Could not update grid column: " + (e.message || "Unknown error"));
          });
      },

      onDeleteGridColumn: function (oEvent) {
        // The row's own context from the table's live binding — not a
        // freshly built bindContext() — is what the model actually
        // tracks and can delete (same note as onDeleteUser above).
        var oRowCtx = oEvent.getSource().getBindingContext();
        var sName = oRowCtx.getProperty("column_name");

        MessageBox.confirm("Delete grid column \"" + sName + "\"?", {
          onClose: function (sAction) {
            if (sAction !== MessageBox.Action.OK) { return; }
            oRowCtx.delete("$auto")
              .then(function () {
                return this._saveGridColOptions(this._gridFieldId(), sName, []);
              }.bind(this))
              .then(function () {
                MessageToast.show("Grid column deleted.");
                this._loadGridColumnCount();
              }.bind(this))
              .catch(function (e) {
                MessageBox.error("Delete failed: " + (e.message || "Unknown error"));
              }.bind(this));
          }.bind(this)
        });
      },

      // ── Navigation ───────────────────────────────────────────────

      onNavBack: function () {
        var oHistory = sap.ui.core.routing.History.getInstance();
        if (oHistory.getPreviousHash() !== undefined) {
            window.history.go(-1);
        } else {
            this.getOwnerComponent().getRouter().navTo("fieldMaster");
        }
      },

      onNavHome: function () {
        this.getOwnerComponent().getRouter().navTo("masterDataTypes");
      },
    });
  },
);