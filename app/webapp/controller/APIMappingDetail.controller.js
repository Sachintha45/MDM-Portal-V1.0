sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/m/TableSelectDialog",
    "sap/m/Column",
    "sap/m/ColumnListItem",
    "sap/m/Text",
    "mdm/portal/util/ChangeHistory"
], function (Controller, JSONModel, Filter, FilterOperator, MessageToast, MessageBox, TableSelectDialog, Column,
             ColumnListItem, Text, ChangeHistory) {
    "use strict";

    // API Mapping detail (Screen Setup > API Mappings > AM0001): which screen field is sent to
    // which S/4HANA API property. Opens read-only; in edit mode the Technical Field Name is picked
    // from the screen fields of Maintain Fields (APIMappingFieldNames) and Active can be switched.
    // The API target (segment / property / value type) is maintained by upload only.
    return Controller.extend("mdm.portal.controller.APIMappingDetail", {

        onInit: function () {
            this._oMap = new JSONModel({});
            this._oView = new JSONModel({ busy: false, editMode: false, isDirty: false, title: "", selectedTab: "general" });
            this.getView().setModel(this._oMap, "map");
            this.getView().setModel(this._oView, "view");
            var oNames = new JSONModel({ items: [] }); oNames.setSizeLimit(20000);
            this.getView().setModel(oNames, "fieldNames");
            ChangeHistory.setupModel(this.getView());
            this.getOwnerComponent().getRouter().getRoute("apiMappingDetail")
                .attachPatternMatched(this._onRouteMatched, this);
        },

        _model: function () { return this.getOwnerComponent().getModel(); },

        // ── Route / load ─────────────────────────────────────────────
        _onRouteMatched: function (oEvent) {
            var sId = decodeURIComponent(oEvent.getParameter("arguments").mappingId).toUpperCase();
            this._oView.setProperty("/editMode", false);
            this._oView.setProperty("/isDirty", false);
            this._oView.setProperty("/selectedTab", "general");
            this.byId("detailTabs").setSelectedKey("general");
            this._pNames = this._loadFieldNames();
            this._load(sId);
        },

        // the field names a mapping may use (screen fields and grid columns of Maintain Fields)
        _loadFieldNames: function () {
            var oOp = this._model().bindContext("/APIMappingFieldNames(...)");
            return oOp.execute("$direct").then(function () {
                var o = oOp.getBoundContext().getObject();
                var a = Array.isArray(o) ? o : (o && o.value) || [];
                this.getView().getModel("fieldNames").setProperty("/items", a);
                this._oMap.refresh(true);   // the Screen Field(s) / Description formatters can now resolve
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load the screen fields: " + (e.message || "Unknown error"));
            });
        },

        _load: function (sId) {
            this._oView.setProperty("/busy", true);
            this._model().bindContext("/APIFieldMappings('" + encodeURIComponent(sId) + "')", null, { $$groupId: "$direct" })
                .requestObject().then(function (o) {
                    this._oView.setProperty("/busy", false);
                    if (!o) { MessageToast.show("API mapping not found"); this.onNavBack(); return; }
                    this._oMap.setData({
                        mapping_id: o.mapping_id, field_name: o.field_name || "", api_entity: o.api_entity || "",
                        segment: o.segment || "", api_property: o.api_property || "", value_type: o.value_type || "",
                        active: o.active !== false
                    });
                    // the mapping ID is only the internal key: the page is named after the field
                    this._oView.setProperty("/title", (o.field_name || "") + (o.api_property ? " → " + o.api_property : ""));
                    this.byId("pageBreadcrumb").setCurrentLocationText(o.field_name || "");
                    this._loadHistory();
                }.bind(this)).catch(function (e) {
                    this._oView.setProperty("/busy", false);
                    MessageBox.error("Could not load the API mapping: " + (e.message || "Unknown error"));
                }.bind(this));
        },

        // ── Change History ───────────────────────────────────────────
        onTabSelect: function (oEvent) {
            var sKey = oEvent.getParameter("key");
            this._oView.setProperty("/selectedTab", sKey);
            if (sKey === "history") { this._loadHistory(); }
        },

        _loadHistory: function () {
            var sId = this._oMap.getProperty("/mapping_id");
            ChangeHistory.loadLog(this.getView(), "APIFieldMapping", sId || "",
                sId ? "/APIFieldMappings('" + encodeURIComponent(sId) + "')" : "");
        },

        // ── Screen field info of the chosen name ─────────────────────
        _nameInfo: function (sName) {
            var s = String(sName || "").toUpperCase();
            return (this.getView().getModel("fieldNames").getProperty("/items") || [])
                .filter(function (o) { return o.field_name === s; })[0];
        },
        fieldIdsText: function (sName) {
            if (!sName) { return ""; }
            var o = this._nameInfo(sName);
            return o ? o.field_ids : "Not found in Maintain Fields";
        },
        fieldDescText: function (sName) {
            var o = sName && this._nameInfo(sName);
            return o ? (o.description || "") + (o.source_table ? "  (" + o.source_table + ")" : "") : "";
        },

        // ── Field name picker: Technical Field Name | Screen Field(s) | Description | Source Table | Kind
        onFieldNameValueHelp: function () {
            var sCur = this._oMap.getProperty("/field_name") || "";
            var aItems = (this.getView().getModel("fieldNames").getProperty("/items") || []).map(function (o) {
                return Object.assign({}, o, { selected: o.field_name === sCur });
            });
            if (!this._oNameDlg) {
                var fnSearch = function (e) {
                    var s = String(e.getParameter("value") || "").trim();
                    var oBinding = e.getParameter("itemsBinding") || e.getSource().getBinding("items");
                    if (!oBinding) { return; }
                    oBinding.filter(s ? [new Filter({
                        filters: ["field_name", "field_ids", "description", "source_table"].map(function (p) {
                            return new Filter({ path: p, operator: FilterOperator.Contains, value1: s, caseSensitive: false });
                        }),
                        and: false
                    })] : []);
                };
                this._oNameDlg = new TableSelectDialog({
                    title: "Select Screen Field",
                    contentWidth: "60rem",
                    growing: true,
                    growingThreshold: 200,
                    columns: [
                        new Column({ width: "14rem", header: new Text({ text: "Technical Field Name" }) }),
                        new Column({ width: "12rem", header: new Text({ text: "Screen Field(s)" }) }),
                        new Column({ header: new Text({ text: "Description" }) }),
                        new Column({ width: "7rem", header: new Text({ text: "Source Table" }) }),
                        new Column({ width: "7rem", header: new Text({ text: "Kind" }) })
                    ],
                    items: {
                        path: "nameDlg>/items",
                        template: new ColumnListItem({
                            selected: "{nameDlg>selected}",
                            cells: [
                                new Text({ text: "{nameDlg>field_name}", wrapping: false }).addStyleClass("mdmBoldText"),
                                new Text({ text: "{nameDlg>field_ids}", wrapping: false, tooltip: "{nameDlg>field_ids}" }),
                                new Text({ text: "{nameDlg>description}", wrapping: false, tooltip: "{nameDlg>description}" }),
                                new Text({ text: "{nameDlg>source_table}", wrapping: false }),
                                new Text({ text: "{nameDlg>kind}", wrapping: false })
                            ]
                        })
                    },
                    search: fnSearch,
                    liveChange: fnSearch,
                    confirm: function (e) {
                        var oItem = e.getParameter("selectedItem");
                        if (!oItem) { return; }
                        var sName = oItem.getBindingContext("nameDlg").getProperty("field_name");
                        if (sName !== this._oMap.getProperty("/field_name")) {
                            this._oMap.setProperty("/field_name", sName);
                            this._oView.setProperty("/isDirty", true);
                        }
                        this.byId("inFieldName").setValueState("None");
                    }.bind(this)
                });
                this._oNameDlg.addStyleClass("sapUiSizeCompact");
                (this._oNameDlg.findAggregatedObjects(true, function (o) { return o.isA("sap.m.Table"); })[0] || { addStyleClass: function () {} })
                    .addStyleClass("sapMDMFormalTable mdmCompactRows");
                var oDlgModel = new JSONModel(); oDlgModel.setSizeLimit(20000);
                this._oNameDlg.setModel(oDlgModel, "nameDlg");
                this.getView().addDependent(this._oNameDlg);
            }
            this._oNameDlg.getModel("nameDlg").setData({ items: aItems });
            this._oNameDlg.getBinding("items").filter([]);
            this._oNameDlg.open("");
        },

        // ── Edit / save / cancel ─────────────────────────────────────
        onChanged: function () { this._oView.setProperty("/isDirty", true); },

        onEdit: function () {
            this._oSaved = JSON.parse(JSON.stringify(this._oMap.getData()));
            this._oView.setProperty("/editMode", true);
        },

        onSave: function () {
            var o = this._oMap.getData();
            var oIn = this.byId("inFieldName");
            if (!String(o.field_name || "").trim()) {
                oIn.setValueState("Error");
                oIn.setValueStateText("Technical Field Name is required.");
                MessageBox.error("Technical Field Name is required.");
                return;
            }
            oIn.setValueState("None");
            if (!this._oView.getProperty("/isDirty")) {
                this._oView.setProperty("/editMode", false);
                return;
            }
            var oOp = this._model().bindContext("/SaveAPIMapping(...)");
            oOp.setParameter("mapping_id", o.mapping_id);
            oOp.setParameter("field_name", o.field_name);
            oOp.setParameter("active", !!o.active);
            this._oView.setProperty("/busy", true);
            oOp.execute("$direct").then(function () {
                this._oView.setProperty("/busy", false);
                this._oView.setProperty("/isDirty", false);
                this._oView.setProperty("/editMode", false);
                MessageToast.show("API mapping saved successfully.");
                this._load(o.mapping_id);
            }.bind(this)).catch(function (e) {
                this._oView.setProperty("/busy", false);
                MessageBox.error("Save failed: " + (e && e.message ? e.message : "Unknown error"));
            }.bind(this));
        },

        // back to the read-only view with the saved values
        onCancel: function () {
            var fnBack = function () {
                if (this._oSaved) { this._oMap.setData(this._oSaved); }
                this.byId("inFieldName").setValueState("None");
                this._oView.setProperty("/isDirty", false);
                this._oView.setProperty("/editMode", false);
            }.bind(this);
            if (this._oView.getProperty("/isDirty")) {
                MessageBox.confirm("Discard unsaved changes?", { onClose: function (s) { if (s === MessageBox.Action.OK) { fnBack(); } } });
            } else { fnBack(); }
        },

        onNavBack: function () { this.getOwnerComponent().getRouter().navTo("apiMappings"); }
    });
});
