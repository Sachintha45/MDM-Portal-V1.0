sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageBox",
    "mdm/portal/util/APIMappingIO"
], function (Controller, Filter, FilterOperator, JSONModel, MessageBox, APIMappingIO) {
    "use strict";

    // Screen Setup > API Mappings: the saved S/4HANA API field mappings, maintained by
    // downloading the API field list, editing it in Excel and uploading it again.

    return Controller.extend("mdm.portal.controller.APIMappings", {

        onInit: function () {
            this.getView().setModel(new JSONModel({
                segments: [{ key: "", text: "All" }],
                total: 0
            }), "ui");
            this.getOwnerComponent().getRouter().getRoute("apiMappings").attachPatternMatched(this._onRouteMatched, this);
        },

        _onRouteMatched: function () {
            var oBinding = this.byId("mapTable").getBinding("items");
            if (oBinding) { oBinding.refresh(); }
            this._updateCount();
            this._loadSegments();
        },

        // the segments of the saved mappings, for the filter
        _loadSegments: function () {
            var oUi = this.getView().getModel("ui");
            var sUrl = this.getOwnerComponent().getModel().getServiceUrl().replace(/\/$/, "") +
                "/APIFieldMappings?$apply=groupby((segment))&$orderby=segment&$top=500";
            fetch(sUrl, { headers: { Accept: "application/json" } })
                .then(function (r) { return r.ok ? r.json() : { value: [] }; })
                .then(function (d) {
                    oUi.setProperty("/segments", [{ key: "", text: "All" }].concat((d.value || []).map(function (o) {
                        return { key: o.segment, text: o.segment };
                    })));
                })
                .catch(function () { /* the list still works without the filter */ });
        },

        _binding: function () { return this.byId("mapTable").getBinding("items"); },

        _updateCount: function () {
            var oBinding = this._binding();
            if (!oBinding) { return; }
            oBinding.attachEventOnce("dataReceived", function () {
                var oHeader = oBinding.getHeaderContext();
                if (!oHeader) { return; }
                oHeader.requestProperty("$count").then(function (iTotal) {
                    this.byId("tableTitle").setText("API Mappings (" + (iTotal || 0) + ")");
                    this.getView().getModel("ui").setProperty("/total", iTotal || 0);
                }.bind(this));
            }, this);
        },

        onFilterChange: function () {
            var sSearch = (this.byId("filterSearch").getValue() || "").trim();
            var sSeg = this.byId("filterSegment").getSelectedKey();
            var aFilters = [];
            if (sSearch) {
                aFilters.push(new Filter({ and: false, filters: [
                    new Filter({ path: "field_name", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                    new Filter({ path: "api_property", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false }),
                    new Filter({ path: "api_entity", operator: FilterOperator.Contains, value1: sSearch, caseSensitive: false })
                ] }));
            }
            if (sSeg) { aFilters.push(new Filter("segment", FilterOperator.EQ, sSeg)); }
            var oBinding = this._binding();
            if (!oBinding) { return; }
            this._updateCount();
            oBinding.filter(aFilters.length ? [new Filter({ filters: aFilters, and: true })] : []);
        },

        onRowPress: function (oEvent) {
            var sId = oEvent.getSource().getBindingContext().getProperty("mapping_id");
            this.getOwnerComponent().getRouter().navTo("apiMappingDetail", { mappingId: encodeURIComponent(sId) });
        },

        onDownload: function () {
            this.getView().setBusy(true);
            APIMappingIO.download(this.getOwnerComponent().getModel())
                .catch(function (e) { MessageBox.error("Download failed: " + (e.message || "Unknown error")); })
                .then(function () { this.getView().setBusy(false); }.bind(this));
        },

        // Clear All: every saved API mapping is deleted after a warning
        onClearAll: function () {
            var oModel = this.getOwnerComponent().getModel();
            var fnClear = function () {
                this.getView().setBusy(true);
                var oOp = oModel.bindContext("/ClearAPIMappings(...)");
                oOp.execute("$direct")
                    .then(function () {
                        MessageBox.success(oOp.getBoundContext().getObject().message, { title: "API Mappings - Clear All" });
                        this._onRouteMatched();
                    }.bind(this))
                    .catch(function (e) { MessageBox.error("Clear All failed: " + (e.message || "Unknown error")); })
                    .then(function () { this.getView().setBusy(false); }.bind(this));
            }.bind(this);
            MessageBox.warning(
                "All saved API mappings are deleted, not only the ones shown with the current filters.\n\n" +
                "Until the API mappings are uploaded again, requests cannot be sent to S/4HANA. " +
                "Each deleted mapping is recorded in the change history.\n\nDelete all API mappings?", {
                    title: "API Mappings - Clear All",
                    actions: ["Clear All", MessageBox.Action.CANCEL],
                    emphasizedAction: MessageBox.Action.CANCEL,
                    onClose: function (sAction) { if (sAction === "Clear All") { fnClear(); } }
                });
        },

        // Upload menu: Delta Upload or Full Upload, then the file dialog opens
        onUploadDelta: function (oEvent) { this.onUploadPress(oEvent, false); },
        onUploadFull: function (oEvent) { this.onUploadPress(oEvent, true); },
        onUploadPress: function (oEvent, bFull) {
            APIMappingIO.pickFile(function (oFile) {
                APIMappingIO.parseFile(oFile).then(function (aRows) {
                    APIMappingIO.confirmUpload(aRows, function (bFull) {
                        this.getView().setBusy(true);
                        APIMappingIO.upload(this.getOwnerComponent().getModel(), aRows, bFull)
                            .then(function (oRes) {
                                APIMappingIO.showResult(oRes);
                                if (oRes.success || oRes.created || oRes.updated || oRes.deleted) { this._onRouteMatched(); }
                            }.bind(this))
                            .catch(function (e) { MessageBox.error("Upload failed: " + (e.message || "Unknown error")); })
                            .then(function () { this.getView().setBusy(false); }.bind(this));
                    }.bind(this));
                }.bind(this)).catch(function (e) { MessageBox.error(e.message || "The file could not be read."); });
            }.bind(this), bFull);
        }
    });
});
