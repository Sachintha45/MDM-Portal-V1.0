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

    function onOver(e) {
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