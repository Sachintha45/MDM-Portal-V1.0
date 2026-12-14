sap.ui.define([
    "sap/ui/model/Filter"
], function (Filter) {
    "use strict";

    /**
     * Header filters of the list pages narrow each other down: a dropdown only offers the values
     * that still occur in the rows matching the OTHER filters of the page. Example: Search Help
     * ID "sh001" typed → the Reference Data Table dropdown only shows that search help's table.
     *
     * A dropdown's own choice never narrows itself (so it can always be changed), "All" (key "")
     * always stays, and the value that is selected stays. Values that do not occur are hidden
     * (disabled items are not listed by ComboBox / Select).
     *
     * No page code: installed once by the Component; the pages are listed here.
     *   view name → table id and { dropdown id: property of the table rows it filters on }
     */
    var PAGES = {
        FieldMaster:       { table: "fieldTable",      fields: { filterMasterDataType: "master_data_type_master_data_type_id", filterActive: "active" } },
        SearchHelps:       { table: "searchHelpTable", fields: { filterVt: "value_table_id", filterActive: "is_active" } },
        ValueTables:       { table: "valueTable",      fields: { filterActive: "is_active" } },
        BPRoles:           { table: "roleTable",       fields: { filterMDT: "account_scope", filterStatus: "active" } },
        BPCategories:      { table: "catTable",        fields: { filterCategory: "category_id", filterStatus: "active" } },
        AccountGroups:     { table: "agTable",         fields: { filterType: "type", filterStatus: "active" } },
        ReleaseCodes:      { table: "codesTable",      fields: { filterAppliesTo: "master_data_type_master_data_type_id", filterStatus: "active" } },
        ReleaseCriteria:   { table: "criteriaTable",   fields: { filterAppliesTo: "master_data_type_master_data_type_id", filterStatus: "active" } },
        ReleaseStrategies: { table: "strategiesTable", fields: { filterAppliesTo: "master_data_type_master_data_type_id", filterStatus: "active" } },
        MyRequests:        { table: "crTable",         fields: { selStatus: "status", selType: "request_type" } }
    };

    // the filters without the ones on sPath (the dropdown's own choice)
    function strip(aFilters, sPath) {
        var aOut = [];
        (aFilters || []).forEach(function (f) {
            var aSub = f.getFilters && f.getFilters();
            if (aSub && aSub.length) {
                var aKeep = strip(aSub, sPath);
                if (aKeep.length) { aOut.push(new Filter({ filters: aKeep, and: !!f.bAnd })); }
            } else if (f.getPath && f.getPath() !== sPath) {
                aOut.push(f);
            }
        });
        return aOut;
    }

    function describe(aFilters) {
        return JSON.stringify((aFilters || []).map(function (f) {
            var aSub = f.getFilters && f.getFilters();
            return aSub && aSub.length ? [f.bAnd, JSON.parse(describe(aSub))] : [f.getPath(), f.getOperator(), String(f.getValue1())];
        }));
    }

    // show only the allowed values of one dropdown (plus "All" and the current choice)
    function applyAllowed(oCtrl, oAllowed) {
        oCtrl.data("mdmCascadeAllowed", oAllowed);
        var sSel = oCtrl.getSelectedKey ? oCtrl.getSelectedKey() : "";
        oCtrl.getItems().forEach(function (oItem) {
            var k = oItem.getKey ? String(oItem.getKey()) : "";
            oItem.setEnabled(!oAllowed || k === "" || k === sSel || oAllowed.has(k));
        });
        // items that come from a binding are created again when it changes: apply again then
        var oIB = oCtrl.getBinding && oCtrl.getBinding("items");
        if (oIB && !oCtrl.data("mdmCascadeHooked")) {
            oCtrl.data("mdmCascadeHooked", true);
            oIB.attachChange(function () {
                setTimeout(function () { applyAllowed(oCtrl, oCtrl.data("mdmCascadeAllowed")); }, 0);
            });
        }
    }

    function refresh(oView, oCfg, oState) {
        var oTable = oView.byId(oCfg.table);
        var oB = oTable && oTable.getBinding("items");
        if (!oB || !oB.getFilters || !oB.getResolvedPath) { return; }
        var sPath = oB.getResolvedPath();
        if (!sPath) { return; }
        var aApp = oB.getFilters("Application") || [];
        var oModel = oB.getModel();
        Object.keys(oCfg.fields).forEach(function (sId) {
            var oCtrl = oView.byId(sId);
            if (!oCtrl || !oCtrl.getItems) { return; }
            var sProp = oCfg.fields[sId];
            var aRest = strip(aApp, sProp);
            var sSig = sPath + "|" + describe(aRest);
            if (oState[sId] === sSig) { applyAllowed(oCtrl, oCtrl.data("mdmCascadeAllowed")); return; }
            oState[sId] = sSig;
            if (!aRest.length) { applyAllowed(oCtrl, null); return; }      // no other filter: every value
            oModel.bindList(sPath, null, [], aRest, { $select: sProp, $$groupId: "$direct" })
                .requestContexts(0, 10000).then(function (aCtx) {
                    if (oState[sId] !== sSig) { return; }                  // filters changed meanwhile
                    var oSet = new Set();
                    aCtx.forEach(function (c) {
                        var v = c.getProperty(sProp);
                        if (v !== null && v !== undefined) { oSet.add(String(v)); }
                    });
                    applyAllowed(oCtrl, oSet);
                }).catch(function () { oState[sId] = null; applyAllowed(oCtrl, null); });
        });
    }

    function hook(oView) {
        if (!oView || oView.data("mdmCascade")) { return; }
        var sName = (oView.getViewName && oView.getViewName()) || "";
        var oCfg = PAGES[sName.split(".").pop()];
        if (!oCfg) { return; }
        var oTable = oView.byId(oCfg.table);
        if (!oTable) { return; }
        oView.data("mdmCascade", true);
        var oState = {}, iTimer = null;
        var fnRun = function () {
            clearTimeout(iTimer);
            iTimer = setTimeout(function () { refresh(oView, oCfg, oState); }, 150);
        };
        oTable.attachUpdateFinished(fnRun);
        fnRun();
    }

    return {
        install: function (oRouter) {
            oRouter.attachRouteMatched(function (oEvent) {
                var oView = oEvent.getParameter("view");
                // the view of the route may still be on its way: try again shortly
                if (oView) { hook(oView); } else { setTimeout(function () { hook(oEvent.getParameter("view")); }, 500); }
            });
        }
    };
});
