sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "mdm/portal/util/ColumnSettings",
    "mdm/portal/util/PagerBar",
    "mdm/portal/util/SectionFieldIO"
], function (
    Controller, Filter, FilterOperator, Sorter,
    JSONModel, MessageToast, MessageBox,
    ColumnSettings, PagerBar, SectionFieldIO) {
    "use strict";

    /**
     * Section list as a tree: main groups on the page, their sub groups underneath when the
     * main group is expanded. All groups are read once (they are few), filtered and arranged
     * here, and the table shows a flat "rows" list built from that tree.
     * Paging is by main group: a page shows N main groups together with their expanded sub groups.
     */
    var INDENT = 1.25;  // rem per tree level (= the width of the expand arrow)

    return Controller.extend("mdm.portal.controller.FieldGroups", {

        // ── Lifecycle ────────────────────────────────────────────────
        onInit: function () {
            this.getView().setModel(new JSONModel({ selectedClass: "BP" }), "ui")   // the Business Partner button is the one shown as selected;
            this.getView().setModel(new JSONModel({ rows: [] }), "tree");

            var oFiltersModel = new JSONModel({
                parentGroups: [{ key: "", text: "All" }]
            });
            this.getView().setModel(oFiltersModel, "filters");

            this._aAll      = [];     // every group read from the server (plain rows)
            this._mCtx      = {};     // group_id -> OData context (for activate / delete)
            this._oExpanded = {};     // group_id -> true / false (what the user chose)
            this._oSel      = {};     // group_id -> true (checked rows, kept while the table is rebuilt)
            this._iPage     = 1;
            this._iSize     = 10;

            // Load parent-group dropdown
            this._loadParentGroups(oFiltersModel);
            // Pre-load MDT IDs grouped by object_class for toggle filter
            this._pMdt = this._loadMasterDataTypeIds();

            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("fieldGroups").attachPatternMatched(this._onRouteMatched, this);

            this._oColumnSettings = ColumnSettings(this, {
                storageKey: "mdmportal.fieldGroups.columnVisibility",
                columns: [
                    { id: "colDescription", label: "Description" },
                    { id: "colMdt",         label: "Master Data Type" },
                    { id: "colType",        label: "Section Type" },
                    { id: "colParent",      label: "Parent Group" },
                    { id: "colStatus",      label: "Status" }
                ]
            });
            this._oColumnSettings.init();

            // the same pager bar as every other screen, under the table
            this._pb = PagerBar.create({
                size: this._iSize,
                onSize: function (n) { this._iSize = n; this._iPage = 1; this._render(); }.bind(this),
                onGo: function (w) {
                    var iPages = this._pageCount();
                    this._iPage = w === "first" ? 1 : w === "prev" ? this._iPage - 1 : w === "next" ? this._iPage + 1 : iPages;
                    this._render();
                }.bind(this)
            });
            this.byId("groupScroll").addContent(this._pb.control);
        },

        onColumnSettings: function () {
            this._oColumnSettings.open();
        },

        _onRouteMatched: function () {
            // re-read so changes saved on the detail page show up when coming back to the list
            this._reload();
        },

        // ── Data ─────────────────────────────────────────────────────
        _reload: function () {
            var oModel = this.getOwnerComponent().getModel();
            // a fresh list binding that reads on its own ($direct, not inside the shared $auto batch), so a failure
            // elsewhere in that batch can no longer fail this read ("HTTP request was not processed because $batch failed")
            this._oList = oModel.bindList("/FieldGroups", null,
                [new Sorter("sequence"), new Sorter("group_id")], null, {
                    $$groupId: "$direct",
                    $select: "group_id,technical_name,description,sequence,active," +
                             "master_data_type_master_data_type_id,parent_group_id_group_id"
                });
            return Promise.all([this._pMdt, this._oList.requestContexts(0, Infinity)]).then(function (a) {
                this._mCtx = {};
                this._aAll = a[1].map(function (oCtx) {
                    var o = oCtx.getObject();
                    this._mCtx[o.group_id] = oCtx;
                    return {
                        id: o.group_id, tech: o.technical_name, desc: o.description,
                        seq: o.sequence, active: this._isActive(o.active),
                        parent: o.parent_group_id_group_id || "",
                        mdt: o.master_data_type_master_data_type_id
                    };
                }.bind(this));
                this._render();
            }.bind(this)).catch(function (e) {
                var sMsg = (e && e.message) || "";
                if (e && e.cause && e.cause.message && sMsg.indexOf(e.cause.message) < 0) { sMsg += " (" + e.cause.message + ")"; }
                MessageBox.error("Could not read the sections: " + sMsg);
            });
        },

        // ── Tree build ───────────────────────────────────────────────
        _filtered: function () {
            var sSearch = (this.byId("filterSearch").getValue() || "").trim().toLowerCase();
            var sType   = this.byId("filterGroupType").getSelectedKey();
            var sParent = this.byId("filterParent").getSelectedKey();
            var sActive = this.byId("filterStatus").getSelectedKey();
            var sClass  = this.getView().getModel("ui").getProperty("/selectedClass");
            var oIds = sClass === "BP" ? this._oBpMdtIds : sClass === "MATERIAL" ? this._oMaterialMdtIds : null;

            var aMatch = this._aAll.filter(function (g) {
                if (oIds && !oIds[g.mdt]) { return false; }
                if (sSearch && [g.id, g.desc].join(" ").toLowerCase().indexOf(sSearch) < 0) { return false; }
                if (sType === "MAIN" && g.parent) { return false; }
                if (sType === "SUB" && !g.parent) { return false; }
                if (sParent && g.parent !== sParent) { return false; }
                if (sActive !== "" && g.active !== (sActive === "true")) { return false; }
                return true;
            });
            return { aMatch: aMatch, bFiltering: !!(sSearch || sType || sParent || sActive !== "") };
        },

        // [{ main, subs: [] }] - a main group shows when it matches itself or one of its sub groups does
        _buildTree: function () {
            var oF = this._filtered(), oMatch = {}, oSubs = {}, aRoots = [];
            oF.aMatch.forEach(function (g) { oMatch[g.id] = g; });
            var oById = {};
            this._aAll.forEach(function (g) { oById[g.id] = g; });
            oF.aMatch.forEach(function (g) {
                if (g.parent) { (oSubs[g.parent] = oSubs[g.parent] || []).push(g); }
            });
            this._aAll.forEach(function (g) {
                if (g.parent) { return; }
                var aSubs = oSubs[g.id] || [];
                if (oMatch[g.id] || aSubs.length) { aRoots.push({ main: g, subs: aSubs }); }
            });
            // a sub group whose parent is missing from the data still has to be reachable
            oF.aMatch.forEach(function (g) {
                if (g.parent && !oById[g.parent]) { aRoots.push({ main: g, subs: [] }); }
            });
            return { aRoots: aRoots, iCount: oF.aMatch.length, bFiltering: oF.bFiltering };
        },

        _pageCount: function () {
            return Math.max(1, Math.ceil((this._aRoots ? this._aRoots.length : 0) / this._iSize));
        },

        _row: function (g, iLevel, iSubs, bOpen) {
            return {
                id: g.id, tech: g.tech, desc: g.desc, level: iLevel,
                hasChildren: iSubs > 0, expanded: bOpen,
                indent: ((iSubs > 0 ? iLevel : iLevel + 1) * INDENT) + "rem",
                mdtText: (this._oMdtText && this._oMdtText[g.mdt]) || g.mdt || "\u2014",   // an id that is not in the Master Data Types shows as it is
                typeText: g.parent ? "Sub Group" : "Main Group",
                parentText: g.parent || "\u2014",
                statusText: g.active ? "Active" : "Inactive",
                statusState: g.active ? "Success" : "Error",
                active: g.active
            };
        },

        _render: function () {
            var oT = this._buildTree();
            this._aRoots = oT.aRoots;
            var iPages = this._pageCount();
            if (this._iPage > iPages) { this._iPage = iPages; }
            if (this._iPage < 1) { this._iPage = 1; }

            var aRows = [];
            oT.aRoots.slice((this._iPage - 1) * this._iSize, this._iPage * this._iSize).forEach(function (r) {
                var v = this._oExpanded[r.main.id];
                var bOpen = r.subs.length > 0 && (v === undefined ? oT.bFiltering : v);
                aRows.push(this._row(r.main, 0, r.subs.length, bOpen));
                if (bOpen) { r.subs.forEach(function (g) { aRows.push(this._row(g, 1, 0, false)); }, this); }
            }, this);

            this.getView().getModel("tree").setProperty("/rows", aRows);
            this.byId("tableTitle").setText("Section (" + oT.iCount + ")");
            this._pb.setState({ page: this._iPage, pages: iPages, size: this._iSize, total: oT.aRoots.length });
            this._restoreSelection();
        },

        // ── Expand / collapse ────────────────────────────────────────
        _toggle: function (sId) {
            var oRow = this.getView().getModel("tree").getProperty("/rows").filter(function (r) { return r.id === sId; })[0];
            if (!oRow || !oRow.hasChildren) { return; }
            this._oExpanded[sId] = !oRow.expanded;
            this._render();
        },

        onToggle: function (oEvent) {
            var oRow = oEvent.getSource().getBindingContext("tree").getObject();
            this._toggle(oRow.id);
        },

        // ── Load MDT IDs by object class (for toggle filter) ────────
        _loadMasterDataTypeIds: function () {
            var oModel = this.getOwnerComponent().getModel();
            this._oBpMdtIds       = {};
            this._oMaterialMdtIds = {};
            this._oMdtText        = {};     // master_data_type_id -> description (for the Master Data Type column)
            return oModel.bindList("/MasterDataTypes", null, null, null, {
                $$groupId: "$direct",
                $select: "master_data_type_id,description,object_class"
            }).requestContexts(0, 50).then(function (aCtx) {
                aCtx.forEach(function (oCtx) {
                    var sId    = oCtx.getProperty("master_data_type_id");
                    this._oMdtText[sId] = (oCtx.getProperty("description") || sId).trim();
                    var sClass = oCtx.getProperty("object_class");
                    if (sClass === "BP")       { this._oBpMdtIds[sId]       = true; }
                    else if (sClass === "MATERIAL") { this._oMaterialMdtIds[sId] = true; }
                }.bind(this));
            }.bind(this)).catch(function () {});
        },

        // ── Parent-group dropdown ────────────────────────────────────
        _loadParentGroups: function (oFiltersModel) {
            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/FieldGroups", null, [new Sorter("sequence")], null, { $$groupId: "$direct" })
                .requestContexts(0, Infinity)
                .then(function (aCtx) {
                    var aItems = [{ key: "", text: "All" }];
                    aCtx.forEach(function (oCtx) {
                        if (!oCtx.getProperty("parent_group_id_group_id")) {
                            // Only main groups can be parents
                            aItems.push({
                                key : oCtx.getProperty("group_id"),
                                text: oCtx.getProperty("group_id") + " — " + oCtx.getProperty("description")
                            });
                        }
                    });
                    oFiltersModel.setProperty("/parentGroups", aItems);
                });
        },

        // ── Object-class toggle ──────────────────────────────────────
        onObjectClassChange: function (oEvent) {
            var sKey = oEvent.getParameter("item").getKey();
            this.getView().getModel("ui").setProperty("/selectedClass", sKey);
            this._iPage = 1;
            this._render();
        },

        // ── Formatters: active status ────────────────────────────────
        formatActiveText: function (vActive) {
            return this._isActive(vActive) ? "Active" : "Inactive";
        },
        formatActiveState: function (vActive) {
            return this._isActive(vActive) ? "Success" : "Error";
        },
        _isActive: function (vActive) {
            if (typeof vActive === "string") {
                var s = vActive.trim().toLowerCase();
                return (s === "yes" || s === "true" || s === "1" || s === "active" || s === "x");
            }
            return vActive === true || vActive === 1;
        },

        // ── Filter handlers ──────────────────────────────────────────
        onFilterLiveChange: function () { this._iPage = 1; this._render(); },
        onFilterChange    : function () { this._iPage = 1; this._render(); },
        onGo              : function () { this._iPage = 1; this._render(); },

        onClearFilters: function () {
            this.byId("filterSearch").setValue("");
            this.byId("filterGroupType").setSelectedKey("");
            this.byId("filterParent").setSelectedKey("");
            this.byId("filterStatus").setSelectedKey("");
            this._iPage = 1;
            this._render();
        },

        // ── Selection (kept across expand / collapse / paging) ───────
        _selectedIds: function () { return Object.keys(this._oSel); },

        _restoreSelection: function () {
            var oTable = this.byId("groupTable");
            var fn = function () {
                oTable.getItems().forEach(function (oItem) {
                    var o = oItem.getBindingContext("tree").getObject();
                    oItem.setSelected(!!this._oSel[o.id]);
                }, this);
                this._syncBulk();
            }.bind(this);
            if (oTable.getBinding("items")) { fn(); }
        },

        onRowsUpdated: function () { this._restoreSelection(); },

        onSelectionChange: function (oEvent) {
            var aItems = (oEvent && oEvent.getParameter("listItems")) || [];
            aItems.forEach(function (oItem) {
                var o = oItem.getBindingContext("tree").getObject();
                if (oItem.getSelected()) { this._oSel[o.id] = true; } else { delete this._oSel[o.id]; }
            }, this);
            this._syncBulk();
        },

        _syncBulk: function () {
            var aIds = this._selectedIds();
            var bInactive = aIds.some(function (id) { return !this._byId(id).active; }, this);
            this.byId("bulkActivateBtn").setVisible(bInactive);
            this.byId("bulkDeleteBtn").setVisible(aIds.length > 0);
            this.byId("bulkSeparator").setVisible(aIds.length > 0);
        },

        _byId: function (sId) {
            return this._aAll.filter(function (g) { return g.id === sId; })[0] || { active: true };
        },

        _clearSelection: function (bReload) {
            this._oSel = {};
            this.byId("groupTable").removeSelections(true);
            this._syncBulk();
            if (bReload) { this._reload(); }
        },

        onBulkActivate: function () {
            var that = this;
            // leave out rows that are already active
            var aIds = this._selectedIds().filter(function (id) { return !this._byId(id).active; }, this);
            if (!aIds.length) { MessageToast.show("The selected section(s) are already active."); return; }
            MessageBox.confirm("Activate " + aIds.length + " section(s)?", {
                title  : "Confirm Activation",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    Promise.all(aIds.map(function (id) { return that._mCtx[id].setProperty("active", true); }))
                        .then(function () { return that.getOwnerComponent().getModel().submitBatch("$auto"); })
                        .then(function () { MessageToast.show("Activated successfully."); that._clearSelection(true); })
                        .catch(function (e) { MessageBox.error("Activation failed: " + e.message); });
                }
            });
        },

        onBulkDelete: function () {
            var that = this;
            var aIds = this._selectedIds();
            if (!aIds.length) { return; }
            MessageBox.confirm("Delete " + aIds.length + " section(s)? This cannot be undone.", {
                title  : "Confirm Deletion",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    Promise.all(aIds.map(function (id) { return that._mCtx[id].delete("$auto"); }))
                        .then(function () { MessageToast.show("Deleted successfully."); that._clearSelection(true); })
                        .catch(function (e) { MessageBox.error("Delete failed: " + e.message); });
                }
            });
        },

        // ── Navigation ───────────────────────────────────────────────
        _open: function (sGroupId) {
            this.getOwnerComponent().getRouter().navTo("fieldGroupDetail", {
                groupId: encodeURIComponent(sGroupId.toLowerCase())
            });
        },

        onGroupLinkPress: function (oEvent) {
            this._open(oEvent.getSource().getBindingContext("tree").getProperty("id"));
        },

        // a main group with sub groups expands / collapses on click; every other row opens the section
        onRowPress: function (oEvent) {
            var oSrc = oEvent.getParameter("srcControl");
            if (oSrc && oSrc.hasStyleClass && oSrc.hasStyleClass("mdmTreeToggle")) { return; }   // the arrow handles itself
            var oRow = oEvent.getSource().getBindingContext("tree").getObject();
            if (oRow.hasChildren) { this._toggle(oRow.id); } else { this._open(oRow.id); }
        },

        onAdd: function () {
            this.getOwnerComponent().getRouter().navTo("fieldGroupDetail", { groupId: "NEW" });
        },

        // ── Download / Upload of the field assignment (Excel) ────────
        // Download: Template (empty upload file + list of sections) or Data: the checked
        // sections (else every section that matches the filters) with their fields.
        // Download Section menu: Data or Template
        // ids of the sections to download: the checked ones, else all that match the filters (tree order)
        _downloadIds: function () {
            var aIds = [];
            this._buildTree().aRoots.forEach(function (r) {
                [r.main].concat(r.subs).forEach(function (g) { aIds.push(g.id); });
            });
            var oSel = this._oSel || {};
            var aSel = aIds.filter(function (s) { return oSel[s]; });
            return aSel.length ? aSel : aIds;
        },

        onDownloadData: function () {
            this._runDownload(SectionFieldIO.downloadSections(this.getOwnerComponent().getModel(), this._downloadIds()));
        },

        onDownloadAssignments: function () {
            this._runDownload(SectionFieldIO.downloadData(this.getOwnerComponent().getModel(), this._downloadIds()));
        },

        onDownloadTemplate: function () {
            this._runDownload(SectionFieldIO.downloadTemplate(this.getOwnerComponent().getModel()));
        },

        _runDownload: function (pDownload) {
            this.getView().setBusy(true);
            pDownload
                .catch(function (e) { MessageBox.error("Download failed: " + (e.message || "Unknown error")); })
                .then(function () { this.getView().setBusy(false); }.bind(this));
        },

        // Upload: put the fields of the file into their sections
        onUploadPress: function () {
            SectionFieldIO.pickFile(function (oFile) {
                SectionFieldIO.parseFile(oFile).then(function (aRows) {
                    SectionFieldIO.confirmUpload(aRows, function () {
                        this.getView().setBusy(true);
                        SectionFieldIO.upload(this.getOwnerComponent().getModel(), aRows)
                            .then(function (oRes) {
                                SectionFieldIO.showResult(oRes);
                                if (oRes.success) { this._reload(); }
                            }.bind(this))
                            .catch(function (e) { MessageBox.error("Upload failed: " + (e.message || "Unknown error")); })
                            .then(function () { this.getView().setBusy(false); }.bind(this));
                    }.bind(this));
                }.bind(this)).catch(function (e) { MessageBox.error(e.message || "The file could not be read."); });
            }.bind(this));
        }
    });
});