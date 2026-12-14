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
    "mdm/portal/util/ChangeHistory"
], function (
    Controller, JSONModel, Filter, FilterOperator, Sorter,
    MessageToast, MessageBox, AssignFieldsHelper, FieldAssignmentEditHelper, TechnicalName, ChangeHistory
) {
    "use strict";

    return Controller.extend("mdm.portal.controller.AccountGroupDetail", Object.assign({}, AssignFieldsHelper, FieldAssignmentEditHelper, {

        onInit: function () {
            ChangeHistory.setupModel(this.getView());
            this._oViewModel = new JSONModel({
                busy       : false,
                isNew      : false,
                editMode   : false,
                isDirty    : false,
                selectedTab: "general",
                fieldCount : "0"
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

            if (sId === "NEW") {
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
                    $select        : "account_group_id,technical_name,description,type,number_range_id,assignment_mode,one_time,active",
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
            var oListBinding = oModel.bindList("/AccountGroups", null, [], [], {
                $$updateGroupId: "accountGroupUpdate"
            });
            var oContext = oListBinding.create({
                technical_name  : "",
                description     : "",
                type            : "CUSTOMER",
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
            this._setTypeRadio("CUSTOMER");
            this._setNumberAssignmentRadio("INTERNAL");
            this._refreshHeader({ account_group_id: "", description: "", type: "CUSTOMER", active: true });
        },

        // RadioButtonGroup has no selectedKey: index 0 = INTERNAL, 1 = EXTERNAL
        _setNumberAssignmentRadio: function (sMode) {
            var oGroup = this.byId("rbgNumberAssignment");
            if (oGroup) { oGroup.setSelectedIndex(sMode === "EXTERNAL" ? 1 : 0); }
        },

        _setTypeRadio: function (sType) {
            var oGroup = this.byId("typeGroup");
            if (oGroup) { oGroup.setSelectedIndex(sType === "VENDOR" ? 1 : 0); }
        },

        _refreshHeader: function (oData) {
            var sId   = oData.account_group_id || "";
            var sDesc = oData.description || "";
            var sTitle = sId ? (sId + (sDesc ? " \u2014 " + sDesc : "")) : "New Account Group";

            var oTitle = this.byId("pageTitle");
            if (oTitle) { oTitle.setText(sTitle); }

            var oBreadcrumb = this.byId("pageBreadcrumb");
            if (oBreadcrumb) { oBreadcrumb.setCurrentLocationText(sId || "New Account Group"); }

            var sType  = (oData.type === "VENDOR") ? "Vendor" : "Customer";
            var sRange = (oData.assignment_mode === "EXTERNAL")
                ? "External number assignment"
                : "Internal number assignment";

            var oSubtitle = this.byId("pageSubtitle");
            if (oSubtitle) { oSubtitle.setText(sType + " Account Group \u00b7 " + sRange); }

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
            var sDesc = this.byId("inDescription").getValue().trim();
            var sType = this.byId("typeGroup").getSelectedIndex() === 1 ? "VENDOR" : "CUSTOMER";
            var sMode = this.byId("rbgNumberAssignment").getSelectedIndex() === 1 ? "EXTERNAL" : "INTERNAL";

            var bIsNew = this._oViewModel.getProperty("/isNew");

            if (!sTechName) { MessageBox.error("Technical Name is required."); return; }
            if (!/^[A-Z0-9_]+$/.test(sTechName)) {
                MessageBox.error("Technical Name must be uppercase letters, numbers, and underscores only.");
                return;
            }
            if (!sDesc) { MessageBox.error("Description is required."); return; }

            this._oViewModel.setProperty("/busy", true);
            var oCtx = this.getView().getBindingContext();
            TechnicalName.exists(this.getOwnerComponent().getModel(), "AccountGroups", sTechName,
                "account_group_id", oCtx && oCtx.getProperty("account_group_id")
            ).then(function (bExists) {
                if (bExists) {
                    throw new Error("Technical Name \"" + sTechName + "\" already exists.");
                }
                this._submitAccountGroup(bIsNew, sTechName, sType, sMode);
            }.bind(this)).catch(function (oErr) {
                this._oViewModel.setProperty("/busy", false);
                MessageBox.error("Save failed: " + ((oErr && oErr.message) || "Unknown error"));
            }.bind(this));
        },

        _submitAccountGroup: function (bIsNew, sTechName, sType, sMode) {
            var oCtx = this.getView().getBindingContext();

            if (oCtx) {
                // account_group_id is generated by the server on create
                if (oCtx.getProperty("technical_name") !== sTechName) {
                    oCtx.setProperty("technical_name", sTechName);
                }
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
                            if (oData) { this._refreshHeader(oData); }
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
                    description     : oData.description + " (Copy)",
                    type            : oData.type,
                    number_range_id : oData.number_range_id,
                    assignment_mode : oData.assignment_mode,
                    one_time        : oData.one_time,
                    active          : false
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
                MessageToast.show("Copied — enter a new Technical Name and press Save.");
            }.bind(this));
        },

        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("accountGroups");
        }
    }));
});