sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/m/IconTabFilter",
    "sap/m/IconTabBar",
    "sap/m/Input",
    "sap/m/ComboBox",
    "sap/m/CheckBox",
    "sap/m/DatePicker",
    "sap/m/Label",
    "sap/m/Panel",
    "sap/m/VBox",
    "sap/m/HBox",
    "sap/m/Text",
    "sap/m/Table",
    "sap/m/Column",
    "sap/m/ColumnListItem",
    "sap/m/Button",
    "sap/m/SegmentedButton",
    "sap/m/SegmentedButtonItem",
    "sap/ui/unified/FileUploader",
    "sap/ui/core/Item",
    "sap/ui/core/Icon",
    "sap/ui/layout/form/SimpleForm",
    "sap/ui/core/Fragment",
    "sap/m/Dialog",
    "sap/ui/core/ListItem",
    "sap/ui/layout/GridData",
    "sap/ui/layout/Grid",
    "mdm/portal/util/SectionOrder"
], function (
    Controller, JSONModel, Filter, FilterOperator, Sorter,
    MessageToast, MessageBox, IconTabFilter, IconTabBar, Input, ComboBox, CheckBox, DatePicker,
    Label, Panel, VBox, HBox, Text, Table, Column, ColumnListItem, Button, SegmentedButton, SegmentedButtonItem,
    FileUploader, Item, CoreIcon, SimpleForm, Fragment, Dialog, ListItem, GridData, Grid, SectionOrder
) {
    "use strict";

    // Strongest field status wins when the same field comes from several roles.
    var STATUS_RANK = { REQUIRED: 3, OPTIONAL: 2, SUPPRESS: 1 };

    // Maps a field's SAP source table to the replicated reference-list service
    // entity that supplies its dropdown values. Extend as more lists are wired.
    var SOURCE_TO_LOOKUP = {
        // Address / General
        T005    : "Countries",
        TCURC   : "Currencies",
        T016    : "Industries",
        // Organizational
        T001    : "CompanyCodes",
        T001W   : "Plants",
        TVKO    : "SalesOrgs",
        TVTW    : "DistChannels",
        TSPA    : "Divisions",
        // Payment
        T052    : "PaymentTerms",
        // RF02D Sales Area fields — each maps to a different entity
        // (RF02D is the SAP source table for the sales area block, but
        //  VKORG=SalesOrgs, VTWEG=DistChannels, SPART=Divisions)
        RF02D_VKORG : "SalesOrgs",
        RF02D_VTWEG : "DistChannels",
        RF02D_SPART : "Divisions",
        // KNVV-specific field overrides (source_table = KNVV but different entity per field)
        KNVV_WAERS  : "Currencies",
        KNVV_KONDA  : "PriceGroups",
        KNVV_KALKS  : "PriceGroups",
        KNVV_BZIRK  : "SalesDistricts",
        KNVV_VWERK  : "Plants",
        KNVV_INCO1  : "Incoterms",
        KNVV_ZTERM  : "PaymentTerms",
        KNVV_KTGRD  : "AcctAssmtGrps",
        // FI (KNB1 fields)
        KNB1        : "ReconAccts",
        KNB1_ZWELS  : "PaymentMethods",
        KNB1_ZTERM  : "PaymentTerms",
        // Tax
        KNVI        : "TaxClasses",
        // Company code (BS001)
        BS001       : "CompanyCodes"
    };

    return Controller.extend("mdm.portal.controller.CreateBp", {

        // ── Lifecycle ────────────────────────────────────────────────
        onInit: function () {
            this._oRt = new JSONModel(this._freshState());
            this.getView().setModel(this._oRt, "rt");

            this.getView().setModel(new JSONModel({ items: [] }), "cat");
            this.getView().setModel(new JSONModel({ items: [] }), "roles");
            this.getView().setModel(new JSONModel({ items: [] }), "ag");
            // Captures the dynamically generated field values, keyed by field_id.
            this.getView().setModel(new JSONModel({ values: {} }), "form");
            // Grid fields: which grid is in edit mode (pencil button), keyed "<role>_<field_id>"
            this.getView().setModel(new JSONModel({ e: {} }), "gridUi");

            // group_id -> { description, icon, sequence } for tab labels/icons
            this._mGroups = {};
            // account_group_id -> { number_range_id, assignment_mode, type }
            this._mAccountGroups = {};
            // role_id -> { description, account_scope } for the Active Role bar
            this._mRoleMeta = {};
            // picked role_id -> [its own resolved prerequisite role_ids]
            this._mRolePrereqs = {};
            // role_id -> [{ field_id, description, display, data_type, ... }]
            // prerequisite fields that must be filled before main tabs unlock
            this._mRolePrereqFields = {};
            // IconTabFilter items for the regular (non-prereq) tabs — tracked so
            // they can be enabled/disabled when prereq completion changes
            this._aMainTabItems = [];
            // Full set of field assignments across every effective (selected +
            // prereq) role, cached so switching the active role re-filters in
            // memory instead of re-querying the service.
            this._aAllAssignments = [];

            // _loadLookups() is called in _onRouteMatched on every visit,
            // so newly created roles and account groups are always picked up.

            // Display mode: this view is embedded read-only in My Requests >
            // Request Details (MyRequestDetail.controller.js), filled by
            // displayRequest(). It does not follow the Create BP routes.
            this._bDisplay = !!(this.getView().getViewData() || {}).display;
            // Approval (ApprovalDetail): the roles the approver may change, see setEditableRoles
            this._aEditRoles = [];
            if (this._bDisplay) {
                this._oRt.setProperty("/display", true);
                var fnLock = function () { this._lockForDisplay(this.byId("cbpTabs")); }.bind(this);
                this.byId("cbpTabs").addEventDelegate({ onAfterRendering: fnLock });
                return;
            }

            // Business Partner, BP Roles and Account Group: a click into the field opens
            // its search help (as before they could be typed); typing still works after it
            [["inExtendBp", "onExtendSearch"], ["inRolesDisplay", "onBpRoleValueHelp"], ["selBpAg", "onBpAgValueHelp"]]
                .forEach(function (a) {
                    var oIn = this.byId(a[0]);
                    if (!oIn) { return; }
                    oIn.addEventDelegate({
                        ontap: function (oEv) {
                            var oT = oEv.target;
                            // the value help icon opens it itself; a token's delete icon is no click into the field
                            if (oT && oT.closest && oT.closest(".sapMInputBaseIconContainer, .sapMToken")) { return; }
                            if (!oIn.getEditable() || !oIn.getEnabled() || this._oRt.getProperty("/display")) { return; }
                            this[a[1]]();
                        }
                    }, this);
                }, this);

            this.getOwnerComponent().getRouter()
                .getRoute("createBP").attachPatternMatched(this._onRouteMatched, this);
            // Change BP and Extend BP: the same screen, started from the BP search
            this.getOwnerComponent().getRouter()
                .getRoute("changeBP").attachPatternMatched(this._onRouteMatched, this);
            this.getOwnerComponent().getRouter()
                .getRoute("extendBP").attachPatternMatched(this._onRouteMatched, this);
            this.getOwnerComponent().getRouter()
                .getRoute("createBPEdit").attachPatternMatched(this._onRouteMatchedEdit, this);
        },

        // ── Display mode (My Requests): the request in this same layout, nothing editable ──
        displayRequest: function (sCrId) {
            this._onRouteMatched("CREATE");
            if (sCrId) {
                this._loadExistingCR(sCrId);
            }
        },

        // Approval (ApprovalDetail): these roles of the request can be changed by the
        // approver, as in Create BP; the other roles stay read-only. Call before
        // displayRequest. [] = nothing editable (My Requests).
        setEditableRoles: function (aRoles) {
            this._aEditRoles = (aRoles || []).slice();
        },

        // Whether the fields of a role are shown read-only.
        _isLockedRole: function (sRole) {
            return this._bDisplay && (this._aEditRoles || []).indexOf(sRole) < 0;
        },

        // Approval: the values of the editable roles as they are on the screen, checked
        // like Save & Create. Returns { errors: [text], notes: [text], field_values: [...] }
        // — field_values in the shape of SaveBPChangeRequest, only of the editable roles
        // and without their prerequisite fields (those cannot be changed here).
        getApproverChanges: function () {
            var aRoles = this._aEditRoles || [];
            if (!aRoles.length || !(this._aAllAssignments || []).length) {
                return { errors: [], notes: [], field_values: [] };
            }
            var aErrors = this._validateRequired(true, aRoles);
            var oRows = this._collectRequestRows();
            var aFv = oRows.fieldValues.filter(function (fv) {
                return aRoles.indexOf(fv.role_id) >= 0 && !fv.prereq_indicator;
            });
            // The server changes only the fields sent: a field of these roles that is
            // empty on the screen is sent with an empty value, so clearing it is saved
            // (a grid field with no rows: one empty row clears all its cells).
            var mSent = {};
            aFv.forEach(function (fv) { mSent[fv.role_id + "|" + (fv.instance_no || 1) + "|" + fv.field_id] = true; });
            oRows.roles.forEach(function (r) {
                if (aRoles.indexOf(r.role_id) < 0) { return; }
                var mPrereq = {};
                (this._mRolePrereqFields[r.role_id] || []).forEach(function (f) { mPrereq[f.field_id] = true; });
                this._aAllAssignments.forEach(function (a) {
                    if (a.role !== r.role_id || a.status === "SUPPRESS" || mPrereq[a.field_id]) { return; }
                    var sKey = r.role_id + "|" + r.instance_no + "|" + a.field_id;
                    if (mSent[sKey]) { return; }
                    mSent[sKey] = true;
                    aFv.push({ role_id: r.role_id, instance_no: r.instance_no, field_id: a.field_id,
                        new_value: "", source_level: "ROLE", prereq_indicator: false });
                });
            }, this);
            return {
                errors: aErrors,
                notes : this._aValNotes || [],
                field_values: aFv
            };
        },

        // Display mode: every input under oRoot read-only, every button and file
        // upload hidden. Runs after the tabs render, and again on controls built
        // later (a grid's Standard Record view, a grid row popup).
        // Approval: a role the approver may change stays editable, except its
        // Prerequisites and Attachments tabs.
        _lockForDisplay: function (oRoot) {
            if (!this._bDisplay || !oRoot) { return; }
            if (!this._isLockedRole(this._oRt.getProperty("/activeRole"))) {
                if (oRoot !== this.byId("cbpTabs")) { return; }
                oRoot.getItems().forEach(function (oTab) {
                    if (oTab.getKey() === "__prereqs" || oTab.getKey() === "__attachments") {
                        this._lockControls(oTab);
                    }
                }, this);
                return;
            }
            this._lockControls(oRoot);
        },

        _lockControls: function (oRoot) {
            [oRoot].concat(oRoot.findAggregatedObjects(true)).forEach(function (c) {
                if (c.isA("sap.m.Button") || c.isA("sap.ui.unified.FileUploader")) {
                    if (c.getVisible()) { c.setVisible(false); }
                } else if (typeof c.getEditable === "function" && typeof c.setEditable === "function"
                        && !c.isA("sap.ui.layout.form.SimpleForm") && !c.isA("sap.ui.layout.form.Form")
                        && c.getEditable()) {
                    c.setEditable(false);
                }
                // no "Type or search…" hints on an empty read-only field
                if (typeof c.getPlaceholder === "function" && c.getPlaceholder() && !c.isBound("placeholder")) {
                    c.setPlaceholder("");
                }
            });
        },

        // ── Edit mode: called when navigating from My Requests → Edit Draft ──
        _onRouteMatchedEdit: function (oEvent) {
            var sCrId = decodeURIComponent(oEvent.getParameter("arguments").crId || "");
            // First reset the form (same as new), then load the existing CR data
            this._onRouteMatched("CREATE");
            if (sCrId) {
                this._loadExistingCR(sCrId);
            }
        },

        // Load an existing DRAFT CR back into the Create BP form for editing.
        _loadExistingCR: function (sCrId) {
            var oRt = this._oRt;
            oRt.setProperty("/busy", true);
            oRt.setProperty("/crId", sCrId);
            oRt.setProperty("/status", "Draft");
            oRt.setProperty("/subtitle", "Editing draft \u2014 " + sCrId);

            var sUrl = this.getOwnerComponent().getModel().getServiceUrl().replace(/\/$/, "")
                + "/ChangeRequests('" + encodeURIComponent(sCrId) + "')"
                + "?$expand=bp_roles,field_values";

            this._pLookups.then(function () {
                return fetch(sUrl, { headers: { Accept: "application/json" } });
            })
            .then(function (r) {
                if (!r.ok) { throw new Error("HTTP " + r.status); }
                return r.json();
            })
            .then(function (oData) {
                oRt.setProperty("/busy", false);

                // Only these can still be changed (the server checks it again)
                var bDisplay = this._bDisplay;
                if (!bDisplay && ["DRAFT", "POSTING_FAILED", "SENT_BACK", "IN_APPROVAL"].indexOf(oData.status) < 0) {
                    this._onRouteMatched();
                    MessageBox.warning("Request " + sCrId + " can no longer be edited.");
                    this.getOwnerComponent().getRouter().navTo("myRequestDetail", { crId: encodeURIComponent(sCrId) }, true);
                    return;
                }

                // ── 0. Already submitted: waiting for approval, sent back
                //       by an approver, or rejected by S/4HANA on posting ──
                var bInApproval = oData.status === "IN_APPROVAL";
                var bResubmit   = oData.status === "POSTING_FAILED" || oData.status === "SENT_BACK";
                if (bDisplay) { bInApproval = false; bResubmit = false; }
                oRt.setProperty("/inApproval", bInApproval);
                oRt.setProperty("/resubmit",   bResubmit);
                if (bDisplay) {
                    oRt.setProperty("/subtitle", sCrId);
                    // a posted request shows the BP number it got in S/4HANA
                    if (oData.posted_object_no) { oRt.setProperty("/bpNumber", oData.posted_object_no); }
                } else if (bInApproval) {
                    oRt.setProperty("/status",       "In Approval");
                    oRt.setProperty("/subtitle",     "Changing submitted request — " + sCrId);
                    oRt.setProperty("/editNoteType", "Information");
                    oRt.setProperty("/editNote",     "This request is waiting for approval. You can change it until an " +
                        "approver decides on it. The approver is informed about your changes.");
                } else if (oData.status === "SENT_BACK") {
                    oRt.setProperty("/status",       "Sent Back");
                    oRt.setProperty("/subtitle",     "Correcting sent back request — " + sCrId);
                    oRt.setProperty("/editNoteType", "Warning");
                    oRt.setProperty("/editNote",     "An approver sent this request back. Correct the data and " +
                        "resubmit — the request will go through approval again.");
                } else if (bResubmit) {
                    oRt.setProperty("/status",       "Posting Failed");
                    oRt.setProperty("/subtitle",     "Correcting failed posting — " + sCrId +
                        ". Resubmitting restarts the approval process.");
                    oRt.setProperty("/editNoteType", "Error");
                    oRt.setProperty("/editNote",     "Posting to S/4HANA failed: " +
                        (oData.posting_error || "no error details recorded") +
                        ". Correct the data and resubmit — the request will go through approval again.");
                }

                // ── 1. Restore header selections ─────────────────────
                var sCat = oData.bp_category_category_id || "";
                var sAg  = oData.account_group_account_group_id || "";
                oRt.setProperty("/categoryId", sCat);
                oRt.setProperty("/bpAgId",     sAg);
                // CHANGE and EXTEND both work on an existing BP ("EXTEND"
                // in /mode — _requestType tells them apart on save)
                var bExistingBp = oData.request_type === "EXTEND" || oData.request_type === "CHANGE";
                oRt.setProperty("/mode",        bExistingBp ? "EXTEND" : "CREATE");
                oRt.setProperty("/flow",        bExistingBp ? oData.request_type : "CREATE");
                oRt.setProperty("/started",     true);
                oRt.setProperty("/priority",    oData.priority || "NORMAL");

                // Display text for category
                var aCats = this.getView().getModel("cat").getProperty("/items") || [];
                var oCat  = aCats.find(function (c) { return c.key === sCat; });
                oRt.setProperty("/catDisp", oCat ? oCat.text : sCat);

                // Display text and number range for account group
                if (sAg) {
                    var aAgs  = this.getView().getModel("ag").getProperty("/items") || [];
                    var oAgItem = aAgs.find(function (a) { return a.key === sAg; });
                    oRt.setProperty("/bpAgDisp", oAgItem ? oAgItem.text : sAg);
                    var oAg = this._mAccountGroups[sAg];
                    if (oAg) {
                        var sNr = oAg.assignment_mode === "EXTERNAL" ? "External" : "Internal";
                        oRt.setProperty("/numberRange", sNr);
                        oRt.setProperty("/nrDisp",      sNr);
                    }
                }

                // ── 2. Restore role selections ────────────────────────
                var aAllRoles  = (oData.bp_roles || []);
                var aPickedRoles = aAllRoles.filter(function (r) { return !r.auto_pulled; });
                var aPrereqRoles = aAllRoles.filter(function (r) { return  r.auto_pulled; });
                var aRoleKeys    = aPickedRoles.map(function (r) { return r.role_role_id; });
                var aPrereqKeys  = aPrereqRoles.map(function (r) { return r.role_role_id; });

                oRt.setProperty("/roleKeys", aRoleKeys);
                // Show both picked and prereq roles as tokens immediately on load
                oRt.setProperty("/roleTokens", this._buildRoleTokens(aRoleKeys, aPrereqKeys));

                // Mark selected roles in the roles model
                var aAllItems = this.getView().getModel("roles").getProperty("/items") || [];
                aAllItems.forEach(function (item) {
                    item.selected = aRoleKeys.indexOf(item.key) >= 0;
                });
                this.getView().getModel("roles").setProperty("/items", aAllItems);

                // ── 3. Restore field values into the form model ───────
                // Namespaced by role: form>/values/{role_id}/{field_id}
                // — mirrors the live-entry structure so the same field shared
                // by multiple roles keeps each role's saved value distinct.
                //
                // Grid-type fields (FieldMaster.grid = true) save one
                // CRFieldValue row PER CELL, carrying column_name + counter.
                // Detected purely from column_name being present on the row
                // itself — not from already knowing which fields are grid
                // fields, since _aAllAssignments isn't populated yet at this
                // point. Without this, every cell for the same field_id
                // overwrote the last, leaving a stray STRING (whatever the
                // last cell happened to be) where the grid table's items
                // binding expects an ARRAY of rows — which is why editing a
                // saved grid field showed one garbage empty row per
                // character of that string instead of the real data.
                var mValues   = {};
                var mGridRows = {};   // "role|field_id" -> { counter: {column_name: value} }
                (oData.field_values || []).forEach(function (fv) {
                    var sRole = fv.role_id || "";
                    if (!mValues[sRole]) { mValues[sRole] = {}; }
                    if (fv.column_name) {
                        var sKey = sRole + "|" + fv.field_field_id;
                        if (!mGridRows[sKey]) { mGridRows[sKey] = {}; }
                        var iCounter = fv.counter || 1;
                        if (!mGridRows[sKey][iCounter]) { mGridRows[sKey][iCounter] = {}; }
                        mGridRows[sKey][iCounter][fv.column_name] = fv.new_value || "";
                        return;
                    }
                    mValues[sRole][fv.field_field_id] = fv.new_value || "";
                });
                Object.keys(mGridRows).forEach(function (sKey) {
                    var iSep     = sKey.indexOf("|");
                    var sRole    = sKey.slice(0, iSep);
                    var sFieldId = sKey.slice(iSep + 1);
                    var oRowsByCounter = mGridRows[sKey];
                    var aRows = Object.keys(oRowsByCounter)
                        .map(Number)
                        .sort(function (a, b) { return a - b; })
                        .map(function (c) { return oRowsByCounter[c]; });
                    if (!mValues[sRole]) { mValues[sRole] = {}; }
                    mValues[sRole][sFieldId] = aRows;
                });
                this.getView().getModel("form").setProperty("/values", mValues);

                // ── 4. Restore instance keys (multi-company-code case) ─
                this._mRoleInstances = {};
                (oData.bp_roles || []).forEach(function (r) {
                    if (!this._mRoleInstances[r.role_role_id]) {
                        this._mRoleInstances[r.role_role_id] = [];
                    }
                    // Build instance field values from the stored field_values
                    // — same grid-row reconstruction as step 3 above, scoped
                    // to just this instance's rows.
                    var mInstFv       = {};
                    var mInstGridRows = {};   // field_id -> { counter: {column_name: value} }
                    (oData.field_values || []).filter(function (fv) {
                        return fv.role_id === r.role_role_id && fv.instance_no === r.instance_no;
                    }).forEach(function (fv) {
                        if (fv.column_name) {
                            if (!mInstGridRows[fv.field_field_id]) { mInstGridRows[fv.field_field_id] = {}; }
                            var iCounter = fv.counter || 1;
                            if (!mInstGridRows[fv.field_field_id][iCounter]) { mInstGridRows[fv.field_field_id][iCounter] = {}; }
                            mInstGridRows[fv.field_field_id][iCounter][fv.column_name] = fv.new_value || "";
                            return;
                        }
                        mInstFv[fv.field_field_id] = fv.new_value || "";
                    });
                    Object.keys(mInstGridRows).forEach(function (sFieldId) {
                        var oRowsByCounter = mInstGridRows[sFieldId];
                        mInstFv[sFieldId] = Object.keys(oRowsByCounter)
                            .map(Number)
                            .sort(function (a, b) { return a - b; })
                            .map(function (c) { return oRowsByCounter[c]; });
                    });
                    this._mRoleInstances[r.role_role_id].push({
                        instance_no  : r.instance_no,
                        fieldValues  : mInstFv
                    });
                }.bind(this));

                // ── 5. Load existing attachments into the atts model ─────
                // So they're visible when editing, and included on re-save
                // without the user having to re-attach them.
                var oModel   = this.getOwnerComponent().getModel();
                var sBase    = oModel.getServiceUrl().replace(/\/$/, "");
                fetch(sBase + "/CRAttachments?$filter=cr_cr_id eq '" +
                    encodeURIComponent(sCrId) + "'&$select=file_name,mime_type,size_bytes",
                    { headers: { Accept: "application/json" } })
                .then(function (r) { return r.json(); })
                .then(function (d) {
                    var aRows = (d && d.value) || [];
                    if (aRows.length && this._oAttsModel) {
                        // Format size the same way _onFilesSelected does
                        var aItems = aRows.map(function (a) {
                            var iBytes = a.size_bytes || 0;
                            var sSize;
                            if (iBytes < 1024)             { sSize = iBytes + " B"; }
                            else if (iBytes < 1024 * 1024) { sSize = Math.round(iBytes / 1024) + " KB"; }
                            else                           { sSize = (iBytes / (1024 * 1024)).toFixed(1) + " MB"; }
                            return {
                                name     : a.file_name || "",
                                size     : sSize,
                                mimeType : a.mime_type || "application/octet-stream",
                                sizeBytes: iBytes,
                                fromServer: true   // flag: already persisted, keep on re-save
                            };
                        });
                        this._oAttsModel.setProperty("/items", aItems);
                        if (this._oAttachmentsTab) {
                            this._oAttachmentsTab.setCount(String(aItems.length));
                        }
                    }
                }.bind(this)).catch(function () {});

                // ── 6. Existing BP (CHANGE / EXTEND): restore which BP it
                //       is — without this a re-save loses
                //       reference_object_no — and load its S/4 data, which
                //       fills only the fields the draft left empty ──────
                var sRefBp = oData.reference_object_no || "";
                if (bExistingBp && sRefBp) {
                    oRt.setProperty("/extendBp",     sRefBp);
                    // (display mode: no BP data, so nothing is read from S/4HANA)
                    if (!bDisplay) { oRt.setProperty("/extendBpData", { bp_number: sRefBp }); }
                    oRt.setProperty("/bpNumber",     sRefBp);
                    oRt.setProperty("/bpNumberEditable", false);
                    // display mode shows only what the request holds
                    if (!bDisplay) { this._fetchExistingBpData(sRefBp); }
                }

                // ── 7. Trigger role resolution and form build ─────────
                if (aRoleKeys.length) {
                    this._onRoleKeysChanged(aRoleKeys);
                }

                if (!bDisplay) MessageToast.show(bInApproval
                    ? sCrId + " loaded — make your changes and save."
                    : bResubmit
                    ? sCrId + " loaded \u2014 correct the data and resubmit for approval."
                    : "Draft " + sCrId + " loaded \u2014 make your changes and save.");

            }.bind(this))
            .catch(function (oErr) {
                oRt.setProperty("/busy", false);
                MessageBox.error("Could not load change request: " +
                    ((oErr && oErr.message) || String(oErr)));
            }.bind(this));
        },

        _freshState: function () {
            return {
                mode             : "CREATE",   // "CREATE" | "EXTEND" (any existing BP)
                // the menu entry: "CREATE" (Create BP), "CHANGE" (Change BP: the BP's
                // own roles only) or "EXTEND" (Extend BP: roles / combinations can be added)
                flow             : "CREATE",
                // read-only view of a saved request (My Requests), see displayRequest
                display          : !!this._bDisplay,
                status           : "New",
                subtitle         : "Select a BP role to generate the input form",
                started          : false,
                hasRoles         : false,
                canSave          : false,
                categoryId       : "Organization",
                extendBp         : "",
                // Extend-mode: the selected existing BP record
                extendBpData     : null,
                // role_id -> "new" | <instance_no> | undefined
                roleInstance     : {},
                // role_id -> "edit" (key fields locked) | "extend" (copied, key fields editable)
                roleInstanceMode : {},
                roleKeys         : [],
                roleTokens       : [],
                activeRole       : "",
                bpAgId           : "",
                bpNumber         : "",
                numberRange      : "\u2014",
                bpNumberEditable : false,
                bpNumberPlaceholder: "\u2014",
                bpNumberHelp     : "Will be set based on the selected role(s).",
                // CRHeader.priority — defaults to NORMAL, matching the
                // schema's own default. User can switch to HIGH on screen.
                priority         : "NORMAL",
                crId             : "",
                // true while correcting a POSTING_FAILED or SENT_BACK request: it
                // can only be resubmitted (approvals restart), not saved as draft
                resubmit         : false,
                // true while changing a request no approver has decided on yet
                inApproval       : false,
                // message strip of these two cases
                editNote         : "",
                editNoteType     : "Information",
                busy             : false,
                // header strip
                catDisp          : "\u2014",
                roleDisp         : "\u2014",
                bpAgDisp         : "",
                nrDisp           : "\u2014",
                preqDisp         : "\u2014"
            };
        },

        // oArg: the router event (the route decides the flow), a flow
        // ("CREATE" | "CHANGE" | "EXTEND"), or nothing to keep the current flow
        // (the form is cleared after saving a draft)
        _onRouteMatched: function (oArg) {
            var mRouteFlow = { createBP: "CREATE", changeBP: "CHANGE", extendBP: "EXTEND" };
            var sFlow = typeof oArg === "string" ? oArg
                : (oArg && oArg.getParameter) ? (mRouteFlow[oArg.getParameter("name")] || "CREATE")
                : (this._oRt.getProperty("/flow") || "CREATE");
            this._oRt.setData(this._freshState());
            this._oRt.setProperty("/flow", sFlow);
            this._pGroupParents = null;   // sections (Field Groups) read again: new / renamed ones show their name
            this._aAllAssignments = [];
            this._mRolePrereqFields = {};
            this._mRoleInstances = {};
            this._mS4Instances = {};     // role_id -> combinations the BP has in S/4
            this._sTabsRenderedFor = null;   // see the end of _renderTabsForActiveRole
            this._fnExtStatus = null;
            if (this._oExtendCopyDialog) {
                var oOldDlg = this._oExtendCopyDialog;
                this._oExtendCopyDialog = null;
                oOldDlg.destroy();
            }
            this._aMainTabItems = [];
            this._oBpPrefill = null;     // existing BP's S/4 field values
            this._mFieldEntitySet = {};  // reset per-field entity set cache
            this.getView().getModel("form").setProperty("/values", {});
            var oTabs = this.byId("cbpTabs");
            if (oTabs) { oTabs.destroyItems(); }
            var oRoleBar = this.byId("cbpRoleBar");
            if (oRoleBar) { oRoleBar.destroyItems(); }
            if (this._oBpSearchDialog) { this._oBpSearchDialog.destroy(); this._oBpSearchDialog = null; }
            if (this._oRoleInstDialog)  { this._oRoleInstDialog.destroy();  this._oRoleInstDialog  = null; }
            if (this._oAgVHDialog)      { this._oAgVHDialog.destroy();      this._oAgVHDialog      = null; }
            if (this._oRoleVHDialog)    { this._oRoleVHDialog.destroy();    this._oRoleVHDialog    = null; }
            if (this._oFieldVHDialog)   { this._oFieldVHDialog.destroy();   this._oFieldVHDialog   = null; }

            // Clear any attachments left over from a previously viewed/edited
            // request — _oAttsModel is created lazily and lives on the
            // controller instance, which is reused across route navigations,
            // so without this reset a new request would start out showing
            // the previous request's attached files. _onRouteMatchedEdit
            // calls this first and then loads the correct attachments for
            // the draft being edited, so clearing here is always safe.
            if (this._oAttsModel) { this._oAttsModel.setProperty("/items", []); }
            this._oAttachmentsTab = null;

            // Reload lookups on every visit so newly created roles/account groups
            // are picked up without requiring a page refresh
            this._loadLookups();
        },

        // ── Load configuration lookups from the service ──────────────
        _loadLookups: function () {
            var oModel = this.getOwnerComponent().getModel();

            // BP Categories
            var pCat = oModel.bindList("/BPCategories", null, [new Sorter("sequence")], [
                new Filter("active", FilterOperator.EQ, true)
            ]).requestContexts(0, 200).then(function (aCtx) {
                var aItems = aCtx.map(function (c) {
                    return { key: c.getProperty("category_id"), text: c.getProperty("description") };
                });
                this.getView().getModel("cat").setProperty("/items", aItems);
                // Set default category display text
                var sCurCat = this._oRt.getProperty("/categoryId");
                if (sCurCat) {
                    var oCat = aItems.find(function (c) { return c.key === sCurCat; });
                    if (oCat) {
                        this._oRt.setProperty("/catDisp", oCat.text);
                        this._oRt.setProperty("/started", true);
                        this._oRt.setProperty("/subtitle", "New BP \u00b7 select roles to generate the form");
                    }
                }
            }.bind(this)).catch(this._loadError("categories"));

            // BP Roles
            var pRoles = oModel.bindList("/BPRoles", null, [new Sorter("sequence")], [
                new Filter("active", FilterOperator.EQ, true)
            ]).requestContexts(0, 500).then(function (aCtx) {
                this._mRoleMeta = {};
                var aItems = aCtx.map(function (c) {
                    var sId    = c.getProperty("role_id");
                    var sTech  = c.getProperty("technical_name") || "";
                    var sDesc  = c.getProperty("description") || "";
                    var sScope = c.getProperty("account_scope") || "";
                    var bPrereq= false; // will be updated after dependency load if needed
                    this._mRoleMeta[sId] = { description: sDesc, account_scope: sScope };
                    var sScopeDisp = sScope === "CUSTOMER" ? "Customer"
                                   : sScope === "VENDOR"   ? "Vendor"
                                   : sScope === "Both"     ? "Both"
                                   : sScope || "\u2014";
                    return {
                        key        : sId,
                        text       : sId + " (" + sTech + ") \u2014 " + sDesc,
                        technicalName: sTech,
                        description: sDesc,
                        scopeDisp  : sScopeDisp,
                        hasPrereq  : false,
                        selected   : false
                    };
                }.bind(this));
                this.getView().getModel("roles").setProperty("/items", aItems);

                // Mark roles that have prerequisites defined
                oModel.bindList("/BPRoleDependencies")
                    .requestContexts(0, 500).then(function (aDeps) {
                        var aRolesWithPrereq = new Set(
                            aDeps.map(function (d) { return d.getProperty("role_role_id"); })
                        );
                        var aUpdated = this.getView().getModel("roles").getProperty("/items");
                        aUpdated.forEach(function (item) {
                            item.hasPrereq = aRolesWithPrereq.has(item.key);
                        });
                        this.getView().getModel("roles").setProperty("/items", aUpdated);
                    }.bind(this)).catch(function () { /* non-fatal */ });

            }.bind(this)).catch(this._loadError("roles"));

            // Account Groups
            var pAg = oModel.bindList("/AccountGroups", null, [new Sorter("account_group_id")], [
                new Filter("active", FilterOperator.EQ, true)
            ]).requestContexts(0, 500).then(function (aCtx) {
                var aItems = [];
                aCtx.forEach(function (c) {
                    var sId   = c.getProperty("account_group_id");
                    var sDesc = c.getProperty("description") || "";
                    var sNr   = c.getProperty("number_range_id") || "";
                    var sMode = c.getProperty("assignment_mode") || "";
                    var sType = c.getProperty("type") || "";
                    // the S/4HANA customer (T077D) / vendor (T077K) account group: code and description
                    var fnAg = function (sCode, sText) { return sCode ? sCode + (sText ? " — " + sText : "") : ""; };
                    this._mAccountGroups[sId] = {
                        number_range_id: sNr,
                        assignment_mode: sMode,
                        type           : sType,
                        // field statuses per role scope, see _agStatusFor
                        technical_name        : c.getProperty("technical_name") || "",
                        customer_account_group: c.getProperty("customer_account_group") || "",
                        vendor_account_group  : c.getProperty("vendor_account_group") || ""
                    };
                    aItems.push({
                        key        : sId,
                        text       : sId + " \u2014 " + sDesc,
                        description: sDesc,
                        type       : sType,
                        numberRange: sMode === "EXTERNAL" ? "External" : sMode ? "Internal" : "",
                        customerAg : fnAg(c.getProperty("customer_account_group"), c.getProperty("customer_ag_description")),
                        vendorAg   : fnAg(c.getProperty("vendor_account_group"), c.getProperty("vendor_ag_description"))
                    });
                }.bind(this));
                this.getView().getModel("ag").setProperty("/items", aItems);
            }.bind(this)).catch(this._loadError("account groups"));

            // An existing request is only filled in once these are there:
            // its category, number range and role texts are read from them
            this._pLookups = Promise.all([pCat, pRoles, pAg]).then(function () {
                // After all lookups loaded: apply default category if set
                var sCat = this._oRt.getProperty("/categoryId");
                if (sCat && !this._oRt.getProperty("/crId")) {
                    this._refreshConfigStatus();
                    this._recomputeCanSave();
                }
            }.bind(this));

            // Field Groups (for tab labels / icons)
            // Explicit $select: the model uses autoExpandSelect, so without it
            // only the key comes back and tabs/sections show the raw group ID.
            oModel.bindList("/FieldGroups", null, [new Sorter("sequence")], null, {
                $select: "group_id,description,icon,sequence"
            }).requestContexts(0, 1000).then(function (aCtx) {
                    aCtx.forEach(function (c) {
                        this._mGroups[c.getProperty("group_id")] = {
                            description: c.getProperty("description") || c.getProperty("group_id"),
                            icon       : c.getProperty("icon") || "",
                            sequence   : c.getProperty("sequence") || 0
                        };
                    }.bind(this));
                }.bind(this)).catch(this._loadError("field groups"));

            // Field catalogue: field_id -> source_table / technical_name (the S/4
            // name SOURCE_TO_LOOKUP is keyed by). Loaded once and used to
            // resolve a field's value list, so dropdown population does not depend
            // on source_table surviving the per-role $expand (which can be dropped
            // by the OData entity cache if the field was loaded elsewhere first).
            this._mFieldSource = {};
            this._mFieldTech = {};
            oModel.bindList("/FieldMasters", null, null, null, {
                $select: "field_id,technical_name,source_table"
            }).requestContexts(0, 2000).then(function (aCtx) {
                aCtx.forEach(function (c) {
                    this._mFieldSource[c.getProperty("field_id")] = c.getProperty("source_table") || "";
                    this._mFieldTech[c.getProperty("field_id")] = c.getProperty("technical_name") || "";
                }.bind(this));
            }.bind(this)).catch(this._loadError("field catalogue"));
        },

        _loadError: function (sWhat) {
            return function (oErr) {
                MessageToast.show("Could not load " + sWhat + ": " + (oErr && oErr.message || "error"));
            };
        },

        // ── Step 0 handlers ──────────────────────────────────────────
        onCategoryChange: function (oEvent) {
            var oItem = oEvent.getParameter("item") || oEvent.getParameter("selectedItem") || oEvent.getSource().getSelectedItem();
            var sKey  = oItem ? oItem.getKey() : "";
            this._oRt.setProperty("/mode", "CREATE");
            this._oRt.setProperty("/categoryId", sKey);
            this._oRt.setProperty("/catDisp", oItem ? oItem.getText() : "\u2014");
            this._oRt.setProperty("/started", !!sKey);
            this._oRt.setProperty("/extendBp", "");
            if (sKey) {
                this._oRt.setProperty("/subtitle", "New BP \u00b7 select roles to generate the form");
            }
            this._refreshConfigStatus();
            this._recomputeCanSave();
        },

        onExtendSearch: function () {
            this._openBpSearchDialog();
        },

        // ── Typing instead of picking (Business Partner, BP Roles, Account Group) ──
        // The entry of aItems whose code or name (aProps) is the typed text, else the
        // only one that contains it (case-insensitive). null: none or several.
        _matchTyped: function (aItems, sTyped, aProps) {
            var s = String(sTyped || "").trim().toLowerCase();
            if (!s) { return null; }
            var fnVals = function (o) {
                return aProps.map(function (p) { return String(o[p] || "").toLowerCase(); });
            };
            var aExact = aItems.filter(function (o) {
                var a = fnVals(o);
                return a.indexOf(s) >= 0 || (a[0] + " \u2014 " + a[1]) === s;
            });
            if (aExact.length === 1) { return aExact[0]; }
            var aPart = aItems.filter(function (o) {
                return fnVals(o).some(function (v) { return v && v.indexOf(s) >= 0; });
            });
            return aPart.length === 1 ? aPart[0] : null;
        },

        // Business Partner typed (BP number or name): one match in S/4 is taken
        // straight away, otherwise the search opens with what was typed
        onExtendBpTyped: function (oEvent) {
            var oInput = oEvent.getSource();
            var sTyped = (oInput.getValue() || "").trim();
            // the value is bound: /extendBp holds the typed text by now, not the chosen BP
            var oHave  = this._oRt.getProperty("/extendBpData");
            var sHave  = oHave ? oHave.bp_number + " \u2014 " + (oHave.name || "") : "";
            oInput.setValue(sHave);
            if (!sTyped || sTyped === sHave) { return; }
            var oBinding = this.getOwnerComponent().getModel().bindContext("/SearchExistingBPs(...)")
                .setParameter("query", sTyped).setParameter("country", "").setParameter("category", "");
            oInput.setBusy(true);
            oBinding.execute().then(function () {
                var aRows = (oBinding.getBoundContext().getObject() || {}).value || [];
                var fnNorm = function (v) { return String(v || "").replace(/^0+/, "").toLowerCase(); };
                var aExact = aRows.filter(function (r) { return fnNorm(r.bp_number) === fnNorm(sTyped); });
                var oRow = aExact.length === 1 ? aExact[0] : aRows.length === 1 ? aRows[0] : null;
                if (oRow) { this._selectExistingBp(oRow); return; }
                this._openBpSearchDialog();
                this._oBpSearchModel.setProperty("/query", sTyped);
                this._runBpSearch();
            }.bind(this)).catch(function (oErr) {
                MessageToast.show("SAP search failed: " + ((oErr && oErr.message) || "unknown error"));
            }).finally(function () { oInput.setBusy(false); });
        },

        // BP Roles typed (role id, technical name or description), several separated by commas
        onRoleTyped: function (oEvent) {
            var oInput = oEvent.getSource();
            var sTyped = (oInput.getValue() || "").trim();
            if (!sTyped) { oInput.setValueState("None"); return; }
            var aItems = this.getView().getModel("roles").getProperty("/items") || [];
            var aKeys  = (this._oRt.getProperty("/roleKeys") || []).slice();
            var aBad   = [];
            sTyped.split(",").forEach(function (sPart) {
                if (!sPart.trim()) { return; }
                var o = this._matchTyped(aItems, sPart, ["key", "description", "technicalName"]);
                if (!o) { aBad.push(sPart.trim()); return; }
                if (aKeys.indexOf(o.key) < 0) { aKeys.push(o.key); }
            }.bind(this));
            oInput.setValue(aBad.join(", "));
            if (aBad.length) {
                oInput.setValueState("Error");
                oInput.setValueStateText("No BP role found for: " + aBad.join(", ") + ". Type the role ID or name, or pick it from the list.");
            } else {
                oInput.setValueState("None");
            }
            if (aKeys.length !== (this._oRt.getProperty("/roleKeys") || []).length) {
                aItems.forEach(function (i) { i.selected = aKeys.indexOf(i.key) >= 0; });
                this.getView().getModel("roles").setProperty("/items", aItems);
                this._onRoleKeysChanged(aKeys);
            }
        },

        // Account Group typed (code or description), from the groups that fit the roles
        onAgTyped: function (oEvent) {
            var oInput = oEvent.getSource();
            var sTyped = (oEvent.getParameter("value") || "").trim();
            // the value is bound: /bpAgDisp holds the typed text by now, so compare with the chosen group
            var sAgId  = this._oRt.getProperty("/bpAgId");
            var oAgNow = sAgId && (this.getView().getModel("ag").getProperty("/items") || []).find(function (i) { return i.key === sAgId; });
            if (oAgNow && sTyped === oAgNow.text) {
                oInput.setValueState("None");
                return;
            }
            if (!sTyped) {
                this._oRt.setProperty("/bpAgId", "");
                oInput.setValueState("None");
                this._recomputeCanSave();
                return;
            }
            var o = this._matchTyped(this._getRelevantAgItems(), sTyped, ["key", "description"]);
            if (o) {
                oInput.setValueState("None");
                this._applyAgSelection(o.key);
            } else {
                this._oRt.setProperty("/bpAgId", "");
                oInput.setValueState("Error");
                oInput.setValueStateText("No grouping found for \"" + sTyped + "\". Type its code or name, or pick it from the list.");
                this._recomputeCanSave();
            }
        },

        // ── Existing-BP search dialog ────────────────────────────────
        _openBpSearchDialog: function () {
            var oView = this.getView();
            if (!this._oBpSearchDialog) {
                this._oBpSearchModel = new JSONModel({ items: [], busy: false, query: "", country: "", category: "", noDataText: "" });
                this._oBpSearchDialog = new sap.m.Dialog({
                    title       : "Search — Existing Business Partner",
                    contentWidth: "50rem",
                    content     : [
                        new VBox({ items: [
                            new HBox({ alignItems: "End", items: [
                                new VBox({ width: "50%", items: [
                                    new Label({ text: "Search (BP number / name)" }),
                                    // valueLiveUpdate: push each keystroke into the model,
                                    // otherwise the debounced search reads a stale (empty) /query.
                                    new Input({ value: "{bpSearch>/query}", width: "100%",
                                        valueLiveUpdate: true,
                                        liveChange: this._refreshBpSearch.bind(this),
                                        submit    : this._refreshBpSearch.bind(this) })
                                ]}).addStyleClass("sapUiSmallMarginEnd"),
                                new VBox({ width: "25%", items: [
                                    new Label({ text: "Country" }),
                                    new Input({ value: "{bpSearch>/country}", width: "100%",
                                        valueLiveUpdate: true,
                                        liveChange: this._refreshBpSearch.bind(this),
                                        submit    : this._refreshBpSearch.bind(this) })
                                ]}).addStyleClass("sapUiSmallMarginEnd"),
                                new Button({ text: "Search", type: "Emphasized",
                                    press: this._refreshBpSearch.bind(this) })
                            ]}).addStyleClass("sapUiSmallMarginBottom"),
                            new Table({
                                id         : "bpSearchTable",
                                noDataText : "{bpSearch>/noDataText}",
                                busy       : "{bpSearch>/busy}",
                                columns    : [
                                    new Column({ header: new Label({ text: "BP Number" }) }),
                                    new Column({ header: new Label({ text: "Name" }) }),
                                    new Column({ header: new Label({ text: "Category" }) }),
                                    new Column({ header: new Label({ text: "Status" }) })
                                ],
                                items : {
                                    path    : "bpSearch>/items",
                                    template: new ColumnListItem({
                                        type : "Active",
                                        press: this._onBpSearchRowPress.bind(this),
                                        cells: [
                                            new Text({ text: "{bpSearch>bp_number}" }),
                                            new Text({ text: "{bpSearch>name}" }),
                                            new Text({ text: "{bpSearch>category}" }),
                                            new Text({ text: "{bpSearch>status}" })
                                        ]
                                    })
                                }
                            }).addStyleClass("sapMDMFormalTable mdmCompactRows")
                        ]}).addStyleClass("sapUiSmallMargin")
                    ],
                    endButton: new Button({
                        text : "Cancel",
                        press: function () { this._oBpSearchDialog.close(); }.bind(this)
                    })
                });
                this._oBpSearchDialog.addStyleClass("sapUiSizeCompact mdmVhDialog");
                this._oBpSearchDialog.setModel(this._oBpSearchModel, "bpSearch");
                oView.addDependent(this._oBpSearchDialog);
            }
            this._oBpSearchModel.setProperty("/items", []);
            this._oBpSearchModel.setProperty("/query", "");
            this._oBpSearchModel.setProperty("/country", "");
            this._oBpSearchModel.setProperty("/noDataText", "Enter a BP number or name and press Search to find it in SAP.");
            this._oBpSearchDialog.open();
        },

        // Searches Business Partners in S/4HANA (SearchExistingBPs reads them
        // live through the DOX_SBX destination). Typing waits for a short
        // pause before searching so S/4 isn't hit on every keystroke; the
        // Search button searches straight away.
        _refreshBpSearch: function (oEvent) {
            clearTimeout(this._iBpSearchTimer);
            if (oEvent && oEvent.getId() === "liveChange") {
                this._iBpSearchTimer = setTimeout(this._runBpSearch.bind(this), 400);
            } else {
                this._runBpSearch();
            }
        },

        _runBpSearch: function () {
            var oModel   = this.getOwnerComponent().getModel();
            var sQuery   = this._oBpSearchModel.getProperty("/query")   || "";
            var sCountry = this._oBpSearchModel.getProperty("/country") || "";
            // Only the newest search may fill the list — an older, slower
            // S/4 response must not overwrite it.
            var iRequest = this._iBpSearchRequest = (this._iBpSearchRequest || 0) + 1;
            this._oBpSearchModel.setProperty("/busy", true);
            var oBinding = oModel.bindContext("/SearchExistingBPs(...)")
                .setParameter("query",   sQuery)
                .setParameter("country", sCountry)
                .setParameter("category","");
            // execute() resolves without the result for a function that
            // returns a collection — it is read from the bound context.
            oBinding.execute()
                .then(function () {
                    if (iRequest !== this._iBpSearchRequest) return;
                    var oResult = oBinding.getBoundContext().getObject() || {};
                    this._oBpSearchModel.setProperty("/items", oResult.value || []);
                    this._oBpSearchModel.setProperty("/noDataText", "No matching business partners found in SAP.");
                }.bind(this))
                .catch(function (oErr) {
                    if (iRequest !== this._iBpSearchRequest) return;
                    this._oBpSearchModel.setProperty("/items", []);
                    this._oBpSearchModel.setProperty("/noDataText",
                        "SAP search failed: " + ((oErr && oErr.message) || "unknown error"));
                }.bind(this))
                .finally(function () {
                    this._oBpSearchModel.setProperty("/busy", false);
                }.bind(this));
        },

        _onBpSearchRowPress: function (oEvent) {
            this._oBpSearchDialog.close();
            this._selectExistingBp(oEvent.getSource().getBindingContext("bpSearch").getObject());
        },

        // A BP of the search (or typed) is opened
        _selectExistingBp: function (oRow) {
            var sBpNum  = oRow.bp_number;
            var sName   = oRow.name;
            var sCat    = oRow.category;
            var sAg     = oRow.account_group;
            // Another BP than the one on screen: start from an empty form so
            // nothing of the previous BP is carried over
            if (this._oRt.getProperty("/extendBpData")) {
                this._onRouteMatched(this._oRt.getProperty("/flow"));
            }
            // after the lists (categories, roles, account groups) are loaded
            this._pLookups.then(function () {
                this._activateExtendMode(sBpNum, sName, sCat, sAg);
            }.bind(this));
        },

        // Switch the form into existing-BP mode ("EXTEND" in /mode) for the
        // chosen BP. Whether it is saved as a CHANGE or an EXTEND request is
        // decided at save time \u2014 see _requestType.
        _activateExtendMode: function (sBpNum, sName, sCat, sAg) {
            var oRt = this._oRt;
            oRt.setProperty("/mode",      "EXTEND");
            oRt.setProperty("/started",   true);
            oRt.setProperty("/extendBp",  sBpNum + " \u2014 " + sName);
            var bChange = oRt.getProperty("/flow") === "CHANGE";
            oRt.setProperty("/subtitle",  (bChange ? "Changing BP " : "Extending BP ") + sBpNum + " \u00b7 " + sName);
            oRt.setProperty("/status",    bChange ? "Change" : "Extend");

            // The BP's own category and account group \u2014 both go on the
            // change request, and the account group is required to save.
            var aCats = this.getView().getModel("cat").getProperty("/items") || [];
            var oCat  = aCats.find(function (c) {
                return String(c.key).toUpperCase() === String(sCat || "").toUpperCase();
            });
            oRt.setProperty("/categoryId", oCat ? oCat.key : "");
            oRt.setProperty("/catDisp",    oCat ? oCat.text : (sCat || "\u2014"));
            if (sAg && this._mAccountGroups[sAg]) {
                this._applyAgSelection(sAg);
            } else {
                oRt.setProperty("/bpAgId",   "");
                oRt.setProperty("/bpAgDisp", sAg || "");
            }
            // The BP already has its number \u2014 never editable here.
            oRt.setProperty("/bpNumber",         sBpNum);
            oRt.setProperty("/bpNumberEditable", false);

            // Store the minimal data we have; also fetch the full header
            oRt.setProperty("/extendBpData", { bp_number: sBpNum, name: sName, category: sCat, account_group: sAg });
            this._oBpPrefill = null;

            // Fetch the full data (for pre-filling fields)
            this._fetchExistingBpData(sBpNum);
            this._recomputeCanSave();
        },

        _fetchExistingBpData: function (sBpNum) {
            var oModel = this.getOwnerComponent().getModel();
            var oBinding = oModel.bindContext("/GetExistingBPData(...)")
                .setParameter("bp_number", sBpNum);
            this._oRt.setProperty("/busy", true);
            // The result is read from the bound context — execute() itself
            // resolves without it (see _runBpSearch).
            oBinding.execute()
                .then(function () {
                    var oResult = oBinding.getBoundContext().getObject();
                    if (!oResult) return;
                    oResult = Object.assign({}, oResult);
                    this._oRt.setProperty("/extendBpData", oResult);

                    // Every general-data field value of the BP, keyed by
                    // field_id — applied to whichever roles get rendered.
                    var oPrefill = { values: {}, grids: {} };
                    try {
                        oPrefill = Object.assign(oPrefill, JSON.parse(oResult.field_values || "{}"));
                    } catch (e) { /* no pre-fill — form still works */ }
                    this._oBpPrefill = oPrefill;

                    // No roles picked yet → show the BP with the roles it
                    // already has in S/4 (those configured in the portal),
                    // so all of its data is on screen straight away.
                    // Extend BP starts with the general role only; the user then
                    // adds the role to extend to (see _offerCopyForAdded).
                    var aRoleKeys = this._oRt.getProperty("/roleKeys") || [];
                    var bExtendFlow = this._oRt.getProperty("/flow") === "EXTEND";
                    if (bExtendFlow && !this._oRt.getProperty("/crId") && !aRoleKeys.length) {
                        return this._startExtendWithGeneral(oResult);
                    }
                    if (this._oRt.getProperty("/crId")) {
                        // reloaded request: needed to tell a new combination from an existing one
                        aRoleKeys.forEach(function (k) { this._fetchRoleInstances(k).catch(function () {}); }.bind(this));
                    }
                    if (!aRoleKeys.length) {
                        var oRolesModel = this.getView().getModel("roles");
                        var aItems = oRolesModel.getProperty("/items") || [];
                        var aExisting = (oResult.existing_roles || []).filter(function (k) {
                            return aItems.some(function (i) { return i.key === k; });
                        });
                        // S/4 does not list the general role, which every BP has
                        if (!aExisting.length && this._generalRole()) { aExisting = [this._generalRole()]; }
                        if (aExisting.length) {
                            aItems.forEach(function (i) { i.selected = aExisting.indexOf(i.key) >= 0; });
                            oRolesModel.setProperty("/items", aItems);
                            this._onRoleKeysChanged(aExisting);
                            return;
                        }
                        // Change BP shows only the BP's own roles, so without
                        // one that is set up in the portal there is nothing to change
                        if (this._oRt.getProperty("/flow") === "CHANGE") {
                            MessageBox.warning("BP " + sBpNum + " has none of the BP roles set up in the portal (" +
                                ((oResult.existing_roles || []).join(", ") || "no roles in S/4HANA") +
                                "), so there is nothing to change here. Use Extend BP to add a role.");
                        }
                    }
                    // Roles already selected → fill them and re-render
                    this._prefillExtendValues();
                    if (aRoleKeys.length) {
                        this._renderTabsForActiveRole();
                    }
                }.bind(this))
                .catch(function (oErr) {
                    // Non-fatal — the form still works, just without pre-fill
                    MessageToast.show("Could not read the BP's data from S/4HANA: " +
                        ((oErr && oErr.message) || "unknown error"));
                })
                .finally(function () {
                    this._oRt.setProperty("/busy", false);
                }.bind(this));
        },

        // ── Extend BP: choose what to copy ──────────────────────────
        // The combinations (company code / sales area / purchasing org) the BP has
        // in S/4 for a role. Kept in _mS4Instances until another BP is chosen.
        _fetchRoleInstances: function (sRoleId) {
            var mCache = this._mS4Instances = this._mS4Instances || {};
            if (mCache[sRoleId]) { return Promise.resolve(mCache[sRoleId]); }
            var oBinding = this.getOwnerComponent().getModel().bindContext("/GetBPRoleInstances(...)")
                .setParameter("bp_number", this._oRt.getProperty("/extendBpData/bp_number"))
                .setParameter("role_id",   sRoleId);
            // The result is read from the bound context — execute() itself
            // resolves without it (see _runBpSearch).
            return oBinding.execute().then(function () {
                var oResult = oBinding.getBoundContext().getObject() || {};
                return (mCache[sRoleId] = Array.isArray(oResult.value) ? oResult.value : []);
            });
        },

        // The portal role for a BP's general data. Every BP has the general role in
        // S/4 (000000), but S/4 does not list it among the BP's roles.
        _generalRole: function () {
            var aItems = this.getView().getModel("roles").getProperty("/items") || [];
            var oRole;
            ["000000", "BUP001", "GEN_DATA"].some(function (sTech) {
                oRole = aItems.find(function (i) { return i.technicalName === sTech; });
                return !!oRole;
            });
            return oRole ? oRole.key : "";
        },

        // Extend BP on a chosen BP, as a new request (not a reloaded one, not display)
        _isExtendingBp: function () {
            var oRt = this._oRt;
            return oRt.getProperty("/flow") === "EXTEND" && !!oRt.getProperty("/extendBpData")
                && !oRt.getProperty("/crId") && !this._bDisplay;
        },

        // Extend BP, after the BP search: the form opens with the general role only,
        // filled with the BP's general data. The user adds the role to extend to.
        _startExtendWithGeneral: function (oBp) {
            var sGeneral = this._generalRole();
            var aHave    = (oBp.existing_roles || []).filter(function (k) { return k !== sGeneral; });
            if (!sGeneral) {
                MessageBox.information("No general BP role is set up in the portal. Pick the role to extend to under BP Roles.");
                return Promise.resolve();
            }
            // every BP has the general role, although S/4 does not list it
            aHave.unshift(sGeneral);
            this._oRt.setProperty("/extendBpData/existing_roles", aHave);
            var oRolesModel = this.getView().getModel("roles");
            var aItems = oRolesModel.getProperty("/items") || [];
            aItems.forEach(function (i) { i.selected = i.key === sGeneral; });
            oRolesModel.setProperty("/items", aItems);
            this._onRoleKeysChanged([sGeneral]);
            return Promise.resolve();
        },

        // Extend BP: after roles were added under BP Roles, offer for each added role
        // that the BP already has combinations of (company code / sales area / ...)
        // to copy one of them. One popup after the other.
        _offerCopyForAdded: function () {
            var aQueue = this._aCopyQueue || [];
            this._aCopyQueue = [];
            var mCache = this._mS4Instances;
            var fnNext = function () {
                var sRole = aQueue.shift();
                if (!sRole || mCache !== this._mS4Instances) { return; }
                this._fetchRoleInstances(sRole).then(function (aInst) {
                    if (mCache !== this._mS4Instances) { return; }
                    if (aInst.length) {
                        this._openCopyFromExisting(sRole, fnNext);
                    } else {
                        fnNext();
                    }
                }.bind(this)).catch(fnNext);
            }.bind(this);
            fnNext();
        },

        // Popup: the combinations the BP has under one role. Copy fills the role's
        // form with the chosen one; its prerequisite fields stay editable to enter
        // the new combination. fnDone runs after the popup closed.
        _openCopyFromExisting: function (sRoleId, fnDone) {
            var aInst   = (this._mS4Instances || {})[sRoleId] || [];
            var aFields = this._mRolePrereqFields[sRoleId] || [];
            var oBp     = this._oRt.getProperty("/extendBpData") || {};
            var sRoleText = sRoleId + " — " + ((this._mRoleMeta[sRoleId] || {}).description || sRoleId);
            var aRows = aInst.map(function (oInst) {
                return { instance: oInst.instance_no,
                    prereqs: this._prereqText(aFields, this._parseJson(oInst.field_values)) || oInst.key_label || "—" };
            }.bind(this));
            if (!aRows.length) {
                MessageToast.show("BP " + oBp.bp_number + " has no existing extensions for " + sRoleText + ".");
                if (fnDone) { fnDone(); }
                return;
            }
            var oTable = new Table({
                mode: "SingleSelectLeft",
                includeItemInSelection: true,
                sticky: ["ColumnHeaders"],
                columns: [ new Column({ header: new Label({ text: "Prerequisite Fields" }) }) ],
                items: { path: "/rows", template: new ColumnListItem({ cells: [ new Text({ text: "{prereqs}" }) ] }) },
                selectionChange: function () { oDialog.getBeginButton().setEnabled(true); }
            }).addStyleClass("sapMDMFormalTable mdmCompactRows");
            var oModel = new JSONModel({ rows: aRows });
            oModel.setSizeLimit(Math.max(100, aRows.length));
            if (this._oExtendCopyDialog) { this._oExtendCopyDialog.destroy(); }
            var oDialog = this._oExtendCopyDialog = new sap.m.Dialog({
                title       : "Copy from existing — " + sRoleText,
                contentWidth: "40rem",
                content     : [
                    new Text({ text: "BP " + oBp.bp_number + " already has " + aRows.length + " extension(s) under " + sRoleText +
                        ". Choose one to copy its data from, then change the prerequisite fields to the new combination." })
                        .addStyleClass("sapUiSmallMargin"),
                    oTable
                ],
                beginButton: new Button({
                    text: "Copy", type: "Emphasized", icon: "sap-icon://copy", enabled: false,
                    press: function () {
                        var oRow = oTable.getSelectedItem().getBindingContext().getObject();
                        oDialog.close();
                        this._copyFromExisting(sRoleId, oRow.instance);
                    }.bind(this)
                }),
                endButton: new Button({ text: "Cancel", press: function () { oDialog.close(); } }),
                afterClose: function () {
                    if (this._oExtendCopyDialog !== oDialog) { return; }
                    this._oExtendCopyDialog = null;
                    oDialog.destroy();
                    if (fnDone) { fnDone(); }
                }.bind(this)
            });
            oDialog.setModel(oModel);
            oDialog.addStyleClass("sapUiSizeCompact mdmVhDialog");
            this.getView().addDependent(oDialog);
            oDialog.open();
        },

        // Copy: the role's form is filled with the chosen combination, and the role is shown
        _copyFromExisting: function (sRoleId, iInstNo) {
            this._fillFromInstance(sRoleId, iInstNo);
            this._oRt.setProperty("/activeRole", sRoleId);
            var oBar = this.byId("cbpRoleBar");
            if (oBar) { oBar.setSelectedKey(sRoleId); }
            this._bShowPrereqs = true;    // the copied prerequisites are changed next
            this._renderTabsForActiveRole();
            MessageToast.show("Copied. Change the prerequisite fields to extend the role to a new combination.");
        },

        // Values of one S/4 combination into the role's form. Mode "extend": the
        // prerequisite fields are filled but stay editable, to enter a new combination.
        _fillFromInstance: function (sRoleId, iInstNo) {
            var oInst = ((this._mS4Instances || {})[sRoleId] || []).find(function (i) { return i.instance_no === iInstNo; });
            if (!oInst) { return; }
            this._oRt.setProperty("/roleInstance/" + sRoleId, iInstNo);
            this._oRt.setProperty("/roleInstanceMode/" + sRoleId, "extend");
            var oFormModel = this.getView().getModel("form");
            var mAll = Object.assign({}, oFormModel.getProperty("/values") || {});
            mAll[sRoleId] = Object.assign({}, mAll[sRoleId] || {}, this._parseJson(oInst.field_values));
            oFormModel.setProperty("/values", mAll);
        },

        // Extend BP: a prerequisite role pulled in automatically that the BP already
        // has opens with its first combination. A role the user picked starts empty;
        // its data can be copied in the popup / with "Copy from existing".
        _fillExistingRoles: function (aRoles) {
            var oRt = this._oRt;
            if (oRt.getProperty("/flow") !== "EXTEND" || oRt.getProperty("/crId")) { return; }
            var aExisting = oRt.getProperty("/extendBpData/existing_roles") || [];
            var aPicked   = oRt.getProperty("/roleKeys") || [];
            aRoles.forEach(function (k) {
                if (aPicked.indexOf(k) >= 0) { return; }
                var aInst = (this._mS4Instances || {})[k] || [];
                if (aExisting.indexOf(k) >= 0 && aInst.length && oRt.getProperty("/roleInstance/" + k) === undefined) {
                    this._fillFromInstance(k, aInst[0].instance_no);
                }
            }.bind(this));
        },

        // "Sales Organization: 1000 · Division: 00"
        _prereqText: function (aFields, mVals) {
            return aFields.map(function (f) { return f.description + ": " + (mVals[f.field_id] || "—"); }).join(" · ");
        },

        _parseJson: function (s) {
            try { return JSON.parse(s || "{}") || {}; } catch (e) { return {}; }
        },

        // true when the role's form holds a combination the BP does not have in S/4
        _isNewCombination: function (sRoleId) {
            var vInst = this._oRt.getProperty("/roleInstance/" + sRoleId);
            var bNew  = vInst === "new";
            var aInst = (this._mS4Instances || {})[sRoleId] || [];
            if (!aInst.length) { return bNew; }
            var mVals  = (this.getView().getModel("form").getProperty("/values") || {})[sRoleId] || {};
            var fnNorm = function (v) { return String(v === undefined || v === null ? "" : v).trim().toUpperCase(); };
            // per kind of combination (company code, sales area, …): its key fields
            var mKinds = {};
            aInst.forEach(function (i) {
                var mKey = this._parseJson(i.key_values);
                var sKind = Object.keys(mKey).sort().join("|");
                (mKinds[sKind] = mKinds[sKind] || []).push(mKey);
            }.bind(this));
            return Object.keys(mKinds).some(function (sKind) {
                var aKeys = sKind.split("|").filter(Boolean);
                if (!aKeys.length) { return false; }
                if (aKeys.some(function (k) { return !fnNorm(mVals[k]); })) { return bNew; }   // not filled in yet
                return !mKinds[sKind].some(function (mKey) {
                    return aKeys.every(function (k) { return fnNorm(mKey[k]) === fnNorm(mVals[k]); });
                });
            });
        },

        // Pre-fill form values from the existing BP's S/4 data
        // (this._oBpPrefill, see _fetchExistingBpData). Each resolved role
        // gets the values of the fields IT has (form>/values/{role}/{field_id})
        // since this data describes the BP itself, not anything
        // role-specific — it shows up whichever role tab the user views.
        _prefillExtendValues: function () {
            var oPrefill = this._oBpPrefill;
            if (!oPrefill) return;
            var oFormModel = this.getView().getModel("form");
            var mAllValues = Object.assign({}, oFormModel.getProperty("/values") || {});
            var mCloned    = {};
            this._aAllAssignments.forEach(function (a) {
                var vFill = a.grid ? oPrefill.grids[a.field_id] : oPrefill.values[a.field_id];
                if (vFill === undefined) { return; }
                if (!mCloned[a.role]) {
                    // Fresh clone — see the note in _renderTabsForActiveRole
                    mAllValues[a.role] = Object.assign({}, mAllValues[a.role] || {});
                    mCloned[a.role] = true;
                }
                // Merge: only fill what the user (or a reloaded draft) left empty
                var vHave  = mAllValues[a.role][a.field_id];
                var bEmpty = vHave === undefined || vHave === null || vHave === "" ||
                    (Array.isArray(vHave) && !this._gridDataRows(vHave).length);
                if (bEmpty) {
                    mAllValues[a.role][a.field_id] = a.grid
                        ? this._withBlankGridRows(vFill.map(function (oRow) { return Object.assign({}, oRow); }), a.gridColumns)
                        : vFill;
                }
            }.bind(this));
            oFormModel.setProperty("/values", mAllValues);
        },

        // A request on an existing BP is a CHANGE unless it adds something
        // the BP doesn't have in S/4 yet — a role, or a new company code /
        // sales area / purchasing org combination — which makes it an
        // EXTEND. Both are posted by updateBusinessPartner the same way.
        _requestType: function () {
            var oRt = this._oRt;
            if (oRt.getProperty("/mode") !== "EXTEND") { return "CREATE"; }
            var sFlow = oRt.getProperty("/flow");
            if (sFlow === "CHANGE" || sFlow === "EXTEND") { return sFlow; }
            return this._addsToBp() ? "EXTEND" : "CHANGE";
        },

        // true when the request adds something the BP does not have in S/4 yet:
        // a role, or a new company code / sales area / purchasing org combination
        _addsToBp: function () {
            var oRt = this._oRt;
            var aExisting = oRt.getProperty("/extendBpData/existing_roles") || [];
            var bNewRole  = this._aAllAssignments.some(function (a) {
                return aExisting.indexOf(a.role) < 0;
            });
            return bNewRole || this._aAllAssignments.some(function (a, i, aAll) {
                return (i === 0 || aAll[i - 1].role !== a.role) && this._isNewCombination(a.role);
            }.bind(this));
        },

        // The rule of the menu entry, checked before saving. Change BP must not
        // add a combination (roles cannot be picked there); Extend BP must add
        // something before it is submitted. Returns the problem, or "".
        _flowProblem: function (bSubmit) {
            var oRt = this._oRt;
            if (oRt.getProperty("/mode") !== "EXTEND") { return ""; }
            var sFlow = oRt.getProperty("/flow");
            if (sFlow === "CHANGE") {
                var aNew = Object.keys(Object.assign({}, oRt.getProperty("/roleInstance"), this._mS4Instances))
                    .filter(function (k) { return this._isNewCombination(k); }.bind(this));
                if (aNew.length) {
                    return "The BP does not have this company code / sales area / purchasing organization for role " +
                        aNew.join(", ") + " yet, so it cannot be changed here. Adding one extends the BP: use Extend BP.";
                }
            }
            if (sFlow === "EXTEND" && bSubmit && !this._addsToBp()) {
                return "Nothing is added to the BP yet. Add a role, or a new company code / sales area / " +
                    "purchasing organization under Prerequisites. To change the BP's data only, use Change BP.";
            }
            return "";
        },

        // ── BP Role Value Help ────────────────────────────────────────
        onBpRoleValueHelp: function () {
            var oView = this.getView();
            if (!this._oRoleVHModel) {
                this._oRoleVHModel = new JSONModel({ items: [], selectedCount: 0 });
            }
            this._syncRoleVHItems();

            if (!this._oRoleVHDialog) {
                Fragment.load({
                    id        : oView.getId(),
                    name      : "mdm.portal.view.Fragment.BprolevhDialog",
                    controller: this
                }).then(function (oDialog) {
                    this._oRoleVHDialog = oDialog;
                    oView.addDependent(oDialog);
                    oDialog.setModel(this._oRoleVHModel, "roleVH");
                    oDialog.open();
                }.bind(this));
            } else {
                this._oRoleVHDialog.setModel(this._oRoleVHModel, "roleVH");
                var oSearch = this._oRoleVHDialog.getSubHeader().getContentLeft()[0];
                if (oSearch) { oSearch.setValue(""); }
                this._syncRoleVHItems();
                this._oRoleVHDialog.open();
            }
        },

        _syncRoleVHItems: function () {
            var aAllItems = this.getView().getModel("roles").getProperty("/items") || [];
            var aKeys     = this._oRt.getProperty("/roleKeys") || [];
            var aItems    = aAllItems.map(function (item) {
                return Object.assign({}, item, { selected: aKeys.indexOf(item.key) >= 0 });
            });
            this._oRoleVHModel.setProperty("/items", aItems);
            this._oRoleVHModel.setProperty("/selectedCount", aKeys.length);
        },

        onRoleVHSearch: function (oEvent) {
            var sQuery    = (oEvent.getParameter("newValue") || "").toLowerCase();
            var aAllItems = this.getView().getModel("roles").getProperty("/items") || [];
            var aKeys     = this._oRt.getProperty("/roleKeys") || [];
            var aFiltered = (sQuery
                ? aAllItems.filter(function (o) {
                    return o.key.toLowerCase().includes(sQuery) ||
                           o.technicalName.toLowerCase().includes(sQuery) ||
                           o.description.toLowerCase().includes(sQuery) ||
                           (o.scopeDisp || "").toLowerCase().includes(sQuery);
                  })
                : aAllItems
            ).map(function (item) {
                return Object.assign({}, item, { selected: aKeys.indexOf(item.key) >= 0 });
            });
            this._oRoleVHModel.setProperty("/items", aFiltered);
        },

        onRoleVHSelectionChange: function (oEvent) {
            var oListItem = oEvent.getParameter("listItem");
            var bSelected = oEvent.getParameter("selected");
            var sKey      = oListItem.getBindingContext("roleVH").getProperty("key");
            var aItems    = this._oRoleVHModel.getProperty("/items");
            var oItem     = aItems.find(function (i) { return i.key === sKey; });
            if (oItem) { oItem.selected = bSelected; }
            this._oRoleVHModel.setProperty("/items", aItems);
            this._oRoleVHModel.setProperty("/selectedCount",
                aItems.filter(function (i) { return i.selected; }).length);
        },

        onRoleVHRowPress: function (oEvent) {
            var oListItem = oEvent.getSource();
            var sKey      = oListItem.getBindingContext("roleVH").getProperty("key");
            var aItems    = this._oRoleVHModel.getProperty("/items");
            var oItem     = aItems.find(function (i) { return i.key === sKey; });
            if (oItem) {
                oItem.selected = !oItem.selected;
                this._oRoleVHModel.setProperty("/items", aItems);
                this._oRoleVHModel.setProperty("/selectedCount",
                    aItems.filter(function (i) { return i.selected; }).length);
            }
        },

        onRoleVHConfirm: function () {
            var aItems    = this._oRoleVHModel.getProperty("/items") || [];
            var aKeys     = aItems.filter(function (i) { return i.selected; })
                                  .map(function (i) { return i.key; });
            // Persist selected state to master roles model
            var aAllItems = this.getView().getModel("roles").getProperty("/items");
            aAllItems.forEach(function (item) {
                item.selected = aKeys.indexOf(item.key) >= 0;
            });
            this.getView().getModel("roles").setProperty("/items", aAllItems);
            this._oRoleVHDialog.close();
            this._onRoleKeysChanged(aKeys);
        },

        onRoleVHCancel: function () {
            this._oRoleVHDialog.close();
        },

        _onRoleKeysChanged: function (aKeys) {
            // Extend BP: the general role always stays; roles added now are offered
            // a copy of the BP's existing extensions once their fields are shown
            if (this._isExtendingBp()) {
                var sGeneral = this._generalRole();
                if (sGeneral && aKeys.indexOf(sGeneral) < 0) { aKeys = [sGeneral].concat(aKeys); }
                var aBefore = this._oRt.getProperty("/roleKeys") || [];
                this._aCopyQueue = aKeys.filter(function (k) { return k !== sGeneral && aBefore.indexOf(k) < 0; });
            }
            this._oRt.setProperty("/roleKeys", aKeys);
            this._applyNumbering();   // the roles decide which grouping's numbering applies
            // Initially show only picked roles as tokens; updated after prereq resolution below
            this._oRt.setProperty("/roleTokens", this._buildRoleTokens(aKeys, []));

            if (!aKeys.length) {
                this._oRt.setProperty("/roleDisp", "\u2014");
                this._buildTabs([], []);
                this._recomputeCanSave();
                return;
            }

            this._resolvePrereqRoles(aKeys).then(function (aPairs) {
                var aResolved = aKeys.slice();
                // Change BP: only the BP's own roles, a missing prerequisite role is not added
                // (a saved request keeps the ones it was saved with)
                var bChange = this._oRt.getProperty("/flow") === "CHANGE";
                aPairs.forEach(function (p) {
                    if (bChange && !(this._mRoleInstances || {})[p.prerequisite]) { return; }
                    if (aResolved.indexOf(p.prerequisite) < 0) { aResolved.push(p.prerequisite); }
                }.bind(this));
                // Now we know the full resolved list — update tokens to include prereqs
                var aPrereqOnly = aResolved.filter(function (k) { return aKeys.indexOf(k) < 0; });
                this._oRt.setProperty("/roleTokens", this._buildRoleTokens(aKeys, aPrereqOnly));

                var aDisp = aKeys.slice();
                aPrereqOnly.forEach(function (k) { aDisp.push(k + " (prereq)"); });
                this._oRt.setProperty("/roleDisp", aDisp.join(", "));
                this._buildTabs(aResolved, aKeys);
                this._recomputeCanSave();
            }.bind(this));
        },

        // Build Token chips shown in the BP Roles MultiInput.
        // aPickedKeys  — roles the user explicitly selected (removable ×)
        // aPrereqKeys  — roles auto-pulled as prerequisites (shown but not removable)
        _buildRoleTokens: function (aPickedKeys, aPrereqKeys) {
            var aAllItems = this.getView().getModel("roles").getProperty("/items") || [];
            var aTokens   = [];
            // Extend BP: the general role cannot be removed
            var sFixed    = this._isExtendingBp() ? this._generalRole() : "";

            // Picked roles — removable
            aPickedKeys.forEach(function (sKey) {
                var oItem = aAllItems.find(function (i) { return i.key === sKey; });
                var sText = oItem ? (sKey + " \u2014 " + oItem.description) : sKey;
                aTokens.push({ key: sKey, text: sText, isPrereq: false, fixed: sKey === sFixed });
            });

            // Prereq (auto-pulled) roles — shown with "(prereq)" suffix, not removable
            (aPrereqKeys || []).forEach(function (sKey) {
                if (aPickedKeys.indexOf(sKey) >= 0) { return; } // already shown
                var oItem = aAllItems.find(function (i) { return i.key === sKey; });
                var sText = oItem ? (sKey + " \u2014 " + oItem.description + " (prereq)") : sKey + " (prereq)";
                aTokens.push({ key: sKey, text: sText, isPrereq: true });
            });

            return aTokens;
        },

        // Fires when a token is removed (✕ clicked) directly from the
        // MultiInput, or when tokens are otherwise added/removed in bulk.
        onBpRoleTokenUpdate: function (oEvent) {
            var sType = oEvent.getParameter("type");
            if (sType !== "removed") { return; }   // only react to removals here — additions go through the VH dialog
            var aRemovedTokens = oEvent.getParameter("removedTokens") || [];
            var aRemovedKeys   = aRemovedTokens.map(function (t) { return t.getKey(); });
            var aCurrentKeys   = this._oRt.getProperty("/roleKeys") || [];
            var aNewKeys       = aCurrentKeys.filter(function (k) {
                return aRemovedKeys.indexOf(k) < 0;
            });

            // Keep the master roles model and VH dialog state in sync
            var aAllItems = this.getView().getModel("roles").getProperty("/items") || [];
            aAllItems.forEach(function (item) {
                item.selected = aNewKeys.indexOf(item.key) >= 0;
            });
            this.getView().getModel("roles").setProperty("/items", aAllItems);

            this._onRoleKeysChanged(aNewKeys);
        },

        // Resolve auto-pull prerequisite roles for the selected roles, returned
        // as {role, prerequisite} pairs so each prerequisite can be folded into
        // the specific picked role that needed it.
        _resolvePrereqRoles: function (aKeys) {
            var oModel = this.getOwnerComponent().getModel();
            var aRoleFilters = aKeys.map(function (k) {
                return new Filter("role_role_id", FilterOperator.EQ, k);
            });
            var oRolesFilter = aRoleFilters.length === 1
                ? aRoleFilters[0]
                : new Filter({ filters: aRoleFilters, and: false });
            var oFilter = new Filter({
                filters: [oRolesFilter, new Filter("auto_pull", FilterOperator.EQ, true)],
                and: true
            });
            return oModel.bindList("/BPRoleDependencies", null, null, [oFilter], {
                $select: "role_role_id,prerequisite_role_role_id,auto_pull"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                return aCtx.map(function (c) {
                    return {
                        role        : c.getProperty("role_role_id"),
                        prerequisite: c.getProperty("prerequisite_role_role_id")
                    };
                });
            }).catch(function () { return []; });
        },

        // ── Grouping Value Help ───────────────────────────────────────
        // Create BP picks from the groupings of type BP (Master Data Settings >
        // Business Partner > Grouping, BP button): those carry the customer and / or
        // vendor account group of the business partner. Customer / Vendor groupings
        // are not offered here.
        _getRelevantAgItems: function () {
            var aAllItems = this.getView().getModel("ag").getProperty("/items") || [];
            return aAllItems.filter(function (o) { return o.type === "BP"; });
        },

        onBpAgValueHelp: function () {
            var oView = this.getView();
            if (!this._oAgVHModel) {
                this._oAgVHModel = new JSONModel({ items: [] });
            }
            // Seed the VH list with only the account groups relevant to the
            // currently selected role(s).
            this._oAgVHModel.setProperty("/items", this._getRelevantAgItems());

            if (!this._oAgVHDialog) {
                Fragment.load({
                    id         : oView.getId(),
                    name       : "mdm.portal.view.Fragment.AccountGroupvhDialog",
                    controller : this
                }).then(function (oDialog) {
                    this._oAgVHDialog = oDialog;
                    oView.addDependent(oDialog);
                    oDialog.setModel(this._oAgVHModel, "agVH");
                    oDialog.open();
                }.bind(this));
            } else {
                this._oAgVHDialog.setModel(this._oAgVHModel, "agVH");
                // Reset search field
                var oSearch = this._oAgVHDialog.getSubHeader().getContentMiddle()[0];
                if (oSearch) { oSearch.setValue(""); }
                this._oAgVHModel.setProperty("/items", this._getRelevantAgItems());
                this._oAgVHDialog.open();
            }
        },

        onAgVHSearch: function (oEvent) {
            var sQuery   = oEvent.getParameter("newValue").toLowerCase();
            var aAllItems = this._getRelevantAgItems();
            var aFiltered = sQuery
                ? aAllItems.filter(function (o) {
                    return o.key.toLowerCase().includes(sQuery) ||
                           o.description.toLowerCase().includes(sQuery) ||
                           (o.customerAg || "").toLowerCase().includes(sQuery) ||
                           (o.vendorAg || "").toLowerCase().includes(sQuery);
                  })
                : aAllItems;
            this._oAgVHModel.setProperty("/items", aFiltered);
        },

        onAgVHSelect: function (oEvent) {
            // Fired either by table selectionChange or ColumnListItem press
            var oItem;
            var oSource = oEvent.getSource();
            if (oSource.isA("sap.m.Table")) {
                var oListItem = oEvent.getParameter("listItem");
                oItem = oListItem ? oListItem.getBindingContext("agVH").getObject() : null;
            } else {
                // ColumnListItem press
                oItem = oSource.getBindingContext("agVH")
                    ? oSource.getBindingContext("agVH").getObject()
                    : null;
            }
            if (!oItem) { return; }
            this._applyAgSelection(oItem.key);
            this._oAgVHDialog.close();
        },

        onAgVHCancel: function () {
            this._oAgVHDialog.close();
        },

        _applyAgSelection: function (sKey) {
            var oAg    = this._mAccountGroups[sKey];
            var aItems = this.getView().getModel("ag").getProperty("/items") || [];
            var oItem  = aItems.find(function (i) { return i.key === sKey; });
            var sDisp  = oItem ? oItem.text : sKey;

            this._oRt.setProperty("/bpAgId",   sKey);
            this._oRt.setProperty("/bpAgDisp",  sDisp);
            if (this.byId("selBpAg")) { this.byId("selBpAg").setValueState("None"); }   // a typed value was wrong before

            this._applyNumbering();
            this._refreshConfigStatus();
            this._recomputeCanSave();
        },

        // Internal / External numbering of the request, and with it whether the BP
        // Number is typed. A BP grouping names a Customer and / or a Vendor Account
        // Group: when the picked roles are all customer roles the Customer grouping of
        // that account group decides, all vendor roles the Vendor grouping, otherwise
        // (common roles, or customer and vendor roles together) the BP grouping itself.
        // Roles for both sides (e.g. the general role) do not count to a side. The
        // server applies the same rule when it posts (integration-service.js).
        _numberingGroup: function () {
            var sSel = this._oRt.getProperty("/bpAgId");
            var mGroups = this._mAccountGroups || {};
            var oSel = sSel && mGroups[sSel];
            if (!oSel || oSel.type !== "BP") { return oSel || null; }
            var mSides = {};
            (this._oRt.getProperty("/roleKeys") || []).forEach(function (k) {
                var sScope = ((this._mRoleMeta || {})[k] || {}).account_scope || "";
                if (sScope === "CUSTOMER" || sScope === "VENDOR") { mSides[sScope] = true; }
            }.bind(this));
            var aSides = Object.keys(mSides);
            if (aSides.length !== 1) { return oSel; }
            var sCode = aSides[0] === "CUSTOMER" ? oSel.customer_account_group : oSel.vendor_account_group;
            var sSide = sCode && Object.keys(mGroups).filter(function (sId) {
                return mGroups[sId].type === aSides[0] &&
                    (mGroups[sId].technical_name || "").toUpperCase() === sCode.toUpperCase();
            })[0];
            return sSide ? mGroups[sSide] : oSel;
        },

        _applyNumbering: function () {
            var oRt = this._oRt;
            var oAg = this._numberingGroup();
            if (!oAg) {
                oRt.setProperty("/numberRange", "\u2014");
                oRt.setProperty("/nrDisp",      "\u2014");
                return;
            }
            var bExternal = oAg.assignment_mode === "EXTERNAL";
            oRt.setProperty("/numberRange", bExternal ? "External" : "Internal");
            oRt.setProperty("/nrDisp",      bExternal ? "External" : "Internal");
            // an existing BP (Change / Extend) has its number: never typed
            if (oRt.getProperty("/mode") === "EXTEND") { return; }
            oRt.setProperty("/bpNumberEditable",    bExternal);
            oRt.setProperty("/bpNumberPlaceholder", bExternal ? "Enter BP number" : "Generated on save");
            oRt.setProperty("/bpNumberHelp",        bExternal
                ? "External numbering — enter the BP number."
                : "Internal numbering — generated on save.");
            // internal numbering: a number typed before is not kept
            if (!bExternal && !oRt.getProperty("/display") && !oRt.getProperty("/crId")) { oRt.setProperty("/bpNumber", ""); }
        },

        // ── Group hierarchy helper ───────────────────────────────────
        // A field's own main_group_group_id is set once, at the time it's
        // assigned to a sub-group, from whatever that sub-group's parent
        // was *then*. If the sub-group is later re-parented under a
        // different main group, that stored FK doesn't follow it — same
        // reasoning as BpRoleDetail.controller.js / FieldGroups.controller.js's
        // equivalent fixes. So rather than trust it, walk the *current*
        // FieldGroup tree from the field's sub_group up to find its real
        // root whenever a sub_group is present.
        _getGroupParentMap: function () {
            if (this._pGroupParents) { return this._pGroupParents; }
            var oModel = this.getOwnerComponent().getModel();
            this._pGroupParents = oModel.bindList("/FieldGroups", null, null, null, {
                $select: "group_id,parent_group_id_group_id,description,icon,sequence"
            }).requestContexts(0, Infinity).then(function (aCtx) {
                var oParentOf = {};
                aCtx.forEach(function (c) {
                    var sId = c.getProperty("group_id");
                    oParentOf[sId] = c.getProperty("parent_group_id_group_id") || null;
                    // Also fill the group metadata used for tab / section
                    // headers, so descriptions are there before rendering
                    // even if the onInit load hasn't returned yet.
                    this._mGroups[sId] = {
                        description: c.getProperty("description") || sId,
                        icon       : c.getProperty("icon") || "",
                        sequence   : c.getProperty("sequence") || 0
                    };
                }.bind(this));
                return oParentOf;
            }.bind(this)).catch(function () {
                return {}; // fall back to whatever's stored on the field if this fails
            });
            return this._pGroupParents;
        },
        _findRootGroup: function (sGroupId, oParentOf) {
            var sCurrent = sGroupId;
            var oSeen = {}; // guards against a cyclic parent reference
            while (oParentOf[sCurrent] && !oSeen[sCurrent]) {
                oSeen[sCurrent] = true;
                sCurrent = oParentOf[sCurrent];
            }
            return sCurrent;
        },

        // ── Dynamic tab generation from the selected roles' fields ───
        // aResolvedRoles: picked roles + their auto-pulled prereq roles.
        //   All of these get their fields fetched and appear in the toggle bar.
        // aPickedRoles: only what the user explicitly selected — used to
        //   mark which bar buttons are "user-picked" vs "prereq".
        _buildTabs: function (aResolvedRoles, aPickedRoles) {
            var oTabs = this.byId("cbpTabs");
            oTabs.destroyItems();

            if (!aResolvedRoles.length) {
                this._oRt.setProperty("/hasRoles", false);
                this._oRt.setProperty("/activeRole", "");
                this._aAllAssignments = [];
                this._renderRoleBar([], []);
                return;
            }
            this._oRt.setProperty("/hasRoles", true);

            var oModel = this.getOwnerComponent().getModel();
            var aRoleFilters = aResolvedRoles.map(function (k) {
                return new Filter("role_role_id", FilterOperator.EQ, k);
            });
            var oFilter = aRoleFilters.length === 1
                ? aRoleFilters[0]
                : new Filter({ filters: aRoleFilters, and: false });

            Promise.all([
                oModel.bindList("/BPRoleFields", null, [new Sorter("sequence")], [oFilter], {
                    $expand: "field($select=field_id,technical_name,description,data_type,display_type,length,min_length,source_table,search_help_code,value_table_code,value_table_source,main_group_group_id,sub_group_group_id,grid," +
                             "validation_trigger,message_type,message_text,sap_validation,sap_check_id;" +
                             "$expand=validation($select=validation_id,function_name,trigger_on,error_message,input_param_1,input_param_2,input_param_3)," +
                             "grid_columns($select=column_name,description,data_type,display_type,length,source_table,search_help_code,value_table_code,value_table_source;" +
                             "$expand=validation($select=validation_id,function_name,trigger_on,error_message,input_param_1,input_param_2,input_param_3)))",
                    $select: "role_role_id,field_field_id,field_status,sequence,read_only,default_value," +
                             "line_number,line_position,line_label,desc_display"
                }).requestContexts(0, Infinity),
                this._getGroupParentMap(),
                // key / description values maintained for Dropdown grid columns
                oModel.bindList("/GridColumnOptions", null, [new Sorter("sequence")], null, {
                    $select: "field_field_id,column_name,option_key,option_text,sequence"
                }).requestContexts(0, Infinity).catch(function () { return []; }),
                // SAP Level Validation: screen field of each input slot (Param1–Param5) per Check ID
                oModel.bindList("/SapChecks", null, null, null, {
                    $select: "check_id,param1_field_field_id,param2_field_field_id,param3_field_field_id,param4_field_field_id,param5_field_field_id"
                }).requestContexts(0, Infinity).catch(function () { return []; }),
                // Field status maintained on BP Category and Account Group — combined
                // with the role's own status to decide Required / Optional / Hidden
                oModel.bindList("/BPCategoryFields", null, null, null, {
                    $select: "category_category_id,field_field_id,field_status"
                }).requestContexts(0, Infinity).catch(function () { return []; }),
                oModel.bindList("/AccountGroupFields", null, null, null, {
                    $select: "account_group_account_group_id,field_field_id,field_status"
                }).requestContexts(0, Infinity).catch(function () { return []; }),
                // Order of the sections set on the role (BP Roles > Field Assignment)
                oModel.bindList("/BPRoleSections", null, [new Sorter("sequence")], [oFilter], {
                    $select: "role_role_id,section_id,sequence"
                }).requestContexts(0, Infinity).catch(function () { return []; }),
                // Sections deactivated for the role there: not shown
                oModel.bindList("/BPRoleInactiveSections", null, null, [oFilter], {
                    $select: "role_role_id,section_id"
                }).requestContexts(0, Infinity).catch(function () { return []; })
            ]).then(function (aResults) {
                this._mRoleSectionOrder = {};
                (aResults[6] || []).forEach(function (o) {
                    var sR = o.getProperty("role_role_id");
                    (this._mRoleSectionOrder[sR] = this._mRoleSectionOrder[sR] || []).push(o.getProperty("section_id"));
                }.bind(this));
                var mInactive = {};
                (aResults[7] || []).forEach(function (o) {
                    mInactive[o.getProperty("role_role_id") + "|" + o.getProperty("section_id")] = true;
                });
                this._mCatStatus = {};
                (aResults[4] || []).forEach(function (o) {
                    var sCat = o.getProperty("category_category_id");
                    (this._mCatStatus[sCat] = this._mCatStatus[sCat] || {})[o.getProperty("field_field_id")] = o.getProperty("field_status");
                }.bind(this));
                this._mAgStatus = {};
                (aResults[5] || []).forEach(function (o) {
                    var sAg = o.getProperty("account_group_account_group_id");
                    (this._mAgStatus[sAg] = this._mAgStatus[sAg] || {})[o.getProperty("field_field_id")] = o.getProperty("field_status");
                }.bind(this));
                this._mSapChecks = {};
                (aResults[3] || []).forEach(function (o) {
                    var sId = o.getProperty("check_id");
                    this._mSapChecks[sId] = [1, 2, 3, 4, 5].map(function (i) {
                        return { slot: i, fieldId: o.getProperty("param" + i + "_field_field_id") || "" };
                    }).filter(function (p) { return !!p.fieldId; });
                }.bind(this));
                var aCtx      = aResults[0];
                var oParentOf = aResults[1];
                var oGridOpts = {};
                (aResults[2] || []).forEach(function (o) {
                    var sK = o.getProperty("field_field_id") + "|" + o.getProperty("column_name");
                    (oGridOpts[sK] = oGridOpts[sK] || []).push({ code: o.getProperty("option_key"), text: o.getProperty("option_text") || o.getProperty("option_key") });
                });
                // role -> field_id -> its section, for _shRef (one SAP field in several sections)
                this._mRoleFieldSec = {};
                this._aAllAssignments = aCtx.map(function (c) {
                    var bGrid = c.getProperty("field/grid") === true;
                    var sSub  = c.getProperty("field/sub_group_group_id") || "";
                    // Derived from the live group tree when a sub-group is set
                    // (see _findRootGroup above); only falls back to the
                    // field's own stored FK — or "GD" as a last resort — when
                    // there's no sub-group to derive it from.
                    var sMain = sSub
                        ? this._findRootGroup(sSub, oParentOf)
                        : (c.getProperty("field/main_group_group_id") || "GD");
                    var sRoleKey = c.getProperty("role_role_id");
                    (this._mRoleFieldSec[sRoleKey] = this._mRoleFieldSec[sRoleKey] || {})[c.getProperty("field_field_id")] = sSub || sMain;
                    return {
                        role       : sRoleKey,
                        field_id   : c.getProperty("field_field_id"),
                        technicalName: c.getProperty("field/technical_name") || "",
                        description: c.getProperty("field/description") || c.getProperty("field_field_id"),
                        data_type  : c.getProperty("field/data_type") || "STRING",
                        display    : c.getProperty("field/display_type") || "INPUT",
                        length     : c.getProperty("field/length") || 0,
                        minLength  : c.getProperty("field/min_length") || 0,
                        // screen layout within the section: line (vertical order), position on the
                        // line (horizontal order), label of the line, value description beside
                        line       : c.getProperty("line_number") || 0,
                        linePos    : c.getProperty("line_position") || 0,
                        lineLabel  : c.getProperty("line_label") || "",
                        descBeside : c.getProperty("desc_display") === "BESIDE",
                        sourceTable: c.getProperty("field/source_table") || "",
                        // The Value Table linked to this field, and THAT
                        // table's own source_table (e.g. selecting the
                        // "Company Codes" Value Table resolves to T001
                        // here) — a fallback for fields configured via
                        // Value Table instead of a manually-typed Source
                        // Table override. See _fieldControl's sSource
                        // resolution and _resolveGridColumnEntitySet's
                        // mirror of this for grid columns.
                        valueTableSource: c.getProperty("field/value_table_source") || "",
                        searchHelp : c.getProperty("field/search_help_code") || "",
                        mainGroup  : sMain,
                        subGroup   : sSub,
                        // roleStatus = BP Role setting; status = effective value after
                        // BP Category / Account Group are applied (_applyConfigStatus)
                        roleStatus : c.getProperty("field_status"),
                        sectionOff : !!mInactive[sRoleKey + "|" + (sSub || sMain)],
                        status     : c.getProperty("field_status"),
                        readOnly   : c.getProperty("read_only") === true,
                        defaultVal : c.getProperty("default_value") || "",
                        sequence   : c.getProperty("sequence") || 0,
                        // Validation tab of the field: its own Trigger, Message and
                        // Message Type win over the rule's trigger / Default Message.
                        valFn      : c.getProperty("field/validation/function_name") || "",
                        valTrigger : c.getProperty("field/validation_trigger")
                                     || c.getProperty("field/validation/trigger_on") || "",
                        valMsg     : (c.getProperty("field/message_text") || "").trim()
                                     || c.getProperty("field/validation/error_message") || "",
                        valMsgType : c.getProperty("field/message_type") || "ERROR",
                        valParam1  : c.getProperty("field/validation/input_param_1") || "",
                        valParam2  : c.getProperty("field/validation/input_param_2") || "",
                        valParam3  : c.getProperty("field/validation/input_param_3") || "",
                        // SAP Level Validation: Check ID run in SAP with the values of its ref screen fields
                        sapCheckId : c.getProperty("field/sap_validation") === true ? (c.getProperty("field/sap_check_id") || "") : "",
                        // Grid-type fields (see FieldMaster.grid): the field is
                        // maintained as a mini table of columns rather than a
                        // single value — gridColumns holds that column set, and
                        // _fieldControl/_pushFieldValueEntries branch on `grid`
                        // to render/save it as such.
                        grid       : bGrid,
                        gridColumns: bGrid ? (c.getObject("field/grid_columns") || []).map(function (gc) {
                            return {
                                column_name : gc.column_name,
                                options     : oGridOpts[c.getProperty("field/field_id") + "|" + gc.column_name] || [],
                                description : gc.description || gc.column_name,
                                data_type   : gc.data_type || "STRING",
                                display_type: gc.display_type || "INPUT",
                                length      : gc.length,
                                source_table: gc.source_table || "",
                                value_table_code: gc.value_table_code || "",
                                search_help_code: gc.search_help_code || "",
                                // See valueTableSource above — same fallback,
                                // scoped to this one grid column.
                                value_table_source: gc.value_table_source || "",
                                valFn       : (gc.validation && gc.validation.function_name) || "",
                                valTrigger  : (gc.validation && gc.validation.trigger_on) || "",
                                valMsg      : (gc.validation && gc.validation.error_message) || "",
                                valParam1   : (gc.validation && gc.validation.input_param_1) || ""
                            };
                        }) : []
                    };
                }.bind(this));
                this._applyConfigStatus();
                return this._fetchPrereqFields(aResolvedRoles);
            }.bind(this)).then(function () {
                this._applyConfigStatus();   // again: now the prerequisite fields are known
                // Extend BP: a role just added is shown straight away
                var aAdded = (this._aCopyQueue || []).filter(function (k) { return aResolvedRoles.indexOf(k) >= 0; });
                if (aAdded.length) { this._oRt.setProperty("/activeRole", aAdded[0]); }
                this._setupActiveRole(aResolvedRoles);
                this._renderRoleBar(aResolvedRoles, aPickedRoles);
                // Existing BP: fill the (newly) resolved roles' fields
                // with its S/4 data before they are rendered.
                this._fillExistingRoles(aResolvedRoles);
                this._prefillExtendValues();
                this._renderTabsForActiveRole();
                // ... and offered a copy of the BP's existing extensions under it
                if (this._isExtendingBp()) { this._offerCopyForAdded(); }
            }.bind(this)).catch(function (oErr) {
                MessageBox.error("Could not load fields for the selected roles: " +
                    (oErr && oErr.message || "error"));
            });
        },

        // ── Mandatory / optional / hidden: derived from configuration ──
        // A field's effective status combines the status maintained on
        //   - the BP Role (BP Roles > fields)          — always present
        //   - the BP Category chosen on the request    — if the field is listed there
        //   - the Account Group chosen on the request  — if the field is listed there
        // with SAP's field-grouping priority: Hidden (SUPPRESS) > Required > Optional.
        // So a field is mandatory when any of them requires it and none hides it.
        _combineStatus: function (aStatuses) {
            var a = aStatuses.filter(Boolean);
            if (a.indexOf("SUPPRESS") >= 0) { return "SUPPRESS"; }
            if (a.indexOf("REQUIRED") >= 0) { return "REQUIRED"; }
            return "OPTIONAL";
        },

        // Recomputes a.status of every loaded field assignment from the current
        // BP Category / Account Group. Returns true when anything changed.
        _applyConfigStatus: function () {
            var mCat = (this._mCatStatus || {})[this._oRt.getProperty("/categoryId")] || {};
            var mByRole = {};
            var bChanged = false;
            (this._aAllAssignments || []).forEach(function (a) {
                var mAg = mByRole[a.role] || (mByRole[a.role] = this._agStatusFor(a.role));
                // a field listed on the grouping takes the grouping's status instead of
                // the role's; the BP Category's status still applies on top
                var sBase = mAg[a.field_id] || a.roleStatus;
                var sNew = this._isSectionHidden(a) ? "SUPPRESS"
                    : this._combineStatus([sBase, mCat[a.field_id]]);
                if (sNew !== a.status) { a.status = sNew; bChanged = true; }
            }.bind(this));
            return bChanged;
        },

        // The field statuses of the grouping that apply to one BP role
        // ({ field_id: status }). The request's grouping is of type BP and names a
        // Customer Account Group and / or a Vendor Account Group:
        //   - customer role (scope CUSTOMER): the fields of the Customer grouping of
        //     that customer account group
        //   - vendor role (scope VENDOR): the fields of the Vendor grouping of that
        //     vendor account group
        //   - a role for both (scope BOTH or none): the BP grouping's own fields
        // When the account group or its grouping is missing, the BP grouping's own
        // fields apply. A request on an older Customer / Vendor grouping uses that
        // grouping's fields for every role, as before.
        _agStatusFor: function (sRole) {
            var mAll = this._mAgStatus || {};
            var sSel = this._oRt.getProperty("/bpAgId");
            var oSel = sSel && (this._mAccountGroups || {})[sSel];
            if (!oSel) { return {}; }
            var mOwn = mAll[sSel] || {};
            if (oSel.type !== "BP") { return mOwn; }
            var sScope = ((this._mRoleMeta || {})[sRole] || {}).account_scope || "";
            if (sScope !== "CUSTOMER" && sScope !== "VENDOR") { return mOwn; }
            var sCode = sScope === "CUSTOMER" ? oSel.customer_account_group : oSel.vendor_account_group;
            if (!sCode) { return mOwn; }
            var mGroups = this._mAccountGroups || {};
            var sSide = Object.keys(mGroups).filter(function (sId) {
                var o = mGroups[sId];
                return o.type === sScope && (o.technical_name || "").toUpperCase() === sCode.toUpperCase();
            })[0];
            return sSide ? (mAll[sSide] || {}) : mOwn;
        },

        // Field of a section deactivated for the role (BP Roles > Field Assignment). A
        // prerequisite field is still asked for; a saved request (display mode) still
        // shows the values it holds.
        _isSectionHidden: function (a) {
            if (!a.sectionOff) { return false; }
            if ((this._mRolePrereqFields[a.role] || []).some(function (f) { return f.field_id === a.field_id; })) { return false; }
            var v = ((this.getView().getModel("form").getProperty("/values") || {})[a.role] || {})[a.field_id];
            return !(this._bDisplay && (Array.isArray(v) ? this._gridDataRows(v).length : v));
        },

        // Category / Account Group changed after the fields were rendered:
        // re-derive the statuses and redraw (entered values are kept).
        _refreshConfigStatus: function () {
            if (!(this._aAllAssignments || []).length || !this._oRt.getProperty("/activeRole")) { return; }
            if (this._applyConfigStatus()) { this._renderTabsForActiveRole(); }
        },

        // Default the active role to a "general" (account_scope = BOTH) role when
        // one is present among the resolved roles, else the first one — mirroring
        // the wireframe. If the current active role is still in the resolved set
        // (e.g. roles changed but this one stayed selected), keep it as-is.
        _setupActiveRole: function (aRoleKeys) {
            var sCurrent = this._oRt.getProperty("/activeRole");
            if (sCurrent && aRoleKeys.indexOf(sCurrent) >= 0) { return; }

            // approval: open on the first role the approver may change
            var sEditable = aRoleKeys.filter(function (k) { return !this._isLockedRole(k); }.bind(this))[0];
            if (this._bDisplay && sEditable) {
                this._oRt.setProperty("/activeRole", sEditable);
                return;
            }

            var sGeneral = "";
            for (var i = 0; i < aRoleKeys.length; i++) {
                var oMeta = this._mRoleMeta[aRoleKeys[i]];
                if (oMeta && oMeta.account_scope === "BOTH") { sGeneral = aRoleKeys[i]; break; }
            }
            this._oRt.setProperty("/activeRole", sGeneral || aRoleKeys[0]);
        },

        // Fetch the prerequisite *fields* for every involved role and store them
        // in this._mRolePrereqFields[roleId] = [ plain-object per field ].
        // These are the fields the user must complete before the main tabs unlock.
        _fetchPrereqFields: function (aRoles) {
            if (!aRoles.length) {
                this._mRolePrereqFields = {};
                return Promise.resolve();
            }
            var oModel = this.getOwnerComponent().getModel();
            var aFilters = aRoles.map(function (k) {
                return new Filter("role_role_id", FilterOperator.EQ, k);
            });
            var oFilter = aFilters.length === 1
                ? aFilters[0]
                : new Filter({ filters: aFilters, and: false });

            return oModel.bindList("/BPRolePrereqFields", null,
                [new Sorter("sequence")], [oFilter], {
                    $expand: "field($select=field_id,technical_name,description,data_type,display_type,length,min_length,source_table,search_help_code,value_table_source)",
                    $select: "role_role_id,field_field_id,sequence"
                }
            ).requestContexts(0, 200).then(function (aCtx) {
                this._mRolePrereqFields = {};
                aCtx.forEach(function (c) {
                    var sRole = c.getProperty("role_role_id");
                    if (!this._mRolePrereqFields[sRole]) {
                        this._mRolePrereqFields[sRole] = [];
                    }
                    this._mRolePrereqFields[sRole].push({
                        role       : sRole,
                        field_id   : c.getProperty("field_field_id"),
                        technicalName: c.getProperty("field/technical_name") || "",
                        description: c.getProperty("field/description") || c.getProperty("field_field_id"),
                        data_type  : c.getProperty("field/data_type") || "STRING",
                        display    : c.getProperty("field/display_type") || "INPUT",
                        sourceTable: c.getProperty("field/source_table") || "",
                        // its Search Help: the list it is picked from (not the built-in lookup)
                        valueTableSource: c.getProperty("field/value_table_source") || "",
                        searchHelp : c.getProperty("field/search_help_code") || "",
                        length     : c.getProperty("field/length") || 0,
                        minLength  : c.getProperty("field/min_length") || 0,
                        status     : "REQUIRED",   // prereq fields are always required
                        readOnly   : false,
                        defaultVal : "",
                        sequence   : c.getProperty("sequence") || 0,
                        valFn: "", valTrigger: "", valMsg: "", valParam1: "", valParam2: ""
                    });
                }.bind(this));
            }.bind(this)).catch(function () {
                // Non-fatal: if the prereq endpoint fails, just proceed without gating
                this._mRolePrereqFields = {};
            }.bind(this));
        },

        // Role toggle bar — one button per resolved role (picked + auto-pulled prereqs).
        // Wireframe rule: hide the bar entirely when there is only one resolved role
        // (no need to switch). Auto-pulled prereq roles get a "prereq" visual tag.
        _renderRoleBar: function (aResolvedRoles, aPickedRoles) {
            var oBar    = this.byId("cbpRoleBar");
            var oLabel  = this.byId("cbpRoleBarLabel");
            oBar.destroyItems();

            // Hide bar if 0 or 1 resolved roles — nothing to switch between
            var bVisible = aResolvedRoles.length > 1;
            oBar.setVisible(bVisible);
            if (oLabel) { oLabel.setVisible(bVisible); }

            if (!bVisible) { return; }

            aResolvedRoles.forEach(function (k) {
                var oMeta    = this._mRoleMeta[k] || {};
                var bIsPrereq = aPickedRoles.indexOf(k) < 0;   // in resolved but not picked → auto-pulled
                // approval: the roles the approver may change and the ones only shown
                var bApproval = this._bDisplay && (this._aEditRoles || []).length > 0;
                var bLocked = this._isLockedRole(k);
                oBar.addItem(new SegmentedButtonItem({
                    key : k,
                    icon: bApproval ? (bLocked ? "sap-icon://show" : "sap-icon://edit") : undefined,
                    tooltip: bApproval ? (bLocked ? "View only" : "You can change this role") : undefined,
                    text: k + " \u2014 " + (oMeta.description || k) + (bIsPrereq ? " (prereq)" : "") +
                        (bApproval && bLocked ? " (view only)" : "")
                }));
            }.bind(this));
            oBar.setSelectedKey(this._oRt.getProperty("/activeRole"));
        },

        onActiveRoleChange: function (oEvent) {
            var sKey = oEvent.getParameter("key");
            this._oRt.setProperty("/activeRole", sKey);
            this._renderTabsForActiveRole();
        },

        _renderTabsForActiveRole: function () {
            var oTabs = this.byId("cbpTabs");
            oTabs.destroyItems();

            var sActive = this._oRt.getProperty("/activeRole");
            // Each role in the bar shows only its OWN assigned fields.
            // Prerequisite roles appear as separate tabs in the role bar —
            // switching to BUP001 shows BUP001's fields, not FLCU01's fields.
            var aCtx = this._aAllAssignments.filter(function (a) {
                return a.role === sActive;
            });

            // 1) Keep the strongest status per field (within one role each
            // field appears at most once, so this is mostly a pass-through).
            // Exclude prereq fields — they are already shown in the Prerequisites
            // tab above, so they must not also appear in the main group tabs.
            var aPrereqFieldIds = (this._mRolePrereqFields[sActive] || [])
                .reduce(function (o, f) { o[f.field_id] = true; return o; }, {});

            var mFields = {};
            aCtx.forEach(function (f) {
                if (f.status === "SUPPRESS") { return; }
                if (aPrereqFieldIds[f.field_id]) { return; }  // already in Prerequisites tab
                var oExisting = mFields[f.field_id];
                if (oExisting && STATUS_RANK[oExisting.status] >= STATUS_RANK[f.status]) { return; }
                mFields[f.field_id] = f;
            });

            // 2) Group by main group, then sub group.
            var mMain = {};
            Object.keys(mFields).forEach(function (sFid) {
                var f = mFields[sFid];
                (mMain[f.mainGroup] = mMain[f.mainGroup] || []).push(f);
            });

            // 3) Seed the form value model — preserve any values the user has already
            //    entered (for this role, and for every other role) when switching
            //    role tabs; start new fields blank.
            //    default_value on the field assignment is stored as metadata only;
            //    it is NOT auto-populated here so nothing appears pre-filled without
            //    user action. To apply a default the admin should set it explicitly.
            //
            //    IMPORTANT: values are namespaced per role —
            //    form>/values/{roleId}/{field_id} — so this only seeds the active
            //    role's slice and never touches other roles' already-entered data.
            //
            //    NOTE: getProperty("/values") returns a reference to the model's
            //    live internal object, not a copy. Mutating that reference in
            //    place and passing the SAME reference back into setProperty can
            //    cause UI5 to miss the change (no new object identity to diff
            //    against), so bindings for the field controls just rendered for
            //    this role may not refresh — which looks like "switching roles
            //    doesn't pick up entered values" or only the first role's tab
            //    ever rendering correctly. Building a fresh shallow clone here
            //    guarantees setProperty always sees a new object and propagates
            //    the update to every bound control.
            //
            //    CRITICAL: mFields only contains the MAIN-TAB fields for this
            //    role (prerequisite fields are deliberately excluded — see the
            //    aPrereqFieldIds filter above, since they're rendered in their
            //    own Prerequisites tab instead). If this role's existing value
            //    bucket is replaced outright with only the main-tab keys, any
            //    already-typed prerequisite value (e.g. Company Code) is wiped
            //    out every time this function runs — which happens on every
            //    role-tab switch. So we start from a clone of the EXISTING
            //    bucket (which preserves prereq + main-tab values already
            //    there) and only reset/seed the specific main-tab keys that
            //    belong on this render pass, leaving everything else intact.
            var oFormModel  = this.getView().getModel("form");
            var mAllValues  = Object.assign({}, oFormModel.getProperty("/values") || {});
            var mExisting   = mAllValues[sActive] || {};
            var mRoleValues = Object.assign({}, mExisting);
            Object.keys(mFields).forEach(function (sFid) {
                if (mExisting[sFid] !== undefined) {
                    mRoleValues[sFid] = mExisting[sFid];
                } else {
                    mRoleValues[sFid] = mFields[sFid].grid ? [] : "";
                }
            });
            mAllValues[sActive] = mRoleValues;
            oFormModel.setProperty("/values", mAllValues);

            // 4) Main groups (tabs) and their sub groups in the order set on the role
            //    (BP Roles > Field Assignment), else by the groups' configured sequence.
            var mGroupSeq = {}, mSecIdx = {}, aMainIds = [];
            Object.keys(this._mGroups).forEach(function (k) { mGroupSeq[k] = this._mGroups[k].sequence; }.bind(this));
            SectionOrder.sort(aCtx.map(function (f) {
                return { section: f.subGroup || f.mainGroup, main: f.mainGroup, sequence: f.sequence };
            }), (this._mRoleSectionOrder || {})[sActive], mGroupSeq).forEach(function (s, i) {
                mSecIdx[s.id] = i;
                if (mMain[s.main] && aMainIds.indexOf(s.main) === -1) { aMainIds.push(s.main); }
            });

            var iTotal = 0;
            this._aMainTabItems = [];     // reset for this render pass

            // ── Prerequisites tab (always first, when the role has prereq fields) ──
            var aPrereqFields = this._mRolePrereqFields[sActive] || [];
            if (aPrereqFields.length) {
                var sMode       = this._oRt.getProperty("/mode");
                var oBpData     = this._oRt.getProperty("/extendBpData");
                var bExtend     = sMode === "EXTEND" && !!oBpData;
                var oPrereqForm = this._buildPrereqForm(sActive, aPrereqFields, bExtend);

                var oPrereqBanner = new sap.m.MessageStrip({
                    text     : this._oRt.getProperty("/roleInstanceMode/" + sActive) === "extend"
                        ? "The prerequisite fields are filled from the copied combination. Change them to extend the role to a new one."
                        : this._oRt.getProperty("/flow") === "CHANGE"
                        ? "The prerequisite fields show which data of the role you are changing. They cannot be changed here."
                        : "Fill in the prerequisite fields below — the data tabs unlock once all are completed.",
                    type     : "Information",
                    showIcon : true
                });
                oPrereqBanner.addStyleClass("sapUiSmallMarginBottom");

                var oPrereqVBox = new VBox({ items: this._bDisplay ? [] : [oPrereqBanner] });

                if (bExtend) {
                    // In EXTEND mode, show the existing-instances strip above the form.
                    // The strip is built asynchronously after the tab renders.
                    var oExtStrip = new Panel({
                        id      : "idExtStrip_" + sActive,
                        visible : false,
                        content : []
                    });
                    oExtStrip.addStyleClass("sapUiSmallMarginBottom");
                    oPrereqVBox.addItem(oExtStrip);

                    // Async: load instances and populate the strip
                    this._loadAndRenderExtStrip(sActive, oExtStrip, aPrereqFields, oPrereqForm);
                }

                // Extend BP: copy the data of one of the BP's existing extensions under
                // this role; shown bottom right once it is known there are any
                var oCopyBtn = this._oCopyFromExistingBtn = new Button({
                    text : "Copy from existing",
                    type : "Transparent",
                    icon : "sap-icon://copy",
                    press: this._openCopyFromExisting.bind(this, sActive, null)
                });
                var oCopyBar = new HBox({ justifyContent: "End", visible: false, items: [oCopyBtn] })
                    .addStyleClass("sapUiSmallMarginEnd sapUiTinyMarginBottom");

                oPrereqVBox.addItem(new Panel({
                    headerText  : "Required before proceeding (" + aPrereqFields.length +
                                  " field" + (aPrereqFields.length > 1 ? "s" : "") + ")",
                    expandable  : false,
                    expanded    : true,
                    content     : [oPrereqForm, oCopyBar]
                }).addStyleClass("sapUiNoContentPadding"));

                oTabs.addItem(new IconTabFilter({
                    key    : "__prereqs",
                    text   : "Prerequisites",
                    content: [oPrereqVBox]
                }));
            }

            aMainIds.forEach(function (sMain) {
                var oGrpMeta = this._mGroups[sMain] || {};
                var aFields  = mMain[sMain].sort(function (a, b) { return a.sequence - b.sequence; });
                iTotal += aFields.length;

                var aBuckets   = [];
                var mBucketIdx = {};
                aFields.forEach(function (f) {
                    var sKey = f.subGroup || f.mainGroup;
                    if (mBucketIdx[sKey] === undefined) {
                        mBucketIdx[sKey] = aBuckets.length;
                        aBuckets.push({ key: sKey, fields: [] });
                    }
                    aBuckets[mBucketIdx[sKey]].fields.push(f);
                });
                aBuckets.sort(function (a, b) { return mSecIdx[a.key] - mSecIdx[b.key]; });

                var oTabContent = new VBox();
                aBuckets.forEach(function (oBucket, iIdx) {
                    // A grid field's actual table needs the full row width
                    // (not the ~60% "value" column SimpleForm gives a normal
                    // field) so it renders as its own full-width section
                    // below the form. But its LABEL still gets a row INSIDE
                    // the form, same as every normal field — that's what
                    // guarantees it lines up with them (e.g. "Validity End
                    // of a BP Address") exactly, since it's going through the
                    // identical layout mechanism rather than an approximation
                    // of its spacing.
                    var aNormalFields = oBucket.fields.filter(function (f) { return !f.grid; });
                    var aGridFields   = oBucket.fields.filter(function (f) { return f.grid; });

                    var oPanelContent = new VBox();

                    if (aNormalFields.length) {
                        // a plain grid, not a SimpleForm: a form floats its labels to the
                        // right of the label column, leaving an empty block in front of them
                        var oGrid = new Grid({ hSpacing: 1, vSpacing: 0, defaultSpan: "XL12 L12 M12 S12" });
                        oGrid.addStyleClass("sapUiTinyMarginBeginEnd mdmLayoutGrid");
                        this._addLayoutRows(oGrid, aNormalFields);
                        oPanelContent.addItem(oGrid);
                    }

                    aGridFields.forEach(function (f) {
                        oPanelContent.addItem(this._buildGridFieldSection(f));
                    }.bind(this));

                    var oSubMeta = this._mGroups[oBucket.key] || {};
                    var sSubTitle = oSubMeta.description || oBucket.key;
                    var oSubTitle = new sap.m.Title({ text: sSubTitle, level: "H5" });
                    oSubTitle.addStyleClass("mdmSubSectionTitle");
                    var oSubBox = new sap.m.VBox({ items: [oSubTitle, oPanelContent] });
                    oSubBox.addStyleClass("mdmSubSectionBox");
                    oTabContent.addItem(oSubBox);
                }.bind(this));

                var oTab = new IconTabFilter({
                    key: sMain, text: oGrpMeta.description || sMain.replace(/_/g, " "),
                    tooltip: oGrpMeta.description || sMain.replace(/_/g, " "),
                    
                    content: [oTabContent]
                });
                this._aMainTabItems.push(oTab);
                oTabs.addItem(oTab);
            }.bind(this));

            this._oRt.setProperty("/preqDisp", iTotal + " field" + (iTotal !== 1 ? "s" : ""));

            var oAttsTab = this._buildAttachmentsTab();
            this._aMainTabItems.push(oAttsTab);
            oTabs.addItem(oAttsTab);

            // Gate main tabs on first render — unlock immediately if all prereqs
            // are already filled (e.g. user switched roles and came back).
            this._checkAndGateTabs();
            // Extend BP: a role that is opened (added, or switched to in the role bar)
            // starts on its Prerequisites tab, where the new combination is entered
            if (this._isExtendingBp() && aPrereqFields.length &&
                    (this._sTabsRenderedFor !== sActive || this._bShowPrereqs)) {
                oTabs.setSelectedKey("__prereqs");
            }
            this._bShowPrereqs = false;
            this._sTabsRenderedFor = sActive;
            this._lockForDisplay(oTabs);
        },

        // ── Screen layout of a section (BP Roles > Field Assignment) ──
        // Within a section, Line Number is the vertical order and Position the
        // horizontal order: fields with the same line share one form row and one label
        // (the Line Label, else the field labels joined with " / "). When fields of one
        // line have different Line Labels, each label is shown in front of its own field
        // (a field without one follows the field before it). Fields without a
        // line follow, one per row, by sequence. A field on a line
        // gets a width that follows its length; Description Position "Beside" shows the
        // description of the selected value next to the input.
        // oGrid (sap.ui.layout.Grid): each line starts a new row with its label in 3 of
        // 12 cells (XL/L/M), left-aligned; the fields share the other 9. On a phone (S)
        // the label and every field take a full row. The css (Consistency.css, mdmLw* /
        // mdmC*) narrows the label column to the longest label of the section and gives
        // the fields the rest in the same proportions.
        _addLayoutRows: function (oGrid, aFields) {
            var FIELD_CELLS = 9, DESC_CELLS = 3;
            var aSorted = aFields.slice().sort(function (a, b) {
                if (!!a.line !== !!b.line) { return a.line ? -1 : 1; }        // fields on a line first
                return (a.line - b.line) || (a.linePos - b.linePos) || (a.sequence - b.sequence);
            });
            var aLines = [];
            aSorted.forEach(function (f) {
                var oLast = aLines[aLines.length - 1];
                if (f.line && oLast && oLast.line === f.line) { oLast.fields.push(f); return; }
                aLines.push({ line: f.line, fields: [f] });
            });

            // cells a field asks for: from its length (1-6 characters: 2 cells … 50+: all 9)
            var cellsOf = function (f, bSized, bMulti) {
                if (!bSized || !f.length) { return bMulti && !f.descBeside ? 3 : FIELD_CELLS; }
                var iCells = Math.max(2, Math.min(FIELD_CELLS, Math.ceil(f.length / 6) + 1));
                // On multi-field lines without description: use minimal cells based on field length
                if (bMulti && !f.descBeside) {
                    iCells = f.length <= 5 ? 2 : f.length <= 15 ? 3 : f.length <= 30 ? 4 : 5;
                }
                return iCells;
            };

            // width of the label column in rem: the longest label, 5 to 12 (longer ones wrap)
            var iLabelRem = 5;
            var oMeasure  = document.createElement("canvas").getContext("2d");
            oMeasure.font = "12px '72', Arial, sans-serif";

            aLines.forEach(function (oLine) {
                var aF = oLine.fields;
                var bSized = aF.length > 1 || !!aF[0].line;
                var aLabels = aF.map(function (f) { return f.lineLabel; }).filter(Boolean);
                var bOwnLabels = aLabels.some(function (s) { return s !== aLabels[0]; });
                // Use only the line label maintained at BP role level; empty = no label
                var sLabel = (aF.length === 1) ? (aF[0].lineLabel || "")
                    : (aLabels[0] || aF.map(function (f) { return f.lineLabel || ""; }).filter(Boolean).join(" / "));
                var fnRequired = function (f) { return f.status === "REQUIRED"; };
                // the fields a label stands for: own labels = up to the next labelled field
                var fnLabelled = function (i) {
                    var iEnd = i + 1;
                    while (iEnd < aF.length && !(bOwnLabels && aF[iEnd].lineLabel)) { iEnd++; }
                    return aF.slice(i, iEnd);
                };
                var oLabel = new Label({
                    text: sLabel || "\u00a0",
                    showColon: !!sLabel,
                    wrapping: true,
                    required: sLabel ? fnLabelled(0).some(fnRequired) : false,
                    layoutData: new GridData({ span: "XL3 L3 M3 S12", linebreak: true })
                });
                if (!sLabel) { oLabel.addStyleClass("mdmEmptyLabel"); }
                // + colon, required star and the space to the first field
                iLabelRem = Math.max(iLabelRem, Math.min(12, Math.ceil((oMeasure.measureText(sLabel).width * 1.05 + 22) / 16)));
                oLabel.addStyleClass("mdmLayoutLabel");   // in line with the input text
                oGrid.addContent(oLabel);

                // Mark fields on multi-field lines
                if (aF.length > 1) { aF.forEach(function (f) { f._multiLine = true; }); }
                // the controls of the line, with the cells each asks for
                var aParts = [];
                aF.forEach(function (f, i) {
                    var oCtrl = this._fieldControl(f);
                    if (bOwnLabels && i && f.lineLabel) {
                        var oOwn = new Label({
                            text: f.lineLabel, showColon: true, wrapping: true, labelFor: oCtrl,
                            required: fnLabelled(i).some(fnRequired)
                        });
                        oOwn.addStyleClass("mdmLayoutOwnLabel");
                        // about 16 characters fit in one cell
                        aParts.push({ ctrl: oOwn, label: true, cells: Math.min(3, Math.ceil((f.lineLabel.length + 2) / 16)) });
                    }
                    if (aF.length > 1 && oCtrl.setTooltip && !oCtrl.getTooltip()) { oCtrl.setTooltip(f.description); }
                    var oDesc = f.descBeside && this._descBesideText(f);
                    if (oDesc) {
                        // Description Position "Beside": the description right after the input,
                        // in the same cells (the input is only as wide as its length)
                        var oPair = new sap.m.HBox({ alignItems: "Center", renderType: "Bare", items: [oCtrl, oDesc] });
                        oPair.addStyleClass("mdmDescBeside");
                        aParts.push({ ctrl: oPair, cells: cellsOf(f, bSized, aF.length > 1) + DESC_CELLS, desc: true });
                    } else {
                        aParts.push({ ctrl: oCtrl, cells: cellsOf(f, bSized, aF.length > 1) });
                    }
                }.bind(this));

                // more than fits: the labels keep their width (1 cell each if there is no
                // room for that), the other parts shrink in proportion (at least 1 cell each)
                var fnSum = function (a) { return a.reduce(function (n, p) { return n + p.cells; }, 0); };
                var aOwn  = aParts.filter(function (p) { return p.label; });
                var aRest = aParts.filter(function (p) { return !p.label; });
                if (FIELD_CELLS - fnSum(aOwn) < aRest.length * 2) { aOwn.forEach(function (p) { p.cells = 1; }); }
                var iRoom = Math.max(aRest.length, FIELD_CELLS - fnSum(aOwn));
                var iSum  = fnSum(aRest);
                if (iSum > iRoom) {
                    var iUsed = 0;
                    aRest.forEach(function (p, i) {
                        var iLeft = iRoom - iUsed - (aRest.length - 1 - i);
                        p.cells = i === aRest.length - 1 ? Math.max(1, iRoom - iUsed)
                            : Math.max(1, Math.min(iLeft, Math.floor(p.cells * iRoom / iSum)));
                        iUsed += p.cells;
                    });
                }
                // Multi-field line with no own labels and no desc beside: wrap in HBox for tight layout
                var bTightLine = aF.length > 1 && !bOwnLabels && !aParts.some(function (p) { return p.desc; });
                if (bTightLine) {
                    var oHBox = new sap.m.HBox({ alignItems: "Center" });
                    aParts.forEach(function (p) {
                        if (!p.label) { oHBox.addItem(p.ctrl); }
                    });
                    oHBox.addStyleClass("mdmTightFields");
                    var iTotalCells = aParts.reduce(function (n, p) { return n + (p.label ? 0 : p.cells); }, 0);
                    iTotalCells = Math.min(FIELD_CELLS, Math.max(iTotalCells, aF.length * 2));
                    oHBox.setLayoutData(new GridData({
                        span: "XL" + iTotalCells + " L" + iTotalCells + " M" + iTotalCells + " S12"
                    }));
                    oGrid.addContent(oHBox);
                } else {
                    aParts.forEach(function (p) {
                        p.ctrl.setLayoutData(new GridData({
                            span: "XL" + p.cells + " L" + p.cells + " M" + p.cells + " S12"
                        }));
                        p.ctrl.addStyleClass("mdmLayoutField mdmC" + p.cells);
                        oGrid.addContent(p.ctrl);
                    });
                }
            }.bind(this));
            oGrid.addStyleClass("mdmLw" + iLabelRem);
        },

        // Text with the description of the value selected in a Dropdown / Search Help
        // field (from its value list), for Description Position "Beside"; null for a
        // field without a value list.
        _descBesideText: function (f) {
            var sSet = this._mFieldEntitySet && this._mFieldEntitySet[f.field_id];
            if (!sSet) { return null; }
            var fnDesc = function (sValue) {
                var aVals = (this._mValueListCache || {})[sSet] || [];
                var sCode = String(sValue || "").trim().toUpperCase();
                var o = sCode && aVals.find(function (v) { return String(v.code).toUpperCase() === sCode; });
                if (!o) { return ""; }
                var iDash = String(o.text || "").indexOf(" — ");
                return o.desc || (iDash > 0 ? o.text.slice(iDash + 3) : "");
            }.bind(this);
            // follows the field's value; rt>/valueListTick re-runs it once the value list has loaded
            var oText = new Text({
                wrapping: false,
                text: {
                    parts: [{ path: "form>/values/" + f.role + "/" + f.field_id }, { path: "rt>/valueListTick" }],
                    formatter: fnDesc
                },
                tooltip: {
                    parts: [{ path: "form>/values/" + f.role + "/" + f.field_id }, { path: "rt>/valueListTick" }],
                    formatter: fnDesc
                }
            });
            oText.addStyleClass("mdmLayoutDesc");
            this._loadValueList(sSet).then(function () {
                this._oRt.setProperty("/valueListTick", (this._oRt.getProperty("/valueListTick") || 0) + 1);
            }.bind(this)).catch(function () {});
            return oText;
        },

        // Build the prerequisite SimpleForm with liveChange gating.
        // In extend+edit mode, prereq fields are rendered read-only (locked).
        _buildPrereqForm: function (sRoleId, aPrereqFields, bExtend) {
            var oForm = new SimpleForm({
                editable: true,
                layout: "ResponsiveGridLayout",
                labelSpanXL: 3, labelSpanL: 3, labelSpanM: 3, labelSpanS: 12,
                columnsXL: 2, columnsL: 2, columnsM: 1
            });
            aPrereqFields.forEach(function (f) {
                // In EXTEND + edit mode, prereq fields are locked (they identify the instance)
                var bLocked = bExtend
                    && this._oRt.getProperty("/roleInstanceMode/" + sRoleId) === "edit"
                    && typeof this._oRt.getProperty("/roleInstance/" + sRoleId) === "number";
                var fClone  = Object.assign({}, f, { readOnly: bLocked });
                oForm.addContent(new Label({ text: f.description, required: !bLocked }));
                var oCtrl = this._fieldControl(fClone);
                if (!bLocked) {
                    var fnCheck = function () { setTimeout(this._checkAndGateTabs.bind(this), 0); }.bind(this);
                    if (oCtrl.attachChange)     { oCtrl.attachChange(fnCheck); }
                    if (oCtrl.attachLiveChange) { oCtrl.attachLiveChange(fnCheck); }
                }
                oForm.addContent(oCtrl);
            }.bind(this));
            return oForm;
        },

        // In EXTEND mode: fetch existing instances for the active role, then
        // populate the ext-strip panel above the prereq form.
        _loadAndRenderExtStrip: function (sRoleId, oStripPanel, aPrereqFields, oPrereqForm) {
            var oBpData = this._oRt.getProperty("/extendBpData");
            if (!oBpData || !oBpData.bp_number) return;

            this._fetchRoleInstances(sRoleId)
                .then(function (aInst) {
                    if (oStripPanel.isDestroyed()) { return; }   // role switched meanwhile
                    this._mRoleInstances = this._mRoleInstances || {};
                    this._mRoleInstances[sRoleId] = aInst;

                    // If no instances → this is a new combination; default to "new"
                    if (!aInst.length) {
                        this._oRt.setProperty("/roleInstance/" + sRoleId, "new");
                        if (this._oRt.getProperty("/flow") === "CHANGE") {
                            oStripPanel.destroyContent();
                            oStripPanel.addContent(new sap.m.MessageStrip({
                                type: "Warning", showIcon: true,
                                text: "BP " + oBpData.bp_number + " has no company code / sales area / purchasing organization " +
                                    "for role " + sRoleId + " yet. Adding one extends the BP: use Extend BP."
                            }).addStyleClass("sapUiSmallMargin"));
                            oStripPanel.setVisible(true);
                        }
                        return;
                    }
                    // The BP's data is filled in completely: the first combination
                    // it has opens for editing (another one can be chosen under
                    // "Show extensions"). Not for a reloaded draft, whose own
                    // values must stay.
                    var vSel = this._oRt.getProperty("/roleInstance/" + sRoleId);
                    if (this._isExtendingBp()) {
                        // Extend BP: the user fills the prerequisites, or copies an existing extension
                        if (vSel === undefined) { this._oRt.setProperty("/roleInstance/" + sRoleId, "new"); }
                        // no strip here: only the Copy from existing button under the prerequisite fields
                        var oBtn = this._oCopyFromExistingBtn;
                        if (oBtn && !oBtn.isDestroyed() && this._oRt.getProperty("/activeRole") === sRoleId) {
                            oBtn.setText("Copy from existing (" + aInst.length + ")");
                            oBtn.getParent().setVisible(true);
                        }
                        this._fnExtStatus = null;
                        return;
                    } else if (vSel === undefined && !this._oRt.getProperty("/crId")) {
                        this._bQuietPick = true;
                        this._pickRoleInstance(sRoleId, aInst[0].instance_no, "edit", aInst, aPrereqFields, oPrereqForm, oStripPanel);
                        this._bQuietPick = false;
                        return;
                    }
                    // reloaded change request: lock the prerequisite fields again
                    if (vSel === undefined && this._oRt.getProperty("/flow") === "CHANGE") {
                        this._lockSavedCombination(sRoleId, aInst, aPrereqFields, oPrereqForm);
                    }
                    // Show the strip
                    this._renderExtStrip(sRoleId, aInst, oStripPanel, aPrereqFields, oPrereqForm);
                }.bind(this))
                .catch(function () {
                    // Non-fatal — just treat as a new combination
                    this._oRt.setProperty("/roleInstance/" + sRoleId, "new");
                }.bind(this));
        },

        // Render the strip that shows how many existing combinations the BP already
        // has for this role. Change BP with several of them: a "Show extensions" button to
        // choose another one (Extend BP chooses in the popup after the search).
        _renderExtStrip: function (sRoleId, aInstances, oStripPanel, aPrereqFields, oPrereqForm) {
            var oRt      = this._oRt;
            var iCount   = aInstances.length;
            var sMeta    = oRt.getProperty("/mRoleMeta/" + sRoleId) || {};
            var sRoleDesc = (this._mRoleMeta[sRoleId] || {}).description || sRoleId;
            var iSel     = oRt.getProperty("/roleInstance/" + sRoleId);
            var sInstMode= oRt.getProperty("/roleInstanceMode/" + sRoleId) || "edit";

            var bChoose  = oRt.getProperty("/flow") === "CHANGE" && iCount > 1;

            var sStatus;
            if (iSel === "new") {
                sStatus = "Creating a new combination. " + iCount + " existing combination(s) on this BP.";
            } else if (typeof iSel === "number" && sInstMode === "extend") {
                sStatus = this._extendStatus(sRoleId, aInstances, iSel);
            } else if (typeof iSel === "number" && sInstMode === "edit") {
                var oInst = aInstances.find(function (i) { return i.instance_no === iSel; });
                sStatus = "Editing existing combination: " + ((oInst && oInst.key_label) || "—");
            } else {
                sStatus = iCount + " existing combination(s) for this BP and role." + (bChoose ? " Choose one under Show extensions." : "");
            }
            if (bChoose && typeof iSel === "number") { sStatus += ". Choose another one under Show extensions."; }

            var oStatus = new Text({ text: sStatus });
            // follows the prerequisite fields while they are changed (_checkAndGateTabs)
            this._fnExtStatus = sInstMode === "extend" && typeof iSel === "number" ? function () {
                if (!oStatus.isDestroyed()) { oStatus.setText(this._extendStatus(sRoleId, aInstances, iSel)); }
            }.bind(this) : null;

            oStripPanel.destroyContent();
            oStripPanel.addContent(new HBox({
                alignItems: "Center",
                items: [
                    new CoreIcon({ src: "sap-icon://detail-view", size: "1rem",
                        color: "var(--sapInformativeColor)" }).addStyleClass("sapUiSmallMarginEnd"),
                    new VBox({ items: [
                        new sap.m.Title({ text: sRoleId + " — " + sRoleDesc, level: "H6" }),
                        oStatus
                    ]}),
                    new sap.m.ToolbarSpacer({ visible: bChoose }),
                    new Button({
                        visible: bChoose,
                        text : "Show extensions (" + iCount + ")",
                        type : "Transparent",
                        icon : "sap-icon://list",
                        press: function () {
                            this._openRoleInstancesDialog(sRoleId, aInstances, aPrereqFields, oPrereqForm, oStripPanel);
                        }.bind(this)
                    })
                ]
            }).addStyleClass("sapUiSmallMarginBeginEnd sapUiSmallMarginTopBottom"));

            oStripPanel.setVisible(true);
        },

        _extendStatus: function (sRoleId, aInstances, iInstNo) {
            var oInst  = aInstances.find(function (i) { return i.instance_no === iInstNo; });
            var sLabel = (oInst && oInst.key_label) || "—";
            return this._isNewCombination(sRoleId)
                ? "New combination for this role, with the data copied from " + sLabel + "."
                : "Copied from " + sLabel + ", which this BP already has. Change the prerequisite fields below to extend the role " +
                  "to a new combination, or add another role under BP Roles.";
        },

        // Open the "Existing extensions" dialog for a role — lists all saved
        // prerequisite combinations, each with an Edit button (Change BP only).
        _openRoleInstancesDialog: function (sRoleId, aInstances, aPrereqFields, oPrereqForm, oStripPanel) {
            var oView = this.getView();
            if (this._oRoleInstDialog) { this._oRoleInstDialog.destroy(); }

            var oRt       = this._oRt;
            var oBpData   = oRt.getProperty("/extendBpData");
            var sRoleDesc = (this._mRoleMeta[sRoleId] || {}).description || sRoleId;

            // Build a table row for each instance
            var aRows = aInstances.map(function (inst, idx) {
                var iInstNo  = inst.instance_no;
                var iSelNow  = oRt.getProperty("/roleInstance/" + sRoleId);
                var bSel     = iSelNow === iInstNo;
                var mVals    = this._parseJson(inst.field_values);
                return new ColumnListItem({
                    cells: [
                        new Text({ text: this._prereqText(aPrereqFields, mVals) || inst.key_label || "\u2014" }),
                        new Button({
                            text  : bSel ? "Editing \u2713" : "Edit",
                            type  : bSel ? "Emphasized" : "Default",
                            press : function () {
                                this._pickRoleInstance(sRoleId, iInstNo, "edit", aInstances, aPrereqFields, oPrereqForm, oStripPanel);
                                this._oRoleInstDialog.close();
                            }.bind(this)
                        }).addStyleClass("mdmRowTextBtn")
                    ]
                });
            }.bind(this));

            this._oRoleInstDialog = new sap.m.Dialog({
                title       : "Existing extensions — " + sRoleId + " on BP " + (oBpData ? oBpData.bp_number : ""),
                contentWidth: "40rem",
                content     : [
                    new sap.m.MessageStrip({
                        text     : "BP " + (oBpData ? oBpData.bp_number : "") + " has " + aInstances.length +
                                   " existing extension(s) for " + sRoleDesc + ". " +
                                   "Edit: fill the form with it, the key fields are locked.",
                        type     : "Information",
                        showIcon : true
                    }).addStyleClass("sapUiSmallMargin"),
                    new Table({
                        columns: [
                            new Column({ header: new Label({ text: "Prerequisite Fields" }) }),
                            new Column({ header: new Label({ text: "Action" }), hAlign: "End", width: "7rem" })
                        ],
                        items: aRows
                    }).addStyleClass("sapMDMFormalTable mdmCompactRows")
                ],
                endButton: new Button({
                    text : "Close",
                    press: function () { this._oRoleInstDialog.close(); }.bind(this)
                })
            });
            this._oRoleInstDialog.addStyleClass("sapUiSizeCompact");
            oView.addDependent(this._oRoleInstDialog);
            this._oRoleInstDialog.open();
        },

        // Apply an instance selection: load its field values into the form model.
        // mode = "edit"  → lock prereq fields (they are the identity key).
        // mode = "extend" → prereq fields filled but editable (user changes them to add a new combo).
        _pickRoleInstance: function (sRoleId, iInstNo, sMode, aInstances, aPrereqFields, oPrereqForm, oStripPanel) {
            var oRt = this._oRt;
            oRt.setProperty("/roleInstance/" + sRoleId, iInstNo);
            oRt.setProperty("/roleInstanceMode/" + sRoleId, sMode);

            var oInst = aInstances.find(function (i) { return i.instance_no === iInstNo; });
            if (oInst) {
                // Load all saved field values into the form model, namespaced
                // under this role so they don't collide with other roles'
                // values for the same field_id.
                var mLoaded = {};
                try { mLoaded = JSON.parse(oInst.field_values || "{}"); } catch (e) {}
                var oFormModel = this.getView().getModel("form");
                // Fresh clone — see note in _renderTabsForActiveRole on why
                // mutating the live model reference in place can cause UI5
                // to miss the update.
                var mAllValues = Object.assign({}, oFormModel.getProperty("/values") || {});
                var mCurrent   = Object.assign({}, mAllValues[sRoleId] || {});
                Object.assign(mCurrent, mLoaded);

                mAllValues[sRoleId] = mCurrent;
                oFormModel.setProperty("/values", mAllValues);
            }

            // Rebuild the prereq form to honour the lock/unlock state
            this._refreshPrereqForm(sRoleId, aPrereqFields, oPrereqForm, oStripPanel, aInstances);
            setTimeout(this._checkAndGateTabs.bind(this), 0);
            if (this._bQuietPick) { return; }
            MessageToast.show(sMode === "extend"
                ? "Copied. Change the prerequisite fields to extend the role to a new combination."
                : "Loaded existing combination for editing.");
        },

        // Change BP, reloaded request: find the BP's combination the request changes
        // and lock its prerequisite fields.
        _lockSavedCombination: function (sRoleId, aInstances, aPrereqFields, oPrereqForm) {
            var mVals = (this.getView().getModel("form").getProperty("/values") || {})[sRoleId] || {};
            var oInst = aInstances.find(function (i) {
                var mKey = this._parseJson(i.key_values), aKeys = Object.keys(mKey);
                return aKeys.length && aKeys.every(function (k) {
                    return String(mKey[k]).trim().toUpperCase() === String(mVals[k] || "").trim().toUpperCase();
                });
            }.bind(this));
            if (!oInst) { return; }
            this._oRt.setProperty("/roleInstance/" + sRoleId, oInst.instance_no);
            this._oRt.setProperty("/roleInstanceMode/" + sRoleId, "edit");
            this._refreshPrereqForm(sRoleId, aPrereqFields, oPrereqForm);
        },

        // Rebuild only the prereq form content (lock/unlock) and refresh the strip.
        _refreshPrereqForm: function (sRoleId, aPrereqFields, oPrereqForm, oStripPanel, aInstances) {
            var bExtend = this._oRt.getProperty("/mode") === "EXTEND"
                && !!this._oRt.getProperty("/extendBpData");
            // Rebuild form content with correct lock state
            oPrereqForm.destroyContent();
            aPrereqFields.forEach(function (f) {
                var bLocked = bExtend
                    && this._oRt.getProperty("/roleInstanceMode/" + sRoleId) === "edit"
                    && typeof this._oRt.getProperty("/roleInstance/" + sRoleId) === "number";
                var fClone = Object.assign({}, f, { readOnly: bLocked });
                oPrereqForm.addContent(new Label({ text: f.description, required: !bLocked }));
                var oCtrl = this._fieldControl(fClone);
                if (!bLocked) {
                    var fnCheck = function () { setTimeout(this._checkAndGateTabs.bind(this), 0); }.bind(this);
                    if (oCtrl.attachChange)     { oCtrl.attachChange(fnCheck); }
                    if (oCtrl.attachLiveChange) { oCtrl.attachLiveChange(fnCheck); }
                }
                oPrereqForm.addContent(oCtrl);
            }.bind(this));
            // Refresh the strip text
            if (aInstances && aInstances.length) {
                this._renderExtStrip(sRoleId, aInstances, oStripPanel, aPrereqFields, oPrereqForm);
            }
        },

        // Checks whether every prerequisite field for the active role has a value,
        // then enables or disables all main tabs accordingly.
        _checkAndGateTabs: function () {
            var bComplete = this._arePrereqsComplete();
            this._aMainTabItems.forEach(function (oTab) {
                oTab.setEnabled(bComplete);
            });
            if (this._fnExtStatus) { this._fnExtStatus(); }
            // Copied combination (Extend BP): the prerequisites are filled from the start
            // and are changed one after the other, so stay on their tab
            if (this._oRt.getProperty("/roleInstanceMode/" + this._oRt.getProperty("/activeRole")) === "extend") { return; }
            // If prereqs just became complete, auto-navigate to the first main tab.
            if (bComplete && this._aMainTabItems.length) {
                var oTabs = this.byId("cbpTabs");
                var sFirst = this._aMainTabItems[0].getKey();
                if (oTabs.getSelectedKey() === "__prereqs") {
                    oTabs.setSelectedKey(sFirst);
                }
            }
        },

        _arePrereqsComplete: function () {
            if (this._bDisplay) { return true; }    // display mode: every tab can be opened
            var sActive  = this._oRt.getProperty("/activeRole");
            var aPrereqs = this._mRolePrereqFields[sActive] || [];
            if (!aPrereqs.length) { return true; }   // no prereqs → always unlocked

            var mAllValues = this.getView().getModel("form").getProperty("/values") || {};
            var mValues    = mAllValues[sActive] || {};

            return aPrereqs.every(function (f) {
                var v = mValues[f.field_id];
                // Must have a value
                if (v === undefined || v === null || String(v).trim() === "") { return false; }
                // If the field has a value list and the list is loaded, validate the value
                var sEntitySet = this._mFieldEntitySet && this._mFieldEntitySet[f.field_id];
                var r = this._matchListValue(sEntitySet, v, f);
                if (r) { return r.ok; }
                return true;  // no value list or not loaded yet → accept the value
            }.bind(this));
        },

        // ── Attachments tab ─────────────────────────────────────────────
        // Client-side only for now: captures real file name/size via the
        // browser's native picker, but there is no backend entity/endpoint
        // yet to actually persist or upload these when the BP is saved.
        _buildAttachmentsTab: function () {
            if (!this._oAttsModel) {
                this._oAttsModel = new JSONModel({ items: [] });
                this.getView().setModel(this._oAttsModel, "atts");
            }
            var aExisting = this._oAttsModel.getProperty("/items");

            var oUploader = new FileUploader({
                buttonOnly: true,
                buttonText: "Browse Files",
                icon: "sap-icon://upload",
                multiple: true,
                change: this._onFilesSelected.bind(this)
            });
            oUploader.addStyleClass("sapUiSmallMarginBottom");

            var oTable = new Table({
                noDataText: "No attachments yet.",
                columns: [
                    new Column({ header: new Label({ text: "File" }) }),
                    new Column({ header: new Label({ text: "Size" }), hAlign: "End", width: "6rem" }),
                    new Column({ width: "3rem", hAlign: "End" })
                ],
                items: {
                    path: "atts>/items",
                    template: new ColumnListItem({
                        cells: [
                            new Text({ text: "{atts>name}" }),
                            new Text({ text: "{atts>size}" }),
                            new Button({
                                icon: "sap-icon://decline",
                                type: "Transparent",
                                tooltip: "Remove",
                                press: this._onRemoveAttachment.bind(this)
                            })
                        ]
                    })
                }
            }).addStyleClass("sapMDMFormalTable mdmCompactRows");

            var oIntro = new Text({
                text: "Attach supporting documents for this request — e.g. company registration, VAT certificate, signed authorisation."
            });
            oIntro.addStyleClass("sapUiSmallMarginBottom");

            var oContent = new VBox({
                items: [oIntro, oUploader, oTable]
            });
            oContent.addStyleClass("sapUiSmallMargin");

            this._oAttachmentsTab = new IconTabFilter({
                key  : "__attachments",
                text : "Attachments",
                count: aExisting.length ? String(aExisting.length) : "",
                content: [oContent]
            });
            return this._oAttachmentsTab;
        },

        _onFilesSelected: function (oEvent) {
            var aFiles = oEvent.getParameter("files");
            if (!aFiles || !aFiles.length) { return; }
            var aItems = this._oAttsModel.getProperty("/items").slice();
            for (var i = 0; i < aFiles.length; i++) {
                aItems.push({
                    name     : aFiles[i].name,
                    size     : this._formatFileSize(aFiles[i].size),
                    mimeType : aFiles[i].type || "application/octet-stream",
                    sizeBytes: aFiles[i].size || 0
                });
            }
            this._oAttsModel.setProperty("/items", aItems);
            this._oAttachmentsTab.setCount(String(aItems.length));
        },

        _onRemoveAttachment: function (oEvent) {
            var sPath = oEvent.getSource().getBindingContext("atts").getPath();
            var iIdx  = parseInt(sPath.split("/").pop(), 10);
            var aItems = this._oAttsModel.getProperty("/items").slice();
            aItems.splice(iIdx, 1);
            this._oAttsModel.setProperty("/items", aItems);
            this._oAttachmentsTab.setCount(aItems.length ? String(aItems.length) : "");
        },

        _formatFileSize: function (iBytes) {
            if (iBytes < 1024) { return iBytes + " B"; }
            if (iBytes < 1024 * 1024) { return Math.round(iBytes / 1024) + " KB"; }
            return (iBytes / (1024 * 1024)).toFixed(1) + " MB";
        },

        // ── Validation engine ────────────────────────────────────────
        // Runs the function referenced by the ValidationRule linked to a field.
        // Returns null when the value is valid, an error string when it's not.
        // Checks run in priority order — Required, then Length, then any
        // custom Validation Rule — and the first one that fails wins. All
        // three are structural constraints from Field Master itself
        // (field_status / length / validation), independent of each other,
        // so this is what makes live typing, blur, and Save/Submit all
        // agree on the same answer instead of drifting apart.
        // Blocking errors only (Required, Min/Max Length, an Error-type rule):
        // returns the message text, or null. Warnings / information from a
        // rule are not blocking — use _validate / _applyValidation for those.
        _runValidation: function (f, sValue, bLive) {
            var r = this._validate(f, sValue, bLive);
            return r && r.state === "Error" ? r.text : null;
        },

        // Full check of one value against its field setup.
        // Returns null (fine) or { text, state } where state is the UI5 value
        // state: "Error" blocks Save, "Warning" / "Information" only inform.
        //   bLive = true: a field-level event (typing / change). The rule only
        //   runs there when its Trigger is "On Field Change"; Save runs it always.
        // Message and Message Type come from the field's Validation tab
        // (valMsg / valMsgType), falling back to the rule's Default Message.
        _validate: function (f, sValue, bLive) {
            var v = (sValue === undefined || sValue === null) ? "" : String(sValue);
            var fnErr = function (s) { return { text: s, state: "Error" }; };

            if (f.status === "REQUIRED" && !v.trim()) {
                return fnErr("This field is required.");
            }

            // A field with the length rule (checkMaxLength) checks Max / Min Length through
            // that rule, so its Trigger, Message and Message Type apply; otherwise the
            // lengths are a plain check.
            var bLenRule = f.valFn === "checkMaxLength";
            if (!bLenRule && f.length && v.length > f.length) {
                return fnErr("Maximum length is " + f.length + " character" + (f.length === 1 ? "" : "s") +
                       " (entered " + v.length + ").");
            }
            if (!bLenRule && f.minLength && v.trim() && v.length < f.minLength) {
                return fnErr("Minimum length is " + f.minLength + " character" + (f.minLength === 1 ? "" : "s") +
                       " (entered " + v.length + ").");
            }

            if (!f.valFn) { return null; }
            if (bLive && f.valTrigger === "SAVE") { return null; }   // checked on Save only

            var sDefault = this._ruleFails(f, v);
            if (sDefault === null) { return null; }
            var sState = f.valMsgType === "WARNING" ? "Warning"
                : f.valMsgType === "INFORMATION" ? "Information" : "Error";
            return { text: f.valMsg || sDefault, state: sState };
        },

        // Runs the rule's function. Returns null when the value passes,
        // otherwise the built-in default text for that function.
        _ruleFails: function (f, v) {
            switch (f.valFn) {
                case "checkRequired":
                    // Mandatory / optional is not decided by a validation rule: it comes
                    // from the field status on BP Role / BP Category / Account Group
                    // (see _combineStatus) and is checked above as f.status === "REQUIRED".
                    return null;

                case "checkNumeric":
                    if (!v.trim()) { return null; }   // empty = let Required handle it
                    return /^-?\d+(\.\d+)?$/.test(v.trim()) ? null : "Only numeric values are allowed.";

                case "checkEmailFormat":
                    if (!v.trim()) { return null; }
                    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? null : "Invalid email format.";

                case "checkDateRange":
                    if (!v.trim()) { return null; }
                    var oDate = new Date(v);
                    var oToday = new Date();
                    oToday.setHours(0, 0, 0, 0);
                    // Input Parameter 1 = "today": the date may not lie in the past
                    if (f.valParam1 === "today" && oDate < oToday) {
                        return "Date must not be in the past.";
                    }
                    return null;

                case "checkMaxLength":
                    // Uses the field's own Max Length / Min Length (General tab).
                    // Input Parameter 1 is only a fallback for a field without a Max Length.
                    var iMax = f.length || parseInt(f.valParam1, 10) || 0;
                    var iMin = f.minLength || 0;
                    if (iMax && v.length > iMax) {
                        return "Value exceeds maximum length of " + iMax + " characters (entered " + v.length + ").";
                    }
                    if (iMin && v.trim() && v.length < iMin) {
                        return "Value is shorter than the minimum length of " + iMin + " characters (entered " + v.length + ").";
                    }
                    return null;

                default:
                    return null;   // unknown function — pass silently
            }
        },

        // Shows the result of _validate on a control (Error / Warning /
        // Information / None) and returns the blocking error text, or null.
        _applyValidation: function (oCtrl, f, sValue, bLive) {
            var r = this._validate(f, sValue, bLive);
            oCtrl.setValueState(r ? r.state : "None");
            oCtrl.setValueStateText(r ? r.text : "");
            return r && r.state === "Error" ? r.text : null;
        },

        // Pushes CR_FIELD_VALUE-shaped entries for one field into aOut.
        // Grid fields (a.grid) hold an ARRAY of row-objects in the form model,
        // keyed by column_name (e.g. [{AMOUNT:"10"}, {AMOUNT:"20"}]) — each row
        // expands into one entry PER COLUMN, carrying column_name and a 1-based
        // counter per row (0 stays reserved for ordinary single-value fields —
        // see the CRFieldValue INSERT in mdm-service.js, which already passes
        // column_name/counter through when present). Non-grid fields are
        // unchanged: one entry, column_name/counter left at their defaults.
        _pushFieldValueEntries: function (aOut, mSeenKeys, sRoleId, iInstNo, a, vVal, mPrereqSet) {
            var bPrereq = !!(mPrereqSet[sRoleId] && mPrereqSet[sRoleId][a.field_id]);

            if (a.grid) {
                if (!Array.isArray(vVal) || !vVal.length) { return; }
                // blank rows (the empty rows offered for entry) are not saved, and do not
                // take a counter: the filled rows are numbered 1, 2, 3 …
                this._gridDataRows(vVal).forEach(function (oRow, iRowIdx) {
                    (a.gridColumns || []).forEach(function (gc) {
                        var vCell = oRow ? oRow[gc.column_name] : undefined;
                        if (vCell === undefined || vCell === null || String(vCell).trim() === "") { return; }
                        var sKey = sRoleId + "|" + iInstNo + "|" + a.field_id + "|" + gc.column_name + "|" + (iRowIdx + 1);
                        if (mSeenKeys[sKey]) { return; }
                        mSeenKeys[sKey] = true;
                        aOut.push({
                            role_id         : sRoleId,
                            instance_no     : iInstNo,
                            field_id        : a.field_id,
                            column_name     : gc.column_name,
                            counter         : iRowIdx + 1,
                            new_value       : String(vCell),
                            source_level    : "ROLE",
                            prereq_indicator: bPrereq
                        });
                    });
                });
                return;
            }

            if (vVal === undefined || vVal === null || String(vVal).trim() === "") { return; }
            var sKey2 = sRoleId + "|" + iInstNo + "|" + a.field_id;
            if (mSeenKeys[sKey2]) { return; }
            mSeenKeys[sKey2] = true;
            aOut.push({
                role_id         : sRoleId,
                instance_no     : iInstNo,
                field_id        : a.field_id,
                new_value       : String(vVal),
                source_level    : "ROLE",
                prereq_indicator: bPrereq
            });
        },

        // Build the right input control for a field's display type.
        // IMPORTANT: the binding path is namespaced by role (f.role) — not just
        // field_id — because the same field_id can be assigned to multiple
        // roles (e.g. NAME1 on both BUP001 and FLCU00) and each role's value
        // must be tracked independently. Without this, typing a value while
        // viewing one role's tab silently overwrote the value shown for every
        // other role sharing that field, and the save logic picked up only
        // the last-typed value for all of them.
        // width of an input from the field's length: about half a rem per character
        // (12px text) + padding, + room for a value help / dropdown button; 4 to 30rem.
        // Fields without a length are sized as 40 characters.
        _fieldWidth: function (f, bButton, iMinChars) {
            var n = Math.max(f.length || 40, iMinChars || 0);
            return Math.min(Math.max(n * 0.5 + 1.5 + (bButton ? 2 : 0), 4), 30) + "rem";
        },

        _fieldControl: function (f) {
            // Grid-type fields (FieldMaster.grid = true) are maintained as a
            // mini table of columns rather than a single value — render an
            // editable Add/Delete-row table instead of a single control.
            if (f.grid) {
                return this._buildGridFieldControl(f);
            }

            var sPath    = "{form>/values/" + f.role + "/" + f.field_id + "}";
            var bEditable = !f.readOnly;

            // Boolean fields
            if (f.display === "CHECKBOX" || f.data_type === "BOOLEAN") {
                return this._boolCheckBox(sPath, { editable: bEditable });
            }

            // Date fields — data_type always wins over display_type to prevent
            // date fields from accidentally opening a value-help dialog
            if (f.data_type === "DATE" ||
                f.display === "DATEPICKER" ||
                f.display === "DATE_PICKER" ||
                f.display === "DATEPICKER") {
                var oDate = new DatePicker({ value: sPath, editable: bEditable, width: "10rem" });
                if (f.status === "REQUIRED" || f.valFn) {
                    oDate.attachChange(function (oEv) {
                        var sVal = oEv.getParameter("value");
                        this._applyValidation(oEv.getSource(), f, sVal, true);
                    }.bind(this));
                }
                return oDate;
            }

            if (f.display === "DROPDOWN" || f.display === "SEARCH_HELP") {
                // Falls back to the linked Value Table's own source_table
                // when this field has no Source Table typed directly — see
                // _resolveGridColumnEntitySet for the grid-column mirror of
                // this same fallback and why it's needed.
                var sSource    = (this._mFieldSource && this._mFieldSource[f.field_id]) || f.sourceTable || f.valueTableSource;
                // Check per-field override first (handles RF02D, KNVV, KNB1 where
                // multiple fields share the same source_table but need different lookups)
                var sTech = (this._mFieldTech && this._mFieldTech[f.field_id]) || f.technicalName || f.field_id;
                var sEntitySet = SOURCE_TO_LOOKUP[sSource + "_" + sTech]
                    || SOURCE_TO_LOOKUP["KNVV_" + sTech]
                    || SOURCE_TO_LOOKUP["KNB1_" + sTech]
                    || SOURCE_TO_LOOKUP["RF02D_" + sTech]
                    || SOURCE_TO_LOOKUP[sSource];

                // No built-in reference list for this table: if the field has a
                // Search Help, serve its rows from the Value Table entries
                // ("SH:<search help id>" pseudo entity set).
                if (!sEntitySet && f.searchHelp) { sEntitySet = "SH:" + f.searchHelp; }
                // A Search Help field always uses its own Search Help's Value Table
                // (reference data): its entries are what the user picks from, and
                // what a typed value is checked against.
                if (f.display === "SEARCH_HELP" && f.searchHelp) { sEntitySet = "SH:" + f.searchHelp; }

                // Store entity set per field_id so _arePrereqsComplete can validate
                if (sEntitySet) {
                    this._mFieldEntitySet = this._mFieldEntitySet || {};
                    this._mFieldEntitySet[f.field_id] = sEntitySet;
                }

                // ── DROPDOWN: render as ComboBox (inline list) ────────
                if (f.display === "DROPDOWN") {
                    // No source table / search help: use the values typed on the
                    // field's own Dropdown Values tab ("FO:<field id>").
                    if (!sEntitySet) {
                        sEntitySet = "FO:" + f.field_id;
                        this._mFieldEntitySet = this._mFieldEntitySet || {};
                        this._mFieldEntitySet[f.field_id] = sEntitySet;
                    }
                    var oCombo = new ComboBox({
                        selectedKey: sPath, editable: bEditable, width: this._fieldWidth(f, true, 20),
                        showSecondaryValues: true,
                        placeholder: "Select\u2026"
                    });
                    // the same style as the search help dialog: value | description, both
                    // left-aligned, with a vertical line between them (css/Consistency.css)
                    oCombo.data("mdmHeads", "Value|Description");
                    // typing finds a value by its code or its description, anywhere in the text
                    oCombo.setFilterFunction(function (sTerm, oItem) {
                        var t = String(sTerm || "").toLowerCase();
                        return !t || String(oItem.getKey() || "").toLowerCase().indexOf(t) > -1 ||
                            String(oItem.getText() || "").toLowerCase().indexOf(t) > -1 ||
                            String((oItem.getAdditionalText && oItem.getAdditionalText()) || "").toLowerCase().indexOf(t) > -1;
                    });
                    if (sEntitySet) {
                        this._loadValueList(sEntitySet).then(function (aVals) {
                            aVals.forEach(function (v) {
                                // value in the first column, its description in the second
                                var sText = String(v.text || ""), iDash = sText.indexOf(" \u2014 ");
                                var sDesc = v.desc || (iDash > 0 ? sText.slice(iDash + 3) : "");
                                oCombo.addItem(new ListItem({ key: v.code, text: String(v.code), additionalText: sDesc }));
                            });
                            if (!aVals.length) { oCombo.setPlaceholder("No value list configured"); }
                        }).catch(function () {});
                    }
                    if (f.status === "REQUIRED" || f.valFn) {
                        oCombo.attachChange(function (oEv) {
                            var sVal = oCombo.getSelectedKey() || oEv.getParameter("value") || "";
                            this._applyValidation(oCombo, f, sVal, true);
                        }.bind(this));
                    }
                    return oCombo;
                }

                // ── SEARCH_HELP: Input with VH button — allows typing OR picking ─
                // valueHelpOnly=false lets the user type directly.
                // On change we validate the typed value against the value list
                // and show an error state if it's not a valid key.
                var sVhWidth = this._fieldWidth(f, true, 6);
                var oVhInput = new Input({
                    value        : sPath,
                    editable     : bEditable,
                    valueHelpOnly: false,
                    showValueHelp: true,
                    width        : sVhWidth,
                    maxLength    : f.length || 0,
                    placeholder  : sEntitySet ? "Type or search\u2026" : "Enter value\u2026"
                });

                // Live required/length check — fires on every keystroke
                // regardless of whether a value list is configured, so
                // clearing a required field, or typing/pasting past Field
                // Master's Length, shows an error immediately.
                if (f.length || f.minLength || f.status === "REQUIRED") {
                    oVhInput.attachLiveChange(function (oEv) {
                        var sVal = oEv.getParameter("value");
                        this._applyValidation(oEv.getSource(), f, sVal, true);
                    }.bind(this));
                }

                if (sEntitySet) {
                    // Pre-load so dialog opens instantly AND so we can validate typed input
                    this._loadValueList(sEntitySet);

                    // Validate typed value on blur — must be a valid key in the list
                    oVhInput.attachChange(function (oEv) {
                        var sTyped  = (oEv.getParameter("value") || "").trim();
                        var oSrc    = oEv.getSource();

                        // Required/Length violations take priority over the
                        // entity-list check — don't let "not found in list"
                        // overwrite a more fundamental error.
                        var sPreErr = this._runValidation(f, sTyped, true);
                        if (sPreErr) {
                            oSrc.setValueState("Error");
                            oSrc.setValueStateText(sPreErr);
                            setTimeout(this._checkAndGateTabs.bind(this), 0);
                            return;
                        }

                        if (!sTyped) {
                            oSrc.setValueState("None");
                            setTimeout(this._checkAndGateTabs.bind(this), 0);
                            return;
                        }
                        // Must be maintained in the reference data (value table entries)
                        this._checkTypedListValue(oSrc, f, sEntitySet, sTyped);
                    }.bind(this));
                }

                oVhInput.attachValueHelpRequest(function () {
                    this._openFieldVHDialog(f, sEntitySet, null, oVhInput);
                }.bind(this));
                return oVhInput;
            }

            // Auto-size input width based on max length using character width
            var sWidth = this._fieldWidth(f, false);
            var oInput = new Input({
                value: sPath, editable: bEditable, width: sWidth,
                type: f.data_type === "INTEGER" || f.data_type === "DECIMAL" ? "Number" : "Text",
                maxLength: f.length || 0
            });
            // Attach whenever the field is Required, has a Length to
            // enforce, OR has a FIELD-triggered Validation Rule — previously
            // this only fired when a Validation Rule was assigned, so most
            // fields (just Required, or just a Length) never got any live
            // feedback at all, only a wall of errors at Save/Submit.
            if (f.status === "REQUIRED" || f.length || f.minLength || (f.valFn && f.valTrigger !== "SAVE")) {
                oInput.attachLiveChange(function (oEv) {
                    var sVal = oEv.getParameter("value");
                    this._applyValidation(oEv.getSource(), f, sVal, true);
                }.bind(this));
            }
            return oInput;
        },

        // Full-width section for a grid field: a label (matching the style
        // every other field's label uses) above the Add/Delete-row table
        // from _buildGridFieldControl. Placed as its own item in the
        // sub-group panel, not inside the SimpleForm — see the bucket loop
        // above for why.
        // Full-width section for a grid field: a label above the Add/Delete-
        // row table from _buildGridFieldControl. Placed as its own item in
        // the sub-group panel, not inside the SimpleForm (see the bucket
        // loop above for why) — which means it doesn't get the SimpleForm's
        // own label styling for free (the theme applies that, plus the
        // trailing colon, only to labels actually inside a form layout).
        // Matched by hand here instead: same plain (non-bold) weight as
        // every other field's label, same explicit colon, so a grid field
        // reads as part of the same list of fields rather than a visually
        // heavier, oddly-placed outlier between two normal ones. A top
        // Full-width table block for a grid field, with its own label
        // directly above it. A grid table needs the full row width, not the
        // ~60% "value" column a normal field's label/input pair gets in the
        // SimpleForm above, so it renders as its own section rather than a
        // form row. With more than one grid field in the same panel, a
        // table with no label of its own is ambiguous about which field it
        // belongs to, so the label is repeated here rather than only
        // relying on a normal field's label elsewhere in the panel.
        _buildGridFieldSection: function (f) {
            // Same two-column rhythm as the SimpleForm rows: the label sits right-aligned
            // in the label column (3 of 12), the table starts where the inputs start.
            var oLabel = new Label({ text: f.description + ":", textAlign: "End", width: "100%" });
            var oLabelBox = new VBox({ width: "25%", items: [oLabel] });
            oLabelBox.addStyleClass("mdmGridFieldLabelCol");
            var oBody = new VBox({ width: "75%", items: [this._buildGridFieldControl(f)] });
            oBody.addStyleClass("mdmGridFieldBody");
            var oSection = new HBox({ width: "100%", alignItems: "Start", items: [oLabelBox, oBody] });
            oSection.addStyleClass("mdmGridFieldSection");
            return oSection;
        },

        // ── Grid-type field (FieldMaster.grid = true) ─────────────────
        // Renders an editable table — one row per entry, one column per
        // GridColumn definition — instead of a single Label+control pair.
        // Row data lives at form>/values/<role>/<field_id> as an ARRAY of
        // plain objects keyed by column_name (e.g. [{AMOUNT:"10", CURRENCY:"USD"}]);
        // _pushFieldValueEntries expands that array into one CR_FIELD_VALUE
        // entry per (row, column) at save time, using column_name + a
        // 1-based counter per row (0 stays reserved for ordinary
        // single-value fields — see CRFieldValue in mdm-service.js).
        _buildGridFieldControl: function (f) {
            // A grid column named IsDefault/IsStandard/Default/Standard/
            // IsMain/Primary/IsPrimary (case-insensitive) is treated as a
            // "mark one row as THE record" flag — mirrors SAP GUI's own
            // "Standard Address" checkbox in BP > Address Overview. When one
            // is present, this field gets the same split SAP uses: an
            // editable single-record view of whichever row has that flag
            // set (falling back to the first row if none do), plus the full
            // multi-row table for managing all of them. No schema change —
            // this is just an ordinary BOOLEAN GridColumn, configured like
            // any other on the Grid Columns tab.
            var oDefaultCol = this._findDefaultFlagColumn(f.gridColumns || []);
            if (oDefaultCol) {
                return this._buildGridFieldWithSingleView(f, oDefaultCol);
            }
            return this._buildGridOverviewContent(f);
        },

        _findDefaultFlagColumn: function (aCols) {
            var aNames = ["isdefault", "isstandard", "default", "standard", "ismain", "primary", "isprimary"];
            for (var i = 0; i < aCols.length; i++) {
                if (aNames.indexOf((aCols[i].column_name || "").toLowerCase()) >= 0) {
                    return aCols[i];
                }
            }
            return null;
        },

        // Same true/false normalization reasoning as elsewhere in this app
        // (e.g. FieldMaster.controller.js's _isActive) — a grid cell's
        // boolean value can arrive as an actual boolean, 1/0, or "true"/
        // "false", and a raw truthy check on the latter is unsafe (the
        // non-empty string "false" is truthy in JS).
        _isTruthyGridFlag: function (v) {
            if (typeof v === "string") {
                var s = v.trim().toLowerCase();
                return (s === "yes" || s === "true" || s === "1" || s === "x");
            }
            return v === true || v === 1;
        },

        // Overview content only — the existing table (inline-editable for
        // <=3 columns, or preview+popup for >3, see _buildGridFieldPreview).
        // Used directly for fields with no default-flag column, and as the
        // "All Records" tab when one is present.
        _buildGridOverviewContent: function (f) {
            // More than 3 columns doesn't fit usefully as inline table
            // cells — mirrors SAP GUI's own BP transaction: the Address
            // Overview list shows a compact preview, actual data entry
            // happens in a popup (see BP > Address). Same split here: a
            // read-only preview table (first 4 columns) + a popup editor
            // with every column, instead of cramming everything into the
            // row directly.
            if ((f.gridColumns || []).length > 3) {
                return this._buildGridFieldPreview(f);
            }

            // Two forms of the same path, for two different call styles:
            // - sBindPath keeps the "form>" model-name prefix — needed for
            //   the items aggregation binding below (a binding info path
            //   is resolved against the named model it references).
            // - sModelPath drops it — required for oFormModel.getProperty()/
            //   .setProperty() calls, since those run directly on the "form"
            //   model instance and a literal "form>" prefix isn't a real
            //   property in its data, so those calls always silently
            //   resolved/wrote to nothing. That was the root cause of
            //   "Add Row" (and row delete) not doing anything.
            var sModelPath = "/values/" + f.role + "/" + f.field_id;
            var sBindPath  = "form>" + sModelPath;
            var oFormModel = this.getView().getModel("form");
            var aCols = f.gridColumns || [];
            var oDefaultCol = this._findDefaultFlagColumn(aCols);
            var sEditPath = this._gridEditPath(f);
            this._ensureBlankGridRows(f);
            // + and pencil sit in the header of the last column (that column holds the
            // row delete buttons in edit mode), so the grid starts level with its label
            var oBar = this._gridButtonBar(f, function () {
                // a new blank row at the end, ready to fill in
                var aRows = (oFormModel.getProperty(sModelPath) || []).slice();
                aRows.push(this._blankGridRow(aCols));
                oFormModel.setProperty(sModelPath, aRows);
            }.bind(this));

            var oTable = new Table({
                noDataText: "No rows yet.",
                growing: false,
                fixedLayout: false,
                columns: aCols.map(function (gc) {
                    return new Column({ header: new Label({ text: gc.description, design: "Bold" }) });
                }).concat([ new Column({ hAlign: "End", width: "4.5rem", styleClass: "mdmGridBtnCol", header: oBar }) ]),
                items: {
                    path: sBindPath,
                    templateShareable: false,
                    template: new ColumnListItem({
                        cells: aCols.map(function (gc) {
                            // display mode until the pencil is pressed
                            var oCell = this._gridCellControl(f, gc, null, oDefaultCol);
                            oCell.bindProperty("editable", { path: sEditPath, formatter: function (b) { return b === true; } });
                            return oCell;
                        }.bind(this)).concat([
                            new Button({
                                icon: "sap-icon://delete",
                                type: "Transparent",
                                tooltip: "Remove row",
                                visible: { path: sEditPath, formatter: function (b) { return b === true; } },
                                press: function (oEv) {
                                    var oRowCtx = oEv.getSource().getBindingContext("form");
                                    var iIdx = parseInt(oRowCtx.getPath().split("/").pop(), 10);
                                    var aRows = (oFormModel.getProperty(sModelPath) || []).slice();
                                    aRows.splice(iIdx, 1);
                                    oFormModel.setProperty(sModelPath, this._withBlankGridRows(aRows, aCols));
                                }.bind(this)
                            })
                        ])
                    })
                }
            }).addStyleClass("sapMDMFormalTable mdmCompactRows mdmGridTable");

            var oBox = new VBox({ items: [oTable] });
            oBox.addStyleClass("sapUiTinyMarginTop");
            return oBox;
        },

        // \u2500\u2500 Grid field helpers: blank rows, edit mode, the small + / pencil buttons \u2500\u2500
        // A grid shows at least GRID_BLANK_ROWS rows; empty ones are there to type into
        // and are never saved (see _gridDataRows / _pushFieldValueEntries).
        GRID_BLANK_ROWS: 3,

        _blankGridRow: function (aCols) {
            var o = {};
            (aCols || []).forEach(function (gc) { o[gc.column_name] = ""; });
            return o;
        },

        _isBlankGridRow: function (oRow) {
            if (!oRow) { return true; }
            return Object.keys(oRow).every(function (k) {
                var v = oRow[k];
                return v === undefined || v === null || v === false || String(v).trim() === "";
            });
        },

        // The rows of a grid that hold data (blank rows left out)
        _gridDataRows: function (aRows) {
            return (aRows || []).filter(function (r) { return !this._isBlankGridRow(r); }.bind(this));
        },

        // aRows topped up with blank rows to at least GRID_BLANK_ROWS
        _withBlankGridRows: function (aRows, aCols) {
            var a = (aRows || []).slice();
            while (a.length < this.GRID_BLANK_ROWS) { a.push(this._blankGridRow(aCols)); }
            return a;
        },

        _ensureBlankGridRows: function (f) {
            if (this._isLockedRole(f.role)) { return; }   // display mode: only the saved rows
            var oFormModel = this.getView().getModel("form");
            var sRolePath = "/values/" + f.role;
            if (!oFormModel.getProperty(sRolePath)) { oFormModel.setProperty(sRolePath, {}); }
            var sPath = sRolePath + "/" + f.field_id;
            var aRows = oFormModel.getProperty(sPath);
            if (!Array.isArray(aRows) || aRows.length < this.GRID_BLANK_ROWS) {
                oFormModel.setProperty(sPath, this._withBlankGridRows(Array.isArray(aRows) ? aRows : [], f.gridColumns));
            }
        },

        // gridUi path of the grid's edit flag
        _gridEditPath: function (f) {
            return "gridUi>/e/" + String(f.role + "_" + f.field_id).replace(/[^A-Za-z0-9_]/g, "_");
        },

        // Small square buttons above a grid, on the right: + adds a row, the pencil
        // switches the grid between display and edit mode (highlighted while editing).
        // fnAdd: what + does. Hidden when the field is read-only.
        _gridButtonBar: function (f, fnAdd) {
            var oUi = this.getView().getModel("gridUi");
            var sFlag = this._gridEditPath(f).replace(/^gridUi>/, "");
            var oAdd = new Button({
                icon: "sap-icon://add", tooltip: "Add Row",
                press: function () { oUi.setProperty(sFlag, true); fnAdd(); }
            }).addStyleClass("mdmGridIconBtn");
            var oEdit = new Button({
                icon: "sap-icon://edit",
                tooltip: "{= ${" + this._gridEditPath(f) + "} ? 'Done editing' : 'Edit rows' }",
                type: "{= ${" + this._gridEditPath(f) + "} ? 'Emphasized' : 'Default' }",
                press: function () { oUi.setProperty(sFlag, oUi.getProperty(sFlag) !== true); }
            }).addStyleClass("mdmGridIconBtn");
            var oBar = new HBox({ justifyContent: "End", alignItems: "Center", wrap: "NoWrap", renderType: "Bare", visible: !f.readOnly, items: [oAdd, oEdit] });
            oBar.addStyleClass("mdmGridBtnBar");
            return oBar;
        },

        // ── Overview + Standard Record split (default-flag column present) ──
        // Mirrors SAP GUI BP > Address / Address Overview: a mini tab bar
        // with an editable single-record view of the current default row,
        // and the full multi-row table alongside it. Both views share the
        // same underlying array, so edits in either are immediately visible
        // in the other.
        _buildGridFieldWithSingleView: function (f, oDefaultCol) {
            var sModelPath = "/values/" + f.role + "/" + f.field_id;
            var oFormModel = this.getView().getModel("form");

            var oSingleContainer = new VBox();
            var oOverviewContainer = new VBox({ items: [this._buildGridOverviewContent(f)] });

            var oMiniTabs = new IconTabBar({
                expandable: false,
                select: function (oEv) {
                    if (oEv.getParameter("key") === "single") {
                        this._refreshSingleRecordView(f, oDefaultCol, oSingleContainer, sModelPath, oFormModel);
                    }
                }.bind(this),
                items: [
                    new IconTabFilter({ key: "single", text: "Standard Record", content: [oSingleContainer] }),
                    new IconTabFilter({ key: "overview", text: "All Records", content: [oOverviewContainer] })
                ]
            });
            oMiniTabs.addStyleClass("sapUiTinyMarginTop");

            // The single-record tab is selected by default, but IconTabBar's
            // select event only fires on a user-driven switch — populate it
            // once up front too, or it would start out empty.
            this._refreshSingleRecordView(f, oDefaultCol, oSingleContainer, sModelPath, oFormModel);

            return oMiniTabs;
        },

        // Resolves whichever row currently has the default flag set (falling
        // back to the first row if none do) and builds an editable form
        // bound DIRECTLY to that row's absolute path in the array — plain
        // two-way property bindings, not the manual get/set the popup
        // dialog uses, since this form always corresponds to a row that
        // already exists (never "add a new one"). Re-resolves the row index
        // fresh each time it's called (on tab select, and once up front)
        // rather than caching it, since rows can be added/removed/reordered
        // from the "All Records" tab in the same session and a stale index
        // would silently edit the wrong row.
        _refreshSingleRecordView: function (f, oDefaultCol, oContainer, sModelPath, oFormModel) {
            oContainer.destroyItems();

            var aRows = oFormModel.getProperty(sModelPath) || [];
            var iIdx = -1;
            for (var i = 0; i < aRows.length; i++) {
                if (this._isTruthyGridFlag(aRows[i][oDefaultCol.column_name])) { iIdx = i; break; }
            }
            if (iIdx < 0 && aRows.length) { iIdx = 0; }   // none flagged yet — default to the first row

            if (iIdx < 0) {
                oContainer.addItem(new Text({
                    text: "No records yet \u2014 add one from \u201cAll Records\u201d.",
                    class: "mdmGridFieldRepeatLabel"
                }));
                return;
            }

            var sRowBindPath = "form>" + sModelPath + "/" + iIdx;
            var oForm = new SimpleForm({
                editable: true,
                layout: "ResponsiveGridLayout",
                labelSpanXL: 4, labelSpanL: 4, labelSpanM: 4, labelSpanS: 12,
                columnsXL: 2, columnsL: 2, columnsM: 1
            });
            // The flag column itself isn't shown here — while looking at
            // "the standard record" it's implicitly true; toggling *which*
            // row is standard happens from the All Records list instead.
            (f.gridColumns || []).forEach(function (gc) {
                if (gc.column_name === oDefaultCol.column_name) { return; }
                oForm.addContent(new Label({ text: gc.description }));
                oForm.addContent(this._gridCellControl(f, gc, sRowBindPath, oDefaultCol));
            }.bind(this));

            if (this._gridDataRows(aRows).length > 1) {
                oContainer.addItem(new Text({
                    text: "Showing the record marked Standard. Switch to \u201cAll Records\u201d to manage all " + this._gridDataRows(aRows).length + ".",
                    class: "mdmGridFieldRepeatLabel sapUiTinyMarginBottom"
                }));
            }
            oContainer.addItem(oForm);
            this._lockForDisplay(oContainer);
        },

        // Clears the default flag on every row except iKeepIdx — enforces
        // "at most one row is Standard at a time", the same way SAP GUI
        // auto-unchecks a previous Standard Address when a new one is
        // marked. iKeepIdx is null when called from the popup dialog's Save
        // (the row being saved isn't in the array yet at the point this
        // needs to run against the OTHER existing rows).
        _enforceSingleDefaultFlag: function (sModelPath, oFormModel, oDefaultCol, iKeepIdx) {
            var aRows = (oFormModel.getProperty(sModelPath) || []).slice();
            var bChanged = false;
            aRows.forEach(function (r, i) {
                if (i === iKeepIdx) { return; }
                if (this._isTruthyGridFlag(r[oDefaultCol.column_name])) {
                    r[oDefaultCol.column_name] = false;
                    bChanged = true;
                }
            }.bind(this));
            if (bChanged) { oFormModel.setProperty(sModelPath, aRows); }
        },

        // ── Preview + popup editor (grid fields with > 3 columns) ─────
        // Table shows only the first 4 columns, read-only — tapping a row
        // (or "Add Row") opens _openGridRowDialog with every column instead
        // of trying to fit them all as inline cells.
        _buildGridFieldPreview: function (f) {
            var sModelPath = "/values/" + f.role + "/" + f.field_id;
            var sBindPath  = "form>" + sModelPath;
            var oFormModel = this.getView().getModel("form");
            var aCols        = f.gridColumns || [];
            var aPreviewCols = aCols.slice(0, 4);
            var sEditPath = this._gridEditPath(f);
            var fnIsEdit = function (b) { return b === true; };
            this._ensureBlankGridRows(f);
            // + (opens the popup editor for a new row, which fills the first blank row) and
            // the pencil sit in the header of the last column, level with the label
            var oBar = this._gridButtonBar(f, function () { this._openGridRowDialog(f, null); }.bind(this));

            var oTable = new Table({
                noDataText: "No rows yet.",
                growing: false,
                fixedLayout: false,
                columns: aPreviewCols.map(function (gc) {
                    return new Column({ header: new Label({ text: gc.description, design: "Bold" }) });
                }).concat([ new Column({ hAlign: "End", width: "4.5rem", styleClass: "mdmGridBtnCol", header: oBar }) ]),
                items: {
                    path: sBindPath,
                    templateShareable: false,
                    template: new ColumnListItem({
                        // a row opens in the popup editor only in edit mode (pencil); in
                        // display mode a filled row opens it read-only, to see every column
                        type: this._isLockedRole(f.role) ? "Navigation"
                            : { path: sEditPath, formatter: function (b) { return b === true ? "Navigation" : "Inactive"; } },
                        press: function (oEv) {
                            var oRowCtx = oEv.getSource().getBindingContext("form");
                            var iIdx = parseInt(oRowCtx.getPath().split("/").pop(), 10);
                            this._openGridRowDialog(f, iIdx);
                        }.bind(this),
                        cells: aPreviewCols.map(function (gc) {
                            return new Text({ text: "{form>" + gc.column_name + "}" });
                        }).concat([
                            new Button({
                                icon: "sap-icon://delete",
                                type: "Transparent",
                                tooltip: "Remove row",
                                visible: { path: sEditPath, formatter: function (b) { return b === true; } },
                                press: function (oEv) {
                                    var oRowCtx = oEv.getSource().getBindingContext("form");
                                    var iIdx = parseInt(oRowCtx.getPath().split("/").pop(), 10);
                                    var aRows = (oFormModel.getProperty(sModelPath) || []).slice();
                                    aRows.splice(iIdx, 1);
                                    oFormModel.setProperty(sModelPath, this._withBlankGridRows(aRows, aCols));
                                }.bind(this)
                            })
                        ])
                    })
                }
            }).addStyleClass("sapMDMFormalTable mdmCompactRows mdmGridTable");

            var oBox = new VBox({ items: [oTable] });
            oBox.addStyleClass("sapUiTinyMarginTop");
            return oBox;
        },

        // Rebuilt fresh on every call (see the note inside for why a cached,
        // reused-per-field dialog turned out to be unsafe). Used for both
        // Add and Edit. iRowIndex: null/undefined → Add mode. A row index →
        // Edit mode, pre-filled from that row's current values.
        _openGridRowDialog: function (f, iRowIndex) {
            var sModelPath = "/values/" + f.role + "/" + f.field_id;
            var oFormModel = this.getView().getModel("form");
            var aCols = f.gridColumns || [];
            var bEdit = (iRowIndex !== null && iRowIndex !== undefined);

            // Rebuilt fresh every time, not cached per field_id — a cached
            // dialog's controls were built against whatever grid_columns
            // existed the FIRST time it was opened in this session. If a
            // column is added or removed after that (e.g. editing the
            // field's Grid Columns in Field Master, then coming back to
            // Create BP without a full page reload), the cached control
            // list no longer matches the current one, and indexing into a
            // column that didn't exist yet returns undefined — calling
            // .setValue() on that is exactly the "Cannot read properties of
            // undefined (reading 'setValue')" crash. Rebuilding avoids the
            // whole class of staleness this caching introduced; a handful
            // of Input/CheckBox controls is cheap enough to not need the
            // cache in the first place.
            this._oGridRowDialogs = this._oGridRowDialogs || {};
            if (this._oGridRowDialogs[f.field_id]) {
                this._oGridRowDialogs[f.field_id].destroy();
                delete this._oGridRowDialogs[f.field_id];
            }

            var oSimpleForm = new SimpleForm({
                editable: true,
                layout: "ResponsiveGridLayout",
                labelSpanXL: 4, labelSpanL: 4, labelSpanM: 4, labelSpanS: 12,
                columnsXL: 1, columnsL: 1, columnsM: 1
            });
            var aCtrls = aCols.map(function (gc) {
                var oCtrl = this._gridCellStandaloneControl(gc);
                oSimpleForm.addContent(new Label({ text: gc.description }));
                oSimpleForm.addContent(oCtrl);
                return oCtrl;
            }.bind(this));

            var oDefaultCol = this._findDefaultFlagColumn(aCols);
            var oDialog = new Dialog({
                contentWidth: "32rem",
                content: [oSimpleForm],
                beginButton: new Button({
                    type: "Emphasized",
                    press: function () {
                        var oRow = {};
                        aCols.forEach(function (gc, i) {
                            oRow[gc.column_name] = this._getCtrlValue(aCtrls[i]);
                        }.bind(this));
                        var aRows = (oFormModel.getProperty(sModelPath) || []).slice();
                        var iIdx = oDialog._iEditingIndex;
                        if (iIdx !== null && iIdx !== undefined) {
                            aRows[iIdx] = oRow;
                        } else {
                            // a new row goes into the first blank row, else at the end
                            iIdx = aRows.findIndex(function (r) { return this._isBlankGridRow(r); }.bind(this));
                            if (iIdx < 0) { aRows.push(oRow); iIdx = aRows.length - 1; } else { aRows[iIdx] = oRow; }
                        }
                        oFormModel.setProperty(sModelPath, aRows);
                        if (oDefaultCol && this._isTruthyGridFlag(oRow[oDefaultCol.column_name])) {
                            this._enforceSingleDefaultFlag(sModelPath, oFormModel, oDefaultCol, iIdx);
                        }
                        oDialog.close();
                    }.bind(this)
                }),
                endButton: new Button({
                    text: "Cancel",
                    press: function () { oDialog.close(); }
                }),
                afterClose: function () { oDialog.destroy(); delete this._oGridRowDialogs[f.field_id]; }.bind(this)
            });
            oDialog.addStyleClass("sapUiSizeCompact");
            oDialog._aCtrls = aCtrls;
            this.getView().addDependent(oDialog);
            this._oGridRowDialogs[f.field_id] = oDialog;

            oDialog._iEditingIndex = bEdit ? iRowIndex : null;
            var bLockedRow = this._isLockedRole(f.role);
            oDialog.setTitle(f.description + (bLockedRow ? "" : bEdit ? " \u2014 Edit Row" : " \u2014 Add Row"));
            oDialog.getBeginButton().setText(bEdit ? "Save" : "Add");
            if (bLockedRow) {
                // display mode: the row's columns read-only, only Close
                this._lockForDisplay(oSimpleForm);
                oDialog.getBeginButton().setVisible(false);
                oDialog.getEndButton().setText("Close");
            }

            var oExistingRow = bEdit ? ((oFormModel.getProperty(sModelPath) || [])[iRowIndex] || {}) : {};
            aCols.forEach(function (gc, i) {
                this._setCtrlValue(oDialog._aCtrls[i], oExistingRow[gc.column_name]);
            }.bind(this));

            oDialog.open();
        },

        // Resolves a grid column to a lookup entity set. The Grid Columns
        // dialog offers two ways to point a column at a value list:
        // picking a Value Table (e.g. "Company Codes"), or typing a table
        // name directly into the free-text Source Table override.
        //
        // IMPORTANT: value_table_code is the Value Table's own ID (e.g.
        // "BT0005"), NOT a SAP table name — SOURCE_TO_LOOKUP is keyed
        // by SAP table names like "T001", so value_table_code itself can
        // never match anything in it. What DOES match is that Value
        // Table's own `source_table` (BT0005 -> T001), which the
        // service now projects separately as value_table_source. A
        // manually-typed Source Table override still wins when both are
        // set, same as a normal field's own resolution in _fieldControl.
        _resolveGridColumnEntitySet: function (gc) {
            // a Search Help column checks against its Search Help's Value Table
            if (gc.display_type === "SEARCH_HELP" && gc.search_help_code) { return "SH:" + gc.search_help_code; }
            var sKey = gc.source_table || gc.value_table_source;
            return (sKey && (SOURCE_TO_LOOKUP[sKey + "_" + gc.column_name] || SOURCE_TO_LOOKUP[sKey]))
                || (gc.search_help_code ? "SH:" + gc.search_help_code : null);
        },

        // Same data_type/display_type branching as _gridCellControl, but
        // unbound — this dialog isn't tied to a live row context (it can be
        // adding a brand new row that doesn't exist in the array yet), so
        // values are read/written directly via _getCtrlValue/_setCtrlValue
        // instead of a binding path.
        _gridCellStandaloneControl: function (gc) {
            if (gc.data_type === "BOOLEAN" || gc.display_type === "CHECKBOX") {
                return new CheckBox();
            }
            if (gc.data_type === "DATE" || gc.display_type === "DATEPICKER") {
                return new DatePicker({ width: "100%" });
            }
            if (gc.display_type === "DROPDOWN" || gc.display_type === "SEARCH_HELP") {
                var sEntitySet = this._resolveGridColumnEntitySet(gc);

                if (gc.display_type === "DROPDOWN") {
                    var oCombo = new ComboBox({
                        width: "100%",
                        placeholder: (sEntitySet || (gc.options && gc.options.length)) ? "Select\u2026" : "No value list configured"
                    });
                    if (gc.options && gc.options.length) {
                        gc.options.forEach(function (v) { oCombo.addItem(new Item({ key: v.code, text: v.text })); });
                    } else if (sEntitySet) {
                        this._loadValueList(sEntitySet).then(function (aVals) {
                            aVals.forEach(function (v) { oCombo.addItem(new Item({ key: v.code, text: v.text })); });
                        }).catch(function () {});
                    }
                    return oCombo;
                }

                var oVhInput = new Input({
                    width: "100%", valueHelpOnly: false, showValueHelp: true,
                    maxLength: gc.length || 0,
                    placeholder: sEntitySet ? "Type or search\u2026" : "Enter value\u2026"
                });
                if (sEntitySet) {
                    this._loadValueList(sEntitySet);
                    oVhInput.attachChange(function (oEv) {
                        var sTyped = (oEv.getParameter("value") || "").trim();
                        var oSrc = oEv.getSource();
                        var sLenErr = this._runValidation(gc, sTyped, true);
                        if (sLenErr) { oSrc.setValueState("Error"); oSrc.setValueStateText(sLenErr); return; }
                        if (!sTyped) { oSrc.setValueState("None"); return; }
                        this._checkTypedListValue(oSrc, gc, sEntitySet, sTyped);
                    }.bind(this));
                }
                if (gc.length) {
                    oVhInput.attachLiveChange(function (oEv) {
                        var sVal = oEv.getParameter("value");
                        this._applyValidation(oEv.getSource(), gc, sVal, true);
                    }.bind(this));
                }
                oVhInput.attachValueHelpRequest(function () {
                    this._openFieldVHDialog(
                        { field_id: gc.column_name, description: gc.description },
                        sEntitySet,
                        function (sCode) { oVhInput.setValue(sCode); },
                        oVhInput
                    );
                }.bind(this));
                return oVhInput;
            }
            var oCtrl = new Input({
                width: "100%",
                type: gc.data_type === "INTEGER" || gc.data_type === "DECIMAL" ? "Number" : "Text",
                maxLength: gc.length || 0
            });
            if (gc.length || (gc.valFn && gc.valTrigger !== "SAVE")) {
                oCtrl.attachLiveChange(function (oEv) {
                    var sVal = oEv.getParameter("value");
                    this._applyValidation(oEv.getSource(), gc, sVal, true);
                }.bind(this));
            }
            return oCtrl;
        },
        // A CheckBox bound to a form value. Values arrive as text ("" for a new
        // field, "true"/"false" or "X" from a saved request) or as booleans (S/4
        // load), but "selected" only takes booleans — so the binding converts,
        // and a click writes true / false back to the model.
        // sPath: binding string, e.g. "{form>/values/ROLE/FIELD}".
        _boolCheckBox: function (sPath, mSettings) {
            var toBool = function (v) {
                return v === true || v === 1 || (typeof v === "string" && /^(true|x|1)$/i.test(v.trim()));
            };
            var oCb = new CheckBox(Object.assign({
                selected: { path: sPath.replace(/^{|}$/g, ""), formatter: toBool }
            }, mSettings || {}));
            oCb.attachSelect(function (oEv) {
                var oB = oCb.getBinding("selected");
                if (oB && oB.getModel()) { oB.getModel().setProperty(oB.getPath(), oEv.getParameter("selected"), oB.getContext()); }
            });
            return oCb;
        },
        _getCtrlValue: function (oCtrl) {
            return (oCtrl instanceof CheckBox) ? oCtrl.getSelected() : oCtrl.getValue();
        },
        _setCtrlValue: function (oCtrl, vVal) {
            if (oCtrl instanceof CheckBox) {
                oCtrl.setSelected(vVal === true || vVal === "true");
            } else {
                oCtrl.setValue(vVal || "");
            }
        },

        // One cell control for a grid column, bound relative to its row
        // context. Mirrors the same data_type/display_type branching
        // _fieldControl uses for a normal field, including DROPDOWN/
        // SEARCH_HELP value-help — resolved via the column's own
        // source_table through the same SOURCE_TO_LOOKUP map normal fields
        // use (see _resolveGridColumnEntitySet).
        // sExplicitRowBindPath: absolute path to a specific row (e.g. from
        // the single-record view, which always refers to one known row) —
        // when omitted, falls back to the relative "{form>column_name}"
        // path resolved against the surrounding row context (table cells,
        // where each row supplies its own binding context via the
        // ColumnListItem template).
        // oDefaultCol: the field's default-flag column if it has one (see
        // _findDefaultFlagColumn) — when gc IS that column, checking it
        // clears the flag on every other row (_enforceSingleDefaultFlag),
        // same as SAP GUI auto-unchecking a previous Standard Address.
        _gridCellControl: function (f, gc, sExplicitRowBindPath, oDefaultCol) {
            var sPath = sExplicitRowBindPath
                ? "{" + sExplicitRowBindPath + "/" + gc.column_name + "}"
                : "{form>" + gc.column_name + "}";
            var bIsDefaultFlag = oDefaultCol && gc.column_name === oDefaultCol.column_name;

            if (gc.data_type === "BOOLEAN" || gc.display_type === "CHECKBOX") {
                var oCheckBox = this._boolCheckBox(sPath);
                if (bIsDefaultFlag) {
                    oCheckBox.attachSelect(function (oEv) {
                        if (!oEv.getParameter("selected")) { return; }
                        var oRowCtx = sExplicitRowBindPath
                            ? null
                            : oEv.getSource().getBindingContext("form");
                        var sModelPath = "/values/" + f.role + "/" + f.field_id;
                        var oFormModel = this.getView().getModel("form");
                        var iKeepIdx = oRowCtx
                            ? parseInt(oRowCtx.getPath().split("/").pop(), 10)
                            : parseInt(sExplicitRowBindPath.split("/").pop(), 10);
                        this._enforceSingleDefaultFlag(sModelPath, oFormModel, oDefaultCol, iKeepIdx);
                    }.bind(this));
                }
                return oCheckBox;
            }
            if (gc.data_type === "DATE" || gc.display_type === "DATEPICKER") {
                return new DatePicker({ value: sPath, width: "100%" });
            }

            if (gc.display_type === "DROPDOWN" || gc.display_type === "SEARCH_HELP") {
                var sEntitySet = this._resolveGridColumnEntitySet(gc);

                if (gc.display_type === "DROPDOWN") {
                    var oCombo = new ComboBox({
                        selectedKey: sPath, width: "100%",
                        placeholder: (sEntitySet || (gc.options && gc.options.length)) ? "Select\u2026" : "No value list configured"
                    });
                    if (gc.options && gc.options.length) {
                        gc.options.forEach(function (v) { oCombo.addItem(new Item({ key: v.code, text: v.text })); });
                    } else if (sEntitySet) {
                        this._loadValueList(sEntitySet).then(function (aVals) {
                            aVals.forEach(function (v) { oCombo.addItem(new Item({ key: v.code, text: v.text })); });
                        }).catch(function () {});
                    }
                    return oCombo;
                }

                // SEARCH_HELP: Input with VH button — allows typing OR picking,
                // same as a normal field's equivalent.
                var oVhInput = new Input({
                    value: sPath, valueHelpOnly: false, showValueHelp: true, width: "100%",
                    maxLength: gc.length || 0,
                    placeholder: sEntitySet ? "Type or search\u2026" : "Enter value\u2026"
                });
                if (gc.length) {
                    oVhInput.attachLiveChange(function (oEv) {
                        var sVal = oEv.getParameter("value");
                        this._applyValidation(oEv.getSource(), gc, sVal, true);
                    }.bind(this));
                }
                if (sEntitySet) {
                    this._loadValueList(sEntitySet);
                    oVhInput.attachChange(function (oEv) {
                        var sTyped = (oEv.getParameter("value") || "").trim();
                        var oSrc = oEv.getSource();

                        // Length violation takes priority over the entity-list check.
                        var sLenErr = this._runValidation(gc, sTyped, true);
                        if (sLenErr) {
                            oSrc.setValueState("Error");
                            oSrc.setValueStateText(sLenErr);
                            return;
                        }

                        if (!sTyped) { oSrc.setValueState("None"); return; }
                        this._checkTypedListValue(oSrc, gc, sEntitySet, sTyped);
                    }.bind(this));
                }
                oVhInput.attachValueHelpRequest(function (oVhEv) {
                    // The input in a table row is a CLONE of this template
                    // control: the row's binding context lives on the clone
                    // (the event source), not on oVhInput, so use the source.
                    var oVhCell = oVhEv.getSource();
                    this._openFieldVHDialog(
                        { field_id: gc.column_name, description: gc.description },
                        sEntitySet,
                        function (sCode) {
                            var oFormModel = this.getView().getModel("form");
                            if (sExplicitRowBindPath) {
                                oFormModel.setProperty(sExplicitRowBindPath.replace(/^form>/, "") + "/" + gc.column_name, sCode);
                            } else {
                                var oRowCtx = oVhCell.getBindingContext("form");
                                if (oRowCtx) {
                                    oFormModel.setProperty(oRowCtx.getPath() + "/" + gc.column_name, sCode);
                                }
                            }
                        }.bind(this),
                        oVhCell
                    );
                }.bind(this));
                return oVhInput;
            }

            var oCellInput = new Input({
                value: sPath, width: "100%",
                type: gc.data_type === "INTEGER" || gc.data_type === "DECIMAL" ? "Number" : "Text",
                maxLength: gc.length || 0
            });
            if (gc.length || (gc.valFn && gc.valTrigger !== "SAVE")) {
                oCellInput.attachLiveChange(function (oEv) {
                    var sVal = oEv.getParameter("value");
                    this._applyValidation(oEv.getSource(), gc, sVal, true);
                }.bind(this));
            }
            return oCellInput;
        },

        // Generic Field Value Help Dialog — opens a searchable table of values
        // for any SEARCH_HELP field. Reused for all fields with display_type = SEARCH_HELP.
        // fnOnSelect: optional. When provided, called with the selected
        // code instead of writing to form>/values/{role}/{field_id} — used
        // by grid cells (_gridCellControl / _gridCellStandaloneControl),
        // which need to write into a specific row's path (or, in the popup
        // dialog's case, a standalone unbound control) rather than a
        // top-level field's flat value.
        _openFieldVHDialog: function (f, sEntitySet, fnOnSelect, oSrcInput) {
            this._oFieldVHSrc = oSrcInput || null;   // its error state is cleared when a value is picked
            var oView = this.getView();
            this._oFieldVHMeta = f;
            this._fnFieldVHOnSelect = fnOnSelect || null;

            if (!this._oFieldVHModel) {
                this._oFieldVHModel = new JSONModel({ items: [], allItems: [], busy: false, title: "", showDesc: true, keyLabel: "Key", descLabel: "Description" });
            }
            this._oFieldVHModel.setProperty("/title", f.description || f.field_id);
            this._loadFieldVHColumns(f, sEntitySet);
            this._oFieldVHModel.setProperty("/busy", !!sEntitySet);
            this._oFieldVHModel.setProperty("/items", []);

            if (!this._oFieldVHDialog) {
                Fragment.load({
                    id        : oView.getId(),
                    name      : "mdm.portal.view.Fragment.FieldvhDialog",
                    controller: this
                }).then(function (oDialog) {
                    this._oFieldVHDialog = oDialog;
                    oView.addDependent(oDialog);
                    oDialog.setModel(this._oFieldVHModel, "fieldVH");
                    this._loadFieldVHItems(sEntitySet);
                    oDialog.open();
                }.bind(this));
            } else {
                this._oFieldVHDialog.setModel(this._oFieldVHModel, "fieldVH");
                // Reset the search field
                var oSearch = this._oFieldVHDialog.getSubHeader().getContentMiddle()[0];
                if (oSearch) { oSearch.setValue(""); }
                this._loadFieldVHItems(sEntitySet);
                this._oFieldVHDialog.open();
            }
        },

        // Search Help definition + its value table rows, cached per search help id.
        // Returns Promise<{ fields:[{pos,tech,desc,imp,exp,ref}], rows:[{f:[f1..f4], text}], keyPos }>.
        // All active entries are loaded and listed; there is no max-results cap.
        _loadShData: function (sShId, bFresh) {
            this._mShData = this._mShData || {};
            if (this._mShData[sShId] && !bFresh) { return this._mShData[sShId]; }
            var oModel = this.getOwnerComponent().getModel();
            var p = oModel.bindContext("/SearchHelps('" + sShId + "')", null, { $$groupId: "$direct" }).requestObject().then(function (oSh) {
                if (!oSh) { return { fields: [], rows: [], keyPos: 1 }; }
                var sVt = oSh.value_table_value_table_id;
                return Promise.all([
                    oModel.bindList("/SearchHelpFields", null, [new Sorter("position")],
                        [new Filter("search_help_search_help_id", FilterOperator.EQ, sShId)], { $$groupId: "$direct" }).requestContexts(0, 10),
                    oModel.bindList("/ValueTableEntries", null, [new Sorter("field1")],
                        [new Filter("value_table_value_table_id", FilterOperator.EQ, sVt), new Filter("is_active", FilterOperator.EQ, true)],
                        { $$groupId: "$direct" }).requestContexts(0, Infinity)
                ]).then(function (r) {
                    var aF = r[0].map(function (c) {
                        return { pos: c.getProperty("position"), tech: c.getProperty("technical_name") || "", desc: c.getProperty("description") || "",
                                 imp: !!c.getProperty("is_import"), exp: !!c.getProperty("is_export"), ref: c.getProperty("ref_field_field_id") || "" };
                    }).filter(function (f) { return f.tech; });
                    var oKey = aF.filter(function (f) { return f.exp; })[0] || aF[0];
                    var oData = {
                        fields: aF,
                        keyPos: oKey ? oKey.pos : 1,
                        rows: r[1].map(function (c) {
                            return { f: [c.getProperty("field1") || "", c.getProperty("field2") || "", c.getProperty("field3") || "", c.getProperty("field4") || "", c.getProperty("field5") || ""],
                                     text: c.getProperty("text") || "" };
                        })
                    };
                    // resolved copy, for synchronous typed-value checks (_matchListValue)
                    this._mShDataSync = this._mShDataSync || {};
                    this._mShDataSync[sShId] = oData;
                    return oData;
                }.bind(this));
            }.bind(this));
            this._mShData[sShId] = p;
            return p;
        },

        // ── Typed value of a Search Help / value-list field ───────────────
        // A Search Help field can be typed into as well as picked. The typed
        // value must be maintained in the reference data:
        //   "SH:<id>" — an active entry of the Search Help's Value Table, in the key
        //               (export) column, or matching an entry's text; the Search Help's
        //               import fields narrow the entries by the values already on
        //               the screen (e.g. Distribution Channel within the Sales Org).
        //   others    — a code (or its description) of the field's lookup list.
        // Case-insensitive. Returns null while the list is not loaded yet, otherwise
        // { ok, code (the maintained spelling), text (error message when !ok) }.
        _matchListValue: function (sEntitySet, sTyped, f) {
            var s = String(sTyped === undefined || sTyped === null ? "" : sTyped).trim();
            if (!s || !sEntitySet) { return null; }
            var sLow = s.toLowerCase();
            var sName = (f && f.description) || "this field";
            var fnEq = function (a) { return String(a || "").toLowerCase() === sLow; };

            if (String(sEntitySet).indexOf("SH:") === 0) {
                var d = (this._mShDataSync || {})[sEntitySet.slice(3)];
                if (!d) { return null; }
                var aFil = (f && f.role) ? this._shImportFilters(d, f) : [];
                var aRows = d.rows.filter(function (r) {
                    return aFil.every(function (x) { return String(r.f[x.pos - 1]).toLowerCase() === x.value.toLowerCase(); });
                });
                var oRow = aRows.filter(function (r) { return fnEq(r.f[d.keyPos - 1]); })[0]
                        || aRows.filter(function (r) { return r.text && fnEq(r.text); })[0];
                if (oRow) { return { ok: true, code: String(oRow.f[d.keyPos - 1]) }; }
                return { ok: false, text: "\"" + s + "\" is not maintained in the reference data of " + sName +
                    (aFil.length ? " for " + aFil.map(function (x) { return x.label + " " + x.value; }).join(", ") : "") +
                    ". Use the search icon to pick a valid value." };
            }

            var aList = (this._mValueListCache || {})[sEntitySet];
            if (!aList) { return null; }
            var oHit = aList.filter(function (v) { return fnEq(v.code); })[0]
                    || aList.filter(function (v) { return fnEq(v.text) || (v.desc && fnEq(v.desc)); })[0];
            if (oHit) { return { ok: true, code: String(oHit.code) }; }
            return { ok: false, text: "\"" + s + "\" is not in the " + sName + " list. Use the search icon to pick a valid value." };
        },

        // Checks the typed value of a Search Help input (loading the list first when
        // needed), shows the result on the control and replaces the typed text with
        // the maintained spelling of the code (e.g. "de" -> "DE").
        _checkTypedListValue: function (oSrc, f, sEntitySet, sTyped) {
            var fnApply = function () {
                if (oSrc.getValue().trim() !== sTyped) { return; }   // user typed on meanwhile
                var r = this._matchListValue(sEntitySet, sTyped, f);
                if (!r) { oSrc.setValueState("None"); return; }
                if (r.ok) {
                    if (r.code !== sTyped) { oSrc.setValue(r.code); }
                    oSrc.setValueState("None");
                    oSrc.setValueStateText("");
                } else {
                    oSrc.setValueState("Error");
                    oSrc.setValueStateText(r.text);
                }
                setTimeout(this._checkAndGateTabs.bind(this), 0);
            }.bind(this);
            if (this._matchListValue(sEntitySet, sTyped, f)) { fnApply(); return; }
            this._loadValueList(sEntitySet).then(fnApply).catch(function () { /* list unavailable */ });
        },

        // The screen field a search help field refers to, seen from field f. When that SAP
        // field is in several sections (copies with the same technical name), it is f
        // itself, else the one in f's section, else the field set on the search help.
        _shRef: function (sRef, f) {
            var mTech = this._mFieldTech || {}, mSec = (this._mRoleFieldSec || {})[f.role] || {};
            var sTech = mTech[sRef];
            if (!sTech || sRef === f.field_id) { return sRef; }
            if (mTech[f.field_id] === sTech) { return f.field_id; }
            return Object.keys(mSec).filter(function (s) {
                return mTech[s] === sTech && mSec[s] === mSec[f.field_id];
            })[0] || sRef;
        },

        // Import fields narrow the list: the current screen value of each import field's
        // reference field must match the value table column. Returns [{pos, value, label}].
        _shImportFilters: function (oData, f) {
            var oForm = this.getView().getModel("form");
            var aOut = [];
            oData.fields.forEach(function (sf) {
                if (!sf.imp || !sf.ref || !f || !f.role) { return; }
                var sRef = this._shRef(sf.ref, f);
                // the field's own value does not narrow its own list (all values stay pickable)
                if (sRef === f.field_id) { return; }
                var v = oForm.getProperty("/values/" + f.role + "/" + sRef);
                if (v === undefined || v === null || String(v).trim() === "") { return; }
                aOut.push({ pos: sf.pos, value: String(v).trim(), label: sf.desc || sf.tech });
            }.bind(this));
            return aOut;
        },

        // Columns of the dialog: key = first export field, description = the other named
        // fields of the row followed by the entry text.
        _loadFieldVHColumns: function (f, sEntitySet) {
            var oM = this._oFieldVHModel;
            oM.setProperty("/showDesc", true);
            oM.setProperty("/keyLabel", "Key");
            oM.setProperty("/descLabel", "Description");
            if (String(sEntitySet || "").indexOf("SH:") !== 0) { return; }
            this._loadShData(sEntitySet.slice(3)).then(function (d) {
                if (this._oFieldVHMeta !== f) { return; }
                var oKey = d.fields.filter(function (x) { return x.pos === d.keyPos; })[0];
                if (oKey) { oM.setProperty("/keyLabel", oKey.desc || oKey.tech); }
            }.bind(this)).catch(function () { /* keep the defaults */ });
        },

        _loadFieldVHItems: function (sEntitySet) {
            if (!sEntitySet) {
                this._oFieldVHModel.setProperty("/busy", false);
                this._oFieldVHModel.setProperty("/items", []);
                return;
            }
            var f = this._oFieldVHMeta;
            var pItems;
            if (String(sEntitySet).indexOf("SH:") === 0) {
                pItems = this._loadShData(sEntitySet.slice(3), true).then(function (d) {
                    var aFil = this._shImportFilters(d, f);
                    var sTitle = (f && (f.description || f.field_id)) || "";
                    this._oFieldVHModel.setProperty("/title", sTitle + (aFil.length ? "  (" + aFil.map(function (x) { return x.label + " = " + x.value; }).join(", ") + ")" : ""));
                    var aOut = [], mSeen = {};
                    d.rows.forEach(function (r) {
                        if (!aFil.every(function (x) { return String(r.f[x.pos - 1]).toLowerCase() === x.value.toLowerCase(); })) { return; }
                        var sCode = r.f[d.keyPos - 1];
                        if (!sCode) { return; }
                        // other named fields of the row are shown ahead of the text
                        var aExtra = d.fields.filter(function (x) { return x.pos !== d.keyPos; }).map(function (x) { return r.f[x.pos - 1]; }).filter(Boolean);
                        var sKeyId = r.f.join("|");
                        if (mSeen[sKeyId]) { return; }
                        mSeen[sKeyId] = true;
                        aOut.push({ code: String(sCode), text: aExtra.concat(r.text ? [r.text] : []).join(" \u00B7 "), row: r });
                    });
                    this._oFieldVHShData = d;
                    return aOut;
                }.bind(this));
            } else {
                this._oFieldVHShData = null;
                pItems = this._loadValueList(sEntitySet);
            }
            pItems.then(function (aVals) {
                // _loadValueList caches and returns the SAME array object on
                // every call for a given entity set (see _mValueListCache).
                // A plain .slice() copy gives /items a fresh reference on every load.
                this._oFieldVHModel.setProperty("/allItems", aVals);
                this._oFieldVHModel.setProperty("/items", aVals.slice());
                this._oFieldVHModel.setProperty("/busy", false);
            }.bind(this)).catch(function () {
                this._oFieldVHModel.setProperty("/busy", false);
            }.bind(this));
        },

        onFieldVHSearch: function (oEvent) {
            var sQuery    = (oEvent.getParameter("newValue") || "").toLowerCase();
            var aAllItems = this._oFieldVHModel.getProperty("/allItems") || [];
            this._oFieldVHModel.setProperty("/items", sQuery
                ? aAllItems.filter(function (o) {
                    return o.code.toLowerCase().includes(sQuery) ||
                           (o.text || "").toLowerCase().includes(sQuery);
                  })
                : aAllItems);
        },

        onFieldVHSelect: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("fieldVH");
            if (!oCtx) { return; }
            var oItem = oCtx.getObject();
            if (!oItem) { return; }
            if (this._fnFieldVHOnSelect) {
                this._fnFieldVHOnSelect(oItem.code);
            } else {
                var f = this._oFieldVHMeta;
                if (!f) { return; }
                var oForm = this.getView().getModel("form");
                var d = this._oFieldVHShData;
                var aExp = d && oItem.row ? d.fields.filter(function (x) { return x.exp && x.ref; }) : [];
                if (aExp.length && aExp.some(function (x) { return this._shRef(x.ref, f) === f.field_id; }.bind(this))) {
                    // Search Help export: every export field writes its value to its reference
                    // screen field (the field the help was opened from is one of them)
                    aExp.forEach(function (x) {
                        oForm.setProperty("/values/" + f.role + "/" + this._shRef(x.ref, f), oItem.row.f[x.pos - 1]);
                    }.bind(this));
                } else if (aExp.length) {
                    // The Search Help belongs to other fields (none of its exports points to the
                    // field it was opened from, e.g. a help shared by two fields): only this
                    // field gets the picked key; the other fields are left as they are.
                    oForm.setProperty("/values/" + f.role + "/" + f.field_id, oItem.code);
                } else {
                    // Write selected key into form model, namespaced by the field's role
                    oForm.setProperty("/values/" + f.role + "/" + f.field_id, oItem.code);
                }
            }
            // a picked value comes from the reference data: clear any earlier "not maintained" error
            if (this._oFieldVHSrc) {
                this._oFieldVHSrc.setValueState("None");
                this._oFieldVHSrc.setValueStateText("");
            }
            this._oFieldVHDialog.close();
            setTimeout(this._checkAndGateTabs.bind(this), 0);
        },

        onFieldVHCancel: function () {
            this._oFieldVHDialog.close();
        },

        // Load (and cache) a reference list's values for dropdowns + validation.
        // Results are stored in both _mValueCache (promise) and _mValueListCache (resolved array).
        _loadValueList: function (sEntitySet) {
            this._mValueCache     = this._mValueCache     || {};
            this._mValueListCache = this._mValueListCache || {};
            if (this._mValueCache[sEntitySet]) { return this._mValueCache[sEntitySet]; }

            var oModel = this.getOwnerComponent().getModel();

            // "SH:<id>" = the entries of the Search Help's Value Table. The key is the
            // first export field (field 1 when none); the list serves dropdowns and
            // typed-value validation, the help dialog builds its own rows (_loadFieldVHItems).
            if (String(sEntitySet).indexOf("SH:") === 0) {
                var pSh = this._loadShData(sEntitySet.slice(3)).then(function (d) {
                    var aVals = [], mSeen = {};
                    d.rows.forEach(function (r) {
                        var sCode = r.f[d.keyPos - 1];
                        if (!sCode || mSeen[sCode]) { return; }
                        mSeen[sCode] = true;
                        aVals.push({ code: String(sCode), text: String(sCode) + (r.text ? " \u2014 " + r.text : "") });
                    });
                    this._mValueListCache[sEntitySet] = aVals;
                    return aVals;
                }.bind(this));
                this._mValueCache[sEntitySet] = pSh;
                return pSh;
            }

            // "FO:<field id>" = the values typed on the field's Dropdown Values tab
            if (String(sEntitySet).indexOf("FO:") === 0) {
                var pFo = oModel.bindList("/FieldOptions", null, [new Sorter("sequence")],
                    [new Filter("field_field_id", FilterOperator.EQ, sEntitySet.slice(3))])
                    .requestContexts(0, 2000).then(function (aCtx) {
                        var aVals = aCtx.map(function (c) {
                            var sKey = c.getProperty("option_key");
                            return { code: sKey, text: sKey, desc: c.getProperty("option_text") || "" };
                        });
                        this._mValueListCache[sEntitySet] = aVals;
                        return aVals;
                    }.bind(this));
                this._mValueCache[sEntitySet] = pFo;
                return pFo;
            }

            var p = oModel.bindList("/" + sEntitySet, null, [new Sorter("code")], [
                new Filter("active", FilterOperator.EQ, true)
            ]).requestContexts(0, 1000).then(function (aCtx) {
                var aVals = aCtx.map(function (c) {
                    var sCode = c.getProperty("code");
                    return { code: sCode, text: sCode + " \u2014 " + (c.getProperty("description") || "") };
                });
                // Store resolved array for synchronous validation in attachChange
                this._mValueListCache[sEntitySet] = aVals;
                return aVals;
            }.bind(this));
            this._mValueCache[sEntitySet] = p;
            return p;
        },

        // ── Save / cancel ────────────────────────────────────────────
        _recomputeCanSave: function () {
            var bOk = this._oRt.getProperty("/started")
                && (this._oRt.getProperty("/roleKeys") || []).length > 0
                && !!this._oRt.getProperty("/bpAgId");
            this._oRt.setProperty("/canSave", bOk);
        },

        onSaveDraft: function () {
            // BP Account Group is marked required on screen (red asterisk).
            // Checking it here gives the user immediate feedback instead of
            // a round-trip just to learn the same thing from the server —
            // the server still enforces this independently as the
            // authoritative check (see SaveBPChangeRequest), this is purely
            // a faster client-side short-circuit for the common case.
            if (!this._oRt.getProperty("/bpAgId")) {
                MessageBox.warning("Please select a Grouping before saving.");
                return;
            }
            var sFlowProblem = this._flowProblem(false);
            if (sFlowProblem) { MessageBox.warning(sFlowProblem); return; }
            // A draft may be incomplete and may still have problems (Length, value
            // list, validation rules): it is saved with them as warnings, so the data
            // entered is not lost. They must be fixed before the request is submitted
            // (Save & Create runs the same checks and blocks).
            var aProblems = this._validateRequired(false).concat(this._aValNotes || []);
            if (!aProblems.length) { this._saveCR(false); return; }
            MessageBox.warning(
                "The draft has the following problems. They must be fixed before the request " +
                "is submitted:\n\n" + aProblems.join("\n") + "\n\nSave the draft anyway?",
                {
                    title           : "Save Draft",
                    actions         : ["Save Draft", MessageBox.Action.CANCEL],
                    emphasizedAction: "Save Draft",
                    onClose         : function (sAction) {
                        if (sAction === "Save Draft") { this._saveCR(false); }
                    }.bind(this)
                }
            );
        },

        onSaveCreate: function () {
            var sFlowProblem = this._flowProblem(true);
            if (sFlowProblem) { MessageBox.warning(sFlowProblem); return; }
            var aMissing = this._validateRequired(true);
            if (aMissing.length) {
                MessageBox.warning("Please fix the following before submitting:\n\n" + aMissing.join("\n"));
                return;
            }
            // SAP Level Validation: one POST with every mapped check before submitting.
            // E / T block and are shown on the field; W joins the "Please note" list.
            this._oRt.setProperty("/busy", true);
            this._runSapChecks().then(function (aSapNotes) {
                if (aSapNotes === null) { this._oRt.setProperty("/busy", false); return; }   // blocked: errors already shown
                return this._checkUnmappedFields().then(function (aUnmapped) {
                    this._oRt.setProperty("/busy", false);
                    this._confirmSaveCreate(aSapNotes, aUnmapped);
                }.bind(this));
            }.bind(this));
        },

        // Calls CheckUnmappedFields with the values on screen. Resolves to one line per
        // filled field that has no API mapping (it is saved, but not sent to S/4HANA).
        // A failed check never stops the submit: it resolves to [].
        _checkUnmappedFields: function () {
            var aFv = this._collectRequestRows().fieldValues.map(function (fv) {
                return {
                    role_id    : fv.role_id,
                    instance_no: fv.instance_no || 1,
                    field_id   : fv.field_id,
                    column_name: fv.column_name || "",
                    new_value  : fv.new_value === undefined || fv.new_value === null ? "" : String(fv.new_value)
                };
            });
            if (!aFv.length) { return Promise.resolve([]); }
            var sUrl = this.getOwnerComponent().getModel().getServiceUrl().replace(/\/$/, "") + "/CheckUnmappedFields";
            var mRoleMeta = this._mRoleMeta || {};
            return fetch(sUrl, {
                method : "POST",
                headers: { "Content-Type": "application/json", "Accept": "application/json" },
                body   : JSON.stringify({ bp_category: this._oRt.getProperty("/categoryId") || "", field_values: aFv })
            }).then(function (oResp) {
                return oResp.json().then(function (o) {
                    if (!oResp.ok) { throw new Error((o && o.error && o.error.message) || ("HTTP " + oResp.status)); }
                    return (o && o.value) || [];
                });
            }).then(function (aRes) {
                return aRes.map(function (r) {
                    var sRole = (mRoleMeta[r.role_id] || {}).description || r.role_id;
                    return "• " + r.description +
                        (r.column_name ? " / " + (r.column_description || r.column_name) : "") +
                        " (" + r.technical_name + (r.column_name ? "-" + r.column_name : "") + ")" +
                        (sRole ? " — " + sRole : "") +
                        (r.values > 1 ? " — " + r.values + " values" : "");
                });
            }).catch(function (oErr) {
                console.warn("[CheckUnmappedFields] The check could not be run:", oErr);
                return [];
            });
        },

        // Calls RunSapChecks with the values on screen (grid cells are not checked).
        // Resolves to the W messages, or to null when an E / T result blocks the save.
        _runSapChecks: function () {
            var bAny = this._aAllAssignments.some(function (a) { return a.sapCheckId && a.status !== "SUPPRESS"; });
            if (!bAny) { return Promise.resolve([]); }
            var oAllValues = this.getView().getModel("form").getProperty("/values") || {};
            var aFv = [], mSeen = {}, mDesc = {};
            this._aAllAssignments.forEach(function (a) {
                mDesc[a.field_id] = a.description;
                if (a.grid || a.status === "SUPPRESS" || mSeen[a.role + "|" + a.field_id]) { return; }
                mSeen[a.role + "|" + a.field_id] = true;
                var v = (oAllValues[a.role] || {})[a.field_id];
                if (v === undefined || v === null || !String(v).trim()) { return; }
                aFv.push({ role_id: a.role, instance_no: 1, field_id: a.field_id, column_name: "", new_value: String(v) });
            });
            var sUrl = this.getOwnerComponent().getModel().getServiceUrl().replace(/\/$/, "") + "/RunSapChecks";
            return fetch(sUrl, {
                method : "POST",
                headers: { "Content-Type": "application/json", "Accept": "application/json" },
                body   : JSON.stringify({ cr_id: this._oRt.getProperty("/crId") || null, field_values: aFv })
            }).then(function (oResp) {
                return oResp.json().then(function (o) {
                    if (!oResp.ok) { throw new Error((o && o.error && o.error.message) || ("HTTP " + oResp.status)); }
                    return (o && o.value) || [];
                });
            }).then(function (aRes) {
                var aErr = [], aWarn = [];
                aRes.forEach(function (r) {
                    if (r.status === "OK") { return; }
                    var sLine = "• " + (mDesc[r.field_id] || r.field_id) + ": " + (r.message || r.status);
                    if (r.status === "W") { aWarn.push(sLine); }
                    else if (r.status === "T") { aErr.push(sLine + " (technical error — contact the SAP team)"); }
                    else { aErr.push(sLine); }
                    this._showSapMessageOnField(r);
                }.bind(this));
                if (aErr.length) {
                    MessageBox.error("SAP validation failed. Please fix the following before submitting:\n\n" + aErr.join("\n"));
                    return null;
                }
                return aWarn;
            }.bind(this)).catch(function (oErr) {
                MessageBox.error("SAP validation could not be run:\n" + ((oErr && oErr.message) || String(oErr)));
                return null;
            });
        },

        // Shows an SAP check result (W / E / T) on the control of its FieldRef (role + field).
        _showSapMessageOnField: function (r) {
            var oCtl = null;
            var sPath = "/values/" + r.role_id + "/" + r.field_id;
            this.getView().findAggregatedObjects(true, function (o) {
                if (oCtl || !o.getBinding || !o.setValueState) { return false; }
                var oB = o.getBinding("value") || o.getBinding("selectedKey");
                if (oB && oB.getModel && oB.getModel() === this.getView().getModel("form") && oB.getPath() === sPath) { oCtl = o; }
                return false;
            }.bind(this));
            if (!oCtl) { return; }
            oCtl.setValueState(r.status === "W" ? "Warning" : "Error");
            oCtl.setValueStateText("SAP: " + (r.message || r.status));
        },

        _confirmSaveCreate: function (aSapNotes, aUnmapped) {
            var bResubmit   = this._oRt.getProperty("/resubmit");
            var bInApproval = this._oRt.getProperty("/inApproval");
            // Warning / Information messages of validation rules and SAP checks do not block — show them here
            var aNotes = (this._aValNotes || []).concat(aSapNotes || []);
            var sNotes = aNotes.length ? "\n\nPlease note:\n" + aNotes.join("\n") : "";
            // Filled fields without an API mapping: saved with the request, but not sent to S/4HANA
            var bUnmapped = !!(aUnmapped && aUnmapped.length);
            if (bUnmapped) {
                sNotes += "\n\nWarning: the following field(s) are filled but have no API mapping. " +
                    "They are saved with the request but are NOT sent to S/4HANA:\n" + aUnmapped.join("\n");
            }
            MessageBox[bUnmapped ? "warning" : "confirm"](
                (bInApproval
                    ? "Save the changes to this request?\n\nIt stays in approval and the approver sees the new data."
                    : bResubmit
                    ? "Resubmit the corrected request?\n\nIt will go through the full approval process " +
                      "again and is posted to S/4HANA once the last approval is given."
                    : "Submit this change request for approval?") + sNotes,
                {
                    title  : bInApproval ? "Save Changes" : bResubmit ? "Save & Resubmit" : "Save & Create",
                    actions: [MessageBox.Action.YES, MessageBox.Action.NO],
                    onClose: function (sAction) {
                        if (sAction === MessageBox.Action.YES) { this._saveCR(true); }
                    }.bind(this)
                }
            );
        },

        // ── Core save logic ──────────────────────────────────────────
        _saveCR: function (bSubmit) {
            var oRt       = this._oRt;
            var oRows       = this._collectRequestRows();
            var aCRBPRoles  = oRows.roles;
            var aCRFieldVals = oRows.fieldValues;

            // ── 4. Assemble the full payload ─────────────────────────
            var oPayload = {
                cr_id                : oRt.getProperty("/crId") || "",
                request_type         : this._requestType(),
                bp_category          : oRt.getProperty("/categoryId") || "",
                account_group        : oRt.getProperty("/bpAgId") || "",
                reference_object_no  : (oRt.getProperty("/extendBpData/bp_number")) || "",
                bp_number            : oRt.getProperty("/bpNumber") || "",
                business_justification: "",
                priority             : oRt.getProperty("/priority") || "NORMAL",
                submit               : bSubmit,
                bp_roles             : aCRBPRoles,
                field_values         : aCRFieldVals
            };
            return this._postCR(oPayload, bSubmit);
        },

        // The CRBPRole and CRFieldValue rows of the request as it is on the screen:
        // { roles: [...], fieldValues: [...] } in the shape of SaveBPChangeRequest.
        _collectRequestRows: function () {
            var oRt       = this._oRt;
            var oFormVals = this.getView().getModel("form").getProperty("/values") || {};

            // ── 1. Collect all resolved role IDs ─────────────────────
            var aPickedKeys = oRt.getProperty("/roleKeys") || [];
            var aAllRoleIds = [];
            this._aAllAssignments.forEach(function (a) {
                if (aAllRoleIds.indexOf(a.role) < 0) { aAllRoleIds.push(a.role); }
            });
            Object.keys(this._mRolePrereqFields || {}).forEach(function (sRoleId) {
                if (aAllRoleIds.indexOf(sRoleId) < 0) { aAllRoleIds.push(sRoleId); }
            });

            // The fields of a role whose values are saved: its prerequisite fields
            // (always, also when they are not in the role's Field Assignment or are
            // suppressed there) and its assigned fields that are not suppressed.
            var fnSavedFields = function (sRoleId) {
                var aPrereq = this._mRolePrereqFields[sRoleId] || [];
                var mPrereq = {};
                aPrereq.forEach(function (f) { mPrereq[f.field_id] = true; });
                return aPrereq.concat(this._aAllAssignments.filter(function (a) {
                    return a.role === sRoleId && a.status !== "SUPPRESS" && !mPrereq[a.field_id];
                }));
            }.bind(this);

            // ── 2. Build CRBPRole rows — one per role per instance ───
            // _mRoleInstances[roleId] = array of { instance_no, key1, key2, fieldValues }
            // If no multi-instance data exists, default to instance_no = 1
            var aCRBPRoles  = [];
            var aCRFieldVals = [];
            var mSeen = {};  // prevent duplicate field rows

            // Build a set of prereq field IDs per role for quick lookup
            var mPrereqSet = {};
            aAllRoleIds.forEach(function (sRoleId) {
                var aPrereqFlds = this._mRolePrereqFields[sRoleId] || [];
                mPrereqSet[sRoleId] = {};
                aPrereqFlds.forEach(function (f) { mPrereqSet[sRoleId][f.field_id] = true; });
            }.bind(this));

            aAllRoleIds.forEach(function (sRoleId) {
                var bAutoPull   = aPickedKeys.indexOf(sRoleId) < 0;
                var aInstances  = (this._mRoleInstances && this._mRoleInstances[sRoleId])
                    ? this._mRoleInstances[sRoleId]
                    : null;
                // Instances read from S/4 (GetBPRoleInstances — they carry
                // a field_values JSON, not a fieldValues snapshot) only feed
                // the "Show extensions" picker: the form holds the ONE
                // combination being edited or added, the rest stays as it is
                // in S/4. So only the form's values are sent, as one instance.
                if (aInstances && aInstances.length && aInstances[0].fieldValues === undefined) {
                    aInstances = null;
                }

                if (aInstances && aInstances.length) {
                    // ── Multi-instance: one CRBPRole row per instance ─
                    // "oFvs" is a frozen snapshot taken when the CR/BP instances were
                    // first loaded (_loadExistingCR / _loadAndRenderExtStrip) — it is
                    // never updated as the user types. The "form" model IS live-edited
                    // (two-way bound to the on-screen inputs), so for whichever instance
                    // is actually being edited right now, its values must win — otherwise
                    // every edit to an already-filled field is silently discarded and the
                    // request keeps saving the original value. Plain CREATE-mode drafts
                    // only ever have a single instance, which is always "active"; in
                    // EXTEND mode only the instance picked via the instances dialog
                    // (roleInstance) is being edited, so untouched sibling instances must
                    // keep their own snapshot values.
                    var bIsExtend = this._oRt.getProperty("/mode") === "EXTEND";
                    aInstances.forEach(function (oInst) {
                        var iNo  = oInst.instance_no || 1;
                        var oFvs = oInst.fieldValues || {};
                        var bActiveInstance = !bIsExtend
                            || this._oRt.getProperty("/roleInstance/" + sRoleId) === iNo;

                        aCRBPRoles.push({
                            role_id    : sRoleId,
                            instance_no: iNo,
                            auto_pulled: bAutoPull
                        });

                        fnSavedFields(sRoleId).forEach(function (a) {
                            var mRoleVals = oFormVals[sRoleId] || {};
                            var sVal;
                            if (bActiveInstance && mRoleVals[a.field_id] !== undefined) {
                                sVal = mRoleVals[a.field_id];
                            } else if (oFvs[a.field_id] !== undefined) {
                                sVal = oFvs[a.field_id];
                            } else {
                                sVal = mRoleVals[a.field_id];
                            }
                            this._pushFieldValueEntries(aCRFieldVals, mSeen, sRoleId, iNo, a, sVal, mPrereqSet);
                        }.bind(this));
                    }.bind(this));

                } else {
                    // ── Single instance (default, instance_no = 1) ────
                    aCRBPRoles.push({
                        role_id    : sRoleId,
                        instance_no: 1,
                        auto_pulled: bAutoPull
                    });

                    fnSavedFields(sRoleId).forEach(function (a) {
                        var mRoleVals = oFormVals[sRoleId] || {};
                        var sVal = mRoleVals[a.field_id];
                        this._pushFieldValueEntries(aCRFieldVals, mSeen, sRoleId, 1, a, sVal, mPrereqSet);
                    }.bind(this));
                }
            }.bind(this));

            return { roles: aCRBPRoles, fieldValues: aCRFieldVals };
        },

        _postCR: function (oPayload, bSubmit) {
            var oRt          = this._oRt;
            var aCRBPRoles   = oPayload.bp_roles;
            var aCRFieldVals = oPayload.field_values;

            // ── 5. Call SaveBPChangeRequest via direct HTTP POST ─────
            oRt.setProperty("/busy", true);

            var sServiceUrl = this.getOwnerComponent().getModel().getServiceUrl();
            var sActionUrl  = sServiceUrl.replace(/\/$/, "") + "/SaveBPChangeRequest";

            // Debug: log what we're about to save
            console.log("[SaveBPChangeRequest] URL:", sActionUrl);
            console.log("[SaveBPChangeRequest] payload:", JSON.stringify({
                cr_id        : oPayload.cr_id,
                request_type : oPayload.request_type,
                bp_category  : oPayload.bp_category,
                account_group: oPayload.account_group,
                submit       : oPayload.submit,
                bp_roles_count   : aCRBPRoles.length,
                field_vals_count : aCRFieldVals.length,
                bp_roles     : aCRBPRoles,
                field_values : aCRFieldVals   // full list — no slice
            }, null, 2));

            fetch(sActionUrl, {
                method : "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Accept"      : "application/json"
                },
                body: JSON.stringify(oPayload)
            })
            .then(function (oResp) {
                console.log("[SaveBPChangeRequest] HTTP status:", oResp.status);
                if (!oResp.ok) {
                    return oResp.text().then(function (sBody) {
                        console.error("[SaveBPChangeRequest] Error body:", sBody);
                        var sMsg = "HTTP " + oResp.status;
                        try {
                            var oErrBody = JSON.parse(sBody);
                            sMsg = (oErrBody.error && oErrBody.error.message) || sMsg;
                        } catch (e) { sMsg = sBody || sMsg; }
                        throw new Error(sMsg);
                    });
                }
                return oResp.json();
            })
            .then(function (oData) {
                // CAP may or may not wrap the action result in a "value" key
                // depending on how the endpoint is invoked — normalize once
                // here and reuse everywhere below, instead of re-deriving
                // this inconsistently in two places.
                var oResult = (oData && oData.value) ? oData.value : oData;
                var sCrId   = (oResult && oResult.cr_id) || "";

                // ── Save attachment metadata if any files were attached ──
                var aAtts = this._oAttsModel ? this._oAttsModel.getProperty("/items") : [];
                if (sCrId && aAtts.length) {
                    var sAttsUrl = sServiceUrl.replace(/\/$/, "") + "/SaveCRAttachments";
                    fetch(sAttsUrl, {
                        method : "POST",
                        headers: { "Content-Type": "application/json", "Accept": "application/json" },
                        body   : JSON.stringify({
                            cr_id      : sCrId,
                            attachments: aAtts.map(function (a) {
                                return {
                                    file_name       : a.name        || a.file_name || "",
                                    mime_type       : a.mimeType    || a.mime_type || "application/octet-stream",
                                    size_bytes      : a.sizeBytes   || a.size_bytes || 0,
                                    object_store_uri: "",
                                    description     : ""
                                };
                            })
                        })
                    }).then(function (r) {
                        return r.json().then(function (d) {
                            console.log("[SaveCRAttachments] response:", d);
                        });
                    }).catch(function (e) {
                        console.error("[SaveCRAttachments] failed:", e.message);
                    });
                }
                oRt.setProperty("/busy", false);
                oRt.setProperty("/crId",   sCrId);
                oRt.setProperty("/status", bSubmit ? "Submitted" : "Draft");

                if (bSubmit) {
                    MessageBox.success(
                        (oResult && oResult.message) || ("Change request " + sCrId + " submitted for approval."),
                        {
                            title  : oRt.getProperty("/inApproval") ? "Changes Saved" : oRt.getProperty("/resubmit") ? "Resubmitted" : "Submitted",
                            onClose: function () {
                                this.getOwnerComponent().getRouter().navTo("home");
                            }.bind(this)
                        }
                    );
                } else {
                    MessageToast.show("Saved as draft \u2014 " + sCrId);
                    // Clear the form back to a blank state — the draft is now
                    // safely persisted in the backend, so there's no reason to
                    // keep the entered values sitting in the screen. Without
                    // this, every field stayed populated with the values that
                    // were just saved, which looked like the save hadn't
                    // actually happened or invited an accidental duplicate save.
                    this._onRouteMatched();
                }
            }.bind(this))
            .catch(function (oErr) {
                oRt.setProperty("/busy", false);
                MessageBox.error(
                    "Could not save the change request:\n" +
                    ((oErr && oErr.message) ? oErr.message : String(oErr))
                );
            }.bind(this));
        },

        // bCheckRequired: true for Save & Create (must be complete AND
        // correct); false for Save Draft (may be incomplete, but whatever
        // IS filled in must still be correct — Length and value-list
        // checks always run regardless of this flag).
        // aOnlyRoles (optional): check only the fields of these roles
        _validateRequired: function (bCheckRequired, aOnlyRoles) {
            var aErrors = [];
            this._aValNotes = [];   // non-blocking Warning / Information messages
            this._mSapChecks = this._mSapChecks || {};
            var oAllValues = this.getView().getModel("form").getProperty("/values") || {};

            // Validate every (role, field) assignment independently — a field
            // shared by two roles (e.g. NAME1 on both BUP001 and FLCU00) can
            // have a different status per role and a different value per role,
            // so each role's copy must be checked on its own, not deduped
            // down to a single cross-role slot.
            var mSeen = {};
            this._aAllAssignments.forEach(function (a) {
                if (a.status === "SUPPRESS") { return; }
                if (aOnlyRoles && aOnlyRoles.indexOf(a.role) < 0) { return; }
                var sKey = a.role + "|" + a.field_id;
                if (mSeen[sKey]) { return; }
                mSeen[sKey] = true;

                var mRoleVals = oAllValues[a.role] || {};
                var sVal = mRoleVals[a.field_id];
                var sStr = (sVal === undefined || sVal === null) ? "" : String(sVal);

                if (bCheckRequired && a.status === "REQUIRED" && !sStr.trim()) {
                    aErrors.push("\u2022 " + a.description + " is required.");
                    return;
                }
                // A check box holds true / false (or "X" / ""): its Length (1) and the
                // value-list checks are about the S/4 value, not about this text
                if (a.display === "CHECKBOX" || a.data_type === "BOOLEAN") { return; }
                // Length safety net — grid fields excluded here since their
                // value is an array of row-objects, not a single string;
                // each grid cell already enforces its own Length live.
                if (!a.grid && a.valFn !== "checkMaxLength" && sStr.trim() && a.length && sStr.length > a.length) {
                    aErrors.push("\u2022 " + a.description + " exceeds the maximum length of " + a.length + " characters.");
                    return;
                }
                // Value-list safety net — SEARCH_HELP/DROPDOWN fields already
                // show a live "not found in list" error while typing (see
                // the attachChange handlers in _fieldControl), but that only
                // sets the control's visual valueState — nothing was
                // actually stopping Save & Create from going through with
                // an invalid value still showing that error on screen. This
                // re-checks the same cached list at submit time and blocks
                // the save if the typed value never resolved to a valid
                // entry.
                if (!a.grid && sStr.trim()) {
                    var sEntitySet = this._mFieldEntitySet && this._mFieldEntitySet[a.field_id];
                    var oMatch = this._matchListValue(sEntitySet, sStr, a);
                    if (oMatch && !oMatch.ok) {
                        aErrors.push("\u2022 " + a.description + ": " + oMatch.text);
                        return;
                    }
                }
                if (!a.grid && a.valFn !== "checkMaxLength" && sStr.trim() && a.minLength && sStr.length < a.minLength) {
                    aErrors.push("\u2022 " + a.description + " needs at least " + a.minLength + " characters.");
                    return;
                }
                // Validation rule \u2014 on Save it runs whatever its Trigger (a rule set to
                // "On Field Change" already showed live, but must still stop the Save).
                // The field's Message Type decides: Error blocks, Warning / Information
                // is listed for the user to confirm (see onSaveCreate).
                if (!a.grid && a.valFn && sStr.trim()) {
                    var oRes = this._validate(a, sVal, false);
                    if (oRes && oRes.state === "Error") {
                        aErrors.push("\u2022 " + a.description + ": " + oRes.text);
                    } else if (oRes) {
                        this._aValNotes.push("\u2022 " + a.description + ": " + oRes.text);
                    }
                }
                // SAP Level Validation: SAP runs the Check ID with the values of the screen
                // fields mapped to its input slots, so each of those that is on this request
                // must be filled (SAP would answer E 001 "Input ... is missing").
                if (a.sapCheckId && sStr.trim()) {
                    (this._mSapChecks[a.sapCheckId] || []).forEach(function (p) {
                        var oRef = null;
                        var bOnScreen = this._aAllAssignments.some(function (b) {
                            if (b.role === a.role && b.field_id === p.fieldId && b.status !== "SUPPRESS") { oRef = b; return true; }
                            return false;
                        });
                        var vRef = mRoleVals[p.fieldId];
                        if (bOnScreen && (vRef === undefined || vRef === null || !String(vRef).trim())) {
                            aErrors.push("\u2022 " + a.description + ": " + (oRef.description || p.fieldId) +
                                " (Param" + p.slot + ") is needed for SAP check " + a.sapCheckId + ".");
                        }
                    }.bind(this));
                }
            }.bind(this));

            return aErrors;
        },

        // One-line summary shown on the collapsed header block; empty values
        // (the "\u2014" placeholder) are left out.
        fmtHeaderSummary: function (sCat, sRoles, sAg) {
            return [sCat, sRoles, sAg].filter(function (v) {
                return v && v !== "\u2014";
            }).join("  \u00B7  ");
        },

        // Read by util/LeaveGuard before the page is left: a request that was started but not
        // submitted is lost when the user goes elsewhere.
        getLeaveWarning: function () {
            var oRt = this._oRt;
            if (!oRt || !oRt.getProperty("/started") || oRt.getProperty("/status") === "Submitted") { return ""; }
            if (oRt.getProperty("/inApproval")) {
                return "Your changes are not saved yet.\n\nIf you leave now, they are lost. The submitted request stays as it was.";
            }
            return "This request has not been submitted yet.\n\nIf you leave now, everything you entered is lost.";
        },

        onCancel: function () {
            var bDirty = this._oRt.getProperty("/started");
            var fnGo = function () {
                this._onRouteMatched();
                this.getOwnerComponent().getRouter().navTo("home", {}, true);
            }.bind(this);
            if (bDirty) {
                MessageBox.confirm("Discard this request?", {
                    onClose: function (sAction) { if (sAction === MessageBox.Action.OK) { fnGo(); } }
                });
            } else {
                fnGo();
            }
        }
    });
});