sap.ui.define([
    "mdm/portal/util/PagerBar", "sap/ui/core/Element"
], function (PagerBar, Element) {
    "use strict";

    /**
     * Pager bar for the tables on the detail screens (same bar as the list screens, see PagerBar).
     * The bar sits under the table, at the bottom of its card (see .mdmPagedPanel in the CSS),
     * and is shown whether the table has rows or not. Paging is done on the rows the table has loaded.
     *
     * install(oRouter) attaches a pager to every table listed in TABLES, once its view exists.
     */
    // view name -> ids of the (read-only list) tables that get a pager
    var TABLES = {
        AccountGroupDetail:    ["fieldsTable"],
        BPCategoryDetail:      ["fieldsTable", "logTable"],
        BpRoleDetail:          ["fieldsTable", "prereqTable", "prereqRolesTable", "logTable"],
        FieldGroupDetail:      ["subGroupTable", "fieldsTable", "logTable"],
        FieldMasterDetail:     ["usageTable", "logTable"],
        ReleaseCodeDetail:     ["usersTable", "scopeTable", "usageTable", "logTable"],
        ReleaseCriteriaDetail: ["valuesTable", "usageTable", "logTable"],
        ReleaseStrategyDetail: ["criteriaValuesTable", "stepsTable", "logTable"],
        SearchHelpDetail:      ["usageTable"],
        ValueTableDetail:      ["usageTable", "historyTable"]
    };

    function viewNameOf(o) {
        while (o && !(o.isA && o.isA("sap.ui.core.mvc.View"))) { o = o.getParent && o.getParent(); }
        return o ? String(o.getViewName()).split(".").pop() : "";
    }

    function Pager(oTable) {
        var that = this;
        this._t = oTable;
        this._page = 1;
        this._size = 10;
        this._busy = false;
        this._pb = PagerBar.create({
            size: 10,
            onSize: function (n) { that._size = n; that._page = 1; that.apply(); },
            onGo: function (w) {
                that.go(w === "first" ? 1 : w === "prev" ? that._page - 1 : w === "next" ? that._page + 1 : that._pages());
            }
        });
        this._oBar = this._pb.control;

        var oParent = oTable.getParent(), sAgg = oTable.sParentAggregationName;
        if (!oParent || !sAgg) { return; }
        oParent.insertAggregation(sAgg, this._oBar, oParent.indexOfAggregation(sAgg, oTable) + 1);
        var o = oParent;
        while (o && !(o.isA && o.isA("sap.m.Panel"))) { o = o.getParent && o.getParent(); }
        if (o) { o.addStyleClass("mdmPagedPanel"); }
        oTable.attachUpdateFinished(function () { that.apply(); });
        this.apply();
    }

    // group headers are not records: only the real rows are counted and paged
    Pager.prototype._items = function () {
        return this._t.getItems().filter(function (it) { return !it.isA("sap.m.GroupHeaderListItem"); });
    };
    Pager.prototype._pages = function () { return Math.max(1, Math.ceil(this._items().length / this._size)); };
    Pager.prototype.go = function (n) { this._page = Math.min(Math.max(1, n), this._pages()); this.apply(); };

    Pager.prototype.apply = function () {
        // table.data("groupsOnly"): all group headers without their rows, no paging
        // (BP Role > Field Assignment, to drag the groups)
        var bGroupsOnly = !!this._t.data("groupsOnly");
        this._oBar.setVisible(!bGroupsOnly);
        if (bGroupsOnly) {
            this._t.getItems().forEach(function (it) { it.setVisible(it.isA("sap.m.GroupHeaderListItem")); });
            return;
        }
        var a = this._items(), n = a.length, pages = this._pages();
        if (this._page > pages) { this._page = pages; }
        var from = (this._page - 1) * this._size, to = from + this._size, i = 0, aHead = null, bAny = false;
        function flush() { if (aHead) { aHead.setVisible(bAny); } }
        this._t.getItems().forEach(function (it) {
            if (it.isA("sap.m.GroupHeaderListItem")) { flush(); aHead = it; bAny = false; return; }
            var show = i >= from && i < to; i++;
            if (show) { bAny = true; }
            if (it.getVisible() !== show) { it.setVisible(show); }
        });
        flush();
        this._pb.setState({ page: this._page, pages: pages, size: this._size, total: n });
    };

    return {
        install: function (oRouter) {
            var done = {};
            function scan() {
                Element.registry.forEach(function (o) {
                    if (done[o.getId()] || !(o.isA && o.isA("sap.m.Table"))) { return; }
                    var sId = o.getId().split("--").pop();
                    var aIds = TABLES[viewNameOf(o)];
                    if (aIds && aIds.indexOf(sId) >= 0 && o.getParent()) {
                        done[o.getId()] = new Pager(o);
                    }
                });
            }
            oRouter.attachRouteMatched(function () { setTimeout(scan, 0); setTimeout(scan, 800); });
        }
    };
});