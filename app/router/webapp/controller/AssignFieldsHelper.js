sap.ui.define([
    "sap/ui/core/Fragment",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/m/MessageToast",
    "sap/m/MessageBox"
], function (Fragment, JSONModel, Filter, FilterOperator, Sorter, MessageToast, MessageBox) {
    "use strict";

    /**
     * Reusable "Assign Fields" helper.
     *
     * Each detail controller mixes these methods in and calls
     * this._openAssignFields(oConfig) where oConfig is:
     *   {
     *     collection   : "/BPRoleFields",          // target junction collection
     *     fkName       : "role_role_id",           // FK column to the parent
     *     fkValue      : "FLVN01",                  // parent key value
     *     updateGroupId: "bpRoleUpdate",           // batch group used by the detail
     *     assignedIds  : ["BPF001","BPF002"],        // field_ids already assigned
     *     extraProps   : function (sFieldId, sStatus, iSeq, oField) { return {...}; }, // optional
     *     onDone       : function () { ... }        // reload callback
     *   }
     */
    return {

        _openAssignFields: function (oConfig) {
            this._assignCfg = oConfig;

            var oDlgModel = this.getView().getModel("dlg");
            if (!oDlgModel) {
                oDlgModel = new JSONModel({ availableFields: [], allFields: [], showStatus: true, title: "Assign Fields" }); oDlgModel.setSizeLimit(100000);   // every field and section, not only the first 100
                this.getView().setModel(oDlgModel, "dlg");
            }
            oDlgModel.setProperty("/showStatus", oConfig.includeStatus !== false);
            oDlgModel.setProperty("/title", oConfig.dialogTitle || "Assign Fields");

            var fnAfterLoad = function () {
                this._loadAvailableFields().then(function () {
                    // ── Clear previous state every time dialog opens ──────
                    // 1. Clear table selection
                    var oTable = Fragment.byId(this.getView().getId(), "dlgFieldsTable");
                    if (oTable) { oTable.removeSelections(true); }

                    // 2. Clear search field
                    var oSearch = Fragment.byId(this.getView().getId(), "dlgSearch");
                    if (oSearch) { oSearch.setValue(""); }

                    // 2b. Clear the section filter
                    var oSec = Fragment.byId(this.getView().getId(), "dlgSection");
                    if (oSec) { oSec.setSelectedKey(""); oSec.setValue(""); }

                    // 3. Reset status dropdown to OPTIONAL
                    var oStatus = Fragment.byId(this.getView().getId(), "dlgDefaultStatus");
                    if (oStatus) { oStatus.setSelectedKey("OPTIONAL"); }

                    this._oAssignDialog.open();
                }.bind(this));
            }.bind(this);

            if (this._oAssignDialog) {
                fnAfterLoad();
                return;
            }

            Fragment.load({
                id        : this.getView().getId(),
                name      : "mdm.portal.view.Fragment.AssignFieldsDialog",
                controller: this
            }).then(function (oDialog) {
                this._oAssignDialog = oDialog;
                this.getView().addDependent(oDialog);
                var oSecFilter = Fragment.byId(this.getView().getId(), "dlgSection");
                if (oSecFilter) {
                    oSecFilter.setFilterFunction(function (sTerm, oItem) {
                        var t = String(sTerm || "").toLowerCase();
                        return !t || [oItem.getKey(), oItem.getText(), oItem.getAdditionalText ? oItem.getAdditionalText() : ""]
                            .join(" ").toLowerCase().indexOf(t) > -1;
                    });
                }
                fnAfterLoad();
            }.bind(this));
        },

        // Load all active fields, minus the already-assigned ones
        _loadAvailableFields: function () {
            var oModel = this.getOwnerComponent().getModel();
            var oDlgModel = this.getView().getModel("dlg");
            var oAssigned = {};
            (this._assignCfg.assignedIds || []).forEach(function (id) { oAssigned[id] = true; });

            // the sections (ID, description, parent): shown with the fields, searched and filtered by
            var pSections = oModel.bindList("/FieldGroups", null, null, null, {
                $select: "group_id,description,parent_group_id_group_id"
            }).requestContexts(0, Infinity).then(function (aG) {
                var m = {};
                aG.forEach(function (c) {
                    m[c.getProperty("group_id")] = { desc: c.getProperty("description") || "", parent: c.getProperty("parent_group_id_group_id") || "" };
                });
                return m;
            }).catch(function () { return {}; });

            return Promise.all([oModel.bindList("/FieldMasters", null, [new Sorter("field_id")], [
                new Filter("active", FilterOperator.EQ, true)
            ], {
                $select: "field_id,technical_name,description,data_type,display_type,main_group_group_id,sub_group_group_id"
            }).requestContexts(0, Infinity), pSections]).then(function (aRes) {
                var aCtx = aRes[0], mSec = aRes[1];
                var fnSec = function (sId) {
                    var o = mSec[sId];
                    return sId + (o && o.desc && o.desc !== sId ? " \u2014 " + o.desc : "");
                };
                var aAll = aCtx
                    .filter(function (c) { return !oAssigned[c.getProperty("field_id")]; })
                    .map(function (c) {
                        var sMain = c.getProperty("main_group_group_id") || "";
                        var sSub  = c.getProperty("sub_group_group_id") || "";
                        // the field's sections: its own and every section above them (parent, its parent, ...),
                        // so filtering by a parent section lists the fields of all its child sections too
                        var oIn = {};
                        [sMain, sSub].forEach(function (s) {
                            for (var i = 0; s && !oIn[s] && i < 20; i++) { oIn[s] = true; s = mSec[s] && mSec[s].parent; }
                        });
                        return {
                            field_id    : c.getProperty("field_id"),
                            technical_name: c.getProperty("technical_name") || "",
                            description : c.getProperty("description") || "",
                            data_type   : c.getProperty("data_type") || "",
                            display_type: c.getProperty("display_type") || "",
                            // Raw group FKs, kept alongside the combined display
                            // path \u2014 a staging (not-yet-saved parent) caller
                            // needs these to derive the same group_key/root
                            // group a persisted reload would produce.
                            main_group  : sMain,
                            sub_group   : sSub,
                            // "MAIN — Description ▸ SUB — Description"
                            group_path  : ((sMain ? fnSec(sMain) : "") + (sSub && sSub !== sMain ? (sMain ? " \u25b8 " : "") + fnSec(sSub) : "")) || "\u2014",
                            sections    : Object.keys(oIn),
                            // Selection lives on the row object itself (bound
                            // two-way to ColumnListItem's "selected") rather
                            // than in the Table's own index-based selection
                            // state, so it survives /availableFields being
                            // swapped out by a search filter.
                            selected    : false
                        };
                    });
                // the Section filter: the sections of these fields, parent sections first, by ID
                var oUsed = {};
                aAll.forEach(function (o) { o.sections.forEach(function (s) { oUsed[s] = true; }); });
                var aSections = Object.keys(oUsed).sort().map(function (s) {
                    var o = mSec[s] || {};
                    return { key: s, text: s, desc: (o.desc || "") + (o.parent ? "  (in " + o.parent + ")" : ""), parent: !o.parent };
                });
                aSections.sort(function (a, b) { return (b.parent - a.parent) || a.key.localeCompare(b.key); });
                oDlgModel.setProperty("/sections", aSections);
                oDlgModel.setProperty("/allFields", aAll);
                oDlgModel.setProperty("/availableFields", aAll);
            }).catch(function (e) {
                MessageBox.error("Could not load fields: " + e.message);
            });
        },

        onDialogSearch: function () { this._applyDialogFilters(); },
        onDialogSectionChange: function () { this._applyDialogFilters(); },

        // search (field ID, technical name, description, section ID / description) and the
        // Section filter (a parent section includes its child sections) together
        _applyDialogFilters: function () {
            var sViewId   = this.getView().getId();
            var oSearch   = Fragment.byId(sViewId, "dlgSearch");
            var oSec      = Fragment.byId(sViewId, "dlgSection");
            var sQuery    = ((oSearch && oSearch.getValue()) || "").trim().toLowerCase();
            var sSection  = (oSec && oSec.getSelectedKey()) || "";
            var oDlgModel = this.getView().getModel("dlg");
            var aAll = oDlgModel.getProperty("/allFields") || [];
            oDlgModel.setProperty("/availableFields", aAll.filter(function (o) {
                if (sSection && (o.sections || []).indexOf(sSection) < 0) { return false; }
                return !sQuery ||
                    [o.field_id, o.technical_name, o.description, o.group_path].join(" ").toLowerCase().indexOf(sQuery) !== -1;
            }));
        },

        onAssignFieldsConfirm: function () {
            var oDlgModel = this.getView().getModel("dlg");
            // Read selection off the row data itself (see the "selected" flag
            // set in _loadAvailableFields / bound in the fragment), not off
            // the Table's own getSelectedItems() — that tracks selection by
            // list position, which drifts out of sync with the actual field
            // once a search has swapped /availableFields for a filtered array.
            var aAllFields = oDlgModel.getProperty("/allFields") || [];
            var aSelected  = aAllFields.filter(function (o) { return o.selected; });
            if (!aSelected.length) {
                MessageToast.show("Select at least one field.");
                return;
            }

            var oCfg    = this._assignCfg;
            var bStatus = oCfg.includeStatus !== false; // default true
            var sStatus = bStatus
                ? Fragment.byId(this.getView().getId(), "dlgDefaultStatus").getSelectedKey()
                : null;

            // Determine a starting sequence (max existing + 10), stepping by 10
            var iSeq = ((oCfg.maxSequence || 0) + 10);

            // Staged mode: the parent record (e.g. a not-yet-saved BP Role)
            // has no real key yet for these rows to point at — don't touch
            // the backend at all. Just hand the picked rows back to the
            // caller, which folds them into its own in-memory list and
            // creates them for real once the parent itself has been saved.
            if (oCfg.stageOnly) {
                var aStaged = aSelected.map(function (oCtxData) {
                    var oRow = {
                        field_id    : oCtxData.field_id,
                        technical_name: oCtxData.technical_name,
                        description : oCtxData.description,
                        data_type   : oCtxData.data_type,
                        display_type: oCtxData.display_type,
                        main_group  : oCtxData.main_group,
                        sub_group   : oCtxData.sub_group,
                        sequence    : iSeq
                    };
                    if (bStatus) { oRow.field_status = sStatus; }
                    if (typeof oCfg.extraProps === "function") {
                        var oExtraStaged = oCfg.extraProps(oRow.field_id, sStatus, iSeq, oCtxData) || {};
                        Object.keys(oExtraStaged).forEach(function (k) { oRow[k] = oExtraStaged[k]; });
                    }
                    iSeq += 10;
                    return oRow;
                });
                this._oAssignDialog.close();
                if (typeof oCfg.onDone === "function") { oCfg.onDone(aStaged); }
                return;
            }

            var oModel  = this.getOwnerComponent().getModel();
            var oListBinding = oModel.bindList(oCfg.collection, null, [], [], {
                $$updateGroupId: oCfg.updateGroupId
            });

            aSelected.forEach(function (oCtxData) {
                var sFieldId = oCtxData.field_id;

                var oRow = {};
                oRow[oCfg.fkName]      = oCfg.fkValue;
                oRow.field_field_id    = sFieldId;
                oRow.sequence          = iSeq;
                if (bStatus) { oRow.field_status = sStatus; }
                if (oCfg.collection === "/BPCategoryFields") {
                    oRow.multiple_values = false;   // default; user can toggle via row press
                }
                if (typeof oCfg.extraProps === "function") {
                    var oExtra = oCfg.extraProps(sFieldId, sStatus, iSeq, oCtxData) || {};
                    Object.keys(oExtra).forEach(function (k) { oRow[k] = oExtra[k]; });
                }
                oListBinding.create(oRow);
                iSeq += 10;
            });

            oModel.submitBatch(oCfg.updateGroupId)
                .then(function () {
                    MessageToast.show(aSelected.length + " field(s) added.");
                    this._oAssignDialog.close();
                    if (typeof oCfg.onDone === "function") { oCfg.onDone(); }
                }.bind(this))
                .catch(function (e) {
                    MessageBox.error("Could not add fields: " + (e.message || "Unknown error"));
                });
        },

        onAssignFieldsCancel: function () {
            if (this._oAssignDialog) { this._oAssignDialog.close(); }
        }
    };
});