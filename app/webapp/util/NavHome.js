sap.ui.define([], function () {
    "use strict";

    // Shared "Back to home" handler for the list screens. Loaded in the XML views with
    //   core:require="{ NavHome: 'mdm/portal/util/NavHome' }"
    // and used as
    //   <Button icon="sap-icon://nav-back" press="NavHome.toHome($controller)"/>
    // so no controller needs its own method.
    return {
        toHome: function (oController) {
            oController.getOwnerComponent().getRouter().navTo("home");
        }
    };
});
