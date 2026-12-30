sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/core/mvc/XMLView",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageBox",
    "sap/m/MessageToast",
    "sap/m/MessageStrip",
    "sap/m/Title",
    "sap/m/Label",
    "sap/m/Text",
    "sap/m/ObjectStatus",
    "sap/m/Avatar",
    "sap/ui/core/Icon",
    "sap/m/VBox",
    "sap/m/HBox",
    "mdm/portal/util/ApprovalHelper"
], function (
    Controller, XMLView, JSONModel, MessageBox, MessageToast, MessageStrip,
    Title, Label, Text, ObjectStatus, Avatar, Icon,
    VBox, HBox, ApprovalHelper
) {
    "use strict";

    return Controller.extend("mdm.portal.controller.MyRequestDetail", {

        onInit: function () {
            this._oViewModel = new JSONModel({
                busy        : false,
                crId        : "",
                status      : "",
                type        : "",
                priority    : "",
                requester   : "",
                createdAt   : "",
                bpNumber    : "",
                postingError: "",
                // waiting for approval, nobody decided yet, and it is my request
                canEditInApproval: false,
                isRequester : false,
                subtitle    : ""
            });
            this.getView().setModel(this._oViewModel, "view");

            // The request is shown in the Create BP layout: the CreateBp view in
            // display mode (read-only), created once and reused for every request.
            this._pBpView = this.getOwnerComponent().runAsOwner(function () {
                return XMLView.create({ viewName: "mdm.portal.view.CreateBp", viewData: { display: true } });
            }).then(function (oView) {
                oView.addStyleClass("mdmBpDisplay");
                this.byId("bpDisplayHost").addItem(oView);
                return oView;
            }.bind(this));

            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("myRequestDetail").attachPatternMatched(this._onRouteMatched, this);
        },

        _onRouteMatched: function (oEvent) {
            var sCrId = decodeURIComponent(oEvent.getParameter("arguments").crId);
            this._loadCR(sCrId);
        },

        // ── Load CR data ─────────────────────────────────────────────

        _loadCR: function (sCrId) {
            var oVm    = this._oViewModel;
            var oModel = this.getOwnerComponent().getModel();
            oVm.setProperty("/busy", true);
            oVm.setProperty("/crId", sCrId);
            oVm.setProperty("/canEditInApproval", false);
            oVm.setProperty("/isRequester", false);
            this._clearUI();

            var that   = this;
            var sBase  = oModel.getServiceUrl().replace(/\/$/, "");
            var sCrKey = "'" + encodeURIComponent(sCrId) + "'";

            var pHeader = fetch(sBase + "/ChangeRequests(" + sCrKey + ")",
                { headers: { Accept: "application/json" } })
                .then(function (r) { return r.json(); });

            // The request's data: CreateBp in display mode loads it itself
            this._pBpView.then(function (oView) {
                oView.getController().displayRequest(sCrId);
            });

            pHeader
            .then(function (oData) {
                oVm.setProperty("/busy",         false);
                oVm.setProperty("/status",       oData.status       || "\u2014");
                // readable status + colour for the header (IN_APPROVAL -> In Approval)
                var mState = { DRAFT: "None", IN_APPROVAL: "Warning", APPROVED: "Success", POSTED: "Success",
                               REJECTED: "Error", SENT_BACK: "Warning", CANCELLED: "None", POSTING_FAILED: "Error" };
                oVm.setProperty("/statusText", oData.status
                    ? oData.status.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, function (c) { return c.toUpperCase(); })
                    : "\u2014");
                oVm.setProperty("/statusState", mState[oData.status] || "None");
                oVm.setProperty("/type",         oData.request_type || "\u2014");
                oVm.setProperty("/priority",     oData.priority     || "NORMAL");
                oVm.setProperty("/requester",    oData.requester    || "\u2014");
                oVm.setProperty("/bpNumber",     oData.posted_object_no || "\u2014");
                oVm.setProperty("/postingError", oData.posting_error || "");
                oVm.setProperty("/createdAt",    oData.createdAt
                    ? new Date(oData.createdAt).toLocaleString() : "\u2014");
                oVm.setProperty("/subtitle",
                    (oData.request_type || "") + " \u00b7 " +
                    (oData.bp_category_category_id || "") + " \u00b7 " +
                    (oData.status || ""));

                // Populates the "Release / Approval Strategy" tab with the
                // release codes, assigned approvers and progress that were
                // determined for this CR (same CRReleaseStep data the
                // approver's My Approvals screen is built from), which the
                // requester otherwise has no visibility into.
                that._loadReleaseStrategy(sBase, sCrId, oData);
            }).catch(function (oErr) {
                oVm.setProperty("/busy", false);
                MessageBox.error("Could not load change request: " +
                    ((oErr && oErr.message) || String(oErr)));
            });
        },

        _clearUI: function () {
            var oRsBox = this.byId("releaseStrategyBox");
            if (oRsBox) { oRsBox.destroyItems(); }
            this._oViewModel.setProperty("/postingError", "");
        },

        // ── Release / Approval Strategy tab ─────────────────────────────
        //
        // Fetches the release codes, assigned approvers and per-step
        // progress that were determined for this CR — the same data
        // ApprovalDetail.controller.js's release progress strip is built
        // from — so the requester can see who's reviewing their request
        // and where it stands, instead of that being invisible to them.
        // Runs independently of _loadMeta/_renderAll (which only concern
        // the "Request Details" tab's field-group tabs).

        _fmtDate: function (v) {
            return v ? new Date(v).toLocaleString() : "";
        },

        _loadReleaseStrategy: function (sBase, sCrId, oData) {
            var that   = this;
            var sCrKey = "'" + encodeURIComponent(sCrId) + "'";

            function fetchJson(sUrl) {
                return fetch(sUrl, { headers: { Accept: "application/json" } })
                    .then(function (r) { return r.json(); })
                    .then(function (d) { return (d && d.value !== undefined) ? d.value : d; })
                    .catch(function () { return []; });
            }

            this._sStrategyId = oData.strategy_strategy_id || null;

            var pStrategyMeta = this._sStrategyId
                ? fetchJson(sBase + "/ReleaseStrategies('" + encodeURIComponent(this._sStrategyId) + "')?$select=strategy_id,description,priority")
                : Promise.resolve(null);

            var pCrStrategy = fetchJson(
                sBase + "/CRReleaseStrategies?$filter=cr_cr_id eq " + sCrKey +
                "&$select=cr_cr_id,determined_at,overall_status,current_step,completed_at&$top=1"
            );

            var pSteps = fetchJson(
                sBase + "/CRReleaseSteps?$filter=cr_cr_cr_id eq " + sCrKey +
                "&$select=cr_cr_cr_id,step_number,sequence_within_step,parallel," +
                "release_code_release_code_id,assigned_to,status,due_at,acted_by,acted_at,comment,createdAt" +
                "&$orderby=step_number,sequence_within_step&$top=200"
            );

            var pDecisions = fetchJson(
                sBase + "/CRApprovalDecisions?$filter=cr_cr_id eq " + sCrKey +
                "&$orderby=acted_at&$top=500"
            );

            var pReleaseCodes = fetchJson(
                sBase + "/ReleaseCodes?$select=release_code_id,description,sla_hours&$top=200"
            );

            Promise.all([pStrategyMeta, pCrStrategy, pSteps, pDecisions, pReleaseCodes])
            .then(function (aRes) {
                var oStrategyMeta = aRes[0];
                var aCrStrategy   = aRes[1] || [];
                var aSteps        = aRes[2] || [];
                var aDecisions    = aRes[3] || [];
                var aReleaseCodes = aRes[4] || [];

                that._oStrategyMeta = (oStrategyMeta && !oStrategyMeta.error) ? oStrategyMeta : null;
                that._oCrStrategy   = aCrStrategy[0] || null;
                that._aRsSteps      = aSteps;
                that._aRsDecisions  = aDecisions;

                // The requester can change the request until the first decision
                ApprovalHelper.getCurrentUserId(that.getOwnerComponent().getModel()).then(function (sUserId) {
                    if (that._oViewModel.getProperty("/crId") !== sCrId) { return; }
                    var bMine = oData.requester === sUserId;
                    that._oViewModel.setProperty("/isRequester", bMine);
                    that._oViewModel.setProperty("/canEditInApproval", bMine && oData.status === "IN_APPROVAL" &&
                        aSteps.length > 0 && aSteps.every(function (s) { return s.status === "PENDING"; }));
                });

                that._mReleaseCodeMeta = {};
                aReleaseCodes.forEach(function (c) {
                    that._mReleaseCodeMeta[c.release_code_id] = {
                        description: c.description || "",
                        sla_hours  : c.sla_hours
                    };
                });

                var aCodesUsed = [];
                aSteps.forEach(function (s) {
                    var sCode = s.release_code_release_code_id;
                    if (sCode && aCodesUsed.indexOf(sCode) < 0) { aCodesUsed.push(sCode); }
                });

                if (!aCodesUsed.length) {
                    that._mCodeApprovers = {};
                    that._buildReleaseStrategyTab();
                    return;
                }

                var sFilter = "(" + aCodesUsed.map(function (c) {
                    return "release_code_release_code_id eq '" + encodeURIComponent(c) + "'";
                }).join(" or ") + ") and active eq true";

                fetchJson(
                    sBase + "/ReleaseCodeUsers?$filter=" + encodeURIComponent(sFilter) +
                    "&$select=release_code_release_code_id,user_id,assignment_type&$top=200"
                ).then(function (aUsers) {
                    that._mCodeApprovers = {};
                    (aUsers || []).forEach(function (u) {
                        var sCode = u.release_code_release_code_id;
                        if (!that._mCodeApprovers[sCode]) { that._mCodeApprovers[sCode] = []; }
                        that._mCodeApprovers[sCode].push({
                            user_id: u.user_id,
                            assignment_type: u.assignment_type
                        });
                    });
                    that._buildReleaseStrategyTab();
                });
            });
        },

        _buildReleaseStrategyTab: function () {
            var oBox = this.byId("releaseStrategyBox");
            if (!oBox) { return; }
            oBox.destroyItems();

            var that     = this;
            var sStatus  = this._oViewModel.getProperty("/status");
            var aSteps   = this._aRsSteps || [];

            if (!aSteps.length) {
                oBox.addItem(new MessageStrip({
                    type: "Information",
                    showIcon: true,
                    text: sStatus === "DRAFT"
                        ? "This request hasn't been submitted yet — the approval flow, approval levels and approvers are determined automatically when you submit it."
                        : "No approval steps were found for this request."
                }));
                return;
            }

            var oCrStrategy = this._oCrStrategy || {};

            // NOTE on data source: CRReleaseStrategy.overall_status and
            // .current_step are written ONCE at submit time
            // (createReleaseStrategySnapshot: 'IN_PROGRESS' / 1) and are
            // never updated again as stages actually progress — confirmed
            // in srv/mdm-service.js's _applyStepDecision, which advances
            // CRReleaseStep.status and CRHeader.status but never touches
            // CRReleaseStrategy. Trusting those two fields here is what
            // made an already-approved stage's next stage keep showing
            // "Not yet reached". CRHeader.status (this._oViewModel's
            // "/status") and each CRReleaseStep's own .status ARE kept
            // correct throughout, so both the overall badge/terminal box
            // and the "which stage is current" logic below are derived
            // from those instead — the same live data ApprovalHelper.js
            // and My Approvals already rely on.
            var sHeaderStatus = this._oViewModel.getProperty("/status");

            // ── 1. Release Strategy — shown first, on its own, so it's
            //      clear which strategy applies before anything about the
            //      approvers who are part of it ─────────────────────────
            var sStrategyTitle = this._sStrategyId
                ? "Strategy " + this._sStrategyId +
                  (this._oStrategyMeta && this._oStrategyMeta.description ? " — " + this._oStrategyMeta.description : "")
                : "—";
            var mHeaderStatusState = {
                DRAFT: "None", IN_APPROVAL: "Warning", APPROVED: "Success", POSTED: "Success",
                REJECTED: "Error", SENT_BACK: "Warning", CANCELLED: "None", POSTING_FAILED: "Error"
            };

            // Summary as label / value pairs on one row, left-aligned with the
            // section titles below (same read-only look as the other detail screens)
            var fnPair = function (sLabel, oValue) {
                return new VBox({ items: [new Label({ text: sLabel }), oValue] })
                    .addStyleClass("sapUiMediumMarginEnd sapUiSmallMarginBottom");
            };
            var sStatusLabel = (sHeaderStatus || "—").toLowerCase().replace(/_/g, " ")
                .replace(/\b\w/g, function (c) { return c.toUpperCase(); });
            oBox.addItem(new HBox({
                wrap: "Wrap",
                items: [
                    fnPair("Approval Flow", new Text({ text: sStrategyTitle.replace(/^Strategy /, "") })),
                    fnPair("Status", new ObjectStatus({
                        text : sStatusLabel,
                        state: mHeaderStatusState[sHeaderStatus] || "None"
                    })),
                    fnPair("Determined On", new Text({
                        text: oCrStrategy.determined_at ? that._fmtDate(oCrStrategy.determined_at) : "—"
                    }))
                ]
            }).addStyleClass("sapUiSmallMarginBottom"));

            // ── 2. Approval flow — the relevant approvers, grouped into
            //      stages exactly the way the Release Strategy admin
            //      screen visualizes them, but showing THIS request's
            //      actual approver(s) and live status per step. "Current"
            //      stage = the first one that isn't fully APPROVED yet —
            //      computed here rather than trusted from current_step
            //      (see the note above) ──────────────────────────────
            oBox.addItem(new Title({ text: "Approval Steps", level: "H5" }).addStyleClass("sapUiSmallMarginBottom"));

            var aStages = this._computeRsStages(aSteps);
            var iCurrentStageIdx = this._computeCurrentStageIndex(aStages);
            var oFlow = new HBox({ alignItems: "Center", wrap: "Wrap" }).addStyleClass("sapUiSmallMarginBottom");

            aStages.forEach(function (aStageSteps, idx) {
                if (idx > 0) { oFlow.addItem(that._buildRsFlowArrow("Then")); }
                oFlow.addItem(that._buildRsStageBox(aStageSteps, idx === iCurrentStageIdx));
            });

            // POSTING_FAILED: every approval is done, only the S/4HANA
            // posting afterwards failed — the approval flow itself is complete.
            if (sHeaderStatus === "APPROVED" || sHeaderStatus === "POSTED" || sHeaderStatus === "POSTING_FAILED") {
                oFlow.addItem(that._buildRsFlowArrow("All done"));
                oFlow.addItem(that._buildRsTerminalBox("Approved", "sap-icon://sys-enter-2", "Positive", "sapMDMFlowApproved"));
            } else if (sHeaderStatus === "REJECTED") {
                oFlow.addItem(that._buildRsFlowArrow("Result"));
                oFlow.addItem(that._buildRsTerminalBox("Rejected", "sap-icon://sys-cancel-2", "Negative", "sapMDMFlowRejected"));
            } else if (sHeaderStatus === "SENT_BACK") {
                oFlow.addItem(that._buildRsFlowArrow("Result"));
                oFlow.addItem(that._buildRsTerminalBox("Sent Back", "sap-icon://redo", "Critical", "sapMDMFlowSentBack"));
            } else if (sHeaderStatus === "CANCELLED") {
                oFlow.addItem(that._buildRsFlowArrow("Result"));
                oFlow.addItem(that._buildRsTerminalBox("Cancelled", "sap-icon://sys-cancel-2", "Neutral", "sapMDMFlowCancelled"));
            }

            oBox.addItem(oFlow);

            // ── 3. Decision history ──────────────────────────────────
            oBox.addItem(new Title({ text: "Decision History", level: "H5" }).addStyleClass("sapUiSmallMarginTop sapUiSmallMarginBottom"));

            var mActionWord = { APPROVE: "Approved", REJECT: "Rejected", SEND_BACK: "Sent back" };
            var aEvents = (this._aRsDecisions || []).map(function (d) {
                return {
                    ts: d.acted_at,
                    title: (mActionWord[d.action] || d.action) +
                        (d.release_code_release_code_id ? " — Code " + d.release_code_release_code_id : ""),
                    meta: (d.acted_by || "—") + " · " + that._fmtDate(d.acted_at) +
                        (d.comment ? " · “" + d.comment + "”" : "")
                };
            });
            aEvents.sort(function (a, b) { return new Date(b.ts) - new Date(a.ts); });

            if (!aEvents.length) {
                oBox.addItem(new Text({ text: "No approval decisions recorded yet." }));
            } else {
                aEvents.forEach(function (ev) {
                    oBox.addItem(new HBox({
                        items: [
                            new Icon({ src: "sap-icon://record", size: "0.7rem" }).addStyleClass("sapUiTinyMarginTop sapUiTinyMarginEnd"),
                            new VBox({ items: [
                                new Text({ text: ev.title }).addStyleClass("sapMDMFlowCodeName"),
                                new Text({ text: ev.meta })
                            ] })
                        ]
                    }).addStyleClass("sapUiTinyMarginBottom"));
                });
            }
        },

        // Groups steps into approval "stages" the same way
        // ReleaseStrategyDetail.controller.js's _computeApprovalStages
        // does for the strategy's own definition: a step marked
        // parallel=true joins the previous step's stage instead of
        // starting a new one. Mirrors what the backend's stage logic
        // (_computeApprovalStages / ApprovalHelper.currentStageSteps)
        // actually groups by, so this reads the same way the approval
        // engine behaves.
        _computeRsStages: function (aSteps) {
            var aOrdered = aSteps.slice().sort(function (a, b) {
                return a.step_number - b.step_number || a.sequence_within_step - b.sequence_within_step;
            });
            var aStages = [];
            aOrdered.forEach(function (step) {
                if (step.parallel && aStages.length > 0) {
                    aStages[aStages.length - 1].push(step);
                } else {
                    aStages.push([step]);
                }
            });
            return aStages;
        },

        // The "current" stage is the first one (in order) that isn't yet
        // fully APPROVED — same definition ApprovalHelper.js's
        // _currentStageSteps and the backend's _applyStepDecision use to
        // decide whether to trigger the next stage. Returns aStages.length
        // (an out-of-range index, matching nothing) once every stage is
        // fully approved.
        _computeCurrentStageIndex: function (aStages) {
            for (var i = 0; i < aStages.length; i++) {
                var bFullyApproved = aStages[i].every(function (s) { return s.status === "APPROVED"; });
                if (!bFullyApproved) { return i; }
            }
            return aStages.length;
        },

        _buildRsFlowArrow: function (sLabel) {
            return new VBox({
                alignItems: "Center",
                justifyContent: "Center",
                items: [
                    new Icon({ src: "sap-icon://arrow-right", color: "Neutral", size: "1.2rem" }),
                    new Text({ text: sLabel }).addStyleClass("sapMDMFlowArrowLabel")
                ]
            }).addStyleClass("sapUiSmallMarginBeginEnd");
        },

        // One step's card content — an Avatar badge (step number) plus the
        // release code, its description, WHO is assigned to approve it,
        // and a live status badge. Used both as a standalone
        // sapMDMFlowStageSingle box and, for a parallel stage, once per
        // code inside a sapMDMFlowStageParallel wrapper (see
        // _buildRsStageBox) — same reuse pattern as
        // ReleaseStrategyDetail.controller.js's _buildCodeCard.
        _buildRsStepCardContent: function (step, bIsCurrentStage) {
            var oCodeMeta = this._mReleaseCodeMeta[step.release_code_release_code_id] || {};
            var sDesc = oCodeMeta.description || "";

            var aApprovers = (this._mCodeApprovers && this._mCodeApprovers[step.release_code_release_code_id]) || [];
            var sApproverNames = aApprovers.length
                ? aApprovers.map(function (a) {
                    return a.user_id + (a.assignment_type === "GROUP" ? " (group)" : "");
                }).join(", ")
                : (step.assigned_to || "Not yet assigned");

            var mState = { APPROVED: "Success", REJECTED: "Error", SENT_BACK: "Warning" };
            var sState = mState[step.status] || (bIsCurrentStage ? "Warning" : "None");

            var sStatusText;
            if (step.status === "APPROVED") {
                sStatusText = "Approved by " + (step.acted_by || "—") + " · " + this._fmtDate(step.acted_at);
            } else if (step.status === "REJECTED") {
                sStatusText = "Rejected by " + (step.acted_by || "—") + " · " + this._fmtDate(step.acted_at);
            } else if (step.status === "SENT_BACK") {
                sStatusText = "Sent back by " + (step.acted_by || "—") + " · " + this._fmtDate(step.acted_at);
            } else if (bIsCurrentStage) {
                // every approver of the release code approves; show who already has
                var aApprovedBy = ApprovalHelper.approversOfStep(this._aRsDecisions, step);
                sStatusText = aApprovedBy.length
                    ? "Approved by " + aApprovedBy.join(", ") + " · waiting for the other approvers"
                    : "Awaiting approval" + (step.due_at ? " · Due " + this._fmtDate(step.due_at) : "");
            } else {
                sStatusText = "Not yet reached";
            }

            return new HBox({
                alignItems: "Center",
                items: [
                    new Avatar({
                        displaySize: "XS",
                        initials: String(step.step_number).padStart(2, "0"),
                        backgroundColor: "Accent6"
                    }).addStyleClass("sapUiTinyMarginEnd"),
                    new VBox({
                        items: [
                            new Text({ text: step.release_code_release_code_id + (sDesc ? " — " + sDesc : "") })
                                .addStyleClass("sapMDMFlowCodeName"),
                            new Text({ text: "Approver: " + sApproverNames }).addStyleClass("sapMDMFlowArrowLabel"),
                            new ObjectStatus({ text: sStatusText, state: sState }).addStyleClass("sapUiTinyMarginTop")
                        ]
                    })
                ]
            });
        },

        _buildRsStageBox: function (aStageSteps, bIsCurrentStage) {
            var that = this;

            if (aStageSteps.length === 1) {
                var step = aStageSteps[0];
                return this._buildRsStepCardContent(step, bIsCurrentStage)
                    .addStyleClass("sapMDMFlowStageSingle");
            }

            var aItems = [
                new Text({ text: "Parallel — Run Together" }).addStyleClass("sapMDMFlowStageParallelLabel")
            ];
            aStageSteps.forEach(function (step) {
                aItems.push(
                    that._buildRsStepCardContent(step, bIsCurrentStage)
                        .addStyleClass("sapMDMFlowCodeCard")
                );
            });
            return new VBox({ items: aItems }).addStyleClass("sapMDMFlowStageParallel");
        },

        _buildRsTerminalBox: function (sText, sIcon, sColor, sStyleClass) {
            return new HBox({
                alignItems: "Center",
                items: [
                    new Icon({ src: sIcon, color: sColor }).addStyleClass("sapUiTinyMarginEnd"),
                    new Text({ text: sText }).addStyleClass("sapMDMFlowCodeName")
                ]
            }).addStyleClass(sStyleClass);
        },

        // ── Actions ───────────────────────────────────────────────────

        onEditDraft: function () {
            var sCrId  = this._oViewModel.getProperty("/crId");
            var sStatus = this._oViewModel.getProperty("/status");
            // POSTING_FAILED: the Create BP screen opens in "correct and
            // resubmit" mode — saving it restarts the approval process.
            // SENT_BACK works the same way; IN_APPROVAL stays in approval.
            if (["DRAFT", "POSTING_FAILED", "SENT_BACK", "IN_APPROVAL"].indexOf(sStatus) < 0) {
                MessageBox.warning("This request can no longer be edited.");
                return;
            }
            this.getOwnerComponent().getRouter().navTo("createBPEdit", {
                crId: encodeURIComponent(sCrId)
            });
        },

        onSubmit: function () {
            var sCrId = this._oViewModel.getProperty("/crId");
            MessageBox.confirm("Submit change request " + sCrId + " for approval?", {
                title   : "Submit",
                actions : [MessageBox.Action.YES, MessageBox.Action.NO],
                onClose : function (sAction) {
                    if (sAction === MessageBox.Action.YES) {
                        this._submitCR(sCrId);
                    }
                }.bind(this)
            });
        },

        _submitCR: function (sCrId) {
            var oVm    = this._oViewModel;
            var oModel = this.getOwnerComponent().getModel();
            var sUrl   = oModel.getServiceUrl().replace(/\/$/, "") + "/submitChangeRequest";

            oVm.setProperty("/busy", true);

            fetch(sUrl, {
                method : "POST",
                headers: { "Content-Type": "application/json", "Accept": "application/json" },
                body   : JSON.stringify({ cr_id: sCrId })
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
                // submitChangeRequest returns { success, message, strategy_id }
                var oResult = (oData && oData.value) ? oData.value : oData;
                if (oResult && oResult.success === false) {
                    throw new Error(oResult.message || "Submit failed");
                }
                MessageToast.show((oResult && oResult.message) ||
                    (sCrId + " submitted for approval."));
                // Reload so status, release strategy and approval progress
                // reflect what submitChangeRequest just wrote (IN_APPROVAL,
                // strategy snapshot, first stage triggered).
                this._loadCR(sCrId);
            }.bind(this))
            .catch(function (oErr) {
                oVm.setProperty("/busy", false);
                MessageBox.error("Could not submit request: " + oErr.message);
            });
        },

        onCancelRequest: function () {
            var oVm    = this._oViewModel;
            var sCrId  = oVm.getProperty("/crId");
            var sStatus = oVm.getProperty("/status");

            var sTitle, sMsg;
            if (sStatus === "DRAFT") {
                sTitle = "Delete Draft";
                sMsg   = "Permanently delete draft request " + sCrId + "?\n\nThis cannot be undone.";
            } else {
                sTitle = "Cancel Request";
                sMsg   = "Cancel request " + sCrId + "?\n\nThe request will be marked as Cancelled.";
            }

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
            var oVm    = this._oViewModel;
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
                    ? oData.value.message : sCrId + " removed successfully.");
                this.getOwnerComponent().getRouter().navTo("myRequests");
            }.bind(this))
            .catch(function (oErr) {
                oVm.setProperty("/busy", false);
                MessageBox.error("Could not remove request: " + oErr.message);
            }.bind(this));
        },

        onNavHome: function () {
            this.getOwnerComponent().getRouter().navTo("home", {}, true);
        },

        onNavList: function () {
            this.getOwnerComponent().getRouter().navTo("myRequests");
        },

        // Back button in the standard customHeader — same target as the
        // former "My Requests" breadcrumb link, kept consistent with the
        // onNavBack pattern used across the other detail screens.
        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("myRequests");
        }
    });
});