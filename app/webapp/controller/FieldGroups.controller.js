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
    "mdm/portal/util/SectionFieldIO",
    "mdm/portal/util/ListFilterReset"
], function (
    Controller, Filter, FilterOperator, Sorter,
    JSONModel, MessageToast, MessageBox,
    ColumnSettings, PagerBar, SectionFieldIO, ListFilterReset) {
    "use strict";

    /**
     * Section list: every section on the same level (no expand / collapse, no indentation).
     * Each parent section is followed by its child sections; the colour tells them apart
     * (parent dark blue, child black — row attribute data-mdm-section, see Consistency.css).
     * All groups are read once (they are few), filtered and arranged here, and the table
     * shows a flat "rows" list. Paging is by parent section: a page shows N parent sections
     * together with their child sections.
     */

    return Controller.extend("mdm.portal.controller.FieldGroups", {

        // ── Lifecycle ────────────────────────────────────────────────
        onInit: function () {
            this.getView().setModel(new JSONModel({ masterDataTypes: [], groupTypes: [], statuses: [], sections: [] }), "ui");   // filter dropdown items, search suggestions

            // search suggestions: a section shows when the typed text is anywhere in its ID or description
            this.byId("filterSearch").setFilterFunction(function (sTerm, oItem) {
                var s = (sTerm || "").trim().toLowerCase();
                return !s || [oItem.getText(), oItem.getAdditionalText()].join(" ").toLowerCase().indexOf(s) >= 0;
            });
            this.getView().setModel(new JSONModel({ rows: [] }), "tree");

            this._aAll      = [];     // every group read from the server (plain rows)
            this._mCtx      = {};     // group_id -> OData context (for activate / delete)
            this._oSel      = {};     // group_id -> true (checked rows, kept while the table is rebuilt)
            this._iPage     = 1;
            this._iSize     = 10;

            // Pre-load the Master Data Types (filter items + column text)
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
            // opened from another menu item: start without the header filters of the last visit
            if (ListFilterReset.enteredFromElsewhere("fieldGroups")) { this._clearFilterControls(); this._iPage = 1; }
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
        // the current filter values
        _filterValues: function () {
            return {
                search: (this.byId("filterSearch").getValue() || "").trim().toLowerCase(),
                mdt:    this.byId("filterMasterDataType").getSelectedKey(),
                type:   this.byId("filterGroupType").getSelectedKey(),
                active: this.byId("filterStatus").getSelectedKey()
            };
        },

        // does a section pass the filters? sSkip names one filter to leave out (to work out that filter's own options)
        _passes: function (g, v, sSkip) {
            if (sSkip !== "search" && v.search && [g.id, g.desc].join(" ").toLowerCase().indexOf(v.search) < 0) { return false; }
            if (sSkip !== "mdt" && v.mdt && g.mdt !== v.mdt) { return false; }
            if (sSkip !== "type" && v.type === "MAIN" && g.parent) { return false; }
            if (sSkip !== "type" && v.type === "SUB" && !g.parent) { return false; }
            if (sSkip !== "active" && v.active !== "" && g.active !== (v.active === "true")) { return false; }
            return true;
        },

        _filtered: function () {
            var v = this._filterValues();
            var aMatch = this._aAll.filter(function (g) { return this._passes(g, v); }, this);
            return { aMatch: aMatch, bFiltering: !!(v.search || v.mdt || v.type || v.active !== "") };
        },

        // each filter offers only the values found in the sections that match the other filters
        // (a value already chosen stays in its list, so the choice is never hidden)
        _updateFilterOptions: function () {
            var v = this._filterValues(), oUi = this.getView().getModel("ui");
            var fnPool = function (sSkip) { return this._aAll.filter(function (g) { return this._passes(g, v, sSkip); }, this); }.bind(this);

            // Master Data Type
            var oMdt = {};
            fnPool("mdt").forEach(function (g) { if (g.mdt) { oMdt[g.mdt] = true; } });
            if (v.mdt) { oMdt[v.mdt] = true; }
            oUi.setProperty("/masterDataTypes", (this._aMdtAll || []).filter(function (m) { return oMdt[m.key]; }));

            // Section Type
            var aType = fnPool("type"), bMain = aType.some(function (g) { return !g.parent; }), bSub = aType.some(function (g) { return !!g.parent; });
            var aTypes = [{ key: "", text: "All" }];
            if (bMain || v.type === "MAIN") { aTypes.push({ key: "MAIN", text: "Parent Section" }); }
            if (bSub  || v.type === "SUB")  { aTypes.push({ key: "SUB",  text: "Child Section" }); }
            oUi.setProperty("/groupTypes", aTypes);

            // Status
            var aAct = fnPool("active"), bOn = aAct.some(function (g) { return g.active; }), bOff = aAct.some(function (g) { return !g.active; });
            var aStat = [{ key: "", text: "All" }];
            if (bOn  || v.active === "true")  { aStat.push({ key: "true",  text: "Active" }); }
            if (bOff || v.active === "false") { aStat.push({ key: "false", text: "Inactive" }); }
            oUi.setProperty("/statuses", aStat);

            // search suggestions: sections that match the other filters
            oUi.setProperty("/sections", fnPool("search").map(function (g) { return { id: g.id, desc: g.desc || "" }; }));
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

        _row: function (g) {
            var bParent = !g.parent;
            return {
                id: g.id, idDisplay: bParent ? g.id + " (Parent Section)" : g.id,
                tech: g.tech, desc: g.desc,
                kind: bParent ? "parent" : "child",     // colour of the row (data-mdm-section)
                mdtText: (this._oMdtText && this._oMdtText[g.mdt]) || g.mdt || "\u2014",   // an id that is not in the Master Data Types shows as it is
                typeText: bParent ? "Parent Section" : "Child Section",
                parentText: g.parent || "\u2014",
                statusText: g.active ? "Active" : "Inactive",
                statusState: g.active ? "Success" : "Error",
                active: g.active
            };
        },

        _render: function () {
            this._updateFilterOptions();
            var oT = this._buildTree();
            this._aRoots = oT.aRoots;
            var iPages = this._pageCount();
            if (this._iPage > iPages) { this._iPage = iPages; }
            if (this._iPage < 1) { this._iPage = 1; }

            var aRows = [];
            oT.aRoots.slice((this._iPage - 1) * this._iSize, this._iPage * this._iSize).forEach(function (r) {
                aRows.push(this._row(r.main));
                r.subs.forEach(function (g) { aRows.push(this._row(g)); }, this);
            }, this);

            this.getView().getModel("tree").setProperty("/rows", aRows);
            this.byId("tableTitle").setText("Section (" + oT.iCount + ")");
            this._pb.setState({ page: this._iPage, pages: iPages, size: this._iSize, total: oT.aRoots.length });
            this._restoreSelection();
        },

        // ── Load Master Data Types (filter items + column text) ──────
        _loadMasterDataTypeIds: function () {
            var oModel = this.getOwnerComponent().getModel();
            this._oMdtText = {};     // master_data_type_id -> description (for the Master Data Type column)
            return oModel.bindList("/MasterDataTypes", null, [new Sorter("master_data_type_id")], null, {
                $$groupId: "$direct",
                $select: "master_data_type_id,description"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var aItems = [];
                aCtx.forEach(function (oCtx) {
                    var sId = oCtx.getProperty("master_data_type_id");
                    this._oMdtText[sId] = (oCtx.getProperty("description") || sId).trim();
                    aItems.push({ key: sId, text: this._oMdtText[sId] });
                }.bind(this));
                this._aMdtAll = aItems;     // the full list; the filter shows the ones the sections use (see _updateFilterOptions)
                this.getView().getModel("ui").setProperty("/masterDataTypes", aItems);
            }.bind(this)).catch(function (e) {
                MessageToast.show("Could not load Master Data Types: " + ((e && e.message) || ""));
            });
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

        // a section picked from the suggestions: search for its ID
        onSearchSuggestionSelected: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (!oItem) { return; }
            this.byId("filterSearch").setValue(oItem.getText());
            this._iPage = 1;
            this._render();
        },
        onFilterChange    : function () { this._iPage = 1; this._render(); },
        onGo              : function () { this._iPage = 1; this._render(); },

        _clearFilterControls: function () {
            this.byId("filterSearch").setValue("");
            this.byId("filterMasterDataType").setSelectedKey("");
            this.byId("filterGroupType").setSelectedKey("");
            this.byId("filterStatus").setSelectedKey("");
        },

        onClearFilters: function () {
            this._clearFilterControls();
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
            this.byId("bulkCopyBtn").setVisible(aIds.length === 1);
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
            // a child section can't be active while its parent is inactive:
            // its parent must be active already or be activated together with it
            var oPicked = {};
            aIds.forEach(function (id) { oPicked[id] = true; });
            var aBlocked = aIds.filter(function (id) {
                var sParent = this._byId(id).parent;
                return sParent && !oPicked[sParent] && this._aAll.some(function (g) {
                    return g.id === sParent && !g.active;
                });
            }, this);
            if (aBlocked.length) {
                MessageBox.warning("These child section(s) can't be activated while their parent section is inactive:\n" +
                    aBlocked.map(function (id) { return id + " (parent " + this._byId(id).parent + ")"; }, this).join("\n") +
                    "\n\nActivate the parent section first, or select it as well.");
                return;
            }
            // activate parents before their children: one level per request
            var fnDepth = function (id) {
                var n = 0, oSeen = {}, sP = that._byId(id).parent;
                while (sP && oPicked[sP] && !oSeen[sP]) { oSeen[sP] = true; n++; sP = that._byId(sP).parent; }
                return n;
            };
            var aLevels = [];
            aIds.forEach(function (id) { var d = fnDepth(id); (aLevels[d] = aLevels[d] || []).push(id); });
            MessageBox.confirm("Activate " + aIds.length + " section(s)?", {
                title  : "Confirm Activation",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    var oModel = that.getOwnerComponent().getModel();
                    aLevels.filter(Boolean).reduce(function (p, aLvl) {
                        return p.then(function () {
                            return Promise.all(aLvl.map(function (id) { return that._mCtx[id].setProperty("active", true); }))
                                .then(function () { return oModel.submitBatch("$auto"); });
                        });
                    }, Promise.resolve())
                        .then(function () { MessageToast.show("Activated successfully."); that._clearSelection(true); })
                        .catch(function (e) { MessageBox.error("Activation failed: " + e.message); that._clearSelection(true); });
                }
            });
        },

        onCopySection: function () {
            var aIds = this._selectedIds();
            if (aIds.length !== 1) { return; }
            var sId = aIds[0];
            var oItem = this._byId(sId);
            var sDesc = oItem.desc || sId;
            var that = this;
            MessageBox.confirm("Create a copy of section \"" + sDesc + "\" with its field assignments?", {
                title: "Copy Section",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    var oModel = that.getOwnerComponent().getModel();
                    var oOp = oModel.bindContext("/CopySection(...)");
                    oOp.setParameter("source_group_id", sId);
                    oOp.execute("$direct").then(function () {
                        var oRes = oOp.getBoundContext().getObject();
                        MessageToast.show("Section copied as " + oRes.group_id);
                        that._clearSelection(true);
                    }).catch(function (e) {
                        MessageBox.error("Copy failed: " + (e.message || "Unknown error"));
                    });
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

        // a click on any row (parent or child) opens the section
        onRowPress: function (oEvent) {
            this._open(oEvent.getSource().getBindingContext("tree").getProperty("id"));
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

        onDownloadSectionsData: function () {
            this._runDownload(SectionFieldIO.downloadSectionsWithFields(this.getOwnerComponent().getModel(), this._downloadIds()));
        },

        onDownloadSectionsTemplate: function () {
            this._runDownload(SectionFieldIO.downloadNewTemplate(this.getOwnerComponent().getModel()));
        },

        _runDownload: function (pDownload) {
            this.getView().setBusy(true);
            pDownload
                .catch(function (e) { MessageBox.error("Download failed: " + (e.message || "Unknown error")); })
                .then(function () { this.getView().setBusy(false); }.bind(this));
        },

        // Upload Sections: create / update the sections of the file (and put their fields in)
        // Upload menu: Upload Sections / Upload Field Assignment > Delta or Full Upload, then the file dialog opens
        onUploadSectionsDelta: function (oEvent) { this.onUploadSectionsPress(oEvent, false); },
        onUploadSectionsFull: function (oEvent) { this.onUploadSectionsPress(oEvent, true); },
        onUploadDelta: function (oEvent) { this.onUploadPress(oEvent, false); },
        onUploadFull: function (oEvent) { this.onUploadPress(oEvent, true); },
        onUploadSectionsPress: function (oEvent, bFull) {
            SectionFieldIO.pickFile(function (oFile) {
                SectionFieldIO.parseSectionsFile(oFile).then(function (aRows) {
                    SectionFieldIO.confirmSectionsUpload(aRows, function (bFull) {
                        this.getView().setBusy(true);
                        SectionFieldIO.uploadSections(this.getOwnerComponent().getModel(), aRows, bFull)
                            .then(function (oRes) {
                                SectionFieldIO.showSectionsResult(oRes);
                                if (oRes.success) { this._reload(); }
                            }.bind(this))
                            .catch(function (e) { MessageBox.error("Upload failed: " + (e.message || "Unknown error")); })
                            .then(function () { this.getView().setBusy(false); }.bind(this));
                    }.bind(this));
                }.bind(this)).catch(function (e) { MessageBox.error(e.message || "The file could not be read."); });
            }.bind(this), bFull);
        },

        // Upload: put the fields of the file into their sections
        onUploadPress: function (oEvent, bFull) {
            SectionFieldIO.pickFile(function (oFile) {
                SectionFieldIO.parseFile(oFile).then(function (aRows) {
                    SectionFieldIO.confirmUpload(aRows, function (bFull) {
                        this.getView().setBusy(true);
                        SectionFieldIO.upload(this.getOwnerComponent().getModel(), aRows, bFull)
                            .then(function (oRes) {
                                SectionFieldIO.showResult(oRes);
                                if (oRes.success) { this._reload(); }
                            }.bind(this))
                            .catch(function (e) { MessageBox.error("Upload failed: " + (e.message || "Unknown error")); })
                            .then(function () { this.getView().setBusy(false); }.bind(this));
                    }.bind(this));
                }.bind(this)).catch(function (e) { MessageBox.error(e.message || "The file could not be read."); });
            }.bind(this), bFull);
        }
    });
});