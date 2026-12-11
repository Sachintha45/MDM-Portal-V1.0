sap.ui.define([
    "sap/ui/core/UIComponent",
    "sap/ui/model/odata/v4/ODataModel"
    ,"mdm/portal/util/TruncationTooltip"
    ,"mdm/portal/util/ColumnResizing"
    ,"mdm/portal/util/TablePager"
    ,"mdm/portal/util/LeaveGuard"
    ,"mdm/portal/util/CascadeFilters"
    ,"mdm/portal/util/DropdownHeader"
    ,"mdm/portal/util/PanelToggle"
    ,"mdm/portal/util/ListFilterReset"
], function (UIComponent, ODataModel, TruncationTooltip, ColumnResizing, TablePager, LeaveGuard, CascadeFilters, DropdownHeader, PanelToggle, ListFilterReset) {
    "use strict";

    // Update groups used by each detail screen. A failed Save leaves the new
    // record sitting in its group ("POST failed; will be repeated
    // automatically"), and it then shows up as a blank row in the list after you
    // leave the screen. Leaving a detail screen therefore discards whatever is
    // still pending in that screen's groups.
    var DETAIL_GROUPS = {
        valueTableDetail       : ["valueTableUpdate", "entryEdit"],
        fieldMasterDetail      : ["fieldMasterUpdate", "fieldUsageAssign"],
        accountGroupDetail     : ["accountGroupUpdate", "accountGroupFieldsCreate"],
        bpCategoryDetail       : ["bpCategoryUpdate"],
        bpRoleDetail           : ["bpRoleUpdate", "bpRoleFieldsCreate"],
        fieldGroupDetail       : ["fieldGroupUpdate", "subGroupCreate", "fieldGroupAssign", "fieldGroupRemove"],
        releaseCodeDetail      : ["releaseCodeUpdate", "releaseCodeUsersUpdate", "releaseCodeScopeUpdate"],
        releaseCriteriaDetail  : ["releaseCriteriaUpdate", "releaseCriteriaValuesUpdate"],
        releaseStrategyDetail  : ["releaseStrategyUpdate", "releaseStrategyValuesUpdate", "releaseStrategyStepsUpdate"]
    };

    return UIComponent.extend("mdm.portal.Component", {
        metadata: { manifest: "json" },
        init: function () {
            UIComponent.prototype.init.apply(this, arguments);
            TruncationTooltip.install();
            ColumnResizing.install();
            DropdownHeader.install();   // fixed title row in two-column dropdowns
            PanelToggle.install();      // a click on a section header expands / collapses it
            var oRouter = this.getRouter();
            var sPrev = null;
            oRouter.attachRouteMatched(function (oEvent) {
                var sName = oEvent.getParameter("name");
                var aGroups = sPrev && sPrev !== sName && DETAIL_GROUPS[sPrev];
                if (aGroups) {
                    var oModel = this.getModel();
                    aGroups.forEach(function (sGroup) {
                        try { oModel.resetChanges(sGroup); } catch (e) { /* nothing pending */ }
                    });
                }
                sPrev = sName;
            }, this);
            TablePager.install(oRouter);
            // ask before leaving a record that is being created / has unsaved changes
            LeaveGuard.install(oRouter);
            // header filters of the list pages narrow each other down
            CascadeFilters.install(oRouter);
            // list header filters are cleared when the list is opened from another menu item
            ListFilterReset.install(oRouter);
            // the approval screens moved to new URLs (Approval Levels / Conditions / Flows):
            // an old bookmark (#/releasecodes…, #/releasecriteria…, #/releasestrategies…) opens the same screen
            var sHash = window.location.hash || "";
            var sNew = sHash.replace(/^#\/releasecodes(?=\/|$)/, "#/approvallevels")
                .replace(/^#\/releasecriteria(?=\/|$)/, "#/approvalconditions")
                .replace(/^#\/releasestrategies(?=\/|$)/, "#/approvalflows");
            if (sNew !== sHash) { window.history.replaceState(window.history.state, "", sNew); }
            oRouter.initialize();
        }
    });
});