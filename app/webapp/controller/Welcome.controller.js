sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "mdm/portal/util/ApprovalHelper"
], function (Controller, JSONModel, ApprovalHelper) {
    "use strict";

    var DAY = 24 * 60 * 60 * 1000;

    function _fetchJson(sUrl) {
        return fetch(sUrl, { headers: { Accept: "application/json" } })
            .then(function (r) { return r.json(); })
            .then(function (d) { return (d && d.value !== undefined) ? d.value : []; })
            .catch(function () { return []; });
    }

    // exact row count of an OData query (…/ChangeRequests/$count?$filter=…), 0 when it fails
    function _fetchCount(sUrl) {
        return fetch(sUrl, { headers: { Accept: "text/plain" } })
            .then(function (r) { return r.ok ? r.text() : "0"; })
            .then(function (s) { var n = parseInt(s, 10); return isNaN(n) ? 0 : n; })
            .catch(function () { return 0; });
    }

    // every request status, counted one by one for the tiles
    var STATUSES = ["DRAFT", "IN_APPROVAL", "APPROVED", "SENT_BACK", "REJECTED", "POSTING_FAILED", "POSTED", "CANCELLED"];

    return Controller.extend("mdm.portal.controller.Welcome", {

        onInit: function () {
            this.getView().setModel(new JSONModel({
                busy: false,
                greeting: "Welcome",
                subtitle: "",
                isApprover: false,
                kpi: { pending: "0", pendingNote: "", created: "0", createdNote: "", open: "0", openNote: "",
                       returned: "0", returnedNote: "", posted: "0", postedNote: "" },
                actions: [],
                activity: []
            }), "home");

            // reload every time Home is shown, so the numbers are never stale
            this.getOwnerComponent().getRouter().getRoute("home")
                .attachPatternMatched(this._load, this);
        },

        // ── Greeting ──────────────────────────────────────────────────
        // "Good morning / afternoon / evening, <first name>" — just "Welcome"
        // when no usable name can be worked out from the login.
        _firstName: function (sUserId) {
            if (!sUserId || sUserId === "anonymous") { return ""; }
            var sFirst = String(sUserId).split("@")[0].split(/[._\-\s]+/)[0] || "";
            if (!/^[A-Za-zÀ-ɏ]{2,}$/.test(sFirst)) { return ""; }
            return sFirst.charAt(0).toUpperCase() + sFirst.slice(1).toLowerCase();
        },

        _greeting: function (sUserId) {
            var iHour = new Date().getHours();
            var sPart = iHour < 12 ? "Good morning" : (iHour < 17 ? "Good afternoon" : "Good evening");
            var sName = this._firstName(sUserId);
            return sName ? sPart + ", " + sName : "Welcome";
        },

        _ago: function (sIso) {
            if (!sIso) { return ""; }
            var iMin = Math.round((Date.now() - new Date(sIso).getTime()) / 60000);
            if (iMin < 1)  { return "just now"; }
            if (iMin < 60) { return iMin + " min ago"; }
            var iHr = Math.round(iMin / 60);
            if (iHr < 24)  { return iHr + " hr ago"; }
            var iDay = Math.round(iHr / 24);
            return iDay + " day" + (iDay === 1 ? "" : "s") + " ago";
        },

        _plural: function (n, s) { return n + " " + s + (n === 1 ? "" : "s"); },

        // ── Data ──────────────────────────────────────────────────────
        _load: function () {
            var oModel  = this.getOwnerComponent().getModel();
            var oHome   = this.getView().getModel("home");
            var sBase   = oModel.getServiceUrl().replace(/\/$/, "");
            oHome.setProperty("/busy", true);

            ApprovalHelper.getCurrentUserId(oModel).then(function (sUserId) {
                oHome.setProperty("/greeting", this._greeting(sUserId));
                var sUser = encodeURIComponent(String(sUserId).replace(/'/g, "''"));

                var sMineFilter = "requester eq '" + sUser + "'";
                // requests that need the user's correction (for the "Needs your action" list)
                var pMine = _fetchJson(sBase + "/ChangeRequests?$filter=" + sMineFilter +
                    " and (status eq 'SENT_BACK' or status eq 'REJECTED' or status eq 'POSTING_FAILED')" +
                    "&$select=cr_id,request_type,status,reference_object_no,posted_at,submitted_at,modifiedAt," +
                    "master_data_type_master_data_type_id,bp_category_category_id" +
                    "&$orderby=modifiedAt desc&$top=50");
                var pCodes = _fetchJson(sBase + "/ReleaseCodeUsers?$filter=user_id eq '" + sUser +
                    "' and active eq true&$select=release_code_release_code_id&$top=50");

                // tile numbers: exact counts from the server per status (no row limit)
                var sCount = sBase + "/ChangeRequests/$count?$filter=" + sMineFilter;
                var oWeekAgo = new Date(Date.now() - 7 * DAY).toISOString();
                var pCounts = Promise.all(STATUSES.map(function (s) {
                    return _fetchCount(sCount + " and status eq '" + s + "'");
                }).concat([
                    _fetchCount(sCount),
                    _fetchCount(sCount + " and status eq 'POSTED' and posted_at ge " + oWeekAgo)
                ])).then(function (a) {
                    var o = { total: a[STATUSES.length], postedWeek: a[STATUSES.length + 1] };
                    STATUSES.forEach(function (s, i) { o[s] = a[i]; });
                    return o;
                });

                return Promise.all([
                    ApprovalHelper.getMyPendingApprovals(oModel, sUserId).catch(function () { return []; }),
                    pMine,
                    pCodes,
                    ApprovalHelper.getMyNotifications(oModel, sUserId, 6).catch(function () { return []; }),
                    pCounts
                ]);
            }.bind(this)).then(function (a) {
                this._fill(a[0] || [], a[1] || [], a[2] || [], a[3] || [], a[4] || {});
            }.bind(this)).catch(function () {
                /* leave the page with its defaults */
            }).then(function () {
                oHome.setProperty("/busy", false);
            });
        },

        _label: function (r) {
            var sType = r.request_type === "CHANGE" ? "Change" : (r.request_type === "CREATE" ? "Create" : (r.request_type || ""));
            var sWhat = r.bp_category_category_id || r.master_data_type_master_data_type_id || "";
            return r.cr_id + (sType ? " · " + sType : "") + (sWhat ? " · " + sWhat : "");
        },

        // oCnt: my requests counted by status (DRAFT, IN_APPROVAL, …), plus total and postedWeek
        _fill: function (aPending, aMine, aCodes, aNotifs, oCnt) {
            var oHome = this.getView().getModel("home");
            var iNow  = Date.now();
            var n = function (s) { return oCnt[s] || 0; };

            var iOld = aPending.filter(function (p) {
                return p.submitted_at && (iNow - new Date(p.submitted_at).getTime()) > 2 * DAY;
            }).length;

            // open = not finished yet: draft, in approval, approved and waiting to be posted
            var iOpen     = n("DRAFT") + n("IN_APPROVAL") + n("APPROVED");
            // needs the user's correction: sent back, rejected, posting to S/4 failed
            var iReturned = n("SENT_BACK") + n("REJECTED") + n("POSTING_FAILED");
            var aReturned = aMine;
            var aOpenNote = [n("DRAFT") + " draft", n("IN_APPROVAL") + " in approval"];
            if (n("APPROVED")) { aOpenNote.push(n("APPROVED") + " approved, to be posted"); }
            var aRetNote = [];
            if (n("SENT_BACK"))      { aRetNote.push(n("SENT_BACK") + " sent back"); }
            if (n("REJECTED"))       { aRetNote.push(n("REJECTED") + " rejected"); }
            if (n("POSTING_FAILED")) { aRetNote.push(n("POSTING_FAILED") + " posting failed"); }

            oHome.setProperty("/isApprover", aPending.length > 0 || aCodes.length > 0);
            oHome.setProperty("/kpi", {
                pending: String(aPending.length),
                pendingNote: iOld ? iOld + " older than 2 days" : "",
                created: String(oCnt.total || 0),
                createdNote: n("CANCELLED") ? n("CANCELLED") + " cancelled" : "All requests you created",
                open: String(iOpen),
                openNote: aOpenNote.join(", "),
                returned: String(iReturned),
                returnedNote: aRetNote.join(", "),
                posted: String(n("POSTED")),
                postedNote: (oCnt.postedWeek || 0) + " this week"
            });

            // Needs your action: approvals first (oldest waiting first), then fixes
            var aActions = aPending.slice().sort(function (x, y) {
                return new Date(x.submitted_at || 0) - new Date(y.submitted_at || 0);
            }).map(function (p) {
                return {
                    kind: "approve", cr_id: p.cr_id, step_number: p.step_number,
                    title: this._label(p),
                    description: (p.requester ? "Submitted by " + p.requester + " · " : "") + this._ago(p.submitted_at),
                    tag: "Approve", tagState: "Warning"
                };
            }.bind(this)).concat(aReturned.map(function (r) {
                return {
                    kind: "fix", cr_id: r.cr_id,
                    title: this._label(r),
                    description: (r.status === "REJECTED" ? "Rejected"
                        : (r.status === "POSTING_FAILED" ? "Posting to SAP failed" : "Returned for changes")) +
                        " · " + this._ago(r.modifiedAt),
                    tag: "Fix", tagState: "Error"
                };
            }.bind(this)));
            oHome.setProperty("/actions", aActions.slice(0, 8));

            var iTodo = aPending.length;
            oHome.setProperty("/subtitle", iTodo
                ? "You have " + this._plural(iTodo, "request") + " waiting for your decision."
                : (iReturned
                    ? this._plural(iReturned, "request") + " need your correction."
                    : "You are all caught up."));

            oHome.setProperty("/activity", aNotifs.map(function (n) {
                return { cr_id: n.cr_cr_id || "", title: n.subject || n.event_type || "", when: this._ago(n.createdAt) };
            }.bind(this)));
        },

        // ── Navigation ────────────────────────────────────────────────
        onCreateBp: function () {
            this.getOwnerComponent().getRouter().navTo("createBP");
        },

        onKpiPress: function (oEvent) {
            var sRoute = oEvent.getSource().data("route");
            if (sRoute) { this.getOwnerComponent().getRouter().navTo(sRoute); }
        },

        onActionPress: function (oEvent) {
            var o = oEvent.getSource().getBindingContext("home").getObject();
            var oRouter = this.getOwnerComponent().getRouter();
            if (o.kind === "approve") {
                oRouter.navTo("approvalDetail", { crId: encodeURIComponent(o.cr_id), stepNumber: o.step_number });
            } else {
                oRouter.navTo("myRequestDetail", { crId: encodeURIComponent(o.cr_id) });
            }
        },

        onActivityPress: function (oEvent) {
            var o = oEvent.getSource().getBindingContext("home").getObject();
            if (o.cr_id) {
                this.getOwnerComponent().getRouter().navTo("myRequestDetail", { crId: encodeURIComponent(o.cr_id) });
            }
        }
    });
});