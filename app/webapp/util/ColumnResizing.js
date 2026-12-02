sap.ui.define([
    "sap/ui/core/Element"
], function (Element) {
    "use strict";

    /**
     * Every table of the application: drag the right edge of a column header to change the width of
     * the column, like in a spreadsheet.
     *
     * The grab area is the right 10px of a header cell. It is handled for the whole page (no per-table
     * code), so it also works for tables in dialogs, for tables that are rendered again, and for tables
     * built in controller code. The last visible column has no grab area, because its right edge is the
     * edge of the table.
     */
    var EDGE = 10;          // grab area in px
    var MIN_WIDTH = 48;
    var bDone = false;
    var oHover = null;

    // { th, oCol } when the pointer is on the right edge of a resizable header cell
    function zone(e) {
        var t = e.target;
        var th = t && t.closest ? t.closest("th") : null;
        if (!th || !th.id) { return null; }
        var tbl = th.closest("table.sapMListTbl");
        if (!tbl) { return null; }
        var r = th.getBoundingClientRect();
        if (e.clientX > r.right || r.right - e.clientX > EDGE) { return null; }
        var oCol = Element.registry.get(th.id);
        if (!oCol || !oCol.isA || !oCol.isA("sap.m.Column")) { return null; }
        var oTable = oCol.getParent();
        var aVis = oTable && oTable.getColumns ? oTable.getColumns().filter(function (c) { return c.getVisible() && !c.isPopin() && !c.isHidden(); }) : [];
        if (!aVis.length) { return null; }
        var oNav = null;
        if (aVis[aVis.length - 1] === oCol) {
            // The last column can only be resized when a navigation column follows it (its right edge
            // is then not the edge of the table); that column takes the space that is left.
            Array.prototype.forEach.call(th.parentElement.children, function (c) {
                if (c.classList.contains("sapMListTblNavCol") && c.getBoundingClientRect().width > 0) { oNav = c; }
            });
            if (!oNav) { return null; }
        }
        return { th: th, oCol: oCol, aVis: aVis, nav: oNav };
    }

    function onHover(e) {
        if (document.body.classList.contains("mdmColResizing")) { return; }
        var z = zone(e);
        var th = z ? z.th : null;
        if (th === oHover) { return; }
        if (oHover) { oHover.classList.remove("mdmColEdge"); }
        if (th) { th.classList.add("mdmColEdge"); }
        oHover = th;
    }

    function onDown(e) {
        if (e.button !== undefined && e.button !== 0) { return; }
        var z = zone(e);
        if (!z) { return; }
        e.preventDefault();
        e.stopPropagation();

        // Every visible column gets its current width in px first. Then the column on the left of the
        // dragged edge and its right neighbour share the movement, so the table keeps its width and
        // the edge follows the mouse exactly.
        var aCols = z.aVis.map(function (oCol) {
            var th = document.getElementById(oCol.getId());
            return { oCol: oCol, th: th, w: th ? th.getBoundingClientRect().width : 0 };
        }).filter(function (o) { return o.th; });
        var i = aCols.map(function (o) { return o.oCol; }).indexOf(z.oCol);
        var oL = aCols[i], oR = aCols[i + 1];
        if (!oL || (!oR && !z.nav)) { return; }
        // selection / navigation columns keep their width while the others move.
        // All widths are read first and written afterwards, so the layout does not change while reading.
        var aTh = Array.prototype.slice.call(z.th.parentElement.children);
        var aW = aTh.map(function (th) { return th.getBoundingClientRect().width; });
        aTh.forEach(function (th, k) { if (aW[k] > 0) { th.style.width = Math.round(aW[k]) + "px"; } });
        aCols.forEach(function (o) { o.w = Math.round(o.w); });

        // Freeze the other columns at the width they have now, so the dragged column follows the pointer
        // exactly (like a spreadsheet). The last column takes whatever width is left; when nothing is left
        // the table becomes wider than its container and scrolls.
        var oTbl = z.th.closest("table");
        var oLast = z.aVis[z.aVis.length - 1];
        var oLastTh = z.nav || document.getElementById(oLast.getId());
        var iLastW = Math.max(z.nav ? 20 : 60, Math.round(oLastTh.getBoundingClientRect().width));
        var aFrozen = [];
        var iOthers = 0;      // widths of every header cell except the dragged one and the last column
        Array.prototype.forEach.call(oTbl.querySelectorAll("thead th"), function (th) {
            if (th === z.th || th === oLastTh) { return; }
            var w = Math.round(th.getBoundingClientRect().width);
            iOthers += w;
            var oc = Element.registry.get(th.id);
            if (oc && oc.isA && oc.isA("sap.m.Column")) { th.style.width = w + "px"; aFrozen.push({ oc: oc, w: w + "px" }); }
        });
        var iStartX = e.clientX;
        var iStartW = z.th.getBoundingClientRect().width;
        var iNew = iStartW;
        var bOverflow = false;
        document.body.classList.add("mdmColResizing");
        z.th.classList.add("mdmColActive");

        function onMove(ev) {
            iNew = Math.max(MIN_WIDTH, Math.round(iStartW + ev.clientX - iStartX));
            // the table never gets wider than its container: no sideways scrolling because of a dragged column
            var iAvail = (oTbl.parentElement ? oTbl.parentElement.clientWidth : 1e6) - iOthers - (z.nav ? iLastW : 60);
            iNew = Math.min(iNew, Math.max(iAvail, Math.round(iStartW)));
            z.th.style.width = iNew + "px";
            var iNeed = iOthers + iNew + iLastW;
            var iBox = oTbl.parentElement ? oTbl.parentElement.clientWidth : iNeed;
            bOverflow = iNeed > iBox;
            oTbl.style.width = bOverflow ? iNeed + "px" : "";
            oLastTh.style.width = bOverflow ? iLastW + "px" : "auto";
            // the last column has a minimum width of its own: take back what still sticks out
            var iOver = Math.ceil(oTbl.getBoundingClientRect().width) - iBox;
            if (iOver > 0 && iNew > iStartW) {
                iNew = Math.max(Math.round(iStartW), iNew - iOver);
                z.th.style.width = iNew + "px";
            }
        }
        onMove(e);
        function onUp() {
            document.removeEventListener("pointermove", onMove, true);
            document.removeEventListener("pointerup", onUp, true);
            document.removeEventListener("pointercancel", onUp, true);
            document.body.classList.remove("mdmColResizing");
            z.th.classList.remove("mdmColActive");
            // keep the widths when the table is rendered again
            oTbl.style.width = "";
            aFrozen.forEach(function (f) { f.oc.setWidth(f.w); });
            z.oCol.setWidth(iNew + "px");
            if (z.nav) {
                // last column: the navigation column takes the space that is left (blank when the column
                // was made narrower). Applied again after the table has been rendered.
                var sNavId = z.nav.id;
                var oT = z.oCol.getParent();
                var fnNav = function () {
                    var n = document.getElementById(sNavId);
                    if (n) { n.style.width = bOverflow ? iLastW + "px" : "auto"; }
                };
                var oDel = { onAfterRendering: function () { oT.removeEventDelegate(oDel); fnNav(); } };
                oT.addEventDelegate(oDel);
                setTimeout(function () { oT.removeEventDelegate(oDel); }, 1000);
                fnNav();
            } else {
                oLast.setWidth(bOverflow ? iLastW + "px" : "auto");
            }
            // the click that ends a drag must not open the column menu / sort
            var fnStop = function (ce) { ce.stopPropagation(); ce.preventDefault(); };
            document.addEventListener("click", fnStop, { capture: true, once: true });
            setTimeout(function () { document.removeEventListener("click", fnStop, true); }, 0);
        }
        document.addEventListener("pointermove", onMove, true);
        document.addEventListener("pointerup", onUp, true);
        document.addEventListener("pointercancel", onUp, true);
    }

    return {
        install: function () {
            if (bDone) { return; }
            bDone = true;
            if (window.console) { console.info("[MDM] column resizing active (util/ColumnResizing v3)"); }
            document.addEventListener("pointermove", onHover, true);
            document.addEventListener("pointerdown", onDown, true);
        }
    };
});