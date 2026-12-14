sap.ui.define([
    "sap/ui/core/format/DateFormat",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter"
], function (DateFormat, JSONModel, Filter, FilterOperator, Sorter) {
    "use strict";

    // Change History tab shared by the detail pages: "Created" and "Last changed"
    // (event, user, time) taken from the record itself. The page needs a model
    // named "history" (setupModel) and the table in its Change History tab.
    var oFmt = DateFormat.getDateTimeInstance({ style: "medium" });
    var fmt = function (v) { return v ? oFmt.format(new Date(v)) : "—"; };

    return {
        setupModel: function (oView) {
            oView.setModel(new JSONModel({ items: [] }), "history");
        },

        // ── Detailed log (Screen Setup pages) ─────────────────────────────
        // One row per changed parameter, from the server's AuditLog:
        //   { on, by, action, param, oldv, newv, first }
        // sEntity / sKey: AuditLog entity_name / entity_key (e.g. "FieldMaster", "BPF002").
        // Records created before the log existed get a "Created" row from createdAt / createdBy.
        loadLog: function (oView, sEntity, sKey, sRecPath) {
            var oHist = oView.getModel("history");
            if (!oHist) { return Promise.resolve(); }
            if (!sKey) { oHist.setProperty("/items", []); return Promise.resolve(); }
            var oModel = oView.getModel();
            var that = this;
            var pLog = oModel.bindList("/AuditLogs", null, [new Sorter("acted_at", true)], [
                new Filter("entity_name", FilterOperator.EQ, sEntity),
                new Filter("entity_key", FilterOperator.EQ, sKey)
            ], { $$groupId: "$direct" }).requestContexts(0, 500)
                .then(function (a) { return a.map(function (c) { return c.getObject(); }); })
                .catch(function () { return []; });
            var oCtx = oView.getBindingContext();
            var sPath = sRecPath || (oCtx && oCtx.getPath && !oCtx.isTransient() ? oCtx.getPath() : "");
            var pRec = sPath
                ? oModel.bindContext(sPath, null, { $select: "createdAt,createdBy", $$groupId: "$direct" })
                    .requestObject().catch(function () { return null; })
                : Promise.resolve(null);
            return Promise.all([pLog, pRec]).then(function (r) {
                var aRows = [];
                r[0].forEach(function (oLog) { aRows = aRows.concat(that._logRows(oLog, sKey)); });
                var bCreated = r[0].some(function (l) { return l.action === "CREATE"; });
                var oRec = r[1];
                if (!bCreated && oRec && oRec.createdAt) {
                    aRows.push({ on: fmt(oRec.createdAt), by: oRec.createdBy || "—", action: "Created", state: "Success",
                        param: "—", oldv: "", newv: "", first: true });
                }
                oHist.setProperty("/items", aRows);
            }).catch(function () { oHist.setProperty("/items", []); });
        },

        _ACTIONS: { CREATE: ["Created", "Success"], UPDATE: ["Changed", "Warning"], DELETE: ["Deleted", "Error"] },
        _SKIP: ["createdAt", "createdBy", "modifiedAt", "modifiedBy", "ID", "last_loaded_at"],
        _LABELS: {
            is_active: "Active", active: "Active", technical_name: "Technical Name", description: "Description",
            data_type: "Data Type", display_type: "Display Type", grid: "Grid", length: "Length", min_length: "Min Length",
            decimals: "Decimals", sap_validation: "SAP Level Validation", sap_check_id: "Check ID",
            long_description: "Description", source_table: "Backend Table ID",
            backend_table: "Backend Table", source: "Source", max_results: "Max Results", level: "Level",
            role_assigned: "Assigned to BP Role", role_removed: "Removed from BP Role",
            field_assigned: "Field Assigned", field_removed: "Field Removed",
            value_table_value_table_id: "Reference Data Table", search_help_search_help_id: "Search Help",
            validation_validation_id: "Validation Rule", master_data_type_master_data_type_id: "Master Data Type",
            main_group_group_id: "Main Section", sub_group_group_id: "Sub Section", parent_group_id: "Parent Section"
        },

        // "field1_tech_name" -> "Field1 Tech Name"; "search_help_search_help_id" -> "Search Help"
        // per screen: a field's description is called "Label"
        _ENTITY_LABELS: {
            FieldMaster: { description: "Label" },
            // entries written before the API Mappings columns were renamed
            APIFieldMapping: { "API Entity": "API Name", "Segment": "API Segment" }
        },

        _label: function (k, sEntity) {
            var oEnt = this._ENTITY_LABELS[sEntity];
            if (oEnt && oEnt[k]) { return oEnt[k]; }
            if (this._LABELS[k]) { return this._LABELS[k]; }
            if (/[A-Z ]/.test(k)) { return k; }               // already readable (written that way by the server)
            var w = k.replace(/_id$/, "").split("_");
            var h = w.length / 2;
            if (w.length % 2 === 0 && w.slice(0, h).join("_") === w.slice(h).join("_")) { w = w.slice(0, h); }
            return w.map(function (s) { return s.charAt(0).toUpperCase() + s.slice(1); }).join(" ");
        },

        _val: function (v) {
            if (v === null || v === undefined || v === "") { return "—"; }
            if (v === true) { return "Yes"; }
            if (v === false) { return "No"; }
            if (typeof v === "object") { return JSON.stringify(v); }
            return String(v);
        },

        _parse: function (s) {
            if (!s) { return null; }
            if (typeof s === "object") { return s; }
            try { return JSON.parse(s); } catch (e) { return { Value: s }; }
        },

        // one log entry -> rows for the parameters that differ between before and after
        _logRows: function (oLog, sKey) {
            var that = this;
            var oA = this._ACTIONS[oLog.action] || [oLog.action, "None"];
            var head = { on: fmt(oLog.acted_at), by: oLog.actor || "—", action: oA[0], state: oA[1] };
            var b = this._parse(oLog.before_value) || {}, a = this._parse(oLog.after_value) || {};
            var aRows = [];
            if (oLog.action === "CREATE" || oLog.action === "DELETE") {
                aRows.push({ param: "—", oldv: "", newv: "" });
            } else {
                var aKeys = Object.keys(b).concat(Object.keys(a).filter(function (k) { return !(k in b); }));
                aKeys.forEach(function (k) {
                    if (that._SKIP.indexOf(k) >= 0) { return; }
                    var vb = that._val(b[k]), va = that._val(a[k]);
                    if (vb === va) { return; }
                    if (va === sKey && vb === "—") { return; }      // the record's own key
                    aRows.push({ param: that._label(k, oLog.entity_name), oldv: vb, newv: va });
                });
            }
            return aRows.map(function (r, i) {
                return Object.assign({}, head, r, { first: i === 0 });
            });
        },

        // sPath: entity path of the record, e.g. "/ValidationRules('VAL_X')"; when omitted the
        // page's own binding context is used
        load: function (oView, sPath) {
            var oHist = oView.getModel("history");
            if (!oHist) { return; }
            var oCtx = oView.getBindingContext();
            var sP = sPath || (oCtx && oCtx.getPath());
            if (!sP) { oHist.setProperty("/items", []); return; }
            oView.getModel().bindContext(sP, null, { $select: "createdAt,createdBy,modifiedAt,modifiedBy", $$groupId: "$direct" })
                .requestObject().then(function (o) {
                    o = o || {};
                    var a = [];
                    if (o.createdAt) { a.push({ event: "Created", by: o.createdBy || "—", on: fmt(o.createdAt) }); }
                    if (o.modifiedAt && o.modifiedAt !== o.createdAt) { a.push({ event: "Last changed", by: o.modifiedBy || "—", on: fmt(o.modifiedAt) }); }
                    oHist.setProperty("/items", a);
                }).catch(function () { oHist.setProperty("/items", []); });
        }
    };
});
