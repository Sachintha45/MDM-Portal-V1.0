sap.ui.define([
    "sap/m/OverflowToolbar", "sap/m/ToolbarSpacer", "sap/m/ToolbarSeparator",
    "sap/m/Text", "sap/m/Label", "sap/m/Select", "sap/m/Button", "sap/ui/core/Item", "sap/ui/core/Element"
], function (OverflowToolbar, ToolbarSpacer, ToolbarSeparator, Text, Label, Select, Button, Item, Element) {
    "use strict";

    /**
     * Pager bar for the tables on the detail screens. The bar sits under the table, is
     * pinned to the bottom of the page (see .mdmPagedPanel in the CSS) and is shown
     * whether the table has rows or not. Paging is done on the rows the table has loaded.
     *
     * install(oRouter) attaches a pager to every table listed in TABLES, once its view exists.
     */
    var SIZES = ["10", "25", "50", "100"];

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
        ValidationRuleDetail:  ["usageTable"],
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
        this._oRange = new Text({ text: "0–0 of 0" });
        this._oSize = new Select({
            width: "5rem", selectedKey: "10",
            items: SIZES.map(function (n) { return new Item({ key: n, text: n }); }),
            change: function () { that._size = parseInt(that._oSize.getSelectedKey(), 10) || 10; that._page = 1; that.apply(); }
        });
        this._oFirst = new Button({ icon: "sap-icon://close-command-field", type: "Transparent", tooltip: "First page", press: function () { that.go(1); } });
        this._oPrev  = new Button({ icon: "sap-icon://navigation-left-arrow", type: "Transparent", tooltip: "Previous page", press: function () { that.go(that._page - 1); } });
        this._oText  = new Text({ text: "Page 1 of 1", wrapping: false });
        this._oNext  = new Button({ icon: "sap-icon://navigation-right-arrow", type: "Transparent", tooltip: "Next page", press: function () { that.go(that._page + 1); } });
        this._oLast  = new Button({ icon: "sap-icon://open-command-field", type: "Transparent", tooltip: "Last page", press: function () { that.go(that._pages()); } });
        this._oBar = new OverflowToolbar({
            content: [this._oRange, new ToolbarSpacer(), new Label({ text: "Rows per page" }), this._oSize, new ToolbarSeparator(),
                      this._oFirst, this._oPrev, this._oText, this._oNext, this._oLast]
        }).addStyleClass("mdmPagerBar");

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
        this._oRange.setText(n ? (from + 1) + "–" + Math.min(to, n) + " of " + n : "0–0 of 0");
        this._oText.setText("Page " + this._page + " of " + pages);
        this._oFirst.setEnabled(this._page > 1); this._oPrev.setEnabled(this._page > 1);
        this._oNext.setEnabled(this._page < pages); this._oLast.setEnabled(this._page < pages);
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