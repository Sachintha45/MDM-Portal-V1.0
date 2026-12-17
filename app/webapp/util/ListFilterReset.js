sap.ui.define([], function () {
    "use strict";

    /**
     * Header filters of a list page are cleared when the page is opened from another menu item,
     * and kept when coming back from the list's own detail pages.
     *
     * A route belongs to the menu item named by the first part of its URL pattern:
     * "sections" and "sections/{groupId}" are both "sections". Each time the app moves into a
     * different menu item, that counts as a new visit. A list page keeps its filters only while
     * it is still inside the visit in which it was last shown, so
     *   Sections → section detail → Back            keeps the filters
     *   Sections → BP Roles → Sections               clears them
     *   Fields → field detail → BP role detail → BP Roles   clears the BP Roles filters
     *
     * Installed once by the Component; a list page asks enteredFromElsewhere() in its route handler.
     */
    var oRouter = null, sItem = null, iVisit = 0, mShownIn = {};

    function menuItemOf(sRouteName) {
        var oRoute = oRouter && oRouter.getRoute(sRouteName);
        var sPattern = (oRoute && oRoute.getPattern && oRoute.getPattern()) || "";
        return sPattern.split("/")[0].split(":")[0];
    }

    return {
        install: function (oRtr) {
            if (oRouter) { return; }
            oRouter = oRtr;
            // before the route's own handlers run, so they see the new visit
            oRouter.attachBeforeRouteMatched(function (oEvent) {
                var s = menuItemOf(oEvent.getParameter("name"));
                if (s !== sItem) { sItem = s; iVisit++; }
            });
        },

        /** true when the list route was opened from another menu item (or for the first time) */
        enteredFromElsewhere: function (sListRoute) {
            var bNew = mShownIn[sListRoute] !== iVisit;
            mShownIn[sListRoute] = iVisit;
            return bNew;
        }
    };
});
