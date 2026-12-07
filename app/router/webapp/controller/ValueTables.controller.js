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
    "sap/ui/core/format/DateFormat"
], function (
    Controller, Filter, FilterOperator,
    JSONModel, MessageToast, MessageBox,
    ColumnSettings, ListPaging, ValueTableIO, DateFormat) {
    "use strict";

    // Value Tables list (Screen Setup > Value Tables)
    return Controller.extend("mdm.portal.controller.ValueTables", {

        onInit: function () {
            ListPaging.attach(this, "valueTable");
            this.getView().setModel(new JSONModel({ totalCount: 0 }), "ui");

            this.getOwnerComponent().getRouter().getRoute("valueTables")
                .attachPatternMatched(this._onRouteMatched, this);

            this._oColumnSettings = ColumnSettings(this, {
                storageKey: "mdmportal.valueTables.columnVisibility.v6",
                columns: [
                    { id: "colDescription", label: "Description" },
                    { id: "colBackend",     label: "SAP Reference Table" },
                    { id: "colSource",      label: "Source", defaultHidden: true },
                    { id: "colSearchHelps", label: "Search Helps", defaultHidden: true },
                    { id: "colLoaded",      label: "Last Updated" },
                    { id: "colActive",      label: "Status" }
                ]
            });
            this._oColumnSettings.init();
        },

        // Date and time of the last values upload; a dash when nothing was uploaded yet
        fmtUpload: function (sTs) {
            if (!sTs) { return "\u2014"; }
            return DateFormat.getDateTimeInstance({ style: "medium" }).format(new Date(sTs));
        },

        onColumnSettings: function () { this._oColumnSettings.open(); },

        _onRouteMatched: function () {
            var oBinding = this.byId("valueTable") && this.byId("valueTable").getBinding("items");
            if (oBinding) {
                oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
                oBinding.refresh();   // show edits made on the detail page
            } else {
                this.getView().attachEventOnce("afterRendering", function () {
                    var oB = this.byId("valueTable").getBinding("items");
                    if (oB) { oB.attachEventOnce("dataReceived", this._onDataReceived, this); }
                }, this);
            }
        },

        _onDataReceived: function () {
            var oBinding = this.byId("valueTable").getBinding("items");
            var oHeaderCtx = oBinding && oBinding.getHeaderContext && oBinding.getHeaderContext();
            if (oHeaderCtx) {
                oHeaderCtx.requestProperty("$count").then(function (iTotal) {
                    this.byId("tableTitle").setText("Reference Data (" + (iTotal || 0) + ")");
                    this.getView().getModel("ui").setProperty("/totalCount", iTotal || 0);
                }.bind(this));
            }
        },

        // ── Filters ──────────────────────────────────────────────────
        onFilterLiveChange: function () { this._applyFilters(); },
        onFilterChange    : function () { this._applyFilters(); },
        onGo              : function () { this._applyFilters(); },

        _applyFilters: function () {
            var sSearch = this.byId("filterSearch").getValue();
            var sBackend = this.byId("filterBackend").getValue();
            var sActive = this.byId("filterActive").getSelectedKey();
            var aFilters = [];
            if (sSearch) {
                aFilters.push(new Filter({
                    filters: [
                        new Filter({ path: "value_table_id", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                        new Filter({ path: "description", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false })
                    ], and: false
                }));
            }
            if (sBackend) { aFilters.push(new Filter({ path: "backend_table", operator: FilterOperator.Contains, value1: sBackend, caseSensitive: false })); }
            if (sActive) { aFilters.push(new Filter("is_active", FilterOperator.EQ, sActive === "true")); }
            var oBinding = this.byId("valueTable").getBinding("items");
            if (!oBinding) { return; }
            oBinding.filter(aFilters.length ? [new Filter({ filters: aFilters, and: true })] : []);
            oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
        },

        onClearFilters: function () {
            this.byId("filterSearch").setValue("");
            this.byId("filterBackend").setValue("");
            this.byId("filterActive").setSelectedKey("");
            var oBinding = this.byId("valueTable").getBinding("items");
            if (oBinding) {
                oBinding.filter([]);
                oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
            }
        },

        // ── Selection / bulk actions ─────────────────────────────────
        // The list reads the read-only overview; changes go to the ValueTables entity.
        _selectedIds: function () {
            return this.byId("valueTable").getSelectedItems().map(function (o) {
                return o.getBindingContext().getProperty("value_table_id");
            });
        },

        onSelectionChange: function () {
            var aItems = this.byId("valueTable").getSelectedItems();
            var bAny = aItems.length > 0;
            var fn = function (b) { return aItems.some(function (o) { return o.getBindingContext().getProperty("is_active") === b; }); };
            this.byId("bulkActivateBtn").setVisible(fn(false));
            this.byId("bulkDeactivateBtn").setVisible(fn(true));
            this.byId("bulkSeparator").setVisible(bAny);
        },

        _clearSelection: function () {
            var oTable = this.byId("valueTable");
            oTable.removeSelections(true);
            this.onSelectionChange();
            var oB = oTable.getBinding("items");
            if (oB) { oB.refresh(); }
        },

        _patchEach: function (aIds, oData) {
            var oModel = this.getOwnerComponent().getModel();
            return Promise.all(aIds.map(function (sId) {
                var oB = oModel.bindContext("/ValueTables('" + sId + "')", null, { $$updateGroupId: "$direct" });
                return oB.requestObject().then(function () {
                    var oCtx = oB.getBoundContext();
                    return Promise.all(Object.keys(oData).map(function (k) { return oCtx.setProperty(k, oData[k]); }));
                });
            }));
        },

        onBulkActive: function () { this._setActive(true); },
        onBulkInactive: function () { this._setActive(false); },

        _setActive: function (bActive) {
            var aIds = this._selectedIds();
            if (!aIds.length) { return; }
            var oModel = this.getOwnerComponent().getModel();
            var fnRun = function () {
                this._patchEach(aIds, { is_active: bActive })
                    .then(function () { MessageToast.show(aIds.length + " value table(s) " + (bActive ? "activated." : "deactivated."));
                        this._clearSelection();
                        // the list shows the overview, so reload it to show the new status
                        var oB = this.byId("valueTable").getBinding("items");
                        if (oB) { oB.refresh(); }
                    }.bind(this))
                    .catch(function (e) { MessageBox.error("Failed: " + e.message); });
            }.bind(this);
            if (bActive) { fnRun(); return; }
            // Warn when the value table is still used by search helps
            var aF = aIds.map(function (s) { return new Filter("value_table_id", FilterOperator.EQ, s); });
            oModel.bindList("/SearchHelpOverview", null, null, [new Filter({ filters: aF, and: false })], { $$groupId: "$direct" })
                .requestContexts(0, 200).then(function (aCtx) {
                    if (!aCtx.length) { fnRun(); return; }
                    var aTxt = aCtx.map(function (c) { return c.getProperty("search_help_id") + " (" + c.getProperty("field_count") + " screen field(s))"; });
                    MessageBox.warning("The selected value table(s) are still used by search help:\n\n" + aTxt.join("\n") + "\n\nDeactivate anyway?", {
                        actions: ["Deactivate", MessageBox.Action.CANCEL],
                        onClose: function (s) { if (s === "Deactivate") { fnRun(); } }
                    });
                }).catch(fnRun);
        },

        onBulkDelete: function () {
            var aIds = this._selectedIds();
            if (!aIds.length) { return; }
            MessageBox.confirm("Delete " + aIds.length + " value table(s) with all their values? This cannot be undone.", {
                title: "Confirm Deletion",
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    var oModel = this.getOwnerComponent().getModel();
                    Promise.all(aIds.map(function (sId) {
                        var oB = oModel.bindContext("/ValueTables('" + sId + "')", null, { $$updateGroupId: "$direct" });
                        return oB.requestObject().then(function () { return oB.getBoundContext().delete("$direct"); });
                    })).then(function () { MessageToast.show("Deleted successfully."); this._clearSelection(); }.bind(this))
                        .catch(function (e) { MessageBox.error("Delete failed: " + e.message); this._clearSelection(); }.bind(this));
                }.bind(this)
            });
        },

        // ── Navigation ───────────────────────────────────────────────
        _open: function (sId) {
            this.getOwnerComponent().getRouter().navTo("valueTableDetail", { valueTableId: encodeURIComponent(sId) });
        },
        onLinkPress: function (oEvent) { this._open(oEvent.getSource().getBindingContext().getProperty("value_table_id")); },
        onRowPress: function (oEvent) { this._open(oEvent.getSource().getBindingContext().getProperty("value_table_id")); },
        onAdd: function () { this.getOwnerComponent().getRouter().navTo("valueTableDetail", { valueTableId: "NEW" }); },

        onDownloadTemplate: function () { ValueTableIO.downloadCombinedTemplate(); },
        // Download: first Template or Data is chosen
        onDownload: function () {
            ValueTableIO.askDownloadType("Download Reference Data",
                "The selected reference data tables with their values (all if none is selected), in the upload layout.",
                function (bFormat) {
                    var aIds = this.byId("valueTable").getSelectedContexts().map(function (c) { return c.getProperty("value_table_id"); });
                    this.getView().setBusy(true);
                    (bFormat ? ValueTableIO.downloadCombinedFormat() : ValueTableIO.downloadCombined(this.getOwnerComponent().getModel(), aIds))
                        .catch(function (e) { MessageBox.error("Download failed: " + (e.message || "Unknown error")); })
                        .then(function () { this.getView().setBusy(false); }.bind(this));
                }.bind(this));
        },

        // ── Upload Value Tables (header level) ───
        // Upload: first Delta or Full is chosen, then the file dialog opens
        onUploadPress: function () {
            ValueTableIO.askUploadType("Upload Reference Data",
                "Delta: Adds new tables and values and updates existing ones. Nothing is deleted.",
                "Full: The existing entries of the tables in the file are deleted and replaced by the file.",
                function (bFullChoice) {
                    ValueTableIO.pickFile(function (oFile) { this._uploadFile(oFile, bFullChoice); }.bind(this));
                }.bind(this));
        },
        _uploadFile: function (oFile, bFullChoice) {
            var oUploader = { clear: function () {} };
            ValueTableIO.parseCombinedFile(oFile).then(function (aRows) {
                ValueTableIO.confirmCombinedUpload(aRows, bFullChoice, function (bFull) {
                    this.getView().setBusy(true);
                    ValueTableIO.uploadCombined(this.getOwnerComponent().getModel(), aRows, function (iDone, iAll) {
                        this.getView().setBusyIndicatorDelay(0);
                        console.info("[MDM] value table upload " + iDone + " / " + iAll);
                    }.bind(this), bFull)
                        .then(function (oRes) {
                            ValueTableIO.showCombinedResult(oRes);
                            var oB = this.byId("valueTable").getBinding("items");
                            if (oB) { oB.refresh(); oB.attachEventOnce("dataReceived", this._onDataReceived, this); }
                        }.bind(this))
                        .catch(function (e) { MessageBox.error("Upload failed: " + (e.message || "Unknown error")); })
                        .then(function () { this.getView().setBusy(false); oUploader.clear(); }.bind(this));
                }.bind(this));
            }.bind(this)).catch(function (e) { MessageBox.error(e.message || "The file could not be read."); });
        }
    });
});