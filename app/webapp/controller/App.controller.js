sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/m/MessageToast",
    "sap/ui/core/Fragment",
    "mdm/portal/util/ApprovalHelper",
    "sap/m/Popover",
    "sap/m/VBox",
    "sap/m/Title",
    "sap/m/Text",
    "mdm/portal/util/LeaveGuard",
    "sap/m/ToggleButton",
    "sap/m/Button",
    "sap/m/MessageBox"
], function (Controller, JSONModel, Filter, FilterOperator, MessageToast, Fragment, ApprovalHelper,
    Popover, VBox, Title, Text, LeaveGuard, ToggleButton, Button, MessageBox) {
    "use strict";

    // the app router's logout endpoint (app/router/xs-app.json, "logout")
    var SIGN_OUT_URL = "/do/logout";

    // Browser-local memory of the user's pin choice for the side menu.
    var PIN_STORAGE_KEY = "mdm.portal.sideMenuPinned";

    // Maps route key → breadcrumb text shown in ShellBar secondTitle
    var mRouteLabels = {
        home: "Home",
        bpCategories: "Master Data Settings \u203a Business Partner \u203a BP Categories",
        bpCategoryDetail: "Master Data Settings \u203a Business Partner \u203a BP Categories",
        bpRoles: "Master Data Settings \u203a Business Partner \u203a BP Roles",
        bpRoleDetail: "Master Data Settings \u203a Business Partner \u203a BP Roles",
        accountGroups: "Master Data Settings \u203a Business Partner \u203a Grouping",
        customerAccountGroups: "Master Data Settings \u203a Business Partner \u203a Grouping \u203a Customer",
        vendorAccountGroups: "Master Data Settings \u203a Business Partner \u203a Grouping \u203a Vendor",
        bpGroupings: "Master Data Settings \u203a Business Partner \u203a Grouping \u203a BP",
        accountGroupDetail: "Master Data Settings \u203a Business Partner \u203a Grouping",
        materialTypes: "Master Data Settings \u203a Material \u203a Material Types",
        industrySectors: "Master Data Settings \u203a Material \u203a Industry Sectors",
        valueTables: "Screen Setup \u203a Reference Data",
        valueTableDetail: "Screen Setup \u203a Reference Data",
        searchHelps: "Screen Setup \u203a Search Help",
        searchHelpDetail: "Screen Setup \u203a Search Help",
        fieldMaster: "Screen Setup \u203a Fields",
        fieldMasterDetail: "Screen Setup \u203a Fields",
        fieldGroups: "Screen Setup \u203a Section",
        fieldGroupDetail: "Screen Setup \u203a Section",
        apiMappings: "Screen Setup \u203a API Mappings",
        apiMappingDetail: "Screen Setup \u203a API Mappings",
        releaseCodes: "Approval Setup \u203a Approval Levels",
        releaseCodeDetail: "Approval Setup \u203a Approval Levels",
        releaseCriteria: "Approval Setup \u203a Approval Conditions",
        releaseCriteriaDetail: "Approval Setup \u203a Approval Conditions",
        releaseStrategies: "Approval Setup \u203a Approval Flows",
        releaseStrategyDetail: "Approval Setup \u203a Approval Flows",
        authRoles: "Access Management \u203a Roles",
        users: "Access Management \u203a User Access",
        createBP      : "BP Maintenance \u203a Create BP",
        createBPEdit  : "BP Maintenance \u203a Edit Draft",
        changeBP      : "BP Maintenance \u203a Change BP",
        extendBP      : "BP Maintenance \u203a Extend BP",
        myRequests    : "BP Maintenance \u203a My Requests",
        myRequestDetail: "BP Maintenance \u203a My Requests",
        myApprovals   : "BP Maintenance \u203a My Approvals",
        approvalDetail: "BP Maintenance \u203a My Approvals",
        help: "Help",
        appSettings: "Settings"
    };
 
    return Controller.extend("mdm.portal.controller.App", {
 
        onInit: function () {
            var oUiModel = new JSONModel({
                pendingApprovals: 0,
                shellBreadcrumb: mRouteLabels.fieldMaster,
                userId: "",
                userInitials: "?"
            });
            this.getView().setModel(oUiModel, "ui");
            this._startNotificationPolling();   // loads the badge count now and keeps it current
            this._loadCurrentUser();
 
            // The breadcrumb was previously only updated from onNavItemSelect,
            // so it only changed when a side-nav item was clicked directly.
            // Any other navigation — opening a row from a list, a link inside a
            // detail page, browser back/forward, a deep link — left it stuck on
            // whatever it was last set to. Hooking the router's own
            // routeMatched event covers every navigation path uniformly.
            this.getOwnerComponent().getRouter()
                .attachRouteMatched(this._onAnyRouteMatched, this);

            // The user chose to stay on a page with unsaved work after clicking a menu entry:
            // highlight the page that is still open again.
            LeaveGuard.attachKeep(function () {
                if (this._sNavKeyBefore === undefined) { return; }
                this._sNavKey = this._sNavKeyBefore;
                this._sNavKeyBefore = undefined;
                var oSideNav = this.byId("sideNavigation"), sKeep = this._sNavKey || "home";
                setTimeout(function () { oSideNav.setSelectedKey(sKeep); }, 0);
            }.bind(this));
 
            setTimeout(this._initAutoHide.bind(this), 700);

            // Correct the content margin after initial render
            setTimeout(function () {
                this._adjustContentWidth();
                this._fixClipPath();
            }.bind(this), 500);
 
            setTimeout(function () {
                var oToolPage = this.byId("toolPage");
                if (!oToolPage) return;
                var oToolPageDom = oToolPage.getDomRef();
                if (!oToolPageDom) return;
 
                // Observe the whole ToolPage subtree. Pages are created and
                // destroyed by routing, so watching a single wrapper found at
                // startup misses pages navigated to later. On any style/child
                // change, strip clip-path from every DynamicPage wrapper.
                var fnStrip = this._fixClipPath.bind(this);
                var oObserver = new MutationObserver(function () {
                    fnStrip();
                });
 
                oObserver.observe(oToolPageDom, {
                    attributes: true,
                    attributeFilter: ["style"],
                    subtree: true,
                    childList: true
                });
 
                this._oClipPathObserver = oObserver;
                // Run once now in case a page is already rendered
                fnStrip();
            }.bind(this), 600);
        },
        _adjustContentWidth: function () {
            var oToolPage = this.byId("toolPage");
            if (!oToolPage) return;
            var oToolPageDom = oToolPage.getDomRef();
            if (!oToolPageDom) return;
 
            var oSideContent = oToolPageDom.querySelector(".sapTntToolPageSideContent");
            var oMainContent = oToolPageDom.querySelector(".sapTntToolPageMainContent");
            if (!oMainContent) return;
 
            var iSideWidth = oSideContent
                ? oSideContent.getBoundingClientRect().width : 0;
 
            oMainContent.style.marginLeft = iSideWidth + "px";
            oMainContent.style.width = "calc(100% - " + iSideWidth + "px)";
 
            // Fire resize so SAP Table re-evaluates demandPopin columns
            window.dispatchEvent(new Event("resize"));
 
            // Invalidate the current page's table (id differs per page:
            // fieldTable / groupTable / valueTable / ruleTable) so columns
            // recalculate after the side nav toggles.
            var oNavContainer = this.byId("appPages");
            if (oNavContainer) {
                var oPage = oNavContainer.getCurrentPage();
                if (oPage && oPage.findAggregatedObjects) {
                    var aTables = oPage.findAggregatedObjects(true, function (oCtrl) {
                        return oCtrl.isA && oCtrl.isA("sap.m.Table");
                    });
                    aTables.forEach(function (oTable) { oTable.invalidate(); });
                }
            }
        },
 
        // ── Pending approval count (ShellBar notification badge) ───────
        // Uses the same ApprovalHelper.getMyPendingApprovals logic as the
        // My Approvals inbox, so the badge count and the inbox list always
        // agree on what's actionable right now.
        _loadPendingApprovalCount: function () {
            var oModel  = this.getOwnerComponent().getModel();
            var oUiModel = this.getView().getModel("ui");

            return ApprovalHelper.getCurrentUserId(oModel)
                .then(function (sUserId) {
                    return ApprovalHelper.getMyPendingApprovals(oModel, sUserId);
                })
                .then(function (aRows) {
                    oUiModel.setProperty("/pendingApprovals", aRows.length);
                    return aRows;
                })
                .catch(function (oErr) {
                    console.warn("Could not load pending approvals", oErr);
                    oUiModel.setProperty("/pendingApprovals", 0);
                    return null;
                });
        },

        // ── Live refresh of the bell ────────────────────────────────────
        // Every 30 s while the browser tab is visible, and at once when the user
        // comes back to the tab: the badge count is read again, the open bell
        // list is reloaded, and a request newly waiting for the user is announced.
        _startNotificationPolling: function () {
            var that = this;
            this._mKnownPending = null;   // cr|step of the requests already waiting (null: first check)
            var fnCheck = function () {
                if (document.hidden) { return; }
                var p = that._loadPendingApprovalCount();
                if (!p) { return; }
                p.then(function (aRows) {
                    if (!aRows) { return; }
                    var mNow = {};
                    aRows.forEach(function (r) { mNow[r.cr_id + "|" + r.step_number] = true; });
                    var iNew = that._mKnownPending
                        ? Object.keys(mNow).filter(function (k) { return !that._mKnownPending[k]; }).length : 0;
                    that._mKnownPending = mNow;
                    if (iNew) {
                        MessageToast.show(iNew === 1
                            ? "A new request is waiting for your approval."
                            : iNew + " new requests are waiting for your approval.");
                    }
                    if (that._pNotificationsPopover) {
                        that._pNotificationsPopover.then(function (oPopover) {
                            if (oPopover.isOpen()) { that._loadNotifications(); }
                        });
                    }
                });
            };
            this._fnNotifCheck = fnCheck;
            this._iNotifTimer = setInterval(fnCheck, 30000);
            this._fnNotifVisibility = function () { if (!document.hidden) { fnCheck(); } };
            document.addEventListener("visibilitychange", this._fnNotifVisibility);
            fnCheck();
        },
 
        // ── ShellBar breadcrumb helper ──────────────────────────────────
        _onAnyRouteMatched: function (oEvent) {
            // Keep the ShellBar badge current: any navigation (e.g. after
            // submitting a request or recording a decision) re-counts.
            this._sNavKeyBefore = undefined;
            this._loadPendingApprovalCount();
            this._setShellBreadcrumb(oEvent.getParameter("name"));
        },
        _setShellBreadcrumb: function (sKey) {
            var sLabel = mRouteLabels[sKey] || sKey;
            this.getView().getModel("ui").setProperty("/shellBreadcrumb", sLabel);
        },
        // ── Navigation item select ──────────────────────────────────────
        onNavItemSelect: function (oEvent) {
            var oItem = oEvent.getParameter("item");
            if (!oItem) return;
 
            // Explicitly move focus away from the nav item BEFORE navigating.
            // This prevents the aria-hidden conflict: when UI5 collapses a
            // NavigationListItem group it sets aria-hidden on it, but if a
            // child anchor still has focus the browser fires an accessibility
            // warning ("Blocked aria-hidden on a focused element").
            // Moving focus to the body first ensures the element is no longer
            // focused when UI5 sets aria-hidden on it.
            if (document.activeElement && document.activeElement !== document.body) {
                document.activeElement.blur();
            }
 
            var sKey = oItem.getKey();

            // Business Partner / Material headings fold their entries in and out.
            // Entries are shown/hidden here; the previous page stays highlighted.
            // Grouping is a heading inside Business Partner: folding Business Partner hides it with
            // its entries; unfolding shows its entries again only if Grouping itself is unfolded.
            var mGroups = {
                grpBP:       { head: "navGrpBP",       label: "Business Partner",
                               items: ["navBpCat", "navBpRole", "navGrpGrouping"], sub: "grpGrouping" },
                grpGrouping: { head: "navGrpGrouping", label: "Grouping", items: ["navAgCust", "navAgVend", "navAgBp"] },
                grpMat:      { head: "navGrpMat",      label: "Material", items: ["navMatType", "navMatInd"] }
            };
            if (mGroups[sKey]) {
                var oGrp = mGroups[sKey];
                var aKids = oGrp.items.map(function (s) { return this.byId(s); }.bind(this));
                var bShow = !aKids[0].getVisible();
                aKids.forEach(function (o) { o.setVisible(bShow); });
                if (oGrp.sub) {
                    var bSubOpen = this.byId(mGroups[oGrp.sub].head).getText().indexOf("\u25BE") === 0;
                    mGroups[oGrp.sub].items.forEach(function (s) { this.byId(s).setVisible(bShow && bSubOpen); }.bind(this));
                }
                this.byId(oGrp.head).setText((bShow ? "\u25BE  " : "\u25B8  ") + oGrp.label);
                // UI5 selects the clicked heading after this handler returns;
                // put the highlight back on the page that is actually open.
                var oSideNav = this.byId("sideNavigation"), sBack = this._sNavKey || "home";
                setTimeout(function () { oSideNav.setSelectedKey(sBack); }, 0);
                return;
            }
            // A menu group (Screen Setup, Master Data Settings, ...): a click anywhere on it
            // folds it in or out, not only on the arrow. The page that is open stays highlighted.
            if (!sKey && oItem.getItems && oItem.getItems().length && this.byId("sideNavigation").getExpanded()) {
                if (oItem.getExpanded()) { oItem.collapse(); } else { oItem.expand(); }
                var oSN = this.byId("sideNavigation"), sCur = this._sNavKey || "home";
                setTimeout(function () { oSN.setSelectedKey(sCur); }, 0);
                return;
            }
            this._sNavKeyBefore = this._sNavKey;
            this._sNavKey = sKey || this._sNavKey;
            if (sKey) {
                var oRouter = this.getOwnerComponent().getRouter();
                if (oRouter.getRoute(sKey)) {
                    oRouter.navTo(sKey);
                } else {
                    MessageToast.show(oItem.getText() + " \u2014 coming soon");
                }
            }
 
            // Auto-collapse on Phone after selection
            if (sap.ui.Device.system.phone) {
                this.byId("toolPage").setSideExpanded(false);
            }
        },
        onHomePress: function () {
            this.getOwnerComponent().getRouter().navTo("home");
        },
        // ── Auto-hide menu ────────────────────────────────────────────────
        // Three states, remembered per browser:
        //   unpinned          slim icon rail that opens while the pointer is on it
        //   pinned open       stays open, the page moves over
        //   pinned collapsed  stays a slim icon rail, no opening on mouse-over
        // The pin button (top-right of the menu) pins / unpins; while pinned, the
        // arrow button next to it switches between open and collapsed. The menu
        // button in the header opens / collapses a pinned menu, or pins it open.
        _initAutoHide: function () {
            var oToolPage = this.byId("toolPage");
            var oDom = oToolPage && oToolPage.getDomRef();
            if (!oDom || sap.ui.Device.system.phone || this._bAutoHideReady) { return; }
            this._bAutoHideReady = true;
            this._bPinned = false;
            oToolPage.addStyleClass("mdmAutoHide");
            var fnInSide = function (o) { return !!(o && o.closest && o.closest(".sapTntToolPageAside, .sapTntToolPageSideContent")); };
            oDom.addEventListener("mouseover", function (e) {
                if (this._bPinned || !fnInSide(e.target)) { return; }
                clearTimeout(this._tHide);
                if (!oToolPage.getSideExpanded()) {
                    this._setSideExpanded(true);
                }
            }.bind(this));
            oDom.addEventListener("mouseout", function (e) {
                if (this._bPinned || !fnInSide(e.target) || fnInSide(e.relatedTarget)) { return; }
                clearTimeout(this._tHide);
                this._tHide = setTimeout(function () { this._setSideExpanded(false); }.bind(this), 300);
            }.bind(this));

            this._createPinButton();
            var sSaved = this._readPinned();
            this._setPinned(sSaved !== "0", sSaved !== "C");
        },
        // Opens/closes the menu and keeps the page and the pin strip in step.
        _setSideExpanded: function (bExpanded) {
            this.byId("toolPage").setSideExpanded(bExpanded);
            if (this._oPinHost) {
                this._oPinHost.classList.toggle("mdmPinHostRail", !bExpanded);
            }
            this._refitPage();
        },
        // bPinned: no opening / closing on mouse-over. bOpen: for a pinned menu,
        // open (true) or collapsed to the icon rail (false).
        _setPinned: function (bPinned, bOpen) {
            var oToolPage = this.byId("toolPage");
            clearTimeout(this._tHide);
            this._bPinned = !!bPinned;
            this._bPinOpen = this._bPinned && bOpen !== false;
            oToolPage[this._bPinned ? "removeStyleClass" : "addStyleClass"]("mdmAutoHide");
            this._setSideExpanded(this._bPinOpen);
            if (this._oPinBtn) {
                this._oPinBtn.setPressed(this._bPinned);
                this._oPinBtn.setIcon(this._bPinned ? "sap-icon://pushpin-on" : "sap-icon://pushpin-off");
                this._oPinBtn.setTooltip(this._bPinned
                    ? "Unpin menu (open on mouse-over)"
                    : "Pin menu (keep it as it is)");
            }
            if (this._oCollapseBtn) {
                this._oCollapseBtn.setVisible(this._bPinned);
                this._oCollapseBtn.setIcon(this._bPinOpen ? "sap-icon://navigation-left-arrow" : "sap-icon://navigation-right-arrow");
                this._oCollapseBtn.setTooltip(this._bPinOpen ? "Collapse menu (stays pinned)" : "Open menu (stays pinned)");
            }
            var sState = !this._bPinned ? "0" : (this._bPinOpen ? "1" : "C");
            try { window.localStorage.setItem(PIN_STORAGE_KEY, sState); } catch (e) { /* storage blocked */ }
        },
        // "0" unpinned, "1" pinned open, "C" pinned collapsed
        _readPinned: function () {
            var s = null;
            try { s = window.localStorage.getItem(PIN_STORAGE_KEY); } catch (e) { /* storage blocked */ }
            return s === "1" || s === "C" ? s : "0";
        },
        // The ToolPage's side area only takes a SideNavigation, so the pin
        // button lives in a small strip of our own placed above it. A ToolPage
        // re-render replaces its DOM, so the strip is put back after each one.
        _createPinButton: function () {
            if (this._oPinBtn) { return; }
            this._oPinHost = document.createElement("div");
            this._oPinHost.className = "mdmPinHost";
            this._attachPinHost();
            // pinned: open <-> collapsed (hidden while unpinned)
            this._oCollapseBtn = new Button({
                icon: "sap-icon://navigation-left-arrow",
                type: "Transparent",
                visible: false,
                press: function () {
                    this._setPinned(true, !this._bPinOpen);
                }.bind(this)
            }).addStyleClass("mdmPinBtn mdmCollapseBtn");
            this._oCollapseBtn.placeAt(this._oPinHost);
            // pinning keeps the menu as it is on screen (open, or the rail)
            this._oPinBtn = new ToggleButton({
                icon: "sap-icon://pushpin-off",
                type: "Transparent",
                press: function (oEvent) {
                    var bPin = oEvent.getParameter("pressed");
                    this._setPinned(bPin, bPin && this.byId("toolPage").getSideExpanded());
                }.bind(this)
            }).addStyleClass("mdmPinBtn");
            this._oPinBtn.placeAt(this._oPinHost);
            this.byId("toolPage").addEventDelegate({
                onAfterRendering: this._attachPinHost.bind(this)
            });
        },
        _attachPinHost: function () {
            var oDom = this.byId("toolPage").getDomRef();
            var oAside = oDom && oDom.querySelector(".sapTntToolPageAsideContent");
            if (oAside && this._oPinHost && this._oPinHost.parentNode !== oAside) {
                oAside.insertBefore(this._oPinHost, oAside.firstChild);
            }
        },
        // the page follows the menu width (move over, no overlap)
        _refitPage: function () {
            [30, 250, 500].forEach(function (t) {
                setTimeout(function () { this._adjustContentWidth(); }.bind(this), t);
            }.bind(this));
        },
        onSideNavToggle: function () {
            var oToolPage = this.byId("toolPage");
            if (this._bAutoHideReady) {
                // pinned: open <-> collapsed; unpinned: pin it open
                this._setPinned(true, this._bPinned ? !this._bPinOpen : true);
            } else {
                oToolPage.setSideExpanded(!oToolPage.getSideExpanded());
            }
 
            // Wait for SAP animation to finish then remeasure
            setTimeout(function () {
                this._adjustContentWidth();
                this._fixClipPath();
            }.bind(this), 300);
        },
        // ── Remove SAP's clip-path inline style that hides content ──────
        _fixClipPath: function () {
            var oToolPage = this.byId("toolPage");
            if (!oToolPage) return;
            var oToolPageDom = oToolPage.getDomRef();
            if (!oToolPageDom) return;
 
            // Target EVERY DynamicPage content wrapper currently in the DOM,
            // so the fix works for FieldMaster, FieldGroups, ValueTables,
            // ValidationRules — whichever page is showing.
            var aWrappers = oToolPageDom.querySelectorAll(
                "[id$='-contentWrapper'], .sapFDynamicPageContentWrapper"
            );
            aWrappers.forEach(function (oWrapper) {
                if (oWrapper.style.clipPath && oWrapper.style.clipPath !== "none") {
                    oWrapper.style.clipPath = "none";
                }
                oWrapper.style.overflow = "auto";
            });
        },
        // ── ShellBar search icon pressed ────────────────────────────────
        onSearchOpen: function () {
            // ShellBar handles its own search overlay; stub for custom logic
        },
 
        // ── Notifications ───────────────────────────────────────────────
        // Lazy-loads the popover fragment on first press and caches it —
        // same pattern used elsewhere in this app for on-demand dialogs.
        // Maps event_type -> NotificationListItem priority purely for the
        // colored accent bar (REJECTED reads as more urgent than APPROVED),
        // and formats createdAt into something readable. No read/unread
        // tracking — see the fragment's own comment for why.
        onNotificationsPress: function (oEvent) {
            var oView = this.getView();
            if (this._pNotificationsPopover) {
                this._loadNotifications();
                this._pNotificationsPopover.then(function (oPopover) {
                    oPopover.openBy(this.byId("shellBar"));
                }.bind(this));
                return;
            }
            this._pNotificationsPopover = Fragment.load({
                id: oView.getId(),
                name: "mdm.portal.view.Fragment.NotificationsPopover",
                controller: this
            }).then(function (oPopover) {
                oView.addDependent(oPopover);
                oPopover.setModel(new JSONModel({ items: [], pending: [] }), "notif");
                this._loadNotifications();
                oPopover.openBy(this.byId("shellBar"));
                return oPopover;
            }.bind(this));
        },
 
        _loadNotifications: function () {
            var oModel = this.getOwnerComponent().getModel();
            var that = this;
            ApprovalHelper.getCurrentUserId(oModel).then(function (sUserId) {
                // Pending approvals (same source as the badge) + activity log,
                // loaded independently so one failing doesn't blank the other.
                var pPending = ApprovalHelper.getMyPendingApprovals(oModel, sUserId)
                    .catch(function (e) { console.warn("[Notif] pending approvals failed", e); return []; });
                var pLog = ApprovalHelper.getMyNotifications(oModel, sUserId, 20)
                    .catch(function (e) { console.warn("Could not load notifications", e); return []; });
                return Promise.all([pPending, pLog]);
            }).then(function (aRes) {
                console.log("[Notif] pending rows:", aRes[0].length, aRes[0], "| activity rows:", aRes[1].length, aRes[1]);
                var mPriority = {
                    REJECTED: "High", SENT_BACK: "Medium", ASSIGNED: "Medium",
                    APPROVED: "Low", ESCALATED: "High", POSTED: "Low", POSTING_FAILED: "High"
                };
                // Newest first: a waiting request is dated by when it reached this
                // user (its latest ASSIGNED notification), else by its submit date.
                var fnTime = function (v) {
                    var t = v ? new Date(v).getTime() : NaN;
                    return isNaN(t) ? 0 : t;
                };
                var mAssignedAt = {};
                aRes[1].forEach(function (n) {
                    if (n.event_type !== "ASSIGNED" || !n.cr_cr_id) { return; }
                    var t = fnTime(n.sent_at || n.createdAt);
                    if (t > (mAssignedAt[n.cr_cr_id] || 0)) { mAssignedAt[n.cr_cr_id] = t; }
                });
                var aPending = aRes[0].map(function (r) {
                    return { r: r, t: mAssignedAt[r.cr_id] || fnTime(r.submitted_at) };
                }).sort(function (a, b) { return b.t - a.t; }).map(function (o) {
                    var r = o.r;
                    var aDesc = [];
                    if (r.requester)         { aDesc.push("Requested by " + r.requester); }
                    if (r.release_code_id)   { aDesc.push("Release code " + r.release_code_id); }
                    if (r.step_number)       { aDesc.push("Step " + r.step_number); }
                    return {
                        cr_id      : r.cr_id,
                        step_number: r.step_number,
                        title      : "CR " + r.cr_id + (r.subject ? " \u2014 " + r.subject : ""),
                        body       : aDesc.join(" \u00B7 "),
                        displayDate: that._formatNotificationDate(o.t ? new Date(o.t) : null),
                        priority   : r.due_at && new Date(r.due_at) < new Date() ? "High" : "Medium"
                    };
                });
                // An ASSIGNED notification for a CR that is still waiting in the
                // pending section is the same information twice - hide it there.
                var mPendingCr = {};
                aRes[0].forEach(function (r) { mPendingCr[r.cr_id] = true; });
                var aLog = aRes[1].filter(function (n) {
                    return !(n.event_type === "ASSIGNED" && mPendingCr[n.cr_cr_id]);
                }).sort(function (a, b) {
                    return fnTime(b.sent_at || b.createdAt) - fnTime(a.sent_at || a.createdAt);
                });
                var aItems = aLog.map(function (n) {
                    return {
                        notification_id: n.notification_id,
                        cr_id       : n.cr_cr_id || "",
                        subject     : n.subject || "",
                        body        : n.body || "",
                        priority    : mPriority[n.event_type] || "None",
                        displayDate : that._formatNotificationDate(n.sent_at || n.createdAt)
                    };
                });
                // Opening the popover also corrects the badge to the fresh count.
                that.getView().getModel("ui").setProperty("/pendingApprovals", aPending.length);
                that._pNotificationsPopover.then(function (oPopover) {
                    var oM = oPopover.getModel("notif");
                    oM.setProperty("/pending", aPending);
                    oM.setProperty("/items", aItems);
                });
            }).catch(function (oErr) {
                console.error("[Notif] popover load failed", oErr);
            });
        },

        // Pending approval row -> straight into the approval step.
        onPendingItemPress: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("notif");
            if (!oCtx) { return; }
            var o = oCtx.getObject();
            this._pNotificationsPopover.then(function (oPopover) { oPopover.close(); });
            this.getOwnerComponent().getRouter().navTo("approvalDetail", {
                crId: encodeURIComponent(o.cr_id),
                stepNumber: o.step_number
            });
        },

        _formatNotificationDate: function (vDate) {
            if (!vDate) { return ""; }
            var oDate = new Date(vDate);
            if (isNaN(oDate.getTime())) { return ""; }
            var iDiffMs = Date.now() - oDate.getTime();
            var iDiffMin = Math.round(iDiffMs / 60000);
            if (iDiffMin < 1) { return "just now"; }
            if (iDiffMin < 60) { return iDiffMin + " min ago"; }
            var iDiffHr = Math.round(iDiffMin / 60);
            if (iDiffHr < 24) { return iDiffHr + " hr ago"; }
            var iDiffDay = Math.round(iDiffHr / 24);
            if (iDiffDay < 7) { return iDiffDay + " day" + (iDiffDay === 1 ? "" : "s") + " ago"; }
            return oDate.toLocaleDateString();
        },
 
        // Clicking a notification takes you to the related CR — same
        // detail page whether the notification was an assignment or a
        // decision, since Notification doesn't carry step_number to route
        // straight into a specific approval step.
        onNotificationItemPress: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("notif");
            var sCrId = oCtx && oCtx.getProperty("cr_id");
            this._pNotificationsPopover.then(function (oPopover) { oPopover.close(); });
            if (!sCrId) { return; }
            this.getOwnerComponent().getRouter().navTo("myRequestDetail", { crId: sCrId });
        },
        onExit: function () {
            if (this._iNotifTimer) { clearInterval(this._iNotifTimer); }
            if (this._fnNotifVisibility) { document.removeEventListener("visibilitychange", this._fnNotifVisibility); }
            if (this._oClipPathObserver) {
                this._oClipPathObserver.disconnect();
            }
            if (this._oPinBtn) {
                this._oPinBtn.destroy();
            }
            if (this._oCollapseBtn) {
                this._oCollapseBtn.destroy();
            }
        },
        // ── User avatar / profile ───────────────────────────────────────
 
        // Resolves the logged-in user (same getCurrentUser() function used
        // elsewhere for approval routing) and derives the two-letter
        // initials shown on the ShellBar avatar — previously hardcoded to
        // "RJ" regardless of who was actually logged in.
        _loadCurrentUser: function () {
            var oUiModel = this.getView().getModel("ui");
            var oModel = this.getOwnerComponent().getModel();
 
            ApprovalHelper.getCurrentUserId(oModel).then(function (sUserId) {
                oUiModel.setProperty("/userId", sUserId);
                oUiModel.setProperty("/userInitials", this._deriveInitials(sUserId));
            }.bind(this));
        },
 
        // "geethagini.sivamoorthy@intellectconsulting.io" -> "GS" (first
        // letter of each dot/underscore/hyphen-separated part of the email's
        // local part — matches how every seeded user id in this app is
        // formatted: firstname.lastname@...). Falls back sensibly for
        // anything that doesn't fit that shape rather than showing nothing.
        _deriveInitials: function (sUserId) {
            if (!sUserId || sUserId === "anonymous") { return "?"; }
            var sLocalPart = sUserId.split("@")[0];
            var aParts = sLocalPart.split(/[._-]+/).filter(Boolean);
            if (aParts.length >= 2) {
                return (aParts[0].charAt(0) + aParts[1].charAt(0)).toUpperCase();
            }
            if (aParts.length === 1 && aParts[0]) {
                return aParts[0].substring(0, 2).toUpperCase();
            }
            return "?";
        },
 
        onAvatarPress: function (oEvent) {
            if (!this._oUserPopover) {
                this._oUserPopover = new Popover({
                    placement: "Bottom",
                    showHeader: false,
                    contentWidth: "16rem",
                    content: [
                        new VBox({
                            class: "sapUiSmallMargin",
                            items: [
                                new Title({ text: "Signed in as", level: "H6" }),
                                new Text({
                                    text: "{ui>/userId}",
                                    class: "sapUiTinyMarginTop"
                                }),
                                new Button({
                                    text: "Sign Out",
                                    icon: "sap-icon://log",
                                    type: "Transparent",
                                    width: "100%",
                                    class: "sapUiSmallMarginTop",
                                    press: this.onSignOut.bind(this)
                                })
                            ]
                        })
                    ]
                });
                this.getView().addDependent(this._oUserPopover);
            }
            this._oUserPopover.openBy(oEvent.getSource());
        },

        // Signs the user out of SAP BTP: the app router's logout endpoint (xs-app.json
        // "logout") ends the app session and the XSUAA login, then shows logout.html.
        // Unsaved work on the open page is asked about first (LeaveGuard).
        onSignOut: function () {
            if (this._oUserPopover) { this._oUserPopover.close(); }
            MessageBox.confirm("Sign out of the MDM Portal?\n\nYou are signed out of SAP BTP as well and need to sign in again to continue.", {
                title: "Sign Out",
                actions: ["Sign Out", MessageBox.Action.CANCEL],
                emphasizedAction: "Sign Out",
                onClose: function (sAction) {
                    if (sAction !== "Sign Out") { return; }
                    LeaveGuard.leaveApp(function () {
                        window.location.replace(SIGN_OUT_URL);
                    });
                }
            });
        }
    });
});