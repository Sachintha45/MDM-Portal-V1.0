sap.ui.define([
    "sap/ui/core/Element"
], function (Element) {
    "use strict";

    // Collapsible sections (sap.m.Panel with a headerToolbar) only toggle on
    // their small arrow in UI5: a click on the title does nothing. This makes a
    // click anywhere on the section header toggle it, for every panel in the app
    // (also the ones built in code). Clicks on controls inside the header
    // (the arrow itself, buttons, inputs, links, …) are left to those controls.
    var INTERACTIVE = "button, input, textarea, select, a, [role='button'], [role='checkbox'], " +
        "[role='combobox'], [role='switch'], [role='link'], [role='radio'], .sapMBtn, .sapMInputBase, " +
        ".sapMCb, .sapMSlt, .sapMSwt, .sapMLnk, .sapMSF, .sapMRb, .sapMSegB";

    var bInstalled = false;

    function onClick(oEvent) {
        var oTarget = oEvent.target;
        if (!oTarget || !oTarget.closest) { return; }
        var oHeader = oTarget.closest(".sapMPanelWrappingDivTb");
        if (!oHeader || oTarget.closest(INTERACTIVE)) { return; }
        var oDom = oHeader.closest(".sapMPanel");
        var oPanel = oDom && Element.getElementById(oDom.id);
        if (!oPanel || !oPanel.getExpandable || !oPanel.getExpandable()) { return; }
        oPanel.setExpanded(!oPanel.getExpanded());
    }

    return {
        install: function () {
            if (bInstalled) { return; }
            bInstalled = true;
            document.addEventListener("click", onClick);
        }
    };
});
