sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/ui/core/format/DateFormat",
    "mdm/portal/util/ValueListEditHelper",
    "mdm/portal/util/TechnicalName"
], function (
    Controller, JSONModel, Filter, FilterOperator, Sorter,
    MessageToast, MessageBox, DateFormat, ValueListEditHelper, TechnicalName
) {
    "use strict";

    var oDateFmt = DateFormat.getDateTimeInstance({ style: "medium" });

    return Controller.extend("mdm.portal.controller.ValueTableDetail", Object.assign({}, ValueListEditHelper, {

        // ── Lifecycle ────────────────────────────────────────────────
        onInit: function () {
            this._oViewModel = new JSONModel({
                busy        : false,
                isNew       : false,
                isDirty     : false,
                selectedTab : "general",
                usageCount  : "0",
                entriesCount: "0",
                entriesInfo : "",
                editMode    : false,
                canEditEntries: false
            });
            this.getView().setModel(this._oViewModel, "view");

            // Usage list held in a JSON model (loaded on demand)
            this.getView().setModel(new JSONModel({ items: [] }), "usage");
            // Read-only rows from the Value List Upload page, matched on the
            // Backend Table (source_table) of this value table.
            this.getView().setModel(new JSONModel({ items: [] }), "entries");
            // Tables already uploaded on the Value List Upload page — offered
            // in the Backend Table dropdown (typing any other name still works).
            this.getView().setModel(new JSONModel({ items: [] }), "uploaded");
            // Fields of the Field Configuration that use this value table, mapped to its
            // input parameters (1st / 2nd / 3rd input field) and output columns (1st = key, 2nd = description)
            this.getView().setModel(new JSONModel(this._emptyMapping()), "map");

            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("valueTableDetail").attachPatternMatched(this._onRouteMatched, this);
        },

        // ── Route matched ────────────────────────────────────────────
        _onRouteMatched: function (oEvent) {
            var sRaw = decodeURIComponent(oEvent.getParameter("arguments").valueTableId);
            var sId = (sRaw === "NEW") ? sRaw : sRaw.toUpperCase();

            this._oViewModel.setProperty("/isDirty", false);
            this._oViewModel.setProperty("/selectedTab", "general");
            this.byId("detailTabs").setSelectedKey("general");
            this.getView().getModel("usage").setProperty("/items", []);
            this._oViewModel.setProperty("/usageCount", "0");
            this.getView().getModel("entries").setProperty("/items", []);
            this._oViewModel.setProperty("/editMode", false);
            this._oViewModel.setProperty("/entriesCount", "0");

            this._loadUploadedTables();

            if (sId === "NEW") {
                this._createNew();
                // Opened from the Value List Upload page ("Create Value Table"):
                // start the new value table from that uploaded table.
                var oQuery = oEvent.getParameter("arguments")["?query"] || {};
                var sTable = (oQuery.sourceTable || "").trim().toUpperCase();
                if (sTable) {
                    var oCtx = this.getView().getBindingContext();
                    if (oCtx) {
                        oCtx.setProperty("source_table", sTable);
                        oCtx.setProperty("technical_name", sTable);
                    }
                    this.byId("inTechnicalName").setValue(sTable);
                    this._oViewModel.setProperty("/isDirty", true);
                    this._loadEntries();
                }
            } else {
                this._bindValueTable(sId);
            }
        },

        // ── Uploaded tables for the Backend Table dropdown ──────────
        _loadUploadedTables: function () {
            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/ValueListSummary", null, [new Sorter("table_name")], [], {
                $select: "table_name,row_count"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                this.getView().getModel("uploaded").setProperty("/items", aCtx.map(function (c) {
                    return { table_name: c.getProperty("table_name"), row_count: c.getProperty("row_count") };
                }));
            }.bind(this)).catch(function () {
                // the dropdown is only a convenience — typing a name still works
            });
        },

        onSourceTableChange: function () {
            this._oViewModel.setProperty("/isDirty", true);
            this._loadEntries();
        },

        // ── Bind existing ────────────────────────────────────────────
        _bindValueTable: function (sId) {
            this._oViewModel.setProperty("/isNew", false);
            this._oViewModel.setProperty("/busy",  true);

            var sPath = "/ValueTables('" + sId + "')";
            this.getView().bindObject({
                path      : sPath,
                parameters: {
                    $select: "value_table_id,technical_name,description,source_table,input_1,input_2,input_3," +
                             "output_key_1,output_desc1,output_key_2,output_desc2,status",
                    $$updateGroupId: "valueTableUpdate"
                },
                events: {
                    dataReceived: function (oEvt) {
                        this._oViewModel.setProperty("/busy", false);

                        var oError = oEvt.getParameter("error");
                        if (oError) {
                            MessageBox.error("Could not load value table: " + (oError.message || "Unknown error"));
                            return;
                        }

                        var oCtx = this.getView().getBindingContext();
                        if (!oCtx) {
                            MessageToast.show("Value table not found");
                            this.onNavBack();
                            return;
                        }
                        oCtx.requestObject().then(function (oData) {
                            if (oData) { this._refreshHeader(oData); }
                            // Load usage count eagerly, right when the record loads
                            // — not lazily on tab-select.
                            this._loadUsage();
                            this._loadEntries();
                        }.bind(this));
                    }.bind(this)
                }
            });
        },

        // ── Create new ───────────────────────────────────────────────
        _createNew: function () {
            this._oViewModel.setProperty("/isNew", true);
            this._oViewModel.setProperty("/busy",  false);

            // Detach from the value table that was open before. While that
            // element binding is still on the view it keeps feeding the old
            // record into every field, so a "new" value table opened with the
            // previous one's data.
            this.getView().unbindObject();
            // Drop a half-created record left over from an earlier visit.
            if (this._oCreateContext && this._oCreateContext.isTransient &&
                this._oCreateContext.isTransient()) {
                try { this._oCreateContext.delete("$direct"); } catch (e) { /* ignore */ }
            }
            this._oCreateContext = null;

            var oModel = this.getOwnerComponent().getModel();
            // Bind list to the SAME update group submitBatch uses
            var oListBinding = oModel.bindList("/ValueTables", null, [], [], {
                $$updateGroupId: "valueTableUpdate"
            });
            var oContext = oListBinding.create({
                technical_name: "",
                description   : "",
                source_table  : "",
                input_1       : "",
                input_2       : "",
                input_3       : "",
                output_key_1  : "",
                output_desc1  : "",
                output_key_2  : "",
                output_desc2  : "",
                status        : "ACTIVE"
            });
            this._oCreateListBinding = oListBinding;
            this._oCreateContext = oContext;
            this.getView().setBindingContext(oContext);
            this._refreshHeader({ value_table_id: "", description: "", status: "ACTIVE" });
        },

        // ── Header refresh ────────────────────────────────────────────
        _refreshHeader: function (oData) {
            var sId   = oData.value_table_id || "";
            var sDesc = oData.description || "";
            var sTitle = sId ? (sId + (sDesc ? " — " + sDesc : "")) : "New Value Table";

            var oTitle = this.byId("pageTitle");
            if (oTitle) { oTitle.setText(sTitle); }

            var oBreadcrumb = this.byId("pageBreadcrumb");
            if (oBreadcrumb) {
                oBreadcrumb.setCurrentLocationText(sId || "New Value Table");
            }

            var bActive = oData.status === "ACTIVE";

            var oSubtitle = this.byId("pageSubtitle");
            if (oSubtitle) {
                oSubtitle.setText(
                    "Value table" + (oData.source_table ? " · source " + oData.source_table : "")
                );
            }
            var oAttrStatus = this.byId("attrStatus");
            if (oAttrStatus) {
                oAttrStatus.setText(bActive ? "Active" : "Inactive");
                oAttrStatus.setState(bActive ? "Success" : "Error");
            }
            var oAttrSource = this.byId("attrSource");
            if (oAttrSource) { oAttrSource.setText(oData.source_table || "—"); }

            // The Switch's state is normally driven by the expression binding
            // {= ${status} === 'ACTIVE'} in the view, but OData V4's automatic
            // $select detection doesn't reliably pick up properties that are
            // only referenced inside an expression binding, so on initial load
            // "status" can remain unfetched for this control specifically even
            // though it's already resolved here. Set it explicitly so the
            // switch is always correct regardless of that timing quirk.
            var oSwStatus = this.byId("swStatus");
            if (oSwStatus) { oSwStatus.setState(bActive); }
        },

        // ── Dirty flag ───────────────────────────────────────────────
        onFieldChange: function () {
            this._oViewModel.setProperty("/isDirty", true);
        },

        onStatusChange: function (oEvent) {
            // Write the new status straight into the bound context so the
            // (read-only) expression binding stays in sync and the value is
            // actually part of the pending changes when Save runs.
            var bOn  = oEvent.getParameter("state");
            var oCtx = this.getView().getBindingContext();
            if (oCtx) {
                oCtx.setProperty("status", bOn ? "ACTIVE" : "INACTIVE");
            }
            this._oViewModel.setProperty("/isDirty", true);
        },

        // ── Tab select ───────────────────────────────────────────────
        onTabSelect: function (oEvent) {
            var sKey = oEvent.getParameter("key");
            this._oViewModel.setProperty("/selectedTab", sKey);
            if (sKey === "usage")     { this._loadUsage(); }
            if (sKey === "entries")   { this._loadEntries(); }
            if (sKey === "changelog") { this._loadChangeLog(); }
        },

        // ── Usage tab ────────────────────────────────────────────────
        _loadUsage: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sId = oCtx.getProperty("value_table_id");
            if (!sId) { return; }

            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/FieldMasters", null, [new Sorter("field_id")], [
                new Filter("value_table_value_table_id", FilterOperator.EQ, sId)
            ], {
                $select: "field_id,description,display_type,active,main_group_group_id,sub_group_group_id,value_table_value_table_id"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var aItems = aCtx.map(function (c) {
                    return {
                        field_id    : c.getProperty("field_id"),
                        description : c.getProperty("description"),
                        display_type: c.getProperty("display_type"),
                        main_group  : c.getProperty("main_group_group_id"),
                        sub_group   : c.getProperty("sub_group_group_id"),
                        active      : c.getProperty("active")
                    };
                });
                this.getView().getModel("usage").setProperty("/items", aItems);
                this._oViewModel.setProperty("/usageCount", String(aItems.length));
                this._loadMapping(aItems.map(function (o) { return o.field_id; }));
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load usage: " + e.message);
            });
        },

        // What the Field Configuration assigned on the Search Help tab of every field that uses
        // this value table: Nth input field -> input parameter N, 1st output -> Output Key,
        // 2nd output -> Output Description.
        _emptyMapping: function () {
            var mk = function (slot, col) { return { slot: slot, col: col, code: "", tech: "", desc: "", assigned: false }; };
            return {
                inRows : [mk("I1", "Input Field1"), mk("I2", "Input Field2"), mk("I3", "Input Field3")],
                outRows: [mk("Key", "OutputField1"), mk("Description", "OutputField2")]
            };
        },

        _loadMapping: function (aFieldIds) {
            var oMap = this.getView().getModel("map");
            var oData = this._emptyMapping();
            oMap.setData(oData);
            if (!aFieldIds.length) { return; }
            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/FieldSearchHelpParams", null, [new Sorter("sequence")],
                [new Filter({ filters: aFieldIds.map(function (f) { return new Filter("field_field_id", FilterOperator.EQ, f); }), and: false })],
                { $$groupId: "$direct" }
            ).requestContexts(0, 500).then(function (aCtx) {
                var aHit = [];
                aCtx.forEach(function (c) {
                    var iSeq = c.getProperty("sequence") || 0;
                    var aRows = c.getProperty("direction") === "IN" ? oData.inRows : oData.outRows;
                    var o = aRows[iSeq - 1];
                    if (!o) { return; }
                    var sAs = c.getProperty("assigned_field"), sFid = c.getProperty("field_field_id");
                    o._a = o._a || [];
                    o._a.push({ as: sAs, tech: c.getProperty("technical_name") || sAs, fid: sFid });
                    aHit.push(sAs);
                });
                // name the field only when several fields map different things to the same slot
                oData.inRows.concat(oData.outRows).forEach(function (o) {
                    if (!o._a) { return; }
                    var bMany = o._a.some(function (x) { return x.fid !== o._a[0].fid; });
                    o.tech = o._a.map(function (x) { return x.tech + (bMany ? " (" + x.fid + ")" : ""); }).join(", ");
                    o.assigned = true;
                });
                oMap.refresh(true);
                if (!aHit.length) { return; }
                // Field ID and description of every mapped field
                return oModel.bindList("/FieldMasters", null, null,
                    [new Filter({ filters: aHit.map(function (f) { return new Filter("field_id", FilterOperator.EQ, f); }), and: false })],
                    { $$groupId: "$direct", $select: "field_id,description" }
                ).requestContexts(0, 100).then(function (aF) {
                    var mInfo = {};
                    aF.forEach(function (c) { mInfo[c.getProperty("field_id")] = { code: c.getProperty("field_id"), desc: c.getProperty("description") }; });
                    oData.inRows.concat(oData.outRows).forEach(function (o) {
                        if (!o._a) { return; }
                        o.code = o._a.map(function (x) { return (mInfo[x.as] || {}).code || "—"; }).join(", ");
                        o.desc = o._a.map(function (x) { return (mInfo[x.as] || {}).desc || "—"; }).join(", ");
                    });
                    oMap.refresh(true);
                });
            }).catch(function () { /* the mapping is informational only */ });
        },

        onUsageRowPress: function (oEvent) {
            var sFieldId = oEvent.getSource().getBindingContext("usage").getProperty("field_id");
            this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", {
                fieldId: encodeURIComponent(sFieldId.toLowerCase())
            });
        },

        onUsageLinkPress: function (oEvent) {
            var sFieldId = oEvent.getSource().getBindingContext("usage").getProperty("field_id");
            this.getOwnerComponent().getRouter().navTo("fieldMasterDetail", {
                fieldId: encodeURIComponent(sFieldId.toLowerCase())
            });
        },

        // ── Change log tab ───────────────────────────────────────────
        _loadChangeLog: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) { return; }
            var sId = oCtx.getProperty("value_table_id");
            if (!sId) { return; }

            var oTable   = this.byId("logTable");
            var oBinding = oTable.getBinding("items");
            if (!oBinding) { return; }
            oBinding.filter([
                new Filter("entity_name", FilterOperator.EQ, "ValueTable"),
                new Filter("entity_key",  FilterOperator.EQ, sId)
            ]);
            oBinding.resume();
        },

        // ── Save ─────────────────────────────────────────────────────
        onSave: function () {
            var sTechName   = this.byId("inTechnicalName").getValue().trim().toUpperCase();
            var sDesc       = this.byId("inDescription").getValue().trim();
            var sSource     = this.byId("inSourceTable").getValue().trim();

            // Validation. "/" is used by SAP namespaces, "()" by an existing name.
            var oCtx = this.getView().getBindingContext();
            if (!sTechName) {
                MessageBox.error("Technical Name is required.");
                return;
            }
            if (!/^[A-Z0-9_\/()]+$/.test(sTechName)) {
                MessageBox.error("Technical Name can only contain letters, numbers, underscores, slashes and brackets.");
                return;
            }
            if (!sDesc) {
                MessageBox.error("Description is required.");
                return;
            }
            if (!sSource) {
                MessageBox.error("Source Table is required.");
                return;
            }
            this._oViewModel.setProperty("/busy", true);

            var bIsNew = this._oViewModel.getProperty("/isNew");
            TechnicalName.exists(this.getOwnerComponent().getModel(), "ValueTables", sTechName,
                "value_table_id", oCtx && oCtx.getProperty("value_table_id")
            ).then(function (bExists) {
                if (bExists) {
                    throw new Error("Technical Name \"" + sTechName + "\" already exists.");
                }
                this._submitValueTable(bIsNew, sTechName);
            }.bind(this)).catch(function (oErr) {
                this._oViewModel.setProperty("/busy", false);
                MessageBox.error("Save failed: " + ((oErr && oErr.message) || "Unknown error"));
            }.bind(this));
        },

        _submitValueTable: function (bIsNew, sTechName) {
            var oCtx = this.getView().getBindingContext();

            if (oCtx) {
                // description, source_table, input_* and output_* are two-way
                // bound, so they are already pending. value_table_id is
                // generated by the server on create.
                if (oCtx.getProperty("technical_name") !== sTechName) {
                    oCtx.setProperty("technical_name", sTechName);
                }
                // status comes from the Switch (not directly bound to a string)
                oCtx.setProperty("status",
                    this.byId("swStatus").getState() ? "ACTIVE" : "INACTIVE");
            }

            var oModel = this.getOwnerComponent().getModel();
            oModel.submitBatch("valueTableUpdate")
                .then(function () {
                    if (bIsNew && oCtx && oCtx.created) {
                        // created() is undefined when the form is not bound to
                        // a newly created record (e.g. an old record was still
                        // attached) — never call .then on it blindly.
                        var pCreated = oCtx.created();
                        if (pCreated && typeof pCreated.then === "function") {
                            return pCreated.then(function () { return true; });
                        }
                        return true;
                    }
                    return false;
                })
                .then(function (bWasCreated) {
                    this._oViewModel.setProperty("/busy",    false);
                    this._oViewModel.setProperty("/isDirty", false);
                    MessageToast.show("Value table saved successfully.");

                    if (bWasCreated) {
                        // Delay slightly so the toast actually paints before the
                        // route change tears the page down.
                        this._oCreateListBinding = null;
                        setTimeout(this.onNavBack.bind(this), 300);
                    } else if (oCtx) {
                        oCtx.requestObject().then(function (oData) {
                            if (oData) { this._refreshHeader(oData); }
                        }.bind(this));
                    }
                }.bind(this))
                .catch(function (oErr) {
                    this._oViewModel.setProperty("/busy", false);
                    var sMsg = oErr && oErr.message ? oErr.message : "Unknown error";
                    MessageBox.error("Save failed: " + sMsg);
                }.bind(this));
        },

        // ── Cancel ───────────────────────────────────────────────────
        onCancel: function () {
            var fnGoBack = function () {
                this.getOwnerComponent().getModel().resetChanges("valueTableUpdate");
                this._oViewModel.setProperty("/isDirty", false);
                this.onNavBack();
            }.bind(this);

            if (this._oViewModel.getProperty("/isDirty")) {
                MessageBox.confirm("Discard unsaved changes?", {
                    onClose: function (sAction) {
                        if (sAction === MessageBox.Action.OK) { fnGoBack(); }
                    }
                });
            } else {
                fnGoBack();
            }
        },

        // ── Copy ─────────────────────────────────────────────────────
        onCopy: function () {
            var oCtx = this.getView().getBindingContext();
            if (!oCtx) {
                MessageToast.show("No value table selected to copy.");
                return;
            }
            this.getOwnerComponent().getModel().resetChanges("valueTableUpdate");
            oCtx.requestObject().then(function (oData) {
                var oModel = this.getOwnerComponent().getModel();
                var oListBinding = oModel.bindList("/ValueTables", null, [], [], {
                    $$updateGroupId: "valueTableUpdate"
                });
                var oNewCtx = oListBinding.create({
                    technical_name: "",
                    description   : oData.description + " (Copy)",
                    source_table  : oData.source_table,
                    input_1       : oData.input_1,
                    input_2       : oData.input_2,
                    input_3       : oData.input_3,
                    output_key_1  : oData.output_key_1,
                    output_desc1  : oData.output_desc1,
                    output_key_2  : oData.output_key_2,
                    output_desc2  : oData.output_desc2,
                    status        : "INACTIVE"
                });
                this._oCreateListBinding = oListBinding;
                // Unbind the source record's object binding (set by the _bind* view
                // binding) before switching context; an object binding overrides
                // setBindingContext, otherwise the copy never appears.
                this.getView().unbindObject();
                this.getView().setBindingContext(oNewCtx);
                this._oViewModel.setProperty("/isNew",   true);
                this._oViewModel.setProperty("/isDirty", true);

                this._refreshHeader({
                    value_table_id: "",
                    description   : oData.description + " (Copy)",
                    source_table  : oData.source_table,
                    status        : "INACTIVE"
                });

                this.byId("detailTabs").setSelectedKey("general");
                MessageToast.show("Value table copied — enter a new Technical Name and press Save.");
            }.bind(this));
        },

        // ── Value List Data tab (read-only) ──────────────────────────
        // Shows the uploaded rows whose Table equals this value table's
        // Backend Table. The data itself is loaded on the Value List Upload page.
        // Supplies what the shared inline-edit helper needs.
        _vlCtx: function () {
            var oInput = this.byId("inSourceTable");
            return {
                model: this.getView().getModel("entries"), modelName: "entries",
                table: ((oInput && oInput.getValue()) || "").trim().toUpperCase(),
                reload: this._loadEntries.bind(this)
            };
        },

        _loadEntries: function () {
            var oInput = this.byId("inSourceTable");
            var sSource = ((oInput && oInput.getValue()) || "").trim().toUpperCase();
            var oEntries = this.getView().getModel("entries");
            this._oViewModel.setProperty("/canEditEntries", !!sSource);
            if (this._oViewModel.getProperty("/editMode")) { return Promise.resolve(); }   // don't overwrite edits

            if (!sSource) {
                oEntries.setProperty("/items", []);
                this._oViewModel.setProperty("/entriesCount", "0");
                this._oViewModel.setProperty("/entriesInfo", "Enter a Backend Table on the General tab to see its value list data.");
                return Promise.resolve();
            }
            var oModel = this.getOwnerComponent().getModel();
            return oModel.bindList("/ValueListEntries", null, [new Sorter("line_no")], [
                new Filter("table_name", FilterOperator.EQ, sSource)
            ], {
                $select: "line_no,area,field_value_1,field_value_2,field_value_3,field_value_4,field_value_5"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var aItems = aCtx.map(function (c) {
                    return {
                        line_no: c.getProperty("line_no"),
                        area: c.getProperty("area") || "",
                        field_value_1: c.getProperty("field_value_1") || "",
                        field_value_2: c.getProperty("field_value_2") || "",
                        field_value_3: c.getProperty("field_value_3") || "",
                        field_value_4: c.getProperty("field_value_4") || "",
                        field_value_5: c.getProperty("field_value_5") || ""
                    };
                });
                oEntries.setProperty("/items", aItems);
                this._oViewModel.setProperty("/entriesCount", String(aItems.length));
                this._oViewModel.setProperty("/entriesInfo", "");   // the table's own "no data" text covers the empty case
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load value list data: " + (e.message || "Unknown error"));
            });
        },

        _colLabel: function (sKey) {
            var m = { area: "Area", field_value_1: "Input Field1", field_value_2: "Input Field2",
                      field_value_3: "Input Field3", field_value_4: "OutputField1", field_value_5: "OutputField2" };
            return m[sKey] || sKey || "(not set)";
        },

        onEntriesSearch: function (oEvent) {
            var sQuery = (oEvent.getParameter("newValue") || "").trim();
            var oBinding = this.byId("entriesTable").getBinding("items");
            if (!oBinding) { return; }
            if (!sQuery) { oBinding.filter([]); return; }
            var aFields = ["area", "field_value_1", "field_value_2", "field_value_3", "field_value_4", "field_value_5"];
            oBinding.filter(new Filter({
                filters: aFields.map(function (f) { return new Filter(f, FilterOperator.Contains, sQuery); }),
                and: false
            }));
        },

        // Opens the Value List Upload page on this value table's Backend Table.
        onOpenUploadPage: function () {
            var sTable = (this.byId("inSourceTable").getValue() || "").trim().toUpperCase();
            var fnGo = function () {
                this.getOwnerComponent().getRouter().navTo("valueListUpload", { "?query": {
                    table: sTable || undefined,
                    vt: (this.byId("inId").getValue() || "").trim().toUpperCase() || undefined
                } });
            }.bind(this);
            if (this._oViewModel.getProperty("/isDirty")) {
                MessageBox.confirm("You have unsaved changes on this value table. Leave without saving?", {
                    actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
                    onClose: function (sAction) { if (sAction === MessageBox.Action.OK) { fnGo(); } }
                });
                return;
            }
            fnGo();
        },

        // ── Test Query ───────────────────────────────────────────────
        onTestQuery: function () {
            var sSource     = this.byId("inSourceTable").getValue().trim();
            var sOutputKey  = "field_value_4";
            var sOutputDesc = "field_value_5";

            if (!sSource) {
                MessageBox.warning("Enter a Backend Table before testing the query.");
                return;
            }
            // In a real system this would call a backend action to run a sample
            // query against sSource. Here we surface the would-be query for review.
            MessageBox.information(
                "Sample query prepared:\n\n" +
                "SELECT " + sOutputKey + " AS key, " + sOutputDesc + " AS text\n" +
                "FROM ValueListEntry\n" +
                "WHERE table_name = '" + sSource.toUpperCase() + "'\n\n" +
                "Key = " + this._colLabel(sOutputKey) + ", Description = " + this._colLabel(sOutputDesc) + ".",
                { title: "Test Query" }
            );
        },

        // ── Backend table value help ─────────────────────────────────
        // Lists the tables that have been uploaded on the Value List Upload
        // page, so the Backend Table always matches the uploaded Table name.
        onSourceTableValueHelp: function () {
            var oModel = this.getOwnerComponent().getModel();
            oModel.bindList("/ValueListSummary", null, [new Sorter("table_name")], [], {
                $select: "table_name,row_count"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                if (!aCtx.length) {
                    MessageToast.show("No tables uploaded yet \u2014 use Value List Upload first, or type the table name.");
                    return;
                }
                var aItems = aCtx.map(function (c) {
                    return { table_name: c.getProperty("table_name"), row_count: c.getProperty("row_count") };
                });
                sap.ui.require(["sap/m/SelectDialog", "sap/m/StandardListItem"], function (SelectDialog, StandardListItem) {
                    var oDialog = new SelectDialog({
                        title: "Select Backend Table",
                        items: {
                            path: "vh>/items",
                            template: new StandardListItem({
                                title: "{vh>table_name}",
                                description: "{vh>row_count} uploaded row(s)"
                            })
                        },
                        search: function (oEvt) {
                            var sVal = oEvt.getParameter("value");
                            oEvt.getSource().getBinding("items").filter(
                                sVal ? [new Filter("table_name", FilterOperator.Contains, sVal.toUpperCase())] : []);
                        },
                        confirm: function (oEvt) {
                            var oItem = oEvt.getParameter("selectedItem");
                            if (!oItem) { return; }
                            this.byId("inSourceTable").setValue(oItem.getTitle());
                            this._oViewModel.setProperty("/isDirty", true);
                            this._loadEntries();
                        }.bind(this),
                        cancel: function () { },
                        afterClose: function () { oDialog.destroy(); }
                    });
                    oDialog.setModel(new JSONModel({ items: aItems }), "vh");
                    this.getView().addDependent(oDialog);
                    oDialog.open();
                }.bind(this));
            }.bind(this)).catch(function (e) {
                MessageBox.error("Could not load uploaded tables: " + (e.message || "Unknown error"));
            });
        },

        // ── Navigation ───────────────────────────────────────────────
        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("valueTables");
        }
    }));
});