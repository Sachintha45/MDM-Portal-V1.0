sap.ui.define([], function () {
    "use strict";

    /**
     * One document-level listener that gives every truncated text of the application a native
     * tooltip with its full text. Nothing is bound per control: when the pointer enters a text
     * element (table cell text, label, title, link, button, tab, breadcrumb, menu entry, token,
     * the value of an input / dropdown ...) it is checked for "..." truncation
     * (scrollWidth > clientWidth) and, only then, its title attribute is set to the full text.
     * Texts that fit get no tooltip, and a tooltip that this file added is removed again when
     * the text fits later (e.g. after a column was made wider). Tooltips that a control sets
     * itself are never replaced.
     */
    var bInstalled = false;

    var TEXT = [
        ".sapMText", ".sapMLabel", ".sapMTitle", ".sapMLnk", ".sapMObjectStatusText",
        ".sapMObjectIdentifierTitle", ".sapMObjectIdentifierText", ".sapMObjectNumber",
        ".sapMBtnText", ".sapMBtnContent", ".sapMSLITitle", ".sapMSLIDescription", ".sapMSLITitleOnly",
        ".sapMSltLabel", ".sapMTokenText", ".sapMToken", ".sapTntNavLIText", ".sapTntNavLIItem",
        ".sapMITBText", ".sapMBreadcrumbsItem", ".sapMBreadcrumbsCurrentLocation",
        ".sapMMessageStripText", ".sapMPanelHdr .sapMTitle", ".sapUiFormTitle",
        ".sapMInputBaseInner", ".sapMTextAreaInner", ".sapMComboBoxBaseInner",
        ".sapMListTbl td", ".sapMListTbl th", ".sapMListTblCell"
    ].join(",");

    function textOf(el) {
        var tag = el.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") { return (el.value || "").trim(); }
        return (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    }

    function cut(el) {
        if (el.scrollWidth > el.clientWidth + 1) { return true; }
        // wrapped text that is clipped after n lines (line clamp)
        var c = getComputedStyle(el).webkitLineClamp;
        return !!c && c !== "none" && el.scrollHeight > el.clientHeight + 2;
    }

    function mark(el, t) {
        if (!t) { return; }
        if (el.hasAttribute("title") && !el.__mdmAutoTitle) { return; }   // the control has its own tooltip
        if (el.getAttribute("title") !== t) { el.setAttribute("title", t); }
        el.__mdmAutoTitle = true;
    }

    function clear(el) {
        if (el.__mdmAutoTitle) { el.removeAttribute("title"); el.__mdmAutoTitle = false; }
    }

    function check(el) {
        var t = textOf(el);
        if (t && cut(el)) { mark(el, t); } else { clear(el); }
    }

    function onOver(e) {
        var start = e.target;
        if (!start || !start.closest) { return; }
        // the text element under the pointer, and the cell / tab around it (the cell clips its text)
        var n = start.closest(TEXT);
        var seen = [];
        while (n && seen.length < 3) {
            seen.push(n);
            check(n);
            n = n.parentElement ? n.parentElement.closest(TEXT) : null;
        }
        // the tab text is cut by CSS ellipsis: also put the tooltip on the whole tab
        var f = start.closest(".sapMITBFilter");
        if (f) {
            var tx = f.querySelector(".sapMITBText");
            var t = tx && textOf(tx);
            if (t && tx.__mdmAutoTitle) { mark(f, t); } else { clear(f); }
        }
        // a table cell whose text is clipped by the cell: tooltip on the text inside it
        var cell = start.closest(".sapMListTbl td, .sapMListTbl th");
        if (cell) {
            var inner = cell.querySelectorAll(".sapMText, .sapMLnk, .sapMLabel, .sapMObjectStatusText, .sapMObjectIdentifierTitle, .sapMObjectNumber, .sapMTitle");
            for (var i = 0; i < inner.length; i++) {
                var c = inner[i];
                var ct = textOf(c);
                if (ct && (cut(c) || cell.scrollWidth > cell.clientWidth + 1)) { mark(c, ct); } else { clear(c); }
            }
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