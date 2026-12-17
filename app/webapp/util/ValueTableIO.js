sap.ui.define([
    "sap/m/MessageBox",
    "sap/ui/dom/includeScript",
    "sap/m/Dialog", "sap/m/Button", "sap/m/Text", "sap/m/Label", "sap/m/VBox",
    "sap/m/RadioButtonGroup", "sap/m/RadioButton"
], function (MessageBox, includeScript, Dialog, Button, Text, Label, VBox, RadioButtonGroup, RadioButton) {
    "use strict";

    // Excel / CSV handling shared by the Value Tables list (upload for any table)
    // and the Value Table detail (upload for one table).
    // Sheet layout: Value Table | Field1 | Field2 | Field3 | Field4 | Field5 | Text | Active
    var NO = ["no", "false", "0", "n", "inactive", "off"];

    var ValueTableIO = {

        // SheetJS is loaded on demand
        loadXlsx: function () {
            if (window.XLSX) { return Promise.resolve(window.XLSX); }
            var sUrl = sap.ui.require.toUrl("mdm/portal/lib/xlsx.full.min.js");
            return new Promise(function (resolve, reject) {
                var oRes = includeScript(sUrl, "mdm-xlsx-lib", resolve, reject);
                if (oRes && typeof oRes.then === "function") { oRes.then(resolve, reject); }
            }).then(function () {
                if (!window.XLSX) { throw new Error("Excel library could not be loaded."); }
                return window.XLSX;
            });
        },

        // vt = { id, names: [f1..f4 technical names], rows: [[..]] } (optional); without it a generic template
        downloadTemplate: function (vt) {
            return this.loadXlsx().then(function (X) {
                var names = (vt && vt.names) || [];
                var head = ["Value Table"];
                for (var i = 0; i < 5; i++) {
                    head.push("Field" + (i + 1) + (names[i] ? " (" + names[i] + ")" : ""));
                }
                head.push("Text", "Active");
                var aoa = [head];
                if (vt && vt.id) {
                    aoa.push([vt.id, "", "", "", "", "", "", "Yes"]);
                } else {
                    aoa.push(["SALES_AREA", "1000", "10", "00", "1000", "", "Colombo · Direct · Common", "Yes"]);
                    aoa.push(["SALES_AREA", "1000", "20", "00", "1000", "", "Colombo · Distributor · Common", "Yes"]);
                    aoa.push(["ACC_GROUP", "Z001", "", "", "", "", "Domestic customers", "Yes"]);
                }
                var ws = X.utils.aoa_to_sheet(aoa);
                ws["!cols"] = [{ wch: 16 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 38 }, { wch: 8 }];
                var wb = X.utils.book_new();
                X.utils.book_append_sheet(wb, ws, "Values");
                X.writeFile(wb, (vt && vt.id ? vt.id + "_Values" : "ValueTable_Upload_Template") + ".xlsx");
            });
        },

        // Downloads existing entries in the upload layout: vt = {id, names}, aEntries = [{field1..4, text, is_active}]
        downloadValues: function (vt, aEntries) {
            return this.loadXlsx().then(function (X) {
                var names = vt.names || [];
                var head = ["Value Table"];
                for (var i = 0; i < 5; i++) { head.push("Field" + (i + 1) + (names[i] ? " (" + names[i] + ")" : "")); }
                head.push("Text", "Active");
                var aoa = [head].concat(aEntries.map(function (e) {
                    return [vt.id, e.field1 || "", e.field2 || "", e.field3 || "", e.field4 || "", e.field5 || "", e.text || "", e.is_active ? "Yes" : "No"];
                }));
                var ws = X.utils.aoa_to_sheet(aoa);
                ws["!cols"] = [{ wch: 16 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 38 }, { wch: 8 }];
                var wb = X.utils.book_new();
                X.utils.book_append_sheet(wb, ws, "Values");
                X.writeFile(wb, vt.id + "_Values.xlsx");
            });
        },

        // ── Header level: one row per value table ─────────────────────
        // Sheet layout: ID | Description | Backend table | Field1..Field5 | Source
        downloadHeaderTemplate: function () {
            return this.loadXlsx().then(function (X) {
                var aoa = [
                    ["ID", "Description", "Backend table", "Field1", "Field2", "Field3", "Field4", "Field5", "Source"],
                    ["BT0014", "Countries", "T005", "LAND1", "LANDX", "", "", "", ""],
                    ["BT0012", "House banks", "T012", "BUKRS", "BANKS", "HBKID", "", "", ""]
                ];
                var ws = X.utils.aoa_to_sheet(aoa);
                ws["!cols"] = [{ wch: 12 }, { wch: 30 }, { wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 10 }];
                var wb = X.utils.book_new();
                X.utils.book_append_sheet(wb, ws, "Value_Table_Header");
                X.writeFile(wb, "ValueTable_Header_Template.xlsx");
            });
        },

        // ── Combined file: header and values together ─────────────────
        // Columns: Backend table | Description | Field1-5 tech name | Field1-5 value | Text  (no status: new values are active)
        // Rows of one value table are grouped by Backend table + Description on the server.
        parseCombinedFile: function (oFile) {
            return this.loadXlsx().then(function (X) {
                return new Promise(function (resolve, reject) {
                    var oReader = new FileReader();
                    oReader.onerror = function () { reject(new Error("The file could not be read.")); };
                    oReader.onload = function (e) {
                        try {
                            var wb = X.read(e.target.result, { type: "array" });
                            var aoa = null;
                            for (var k = 0; k < wb.SheetNames.length && !aoa; k++) {
                                var a = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[k]], { header: 1, raw: false, defval: "", blankrows: false });
                                if (a.length && a[0].some(function (h) { return /backend|sap\s*reference/i.test(String(h)); })) { aoa = a; }
                            }
                            if (!aoa) { throw new Error("No sheet with a \"SAP Reference Table\" column found. Use the template (Download Template)."); }
                            resolve(ValueTableIO._combinedRows(aoa));
                        } catch (ex) { reject(ex); }
                    };
                    oReader.readAsArrayBuffer(oFile);
                });
            });
        },

        _combinedRows: function (aoa) {
            var col = { backend: -1, desc: -1, n: [-1, -1, -1, -1, -1], d: [-1, -1, -1, -1, -1], v: [-1, -1, -1, -1, -1], text: -1, active: -1 };
            aoa[0].forEach(function (h, i) {
                var s = String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                var m = /^field([1-5])(tech|technical)?name$/.exec(s) || /^field([1-5])tech$/.exec(s);
                var mv = /^field([1-5])value$/.exec(s);
                var md = /^field([1-5])(desc|description)$/.exec(s);
                if (md) { col.d[+md[1] - 1] = i; }
                else if (m) { col.n[+m[1] - 1] = i; }
                else if (mv) { col.v[+mv[1] - 1] = i; }
                else if (/^backendtable$|^backend$|^sapreferencetable$/.test(s)) { col.backend = i; }
                else if (/^description$/.test(s)) { col.desc = i; }
                else if (/^text$/.test(s)) { col.text = i; }
                else if (/^(active|isactive)$/.test(s)) { col.active = i; }
            });
            if (col.backend < 0 || col.desc < 0 || col.v[0] < 0) {
                throw new Error("Columns \"SAP Reference Table\", \"Description\" and \"Field1 value\" are required. Use the template (Download Template).");
            }
            var cell = function (r, i) { return i < 0 || r[i] === undefined || r[i] === null ? "" : String(r[i]).trim(); };
            var aOut = []; var prev = null;
            aoa.slice(1).forEach(function (r, idx) {
                var o = {
                    backend_table: cell(r, col.backend).split(/\s*[\r\n]+\s*/).filter(Boolean).join(" + "),
                    description: cell(r, col.desc),
                    name1: cell(r, col.n[0]), name2: cell(r, col.n[1]), name3: cell(r, col.n[2]), name4: cell(r, col.n[3]), name5: cell(r, col.n[4]),
                    desc1: cell(r, col.d[0]), desc2: cell(r, col.d[1]), desc3: cell(r, col.d[2]), desc4: cell(r, col.d[3]), desc5: cell(r, col.d[4]),
                    field1: cell(r, col.v[0]), field2: cell(r, col.v[1]), field3: cell(r, col.v[2]), field4: cell(r, col.v[3]), field5: cell(r, col.v[4]),
                    text: cell(r, col.text), _sheetRow: idx + 2
                };
                var bAny = o.backend_table || o.description;
                if (!bAny && !o.name1 && !o.field1 && !o.field2 && !o.field3 && !o.field4 && !o.field5 && !o.text) { return; }   // blank line
                // a row without backend table and description continues the value table above
                if (!bAny && prev) {
                    o.backend_table = prev.backend_table; o.description = prev.description;
                    ["name1", "name2", "name3", "name4", "name5", "desc1", "desc2", "desc3", "desc4", "desc5"].forEach(function (k) { if (!o[k]) { o[k] = prev[k]; } });
                }
                // no status column: an "Active" column in an older file is ignored, new values are active
                prev = o;
                aOut.push(o);
            });
            if (!aOut.length) { throw new Error("The file contains no rows."); }
            return aOut;
        },

        // Column order of the combined file (upload, template and download)
        _combinedHead: ["SAP Reference Table", "Description", "Field1 name", "Field1 description", "Field2 name", "Field2 description",
            "Field3 name", "Field3 description", "Field4 name", "Field4 description", "Field5 name", "Field5 description",
            "Field1 value", "Field2 value", "Field3 value", "Field4 value", "Field5 value", "Text"],

        _writeCombined: function (aoa, sFile) {
            return this.loadXlsx().then(function (X) {
                var ws = X.utils.aoa_to_sheet(aoa);
                ws["!cols"] = [{ wch: 18 }, { wch: 34 }, { wch: 14 }, { wch: 26 }, { wch: 14 }, { wch: 26 }, { wch: 14 }, { wch: 26 },
                    { wch: 14 }, { wch: 26 }, { wch: 14 }, { wch: 26 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 38 }];
                var wb = X.utils.book_new();
                X.utils.book_append_sheet(wb, ws, "Value_Tables");
                X.writeFile(wb, sFile);
            });
        },

        downloadCombinedTemplate: function () {
            return this._writeCombined([this._combinedHead,
                ["TVTA + TVKO", "Sales areas", "VKORG", "Sales organisation", "VTWEG", "Distribution channel", "SPART", "Division", "", "", "", "", "1000", "10", "00", "", "", "Colombo · Direct · Common"],
                ["TVTA + TVKO", "Sales areas", "VKORG", "Sales organisation", "VTWEG", "Distribution channel", "SPART", "Division", "", "", "", "", "1000", "20", "00", "", "", "Colombo · Distributor · Common"]
            ], "Value_Table_Upload_Template.xlsx");
        },

        // all value tables and their values in the upload layout
        downloadCombined: function (oModel, aIds) {
            var that = this;
            var get = function (sPath, aSel, aSort) {
                return oModel.bindList(sPath, null, aSort || [], [], { $select: aSel.join(",") }).requestContexts(0, 200000)
                    .then(function (a) { return a.map(function (c) { return c.getObject(); }); });
            };
            return Promise.all([
                get("/ValueTables", ["value_table_id", "description", "backend_table",
                    "field1_tech_name", "field2_tech_name", "field3_tech_name", "field4_tech_name", "field5_tech_name",
                    "field1_desc", "field2_desc", "field3_desc", "field4_desc", "field5_desc"]),
                get("/ValueTableEntries", ["value_table_value_table_id", "field1", "field2", "field3", "field4", "field5", "text"])
            ]).then(function (a) {
                var aVt = a[0], mE = {};
                if (aIds && aIds.length) { aVt = aVt.filter(function (v) { return aIds.indexOf(v.value_table_id) >= 0; }); }
                a[1].forEach(function (e) { (mE[e.value_table_value_table_id] = mE[e.value_table_value_table_id] || []).push(e); });
                aVt.sort(function (x, y) { return String(x.value_table_id).localeCompare(String(y.value_table_id)); });
                var aoa = [that._combinedHead];
                aVt.forEach(function (v) {
                    var h = [v.backend_table || "", v.description || ""];
                    for (var k = 1; k <= 5; k++) { h.push(v["field" + k + "_tech_name"] || "", v["field" + k + "_desc"] || ""); }
                    var aE = mE[v.value_table_id] || [];
                    if (!aE.length) { aoa.push(h.concat(["", "", "", "", "", ""])); }
                    aE.forEach(function (e) {
                        aoa.push(h.concat([e.field1 || "", e.field2 || "", e.field3 || "", e.field4 || "", e.field5 || "", e.text || ""]));
                    });
                });
                var d = new Date(), p2 = function (n) { return (n < 10 ? "0" : "") + n; };
                return that._writeCombined(aoa, "Reference_Data_Download_" + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + ".xlsx");
            });
        },

        // Every Excel upload: existing records are updated and keep their ID, new ones are added,
        // nothing that is missing in the file is changed or deleted.
        // Every Excel upload: the type is chosen in the Upload menu before the file dialog opens
        // (pickFile), and confirmed here once the file is read:
        //  - Delta: existing records are updated where the file has another value, new ones are
        //    added; empty cells and records that are not in the file stay as they are.
        //  - Full: existing records are rewritten with the file and keep their ID, new ones are
        //    added, and what is not in the file is deleted (sFull says what exactly).
        // fnGo(bFull) gets true for Full Upload.
        DELTA_RULE: "Existing records are updated where the file has another value and keep their ID, new ones are added. " +
            "Empty cells and records that are not in the file stay as they are.",
        FULL_RULE: "Existing records are rewritten with the file and keep their ID, new ones are added. ",
        confirmRows: function (sTitle, sFound, fnGo, sFull) {
            var bFull = !!ValueTableIO._bFull;
            ValueTableIO._bFull = false;
            if (!bFull) {
                MessageBox.confirm(sFound + "\n\nDelta Upload: " + ValueTableIO.DELTA_RULE + "\n\nContinue?", {
                    title: sTitle + " - Delta Upload", emphasizedAction: MessageBox.Action.OK,
                    actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
                    onClose: function (sAct) { if (sAct === MessageBox.Action.OK) { fnGo(false); } }
                });
                return;
            }
            MessageBox.warning(sFound + "\n\nFull Upload: " + ValueTableIO.FULL_RULE + (sFull || "Records that are not in the file are deleted.") +
                "\n\nRecords that are still in use are not deleted; they are listed in the result. If the file has errors, nothing is deleted." +
                "\n\nContinue?", {
                title: sTitle + " - Full Upload", emphasizedAction: MessageBox.Action.CANCEL,
                actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
                onClose: function (sAct) { if (sAct === MessageBox.Action.OK) { fnGo(true); } }
            });
        },

        // Full Upload result: the records that were not deleted because they are in use
        keptDetails: function (oRes) {
            var a = (oRes && oRes.kept) || [];
            if (!a.length) { return ""; }
            var esc = function (s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); };
            var aShow = a.slice(0, 40).map(esc);
            return "Not in the file, but not deleted because they are in use:<br>" + aShow.join("<br>") +
                (a.length > aShow.length ? "<br>… and " + (a.length - aShow.length) + " more" : "");
        },
        showSuccess: function (oRes, sTitle) {
            var s = ValueTableIO.keptDetails(oRes);
            MessageBox.success(oRes.message, s ? { title: sTitle, details: s, styleClass: "sapUiSizeCompact" } : { title: sTitle });
        },

        confirmCombinedUpload: function (aRows, fnGo) {
            var m = {}; var iVals = 0;
            aRows.forEach(function (r) {
                m[(r.backend_table + "|" + r.description).toLowerCase()] = true;
                if (r.field1 || r.field2 || r.field3 || r.field4 || r.field5 || r.text) { iVals++; }
            });
            ValueTableIO.confirmRows("Upload Reference Data", Object.keys(m).length + " reference data table(s) and " + iVals + " value row(s) found in the file.", fnGo,
                "Reference data tables that are not in the file are deleted with their values, and the values of the tables in the file " +
                "that are not in the file are deleted. An empty Text cell clears the text. A table that a search help uses is kept.");
        },

        confirmSearchHelpUpload: function (aRows, fnGo) {
            var m = {};
            aRows.forEach(function (r) { m[(r.value_table + "|" + r.description).toLowerCase()] = true; });
            ValueTableIO.confirmRows("Upload Search Helps", Object.keys(m).length + " search help(s) and " + aRows.length + " field row(s) found in the file.", fnGo,
                "Search helps that are not in the file are deleted; a search help that a field uses is kept. " +
                "Empty Import / Export cells are No, an empty field description is the description of the reference data field.");
        },

        // Every Download that has an Upload next to it first asks what to download:
        //  - Template: an empty Excel file with the columns the upload reads
        //  - Data: the data itself, in the same layout (can be changed and uploaded again)
        // fnGo(bFormat) gets true for Template.
        askDownloadType: function (sTitle, sData, fnGo) {
            var sFormat = "An empty Excel file with the columns of the upload file. Fill it in and upload it.";
            var oRb = new RadioButtonGroup({ selected: 0, columns: 1, buttons: [
                new RadioButton({ text: "Template" }),
                new RadioButton({ text: "Data" })
            ] });
            var oHelp = new Text({ text: sFormat });
            oRb.attachSelect(function () { oHelp.setText(oRb.getSelectedIndex() === 1 ? sData : sFormat); });
            var oDlg = new Dialog({
                title: sTitle, contentWidth: "30rem",
                content: [new VBox({ items: [
                    new Label({ text: "Download", design: "Bold" }), oRb, oHelp.addStyleClass("sapUiTinyMarginBottom") ] }).addStyleClass("sapUiSmallMargin")],
                beginButton: new Button({ text: "Download", type: "Emphasized", icon: "sap-icon://download", press: function () {
                    var bFormat = oRb.getSelectedIndex() === 0;
                    oDlg.close();
                    fnGo(bFormat);
                } }),
                endButton: new Button({ text: "Cancel", press: function () { oDlg.close(); } }),
                afterClose: function () { oDlg.destroy(); }
            });
            oDlg.addStyleClass("sapUiSizeCompact");
            oDlg.open();
        },

        // Header row only, as an .xlsx file
        _writeFormat: function (aHead, aWidths, sSheet, sFile) {
            return this.loadXlsx().then(function (X) {
                var ws = X.utils.aoa_to_sheet([aHead]);
                ws["!cols"] = aWidths.map(function (w) { return { wch: w }; });
                var wb = X.utils.book_new();
                X.utils.book_append_sheet(wb, ws, sSheet);
                X.writeFile(wb, sFile);
            });
        },

        // upload format of the Reference Data list (header and values together)
        downloadCombinedFormat: function () {
            return this._writeFormat(this._combinedHead,
                [18, 34, 14, 26, 14, 26, 14, 26, 14, 26, 14, 26, 14, 14, 14, 14, 14, 38],
                "Value_Tables", "Reference_Data_Upload_Template.xlsx");
        },

        // upload format of the Search Helps list
        downloadSearchHelpFormat: function () {
            // template has no Active column: new search helps are created active
            return this._writeFormat(this._searchHelpHead.filter(function (h) { return h !== "Active"; }), [22, 34, 22, 9, 9],
                "Search_Helps", "Search_Help_Upload_Template.xlsx");
        },

        // upload format of the values of one reference data table; vt = { id, names }
        downloadValuesFormat: function (vt) {
            var names = (vt && vt.names) || [];
            var head = ["Value Table"];
            for (var i = 0; i < 5; i++) { head.push("Field" + (i + 1) + (names[i] ? " (" + names[i] + ")" : "")); }
            head.push("Text", "Active");
            var sId = vt && vt.id && vt.id !== "NEW" ? vt.id + "_" : "";
            return this._writeFormat(head, [16, 18, 18, 18, 18, 18, 38, 8], "Values", sId + "Values_Upload_Template.xlsx");
        },

        // Opens the browser's file dialog and hands the chosen File to fnFile.
        // bFull: the upload type chosen in the Upload menu (Delta Upload / Full Upload);
        // confirmRows confirms that type once the file is read.
        pickFile: function (fnFile, bFull) {
            ValueTableIO._bFull = !!bFull;
            var o = document.createElement("input");
            o.type = "file"; o.accept = ".xlsx,.xls,.csv"; o.style.display = "none";
            o.addEventListener("change", function () {
                var f = o.files && o.files[0];
                if (o.parentNode) { o.parentNode.removeChild(o); }
                if (f) { fnFile(f); }
            });
            document.body.appendChild(o);
            o.click();
        },

        // Large files are sent in chunks (a request has a size limit). Entries are merged,
        // so a value table that continues in the next chunk is simply updated again.
        // bFull: Full Upload - after all parts were saved without errors, the tables and values
        // that are not in the file are deleted (RemoveReferenceDataNotInFile)
        uploadCombined: function (oModel, aRows, fnProgress, bFull) {
            var CHUNK = 1500;
            var tab = function (r) { return (String(r.backend_table || "").trim() + "|" + String(r.description || "").trim()).toLowerCase(); };
            var mAll = {}; var aTables = [];
            aRows.forEach(function (r) {
                if (!mAll[tab(r)]) { mAll[tab(r)] = true; aTables.push({ backend_table: r.backend_table, description: r.description }); }
            });
            var oTot = { success: true, tablesCreated: 0, tablesUpdated: 0, tablesSkipped: 0, entriesCreated: 0, entriesUpdated: 0, entriesUnchanged: 0, errors: [] };
            var mBad = {}, mChanged = {};
            var send = function (iFrom) {
                if (iFrom >= aRows.length) { return Promise.resolve(); }
                var aPart = aRows.slice(iFrom, iFrom + CHUNK);
                if (fnProgress) { fnProgress(Math.min(iFrom + CHUNK, aRows.length), aRows.length); }
                var oOp = oModel.bindContext("/UploadValueTableCombined(...)");
                oOp.setParameter("fileTables", aTables);
                oOp.setParameter("mode", bFull ? "FULL" : "DELTA");
                oOp.setParameter("rows", aPart.map(function (r) {
                    return { backend_table: r.backend_table, description: r.description,
                             name1: r.name1, name2: r.name2, name3: r.name3, name4: r.name4, name5: r.name5,
                             desc1: r.desc1, desc2: r.desc2, desc3: r.desc3, desc4: r.desc4, desc5: r.desc5,
                             field1: r.field1, field2: r.field2, field3: r.field3, field4: r.field4, field5: r.field5,
                             text: r.text };
                }));
                return oOp.execute("$direct").then(function () {
                    var o = oOp.getBoundContext().getObject();
                    oTot.tablesCreated += o.tablesCreated || 0;
                    oTot.entriesCreated += o.entriesCreated || 0;
                    oTot.entriesUpdated += o.entriesUpdated || 0;
                    oTot.entriesUnchanged += o.entriesUnchanged || 0;
                    (o.changedRows || []).forEach(function (i) { mChanged[tab(aPart[i - 1])] = true; });
                    (o.errors || []).forEach(function (e) {
                        var r = aPart[e.row - 1];
                        if (r) { mBad[tab(r)] = true; }
                        oTot.errors.push({ row: iFrom + e.row, sheetRow: r ? r._sheetRow : iFrom + e.row, message: e.message });
                    });
                    return send(iFrom + CHUNK);
                }).catch(function (e) {
                    var sMsg = (e && e.message) || "Unknown error";
                    if (e && e.error && e.error.message) { sMsg = e.error.message; }
                    else if (e && e.cause && e.cause.message) { sMsg += " — " + e.cause.message; }
                    console.error("[MDM] Upload chunk failed (rows " + (iFrom + 1) + "-" + (iFrom + aPart.length) + "):", e);
                    throw new Error("Upload failed at rows " + (iFrom + 1) + "–" + (iFrom + aPart.length) + ": " + sMsg);
                });
            };
            return send(0).then(function () {
                var iAll = Object.keys(mAll).length;
                oTot.tablesSkipped = Object.keys(mBad).length;
                oTot.tablesUpdated = Math.max(0, Object.keys(mChanged).length - oTot.tablesCreated);
                var iSame = Math.max(0, iAll - oTot.tablesCreated - oTot.tablesUpdated - oTot.tablesSkipped);
                oTot.success = !oTot.errors.length;
                oTot.message = oTot.tablesCreated + " value table(s) created, " + oTot.tablesUpdated + " updated, " + iSame + " unchanged" +
                    (oTot.tablesSkipped ? ", " + oTot.tablesSkipped + " skipped because of errors" : "") + "; " +
                    oTot.entriesCreated + " value(s) created, " + oTot.entriesUpdated + " updated, " +
                    oTot.entriesUnchanged + " unchanged.";
                if (!bFull) { return oTot; }
                if (oTot.errors.length) {
                    oTot.message += " Full Upload: nothing was deleted because the file has errors.";
                    console.warn("[MDM] Full Upload: skipping delete step because of " + oTot.errors.length + " error(s):", oTot.errors.slice(0, 5));
                    return oTot;
                }
                console.info("[MDM] Full Upload: calling RemoveReferenceDataNotInFile with " + aRows.length + " rows");
                var oDel = oModel.bindContext("/RemoveReferenceDataNotInFile(...)");
                oDel.setParameter("rows", aRows.map(function (r) {
                    return { backend_table: r.backend_table, description: r.description,
                             field1: r.field1, field2: r.field2, field3: r.field3, field4: r.field4, field5: r.field5 };
                }));
                return oDel.execute("$direct").then(function () {
                    var o = oDel.getBoundContext().getObject();
                    oTot.message += " " + o.message;
                    oTot.kept = o.kept || [];
                    return oTot;
                });
            });
        },

        showCombinedResult: function (oRes) {
            var a = (oRes.errors || []).slice(0, 20).map(function (e) { return "Row " + e.sheetRow + ": " + e.message; });
            var iMore = (oRes.errors || []).length - a.length;
            if (oRes.success) { ValueTableIO.showSuccess(oRes, "Upload Reference Data"); return; }
            var bSaved = (oRes.tablesCreated + oRes.tablesUpdated) > 0;
            (bSaved ? MessageBox.warning : MessageBox.error).call(MessageBox, oRes.message, {
                title: bSaved ? "Upload finished with errors" : "Upload rejected",
                details: a.join("<br>") + (iMore > 0 ? "<br>… and " + iMore + " more" : ""),
                styleClass: "sapUiSizeCompact"
            });
        },

        // ── Search help file: header and fields together ──────────────
        // Columns: Reference Data Table | Search Help Description | Field Technical name | Import | Export
        // (files in the older layout, with Field and Field description, are still read)
        // (no reference screen field: it is maintained on the search help screen)
        parseSearchHelpFile: function (oFile) {
            return this.loadXlsx().then(function (X) {
                return new Promise(function (resolve, reject) {
                    var oReader = new FileReader();
                    oReader.onerror = function () { reject(new Error("The file could not be read.")); };
                    oReader.onload = function (e) {
                        try {
                            var wb = X.read(e.target.result, { type: "array" });
                            var aoa = null;
                            for (var k = 0; k < wb.SheetNames.length && !aoa; k++) {
                                var a = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[k]], { header: 1, raw: false, defval: "", blankrows: false });
                                if (a.length && a[0].some(function (h) { return /technical/i.test(String(h)); })) { aoa = a; }
                            }
                            if (!aoa) { throw new Error("No sheet with a \"Field Technical name\" column found. Columns: Reference Data Table, Search Help Description, Field Technical name, Import, Export."); }
                            resolve(ValueTableIO._searchHelpRows(aoa));
                        } catch (ex) { reject(ex); }
                    };
                    oReader.readAsArrayBuffer(oFile);
                });
            });
        },

        _searchHelpRows: function (aoa) {
            var col = { vt: -1, desc: -1, pos: -1, tech: -1, fdesc: -1, imp: -1, exp: -1, active: -1 };
            aoa[0].forEach(function (h, i) {
                var s = String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                if (/^valuetable(id)?$|^backendtable$|^referencedatatable(id)?$|^sapreferencetable$/.test(s)) { col.vt = i; }
                else if (/^(searchhelp)?(description|desc)$/.test(s)) { col.desc = i; }
                else if (/^(field|fieldno|fieldnumber|fieldseq|fieldsequence|seq|position)$/.test(s)) { col.pos = i; }
                else if (/^(technicalname|techname|fieldtechnicalname)$/.test(s)) { col.tech = i; }
                else if (/^(fielddescription|fielddesc)$/.test(s)) { col.fdesc = i; }
                else if (s === "import") { col.imp = i; }
                else if (s === "export") { col.exp = i; }
                else if (/^(active|isactive)$/.test(s)) { col.active = i; }
            });
            if (col.vt < 0 || col.desc < 0 || col.tech < 0) {
                throw new Error("Columns \"SAP Reference Table\", \"Search Help Description\" and \"Field Technical name\" are required.");
            }
            var cell = function (r, i) { return i < 0 || r[i] === undefined || r[i] === null ? "" : String(r[i]).trim(); };
            var yes = function (s) { return /^(yes|y|true|1|x)$/i.test(s); };
            var aOut = []; var prev = null;
            aoa.slice(1).forEach(function (r, idx) {
                var o = {
                    value_table: cell(r, col.vt).split(/\s*[\r\n]+\s*/).filter(Boolean).join(" + "),
                    description: cell(r, col.desc),
                    position: parseInt(cell(r, col.pos), 10) || 0,
                    technical_name: cell(r, col.tech), field_description: cell(r, col.fdesc),
                    _sheetRow: idx + 2
                };
                // an empty cell is not sent: the saved value stays (new search help: No)
                if (cell(r, col.imp)) { o.is_import = yes(cell(r, col.imp)); }
                if (cell(r, col.exp)) { o.is_export = yes(cell(r, col.exp)); }
                if (col.active >= 0 && cell(r, col.active)) { o.is_active = NO.indexOf(cell(r, col.active).toLowerCase()) < 0; }
                var bAny = o.value_table || o.description;
                if (!bAny && !o.technical_name && !o.field_description) { return; }      // blank line
                if (!bAny && prev) { o.value_table = prev.value_table; o.description = prev.description; if (o.is_active === undefined) { o.is_active = prev.is_active; } }
                prev = o;
                aOut.push(o);
            });
            if (!aOut.length) { throw new Error("The file contains no rows."); }
            return aOut;
        },

        // Column order of the search help file (upload, format and download)
        _searchHelpHead: ["SAP Reference Table", "Search Help Description", "Field Technical name", "Import", "Export", "Active"],

        // search helps and their fields in the upload layout (selected ones, or all)
        downloadSearchHelps: function (oModel, aIds) {
            var that = this;
            var get = function (sPath, aSel) {
                return oModel.bindList(sPath, null, [], [], { $select: aSel.join(",") }).requestContexts(0, 200000)
                    .then(function (a) { return a.map(function (c) { return c.getObject(); }); });
            };
            return Promise.all([
                get("/SearchHelps", ["search_help_id", "description", "value_table_value_table_id", "is_active"]),
                get("/SearchHelpFields", ["search_help_search_help_id", "position", "technical_name", "is_import", "is_export"]),
                get("/ValueTables", ["value_table_id", "backend_table"])
            ]).then(function (a) {
                var aSh = a[0], mF = {};
                // Map value table ID to SAP reference table (backend_table)
                var mVtBt = {};
                a[2].forEach(function (v) { mVtBt[v.value_table_id] = v.backend_table || ""; });
                if (aIds && aIds.length) { aSh = aSh.filter(function (h) { return aIds.indexOf(h.search_help_id) >= 0; }); }
                a[1].forEach(function (f) { (mF[f.search_help_search_help_id] = mF[f.search_help_search_help_id] || []).push(f); });
                aSh.sort(function (x, y) { return String(x.search_help_id).localeCompare(String(y.search_help_id)); });
                var aoa = [that._searchHelpHead.slice()];
                aSh.forEach(function (h) {
                    var sBt = mVtBt[h.value_table_value_table_id] || h.value_table_value_table_id;
                    (mF[h.search_help_id] || []).sort(function (x, y) { return x.position - y.position; }).forEach(function (f) {
                        aoa.push([sBt, h.description, f.technical_name || "",
                            f.is_import ? "X" : "", f.is_export ? "X" : "", h.is_active === false ? "No" : "Yes"]);
                    });
                });
                var d = new Date(), p2 = function (n) { return (n < 10 ? "0" : "") + n; };
                return that.loadXlsx().then(function (X) {
                    var ws = X.utils.aoa_to_sheet(aoa);
                    ws["!cols"] = [{ wch: 22 }, { wch: 34 }, { wch: 22 }, { wch: 9 }, { wch: 9 }, { wch: 8 }];
                    var wb = X.utils.book_new();
                    X.utils.book_append_sheet(wb, ws, "Search_Helps");
                    X.writeFile(wb, "Search_Help_Download_" + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + ".xlsx");
                });
            });
        },

        uploadSearchHelps: function (oModel, aRows, bFull) {
            var oOp = oModel.bindContext("/UploadSearchHelps(...)");
            oOp.setParameter("mode", bFull ? "FULL" : "DELTA");
            oOp.setParameter("rows", aRows.map(function (r) {
                var o = { value_table: r.value_table, description: r.description, position: r.position, technical_name: r.technical_name,
                          field_description: r.field_description };
                if (r.is_import !== undefined) { o.is_import = r.is_import; }
                if (r.is_export !== undefined) { o.is_export = r.is_export; }
                if (r.is_active !== undefined) { o.is_active = r.is_active; }
                return o;
            }));
            return oOp.execute("$direct").then(function () {
                var oRes = oOp.getBoundContext().getObject();
                var aMap = aRows.map(function (r) { return r._sheetRow; });
                (oRes.errors || []).forEach(function (e) { e.sheetRow = aMap[e.row - 1] || e.row; });
                return oRes;
            });
        },

        showSearchHelpResult: function (oRes) {
            var a = (oRes.errors || []).slice(0, 20).map(function (e) { return "Row " + e.sheetRow + ": " + e.message; });
            var iMore = (oRes.errors || []).length - a.length;
            if (oRes.success) { ValueTableIO.showSuccess(oRes, "Upload Search Helps"); return; }
            var bSaved = (oRes.helpsCreated + oRes.helpsUpdated) > 0;
            (bSaved ? MessageBox.warning : MessageBox.error).call(MessageBox, oRes.message, {
                title: bSaved ? "Upload finished with errors" : "Upload rejected",
                details: a.join("<br>") + (iMore > 0 ? "<br>… and " + iMore + " more" : ""),
                styleClass: "sapUiSizeCompact"
            });
        },

        // Reads the header sheet (the sheet whose name contains "header", else the first one).
        parseHeaderFile: function (oFile) {
            return this.loadXlsx().then(function (X) {
                return new Promise(function (resolve, reject) {
                    var oReader = new FileReader();
                    oReader.onerror = function () { reject(new Error("The file could not be read.")); };
                    oReader.onload = function (e) {
                        try {
                            var wb = X.read(e.target.result, { type: "array" });
                            var sName = wb.SheetNames.filter(function (n) { return /header/i.test(n); })[0] || wb.SheetNames[0];
                            var aoa = X.utils.sheet_to_json(wb.Sheets[sName], { header: 1, raw: false, defval: "", blankrows: false });
                            resolve(ValueTableIO._headerRows(aoa));
                        } catch (ex) { reject(ex); }
                    };
                    oReader.readAsArrayBuffer(oFile);
                });
            });
        },

        _headerRows: function (aoa) {
            if (!aoa.length) { throw new Error("The file is empty."); }
            var col = { id: -1, desc: -1, backend: -1, f: [-1, -1, -1, -1, -1], source: -1 };
            aoa[0].forEach(function (h, i) {
                var s = String(h || "").trim().toLowerCase();
                var m = /^field\s*([1-5])\b/.exec(s);
                if (m) { col.f[+m[1] - 1] = i; }
                else if (/^(id|value\s*table(\s*id)?)$/.test(s)) { col.id = i; }
                else if (/^(description|text)$/.test(s)) { col.desc = i; }
                else if (/^backend(\s*table)?$/.test(s)) { col.backend = i; }
                else if (/^source$/.test(s)) { col.source = i; }
            });
            if (col.id < 0 || col.desc < 0) { throw new Error("Columns \"ID\" and \"Description\" are required. Use the template (Download Template)."); }
            var cell = function (r, i) { return i < 0 || r[i] === undefined || r[i] === null ? "" : String(r[i]).trim(); };
            var aOut = [];
            aoa.slice(1).forEach(function (r, idx) {
                var o = {
                    value_table_id: cell(r, col.id), description: cell(r, col.desc),
                    backend_table: cell(r, col.backend).split(/\s*[\r\n]+\s*/).filter(Boolean).join(" + "),
                    field1: cell(r, col.f[0]), field2: cell(r, col.f[1]), field3: cell(r, col.f[2]), field4: cell(r, col.f[3]), field5: cell(r, col.f[4]),
                    source: cell(r, col.source), _sheetRow: idx + 2
                };
                if (!o.value_table_id && !o.description && !o.field1 && !o.backend_table) { return; }   // blank line
                aOut.push(o);
            });
            if (!aOut.length) { throw new Error("The file contains no value table rows."); }
            return aOut;
        },

        uploadHeaders: function (oModel, aRows) {
            var oOp = oModel.bindContext("/UploadValueTableHeaders(...)");
            oOp.setParameter("rows", aRows.map(function (r) {
                return { value_table_id: r.value_table_id, description: r.description, backend_table: r.backend_table,
                         field1: r.field1, field2: r.field2, field3: r.field3, field4: r.field4, field5: r.field5, source: r.source };
            }));
            return oOp.execute("$direct").then(function () {
                var oRes = oOp.getBoundContext().getObject();
                var aMap = aRows.map(function (r) { return r._sheetRow; });
                (oRes.errors || []).forEach(function (e) { e.sheetRow = aMap[e.row - 1] || e.row; });
                return oRes;
            });
        },

        confirmHeaderUpload: function (aRows, fnGo) {
            MessageBox.confirm(aRows.length + " value table(s) found in the file.\n\nNew IDs are created (active), existing IDs are updated. The last upload time is set to now.", {
                title: "Upload value tables", emphasizedAction: MessageBox.Action.OK,
                actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
                onClose: function (sAct) { if (sAct === MessageBox.Action.OK) { fnGo(); } }
            });
        },

        // Reads the first sheet. sDefaultVt is used for rows that have no Value Table cell.
        // Returns Promise<[{ value_table, field1..field4, text, is_active }]>.
        parseFile: function (oFile, sDefaultVt) {
            return this.loadXlsx().then(function (X) {
                return new Promise(function (resolve, reject) {
                    var oReader = new FileReader();
                    oReader.onerror = function () { reject(new Error("The file could not be read.")); };
                    oReader.onload = function (e) {
                        try {
                            var wb = X.read(e.target.result, { type: "array" });
                            var ws = wb.Sheets[wb.SheetNames[0]];
                            var aoa = X.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "", blankrows: false });
                            resolve(ValueTableIO._rowsFromSheet(aoa, sDefaultVt));
                        } catch (ex) { reject(ex); }
                    };
                    oReader.readAsArrayBuffer(oFile);
                });
            });
        },

        _rowsFromSheet: function (aoa, sDefaultVt) {
            if (!aoa.length) { throw new Error("The file is empty."); }
            var col = { vt: -1, f: [-1, -1, -1, -1, -1], text: -1, active: -1 };
            aoa[0].forEach(function (h, i) {
                var s = String(h || "").trim().toLowerCase();
                var m = /^field\s*([1-5])\b/.exec(s);
                if (m) { col.f[+m[1] - 1] = i; }
                else if (/^(value\s*table|table|vt)(\s*id)?$/.test(s)) { col.vt = i; }
                else if (/^(text|description)$/.test(s)) { col.text = i; }
                else if (/^(active|is\s*active)$/.test(s)) { col.active = i; }
            });
            if (col.f[0] < 0) { throw new Error("Column \"Field1\" not found. Use the template (Download Template)."); }
            if (col.vt < 0 && !sDefaultVt) { throw new Error("Column \"Value Table\" not found. Use the template (Download Template)."); }
            // technical names come from the header, e.g. "Field1 (VKORG)"
            var aNames = ["", "", "", "", ""];
            col.f.forEach(function (ci, i) {
                var m = ci >= 0 ? /\(([^)]+)\)\s*$/.exec(String(aoa[0][ci] || "")) : null;
                if (m) { aNames[i] = m[1].trim().toUpperCase(); }
            });
            var cell = function (r, i) { return i < 0 || r[i] === undefined || r[i] === null ? "" : String(r[i]).trim(); };
            var aOut = [];
            aoa.slice(1).forEach(function (r, idx) {
                var o = {
                    value_table: (col.vt >= 0 ? cell(r, col.vt) : "") || sDefaultVt || "",
                    field1: cell(r, col.f[0]), field2: cell(r, col.f[1]), field3: cell(r, col.f[2]), field4: cell(r, col.f[3]), field5: cell(r, col.f[4]),
                    text: cell(r, col.text), _sheetRow: idx + 2
                };
                if (!o.field1 && !o.field2 && !o.field3 && !o.field4 && !o.field5 && !o.text) { return; }   // blank line
                var a = cell(r, col.active).toLowerCase();
                if (a) { o.is_active = NO.indexOf(a) < 0; }      // empty: the saved status stays (new value: active)
                aOut.push(o);
            });
            if (!aOut.length) { throw new Error("The file contains no value rows."); }
            aOut.fieldNames = aNames;
            return aOut;
        },

        // Sends the rows to the service. Returns the action result {success,message,created,updated,unchanged,errors}.
        upload: function (oModel, aRows, bFull) {
            var oOp = oModel.bindContext("/UploadValueTableEntries(...)");
            oOp.setParameter("mode", bFull ? "FULL" : "DELTA");
            oOp.setParameter("field_names", aRows.fieldNames || []);
            oOp.setParameter("rows", aRows.map(function (r) {
                var o = { value_table: r.value_table, field1: r.field1, field2: r.field2, field3: r.field3, field4: r.field4, field5: r.field5, text: r.text };
                if (r.is_active !== undefined) { o.is_active = r.is_active; }
                return o;
            }));
            return oOp.execute("$direct").then(function () {
                var oRes = oOp.getBoundContext().getObject();
                var aMap = aRows.map(function (r) { return r._sheetRow; });
                (oRes.errors || []).forEach(function (e) { e.sheetRow = aMap[e.row - 1] || e.row; });
                return oRes;
            });
        },

        // Delta / Full, then fnGo(bFull)
        confirmUpload: function (aRows, fnGo) {
            ValueTableIO.confirmRows("Upload values", aRows.length + " value row(s) found in the file.", fnGo,
                "Values of this reference data table that are not in the file are deleted. An empty Text cell clears the text, " +
                "an empty Active cell makes the value active.");
        },

        showResult: function (oRes) {
            if (oRes.success) {
                MessageBox.success(oRes.message);
                return;
            }
            var a = (oRes.errors || []).slice(0, 15).map(function (e) { return (e.row === 0 ? "Header" : "Row " + e.sheetRow) + ": " + e.message; });
            var iMore = (oRes.errors || []).length - a.length;
            MessageBox.error(oRes.message, {
                title: "Upload rejected",
                details: a.join("<br>") + (iMore > 0 ? "<br>… and " + iMore + " more" : ""),
                styleClass: "sapUiSizeCompact"
            });
        }
    };

    return ValueTableIO;
});