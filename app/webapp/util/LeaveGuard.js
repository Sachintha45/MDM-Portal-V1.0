sap.ui.define([
    "sap/m/MessageBox",
    "sap/ui/core/routing/HashChanger"
], function (MessageBox, HashChanger) {
    "use strict";

    /**
     * Asks before the user leaves a page with work that is not saved: a new record that is being
     * created (Field, BP Role, Account Group, Section, Search Help, Value Table, Release Code /
     * Criteria / Strategy, Create BP request) or an existing record with unsaved changes.
     *
     * Works for the whole app without per-page code: every way of leaving goes through here.
     *  - in-app navigation (back arrow, breadcrumb, Cancel, side menu, shell links): router.navTo
     *  - browser back / forward: the hash change is undone until the user decides
     *  - reload / closing the tab: the browser's own "Leave site?" prompt
     *
     * What counts as unsaved is read from the open page:
     *  - controller.getLeaveWarning() when the page has one (Create BP), else
     *  - the page's "view" model: /isNew (always asks), or /editMode + /isDirty.
     *    /leaveOk = true lets the next navigation pass (set after a successful save).
     */
    var TITLE = "Unsaved Changes";
    var DISCARD = "Discard";
    var KEEP = "Keep Editing";

    var oRouter = null;
    var oCurView = null;
    var sCurRoute = null;
    var sCurHash = null;        // hash of the page that is open
    var sAllowHash = null;      // hash the user agreed to leave for
    var bAsking = false;
    var aKeep = [];             // called when the user stays on the page
    var bLeavingApp = false;    // the user agreed to leave the app (e.g. Sign Out): no browser prompt

    function viewModel() {
        return oCurView && oCurView.getModel ? oCurView.getModel("view") : null;
    }

    // "" when the page can be left without asking, otherwise the message to show
    function warning() {
        if (!oCurView) { return ""; }
        var oCtl = oCurView.getController && oCurView.getController();
        if (oCtl && typeof oCtl.getLeaveWarning === "function") { return oCtl.getLeaveWarning() || ""; }
        var m = viewModel();
        if (!m || !m.getProperty || m.getProperty("/leaveOk")) { return ""; }
        if (m.getProperty("/isNew")) {
            return "This new record has not been saved yet.\n\nIf you leave now, everything you entered is lost.";
        }
        if (m.getProperty("/editMode") && m.getProperty("/isDirty")) {
            return "You have unsaved changes.\n\nIf you leave now, your changes are lost.";
        }
        return "";
    }

    function ask(sMsg, fnDiscard) {
        if (bAsking) { return; }
        bAsking = true;
        MessageBox.warning(sMsg, {
            title: TITLE,
            actions: [DISCARD, KEEP],
            emphasizedAction: KEEP,
            onClose: function (sAction) {
                bAsking = false;
                if (sAction === DISCARD) {
                    fnDiscard();
                } else {
                    aKeep.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
                }
            }
        });
    }

    return {
        install: function (oRtr) {
            if (oRouter) { return; }
            oRouter = oRtr;

            oRouter.attachRouteMatched(function (oEvent) {
                sCurRoute = oEvent.getParameter("name");
                oCurView = oEvent.getParameter("view") || null;
                var m = viewModel();
                if (m && m.setProperty) { m.setProperty("/leaveOk", false); }
            });

            // in-app navigation
            var fnNavTo = oRouter.navTo;
            oRouter.navTo = function (sRoute, oParams) {
                var aArgs = arguments;
                var sMsg = sRoute !== sCurRoute ? warning() : "";   // same page (e.g. saved → its own URL): no question
                if (!sMsg) {
                    // Let the hash change that follows pass as well: after saving a new record the page
                    // goes to its own URL while /isNew is still true until the saved record is loaded,
                    // so the hash check below would otherwise still ask "not saved yet".
                    try { sAllowHash = oRouter.getURL(sRoute, oParams || {}); } catch (e) { sAllowHash = null; }
                    return fnNavTo.apply(oRouter, aArgs);
                }
                ask(sMsg, function () {
                    try { sAllowHash = oRouter.getURL(sRoute, oParams || {}); } catch (e) { sAllowHash = null; }
                    fnNavTo.apply(oRouter, aArgs);
                });
                return oRouter;
            };

            // browser back / forward: the URL changes before the app hears of it, so it is put back
            // until the user has decided
            var fnParse = oRouter.parse;
            oRouter.parse = function (sHash) {
                var aArgs = arguments;
                if (sCurHash !== null && sHash === sCurHash) { return undefined; }  // URL put back: nothing to do
                var bAllowed = sAllowHash !== null && sHash === sAllowHash;
                sAllowHash = null;
                var sMsg = bAllowed || sCurHash === null ? "" : warning();
                if (!sMsg) {
                    sCurHash = sHash;
                    return fnParse.apply(oRouter, aArgs);
                }
                var oHC = HashChanger.getInstance();
                oHC.replaceHash(sCurHash);
                ask(sMsg, function () {
                    sAllowHash = sHash;
                    oHC.setHash(sHash);
                });
                return undefined;
            };

            // reload / close tab
            window.addEventListener("beforeunload", function (e) {
                if (!bLeavingApp && warning()) { e.preventDefault(); e.returnValue = ""; }
            });
        },

        /** fn is called when the user chooses to stay on the page (e.g. to put the menu selection back) */
        attachKeep: function (fn) { aKeep.push(fn); },

        /**
         * Leaves the app (e.g. Sign Out): asks first when the open page has unsaved work,
         * then calls fnLeave without the browser's own "Leave site?" prompt.
         */
        leaveApp: function (fnLeave) {
            var sMsg = warning();
            var fnGo = function () { bLeavingApp = true; fnLeave(); };
            if (!sMsg) { fnGo(); return; }
            ask(sMsg, fnGo);
        }
    };
});
