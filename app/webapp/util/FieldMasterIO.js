sap.ui.define([
    "sap/m/MessageBox",
    "sap/m/Dialog", "sap/m/Button", "sap/m/Text", "sap/m/Label", "sap/m/VBox",
    "sap/m/RadioButtonGroup", "sap/m/RadioButton", "sap/m/Select", "sap/ui/core/Item",
    "sap/ui/model/Sorter",
    "mdm/portal/util/ValueTableIO"
], function (MessageBox, Dialog, Button, Text, Label, VBox, RadioButtonGroup, RadioButton, Select, Item, Sorter, ValueTableIO) {
    "use strict";

    // Excel upload / download of the Maintain Fields list.
    // Upload sheet: Technical Name | Label | Display Type | Data Type | Max Length | Min Length | Search Help
    //               | Search Help Description
    // Search Help = Search Help ID: filled → Input field with that search help ("Search Help" ticked).
    // Search Help Description = the description of an existing search help; mapped to its ID on
    // upload. Either column can be used; when both are filled they must name the same search help.
    // The data download adds Field ID and Master Data Type in front (for reference;
    // the upload ignores them), so a downloaded file can be changed and uploaded again.
    var HEAD = ["Technical Name", "Label", "Display Type", "Data Type", "Max Length", "Min Length", "Search Help",
        "Search Help Description"];
    var WIDTHS = [22, 40, 16, 14, 12, 12, 14, 40];

    var cell = function (r, i) { return i < 0 || r[i] === undefined || r[i] === null ? "" : String(r[i]).trim(); };

    var FieldMasterIO = {

        // ── Downloads ─────────────────────────────────────────────────
        // Template: the upload columns, plus a sheet with the allowed type values.
        downloadTemplate: function (oModel) {
            return Promise.all([ValueTableIO.loadXlsx(), this._typeLists(oModel)]).then(function (a) {
                var X = a[0], oLists = a[1];
                var wb = X.utils.book_new();
                var ws = X.utils.aoa_to_sheet([HEAD]);
                ws["!cols"] = WIDTHS.map(function (w) { return { wch: w }; });
                X.utils.book_append_sheet(wb, ws, "Fields");
                X.utils.book_append_sheet(wb, FieldMasterIO._allowedSheet(X, oLists), "Allowed Values");
                X.writeFile(wb, "Fields_Upload_Template.xlsx");
            });
        },

        // Data: the given fields (all when aIds is empty) in the upload layout
        downloadData: function (oModel, aIds) {
            // read in pages: the server returns at most 1000 rows per request
            var get = function (sPath, aSel, aSort) {
                var PAGE = 1000, aAll = [];
                var oList = oModel.bindList(sPath, null, aSort || [], [], { $select: aSel.join(","), $$groupId: "$direct" });
                var next = function (iFrom) {
                    return oList.requestContexts(iFrom, PAGE).then(function (a) {
                        aAll = aAll.concat(a.map(function (c) { return c.getObject(); }));
                        return a.length < PAGE ? aAll : next(iFrom + PAGE);
                    });
                };
                return next(0);
            };
            return Promise.all([
                ValueTableIO.loadXlsx(),
                get("/FieldMasters", ["field_id", "technical_name", "description", "display_type", "data_type",
                    "length", "min_length", "master_data_type_master_data_type_id", "search_help_search_help_id"], [new Sorter("field_id")]),
                get("/MasterDataTypes", ["master_data_type_id", "description"]),
                this._typeLists(oModel)
            ]).then(function (a) {
                var X = a[0], aFields = a[1], mMdt = {}, mShDesc = {};
                a[2].forEach(function (m) { mMdt[m.master_data_type_id] = m.description; });
                (a[3].searchHelp || []).forEach(function (s) { mShDesc[s.code] = s.name; });
                if (aIds && aIds.length) { aFields = aFields.filter(function (f) { return aIds.indexOf(f.field_id) >= 0; }); }
                aFields.sort(function (x, y) { return String(x.field_id).localeCompare(String(y.field_id)); });
                var aoa = [["Field ID", "Master Data Type"].concat(HEAD)].concat(aFields.map(function (f) {
                    // a Search Help field is an Input field with "Search Help" ticked (as on the screen)
                    var bSh = f.display_type === "SEARCH_HELP";
                    return [f.field_id, mMdt[f.master_data_type_master_data_type_id] || f.master_data_type_master_data_type_id || "",
                        f.technical_name || "", f.description || "", bSh ? "INPUT" : (f.display_type || ""), f.data_type || "",
                        f.length === null || f.length === undefined ? "" : f.length,
                        f.min_length === null || f.min_length === undefined ? "" : f.min_length,
                        bSh ? (f.search_help_search_help_id || "") : "",
                        bSh ? (mShDesc[f.search_help_search_help_id] || "") : ""];
                }));
                var wb = X.utils.book_new();
                var ws = X.utils.aoa_to_sheet(aoa);
                ws["!cols"] = [10, 18].concat(WIDTHS).map(function (w) { return { wch: w }; });
                X.utils.book_append_sheet(wb, ws, "Fields");
                X.utils.book_append_sheet(wb, FieldMasterIO._allowedSheet(X, a[3]), "Allowed Values");
                var d = new Date(), p2 = function (n) { return (n < 10 ? "0" : "") + n; };
                X.writeFile(wb, "Fields_Download_" + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + ".xlsx");
            });
        },

        // display / data types maintained in the system: [{code, name}]
        _typeLists: function (oModel) {
            var list = function (sPath, sCode, sName) {
                return oModel.bindList(sPath, null, [], [], { $select: sCode + "," + sName }).requestContexts(0, Infinity)
                    .then(function (a) { return a.map(function (c) { return { code: c.getProperty(sCode), name: c.getProperty(sName) || "" }; }); })
                    .catch(function () { return []; });
            };
            var searchHelps = oModel.bindList("/SearchHelps", null, [new Sorter("search_help_id")], [],
                { $select: "search_help_id,description,is_active" }).requestContexts(0, Infinity)
                .then(function (a) {
                    return a.map(function (c) { return c.getObject(); })
                        .filter(function (o) { return o.is_active !== false; })
                        .map(function (o) { return { code: o.search_help_id, name: o.description || "" }; });
                })
                .catch(function () { return []; });
            return Promise.all([
                list("/MetaDisplayTypes", "display_type_id", "display_type_name"),
                list("/MetaDataTypes", "code", "description"),
                searchHelps
            ]).then(function (a) { return { display: a[0], data: a[1], searchHelp: a[2] }; });
        },

        _allowedSheet: function (X, oLists) {
            var aSh = oLists.searchHelp || [];
            var aoa = [["Display Type", "Name", "", "Data Type", "Name", "", "Search Help", "Description"]];
            for (var i = 0; i < Math.max(oLists.display.length, oLists.data.length, aSh.length); i++) {
                var d = oLists.display[i] || {}, t = oLists.data[i] || {}, s = aSh[i] || {};
                aoa.push([d.code || "", d.name || "", "", t.code || "", t.name || "", "", s.code || "", s.name || ""]);
            }
            aoa.push([]);
            aoa.push(["Either the code or the name can be used in the upload file."]);
            aoa.push(["Search Help: enter the Search Help ID for an Input field that uses a search help; leave it empty for none."]);
            aoa.push(["Search Help Description: instead of the ID, enter the search help's Description exactly as listed above " +
                "(case is ignored). If both are filled they must belong to the same search help."]);
            var ws = X.utils.aoa_to_sheet(aoa);
            ws["!cols"] = [{ wch: 16 }, { wch: 18 }, { wch: 3 }, { wch: 12 }, { wch: 22 }, { wch: 3 }, { wch: 14 }, { wch: 40 }];
            return ws;
        },

        // ── Upload ────────────────────────────────────────────────────
        // Step 1: Master Data Type (for new fields / scope of Full) and Delta or Full.
        // fnGo(sMasterDataType, bFull)
        askUpload: function (aMasterDataTypes, sPreselect, fnGo) {
            var aTypes = (aMasterDataTypes || []).filter(function (m) { return m.key; });
            var oSel = new Select({ width: "100%", forceSelection: false,
                items: aTypes.map(function (m) { return new Item({ key: m.key, text: m.text }); }) });
            oSel.setSelectedKey(sPreselect || (aTypes.length === 1 ? aTypes[0].key : ""));
            var sDelta = "Delta: New technical names are created as new fields, existing ones are updated. Nothing is deactivated or deleted.";
            var sFull = "Full: Same as Delta, and the active fields of this Master Data Type that are not in the file are set to inactive (not deleted).";
            var oRb = new RadioButtonGroup({ selected: 0, columns: 1, buttons: [
                new RadioButton({ text: "Delta Upload" }),
                new RadioButton({ text: "Full Upload" })
            ] });
            var oHelp = new Text({ text: sDelta });
            oRb.attachSelect(function () { oHelp.setText(oRb.getSelectedIndex() === 1 ? sFull : sDelta); });
            var oDlg = new Dialog({
                title: "Upload Fields", contentWidth: "32rem",
                content: [new VBox({ items: [
                    new Label({ text: "Master Data Type", design: "Bold", required: true, labelFor: oSel }), oSel,
                    new Text({ text: "New fields get this type and their Field ID from it (Business Partner: BF0001…, Material: MF0001…)." })
                        .addStyleClass("sapUiTinyMarginTop sapUiSmallMarginBottom"),
                    new Label({ text: "Upload type", design: "Bold" }), oRb, oHelp.addStyleClass("sapUiTinyMarginBottom")
                ] }).addStyleClass("sapUiSmallMargin")],
                beginButton: new Button({ text: "Choose File", type: "Emphasized", icon: "sap-icon://upload", press: function () {
                    var sMdt = oSel.getSelectedKey();
                    if (!sMdt) { oSel.setValueState("Error"); oSel.setValueStateText("Choose the Master Data Type."); return; }
                    var bFull = oRb.getSelectedIndex() === 1;
                    oDlg.close();
                    fnGo(sMdt, bFull);
                } }),
                endButton: new Button({ text: "Cancel", press: function () { oDlg.close(); } }),
                afterClose: function () { oDlg.destroy(); }
            });
            oSel.attachChange(function () { oSel.setValueState("None"); });
            oDlg.addStyleClass("sapUiSizeCompact");
            oDlg.open();
        },

        pickFile: function (fnFile) { ValueTableIO.pickFile(fnFile); },

        // Reads the sheet that has a "Technical Name" column. Returns [{technical_name, description,
        // display_type, data_type, length, min_length, _sheetRow}].
        parseFile: function (oFile) {
            return ValueTableIO.loadXlsx().then(function (X) {
                return new Promise(function (resolve, reject) {
                    var oReader = new FileReader();
                    oReader.onerror = function () { reject(new Error("The file could not be read.")); };
                    oReader.onload = function (e) {
                        try {
                            var wb = X.read(e.target.result, { type: "array" });
                            var aoa = null;
                            for (var k = 0; k < wb.SheetNames.length && !aoa; k++) {
                                var a = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[k]], { header: 1, raw: false, defval: "", blankrows: true });
                                if (a.length && a[0].some(function (h) { return /technical/i.test(String(h)); })) { aoa = a; }
                            }
                            if (!aoa) { throw new Error("No sheet with a \"Technical Name\" column found. Use the template (Download Fields > Template)."); }
                            resolve(FieldMasterIO._rows(aoa));
                        } catch (ex) { reject(ex); }
                    };
                    oReader.readAsArrayBuffer(oFile);
                });
            });
        },

        _rows: function (aoa) {
            var col = { tech: -1, desc: -1, disp: -1, type: -1, max: -1, min: -1, sh: -1, shd: -1 };
            aoa[0].forEach(function (h, i) {
                var s = String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                if (/^(technicalname|techname|fieldname)$/.test(s)) { col.tech = i; }
                else if (/^(label|description|labeldescription|fieldlabel|text)$/.test(s)) { col.desc = i; }
                else if (/^displaytype$/.test(s)) { col.disp = i; }
                else if (/^datatype$/.test(s)) { col.type = i; }
                else if (/^(maxlength|maxlen|length)$/.test(s)) { col.max = i; }
                else if (/^(minlength|minlen)$/.test(s)) { col.min = i; }
                else if (/^(searchhelp|searchhelpid)$/.test(s)) { col.sh = i; }
                else if (/^(searchhelpdescription|searchhelpdesc|searchhelptext|searchhelpname)$/.test(s)) { col.shd = i; }
            });
            var aMissing = [];
            if (col.tech < 0) { aMissing.push("Technical Name"); }
            if (col.desc < 0) { aMissing.push("Label"); }
            if (col.disp < 0) { aMissing.push("Display Type"); }
            if (col.type < 0) { aMissing.push("Data Type"); }
            if (col.max < 0) { aMissing.push("Max Length"); }
            if (aMissing.length) {
                throw new Error("Column(s) missing in the file: " + aMissing.join(", ") + ". Use the template (Download Fields > Template).");
            }
            var aOut = [];
            aoa.slice(1).forEach(function (r, idx) {
                var o = {
                    technical_name: cell(r, col.tech), description: cell(r, col.desc),
                    display_type: cell(r, col.disp), data_type: cell(r, col.type),
                    length: cell(r, col.max), min_length: cell(r, col.min),
                    // null = no Search Help column in the file (an older template): search helps stay as they are
                    search_help: col.sh < 0 ? null : cell(r, col.sh),
                    search_help_desc: col.shd < 0 ? null : cell(r, col.shd), _sheetRow: idx + 2
                };
                if (!o.technical_name && !o.description && !o.display_type && !o.data_type && !o.length && !o.min_length &&
                    !o.search_help && !o.search_help_desc) { return; }   // blank line
                aOut.push(o);
            });
            if (!aOut.length) { throw new Error("The file contains no field rows."); }
            return aOut;
        },

        // Full upload: repeat the warning with the numbers from the file
        confirmUpload: function (aRows, sMdtText, bFull, fnGo) {
            if (!bFull) { fnGo(); return; }
            MessageBox.warning(aRows.length + " field row(s) found in the file.\n\n" +
                "Full Upload sets every active " + sMdtText + " field that is not in this file to inactive. Continue?", {
                title: "Confirm Full Upload", emphasizedAction: MessageBox.Action.OK,
                actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
                onClose: function (sAct) { if (sAct === MessageBox.Action.OK) { fnGo(); } }
            });
        },

        upload: function (oModel, aRows, sMdt, bFull) {
            var oOp = oModel.bindContext("/UploadFieldMasters(...)");
            oOp.setParameter("master_data_type", sMdt);
            oOp.setParameter("fullRefresh", !!bFull);
            oOp.setParameter("rows", aRows.map(function (r) {
                return { technical_name: r.technical_name, description: r.description, display_type: r.display_type,
                         data_type: r.data_type, length: r.length, min_length: r.min_length, search_help: r.search_help,
                         search_help_desc: r.search_help_desc };
            }));
            return oOp.execute("$direct").then(function () {
                var oRes = oOp.getBoundContext().getObject();
                var aMap = aRows.map(function (r) { return r._sheetRow; });
                (oRes.errors || []).forEach(function (e) { e.sheetRow = aMap[e.row - 1] || e.row; });
                return oRes;
            });
        },

        showResult: function (oRes) {
            if (oRes.success) { MessageBox.success(oRes.message, { title: "Upload Fields" }); return; }
            var a = (oRes.errors || []).slice(0, 25).map(function (e) { return "Row " + e.sheetRow + ": " + e.message; });
            var iMore = (oRes.errors || []).length - a.length;
            MessageBox.error(oRes.message, {
                title: "Upload rejected",
                details: a.join("<br>") + (iMore > 0 ? "<br>… and " + iMore + " more" : ""),
                styleClass: "sapUiSizeCompact"
            });
        }
    };

    return FieldMasterIO;
});
