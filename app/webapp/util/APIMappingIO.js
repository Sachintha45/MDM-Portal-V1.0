sap.ui.define([
    "sap/m/MessageBox", "sap/m/Dialog", "sap/m/Button", "sap/m/Text", "sap/m/Table", "sap/m/Column", "sap/m/ColumnListItem",
    "sap/ui/model/json/JSONModel",
    "mdm/portal/util/ValueTableIO",
    "mdm/portal/util/SectionFieldIO"
], function (MessageBox, Dialog, Button, Text, Table, Column, ColumnListItem, JSONModel, ValueTableIO, SectionFieldIO) {
    "use strict";

    // Excel download / upload of the S/4HANA API field mappings (Screen Setup > API Mappings).
    // Sheet: API Name | API Segment | API Property | Technical Field Name | Suggested Field Name
    // Key: API Name + API Segment + API Property. API Name is saved as it is in the file.
    // The download is the whole API field list: every mapping (saved, else the built-in
    // suggestion) plus the API properties nobody is mapped to yet (Technical Field Name
    // empty, the usual SAP name in Suggested Field Name). The upload updates the
    // saved mappings with the filled cells and adds new ones, nothing is removed; Suggested Field Name is only for reading. Rows
    // without a Technical Field Name are saved with an empty name (not mapped yet; the
    // field is picked on the detail page). A row updates the saved mapping of its API
    // property or is new.
    var HEAD = ["API Name", "API Segment", "API Property", "Technical Field Name", "Suggested Field Name"];
    var WIDTHS = [40, 48, 32, 24, 22];
    var cell = SectionFieldIO._cell, stamp = SectionFieldIO._stamp;
    var TITLE = "Upload API Mappings";

    var NOTES = [
        "Key fields: API Name, API Segment and API Property. A combination may be in the file several times only when every row has its own Technical Field Name (e.g. BirthDate with BIRTHDT and with GBDAT): the field that is filled is sent. A row changes the saved mapping with the same key, or adds it if there is none.",
        "Technical Field Name: the technical name (or source field) of a screen field or grid column in Maintain Fields, or <source table>.<name> where the same name means something different per table (e.g. KNVV.WAERS). It may be empty: the API property is saved without a field, and you can pick the field later on the screen. A name that is filled but not in Maintain Fields is rejected. A field can be used in one row only.",
        "API Segment / API Property: where the value goes in API_BUSINESS_PARTNER. The API Segment is the name of the S/4HANA entity (A_BusinessPartner, A_BusinessPartnerAddress, A_CustomerSalesArea …) as in this list. The short names of earlier files (header, address, sales …) still work.",
        "Data of a company code, sales area or purchasing organization (also its texts, dunning, withholding tax, tax classification and partner functions) is only sent when the same role and instance of the request has that company code, sales area or purchasing organization. Segments of a customer are only sent for customer roles, segments of a supplier only for supplier roles.",
        "Special API Segments: A_BusinessPartner (name by BP category) → API Property 1-4 (name line, property depends on the BP category); A_BusinessPartnerTaxNumber (category from country) → the tax number digit 0-5 (tax category from the address country); A_Customer.Supplier / A_Supplier.Customer → no API Property (linked vendor / customer).",
        "BP number, address ID, customer, supplier and the company code / sales area of a text, dunning … row are set by the portal. The BP category and grouping come from the request. Fields mapped to them are not sent.",
        "To map an API property that is not mapped yet, fill its Technical Field Name (see Suggested Field Name), or open it on the API Mappings screen and choose Edit.",
        "API Name: any name up to 80 characters. It is saved and shown exactly as it is in the file, the portal does not check or change it. It may be empty. Where a value goes in S/4HANA is decided by API Segment and API Property: two rows that differ only in API Name send to the same place.",
        "The upload updates the saved API mappings with the filled cells and adds new ones, also rows without a Technical Field Name. An empty cell keeps the saved value, and a mapping that is not in the file stays as it is. To move a field to another API property, put both rows in the file: the new one with the field name, the old one without. Rows with an error are not saved and are listed after the upload; the other rows are saved. Suggested Field Name in the file is ignored.",
        "The saved mappings are used when a request is posted to S/4HANA. An API property without a Technical Field Name is not sent: clear the name on the API Mappings screen to stop sending a field. The same is true for an API property that is not in the list."
    ];

    var APIMappingIO = {

        // the API field list from the server (APIFieldList function)
        loadFieldList: function (oModel) {
            var oOp = oModel.bindContext("/APIFieldList(...)");
            return oOp.execute("$direct").then(function () {
                var o = oOp.getBoundContext().getObject();
                return Array.isArray(o) ? o : (o && o.value) || [];
            });
        },

        download: function (oModel) {
            return Promise.all([ValueTableIO.loadXlsx(), this.loadFieldList(oModel)]).then(function (a) {
                var X = a[0];
                var aoa = [HEAD];
                a[1].forEach(function (r) {
                    aoa.push([r.api_entity || "", r.segment || "", r.api_property || "", r.field_name || "", r.suggested_name || ""]);
                });
                var wb = X.utils.book_new();
                var ws = X.utils.aoa_to_sheet(aoa);
                ws["!cols"] = WIDTHS.map(function (w) { return { wch: w }; });
                ws["!autofilter"] = { ref: X.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: aoa.length - 1, c: HEAD.length - 1 } }) };
                X.utils.book_append_sheet(wb, ws, "API Mappings");
                var wn = X.utils.aoa_to_sheet([["How to fill the API Mappings sheet"], []].concat(NOTES.map(function (t) { return [t]; })));
                wn["!cols"] = [{ wch: 140 }];
                X.utils.book_append_sheet(wb, wn, "Notes");
                X.writeFile(wb, "API_Field_Mappings_" + stamp() + ".xlsx");
                return a[1].length;
            });
        },

        // ── Upload ────────────────────────────────────────────────────
        pickFile: function (fnFile) { ValueTableIO.pickFile(fnFile); },

        // Reads the sheet that has a "Technical Field Name" and an "API Segment" column.
        // Files downloaded before the columns were renamed (API Entity, Segment) still work.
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
                                var aH = a.length ? a[0].map(APIMappingIO._key) : [];
                                if (aH.indexOf("technicalfieldname") >= 0 && aH.some(APIMappingIO._isSegment)) { aoa = a; }
                            }
                            if (!aoa) { throw new Error("No sheet with \"Technical Field Name\" and \"API Segment\" columns found. Use the file from Download API Field List."); }
                            resolve(APIMappingIO._rows(aoa));
                        } catch (ex) { reject(ex); }
                    };
                    oReader.readAsArrayBuffer(oFile);
                });
            });
        },

        _key: function (h) { return String(h || "").toLowerCase().replace(/[^a-z0-9]/g, ""); },

        // "API Segmant" is how the column is written in some mapping files
        _isSegment: function (s) { return ["apisegment", "segment", "apisegmant"].indexOf(s) >= 0; },

        _rows: function (aoa) {
            var col = { ent: -1, name: -1, seg: -1, prop: -1 };
            aoa[0].forEach(function (h, i) {
                var s = APIMappingIO._key(h);
                if (s === "apiname" || s === "apientity") { col.ent = i; }
                else if (s === "technicalfieldname") { col.name = i; }
                else if (APIMappingIO._isSegment(s)) { col.seg = i; }
                else if (s === "apiproperty") { col.prop = i; }
            });
            if (col.prop < 0) { throw new Error("Column \"API Property\" missing in the file. Use the file from Download API Field List."); }
            var aOut = [];
            aoa.slice(1).forEach(function (r, idx) {
                var o = { api_entity: col.ent < 0 ? "" : cell(r, col.ent), field_name: cell(r, col.name), segment: cell(r, col.seg), api_property: cell(r, col.prop), _sheetRow: idx + 2 };
                if (!o.api_entity && !o.field_name && !o.segment && !o.api_property) { return; }
                aOut.push(o);
            });
            if (!aOut.length) { throw new Error("The file contains no rows."); }
            return aOut;
        },

        confirmUpload: function (aRows, fnGo) {
            var iMapped = aRows.filter(function (r) { return r.field_name; }).length;
            MessageBox.confirm(aRows.length + " row(s) found in the file, " + iMapped + " with a Technical Field Name.\n" +
                (iMapped < aRows.length ? "Rows without one are saved without a field; you can pick the field later on the screen.\n" : "") + "\n" +
                ValueTableIO.UPLOAD_RULE + "\n\n" +
                "Rows with an error are not saved and are listed afterwards; the other rows are saved. Continue?", {
                title: TITLE, emphasizedAction: MessageBox.Action.OK,
                actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
                onClose: function (sAct) { if (sAct === MessageBox.Action.OK) { fnGo(); } }
            });
        },

        upload: function (oModel, aRows) {
            var oOp = oModel.bindContext("/UploadAPIMappings(...)");
            oOp.setParameter("rows", aRows.map(function (r) {
                return { api_entity: r.api_entity || "", field_name: r.field_name, segment: r.segment, api_property: r.api_property };
            }));
            return oOp.execute("$direct").then(function () {
                var oRes = oOp.getBoundContext().getObject();
                var aMap = aRows.map(function (r) { return r._sheetRow; });
                (oRes.errors || []).forEach(function (e) { e.sheetRow = aMap[e.row - 1] || e.row; });
                return oRes;
            });
        },

        showResult: function (oRes) {
            if (oRes.success) { MessageBox.success(oRes.message, { title: TITLE }); return; }
            // saved rows and / or rows with errors: the summary, then every error with its Excel row
            var bSaved = (oRes.created + oRes.updated + oRes.unchanged) > 0;
            var oModel = new JSONModel({ items: oRes.errors || [] });
            oModel.setSizeLimit(10000);
            var oTable = new Table({
                fixedLayout: true, growing: true, growingThreshold: 100,
                columns: [
                    new Column({ width: "6rem", header: new Text({ text: "Excel Row" }) }),
                    new Column({ header: new Text({ text: "Error" }) })
                ],
                items: { path: "/items", template: new ColumnListItem({
                    cells: [new Text({ text: "{sheetRow}" }), new Text({ text: "{message}" })]
                }) }
            });
            oTable.addStyleClass("sapMDMFormalTable mdmCompactRows");
            oTable.setModel(oModel);
            var oDlg = new Dialog({
                title: bSaved ? "Uploaded with Errors" : "Nothing Uploaded", state: bSaved ? "Warning" : "Error",
                contentWidth: "48rem", resizable: true, draggable: true,
                content: [new Text({ text: oRes.message }).addStyleClass("sapUiSmallMargin"), oTable],
                endButton: new Button({ text: "Close", press: function () { oDlg.close(); } }),
                afterClose: function () { oDlg.destroy(); }
            });
            oDlg.addStyleClass("sapUiSizeCompact");
            oDlg.open();
        }
    };

    return APIMappingIO;
});
