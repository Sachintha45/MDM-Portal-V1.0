sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "mdm/portal/controller/AssignFieldsHelper",
    "mdm/portal/controller/FieldAssignmentEditHelper",
    "mdm/portal/util/TechnicalName",
    "mdm/portal/util/ChangeHistory",
    "sap/ui/core/Fragment"
], function (
    Controller, JSONModel, Filter, FilterOperator, Sorter,
    MessageToast, MessageBox, AssignFieldsHelper, FieldAssignmentEditHelper, TechnicalName, ChangeHistory, Fragment
) {
    "use strict";

    // BP type → its Reference Data Table, found by its table name in the DB (backend_table:
    // T077D / T077K / TB001), not by table ID, because the IDs differ per system.
    var BP_GROUP_SOURCE = {
        CUSTOMER: { field: "KTOKD", sapTable: "T077D", label: "Customer Account Group" },
        VENDOR  : { field: "KTOKK", sapTable: "T077K", label: "Vendor Account Group" },
        // the Technical Name: the S/4HANA grouping itself
        GROUPING: { field: "BU_GROUP", sapTable: "TB001", label: "Grouping" }
        // BP: a plain business partner grouping, no customer / vendor account group list
    };
    // BP Type radio buttons, in their order on the screen
    var BP_TYPES = ["CUSTOMER", "VENDOR", "BP"];
    var BP_TYPE_TEXT = { CUSTOMER: "Customer", VENDOR: "Vendor", BP: "BP" };

    return Controller.extend("mdm.portal.controller.AccountGroupDetail", Object.assign({}, AssignFieldsHelper, FieldAssignmentEditHelper, {

        onInit: function () {
            ChangeHistory.setupModel(this.getView());
            this._oViewModel = new JSONModel({
                busy       : false,
                isNew      : false,
                editMode   : false,
                isDirty    : false,
                selectedTab: "general",
                fieldCount : "0",
                // which account groups the grouping has: Customer -> customer, Vendor -> vendor, BP -> both
                bpType     : "CUSTOMER"
            });
            this.getView().setModel(this._oViewModel, "view");
            this.getView().setModel(new JSONModel({ items: [] }), "assigned");
            this._aPendingFields = [];

            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("accountGroupDetail").attachPatternMatched(this._onRouteMatched, this);
        },

        _onRouteMatched: function (oEvent) {
            this._pGroupDesc = null; this._loadGroupDesc();   // section names for the Source Section column
            var sRaw = decodeURIComponent(oEvent.getParameter("arguments").accountGroupId);
            var sId = (sRaw === "NEW") ? sRaw : sRaw.toUpperCase();
            this._oRouteArgs = oEvent.getParameter("arguments");
            this._oViewModel.setProperty("/isDirty", false);
            this._oViewModel.setProperty("/editMode", false);
            this._oViewModel.setProperty("/selectedTab", "general");
            this.byId("detailTabs").setSelectedKey("general");
            this.getView().getModel("assigned").setProperty("/items", []);
            this._aPendingFields = [];
            this._oViewModel.setProperty("/fieldCount", "0");
            this._mBpGroups = {};          // read the reference data again on every visit
            this._mSavedAg = {};          // CUSTOMER / VENDOR -> account group as stored
            this._setAgState("CUSTOMER", "");
            this._setAgState("VENDOR", "");
            this._setAgState("GROUPING", "");

            if (sId === "NEW") {
                // the type of a new grouping comes from the list it was created from; after a
                // browser reload it is not known any more: back to the list to start again
                if (BP_TYPES.indexOf(this.getOwnerComponent()._sNewBpGroupingType) < 0) {
                    this.getOwnerComponent().getRouter().navTo("accountGroups", {}, true);
                    return;
                }
                this._createNew();
            } else {
                this._bindGroup(sId);
            }
        },

        _bindGroup: function (sId) {
            this._oViewModel.setProperty("/isNew", false);
            this._oViewModel.setProperty("/busy",  true);

            var sPath = "/AccountGroups('" + sId + "')";
            this.getView().bindObject({
                path      : sPath,
                parameters: {
                    $select        : "account_group_id,technical_name,customer_account_group,customer_ag_description,vendor_account_group,vendor_ag_description,description,type,number_range_id,assignment_mode,one_time,active",
                    $$updateGroupId: "accountGroupUpdate"
                },
                events    : {
                    dataReceived: function (oEvt) {
                        this._oViewModel.setProperty("/busy", false);
                        var oError = oEvt.getParameter("error");
                        if (oError) {
                            MessageBox.error("Could not load account group: " + (oError.message || "Unknown error"));
                            return;
                        }
                        var oCtx = this.getView().getBindingContext();
                        if (!oCtx) {
                            MessageToast.show("Account group not found");
                            this.onNavBack();
                            return;
                        }
                        oCtx.requestObject().then(function (oData) {
                            if (!oData) { return; }
                            this._refreshHeader(oData);
                            this._setTypeRadio(oData.type);
                            this._rememberSaved(oData);
                            this._setNumberAssignmentRadio(oData.assignment_mode);
                            // Load the field-assignment count eagerly, right when
                            // the record loads — not lazily on tab-select — so the
                            // "Additional Fields" badge is correct immediately.
                            this._loadFields();
                        }.bind(this));
                    }.bind(this)
                }
            });
        },

        _createNew: function () {
            this._oViewModel.setProperty("/isNew", true);
            this._oViewModel.setProperty("/editMode", true);
            this._oViewModel.setProperty("/busy",  false);

            var oModel = this.getOwnerComponent().getModel();
            // the BP type chosen on the list (Customer / Vendor / BP)
            var sNewType = BP_TYPES.indexOf(this.getOwnerComponent()._sNewBpGroupingType) > -1
                ? this.getOwnerComponent()._sNewBpGroupingType : "CUSTOMER";
            var oListBinding = oModel.bindList("/AccountGroups", null, [], [], {
                $$updateGroupId: "accountGroupUpdate"
            });
            var oContext = oListBinding.create({
                technical_name  : "",
                customer_account_group : null,
                customer_ag_description: null,
                vendor_account_group   : null,
                vendor_ag_description  : null,
                description     : "",
                type            : sNewType,
                number_range_id : "01",
                assignment_mode : "INTERNAL",
                one_time        : false,
                active          : true
            });
            this._oCreateListBinding = oListBinding;
            // Drop the previous record's object binding, otherwise it overrides
            // setBindingContext and the form shows the old record's data.
            this.getView().unbindObject();
            this.getView().setBindingContext(oContext);
            this._setTypeRadio(sNewType);
            this._setNumberAssignmentRadio("INTERNAL");
            this._refreshHeader({ account_group_id: "", description: "", type: sNewType, active: true });
        },

        // RadioButtonGroup has no selectedKey: index 0 = INTERNAL, 1 = EXTERNAL
        _setNumberAssignmentRadio: function (sMode) {
            var oGroup = this.byId("rbgNumberAssignment");
            if (oGroup) { oGroup.setSelectedIndex(sMode === "EXTERNAL" ? 1 : 0); }
        },

        _setTypeRadio: function (sType) {
            var oGroup = this.byId("typeGroup");
            if (oGroup) { oGroup.setSelectedIndex(Math.max(0, BP_TYPES.indexOf(sType))); }
            this._oViewModel.setProperty("/bpType", BP_TYPES.indexOf(sType) > -1 ? sType : "CUSTOMER");
        },

        _refreshHeader: function (oData) {
            var sId   = oData.account_group_id || "";
            var sDesc = oData.description || "";
            var sTitle = sId ? (sId + (sDesc ? " \u2014 " + sDesc : "")) : "New Grouping";

            var oTitle = this.byId("pageTitle");
            if (oTitle) { oTitle.setText(sTitle); }

            var oBreadcrumb = this.byId("pageBreadcrumb");
            if (oBreadcrumb) { oBreadcrumb.setCurrentLocationText(sId || "New Grouping"); }

            var sType  = BP_TYPE_TEXT[oData.type] || "Customer";
            var sRange = (oData.assignment_mode === "EXTERNAL")
                ? "External number assignment"
                : "Internal number assignment";

            var oSubtitle = this.byId("pageSubtitle");
            if (oSubtitle) { oSubtitle.setText(sType + " Grouping \u00b7 " + sRange); }

            var bActive = this._truthy(oData.active);
            var oStatus = this.byId("attrStatus");
            if (oStatus) {
                oStatus.setText(bActive ? "Active" : "Inactive");
                oStatus.setState(bActive ? "Success" : "Error");
            }

            var oAttrType = this.byId("attrType");
            if (oAttrType) { oAttrType.setText(sType); }
        },

        _truthy: function (v) {
            if (typeof v === "string") {
                var s = v.trim().toLowerCase();
                return (s === "yes" || s === "true" || s === "1" || s === "active" || s === "x");
            }
            return v === true || v === 1;
        },

        // ── Field status formatters ──────────────────────────────────
        formatStatusText: function (sStatus) {
            if (sStatus === "REQUIRED") { return "Required"; }
            if (sStatus === "OPTIONAL") { return "Optional"; }
            if (sStatus === "SUPPRESS") { return "Suppress"; }
            return sStatus || "—";
        },
        formatStatusState: function (sStatus) {
            if (sStatus === "REQUIRED") { return "Warning"; }
            if (sStatus === "OPTIONAL") { return "Information"; }
            return "None";
        },

        onFieldChange: function () { this._oViewModel.setProperty("/isDirty", true); },
        onTypeChange:  function () { this._oViewModel.setProperty("/isDirty", true); },

        // ── Customer / Vendor Account Group search helps ─────────────
        // Customer Account Group: T077D (KTOKD); Vendor Account Group: T077K (KTOKK).
        // Either or both is filled; each one's description is filled in from the table.
        // The list the Technical Name is picked from: on a Customer grouping it is the
        // Customer Account Group (T077D), on a Vendor grouping the Vendor Account Group
        // (T077K), on a BP grouping the S/4HANA grouping (TB001).
        _techKind: function () {
            var sType = this._oViewModel.getProperty("/bpType");
            return sType === "CUSTOMER" || sType === "VENDOR" ? sType : "GROUPING";
        },
        // The values as stored: an unchanged one is not checked against its list again.
        // The Technical Name is stored under the list it is picked from.
        _rememberSaved: function (oData) {
            this._mSavedAg = { CUSTOMER: oData.customer_account_group || "", VENDOR: oData.vendor_account_group || "" };
            this._mSavedAg[this._techKind()] = oData.technical_name || "";
        },
        _agInput: function (sKind) {
            if (sKind === this._techKind()) { return this.byId("inTechnicalName"); }
            return this.byId(sKind === "VENDOR" ? "inVendAg" : "inCustAg");
        },
        _agKind: function (oInput) {
            if (oInput === this.byId("inTechnicalName")) { return this._techKind(); }
            return oInput === this.byId("inVendAg") ? "VENDOR" : "CUSTOMER";
        },

        _setAgState: function (sKind, sError) {
            var oInput = this._agInput(sKind);
            oInput.setValueState(sError ? "Error" : "None");
            oInput.setValueStateText(sError || "");
        },

        // The description of one account group, and the grouping's own description
        // (shown in lists and in Create BP): the customer one, else the vendor one.
        _setAgDescription: function (sKind, sText) {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            // BP grouping: the BP Group (TB001) description is the grouping's description
            if (sKind === "GROUPING") {
                if ((oCtx.getProperty("description") || "") !== (sText || "").slice(0, 100)) {
                    oCtx.setProperty("description", (sText || "").slice(0, 100));
                }
                return;
            }
            oCtx.setProperty(sKind === "VENDOR" ? "vendor_ag_description" : "customer_ag_description", sText || "");
            if (this._oViewModel.getProperty("/bpType") === "BP") { return; }   // its own BP Group Description stays
            var sDesc = oCtx.getProperty("customer_ag_description") || oCtx.getProperty("vendor_ag_description") || "";
            if ((oCtx.getProperty("description") || "") !== sDesc.slice(0, 100)) {
                oCtx.setProperty("description", sDesc.slice(0, 100));
            }
        },

        // Active account groups of a BP type: Promise<[{code, text}]>, or null when
        // no reference data table holds them.
        _loadBpGroups: function (sType) {
            if (this._fromGroupings(sType)) { return this._loadGroupingsOfType(sType); }
            if (this._mBpGroups[sType]) { return this._mBpGroups[sType]; }
            var oSource = BP_GROUP_SOURCE[sType];
            if (!oSource) { return Promise.resolve(null); }   // BP: no list, the value is not checked
            var oModel  = this.getOwnerComponent().getModel();
            var aPos    = [1, 2, 3, 4, 5];
            var fnActive = function () { return new Filter("is_active", FilterOperator.EQ, true); };

            var pList = oModel.bindList("/ValueTables", null, [new Sorter("value_table_id")], [fnActive()], {
                $$groupId: "$direct",
                $select  : "value_table_id,backend_table," + aPos.map(function (i) { return "field" + i + "_tech_name"; }).join(",")
            }).requestContexts(0, Infinity).then(function (aCtx) {
                // Only the reference table of the S/4 table itself (T077D / T077K / TB001):
                // another table that merely has a KTOKD / KTOKK / BU_GROUP column is not used.
                // The code is its KTOKD / KTOKK / BU_GROUP column, else its first field.
                var oHit = null;
                aCtx.forEach(function (c) {
                    if (oHit) { return; }
                    if (String(c.getProperty("backend_table") || "").trim().toUpperCase() !== oSource.sapTable) { return; }
                    var iPos = aPos.filter(function (i) {
                        return String(c.getProperty("field" + i + "_tech_name") || "").toUpperCase() === oSource.field;
                    })[0];
                    oHit = { id: c.getProperty("value_table_id"), pos: iPos || 1 };
                });
                if (!oHit) { return null; }
                var sField = "field" + oHit.pos;
                return oModel.bindList("/ValueTableEntries", null, [new Sorter(sField)], [
                    new Filter("value_table_value_table_id", FilterOperator.EQ, oHit.id), fnActive()
                ], { $$groupId: "$direct", $select: "ID," + sField + ",text" }).requestContexts(0, Infinity).then(function (aRows) {
                    var mSeen = {};
                    return aRows.map(function (c) {
                        return { code: String(c.getProperty(sField) || ""), text: c.getProperty("text") || "" };
                    }).filter(function (o) {
                        if (!o.code || mSeen[o.code]) { return false; }
                        mSeen[o.code] = true;
                        return true;
                    });
                });
            });
            this._mBpGroups[sType] = pList;
            pList.catch(function () { delete this._mBpGroups[sType]; }.bind(this));   // try again next time
            return pList;
        },

        // On a BP grouping the Customer / Vendor Account Group is picked from the groupings
        // already created under Grouping > Customer / Vendor, not from T077D / T077K.
        _fromGroupings: function (sType) {
            return this._oViewModel.getProperty("/bpType") === "BP" && (sType === "CUSTOMER" || sType === "VENDOR");
        },

        // The Customer (or Vendor) groupings: Promise<[{code, text}]>, code = their account group
        // (technical_name), text = its description. Read on every use, so a grouping just created is there.
        _loadGroupingsOfType: function (sType) {
            var sDescPath = sType === "VENDOR" ? "vendor_ag_description" : "customer_ag_description";
            return this.getOwnerComponent().getModel().bindList("/AccountGroups", null, [new Sorter("technical_name")],
                [new Filter("type", FilterOperator.EQ, sType)],
                { $$groupId: "$direct", $select: "account_group_id,technical_name,description," + sDescPath }
            ).requestContexts(0, Infinity).then(function (aCtx) {
                var mSeen = {};
                return aCtx.map(function (c) {
                    return {
                        code: String(c.getProperty("technical_name") || ""),
                        text: c.getProperty(sDescPath) || c.getProperty("description") || ""
                    };
                }).filter(function (o) {
                    if (!o.code || mSeen[o.code]) { return false; }
                    mSeen[o.code] = true;
                    return true;
                });
            });
        },

        // Checks a typed value: Promise<{code, text}> of the maintained entry (text null when
        // there is no list to take it from), rejected when it is not in the list.
        // Without a reference data table there is nothing to check against.
        _checkBpGroup: function (sValue, sType) {
            if (!sValue) { return Promise.resolve({ code: "", text: "" }); }
            return this._loadBpGroups(sType).then(function (aItems) {
                if (!aItems) { return { code: sValue.toUpperCase(), text: null }; }
                var oHit = aItems.filter(function (o) { return o.code.toLowerCase() === sValue.toLowerCase(); })[0];
                if (oHit) { return oHit; }
                if (this._fromGroupings(sType)) {
                    throw new Error("\"" + sValue + "\" is not a " + BP_GROUP_SOURCE[sType].label + " created under Grouping \u203a " +
                        (sType === "VENDOR" ? "Vendor" : "Customer") + ". Use the search icon to pick one.");
                }
                throw new Error("\"" + sValue + "\" is not maintained as a " + BP_GROUP_SOURCE[sType].label +
                    " in the reference data. Use the search icon to pick a valid value.");
            }.bind(this));
        },

        onAgLiveChange: function (oEvent) {
            this._setAgState(this._agKind(oEvent.getSource()), "");
            this.onFieldChange();
        },

        onAgChange: function (oEvent) {
            var oInput = oEvent.getSource();
            var sKind  = this._agKind(oInput);
            var sValue = oInput.getValue().trim();
            var fnStillSame = function () { return oInput.getValue().trim() === sValue; };
            this._checkBpGroup(sValue, sKind).then(function (oHit) {
                if (!fnStillSame()) { return; }
                if (oInput.getValue() !== oHit.code) { oInput.setValue(oHit.code); }
                this._setAgState(sKind, "");
                if (oHit.text !== null) { this._setAgDescription(sKind, oHit.text); }
            }.bind(this)).catch(function (oErr) {
                if (!fnStillSame()) { return; }
                this._setAgState(sKind, oErr.message);
                this._setAgDescription(sKind, "");   // not a maintained account group: no description
            }.bind(this));
        },

        onAgHelp: function (oEvent) {
            var oInput  = oEvent.getSource();
            var sKind   = this._agKind(oInput);
            var oSource = BP_GROUP_SOURCE[sKind];
            this._oAgHelpInput = oInput;
            this._loadBpGroups(sKind).then(function (aItems) {
                if (aItems && !aItems.length && this._fromGroupings(sKind)) {
                    MessageBox.information("No " + oSource.label + " has been created yet. Create it first under " +
                        "Master Data Settings \u203a Business Partner \u203a Grouping \u203a " + (sKind === "VENDOR" ? "Vendor" : "Customer") + ".");
                    return null;
                }
                if (!aItems) {
                    MessageBox.information("No reference data table with the " + oSource.label + " values was found.\n\n" +
                        "Maintain an active Reference Data Table with the table name " + oSource.sapTable + ".");
                    return null;
                }
                if (!this._pBpGroupDialog) {
                    this._pBpGroupDialog = Fragment.load({
                        id: this.getView().getId(), name: "mdm.portal.view.Fragment.FieldvhDialog", controller: this
                    }).then(function (oDialog) {
                        var oHelpModel = new JSONModel({});
                        oHelpModel.setSizeLimit(10000);
                        oDialog.setModel(oHelpModel, "fieldVH");
                        this.getView().addDependent(oDialog);
                        return oDialog;
                    }.bind(this));
                }
                return this._pBpGroupDialog.then(function (oDialog) {
                    oDialog.getModel("fieldVH").setData({
                        title: oSource.label, keyLabel: sKind === "GROUPING" ? "Grouping" : "Account Group", descLabel: "Description",
                        showDesc: true, busy: false, items: aItems, allItems: aItems
                    });
                    this.byId("fieldVHSearch").setValue("");
                    oDialog.open();
                }.bind(this));
            }.bind(this)).catch(function (oErr) {
                MessageBox.error("Could not load the " + oSource.label + " values: " + ((oErr && oErr.message) || "Unknown error"));
            });
        },

        onFieldVHSearch: function (oEvent) {
            var sQuery = (oEvent.getParameter("newValue") || "").trim().toLowerCase();
            var oHelpModel = this.byId("dlgFieldVH").getModel("fieldVH");
            oHelpModel.setProperty("/items", oHelpModel.getProperty("/allItems").filter(function (o) {
                return o.code.toLowerCase().indexOf(sQuery) > -1 || o.text.toLowerCase().indexOf(sQuery) > -1;
            }));
        },

        onFieldVHSelect: function (oEvent) {
            var oPicked = oEvent.getSource().getBindingContext("fieldVH").getObject();
            var oInput  = this._oAgHelpInput || this.byId("inCustAg");
            var sKind   = this._agKind(oInput);
            oInput.setValue(oPicked.code);
            this._setAgDescription(sKind, oPicked.text);
            this._setAgState(sKind, "");
            this.onFieldChange();
            this.byId("dlgFieldVH").close();
        },

        onFieldVHCancel: function () { this.byId("dlgFieldVH").close(); },

        // ── Tab select ───────────────────────────────────────────────
        onTabSelect: function (oEvent) {
            var sKey = oEvent.getParameter("key");
            this._oViewModel.setProperty("/selectedTab", sKey);
            if (sKey === "fields") { this._loadFields(); }
            if (sKey === "history") { ChangeHistory.load(this.getView()); }
        },

        _groupId: function () {
            var oCtx = this.getView().getBindingContext();
            return oCtx ? oCtx.getProperty("account_group_id") : null;
        },

        // ── Additional Fields tab ────────────────────────────────────
        // Section (field group) descriptions, read once, for the Source Section column.
        _loadGroupDesc: function () {
            if (!this._pGroupDesc) {
                this._mGroupDesc = {};
                this._pGroupDesc = this.getOwnerComponent().getModel()
                    .bindList("/FieldGroups", null, null, null, { $select: "group_id,description" })
                    .requestContexts(0, Infinity).then(function (aCtx) {
                        aCtx.forEach(function (c) {
                            this._mGroupDesc[c.getProperty("group_id")] = c.getProperty("description") || "";
                        }.bind(this));
                    }.bind(this)).catch(function () { /* fall back to the section IDs */ });
            }
            return this._pGroupDesc;
        },
        // "Main ▸ Sub" with section descriptions (ID when a section has none); "—" when no section.
        _groupPath: function (sMain, sSub) {
            var m = this._mGroupDesc || {};
            var fnText = function (s) { return m[s] || s; };
            return ((sMain ? fnText(sMain) : "") +
                (sSub && sSub !== sMain ? " ▸ " + fnText(sSub) : "")) || "—";
        },

        _loadFields: function () {
            if (this._oViewModel.getProperty("/isNew")) { return; }
            var sId = this._groupId();
            if (!sId) { return; }
            var oModel = this.getOwnerComponent().getModel();

            // Build the set of fields that also exist on any BP role, to flag
            // "Overrides BP Role?".
            var pRoleFields = oModel.bindList("/BPRoleFields", null, null, null, {
                $select: "field_field_id"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var oSet = {};
                aCtx.forEach(function (c) { oSet[c.getProperty("field_field_id")] = true; });
                return oSet;
            }).catch(function () { return {}; });

            Promise.all([pRoleFields, this._loadGroupDesc()]).then(function (aRes) {
                var oRoleFieldSet = aRes[0];
                return oModel.bindList("/AccountGroupFields", null, [new Sorter("sequence")], [
                    new Filter("account_group_account_group_id", FilterOperator.EQ, sId)
                ], {
                    $expand: "field($select=field_id,technical_name,description,data_type,main_group_group_id,sub_group_group_id)",
                    $select: "account_group_account_group_id,field_field_id,field_status,sequence"
                }).requestContexts(0, Infinity).then(function (aCtx) {
                    var aItems = aCtx.map(function (c) {
                        var sMain = c.getProperty("field/main_group_group_id") || "";
                        var sSub  = c.getProperty("field/sub_group_group_id") || "";
                        var sFid  = c.getProperty("field_field_id");
                        return {
                            field_id    : sFid,
                            technical_name: c.getProperty("field/technical_name") || "",
                            description : c.getProperty("field/description") || "",
                            group_path  : this._groupPath(sMain, sSub),
                            field_status: c.getProperty("field_status"),
                            sequence    : c.getProperty("sequence"),
                            overrides   : !!oRoleFieldSet[sFid]
                        };
                    }.bind(this));
                    this.getView().getModel("assigned").setProperty("/items", aItems);
                    this._oViewModel.setProperty("/fieldCount", String(aItems.length));
                }.bind(this));
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load assigned fields: " + e.message);
            });
        },

        // ── Row navigation ───────────────────────────────────────────
        onEdit: function () { this._oViewModel.setProperty("/editMode", true); },

        onFieldRowPress: function (oEvent) {
            if (!this._oViewModel.getProperty("/editMode")) { return; }   // read-only until Edit is pressed
            var oRowData = oEvent.getSource().getBindingContext("assigned").getObject();
            if (this._oViewModel.getProperty("/isNew")) {
                this._openFieldAssignmentEdit({
                    stageOnly   : true,
                    pendingRow  : oRowData,
                    showReadOnly: false,
                    onDone      : this._refreshAssignedFromPending.bind(this),
                    onRemove    : this._removeStagedField.bind(this, oRowData)
                });
                return;
            }
            this._openFieldAssignmentEdit({
                collection   : "/AccountGroupFields",
                fkName       : "account_group_account_group_id",
                fkValue      : this._groupId(),
                fieldId      : oRowData.field_id,
                updateGroupId: "accountGroupUpdate",
                showReadOnly : false,
                onDone       : this._loadFields.bind(this)
            });
        },

        onRemoveField: function (oEvent) {
            var oRowCtx  = oEvent.getSource().getBindingContext("assigned");
            var oRowData = oRowCtx.getObject();
            var sFieldId = oRowData.field_id;
            var sDesc    = oRowData.description;
            var sGroupId = this._groupId();
            var bIsNew   = this._oViewModel.getProperty("/isNew");

            MessageBox.confirm(
                "Remove field \"" + sFieldId + " \u2014 " + sDesc + "\" from this account group?", {
                title  : "Confirm Removal",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    if (bIsNew) { this._removeStagedField(oRowData); return; }

                    var oModel = this.getOwnerComponent().getModel();
                    var oFilter = new Filter({
                        filters: [
                            new Filter("account_group_account_group_id", FilterOperator.EQ, sGroupId),
                            new Filter("field_field_id", FilterOperator.EQ, sFieldId)
                        ],
                        and: true
                    });
                    oModel.bindList("/AccountGroupFields", null, null, [oFilter])
                        .requestContexts(0, 1)
                        .then(function (aCtx) {
                            if (!aCtx || !aCtx.length) {
                                MessageToast.show("Row not found \u2014 already removed?");
                                this._loadFields();
                                return;
                            }
                            return aCtx[0].delete("$auto").then(function () {
                                MessageToast.show("Field removed.");
                                this._loadFields();
                            }.bind(this));
                        }.bind(this))
                        .catch(function (e) {
                            MessageBox.error("Could not remove field: " + (e && e.message || "Unknown error"));
                        });
                }.bind(this)
            });
        },

        onAssignFields: function () {
            var aItems = this.getView().getModel("assigned").getProperty("/items") || [];
            var iMaxSeq = aItems.reduce(function (m, o) {
                return Math.max(m, parseInt(o.sequence, 10) || 0);
            }, 0);

            if (this._oViewModel.getProperty("/isNew")) {
                this._openAssignFields({
                    collection   : "/AccountGroupFields",
                    stageOnly    : true,
                    dialogTitle  : "Assign Fields",
                    includeStatus: true,
                    assignedIds  : aItems.map(function (o) { return o.field_id; }),
                    maxSequence  : iMaxSeq,
                    onDone       : this._addStagedFields.bind(this)
                });
                return;
            }
            this._openAssignFields({
                collection   : "/AccountGroupFields",
                dialogTitle  : "Assign Fields",
                includeStatus: true,
                fkName       : "account_group_account_group_id",
                fkValue      : this._groupId(),
                updateGroupId: "accountGroupUpdate",
                assignedIds  : aItems.map(function (o) { return o.field_id; }),
                maxSequence  : iMaxSeq,
                onDone       : this._loadFields.bind(this)
            });
        },

        // ── Staged mode (new / copied, unsaved account group) ────────
        _addStagedFields: function (aNewRows) {
            var aMapped = aNewRows.map(function (o) {
                var sSub  = o.sub_group || "";
                var sMain = o.main_group || "";
                return {
                    field_id    : o.field_id,
                    technical_name: o.technical_name || "",
                    description : o.description || "",
                    group_path  : this._groupPath(sMain, sSub),
                    field_status: o.field_status,
                    sequence    : o.sequence,
                    overrides   : false
                };
            }.bind(this));
            this._aPendingFields = (this._aPendingFields || []).concat(aMapped);
            this._refreshAssignedFromPending();
            this._oViewModel.setProperty("/isDirty", true);
            MessageToast.show(aNewRows.length + " field(s) added \u2014 they'll be saved with the account group.");
        },

        _refreshAssignedFromPending: function () {
            var a = (this._aPendingFields || []).slice();
            this.getView().getModel("assigned").setProperty("/items", a);
            this._oViewModel.setProperty("/fieldCount", String(a.length));
        },

        _removeStagedField: function (oRowData) {
            this._aPendingFields = (this._aPendingFields || []).filter(function (o) {
                return o.field_id !== oRowData.field_id;
            });
            this._refreshAssignedFromPending();
            MessageToast.show("Field removed.");
        },

        _persistPendingFields: function (sGroupId) {
            var aPending = this._aPendingFields || [];
            if (!aPending.length) { return Promise.resolve(); }
            var oModel = this.getOwnerComponent().getModel();
            var oLB = oModel.bindList("/AccountGroupFields", null, [], [], {
                $$updateGroupId: "accountGroupFieldsCreate"
            });
            aPending.forEach(function (o) {
                oLB.create({
                    account_group_account_group_id: sGroupId,
                    field_field_id                : o.field_id,
                    field_status                  : o.field_status,
                    sequence                      : o.sequence
                });
            });
            return oModel.submitBatch("accountGroupFieldsCreate");
        },

        // ── Save ─────────────────────────────────────────────────────
        onSave: function () {
            var sTechName = this.byId("inTechnicalName").getValue().trim().toUpperCase();
            var sType = BP_TYPES[this.byId("typeGroup").getSelectedIndex()] || "CUSTOMER";
            var sTechKind = this._techKind();
            var sTechLabel = sType === "CUSTOMER" ? "Customer Account Group"
                : sType === "VENDOR" ? "Vendor Account Group" : "BP Group";
            // Customer grouping: its technical name is the customer account group (no vendor
            // one); Vendor grouping: the vendor account group (no customer one); BP: both fields
            var sCustAg = sType === "CUSTOMER" ? sTechName : sType === "VENDOR" ? "" : this.byId("inCustAg").getValue().trim();
            var sVendAg = sType === "VENDOR" ? sTechName : sType === "CUSTOMER" ? "" : this.byId("inVendAg").getValue().trim();
            var sMode = this.byId("rbgNumberAssignment").getSelectedIndex() === 1 ? "EXTERNAL" : "INTERNAL";

            var bIsNew = this._oViewModel.getProperty("/isNew");

            if (!sTechName) { MessageBox.error(sTechLabel + " is required."); return; }
            if (!/^[A-Z0-9_]+$/.test(sTechName)) {
                MessageBox.error(sTechLabel + " must be uppercase letters, numbers, and underscores only.");
                return;
            }
            if (!sCustAg && !sVendAg) {
                MessageBox.error("Fill the Customer Account Group, the Vendor Account Group or both.");
                return;
            }

            this._oViewModel.setProperty("/busy", true);
            var oCtx = this.getView().getBindingContext();
            TechnicalName.exists(this.getOwnerComponent().getModel(), "AccountGroups", sTechName,
                "account_group_id", oCtx && oCtx.getProperty("account_group_id")
            ).then(function (bExists) {
                if (bExists) {
                    throw new Error(sTechLabel + " \"" + sTechName + "\" is already used by another grouping.");
                }
                // an unchanged value stays valid even if its reference entry was deactivated
                var fnCheck = function (sKind, sValue) {
                    if (sValue === (this._mSavedAg[sKind] || "")) { return Promise.resolve(sValue); }
                    return this._checkBpGroup(sValue, sKind).then(function (oHit) {
                        if (oHit.text !== null) { this._setAgDescription(sKind, oHit.text); }
                        return oHit.code;
                    }.bind(this));
                }.bind(this);
                // the Technical Name against its own list (Customer: T077D, Vendor: T077K, BP: TB001);
                // on a BP grouping also the two account groups
                return Promise.all([
                    fnCheck(sTechKind, sTechName),
                    sType === "BP" ? fnCheck("CUSTOMER", sCustAg) : null,
                    sType === "BP" ? fnCheck("VENDOR", sVendAg) : null
                ]);
            }.bind(this)).then(function (aCodes) {
                var sCode = aCodes[0] || sTechName;
                this._submitAccountGroup(bIsNew, sCode,
                    sType === "CUSTOMER" ? sCode : sType === "BP" ? aCodes[1] : "",
                    sType === "VENDOR" ? sCode : sType === "BP" ? aCodes[2] : "",
                    sType, sMode);
            }.bind(this)).catch(function (oErr) {
                this._oViewModel.setProperty("/busy", false);
                MessageBox.error("Save failed: " + ((oErr && oErr.message) || "Unknown error"));
            }.bind(this));
        },

        _submitAccountGroup: function (bIsNew, sTechName, sCustAg, sVendAg, sType, sMode) {
            var oCtx = this.getView().getBindingContext();

            if (oCtx) {
                // account_group_id is generated by the server on create
                if (oCtx.getProperty("technical_name") !== sTechName) {
                    oCtx.setProperty("technical_name", sTechName);
                }
                if ((oCtx.getProperty("customer_account_group") || "") !== sCustAg) {
                    oCtx.setProperty("customer_account_group", sCustAg || null);
                }
                if ((oCtx.getProperty("vendor_account_group") || "") !== sVendAg) {
                    oCtx.setProperty("vendor_account_group", sVendAg || null);
                }
                if (!sCustAg) { this._setAgDescription("CUSTOMER", ""); }
                if (!sVendAg) { this._setAgDescription("VENDOR", ""); }
                oCtx.setProperty("type", sType);
                oCtx.setProperty("assignment_mode", sMode);
                oCtx.setProperty("number_range_id", sMode === "EXTERNAL" ? "02" : "01");
            }

            var oModel = this.getOwnerComponent().getModel();
            oModel.submitBatch("accountGroupUpdate")
                .then(function () {
                    if (bIsNew && oCtx && typeof oCtx.created === "function") {
                        var pCreated = oCtx.created();
                        if (pCreated && typeof pCreated.then === "function") {
                            return pCreated.then(function () { return true; });
                        }
                        return true;
                    }
                    return false;
                })
                .then(function (bWasCreated) {
                    if (bWasCreated && this._aPendingFields && this._aPendingFields.length) {
                        return this._persistPendingFields(oCtx.getProperty("account_group_id"))
                            .then(function () { return { created: true, failed: false }; })
                            .catch(function (oErr) { return { created: true, failed: true, err: oErr }; });
                    }
                    return { created: bWasCreated, failed: false };
                }.bind(this))
                .then(function (oRes) {
                    this._oViewModel.setProperty("/busy",    false);
                    this._oViewModel.setProperty("/isDirty", false);
                    this._aPendingFields = [];

                    if (oRes.created && oRes.failed) {
                        this._oCreateListBinding = null;
                        this._oViewModel.setProperty("/isNew", false);
                        this._loadFields();
                        MessageBox.warning("Account group saved, but the field assignments could not be saved: " +
                            ((oRes.err && oRes.err.message) || "Unknown error") + "\n\nPlease re-add them below.");
                        return;
                    }

                    MessageToast.show(oRes.created ? "Account group and its fields saved successfully."
                                                   : "Account group saved successfully.");
                    if (oRes.created) {
                        this._oCreateListBinding = null;
                        this._oViewModel.setProperty("/leaveOk", true);   // saved: leave without asking
                        setTimeout(this.onNavBack.bind(this), 300);
                    } else if (oCtx) {
                        this._oViewModel.setProperty("/editMode", false);
                        oCtx.requestObject().then(function (oData) {
                            if (oData) {
                                this._refreshHeader(oData);
                                this._rememberSaved(oData);
                            }
                        }.bind(this));
                    }
                }.bind(this))
                .catch(function (oErr) {
                    this._oViewModel.setProperty("/busy", false);
                    MessageBox.error("Save failed: " + (oErr.message || "Unknown error"));
                }.bind(this));
        },

        onCancel: function () {
            // new record: going back to the list asks "discard?" once (util/LeaveGuard)
            if (this._oViewModel.getProperty("/isNew")) { this.onNavBack(); return; }
            var fnGoBack = function () {
                this.getOwnerComponent().getModel().resetChanges("accountGroupUpdate");
                this._oViewModel.setProperty("/isDirty", false);
                this._aPendingFields = [];
                if (this._oViewModel.getProperty("/isNew")) { this.onNavBack(); return; }
                // existing record: discard the changes and go back to the read-only view
                var oArgs = this._oRouteArgs;
                this._onRouteMatched({ getParameter: function () { return oArgs; } });
            }.bind(this);
            if (this._oViewModel.getProperty("/isDirty")) {
                MessageBox.confirm("Discard unsaved changes?", {
                    onClose: function (sAction) { if (sAction === MessageBox.Action.OK) { fnGoBack(); } }
                });
            } else {
                fnGoBack();
            }
        },

        onCopy: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { MessageToast.show("No account group selected to copy."); return; }
            this.getOwnerComponent().getModel().resetChanges("accountGroupUpdate");
            oCtx.requestObject().then(function (oData) {
                var oModel = this.getOwnerComponent().getModel();
                var oListBinding = oModel.bindList("/AccountGroups", null, [], [], { $$updateGroupId: "accountGroupUpdate" });
                var oNewCtx = oListBinding.create({
                    technical_name  : "",
                    customer_account_group : oData.customer_account_group || null,
                    customer_ag_description: oData.customer_ag_description || null,
                    vendor_account_group   : oData.vendor_account_group || null,
                    vendor_ag_description  : oData.vendor_ag_description || null,
                    description     : oData.description,
                    type            : oData.type,
                    number_range_id : oData.number_range_id,
                    assignment_mode : oData.assignment_mode,
                    one_time        : oData.one_time,
                    active          : true    // there is no Active switch on the screen any more
                });
                this._oCreateListBinding = oListBinding;
                // Unbind the source record's object binding (set by the _bind* view
                // binding) before switching context; an object binding overrides
                // setBindingContext, otherwise the copy never appears.
                this.getView().unbindObject();
                this.getView().setBindingContext(oNewCtx);
                this._aPendingFields = [];
                this.getView().getModel("assigned").setProperty("/items", []);
                this._oViewModel.setProperty("/fieldCount", "0");
                this._oViewModel.setProperty("/isNew",   true);
                this._oViewModel.setProperty("/editMode", true);
                this._oViewModel.setProperty("/isDirty", true);
                this._setTypeRadio(oData.type);
                this._setNumberAssignmentRadio(oData.assignment_mode);
                this._refreshHeader({ account_group_id: "", description: oData.description + " (Copy)", type: oData.type, active: false });
                this.byId("detailTabs").setSelectedKey("general");
                MessageToast.show("Copied — enter a new " + ({ CUSTOMER: "Customer Account Group", VENDOR: "Vendor Account Group" }[oData.type] || "BP Group") + " and press Save.");
            }.bind(this));
        },

        onNavBack: function () {
            // back to the Grouping list of this grouping's type (Customer / Vendor Account Groups, BP Grouping)
            var sType = this._oViewModel.getProperty("/bpType") || this.getOwnerComponent()._sGroupingListType;
            this.getOwnerComponent().getRouter().navTo({ CUSTOMER: "customerAccountGroups", VENDOR: "vendorAccountGroups", BP: "bpGroupings" }[sType] || "accountGroups");
        }
    }));
});