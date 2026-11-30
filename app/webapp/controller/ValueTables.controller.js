sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/m/ActionSheet",
    "sap/m/Button",
    "mdm/portal/util/ColumnSettings",
    "mdm/portal/util/ListPaging",
    "sap/ui/model/Sorter"
], function (
    Controller, Filter, FilterOperator,
    JSONModel, MessageToast, MessageBox, ActionSheet, Button,
    ColumnSettings, ListPaging, Sorter) {
    "use strict";

    return Controller.extend("mdm.portal.controller.ValueTables", {

        // ── Lifecycle ────────────────────────────────────────────────
        onInit: function () {
            ListPaging.attach(this, "valueTable");

            var oUiModel = new JSONModel({
                totalCount  : 0,
                usedByCounts: {},   // { valueTableId: fieldCount }
                mapping: {}         // { valueTableId: { in1, in2, in3, out1, out2 } } = fields picked on the fields' Search Help tab
            });
            this.getView().setModel(oUiModel, "ui");

            // Pre-load how many fields use each value table
            this._loadUsedByCounts();
            this._loadMapping();

            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("valueTables").attachPatternMatched(this._onRouteMatched, this);

            this._oColumnSettings = ColumnSettings(this, {
                storageKey: "mdmportal.valueTables.columnVisibility",
                columns: [
                    { id: "colDescription", label: "Description" },
                    { id: "colSourceTable", label: "Backend Table" },
                    { id: "colInput1",      label: "Input 1" },
                    { id: "colInput2",      label: "Input 2" },
                    { id: "colInput3",      label: "Input 3" },
                    { id: "colOutputKey",   label: "Output Key Field",         defaultHidden: true },
                    { id: "colOutputDesc",  label: "Output Description Field", defaultHidden: true },
                    { id: "colUsedBy",      label: "Used By" },
                    { id: "colStatus",      label: "Status" }
                ]
            });
            this._oColumnSettings.init();
        },

        onColumnSettings: function () {
            this._oColumnSettings.open();
        },

        // ── Used-by counts (fields per value table) ──────────────────
        _loadUsedByCounts: function () {
            var oModel   = this.getOwnerComponent().getModel();
            var oUiModel = this.getView().getModel("ui");
            oModel.bindList("/FieldMasters", null, null, null, {
                $select: "field_id,value_table_value_table_id"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var oCounts = {};
                aCtx.forEach(function (c) {
                    var sVt = c.getProperty("value_table_value_table_id");
                    if (sVt) { oCounts[sVt] = (oCounts[sVt] || 0) + 1; }
                });
                oUiModel.setProperty("/usedByCounts", oCounts);
            }).catch(function () {
                // decorative — ignore errors
            });
        },

        _onRouteMatched: function () {
            var oTable = this.byId("valueTable");
            if (!oTable) { return; }
            var oBinding = oTable.getBinding("items");
            if (oBinding) {
                oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
                // Re-read so edits made on the detail page show on return
                oBinding.refresh();
            } else {
                this.getView().attachEventOnce("afterRendering", function () {
                    var oB = this.byId("valueTable").getBinding("items");
                    if (oB) {
                        oB.attachEventOnce("dataReceived", this._onDataReceived, this);
                    }
                }, this);
            }
        },

        // ── Data received — counts ───────────────────────────────────
        _onDataReceived: function () {
            var oBinding = this.byId("valueTable").getBinding("items");
            if (!oBinding) { return; }

            var oHeaderCtx = oBinding.getHeaderContext && oBinding.getHeaderContext();
            if (oHeaderCtx) {
                oHeaderCtx.requestProperty("$count").then(function (iTotal) {
                    this.byId("tableTitle").setText("Value Tables (" + (iTotal || 0) + ")");
                    this.getView().getModel("ui").setProperty("/totalCount", iTotal || 0);
                }.bind(this));
            }
            // Refresh used-by counts (a field's value-table link may have changed)
            this._loadUsedByCounts();
        },

        // ── Mapped search-help fields per value table ────────────────
        // Nth input field of a field's Search Help -> Input N; 1st output -> key, 2nd -> description.
        _loadMapping: function () {
            var oModel = this.getOwnerComponent().getModel();
            var oUiModel = this.getView().getModel("ui");
            Promise.all([
                oModel.bindList("/FieldMasters", null, null, null, { $$groupId: "$direct", $select: "field_id,value_table_value_table_id" }).requestContexts(0, Infinity),
                oModel.bindList("/FieldSearchHelpParams", null, [new Sorter("sequence")], null, { $$groupId: "$direct" }).requestContexts(0, Infinity)
            ]).then(function (r) {
                var mVt = {};
                r[0].forEach(function (c) { if (c.getProperty("value_table_value_table_id")) { mVt[c.getProperty("field_id")] = c.getProperty("value_table_value_table_id"); } });
                var mMap = {};
                r[1].forEach(function (c) {
                    var sVt = mVt[c.getProperty("field_field_id")];
                    var iSeq = c.getProperty("sequence") || 0;
                    var sSlot = c.getProperty("direction") === "IN" ? ["in1", "in2", "in3"][iSeq - 1] : ["out1", "out2"][iSeq - 1];
                    if (!sVt || !sSlot) { return; }
                    var a = ((mMap[sVt] = mMap[sVt] || {})[sSlot] = mMap[sVt][sSlot] || []);
                    var sAs = c.getProperty("technical_name") || c.getProperty("assigned_field");
                    if (sAs && a.indexOf(sAs) < 0) { a.push(sAs); }
                });
                Object.keys(mMap).forEach(function (v) { Object.keys(mMap[v]).forEach(function (k) { mMap[v][k] = mMap[v][k].join(", "); }); });
                oUiModel.setProperty("/mapping", mMap);
            }).catch(function () { /* decorative */ });
        },
        _mapped: function (sVt, mMap, sSlot) {
            var s = sVt && mMap && mMap[sVt] && mMap[sVt][sSlot];
            return s || "\u2014";
        },
        formatIn1: function (v, m) { return this._mapped(v, m, "in1"); },
        formatIn2: function (v, m) { return this._mapped(v, m, "in2"); },
        formatIn3: function (v, m) { return this._mapped(v, m, "in3"); },
        formatOutKey: function (v, m) { return this._mapped(v, m, "out1"); },
        formatOutDesc: function (v, m) { return this._mapped(v, m, "out2"); },

        // ── Formatter: "Used By" count text ──────────────────────────
        formatUsedBy: function (sVtId, oCounts) {
            if (!sVtId || !oCounts) { return "\u2014"; }
            var iCount = oCounts[sVtId];
            if (iCount === undefined || iCount === null) { return "\u2014"; }
            return iCount + " field" + (iCount === 1 ? "" : "s");
        },

        // ── Filters ──────────────────────────────────────────────────
        onFilterLiveChange: function () { this._applyFilters(); },
        onFilterChange    : function () { this._applyFilters(); },
        onGo              : function () { this._applyFilters(); },

        _applyFilters: function () {
            var sSearch = this.byId("filterSearch").getValue();
            var sSource = this.byId("filterSourceTable").getValue();
            var sStatus = this.byId("filterStatus").getSelectedKey();

            var aFilters = [];

            if (sSearch) {
                aFilters.push(new Filter({
                    filters: [
                        new Filter({ path: "value_table_id", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                        new Filter({ path: "description", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false })
                    ],
                    and: false
                }));
            }
            if (sSource) {
                aFilters.push(new Filter({ path: "source_table", operator: FilterOperator.Contains, value1: sSource, caseSensitive: false }));
            }
            if (sStatus) {
                aFilters.push(new Filter("status", FilterOperator.EQ, sStatus));
            }

            var oBinding = this.byId("valueTable").getBinding("items");
            if (!oBinding) { return; }
            oBinding.filter(
                aFilters.length ? [new Filter({ filters: aFilters, and: true })] : []
            );
            oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
        },

        onClearFilters: function () {
            this.byId("filterSearch").setValue("");
            this.byId("filterSourceTable").setValue("");
            this.byId("filterStatus").setSelectedKey("");
            var oBinding = this.byId("valueTable").getBinding("items");
            if (oBinding) {
                oBinding.filter([]);
                oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
            }
        },

        // ── Multi-select toolbar ─────────────────────────────────────
        // Clear the checked rows after a bulk action and hide the bulk buttons.
        _clearSelection: function (bRefresh) {
            var oTable = this.byId("valueTable");
            oTable.removeSelections(true);
            this.onSelectionChange();
            if (bRefresh) {
                var oBinding = oTable.getBinding("items");
                if (oBinding) { oBinding.refresh(); }
            }
        },

        // Items that are still inactive (already-active rows are ignored by Activate).
        _getInactive: function (aItems) {
            return aItems.filter(function (oItem) {
                var oCtx = oItem.getBindingContext();
                if (!oCtx) { return false; }
                var v = oCtx.getProperty("status");
                var bActive = typeof v === "string"
                    ? ["active", "true", "yes", "1", "x"].indexOf(v.trim().toLowerCase()) > -1
                    : (v === true || v === 1);
                return !bActive;
            });
        },

        onSelectionChange: function () {
            var bHas = this.byId("valueTable").getSelectedItems().length > 0;
            this.byId("bulkActivateBtn").setVisible(this._getInactive(this.byId("valueTable").getSelectedItems()).length > 0);
            this.byId("bulkDeleteBtn").setVisible(bHas);
            this.byId("bulkSeparator").setVisible(bHas);
        },

        onBulkActivate: function () {
            var that = this;
            var aSelected = this.byId("valueTable").getSelectedItems();
            if (!aSelected.length) { return; }
            // leave out rows that are already active
            aSelected = this._getInactive(aSelected);
            if (!aSelected.length) { MessageToast.show("The selected value table(s) are already active."); return; }
            MessageBox.confirm("Activate " + aSelected.length + " value table(s)?", {
                title  : "Confirm Activation",
                onClose: function (sAction) {
                    if (sAction === MessageBox.Action.OK) {
                        var aPromises = aSelected.map(function (oItem) {
                            return oItem.getBindingContext().setProperty("status", "ACTIVE");
                        });
                        Promise.all(aPromises)
                            .then(function () {
                                return this.getOwnerComponent().getModel().submitBatch("$auto");
                            }.bind(this))
                            .then(function () { MessageToast.show("Activated successfully."); that._clearSelection(true); })
                            .catch(function (e) { MessageBox.error("Activation failed: " + e.message); });
                    }
                }.bind(this)
            });
        },

        onBulkDelete: function () {
            var that = this;
            var aSelected = this.byId("valueTable").getSelectedItems();
            if (!aSelected.length) { return; }
            MessageBox.confirm("Delete " + aSelected.length + " value table(s)? This cannot be undone.", {
                title  : "Confirm Deletion",
                onClose: function (sAction) {
                    if (sAction === MessageBox.Action.OK) {
                        var aPromises = aSelected.map(function (oItem) {
                            return oItem.getBindingContext().delete("$auto");
                        });
                        Promise.all(aPromises)
                            .then(function () { MessageToast.show("Deleted successfully."); that._clearSelection(); })
                            .catch(function (e) { MessageBox.error("Delete failed: " + e.message); });
                    }
                }.bind(this)
            });
        },

        // ── Row context menu ─────────────────────────────────────────
        onRowMenuPress: function (oEvent) {
            var oButton = oEvent.getSource();
            var oCtx    = oButton.getBindingContext();

            if (!this._oActionSheet) {
                this._oActionSheet = new ActionSheet({
                    buttons: [
                        new Button({ text: "Edit",       icon: "sap-icon://edit",    press: this._onMenuEdit.bind(this) }),
                        new Button({ text: "Duplicate",  icon: "sap-icon://copy",    press: function () { MessageToast.show("Duplicate — coming soon"); } }),
                        new Button({ text: "Deactivate", icon: "sap-icon://decline", press: this._onMenuDeactivate.bind(this) })
                    ]
                });
                this.getView().addDependent(this._oActionSheet);
            }
            this._oMenuCtx = oCtx;
            this._oActionSheet.openBy(oButton);
        },

        _onMenuEdit: function () {
            var sId = this._oMenuCtx.getProperty("value_table_id");
            this.getOwnerComponent().getRouter().navTo("valueTableDetail", {
                valueTableId: encodeURIComponent(sId.toLowerCase())
            });
        },

        _onMenuDeactivate: function () {
            this._oMenuCtx.setProperty("status", "INACTIVE");
            this.getOwnerComponent().getModel().submitBatch("$auto")
                .then(function () { MessageToast.show("Value table deactivated."); })
                .catch(function (e) { MessageBox.error("Failed: " + e.message); });
        },

        // ── Navigation ───────────────────────────────────────────────
        onLinkPress: function (oEvent) {
            var sId = oEvent.getSource().getBindingContext().getProperty("value_table_id");
            this.getOwnerComponent().getRouter().navTo("valueTableDetail", {
                valueTableId: encodeURIComponent(sId.toLowerCase())
            });
        },

        onRowPress: function (oEvent) {
            var sId = oEvent.getSource().getBindingContext().getProperty("value_table_id");
            this.getOwnerComponent().getRouter().navTo("valueTableDetail", {
                valueTableId: encodeURIComponent(sId.toLowerCase())
            });
        },

        onAdd: function () {
            this.getOwnerComponent().getRouter().navTo("valueTableDetail", { valueTableId: "NEW" });
        },

        // ── Export ───────────────────────────────────────────────────
        onExport: function () {
            var oBinding = this.byId("valueTable").getBinding("items");
            if (!oBinding) { return; }
            oBinding.requestContexts(0, oBinding.getLength()).then(function (aCtx) {
                var aData = aCtx.map(function (oCtx) {
                    return {
                        "Value Table Name" : oCtx.getProperty("value_table_id"),
                        "Description" : oCtx.getProperty("description"),
                        "Source Table": oCtx.getProperty("source_table"),
                        "Output Key"  : oCtx.getProperty("output_key"),
                        "Output Desc" : oCtx.getProperty("output_desc") || "",
                        "Input 1"     : oCtx.getProperty("input_1") || "",
                        "Input 2"     : oCtx.getProperty("input_2") || "",
                        "Input 3"     : oCtx.getProperty("input_3") || "",
                        "Status"      : oCtx.getProperty("status")
                    };
                });
                this._downloadCSV(aData, "value-tables.csv");
            }.bind(this)).catch(function (e) {
                MessageBox.error("Export failed: " + e.message);
            });
        },

        _downloadCSV: function (aData, sFilename) {
            if (!aData || !aData.length) { MessageToast.show("No data to export."); return; }
            var aKeys = Object.keys(aData[0]);
            var sCSV  = aKeys.join(",") + "\n" +
                aData.map(function (r) {
                    return aKeys.map(function (k) {
                        return '"' + String(r[k] !== undefined ? r[k] : "").replace(/"/g, '""') + '"';
                    }).join(",");
                }).join("\n");
            var oBlob = new Blob([sCSV], { type: "text/csv;charset=utf-8;" });
            var sUrl  = URL.createObjectURL(oBlob);
            var oLink = document.createElement("a");
            oLink.href = sUrl; oLink.download = sFilename; oLink.click();
            URL.revokeObjectURL(sUrl);
        }
    });
});