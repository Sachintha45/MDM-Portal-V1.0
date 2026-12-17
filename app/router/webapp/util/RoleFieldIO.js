sap.ui.define([
    "sap/m/MessageBox",
    "sap/ui/model/Sorter",
    "mdm/portal/util/ValueTableIO",
    "mdm/portal/util/SectionFieldIO"
], function (MessageBox, Sorter, ValueTableIO, SectionFieldIO) {
    "use strict";

    // Excel upload / download of the field assignment of the BP Roles list.
    // Same sheet as the Sections field assignment, plus Role:
    //   Master Data Type | Parent Section | Sub Section | Field Name | Role
    // One row per field and role (a field in two roles = two rows). Role = the
    // role's Technical Name. The section columns are
    // for reference only: this upload never changes a field's section.
    // The data download adds Field ID / Field Label / Role Description / Field Status
    // (end) for reference; the upload ignores them.
    var HEAD = SectionFieldIO.HEAD.concat(["Role"]);
    var WIDTHS = SectionFieldIO.WIDTHS.concat([14]);
    var readAll = SectionFieldIO._readAll, cell = SectionFieldIO._cell, stamp = SectionFieldIO._stamp;
    var TEMPLATE = "Use the template (Download > Download Template (Role Field Assignment)).";

    var RoleFieldIO = {

        _loadRoles: function (oModel) {
            return readAll(oModel, "/BPRoles", ["role_id", "technical_name", "description", "account_scope", "sequence"],
                [new Sorter("sequence"), new Sorter("role_id")]);
        },

        // reference sheet: every BP role with its Technical Name
        _rolesSheet: function (X, aRoles) {
            var aoa = [["Role", "Role Description", "BP Role ID"]];
            aRoles.forEach(function (r) {
                aoa.push([r.technical_name || "", r.description || "", r.role_id]);
            });
            aoa.push([]);
            aoa.push(["Role = the role's Technical Name."]);
            aoa.push(["A field can be in several roles: one row per role. Master Data Type / Parent / Sub Section are for reference only: the upload does not change sections."]);
            var ws = X.utils.aoa_to_sheet(aoa);
            ws["!cols"] = [{ wch: 14 }, { wch: 34 }, { wch: 12 }];
            return ws;
        },

        _book: function (X, aoa, aWidths, o, aRoles) {
            var wb = X.utils.book_new();
            var ws = X.utils.aoa_to_sheet(aoa);
            ws["!cols"] = aWidths.map(function (w) { return { wch: w }; });
            X.utils.book_append_sheet(wb, ws, "Role Field Assignment");
            X.utils.book_append_sheet(wb, this._rolesSheet(X, aRoles), "Roles");
            X.utils.book_append_sheet(wb, SectionFieldIO._sectionsSheet(X, o), "Sections");
            return wb;
        },

        // ── Downloads ─────────────────────────────────────────────────
        downloadTemplate: function (oModel) {
            return Promise.all([ValueTableIO.loadXlsx(), SectionFieldIO._load(oModel), this._loadRoles(oModel)]).then(function (a) {
                a[0].writeFile(RoleFieldIO._book(a[0], [HEAD], WIDTHS, a[1], a[2]), "Role_Field_Assignment_Template.xlsx");
            });
        },

        // Data: the fields of the given roles (role ids; all roles if none), one row per field and role
        downloadData: function (oModel, aRoleIds) {
            return Promise.all([
                ValueTableIO.loadXlsx(), SectionFieldIO._load(oModel), this._loadRoles(oModel),
                readAll(oModel, "/BPRoleFields", ["role_role_id", "field_field_id", "field_status", "sequence"],
                    [new Sorter("role_role_id"), new Sorter("sequence")]),
                readAll(oModel, "/FieldMasters", ["field_id", "technical_name", "description",
                    "main_group_group_id", "sub_group_group_id"])
            ]).then(function (a) {
                var X = a[0], o = a[1], aRoles = a[2], aLinks = a[3];
                var mG = {}, mF = {}, mR = {};
                o.groups.forEach(function (g) { mG[g.group_id] = g; });
                a[4].forEach(function (f) { mF[f.field_id] = f; });
                aRoles.forEach(function (r) { mR[r.role_id] = r; });
                var name = SectionFieldIO._namer(o.groups, o.mdtText);
                var aIds = aRoleIds && aRoleIds.length ? aRoleIds : aRoles.map(function (r) { return r.role_id; });
                var aoa = [HEAD.concat(["Field ID", "Field Label", "Role Description", "Field Status"])];
                aIds.forEach(function (sRole) {
                    var r = mR[sRole];
                    if (!r) { return; }
                    aLinks.filter(function (l) { return l.role_role_id === sRole; }).forEach(function (l) {
                        var f = mF[l.field_field_id] || { field_id: l.field_field_id };
                        var gMain = f.main_group_group_id && mG[f.main_group_group_id];
                        var gSub = f.sub_group_group_id && mG[f.sub_group_group_id];
                        aoa.push([
                            gMain ? o.mdtText(gMain.master_data_type_master_data_type_id) : "",
                            gMain ? name(gMain) : "", gMain && gSub ? name(gSub) : "",
                            f.technical_name || "", r.technical_name || r.role_id,
                            f.field_id, f.description || "", r.description || "", l.field_status || ""
                        ]);
                    });
                });
                X.writeFile(RoleFieldIO._book(X, aoa, WIDTHS.concat([10, 34, 30, 12]), o, aRoles),
                    "Role_Field_Assignment_" + stamp() + ".xlsx");
            });
        },

        // ── Upload ────────────────────────────────────────────────────
        pickFile: function (fnFile) { ValueTableIO.pickFile(fnFile); },

        // Reads the sheet that has a "Field Name" and a "Role" column.
        parseFile: function (oFile) {
            return ValueTableIO.loadXlsx().then(function (X) {
                return new Promise(function (resolve, reject) {
                    var oReader = new FileReader();
                    oReader.onerror = function () { reject(new Error("The file could not be read.")); };
                    oReader.onload = function (e) {
                        try {
                            var wb = X.read(e.target.result, { type: "array" });
                            var aoa = null;
                            var isHead = function (re) { return function (h) { return re.test(String(h)); }; };
                            for (var k = 0; k < wb.SheetNames.length && !aoa; k++) {
                                var a = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[k]], { header: 1, raw: false, defval: "", blankrows: true });
                                if (a.length && a[0].some(isHead(/^\s*field\s*name\s*$/i)) && a[0].some(isHead(/^\s*role\s*$/i))) { aoa = a; }
                            }
                            if (!aoa) { throw new Error("No sheet with a \"Field Name\" and a \"Role\" column found. " + TEMPLATE); }
                            resolve(RoleFieldIO._rows(aoa));
                        } catch (ex) { reject(ex); }
                    };
                    oReader.readAsArrayBuffer(oFile);
                });
            });
        },

        _rows: function (aoa) {
            var col = { mdt: -1, parent: -1, sub: -1, field: -1, role: -1 };
            aoa[0].forEach(function (h, i) {
                var s = String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                if (/^(masterdatatype|mdt)$/.test(s)) { col.mdt = i; }
                else if (/^(parentsection|mainsection|parent|section)$/.test(s)) { col.parent = i; }
                else if (/^(subsection|sub)$/.test(s)) { col.sub = i; }
                else if (/^(fieldname|field|fieldtechnicalname|technicalname)$/.test(s)) { col.field = i; }
                else if (/^(role|bprole|roletechnicalname)$/.test(s)) { col.role = i; }
            });
            var aMissing = [];
            if (col.field < 0) { aMissing.push("Field Name"); }
            if (col.role < 0) { aMissing.push("Role"); }
            if (aMissing.length) { throw new Error("Column(s) missing in the file: " + aMissing.join(", ") + ". " + TEMPLATE); }
            var aOut = [];
            aoa.slice(1).forEach(function (r, idx) {
                var o = { master_data_type: cell(r, col.mdt), parent_section: cell(r, col.parent), sub_section: cell(r, col.sub),
                          field: cell(r, col.field), role: cell(r, col.role), _sheetRow: idx + 2 };
                if (!o.master_data_type && !o.parent_section && !o.sub_section && !o.field && !o.role) { return; }
                aOut.push(o);
            });
            if (!aOut.length) { throw new Error("The file contains no rows."); }
            return aOut;
        },

        confirmUpload: function (aRows, fnGo) {
            var iRows = aRows.filter(function (r) { return r.field; }).length;
            MessageBox.confirm(iRows + " role assignment row(s) found in the file.\n\n" +
                "Each field is added to the BP role of its row (as Optional; fields already in the role are kept as they are). " +
                "Sections are not changed (the section columns are ignored). " +
                "The file is checked first: if any row has an error, nothing is saved. Continue?", {
                title: "Upload Role Field Assignment", emphasizedAction: MessageBox.Action.OK,
                actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
                onClose: function (sAct) { if (sAct === MessageBox.Action.OK) { fnGo(); } }
            });
        },

        upload: function (oModel, aRows) {
            var oOp = oModel.bindContext("/UploadRoleFields(...)");
            oOp.setParameter("rows", aRows.map(function (r) {
                return { master_data_type: r.master_data_type, parent_section: r.parent_section, sub_section: r.sub_section,
                         field: r.field, role: r.role };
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
