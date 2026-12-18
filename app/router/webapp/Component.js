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
            // Inject group header colors for BP Role field assignment
            var oStyle = document.createElement("style");
            oStyle.textContent =
                "html body .sapMDMFormalTable.sapMList tbody > tr.sapMGHLI.mdmParentGroupHeader, html body .sapMDMFormalTable.sapMList tbody > tr.sapMGHLI.mdmParentGroupHeader > td { background-color: #f5c518 !important; border-top: 2px solid #d4a800 !important; }" +
                "html body .sapMDMFormalTable.sapMList tbody > tr.sapMGHLI.mdmParentGroupHeader .sapMGHLITitle { color: #1d2d3e !important; font-weight: 700 !important; font-size: 0.8125rem !important; }" +
                "html body .sapMDMFormalTable.sapMList tbody > tr.sapMGHLI.mdmChildGroupHeader, html body .sapMDMFormalTable.sapMList tbody > tr.sapMGHLI.mdmChildGroupHeader > td { background-color: #d4e6f1 !important; border-top: 2px solid #5dade2 !important; }" +
                "html body .sapMDMFormalTable.sapMList tbody > tr.sapMGHLI.mdmChildGroupHeader .sapMGHLITitle { color: #1d2d3e !important; font-weight: 600 !important; }" +
                "html body .sapMDMFormalTable.sapMList.sapMList.sapMList tbody tr.sapMLIB.mdmChildSectionHeader, html body .sapMDMFormalTable.sapMList.sapMList.sapMList tbody tr.sapMLIB.mdmChildSectionHeader > td { background-color: #d4e6f1 !important; border-top: 2px solid #5dade2 !important; border-bottom: 1px solid #5dade2 !important; height: 1.5rem !important; }" +
                "html body .sapMDMFormalTable.sapMList.sapMList.sapMList tbody tr.sapMLIB.mdmChildSectionHeader a, html body .sapMDMFormalTable.sapMList.sapMList.sapMList tbody tr.sapMLIB.mdmChildSectionHeader span, html body .sapMDMFormalTable.sapMList.sapMList.sapMList tbody tr.sapMLIB.mdmChildSectionHeader bdi { color: #1d2d3e !important; font-weight: 700 !important; font-size: 0.875rem !important; }";
            document.head.appendChild(oStyle);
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