sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/m/Input",
    "sap/m/Label",
    "sap/m/VBox",
    "mdm/portal/util/ChangeHistory",
    "sap/m/TableSelectDialog",
    "sap/m/Column",
    "sap/m/ColumnListItem",
    "sap/m/Text"
], function (Controller, JSONModel, Filter, FilterOperator, Sorter, MessageToast, MessageBox, Input, Label, VBox, ChangeHistory,
             TableSelectDialog, Column, ColumnListItem, Text) {
    "use strict";

    // Search Help detail: how a screen field uses a value table.
    // The 4 rows follow the technical names of the value table (Field 1-4).
    return Controller.extend("mdm.portal.controller.SearchHelpDetail", {

        onInit: function () {
            this._oSh = new JSONModel(this._blank());
            this._oView = new JSONModel({ busy: false, isNew: false, editMode: false, isDirty: false, title: "", usageCount: "0", selectedTab: "general" });
            this.getView().setModel(this._oSh, "sh");
            this.getView().setModel(this._oView, "view");
            var oVtM = new JSONModel({ items: [] }); oVtM.setSizeLimit(10000);   // default 100 would hide value tables beyond the 100th
            this.getView().setModel(oVtM, "vt");
            var oFlM = new JSONModel({ items: [] }); oFlM.setSizeLimit(10000);
            this.getView().setModel(oFlM, "fieldList");
            this.getView().setModel(new JSONModel({ items: [] }), "usage");
            ChangeHistory.setupModel(this.getView());
            this.getOwnerComponent().getRouter().getRoute("searchHelpDetail")
                .attachPatternMatched(this._onRouteMatched, this);
        },

        _blank: function () {
            return { search_help_id: "", description: "", value_table: "", max_results: 500, is_active: true, fields: [] };
        },

        _model: function () { return this.getOwnerComponent().getModel(); },

        // ── Route ────────────────────────────────────────────────────
        _onRouteMatched: function (oEvent) {
            var oArgs = oEvent.getParameter("arguments");
            var sRaw = decodeURIComponent(oArgs.searchHelpId);
            var sId = sRaw === "NEW" ? sRaw : sRaw.toUpperCase();
            this._oView.setProperty("/isDirty", false);
            this._oView.setProperty("/usageCount", "0");
            this.getView().getModel("usage").setProperty("/items", []);
            this.byId("detailTabs").setSelectedKey("general");
            this._oView.setProperty("/editMode", false);
            this._pLists = this._loadLists();   // dropdown data arrives in the background
            if (sId === "NEW") {
                this._startNew(oArgs["?query"] && oArgs["?query"].copyFrom);
            } else {
                this._load(sId);
            }
        },

        // value tables (active ones) and screen fields for the dropdowns
        _loadLists: function () {
            var oM = this._model();
            var pVt = oM.bindList("/ValueTables", null, [new Sorter("value_table_id")], [], { $$groupId: "$direct", $select: "value_table_id,description,is_active,field1_tech_name,field2_tech_name,field3_tech_name,field4_tech_name,field5_tech_name,field1_desc,field2_desc,field3_desc,field4_desc,field5_desc" })
                .requestContexts(0, 1000).then(function (a) {
                    this.getView().getModel("vt").setProperty("/items", a.map(function (c) { return c.getObject(); }));
                    var oCb = this.byId("selVt"); if (oCb) { oCb.setSelectedKey(this._oSh.getProperty("/value_table") || ""); }   // the list may arrive after the key
                    this._oSh.refresh(true);
                }.bind(this));
            var pF = oM.bindList("/FieldMasters", null, [new Sorter("field_id")], [], { $$groupId: "$direct", $select: "field_id,technical_name,description",
                    $expand: "main_group($select=group_id,description),sub_group($select=group_id,description)" })
                .requestContexts(0, 5000).then(function (a) {
                    this.getView().getModel("fieldList").setProperty("/items", a.map(function (c) {
                        var o = c.getObject();
                        var sMain = o.main_group && (o.main_group.description || o.main_group.group_id) || "";
                        var sSub = o.sub_group && (o.sub_group.description || o.sub_group.group_id) || "";
                        // field section shown in the dropdown: Parent Section -> Child Section
                        o.group_path = sMain && sSub ? sMain + " → " + sSub : (sMain || sSub || "No section");
                        return o;
                    }));
                    this._fillRefs();
                    this._syncRefFields();
                    this._oSh.refresh(true);
                }.bind(this));
            return Promise.all([pVt, pF]).catch(function (e) { MessageBox.error("Could not load lists: " + e.message); });
        },

        _vtInfo: function (sId) {
            var a = this.getView().getModel("vt").getProperty("/items") || [];
            return a.filter(function (v) { return v.value_table_id === sId; })[0];
        },

        // Screen field with the same technical name as a search help field (only if it is unique)
        _autoRef: function (sTech) {
            var a = (this.getView().getModel("fieldList").getProperty("/items") || []).filter(function (x) {
                return (x.technical_name || "").toUpperCase() === String(sTech || "").toUpperCase();
            });
            // several screen fields can share a technical name: take the first, it can be changed in edit mode
            a.sort(function (x, y) { return String(x.field_id).localeCompare(String(y.field_id)); });
            return a.length ? a[0].field_id : "";
        },

        // Look up the technical name for a field_id (for display in edit mode)
        _refTechName: function (sFieldId) {
            if (!sFieldId) { return ""; }
            var o = (this.getView().getModel("fieldList").getProperty("/items") || []).filter(function (x) { return x.field_id === sFieldId; })[0];
            return o ? (o.technical_name || sFieldId) : sFieldId;
        },

        // fill the empty reference screen fields from the field list (skip export fields — not required)
        _fillRefs: function () {
            var aF = this._oSh.getProperty("/fields") || [];
            var bCh = false;
            aF.forEach(function (f) {
                if (!f.ref_field && !f.is_export) { var r = this._autoRef(f.technical_name); if (r) { f.ref_field = r; f.ref_field_text = this._refTechName(r); bCh = true; } }
                if (f.ref_field && !f.ref_field_text) { f.ref_field_text = this._refTechName(f.ref_field); bCh = true; }
            }.bind(this));
            if (bCh) { this._oSh.refresh(true); }
        },

        _rowsFor: function (vt, aOld) {
            var a = [];
            [1, 2, 3, 4, 5].forEach(function (i) {
                var n = vt && vt["field" + i + "_tech_name"];
                if (!n) { return; }
                var o = (aOld || []).filter(function (r) { return r.position === i; })[0];
                var sDesc = (vt["field" + i + "_desc"] || "").trim() || n;   // description of the field in the value table
                var sRef = o ? (o.ref_field || this._autoRef(n)) : this._autoRef(n);
                var sRefText = this._refTechName(sRef);
                a.push(o ? Object.assign({}, o, { technical_name: n, description: o.description || sDesc, ref_field: sRef, ref_field_text: sRefText }) : { position: i, technical_name: n, description: sDesc, is_import: false, is_export: false, ref_field: sRef, ref_field_text: sRefText });
            }.bind(this));
            return a;
        },

        _startNew: function (sCopyFrom) {
            this._oView.setProperty("/isNew", true);
            this._oView.setProperty("/editMode", true);
            this._oView.setProperty("/title", "New Search Help");
            this.byId("pageBreadcrumb").setCurrentLocationText("New Search Help");
            this._oSh.setData(this._blank());
            this._oSaved = null;
            this._sFieldsFor = "";
            if (!sCopyFrom) { return; }
            this._read(sCopyFrom).then(function (o) {
                if (!o) { return; }
                o.search_help_id = "";
                o.description = "Copy of " + o.description;
                this._oSh.setData(o);
                this._oView.setProperty("/isDirty", true);
            }.bind(this));
        },

        _read: function (sId) {
            var oM = this._model();
            var oB = oM.bindContext("/SearchHelps('" + sId + "')", null, { $$groupId: "$direct" });
            return oB.requestObject().then(function (h) {
                if (!h) { return null; }
                return oM.bindList("/SearchHelpFields", null, [new Sorter("position")],
                    [new Filter("search_help_search_help_id", FilterOperator.EQ, sId)], { $$groupId: "$direct" })
                    .requestContexts(0, 10).then(function (aCtx) {
                        return {
                            search_help_id: h.search_help_id, description: h.description, value_table: h.value_table_value_table_id,
                            max_results: h.max_results, is_active: h.is_active,
                            fields: aCtx.filter(function (c) { return c.getProperty("technical_name") && (c.getProperty("description") || c.getProperty("is_import") || c.getProperty("is_export")); }).map(function (c) {
                                return { position: c.getProperty("position"), technical_name: c.getProperty("technical_name"), description: c.getProperty("description") || "",
                                    is_import: !!c.getProperty("is_import"), is_export: !!c.getProperty("is_export"), ref_field: c.getProperty("ref_field_field_id") || "" };
                            })
                        };
                    }.bind(this));
            }.bind(this));
        },

        _load: function (sId) {
            this._oView.setProperty("/isNew", false);
            this._oView.setProperty("/editMode", false);
            this._oView.setProperty("/busy", true);
            Promise.all([this._read(sId), this._pLists]).then(function (r) {
                var o = r[0];
                this._oView.setProperty("/busy", false);
                if (o) { o.fields = this._rowsFor(this._vtInfo(o.value_table), o.fields); }   // fields follow the value table
                if (!o) { MessageToast.show("Search help not found"); this.onNavBack(); return; }
                this._oSh.setData(o);
                this._syncRefFields();
                this._oSaved = { value_table: o.value_table, fields: JSON.parse(JSON.stringify(o.fields || [])) };   // ticks to restore when this table is picked again
                this._sFieldsFor = o.value_table;
                this._oView.setProperty("/title", o.search_help_id + " — " + o.description);
                this.byId("pageBreadcrumb").setCurrentLocationText(o.search_help_id);
                this._loadUsage(sId);
                this._loadHistory();
            }.bind(this)).catch(function (e) {
                this._oView.setProperty("/busy", false);
                MessageBox.error("Could not load search help: " + e.message);
            }.bind(this));
        },

        // ── Usage (screen fields and grid columns) ───────────────────
        _loadUsage: function (sId) {
            var oM = this._model();
            var pF = oM.bindList("/FieldMasters", null, [new Sorter("field_id")], [new Filter("search_help_search_help_id", FilterOperator.EQ, sId)],
                { $$groupId: "$direct", $select: "field_id,technical_name,description,display_type" }).requestContexts(0, 500)
                .then(function (a) { return a.map(function (c) { return { field_id: c.getProperty("field_id"), technical_name: c.getProperty("technical_name") || "", description: c.getProperty("description"), display_type: c.getProperty("display_type") }; }); });
            var pG = oM.bindList("/GridColumns", null, [new Sorter("field_field_id")], [new Filter("search_help_search_help_id", FilterOperator.EQ, sId)],
                { $$groupId: "$direct", $select: "field_field_id,column_name,description,display_type" }).requestContexts(0, 500)
                .then(function (a) { return a.map(function (c) { return { field_id: c.getProperty("field_field_id"), description: c.getProperty("column_name") + " — " + c.getProperty("description"), display_type: c.getProperty("display_type"), kind: "Grid column" }; }); });
            Promise.all([pF, pG]).then(function (r) {
                var a = r[0].concat(r[1]);
                this.getView().getModel("usage").setProperty("/items", a);
                this._oView.setProperty("/usageCount", String(a.length));
            }.bind(this)).catch(function () { /* decorative */ });
        },

        onUsageLinkPress: function (oEvent) {
            var o = oEvent.getSource().getBindingContext("usage").getObject();
            this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", { fieldId: encodeURIComponent(o.field_id) });
        },
        onUsageRowPress: function (oEvent) {
            var o = oEvent.getSource().getBindingContext("usage").getObject();
            this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", { fieldId: encodeURIComponent(o.field_id) });
        },

        // ── Download / Upload of the field definitions ───────────────
        onFieldsDownload: function () {
            var aF = this._oSh.getProperty("/fields") || [];
            if (!aF.length) {
                // no rows yet: offer the layout with the value table's technical names
                var vt0 = this._vtInfo(this._oSh.getProperty("/value_table"));
                aF = this._rowsFor(vt0, []);
                if (!aF.length) { MessageToast.show("Select a value table first."); return; }
            }
            var aRef = (this.getView().getModel("fieldList").getProperty("/items") || []);
            var mName = {}; aRef.forEach(function (o) { mName[o.field_id] = o.description; });
            var sId = this._oSh.getProperty("/search_help_id") || "SearchHelp";
            sap.ui.require(["mdm/portal/util/ValueTableIO"], function (IO) {
                IO.loadXlsx().then(function (X) {
                    var aoa = [["Technical Name", "Description", "Import", "Export", "Ref screen field (Field ID)"]].concat(aF.map(function (f) {
                        return [f.technical_name, f.description || "", f.is_import ? "Yes" : "No", f.is_export ? "Yes" : "No", f.ref_field || ""];
                    }));
                    var ws = X.utils.aoa_to_sheet(aoa);
                    ws["!cols"] = [{ wch: 18 }, { wch: 34 }, { wch: 8 }, { wch: 8 }, { wch: 26 }];
                    var wb = X.utils.book_new(); X.utils.book_append_sheet(wb, ws, "Fields");
                    X.writeFile(wb, sId + "_Fields.xlsx");
                }).catch(function (e) { MessageBox.error(e.message || "Could not create the file."); });
            });
        },

        onFieldsUpload: function (oEvent) {
            var oFile = (oEvent.getParameter("files") || [])[0];
            if (!oFile) { return; }
            sap.ui.require(["mdm/portal/util/ValueTableIO"], function (IO) {
                IO.loadXlsx().then(function (X) {
                    var oRd = new FileReader();
                    oRd.onload = function (e) {
                        try {
                            var wb = X.read(e.target.result, { type: "array" });
                            var aoa = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: "", blankrows: false });
                            this._applyFieldRows(aoa);
                        } catch (ex) { MessageBox.error("The file could not be read: " + ex.message); }
                    }.bind(this);
                    oRd.readAsArrayBuffer(oFile);
                }.bind(this));
            }.bind(this));
        },

        // The uploaded rows become the table. Each row is matched to a technical name of the
        // value table (Field 1-4); rows for names the value table does not have are reported.
        _applyFieldRows: function (aoa) {
            var vt = this._vtInfo(this._oSh.getProperty("/value_table"));
            if (!vt) { MessageBox.warning("Select the value table first, then upload the fields."); return; }
            var aBase = this._rowsFor(vt, []);
            var aRef = this.getView().getModel("fieldList").getProperty("/items") || [];
            var yes = function (s) { return /^(yes|y|true|1|x)$/i.test(String(s || "").trim()); };
            var aOut = [], aMiss = [], aNoRef = [];
            aoa.slice(1).forEach(function (r) {
                var sTech = String(r[0] || "").trim().toUpperCase();
                if (!sTech) { return; }
                var f = aBase.filter(function (x) { return (x.technical_name || "").toUpperCase() === sTech; })[0];
                if (!f) { aMiss.push(sTech); return; }
                f.description = String(r[1] || "").trim();
                f.is_import = yes(r[2]); f.is_export = yes(r[3]);
                var sRef = String(r[4] || "").trim().toUpperCase();
                var o = sRef && aRef.filter(function (x) { return (x.field_id || "").toUpperCase() === sRef || (x.technical_name || "").toUpperCase() === sRef; })[0];
                f.ref_field = (f.is_import || f.is_export) && o ? o.field_id : "";
                if ((f.is_import || f.is_export) && !f.ref_field) { aNoRef.push(sTech); }
                aOut.push(f);
            });
            this._oSh.setProperty("/fields", aOut);
            this._oView.setProperty("/isDirty", true);
            var aMsg = [aOut.length + " field(s) loaded from the file."];
            if (aMiss.length) { aMsg.push("Not a field of the value table (ignored): " + aMiss.join(", ")); }
            if (aNoRef.length) { aMsg.push("Reference screen field missing or unknown for: " + aNoRef.join(", ")); }
            (aMiss.length || aNoRef.length ? MessageBox.warning : MessageToast.show).call(null, aMsg.join("\n"));
        },

        onTabSelect: function (oEvent) {
            if (oEvent && oEvent.getParameter("key") === "history") { this._loadHistory(); }
        },
        _loadHistory: function () {
            var sId = this._oSh.getProperty("/search_help_id");
            ChangeHistory.loadLog(this.getView(), "SearchHelp", sId || "", sId ? "/SearchHelps('" + sId + "')" : "");
        },

        // ── Edits ────────────────────────────────────────────────────
        onChanged: function (oEvent) {
            this._oView.setProperty("/isDirty", true);
            var oSrc = oEvent && oEvent.getSource && oEvent.getSource();
            if (oSrc && oSrc === this.byId("inDescription") && String(oSrc.getValue()).trim()) { oSrc.setValueState("None"); }
        },

        onExportChanged: function (oEvent) {
            // Only one export field is allowed; uncheck others when one is checked
            var oCtx = oEvent.getSource().getBindingContext("sh");
            if (oCtx && oEvent.getParameter("selected")) {
                var aF = this._oSh.getProperty("/fields") || [];
                var iSel = parseInt(oCtx.getPath().split("/").pop(), 10);
                aF.forEach(function (f, i) { if (i !== iSel && f.is_export) { f.is_export = false; } });
                // The export field is automatically also an import field
                aF[iSel].is_import = true;
            }
            this._oSh.setProperty("/fields", this._oSh.getProperty("/fields"));
            this.onChanged(oEvent);
            this._syncRefFields();
        },

        // The export field does not need a ref screen field (it maps to the calling screen field).
        // Every other parameter gets one proposed: the screen field with the same technical name,
        // when such a field exists and none is chosen yet (it can still be changed in edit mode).
        _syncRefFields: function () {
            var aF = this._oSh.getProperty("/fields") || [];
            var bChanged = false;
            aF.forEach(function (f) {
                var bDisable = !!f.is_export;
                if (f._refDisabled !== bDisable) { f._refDisabled = bDisable; bChanged = true; }
                if (bDisable && f.ref_field) { f.ref_field = ""; f.ref_field_text = ""; bChanged = true; }
                if (!bDisable && !f.ref_field) {
                    var sRef = this._autoRef(f.technical_name);
                    if (sRef) { f.ref_field = sRef; f.ref_field_text = this._refTechName(sRef); bChanged = true; }
                }
            }, this);
            if (bChanged) { this._oSh.setProperty("/fields", aF); }
        },

        onValueTableChange: function (oEvent) {
            var oCb = oEvent.getSource();
            var sId = oCb.getSelectedKey();
            if (!sId) {
                // typed the table id and left the field: take the matching table
                var sTyped = (oCb.getValue() || "").trim().toUpperCase();
                var oHit = (this.getView().getModel("vt").getProperty("/items") || []).filter(function (v) {
                    return (v.value_table_id || "").toUpperCase() === sTyped;
                })[0];
                if (oHit) { sId = oHit.value_table_id; oCb.setSelectedKey(sId); }
            }
            // selectionChange and change can both fire for one pick: act once
            if (sId && sId === this._oSh.getProperty("/value_table") && this._sFieldsFor === sId) { return; }
            this._sFieldsFor = sId;
            this._oSh.setProperty("/value_table", sId);
            this._oSh.setProperty("/fields", this._rowsFor(this._vtInfo(sId), []));      // technical names and descriptions of the value table (read only)
            this._applyFlagsFor(sId);
            this._syncRefFields();
            this._oView.setProperty("/isDirty", true);
        },

        // Import / Export ticks for the reference data table just picked:
        //  1. the ticks this search help is saved with, when it is its own table again;
        //  2. else the ticks of another search help that reads the same table;
        //  3. else a default from the table: every field is Export (returned to the screen); with
        //     more than one field, all but the last are also Import (they narrow down the last one).
        _applyFlagsFor: function (sId) {
            if (!sId) { return; }
            var oSaved = this._oSaved;
            if (oSaved && oSaved.value_table === sId) {
                this._oSh.setProperty("/fields", this._rowsFor(this._vtInfo(sId), oSaved.fields));
                return;
            }
            var aRows = this._oSh.getProperty("/fields") || [];
            var n = aRows.length;
            aRows.forEach(function (r, i) { r.is_export = true; r.is_import = n > 1 && i < n - 1; });
            this._oSh.setProperty("/fields", aRows);
            var sOwn = this._oSh.getProperty("/search_help_id") || "";
            this._model().bindList("/SearchHelps", null, [new Sorter("search_help_id")],
                [new Filter("value_table_value_table_id", FilterOperator.EQ, sId)],
                { $$groupId: "$direct", $select: "search_help_id", $expand: "fields($select=position,technical_name,is_import,is_export)" })
                .requestContexts(0, 50).then(function (aCtx) {
                    if (this._sFieldsFor !== sId) { return; }            // another table was picked meanwhile
                    var oOther = aCtx.map(function (c) { return c.getObject(); }).filter(function (h) {
                        return h.search_help_id !== sOwn && (h.fields || []).some(function (f) { return f.is_import || f.is_export; });
                    })[0];
                    if (!oOther) { return; }
                    var aCur = this._oSh.getProperty("/fields") || [];
                    aCur.forEach(function (r) {
                        var f = oOther.fields.filter(function (x) { return x.technical_name === r.technical_name; })[0];
                        if (f) { r.is_import = !!f.is_import; r.is_export = !!f.is_export; }
                    });
                    this._oSh.setProperty("/fields", aCur);
                    this._syncRefFields();
                }.bind(this)).catch(function () { /* keep the default ticks */ });
        },

        vtText: function (sId) {
            if (!sId) { return ""; }
            var o = this._vtInfo(sId);
            return o && o.description ? sId + " — " + o.description : sId;
        },

        onValueTableLinkPress: function () {
            var sVt = this._oSh.getProperty("/value_table");
            if (sVt) {
                this.getOwnerComponent().getRouter().navTo("valueTableDetail", { valueTableId: encodeURIComponent(sVt) });
            }
        },

        onEdit: function () { this._oView.setProperty("/editMode", true); },

        // Reference screen field: show the technical name (the field_id is stored internally)
        refText: function (sId) {
            if (!sId) { return ""; }
            var o = (this.getView().getModel("fieldList").getProperty("/items") || []).filter(function (x) { return x.field_id === sId; })[0];
            if (!o) { return sId; }
            return o.technical_name ? o.technical_name + " — " + (o.description || sId) : sId + " — " + (o.description || "");
        },

        // Picker of the ref screen field: a table with Field ID | Description | Field Section
        // (Parent Section -> Child Section). It lists every field: first those maintained with the
        // row's technical name (the proposal), then all other fields, so any field can be chosen.
        onRefValueHelp: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("sh");
            if (!oCtx) { return; }
            var sTech = String(oCtx.getProperty("technical_name") || "").toUpperCase();
            var sCur = oCtx.getProperty("ref_field") || "";
            var aAll = this.getView().getModel("fieldList").getProperty("/items") || [];
            var aItems = aAll.map(function (x) {
                var bSame = !!sTech && (x.technical_name || "").toUpperCase() === sTech;
                // _grp sorts the same-name fields first and gives the two group titles
                return Object.assign({}, x, { selected: x.field_id === sCur, _grp: bSame ? "1" : "2",
                    _grpText: bSame ? "Same technical name (" + sTech + ")" : "All other fields" });
            });
            aItems.sort(function (a, b) {
                return a._grp.localeCompare(b._grp) ||
                    String(a.technical_name || "").localeCompare(String(b.technical_name || "")) ||
                    String(a.field_id).localeCompare(String(b.field_id));
            });

            if (!this._oRefDlg) {
                // Search over Technical Name, Field ID, Description and Field Section (case-insensitive, any part)
                var fnRefSearch = function (e) {
                    var s = String(e.getParameter("value") || "").trim();
                    var oBinding = e.getParameter("itemsBinding") || e.getSource().getBinding("items");
                    if (!oBinding) { return; }
                    oBinding.filter(s ? [new Filter({
                        filters: ["technical_name", "field_id", "description", "group_path"].map(function (p) {
                            return new Filter({ path: p, operator: FilterOperator.Contains, value1: s, caseSensitive: false });
                        }),
                        and: false
                    })] : []);
                };
                this._oRefDlg = new TableSelectDialog({
                    contentWidth: "58rem",
                    growing: false,
                    columns: [
                        new Column({ width: "11rem", header: new Text({ text: "Technical Name" }) }),
                        new Column({ width: "16rem", header: new Text({ text: "Description" }) }),
                        new Column({ width: "9rem", header: new Text({ text: "Field ID" }) }),
                        new Column({ header: new Text({ text: "Field Section (Parent Section \u2192 Child Section)" }) })
                    ],
                    items: {
                        path: "refDlg>/items",
                        // two groups: same technical name first, then all other fields
                        sorter: new Sorter("_grp", false, function (oCtx) {
                            return { key: oCtx.getProperty("_grp"), text: oCtx.getProperty("_grpText") };
                        }),
                        template: new ColumnListItem({
                            selected: "{refDlg>selected}",
                            cells: [
                                new Text({ text: "{refDlg>technical_name}", wrapping: false }).addStyleClass("mdmBoldText"),
                                new Text({ text: "{refDlg>description}", wrapping: false, tooltip: "{refDlg>description}" }),
                                new Text({ text: "{refDlg>field_id}", wrapping: false }),
                                new Text({ text: "{refDlg>group_path}", wrapping: false, tooltip: "{refDlg>group_path}" })
                            ]
                        })
                    },
                    search: fnRefSearch,
                    liveChange: fnRefSearch,
                    confirm: function (e) {
                        var oItem = e.getParameter("selectedItem");
                        if (!oItem || !this._oRefCtx) { return; }
                        var oSel = oItem.getBindingContext("refDlg").getObject();
                        this._oSh.setProperty("ref_field", oSel.field_id, this._oRefCtx);
                        this._oSh.setProperty("ref_field_text", oSel.technical_name || oSel.field_id, this._oRefCtx);
                        this._oView.setProperty("/isDirty", true);
                    }.bind(this)
                });
                // Same row height / font as the other tables of the portal (compact, formal table style)
                this._oRefDlg.addStyleClass("sapUiSizeCompact mdmVhDialog");
                (this._oRefDlg.findAggregatedObjects(true, function (o) { return o.isA("sap.m.Table"); })[0] || { addStyleClass: function () {} })
                    .addStyleClass("sapMDMFormalTable mdmCompactRows");
                var oRefModel = new JSONModel();
                oRefModel.setSizeLimit(100000);   // every field, not only the first 100
                this._oRefDlg.setModel(oRefModel, "refDlg");
                this.getView().addDependent(this._oRefDlg);
            }
            this._oRefCtx = oCtx;
            this._oRefDlg.getModel("refDlg").setData({ items: aItems });
            this._oRefDlg.getBinding("items").filter([]);
            this._oRefDlg.setTitle("Ref screen field for " + (oCtx.getProperty("technical_name") || ""));
            this._oRefDlg.open("");
        },

        // ── Save / cancel / copy ─────────────────────────────────────
        onSave: function () {
            var o = this._oSh.getData();
            var bNew = this._oView.getProperty("/isNew");
            var oDescIn = this.byId("inDescription");
            if (!String(o.description || "").trim()) {
                oDescIn.setValueState("Error");
                oDescIn.setValueStateText("Description is required.");
                this._oView.setProperty("/selectedTab", "general");
                MessageBox.error("Description is required.");
                return;
            }
            oDescIn.setValueState("None");
            var fnSave = function () {
                var oOp = this._model().bindContext("/SaveSearchHelp(...)");
                oOp.setParameter("search_help_id", bNew ? "" : o.search_help_id);
                oOp.setParameter("description", (o.description || "").trim());
                oOp.setParameter("value_table", o.value_table || "");
                oOp.setParameter("max_results", Number(o.max_results) || 500);   // not shown any more; keeps the saved value (500 for a new search help)
                oOp.setParameter("is_active", !!o.is_active);
                oOp.setParameter("fields", (o.fields || []).map(function (f) {
                    return { position: f.position, description: (f.description || "").trim(), is_import: !!f.is_import, is_export: !!f.is_export, ref_field: f.ref_field || "" };
                }));
                this._oView.setProperty("/busy", true);
                oOp.execute("$direct").then(function () {
                    var sId = oOp.getBoundContext().getObject().search_help_id;
                    this._oView.setProperty("/busy", false);
                    this._oView.setProperty("/isDirty", false);
                    MessageToast.show("Search help saved successfully.");
                    if (bNew) {
                        // replace the "new" entry in the browser history: Back goes to the list, not to the create screen
                        this.getOwnerComponent().getRouter().navTo("searchHelpDetail", { searchHelpId: encodeURIComponent(sId) }, {}, true);
                    } else {
                        this._load(sId);
                    }
                }.bind(this)).catch(function (e) {
                    this._oView.setProperty("/busy", false);
                    MessageBox.error("Save failed: " + (e && e.message ? e.message : "Unknown error"));
                }.bind(this));
            }.bind(this);

            if (!bNew && !o.is_active && Number(this._oView.getProperty("/usageCount")) > 0) {
                var aTxt = (this.getView().getModel("usage").getProperty("/items") || []).slice(0, 15).map(function (u) { return u.field_id + " " + u.description; });
                MessageBox.warning("This search help is still used by these screen fields:\n\n" + aTxt.join("\n") + "\n\nDeactivate anyway?", {
                    actions: ["Deactivate", MessageBox.Action.CANCEL],
                    onClose: function (s) { if (s === "Deactivate") { fnSave(); } }
                });
            } else {
                fnSave();
            }
        },

        // new: back to the list; existing: back to the read-only view with the saved values
        onCancel: function () {
            // new record: going back to the list asks "discard?" once (util/LeaveGuard)
            if (this._oView.getProperty("/isNew")) { this.onNavBack(); return; }
            var bNew = this._oView.getProperty("/isNew");
            var fnLeave = function () {
                this._oView.setProperty("/isDirty", false);
                if (bNew) { this.onNavBack(); } else { this._load(this._oSh.getProperty("/search_help_id")); }
            }.bind(this);
            if (this._oView.getProperty("/isDirty")) {
                MessageBox.confirm("Discard unsaved changes?", { onClose: function (s) { if (s === MessageBox.Action.OK) { fnLeave(); } } });
            } else { fnLeave(); }
        },

        onCopy: function () {
            var sId = this._oSh.getProperty("/search_help_id");
            if (!sId) { return; }
            var fnGo = function () { this.getOwnerComponent().getRouter().navTo("searchHelpDetail", { searchHelpId: "NEW", "?query": { copyFrom: sId } }); }.bind(this);
            if (this._oView.getProperty("/isDirty")) {
                MessageBox.confirm("Unsaved changes will be lost. Copy the saved version?", { onClose: function (s) { if (s === MessageBox.Action.OK) { fnGo(); } } });
            } else { fnGo(); }
        },

        onNavBack: function () {
            var oHistory = sap.ui.core.routing.History.getInstance();
            if (oHistory.getPreviousHash() !== undefined) {
                window.history.go(-1);
            } else {
                this.getOwnerComponent().getRouter().navTo("searchHelps");
            }
        }
    });
});