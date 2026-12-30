sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/core/Fragment",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "mdm/portal/controller/AssignFieldsHelper",
    "mdm/portal/controller/FieldAssignmentEditHelper",
    "mdm/portal/util/TechnicalName",
    "mdm/portal/util/SectionOrder"
], function (
    Controller, Fragment, JSONModel, Filter, FilterOperator, Sorter,
    MessageToast, MessageBox, AssignFieldsHelper, FieldAssignmentEditHelper, TechnicalName, SectionOrder
) {
    "use strict";

    // the screen layout of a role field (BPRoleField), edited in the Field Assignment tab
    var LAYOUT_COLS = ["line_number", "line_position", "line_label", "desc_display"];
    var toInt = function (v) {
        var s = String(v === null || v === undefined ? "" : v).trim();
        return /^\d+$/.test(s) && parseInt(s, 10) > 0 ? parseInt(s, 10) : null;
    };

    return Controller.extend("mdm.portal.controller.BPRoleDetail", Object.assign({}, AssignFieldsHelper, FieldAssignmentEditHelper, {

        onInit: function () {
            this._oViewModel = new JSONModel({
                busy             : false,
                isNew            : false,
                editMode         : false,
                isDirty          : false,
                groupsOnly       : false,
                fieldSearch      : "",      // Field Assignment search text
                fieldSearchInfo  : "",
                sectionTicked    : false,         // a whole section is ticked (Edit mode)
                sectionBtnText   : "Deactivate",
                selectedTab      : "general",
                fieldCount       : "0",
                prereqCount      : "0",
                prereqRolesCount : "0",
                isCustomer       : true,
                isVendor         : false
            });
            this.getView().setModel(this._oViewModel, "view");
            this.getView().setModel(new JSONModel({ items: [] }), "assigned");
            this.getView().getModel("assigned").setSizeLimit(5000);   // default 100: a role can have more fields
            this.getView().setModel(new JSONModel({ items: [] }), "prereq");
            this.getView().setModel(new JSONModel({ items: [] }), "prereqroles");

            // Field assignments picked while creating a new role, before it
            // has a real role_id to attach them to on the backend — see
            // onAssignFields / _addStagedFields / _persistPendingFields.
            this._aPendingFields = [];

            // Saved order of the role's sections, or the one set by dragging a group
            // header (then _bOrderDirty, saved with the role)
            this._aSectionOrder = [];
            this._bOrderDirty   = false;
            this._mInactive     = {};       // section id -> true: deactivated for this role
            this._bInactiveDirty = false;
            this._oEditModeBinding = this._oViewModel.bindProperty("/editMode");
            this._oEditModeBinding.attachChange(function () {
                var bEdit = !!this._oViewModel.getProperty("/editMode");
                this.byId("fieldsTable").toggleStyleClass("mdmSectionDrag", bEdit);
                // Remove Selected only in edit mode: leaving it (Cancel, Save, back)
                // drops the ticks, so the button does not stay behind
                if (!bEdit) {
                    this.byId("fieldsTable").removeSelections(true);
                    this.byId("btnRemoveSelected").setVisible(false);
                    this._syncSectionChecks();
                }
                this._oViewModel.setProperty("/groupsOnly", false);
                this.onGroupsOnly();
            }.bind(this));

            this._loadLookups();

            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("bpRoleDetail").attachPatternMatched(this._onRouteMatched, this);
        },

        _loadLookups: function () {
            var oModel = this.getOwnerComponent().getModel();
            var oLookups = new JSONModel({ masterDataTypes: [] });
            this.getView().setModel(oLookups, "lookups");
            oModel.bindList("/MasterDataTypes", null, [new Sorter("sequence")])
                .requestContexts(0, 50)
                .then(function (aCtx) {
                    oLookups.setProperty("/masterDataTypes", aCtx.map(function (c) {
                        return { key: c.getProperty("master_data_type_id"), text: c.getProperty("description") };
                    }));
                }.bind(this));
        },

        // ── Master Data Type radio helpers ────────────────────────────
        // RadioButtonGroup has no selectedKey, so map the FK key <-> index
        // against this fixed list. formatScopeIndex resolves a key to the
        // matching button index (or an out-of-range index for no match, the
        // supported way to show the group with nothing selected); the result
        // is applied imperatively via setSelectedIndex() at the exact moment
        // account_scope becomes known (existing role loaded / new role
        // defaulted / role copied), rather than through a declarative binding.
        _mdtList: function () {
            return [
                { key: "CUSTOMER", text: "Customer" },
                { key: "VENDOR",   text: "Vendor" },
                { key: "BOTH",     text: "Both" }
            ];
        },
        _scopeLabel: function (sKey) {
            var m = { CUSTOMER: "Customer", VENDOR: "Vendor", BOTH: "Both" };
            return m[sKey] || "";
        },
        // Resolves an account_scope key to its button index. Called directly
        // (not as a binding formatter) wherever the radio selection needs to
        // be applied or read back.
        formatScopeIndex: function (sKey) {
            var aList = this._mdtList();
            for (var i = 0; i < aList.length; i++) {
                if (aList[i].key === sKey) { return i; }
            }
            return aList.length;
        },
        _getMDTKey: function () {
            var bCust = this._oViewModel.getProperty("/isCustomer");
            var bVend = this._oViewModel.getProperty("/isVendor");
            if (bCust && bVend) { return "BOTH"; }
            if (bCust) { return "CUSTOMER"; }
            if (bVend) { return "VENDOR"; }
            return "";
        },
        _setScopeCheckboxes: function (sKey) {
            this._oViewModel.setProperty("/isCustomer", sKey === "CUSTOMER" || sKey === "BOTH");
            this._oViewModel.setProperty("/isVendor", sKey === "VENDOR" || sKey === "BOTH");
        },
        onBpTypeChange: function () {
            var sKey = this._getMDTKey();
            var oCtx = this.getView().getBindingContext();
            if (oCtx && sKey) { oCtx.setProperty("account_scope", sKey); }
            this.onFieldChange();
        },

        _onRouteMatched: function (oEvent) {
            var sRaw = decodeURIComponent(oEvent.getParameter("arguments").roleId);
            var sId = (sRaw === "NEW") ? sRaw : sRaw.toUpperCase();
            this._oRouteArgs = oEvent.getParameter("arguments");
            this._pGroupParents = null;   // sections (Field Groups) read again: new / renamed ones show their name
            this._oViewModel.setProperty("/isDirty", false);
            this._oViewModel.setProperty("/editMode", false);
            this._oViewModel.setProperty("/fieldSearch", "");   // another role: no search left over
            this._oViewModel.setProperty("/fieldSearchInfo", "");
            this._oViewModel.setProperty("/selectedTab", "general");
            this.byId("detailTabs").setSelectedKey("general");
            this.getView().getModel("assigned").setProperty("/items", []);
            this.getView().getModel("prereq").setProperty("/items", []);
            this.getView().getModel("prereqroles").setProperty("/items", []);
            this._aPendingFields = [];
            this._aSectionOrder  = [];
            this._bOrderDirty    = false;
            this._mInactive      = {};
            this._bInactiveDirty = false;
            this._oViewModel.setProperty("/fieldCount", "0");
            this._oViewModel.setProperty("/prereqCount", "0");
            this._oViewModel.setProperty("/prereqRolesCount", "0");

            if (sId === "NEW") {
                this._createNew();
            } else {
                this._bindRole(sId);
            }
        },

        _bindRole: function (sId) {
            this._oViewModel.setProperty("/isNew", false);
            this._oViewModel.setProperty("/busy",  true);

            var sPath = "/BPRoles('" + sId + "')";
            this.getView().bindObject({
                path      : sPath,
                parameters: {
                    $select        : "role_id,technical_name,description,sequence,active,account_scope,master_data_type_master_data_type_id",
                    $expand        : "master_data_type($select=master_data_type_id,description)",
                    $$updateGroupId: "bpRoleUpdate"
                },
                events: {
                    dataReceived: function (oEvt) {
                        this._oViewModel.setProperty("/busy", false);
                        var oError = oEvt.getParameter("error");
                        if (oError) {
                            MessageBox.error("Could not load role: " + (oError.message || "Unknown error"));
                            return;
                        }
                        var oCtx = this.getView().getBindingContext();
                        if (!oCtx) {
                            MessageToast.show("Role not found");
                            this.onNavBack();
                            return;
                        }
                        oCtx.requestObject().then(function (oData) {
                            if (!oData) { return; }
                            this._refreshHeader(oData);
                            this._setScopeCheckboxes(oData.account_scope);
                            // Load all three tab badge counts eagerly, right when
                            // the record loads — not lazily on tab-select.
                            this._loadAssignedFields();
                            this._loadPrereqFields();
                            this._loadPrereqRoles();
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

            // Reset any pending changes and unbind the view first.
            // Without this, OData V4 carries over data from the previous
            // binding context into the new transient CREATE context.
            oModel.resetChanges("bpRoleUpdate");
            this.getView().unbindObject();

            // If a previous transient context exists (user navigated away
            // without saving), discard it before creating a new one.
            if (this._oCreateListBinding) {
                try { this._oCreateListBinding.destroy(); } catch (e) {}
                this._oCreateListBinding = null;
            }

            var oListBinding = oModel.bindList("/BPRoles", null, [], [], {
                $$updateGroupId: "bpRoleUpdate"
            });
            var oContext = oListBinding.create({
                technical_name                      : "",
                description                         : "",
                master_data_type_master_data_type_id: "BUSINESS PARTNER",
                account_scope                       : "CUSTOMER",
                initial_bp_required                 : false,
                sequence                            : 1,
                active                              : true
            });
            this._oCreateListBinding = oListBinding;
            this.getView().setBindingContext(oContext);
            this._setScopeCheckboxes("CUSTOMER");
            this._refreshHeader({ role_id: "", description: "", active: true });

            // Explicitly clear the input fields to prevent stale values
            // from the previous route visit bleeding through
            var oTechInput   = this.byId("inTechnicalName");
            var oDescInput   = this.byId("inDescription");
            var oSeqInput    = this.byId("inSequence");
            if (oTechInput)   { oTechInput.setValue(""); }
            if (oDescInput)   { oDescInput.setValue(""); }
            if (oSeqInput)    { oSeqInput.setValue("1"); }
        },

        _refreshHeader: function (oData) {
            var sId   = oData.role_id || "";
            var sDesc = oData.description || "";
            var sTitle = sId ? (sId + (sDesc ? " \u2014 " + sDesc : "")) : "New BP Role";

            var oTitle = this.byId("pageTitle");
            if (oTitle) { oTitle.setText(sTitle); }
            var oCrumb = this.byId("pageBreadcrumb");
            if (oCrumb) { oCrumb.setCurrentLocationText(sId || "New BP Role"); }
        },

        _truthy: function (v) {
            if (typeof v === "string") {
                var s = v.trim().toLowerCase();
                return (s === "yes" || s === "true" || s === "1" || s === "active" || s === "x");
            }
            return v === true || v === 1;
        },

        // ── Formatters for field status ──────────────────────────────
        formatStatusText: function (sStatus) {
            if (sStatus === "REQUIRED") { return "Required"; }
            if (sStatus === "OPTIONAL") { return "Optional"; }
            if (sStatus === "SUPPRESS") { return "Suppress"; }
            return sStatus || "—";
        },
        formatStatusState: function (sStatus) {
            if (sStatus === "REQUIRED") { return "Warning"; }
            if (sStatus === "OPTIONAL") { return "Information"; }
            if (sStatus === "SUPPRESS") { return "None"; }
            return "None";
        },

        onFieldChange: function () {
            this._oViewModel.setProperty("/isDirty", true);
        },

        // ── Tab select ───────────────────────────────────────────────
        onTabSelect: function (oEvent) {
            var sKey = oEvent.getParameter("key");
            this._oViewModel.setProperty("/selectedTab", sKey);
            if (sKey === "fields")      { this._loadAssignedFields(); }
            if (sKey === "prereq")      { this._loadPrereqFields(); }
            if (sKey === "prereqroles") { this._loadPrereqRoles(); }
            if (sKey === "changelog")   { this._loadChangeLog(); }
        },

        _roleId: function () {
            var oCtx = this.getView().getBindingContext();
            return oCtx ? oCtx.getProperty("role_id") : null;
        },

        // ── Group hierarchy helper (shared by Field Assignment & Prerequisite Fields) ──
        // A field's own main_group_group_id is set once, at the time it's
        // assigned to a sub-group, from whatever that sub-group's parent was
        // *then*. If the sub-group is later re-parented under a different
        // main group (or moved out from under one entirely), that stored FK
        // doesn't follow it — same reasoning as FieldGroups.controller.js's
        // _loadFieldCounts rollup fix. So rather than trust it, walk the
        // *current* FieldGroup tree from the field's sub_group up to find
        // its real root whenever a sub_group is present.
        _getGroupParentMap: function () {
            if (this._pGroupParents) { return this._pGroupParents; }
            var oModel = this.getOwnerComponent().getModel();
            this._pGroupParents = oModel.bindList("/FieldGroups", null, null, null, {
                $select: "group_id,parent_group_id_group_id,description,sequence"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var oParentOf = {};
                this._mGroupDesc = {};
                this._mGroupSeq  = {};
                aCtx.forEach(function (c) {
                    var sId = c.getProperty("group_id");
                    oParentOf[sId] = c.getProperty("parent_group_id_group_id") || null;
                    this._mGroupDesc[sId] = c.getProperty("description") || "";
                    this._mGroupSeq[sId]  = c.getProperty("sequence") || 0;
                }.bind(this));
                return oParentOf;
            }.bind(this)).catch(function () {
                return {}; // fall back to whatever's stored on the field if this fails
            });
            return this._pGroupParents;
        },
        // Group (section) description for display, falling back to its ID.
        _groupText: function (sGroupId) {
            return (this._mGroupDesc && this._mGroupDesc[sGroupId]) || sGroupId || "";
        },
        // "Main ▸ Sub" display text using section descriptions.
        _groupPath: function (sMain, sSub) {
            return this._groupText(sMain) +
                (sSub && sSub !== sMain ? " ▸ " + this._groupText(sSub) : "");
        },
        _findRootGroup: function (sGroupId, oParentOf) {
            var sCurrent = sGroupId;
            var oSeen = {}; // guards against a cyclic parent reference
            while (oParentOf[sCurrent] && !oSeen[sCurrent]) {
                oSeen[sCurrent] = true;
                sCurrent = oParentOf[sCurrent];
            }
            return sCurrent;
        },

        // ── Field Assignment tab ─────────────────────────────────────
        _loadAssignedFields: function () {
            // A new, unsaved role has nothing on the backend to load yet —
            // its "assigned" items are whatever's staged in _aPendingFields,
            // already rendered by _addStagedFields/_refreshAssignedFromPending.
            // Without this guard, once a Role Name has been typed in (so
            // _roleId() below is no longer empty), switching to this tab
            // would query the backend for that not-yet-existent role_id,
            // get nothing back, and wipe out the staged fields.
            if (this._oViewModel.getProperty("/isNew")) { return; }

            var sRole = this._roleId();
            if (!sRole) { return; }
            var oModel = this.getOwnerComponent().getModel();

            // Prereq field set — to flag the Prerequisite column
            var pPrereq = oModel.bindList("/BPRolePrereqFields", null, null, [
                new Filter("role_role_id", FilterOperator.EQ, sRole)
            ], { $select: "field_field_id" }).requestContexts(0, Infinity)
                .then(function (aCtx) {
                    var oSet = {};
                    aCtx.forEach(function (c) { oSet[c.getProperty("field_field_id")] = true; });
                    return oSet;
                });

            var pOrder = oModel.bindList("/BPRoleSections", null, [new Sorter("sequence")], [
                new Filter("role_role_id", FilterOperator.EQ, sRole)
            ], { $select: "role_role_id,section_id,sequence" }).requestContexts(0, Infinity)
                .then(function (aCtx) {
                    return aCtx.map(function (c) { return c.getProperty("section_id"); });
                });

            var pInactive = oModel.bindList("/BPRoleInactiveSections", null, null, [
                new Filter("role_role_id", FilterOperator.EQ, sRole)
            ], { $select: "role_role_id,section_id" }).requestContexts(0, Infinity)
                .then(function (aCtx) {
                    return aCtx.reduce(function (m, c) { m[c.getProperty("section_id")] = true; return m; }, {});
                });

            Promise.all([pPrereq, this._getGroupParentMap(), pOrder, pInactive]).then(function (aResults) {
                var oPrereqSet = aResults[0];
                var oParentOf  = aResults[1];
                return oModel.bindList("/BPRoleFields", null,
                    [
                        new Sorter("field/main_group_group_id"),
                        new Sorter("field/sub_group_group_id"),
                        new Sorter("sequence")
                    ],
                    [new Filter("role_role_id", FilterOperator.EQ, sRole)],
                    {
                        $expand: "field($select=field_id,technical_name,description,data_type,main_group_group_id,sub_group_group_id,length,search_help_search_help_id)",
                        $select: "role_role_id,field_field_id,field_status,sequence," + LAYOUT_COLS.join(",")
                    }
                ).requestContexts(0, Infinity).then(function (aCtx) {
                    // Guard against the view having been torn down while this
                    // async request was in flight — e.g. the user switched to
                    // a different role or navigated away right after opening
                    // the Field Assignment tab. Without this check, controls
                    // like the "fieldsTable" can be undefined here and crash
                    // with "Cannot read properties of undefined (reading 'setText')".
                    var oView = this.getView();
                    if (!oView || oView.bIsDestroyed) { return; }

                    var aItems = aCtx.map(function (c) {
                        var sSub = c.getProperty("field/sub_group_group_id") || "";
                        // Derived from the live group tree when a sub-group is
                        // set (see _findRootGroup above); only falls back to
                        // the field's own stored FK when there's no sub-group
                        // to derive it from.
                        var sMain = sSub
                            ? this._findRootGroup(sSub, oParentOf)
                            : (c.getProperty("field/main_group_group_id") || "");
                        var sFid  = c.getProperty("field_field_id");
                        return this._withLayout({
                            field_id       : sFid,
                            technical_name : c.getProperty("field/technical_name") || "",
                            description    : c.getProperty("field/description") || "",
                            data_type      : c.getProperty("field/data_type")   || "",
                            main_group     : sMain,
                            sub_group      : sSub,
                            group_key      : sMain + "||" + sSub,
                            group_path     : this._groupPath(sMain, sSub),
                            field_status   : c.getProperty("field_status"),
                            sequence       : c.getProperty("sequence"),
                            is_prerequisite: !!oPrereqSet[sFid],
                            _visible       : true
                        }, c.getObject(), c.getProperty("field/length"), c.getProperty("field/search_help_search_help_id"));
                    }.bind(this));

                    // Insert a hidden item for each parent that has no direct fields
                    // so the sorter creates a parent group header
                    var mHasDirect = {};
                    aItems.forEach(function (o) { if (o.main_group && !o.sub_group) { mHasDirect[o.main_group] = true; } });
                    var mParentAdded = {};
                    aItems.slice().forEach(function (o) {
                        if (o.main_group && !mHasDirect[o.main_group] && !mParentAdded[o.main_group]) {
                            mParentAdded[o.main_group] = true;
                            aItems.push({
                                field_id: "", technical_name: "", description: "",
                                data_type: "", main_group: o.main_group, sub_group: "",
                                group_key: o.main_group + "||", group_path: "",
                                sequence: -9999, field_status: "OPTIONAL",
                                _parentPlaceholder: true, _visible: true
                            });
                        }
                    });

                    // Sort client-side: main group → sub group → sequence
                    aItems.sort(function (a, b) {
                        if (a.main_group < b.main_group) { return -1; }
                        if (a.main_group > b.main_group) { return  1; }
                        if (a.sub_group  < b.sub_group)  { return -1; }
                        if (a.sub_group  > b.sub_group)  { return  1; }
                        return (a.sequence || 0) - (b.sequence || 0);
                    });

                    // Still in Edit mode (e.g. reloaded after the field dialog): keep the
                    // layout changes not saved yet
                    if (this._oViewModel.getProperty("/editMode")) {
                        var mDirty = {};
                        (this.getView().getModel("assigned").getProperty("/items") || []).forEach(function (o) {
                            if (o._dirty) { mDirty[o.field_id] = o; }
                        });
                        aItems.forEach(function (o) {
                            var d = mDirty[o.field_id];
                            if (!d) { return; }
                            LAYOUT_COLS.forEach(function (k) { o[k] = d[k]; });
                            o._dirty = true;
                        });
                    }

                    // an order dragged but not saved yet stays
                    if (!this._bOrderDirty) { this._aSectionOrder = aResults[2]; }
                    if (!this._bInactiveDirty) { this._mInactive = aResults[3]; }
                    // a section without fields is not part of the role any more
                    var mUsed = {};
                    aItems.forEach(function (o) { mUsed[o.sub_group || o.main_group] = true; });
                    this._aSectionOrder = this._aSectionOrder.filter(function (s) { return mUsed[s]; });
                    Object.keys(this._mInactive).forEach(function (s) { if (!mUsed[s]) { delete this._mInactive[s]; } }.bind(this));

                    this.getView().getModel("assigned").setProperty("/items", aItems);
                    this._oViewModel.setProperty("/fieldCount", String(aItems.filter(function (o) { return !o._parentPlaceholder; }).length));
                    if (this._oViewModel.getProperty("/fieldSearch")) { this._applyFieldSearch(); }   // keep the search after a reload

                    // Apply grouping to the table binding
                    this._applyFieldTableGrouping();
                }.bind(this));
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load assigned fields: " + e.message);
            });
        },

        // ── Field Assignment tab — screen layout ─────────────────────
        // Line Number, Position, Line Label and Description Position of each field are
        // edited in the table (Edit mode) and saved with the role (onSave). Max Length
        // is the field's own (Maintain Fields), shown for reference.

        // adds the layout values of the stored row oStored to an "assigned" item
        _withLayout: function (oItem, oStored, iLength, sSearchHelp) {
            LAYOUT_COLS.forEach(function (k) {
                var v = oStored[k];
                if (v !== undefined) { oItem[k] = v === null ? "" : v; }
                else if (oItem[k] === undefined) { oItem[k] = ""; }
            });
            if (!oItem.desc_display) { oItem.desc_display = "NONE"; }
            oItem.field_length    = iLength || null;
            oItem.has_search_help = !!sSearchHelp;
            oItem._dirty          = false;
            return oItem;
        },

        // field_id → { length, search_help_search_help_id } of the given fields
        _fieldInfo: function (aIds) {
            if (!aIds.length) { return Promise.resolve({}); }
            return this.getOwnerComponent().getModel().bindList("/FieldMasters", null, null, [
                new Filter({ filters: aIds.map(function (s) { return new Filter("field_id", FilterOperator.EQ, s); }), and: false })
            ], { $select: "field_id,length,search_help_search_help_id" }).requestContexts(0, Infinity).then(function (aCtx) {
                var m = {};
                aCtx.forEach(function (c) { m[c.getProperty("field_id")] = c.getObject(); });
                return m;
            }).catch(function () { return {}; });
        },

        // the layout of an item as BPRoleField values
        _layoutValues: function (o) {
            var iLine = toInt(o.line_number);
            return {
                line_number  : iLine,
                line_position: iLine ? toInt(o.line_position) : null,
                line_label   : String(o.line_label || "").trim() || null,
                desc_display : o.desc_display === "BESIDE" ? "BESIDE" : "NONE"
            };
        },

        onLayoutChange: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("assigned");
            if (oCtx) { oCtx.getModel().setProperty(oCtx.getPath() + "/_dirty", true); }
            this._oViewModel.setProperty("/isDirty", true);
        },

        // Saves the changed layout rows of an existing role (SaveRoleFieldLayout: the same
        // checks as the upload). Resolves true when saved (or nothing to save); false
        // when the server found errors, which are shown.
        _saveFieldLayout: function () {
            var aItems = this.getView().getModel("assigned").getProperty("/items") || [];
            var aDirty = aItems.filter(function (o) { return o._dirty; });
            if (!aDirty.length && !this._bOrderDirty && !this._bInactiveDirty) { return Promise.resolve(true); }
            var aBad = [];
            aDirty.forEach(function (o) {
                ["line_number", "line_position"].forEach(function (k) {
                    var s = String(o[k] === null || o[k] === undefined ? "" : o[k]).trim();
                    if (s && !toInt(s)) { aBad.push((o.technical_name || o.field_id) + ": " + s + " is not a whole number greater than 0."); }
                });
            });
            if (aBad.length) {
                MessageBox.error("Correct the field layout:\n\n" + aBad.join("\n"));
                return Promise.resolve(false);
            }
            var oOp = this.getOwnerComponent().getModel().bindContext("/SaveRoleFieldLayout(...)");
            oOp.setParameter("role_id", this._roleId());
            oOp.setParameter("section_order", this._bOrderDirty ? this._aSectionOrder : []);
            this._setInactiveParams(oOp);
            oOp.setParameter("rows", aDirty.map(function (o) {
                var L = this._layoutValues(o);
                var str = function (v) { return v === null || v === undefined ? "" : String(v); };
                return { field_id: o.field_id, field_status: o.field_status || "",
                         line_number: str(L.line_number), line_position: str(L.line_position), line_label: L.line_label || "",
                         desc_display: L.desc_display };
            }.bind(this)));
            return oOp.execute("$direct").then(function () {
                var oRes = oOp.getBoundContext().getObject();
                if (oRes.success) { this._bOrderDirty = false; this._bInactiveDirty = false; return true; }
                var a = (oRes.errors || []).slice(0, 25).map(function (e) { return e.message; });
                MessageBox.error(oRes.message, { title: "Field layout not saved", details: a.join("<br>") });
                return false;
            }.bind(this));
        },

        // ── Field Assignment tab — staged mode (new, unsaved role) ────
        // A brand-new role has no role_id yet, so field picks made before
        // the first Save can't be posted to /BPRoleFields — there's nothing
        // for them to point at. Instead they're kept here, in memory, in
        // exactly the shape _loadAssignedFields would have produced, so the
        // same "assigned" table/grouping/row-press logic works unchanged
        // whether the role is new or already saved. _persistPendingFields
        // creates them for real once Save gives the role an actual role_id.
        _addStagedFields: function (aNewRows) {
            this._getGroupParentMap().then(function (oParentOf) {
                var aMapped = aNewRows.map(function (o) {
                    var sSub  = o.sub_group || "";
                    var sMain = sSub ? this._findRootGroup(sSub, oParentOf) : (o.main_group || "");
                    return {
                        field_id       : o.field_id,
                        technical_name : o.technical_name || "",
                        description    : o.description || "",
                        data_type      : o.data_type    || "",
                        display_type   : o.display_type || "",
                        main_group     : sMain,
                        sub_group      : sSub,
                        group_key      : sMain + "||" + sSub,
                        group_path     : this._groupPath(sMain, sSub),
                        field_status   : o.field_status,
                        sequence       : o.sequence,
                        _visible       : true,
                        default_value  : "",
                        read_only      : false,
                        is_prerequisite: false,
                        // a new field's Line Label starts as the field's label
                        line_label     : o.description || ""
                    };
                }.bind(this));

                this._aPendingFields = (this._aPendingFields || []).concat(aMapped);
                this._refreshAssignedFromPending();
                // the fields' Max Length and search help, for the layout columns
                this._fieldInfo(aMapped.map(function (o) { return o.field_id; })).then(function (mInfo) {
                    aMapped.forEach(function (o) {
                        var f = mInfo[o.field_id] || {};
                        this._withLayout(o, {}, f.length, f.search_help_search_help_id);
                    }.bind(this));
                    this.getView().getModel("assigned").refresh(true);
                }.bind(this));
                this._oViewModel.setProperty("/isDirty", true);
                MessageToast.show(aNewRows.length + " field(s) added — they'll be saved with the role.");
            }.bind(this));
        },

        _refreshAssignedFromPending: function () {
            var aItems = (this._aPendingFields || []).slice();
            this.getView().getModel("assigned").setProperty("/items", aItems);
            this._oViewModel.setProperty("/fieldCount", String(aItems.length));
            this._applyFieldTableGrouping();
        },

        _removeStagedField: function (oRowData) {
            var aPending = this._aPendingFields || [];
            var iIdx = aPending.indexOf(oRowData);
            if (iIdx === -1) {
                iIdx = aPending.findIndex(function (o) { return o.field_id === oRowData.field_id; });
            }
            if (iIdx !== -1) { aPending.splice(iIdx, 1); }
            this._refreshAssignedFromPending();
            MessageToast.show("Field removed.");
        },

        // Creates the staged field assignments for real, now that the role
        // has an actual role_id. Called from onSave right after the role
        // itself is confirmed created.
        _persistPendingFields: function (sRoleId) {
            var aPending = this._aPendingFields || [];
            if (!aPending.length) { return Promise.resolve(); }

            var oModel = this.getOwnerComponent().getModel();
            var oListBinding = oModel.bindList("/BPRoleFields", null, [], [], {
                $$updateGroupId: "bpRoleFieldsCreate"
            });
            aPending.forEach(function (oRow) {
                var oLayout = this._layoutValues(oRow);
                oListBinding.create(Object.assign({
                    role_role_id  : sRoleId,
                    field_field_id: oRow.field_id,
                    field_status  : oRow.field_status,
                    // a field on a line is ordered by its line: Line Number × 100 + Position
                    sequence      : oLayout.line_number ? oLayout.line_number * 100 + (oLayout.line_position || 1) : oRow.sequence,
                    default_value : oRow.default_value || null,
                    read_only     : !!oRow.read_only
                }, oLayout));
            }.bind(this));
            return oModel.submitBatch("bpRoleFieldsCreate").then(function () {
                if (!this._bOrderDirty && !this._bInactiveDirty) { return undefined; }
                var oOp = oModel.bindContext("/SaveRoleFieldLayout(...)");
                oOp.setParameter("role_id", sRoleId);
                oOp.setParameter("section_order", this._bOrderDirty ? this._aSectionOrder : []);
                this._setInactiveParams(oOp);
                oOp.setParameter("rows", []);
                return oOp.execute("$direct").then(function () {
                    this._bOrderDirty = false;
                    this._bInactiveDirty = false;
                }.bind(this));
            }.bind(this));
        },

        // Apply group header rows to the Field Assignment table by
        // rebinding with a Sorter that triggers UI5's groupHeaderFactory.
        _applyFieldTableGrouping: function () {
            var oTable = this.byId("fieldsTable");
            if (!oTable) { return; }
            var oBinding = oTable.getBinding("items");
            if (!oBinding) { return; }

            // the sections in the order they have on Create BP
            var mIndex = {};
            this._sections().forEach(function (s, i) { mIndex[s.id] = i; });
            this._items().forEach(function (o) { o.section_order = mIndex[o.sub_group || o.main_group]; });

            oBinding.sort([
                new Sorter("section_order",  false, function (oCtx) {
                    var sMain = oCtx.getProperty("main_group") || "\u2014";
                    var sSub  = oCtx.getProperty("sub_group")  || "";
                    var sKey  = oCtx.getProperty("group_key");
                    var bIsParent = !sSub || sSub === sMain;
                    var sSectionId = bIsParent ? sMain : sSub;
                    var sDesc = this._groupText(sSectionId);
                    var sDisplay = sSectionId + (sDesc && sDesc !== sSectionId ? " \u2014 " + sDesc : "");
                    return {
                        key : sKey,
                        text: sDisplay
                    };
                }.bind(this)),
                new Sorter("sequence")
            ]);
            // Apply colors to group headers after rendering
            setTimeout(this._colorGroupHeaders.bind(this), 100);
            this._markInactiveSections();
            this._syncSectionChecks();
        },

        // "Inactive" mark on the headers of the deactivated sections
        _markInactiveSections: function () {
            this.byId("fieldsTable").getItems().forEach(function (oItem) {
                if (oItem.isA("sap.m.GroupHeaderListItem")) { this._decorateHeader(oItem); }
            }, this);
        },

        // ── Activate / deactivate sections for this role ─────────────
        // An inactive section is not shown on Create / Change / Extend BP. Saved with the role.
        onToggleSectionsActive: function () {
            var aIds = this._tickedSections();
            if (!aIds.length) { return; }
            var bDeactivate = aIds.some(function (s) { return !this._mInactive[s]; }.bind(this));
            aIds.forEach(function (s) {
                if (bDeactivate) { this._mInactive[s] = true; } else { delete this._mInactive[s]; }
            }.bind(this));
            this._bInactiveDirty = true;
            this._oViewModel.setProperty("/isDirty", true);
            // untick, so the sections are not removed by accident with "Remove Selected"
            this.byId("fieldsTable").removeSelections(true);
            this.onFieldSelectionChange();
            this._markInactiveSections();
            MessageToast.show(aIds.length + " section(s) " + (bDeactivate ? "deactivated" : "activated") + ". Save the role to keep the change.");
        },

        // ids of the sections with all of their fields ticked
        _tickedSections: function () {
            var mAll = {};
            this.byId("fieldsTable").getItems().forEach(function (oItem) {
                var oCtx = !oItem.isA("sap.m.GroupHeaderListItem") && oItem.getBindingContext("assigned");
                if (!oCtx || !oCtx.getProperty("field_id")) { return; }
                var s = oCtx.getProperty("sub_group") || oCtx.getProperty("main_group");
                mAll[s] = (mAll[s] === undefined || mAll[s]) && oItem.getSelected();
            });
            return Object.keys(mAll).filter(function (s) { return s && mAll[s]; });
        },

        // a main section is inactive when all of its sections are
        _isInactive: function (sSectionId, bMain) {
            var aIds = {};
            this._items().forEach(function (o) {
                if (!o.field_id) { return; }
                var s = o.sub_group || o.main_group;
                if (bMain ? o.main_group === sSectionId : s === sSectionId) { aIds[s] = true; }
            });
            aIds = Object.keys(aIds);
            return aIds.length > 0 && aIds.every(function (s) { return this._mInactive[s]; }.bind(this));
        },

        // save_inactive: the deactivated sections among those the role has now
        _setInactiveParams: function (oOp) {
            var aIds = this._sections().map(function (s) { return s.id; });
            oOp.setParameter("save_inactive", this._bInactiveDirty);
            oOp.setParameter("inactive_sections", this._bInactiveDirty
                ? aIds.filter(function (s) { return this._mInactive[s]; }.bind(this)) : []);
        },

        // "Inactive" mark in a section header
        _decorateHeader: function (oHeader) {
            var sId   = oHeader.data("sectionId");
            var bOff  = this._isInactive(sId, oHeader.hasStyleClass("mdmParentGroupHeader"));
            oHeader.toggleStyleClass("mdmSectionOff", bOff);
            var oDom   = oHeader.getDomRef();
            var oTitle = oDom && oDom.querySelector(".sapMGHLITitle");
            if (!oTitle) { return; }
            oDom.querySelectorAll(".mdmSectionOffTag").forEach(function (e) { e.remove(); });
            if (bOff) {
                var oTag = document.createElement("span");
                oTag.className = "mdmSectionOffTag";
                oTag.textContent = "Inactive";
                oTitle.parentNode.insertBefore(oTag, oTitle.nextSibling);
            }
        },


        _colorGroupHeaders: function () {
            var oTable = this.byId("fieldsTable");
            if (!oTable) { return; }
            // Build set of parent group keys from data
            var mParentKeys = {};
            this._items().forEach(function (o) {
                if (o.group_key && o.group_key.indexOf("||") === o.group_key.length - 2) { mParentKeys[o.group_key] = true; }
            });
            var aItems = oTable.getItems();
            aItems.forEach(function (oItem) {
                if (!oItem.isA || !oItem.isA("sap.m.GroupHeaderListItem")) { return; }
                var oDom = oItem.getDomRef();
                if (!oDom) { return; }
                var sTitle = oItem.getTitle() || "";
                var sSectionId = sTitle.split(" \u2014")[0].trim();
                var bIsParent = !!mParentKeys[sSectionId + "||"];
                if (bIsParent) {
                    oDom.style.cssText = "background-color: #f5c518 !important; border-top: 2px solid #d4a800; border-bottom: 1px solid #d4a800;";
                    var oT = oDom.querySelector(".sapMGHLITitle");
                    if (oT) { oT.style.cssText = "color: #1d2d3e !important; font-weight: 700; font-size: 0.8125rem;"; }
                } else {
                    oDom.style.cssText = "background-color: #d4e6f1 !important; border-top: 2px solid #5dade2; border-bottom: 1px solid #5dade2;";
                    var oT2 = oDom.querySelector(".sapMGHLITitle");
                    if (oT2) { oT2.style.cssText = "color: #1d2d3e !important; font-weight: 600; font-size: 0.8125rem;"; }
                }
            });
        },

        _items: function () {
            return this.getView().getModel("assigned").getProperty("/items") || [];
        },

        // ── Field Assignment search ───────────────────────────────────
        // Filters the table by field technical name / ID / description and by the
        // ID or description of its section or parent section; a section header stays
        // when one of its fields matches. Drag & drop of sections is off meanwhile.
        _fieldMatchesSearch: function (o, sQuery) {
            if (!o || o._parentPlaceholder) { return false; }
            return [o.technical_name, o.field_id, o.description,
                o.main_group, this._groupText(o.main_group),
                o.sub_group, o.sub_group ? this._groupText(o.sub_group) : ""
            ].some(function (s) { return s && String(s).toLowerCase().indexOf(sQuery) >= 0; });
        },

        onFieldSearch: function (oEvent) {
            var sValue = oEvent && oEvent.getParameter
                ? oEvent.getParameter(oEvent.getId() === "search" ? "query" : "newValue") : undefined;
            if (sValue !== undefined && sValue !== null) { this._oViewModel.setProperty("/fieldSearch", sValue); }
            this._applyFieldSearch();
        },

        _applyFieldSearch: function () {
            var oBinding = this.byId("fieldsTable").getBinding("items");
            if (!oBinding) { return; }
            var sQuery = String(this._oViewModel.getProperty("/fieldSearch") || "").trim().toLowerCase();
            var that = this;
            if (!sQuery) {
                oBinding.filter([]);
                this._oViewModel.setProperty("/fieldSearchInfo", "");
            } else {
                oBinding.filter([new Filter({
                    path: "",
                    test: function (o) {
                        if (o && o._parentPlaceholder) {
                            // the empty row that makes a parent section's header: kept
                            // when a field of that parent section matches
                            return that._items().some(function (x) {
                                return x.main_group === o.main_group && that._fieldMatchesSearch(x, sQuery);
                            });
                        }
                        return that._fieldMatchesSearch(o, sQuery);
                    }
                })]);
                var iHits = this._items().filter(function (o) { return that._fieldMatchesSearch(o, sQuery); }).length;
                this._oViewModel.setProperty("/fieldSearchInfo",
                    iHits + " of " + this._oViewModel.getProperty("/fieldCount") + " fields");
            }
            setTimeout(this._colorGroupHeaders.bind(this), 100);
            this._markInactiveSections();
            this._syncSectionChecks();
        },

        // the role's sections [{ id, main }] in display order
        _sections: function () {
            var aOrder = SectionOrder.sort(this._items().map(function (o) {
                return { section: o.sub_group || o.main_group, main: o.main_group, sequence: o.sequence };
            }), this._aSectionOrder, this._mGroupSeq);
            // a main section without own fields is only the heading of its sub sections: always
            // above them (last, as when it is not in the saved order, it looked like an empty section)
            this._items().forEach(function (o) {
                if (!o._parentPlaceholder) { return; }
                var iOwn   = aOrder.findIndex(function (x) { return x.id === o.main_group; });
                var iFirst = aOrder.findIndex(function (x) { return x.main === o.main_group; });
                if (iOwn > iFirst) { aOrder.splice(iFirst, 0, aOrder.splice(iOwn, 1)[0]); }
            });
            return aOrder;
        },

        // ── Section order: drag a group header up or down (Edit mode) ──
        // Only group headers can be dragged. Within its main group a sub group moves with
        // its fields; dropped on another main group, the whole main group moves. The
        // order is saved with the role and used by Create BP.
        // "Groups Only": every group header without its fields (util/TablePager), so a
        // group can be dragged past groups on other pages of the table
        onGroupsOnly: function () {
            var oTable = this.byId("fieldsTable");
            var bOn    = this._oViewModel.getProperty("/groupsOnly");
            if (!!oTable.data("groupsOnly") === bOn) { return; }
            oTable.data("groupsOnly", bOn);
            this._applyFieldTableGrouping();   // updates the rows, the pager follows
        },

        onSectionDragStart: function (oEvent) {
            if (!oEvent.getParameter("target").data("section")) { oEvent.preventDefault(); }
        },

        onSectionDrop: function (oEvent) {
            var fnSection = function (oItem) {
                if (!oItem) { return ""; }
                var oCtx = oItem.getBindingContext("assigned");
                return oItem.data("section") || (oCtx ? oCtx.getProperty("sub_group") || oCtx.getProperty("main_group") : "");
            };
            var oDragged = oEvent.getParameter("draggedControl");
            var oTarget  = oEvent.getParameter("droppedControl");
            var sSection = fnSection(oDragged);
            var sTarget  = fnSection(oTarget);
            var bDraggedIsParent = oDragged && oDragged.hasStyleClass && oDragged.hasStyleClass("mdmParentGroupHeader");
            // Prevent parent sections from being dropped onto child section headers
            if (bDraggedIsParent) {
                var bTargetIsChild = oTarget && oTarget.isA && oTarget.isA("sap.m.GroupHeaderListItem") && !oTarget.hasStyleClass("mdmParentGroupHeader");
                if (bTargetIsChild) { return; }
            }
            // When dragging a parent header, use a child section ID so SectionOrder.move
            // moves the whole main group (parent + all children together)
            if (bDraggedIsParent && sSection) {
                var aData = this._items();
                var oChild = aData.find(function (d) { return d.main_group === sSection && d.sub_group; });
                if (oChild) { sSection = oChild.sub_group; }
            }
            var aRows    = this.byId("fieldsTable").getItems();
            var sEdge    = "";
            if (oEvent.getParameter("dropPosition") === "Before") {
                if (oTarget.data("section")) { sEdge = "before"; }
            } else if (this._oViewModel.getProperty("/groupsOnly") || fnSection(aRows[aRows.indexOf(oTarget) + 1]) !== sTarget) { sEdge = "after"; }

            var fnIds = function (a) { return a.map(function (s) { return s.id; }); };
            var aOld  = this._sections();
            var aNew  = fnIds(SectionOrder.move(aOld, sSection, sTarget, sEdge));
            if (aNew.join("|") === fnIds(aOld).join("|")) { return; }
            this._aSectionOrder = aNew;
            this._bOrderDirty   = true;
            this._oViewModel.setProperty("/isDirty", true);
            this._applyFieldTableGrouping();
        },

        // ── Field group header factory ────────────────────────────────
        // Called by sap.m.Table for each group boundary when the binding
        // has a Sorter with group: true.  oGroup.key = "MAIN||SUB".
        // Returns a GroupHeaderListItem showing the wireframe style header.
        createFieldGroupHeader: function (oGroup) {
            var sKey   = oGroup.key  || "";
            var iCount = oGroup.count || 0;
            var aParts = sKey.split("||");
            var sMain  = aParts[0] || "\u2014";
            var sSub   = aParts[1] || "";
            var bIsParent = !sSub || sSub === sMain;
            var sSectionId = bIsParent ? sMain : sSub;
            var sDesc = this._groupText(sSectionId);
            var sDisplay = sSectionId + (sDesc && sDesc !== sSectionId ? " \u2014 " + sDesc : "");
            var sTitle = sDisplay + (iCount ? " \u2014 " + iCount + " field" + (iCount !== 1 ? "s" : "") : "");
            var sCls = bIsParent ? "mdmParentGroupHeader" : "mdmChildGroupHeader";
            var that = this;
            var oHeader = new sap.m.GroupHeaderListItem({
                title    : sTitle,
                upperCase: false
            }).data("section", sSub || aParts[0]).data("sectionId", sSectionId);
            oHeader.addStyleClass(sCls);
            oHeader.addStyleClass("mdmClickableHeader");
            oHeader.addEventDelegate({
                onAfterRendering: function () { that._decorateHeader(oHeader); },
                onclick: function () {
                    // Edit mode: the header selects / deselects the whole section with its fields
                    // (a parent section with its child sections), to remove it with "Remove Selected"
                    if (that._oViewModel.getProperty("/editMode")) {
                        that._toggleSectionSelection(oHeader);
                        return;
                    }
                    var sId = oHeader.data("sectionId");
                    if (sId) {
                        that.getOwnerComponent().getRouter().navTo("fieldGroupDetail", { groupId: encodeURIComponent(sId.toLowerCase()) });
                    }
                }
            });
            return oHeader;
        },

        // the field rows of a section header: a parent section's own fields and those of its
        // child sections; a child section's fields
        _sectionRows: function (oHeader) {
            var sId     = oHeader.data("sectionId");
            var bParent = oHeader.hasStyleClass("mdmParentGroupHeader");
            return this.byId("fieldsTable").getItems().filter(function (oItem) {
                if (oItem.isA("sap.m.GroupHeaderListItem")) { return false; }
                var oCtx = oItem.getBindingContext("assigned");
                if (!oCtx || oCtx.getProperty("_parentPlaceholder") || !oCtx.getProperty("field_id")) { return false; }
                return bParent ? oCtx.getProperty("main_group") === sId : oCtx.getProperty("sub_group") === sId;
            });
        },

        _toggleSectionSelection: function (oHeader) {
            var aRows = this._sectionRows(oHeader);
            if (!aRows.length) { return; }
            var bAll = aRows.every(function (o) { return o.getSelected(); });
            aRows.forEach(function (o) { o.setSelected(!bAll); });
            this.onFieldSelectionChange();
        },

        // a section header shows ticked when all of its fields are selected
        _syncSectionChecks: function () {
            var oTable = this.byId("fieldsTable");
            if (!oTable) { return; }
            oTable.getItems().forEach(function (oItem) {
                if (!oItem.isA("sap.m.GroupHeaderListItem")) { return; }
                var aRows = this._sectionRows(oItem);
                oItem.toggleStyleClass("mdmSectionChecked",
                    aRows.length > 0 && aRows.every(function (o) { return o.getSelected(); }));
            }, this);
            var aTicked = this._tickedSections();
            this._oViewModel.setProperty("/sectionTicked", aTicked.length > 0);
            this._oViewModel.setProperty("/sectionBtnText",
                aTicked.length && aTicked.every(function (s) { return this._mInactive[s]; }.bind(this)) ? "Activate" : "Deactivate");
        },

        // ── Prerequisite Fields tab ──────────────────────────────────
        _loadPrereqFields: function () {
            var sRole = this._roleId();
            if (!sRole) { return; }
            var oModel = this.getOwnerComponent().getModel();
            this._getGroupParentMap().then(function (oParentOf) {
                return oModel.bindList("/BPRolePrereqFields", null, [new Sorter("sequence")], [
                    new Filter("role_role_id", FilterOperator.EQ, sRole)
                ], {
                    $expand: "field($select=field_id,technical_name,description,data_type,main_group_group_id,sub_group_group_id)",
                    $select: "role_role_id,field_field_id,sequence"
                }).requestContexts(0, Infinity).then(function (aCtx) {
                    var aItems = aCtx.map(function (c) {
                        var sSub  = c.getProperty("field/sub_group_group_id") || "";
                        var sMain = sSub
                            ? this._findRootGroup(sSub, oParentOf)
                            : (c.getProperty("field/main_group_group_id") || "");
                        return {
                            field_id   : c.getProperty("field_field_id"),
                            technical_name: c.getProperty("field/technical_name") || "",
                            description: c.getProperty("field/description") || "",
                            data_type  : c.getProperty("field/data_type") || "",
                            group_path : this._groupPath(sMain, sSub) || "\u2014",
                            sequence   : c.getProperty("sequence")
                        };
                    }.bind(this));
                    this.getView().getModel("prereq").setProperty("/items", aItems);
                    this._oViewModel.setProperty("/prereqCount", String(aItems.length));
                }.bind(this));
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load prerequisite fields: " + e.message);
            });
        },

        // ── Prerequisite Roles tab ───────────────────────────────────
        _loadPrereqRoles: function () {
            var sRole = this._roleId();
            if (!sRole) { return; }
            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/BPRoleDependencies", null, null, [
                new Filter("role_role_id", FilterOperator.EQ, sRole)
            ], {
                $expand: "prerequisite_role($select=role_id,technical_name,description,account_scope)",
                $select: "role_role_id,prerequisite_role_role_id,auto_pull"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var aItems = aCtx.map(function (c) {
                    return {
                        role_id    : c.getProperty("prerequisite_role_role_id"),
                        technical_name: c.getProperty("prerequisite_role/technical_name") || "",
                        description: c.getProperty("prerequisite_role/description") || "",
                        mdt        : this._scopeLabel(c.getProperty("prerequisite_role/account_scope")),
                        auto_pull  : c.getProperty("auto_pull")
                    };
                }.bind(this));
                this.getView().getModel("prereqroles").setProperty("/items", aItems);
                this._oViewModel.setProperty("/prereqRolesCount", String(aItems.length));
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load prerequisite roles: " + e.message);
            });
        },

        // ── Removal: Field Assignment / Prerequisite Fields / Prerequisite Roles ──
        // Deletes a junction-table row identified by its composite key.
        // OData V4 composite-key delete: bind a list, request the specific context
        // by key predicate, then call context.delete() on the resolved context.
        _deleteJunctionRow: function (oConfig) {
            var oModel = this.getOwnerComponent().getModel();

            // Build key predicate filters to find the exact row
            var aFilters = Object.keys(oConfig.keys).map(function (k) {
                return new Filter(k, FilterOperator.EQ, oConfig.keys[k]);
            });
            var oFilter = aFilters.length === 1
                ? aFilters[0]
                : new Filter({ filters: aFilters, and: true });

            // returned, so several rows can be removed one after the other before the list is reloaded
            return oModel.bindList(oConfig.collection, null, null, [oFilter])
                .requestContexts(0, 1)
                .then(function (aCtx) {
                    if (!aCtx || !aCtx.length) {
                        MessageToast.show("Row not found — already deleted?");
                        if (typeof oConfig.reload === "function") { oConfig.reload(); }
                        return;
                    }
                    return aCtx[0].delete("$auto").then(function () {
                        MessageToast.show("Removed.");
                        if (typeof oConfig.reload === "function") { oConfig.reload(); }
                    });
                })
                .catch(function (e) {
                    MessageBox.error("Could not remove: " + (e && e.message || "Unknown error"));
                });
        },

        onRoleFieldLinkPress: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("assigned");
            if (!oCtx || oCtx.getProperty("_parentPlaceholder")) { return; }
            var sFieldId = oCtx.getProperty("field_id");
            if (sFieldId) {
                this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", { fieldId: encodeURIComponent(sFieldId) });
            }
        },

        onRemoveAssignedField: function (oEvent) {
            var oCtx     = oEvent.getSource().getBindingContext("assigned");
            var oRowData = oCtx.getObject();
            var sFieldId = oRowData.field_id;
            var bIsNew   = this._oViewModel.getProperty("/isNew");
            MessageBox.confirm("Remove \u201c" + sFieldId + "\u201d from this role's Field Assignment?", {
                title  : "Remove Field",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    if (bIsNew) {
                        this._removeStagedField(oRowData);
                        return;
                    }
                    this._deleteJunctionRow({
                        collection: "/BPRoleFields",
                        keys      : { role_role_id: this._roleId(), field_field_id: sFieldId },
                        reload    : this._loadAssignedFields.bind(this)
                    });
                }.bind(this)
            });
        },

        onFieldSelectionChange: function () {
            var oTable = this.byId("fieldsTable");
            var aSelected = oTable.getSelectedItems().filter(function (o) {
                return !o.isA("sap.m.GroupHeaderListItem") && o.getBindingContext("assigned");
            });
            this.byId("btnRemoveSelected").setVisible(aSelected.length > 0 && !!this._oViewModel.getProperty("/editMode"));
            this._syncSectionChecks();
        },

        onRemoveSelectedFields: function () {
            var oTable = this.byId("fieldsTable");
            var aSelected = oTable.getSelectedItems().filter(function (o) {
                return !o.isA("sap.m.GroupHeaderListItem") && o.getBindingContext("assigned");
            });
            if (!aSelected.length) { return; }
            var aFieldIds = aSelected.map(function (o) {
                return o.getBindingContext("assigned").getProperty("field_id");
            }).filter(Boolean);
            var bIsNew = this._oViewModel.getProperty("/isNew");
            MessageBox.confirm("Remove " + aFieldIds.length + " field(s) from this role?", {
                title: "Remove Fields",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    if (bIsNew) {
                        aFieldIds.forEach(function (sId) {
                            var oRow = this._items().find(function (o) { return o.field_id === sId; });
                            if (oRow) { this._removeStagedField(oRow); }
                        }.bind(this));
                        return;
                    }
                    var sRoleId = this._roleId();
                    var pChain = Promise.resolve();
                    aFieldIds.forEach(function (sId) {
                        pChain = pChain.then(function () {
                            return this._deleteJunctionRow({
                                collection: "/BPRoleFields",
                                keys: { role_role_id: sRoleId, field_field_id: sId },
                                reload: null
                            });
                        }.bind(this));
                    }.bind(this));
                    pChain.then(function () {
                        this._loadAssignedFields();
                        this.byId("btnRemoveSelected").setVisible(false);
                        oTable.removeSelections(true);
                        this._syncSectionChecks();
                    }.bind(this));
                }.bind(this)
            });
        },

        onRemovePrereqField: function (oEvent) {
            var oCtx     = oEvent.getSource().getBindingContext("prereq");
            var sFieldId = oCtx.getProperty("field_id");
            MessageBox.confirm("Remove \u201c" + sFieldId + "\u201d from the prerequisite fields?", {
                title  : "Remove Prerequisite Field",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    this._deleteJunctionRow({
                        collection: "/BPRolePrereqFields",
                        keys      : { role_role_id: this._roleId(), field_field_id: sFieldId },
                        reload    : this._loadPrereqFields.bind(this)
                    });
                }.bind(this)
            });
        },

        onRemovePrereqRole: function (oEvent) {
            var oCtx    = oEvent.getSource().getBindingContext("prereqroles");
            var sRoleId = oCtx.getProperty("role_id");
            MessageBox.confirm("Remove \u201c" + sRoleId + "\u201d as a prerequisite role?", {
                title  : "Remove Prerequisite Role",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    this._deleteJunctionRow({
                        collection: "/BPRoleDependencies",
                        keys      : { role_role_id: this._roleId(), prerequisite_role_role_id: sRoleId },
                        reload    : this._loadPrereqRoles.bind(this)
                    });
                }.bind(this)
            });
        },

        _loadChangeLog: function () {
            var sRole = this._roleId();
            if (!sRole) { return; }

            // Populate managed-field strip from the entity binding context
            var oCtx = this.getView().getBindingContext();
            if (oCtx) {
                this._oViewModel.setProperty("/clCreatedAt",  this._fmtDate(oCtx.getProperty("createdAt")));
                this._oViewModel.setProperty("/clCreatedBy",  oCtx.getProperty("createdBy")  || "\u2014");
                this._oViewModel.setProperty("/clModifiedAt", this._fmtDate(oCtx.getProperty("modifiedAt")));
                this._oViewModel.setProperty("/clModifiedBy", oCtx.getProperty("modifiedBy") || "\u2014");
            }

            var oBinding = this.byId("logTable").getBinding("items");
            if (!oBinding) { return; }
            oBinding.filter([
                new Filter("entity_name", FilterOperator.EQ, "BPRole"),
                new Filter("entity_key",  FilterOperator.EQ, sRole)
            ]);
            oBinding.sort(new Sorter("acted_at", true));
            oBinding.resume();
        },

        _fmtDate: function (sVal) {
            if (!sVal) { return "\u2014"; }
            try { return new Date(sVal).toLocaleString(); } catch (e) { return sVal; }
        },

        // ── Row navigation ───────────────────────────────────────────
        onEdit: function () { this._oViewModel.setProperty("/editMode", true); },

        onFieldRowPress: function (oEvent) {
            if (!this._oViewModel.getProperty("/editMode")) { return; }   // read-only until Edit is pressed
            var oRowData = oEvent.getSource().getBindingContext("assigned").getObject();
            if (this._oViewModel.getProperty("/isNew")) {
                // Still a staged (unsaved) assignment — edit the in-memory
                // row directly rather than an OData context that doesn't
                // exist on the backend yet.
                this._openFieldAssignmentEdit({
                    stageOnly   : true,
                    pendingRow  : oRowData,
                    showReadOnly: true,
                    onDone      : this._refreshAssignedFromPending.bind(this),
                    onRemove    : this._removeStagedField.bind(this, oRowData)
                });
                return;
            }
            this._openFieldAssignmentEdit({
                collection   : "/BPRoleFields",
                fkName       : "role_role_id",
                fkValue      : this._roleId(),
                fieldId      : oRowData.field_id,
                updateGroupId: "bpRoleUpdate",
                showReadOnly : true,
                onDone       : this._loadAssignedFields.bind(this)
            });
        },
        // No navigation from the role's tables to other records (field / prerequisite role):
        // the user is in the middle of maintaining this role.

        // ── Add actions (stubs that point to where dialogs would go) ─
        onAssignFields: function () {
            var aItems = this.getView().getModel("assigned").getProperty("/items") || [];
            var iMaxSeq = aItems.reduce(function (m, o) {
                return Math.max(m, parseInt(o.sequence, 10) || 0);
            }, 0);

            if (this._oViewModel.getProperty("/isNew")) {
                // No role_id exists on the backend yet for these to point
                // at — stage the picks locally instead; _persistPendingFields
                // creates them for real once the role itself is saved.
                this._openAssignFields({
                    collection   : "/BPRoleFields",
                    stageOnly    : true,
                    assignedIds  : aItems.map(function (o) { return o.field_id; }),
                    maxSequence  : iMaxSeq,
                    includeStatus: true,
                    dialogTitle  : "Assign Fields",
                    onDone       : this._addStagedFields.bind(this)
                });
                return;
            }

            this._openAssignFields({
                collection   : "/BPRoleFields",
                fkName       : "role_role_id",
                fkValue      : this._roleId(),
                updateGroupId: "bpRoleUpdate",
                assignedIds  : aItems.map(function (o) { return o.field_id; }),
                maxSequence  : iMaxSeq,
                includeStatus: true,
                dialogTitle  : "Assign Fields",
                // a new field's Line Label starts as the field's label
                extraProps   : function (sFieldId, sStatus, iSeq, oField) {
                    return { read_only: false, line_label: (oField && oField.description) || null };
                },
                onDone       : this._loadAssignedFields.bind(this)
            });
        },
        onAddPrereq: function () {
            var sRole = this._roleId();
            if (!sRole) { MessageToast.show("Save the role first."); return; }
            var aItems = this.getView().getModel("prereq").getProperty("/items") || [];
            var iMaxSeq = aItems.reduce(function (m, o) {
                return Math.max(m, parseInt(o.sequence, 10) || 0);
            }, 0);
            this._openAssignFields({
                collection   : "/BPRolePrereqFields",
                fkName        : "role_role_id",
                fkValue       : sRole,
                updateGroupId : "bpRoleUpdate",
                assignedIds   : aItems.map(function (o) { return o.field_id; }),
                maxSequence   : iMaxSeq,
                includeStatus : false,
                dialogTitle   : "Add Prerequisite Fields",
                onDone        : this._loadPrereqFields.bind(this)
            });
        },
        onAddPrereqRole: function () {
            var sRole = this._roleId();
            if (!sRole) { MessageToast.show("Save the role first."); return; }

            var fnAfterLoad = function () {
                this._loadAvailablePrereqRoles().then(function () {
                    // Clear search field on every open
                    var oSearch = Fragment.byId(this.getView().getId(), "prereqRoleSearch");
                    if (oSearch) { oSearch.setValue(""); }
                    this._oPrereqRoleDialog.open();
                }.bind(this));
            }.bind(this);

            if (this._oPrereqRoleDialog) { fnAfterLoad(); return; }

            sap.ui.require(["sap/ui/core/Fragment"], function (Fragment) {
                Fragment.load({
                    id        : this.getView().getId(),
                    name      : "mdm.portal.view.Fragment.AddPrereqRoleDialog",
                    controller: this
                }).then(function (oDialog) {
                    this._oPrereqRoleDialog = oDialog;
                    this.getView().addDependent(oDialog);
                    if (!this.getView().getModel("rdlg")) {
                        this.getView().setModel(new JSONModel({ availableRoles: [], allRoles: [] }), "rdlg");
                    }
                    fnAfterLoad();
                }.bind(this));
            }.bind(this));
        },

        // Load all active roles except the current one and already-added prereqs
        _loadAvailablePrereqRoles: function () {
            var oModel = this.getOwnerComponent().getModel();
            var sCurrent = this._roleId();
            var aExisting = this.getView().getModel("prereqroles").getProperty("/items") || [];
            var oExclude = {};
            oExclude[sCurrent] = true;
            aExisting.forEach(function (o) { oExclude[o.role_id] = true; });

            return oModel.bindList("/BPRoles", null, [new Sorter("role_id")], [
                new Filter("active", FilterOperator.EQ, true)
            ], {
                $select: "role_id,technical_name,description,account_scope"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var aAll = aCtx
                    .filter(function (c) { return !oExclude[c.getProperty("role_id")]; })
                    .map(function (c) {
                        return {
                            role_id    : c.getProperty("role_id"),
                            technical_name: c.getProperty("technical_name") || "",
                            description: c.getProperty("description") || "",
                            mdt        : this._scopeLabel(c.getProperty("account_scope"))
                        };
                    }.bind(this));
                var oRdlg = this.getView().getModel("rdlg");
                oRdlg.setProperty("/allRoles", aAll);
                oRdlg.setProperty("/availableRoles", aAll);
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load roles: " + e.message);
            });
        },

        onRoleDialogSearch: function (oEvent) {
            var sQuery = (oEvent.getParameter("newValue") || "").toLowerCase();
            var oRdlg = this.getView().getModel("rdlg");
            var aAll = oRdlg.getProperty("/allRoles") || [];
            if (!sQuery) { oRdlg.setProperty("/availableRoles", aAll); return; }
            oRdlg.setProperty("/availableRoles", aAll.filter(function (o) {
                return o.role_id.toLowerCase().indexOf(sQuery) !== -1 ||
                       o.technical_name.toLowerCase().indexOf(sQuery) !== -1 ||
                       o.description.toLowerCase().indexOf(sQuery) !== -1;
            }));
        },

        onAddPrereqRoleConfirm: function () {
            var oTable = this.byId("dlgRolesTable");
            var aSelected = oTable ? oTable.getSelectedItems() : [];
            if (!aSelected.length) { MessageToast.show("Select at least one role."); return; }

            var bAutoPull = this.byId("dlgAutoPull").getSelected();
            var sRole     = this._roleId();
            var oModel    = this.getOwnerComponent().getModel();
            var oListBinding = oModel.bindList("/BPRoleDependencies", null, [], [], {
                $$updateGroupId: "bpRoleUpdate"
            });

            aSelected.forEach(function (oItem) {
                var sPreId = oItem.getBindingContext("rdlg").getProperty("role_id");
                oListBinding.create({
                    role_role_id                 : sRole,
                    prerequisite_role_role_id    : sPreId,
                    auto_pull                    : bAutoPull
                });
            });

            oModel.submitBatch("bpRoleUpdate")
                .then(function () {
                    MessageToast.show(aSelected.length + " prerequisite role(s) added.");
                    this._oPrereqRoleDialog.close();
                    this._loadPrereqRoles();
                }.bind(this))
                .catch(function (e) {
                    MessageBox.error("Could not add prerequisite roles: " + (e.message || "Unknown error"));
                }.bind(this));
        },

        onAddPrereqRoleCancel: function () {
            if (this._oPrereqRoleDialog) { this._oPrereqRoleDialog.close(); }
        },

        // ── Save ─────────────────────────────────────────────────────
        onSave: function () {
            var sTechName = this.byId("inTechnicalName").getValue().trim().toUpperCase();
            var sDesc = this.byId("inDescription").getValue().trim();
            var sMDT  = this._getMDTKey();
            var sSeq  = this.byId("inSequence").getValue().trim();

            if (!sTechName) { MessageBox.error("Technical Name is required."); return; }
            if (!/^[A-Z0-9_]+$/.test(sTechName)) {
                MessageBox.error("Technical Name must be uppercase letters, numbers, and underscores only.");
                return;
            }
            if (!sDesc) { MessageBox.error("Description is required."); return; }
            if (!sMDT) { MessageBox.error("Master Data Type is required."); return; }
            if (!sSeq || isNaN(parseInt(sSeq, 10))) { MessageBox.error("A valid Sequence is required."); return; }

            this._oViewModel.setProperty("/busy", true);
            var bIsNew = this._oViewModel.getProperty("/isNew");
            var oCtx   = this.getView().getBindingContext();
            TechnicalName.exists(this.getOwnerComponent().getModel(), "BPRoles", sTechName,
                "role_id", oCtx && oCtx.getProperty("role_id")
            ).then(function (bExists) {
                if (bExists) {
                    throw new Error("Technical Name \"" + sTechName + "\" already exists.");
                }
                this._submitRole(bIsNew, sTechName, sMDT, sSeq);
            }.bind(this)).catch(function (oErr) {
                this._oViewModel.setProperty("/busy", false);
                MessageBox.error("Save failed: " + ((oErr && oErr.message) || "Unknown error"));
            }.bind(this));
        },

        // An existing role saves the changed field layout first (checked on the server);
        // with an error there nothing else is saved and the page stays in Edit mode.
        _submitRole: function (bIsNew, sTechName, sMDT, sSeq) {
            if (bIsNew) { this._submitRoleData(bIsNew, sTechName, sMDT, sSeq); return; }
            this._saveFieldLayout().then(function (bOk) {
                if (!bOk) { this._oViewModel.setProperty("/busy", false); return; }
                this._submitRoleData(bIsNew, sTechName, sMDT, sSeq);
            }.bind(this)).catch(function (oErr) {
                this._oViewModel.setProperty("/busy", false);
                MessageBox.error("Save failed: " + ((oErr && oErr.message) || "Unknown error"));
            }.bind(this));
        },

        _submitRoleData: function (bIsNew, sTechName, sMDT, sSeq) {
            var oCtx = this.getView().getBindingContext();

            if (oCtx) {
                // role_id is generated by the server on create
                if (oCtx.getProperty("technical_name") !== sTechName) {
                    oCtx.setProperty("technical_name", sTechName);
                }
                oCtx.setProperty("account_scope", sMDT);
                oCtx.setProperty("sequence", parseInt(sSeq, 10));
            }

            var oModel = this.getOwnerComponent().getModel();
            oModel.submitBatch("bpRoleUpdate")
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
                    // A newly-created role may have fields staged locally —
                    // picked before the role had a real role_id to attach
                    // them to (see onAssignFields / _addStagedFields).
                    // Persist those for real now.
                    if (bWasCreated && this._aPendingFields && this._aPendingFields.length) {
                        return this._persistPendingFields(oCtx.getProperty("role_id"))
                            .then(function () { return { created: true, fieldsFailed: false }; })
                            .catch(function (oErr) { return { created: true, fieldsFailed: true, fieldsError: oErr }; });
                    }
                    return { created: bWasCreated, fieldsFailed: false };
                }.bind(this))
                .then(function (oResult) {
                    this._oViewModel.setProperty("/busy",    false);
                    this._oViewModel.setProperty("/isDirty", false);

                    if (oResult.created && oResult.fieldsFailed) {
                        // The role itself saved fine — only the staged field
                        // assignments failed. Stay on the page (it now
                        // represents the real, saved role) instead of
                        // navigating away, so nothing is silently lost; the
                        // user can re-add them with the normal flow.
                        this._aPendingFields = [];
                        this._oCreateListBinding = null;
                        this._oViewModel.setProperty("/isNew", false);
                        this._loadAssignedFields();
                        MessageBox.warning(
                            "Role saved, but the field assignments could not be saved: " +
                            ((oResult.fieldsError && oResult.fieldsError.message) || "Unknown error") +
                            "\n\nPlease re-add them below."
                        );
                        return;
                    }

                    MessageToast.show(oResult.created
                        ? "Role and its field assignments saved successfully."
                        : "Role saved successfully.");

                    if (oResult.created) {
                        // Delay slightly so the toast actually paints before the
                        // route change tears the page down.
                        this._aPendingFields = [];
                        this._oCreateListBinding = null;
                        this._oViewModel.setProperty("/leaveOk", true);   // saved: leave without asking
                        setTimeout(this.onNavBack.bind(this), 300);
                    } else if (oCtx) {
                        this._oViewModel.setProperty("/editMode", false);
                        this._loadAssignedFields();   // the saved layout, in its new order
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
                this.getOwnerComponent().getModel().resetChanges("bpRoleUpdate");
                this._oViewModel.setProperty("/isDirty", false);
                this._aPendingFields = [];
                if (this._oViewModel.getProperty("/isNew")) { this.onNavBack(); return; }
                // existing record: discard the changes and go back to the read-only view
                var oArgs = this._oRouteArgs;
                this._onRouteMatched({ getParameter: function () { return oArgs; } });
                this._loadAssignedFields();   // drop layout edits in the Field Assignment table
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
            if (!oCtx) { MessageToast.show("No role selected to copy."); return; }
            this.getOwnerComponent().getModel().resetChanges("bpRoleUpdate");
            oCtx.requestObject().then(function (oData) {
                var oModel = this.getOwnerComponent().getModel();
                var oListBinding = oModel.bindList("/BPRoles", null, [], [], { $$updateGroupId: "bpRoleUpdate" });
                var oNewCtx = oListBinding.create({
                    technical_name                      : "",
                    description                         : oData.description + " (Copy)",
                    master_data_type_master_data_type_id: oData.master_data_type_master_data_type_id || "BUSINESS PARTNER",
                    account_scope                       : oData.account_scope || "CUSTOMER",
                    initial_bp_required                 : oData.initial_bp_required,
                    sequence                            : (oData.sequence || 0) + 1,
                    active                              : false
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
                this._setScopeCheckboxes(oData.account_scope || "CUSTOMER");
                this._refreshHeader({ role_id: "", description: oData.description + " (Copy)", active: false });
                this.byId("detailTabs").setSelectedKey("general");
                MessageToast.show("Role copied — enter a new Technical Name and press Save.");
            }.bind(this));
        },

        onNavBack: function () {
            var oComp = this.getOwnerComponent();
            var oBack = oComp._oReturnTo;
            oComp._oReturnTo = null;
            if (oBack && oBack.route) {
                oComp.getRouter().navTo(oBack.route, oBack.args);
                return;
            }
            var oHistory = sap.ui.core.routing.History.getInstance();
            if (oHistory.getPreviousHash() !== undefined) {
                window.history.go(-1);
            } else {
                oComp.getRouter().navTo("bpRoles");
            }
        }
    }));
});