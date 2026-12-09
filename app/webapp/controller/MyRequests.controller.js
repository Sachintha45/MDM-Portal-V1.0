sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "mdm/portal/util/ApprovalHelper",
    "mdm/portal/util/ListPaging",
    "mdm/portal/util/ListFilterReset"
], function (Controller, JSONModel, Filter, FilterOperator, Sorter, MessageToast, MessageBox, ApprovalHelper, ListPaging, ListFilterReset) {
    "use strict";

    return Controller.extend("mdm.portal.controller.MyRequests", {

        onInit: function () {
            ListPaging.attach(this, "crTable");

            var oViewModel = new JSONModel({ busy: false });
            this.getView().setModel(oViewModel, "view");

            // "My Requests" must only ever show the logged-in user's own
            // change requests — resolve who that is once, up front, and
            // scope every filter/refresh to it from then on. Without this,
            // the table (bound straight to /ChangeRequests, which has no
            // server-side requester restriction — other screens like My
            // Approvals deliberately need to see everyone's CRs) shows
            // every user's requests, not just the current user's.
            this._sMyUserId = null;
            this._pMyUserId = ApprovalHelper.getCurrentUserId(this.getOwnerComponent().getModel())
                .then(function (sUserId) {
                    this._sMyUserId = sUserId;
                    this._applyFilters();
                }.bind(this));

            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("myRequests").attachPatternMatched(this._onRouteMatched, this);
        },

        // The OData v4 model doesn't hand DateTimeOffset properties to a
        // composite-binding "type:" declaration the way it expects (that
        // throws "Illegal ... value" here); a plain formatter over the
        // ISO string sidesteps the mismatch entirely — same approach
        // already used in ReleaseCodeDetail.controller.js's _fmtDate.
        formatDateTime: function (sVal) {
            if (!sVal) { return ""; }
            try {
                return new Date(sVal).toLocaleString(undefined, {
                    year: "numeric", month: "short", day: "numeric",
                    hour: "2-digit", minute: "2-digit"
                });
            } catch (e) { return sVal; }
        },

        // "View error" link is shown only for POSTING_FAILED requests that carry an error text.
        formatPostingErrorVisible: function (sStatus, sError) {
            return String(sStatus || "").trim().toUpperCase() === "POSTING_FAILED" && !!sError;
        },

        // Shows why S/4HANA rejected the posting of a POSTING_FAILED request.
        onPostingErrorPress: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext();
            MessageBox.error(
                "S/4HANA rejected the Business Partner posting:\n\n" + (oCtx.getProperty("posting_error") || ""),
                { title: "Posting Failed — " + oCtx.getProperty("cr_id") }
            );
        },

        _onRouteMatched: function () {
            // Re-apply filters (requester scope + whatever status/type/search
            // is currently set) each time the route is hit, rather than a
            // bare refresh — this guarantees the requester scope is in place
            // even on the very first navigation, where onInit's user-id
            // lookup may still be in flight.
            // The OData V4 list binding keeps its cached data when the same
            // filters are applied again, so a request created since the last
            // visit (e.g. just submitted from Create BP) would not appear
            // until a browser refresh. Force a reload from the server too.
            // Opened from another menu item: start without the header filters of the last visit.
            if (ListFilterReset.enteredFromElsewhere("myRequests")) {
                this.byId("selStatus").setSelectedKey("");
                this.byId("selType").setSelectedKey("");
                this.byId("sfSearch").setValue("");
            }
            this._pMyUserId.then(function () {
                this._applyFilters();
                var oBinding = this.byId("crTable").getBinding("items");
                if (oBinding) { oBinding.refresh(); }
            }.bind(this));
        },

        onFilterChange: function () {
            this._applyFilters();
        },

        onSearch: function () {
            this._applyFilters();
        },

        _applyFilters: function () {
            var sStatus = this.byId("selStatus").getSelectedKey();
            var sType   = this.byId("selType").getSelectedKey();
            var sQuery  = this.byId("sfSearch").getValue().toLowerCase();

            var aFilters = [];
            // Always scope the list to the current user's own requests.
            if (this._sMyUserId) {
                aFilters.push(new Filter("requester", FilterOperator.EQ, this._sMyUserId));
            }
            if (sStatus) { aFilters.push(new Filter("status",       FilterOperator.EQ, sStatus)); }
            if (sType)   { aFilters.push(new Filter("request_type", FilterOperator.EQ, sType)); }
            if (sQuery)  {
                aFilters.push(new Filter({
                    filters: [
                        new Filter({ path: "cr_id",    operator: FilterOperator.Contains, value1: sQuery, caseSensitive: false }),
                        new Filter({ path: "requester",operator: FilterOperator.Contains, value1: sQuery, caseSensitive: false })
                    ],
                    and: false
                }));
            }

            var oTable   = this.byId("crTable");
            var oBinding = oTable.getBinding("items");
            oBinding.filter(aFilters.length
                ? (aFilters.length === 1 ? aFilters : [new Filter({ filters: aFilters, and: true })])
                : []);
        },

        onRefresh: function () {
            var oBinding = this.byId("crTable").getBinding("items");
            if (oBinding) { oBinding.refresh(); }
        },

        onRowPress: function (oEvent) {
            var sCrId = oEvent.getSource().getBindingContext().getProperty("cr_id");
            this.getOwnerComponent().getRouter().navTo("myRequestDetail", {
                crId: encodeURIComponent(sCrId)
            });
        },

        onCrLinkPress: function (oEvent) {
            var sCrId = oEvent.getSource().getBindingContext().getProperty("cr_id");
            this.getOwnerComponent().getRouter().navTo("myRequestDetail", {
                crId: encodeURIComponent(sCrId)
            });
        },

        onCreateBP: function () {
            this.getOwnerComponent().getRouter().navTo("createBP");
        },

        onDeleteRow: function (oEvent) {
            // Stop the row press from firing too
            oEvent.stopPropagation ? oEvent.stopPropagation() : null;

            var oCtx    = oEvent.getSource().getBindingContext();
            var sCrId   = oCtx.getProperty("cr_id");
            var sStatus = oCtx.getProperty("status");

            var sTitle = sStatus === "DRAFT" ? "Delete Draft" : "Cancel Request";
            var sMsg   = sStatus === "DRAFT"
                ? "Permanently delete draft " + sCrId + "? This cannot be undone."
                : "Cancel request " + sCrId + "? It will be marked as Cancelled.";

            MessageBox.confirm(sMsg, {
                title           : sTitle,
                icon            : MessageBox.Icon.WARNING,
                actions         : [MessageBox.Action.YES, MessageBox.Action.NO],
                emphasizedAction: MessageBox.Action.NO,
                onClose         : function (sAction) {
                    if (sAction !== MessageBox.Action.YES) { return; }
                    this._deleteOrCancelCR(sCrId);
                }.bind(this)
            });
        },

        _deleteOrCancelCR: function (sCrId) {
            var oVm    = this.getView().getModel("view");
            var oModel = this.getOwnerComponent().getModel();
            var sUrl   = oModel.getServiceUrl().replace(/\/$/, "") + "/DeleteChangeRequest";

            oVm.setProperty("/busy", true);

            fetch(sUrl, {
                method : "POST",
                headers: { "Content-Type": "application/json", "Accept": "application/json" },
                body   : JSON.stringify({ cr_id: sCrId, reason: "" })
            })
            .then(function (r) {
                if (!r.ok) {
                    return r.json().then(function (e) {
                        throw new Error((e.error && e.error.message) || "HTTP " + r.status);
                    });
                }
                return r.json();
            })
            .then(function (oData) {
                oVm.setProperty("/busy", false);
                MessageToast.show(oData.value && oData.value.message
                    ? oData.value.message : sCrId + " removed.");
                // Refresh the list
                var oBinding = this.byId("crTable").getBinding("items");
                if (oBinding) { oBinding.refresh(); }
            }.bind(this))
            .catch(function (oErr) {
                oVm.setProperty("/busy", false);
                MessageBox.error("Could not remove: " + oErr.message);
            }.bind(this));
        },

        onNavHome: function () {
            this.getOwnerComponent().getRouter().navTo("home", {}, true);
        }
    });
});