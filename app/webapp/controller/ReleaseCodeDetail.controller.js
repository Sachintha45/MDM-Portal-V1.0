sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/m/Dialog",
    "sap/m/Button",
    "sap/m/Input",
    "sap/m/Label",
    "sap/m/Select",
    "mdm/portal/control/SearchComboBox",
    "sap/m/Switch",
    "sap/ui/core/Item",
    "sap/ui/layout/form/SimpleForm"
], function (
    Controller, JSONModel, Filter, FilterOperator,
    MessageToast, MessageBox, Dialog, Button, Input, Label, Select, SearchComboBox, Switch, Item, SimpleForm
) {
    "use strict";

    return Controller.extend("mdm.portal.controller.ReleaseCodeDetail", {

        // ── Lifecycle ────────────────────────────────────────────────
        onInit: function () {
            this._oViewModel = new JSONModel({
                busy: false,
                isNew: false,
                isDirty: false,
                selectedTab: "general",
                editMode: false,      // read-only until Edit is pressed (new records start editable)
                userCount: "0",
                scopeCount: "0",
                usageCount: "0",
                // new (unsaved) level: users picked in Assign User, saved together with the level
                pendingUsers: []
            });
            this.getView().setModel(this._oViewModel, "view");
            this.getView().setModel(new JSONModel({ items: [] }), "usage");

            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("releaseCodeDetail").attachPatternMatched(this._onRouteMatched, this);
        },

        // ── Route matched ────────────────────────────────────────────
        _onRouteMatched: function (oEvent) {
            this._oRouteArgs = oEvent.getParameter("arguments");   // Cancel re-opens the record read-only
            this._oViewModel.setProperty("/editMode", false);
            var oArgs = oEvent.getParameter("arguments");
            var sRaw = decodeURIComponent(oArgs.codeId);
            var sId = (sRaw === "NEW") ? sRaw : sRaw.toUpperCase();

            try { this.getOwnerComponent().getModel().resetChanges("releaseCodeUpdate"); } catch (e) { /* no pending */ }
            try { this.getOwnerComponent().getModel().resetChanges("releaseCodeUsersUpdate"); } catch (e) { /* no pending */ }
            try { this.getOwnerComponent().getModel().resetChanges("releaseCodeScopeUpdate"); } catch (e) { /* no pending */ }

            this._oViewModel.setProperty("/isDirty", false);
            this._oViewModel.setProperty("/selectedTab", "general");
            this._oViewModel.setProperty("/userCount", "0");
            this._oViewModel.setProperty("/scopeCount", "0");
            this._oViewModel.setProperty("/usageCount", "0");
            this._oViewModel.setProperty("/pendingUsers", []);
            this.byId("detailTabs").setSelectedKey("general");
            this.getView().getModel("usage").setProperty("/items", []);

            if (sId === "NEW") {
                this._createNew();
            } else {
                this._bindReleaseCode(sId);
            }
        },

        // ── Bind existing ────────────────────────────────────────────
        _bindReleaseCode: function (sId) {
            this._oViewModel.setProperty("/isNew", false);
            this._oViewModel.setProperty("/busy", true);

            // ReleaseCode has a single-column key (release_code_id), unlike
            // StrategyCharacteristic / ReleaseStrategy which are composite —
            // no extra key parts needed in the path here.
            var sPath = "/ReleaseCodes(release_code_id='" + encodeURIComponent(sId) + "')";
            this.getView().bindObject({
                path: sPath,
                parameters: {
                    $select: "release_code_id,description,master_data_type_master_data_type_id," +
                        "sla_hours,escalation_to,escalation_hours,active," +
                        "createdAt,createdBy,modifiedAt,modifiedBy",
                    $$updateGroupId: "releaseCodeUpdate"
                },
                events: {
                    dataReceived: function (oEvt) {
                        this._oViewModel.setProperty("/busy", false);

                        var oError = oEvt.getParameter("error");
                        if (oError) {
                            MessageBox.error("Could not load approval level: " + (oError.message || "Unknown error"));
                            return;
                        }
                        var oCtx = this.getView().getBindingContext();
                        if (!oCtx) {
                            MessageToast.show("Approval level not found");
                            this.onNavBack();
                            return;
                        }
                        oCtx.requestObject().then(function (oData) {
                            if (!oData) { return; }
                            this._refreshHeader(oData);

                            var oSelAppliesTo = this.byId("selAppliesTo");
                            if (oSelAppliesTo) { oSelAppliesTo.setSelectedKey(oData.master_data_type_master_data_type_id || ""); }

                            // Switch's "state" isn't two-way bound in this view
                            // (deliberate — matches the rest of this codebase's
                            // pattern of setting toggle controls imperatively),
                            // so sync it explicitly here and read it back the
                            // same way on Save.
                            var oSwActive = this.byId("swActive");
                            if (oSwActive) { oSwActive.setState(oData.active !== false); }

                            // Load tab badge data eagerly, right when the record
                            // loads — not lazily on tab-select — so all three
                            // tab counts are correct immediately.
                            this._loadUserCount();
                            this._loadScopeCount();
                            this._loadUsage();
                        }.bind(this));

                        this.byId("inId").setEditable(false);
                    }.bind(this)
                }
            });
        },

        // ── Create new ───────────────────────────────────────────────
        _createNew: function () {
            this._oViewModel.setProperty("/isNew", true);
            this._oViewModel.setProperty("/editMode", true);
            this._oViewModel.setProperty("/busy", true);

            this.getView().unbindObject();

            var oModel = this.getOwnerComponent().getModel();
            var oListBinding = oModel.bindList("/ReleaseCodes", null, [], [], {
                $$updateGroupId: "releaseCodeUpdate"
            });
            // Release Code IDs are short mnemonic codes the user types
            // themselves (e.g. MDS, RC_FIN) rather than an auto-generated
            // sequence, so the key starts blank and is set from the input
            // at Save time — same approach ReleaseCriteriaDetail uses for
            // its own key property on a freshly created context.
            var oContext = oListBinding.create({
                release_code_id: "",
                description: "",
                sla_hours: 24,
                escalation_to: null,
                escalation_hours: null,
                active: true,
                master_data_type_master_data_type_id: null
            });
            this._oCreateListBinding = oListBinding;
            this.getView().setBindingContext(oContext);
            this._refreshHeader({ release_code_id: "", description: "", active: true, sla_hours: 24 });

            this.byId("selAppliesTo").setSelectedKey("");
            this.byId("swActive").setState(true);
            this.byId("inId").setEditable(true);
            this._oViewModel.setProperty("/busy", false);
        },

        // ── Header refresh ───────────────────────────────────────────
        _refreshHeader: function (oData) {
            var oView = this.getView();
            if (!oView || oView.bIsDestroyed) { return; }

            var sId = oData.release_code_id || "";
            var sDesc = oData.description || "";
            var sTitle = sId ? (sId + (sDesc ? " \u2014 " + sDesc : "")) : "New Approval Level";

            var oTitle = this.byId("pageTitle");
            if (oTitle) { oTitle.setText(sTitle); }

            // breadcrumb: Approval Setup / Approval Levels / <this level's ID>
            var oBreadcrumb = this.byId("pageBreadcrumb");
            if (oBreadcrumb) { oBreadcrumb.setCurrentLocationText(sId || "New Approval Level"); }

            var oStatus = this.byId("attrStatus");
            if (oStatus) {
                var bActive = oData.active !== false;
                oStatus.setText(bActive ? "Active" : "Inactive");
                oStatus.setState(bActive ? "Success" : "Error");
            }

            var oSla = this.byId("attrSla");
            if (oSla) {
                oSla.setText(oData.sla_hours ? (oData.sla_hours + " hours") : "\u2014");
            }
        },

        // ── Dirty flag ───────────────────────────────────────────────
        onFieldChange: function () {
            this._oViewModel.setProperty("/isDirty", true);
        },

        // ── Tab select ───────────────────────────────────────────────
        onTabSelect: function (oEvent) {
            var sKey = oEvent.getParameter("key");
            this._oViewModel.setProperty("/selectedTab", sKey);
            // Data is already loaded eagerly on bind; re-fetch on tab-select
            // too so the tab reflects any change made elsewhere in the same
            // session (e.g. a user assigned from another tab's dialog).
            if (sKey === "users") { this._loadUserCount(); }
            if (sKey === "scope") { this._loadScopeCount(); }
            if (sKey === "usage") { this._loadUsage(); }
            if (sKey === "changelog") { this._loadChangeLog(); }
        },

        // ── Change Log tab ───────────────────────────────────────────
        _loadChangeLog: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sId = oCtx.getProperty("release_code_id");
            if (!sId) { return; }

            var oVm = this._oViewModel;
            oVm.setProperty("/clCreatedAt", this._fmtDate(oCtx.getProperty("createdAt")));
            oVm.setProperty("/clCreatedBy", oCtx.getProperty("createdBy") || "\u2014");
            oVm.setProperty("/clModifiedAt", this._fmtDate(oCtx.getProperty("modifiedAt")));
            oVm.setProperty("/clModifiedBy", oCtx.getProperty("modifiedBy") || "\u2014");

            // ReleaseCode has a single-column key, so the backend's
            // entity_key is just the raw id — no "::" composite separator
            // (see AUDIT_ENTITIES / auditBuildKey in mdm-service.js).
            var oTable = this.byId("logTable");
            var oBinding = oTable && oTable.getBinding("items");
            if (!oBinding) { return; }
            oBinding.filter([
                new Filter("entity_name", FilterOperator.EQ, "ReleaseCode"),
                new Filter("entity_key", FilterOperator.EQ, sId)
            ]);
            oBinding.resume();
        },

        _fmtDate: function (sVal) {
            if (!sVal) { return "\u2014"; }
            try { return new Date(sVal).toLocaleString(); } catch (e) { return sVal; }
        },

        // ── Assigned Users tab ───────────────────────────────────────
        _loadUserCount: function () {
            // new level: the count is the pending list (kept up to date where it changes)
            if (this._oViewModel.getProperty("/isNew")) { return; }
            var oTable = this.byId("usersTable");
            if (!oTable) { return; }
            var oBinding = oTable.getBinding("items");
            if (!oBinding) { return; }

            var oHeaderCtx = oBinding.getHeaderContext && oBinding.getHeaderContext();
            if (oHeaderCtx) {
                oHeaderCtx.requestProperty("$count").then(function (iCount) {
                    var oView = this.getView();
                    if (!oView || oView.bIsDestroyed) { return; }
                    this._oViewModel.setProperty("/userCount", String(iCount || 0));
                }.bind(this)).catch(function () {
                    // New/unsaved record has no nav path yet — leave empty, no error.
                });
            }
        },

        _getLoadedUserRows: function () {
            var oTable = this.byId("usersTable");
            if (!oTable) { return []; }
            var oBinding = oTable.getBinding("items");
            if (!oBinding) { return []; }
            return oBinding.getAllCurrentContexts().map(function (c) { return c.getObject(); });
        },

        // Used by the Active column icon in the Users table.
        formatActiveIcon: function (bActive) {
            return bActive !== false ? "sap-icon://accept" : "sap-icon://decline";
        },

        formatActiveColor: function (bActive) {
            return bActive !== false ? "Positive" : "Negative";
        },

        // New level: the user goes into the pending list (saved with the level);
        // existing level: assigned straight away, as before.
        onAddUser: function () {
            this._openUserDialog(null);
        },

        onDeletePendingUser: function (oEvent) {
            var sUserId = oEvent.getSource().getBindingContext("view").getProperty("user_id");
            var aPending = this._oViewModel.getProperty("/pendingUsers").filter(function (u) { return u.user_id !== sUserId; });
            this._oViewModel.setProperty("/pendingUsers", aPending);
            this._oViewModel.setProperty("/userCount", String(aPending.length));
        },

        // Save needs at least one ACTIVE assigned user: without one, a request that reaches this
        // level has nobody who can approve it. Asks the user to assign one (button opens Assign User).
        _askToAssignUser: function (sText) {
            this._oViewModel.setProperty("/selectedTab", "users");
            this.byId("detailTabs").setSelectedKey("users");
            MessageBox.warning(sText, {
                title: "Assign a User",
                actions: ["Assign User", MessageBox.Action.CANCEL],
                emphasizedAction: "Assign User",
                onClose: function (sAction) {
                    if (sAction === "Assign User") { this._openUserDialog(null); }
                }.bind(this)
            });
        },

        // resolves true when the (saved) level has at least one active assigned user
        _hasActiveUser: function (sId) {
            return this.getOwnerComponent().getModel().bindList("/ReleaseCodeUsers", null, null, [
                new Filter("release_code_release_code_id", FilterOperator.EQ, sId),
                new Filter("active", FilterOperator.EQ, true)
            ], { $select: "user_id", $$groupId: "$direct" }).requestContexts(0, 1)
                .then(function (aCtx) { return aCtx.length > 0; });
        },

        // oExistingCtx: null → "Add" mode (new user_id + type + active).
        //               a row's live context → "Edit" mode. user_id and
        //               release_code together form the row's key, so the
        //               User ID field is locked in edit mode — only
        //               Assignment Type and Active can be changed on an
        //               already-saved assignment (matches how OData V4
        //               key properties can't be PATCHed after creation).
        _openUserDialog: function (oExistingCtx) {
            var bEdit = !!oExistingCtx;

            if (!this._oUserDialog) {
                var oIdInput = new Input({ placeholder: "e.g. jane.doe@company.com", maxLength: 80 });
                var oTypeSelect = new Select({
                    selectedKey: "USER",
                    items: [
                        new Item({ key: "USER", text: "User" }),
                        new Item({ key: "GROUP", text: "Group" })
                    ]
                });
                var oActiveSwitch = new Switch({ state: true });

                this._oUserDialog = new Dialog({
                    title: "Assign User",
                    content: new SimpleForm({
                        editable: true,
                        layout: "ResponsiveGridLayout",
                        content: [
                            new Label({ text: "User ID", required: true }), oIdInput,
                            new Label({ text: "Assignment Type", required: true }), oTypeSelect,
                            new Label({ text: "Active" }), oActiveSwitch
                        ]
                    }),
                    beginButton: new Button({
                        text: "Add",
                        type: "Emphasized",
                        press: function () {
                            var sUserId = oIdInput.getValue().trim();
                            var sType = oTypeSelect.getSelectedKey();
                            var bActive = oActiveSwitch.getState();
                            var oCtxBeingEdited = this._oUserDialog._oEditingCtx;

                            if (!sUserId) {
                                MessageBox.error("User ID is required.");
                                return;
                            }

                            if (!oCtxBeingEdited) {
                                var bNewLevel = this._oViewModel.getProperty("/isNew");
                                var aExisting = bNewLevel ? this._oViewModel.getProperty("/pendingUsers") : this._getLoadedUserRows();
                                var bDuplicate = aExisting.some(function (o) {
                                    return o.user_id === sUserId;
                                });
                                if (bDuplicate) {
                                    MessageBox.error("User \"" + sUserId + "\" is already assigned to this approval level.");
                                    return;
                                }
                                if (bNewLevel) {
                                    // not saved yet: kept in the list, saved together with the level
                                    var aPending = aExisting.concat([{ user_id: sUserId, assignment_type: sType, active: bActive }]);
                                    this._oViewModel.setProperty("/pendingUsers", aPending);
                                    this._oViewModel.setProperty("/userCount", String(aPending.length));
                                    this._oViewModel.setProperty("/isDirty", true);
                                } else {
                                    this._createUser(sUserId, sType, bActive);
                                }
                            } else {
                                this._updateUser(oCtxBeingEdited, sType, bActive);
                            }

                            this._oUserDialog.close();
                        }.bind(this)
                    }),
                    endButton: new Button({
                        text: "Cancel",
                        press: function () { this._oUserDialog.close(); }.bind(this)
                    })
                });
                this._oUserDialog._oIdInput = oIdInput;
                this._oUserDialog._oTypeSelect = oTypeSelect;
                this._oUserDialog._oActiveSwitch = oActiveSwitch;
                this.getView().addDependent(this._oUserDialog);
            }

            this._oUserDialog._oEditingCtx = oExistingCtx;
            var oIdInput = this._oUserDialog._oIdInput;
            var oTypeSelect = this._oUserDialog._oTypeSelect;
            var oActiveSwitch = this._oUserDialog._oActiveSwitch;

            if (bEdit) {
                this._oUserDialog.setTitle("Edit User Assignment");
                this._oUserDialog.getBeginButton().setText("Save");
                oIdInput.setValue(oExistingCtx.getProperty("user_id"));
                oIdInput.setEditable(true);
                oTypeSelect.setSelectedKey(oExistingCtx.getProperty("assignment_type"));
                oActiveSwitch.setState(oExistingCtx.getProperty("active") !== false);
            } else {
                this._oUserDialog.setTitle("Assign User");
                this._oUserDialog.getBeginButton().setText("Add");
                oIdInput.setValue("");
                oIdInput.setEditable(true);
                oTypeSelect.setSelectedKey("USER");
                oActiveSwitch.setState(true);
            }

            this._oUserDialog.open();
        },

        _createUser: function (sUserId, sType, bActive) {
            var oTable = this.byId("usersTable");
            if (!oTable) { return; }
            var oListBinding = oTable.getBinding("items");
            if (!oListBinding) { return; }

            // Created through the table's own LIVE binding (not a freshly
            // manufactured, orphaned bindList) — release_code is inherited
            // implicitly from this nested composition context, the same
            // way StrategyCharacteristicValue rows inherit their parent
            // characteristic in ReleaseCriteriaDetail.controller.js.
            oListBinding.create({
                user_id: sUserId,
                assignment_type: sType,
                active: bActive
            });

            var oModel = this.getOwnerComponent().getModel();
            oModel.submitBatch("releaseCodeUsersUpdate")
                .then(function () {
                    MessageToast.show("User assigned.");
                    this._loadUserCount();
                }.bind(this))
                .catch(function (e) {
                    MessageBox.error("Could not assign user: " + (e.message || "Unknown error"));
                });
        },

        _updateUser: function (oCtx, sType, bActive) {
            oCtx.setProperty("assignment_type", sType);
            oCtx.setProperty("active", bActive);

            var oModel = this.getOwnerComponent().getModel();
            oModel.submitBatch("releaseCodeUsersUpdate")
                .then(function () {
                    MessageToast.show("User assignment updated.");
                }.bind(this))
                .catch(function (e) {
                    MessageBox.error("Could not update assignment: " + (e.message || "Unknown error"));
                });
        },
        _replaceUser: function (oOldCtx, sNewUserId, sType, bActive) {
            var oListBinding = this.byId("usersTable").getBinding("items");
            var oModel = this.getOwnerComponent().getModel();

            oOldCtx.delete("releaseCodeUsersUpdate");
            oListBinding.create({
                user_id: sNewUserId,
                assignment_type: sType,
                active: bActive
            });

            oModel.submitBatch("releaseCodeUsersUpdate")
                .then(function () {
                    MessageToast.show("User updated.");
                    this._loadUserCount();
                }.bind(this))
                .catch(function (e) {
                    oModel.resetChanges("releaseCodeUsersUpdate");
                    MessageBox.error("Could not update user: " + (e.message || "Unknown error"));
                });
        },
        onDeleteUser: function (oEvent) {
            // The row's OWN context from the table's live binding — not a
            // freshly built bindContext() — is what the model actually
            // tracks and can delete (see the same note in
            // ReleaseCriteriaDetail.controller.js's onDeleteValue).
            var oRowCtx = oEvent.getSource().getBindingContext();
            var sUserId = oRowCtx.getProperty("user_id");

            MessageBox.confirm("Remove user \"" + sUserId + "\" from this approval level?", {
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    oRowCtx.delete("$auto")
                        .then(function () {
                            MessageToast.show("User removed.");
                            this._loadUserCount();
                        }.bind(this))
                        .catch(function (e) {
                            MessageBox.error("Delete failed: " + (e.message || "Unknown error"));
                        }.bind(this));
                }.bind(this)
            });
        },

        // ── Scope tab ─────────────────────────────────────────────────
        _loadScopeCount: function () {
            var oTable = this.byId("scopeTable");
            if (!oTable) { return; }
            var oBinding = oTable.getBinding("items");
            if (!oBinding) { return; }

            var oHeaderCtx = oBinding.getHeaderContext && oBinding.getHeaderContext();
            if (oHeaderCtx) {
                oHeaderCtx.requestProperty("$count").then(function (iCount) {
                    var oView = this.getView();
                    if (!oView || oView.bIsDestroyed) { return; }
                    this._oViewModel.setProperty("/scopeCount", String(iCount || 0));
                }.bind(this)).catch(function () {
                    // New/unsaved record has no nav path yet — leave empty, no error.
                });
            }
        },

        _getLoadedScopeRows: function () {
            var oTable = this.byId("scopeTable");
            if (!oTable) { return []; }
            var oBinding = oTable.getBinding("items");
            if (!oBinding) { return []; }
            return oBinding.getAllCurrentContexts().map(function (c) { return c.getObject(); });
        },

        formatScopeTypeText: function (sType) {
            if (sType === "BP_ROLE") { return "BP Role"; }
            if (sType === "MATERIAL_VIEW") { return "Material View"; }
            if (sType === "FIELD_GROUP") { return "Field Group"; }
            return sType || "\u2014";
        },

        onAddScope: function () {
            if (this._oViewModel.getProperty("/isNew")) {
                MessageToast.show("Save the approval level first before adding scope.");
                return;
            }
            this._openScopeDialog(null);
        },

        // scope_type + scope_id together are the row's full key (beyond
        // release_code), so OData can't PATCH them directly — but the user
        // shouldn't have to know or care about that. Row press opens the
        // same dialog pre-filled with the current values; if the user
        // changes either one, onSave (below) does a delete-old +
        // create-new under the hood as a single, seamless-looking edit.
        onScopeRowPress: function (oEvent) {
            if (!this._oViewModel.getProperty("/editMode")) { return; }   // read-only until Edit is pressed
            this._openScopeDialog(oEvent.getSource().getBindingContext());
        },

        _openScopeDialog: function (oExistingCtx) {
            var bEdit = !!oExistingCtx;

            if (!this._oScopeDialog) {
                var oBpRoleSelect = new SearchComboBox({ width: "100%" });
                var oFieldGroupSelect = new SearchComboBox({ width: "100%", visible: false });

                // No Material View master entity exists in this project yet
                // (ScopeType keeps the option open for a future master data
                // type) — fall back to a free-text ID until one is modeled.
                var oMaterialViewInput = new Input({
                    placeholder: "e.g. SALES1 (no Material View master data yet)",
                    visible: false
                });

                var oTypeSelect = new Select({
                    selectedKey: "BP_ROLE",
                    items: [
                        new Item({ key: "BP_ROLE", text: "BP Role" }),
                        new Item({ key: "MATERIAL_VIEW", text: "Material View" }),
                        new Item({ key: "FIELD_GROUP", text: "Field Group" })
                    ],
                    change: function () {
                        var sType = oTypeSelect.getSelectedKey();
                        oBpRoleSelect.setVisible(sType === "BP_ROLE");
                        oFieldGroupSelect.setVisible(sType === "FIELD_GROUP");
                        oMaterialViewInput.setVisible(sType === "MATERIAL_VIEW");
                    }
                });

                this._oScopeDialog = new Dialog({
                    title: "Add to Scope",
                    content: new SimpleForm({
                        editable: true,
                        layout: "ResponsiveGridLayout",
                        content: [
                            new Label({ text: "Scope Type", required: true }), oTypeSelect,
                            new Label({ text: "Scope ID", required: true }), oBpRoleSelect, oFieldGroupSelect, oMaterialViewInput
                        ]
                    }),
                    beginButton: new Button({
                        text: "Add",
                        type: "Emphasized",
                        press: function () {
                            var sType = oTypeSelect.getSelectedKey();
                            var sId = sType === "BP_ROLE" ? oBpRoleSelect.getSelectedKey()
                                : sType === "FIELD_GROUP" ? oFieldGroupSelect.getSelectedKey()
                                    : oMaterialViewInput.getValue().trim();
                            var oCtxBeingEdited = this._oScopeDialog._oEditingCtx;

                            if (!sId) {
                                MessageBox.error("Please select or enter a Scope ID.");
                                return;
                            }

                            var bUnchanged = oCtxBeingEdited &&
                                oCtxBeingEdited.getProperty("scope_type") === sType &&
                                oCtxBeingEdited.getProperty("scope_id") === sId;

                            if (!bUnchanged) {
                                var bDuplicate = this._getLoadedScopeRows().some(function (o) {
                                    if (oCtxBeingEdited &&
                                        o.scope_type === oCtxBeingEdited.getProperty("scope_type") &&
                                        o.scope_id === oCtxBeingEdited.getProperty("scope_id")) {
                                        return false; // exclude the row currently being edited from the check
                                    }
                                    return o.scope_type === sType && o.scope_id === sId;
                                });
                                if (bDuplicate) {
                                    MessageBox.error("This " + this.formatScopeTypeText(sType) + " is already in scope.");
                                    return;
                                }
                            }

                            if (oCtxBeingEdited) {
                                if (bUnchanged) {
                                    // Nothing actually changed — just close, no request needed.
                                    this._oScopeDialog.close();
                                    return;
                                }
                                this._updateScope(oCtxBeingEdited, sType, sId);
                            } else {
                                this._createScope(sType, sId);
                            }

                            this._oScopeDialog.close();
                        }.bind(this)
                    }),
                    endButton: new Button({
                        text: "Cancel",
                        press: function () { this._oScopeDialog.close(); }.bind(this)
                    })
                });
                this._oScopeDialog._oTypeSelect = oTypeSelect;
                this._oScopeDialog._oBpRoleSelect = oBpRoleSelect;
                this._oScopeDialog._oFieldGroupSelect = oFieldGroupSelect;
                this._oScopeDialog._oMaterialViewInput = oMaterialViewInput;
                this.getView().addDependent(this._oScopeDialog);
            }

            this._oScopeDialog._oEditingCtx = oExistingCtx;

            var oModel = this.getOwnerComponent().getModel();
            var oBpRoleSelect = this._oScopeDialog._oBpRoleSelect;
            var oFieldGroupSelect = this._oScopeDialog._oFieldGroupSelect;
            var oMaterialViewInput = this._oScopeDialog._oMaterialViewInput;
            var oTypeSelect = this._oScopeDialog._oTypeSelect;

            var sExistingType = bEdit ? oExistingCtx.getProperty("scope_type") : "BP_ROLE";
            var sExistingId = bEdit ? oExistingCtx.getProperty("scope_id") : "";

            // Populate both option lists fresh every time the dialog opens
            // (manual requestContexts population, not bindItems — a
            // standalone Select built purely in JS and attached late via
            // addDependent doesn't reliably resolve a declarative bindItems
            // binding; this is the same manual pattern already proven to
            // work elsewhere in this codebase, e.g. ReleaseCodes.controller.js's
            // lookups model and ReleaseStrategyDetail's criteria dialog).
            oModel.bindList("/BPRoles", null, [], [], { $select: "role_id,technical_name,description" })
                .requestContexts(0, Infinity).then(function (aCtx) {
                    oBpRoleSelect.destroyItems();
                    aCtx.sort(function (a, b) {
                        return a.getProperty("role_id").localeCompare(b.getProperty("role_id"));
                    }).forEach(function (c) {
                        oBpRoleSelect.addItem(new Item({
                            key: c.getProperty("role_id"),
                            text: c.getProperty("role_id") + " (" + c.getProperty("technical_name") + ") \u2014 " + c.getProperty("description")
                        }));
                    });
                    oBpRoleSelect.setSelectedKey(sExistingType === "BP_ROLE" ? sExistingId : "");
                }).catch(function (e) {
                    console.error("[ReleaseCodeDetail] Failed to load BP Roles for scope dialog:", e.message);
                });

            oModel.bindList("/FieldGroups", null, [], [], { $select: "group_id,description" })
                .requestContexts(0, Infinity).then(function (aCtx) {
                    oFieldGroupSelect.destroyItems();
                    aCtx.sort(function (a, b) {
                        return a.getProperty("group_id").localeCompare(b.getProperty("group_id"));
                    }).forEach(function (c) {
                        oFieldGroupSelect.addItem(new Item({
                            key: c.getProperty("group_id"),
                            text: c.getProperty("group_id") + " \u2014 " + c.getProperty("description")
                        }));
                    });
                    oFieldGroupSelect.setSelectedKey(sExistingType === "FIELD_GROUP" ? sExistingId : "");
                }).catch(function (e) {
                    console.error("[ReleaseCodeDetail] Failed to load Field Groups for scope dialog:", e.message);
                });

            oTypeSelect.setSelectedKey(sExistingType);
            oBpRoleSelect.setVisible(sExistingType === "BP_ROLE");
            oFieldGroupSelect.setVisible(sExistingType === "FIELD_GROUP");
            oMaterialViewInput.setVisible(sExistingType === "MATERIAL_VIEW");
            oMaterialViewInput.setValue(sExistingType === "MATERIAL_VIEW" ? sExistingId : "");

            if (bEdit) {
                this._oScopeDialog.setTitle("Edit Scope");
                this._oScopeDialog.getBeginButton().setText("Save");
            } else {
                this._oScopeDialog.setTitle("Add to Scope");
                this._oScopeDialog.getBeginButton().setText("Add");
            }

            this._oScopeDialog.open();
        },

        _createScope: function (sType, sId) {
            var oTable = this.byId("scopeTable");
            if (!oTable) { return; }
            var oListBinding = oTable.getBinding("items");
            if (!oListBinding) { return; }

            // Same live-binding create pattern as _createUser above —
            // release_code is inherited implicitly from this nested
            // composition context.
            oListBinding.create({
                scope_type: sType,
                scope_id: sId
            });

            var oModel = this.getOwnerComponent().getModel();
            oModel.submitBatch("releaseCodeScopeUpdate")
                .then(function () {
                    MessageToast.show("Added to scope.");
                    this._loadScopeCount();
                }.bind(this))
                .catch(function (e) {
                    MessageBox.error("Could not add to scope: " + (e.message || "Unknown error"));
                });
        },

        // "Editing" a scope row that changed its type/id is really a
        // delete-of-the-old-row + create-of-a-new-one, since scope_type +
        // scope_id together are the row's key beyond release_code and
        // OData can't PATCH key properties on an existing entity. Both
        // operations go through the same update group / batch so they
        // land together rather than as two separate visible round trips.
        _updateScope: function (oOldCtx, sNewType, sNewId) {
            var oTable = this.byId("scopeTable");
            if (!oTable) { return; }
            var oListBinding = oTable.getBinding("items");
            if (!oListBinding) { return; }

            var oModel = this.getOwnerComponent().getModel();

            oOldCtx.delete("$auto")
                .then(function () {
                    oListBinding.create({
                        scope_type: sNewType,
                        scope_id: sNewId
                    });
                    return oModel.submitBatch("releaseCodeScopeUpdate");
                })
                .then(function () {
                    MessageToast.show("Scope updated.");
                    this._loadScopeCount();
                }.bind(this))
                .catch(function (e) {
                    MessageBox.error("Could not update scope: " + (e.message || "Unknown error"));
                }.bind(this));
        },

        onDeleteScope: function (oEvent) {
            var oRowCtx = oEvent.getSource().getBindingContext();
            var sLabel = this.formatScopeTypeText(oRowCtx.getProperty("scope_type")) + " \u2013 " + oRowCtx.getProperty("scope_id");

            MessageBox.confirm("Remove \"" + sLabel + "\" from scope?", {
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    oRowCtx.delete("$auto")
                        .then(function () {
                            MessageToast.show("Removed from scope.");
                            this._loadScopeCount();
                        }.bind(this))
                        .catch(function (e) {
                            MessageBox.error("Delete failed: " + (e.message || "Unknown error"));
                        }.bind(this));
                }.bind(this)
            });
        },

        // ── Used By Strategies tab (read-only) ───────────────────────
        _loadUsage: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sId = oCtx.getProperty("release_code_id");
            if (!sId) { return; }

            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/ReleaseStrategySteps", null, null, [
                new Filter("release_code_release_code_id", FilterOperator.EQ, sId)
            ], {
                $expand: "strategy($select=strategy_id,description,master_data_type_master_data_type_id,active)"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var oView = this.getView();
                if (!oView || oView.bIsDestroyed) { return; }

                var aItems = aCtx.map(function (c) {
                    var oData = c.getObject();
                    var oStrategy = oData.strategy || {};
                    return {
                        strategy_id: oStrategy.strategy_id,
                        description: oStrategy.description,
                        step_number: oData.step_number,
                        parallel: oData.parallel,
                        active: oStrategy.active
                    };
                }).filter(function (o) { return !!o.strategy_id; });

                oView.getModel("usage").setProperty("/items", aItems);
                this._oViewModel.setProperty("/usageCount", String(aItems.length));
            }.bind(this)).catch(function () {
                // New/unsaved record or no matches yet — leave empty, no error.
            });
        },

        // ── Save ─────────────────────────────────────────────────────
        onSave: function () {
            var sId = this.byId("inId").getValue().trim().toUpperCase();
            var sDesc = this.byId("inDescription").getValue().trim();
            var sAppliesTo = this.byId("selAppliesTo").getSelectedKey();
            var sSla = this.byId("inSla").getValue().trim();
            var sEscalateTo = this.byId("inEscalateTo").getValue().trim();
            var sEscalateHrs = this.byId("inEscalateHours").getValue().trim();
            var bActive = this.byId("swActive").getState();

            if (!sId) { MessageBox.error("Level ID is required."); return; }
            if (!/^[A-Z0-9_]{1,10}$/.test(sId)) {
                MessageBox.error("Level ID must be up to 10 characters — letters, numbers, and underscores only.");
                return;
            }
            if (!sDesc) { MessageBox.error("Description is required."); return; }
            if (!sSla || isNaN(sSla) || Number(sSla) <= 0) {
                MessageBox.error("SLA (hours) must be a positive number.");
                return;
            }
            if (sEscalateHrs && (isNaN(sEscalateHrs) || Number(sEscalateHrs) <= 0)) {
                MessageBox.error("Escalation After (hours) must be a positive number.");
                return;
            }

            // at least one ACTIVE assigned user, else ask for one before saving
            var sNoUser = "Approval level \"" + sId + "\" has no active assigned user.\n\n" +
                "Assign at least one user before saving — without one, a request that reaches " +
                "this level cannot be approved by anyone.";
            if (this._oViewModel.getProperty("/isNew")) {
                var bAnyActive = this._oViewModel.getProperty("/pendingUsers").some(function (u) { return u.active !== false; });
                if (!bAnyActive) { this._askToAssignUser(sNoUser); return; }
            } else if (!this._bUserCheckDone) {
                this._oViewModel.setProperty("/busy", true);
                this._hasActiveUser(sId).then(function (bHas) {
                    this._oViewModel.setProperty("/busy", false);
                    if (!bHas) { this._askToAssignUser(sNoUser); return; }
                    this._bUserCheckDone = true;      // checked: run the save itself
                    try { this.onSave(); } finally { this._bUserCheckDone = false; }
                }.bind(this)).catch(function (e) {
                    this._oViewModel.setProperty("/busy", false);
                    MessageBox.error("Could not check the assigned users: " + ((e && e.message) || "Unknown error"));
                }.bind(this));
                return;
            }

            this._oViewModel.setProperty("/busy", true);

            var bIsNew = this._oViewModel.getProperty("/isNew");
            var oCtx = this.getView().getBindingContext();

            if (oCtx) {
                if (bIsNew) { oCtx.setProperty("release_code_id", sId); }
                oCtx.setProperty("description", sDesc);
                oCtx.setProperty("master_data_type_master_data_type_id", sAppliesTo || null);
                oCtx.setProperty("sla_hours", Number(sSla));
                oCtx.setProperty("escalation_to", sEscalateTo || null);
                oCtx.setProperty("escalation_hours", sEscalateHrs ? Number(sEscalateHrs) : null);
                oCtx.setProperty("active", bActive);
            }

            var oModel = this.getOwnerComponent().getModel();
            oModel.submitBatch("releaseCodeUpdate")
                .then(function () {
                    if (bIsNew && oCtx && oCtx.created) {
                        return oCtx.created().then(function () { return true; });
                    }
                    return false;
                })
                .then(function (bWasCreated) {
                    // new level created: now assign the users picked before saving
                    return bWasCreated ? this._savePendingUsers(oCtx).then(function () { return true; }) : false;
                }.bind(this))
                .then(function (bWasCreated) {
                    this._oViewModel.setProperty("/busy", false);
                    this._oViewModel.setProperty("/isDirty", false);
                    MessageToast.show("Approval level saved successfully.");

                    if (bWasCreated) {
                        this._oCreateListBinding = null;
                        this._oViewModel.setProperty("/leaveOk", true);   // saved: leave without asking

                        setTimeout(this.onNavBack.bind(this), 300);
                    } else if (oCtx) {
                        this._oViewModel.setProperty("/editMode", false);   // saved: back to read-only
                        oCtx.requestObject().then(function (oData) {
                            if (oData) { this._refreshHeader(oData); }
                        }.bind(this));
                    }
                }.bind(this))
                .catch(function (oErr) {
                    this._oViewModel.setProperty("/busy", false);
                    var sMsg = oErr && oErr.message ? oErr.message : "Unknown error";
                    if (/unique|constraint|primary key/i.test(sMsg)) {
                        sMsg = "A approval level with ID \"" + sId + "\" already exists. Choose a different ID.";
                    }
                    MessageBox.error("Save failed: " + sMsg);
                }.bind(this));
        },

        // Creates the users picked for a NEW level, under the level just created. Never rejects:
        // a failure is reported (the level itself is already saved) and the save goes on.
        _savePendingUsers: function (oLevelCtx) {
            var aPending = this._oViewModel.getProperty("/pendingUsers") || [];
            if (!aPending.length) { return Promise.resolve(); }
            var oModel = this.getOwnerComponent().getModel();
            var oUsers = oModel.bindList("users", oLevelCtx, null, null, { $$updateGroupId: "releaseCodeUsersUpdate" });
            var aCreated = aPending.map(function (u) {
                return oUsers.create({ user_id: u.user_id, assignment_type: u.assignment_type, active: u.active }).created();
            });
            oModel.submitBatch("releaseCodeUsersUpdate");
            return Promise.all(aCreated).then(function () {
                this._oViewModel.setProperty("/pendingUsers", []);
            }.bind(this)).catch(function (e) {
                try { oModel.resetChanges("releaseCodeUsersUpdate"); } catch (e2) { /* nothing pending */ }
                MessageBox.error("The approval level was saved, but the users could not be assigned: " +
                    ((e && e.message) || "Unknown error") + "\n\nOpen the level and assign them again.");
            });
        },

        // ── Edit ─────────────────────────────────────────────────────
        onEdit: function () { this._oViewModel.setProperty("/editMode", true); },

        // ── Cancel ───────────────────────────────────────────────────
        onCancel: function () {
            // new record: going back to the list asks "discard?" once (util/LeaveGuard)
            if (this._oViewModel.getProperty("/isNew")) { this.onNavBack(); return; }
            var fnGoBack = function () {
                this.getOwnerComponent().getModel().resetChanges("releaseCodeUpdate");
                try { this.getOwnerComponent().getModel().resetChanges("releaseCodeUsersUpdate"); } catch (e) { /* no pending */ }
                try { this.getOwnerComponent().getModel().resetChanges("releaseCodeScopeUpdate"); } catch (e) { /* no pending */ }
                this._oViewModel.setProperty("/isDirty", false);
                var oArgs = this._oRouteArgs;
                this._onRouteMatched({ getParameter: function () { return oArgs; } });
            }.bind(this);

            if (this._oViewModel.getProperty("/isDirty")) {
                MessageBox.confirm("Discard unsaved changes?", {
                    onClose: function (sAction) {
                        if (sAction === MessageBox.Action.OK) { fnGoBack(); }
                    }
                });
            } else {
                fnGoBack();
            }
        },

        // ── Navigation ───────────────────────────────────────────────
        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("releaseCodes");
        }
    });
});