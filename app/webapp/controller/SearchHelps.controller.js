sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "mdm/portal/util/ColumnSettings",
    "mdm/portal/util/ListPaging",
    "mdm/portal/util/ValueTableIO",
    "mdm/portal/util/ListFilterReset"
], function (Controller, Filter, FilterOperator, JSONModel, MessageToast, MessageBox, ColumnSettings, ListPaging, ValueTableIO, ListFilterReset) {
    "use strict";

    // Search Helps list (Screen Setup > Search Helps)
    return Controller.extend("mdm.portal.controller.SearchHelps", {

        // Download menu: Data (selected search helps, all if none) or Template (empty upload file)
        onDownloadData: function () {
            var aIds = this.byId("searchHelpTable").getSelectedContexts().map(function (c) { return c.getProperty("search_help_id"); });
            this._runDownload(ValueTableIO.downloadSearchHelps(this.getOwnerComponent().getModel(), aIds));
        },
        onDownloadTemplate: function () {
            this._runDownload(ValueTableIO.downloadSearchHelpFormat());
        },
        _runDownload: function (oPromise) {
            this.getView().setBusy(true);
            oPromise.catch(function (e) { MessageBox.error("Download failed: " + (e.message || "Unknown error")); })
                .then(function () { this.getView().setBusy(false); }.bind(this));
        },

        // ── Upload Search Helps (header and fields in one file) ──
        // Upload menu: Delta or Full, then the file dialog opens (Full is confirmed after the file is read)
        onUploadDelta: function () { ValueTableIO.pickFile(function (oFile) { this._uploadFile(oFile, false); }.bind(this)); },
        onUploadFull: function () { ValueTableIO.pickFile(function (oFile) { this._uploadFile(oFile, true); }.bind(this)); },
        _uploadFile: function (oFile, bFullChoice) {
            var oUploader = { clear: function () {} };
            ValueTableIO.parseSearchHelpFile(oFile).then(function (aRows) {
                ValueTableIO.confirmSearchHelpUpload(aRows, bFullChoice, function (bFull) {
                    this.getView().setBusy(true);
                    ValueTableIO.uploadSearchHelps(this.getOwnerComponent().getModel(), aRows, bFull)
                        .then(function (oRes) {
                            ValueTableIO.showSearchHelpResult(oRes);
                            var oB = this.byId("searchHelpTable").getBinding("items");
                            if (oB) { oB.refresh(); oB.attachEventOnce("dataReceived", this._onDataReceived, this); }
                        }.bind(this))
                        .catch(function (e) { MessageBox.error("Upload failed: " + (e.message || "Unknown error")); })
                        .then(function () { this.getView().setBusy(false); oUploader.clear(); }.bind(this));
                }.bind(this));
                oUploader.clear();
            }.bind(this)).catch(function (e) { MessageBox.error(e.message || "The file could not be read."); oUploader.clear(); });
        },

        onInit: function () {
            ListPaging.attach(this, "searchHelpTable");
            this.getView().setModel(new JSONModel({ totalCount: 0 }), "ui");
            this.getOwnerComponent().getRouter().getRoute("searchHelps")
                .attachPatternMatched(this._onRouteMatched, this);

            this._oColumnSettings = ColumnSettings(this, {
                storageKey: "mdmportal.searchHelps.columnVisibility.v2",
                columns: [
                    { id: "colDescription", label: "Description" },
                    { id: "colValueTable",  label: "Reference Data Table" },
                    { id: "colBackendTable", label: "SAP Backend Table" },
                    { id: "colMax",         label: "Max Results", defaultHidden: true },
                    { id: "colActive",      label: "Status" }
                ]
            });
            this._oColumnSettings.init();
        },

        onColumnSettings: function () { this._oColumnSettings.open(); },

        _onRouteMatched: function () {
            // opened from another menu item: start without the header filters of the last visit
            var bReset = ListFilterReset.enteredFromElsewhere("searchHelps");
            if (bReset) { this._clearFilterControls(); }
            var oB = this.byId("searchHelpTable") && this.byId("searchHelpTable").getBinding("items");
            if (oB) {
                oB.attachEventOnce("dataReceived", this._onDataReceived, this);
                // dropping the filters reads afresh from the server; otherwise refresh
                if (bReset && oB.getFilters("Application").length) { oB.filter([]); } else { oB.refresh(); }
            } else {
                this.getView().attachEventOnce("afterRendering", function () {
                    var o = this.byId("searchHelpTable").getBinding("items");
                    if (o) { o.attachEventOnce("dataReceived", this._onDataReceived, this); }
                }, this);
            }
        },

        _onDataReceived: function () {
            var oB = this.byId("searchHelpTable").getBinding("items");
            var oH = oB && oB.getHeaderContext && oB.getHeaderContext();
            if (oH) {
                oH.requestProperty("$count").then(function (n) {
                    this.byId("tableTitle").setText("Search Help (" + (n || 0) + ")");
                }.bind(this));
            }
        },

        // ── Filters ──────────────────────────────────────────────────
        onFilterLiveChange: function () { this._applyFilters(); },
        onFilterChange: function () { this._applyFilters(); },
        onGo: function () { this._applyFilters(); },

        _applyFilters: function () {
            var sSearch = this.byId("filterSearch").getValue();
            var sVt = this.byId("filterVt").getSelectedKey();
            var sAct = this.byId("filterActive").getSelectedKey();
            var a = [];
            if (sSearch) {
                a.push(new Filter({
                    filters: [
                        new Filter({ path: "search_help_id", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                        new Filter({ path: "description", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                        new Filter({ path: "backend_table", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false })
                    ], and: false
                }));
            }
            if (sVt) { a.push(new Filter("value_table_id", FilterOperator.EQ, sVt)); }
            if (sAct) { a.push(new Filter("is_active", FilterOperator.EQ, sAct === "true")); }
            var oB = this.byId("searchHelpTable").getBinding("items");
            if (!oB) { return; }
            oB.filter(a.length ? [new Filter({ filters: a, and: true })] : []);
            oB.attachEventOnce("dataReceived", this._onDataReceived, this);
        },

        _clearFilterControls: function () {
            this.byId("filterSearch").setValue("");
            this.byId("filterVt").setSelectedKey("").setValue("");
            this.byId("filterActive").setSelectedKey("");
        },

        onClearFilters: function () {
            this._clearFilterControls();
            var oB = this.byId("searchHelpTable").getBinding("items");
            if (oB) { oB.filter([]); oB.attachEventOnce("dataReceived", this._onDataReceived, this); }
        },

        // ── Bulk actions (list reads the overview; changes go to SearchHelps) ──
        _selectedIds: function () {
            return this.byId("searchHelpTable").getSelectedItems().map(function (o) { return o.getBindingContext().getProperty("search_help_id"); });
        },

        onSelectionChange: function () {
            var aItems = this.byId("searchHelpTable").getSelectedItems();
            var fn = function (b) { return aItems.some(function (o) { return o.getBindingContext().getProperty("is_active") === b; }); };
            this.byId("bulkActivateBtn").setVisible(fn(false));
            this.byId("bulkDeactivateBtn").setVisible(fn(true));
            this.byId("bulkSeparator").setVisible(aItems.length > 0);
        },

        _clearSelection: function () {
            var oT = this.byId("searchHelpTable");
            oT.removeSelections(true);
            this.onSelectionChange();
            var oB = oT.getBinding("items");
            if (oB) { oB.refresh(); }
        },

        onBulkActive: function () { this._setActive(true); },
        onBulkInactive: function () { this._setActive(false); },

        _setActive: function (bActive) {
            var aIds = this._selectedIds();
            if (!aIds.length) { return; }
            var oModel = this.getOwnerComponent().getModel();
            var fnRun = function () {
                Promise.all(aIds.map(function (sId) {
                    var oB = oModel.bindContext("/SearchHelps('" + sId + "')", null, { $$updateGroupId: "$direct" });
                    return oB.requestObject().then(function () { return oB.getBoundContext().setProperty("is_active", bActive); });
                })).then(function () { MessageToast.show(aIds.length + " search help(s) " + (bActive ? "activated." : "deactivated.")); this._clearSelection(); var oLB = this.byId("searchHelpTable") && this.byId("searchHelpTable").getBinding("items"); if (oLB) { oLB.refresh(); } }.bind(this))
                    .catch(function (e) { MessageBox.error("Failed: " + e.message); });
            }.bind(this);
            if (bActive) { fnRun(); return; }
            // Deactivating a search help that is still in use: list the affected screen fields first
            var aF = aIds.map(function (s) { return new Filter("search_help_search_help_id", FilterOperator.EQ, s); });
            oModel.bindList("/FieldMasters", null, null, [new Filter({ filters: aF, and: false })],
                { $$groupId: "$direct", $select: "field_id,description,search_help_search_help_id" })
                .requestContexts(0, 100).then(function (aCtx) {
                    if (!aCtx.length) { fnRun(); return; }
                    var aTxt = aCtx.slice(0, 15).map(function (c) { return c.getProperty("field_id") + " " + c.getProperty("description") + " (" + c.getProperty("search_help_search_help_id") + ")"; });
                    MessageBox.warning("Still used by these screen fields:\n\n" + aTxt.join("\n") + (aCtx.length > 15 ? "\n… and " + (aCtx.length - 15) + " more" : "") + "\n\nDeactivate anyway?", {
                        actions: ["Deactivate", MessageBox.Action.CANCEL],
                        onClose: function (s) { if (s === "Deactivate") { fnRun(); } }
                    });
                }).catch(fnRun);
        },

        onBulkDelete: function () {
            var aIds = this._selectedIds();
            if (!aIds.length) { return; }
            MessageBox.confirm("Delete " + aIds.length + " search help(s)? This cannot be undone.", {
                title: "Confirm Deletion",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    var oModel = this.getOwnerComponent().getModel();
                    Promise.all(aIds.map(function (sId) {
                        var oB = oModel.bindContext("/SearchHelps('" + sId + "')", null, { $$updateGroupId: "$direct" });
                        return oB.requestObject().then(function () { return oB.getBoundContext().delete("$direct"); });
                    })).then(function () { MessageToast.show("Deleted successfully."); this._clearSelection(); }.bind(this))
                        .catch(function (e) { MessageBox.error("Delete failed: " + e.message); this._clearSelection(); }.bind(this));
                }.bind(this)
            });
        },

        // ── Navigation ───────────────────────────────────────────────
        _open: function (sId) { this.getOwnerComponent().getRouter().navTo("searchHelpDetail", { searchHelpId: encodeURIComponent(sId) }); },
        onLinkPress: function (oEvent) { this._open(oEvent.getSource().getBindingContext().getProperty("search_help_id")); },
        onRowPress: function (oEvent) { this._open(oEvent.getSource().getBindingContext().getProperty("search_help_id")); },
        onAdd: function () { this.getOwnerComponent().getRouter().navTo("searchHelpDetail", { searchHelpId: "NEW" }); }
    });
});