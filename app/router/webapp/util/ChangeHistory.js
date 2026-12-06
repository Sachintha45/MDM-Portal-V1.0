sap.ui.define([
    "sap/ui/core/format/DateFormat",
    "sap/ui/model/json/JSONModel"
], function (DateFormat, JSONModel) {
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
