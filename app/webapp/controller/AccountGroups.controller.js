sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/m/ActionSheet",
    "sap/m/Button",
    "mdm/portal/util/ListPaging",
    "mdm/portal/util/ListFilterReset"
], function (
    Controller, Filter, FilterOperator,
    JSONModel, MessageToast, MessageBox, ActionSheet, Button, ListPaging, ListFilterReset) {
    "use strict";

    // Grouping menu entries (App.view.xml, manifest routes) → the type of groupings listed
    var ROUTE_TYPE = { customerAccountGroups: "CUSTOMER", vendorAccountGroups: "VENDOR", bpGroupings: "BP" };
    var TYPE_TITLE = { CUSTOMER: "Customer Account Groups", VENDOR: "Vendor Account Groups", BP: "BP Grouping" };
    var TYPE_FILE  = { CUSTOMER: "customer-account-groups.csv", VENDOR: "vendor-account-groups.csv", BP: "bp-grouping.csv" };

    return Controller.extend("mdm.portal.controller.AccountGroups", {

        onInit: function () {
            ListPaging.attach(this, "agTable");

            var oUiModel = new JSONModel({
                bpType       : "CUSTOMER",   // the menu entry opened: which groupings and columns show
                typeTitle    : "Customer Account Groups",
                customerCount: 0,
                vendorCount  : 0,
                fieldCounts  : {}
            });
            this.getView().setModel(oUiModel, "ui");

            this._loadCounts();

            // one list, opened from three menu entries (Grouping): the route sets the type shown.
            // "accountGroups" (the old link) opens the type shown last.
            var oRouter = this.getOwnerComponent().getRouter();
            ["accountGroups", "customerAccountGroups", "vendorAccountGroups", "bpGroupings"].forEach(function (sRoute) {
                oRouter.getRoute(sRoute).attachPatternMatched(this._onRouteMatched, this);
            }.bind(this));
        },

        // Field counts per account group, plus customer/vendor totals
        _loadCounts: function () {
            var oModel   = this.getOwnerComponent().getModel();
            var oUiModel = this.getView().getModel("ui");

            oModel.bindList("/AccountGroupFields", null, null, null, {
                $select: "account_group_account_group_id,field_field_id"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var oCounts = {};
                aCtx.forEach(function (c) {
                    var sId = c.getProperty("account_group_account_group_id");
                    if (sId) { oCounts[sId] = (oCounts[sId] || 0) + 1; }
                });
                oUiModel.setProperty("/fieldCounts", oCounts);
            }).catch(function () {});

            oModel.bindList("/AccountGroups", null, null, null, {
                $select: "account_group_id,type"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var iCust = 0, iVen = 0;
                aCtx.forEach(function (c) {
                    if (c.getProperty("type") === "CUSTOMER") { iCust++; }
                    else if (c.getProperty("type") === "VENDOR") { iVen++; }
                });
                oUiModel.setProperty("/customerCount", iCust);
                oUiModel.setProperty("/vendorCount", iVen);
            }).catch(function () {});
        },

        _onRouteMatched: function (oEvent) {
            var oUi   = this.getView().getModel("ui");
            var sType = ROUTE_TYPE[oEvent.getParameter("name")] || oUi.getProperty("/bpType") || "CUSTOMER";
            var bTypeChanged = sType !== oUi.getProperty("/bpType");
            oUi.setProperty("/bpType", sType);
            oUi.setProperty("/typeTitle", TYPE_TITLE[sType]);
            this.getOwnerComponent()._sGroupingListType = sType;   // the detail page goes back to this list
            // opened from another menu item or another Grouping entry: start without the last filters
            if (ListFilterReset.enteredFromElsewhere("accountGroups") || bTypeChanged) {
                this._clearFilterControls();
                this.byId("agTable").removeSelections(true);
            }
            var oTable = this.byId("agTable");
            if (!oTable) { return; }
            var oBinding = oTable.getBinding("items");
            if (oBinding) {
                this._applyFilters();
                oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
                // filter() is a no-op when the filter values haven't changed since
                // the last visit, which left stale rows showing after an edit on
                // the detail page (e.g. toggling Active) until a hard refresh.
                // Force a fresh read every time this route is (re-)entered.
                oBinding.refresh();
            } else {
                this.getView().attachEventOnce("afterRendering", function () {
                    this._applyFilters();
                }.bind(this));
            }
        },

        _onDataReceived: function () {
            var oBinding = this.byId("agTable").getBinding("items");
            if (!oBinding) { return; }
            var oHeaderCtx = oBinding.getHeaderContext && oBinding.getHeaderContext();
            if (oHeaderCtx) {
                oHeaderCtx.requestProperty("$count").then(function (iTotal) {
                    this.byId("tableTitle").setText(TYPE_TITLE[this.getView().getModel("ui").getProperty("/bpType")] +
                        " (" + (iTotal || 0) + ")");
                }.bind(this));
            }
            this._loadCounts();
        },

        // ── Formatters ───────────────────────────────────────────────
        formatType: function (sType) {
            if (sType === "CUSTOMER") { return "Customer"; }
            if (sType === "VENDOR")   { return "Vendor"; }
            return sType || "—";
        },
        // Internal / External number assignment flag
        formatNumbering: function (sMode) {
            if (sMode === "INTERNAL") { return "Internal"; }
            if (sMode === "EXTERNAL") { return "External"; }
            return sMode || "—";
        },
        formatActiveText: function (vActive) {
            return this._truthy(vActive) ? "Active" : "Inactive";
        },
        formatActiveState: function (vActive) {
            return this._truthy(vActive) ? "Success" : "Error";
        },
        _truthy: function (v) {
            if (typeof v === "string") {
                var s = v.trim().toLowerCase();
                return (s === "yes" || s === "true" || s === "1" || s === "active" || s === "x");
            }
            return v === true || v === 1;
        },
        formatCount: function (sId, oCounts) {
            if (!sId || !oCounts) { return "0"; }
            var iCount = oCounts[sId];
            return (iCount === undefined || iCount === null) ? "0" : String(iCount);
        },

        // ── Filters ──────────────────────────────────────────────────
        onFilterLiveChange: function () { this._applyFilters(); },
        onFilterChange    : function () { this._applyFilters(); },
        onGo              : function () { this._applyFilters(); },

        _applyFilters: function () {
            var sSearch = this.byId("filterSearch").getValue();
            var sType   = this.getView().getModel("ui").getProperty("/bpType") || "CUSTOMER";

            var aFilters = [];
            if (sType) { aFilters.push(new Filter("type", FilterOperator.EQ, sType)); }
            if (sSearch) {
                aFilters.push(new Filter({
                    filters: [
                        new Filter({ path: "account_group_id", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                        new Filter({ path: "technical_name", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                        new Filter({ path: "customer_account_group", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                        new Filter({ path: "vendor_account_group", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                        new Filter({ path: "description", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false })
                    ],
                    and: false
                }));
            }
            var oBinding = this.byId("agTable").getBinding("items");
            if (!oBinding) { return; }
            oBinding.filter(aFilters.length ? [new Filter({ filters: aFilters, and: true })] : []);
            oBinding.attachEventOnce("dataReceived", this._onDataReceived, this);
        },

        onClearFilters: function () {
            this._clearFilterControls();
            this._applyFilters();
        },

        _clearFilterControls: function () {
            this.byId("filterSearch").setValue("");
        },

        // ── Multi-select ─────────────────────────────────────────────
        // Clear the checked rows after a bulk action and hide the bulk buttons.
        _clearSelection: function (bRefresh) {
            var oTable = this.byId("agTable");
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
                var v = oCtx.getProperty("active");
                var bActive = typeof v === "string"
                    ? ["active", "true", "yes", "1", "x"].indexOf(v.trim().toLowerCase()) > -1
                    : (v === true || v === 1);
                return !bActive;
            });
        },

        onSelectionChange: function () {
            var bHas = this.byId("agTable").getSelectedItems().length > 0;
            this.byId("bulkActivateBtn").setVisible(this._getInactive(this.byId("agTable").getSelectedItems()).length > 0);
            this.byId("bulkDeleteBtn").setVisible(bHas);
            this.byId("bulkSeparator").setVisible(bHas);
        },

        onBulkActivate: function () {
            var that = this;
            var aSelected = this.byId("agTable").getSelectedItems();
            if (!aSelected.length) { return; }
            // leave out rows that are already active
            aSelected = this._getInactive(aSelected);
            if (!aSelected.length) { MessageToast.show("The selected grouping(s) are already active."); return; }
            MessageBox.confirm("Activate " + aSelected.length + " grouping(s)?", {
                title  : "Confirm Activation",
                onClose: function (sAction) {
                    if (sAction === MessageBox.Action.OK) {
                        var aPromises = aSelected.map(function (oItem) {
                            return oItem.getBindingContext().setProperty("active", true);
                        });
                        Promise.all(aPromises)
                            .then(function () { return this.getOwnerComponent().getModel().submitBatch("$auto"); }.bind(this))
                            .then(function () { MessageToast.show("Activated successfully."); that._clearSelection(true); })
                            .catch(function (e) { MessageBox.error("Activation failed: " + e.message); });
                    }
                }.bind(this)
            });
        },

        onBulkDelete: function () {
            var that = this;
            var aSelected = this.byId("agTable").getSelectedItems();
            if (!aSelected.length) { return; }
            MessageBox.confirm("Delete " + aSelected.length + " grouping(s)? This cannot be undone.", {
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
            this._oMenuCtx = oButton.getBindingContext();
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
            this._oActionSheet.openBy(oButton);
        },

        _onMenuEdit: function () {
            var sId = this._oMenuCtx.getProperty("account_group_id");
            this.getOwnerComponent().getRouter().navTo("accountGroupDetail", { accountGroupId: encodeURIComponent(sId.toLowerCase()) });
        },

        _onMenuDeactivate: function () {
            this._oMenuCtx.setProperty("active", false);
            this.getOwnerComponent().getModel().submitBatch("$auto")
                .then(function () { MessageToast.show("Grouping deactivated."); })
                .catch(function (e) { MessageBox.error("Failed: " + e.message); });
        },

        // ── Navigation ───────────────────────────────────────────────
        onLinkPress: function (oEvent) {
            var sId = oEvent.getSource().getBindingContext().getProperty("account_group_id");
            this.getOwnerComponent().getRouter().navTo("accountGroupDetail", { accountGroupId: encodeURIComponent(sId.toLowerCase()) });
        },
        onRowPress: function (oEvent) {
            var sId = oEvent.getSource().getBindingContext().getProperty("account_group_id");
            this.getOwnerComponent().getRouter().navTo("accountGroupDetail", { accountGroupId: encodeURIComponent(sId.toLowerCase()) });
        },
        onAdd: function () {
            // a new grouping is of the type of the list (menu entry) it is created from
            this.getOwnerComponent()._sNewBpGroupingType = this.getView().getModel("ui").getProperty("/bpType") || "CUSTOMER";
            this.getOwnerComponent().getRouter().navTo("accountGroupDetail", { accountGroupId: "NEW" });
        },

        // ── Export ───────────────────────────────────────────────────
        onExport: function () {
            var oBinding = this.byId("agTable").getBinding("items");
            if (!oBinding) { return; }
            oBinding.requestContexts(0, oBinding.getLength()).then(function (aCtx) {
                var aData = aCtx.map(function (oCtx) {
                    return {
                        "Grouping ID": oCtx.getProperty("account_group_id"),
                        "Technical Name": oCtx.getProperty("technical_name"),
                        "Customer Account Group": oCtx.getProperty("customer_account_group") || "",
                        "Customer Account Group Description": oCtx.getProperty("customer_ag_description") || "",
                        "Vendor Account Group": oCtx.getProperty("vendor_account_group") || "",
                        "Vendor Account Group Description": oCtx.getProperty("vendor_ag_description") || "",
                        "Description"   : oCtx.getProperty("description"),
                        "BP Type"       : oCtx.getProperty("type"),
                        "Internal / External": this.formatNumbering(oCtx.getProperty("assignment_mode")),
                        "Active"        : oCtx.getProperty("active") ? "Yes" : "No"
                    };
                });
                this._downloadCSV(aData, TYPE_FILE[this.getView().getModel("ui").getProperty("/bpType")] || "grouping.csv");
            }.bind(this)).catch(function (e) { MessageBox.error("Export failed: " + e.message); });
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