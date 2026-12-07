sap.ui.define([
    "sap/m/ComboBox",
    "sap/m/Bar",
    "sap/m/Label"
], function (ComboBox, Bar, Label) {
    "use strict";

    /**
     * Every dropdown of the app that shows two columns (showSecondaryValues: value on the left,
     * description on the right) gets a fixed title row on top of its list, e.g.
     *     Technical Name      Description · Field ID
     * The row stays in place while the list scrolls (sub header of the dropdown's popup).
     *
     * Titles: custom data "mdmHeads" on the dropdown, "left|right", e.g.
     *     <ComboBox ...><customData><core:CustomData key="mdmHeads" value="Technical Name|Description"/></customData>
     * or, in code, oCombo.data("mdmHeads", "Value|Description"). Without it: "Value|Description".
     */
    var DEFAULT = "Value|Description";
    var bDone = false;

    function addHeader(oCombo) {
        if (!oCombo.getShowSecondaryValues || !oCombo.getShowSecondaryValues()) { return; }
        var oPicker = oCombo.getPicker && oCombo.getPicker();
        if (!oPicker || !oPicker.setSubHeader) { return; }
        var a = String(oCombo.data("mdmHeads") || DEFAULT).split("|");
        var oBar = oPicker.getSubHeader();
        if (oBar && oBar.hasStyleClass && oBar.hasStyleClass("mdmDropdownHead")) {
            oBar.getContentLeft()[0].setText(a[0] || "");
            oBar.getContentLeft()[1].setText(a[1] || "");
            return;
        }
        // both titles on the left, in the same columns as the list (css/Consistency.css)
        oBar = new Bar({
            contentLeft: [
                new Label({ text: a[0] || "", design: "Bold" }).addStyleClass("mdmDdHeadKey"),
                new Label({ text: a[1] || "", design: "Bold" })
            ]
        }).addStyleClass("mdmDropdownHead");
        oPicker.setSubHeader(oBar);
    }

    return {
        install: function () {
            if (bDone) { return; }
            bDone = true;
            // The popup of a ComboBox is created on first use. The title row is put in just before
            // the popup opens (adding it while the popup is opening leaves the list invisible);
            // when the popup does not exist yet, right after it was created.
            var fnBeforeOpen = ComboBox.prototype.onBeforeOpen;
            ComboBox.prototype.onBeforeOpen = function () {
                try { addHeader(this); } catch (e) { /* the dropdown works without the title row */ }
                return fnBeforeOpen ? fnBeforeOpen.apply(this, arguments) : undefined;
            };
        }
    };
});
