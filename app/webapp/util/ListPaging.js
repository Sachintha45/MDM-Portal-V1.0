sap.ui.define([
    "sap/m/OverflowToolbar", "sap/m/ToolbarSpacer", "sap/m/ToolbarSeparator",
    "sap/m/Text", "sap/m/Label", "sap/m/Select", "sap/m/Button", "sap/ui/core/Item"
], function (OverflowToolbar, ToolbarSpacer, ToolbarSeparator, Text, Label, Select, Button, Item) {
    "use strict";

    /**
     * Page-by-page navigation for a list screen: a pager bar in the footer of the
     * screen's DynamicPage and server-side paging of the table's OData V4 list.
     *
     * The table must NOT use growing, and its "items" binding should carry
     * startIndex: 0 and length: <page size> (the views do).
     *
     *   ListPaging.attach(this, "roleTable");   // at the end of the controller's onInit
     *
     * Filtering the list (binding.filter) goes back to page 1 automatically.
     */
    var SIZES = ["10", "25", "50", "100"];

    function Pager(oController, sTableId) {
        this._c = oController;
        this._sTableId = sTableId;
        this._iPage = 1;
        this._iPages = 1;
        this._iSize = 10;
        this._iTotal = 0;
        this._build();
        this._hook();
    }

    Pager.prototype._table = function () { return this._c.byId(this._sTableId); };

    Pager.prototype._page = function () {
        var o = this._table();
        while (o && !(o.isA && o.isA("sap.f.DynamicPage"))) { o = o.getParent && o.getParent(); }
        return o || null;
    };

    Pager.prototype._build = function () {
        var that = this;
        this._oRange = new Text({ text: "" });
        this._oSize = new Select({
            width: "5rem", selectedKey: String(this._iSize),
            items: SIZES.map(function (n) { return new Item({ key: n, text: n }); }),
            change: function () {
                that._iSize = parseInt(that._oSize.getSelectedKey(), 10) || 10;
                that._iPage = 1;
                that._load();
            }
        });
        this._oFirst = new Button({ icon: "sap-icon://close-command-field", type: "Transparent", tooltip: "First page", press: function () { that.go(1); } });
        this._oPrev  = new Button({ icon: "sap-icon://navigation-left-arrow", type: "Transparent", tooltip: "Previous page", press: function () { that.go(that._iPage - 1); } });
        this._oPageTxt = new Text({ text: "Page 1 of 1", wrapping: false });
        this._oNext  = new Button({ icon: "sap-icon://navigation-right-arrow", type: "Transparent", tooltip: "Next page", press: function () { that.go(that._iPage + 1); } });
        this._oLast  = new Button({ icon: "sap-icon://open-command-field", type: "Transparent", tooltip: "Last page", press: function () { that.go(that._iPages); } });
        this._oBar = new OverflowToolbar({
            content: [
                this._oRange, new ToolbarSpacer(),
                new Label({ text: "Rows per page" }), this._oSize,
                new ToolbarSeparator(),
                this._oFirst, this._oPrev, this._oPageTxt, this._oNext, this._oLast
            ]
        }).addStyleClass("mdmPagerBar");
        this._apply();
        this._sync();
        // the bar is the bottom row of the table card itself (inside the scroll container, under the table)
        var oTable = this._table(), oHost = oTable && oTable.getParent();
        if (oHost && oHost.addContent) { oHost.addContent(this._oBar); }
        else {
            var oPage = this._page();
            if (oPage) { oPage.setFooter(this._oBar); oPage.setShowFooter(true); }
        }
    };

    Pager.prototype._info = function () {
        var oTable = this._table();
        return oTable && oTable.getBindingInfo("items");
    };

    Pager.prototype._apply = function () {
        var oInfo = this._info();
        if (oInfo) {
            oInfo.startIndex = (this._iPage - 1) * this._iSize;
            oInfo.length = this._iSize;
        }
    };

    Pager.prototype._load = function () {
        var oTable = this._table();
        var oBinding = oTable && oTable.getBinding("items");
        this._apply();
        this._sync();
        if (!oBinding) { return; }
        try {
            oTable.removeSelections(true);
            oTable.fireSelectionChange({ listItems: [], selected: false, selectAll: false });
        } catch (e) { /* the screen has no selection handling */ }
        oBinding.refresh();
    };

    Pager.prototype.go = function (i) {
        i = Math.min(Math.max(1, i), this._iPages);
        if (i === this._iPage) { return; }
        this._iPage = i;
        this._load();
    };

    Pager.prototype.reset = function () {
        this._iPage = 1;
        this._apply();
        this._sync();
    };

    Pager.prototype._sync = function () {
        var iFrom = this._iTotal ? (this._iPage - 1) * this._iSize + 1 : 0;
        var iTo = Math.min(this._iPage * this._iSize, this._iTotal);
        this._oRange.setText(iFrom + "–" + iTo + " of " + this._iTotal);
        this._oPageTxt.setText("Page " + this._iPage + " of " + this._iPages);
        this._oFirst.setEnabled(this._iPage > 1);
        this._oPrev.setEnabled(this._iPage > 1);
        this._oNext.setEnabled(this._iPage < this._iPages);
        this._oLast.setEnabled(this._iPage < this._iPages);
    };

    // the total comes from the list's own $count
    Pager.prototype._onData = function () {
        var oBinding = this._table() && this._table().getBinding("items");
        var oHdr = oBinding && oBinding.getHeaderContext && oBinding.getHeaderContext();
        if (!oHdr) { return; }
        oHdr.requestProperty("$count").then(function (iTotal) {
            this._iTotal = iTotal || 0;
            this._iPages = Math.max(1, Math.ceil(this._iTotal / this._iSize));
            if (this._iPage > this._iPages) {      // the last page was emptied (delete / filter)
                this._iPage = this._iPages;
                this._load();
                return;
            }
            this._sync();
        }.bind(this)).catch(function () {});
    };

    // Attach to the table's list binding as soon as it exists (it is created lazily).
    Pager.prototype._hook = function () {
        var oTable = this._table();
        if (!oTable) { return; }
        var that = this;
        var fHook = function () {
            var oBinding = oTable.getBinding("items");
            if (!oBinding || oBinding.__mdmPaged) { return !!oBinding; }
            oBinding.__mdmPaged = true;
            oBinding.attachDataReceived(that._onData, that);
            // a new filter starts again on page 1
            var fFilter = oBinding.filter;
            oBinding.filter = function () { that.reset(); return fFilter.apply(this, arguments); };
            that._onData();
            return true;
        };
        if (!fHook()) {
            oTable.attachEvent("modelContextChange", fHook);
            oTable.addEventDelegate({ onAfterRendering: fHook });
        }
        // the binding can be re-created when the view is re-shown
        this._c.getView().attachEvent("afterRendering", fHook);
    };

    return {
        attach: function (oController, sTableId) {
            return new Pager(oController, sTableId);
        }
    };
});