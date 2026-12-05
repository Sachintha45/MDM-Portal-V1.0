sap.ui.define([
    "sap/m/OverflowToolbar", "sap/m/ToolbarSpacer", "sap/m/ToolbarSeparator",
    "sap/m/Text", "sap/m/Label", "sap/m/Select", "sap/m/Button", "sap/ui/core/Item"
], function (OverflowToolbar, ToolbarSpacer, ToolbarSeparator, Text, Label, Select, Button, Item) {
    "use strict";

    /**
     * The one pager bar used by every table in the application (list screens via ListPaging,
     * detail screens via TablePager), so the look is identical everywhere:
     *
     *   1–10 of 142 ........ Rows per page [10]  |  «  ‹  Page 1 of 15  ›  »
     *
     * The bar only draws and reports clicks; the caller does the paging.
     *
     *   var oBar = PagerBar.create({ size: 10, onSize: fn(n), onGo: fn(sWhere) });  // sWhere: first | prev | next | last
     *   oBar.setState({ page: 1, pages: 15, size: 10, total: 142 });
     *   oBar.control   -> the sap.m.OverflowToolbar to place under the table
     */
    var SIZES = ["10", "25", "50", "100"];

    function button(sIcon, sTip, fnPress) {
        return new Button({ icon: sIcon, type: "Transparent", tooltip: sTip, press: fnPress });
    }

    return {
        SIZES: SIZES,

        create: function (mOpt) {
            mOpt = mOpt || {};
            var iSize = mOpt.size || 10;
            var oRange = new Text({ text: "0–0 of 0", wrapping: false });
            var oSize = new Select({
                width: "5rem", selectedKey: String(iSize),
                items: SIZES.map(function (n) { return new Item({ key: n, text: n }); }),
                change: function () {
                    iSize = parseInt(oSize.getSelectedKey(), 10) || 10;
                    if (mOpt.onSize) { mOpt.onSize(iSize); }
                }
            });
            function go(s) { return function () { if (mOpt.onGo) { mOpt.onGo(s); } }; }
            var oFirst = button("sap-icon://close-command-field", "First page", go("first"));
            var oPrev  = button("sap-icon://navigation-left-arrow", "Previous page", go("prev"));
            var oPage  = new Text({ text: "Page 1 of 1", wrapping: false });
            var oNext  = button("sap-icon://navigation-right-arrow", "Next page", go("next"));
            var oLast  = button("sap-icon://open-command-field", "Last page", go("last"));
            var oBar = new OverflowToolbar({
                content: [oRange, new ToolbarSpacer(), new Label({ text: "Rows per page" }), oSize,
                          new ToolbarSeparator(), oFirst, oPrev, oPage, oNext, oLast]
            }).addStyleClass("mdmPagerBar");

            return {
                control: oBar,
                getSize: function () { return iSize; },
                setState: function (s) {
                    var iTotal = s.total || 0, iPage = s.page || 1, iPages = s.pages || 1, iSz = s.size || iSize;
                    oRange.setText(iTotal ? ((iPage - 1) * iSz + 1) + "–" + Math.min(iPage * iSz, iTotal) + " of " + iTotal : "0–0 of 0");
                    oPage.setText("Page " + iPage + " of " + iPages);
                    oFirst.setEnabled(iPage > 1); oPrev.setEnabled(iPage > 1);
                    oNext.setEnabled(iPage < iPages); oLast.setEnabled(iPage < iPages);
                }
            };
        }
    };
});
