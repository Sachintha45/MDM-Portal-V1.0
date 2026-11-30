sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel"
], function (Controller, JSONModel) {
    "use strict";

    // Empty screens for menu entries that are planned but not built yet.
    var mTitles = {
        materialTypes:   "Material Types",
        industrySectors: "Industry Sectors"
    };

    return Controller.extend("mdm.portal.controller.Placeholder", {
        onInit: function () {
            this.getView().setModel(new JSONModel({ title: "" }), "view");
            var oRouter = this.getOwnerComponent().getRouter();
            Object.keys(mTitles).forEach(function (sRoute) {
                oRouter.getRoute(sRoute).attachPatternMatched(function () {
                    this.getView().getModel("view").setProperty("/title", mTitles[sRoute]);
                }, this);
            }, this);
        }
    });
});
