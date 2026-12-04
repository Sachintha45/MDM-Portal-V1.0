sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/ActionSheet",
    "sap/m/Button",
    "sap/m/MessageBox",
    "mdm/portal/util/ColumnSettings"
], function (
    Controller, Filter, FilterOperator, Sorter,
    JSONModel, MessageToast, ActionSheet, Button, MessageBox,
    ColumnSettings
) {
    "use strict";

    return Controller.extend("mdm.portal.controller.FieldMaster", {

        onInit: function () {
            var oFiltersModel = new JSONModel({
                masterDataTypes : [],
                mainGroups      : [],
                displayTypes    : [],
                displayTypeMap  : {}
            });
            this.getView().setModel(oFiltersModel, "filters");

            var oUiModel = new JSONModel({
                totalFields    : 0,
                page           : 1,
                pages          : 1,
                pageSize       : "10",
                pageRange      : "",
                activeFields   : 0,
                inactiveFields : 0
            });
            this.getView().setModel(oUiModel, "ui");

            this._loadMasterDataTypes(oFiltersModel);
            this._loadMainGroups(oFiltersModel);
            this._loadDisplayTypes(oFiltersModel);

            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("fieldMaster").attachPatternMatched(this._onRouteMatched, this);

            this._oColumnSettings = ColumnSettings(this, {
                storageKey: "mdmportal.fieldMaster.columnVisibility.v5",
                columns: [
                    { id: "colFieldCode",   label: "Field ID" },
                    { id: "colDescription", label: "Description" },
                    { id: "colFieldName",   label: "Technical Name" },
                    { id: "colDataType",    label: "Data Type" },
                    { id: "colLength",      label: "Length", defaultHidden: true },
                    { id: "colMasterDataType", label: "Master Data Type" },
                    { id: "colDisplayType", label: "Display Type" },
                    { id: "colValueTable",  label: "Search Help" },
                    { id: "colValidation",  label: "Validation", defaultHidden: true },
                    { id: "colGrid",        label: "Grid", defaultHidden: true },
                    { id: "colStatus",      label: "Status" }
                ]
            });
            this._oColumnSettings.init();
        },

        // ── Route matched ────────────────────────────────────────────────
        _onRouteMatched: function () {
            // FIX: In OData v4, the table's list binding is created lazily
            // during the view's rendering phase — NOT during onInit or even
            // immediately when the route fires. Calling getBinding("items")
            // here may still return undefined on the first match if the view
            // hasn't rendered yet.
            //
            // Safe pattern: use afterRendering (fires once, after DOM + bindings
            // are ready) for the first attachment, then re-attach on subsequent
            // route matches when the binding is guaranteed to exist.
            var oTable = this.byId("fieldTable");
            if (!oTable) { return; }

            var oBinding = oTable.getBinding("items");
            if (oBinding) {
                // Subsequent route matches — binding already exists
                oBinding.attachEventOnce("dataReceived", this._updateCount, this);
                // Re-read from the server so edits saved on the detail page
                // (status changes, new fields) appear when returning to the list.
                oBinding.refresh();
            } else {
                // First route match — wait for view to finish rendering
                this.getView().attachEventOnce("afterRendering", function () {
                    var oB = this.byId("fieldTable").getBinding("items");
                    if (oB) {
                        oB.attachEventOnce("dataReceived", this._updateCount, this);
                    }
                }, this);
            }
        },

        // ── Count update ─────────────────────────────────────────────────
        _updateCount: function (oEvent) {
            var iCount = 0;
            // OData v4 $count is in the binding, not in the event data payload.
            // getLength() returns the binding's currently loaded row count.
            // For an exact server count, use the header context.
            var oBinding = this.byId("fieldTable").getBinding("items");
            if (oBinding) {
                // Try header context $count first (requires $count:true in binding params)
                var oHeaderCtx = oBinding.getHeaderContext && oBinding.getHeaderContext();
                if (oHeaderCtx) {
                    oHeaderCtx.requestProperty("$count").then(function (iServerCount) {
                        this.getView().getModel("ui")
                            .setProperty("/totalFields", iServerCount || 0);
                        var oTitle = this.byId("tableTitle");
                        if (oTitle) {
                            oTitle.setText("Fields (" + (iServerCount || 0) + ")");
                        }
                        this._updatePager(iServerCount || 0);
                    }.bind(this));
                    return; // async path handles the update
                }
                // Fallback: use loaded row count
                iCount = oBinding.getLength();
            }
            this.getView().getModel("ui").setProperty("/totalFields", iCount);
            var oTitle = this.byId("tableTitle");
            if (oTitle) { oTitle.setText("Fields (" + iCount + ")"); }
        },

        // ── Pagination ───────────────────────────────────────────────────
        _updatePager: function (iTotal) {
            var oUi = this.getView().getModel("ui");
            var iSize = parseInt(oUi.getProperty("/pageSize"), 10) || 10;
            var iPages = Math.max(1, Math.ceil(iTotal / iSize));
            var iPage = Math.min(Math.max(1, oUi.getProperty("/page")), iPages);
            oUi.setProperty("/pages", iPages);
            if (iPage !== oUi.getProperty("/page")) {
                oUi.setProperty("/page", iPage);
                this._loadPage();
                return;
            }
            var iFrom = iTotal ? (iPage - 1) * iSize + 1 : 0;
            var iTo = Math.min(iPage * iSize, iTotal);
            oUi.setProperty("/pageRange", iFrom + "\u2013" + iTo + " of " + iTotal);
        },

        // Re-read the table for the current page / page size.
        _loadPage: function () {
            var oTable = this.byId("fieldTable");
            var oBinding = oTable.getBinding("items");
            if (!oBinding) { return; }
            var oUi = this.getView().getModel("ui");
            var iSize = parseInt(oUi.getProperty("/pageSize"), 10) || 10;
            var oInfo = oTable.getBindingInfo("items");
            oInfo.startIndex = (oUi.getProperty("/page") - 1) * iSize;
            oInfo.length = iSize;
            oTable.removeSelections(true);
            this.onSelectionChange();
            oBinding.attachEventOnce("dataReceived", this._updateCount, this);
            oBinding.refresh();
        },
        _goPage: function (iPage) {
            var oUi = this.getView().getModel("ui");
            iPage = Math.min(Math.max(1, iPage), oUi.getProperty("/pages"));
            if (iPage === oUi.getProperty("/page")) { return; }
            oUi.setProperty("/page", iPage);
            this._loadPage();
        },
        _resetToFirstPage: function () {
            var oUi = this.getView().getModel("ui");
            var oInfo = this.byId("fieldTable").getBindingInfo("items");
            var iSize = parseInt(oUi.getProperty("/pageSize"), 10) || 10;
            oUi.setProperty("/page", 1);
            if (oInfo) { oInfo.startIndex = 0; oInfo.length = iSize; }
        },
        onPageFirst: function () { this._goPage(1); },
        onPagePrev : function () { this._goPage(this.getView().getModel("ui").getProperty("/page") - 1); },
        onPageNext : function () { this._goPage(this.getView().getModel("ui").getProperty("/page") + 1); },
        onPageLast : function () { this._goPage(this.getView().getModel("ui").getProperty("/pages")); },
        onPageInput: function (oEvent) { this._goPage(parseInt(oEvent.getParameter("value"), 10) || 1); },
        onPageSizeChange: function () {
            this._resetToFirstPage();
            this._loadPage();
        },

        // ── Named formatter for Display Type ─────────────────────────────
        // Referenced in view as: formatter: '.formatDisplayType'
        // Replaces the inline function() that the XML parser rejects.
        formatDisplayType: function (sCode, oMap, bGrid) {
            if (this._isActive(bGrid)) { return "Grid"; }   // a grid field is stored as the grid flag
            if (!sCode) { return "—"; }
            if (!oMap || typeof oMap !== "object") { return sCode; }
            return oMap[sCode] || sCode;
        },

        // ── Load filter dropdowns ────────────────────────────────────────
        _loadMasterDataTypes: function (oFiltersModel) {
            var oODataModel = this.getOwnerComponent().getModel();
            oODataModel
                .bindList("/MasterDataTypes", null, [new Sorter("sequence")])
                .requestContexts(0, Infinity)
                .then(function (aContexts) {
                    var aItems = [{ key: "", text: "All types" }];
                    aContexts.forEach(function (oCtx) {
                        aItems.push({
                            key : oCtx.getProperty("master_data_type_id"),
                            text: oCtx.getProperty("description")
                        });
                    });
                    oFiltersModel.setProperty("/masterDataTypes", aItems);
                })
                .catch(function (oErr) {
                    MessageToast.show("Could not load Master Data Types: " + oErr.message);
                });
        },

        _loadMainGroups: function (oFiltersModel) {
            var oODataModel = this.getOwnerComponent().getModel();
            oODataModel
                .bindList("/FieldGroups", null, [new Sorter("sequence")])
                .requestContexts(0, Infinity)
                .then(function (aContexts) {
                    var aItems = [{ key: "", text: "All groups" }];
                    aContexts.forEach(function (oCtx) {
                        var sParent = oCtx.getProperty("parent_group_id_group_id");
                        if (!sParent) {
                            aItems.push({
                                key : oCtx.getProperty("group_id"),
                                text: oCtx.getProperty("description")
                            });
                        }
                    });
                    oFiltersModel.setProperty("/mainGroups", aItems);
                })
                .catch(function (oErr) {
                    MessageToast.show("Could not load Field Groups: " + oErr.message);
                });
        },

        _loadDisplayTypes: function (oFiltersModel) {
            var oODataModel = this.getOwnerComponent().getModel();
            oODataModel
                .bindList("/MetaDisplayTypes", null, [new Sorter("sequence")])
                .requestContexts(0, Infinity)
                .then(function (aContexts) {
                    var aItems = [{ key: "", text: "All displays" }];
                    var oMap   = {};
                    aContexts.forEach(function (oCtx) {
                        var sKey  = oCtx.getProperty("display_type_id");
                        var sText = oCtx.getProperty("display_type_name");
                        aItems.push({ key: sKey, text: sText });
                        oMap[sKey] = sText;
                    });
                    oFiltersModel.setProperty("/displayTypes", aItems);
                    oFiltersModel.setProperty("/displayTypeMap", oMap);
                })
                .catch(function () {
                    var aFallback = [
                        { key: "",            text: "All displays" },
                        { key: "INPUT",        text: "Input"        },
                        { key: "DROPDOWN",    text: "Dropdown"     },
                        { key: "SEARCH_HELP", text: "Search Help"  },
                        { key: "CHECKBOX",    text: "Checkbox"     },
                        { key: "DATEPICKER",  text: "Date Picker"  }
                    ];
                    var oFallbackMap = {
                        INPUT       : "Input",
                        DROPDOWN    : "Dropdown",
                        SEARCH_HELP : "Search Help",
                        CHECKBOX    : "Checkbox",
                        DATEPICKER  : "Date Picker"
                    };
                    oFiltersModel.setProperty("/displayTypes", aFallback);
                    oFiltersModel.setProperty("/displayTypeMap", oFallbackMap);
                });
        },

        // ── Filters ──────────────────────────────────────────────────────
        onFilterLiveChange: function () { this._applyFilters(); },
        // ── Formatters: active status ────────────────────────────────
        // Data may deliver 'active' as: "Yes"/"No", true/false, 1/0,
        // or "true"/"false". Normalise all of them.
        formatActiveText: function (vActive) {
            return this._isActive(vActive) ? "Active" : "Inactive";
        },
        formatActiveState: function (vActive) {
            return this._isActive(vActive) ? "Success" : "Error";
        },
        // Grid column reuses the same normalisation — 'grid' can arrive in
        // any of the same shapes ('active' above already had to handle
        // this: "Yes"/"No", true/false, 1/0, "true"/"false"), so a raw
        // `${grid} ? 'Yes' : 'No'` expression binding is unsafe: the
        // non-empty string "false" is truthy in JS and would show "Yes"
        // for every row regardless of the real value.
        formatGridText: function (vGrid) {
            return this._isActive(vGrid) ? "Yes" : "No";
        },
        _isActive: function (vActive) {
            if (typeof vActive === "string") {
                var s = vActive.trim().toLowerCase();
                return (s === "yes" || s === "true" || s === "1" || s === "active" || s === "x");
            }
            return vActive === true || vActive === 1;
        },

        onFilterChange    : function () { this._applyFilters();},
        onGo              : function () { this._applyFilters(); },

_applyFilters: function () {
    var sSearch    = this.byId("filterSearch").getValue();
    var sMDT       = this.byId("filterMasterDataType").getSelectedKey();
    var oAct       = this.byId("filterActive");
    var sActive    = oAct ? oAct.getSelectedKey() : "";

    var aFilters = [];

    if (sSearch) {
        aFilters.push(new Filter({
            filters: [
                new Filter({ path: "field_id", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                new Filter({ path: "technical_name", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                new Filter({ path: "description", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false })
            ],
            and: false
        }));
    }

    // the field's own Master Data Type
    if (sMDT) {
        aFilters.push(new Filter("master_data_type_master_data_type_id", FilterOperator.EQ, sMDT));
    }

    // ✅ direct property on FieldMasters
    if (sActive !== "") {
        aFilters.push(new Filter("active", FilterOperator.EQ, sActive === "true"));
    }

    var oBinding = this.byId("fieldTable").getBinding("items");
    if (!oBinding) { return; }

    this._resetToFirstPage();
    oBinding.filter(
        aFilters.length ? [new Filter({ filters: aFilters, and: true })] : []
    );
    oBinding.attachEventOnce("dataReceived", this._updateCount, this);
},
        onClearFilters: function () {
            this.byId("filterSearch").setValue("");
            this.byId("filterMasterDataType").setSelectedKey("");
            var oA = this.byId("filterActive");
            if (oA) { oA.setSelectedKey(""); }
            var oBinding = this.byId("fieldTable").getBinding("items");
            if (oBinding) {
                this._resetToFirstPage();
                oBinding.filter([]);
                oBinding.attachEventOnce("dataReceived", this._updateCount, this);
            }
        },

        // ── Selection ────────────────────────────────────────────────────
        // Clear the checked rows after a bulk action and hide the bulk buttons.
        _clearSelection: function (bRefresh) {
            var oTable = this.byId("fieldTable");
            oTable.removeSelections(true);
            this.onSelectionChange();
            if (bRefresh) {
                var oBinding = oTable.getBinding("items");
                if (oBinding) { oBinding.attachEventOnce("dataReceived", this._updateCount, this); oBinding.refresh(); }
            }
        },

        onSelectionChange: function () {
            var bHasSelect = this.byId("fieldTable").getSelectedItems().length > 0;
            this.byId("bulkDeleteBtn").setVisible(bHasSelect);
            // Activate only makes sense when at least one selected field is
            // still inactive.
            this.byId("bulkActivateBtn").setVisible(this._getInactive(this.byId("fieldTable").getSelectedItems()).length > 0);
            this.byId("bulkSeparator").setVisible(bHasSelect);
        },

        _getInactive: function (aItems) {
            return aItems.filter(function (oItem) {
                var oCtx = oItem.getBindingContext();
                return oCtx && !this._isActive(oCtx.getProperty("active"));
            }.bind(this));
        },

        // ── Bulk operations ──────────────────────────────────────────────
        onBulkDelete: function () {
            var aSelected = this.byId("fieldTable").getSelectedItems();
            if (!aSelected.length) { MessageBox.warning("Please select at least one field."); return; }
            MessageBox.confirm("Delete " + aSelected.length + " field(s)? This cannot be undone.", {
                title   : "Confirm Deletion",
                onClose : function (sAction) {
                    if (sAction === MessageBox.Action.OK) {
                        this._deleteFields(aSelected);
                    }
                }.bind(this)
            });
        },

        _deleteFields: function (aItems) {
            var that = this;
            var oModel = this.getOwnerComponent().getModel();
            var aPromises = aItems.map(function (oItem) {
                return oItem.getBindingContext().delete("$auto");
            });
            Promise.all(aPromises)
                .then(function () { MessageToast.show("Deleted successfully."); that._clearSelection(true); })
                .catch(function (oErr) { MessageBox.error("Delete failed: " + oErr.message); });
        },

        onBulkActivate: function () {
            var aSelected = this.byId("fieldTable").getSelectedItems();
            if (!aSelected.length) { MessageBox.warning("Please select at least one field."); return; }
            // leave out fields that are already active
            aSelected = this._getInactive(aSelected);
            if (!aSelected.length) { MessageToast.show("The selected field(s) are already active."); return; }
            MessageBox.confirm("Activate " + aSelected.length + " field(s)?", {
                title   : "Confirm Activation",
                onClose : function (sAction) {
                    if (sAction === MessageBox.Action.OK) {
                        this._activateFields(aSelected);
                    }
                }.bind(this)
            });
        },

        _activateFields: function (aItems) {
            var that = this;
            // OData v4: patch each context individually — no callFunction
            var oModel = this.getOwnerComponent().getModel();
            var aPromises = aItems.map(function (oItem) {
                var oCtx = oItem.getBindingContext();
                return oCtx.setProperty("active", true);
            });
            Promise.all(aPromises)
                .then(function () {
                    return oModel.submitBatch("$auto");
                })
                .then(function () { MessageToast.show("Activated successfully."); that._clearSelection(true); })
                .catch(function (oErr) { MessageBox.error("Activation failed: " + oErr.message); });
        },

        // ── Column settings ──────────────────────────────────────────────
        // Field ID and the trailing Actions column are structural (always
        // shown) — everything else can be toggled on/off. Behaviour lives in
        // the shared ColumnSettings util (see app/webapp/util/ColumnSettings.js),
        // reused across Field Master, Validation Rules and Field Groups.
        onColumnSettings: function () {
            this._oColumnSettings.open();
        },

        // ── Navigation ───────────────────────────────────────────────────
        onNavHome: function () {
            this.getOwnerComponent().getRouter().navTo("fieldMaster");
        },

        onFieldLinkPress: function (oEvent) {
            // NOTE: sap.ui.base.Event has no stopPropagation(); that is a DOM
            // method. The row's own press fires separately and navigates to the
            // same place, so no propagation control is needed here.
            var oSrc = oEvent.getSource();
            var oCtx = oSrc.getBindingContext();
            if (!oCtx) {
                var oParent = oSrc.getParent();
                while (oParent && !oCtx) {
                    oCtx = oParent.getBindingContext && oParent.getBindingContext();
                    oParent = oParent.getParent && oParent.getParent();
                }
            }
            if (!oCtx) { return; }
            this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", {
                fieldId: encodeURIComponent(oCtx.getProperty("field_id").toLowerCase())
            });
        },

        onRowPress: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext();
            if (!oCtx) { return; }
            this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", {
                fieldId: encodeURIComponent(oCtx.getProperty("field_id").toLowerCase())
            });
        },

        onRowMenuPress: function (oEvent) {
            var oButton = oEvent.getSource();
            if (!this._oActionSheet) {
                this._oActionSheet = new ActionSheet({
                    buttons: [
                        new Button({ text: "Edit",       icon: "sap-icon://edit",    press: function () { MessageToast.show("Edit"); } }),
                        new Button({ text: "Duplicate",  icon: "sap-icon://copy",    press: function () { MessageToast.show("Duplicate"); } }),
                        new Button({ text: "Deactivate", icon: "sap-icon://decline", press: function () { MessageToast.show("Deactivate"); } })
                    ]
                });
                this.getView().addDependent(this._oActionSheet);
            }
            this._oActionSheet.openBy(oButton);
        },

        onAdd: function () {
            this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", { fieldId: "NEW" });
        },

        // FIX: validateField used oModel.callFunction() which is OData v2 only.
        // In OData v4, bound/unbound actions are called via bindContext.
        // Adjust the action path to match your CAP service definition.
        validateField: function (sFieldId, sValue) {
            var oModel  = this.getOwnerComponent().getModel();
            // Unbound action: POST /ValidateField
            var oCtx = oModel.bindContext("/ValidateField(...)");
            oCtx.setParameter("field_id", sFieldId);
            oCtx.setParameter("value",    sValue);
            oCtx.execute()
                .then(function () {
                    var oResult = oCtx.getBoundContext().getObject();
                    if (oResult.isValid) {
                        MessageToast.show("✓ Validation passed");
                    } else {
                        MessageBox.warning(oResult.errorMessage || "Validation failed");
                    }
                })
                .catch(function (oErr) {
                    MessageBox.error("Validation error: " + oErr.message);
                });
        }
    });
});