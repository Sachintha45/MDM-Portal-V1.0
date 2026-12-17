sap.ui.define([
    "sap/m/MessageBox",
    "sap/ui/model/Sorter",
    "mdm/portal/util/ValueTableIO"
], function (MessageBox, Sorter, ValueTableIO) {
    "use strict";

    // Excel upload / download of the field assignment of the Sections list.
    // Upload sheet, one row per field: Master Data Type | Parent Section | Sub Section | Field Name
    // (Sub Section is optional; sections by description or Section ID).
    // The data download adds Field ID / Field Label (end) for reference; the upload
    // ignores them, so a downloaded file can be changed and uploaded again.
    var HEAD = ["Master Data Type", "Parent Section", "Sub Section", "Field Name"];
    var WIDTHS = [18, 32, 32, 24];

    // Excel upload of the sections: Section ID | Section Label | Master Data Type | Section Type | Parent Section | Technical Field Name
    var SEC_HEAD = ["Section ID", "Section Label", "Master Data Type", "Section Type", "Parent Section", "Technical Field Name"];
    var SEC_WIDTHS = [14, 34, 20, 16, 20, 24];

    var cell = function (r, i) { return i < 0 || r[i] === undefined || r[i] === null ? "" : String(r[i]).trim(); };

    // all rows of an entity set, in pages (the server returns at most 1000 rows per request)
    var readAll = function (oModel, sPath, aSel, aSort) {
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

    var stamp = function () {
        var d = new Date(), p2 = function (n) { return (n < 10 ? "0" : "") + n; };
        return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate());
    };

    var SectionFieldIO = {

        // shared with RoleFieldIO
        _readAll: readAll, _stamp: stamp, _cell: cell, HEAD: HEAD, WIDTHS: WIDTHS,

        // a section's name in a file: its description, or its Section ID when that
        // description is not unique among its siblings (so the file uploads back as is)
        // the main section a section sits under, at any depth (a sub may have its own subs)
        _rootOf: function (aGroups) {
            var mG = {};
            aGroups.forEach(function (g) { mG[g.group_id] = g; });
            return function (g) {
                var mSeen = {};
                while (g && g.parent_group_id_group_id && mG[g.parent_group_id_group_id] && !mSeen[g.group_id]) {
                    mSeen[g.group_id] = true; g = mG[g.parent_group_id_group_id];
                }
                return g;
            };
        },

        _namer: function (aGroups, fnMdt) {
            var mCnt = {}, rootOf = SectionFieldIO._rootOf(aGroups);
            var key = function (g) {
                return (g.parent_group_id_group_id ? rootOf(g).group_id
                    : "#" + (fnMdt ? fnMdt(g.master_data_type_master_data_type_id) : g.master_data_type_master_data_type_id)) + "|" +
                    String(g.description || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
            };
            aGroups.forEach(function (g) { mCnt[key(g)] = (mCnt[key(g)] || 0) + 1; });
            return function (g) { return g.description && mCnt[key(g)] === 1 ? g.description : g.group_id; };
        },

        _load: function (oModel) {
            return Promise.all([
                readAll(oModel, "/FieldGroups", ["group_id", "description", "parent_group_id_group_id",
                    "master_data_type_master_data_type_id", "sequence", "active"], [new Sorter("sequence"), new Sorter("group_id")]),
                readAll(oModel, "/MasterDataTypes", ["master_data_type_id", "description"])
            ]).then(function (a) {
                var mMdt = {};
                a[1].forEach(function (m) { mMdt[m.master_data_type_id] = m.description; });
                // Customer / Vendor sections are Business Partner ones
                var oBp = a[1].filter(function (m) { return /^(BUSINESS ?PARTNER|BP)$/i.test(m.master_data_type_id); })[0];
                if (oBp) { ["CUSTOMER", "VENDOR"].forEach(function (k) { mMdt[k] = mMdt[k] || oBp.description; }); }
                return { groups: a[0], mdtText: function (s) { return mMdt[s] || s || ""; }, mdts: a[1] };
            });
        },

        // reference sheet: every section with its ID, so the user can see the exact descriptions
        _sectionsSheet: function (X, o, aNotes) {
            var mG = {};
            o.groups.forEach(function (g) { mG[g.group_id] = g; });
            var aoa = [["Section ID", "Section Description", "Master Data Type", "Section Type", "Main Section"]];
            o.groups.slice().sort(function (x, y) {
                var kx = (x.parent_group_id_group_id || x.group_id) + (x.parent_group_id_group_id ? "1" + x.group_id : "0");
                var ky = (y.parent_group_id_group_id || y.group_id) + (y.parent_group_id_group_id ? "1" + y.group_id : "0");
                return kx.localeCompare(ky);
            }).forEach(function (g) {
                var p = g.parent_group_id_group_id && mG[g.parent_group_id_group_id];
                aoa.push([g.group_id, g.description || "", o.mdtText(g.master_data_type_master_data_type_id),
                    g.parent_group_id_group_id ? "Sub" : "Main", p ? p.group_id + " — " + (p.description || "") : ""]);
            });
            aoa.push([]);
            (aNotes || [
                "Upload: Master Data Type (" + o.mdts.map(function (m) { return m.description; }).join(", ") +
                    "), Parent Section = a Main section, Sub Section (optional) = a Sub section of that Parent Section.",
                "Sections can be given by their description or their Section ID (use the ID when a description is used twice).",
                "Same field in several sections: repeat the Field Name on one row per section. The further sections get a copy of the field, with its own Field ID and its own value."
            ]).forEach(function (s) { aoa.push([s]); });
            var ws = X.utils.aoa_to_sheet(aoa);
            ws["!cols"] = [{ wch: 12 }, { wch: 34 }, { wch: 18 }, { wch: 12 }, { wch: 34 }];
            return ws;
        },

        // ── Downloads (new format) ───────────────────────────────────
        // Template: empty file with the new column headers
        downloadNewTemplate: function (oModel) {
            return ValueTableIO.loadXlsx().then(function (X) {
                var wb = X.utils.book_new();
                var ws = X.utils.aoa_to_sheet([SEC_HEAD]);
                ws["!cols"] = SEC_WIDTHS.map(function (w) { return { wch: w }; });
                X.utils.book_append_sheet(wb, ws, "Sections");
                X.writeFile(wb, "Sections_Upload_Template.xlsx");
            });
        },

        // Data: sections with their field assignments in the new format
        downloadSectionsWithFields: function (oModel, aSectionIds) {
            return Promise.all([
                ValueTableIO.loadXlsx(), this._load(oModel),
                readAll(oModel, "/FieldMasters", ["field_id", "technical_name", "description",
                    "main_group_group_id", "sub_group_group_id"], [new Sorter("field_id")])
            ]).then(function (a) {
                var X = a[0], o = a[1], aFields = a[2];
                var mG = {};
                o.groups.forEach(function (g) { mG[g.group_id] = g; });
                var mIn = {};
                aFields.forEach(function (f) {
                    var sAt = f.sub_group_group_id || f.main_group_group_id;
                    if (sAt) { (mIn[sAt] = mIn[sAt] || []).push(f); }
                });
                var aIds = aSectionIds && aSectionIds.length ? aSectionIds : o.groups.map(function (g) { return g.group_id; });
                var aoa = [SEC_HEAD];
                aIds.forEach(function (sId) {
                    var g = mG[sId];
                    if (!g) { return; }
                    var sType = g.parent_group_id_group_id ? "Child Section" : "Parent Section";
                    var sMdt = o.mdtText(g.master_data_type_master_data_type_id);
                    var sParent = g.parent_group_id_group_id || "";
                    var aF = mIn[sId] || [];
                    if (!aF.length) {
                        aoa.push([g.group_id, g.description || "", sMdt, sType, sParent, ""]);
                        return;
                    }
                    aF.forEach(function (f) {
                        aoa.push([g.group_id, g.description || "", sMdt, sType, sParent, f.technical_name || ""]);
                    });
                });
                var wb = X.utils.book_new();
                var ws = X.utils.aoa_to_sheet(aoa);
                ws["!cols"] = SEC_WIDTHS.map(function (w) { return { wch: w }; });
                X.utils.book_append_sheet(wb, ws, "Sections");
                X.writeFile(wb, "Sections_Download_" + stamp() + ".xlsx");
            });
        },

        // ── Downloads (old format, kept for compatibility) ───────────
        downloadTemplate: function (oModel) {
            return Promise.all([ValueTableIO.loadXlsx(), this._load(oModel)]).then(function (a) {
                var X = a[0];
                var wb = X.utils.book_new();
                var ws = X.utils.aoa_to_sheet([HEAD]);
                ws["!cols"] = WIDTHS.map(function (w) { return { wch: w }; });
                X.utils.book_append_sheet(wb, ws, "Field Assignment");
                X.utils.book_append_sheet(wb, SectionFieldIO._sectionsSheet(X, a[1]), "Sections");
                X.writeFile(wb, "Section_Field_Assignment_Template.xlsx");
            });
        },

        // Template for creating / updating sections, with the existing sections for reference
        downloadSectionsTemplate: function (oModel) {
            return Promise.all([ValueTableIO.loadXlsx(), this._load(oModel)]).then(function (a) {
                var X = a[0], o = a[1];
                var wb = X.utils.book_new();
                var ws = X.utils.aoa_to_sheet([SEC_HEAD]);
                ws["!cols"] = SEC_WIDTHS.map(function (w) { return { wch: w }; });
                X.utils.book_append_sheet(wb, ws, "Sections Upload");
                X.utils.book_append_sheet(wb, SectionFieldIO._sectionsSheet(X, o, [
                    "Section ID: an existing Section ID updates that section (Label, Parent Section). Leave it empty, or enter a key of your own " +
                        "(e.g. NEW1), for a section by its label: the section with the same Master Data Type, Parent Section and Label is updated; if there is none a new one is created and its Section ID is generated. The key lets other rows name it as their Parent Section.",
                    "Master Data Type: " + o.mdts.map(function (m) { return m.description; }).join(", ") +
                        " (required for a new section; the Master Data Type of an existing section is not changed).",
                    "Label: the section's label (required for a new section; unique among the sections at the same level).",
                    "Parent Section: empty = a parent section. Otherwise an existing Section ID, the label of a parent section, or a key / label from the file.",
                    "Field ID (optional): the field is put into the section. To put several fields into one section, repeat the section on more rows. " +
                        "The same Field ID under several sections: the further sections get a copy of the field, with its own Field ID and its own value."
                ]), "Existing Sections");
                X.writeFile(wb, "Sections_Upload_Template.xlsx");
            });
        },

        // Data: the given sections (ids, in this order), one row per section, with the
        // number of fields in each.
        downloadSections: function (oModel, aSectionIds) {
            return Promise.all([
                ValueTableIO.loadXlsx(), this._load(oModel),
                readAll(oModel, "/FieldMasters", ["field_id", "main_group_group_id", "sub_group_group_id"])
            ]).then(function (a) {
                var X = a[0], o = a[1];
                var mG = {}, mCnt = {};
                o.groups.forEach(function (g) { mG[g.group_id] = g; });
                a[2].forEach(function (f) {
                    var sAt = f.sub_group_group_id || f.main_group_group_id;
                    if (sAt) { mCnt[sAt] = (mCnt[sAt] || 0) + 1; }
                });
                var aIds = aSectionIds && aSectionIds.length ? aSectionIds : o.groups.map(function (g) { return g.group_id; });
                var aoa = [["Section ID", "Description", "Master Data Type", "Section Type", "Parent Section ID",
                    "Parent Section", "Sequence", "Status", "Fields"]];
                aIds.forEach(function (sId) {
                    var g = mG[sId];
                    if (!g) { return; }
                    var p = g.parent_group_id_group_id ? mG[g.parent_group_id_group_id] : null;
                    aoa.push([g.group_id, g.description || "", o.mdtText(g.master_data_type_master_data_type_id),
                        p || g.parent_group_id_group_id ? "Sub" : "Main", g.parent_group_id_group_id || "",
                        p ? p.description || "" : "", g.sequence, g.active === false ? "Inactive" : "Active", mCnt[sId] || 0]);
                });
                var wb = X.utils.book_new();
                var ws = X.utils.aoa_to_sheet(aoa);
                ws["!cols"] = [12, 34, 18, 12, 16, 34, 10, 10, 8].map(function (w) { return { wch: w }; });
                X.utils.book_append_sheet(wb, ws, "Sections");
                X.writeFile(wb, "Sections_" + stamp() + ".xlsx");
            });
        },

        // Data with field assignments: the given sections (ids, in this order) with their fields, one row per field:
        // a field in a sub section is listed under it (with its parent section); a section
        // without fields gets one row with an empty Field Name.
        downloadData: function (oModel, aSectionIds) {
            return Promise.all([
                ValueTableIO.loadXlsx(), this._load(oModel),
                readAll(oModel, "/FieldMasters", ["field_id", "technical_name", "description",
                    "main_group_group_id", "sub_group_group_id"], [new Sorter("field_id")])
            ]).then(function (a) {
                var X = a[0], o = a[1], aFields = a[2];
                var mG = {};
                o.groups.forEach(function (g) { mG[g.group_id] = g; });
                var mIn = {};
                aFields.forEach(function (f) {
                    var sAt = f.sub_group_group_id || f.main_group_group_id;
                    if (sAt) { (mIn[sAt] = mIn[sAt] || []).push(f); }
                });
                var name = SectionFieldIO._namer(o.groups, o.mdtText), rootOf = SectionFieldIO._rootOf(o.groups);
                var aIds = aSectionIds && aSectionIds.length ? aSectionIds : o.groups.map(function (g) { return g.group_id; });
                var aoa = [HEAD.concat(["Field ID", "Field Label"])];
                aIds.forEach(function (sId) {
                    var g = mG[sId];
                    if (!g) { return; }
                    var r = rootOf(g), p = r !== g ? r : null;
                    var aRow = [o.mdtText(g.master_data_type_master_data_type_id),
                        name(p || g), p ? name(g) : ""];
                    var aF = mIn[sId] || [];
                    if (!aF.length) { aoa.push(aRow.concat(["", "", ""])); return; }
                    aF.forEach(function (f) { aoa.push(aRow.concat([f.technical_name || "", f.field_id, f.description || ""])); });
                });
                var wb = X.utils.book_new();
                var ws = X.utils.aoa_to_sheet(aoa);
                ws["!cols"] = WIDTHS.concat([10, 34]).map(function (w) { return { wch: w }; });
                X.utils.book_append_sheet(wb, ws, "Field Assignment");
                X.utils.book_append_sheet(wb, SectionFieldIO._sectionsSheet(X, o), "Sections");
                X.writeFile(wb, "Section_Field_Assignment_" + stamp() + ".xlsx");
            });
        },

        // ── Upload ────────────────────────────────────────────────────
        pickFile: function (fnFile, bFull) { ValueTableIO.pickFile(fnFile, bFull); },

        // Reads the sheet that has a "Field Name" column.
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
                                if (a.length && a[0].some(function (h) { return /^\s*field\s*name\s*$/i.test(String(h)); })) { aoa = a; }
                            }
                            if (!aoa) { throw new Error("No sheet with a \"Field Name\" column found. Use the template (Download Section > Download Template (Field Assignment))."); }
                            resolve(SectionFieldIO._rows(aoa));
                        } catch (ex) { reject(ex); }
                    };
                    oReader.readAsArrayBuffer(oFile);
                });
            });
        },

        _rows: function (aoa) {
            var col = { mdt: -1, parent: -1, sub: -1, field: -1 };
            aoa[0].forEach(function (h, i) {
                var s = String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                if (/^(masterdatatype|mdt)$/.test(s)) { col.mdt = i; }
                else if (/^(parentsection|mainsection|parent|section)$/.test(s)) { col.parent = i; }
                else if (/^(subsection|sub)$/.test(s)) { col.sub = i; }
                else if (/^(fieldname|field|fieldtechnicalname|technicalname)$/.test(s)) { col.field = i; }
            });
            var aMissing = [];
            if (col.mdt < 0) { aMissing.push("Master Data Type"); }
            if (col.parent < 0) { aMissing.push("Parent Section"); }
            if (col.field < 0) { aMissing.push("Field Name"); }
            if (aMissing.length) {
                throw new Error("Column(s) missing in the file: " + aMissing.join(", ") + ". Use the template (Download Section > Download Template (Field Assignment)).");
            }
            var aOut = [];
            aoa.slice(1).forEach(function (r, idx) {
                var o = { master_data_type: cell(r, col.mdt), parent_section: cell(r, col.parent),
                          sub_section: cell(r, col.sub), field: cell(r, col.field), _sheetRow: idx + 2 };
                if (!o.master_data_type && !o.parent_section && !o.sub_section && !o.field) { return; }   // blank line
                aOut.push(o);
            });
            if (!aOut.length) { throw new Error("The file contains no rows."); }
            return aOut;
        },

        // ── Upload of sections (create / update) ─────────────────────
        // Reads the sheet that has a "Section ID" column and a Label (or Description) column.
        parseSectionsFile: function (oFile) {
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
                                var aH = a.length ? a[0].map(function (h) { return String(h || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }) : [];
                                if ((aH.indexOf("sectionlabel") >= 0 || aH.indexOf("label") >= 0 || aH.indexOf("description") >= 0) &&
                                    (aH.indexOf("masterdatatype") >= 0 || aH.indexOf("mdt") >= 0)) { aoa = a; }
                            }
                            if (!aoa) { throw new Error("No sheet with \"Section ID\" and \"Label\" columns found. Use the template (Download Section > Download Template (Sections))."); }
                            resolve(SectionFieldIO._sectionRows(aoa));
                        } catch (ex) { reject(ex); }
                    };
                    oReader.readAsArrayBuffer(oFile);
                });
            });
        },

        _sectionRows: function (aoa) {
            var col = { id: -1, mdt: -1, label: -1, type: -1, parent: -1, field: -1 };
            aoa[0].forEach(function (h, i) {
                var s = String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                if (s === "sectionid") { col.id = i; }
                else if (/^(sectionlabel|label|description)$/.test(s)) { col.label = i; }
                else if (/^(masterdatatype|mdt)$/.test(s)) { col.mdt = i; }
                else if (/^(sectiontype|type)$/.test(s)) { col.type = i; }
                else if (/^(parentsection|parent|parentsectionid)$/.test(s)) { col.parent = i; }
                else if (/^(technicalfieldname|fieldname|field|fieldid|technicalname)$/.test(s)) { col.field = i; }
            });
            var aMissing = [];
            if (col.label < 0) { aMissing.push("Section Label"); }
            if (col.mdt < 0) { aMissing.push("Master Data Type"); }
            if (aMissing.length) {
                throw new Error("Column(s) missing in the file: " + aMissing.join(", ") + ". Use the template.");
            }
            var aOut = [];
            aoa.slice(1).forEach(function (r, idx) {
                var o = {
                    section_id: cell(r, col.id),
                    label: cell(r, col.label),
                    master_data_type: cell(r, col.mdt),
                    section_type: cell(r, col.type),
                    parent_section: cell(r, col.parent),
                    field: cell(r, col.field),
                    _sheetRow: idx + 2
                };
                if (!o.section_id && !o.label && !o.master_data_type && !o.section_type && !o.parent_section && !o.field) { return; }
                aOut.push(o);
            });
            if (!aOut.length) { throw new Error("The file contains no rows."); }
            return aOut;
        },

        confirmSectionsUpload: function (aRows, fnGo) {
            ValueTableIO.confirmRows("Upload Sections", aRows.length + " row(s) found in the file. " +
                "Delta: Section ID empty = new section; Section ID provided = update existing. New field assignments are added, existing ones are not touched. " +
                "The file is checked first: if any row has an error, nothing is saved.", fnGo,
                "Full Upload: all existing sections not assigned to a role are deleted. Field assignments are replaced from the file. " +
                "Section ID provided + exists = reuse ID; Section ID empty = new ID generated.");
        },

        uploadSections: function (oModel, aRows, bFull) {
            var oOp = oModel.bindContext("/UploadSections(...)");
            oOp.setParameter("mode", bFull ? "FULL" : "DELTA");
            oOp.setParameter("rows", aRows.map(function (r) {
                return { section_id: r.section_id, master_data_type: r.master_data_type, label: r.label,
                         section_type: r.section_type, parent_section: r.parent_section, field: r.field };
            }));
            return oOp.execute("$direct").then(function () {
                var oRes = oOp.getBoundContext().getObject();
                var aMap = aRows.map(function (r) { return r._sheetRow; });
                (oRes.errors || []).forEach(function (e) { e.sheetRow = aMap[e.row - 1] || e.row; });
                return oRes;
            });
        },

        showSectionsResult: function (oRes) {
            if (oRes.success) { ValueTableIO.showSuccess(oRes, "Upload Sections"); return; }
            SectionFieldIO.showResult(oRes);
        },

        confirmUpload: function (aRows, fnGo) {
            var iFields = aRows.filter(function (r) { return r.field; }).length;
            ValueTableIO.confirmRows("Upload Field Assignment", iFields + " field assignment row(s) found in the file. " +
                "Each field is put into the Parent Section of its row and, when given, its Sub Section (an empty Sub Section clears the field's sub section). " +
                "The file is checked first: if any row has an error, nothing is saved.", fnGo,
                "The fields of the Master Data Types in the file that sit in a section but are not in the file are taken out of their section " +
                "(a further copy of a field of the file is deleted). A field that a BP role uses is kept.");
        },

        upload: function (oModel, aRows, bFull) {
            var oOp = oModel.bindContext("/UploadSectionFields(...)");
            oOp.setParameter("mode", bFull ? "FULL" : "DELTA");
            oOp.setParameter("rows", aRows.map(function (r) {
                return { master_data_type: r.master_data_type, parent_section: r.parent_section, sub_section: r.sub_section, field: r.field };
            }));
            return oOp.execute("$direct").then(function () {
                var oRes = oOp.getBoundContext().getObject();
                var aMap = aRows.map(function (r) { return r._sheetRow; });
                (oRes.errors || []).forEach(function (e) { e.sheetRow = aMap[e.row - 1] || e.row; });
                return oRes;
            });
        },

        showResult: function (oRes) {
            if (oRes.success) { ValueTableIO.showSuccess(oRes, "Upload Field Assignment"); return; }
            var a = (oRes.errors || []).slice(0, 25).map(function (e) { return "Row " + e.sheetRow + ": " + e.message; });
            var iMore = (oRes.errors || []).length - a.length;
            MessageBox.error(oRes.message, {
                title: "Upload rejected",
                details: a.join("<br>") + (iMore > 0 ? "<br>… and " + iMore + " more" : ""),
                styleClass: "sapUiSizeCompact"
            });
        }
    };

    return SectionFieldIO;
});
