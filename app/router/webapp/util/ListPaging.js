sap.ui.define([
    "mdm/portal/util/PagerBar"
], function (PagerBar) {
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
        this._pb = PagerBar.create({
            size: this._iSize,
            onSize: function (n) { that._iSize = n; that._iPage = 1; that._load(); },
            onGo: function (w) {
                that.go(w === "first" ? 1 : w === "prev" ? that._iPage - 1 : w === "next" ? that._iPage + 1 : that._iPages);
            }
        });
        this._oBar = this._pb.control;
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
        this._pb.setState({ page: this._iPage, pages: this._iPages, size: this._iSize, total: this._iTotal });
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