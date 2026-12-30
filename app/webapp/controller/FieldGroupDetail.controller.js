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
    "mdm/portal/util/ChangeHistory",
    "sap/ui/core/Messaging"
], function (
    Controller, Fragment, JSONModel, Filter, FilterOperator, Sorter,
    MessageToast, MessageBox, GroupHeaderListItem, DateFormat, ChangeHistory, Messaging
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
            ChangeHistory.setupModel(this.getView());
            this._oViewModel = new JSONModel({
                busy            : false,
                isNew           : false,
                editMode        : false,
                isDirty         : false,
                selectedTab     : "general",
                subGroupCount   : "0",
                isSub           : false,      // a sub group has no Sub Groups tab
                assignedFieldCount: "0",
                fieldSearch     : "",         // Assigned Fields search text
                fieldSearchInfo : ""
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
                parentGroups    : []
            });
            // all parent sections in the Parent Section list, not only the first 100
            oLookupsModel.setSizeLimit(10000);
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

            this._loadParentGroups();
        },

        // Parent groups (main groups only — no parent themselves), with their Master Data Type
        _loadParentGroups: function () {
            var oModel        = this.getOwnerComponent().getModel();
            var oLookupsModel = this.getView().getModel("lookups");
            // every section (not only the first 200), read fresh each time: a parent section
            // created since the screen was first opened must be in the list
            oModel.bindList("/FieldGroups", null, [new Sorter("sequence")], [], {
                $select: "group_id,description,master_data_type_master_data_type_id,parent_group_id_group_id"
            })
                .requestContexts(0, Infinity)
                .then(function (aCtx) {
                    var aItems = [];
                    aCtx.forEach(function (c) {
                        if (!c.getProperty("parent_group_id_group_id")) {
                            aItems.push({
                                key : c.getProperty("group_id"),
                                text: c.getProperty("group_id") + " — " + c.getProperty("description"),
                                mdt : c.getProperty("master_data_type_master_data_type_id") || ""
                            });
                        }
                    });
                    oLookupsModel.setProperty("/parentGroups", aItems);
                });
        },

        _parentLookup: function (sKey) {
            if (!sKey) { return null; }
            return (this.getView().getModel("lookups").getProperty("/parentGroups") || [])
                .filter(function (p) { return p.key === sKey; })[0] || null;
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
            this.byId("inDescription").setValueState("None");
            this._oViewModel.setProperty("/isDirty", false);
            this._oViewModel.setProperty("/editMode", false);
            this._oViewModel.setProperty("/fieldSearch", "");   // another section: no search left over
            this._oViewModel.setProperty("/fieldSearchInfo", "");
            this._oViewModel.setProperty("/selectedTab", "general");
            this.byId("detailTabs").setSelectedKey("general");
            this.getView().getModel("subGroups").setProperty("/items", []);
            this.getView().getModel("assignedFields").setProperty("/items", []);
            // Also reset the tab badge counts themselves — otherwise the
            // PREVIOUS record's counts stay visible on the tab icons until
            // the user happens to click into that tab for the new record.
            this._oViewModel.setProperty("/subGroupCount", "0");
            this._oViewModel.setProperty("/assignedFieldCount", "0");

            // the Parent Section list: reloaded on every visit, so sections created or
            // changed since the screen was first opened are in it
            this._loadParentGroups();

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
                            MessageToast.show("Section not found");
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
            // technical_name is not entered: the server sets it to the Section ID
            var oContext = oListBinding.create({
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
            // These two selects are set in code, not bound: always reset them, or the
            // previously viewed section's Master Data Type / Parent Section stays selected.
            this.byId("selMasterDataType").setSelectedKey(sDefaultMDT);
            this.byId("selParentGroup").setSelectedKey(sPresetParentId || "");
            this._updateParentHint(sPresetParentId || "");
            this._refreshHeader({
                group_id                : "",
                description             : "",
                active                  : true,
                parent_group_id_group_id: sPresetParentId || null
            });
        },

        // ── Header refresh ────────────────────────────────────────────
        _refreshHeader: function (oData) {
            this._setIsSub(!!oData.parent_group_id_group_id);
            var sGroupId = oData.group_id || "";
            var sDesc    = oData.description || "";
            var sTitle   = sGroupId
                ? (sGroupId + (sDesc ? " — " + sDesc : ""))
                : "New Section";

            var oTitle = this.byId("pageTitle");
            if (oTitle) { oTitle.setText(sTitle); }

            // Update breadcrumb last item
            var oBreadcrumb = this.byId("pageBreadcrumb");
            if (oBreadcrumb) {
                oBreadcrumb.setCurrentLocationText(sGroupId || "New Section");
            }

            // Icon preview is handled by the {icon} binding on the control —
            // do NOT set it imperatively or OData v4 throws
            // "Must not change a property before it has been read".

            // Subtitle: "Main group · Business Partner · 2 sub groups · 18 assigned fields"
            var sType    = oData.parent_group_id_group_id ? "Child Section" : "Parent Section";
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
                        : "— (Parent Section)"
                );
            }
            var oAttrSequence = this.byId("attrSequence");
            if (oAttrSequence && oData.sequence !== undefined) {
                oAttrSequence.setText(String(oData.sequence));
            }
        },

        // ── Field change (dirty flag) ────────────────────────────────
        onFieldChange: function (oEvent) {
            this._oViewModel.setProperty("/isDirty", true);
            // typing a new label clears the "label already exists" error
            var oSrc = oEvent && oEvent.getSource && oEvent.getSource();
            if (oSrc && oSrc.getId() === this.byId("inDescription").getId()) { oSrc.setValueState("None"); }
        },

        onIconLiveChange: function (oEvent) {
            var sSrc = oEvent.getParameter("value");
            var oIcon = this.byId("iconPreview");
            try {
                if (oIcon) { oIcon.setSrc(sSrc); }
            } catch (e) {
                // Invalid icon string — just leave the preview
            }
            this._oViewModel.setProperty("/isDirty", true);
        },

        // Only a main group can have sub groups, so the Sub Groups tab is hidden for a sub group
        _setIsSub: function (bSub) {
            this._oViewModel.setProperty("/isSub", bSub);
            if (bSub && this._oViewModel.getProperty("/selectedTab") === "subGroups") {
                this._oViewModel.setProperty("/selectedTab", "general");
                this.byId("detailTabs").setSelectedKey("general");
            }
        },

        onParentGroupChange: function (oEvent) {
            var sKey = oEvent.getSource().getSelectedKey();
            // a child section follows its parent section's Master Data Type
            var oParent = this._parentLookup(sKey);
            if (oParent && oParent.mdt) {
                this.byId("selMasterDataType").setSelectedKey(oParent.mdt);
            }
            this._oViewModel.setProperty("/isDirty", true);
        },

        // Section Type radio: 0 = Parent Section, 1 = Child Section (picks a parent section)
        onSectionTypeChange: function (oEvent) {
            var bChild = oEvent.getParameter("selectedIndex") === 1;
            this._setIsSub(bChild);
            if (!bChild) { this.byId("selParentGroup").setSelectedKey(""); }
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
            this._oGroupNames = {};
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
                this._oGroupNames[sGroupId] = oCtx.getProperty("technical_name") || "";

                var aAllIds = [sGroupId];
                var fnFetchLevel = function (aParentIds) {
                    var aParentFilters = aParentIds.map(function (sId) {
                        return new Filter("parent_group_id_group_id", FilterOperator.EQ, sId);
                    });
                    return oModel.bindList("/FieldGroups", null, null, [
                        new Filter({ filters: aParentFilters, and: false })
                    ], {
                        $select: "group_id,description,technical_name"
                    }).requestContexts(0, Infinity).then(function (aCtx) {
                        if (!aCtx.length) { return; }
                        var aChildIds = aCtx.map(function (c) {
                            var sId = c.getProperty("group_id");
                            this._oGroupLabels[sId] = c.getProperty("description") || sId;
                            this._oGroupNames[sId] = c.getProperty("technical_name") || "";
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
                    var sSubGroup = c.getProperty("sub_group_group_id");
                    var sMainGroup = c.getProperty("main_group_group_id");
                    // Fields directly on the current section: no group header (sort_order 0, group_key "_SELF")
                    // Fields on child sections: group header with child section ID and description (sort_order 1)
                    var bSelf = (!sSubGroup && sMainGroup === sGroupId) || (sSubGroup === sGroupId);
                    var sGroupKey = bSelf ? "0_SELF" : ("1_" + (sSubGroup || sMainGroup || NO_SUBGROUP_KEY));
                    oGroupCounts[sGroupKey] = (oGroupCounts[sGroupKey] || 0) + 1;
                    aItems.push({
                        field_id            : sFid,
                        technical_name      : c.getProperty("technical_name"),
                        description         : c.getProperty("description"),
                        data_type           : c.getProperty("data_type"),
                        display_type        : c.getProperty("display_type"),
                        active              : c.getProperty("active"),
                        main_group_group_id : sMainGroup,
                        sub_group_group_id  : sSubGroup,
                        group_key           : sGroupKey,
                        sort_order          : bSelf ? 0 : 1,
                        _rowClass           : "",
                        _isSeparator        : false,
                        statusText          : c.getProperty("active") ? "Active" : "Inactive"
                    });
                }.bind(this));
                this._oGroupCounts = oGroupCounts;
                // Sort: current section first, then child sections by group_key, then by field_id
                aItems.sort(function (a, b) {
                    if (a.sort_order !== b.sort_order) { return a.sort_order - b.sort_order; }
                    if (a.group_key !== b.group_key) { return a.group_key < b.group_key ? -1 : 1; }
                    return (a.field_id || "").localeCompare(b.field_id || "");
                });
                // Count fields per group_key
                var mCnt = {};
                aItems.forEach(function (item) { mCnt[item.group_key] = (mCnt[item.group_key] || 0) + 1; });
                console.log("[MDM] assignedFields: " + aItems.length + " items, groups:", JSON.stringify(mCnt), "labels:", JSON.stringify(this._oGroupLabels));
                // Insert separator rows before each child section's fields
                var aFinal = [];
                var sLastGroup = null;
                var iFieldCount = 0;
                aItems.forEach(function (item) {
                    if (item.group_key !== sLastGroup) {
                        sLastGroup = item.group_key;
                        if (item.sort_order === 1) {
                            var sSepId = item.group_key.replace(/^1_/, "");
                            var sSepDesc = (this._oGroupLabels && this._oGroupLabels[sSepId]) || "";
                            var iCnt = mCnt[item.group_key] || 0;
                            var sSepTitle = sSepId + (sSepDesc ? " \u2014 " + sSepDesc : "") + " \u2014 " + iCnt + (iCnt === 1 ? " field" : " fields");
                            aFinal.push({
                                _isSeparator: true,
                                _sepGroupId: sSepId,
                                _rowClass: "mdmChildSectionHeader",
                                field_id: sSepTitle,
                                technical_name: "",
                                description: "",
                                data_type: "",
                                display_type: "",
                                active: true,
                                statusText: ""
                            });
                        }
                    }
                    iFieldCount++;
                    aFinal.push(item);
                }.bind(this));
                this.getView().getModel("assignedFields").setProperty("/items", aFinal);
                this._oViewModel.setProperty("/assignedFieldCount", String(iFieldCount));
                this._applyFieldSearch();   // keep a search after a reload
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load fields: " + e.message);
            });
        },

        // ── Assigned Fields search ────────────────────────────────────
        // Filters the table by field ID / technical name / description and by the
        // ID or description of the section the field is on (this one or a child
        // section). A child section's header row stays when one of its fields matches.
        _fieldMatchesSearch: function (o, sQuery) {
            if (!o || o._isSeparator) { return false; }
            var sSection = o.sub_group_group_id || o.main_group_group_id || "";
            var sLabel = (this._oGroupLabels && this._oGroupLabels[sSection]) || "";
            if (!sLabel && o.group_key === "0_SELF") { sLabel = this.byId("inDescription").getValue() || ""; }
            return [o.field_id, o.technical_name, o.description, sSection, sLabel]
                .some(function (s) { return s && String(s).toLowerCase().indexOf(sQuery) >= 0; });
        },

        onFieldSearch: function (oEvent) {
            var sValue = oEvent && oEvent.getParameter
                ? oEvent.getParameter(oEvent.getId() === "search" ? "query" : "newValue") : undefined;
            if (sValue !== undefined && sValue !== null) { this._oViewModel.setProperty("/fieldSearch", sValue); }
            this._applyFieldSearch();
        },

        _applyFieldSearch: function () {
            var oTable = this.byId("fieldsTable");
            var oBinding = oTable && oTable.getBinding("items");
            if (!oBinding) { return; }
            var sQuery = String(this._oViewModel.getProperty("/fieldSearch") || "").trim().toLowerCase();
            var aAll = this.getView().getModel("assignedFields").getProperty("/items") || [];
            var that = this;
            if (!sQuery) {
                oBinding.filter([]);
                this._oViewModel.setProperty("/fieldSearchInfo", "");
                return;
            }
            // child sections with a matching field keep their header row
            var mSections = {};
            aAll.forEach(function (o) {
                if (that._fieldMatchesSearch(o, sQuery)) { mSections[o.group_key] = true; }
            });
            oBinding.filter([new Filter({
                path: "",
                test: function (o) {
                    if (o && o._isSeparator) { return !!mSections["1_" + o._sepGroupId]; }
                    return that._fieldMatchesSearch(o, sQuery);
                }
            })]);
            var iHits = aAll.filter(function (o) { return that._fieldMatchesSearch(o, sQuery); }).length;
            this._oViewModel.setProperty("/fieldSearchInfo",
                iHits + " of " + this._oViewModel.getProperty("/assignedFieldCount") + " fields");
        },

        // After the assigned fields table renders, style separator rows
        onAssignedFieldsRendered: function () {
            setTimeout(function () {
                var oTable = this.byId("fieldsTable");
                if (!oTable) return;
                var html = oTable.getDomRef() ? oTable.getDomRef().innerHTML.substring(0, 500) : "NO DOM";
                console.log("[MDM-DEBUG] Table DOM (first 500):", html);
                console.log("[MDM-DEBUG] Items count:", oTable.getItems().length);
                oTable.getItems().forEach(function (item, idx) {
                    var ctx = item.getBindingContext("assignedFields");
                    var data = ctx ? ctx.getObject() : null;
                    if (data && data._isSeparator) {
                        console.log("[MDM-DEBUG] Sep item " + idx + ": field_id='" + data.field_id + "' class='" + data._rowClass + "' DOM=" + !!item.getDomRef());
                        if (item.getDomRef()) {
                            console.log("[MDM-DEBUG] Sep DOM HTML:", item.getDomRef().outerHTML.substring(0, 300));
                        }
                    }
                });
                this._styleSeparators();
            }.bind(this), 500);
        },

        _applyInlineSepStyle: function (oDom) {
            if (!oDom) { return; }
            oDom.style.setProperty("background-color", "#d4e6f1", "important");
            oDom.style.setProperty("border-top", "2px solid #5dade2", "important");
            oDom.style.setProperty("border-bottom", "1px solid #5dade2", "important");
            // Find content cells (skip selection checkbox cell)
            var aCells = oDom.querySelectorAll("td");
            var iFirstContent = -1;
            for (var i = 0; i < aCells.length; i++) {
                aCells[i].style.setProperty("background-color", "#d4e6f1", "important");
                if (iFirstContent < 0 && aCells[i].classList.contains("sapMListTblCell")) {
                    iFirstContent = i;
                }
            }
            if (iFirstContent < 0) { iFirstContent = 0; }
            for (var i = 0; i < aCells.length; i++) {
                if (i === iFirstContent) {
                    aCells[i].style.setProperty("overflow", "visible", "important");
                    aCells[i].style.setProperty("white-space", "nowrap", "important");
                    aCells[i].style.setProperty("display", "table-cell", "important");
                } else if (i > iFirstContent) {
                    // Keep cell visible for background but clear content
                    aCells[i].innerHTML = "";
                    aCells[i].style.setProperty("border-left", "none", "important");
                }
            }
            // Style text in the first content cell
            if (iFirstContent >= 0) {
                var aTexts = aCells[iFirstContent].querySelectorAll("a, span, bdi");
                for (var t = 0; t < aTexts.length; t++) {
                    aTexts[t].style.setProperty("color", "#1d2d3e", "important");
                    aTexts[t].style.setProperty("font-weight", "700", "important");
                    aTexts[t].style.setProperty("font-size", "0.875rem", "important");
                    aTexts[t].style.setProperty("max-width", "none", "important");
                    aTexts[t].style.setProperty("overflow", "visible", "important");
                    aTexts[t].style.setProperty("white-space", "nowrap", "important");
                }
            }
        },

        _styleSeparators: function () {
            var oTable = this.byId("fieldsTable");
            if (!oTable) { return; }
            var that = this;
            var aItems = oTable.getItems();
            aItems.forEach(function (oItem) {
                var oCtx = oItem.getBindingContext("assignedFields");
                if (!oCtx || !oCtx.getProperty("_isSeparator")) { return; }
                oItem.addStyleClass("mdmChildSectionHeader");
                var oDom = oItem.getDomRef();
                console.log("[MDM-SEP] getDomRef()=" + !!oDom +
                    (oDom ? " tag=" + oDom.tagName + " classes=" + oDom.className : "") +
                    " title=" + (oCtx.getProperty("_separatorTitle") || "?"));
                if (oDom) {
                    that._applyInlineSepStyle(oDom);
                    var computed = window.getComputedStyle(oDom);
                    console.log("[MDM-SEP] AFTER inline: bg=" + computed.backgroundColor +
                        " height=" + computed.height + " style.cssText=" + oDom.style.cssText.substring(0, 120));
                }
                // Fallback: re-apply after any re-render of this item
                if (!oItem._mdmSepDelegate) {
                    oItem._mdmSepDelegate = {
                        onAfterRendering: function () {
                            var d = oItem.getDomRef();
                            if (d) { that._applyInlineSepStyle(d); }
                        }
                    };
                    oItem.addEventDelegate(oItem._mdmSepDelegate);
                }
            });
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

            // Build the exclusion filter — skip fields already pointing at this group.
            // The null branch is essential: `<> 'G1'` never matches NULL in SQL, so
            // without it every field that has no group yet (all newly created or
            // uploaded fields) would be invisible in the very dialog that assigns
            // them to a group.
            var sExcludeField = bIsMain ? "main_group_group_id" : "sub_group_group_id";
            var oFilter = new Filter({
                filters: [
                    new Filter(sExcludeField, FilterOperator.NE, sGroupId),
                    new Filter(sExcludeField, FilterOperator.EQ, null)
                ],
                and: false
            });

            // No fixed cap: FieldMaster grows with every upload, and a 500-row
            // limit silently hid the tail of the list (BF507 onwards).
            oModel.bindList("/FieldMasters", null, [new Sorter("field_id")], [oFilter], {
                $select: "field_id,technical_name,description,data_type,display_type,active,main_group_group_id,sub_group_group_id",
                $expand: "main_group($select=group_id,description),sub_group($select=group_id,description)"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                // SAP fields this section already has (a technical name is in a section only once)
                var mHere = {};
                (this.getView().getModel("assignedFields").getProperty("/items") || []).forEach(function (o) {
                    if ((o.sub_group_group_id || o.main_group_group_id) === sGroupId) { mHere[o.technical_name] = true; }
                });
                var aItems = aCtx
                    .filter(function (c) { return c.getProperty("active") && !mHere[c.getProperty("technical_name")]; })
                    .map(function (c) {
                        var sAt = c.getProperty("sub_group_group_id") || c.getProperty("main_group_group_id") || "";
                        var sAtText = c.getProperty(c.getProperty("sub_group_group_id") ? "sub_group/description" : "main_group/description");
                        return {
                            section     : sAt,
                            section_text: sAt ? (sAtText ? sAtText + " (" + sAt + ")" : sAt) : "\u2014",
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
                    oDialog.addStyleClass("sapUiSizeCompact");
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
                           item.description.toLowerCase().indexOf(sQuery) >= 0 ||
                           item.section_text.toLowerCase().indexOf(sQuery) >= 0;
                })
                : aAll;
            oPickerModel.setProperty("/items", aFiltered);
            // Reset selected count since selection is cleared by model change
            oPickerModel.setProperty("/selectedCount", 0);
        },

        onAssignFgCancel: function () {
            if (this._oAssignFgDialog) { this._oAssignFgDialog.close(); }
        },

        // Fields without a section just go into this one. For fields that are already in
        // another section the user chooses: add them here as well (this section gets a
        // copy with the same technical name and its own value) or move them.
        onAssignFgConfirm: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sGroupId  = oCtx.getProperty("group_id");
            var sParentId = oCtx.getProperty("parent_group_id_group_id") || "";

            var oTable = Fragment.byId(this.getView().getId(), "assignFgTable");
            var aSelected = (oTable ? oTable.getSelectedItems() : []).map(function (oItem) {
                return oItem.getBindingContext("assignFgPicker").getObject();
            });
            if (!aSelected.length) { return; }

            var mNames = {}, sTwice = "";
            aSelected.forEach(function (o) {
                if (mNames[o.technical_name]) { sTwice = o.technical_name; }
                mNames[o.technical_name] = true;
            });
            if (sTwice) {
                MessageBox.error("Technical Name \"" + sTwice + "\" is selected more than once. A section can have it only once.");
                return;
            }

            var aIds = aSelected.map(function (o) { return o.field_id; });
            var aElse = aSelected.filter(function (o) { return o.section && o.section !== sParentId; });
            if (!aElse.length) { this._assignFieldsToSection(sGroupId, aIds, false); return; }

            var sAdd = "Add Here as Well", sMove = "Move Here";
            MessageBox.confirm(aElse.length + " of the selected field(s) are already in another section:\n\n" +
                aElse.slice(0, 10).map(function (o) { return o.technical_name + " \u2013 " + o.section_text; }).join("\n") +
                (aElse.length > 10 ? "\n\u2026 and " + (aElse.length - 10) + " more" : "") +
                "\n\n" + sAdd + ": the field stays there and this section gets it too, with its own Field ID and its own value. " +
                "Assign the new field to the BP roles that need it, and check its SAP table if the value belongs to another SAP field.\n\n" +
                sMove + ": the field is taken out of the other section.", {
                title: "Field Already Assigned",
                actions: [sAdd, sMove, MessageBox.Action.CANCEL],
                emphasizedAction: sAdd,
                onClose: function (sAction) {
                    if (sAction === sAdd || sAction === sMove) { this._assignFieldsToSection(sGroupId, aIds, sAction === sAdd); }
                }.bind(this)
            });
        },

        _assignFieldsToSection: function (sGroupId, aFieldIds, bKeep) {
            var oOp = this.getOwnerComponent().getModel().bindContext("/AssignFieldsToSection(...)");
            oOp.setParameter("group_id", sGroupId);
            oOp.setParameter("field_ids", aFieldIds);
            oOp.setParameter("keep", bKeep);
            oOp.execute("$direct").then(function () {
                var oRes = oOp.getBoundContext().getObject();
                if (this._oAssignFgDialog) { this._oAssignFgDialog.close(); }
                var aNew = oRes.created || [];
                if (aNew.length) {
                    MessageBox.success(oRes.message + "\n\nNew Field ID(s): " +
                        aNew.map(function (o) { return o.field_id + " (copy of " + o.copy_of + ")"; }).join(", "));
                } else { MessageToast.show(oRes.message); }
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

        // Unassign a field from the group shown on this page — mirrors
        // onAssignFgConfirm, but clears the FK instead of setting it.
        // A field can appear in a MAIN group's list either because its own
        // main_group_group_id is this group, or because its sub_group is one
        // of this main group's sub-groups (see _loadAssignedFields) — so we
        // clear whichever FK actually matches, not always main_group blindly.
        onFieldSelectionChange: function () {
            var oTable = this.byId("fieldsTable");
            var aSelected = oTable.getSelectedItems().filter(function (o) {
                var oCtx = o.getBindingContext("assignedFields");
                return oCtx && !oCtx.getProperty("_isSeparator");
            });
            this.byId("btnRemoveFields").setVisible(aSelected.length > 0);
        },

        onRemoveSelectedFields: function () {
            var oTable = this.byId("fieldsTable");
            var aSelected = oTable.getSelectedItems().filter(function (o) {
                var oCtx = o.getBindingContext("assignedFields");
                return oCtx && !oCtx.getProperty("_isSeparator");
            });
            if (!aSelected.length) { return; }
            var aFields = aSelected.map(function (o) { return o.getBindingContext("assignedFields").getObject(); });
            var oGroupCtx = this.getView().getBindingContext();
            if (!oGroupCtx) { return; }
            var sGroupId = oGroupCtx.getProperty("group_id");

            // Check if any selected fields are assigned to a BP role
            var oModel = this.getOwnerComponent().getModel();
            var aFieldIds = aFields.map(function (o) { return o.field_id; });
            var aRoleFilters = aFieldIds.map(function (id) { return new Filter("field_field_id", FilterOperator.EQ, id); });
            oModel.bindList("/BPRoleFields", null, null,
                [new Filter({ filters: aRoleFilters, and: false })],
                { $select: "role_role_id,field_field_id", $$groupId: "$direct" }
            ).requestContexts(0, 1000).then(function (aCtx) {
                var mBlocked = {};
                aCtx.forEach(function (c) {
                    var fId = c.getProperty("field_field_id");
                    var rId = c.getProperty("role_role_id");
                    if (!mBlocked[fId]) { mBlocked[fId] = []; }
                    if (mBlocked[fId].indexOf(rId) < 0) { mBlocked[fId].push(rId); }
                });
                var aBlockedFields = Object.keys(mBlocked);
                if (aBlockedFields.length) {
                    var that = this;
                    var aContent = [new sap.m.Text({ text: "Remove from the BP role(s) first, then remove from the section." }).addStyleClass("sapUiSmallMarginBottom")];
                    aBlockedFields.forEach(function (fId) {
                        aContent.push(new sap.m.Text({ text: fId + " →" }).addStyleClass("sapUiTinyMarginTop mdmBoldText"));
                        mBlocked[fId].forEach(function (r) {
                            aContent.push(new sap.m.Link({ text: r, press: function () {
                                oDlg.close();
                                that.getOwnerComponent().getRouter().navTo("bpRoleDetail", { roleId: encodeURIComponent(r.toLowerCase()) });
                            }}).addStyleClass("sapUiTinyMarginEnd"));
                        });
                    });
                    var oDlg = new sap.m.Dialog({
                        title: "Cannot Remove Fields",
                        type: "Message",
                        state: "Error",
                        content: aContent,
                        endButton: new sap.m.Button({ text: "Close", press: function () { oDlg.close(); } }),
                        afterClose: function () { oDlg.destroy(); }
                    });
                    oDlg.addStyleClass("sapUiSizeCompact");
                    oDlg.open();
                    return;
                }
                MessageBox.confirm("Remove " + aFields.length + " field(s) from this group?", {
                    title: "Remove Fields",
                    onClose: function (sAction) {
                        if (sAction !== MessageBox.Action.OK) { return; }
                        var pChain = Promise.resolve();
                        aFields.forEach(function (oItem) {
                            var sFieldToClear = oItem.sub_group_group_id === sGroupId ? "sub_group_group_id" : "main_group_group_id";
                            pChain = pChain.then(function () {
                                return oModel.bindList("/FieldMasters", null, null, [
                                    new Filter("field_id", FilterOperator.EQ, oItem.field_id)
                                ], { $select: "field_id," + sFieldToClear, $$updateGroupId: "fieldGroupRemove" })
                                    .requestContexts(0, 1).then(function (aCtxs) {
                                        if (aCtxs.length) { aCtxs[0].setProperty(sFieldToClear, null); }
                                        return oModel.submitBatch("fieldGroupRemove");
                                    });
                            });
                        });
                        pChain.then(function () {
                            MessageToast.show(aFields.length + " field(s) removed.");
                            this._loadAssignedFields();
                            this.byId("btnRemoveFields").setVisible(false);
                            oTable.removeSelections(true);
                        }.bind(this)).catch(function (e) {
                            MessageBox.error("Could not remove: " + (e.message || "Unknown error"));
                        });
                    }.bind(this)
                });
            }.bind(this));
        },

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

            // Check if field is assigned to a BP role
            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/BPRoleFields", null, null,
                [new Filter("field_field_id", FilterOperator.EQ, sFieldId)],
                { $select: "role_role_id", $$groupId: "$direct" }
            ).requestContexts(0, 100).then(function (aCtx) {
                var aRoles = aCtx.map(function (c) { return c.getProperty("role_role_id"); });
                if (aRoles.length) {
                    var that = this;
                    var oDialog = new sap.m.Dialog({
                        title: "Cannot Remove Field",
                        type: "Message",
                        state: "Error",
                        content: [
                            new sap.m.Text({ text: "Field \"" + sFieldId + "\" is assigned to the following BP role(s). Remove it from the role(s) first." }).addStyleClass("sapUiSmallMarginBottom")
                        ].concat(aRoles.map(function (r) {
                            return new sap.m.Link({ text: r, press: function () {
                                oDialog.close();
                                that.getOwnerComponent().getRouter().navTo("bpRoleDetail", { roleId: encodeURIComponent(r.toLowerCase()) });
                            }}).addStyleClass("sapUiTinyMarginEnd");
                        })),
                        endButton: new sap.m.Button({ text: "Close", press: function () { oDialog.close(); } }),
                        afterClose: function () { oDialog.destroy(); }
                    });
                    oDialog.addStyleClass("sapUiSizeCompact");
                    oDialog.open();
                    return;
                }
                MessageBox.confirm(
                    "Remove \"" + sFieldId + "\" from this group?",
                    {
                        title: "Remove Field",
                        onClose: function (sAction) {
                            if (sAction !== MessageBox.Action.OK) { return; }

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
                });
            }.bind(this));
        },

        // ── Change log tab ───────────────────────────────────────────
        // Change History tab: every change with the parameter, old and new value (server AuditLog)
        _loadChangeLog: function () {
            var oCtx = this.getView().getBindingContext();
            var sGroupId = oCtx && oCtx.getProperty("group_id");
            if (!sGroupId || this._oViewModel.getProperty("/isNew")) { this.getView().getModel("history").setProperty("/items", []); return; }
            ChangeHistory.loadLog(this.getView(), "FieldGroup", sGroupId);
        },

        _fmtDate: function (sVal) {
            if (!sVal) { return "\u2014"; }
            try { return new Date(sVal).toLocaleString(); } catch (e) { return sVal; }
        },

        // ── Save ─────────────────────────────────────────────────────
        onSave: function () {
            var sDesc    = this.byId("inDescription").getValue().trim();
            var sMDT     = this.byId("selMasterDataType").getSelectedKey();

            // Basic validation (the technical name is not entered: the server sets
            // it to the Section ID on create)
            var bIsNew = this._oViewModel.getProperty("/isNew");
            if (!sDesc) {
                MessageBox.error("Description is required.");
                return;
            }
            if (!sMDT) {
                MessageBox.error("Master Data Type is required.");
                return;
            }

            // a child section must be in the same Master Data Type as its parent section
            // a child section needs an existing parent section (not itself, and
            // a section that has child sections can't become a child itself)
            var bChild = this._oViewModel.getProperty("/isSub");
            var sParentId = bChild ? this.byId("selParentGroup").getSelectedKey() : "";
            if (bChild) {
                var sOwnId = (this.getView().getBindingContext() &&
                    this.getView().getBindingContext().getProperty("group_id")) || "";
                if (!sParentId) {
                    MessageBox.error("Parent Section is required for a child section.");
                    return;
                }
                if (sOwnId && sParentId === sOwnId) {
                    MessageBox.error("A section can't be its own parent section.");
                    return;
                }
                var aOwnKids = this.getView().getModel("subGroups").getProperty("/items") || [];
                if (!bIsNew && aOwnKids.length) {
                    MessageBox.error("This section has " + aOwnKids.length + " child section(s): " +
                        aOwnKids.map(function (o) { return o.group_id; }).join(", ") +
                        ".\n\nMove them to another parent section before making this a child section.");
                    return;
                }
            }
            var oParent = this._parentLookup(sParentId);
            if (oParent && oParent.mdt && oParent.mdt !== sMDT) {
                MessageBox.error("Master Data Type mismatch: parent section " + sParentId + " is in \"" +
                    oParent.mdt + "\", but this section is set to \"" + sMDT + "\".\n\n" +
                    "A child section must use the same Master Data Type as its parent section.");
                return;
            }

            // changing a parent section's Master Data Type moves its child sections too (done by the server)
            var oCtxMdt = this.getView().getBindingContext();
            var sOldMDT = !bIsNew && oCtxMdt ? oCtxMdt.getProperty("master_data_type_master_data_type_id") : "";
            var aKids = (sOldMDT && sOldMDT !== sMDT)
                ? (this.getView().getModel("subGroups").getProperty("/items") || []) : [];
            if (aKids.length && !this._bMdtConfirmed) {
                MessageBox.confirm("Changing the Master Data Type of this section also changes it for its " +
                    aKids.length + " child section(s):\n" + aKids.map(function (o) { return o.group_id; }).join(", ") +
                    "\n\nContinue?", {
                    title  : "Change Master Data Type",
                    onClose: function (sAction) {
                        if (sAction !== MessageBox.Action.OK) { return; }
                        this._bMdtConfirmed = true;
                        this.onSave();
                    }.bind(this)
                });
                return;
            }
            this._bMdtKids = aKids.length > 0;

            // deactivating a parent deactivates its child sections too (done by the server)
            var oCtxNow = this.getView().getBindingContext();
            var bTurnOff = !bIsNew && oCtxNow && !oCtxNow.getProperty("active");
            var aActiveKids = bTurnOff ? (this.getView().getModel("subGroups").getProperty("/items") || [])
                .filter(function (o) { return o.active; }) : [];
            if (aActiveKids.length && !this._bOffConfirmed) {
                MessageBox.confirm("Deactivating this section also deactivates its " + aActiveKids.length +
                    " active child section(s):\n" + aActiveKids.map(function (o) { return o.group_id; }).join(", ") +
                    "\n\nContinue?", {
                    title  : "Deactivate Child Sections",
                    onClose: function (sAction) {
                        if (sAction !== MessageBox.Action.OK) { return; }
                        this._bOffConfirmed = true;
                        this.onSave();
                    }.bind(this)
                });
                return;
            }
            this._bOffConfirmed = false;
            this._bMdtConfirmed = false;
            this._bReloadKids = aActiveKids.length > 0;

            this._oViewModel.setProperty("/busy", true);
            this._checkDuplicateLabel(sDesc, sMDT, sParentId).then(function (oDup) {
                if (oDup) {
                    this._oViewModel.setProperty("/busy", false);
                    var oIn = this.byId("inDescription");
                    oIn.setValueState("Error");
                    oIn.setValueStateText("This label already exists (Section ID " + oDup.group_id + ").");
                    MessageBox.error("The label \"" + sDesc + "\" already exists for " +
                        (sParentId ? "a child section of parent section " + sParentId : "a parent section") +
                        " in Master Data Type \"" + sMDT + "\" (Section ID " + oDup.group_id + ").\n\nEnter a different label.");
                    return;
                }
                this.byId("inDescription").setValueState("None");
                try {
                    this._submitGroup(bIsNew, sMDT);
                } catch (oErr) {
                    this._oViewModel.setProperty("/busy", false);
                    MessageBox.error("Save failed: " + ((oErr && oErr.message) || "Unknown error"));
                }
            }.bind(this));
        },

        // Another section with the same label at the same level of the same Master Data
        // Type (parent sections among parent sections, child sections under the same
        // parent). Case and extra spaces are ignored. Resolves the duplicate or null.
        // Checked on create and on every edit; the server enforces the same rule.
        _checkDuplicateLabel: function (sDesc, sMDT, sParentId) {
            var norm = function (v) { return String(v || "").trim().replace(/\s+/g, " ").toUpperCase(); };
            var oCtx = this.getView().getBindingContext();
            var sOwnId = (oCtx && oCtx.getProperty("group_id")) || "";
            return this.getOwnerComponent().getModel()
                .bindList("/FieldGroups", null, null,
                    [new Filter("master_data_type_master_data_type_id", FilterOperator.EQ, sMDT)],
                    { $select: "group_id,description,parent_group_id_group_id" })
                .requestContexts(0, 5000)
                .then(function (aCtx) {
                    return aCtx.map(function (c) { return c.getObject(); }).filter(function (g) {
                        return g.group_id !== sOwnId &&
                            (g.parent_group_id_group_id || "") === (sParentId || "") &&
                            norm(g.description) === norm(sDesc);
                    })[0] || null;
                })
                .catch(function () { return null; });   // lookup failed: the server still checks
        },

        _submitGroup: function (bIsNew, sMDT) {
            var oCtx = this.getView().getBindingContext();
            if (oCtx) {
                // description, sequence, icon are TWO-WAY bound in the
                // view, so their edits are already pending — do NOT set them here.
                // Only the two Select controls are unbound and must be written back.
                //
                // group_id is the KEY and is generated by the server on create
                // (the technical name too).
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
                // Parent Section counts only when Section Type is "Child Section"
                oCtx.setProperty("parent_group_id_group_id",
                    (this._oViewModel.getProperty("/isSub") && this.byId("selParentGroup").getSelectedKey()) || null);
            }

            var oModel = this.getOwnerComponent().getModel();
            oModel.submitBatch("fieldGroupUpdate")
                .then(function () {
                    // submitBatch resolves even when the server rejects the change: the
                    // change then stays pending. Show the server's message instead of
                    // "saved", and drop the rejected change.
                    if (oModel.hasPendingChanges("fieldGroupUpdate")) {
                        var aMsg = Messaging.getMessageModel().getData().filter(function (m) {
                            return m.getType() === "Error" && m.getTechnical && m.getTechnical();
                        });
                        var sErr = aMsg.length ? aMsg[aMsg.length - 1].getMessage() : "The server rejected the change.";
                        if (!bIsNew) { oModel.resetChanges("fieldGroupUpdate"); }
                        throw new Error(sErr);
                    }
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
                    MessageToast.show("Section saved successfully.");

                    if (bWasCreated) {
                        // Navigate back to the list so it reloads with the new row.
                        // Delay slightly so the toast actually paints before the
                        // route change tears the page down.
                        this._oCreateListBinding = null;
                        this._oViewModel.setProperty("/leaveOk", true);   // saved: leave without asking
                        setTimeout(this.onNavBack.bind(this), 300);
                    } else if (oCtx) {
                        this._oViewModel.setProperty("/editMode", false);
                        if (this._bReloadKids) {
                            this._bReloadKids = false;
                            MessageToast.show("Section saved. Its child sections were deactivated too.");
                            this._loadSubGroups();
                        }
                        if (this._bMdtKids) {
                            this._bMdtKids = false;
                            MessageToast.show("Section saved. Its child sections moved to the new Master Data Type too.");
                        }
                        // Edit — reload from the server (the expanded Master Data Type and
                        // child sections may have changed), then refresh the header
                        this.getView().getElementBinding().refresh();
                        this._loadParentGroups();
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
            // new record: going back to the list asks "discard?" once (util/LeaveGuard)
            if (this._oViewModel.getProperty("/isNew")) { this.onNavBack(); return; }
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

        // ── Navigation ───────────────────────────────────────────────
        onCopySection: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sGroupId = oCtx.getProperty("group_id");
            var sDesc = oCtx.getProperty("description") || "";
            var sMdt = oCtx.getProperty("master_data_type_master_data_type_id") || "";
            var bIsChild = !!oCtx.getProperty("parent_group_id_group_id");

            MessageBox.confirm(
                "Create a copy of section \"" + sDesc + "\"?\n\n" +
                "All field assignments will be copied to the new section." +
                (bIsChild ? "" : "\nChild sections will NOT be copied."),
                {
                    title: "Copy Section",
                    onClose: function (sAction) {
                        if (sAction !== MessageBox.Action.OK) { return; }
                        this._oViewModel.setProperty("/busy", true);
                        var oModel = this.getOwnerComponent().getModel();

                        // 1. Create the new section
                        var oOp = oModel.bindContext("/CopySection(...)");
                        oOp.setParameter("source_group_id", sGroupId);
                        oOp.execute("$direct").then(function () {
                            var oRes = oOp.getBoundContext().getObject();
                            this._oViewModel.setProperty("/busy", false);
                            MessageToast.show("Section copied as " + oRes.group_id);
                            this.getOwnerComponent().getRouter().navTo("fieldGroupDetail", {
                                groupId: encodeURIComponent(oRes.group_id.toLowerCase())
                            });
                        }.bind(this)).catch(function (e) {
                            this._oViewModel.setProperty("/busy", false);
                            MessageBox.error("Copy failed: " + (e.message || "Unknown error"));
                        }.bind(this));
                    }.bind(this)
                }
            );
        },

        onAssignedFieldLinkPress: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("assignedFields");
            if (!oCtx) { return; }
            if (oCtx.getProperty("_isSeparator")) {
                // Navigate to the child section
                var sSepId = oCtx.getProperty("_sepGroupId");
                if (sSepId) {
                    this.getOwnerComponent().getRouter().navTo("fieldGroupDetail", { groupId: encodeURIComponent(sSepId.toLowerCase()) });
                }
            } else {
                // Navigate to the field
                var sFieldId = oCtx.getProperty("field_id");
                if (sFieldId) {
                    this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", { fieldId: encodeURIComponent(sFieldId) });
                }
            }
        },

        onFieldLinkPress: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("assignedFields");
            if (!oCtx || oCtx.getProperty("_isSeparator")) { return; }
            var sFieldId = oCtx.getProperty("field_id");
            if (sFieldId) {
                this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", { fieldId: encodeURIComponent(sFieldId) });
            }
        },

        onNavBack: function () {
            var oHistory = sap.ui.core.routing.History.getInstance();
            if (oHistory.getPreviousHash() !== undefined) {
                window.history.go(-1);
            } else {
                this.getOwnerComponent().getRouter().navTo("fieldGroups");
            }
        }
    });
});