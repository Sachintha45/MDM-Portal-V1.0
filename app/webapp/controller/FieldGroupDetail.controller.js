sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/core/Fragment",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/m/GroupHeaderListItem",
    "sap/ui/core/format/DateFormat",
    "mdm/portal/util/TechnicalName"
], function (
    Controller, Fragment, JSONModel, Filter, FilterOperator, Sorter,
    MessageToast, MessageBox, GroupHeaderListItem, DateFormat, TechnicalName
) {
    "use strict";

    var oDateFmt = DateFormat.getDateTimeInstance({ style: "medium" });

    // Sentinel group key for fields assigned straight to the main group
    // (no sub-group) when grouping the Assigned Fields table — sorts after
    // real sub-group IDs so that bucket lands last, as a catch-all rather
    // than mixed in among the named sub-groups. Shared between
    // _loadAssignedFields (which builds the groups) and getFieldGroupHeader
    // (which renders them).
    var NO_SUBGROUP_KEY = "\uFFFF";

    return Controller.extend("mdm.portal.controller.FieldGroupDetail", {

        // ── Lifecycle ────────────────────────────────────────────────
        // ── Formatter: safe icon src ─────────────────────────────────
        formatIcon: function (sIcon) {
            if (sIcon && typeof sIcon === "string" && sIcon.indexOf("sap-icon://") === 0) {
                return sIcon;
            }
            return "sap-icon://folder";
        },

        onInit: function () {
            this._oViewModel = new JSONModel({
                busy            : false,
                isNew           : false,
                editMode        : false,
                isDirty         : false,
                selectedTab     : "general",
                subGroupCount   : "0",
                assignedFieldCount: "0"
            });
            this.getView().setModel(this._oViewModel, "view");

            // Sub-groups and assigned fields are held in JSON models
            // (populated on demand when tabs are selected)
            this.getView().setModel(new JSONModel({ items: [] }), "subGroups");
            this.getView().setModel(new JSONModel({ items: [] }), "assignedFields");
            // Picker model for the Assign Fields to Group dialog
            this.getView().setModel(new JSONModel({
                items        : [],
                allItems     : [],
                selectedCount: 0
            }), "assignFgPicker");

            this._loadLookups();

            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("fieldGroupDetail").attachPatternMatched(this._onRouteMatched, this);
        },

        // ── Lookup data ───────────────────────────────────────────────
        _loadLookups: function () {
            var oModel        = this.getOwnerComponent().getModel();
            var oLookupsModel = new JSONModel({
                masterDataTypes : [],
                parentGroups    : [{ key: "", text: "— (Main Group)" }]
            });
            this.getView().setModel(oLookupsModel, "lookups");

            // Master data types
            oModel.bindList("/MasterDataTypes", null, [new Sorter("sequence")])
                .requestContexts(0, 50)
                .then(function (aCtx) {
                    oLookupsModel.setProperty("/masterDataTypes",
                        aCtx.map(function (c) {
                            return {
                                key : c.getProperty("master_data_type_id"),
                                text: c.getProperty("description")
                            };
                        })
                    );
                });

            // Parent groups (main groups only — no parent themselves)
            oModel.bindList("/FieldGroups", null, [new Sorter("sequence")])
                .requestContexts(0, 200)
                .then(function (aCtx) {
                    var aItems = [{ key: "", text: "— (Main Group)" }];
                    aCtx.forEach(function (c) {
                        if (!c.getProperty("parent_group_id_group_id")) {
                            aItems.push({
                                key : c.getProperty("group_id"),
                                text: c.getProperty("group_id") + " — " + c.getProperty("description")
                            });
                        }
                    });
                    oLookupsModel.setProperty("/parentGroups", aItems);
                });
        },

        // ── Route matched ────────────────────────────────────────────
        _onRouteMatched: function (oEvent) {
            var sRaw     = decodeURIComponent(oEvent.getParameter("arguments").groupId);
            // Preserve NEW / NEW_SUB_ prefixes as-is; uppercase only real IDs
            var sGroupId = (sRaw === "NEW" || sRaw.startsWith("NEW_SUB_"))
                ? sRaw
                : sRaw.toUpperCase();

            // Clear any pending/retrying create or patch left over from a previous
            // failed save or copy, so a stuck row cannot keep colliding on the key.
            try { this.getOwnerComponent().getModel().resetChanges("fieldGroupUpdate"); } catch (e) { /* no pending */ }

            // Reset state
            this._oRouteArgs = oEvent.getParameter("arguments");
            this._oViewModel.setProperty("/isDirty", false);
            this._oViewModel.setProperty("/editMode", false);
            this._oViewModel.setProperty("/selectedTab", "general");
            this.byId("detailTabs").setSelectedKey("general");
            this.getView().getModel("subGroups").setProperty("/items", []);
            this.getView().getModel("assignedFields").setProperty("/items", []);
            // Also reset the tab badge counts themselves — otherwise the
            // PREVIOUS record's counts stay visible on the tab icons until
            // the user happens to click into that tab for the new record.
            this._oViewModel.setProperty("/subGroupCount", "0");
            this._oViewModel.setProperty("/assignedFieldCount", "0");

            if (sGroupId === "NEW") {
                this._createNew(null);
            } else if (sGroupId.startsWith("NEW_SUB_")) {
                // Pre-filled sub-group — parent extracted from key
                var sParentId = decodeURIComponent(sGroupId.replace("NEW_SUB_", ""));
                this._createNew(sParentId);
            } else {
                this._bindGroup(sGroupId);
            }
        },

        // ── Bind existing group ───────────────────────────────────────
        _bindGroup: function (sGroupId) {
            this._oViewModel.setProperty("/isNew",  false);
            this._oViewModel.setProperty("/busy",   true);

            var sPath = "/FieldGroups('" + sGroupId + "')";
            this.getView().bindObject({
                path      : sPath,
                parameters: {
                    // $select must include every property the form writes back, or
                    // OData v4 rejects the write ("Must not change a property before
                    // it has been read"). FK scalars are listed explicitly.
                    $select        : "group_id,technical_name,description,icon,sequence,active," +
                                     "master_data_type_master_data_type_id,parent_group_id_group_id",
                    // Only expand master_data_type. parent_group_id is read from
                    // the FK field (parent_group_id_group_id) directly — expanding a
                    // null association breaks the bind for Main Groups.
                    $expand        : "master_data_type($select=master_data_type_id,description,object_class)",
                    $$updateGroupId: "fieldGroupUpdate"
                },
                events: {
                    dataReceived: function (oEvt) {
                        this._oViewModel.setProperty("/busy", false);

                        // Surface any request error instead of silently bouncing
                        var oError = oEvt.getParameter("error");
                        if (oError) {
                            MessageBox.error("Could not load group: " + (oError.message || "Unknown error"));
                            return;
                        }

                        var oCtx = this.getView().getBindingContext();
                        if (!oCtx) {
                            MessageToast.show("Group not found");
                            this.onNavBack();
                            return;
                        }
                        oCtx.requestObject().then(function (oData) {
                            if (!oData) { return; }
                            this._refreshHeader(oData);
                            var oSel = this.byId("selMasterDataType");
                            if (oSel) {
                                oSel.setSelectedKey(oData.master_data_type_master_data_type_id);
                            }
                            var oParSel = this.byId("selParentGroup");
                            if (oParSel) {
                                oParSel.setSelectedKey(oData.parent_group_id_group_id || "");
                            }
                            // Load tab badge counts eagerly, right when the record
                            // loads — not lazily on tab-select — so "Sub Groups" and
                            // "Assigned Fields" show the correct count immediately,
                            // regardless of which tab happens to be active.
                            this._loadSubGroups();
                            this._loadAssignedFields();
                        }.bind(this));
                    }.bind(this)
                }
            });
        },

        // ── Create new ───────────────────────────────────────────────
        _createNew: function (sPresetParentId) {
            this._oViewModel.setProperty("/isNew",  true);
            this._oViewModel.setProperty("/editMode", true);
            this._oViewModel.setProperty("/busy",   false);

            // If we arrived here from Copy, the view still has the object binding
            // of the source record (set by _bindGroup via bindObject). That binding
            // wins over setBindingContext, so unbind it before pointing the view at
            // the new transient row. No-op (safe) on the plain "New" route.
            this.getView().unbindObject();

            var oModel   = this.getOwnerComponent().getModel();
            // Bind the list to the SAME update group used by onSave's submitBatch,
            // otherwise the new record is never flushed by submitBatch("fieldGroupUpdate").
            var oListBinding = oModel.bindList("/FieldGroups", null, [], [], {
                $$updateGroupId: "fieldGroupUpdate"
            });
            // Default the required Master Data Type to the first loaded lookup so
            // the record never carries an empty NOT NULL field before the user picks.
            var aMDT = this.getView().getModel("lookups").getProperty("/masterDataTypes") || [];
            var sDefaultMDT = aMDT.length ? aMDT[0].key : "";
            var oContext = oListBinding.create({
                technical_name                  : "",
                description                     : "",
                icon                            : "sap-icon://group",
                sequence                        : 1,
                active                          : true,
                master_data_type_master_data_type_id: sDefaultMDT,
                parent_group_id_group_id        : sPresetParentId || null
            });
            // Keep a reference so onSave can detect create vs edit
            this._oCreateListBinding = oListBinding;
            this.getView().setBindingContext(oContext);
            if (sDefaultMDT) { this.byId("selMasterDataType").setSelectedKey(sDefaultMDT); }
            this._refreshHeader({
                group_id                : "",
                description             : "",
                active                  : true,
                parent_group_id_group_id: sPresetParentId || null
            });

            // Pre-select parent if provided
            if (sPresetParentId) {
                this.byId("selParentGroup").setSelectedKey(sPresetParentId);
                this._updateParentHint(sPresetParentId);
            }
        },

        // ── Header refresh ────────────────────────────────────────────
        _refreshHeader: function (oData) {
            var sGroupId = oData.group_id || "";
            var sDesc    = oData.description || "";
            var sTitle   = sGroupId
                ? (sGroupId + (sDesc ? " — " + sDesc : ""))
                : "New Group";

            var oTitle = this.byId("pageTitle");
            if (oTitle) { oTitle.setText(sTitle); }

            // Update breadcrumb last item
            var oBreadcrumb = this.byId("pageBreadcrumb");
            if (oBreadcrumb) {
                oBreadcrumb.setCurrentLocationText(sGroupId || "New Group");
            }

            // Icon preview is handled by the {icon} binding on the control —
            // do NOT set it imperatively or OData v4 throws
            // "Must not change a property before it has been read".

            // Subtitle: "Main group · Business Partner · 2 sub groups · 18 assigned fields"
            var sType    = oData.parent_group_id_group_id ? "Sub group" : "Main group";
            var sSubtitle = sType;
            if (oData.master_data_type && oData.master_data_type.description) {
                sSubtitle += " · " + oData.master_data_type.description;
            }
            var oSubtitle = this.byId("pageSubtitle");
            if (oSubtitle) { oSubtitle.setText(sSubtitle); }

            // Status strip
            var oAttrStatus = this.byId("attrStatus");
            if (oAttrStatus) {
                oAttrStatus.setText(oData.active ? "Active" : "Inactive");
                oAttrStatus.setState(oData.active ? "Success" : "Error");
            }
            var oAttrType = this.byId("attrType");
            if (oAttrType) { oAttrType.setText(sType); }
            var oAttrParent = this.byId("attrParent");
            if (oAttrParent) {
                oAttrParent.setText(
                    oData.parent_group_id_group_id
                        ? oData.parent_group_id_group_id
                        : "— (Main Group)"
                );
            }
            var oAttrSequence = this.byId("attrSequence");
            if (oAttrSequence && oData.sequence !== undefined) {
                oAttrSequence.setText(String(oData.sequence));
            }
        },

        // ── Field change (dirty flag) ────────────────────────────────
        onFieldChange: function () {
            this._oViewModel.setProperty("/isDirty", true);
        },

        onIconLiveChange: function (oEvent) {
            var sSrc = oEvent.getParameter("value");
            var oIcon = this.byId("iconPreview");
            try {
                oIcon.setSrc(sSrc);
            } catch (e) {
                // Invalid icon string — just leave the preview
            }
            this._oViewModel.setProperty("/isDirty", true);
        },

        onParentGroupChange: function (oEvent) {
            var sKey = oEvent.getSource().getSelectedKey();
            this._updateParentHint(sKey);
            this._oViewModel.setProperty("/isDirty", true);
        },

        _updateParentHint: function (sParentKey) {
            var oHint = this.byId("parentGroupHint");
            if (!oHint) { return; }
            if (sParentKey) {
                oHint.setText("This will be created as a Sub Group under " + sParentKey + ".");
            } else {
                oHint.setText("Leave blank to create a Main Group.");
            }
        },

        // ── Tab select ───────────────────────────────────────────────
        onTabSelect: function (oEvent) {
            var sKey = oEvent.getParameter("key");
            this._oViewModel.setProperty("/selectedTab", sKey);
            if (sKey === "subGroups")     { this._loadSubGroups(); }
            if (sKey === "assignedFields") { this._loadAssignedFields(); }
            if (sKey === "changelog")      { this._loadChangeLog(); }
        },

        // ── Sub-groups tab ───────────────────────────────────────────
        _loadSubGroups: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sGroupId = oCtx.getProperty("group_id");
            if (!sGroupId) { return; }

            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/FieldGroups", null, [new Sorter("sequence")], [
                new Filter("parent_group_id_group_id", FilterOperator.EQ, sGroupId)
            ]).requestContexts(0, Infinity).then(function (aCtx) {
                var aItems = aCtx.map(function (c) {
                    return {
                        group_id   : c.getProperty("group_id"),
                        technical_name: c.getProperty("technical_name"),
                        description: c.getProperty("description"),
                        sequence   : c.getProperty("sequence"),
                        active     : c.getProperty("active")
                    };
                });
                this.getView().getModel("subGroups").setProperty("/items", aItems);
                this._oViewModel.setProperty("/subGroupCount", String(aItems.length));
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load sub groups: " + e.message);
            });
        },

        onSubGroupRowPress: function (oEvent) {
            var sGroupId = oEvent.getSource().getBindingContext("subGroups").getProperty("group_id");
            this.getOwnerComponent().getRouter().navTo("fieldGroupDetail", {
                groupId: encodeURIComponent(sGroupId.toLowerCase())
            });
        },

        onSubGroupLinkPress: function (oEvent) {
            var sGroupId = oEvent.getSource().getBindingContext("subGroups").getProperty("group_id");
            this.getOwnerComponent().getRouter().navTo("fieldGroupDetail", {
                groupId: encodeURIComponent(sGroupId.toLowerCase())
            });
        },

        onAddSubGroup: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sGroupId = oCtx.getProperty("group_id");
            if (!sGroupId) {
                MessageBox.warning("Please save the main group first before adding sub-groups.");
                return;
            }

            // Get the current group's description for display in the dialog
            var sDesc    = oCtx.getProperty("description") || "";
            var sLabel   = sGroupId + (sDesc ? " — " + sDesc : "");

            var fnOpen = function () {
                // Reset fields every time the dialog opens
                Fragment.byId(this.getView().getId(), "subDlgTechnicalName").setValue("").setValueState("None");
                Fragment.byId(this.getView().getId(), "subDlgDescription").setValue("");
                Fragment.byId(this.getView().getId(), "subDlgSequence").setValue("10");
                Fragment.byId(this.getView().getId(), "subDlgIcon").setValue("sap-icon://group");
                Fragment.byId(this.getView().getId(), "subDlgParentLabel").setText(sLabel);
                Fragment.byId(this.getView().getId(), "subDlgSaveBtn").setEnabled(false);
                this._oSubGroupDialog.open();
            }.bind(this);

            if (this._oSubGroupDialog) {
                fnOpen();
                return;
            }

            Fragment.load({
                id        : this.getView().getId(),
                name      : "mdm.portal.view.Fragment.AddSubGroupDialog",
                controller: this
            }).then(function (oDialog) {
                this._oSubGroupDialog = oDialog;
                this.getView().addDependent(oDialog);
                fnOpen();
            }.bind(this));
        },

        // Enable Save button only when Technical Name is non-empty
        onSubGroupNameLiveChange: function (oEvent) {
            var sVal = (oEvent.getParameter("value") || "").trim();
            Fragment.byId(this.getView().getId(), "subDlgSaveBtn").setEnabled(!!sVal);
            var oInput = oEvent.getSource();
            oInput.setValueState(sVal ? "None" : "Error");
            oInput.setValueStateText(sVal ? "" : "Technical Name is required.");
        },

        onSubGroupDialogCancel: function () {
            if (this._oSubGroupDialog) { this._oSubGroupDialog.close(); }
        },

        onSubGroupDialogSave: function () {
            var sParentCtx = this.getView().getBindingContext();
            if (!sParentCtx) { return; }
            var sParentId = sParentCtx.getProperty("group_id");
            var sParentMDT = sParentCtx.getProperty("master_data_type_master_data_type_id");

            var sTechName = (Fragment.byId(this.getView().getId(), "subDlgTechnicalName").getValue() || "").trim().toUpperCase();
            var sDescVal  = (Fragment.byId(this.getView().getId(), "subDlgDescription").getValue() || "").trim();
            var iSeq      = parseInt(Fragment.byId(this.getView().getId(), "subDlgSequence").getValue(), 10) || 10;
            var sIcon     = (Fragment.byId(this.getView().getId(), "subDlgIcon").getValue() || "").trim() || "sap-icon://group";

            if (!sTechName) {
                Fragment.byId(this.getView().getId(), "subDlgTechnicalName").setValueState("Error");
                return;
            }

            // Create sub-group via OData POST; the server generates its ID
            var oModel = this.getOwnerComponent().getModel();
            TechnicalName.exists(oModel, "FieldGroups", sTechName).then(function (bExists) {
                if (bExists) {
                    throw new Error("Technical Name \"" + sTechName + "\" already exists.");
                }
                var oListBinding = oModel.bindList("/FieldGroups", null, [], [], {
                    $$updateGroupId: "subGroupCreate"
                });
                var oNewCtx = oListBinding.create({
                    technical_name                    : sTechName,
                    description                       : sDescVal,
                    icon                              : sIcon,
                    sequence                          : iSeq,
                    active                            : true,
                    master_data_type_master_data_type_id: sParentMDT || null,
                    parent_group_id_group_id           : sParentId
                });
                return oModel.submitBatch("subGroupCreate").then(function () { return oNewCtx; });
            }).then(function (oNewCtx) {
                MessageToast.show("Sub-group " + (oNewCtx.getProperty("group_id") || sTechName) + " created.");
                if (this._oSubGroupDialog) { this._oSubGroupDialog.close(); }
                // Refresh the sub-groups table to show the newly added row
                this._loadSubGroups();
            }.bind(this)).catch(function (oErr) {
                MessageBox.error("Could not create sub-group: " + (oErr.message || oErr));
            });
        },

        // ── Assigned fields tab ──────────────────────────────────────
        _loadAssignedFields: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sGroupId = oCtx.getProperty("group_id");
            if (!sGroupId) { return; }

            var bIsMain  = !oCtx.getProperty("parent_group_id_group_id");
            var oModel   = this.getOwnerComponent().getModel();

            // Group labels keyed by group_id; NO_SUBGROUP_KEY is the catch-all
            // bucket for fields assigned straight to the main group.
            this._oGroupLabels = {};
            this._oGroupLabels[NO_SUBGROUP_KEY] = "No Sub-Group";

            // For a MAIN group, also include fields belonging to any of its
            // sub-groups AT ANY DEPTH (in this data model fields are mostly
            // assigned at sub-group level, and sub-groups can themselves
            // nest — e.g. ADDRESS -> ADDR_INDEP_COMM -> AIC_COMM). Step 1:
            // walk the tree level by level, collecting every descendant's
            // ID and description for the group headers below.
            var pGroupIds;
            if (bIsMain) {
                this._oGroupLabels[sGroupId] = oCtx.getProperty("description") || sGroupId;

                var aAllIds = [sGroupId];
                var fnFetchLevel = function (aParentIds) {
                    var aParentFilters = aParentIds.map(function (sId) {
                        return new Filter("parent_group_id_group_id", FilterOperator.EQ, sId);
                    });
                    return oModel.bindList("/FieldGroups", null, null, [
                        new Filter({ filters: aParentFilters, and: false })
                    ], {
                        $select: "group_id,description"
                    }).requestContexts(0, Infinity).then(function (aCtx) {
                        if (!aCtx.length) { return; }
                        var aChildIds = aCtx.map(function (c) {
                            var sId = c.getProperty("group_id");
                            this._oGroupLabels[sId] = c.getProperty("description") || sId;
                            aAllIds.push(sId);
                            return sId;
                        }.bind(this));
                        // Next level down, in case a sub-group has its own sub-groups.
                        return fnFetchLevel(aChildIds);
                    }.bind(this));
                }.bind(this);

                pGroupIds = fnFetchLevel([sGroupId]).then(function () { return aAllIds; });
            } else {
                pGroupIds = Promise.resolve([sGroupId]);
            }

            // Step 2: load fields where main_group OR sub_group is any of those IDs.
            pGroupIds.then(function (aGroupIds) {
                var aGroupFilters = [];
                aGroupIds.forEach(function (sId) {
                    aGroupFilters.push(new Filter("main_group_group_id", FilterOperator.EQ, sId));
                    aGroupFilters.push(new Filter("sub_group_group_id",  FilterOperator.EQ, sId));
                });

                return oModel.bindList("/FieldMasters", null, [new Sorter("field_id")], [
                    new Filter({ filters: aGroupFilters, and: false })
                ], {
                    $select: "field_id,technical_name,description,data_type,display_type,active,main_group_group_id,sub_group_group_id"
                }).requestContexts(0, Infinity);
            }).then(function (aCtx) {
                // De-duplicate (a field could match on both main and sub group)
                var oSeen  = {};
                var aItems = [];
                var oGroupCounts = {};
                aCtx.forEach(function (c) {
                    var sFid = c.getProperty("field_id");
                    if (oSeen[sFid]) { return; }
                    oSeen[sFid] = true;
                    // Group by sub-group when the field has one; fields assigned
                    // directly to the main group (no sub-group) fall into the
                    // NO_SUBGROUP_KEY catch-all bucket.
                    var sSubGroup = c.getProperty("sub_group_group_id");
                    var sGroupKey = sSubGroup || NO_SUBGROUP_KEY;
                    oGroupCounts[sGroupKey] = (oGroupCounts[sGroupKey] || 0) + 1;
                    aItems.push({
                        field_id            : sFid,
                        technical_name      : c.getProperty("technical_name"),
                        description         : c.getProperty("description"),
                        data_type           : c.getProperty("data_type"),
                        display_type        : c.getProperty("display_type"),
                        active              : c.getProperty("active"),
                        main_group_group_id : c.getProperty("main_group_group_id"),
                        sub_group_group_id  : c.getProperty("sub_group_group_id"),
                        group_key           : sGroupKey
                    });
                });
                this._oGroupCounts = oGroupCounts;
                this.getView().getModel("assignedFields").setProperty("/items", aItems);
                this._oViewModel.setProperty("/assignedFieldCount", String(aItems.length));
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load fields: " + e.message);
            });
        },

        // Renders the section header row when the Assigned Fields table is
        // grouped by sub-group (see the 'sorter' on fieldsTable's items
        // binding, and _loadAssignedFields above which builds group_key /
        // _oGroupLabels / _oGroupCounts for this).
        getFieldGroupHeader: function (oGroup) {
            var sKey   = oGroup.key;
            var iCount = (this._oGroupCounts && this._oGroupCounts[sKey]) || 0;
            var sCountText = iCount + (iCount === 1 ? " field" : " fields");

            var sTitle;
            if (sKey === NO_SUBGROUP_KEY) {
                sTitle = "No Sub-Group — " + sCountText;
            } else {
                var sLabel = (this._oGroupLabels && this._oGroupLabels[sKey]) || sKey;
                // Includes the raw ID alongside the description — two
                // different sub-groups (at different nesting depths, or
                // just coincidentally) can share the same description, so
                // the ID is what actually disambiguates them.
                sTitle = sLabel + " (" + sKey + ") — " + sCountText;
            }
            return new GroupHeaderListItem({ title: sTitle, upperCase: false });
        },

        // ── Assign Fields to Group ───────────────────────────────────

        // Open a picker showing all FieldMaster records NOT yet assigned
        // to this group (for a sub-group: not already in sub_group;
        // for a main group: not already in main_group).
        onAssignFieldsToGroup: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sGroupId = oCtx.getProperty("group_id");
            var bIsMain  = !oCtx.getProperty("parent_group_id_group_id");
            var oModel   = this.getOwnerComponent().getModel();
            var oPickerModel = this.getView().getModel("assignFgPicker");

            // Build the exclusion filter — skip fields already pointing at this group
            var sExcludeField = bIsMain ? "main_group_group_id" : "sub_group_group_id";
            var oFilter = new Filter(sExcludeField, FilterOperator.NE, sGroupId);

            oModel.bindList("/FieldMasters", null, [new Sorter("field_id")], [oFilter], {
                $select: "field_id,technical_name,description,data_type,display_type,active"
            }).requestContexts(0, 500).then(function (aCtx) {
                var aItems = aCtx
                    .filter(function (c) { return c.getProperty("active"); })
                    .map(function (c) {
                        return {
                            field_id    : c.getProperty("field_id"),
                            technical_name: c.getProperty("technical_name") || "",
                            description : c.getProperty("description"),
                            data_type   : c.getProperty("data_type"),
                            display_type: c.getProperty("display_type")
                        };
                    });
                oPickerModel.setData({ items: aItems, allItems: aItems, selectedCount: 0 });

                var fnOpen = function () {
                    // Clear search and selection on every open
                    var oSearch = Fragment.byId(this.getView().getId(), "assignFgSearch");
                    if (oSearch) { oSearch.setValue(""); }
                    var oTable = Fragment.byId(this.getView().getId(), "assignFgTable");
                    if (oTable) { oTable.removeSelections(true); }
                    oPickerModel.setProperty("/selectedCount", 0);
                    this._oAssignFgDialog.open();
                }.bind(this);

                if (this._oAssignFgDialog) {
                    fnOpen();
                    return;
                }

                Fragment.load({
                    id        : this.getView().getId(),
                    name      : "mdm.portal.view.Fragment.AssignFieldstoGroupDialog",
                    controller: this
                }).then(function (oDialog) {
                    this._oAssignFgDialog = oDialog;
                    this.getView().addDependent(oDialog);
                    fnOpen();
                }.bind(this));
            }.bind(this)).catch(function (oErr) {
                MessageBox.error("Could not load fields: " + (oErr.message || oErr));
            });
        },

        // Live search filter on the picker table
        onAssignFgSearchLiveChange: function (oEvent) {
            var sQuery = (oEvent.getParameter("newValue") || "").trim().toLowerCase();
            var oPickerModel = this.getView().getModel("assignFgPicker");
            var aAll = oPickerModel.getProperty("/allItems") || [];
            var aFiltered = sQuery
                ? aAll.filter(function (item) {
                    return item.field_id.toLowerCase().indexOf(sQuery) >= 0 ||
                           item.technical_name.toLowerCase().indexOf(sQuery) >= 0 ||
                           item.description.toLowerCase().indexOf(sQuery) >= 0;
                })
                : aAll;
            oPickerModel.setProperty("/items", aFiltered);
            // Reset selected count since selection is cleared by model change
            oPickerModel.setProperty("/selectedCount", 0);
        },

        onAssignFgCancel: function () {
            if (this._oAssignFgDialog) { this._oAssignFgDialog.close(); }
        },

        onAssignFgConfirm: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sGroupId    = oCtx.getProperty("group_id");
            var bIsMain     = !oCtx.getProperty("parent_group_id_group_id");
            var sGroupField = bIsMain ? "main_group_group_id" : "sub_group_group_id";

            var oTable = Fragment.byId(this.getView().getId(), "assignFgTable");
            var aSelected = oTable ? oTable.getSelectedItems() : [];
            if (!aSelected.length) { return; }

            var oModel = this.getOwnerComponent().getModel();
            var aFieldIds = aSelected.map(function (oItem) {
                return oItem.getBindingContext("assignFgPicker").getProperty("field_id");
            });

            // Patch each selected field's group FK directly via a PATCH request.
            // bindList + filter + requestContexts gives us a live OData V4 context
            // with setProperty() available — bindContext() returns a binding object,
            // not the context itself, so we use bindList filtered to the single key.
            var aPatches = aFieldIds.map(function (sFieldId) {
                return oModel.bindList("/FieldMasters", null, null, [
                    new Filter("field_id", FilterOperator.EQ, sFieldId)
                ], {
                    $select       : "field_id," + sGroupField,
                    $$updateGroupId: "fieldGroupAssign"
                }).requestContexts(0, 1).then(function (aCtxs) {
                    if (!aCtxs.length) {
                        throw new Error("Field " + sFieldId + " not found.");
                    }
                    aCtxs[0].setProperty(sGroupField, sGroupId);
                });
            });

            Promise.all(aPatches).then(function () {
                return oModel.submitBatch("fieldGroupAssign");
            }).then(function () {
                MessageToast.show(aFieldIds.length + " field" +
                    (aFieldIds.length > 1 ? "s" : "") + " assigned to " + sGroupId + ".");
                if (this._oAssignFgDialog) { this._oAssignFgDialog.close(); }
                this._loadAssignedFields();
                this._loadChangeLog();
            }.bind(this)).catch(function (oErr) {
                MessageBox.error("Could not assign fields: " + (oErr.message || oErr));
            });
        },

        // Track selection count for the Assign button label
        onAssignFgSelectionChange: function () {
            var oTable = Fragment.byId(this.getView().getId(), "assignFgTable");
            var iCount = oTable ? oTable.getSelectedItems().length : 0;
            this.getView().getModel("assignFgPicker").setProperty("/selectedCount", iCount);
        },

        onFieldRowPress: function (oEvent) {
            var sFieldId = oEvent.getSource().getBindingContext("assignedFields").getProperty("field_id");
            this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", {
                fieldId: encodeURIComponent(sFieldId.toLowerCase())
            });
        },

        onFieldLinkPress: function (oEvent) {
            var sFieldId = oEvent.getSource().getBindingContext("assignedFields").getProperty("field_id");
            this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", {
                fieldId: encodeURIComponent(sFieldId.toLowerCase())
            });
        },

        // Unassign a field from the group shown on this page — mirrors
        // onAssignFgConfirm, but clears the FK instead of setting it.
        // A field can appear in a MAIN group's list either because its own
        // main_group_group_id is this group, or because its sub_group is one
        // of this main group's sub-groups (see _loadAssignedFields) — so we
        // clear whichever FK actually matches, not always main_group blindly.
        onRemoveFieldFromGroup: function (oEvent) {
            var oItem = oEvent.getSource().getBindingContext("assignedFields").getObject();
            var sFieldId = oItem.field_id;

            var oGroupCtx = this.getView().getBindingContext();
            if (!oGroupCtx) { return; }
            var sGroupId = oGroupCtx.getProperty("group_id");

            var sFieldToClear;
            if (oItem.main_group_group_id === sGroupId) {
                sFieldToClear = "main_group_group_id";
            } else if (oItem.sub_group_group_id === sGroupId) {
                sFieldToClear = "sub_group_group_id";
            } else {
                // Main-group page showing a field via one of its sub-groups
                // (see _loadAssignedFields) — the sub-group FK is what
                // actually ties it here, not sGroupId itself.
                sFieldToClear = "sub_group_group_id";
            }

            MessageBox.confirm(
                "Remove \"" + sFieldId + "\" from this group?",
                {
                    title: "Remove Field",
                    onClose: function (sAction) {
                        if (sAction !== MessageBox.Action.OK) { return; }

                        var oModel = this.getOwnerComponent().getModel();
                        oModel.bindList("/FieldMasters", null, null, [
                            new Filter("field_id", FilterOperator.EQ, sFieldId)
                        ], {
                            $select        : "field_id," + sFieldToClear,
                            $$updateGroupId: "fieldGroupRemove"
                        }).requestContexts(0, 1).then(function (aCtxs) {
                            if (!aCtxs.length) {
                                throw new Error("Field " + sFieldId + " not found.");
                            }
                            aCtxs[0].setProperty(sFieldToClear, null);
                            return oModel.submitBatch("fieldGroupRemove");
                        }).then(function () {
                            MessageToast.show("\"" + sFieldId + "\" removed from group.");
                            this._loadAssignedFields();
                            this._loadChangeLog();
                        }.bind(this)).catch(function (oErr) {
                            MessageBox.error("Could not remove field: " + (oErr.message || oErr));
                        });
                    }.bind(this)
                }
            );
        },

        // ── Change log tab ───────────────────────────────────────────
        _loadChangeLog: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sGroupId = oCtx.getProperty("group_id");
            if (!sGroupId) { return; }

            // Populate managed-field strip
            var oVm = this._oViewModel;
            oVm.setProperty("/clCreatedAt",  this._fmtDate(oCtx.getProperty("createdAt")));
            oVm.setProperty("/clCreatedBy",  oCtx.getProperty("createdBy")  || "\u2014");
            oVm.setProperty("/clModifiedAt", this._fmtDate(oCtx.getProperty("modifiedAt")));
            oVm.setProperty("/clModifiedBy", oCtx.getProperty("modifiedBy") || "\u2014");

            var oTable   = this.byId("logTable");
            var oBinding = oTable && oTable.getBinding("items");
            if (!oBinding) { return; }
            // newest first, and re-read every time (an unchanged filter would
            // otherwise keep serving the rows loaded the first time)
            oBinding.sort(new Sorter("acted_at", true));
            oBinding.filter([
                new Filter("entity_name", FilterOperator.EQ, "FieldGroup"),
                new Filter("entity_key",  FilterOperator.EQ, sGroupId)
            ]);
            if (oBinding.isSuspended && oBinding.isSuspended()) { oBinding.resume(); }
            else { oBinding.refresh(); }
        },

        _fmtDate: function (sVal) {
            if (!sVal) { return "\u2014"; }
            try { return new Date(sVal).toLocaleString(); } catch (e) { return sVal; }
        },

        // ── Save ─────────────────────────────────────────────────────
        onSave: function () {
            var sTechName = this.byId("inTechnicalName").getValue().trim().toUpperCase();
            var sDesc    = this.byId("inDescription").getValue().trim();
            var sMDT     = this.byId("selMasterDataType").getSelectedKey();
            var sSeq     = this.byId("inSequence").getValue().trim();

            // Basic validation
            var bIsNew = this._oViewModel.getProperty("/isNew");
            if (!sTechName) {
                MessageBox.error("Technical Name is required.");
                return;
            }
            if (!/^[A-Z0-9_]+$/.test(sTechName)) {
                MessageBox.error("Technical Name must be uppercase letters, numbers, and underscores only.");
                return;
            }
            if (!sDesc) {
                MessageBox.error("Description is required.");
                return;
            }
            if (!sMDT) {
                MessageBox.error("Master Data Type is required.");
                return;
            }
            if (!sSeq || isNaN(parseInt(sSeq, 10))) {
                MessageBox.error("A valid Sequence number is required.");
                return;
            }

            this._oViewModel.setProperty("/busy", true);
            var oCtx = this.getView().getBindingContext();
            TechnicalName.exists(this.getOwnerComponent().getModel(), "FieldGroups", sTechName,
                "group_id", oCtx && oCtx.getProperty("group_id")
            ).then(function (bExists) {
                if (bExists) {
                    throw new Error("Technical Name \"" + sTechName + "\" already exists.");
                }
                this._submitGroup(bIsNew, sTechName, sMDT);
            }.bind(this)).catch(function (oErr) {
                this._oViewModel.setProperty("/busy", false);
                MessageBox.error("Save failed: " + ((oErr && oErr.message) || "Unknown error"));
            }.bind(this));
        },

        _submitGroup: function (bIsNew, sTechName, sMDT) {
            var oCtx = this.getView().getBindingContext();
            if (oCtx) {
                // description, sequence, icon are TWO-WAY bound in the
                // view, so their edits are already pending — do NOT set them here.
                // Only the two Select controls are unbound and must be written back.
                //
                // group_id is the KEY and is generated by the server on create.
                // technical_name is written back only to store it upper-cased.
                if (oCtx.getProperty("technical_name") !== sTechName) {
                    oCtx.setProperty("technical_name", sTechName);
                }
                // master_data_type is NOT NULL — only write a non-empty value so we
                // never accidentally clear it on an existing record.
                if (sMDT) {
                    oCtx.setProperty("master_data_type_master_data_type_id", sMDT);
                }
                // parent_group_id_group_id is a plain nullable FK (NOT part of the
                // key — group_id is the only key field), so it's always safe to
                // write back on both create and update. Previously this was gated
                // behind `if (bTransient)`, which meant changing the Parent Group
                // select on an already-saved group (e.g. converting a Main Group
                // into a Sub Group, or vice versa by clearing it) was silently
                // discarded on Save for any existing record.
                oCtx.setProperty("parent_group_id_group_id",
                    this.byId("selParentGroup").getSelectedKey() || null);
            }

            var oModel = this.getOwnerComponent().getModel();
            oModel.submitBatch("fieldGroupUpdate")
                .then(function () {
                    // For a new record, wait for the server to confirm creation.
                    // oCtx.created() returns a Promise only on a transient context;
                    // guard against it being undefined (already settled / plain ctx).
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
                    this._oViewModel.setProperty("/busy",    false);
                    this._oViewModel.setProperty("/isDirty", false);
                    MessageToast.show("Group saved successfully.");

                    if (bWasCreated) {
                        // Navigate back to the list so it reloads with the new row.
                        // Delay slightly so the toast actually paints before the
                        // route change tears the page down.
                        this._oCreateListBinding = null;
                        setTimeout(this.onNavBack.bind(this), 300);
                    } else if (oCtx) {
                        this._oViewModel.setProperty("/editMode", false);
                        // Edit — refresh header from the saved data
                        oCtx.requestObject().then(function (oData) {
                            if (oData) { this._refreshHeader(oData); }
                        }.bind(this));
                    }
                }.bind(this))
                .catch(function (oErr) {
                    this._oViewModel.setProperty("/busy", false);
                    var sMsg = oErr && oErr.message ? oErr.message : "Unknown error";
                    MessageBox.error("Save failed: " + sMsg);
                }.bind(this));
        },

        onEdit: function () { this._oViewModel.setProperty("/editMode", true); },

        // ── Cancel ───────────────────────────────────────────────────
        onCancel: function () {
            var fnGoBack = function () {
                this.getOwnerComponent().getModel().resetChanges("fieldGroupUpdate");
                this._oViewModel.setProperty("/isDirty", false);
                if (this._oViewModel.getProperty("/isNew")) { this.onNavBack(); return; }
                // existing record: discard the changes and go back to the read-only view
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

        // ── Copy ─────────────────────────────────────────────────────
        onCopy: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) {
                MessageToast.show("No group selected to copy.");
                return;
            }
            // Clear any stale pending create/patch from a previous copy attempt.
            this.getOwnerComponent().getModel().resetChanges("fieldGroupUpdate");
            oCtx.requestObject().then(function (oData) {
                // Reuse the standard new-record flow (which defers the create to
                // the fieldGroupUpdate batch — no premature blank-ID POST), then
                // pre-fill it with the copied values.
                this._createNew(oData.parent_group_id_group_id || null);

                var oNewCtx = this.getView().getBindingContext();
                if (oNewCtx) {
                    oNewCtx.setProperty("description", oData.description + " (Copy)");
                    oNewCtx.setProperty("icon", oData.icon || "sap-icon://group");
                    oNewCtx.setProperty("sequence", (oData.sequence || 0) + 1);
                    oNewCtx.setProperty("active", false);
                    if (oData.master_data_type_master_data_type_id) {
                        oNewCtx.setProperty("master_data_type_master_data_type_id",
                            oData.master_data_type_master_data_type_id);
                    }
                }

                this.byId("selMasterDataType").setSelectedKey(oData.master_data_type_master_data_type_id || "");
                this.byId("selParentGroup").setSelectedKey(oData.parent_group_id_group_id || "");
                this._oViewModel.setProperty("/isDirty", true);

                this._refreshHeader({
                    group_id   : "",
                    description: oData.description + " (Copy)",
                    active     : false,
                    parent_group_id_group_id: oData.parent_group_id_group_id
                });

                this.byId("detailTabs").setSelectedKey("general");
                MessageToast.show("Group copied — enter a new Technical Name and press Save.");
            }.bind(this));
        },

        // ── Navigation ───────────────────────────────────────────────
        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("fieldGroups");
        }
    });
});