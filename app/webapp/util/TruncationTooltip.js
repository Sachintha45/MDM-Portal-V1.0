sap.ui.define([], function () {
    "use strict";

    /**
     * One document-level listener that gives every truncated table cell a native
     * tooltip with its full text. Nothing is bound per column or per row: when the
     * pointer enters a cell in a .sapMDMFormalTable, the text element inside it is
     * checked for "…" truncation (scrollWidth > clientWidth) and, only then, its
     * title attribute is set to the full text. Short texts get no tooltip.
     */
    var bInstalled = false;

    function fullText(el) {
        return (el.innerText || el.textContent || "").trim();
    }

    // Tab headers, breadcrumb links and page titles: full text as tooltip when cut off with "…"
    function onOverTabs(e) {
        var n = e.target.closest && e.target.closest(".sapMITBText, .sapMITBFilter .sapMITBText, .sapMBreadcrumbsItem, .sapMBreadcrumbsCurrentLocation, .sapMTitle, .sapMLnk");
        if (!n || n.closest(".sapMDMFormalTable")) { return; }
        var t = fullText(n);
        if (!t) { return; }
        var cut = n.scrollWidth > n.clientWidth + 1 || /\u2026|\.\.\.$/.test(t);
        // the tab text is cut by CSS ellipsis: the visible text is shorter than the DOM text
        if (cut || n.classList.contains("sapMITBText")) {
            var f = n.closest(".sapMITBFilter");
            if (f && f.getAttribute("title") !== t) { f.setAttribute("title", t); }
            if (n.getAttribute("title") !== t) { n.setAttribute("title", t); }
        }
    }

    function onOver(e) {
        onOverTabs(e);
        var cell = e.target.closest && e.target.closest(".sapMDMFormalTable td, .sapMDMFormalTable th");
        if (!cell) { return; }
        var nodes = cell.querySelectorAll(".sapMText, .sapMLnk, .sapMLabel, .sapMObjectStatusText, .sapMObjectIdentifierTitle, .sapMObjectNumber");
        if (!nodes.length) { nodes = [cell]; }
        for (var i = 0; i < nodes.length; i++) {
            var n = nodes[i];
            if (n.scrollWidth > n.clientWidth + 1 || cell.scrollWidth > cell.clientWidth + 1) {
                var t = fullText(n);
                if (t && n.getAttribute("title") !== t) { n.setAttribute("title", t); }
            } else if (n.hasAttribute("title") && n.__mdmAutoTitle) {
                n.removeAttribute("title");
            }
            if (n.getAttribute("title")) { n.__mdmAutoTitle = true; }
        }
    }

    return {
        install: function () {
            if (bInstalled) { return; }
            bInstalled = true;
            document.addEventListener("mouseover", onOver, true);
        }
    };
});