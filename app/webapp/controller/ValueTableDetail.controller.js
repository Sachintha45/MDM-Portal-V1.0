sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/core/Fragment",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/ui/core/format/DateFormat",
    "mdm/portal/util/ValueTableIO",
    "mdm/portal/util/ChangeHistory"
], function (
    Controller, Fragment, JSONModel, Filter, FilterOperator, Sorter,
    MessageToast, MessageBox, DateFormat, ValueTableIO, ChangeHistory
) {
    "use strict";

    var oDateFmt = DateFormat.getDateTimeInstance({ style: "medium" });
    var GROUP = "valueTableUpdate";

    // Value Table detail: General data, technical names of Field1-4, key field count,
    // the Values (entries), where the table is used and its change history.
    return Controller.extend("mdm.portal.controller.ValueTableDetail", {

        onInit: function () {
            this._oViewModel = new JSONModel({
                busy: false, editMode: false, canAddField: true, selectedTab: "general", pageSize: "10", pageRange: "0–0 of 0", pageText: "Page 1 of 1", canPrev: false, canNext: false, isNew: false, isDirty: false, isSap: false, hasNames: false,
                usageCount: "0", entryCount: "0", fieldsTitle: "Field Mapping", valuesTitle: "Data Sets",
                h1: "Field 1", h2: "Field 2", h3: "Field 3", h4: "Field 4", h5: "Field 5",
                v1: true, v2: false, v3: false, v4: false, v5: false
            });
            this.getView().setModel(this._oViewModel, "view");
            this.getView().setModel(new JSONModel({ items: [] }), "usage");
            this.getView().setModel(new JSONModel({ items: [] }), "fields");
            this.getView().setModel(new JSONModel({ items: [] }), "staged");   // values of a value table that is not saved yet
            this.getView().setModel(new JSONModel({ items: [] }), "history");
            this.getOwnerComponent().getRouter().getRoute("valueTableDetail")
                .attachPatternMatched(this._onRouteMatched, this);
        },

        // ── Route ────────────────────────────────────────────────────
        _onRouteMatched: function (oEvent) {
            var oArgs = oEvent.getParameter("arguments");
            var sRaw = decodeURIComponent(oArgs.valueTableId);
            var sId = sRaw === "NEW" ? sRaw : sRaw.toUpperCase();
            this._sSearch = "";
            this._iPage = 1; this._iPages = 1; this._iTotal = 0;
            this._oViewModel.setProperty("/isDirty", false);
            this._oViewModel.setProperty("/editMode", false);
            this.byId("detailTabs").setSelectedKey("general");
            this.getView().getModel("usage").setProperty("/items", []);
            this._oViewModel.setProperty("/usageCount", "0");
            this._oViewModel.setProperty("/entryCount", "0");
            this._oViewModel.setProperty("/valuesTitle", "Data Sets");

            if (sId === "NEW") {
                this._createNew(oArgs["?query"] && oArgs["?query"].copyFrom);
            } else {
                this._bindValueTable(sId);
            }
        },

        // Tab counts are shown before the tabs are opened
        _loadEntryCount: function (sId) {
            var oList = this.getOwnerComponent().getModel().bindList("/ValueTableEntries", null, null,
                [new Filter("value_table_value_table_id", FilterOperator.EQ, sId)], { $count: true, $$groupId: "$direct" });
            oList.requestContexts(0, 1).then(function () {
                return oList.getHeaderContext().requestProperty("$count");
            }).then(function (n) {
                if (this._sId === sId) { this._oViewModel.setProperty("/entryCount", String(n || 0)); }
            }.bind(this)).catch(function () { /* decorative */ });
        },

        _bindValueTable: function (sId) {
            this._sId = sId;
            this._loadEntryCount(sId);
            this._loadUsage();
            this._oViewModel.setProperty("/isNew", false);
            this._oViewModel.setProperty("/busy", true);
            this.getView().bindObject({
                path: "/ValueTables('" + sId + "')",
                parameters: {
                    $$updateGroupId: GROUP,
                    $select: "value_table_id,description,backend_table,source,is_active,last_loaded_at,field1_tech_name,field2_tech_name,field3_tech_name,field4_tech_name,field5_tech_name,field1_desc,field2_desc,field3_desc,field4_desc,field5_desc,createdAt,createdBy,modifiedAt,modifiedBy"
                },
                events: {
                    dataReceived: function (oEvt) {
                        this._oViewModel.setProperty("/busy", false);
                        if (oEvt.getParameter("error")) {
                            MessageBox.error("Could not load value table: " + (oEvt.getParameter("error").message || "Unknown error"));
                            return;
                        }
                        var oCtx = this.getView().getBindingContext();
                        if (!oCtx) { MessageToast.show("Value table not found"); this.onNavBack(); return; }
                        oCtx.requestObject().then(function (oData) {
                            if (!oData) { return; }
                            this._refreshHeader(oData);
                            this._loadUsage();
                            this._loadEntries();
                        }.bind(this));
                    }.bind(this)
                }
            });
        },

        _createNew: function (sCopyFrom) {
            this._sId = null;
            this._oViewModel.setProperty("/isNew", true);
            this._oViewModel.setProperty("/editMode", true);
            this._clearEntries();
            this._oViewModel.setProperty("/busy", false);
            this.getView().unbindObject();
            if (this._oCreateContext && this._oCreateContext.isTransient && this._oCreateContext.isTransient()) {
                try { this._oCreateContext.delete("$direct"); } catch (e) { /* ignore */ }
            }
            this._oCreateContext = null;

            var oModel = this.getOwnerComponent().getModel();
            var fnCreate = function (oSrc) {
                var oList = oModel.bindList("/ValueTables", null, [], [], { $$updateGroupId: GROUP });
                var oCtx = oList.create({
                    description: oSrc ? "Copy of " + oSrc.description : "",
                    backend_table: oSrc ? oSrc.backend_table : null,
                    source: "Manual",
                    field1_tech_name: oSrc ? oSrc.field1_tech_name : null,
                    field2_tech_name: oSrc ? oSrc.field2_tech_name : null,
                    field3_tech_name: oSrc ? oSrc.field3_tech_name : null,
                    field4_tech_name: oSrc ? oSrc.field4_tech_name : null,
                    field5_tech_name: oSrc ? oSrc.field5_tech_name : null,
                    field1_desc: oSrc ? oSrc.field1_desc : null, field2_desc: oSrc ? oSrc.field2_desc : null,
                    field3_desc: oSrc ? oSrc.field3_desc : null, field4_desc: oSrc ? oSrc.field4_desc : null,
                    field5_desc: oSrc ? oSrc.field5_desc : null,
                    is_active: true
                });
                this._oCreateList = oList;
                this._oCreateContext = oCtx;
                this.getView().setBindingContext(oCtx);
                this._oViewModel.setProperty("/isSap", false);
                this._refreshHeader({ value_table_id: "", description: "", source: "Manual",
                    field1_tech_name: oSrc ? oSrc.field1_tech_name : "", field2_tech_name: oSrc ? oSrc.field2_tech_name : "",
                    field3_tech_name: oSrc ? oSrc.field3_tech_name : "", field4_tech_name: oSrc ? oSrc.field4_tech_name : "", field5_tech_name: oSrc ? oSrc.field5_tech_name : "",
                    field1_desc: oSrc ? oSrc.field1_desc : "", field2_desc: oSrc ? oSrc.field2_desc : "", field3_desc: oSrc ? oSrc.field3_desc : "",
                    field4_desc: oSrc ? oSrc.field4_desc : "", field5_desc: oSrc ? oSrc.field5_desc : "" });
                if (oSrc) { this._oViewModel.setProperty("/isDirty", true); }
            }.bind(this);

            if (sCopyFrom) {
                var oB = oModel.bindContext("/ValueTables('" + sCopyFrom + "')", null, { $$groupId: "$direct" });
                oB.requestObject().then(fnCreate).catch(function () { fnCreate(null); });
            } else {
                fnCreate(null);
            }
        },

        // Title, breadcrumb, column headers, read-only state, history
        _refreshHeader: function (oData) {
            var sId = oData.value_table_id || "";
            var sDesc = oData.description || "";
            this.byId("pageTitle").setText(sId ? sId + (sDesc ? " — " + sDesc : "") : "New Reference Data");
            this.byId("pageBreadcrumb").setCurrentLocationText(sId || "New Reference Data");
            this._oViewModel.setProperty("/isSap", oData.source === "SAP" && !this._oViewModel.getProperty("/isNew"));
            this._applyNames([oData.field1_tech_name, oData.field2_tech_name, oData.field3_tech_name, oData.field4_tech_name, oData.field5_tech_name], [oData.field1_desc, oData.field2_desc, oData.field3_desc, oData.field4_desc, oData.field5_desc]);

            // Change History tab: every change with the parameter, old and new value (server AuditLog)
            ChangeHistory.loadLog(this.getView(), "ValueTable", this._oViewModel.getProperty("/isNew") ? "" : sId);
        },

        // Column heading: the description only ("Company Code"); the technical name when there is
        // no description; "Field 1" while the field has no name yet
        _hdr: function (i, sName, sDesc) {
            sDesc = (sDesc || "").trim();
            return sName ? (sDesc || sName) : "Field " + i;
        },

        // Column headers of the values table follow the technical names; the field table lists name + description
        _applyNames: function (aNames, aDescs) {
            var m = this._oViewModel;
            this._aDescs = (aDescs || []).slice();
            for (var i = 0; i < 5; i++) {
                var n = aNames[i];
                m.setProperty("/h" + (i + 1), this._hdr(i + 1, n, aDescs && aDescs[i]));
                m.setProperty("/v" + (i + 1), i === 0 || !!n);
            }
            m.setProperty("/hasNames", !!aNames[0]);
            var aF = [];
            for (var j = 0; j < 5; j++) {
                if (aNames[j]) { aF.push({ pos: j + 1, label: "Field " + (j + 1), tech: aNames[j], desc: (aDescs && aDescs[j]) || "", fresh: !!m.getProperty("/isNew") }); }
            }
            this._setFieldItems(aF);
            this._aNames = aNames;
        },

        _setFieldItems: function (aF) {
            aF.forEach(function (f, i) { f.pos = i + 1; f.label = "Field " + (i + 1); f.last = i === aF.length - 1; });
            this.getView().getModel("fields").setProperty("/items", aF);
            this._syncHeaders(aF);
            this._oViewModel.setProperty("/fieldsTitle", "Field Mapping (" + aF.length + ")");
            this._oViewModel.setProperty("/canAddField", aF.length < 5);
        },

        // The columns of the entries table follow the fields as they are defined (also before saving)
        _syncHeaders: function (aF) {
            var m = this._oViewModel;
            if (m.getProperty("/isNew")) {
                this._aNames = aF.map(function (f) { return (f.tech || "").trim().toUpperCase(); });
                m.setProperty("/hasNames", !!this._aNames[0]);
            }
            for (var i = 0; i < 5; i++) {
                var n = aF[i] && (aF[i].tech || "").trim().toUpperCase();
                m.setProperty("/h" + (i + 1), this._hdr(i + 1, n, aF[i] && aF[i].desc));
                m.setProperty("/v" + (i + 1), i === 0 || !!aF[i]);
            }
        },

        onAddField: function () {
            var aF = this.getView().getModel("fields").getProperty("/items").slice();
            if (aF.length >= 5) { return; }
            aF.push({ tech: "", desc: "", fresh: true });
            this._setFieldItems(aF);
            this._oViewModel.setProperty("/isDirty", true);
        },

        // Any field can be removed; the fields below move up so they stay in one block from Field 1.
        // A saved field that holds values cannot be removed or moved: the server refuses it when saving.
        onRemoveField: function (oEvent) {
            var aF = this.getView().getModel("fields").getProperty("/items").slice();
            var oCtx = oEvent && oEvent.getSource().getBindingContext("fields");
            var iAt = oCtx ? parseInt(oCtx.getPath().split("/").pop(), 10) : aF.length - 1;
            aF.splice(iAt, 1);
            this._setFieldItems(aF);
            this._oViewModel.setProperty("/isDirty", true);
        },

        onFieldTechChange: function (oEvent) {
            var oIn = oEvent.getSource();
            var s = (oIn.getValue() || "").toUpperCase().replace(/\s+/g, "");
            if (s !== oIn.getValue()) { oIn.setValue(s); }
            var oCtx = oIn.getBindingContext("fields");
            if (oCtx) { oCtx.getModel().setProperty(oCtx.getPath() + "/tech", s); }
            this._syncHeaders(this.getView().getModel("fields").getProperty("/items"));
            this._oViewModel.setProperty("/isDirty", true);
        },

        onFieldDescChange: function () { this._oViewModel.setProperty("/isDirty", true); },

        // Checks the field table; returns the rows as {names, descs} or null after showing the message
        _collectFields: function () {
            var aF = this.getView().getModel("fields").getProperty("/items");
            var aN = [], aD = [], mSeen = {};
            for (var i = 0; i < aF.length; i++) {
                var n = (aF[i].tech || "").trim().toUpperCase(); var d = (aF[i].desc || "").trim();
                if (!n) { MessageBox.error("Field " + (i + 1) + ": enter the technical name."); return null; }
                if (d.length > 40) { MessageBox.error("Field " + (i + 1) + ": the description is longer than 40 characters."); return null; }
                if (mSeen[n]) { MessageBox.error("Technical name " + n + " is used twice."); return null; }
                mSeen[n] = true; aN.push(n); aD.push(d);
            }
            return { names: aN, descs: aD };
        },

        onSourceChange: function (oEvent) {
            var oCtx = this.getView().getBindingContext();
            this._oViewModel.setProperty("/isDirty", true);
            if (oCtx) { oCtx.setProperty("source", oEvent.getSource().getSelectedKey()); }
        },

        onFieldChange: function () { this._oViewModel.setProperty("/isDirty", true); },

        onTabSelect: function (oEvent) {
            if (oEvent.getParameter("key") === "usage") { this._loadUsage(); }
        },

        // ── Used by search helps ─────────────────────────────────────
        _loadUsage: function () {
            if (!this._sId) { return; }
            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/SearchHelpOverview", null, [new Sorter("search_help_id")],
                [new Filter("value_table_id", FilterOperator.EQ, this._sId)], { $$groupId: "$direct" })
                .requestContexts(0, 500).then(function (aCtx) {
                    var a = aCtx.map(function (c) { return c.getObject(); });
                    this.getView().getModel("usage").setProperty("/items", a);
                    this._oViewModel.setProperty("/usageCount", String(a.length));
                }.bind(this)).catch(function () { /* decorative */ });
        },

        onUsageLinkPress: function (oEvent) {
            var s = oEvent.getSource().getBindingContext("usage").getProperty("search_help_id");
            this.getOwnerComponent().getRouter().navTo("searchHelpDetail", { searchHelpId: encodeURIComponent(s) });
        },
        onUsageRowPress: function (oEvent) {
            var s = oEvent.getSource().getBindingContext("usage").getProperty("search_help_id");
            this.getOwnerComponent().getRouter().navTo("searchHelpDetail", { searchHelpId: encodeURIComponent(s) });
        },

        // ── Values (entries) ─────────────────────────────────────────
        _entryFilter: function () {
            var a = [new Filter("value_table_value_table_id", FilterOperator.EQ, this._sId)];
            var s = this._sSearch;
            if (s) {
                a.push(new Filter({
                    filters: ["field1", "field2", "field3", "field4", "field5", "text"].map(function (f) {
                        return new Filter({ path: f, operator: FilterOperator.Contains, value1: s, caseSensitive: false });
                    }), and: false
                }));
            }
            return new Filter({ filters: a, and: true });
        },

        _pageSize: function () { return parseInt(this._oViewModel.getProperty("/pageSize"), 10) || 10; },

        // the table shows one page: startIndex / length are applied to the list binding before it is read
        _applyPage: function () {
            var oInfo = this.byId("entriesTable").getBindingInfo("items");
            if (oInfo) { oInfo.startIndex = ((this._iPage || 1) - 1) * this._pageSize(); oInfo.length = this._pageSize(); }
        },

        _syncPager: function () {
            var m = this._oViewModel; var n = this._pageSize(); var t = this._iTotal || 0;
            this._iPages = Math.max(1, Math.ceil(t / n));
            var iFrom = t ? (this._iPage - 1) * n + 1 : 0;
            m.setProperty("/pageRange", iFrom + "–" + Math.min(this._iPage * n, t) + " of " + t);
            m.setProperty("/pageText", "Page " + this._iPage + " of " + this._iPages);
            m.setProperty("/canPrev", this._iPage > 1);
            m.setProperty("/canNext", this._iPage < this._iPages);
        },

        // A new value table has no values: empty the table so the previous table's values are not shown
        _clearEntries: function () {
            this.getView().getModel("staged").setProperty("/items", []);
            this._iPage = 1; this._iTotal = 0;
            this._oViewModel.setProperty("/valuesTitle", "Data Sets");
            this._oViewModel.setProperty("/entryCount", "0");
            this._syncPager();
            var oB = this.byId("entriesTable").getBinding("items");
            if (!oB) { return; }
            oB.filter(new Filter("value_table_value_table_id", FilterOperator.EQ, "\u0000none"));
            if (oB.isSuspended()) { oB.resume(); }
        },

        _loadEntries: function () {
            var oB = this.byId("entriesTable").getBinding("items");
            if (!oB || !this._sId) { return; }
            this._iPage = 1;
            this._applyPage();
            oB.attachEventOnce("dataReceived", this._onEntriesReceived, this);
            oB.filter(this._entryFilter());
            if (oB.isSuspended()) { oB.resume(); }
        },

        _refreshEntries: function () {
            var oB = this.byId("entriesTable").getBinding("items");
            if (!oB) { return; }
            this._applyPage();
            oB.attachEventOnce("dataReceived", this._onEntriesReceived, this);
            oB.refresh();
        },

        _goPage: function (i) {
            i = Math.min(Math.max(1, i), this._iPages || 1);
            if (i === this._iPage) { return; }
            this._iPage = i;
            this._refreshEntries();
            this._syncPager();
        },
        onPageFirst: function () { this._goPage(1); },
        onPagePrev: function () { this._goPage(this._iPage - 1); },
        onPageNext: function () { this._goPage(this._iPage + 1); },
        onPageLast: function () { this._goPage(this._iPages); },
        onPageSize: function (oEvent) {
            this._oViewModel.setProperty("/pageSize", oEvent.getSource().getSelectedKey());
            this._iPage = 1;
            this._refreshEntries();
            this._syncPager();
        },

        _onEntriesReceived: function () {
            var oB = this.byId("entriesTable").getBinding("items");
            var oH = oB && oB.getHeaderContext && oB.getHeaderContext();
            if (oH) {
                oH.requestProperty("$count").then(function (n) {
                    this._iTotal = n || 0;
                    this._oViewModel.setProperty("/valuesTitle", "Data Sets (" + this._iTotal + ")");
                    this._oViewModel.setProperty("/entryCount", String(this._iTotal));
                    // rows were deleted from the last page: step back
                    var iPages = Math.max(1, Math.ceil(this._iTotal / this._pageSize()));
                    if (this._iPage > iPages) { this._iPage = iPages; this._refreshEntries(); }
                    this._syncPager();
                }.bind(this));
            }
        },

        // ── Values of a value table that is not saved yet ───────────────
        _stagedItems: function () { return this.getView().getModel("staged").getProperty("/items") || []; },

        _stagedChanged: function () {
            var n = this._stagedItems().length;
            this._oViewModel.setProperty("/valuesTitle", "Data Sets (" + n + ")");
            this._oViewModel.setProperty("/entryCount", String(n));
            this._oViewModel.setProperty("/isDirty", true);
        },

        // names = technical names by position ("" = field not defined)
        _checkRow: function (names, e) {
            for (var i = 0; i < 5; i++) {
                var v = (e["field" + (i + 1)] || "").trim();
                if (names[i] && !v) { return "Field " + (i + 1) + " (" + names[i] + ") is mandatory."; }
                if (!names[i] && v) { return "Field " + (i + 1) + " has no technical name; define it on the General tab first."; }
                if (v.length > 40) { return "Field " + (i + 1) + " is longer than 40 characters."; }
            }
            if ((e.text || "").length > 120) { return "Text is longer than 120 characters."; }
            return null;
        },

        _rowKey: function (names, e) {
            return names.map(function (n, i) { return n ? (e["field" + (i + 1)] || "").trim() : null; })
                .filter(function (x) { return x !== null; }).join("\u0001");
        },

        onEditStaged: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("staged");
            this._iStageEdit = parseInt(oCtx.getPath().split("/").pop(), 10);
            var r = oCtx.getObject();
            this._openEntryDialog({ field1: r.field1 || "", field2: r.field2 || "", field3: r.field3 || "", field4: r.field4 || "", field5: r.field5 || "",
                text: r.text || "", is_active: !!r.is_active }, "staged");
        },

        onDeleteStaged: function (oEvent) {
            var i = parseInt(oEvent.getSource().getBindingContext("staged").getPath().split("/").pop(), 10);
            var a = this._stagedItems().slice();
            a.splice(i, 1);
            this.getView().getModel("staged").setProperty("/items", a);
            this._stagedChanged();
        },

        // checks the rows against the names; returns the messages
        _checkStaged: function (names) {
            var a = [], seen = {};
            this._stagedItems().forEach(function (r, i) {
                var m = this._checkRow(names, r);
                if (!m) { var k = this._rowKey(names, r); if (seen[k]) { m = "Duplicate key."; } seen[k] = true; }
                if (m) { a.push("Value " + (i + 1) + ": " + m); }
            }.bind(this));
            return a;
        },

        // The count comes with every page read: keep the title and the tab count in step with the list
        onEntriesUpdated: function () {
            var oB = this.byId("entriesTable").getBinding("items");
            var n = oB && oB.getCount && oB.getCount();
            if (n === undefined || n === null || this._oViewModel.getProperty("/isNew")) { return; }
            this._iTotal = n;
            this._oViewModel.setProperty("/valuesTitle", "Data Sets (" + n + ")");
            this._oViewModel.setProperty("/entryCount", String(n));
            this._syncPager();
        },

        onEntrySearch: function (oEvent) {
            this._sSearch = (oEvent.getParameter("newValue") || "").trim();
            this._loadEntries();
        },

        // Dialog for one value
        _openEntryDialog: function (oData, oCtx) {
            var names = this._aNames || [];
            var o = Object.assign({
                title: oCtx ? "Edit Value" : "Add Value", field1: "", field2: "", field3: "", field4: "", field5: "", text: "", is_active: true
            }, oData);
            for (var i = 1; i <= 5; i++) {
                o["h" + i] = this._hdr(i, names[i - 1], (this._aDescs || [])[i - 1]);
                o["v" + i] = i === 1 || !!names[i - 1];
                o["r" + i] = !!names[i - 1];
                o["s" + i] = "None";
            }
            this._oEntryCtx = oCtx || null;
            if (!this._oEntryModel) { this._oEntryModel = new JSONModel(o); } else { this._oEntryModel.setData(o); }
            var fnOpen = function () { this._oEntryDialog.setModel(this._oEntryModel, "entry"); this._oEntryDialog.open(); }.bind(this);
            if (this._oEntryDialog) { fnOpen(); return; }
            Fragment.load({ id: this.getView().getId(), name: "mdm.portal.view.Fragment.ValueEntryDialog", controller: this })
                .then(function (oDlg) { this._oEntryDialog = oDlg; this.getView().addDependent(oDlg); fnOpen(); }.bind(this));
        },

        onAddEntry: function () { if (!this._oViewModel.getProperty("/editMode")) { return; } this._iStageEdit = null; this._openEntryDialog({}, null); },

        onEditEntry: function (oEvent) {
            if (this._oViewModel.getProperty("/isSap") || !this._oViewModel.getProperty("/editMode")) { return; }
            var oCtx = oEvent.getSource().getBindingContext();
            this._openEntryDialog({
                field1: oCtx.getProperty("field1") || "", field2: oCtx.getProperty("field2") || "",
                field3: oCtx.getProperty("field3") || "", field4: oCtx.getProperty("field4") || "", field5: oCtx.getProperty("field5") || "",
                text: oCtx.getProperty("text") || "", is_active: !!oCtx.getProperty("is_active")
            }, oCtx);
        },

        onEntryInput: function (oEvent) { oEvent.getSource().setValueState("None"); },

        onEntryCancel: function () { this._oEntryDialog.close(); },

        onEntrySave: function () {
            var m = this._oEntryModel, d = m.getData();
            var bad = false;
            for (var i = 1; i <= 5; i++) {
                var bMiss = !!(this._aNames || [])[i - 1] && !(d["field" + i] || "").trim();
                m.setProperty("/s" + i, bMiss ? "Error" : "None");
                bad = bad || bMiss;
            }
            if (bad) { MessageToast.show("Fill all fields (marked *)."); return; }
            if (this._oViewModel.getProperty("/isNew")) { this._stageEntry(d); return; }
            var oModel = this.getOwnerComponent().getModel();
            var oVals = {
                field1: (d.field1 || "").trim() || null, field2: (d.field2 || "").trim() || null,
                field3: (d.field3 || "").trim() || null, field4: (d.field4 || "").trim() || null, field5: (d.field5 || "").trim() || null,
                text: (d.text || "").trim() || null, is_active: !!d.is_active
            };
            // fields without a technical name stay empty
            for (var j = 2; j <= 5; j++) { if (!(this._aNames || [])[j - 1]) { oVals["field" + j] = null; } }

            var oOp = oModel.bindContext("/SaveValueTableEntry(...)");
            oOp.setParameter("ID", this._oEntryCtx ? this._oEntryCtx.getProperty("ID") : null);
            oOp.setParameter("value_table", this._sId);
            Object.keys(oVals).forEach(function (k) { oOp.setParameter(k, oVals[k]); });
            this._oEntryDialog.setBusy(true);
            oOp.execute("$direct").then(function () {
                this._oEntryDialog.setBusy(false);
                this._oEntryDialog.close();
                this._refreshEntries();
                MessageToast.show("Value saved.");
            }.bind(this)).catch(function (e) {
                this._oEntryDialog.setBusy(false);
                MessageBox.error(e && e.message ? e.message : "Saving the value failed.");
            }.bind(this));
        },

        // new value table: keep the value in the list until the table is saved
        _stageEntry: function (d) {
            var names = this._aNames || [];
            var e = { field1: "", field2: "", field3: "", field4: "", field5: "", text: (d.text || "").trim(), is_active: !!d.is_active };
            for (var i = 1; i <= 5; i++) { e["field" + i] = names[i - 1] ? (d["field" + i] || "").trim() : ""; }
            var m = this._checkRow(names, e);
            if (m) { MessageBox.error(m); return; }
            var a = this._stagedItems().slice(); var idx = this._iStageEdit;
            var k = this._rowKey(names, e);
            if (a.some(function (r, j) { return j !== idx && this._rowKey(names, r) === k; }.bind(this))) {
                MessageBox.error("A value with this key already exists in the list."); return;
            }
            if (idx !== null && idx !== undefined) { a[idx] = e; } else { a.push(e); }
            this.getView().getModel("staged").setProperty("/items", a);
            this._stagedChanged();
            this._oEntryDialog.close();
        },

        onDeleteEntry: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext();
            var sKey = [1, 2, 3, 4, 5].map(function (i) { return oCtx.getProperty("field" + i); }).filter(Boolean).join(" / ");
            MessageBox.confirm("Delete value " + sKey + "?", {
                onClose: function (s) {
                    if (s !== MessageBox.Action.OK) { return; }
                    oCtx.delete("$direct").then(function () { this._refreshEntries(); MessageToast.show("Value deleted."); }.bind(this))
                        .catch(function (e) { MessageBox.error(e.message || "Delete failed."); });
                }.bind(this)
            });
        },

        // ── Upload / download ────────────────────────────────────────
        _vtInfo: function () { return { id: this._sId, names: this._aNames || [] }; },

        onUploadFile: function (oEvent) {
            var oFile = (oEvent.getParameter("files") || [])[0];
            if (oFile && this._oViewModel.getProperty("/isNew")) { this._stageFile(oFile, oEvent.getSource()); return; }
            if (!oFile || !this._sId) { return; }
            ValueTableIO.parseFile(oFile, this._sId).then(function (aRows) {
                var aOther = aRows.filter(function (r) { return String(r.value_table).toUpperCase() !== this._sId; }.bind(this));
                if (aOther.length) {
                    MessageBox.error("The file contains rows of other value tables (" + aOther[0].value_table + "...). Upload them from the Value Tables list, or remove those rows.");
                    return;
                }
                ValueTableIO.confirmUpload(aRows, function (sMode) {
                    this._oViewModel.setProperty("/busy", true);
                    ValueTableIO.upload(this.getOwnerComponent().getModel(), aRows, sMode).then(function (oRes) {
                        ValueTableIO.showResult(oRes);
                        this._refreshEntries();
                        var oCtx = this.getView().getBindingContext();
                        if (oCtx) { oCtx.requestSideEffects([{ $PropertyPath: "*" }]).then(function () { return oCtx.requestObject(); }).then(function (o) { if (o) { this._refreshHeader(o); } }.bind(this)).catch(function () { /* ignore */ }); }
                    }.bind(this)).catch(function (e) { MessageBox.error("Upload failed: " + (e.message || "Unknown error")); })
                        .then(function () { this._oViewModel.setProperty("/busy", false); }.bind(this));
                }.bind(this));
            }.bind(this)).catch(function (e) { MessageBox.error(e.message || "The file could not be read."); });
        },

        // new value table: read the file into the list; a file header like Field1 (VKORG) can define the fields
        _stageFile: function (oFile, oUploader) {
            ValueTableIO.parseFile(oFile, "NEW").then(function (aRows) {
                var hdr = aRows.fieldNames || [];
                var aF = this.getView().getModel("fields").getProperty("/items").slice();
                var cur = aF.map(function (f) { return (f.tech || "").trim().toUpperCase(); });
                var merged = cur.slice();
                for (var i = 0; i < 5; i++) {
                    if (!hdr[i]) { continue; }
                    if (merged[i] && merged[i] !== hdr[i]) { throw new Error("Field " + (i + 1) + " is " + merged[i] + " on the General tab but " + hdr[i] + " in the file."); }
                    merged[i] = hdr[i];
                }
                var n = merged.filter(Boolean).length;
                if (!n) { throw new Error("Define the fields on the General tab, or name them in the file header, for example Field1 (VKORG)."); }
                var a = this._stagedItems().slice(); var aErr = [];
                aRows.forEach(function (r) {
                    var e = { field1: r.field1, field2: r.field2, field3: r.field3, field4: r.field4, field5: r.field5, text: r.text, is_active: r.is_active };
                    var m = this._checkRow(merged, e);
                    if (m) { aErr.push("Row " + r._sheetRow + ": " + m); return; }
                    var k = this._rowKey(merged, e); var j = -1;
                    a.forEach(function (x, q) { if (this._rowKey(merged, x) === k) { j = q; } }.bind(this));
                    if (j >= 0) { a[j] = e; } else { a.push(e); }
                }.bind(this));
                if (aErr.length) {
                    MessageBox.error(aErr.length + " row(s) rejected - nothing was added.", { details: aErr.slice(0, 20).join("<br>") + (aErr.length > 20 ? "<br>… and " + (aErr.length - 20) + " more" : "") });
                    return;
                }
                // fields named by the file header
                var aNew = [];
                for (var q = 0; q < 5; q++) { if (merged[q]) { aNew.push(aF[q] && aF[q].tech ? aF[q] : { tech: merged[q], desc: "", fresh: true }); } }
                this._setFieldItems(aNew);
                this.getView().getModel("staged").setProperty("/items", a);
                this._stagedChanged();
                MessageToast.show(aRows.length + " value(s) added. They are saved together with the value table.");
            }.bind(this)).catch(function (e) { MessageBox.error(e.message || "The file could not be read."); })
                .then(function () { if (oUploader && oUploader.clear) { oUploader.clear(); } });
        },

        // Download: first Template or Data is chosen
        onDownloadValues: function () {
            ValueTableIO.askDownloadType("Download Values",
                "The values of this reference data table, in the upload layout.",
                function (bFormat) {
                    if (bFormat) {
                        var oInfo = this._oViewModel.getProperty("/isNew") ? { id: "NEW", names: this._aNames || [] } : this._vtInfo();
                        ValueTableIO.downloadValuesFormat(oInfo).catch(function (e) { MessageBox.error(e.message || "Download failed."); });
                        return;
                    }
                    this._downloadValueData();
                }.bind(this));
        },

        _downloadValueData: function () {
            if (this._oViewModel.getProperty("/isNew")) {
                var aS = this._stagedItems();
                if (!aS.length) { MessageToast.show("There are no values to download yet."); return; }
                ValueTableIO.downloadValues({ id: "NEW", names: this._aNames || [] }, aS);
                return;
            }
            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/ValueTableEntries", null, [new Sorter("field1"), new Sorter("field2"), new Sorter("field3"), new Sorter("field4"), new Sorter("field5")],
                [new Filter("value_table_value_table_id", FilterOperator.EQ, this._sId)], { $$groupId: "$direct" })
                .requestContexts(0, 100000).then(function (aCtx) {
                    return ValueTableIO.downloadValues(this._vtInfo(), aCtx.map(function (c) { return c.getObject(); }));
                }.bind(this)).catch(function (e) { MessageBox.error(e.message || "Download failed."); });
        },

        // ── Save / cancel / copy ─────────────────────────────────────
        onSave: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sDesc = (this.byId("inDescription").getValue() || "").trim();
            if (!sDesc) { MessageBox.error("Description is required."); return; }

            var oF = this._collectFields();
            if (!oF) { return; }
            if (!oF.names.length) { MessageBox.error("Define at least one field. Choose Add Field and enter a technical name."); return; }
            var aSet = [];     // the server can refuse a change (e.g. a field that holds values): wait for its answer
            for (var k = 0; k < 5; k++) {
                aSet.push(oCtx.setProperty("field" + (k + 1) + "_tech_name", oF.names[k] || null));
                aSet.push(oCtx.setProperty("field" + (k + 1) + "_desc", oF.descs[k] || null));
            }

            var bNew0 = this._oViewModel.getProperty("/isNew");
            if (bNew0) {
                var aBad = this._checkStaged(oF.names);
                if (aBad.length) { MessageBox.error("The values do not match the fields:\n" + aBad.slice(0, 10).join("\n")); return; }
            }
            this._oViewModel.setProperty("/busy", true);
            var bNew = this._oViewModel.getProperty("/isNew");
            var oModel = this.getOwnerComponent().getModel();
            var pCreated = bNew && oCtx.created ? oCtx.created() : null;
            var pBatch = oModel.submitBatch(GROUP);
            Promise.all([pBatch, pCreated].concat(aSet)).then(function () {
                // values collected before the table existed are saved with it
                var aS = bNew ? this._stagedItems() : [];
                if (!aS.length) { return null; }
                var sId = oCtx.getProperty("value_table_id");
                var aRows = aS.map(function (r, i) {
                    return { value_table: sId, field1: r.field1, field2: r.field2, field3: r.field3, field4: r.field4, field5: r.field5, text: r.text, is_active: r.is_active, _sheetRow: i + 1 };
                });
                aRows.fieldNames = [];
                return ValueTableIO.upload(oModel, aRows, "UPDATE");
            }.bind(this)).then(function (oRes) {
                if (oRes && !oRes.success) { ValueTableIO.showResult(oRes); }
                this._oViewModel.setProperty("/busy", false);
                this._oViewModel.setProperty("/isDirty", false);
                this._oViewModel.setProperty("/editMode", false);
                MessageToast.show("Value table saved successfully.");
                if (bNew) {
                    var sNew = oCtx.getProperty("value_table_id");
                    this._oCreateContext = null;
                    this.getOwnerComponent().getRouter().navTo("valueTableDetail", { valueTableId: encodeURIComponent(sNew) });
                } else {
                    oCtx.requestObject().then(function (o) { if (o) { this._refreshHeader(o); } }.bind(this));
                }
            }.bind(this)).catch(function (e) {
                this._oViewModel.setProperty("/busy", false);
                MessageBox.error("Save failed: " + (e && e.message ? e.message : "Unknown error"));
            }.bind(this));
        },

        onEdit: function () { this._oViewModel.setProperty("/editMode", true); },

        // Cancel: a new record goes back to the list; an existing one returns to display mode
        onCancel: function () {
            // new record: going back to the list asks "discard?" once (util/LeaveGuard)
            if (this._oViewModel.getProperty("/isNew")) { this.onNavBack(); return; }
            var bNew = this._oViewModel.getProperty("/isNew");
            var fnBack = function () {
                this.getOwnerComponent().getModel().resetChanges(GROUP);
                this._oViewModel.setProperty("/isDirty", false);
                if (bNew) { this.onNavBack(); return; }
                this._oViewModel.setProperty("/editMode", false);
                var oCtx = this.getView().getBindingContext();
                if (oCtx) { oCtx.requestObject().then(function (o) { if (o) { this._refreshHeader(o); } }.bind(this)); }
            }.bind(this);
            if (this._oViewModel.getProperty("/isDirty")) {
                MessageBox.confirm("Discard unsaved changes?", { onClose: function (s) { if (s === MessageBox.Action.OK) { fnBack(); } } });
            } else { fnBack(); }
        },

        onCopy: function () {
            if (!this._sId) { return; }
            var fnGo = function () {
                this.getOwnerComponent().getModel().resetChanges(GROUP);
                this.getOwnerComponent().getRouter().navTo("valueTableDetail", { valueTableId: "NEW", "?query": { copyFrom: this._sId } });
            }.bind(this);
            if (this._oViewModel.getProperty("/isDirty")) {
                MessageBox.confirm("Unsaved changes will be lost. Copy the saved version?", { onClose: function (s) { if (s === MessageBox.Action.OK) { fnGo(); } } });
            } else { fnGo(); }
        },

        onNavBack: function () { this.getOwnerComponent().getRouter().navTo("valueTables"); }
    });
});