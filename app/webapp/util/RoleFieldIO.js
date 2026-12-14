sap.ui.define([
    "sap/m/MessageBox",
    "sap/ui/model/Sorter",
    "mdm/portal/util/ValueTableIO",
    "mdm/portal/util/SectionFieldIO"
], function (MessageBox, Sorter, ValueTableIO, SectionFieldIO) {
    "use strict";

    // Excel upload / download of the BP roles, their fields and the fields' screen layout.
    // Sheet: BP Role ID | SAP Role Name | Description | BP Type | BP number required | Sequence no
    //        | Technical Field Name | Line Number | Line label | Position | Max Length
    //        | Description field position (None/Beside) | Required
    // One row per field of a role (the role columns repeated); a role without fields
    // has one row without a field. The data download adds Field ID / Field Label /
    // Field Status at the end for reference; the upload ignores them, so a downloaded
    // file can be changed and uploaded again.
    var HEAD = ["BP Role ID", "SAP Role Name", "Description", "BP Type", "BP number required", "Sequence no",
        "Technical Field Name", "Line Number", "Line label", "Position", "Max Length",
        "Description field position (None/Beside)", "Required"];
    var WIDTHS = [12, 14, 34, 16, 18, 12, 22, 12, 26, 10, 11, 20, 10];
    var readAll = SectionFieldIO._readAll, cell = SectionFieldIO._cell, stamp = SectionFieldIO._stamp;
    var TEMPLATE = "Use the template (Download > Download Template (Role Field Assignment)).";
    var yn = function (b) { return b ? "Yes" : "No"; };
    var nz = function (v) { return v === null || v === undefined ? "" : v; };

    var RoleFieldIO = {

        _loadRoles: function (oModel) {
            return readAll(oModel, "/BPRoles", ["role_id", "technical_name", "description", "sequence", "bp_type", "bp_number_required"],
                [new Sorter("sequence"), new Sorter("role_id")]);
        },

        // the role columns of a row
        _roleCells: function (r) {
            return [r.role_id, r.technical_name || "", r.description || "", r.bp_type || "", yn(r.bp_number_required),
                r.sequence === null || r.sequence === undefined ? "" : r.sequence];
        },

        // reference sheet: every BP role with its values, and how to fill the upload sheet
        _rolesSheet: function (X, aRoles) {
            var aoa = [HEAD.slice(0, 6)];
            aRoles.forEach(function (r) { aoa.push(RoleFieldIO._roleCells(r)); });
            aoa.push([]);
            [
                "BP Role ID: an existing ID updates that role (filled cells only; empty cells keep their value). An unknown ID, or an empty one with a new SAP Role Name, creates a new BP role (SAP Role Name and Description required).",
                "SAP Role Name: the S/4HANA BP role (e.g. FLCU00), at most 10 characters.",
                "BP number required / Required: Yes or No.  Sequence no: a whole number greater than 0.",
                "Technical Field Name: one row per field of the role (repeat the role columns); the Field ID also works. A new field is added as Optional (Required Yes: Required). For a field already in the role the filled cells are updated and empty cells keep their value; Required No makes a Required field Optional.",
                "Screen layout, per section of the field: fields with the same Line Number share one row of the screen, in the order of their Position (empty: the next free one). Line label: the label of the whole line (empty: the field labels joined with \" / \"); give it on one field of the line or the same on all.",
                "Max Length: the input length on this role's screen, at most the field's Max Length.  Description field position: None or Beside (the description of the value beside the input)."
            ].forEach(function (t) { aoa.push([t]); });
            var ws = X.utils.aoa_to_sheet(aoa);
            ws["!cols"] = WIDTHS.slice(0, 6).map(function (w) { return { wch: w }; });
            return ws;
        },

        _book: function (X, aoa, aWidths, aRoles) {
            var wb = X.utils.book_new();
            var ws = X.utils.aoa_to_sheet(aoa);
            ws["!cols"] = aWidths.map(function (w) { return { wch: w }; });
            X.utils.book_append_sheet(wb, ws, "Role Field Assignment");
            X.utils.book_append_sheet(wb, this._rolesSheet(X, aRoles), "BP Roles");
            return wb;
        },

        // ── Downloads ─────────────────────────────────────────────────
        downloadTemplate: function (oModel) {
            return Promise.all([ValueTableIO.loadXlsx(), this._loadRoles(oModel)]).then(function (a) {
                a[0].writeFile(RoleFieldIO._book(a[0], [HEAD], WIDTHS, a[1]), "Role_Field_Assignment_Template.xlsx");
            });
        },

        // Data: the given roles (role ids; all roles if none) with their fields, one row per field
        downloadData: function (oModel, aRoleIds) {
            return Promise.all([
                ValueTableIO.loadXlsx(), this._loadRoles(oModel),
                readAll(oModel, "/BPRoleFields", ["role_role_id", "field_field_id", "field_status", "sequence",
                    "line_number", "line_position", "line_label", "max_length", "desc_display"],
                    [new Sorter("role_role_id"), new Sorter("sequence")]),
                readAll(oModel, "/FieldMasters", ["field_id", "technical_name", "description"])
            ]).then(function (a) {
                var X = a[0], aRoles = a[1], aLinks = a[2];
                var mF = {}, mR = {}, mTech = {};
                a[3].forEach(function (f) {
                    mF[f.field_id] = f;
                    var t = String(f.technical_name || "").toUpperCase();
                    mTech[t] = (mTech[t] || 0) + 1;
                });
                // the technical name, or the Field ID where that name is not unique (so the file uploads back)
                var fieldName = function (sId) {
                    var f = mF[sId], t = f && String(f.technical_name || "").toUpperCase();
                    return t && mTech[t] === 1 ? f.technical_name : sId;
                };
                aRoles.forEach(function (r) { mR[r.role_id] = r; });
                var aIds = aRoleIds && aRoleIds.length ? aRoleIds : aRoles.map(function (r) { return r.role_id; });
                var aoa = [HEAD.concat(["Field ID", "Field Label", "Field Status"])];
                aIds.forEach(function (sRole) {
                    var r = mR[sRole];
                    if (!r) { return; }
                    var aL = aLinks.filter(function (l) { return l.role_role_id === sRole; });
                    if (!aL.length) { aoa.push(RoleFieldIO._roleCells(r)); return; }
                    aL.forEach(function (l) {
                        var f = mF[l.field_field_id] || {};
                        aoa.push(RoleFieldIO._roleCells(r).concat([fieldName(l.field_field_id), nz(l.line_number), l.line_label || "",
                            nz(l.line_position), nz(l.max_length), l.desc_display === "BESIDE" ? "Beside" : "None",
                            yn(l.field_status === "REQUIRED"), l.field_field_id, f.description || "", l.field_status || ""]));
                    });
                });
                X.writeFile(RoleFieldIO._book(X, aoa, WIDTHS.concat([12, 34, 12]), aRoles),
                    "Role_Field_Assignment_" + stamp() + ".xlsx");
            });
        },

        // ── Upload ────────────────────────────────────────────────────
        pickFile: function (fnFile) { ValueTableIO.pickFile(fnFile); },

        // Reads the sheet that has a "BP Role ID" (or "SAP Role Name") and a "Field ID" column.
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
                                var aH = a.length ? a[0].map(function (h) { return String(h || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }) : [];
                                if ((aH.indexOf("bproleid") >= 0 || aH.indexOf("saprolename") >= 0) &&
                                    (aH.indexOf("technicalfieldname") >= 0 || aH.indexOf("fieldid") >= 0)) { aoa = a; }
                            }
                            if (!aoa) { throw new Error("No sheet with \"BP Role ID\" and \"Technical Field Name\" columns found. " + TEMPLATE); }
                            resolve(RoleFieldIO._rows(aoa));
                        } catch (ex) { reject(ex); }
                    };
                    oReader.readAsArrayBuffer(oFile);
                });
            });
        },

        _rows: function (aoa) {
            var col = { id: -1, tech: -1, desc: -1, type: -1, bpno: -1, seq: -1, fieldTech: -1, fieldId: -1, fseq: -1,
                        line: -1, label: -1, pos: -1, maxLen: -1, dsc: -1, req: -1 };
            aoa[0].forEach(function (h, i) {
                var s = String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                if (s === "bproleid" || s === "roleid") { col.id = i; }
                else if (/^(saprolename|technicalname|rolename)$/.test(s)) { col.tech = i; }
                else if (s === "description" || s === "roledescription") { col.desc = i; }
                else if (s === "bptype") { col.type = i; }
                else if (/^bpnumberrequired|^bpnorequired/.test(s)) { col.bpno = i; }
                else if (/^(sequenceno|sequence|sequencenumber|rolesequence)$/.test(s)) { col.seq = i; }
                else if (s === "technicalfieldname" || s === "fieldname") { col.fieldTech = i; }
                else if (s === "fieldid") { col.fieldId = i; }
                else if (/^(fieldsequencenumber|fieldsequenceno|fieldsequence)$/.test(s)) { col.fseq = i; }
                else if (/^(linenumber|lineno|line)$/.test(s)) { col.line = i; }
                else if (s === "linelabel") { col.label = i; }
                else if (/^(position|lineposition|pos)$/.test(s)) { col.pos = i; }
                else if (/^(maxlength|maxlen)$/.test(s)) { col.maxLen = i; }
                else if (/^(de?s?cr?iption|desc)(field)?(position|postion|display)/.test(s)) { col.dsc = i; }
                else if (s === "required") { col.req = i; }
            });
            // Technical Field Name; a file of the old layout has Field ID instead
            var iField = col.fieldTech >= 0 ? col.fieldTech : col.fieldId;
            var aMissing = [];
            if (col.id < 0 && col.tech < 0) { aMissing.push("BP Role ID"); }
            if (iField < 0) { aMissing.push("Technical Field Name"); }
            if (aMissing.length) { throw new Error("Column(s) missing in the file: " + aMissing.join(", ") + ". " + TEMPLATE); }
            var aOut = [];
            aoa.slice(1).forEach(function (r, idx) {
                var o = { role_id: cell(r, col.id), sap_role_name: cell(r, col.tech), description: cell(r, col.desc),
                          bp_type: cell(r, col.type), bp_number_required: cell(r, col.bpno), role_sequence: cell(r, col.seq),
                          field: cell(r, iField), field_sequence: cell(r, col.fseq),
                          line_number: cell(r, col.line), line_label: cell(r, col.label), line_position: cell(r, col.pos),
                          max_length: cell(r, col.maxLen), desc_display: cell(r, col.dsc), required: cell(r, col.req),
                          _sheetRow: idx + 2 };
                var bAny = Object.keys(o).some(function (k) { return k !== "_sheetRow" && o[k]; });
                if (!bAny) { return; }
                aOut.push(o);
            });
            if (!aOut.length) { throw new Error("The file contains no rows."); }
            return aOut;
        },

        confirmUpload: function (aRows, fnGo) {
            var iRows = aRows.filter(function (r) { return r.field; }).length;
            MessageBox.confirm(aRows.length + " row(s) found in the file (" + iRows + " with a field).\n\n" +
                "Existing BP roles are updated with the filled cells, unknown ones are created. " +
                "New fields are added to their role as Optional (Required Yes: Required); for fields already in the role the filled cells are updated (screen layout, Required). " +
                "The file is checked first: if any row has an error, nothing is saved. Continue?", {
                title: "Upload Role Field Assignment", emphasizedAction: MessageBox.Action.OK,
                actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
                onClose: function (sAct) { if (sAct === MessageBox.Action.OK) { fnGo(); } }
            });
        },

        upload: function (oModel, aRows) {
            var oOp = oModel.bindContext("/UploadRoleFields(...)");
            oOp.setParameter("rows", aRows.map(function (r) {
                return { role_id: r.role_id, sap_role_name: r.sap_role_name, description: r.description, bp_type: r.bp_type,
                         bp_number_required: r.bp_number_required, role_sequence: r.role_sequence,
                         field: r.field, field_sequence: r.field_sequence,
                         line_number: r.line_number, line_label: r.line_label, line_position: r.line_position,
                         max_length: r.max_length, desc_display: r.desc_display, required: r.required };
            }));
            return oOp.execute("$direct").then(function () {
                var oRes = oOp.getBoundContext().getObject();
                var aMap = aRows.map(function (r) { return r._sheetRow; });
                (oRes.errors || []).forEach(function (e) { e.sheetRow = aMap[e.row - 1] || e.row; });
                return oRes;
            });
        },

        showResult: function (oRes) {
            if (oRes.success) { MessageBox.success(oRes.message, { title: "Upload Role Field Assignment" }); return; }
            SectionFieldIO.showResult(oRes);
        }
    };

    return RoleFieldIO;
});
