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
    "sap/ui/core/format/DateFormat",
    "mdm/portal/util/ListFilterReset"
], function (
    Controller, Filter, FilterOperator,
    JSONModel, MessageToast, MessageBox,
    ColumnSettings, ListPaging, ValueTableIO, DateFormat, ListFilterReset) {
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
                    { id: "colLoaded",      label: "Last Updated" }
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
            // opened from another menu item: start without the header filters of the last visit
            var bReset = ListFilterReset.enteredFromElsewhere("valueTables");
            if (bReset) { this._clearFilterControls(); }
            var oBinding = this.byId("valueTable") && this.byId("valueTable").getBinding("items");
            if (oBinding) {
                oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
                // show edits made on the detail page (dropping the filters reads afresh as well)
                if (bReset && oBinding.getFilters("Application").length) { oBinding.filter([]); } else { oBinding.refresh(); }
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
            var oBinding = this.byId("valueTable").getBinding("items");
            if (!oBinding) { return; }
            oBinding.filter(aFilters.length ? [new Filter({ filters: aFilters, and: true })] : []);
            oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
        },

        _clearFilterControls: function () {
            this.byId("filterSearch").setValue("");
            this.byId("filterBackend").setValue("");
        },

        onClearFilters: function () {
            this._clearFilterControls();
            var oBinding = this.byId("valueTable").getBinding("items");
            if (oBinding) {
                oBinding.filter([]);
                oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
            }
        },

        // ── Navigation ───────────────────────────────────────────────
        _open: function (sId) {
            this.getOwnerComponent().getRouter().navTo("valueTableDetail", { valueTableId: encodeURIComponent(sId) });
        },
        onLinkPress: function (oEvent) { this._open(oEvent.getSource().getBindingContext().getProperty("value_table_id")); },
        onRowPress: function (oEvent) { this._open(oEvent.getSource().getBindingContext().getProperty("value_table_id")); },
        onAdd: function () { this.getOwnerComponent().getRouter().navTo("valueTableDetail", { valueTableId: "NEW" }); },

        // Download menu: Data (selected tables, all if none) or Template (empty upload file)
        onDownloadData: function () {
            var aIds = this.byId("valueTable").getSelectedContexts().map(function (c) { return c.getProperty("value_table_id"); });
            this._runDownload(ValueTableIO.downloadCombined(this.getOwnerComponent().getModel(), aIds));
        },
        onDownloadTemplate: function () {
            this._runDownload(ValueTableIO.downloadCombinedFormat());
        },
        _runDownload: function (oPromise) {
            this.getView().setBusy(true);
            oPromise.catch(function (e) { MessageBox.error("Download failed: " + (e.message || "Unknown error")); })
                .then(function () { this.getView().setBusy(false); }.bind(this));
        },

        // ── Upload Value Tables (header level) ───
        // Upload menu: Delta Upload or Full Upload, then the file dialog opens
        onUploadDelta: function () { ValueTableIO.pickFile(this._uploadFile.bind(this), false); },
        onUploadFull: function () { ValueTableIO.pickFile(this._uploadFile.bind(this), true); },
        _uploadFile: function (oFile) {
            var oUploader = { clear: function () {} };
            ValueTableIO.parseCombinedFile(oFile).then(function (aRows) {
                // Validate: no two reference data tables may share the same SAP Reference Table
                var mBt = {};
                aRows.forEach(function (r) {
                    var bt = (r.backend_table || "").replace(/\s+/g, " ").trim().toLowerCase();
                    if (!bt) { return; }
                    if (!mBt[bt]) { mBt[bt] = { descs: [], origBt: r.backend_table }; }
                    var desc = (r.description || "").replace(/\s+/g, " ").trim().toLowerCase();
                    if (mBt[bt].descs.indexOf(desc) < 0) { mBt[bt].descs.push(desc); }
                });
                var aDup = Object.keys(mBt).filter(function (k) { return mBt[k].descs.length > 1; });
                if (aDup.length) {
                    var info = mBt[aDup[0]];
                    MessageBox.error("SAP Reference Table \"" + info.origBt + "\" is used by " + info.descs.length +
                        " reference data tables in the file (" + info.descs.map(function (d) { return "\u201c" + d + "\u201d"; }).join(", ") +
                        "). Each SAP Reference Table must belong to only one reference data table.");
                    return;
                }
                ValueTableIO.confirmCombinedUpload(aRows, function (bFull) {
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
                        .catch(function (e) {
                            var sMsg = (e && e.message) || "Unknown error";
                            console.error("[MDM] Upload error:", e);
                            MessageBox.error(sMsg, { title: "Upload failed", styleClass: "sapUiSizeCompact" });
                        })
                        .then(function () { this.getView().setBusy(false); oUploader.clear(); }.bind(this));
                }.bind(this));
            }.bind(this)).catch(function (e) { MessageBox.error(e.message || "The file could not be read."); });
        }
    });
});