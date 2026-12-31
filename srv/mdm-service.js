// =============================================================================
//  SAP MDM Portal — Service Implementation
// =============================================================================

const cds = require('@sap/cds');
const { v4: uuid } = require('uuid');
const integration = require('./integration-service');

// Width of the zero-padded running sequence used for CR IDs, e.g. "0000000001".
// 10 digits comfortably supports up to 9,999,999,999 requests; the column
// itself (CRHeader.cr_id, String(20)) has headroom well beyond that if the
// sequence ever needs to grow past this width — padStart below simply stops
// padding once the number itself is longer than SEQ_WIDTH digits.
const SEQ_WIDTH = 10;

// Most approval levels (steps) one approval flow (release strategy) may have.
const MAX_APPROVAL_LEVELS = 8;

// Technical names of the fields whose value a request carries in its header,
// not as a field value — a release strategy characteristic on one of them is
// matched against the request's Account Group / BP Category / BP Roles /
// Request Type (see determineReleaseStrategy).
const HEADER_CHARACTERISTIC_FIELDS = {
    ACCOUNT_GROUP: 'account_group', BU_GROUP: 'account_group', KTOKD: 'account_group', KTOKK: 'account_group',
    BP_GROUPING: 'account_group', GROUPING: 'account_group',
    BP_CATEGORY: 'bp_category', BU_TYPE: 'bp_category', CATEGORY: 'bp_category',
    BP_ROLE: 'bp_role', BU_ROLE: 'bp_role', ROLE: 'bp_role', RLTYP: 'bp_role', BPROLE: 'bp_role',
    REQUEST_TYPE: 'request_type'
};

/**
 * Generates the next sequential Change Request ID as a single global,
 * zero-padded running number — no category or year prefix (e.g. "0000000001",
 * "0000000002", ...). All change requests share one sequence regardless of
 * category, so IDs stay strictly increasing and sortable over the life of
 * the system.
 *
 * Reads the highest existing purely-numeric cr_id and increments it —
 * wrapped in a retry loop by the caller to stay safe under concurrent
 * requests (SQLite has no native sequence object, so we rely on optimistic
 * retry on a unique-key violation). Rows left over from the old
 * "CR-{CAT}-{YYYY}-{NNNNNN}" format are simply ignored by the numeric-only
 * filter, so the new sequence starts clean at 1 alongside any legacy data.
 */
async function generateNextCrId(db) {
    // .where() is parsed as CDS query language (CQL), not raw SQL, so
    // SQLite-specific operators like GLOB can't be pushed down there.
    // Instead, read every cr_id (just that one column, so this stays cheap
    // even as the table grows) and compute the numeric max in JS — this
    // also naturally ignores old prefixed IDs like "CR-ORG-2026-000001",
    // since they simply fail the /^\d+$/ numeric test below.
    const aExisting = await db.run(
        SELECT.from('mdm.portal.CRHeader').columns('cr_id')
    );

    let iMax = 0;
    (aExisting || []).forEach(function (r) {
        if (r.cr_id && /^\d+$/.test(r.cr_id)) {
            const iVal = parseInt(r.cr_id, 10);
            if (iVal > iMax) { iMax = iVal; }
        }
    });

    return String(iMax + 1).padStart(SEQ_WIDTH, '0');
}

class MDMPortalService extends cds.ApplicationService {
    async init() {

        // Connects to SAP Build Process Automation using the binding set up
        // via `cds bind` locally (Destination service instance), and via the
        // deployed service binding once running on BTP.
        this.workflow = await cds.connect.to('workflow');

        // =====================================================================
        //  CHANGE REQUEST ACTIONS
        // =====================================================================

        /**
         * Submit a change request for approval
         * - Validates CR data
         * - Determines release strategy
         * - Creates initial release strategy snapshot
         * - Changes CR status to IN_APPROVAL
         */
        // =====================================================================
        //  DELETE / CANCEL CHANGE REQUEST
        //  DRAFT     → hard delete: removes CRHeader + all child rows (cascade)
        //  IN_APPROVAL → soft cancel: sets status = CANCELLED
        //  APPROVED / POSTED → not allowed
        // =====================================================================
        // =====================================================================
        //  SAVE CR ATTACHMENTS
        //  Saves file metadata for documents attached to a Change Request.
        //  The actual file bytes are handled client-side (e.g. stored in
        //  localStorage / IndexedDB or a future object store); this saves
        //  the metadata record so the detail view can list the attachments.
        // =====================================================================
        this.on('SaveCRAttachments', async (req) => {
            const { cr_id, attachments = [] } = req.data;
            if (!cr_id) { return req.error(400, 'cr_id is required'); }
            if (!attachments.length) { return { success: true, message: 'No attachments to save.', saved: 0 }; }

            const actor = req.user?.id || 'system';
            const dNow = new Date().toISOString();

            // Verify CR exists
            const cr = await SELECT.one.from('mdm.portal.CRHeader').where({ cr_id });
            if (!cr) { return req.error(404, `Change request ${cr_id} not found`); }

            // Delete existing attachments before re-inserting — prevents duplicates
            // when Save Draft is clicked multiple times on the same draft.
            await DELETE.from('mdm.portal.CRAttachment').where({ cr_cr_id: cr_id });

            const aRows = attachments.map(a => ({
                attachment_id: uuid(),       // uses the uuid package imported at top of file
                cr_cr_id: cr_id,
                file_name: a.file_name || 'unknown',
                mime_type: a.mime_type || 'application/octet-stream',
                size_bytes: a.size_bytes || 0,
                object_store_uri: a.object_store_uri || '',
                description: a.description || '',
                uploaded_by: actor,
                uploaded_at: dNow,
                createdAt: dNow,
                createdBy: actor,
                modifiedAt: dNow,
                modifiedBy: actor
            }));

            await INSERT.into('mdm.portal.CRAttachment').entries(aRows);
            console.log(`[SaveCRAttachments] saved ${aRows.length} row(s) for ${cr_id}`);
            return { success: true, message: `${aRows.length} attachment(s) saved.`, saved: aRows.length };
        });

        // Value Tables and Search Helps (validations, upload, save search help)
        require('./value-tables')(this);

        // Maintain Fields: Excel upload
        require('./field-upload')(this);

        // Sections: one SAP field in several sections (copies), Assign Fields
        require('./field-sections')(this);

        // Sections: assign fields to sections by Excel upload
        require('./section-upload')(this);

        // Screen Setup > API Mappings: API field list download + upload
        require('./api-mapping')(this);

        this.on('DeleteChangeRequest', async (req) => {
            const { cr_id, reason } = req.data;
            const db = cds.db;

            if (!cr_id) { return req.error(400, 'cr_id is required'); }

            // Use explicit WHERE — db.read(entity, key) only works with default 'ID' key
            const cr = await SELECT.one.from('mdm.portal.CRHeader')
                .where({ cr_id: cr_id });
            if (!cr) { return req.error(404, `Change request ${cr_id} not found`); }

            const { status } = cr;

            if (status === 'APPROVED' || status === 'POSTED') {
                return req.error(400,
                    `Cannot delete a ${status} request. Only DRAFT or IN_APPROVAL requests can be removed.`
                );
            }

            if (status === 'DRAFT') {
                // Hard delete — delete children first to satisfy FK constraints,
                // then delete the header
                await DELETE.from('mdm.portal.CRFieldValue')
                    .where({ cr_cr_id: cr_id });
                await DELETE.from('mdm.portal.CRBPRole')
                    .where({ cr_cr_id: cr_id });
                await DELETE.from('mdm.portal.CRAttachment')
                    .where({ cr_cr_id: cr_id });
                await DELETE.from('mdm.portal.CRHeader')
                    .where({ cr_id: cr_id });
                return { success: true, message: `Draft ${cr_id} deleted.` };
            }

            if (status === 'IN_APPROVAL' || status === 'SENT_BACK' || status === 'CANCELLED') {
                // Soft cancel — keep data for audit trail, just update status
                await UPDATE('mdm.portal.CRHeader')
                    .set({ status: 'CANCELLED' })
                    .where({ cr_id: cr_id });
                // Keep CRReleaseStrategy.overall_status in sync with the
                // real outcome — see the matching note in
                // _applyStepDecision. A no-op (0 rows) if this CR was
                // cancelled before ever being submitted, so no
                // CRReleaseStrategy row exists yet.
                await db.update('mdm.portal.CRReleaseStrategy')
                    .where({ cr_cr_id: cr_id })
                    .set({ overall_status: 'CANCELLED' });
                return { success: true, message: `Request ${cr_id} cancelled.` };
            }

            return req.error(400, `Cannot remove a request with status ${status}`);
        });

        this.on('getCurrentUser', async (req) => {
            return { user_id: (req.user && req.user.id) || 'anonymous' };
        });

        this.on('submitChangeRequest', async (req) => {
            const { cr_id } = req.data;
            const db = cds.db;

            try {
                // Fetch CR
                const cr = await SELECT.one.from('mdm.portal.CRHeader').where({ cr_id: cr_id });
                if (!cr) {
                    return req.error(404, `Change Request ${cr_id} not found`);
                }

                if (cr.status !== 'DRAFT') {
                    return req.error(400, `Cannot submit CR in ${cr.status} status`);
                }

                // Validate required fields
                if (!cr.scenario_code || !cr.master_data_type_master_data_type_id) {
                    return req.error(400, 'Scenario Code and Master Data Type are required');
                }

                // Fetch field values to determine strategy. CRFieldValue.cr
                // (Association to CRHeader) flattens to cr_cr_id, and its
                // field association flattens to field_field_id — confirmed
                // via `cds compile ... --to sql`. Also: db.read(entity, fn)
                // with a callback calling q.where(...) inside is NOT valid
                // here and throws a confusing "where not found in the
                // elements of ..." error — the working form is
                // db.read(entity).where(...), chained directly (see
                // ValidateField/GetFieldsByMasterDataType above for the
                // already-correct usage of this same pattern).
                const fieldValues = await db.read('mdm.portal.CRFieldValue')
                    .where({ cr_cr_id: cr_id });

                // Call function to determine strategy
                const strategyResult = await this.determineReleaseStrategy(
                    cr.master_data_type_master_data_type_id,
                    cr.scenario_code,
                    fieldValues.map((fv) => ({
                        field_id: fv.field_field_id,
                        value: fv.new_value,
                    })),
                    {
                        cr_id,
                        account_group: cr.account_group_account_group_id,
                        bp_category: cr.bp_category_category_id,
                        request_type: cr.request_type,
                        roles: (await SELECT.from('mdm.portal.CRBPRole').columns('role_role_id')
                            .where({ cr_cr_id: cr_id })).map(r => r.role_role_id)
                    }
                );

                if (!strategyResult || !strategyResult.strategy_id) {
                    return req.error(400, 'No matching release strategy found');
                }

                // Update CR status. CRHeader.strategy is an association to
                // ReleaseStrategy, which has a COMPOSITE key (strategy_id +
                // master_data_type) — there is no plain "strategy_id" column
                // to set directly. Set both flattened key parts instead,
                // using the CR's own master_data_type as the strategy's
                // scope (a strategy is defined per master data type).
                // NOTE: db.update(entity, scalarValue) only works when the
                // entity's key is literally named "ID" — CRHeader's key is
                // "cr_id", so an explicit .where() is required (same gotcha
                // already flagged in DeleteChangeRequest above).
                await db.update('mdm.portal.CRHeader').where({ cr_id }).set({
                    status: 'IN_APPROVAL',
                    submitted_at: new Date(),
                    strategy_strategy_id: strategyResult.strategy_id,
                    strategy_master_data_type_master_data_type_id: cr.master_data_type_master_data_type_id,
                });

                // Create release strategy snapshot
                await this.createReleaseStrategySnapshot(
                    cr_id,
                    strategyResult.strategy_id
                );

                // Notify SAP Build Process Automation so the first stage's
                // approver(s) get a task in their Inbox — a stage can be
                // more than one step if they're marked Parallel. This does
                // NOT replace the CRReleaseStep tracking above —
                // CRReleaseStep/CRHeader.status remain the source of truth
                // for the Fiori UI. If any of this fails, don't block the
                // CR submission; _triggerApprovalWorkflow logs and swallows
                // its own errors per step.
                const aStages = await this._computeApprovalStages(cr_id);
                if (aStages.length > 0) {
                    await this._triggerStage(cr_id, strategyResult.strategy_id, aStages[0], req.user.id);
                }

                // Audit log
                await this.createAuditLog('CR_HEADER', cr_id, 'SUBMIT', req.user.id);

                return {
                    success: true,
                    message: `Change Request ${cr_id} submitted for approval.` +
                        this._approverNote(strategyResult),
                    strategy_id: strategyResult.strategy_id,
                    first_release_code: strategyResult.first_release_code || null,
                    fallback: !!strategyResult.fallback,
                };
            } catch (error) {
                console.error('submitChangeRequest error:', error);
                return req.error(500, `Failed to submit CR: ${error.message}`);
            }
        });

        /**
         * Approve/Reject a release step
         */
        this.on('approveReleaseStep', async (req) => {
            const { cr_id, step_number, comment, action, seen_modified_at } = req.data;
            try {
                const result = await this._applyStepDecision(cr_id, step_number, action, comment, req.user.id, seen_modified_at);
                return {
                    success: result.success,
                    message: result.message,
                    next_step: step_number + 1,
                    fullyApproved: result.fullyApproved,
                    postingAttempted: result.postingAttempted,
                    postingSuccess: result.postingSuccess,
                    postingMessage: result.postingMessage,
                    postedObjectNo: result.postedObjectNo,
                };
            } catch (error) {
                console.error('approveReleaseStep error:', error);
                return req.error(error.status || 500, error.status === 400 || error.status === 409
                    ? error.message : `Failed to approve step: ${error.message}`);
            }
        });

        // BPA-facing callback — called by a Connector/Service step added
        // to the CR_Approval process's Approve and Reject branches, so
        // that a decision made in BPA's Inbox actually updates this app's
        // own CRReleaseStep/CRHeader state, and (via _applyStepDecision)
        // automatically triggers the next stage's approver(s) on approval.
        // Shares its core logic with approveReleaseStep — see
        // _applyStepDecision above.
        //
        // This action is marked `@(requires: 'any')` in mdm-service.cds —
        // deliberately public at the XSUAA layer, because BPA's Connector
        // step is a technical caller, not a logged-in user, and reliably
        // getting a client-credentials token to carry a custom app scope
        // is its own significant setup (see chat for the two paths). The
        // shared-secret header below is the actual protection for this one
        // endpoint instead.
        this.on('recordApprovalDecision', async (req) => {
            // Only enforced once BPA_CALLBACK_SECRET is actually set (e.g.
            // via `cf set-env mdm-portal-srv BPA_CALLBACK_SECRET ...` in
            // production) — skipped when unset so local `cds watch` keeps
            // working without extra setup. Configure the SAME value as a
            // custom header on BPA's Destination for this callback.
            const sExpectedSecret = process.env.BPA_CALLBACK_SECRET;
            if (sExpectedSecret) {
                const sProvidedSecret = req.http && req.http.req && req.http.req.headers
                    && req.http.req.headers['x-bpa-callback-secret'];
                if (sProvidedSecret !== sExpectedSecret) {
                    console.error('[recordApprovalDecision] Rejected — missing or wrong x-bpa-callback-secret header');
                    return req.error(401, 'Unauthorized');
                }
            } else {
                console.warn('[recordApprovalDecision] BPA_CALLBACK_SECRET is not set — accepting calls unauthenticated. Set this before going to production.');
            }

            const { cr_id, step_number, decision, comment, actor } = req.data;
            try {
                const result = await this._applyStepDecision(
                    cr_id, step_number, decision, comment || '', actor || 'BPA'
                );
                return result;
            } catch (error) {
                console.error('recordApprovalDecision error:', error);
                return req.error(error.status || 500, error.status === 400 ? error.message : `Failed to record approval decision: ${error.message}`);
            }
        });

        /**
         * Post an approved change request to SAP.
         *
         * Posting normally happens automatically as soon as the last
         * approval is recorded (see _applyStepDecision). This action is the
         * manual retry for a CR whose automatic posting failed, or one that
         * was approved before automatic posting existed.
         */
        this.on('postChangeRequest', async (req) => {
            const { cr_id } = req.data;

            const cr = await SELECT.one.from('mdm.portal.CRHeader').where({ cr_id: cr_id });

            if (!cr) {
                return req.error(404, `CR ${cr_id} not found`);
            }

            if (cr.status !== 'APPROVED' && cr.status !== 'POSTING_FAILED') {
                return req.error(
                    400,
                    `Cannot post CR in ${cr.status} status. Must be APPROVED or POSTING_FAILED.`
                );
            }

            if (cr.request_type !== 'CREATE' && !cr.reference_object_no) {
                return req.error(
                    400,
                    `CR ${cr_id} is a ${cr.request_type} request but has no Business Partner number (reference_object_no).`
                );
            }

            // A failed posting is reported through success=false rather than
            // req.error(): req.error() rolls back this request's transaction,
            // which would also undo the POSTING_FAILED status and the
            // requester notification _postApprovedCr has just written.
            const oResult = await this._postApprovedCr(cr_id, req.user.id);

            return {
                success: oResult.success,
                message: oResult.message,
                posted_object_no: oResult.posted_object_no || null,
            };
        });

        this.on('ValidateField', async (req) => {
            const { field_id, value } = req.data;
            const db = cds.db;

            try {
                const field = await db.read('mdm.portal.FieldMaster')
                    .where({ field_id });

                if (!field || field.length === 0) {
                    return {
                        isValid: false,
                        errorMessage: `Field ${field_id} not found`
                    };
                }

                const f = field[0];

                // Basic type validation
                let isValid = true;
                let errorMessage = "";

                switch (f.data_type) {
                    case "INTEGER":
                        isValid = /^-?\d+$/.test(value);
                        errorMessage = isValid ? "" : "Must be an integer";
                        break;
                    case "DECIMAL":
                        isValid = /^-?\d+(\.\d+)?$/.test(value);
                        errorMessage = isValid ? "" : "Must be a decimal number";
                        break;
                    case "DATE":
                        isValid = /^\d{4}-\d{2}-\d{2}$/.test(value);
                        errorMessage = isValid ? "" : "Must be YYYY-MM-DD format";
                        break;
                    case "STRING":
                        isValid = value.length <= (f.length || 255);
                        errorMessage = isValid ? "" : `Exceeds max length of ${f.length}`;
                        break;
                }

                return {
                    isValid,
                    errorMessage
                };
            } catch (error) {
                return {
                    isValid: false,
                    errorMessage: `Validation error: ${error.message}`
                };
            }
        });
        this.on('GetFieldsByMasterDataType', async (req) => {
            const { masterDataTypeId } = req.data;
            const db = cds.db;

            try {
                const fields = await db.read('mdm.portal.FieldMaster')
                    .where({
                        master_data_type_id: masterDataTypeId,
                        active: true
                    });

                return fields;
            } catch (error) {
                return req.error(500, `Error fetching fields: ${error.message}`);
            }
        });


        this.on('BulkDeleteFields', async (req) => {
            const { fieldIds } = req.data;
            let deleted = 0;
            let failed = 0;

            for (const field_id of fieldIds) {
                try {
                    // Check if field is in use
                    const aBPRoles = await SELECT.from('mdm.portal.BPRoleField')
                        .where({ field_id: field_id });

                    if (aBPRoles.length > 0) {
                        failed++;
                        continue;
                    }

                    await DELETE.from(db.entity('mdm.portal.FieldMaster'))
                        .where({ field_id: field_id });
                    deleted++;
                } catch (error) {
                    console.error(`Failed to delete ${field_id}:`, error);
                    failed++;
                }
            }

            return {
                success: failed === 0,
                deleted: deleted,
                failed: failed
            };
        });



        this.on('DeleteField', async (req) => {
            const { field_id } = req.data;

            try {
                // Check if field is used in any BPRole or BPCategory
                const aBPRoles = await SELECT.from('mdm.portal.BPRoleField')
                    .where({ field_id: field_id });

                if (aBPRoles.length > 0) {
                    return {
                        success: false,
                        message: `Field ${field_id} is used in ${aBPRoles.length} BP Role(s). Cannot delete.`
                    };
                }

                // Delete the field
                await DELETE.from(db.entity('mdm.portal.FieldMaster'))
                    .where({ field_id: field_id });

                // Log audit
                await INSERT.into('mdm.portal.AuditLog').entries({
                    entity_name: 'FieldMaster',
                    entity_key: field_id,
                    action: 'DELETE',
                    actor: req.user.id,
                    acted_at: new Date(),
                    correlation_id: req.headers['x-correlation-id']
                });

                return {
                    success: true,
                    message: `Field ${field_id} deleted successfully`
                };
            } catch (error) {
                return {
                    success: false,
                    message: `Error deleting field: ${error.message}`
                };
            }
        });


        this.on('BulkActivateFields', async (req) => {
            const { fieldIds } = req.data;
            let activated = 0;
            let failed = 0;

            for (const field_id of fieldIds) {
                try {
                    await UPDATE(db.entity('mdm.portal.FieldMaster')).set({ active: true })
                        .where({ field_id: field_id });
                    activated++;
                } catch (error) {
                    console.error(`Failed to activate ${field_id}:`, error);
                    failed++;
                }
            }

            return {
                success: failed === 0,
                activated: activated,
                failed: failed
            };
        });


        this.on('ActivateField', async (req) => {
            const { field_id } = req.data;

            try {
                // Update field to active
                await UPDATE(db.entity('mdm.portal.FieldMaster')).set({ active: true })
                    .where({ field_id: field_id });

                // Log audit trail
                await INSERT.into('mdm.portal.AuditLog').entries({
                    entity_name: 'FieldMaster',
                    entity_key: field_id,
                    action: 'UPDATE',
                    actor: req.user.id,
                    acted_at: new Date(),
                    before_value: JSON.stringify({ active: false }),
                    after_value: JSON.stringify({ active: true }),
                    correlation_id: req.headers['x-correlation-id']
                });

                return {
                    success: true,
                    message: `Field ${field_id} activated successfully`
                };
            } catch (error) {
                return {
                    success: false,
                    message: `Error activating field: ${error.message}`
                };
            }
        });

        // =====================================================================
        //  READ OPERATIONS / FUNCTIONS
        // =====================================================================

        this.on('READ', 'ChangeRequests', async (req) => {
            // Add custom authorization checks, etc.
            return await cds.run(req.query);
        });

        this.on('CREATE', 'ChangeRequests', async (req) => {
            const { data } = req;

            // Set defaults
            data.cr_id = data.cr_id || await generateNextCrId(cds.db);
            data.status = 'DRAFT';
            data.requester = req.user.id;

            await cds.run(INSERT.into('mdm.portal.CRHeader').entries([data]));
        });

        // =====================================================================
        //  HELPER FUNCTIONS
        // =====================================================================

        // Reduces one ReleaseStrategyValue condition row to the check it
        // actually configures, or null when it configures nothing:
        //   { mode: 'EXACT', value }    — a single value: exact match
        //   { mode: 'RANGE', from, to } — both bounds: value must lie within
        //   { mode: 'NE', value } / { mode: 'IN', values }
        //   { mode: 'INVALID' }         — unknown operator: never met
        //   null                        — no value configured (empty
        //                                 value_from/value_to, or ANY):
        //                                 the row is ignored, it is NOT
        //                                 counted as a met condition.
        // A BETWEEN row with only one bound, or with From = To, is a single
        // value and is matched exactly.
        this._configuredCondition = function (oCondition) {
            const trim = (v) => (v === null || v === undefined) ? '' : String(v).trim();
            const sFrom = trim(oCondition.value_from);
            const sTo = trim(oCondition.value_to);

            if (!sFrom && !sTo) { return null; }

            switch (oCondition.operator) {
                case 'EQ':
                    return sFrom ? { mode: 'EXACT', value: sFrom } : null;
                case 'BETWEEN':
                    if (sFrom && sTo && sFrom !== sTo) { return { mode: 'RANGE', from: sFrom, to: sTo }; }
                    return { mode: 'EXACT', value: sFrom || sTo };
                case 'NE':
                    return sFrom ? { mode: 'NE', value: sFrom } : null;
                // IN has no dedicated list column in the schema — value_from
                // holds a comma-separated list.
                case 'IN': {
                    const aValues = sFrom.split(',').map(s => s.trim()).filter(Boolean);
                    return aValues.length ? { mode: 'IN', values: aValues } : null;
                }
                // ANY = "don't care": configures no value, so it is ignored
                case 'ANY':
                    return null;
                default:
                    return { mode: 'INVALID' };
            }
        };

        // Checks one of the CR's submitted values against one configured
        // condition (from _configuredCondition). Values are compared trimmed.
        // EXACT is a case-sensitive text match; for an INTEGER characteristic
        // numbers are compared as numbers ("010" = "10"). RANGE compares
        // numerically when the value and both bounds are numbers (so "900"
        // lies between "100" and "1000"), otherwise as text; reversed bounds
        // are accepted. An empty CR value never meets a condition.
        this._evaluateStrategyCondition = function (oCheck, sCrValue, sDataType) {
            const sVal = (sCrValue === null || sCrValue === undefined) ? '' : String(sCrValue).trim();
            if (!sVal) { return false; }

            const bInteger = sDataType === 'INTEGER';
            const isNum = (s) => /^-?\d+(\.\d+)?$/.test(s);
            const equals = (a, b) => (bInteger && isNum(a) && isNum(b)) ? Number(a) === Number(b) : a === b;

            switch (oCheck.mode) {
                case 'EXACT':
                    return equals(sVal, oCheck.value);
                case 'RANGE': {
                    if (isNum(sVal) && isNum(oCheck.from) && isNum(oCheck.to)) {
                        const n = Number(sVal);
                        const nLow = Math.min(Number(oCheck.from), Number(oCheck.to));
                        const nHigh = Math.max(Number(oCheck.from), Number(oCheck.to));
                        return n >= nLow && n <= nHigh;
                    }
                    if (bInteger) { return false; } // INTEGER field with a non-numeric value
                    const sLow = oCheck.from <= oCheck.to ? oCheck.from : oCheck.to;
                    const sHigh = oCheck.from <= oCheck.to ? oCheck.to : oCheck.from;
                    return sVal >= sLow && sVal <= sHigh;
                }
                case 'NE':
                    return !equals(sVal, oCheck.value);
                case 'IN':
                    return oCheck.values.some((s) => equals(sVal, s));
                default:
                    return false;
            }
        };

        // A request's header data as strategy values: { account_group: [...],
        // bp_category: [...], request_type: [...], bp_role: [...] }. Account group
        // and BP role are given by their portal ID and by their S/4HANA name
        // (grouping / role, e.g. ZFDO, FLCU01), so a condition may use either.
        this._strategyHeaderValues = async function (oHeader) {
            const o = {};
            if (!oHeader) { return o; }
            const add = (sKind, a) => {
                const aVals = [...new Set(a.filter(Boolean).map(String))];
                if (aVals.length) { o[sKind] = aVals; }
            };
            try {
                if (oHeader.account_group) {
                    const ag = await SELECT.one.from('mdm.portal.AccountGroup')
                        .columns('technical_name', 'bp_account_group', 'customer_account_group', 'vendor_account_group')
                        .where({ account_group_id: oHeader.account_group });
                    add('account_group', [oHeader.account_group, ag && ag.technical_name, ag && ag.bp_account_group,
                        ag && ag.customer_account_group, ag && ag.vendor_account_group]);
                }
                add('bp_category', [oHeader.bp_category]);
                add('request_type', [oHeader.request_type]);
                const aRoles = (oHeader.roles || []).filter(Boolean);
                if (aRoles.length) {
                    const aRows = await SELECT.from('mdm.portal.BPRole')
                        .columns('role_id', 'technical_name').where({ role_id: { in: aRoles } });
                    add('bp_role', aRoles.concat(aRows.map(r => r.technical_name)));
                }
            } catch (e) {
                console.error('[strategy] Could not read the header values of the request:', e.message);
            }
            return o;
        };

        // Determines the release strategy (approval flow) for a submitted
        // request by matching its field values against each active
        // strategy's ReleaseStrategyValue conditions. Only condition rows
        // that configure a value count (see _configuredCondition); empty /
        // unconfigured rows are ignored and never count as met. ALL
        // configured rows of a strategy must be met (AND) — one row that
        // does not match disqualifies the strategy, there is no partial
        // match. A strategy whose rows are ALL unconfigured is not selected.
        // Strategies are tried in priority order (lowest first); the first
        // one whose conditions are all met wins. A strategy with NO condition
        // rows at all (the "Fallback" pattern) matches unconditionally.
        // Only strategies valid today count (Valid From ≤ today ≤ Valid To).
        // oHeader (optional): the request's header data — { account_group,
        // bp_category, request_type, roles: [role_id …] }. These are not field
        // values of the request, so a characteristic on such a field (Account
        // Group, BP Category, BP Role, Request Type — see HEADER_CHARACTERISTIC_FIELDS)
        // is matched against them when the request has no field value for it.
        // Every decision is logged as "[strategy] CR …" for the functional team.
        this.determineReleaseStrategy = async function (
            masterDataTypeId,
            scenarioCode,
            values,
            oHeader
        ) {
            const sLogCr = (oHeader && oHeader.cr_id) || '(new)';
            const sToday = new Date().toISOString().slice(0, 10);
            const aAll = await SELECT.from('mdm.portal.ReleaseStrategy')
                .where({ master_data_type_master_data_type_id: masterDataTypeId, active: true })
                .orderBy('priority', 'strategy_id');
            const strategies = aAll.filter((o) => {
                const sFrom = o.valid_from ? String(o.valid_from).slice(0, 10) : '';
                const sTo = o.valid_to ? String(o.valid_to).slice(0, 10) : '';
                const bValid = (!sFrom || sFrom <= sToday) && (!sTo || sTo >= sToday);
                if (!bValid) {
                    console.log(`[strategy] CR ${sLogCr}: ${o.strategy_id} skipped — valid ${sFrom || '…'} to ${sTo || '…'}, today is ${sToday}`);
                }
                return bValid;
            });

            if (!strategies.length) {
                console.warn(`[strategy] CR ${sLogCr}: no active strategy valid today for ${masterDataTypeId}`);
                return null;
            }

            // header values the request carries outside its field values
            const oHeaderValues = await this._strategyHeaderValues(oHeader);
            // field_id -> technical name, read once per call
            const oTechCache = {};

            // Group the CR's own submitted values by field_id. A field can
            // have more than one value if the BP is being extended to
            // multiple instances at once (e.g. two sales orgs in the same
            // request) — keep every distinct value, not just one.
            const oCrValuesByField = {};
            (values || []).forEach((v) => {
                const sFieldId = v.field_id;
                if (!sFieldId || v.value === undefined || v.value === null || v.value === '') { return; }
                if (!oCrValuesByField[sFieldId]) { oCrValuesByField[sFieldId] = new Set(); }
                oCrValuesByField[sFieldId].add(String(v.value));
            });

            // characteristic_id -> StrategyCharacteristic row (null = not found), read once per call
            const oCharCache = {};

            for (const oStrategy of strategies) {
                const aConditions = await SELECT.from('mdm.portal.ReleaseStrategyValue')
                    .where({
                        strategy_strategy_id: oStrategy.strategy_id,
                        strategy_master_data_type_master_data_type_id: oStrategy.master_data_type_master_data_type_id
                    });

                if (!aConditions.length) {
                    // No conditions defined — unconditional match (Fallback),
                    // but only a REAL match if it actually has steps. A
                    // fallback strategy with zero ReleaseStrategyStep rows
                    // is a placeholder, not a usable approval chain — fall
                    // through and keep evaluating remaining strategies
                    // instead of silently matching to something that can
                    // never notify an approver.
                    const oResult = await this._finalizeStrategyMatch(Object.assign({}, oStrategy, { _fallback: true }));
                    if (oResult) {
                        console.log(`[strategy] CR ${sLogCr}: ${oStrategy.strategy_id} (priority ${oStrategy.priority}) selected — fallback, no conditions`);
                        return oResult;
                    }
                    continue;
                }

                // Only rows that actually configure a value take part; empty
                // rows (no value_from/value_to, or ANY) are ignored.
                const aConfigured = aConditions
                    .map((oCond) => ({ oCond, oCheck: this._configuredCondition(oCond) }))
                    .filter((o) => o.oCheck);

                if (!aConfigured.length) {
                    // Condition rows exist but none has a value: nothing was
                    // really configured. Not a fallback (that has no rows at
                    // all) and not a match — skip this strategy.
                    console.warn(`[workflow] Release strategy ${oStrategy.strategy_id} has condition rows ` +
                        `but none with a configured value — skipped.`);
                    continue;
                }

                // AND over every configured row: the strategy applies only
                // when each single row is met.
                let bStrategyMatches = true;
                for (const { oCond, oCheck } of aConfigured) {
                    const sCharacteristicId = oCond.characteristic_characteristic_id;
                    if (!(sCharacteristicId in oCharCache)) {
                        oCharCache[sCharacteristicId] = await SELECT.one.from('mdm.portal.StrategyCharacteristic')
                            .where({ characteristic_id: sCharacteristicId, master_data_type_master_data_type_id: masterDataTypeId });
                    }
                    const oChar = oCharCache[sCharacteristicId];

                    // Characteristic no longer exists — treat as unsatisfiable
                    // rather than silently skipping it.
                    if (!oChar) { bStrategyMatches = false; break; }

                    // the request's value(s) for this field; a field with several
                    // values (e.g. two sales orgs) meets the row when one of them
                    // does. A field the request left empty never meets it.
                    let aCrValues = Array.from(oCrValuesByField[oChar.field_field_id] || []);
                    let sSource = 'field value';
                    if (!aCrValues.length) {
                        if (!(oChar.field_field_id in oTechCache)) {
                            const oFm = await SELECT.one.from('mdm.portal.FieldMaster')
                                .columns('technical_name').where({ field_id: oChar.field_field_id });
                            oTechCache[oChar.field_field_id] = oFm && oFm.technical_name
                                ? String(oFm.technical_name).toUpperCase() : '';
                        }
                        const sKind = HEADER_CHARACTERISTIC_FIELDS[oTechCache[oChar.field_field_id]];
                        if (sKind && oHeaderValues[sKind]) {
                            aCrValues = oHeaderValues[sKind];
                            sSource = 'request ' + sKind.replace(/_/g, ' ');
                        }
                    }
                    const bRowMet = aCrValues.some((sCrVal) =>
                        this._evaluateStrategyCondition(oCheck, sCrVal, oChar.data_type));

                    if (!bRowMet) {
                        console.log(`[strategy] CR ${sLogCr}: ${oStrategy.strategy_id} (priority ${oStrategy.priority}) not met — ` +
                            `${sCharacteristicId} (field ${oChar.field_field_id}) ${oCond.operator} ` +
                            `${[oCond.value_from, oCond.value_to].filter(Boolean).join('..')}; request has ` +
                            `${aCrValues.length ? aCrValues.join(', ') + ' (' + sSource + ')' : 'no value'}`);
                        bStrategyMatches = false;
                        break; // one condition not met: this strategy does not apply
                    }
                }

                if (bStrategyMatches) {
                    const oResult = await this._finalizeStrategyMatch(oStrategy);
                    if (oResult) {
                        console.log(`[strategy] CR ${sLogCr}: ${oStrategy.strategy_id} (priority ${oStrategy.priority}) selected — all conditions met`);
                        return oResult;
                    }
                    console.warn(`[strategy] CR ${sLogCr}: ${oStrategy.strategy_id} matches but has no approval steps — skipped`);
                    // Matched on conditions but has zero steps configured —
                    // same reasoning as the unconditional branch above:
                    // don't treat it as usable, keep looking.
                }
            }

            // Nothing matched, or every candidate that matched had zero
            // approval steps configured — either way there is no usable
            // strategy for this CR. The caller (submitChangeRequest) turns
            // this into a clear 400 error instead of letting the CR move to
            // IN_APPROVAL with no approver ever notified.
            return null;
        };

        // The approval steps of a strategy: its configured ReleaseStrategyStep
        // rows. A fallback strategy (no condition rows) without steps of its
        // own gets one default step: release code MDS (Master Data Steward),
        // so a request no other strategy fits still goes to the steward
        // instead of being refused. A strategy WITH conditions but no steps
        // stays unusable (that is a configuration gap, not a fallback).
        const DEFAULT_RELEASE_CODE = 'MDS';
        this._strategySteps = async function (oStrategy) {
            const oKey = {
                strategy_strategy_id: oStrategy.strategy_id,
                strategy_master_data_type_master_data_type_id: oStrategy.master_data_type_master_data_type_id
            };
            const steps = await SELECT.from('mdm.portal.ReleaseStrategyStep').where(oKey).orderBy('step_number');
            if (steps.length) { return steps; }
            const aCond = await SELECT.from('mdm.portal.ReleaseStrategyValue').columns('strategy_strategy_id').where(oKey).limit(1);
            if (aCond.length) { return []; }
            const oCode = await SELECT.one.from('mdm.portal.ReleaseCode')
                .where({ release_code_id: DEFAULT_RELEASE_CODE, active: true });
            if (!oCode) {
                console.error(`[workflow] Fallback strategy ${oStrategy.strategy_id} has no steps and release code ` +
                    `${DEFAULT_RELEASE_CODE} does not exist or is inactive — no default approver.`);
                return [];
            }
            return [{ step_number: 1, release_code_release_code_id: DEFAULT_RELEASE_CODE, mandatory: true, parallel: false }];
        };

        this._finalizeStrategyMatch = async function (oStrategy) {
            const steps = await this._strategySteps(oStrategy);

            if (!steps.length) {
                console.error(
                    `[workflow] Release strategy ${oStrategy.strategy_id} matched this CR but has ZERO steps ` +
                    `configured in ReleaseStrategyStep — treating it as not usable. Add at least one step to ` +
                    `this strategy in Release Strategies config, or fix the underlying data gap.`
                );
                return null;
            }

            // The first approver, so the caller can tell the user where the
            // request actually went ("Sent to Master Data Steward for approval").
            // Falls back to the code itself when the release code has no description.
            const sFirstCode = steps[0].release_code_release_code_id;
            const oFirstCode = sFirstCode
                ? await SELECT.one.from('mdm.portal.ReleaseCode')
                    .columns('release_code_id', 'description')
                    .where({ release_code_id: sFirstCode })
                : null;

            return {
                strategy_id: oStrategy.strategy_id,
                steps_count: steps.length,
                first_release_code: sFirstCode || null,
                first_release_code_name: (oFirstCode && oFirstCode.description) || sFirstCode || null,
                // True when this match came from the fallback path (no
                // conditions on the strategy, or no strategy matched at all),
                // i.e. MDS picked it up because nothing else applied.
                fallback: !!oStrategy._fallback,
                estimated_duration_hours: null // not computed yet — would need to sum each step's release code SLA
            };
        };

        // One sentence for the confirmation dialog / toast: where the request
        // went. "Sent to Master Data Steward (MDS) for approval." When the
        // strategy matched as the fallback, say so, so it is obvious why an
        // approver was picked even though nothing in the data matched.
        this._approverNote = function (oResult) {
            if (!oResult || !oResult.first_release_code_name) { return ''; }
            const sCode = oResult.first_release_code ? ` (${oResult.first_release_code})` : '';
            return ` Sent to ${oResult.first_release_code_name}${sCode} for approval.`;
        };

        this.createReleaseStrategySnapshot = async function (crId, strategyId) {
            const db = cds.db;
            const strategy = await SELECT.one.from('mdm.portal.ReleaseStrategy').where({ strategy_id: strategyId });

            if (!strategy) return;

            const sMdt = strategy.master_data_type_master_data_type_id;

            // A resubmitted CR (e.g. corrected after a failed S/4HANA
            // posting) already has a snapshot from its previous approval
            // round. CRReleaseStrategy is keyed by the CR alone, so the
            // INSERT below would hit a duplicate key — and the old steps
            // are all APPROVED, which would skip the new round entirely.
            // Drop the old snapshot; the previous round's decisions stay
            // in CRApprovalDecision as history.
            await db.run(DELETE.from('mdm.portal.CRReleaseStep').where({ cr_cr_cr_id: crId }));
            await db.run(DELETE.from('mdm.portal.CRReleaseStrategy').where({ cr_cr_id: crId }));

            // Column names below are the ACTUAL flattened foreign keys
            // generated from the CDS associations (confirmed via
            // `cds compile db/data-model.cds --to sql --dialect sqlite`) —
            // NOT the plain "cr_id" / "strategy_id" used here previously,
            // which don't exist as real columns:
            //   CRReleaseStrategy.cr        (Association to CRHeader)        -> cr_cr_id
            //   CRReleaseStrategy.strategy  (Association to ReleaseStrategy,
            //                                 composite key) -> strategy_strategy_id
            //                                 + strategy_master_data_type_master_data_type_id
            await db.run(
                INSERT.into('mdm.portal.CRReleaseStrategy').entries([
                    {
                        cr_cr_id: crId,
                        strategy_strategy_id: strategyId,
                        strategy_master_data_type_master_data_type_id: sMdt,
                        determined_at: new Date(),
                        overall_status: 'IN_PROGRESS',
                        current_step: 1,
                    },
                ])
            );

            // ReleaseStrategyStep.strategy is the same composite association,
            // so both key parts are needed in the filter too. db.read(entity, fn)
            // with a callback isn't valid here (same issue fixed in
            // submitChangeRequest/approveReleaseStep) — chain .where() on
            // the return value instead.
            // (a fallback strategy without steps of its own gets the default MDS step)
            const steps = await this._strategySteps(strategy);

            for (const step of steps) {
                // CRReleaseStep.cr (Association to CRReleaseStrategy, whose
                // own key "cr" is itself an association to CRHeader.cr_id)
                // flattens two levels deep to cr_cr_cr_id. The step's own
                // release_code association flattens to
                // release_code_release_code_id, not "release_code_id".
                await db.run(
                    INSERT.into('mdm.portal.CRReleaseStep').entries([
                        {
                            cr_cr_cr_id: crId,
                            step_number: step.step_number,
                            sequence_within_step: 1,
                            release_code_release_code_id: step.release_code_release_code_id,
                            parallel: step.parallel || false,
                            status: 'PENDING',
                        },
                    ])
                );
            }
        };

        // Which integration-service.js function posts each request type,
        // and how its outcome is worded in notifications.
        const S4_POSTING = {
            CREATE: { post: integration.createBusinessPartner,          done: 'created',             doing: 'creating' },
            CHANGE: { post: integration.updateBusinessPartner,          done: 'updated',             doing: 'updating' },
            EXTEND: { post: integration.updateBusinessPartner,          done: 'extended',            doing: 'extending' },
            DELETE: { post: integration.markBusinessPartnerForDeletion, done: 'marked for deletion', doing: 'marking for deletion' }
        };

        // Posts one fully approved CR to S/4HANA and writes the outcome
        // back to the CR: POSTED + the BP number on success (the new number
        // for CREATE, the CR's reference_object_no otherwise),
        // POSTING_FAILED on failure, with an IN_APP notification to the
        // requester either way. Called automatically from
        // _applyStepDecision the moment the last approval is recorded, and
        // from postChangeRequest as the manual retry.
        //
        // Never throws — same philosophy as _triggerApprovalWorkflow: by
        // the time this runs the approval decision is already recorded, and
        // an S/4 outage must not roll that back. A failed posting stays
        // visible as POSTING_FAILED and can be retried.
        this._postApprovedCr = async function (crId, actorId) {
            const db = cds.db;
            let cr;
            let oPosted;
            let oPosting = S4_POSTING.CREATE;

            try {
                cr = await SELECT.one.from('mdm.portal.CRHeader').where({ cr_id: crId });
                if (!cr) {
                    return { success: false, message: `CR ${crId} not found` };
                }
                if (cr.status === 'POSTED' || cr.posted_object_no) {
                    // Already posted — never send the same request twice
                    // (for CREATE that would be a duplicate BP).
                    return {
                        success: true,
                        message: `Change Request ${crId} was already posted for Business Partner ${cr.posted_object_no}`,
                        posted_object_no: cr.posted_object_no
                    };
                }
                if (cr.status !== 'APPROVED' && cr.status !== 'POSTING_FAILED') {
                    return { success: false, message: `CR ${crId} is ${cr.status} — only an approved request can be posted` };
                }
                oPosting = S4_POSTING[cr.request_type];
                if (!oPosting) {
                    console.log(`[s4] CR ${crId} has request type ${cr.request_type}, which has no S/4HANA posting — left APPROVED`);
                    return { success: false, message: `Request type ${cr.request_type} cannot be posted to S/4HANA` };
                }

                oPosted = await oPosting.post(cr);
            } catch (error) {
                const sReason = integration.extractS4Error(error);
                console.error(`[s4] Posting CR ${crId} to S/4HANA failed:`, sReason);

                try {
                    await db.update('mdm.portal.CRHeader').where({ cr_id: crId }).set({
                        status: 'POSTING_FAILED',
                        posting_error: String(sReason).slice(0, 5000)
                    });
                    await this.createAuditLog('CR_HEADER', crId, 'POST', actorId, null,
                        { status: 'POSTING_FAILED', error: sReason });
                    if (cr && cr.requester) {
                        await db.run(
                            INSERT.into('mdm.portal.Notification').entries([{
                                notification_id: uuid(),
                                cr_cr_id: crId,
                                event_type: 'POSTING_FAILED',
                                recipient: cr.requester,
                                channel: 'IN_APP',
                                subject: `Change Request ${crId} could not be posted to S/4HANA`,
                                body: `Your change request ${crId} was approved, but ${oPosting.doing} the Business Partner in S/4HANA failed: ${sReason}`,
                                status: 'SENT',
                                sent_at: new Date()
                            }])
                        );
                    }
                } catch (statusError) {
                    console.error(`[s4] Failed to record POSTING_FAILED for CR ${crId}:`, statusError.message);
                }

                return { success: false, message: `Failed to post CR to S/4HANA: ${sReason}` };
            }

            // S/4 has accepted the request — from here on nothing may turn
            // this into a "failed" posting, or a retry of a CREATE would
            // create a duplicate BP.
            const sBpNumber = oPosted.bpNumber;
            try {
                // CRHeader's key is "cr_id", not the default "ID" that
                // db.update(entity, scalarValue) assumes, so an explicit
                // .where() is required.
                await db.update('mdm.portal.CRHeader').where({ cr_id: crId }).set({
                    status: 'POSTED',
                    posted_object_no: sBpNumber,
                    posted_at: new Date(),
                    posting_error: null
                });
            } catch (updateError) {
                console.error(
                    `[s4] Business Partner ${sBpNumber} WAS ${oPosting.done} in S/4HANA for CR ${crId}, but writing ` +
                    'that back to the CR failed — set status/posted_object_no manually, do NOT re-post:',
                    updateError.message
                );
                return {
                    success: false,
                    message: `Business Partner ${sBpNumber} was ${oPosting.done} in S/4HANA, but CR ${crId} could not be updated: ${updateError.message}`,
                    posted_object_no: sBpNumber
                };
            }

            try {
                await this.createAuditLog('CR_HEADER', crId, 'POST', actorId, null, {
                    status: 'POSTED',
                    posted_object_no: sBpNumber,
                    changes: oPosted.changes,
                    warnings: oPosted.warnings
                });
                if (cr.requester) {
                    await db.run(
                        INSERT.into('mdm.portal.Notification').entries([{
                            notification_id: uuid(),
                            cr_cr_id: crId,
                            event_type: 'POSTED',
                            recipient: cr.requester,
                            channel: 'IN_APP',
                            subject: `Change Request ${crId} posted — Business Partner ${sBpNumber}`,
                            body: `Your change request ${crId} was posted to S/4HANA. Business Partner ${sBpNumber} has been ${oPosting.done}.` +
                                (oPosted.warnings.length ? ` Notes: ${oPosted.warnings.join(' ')}` : ''),
                            status: 'SENT',
                            sent_at: new Date()
                        }])
                    );
                }
            } catch (notifyError) {
                console.error(`[notify] Failed to write POSTED audit/notification for CR ${crId}:`, notifyError.message);
            }

            return {
                success: true,
                message: `Change Request ${crId} posted — Business Partner ${sBpNumber} ${oPosting.done}`,
                posted_object_no: sBpNumber
            };
        };

        // Groups a CR's CRReleaseStep rows into "stages" — the SAME
        // grouping algorithm as the "Resulting Approval Flow" diagram in
        // ReleaseStrategyDetail.controller.js: a step marked Sequential
        // always starts a new stage; a step marked Parallel joins whichever
        // stage came immediately before it. Steps within one stage are
        // notified/act simultaneously; stages run one after another.
        this._computeApprovalStages = async function (crId) {
            const steps = await SELECT.from('mdm.portal.CRReleaseStep')
                .where({ cr_cr_cr_id: crId })
                .orderBy('step_number');

            const aStages = [];
            steps.forEach((step) => {
                if (step.parallel && aStages.length > 0) {
                    aStages[aStages.length - 1].push(step);
                } else {
                    aStages.push([step]);
                }
            });
            return aStages;
        };

        // Every active user of ONE release step's release code (ReleaseCodeUser),
        // in a stable order; [] when the code has none or the lookup fails.
        // Each of them may approve the step, so each one is notified.
        this._lookupApproversForStep = async function (step) {
            try {
                if (!step || !step.release_code_release_code_id) { return []; }
                const aUsers = await SELECT.from('mdm.portal.ReleaseCodeUser')
                    .columns('user_id')
                    .where({
                        release_code_release_code_id: step.release_code_release_code_id,
                        active: true
                    })
                    .orderBy('user_id');
                return [...new Set(aUsers.map(u => u.user_id).filter(Boolean))];
            } catch (e) {
                console.error(`[workflow] Approver lookup failed for step ${step && step.step_number}:`, e.message);
                return [];
            }
        };

        // Who approved this step in the current approval round (lower case).
        // A new round (resubmission) creates the step rows again, so only
        // decisions made after the step was created count.
        this._approvalsOfStep = async function (crId, step) {
            const aDecisions = await SELECT.from('mdm.portal.CRApprovalDecision')
                .columns('acted_by', 'acted_at')
                .where({ cr_cr_id: crId, step_number: step.step_number, action: 'APPROVE' });
            const tFrom = step.createdAt ? new Date(step.createdAt).getTime() : 0;
            return [...new Set(aDecisions
                .filter(d => d.acted_by && (!d.acted_at || new Date(d.acted_at).getTime() >= tFrom))
                .map(d => String(d.acted_by).toLowerCase()))];
        };

        // The first active user of a step's release code, fallbackId when there is none.
        this._lookupApproverForStep = async function (step, fallbackId) {
            const aUsers = await this._lookupApproversForStep(step);
            return aUsers[0] || fallbackId;
        };

        // Convenience used at CR-submission time — looks up the approver
        // for the CR's very first step. Covers SaveBPChangeRequest's submit
        // path if ever called before any CRReleaseStep rows exist yet
        // (falls back to fallbackId).
        this._lookupApproverForCr = async function (crId, fallbackId) {
            const step = await SELECT.one.from('mdm.portal.CRReleaseStep')
                .where({ cr_cr_cr_id: crId })
                .orderBy('step_number');
            return this._lookupApproverForStep(step, fallbackId);
        };

        // Starts ONE workflow instance in SAP Build Process Automation for
        // ONE specific step's approver. Never throws — a failure here (e.g.
        // the workflow definition isn't published, or destination/
        // credentials are wrong) must never block CR submission or a later
        // approval decision; CRReleaseStep/CRHeader.status remain the
        // actual source of truth for this app's own approval state
        // regardless of whether BPA managed to notify anyone.
        //
        // The definitionId below is BPA's own generated ID for the
        // "CR_Approval" process (confirmed via the workflow-definitions
        // API) — NOT a name you choose yourself. It's tied to this specific
        // BTP tenant/project (us10.mdm-portal-nd2mtjke.mdmportalapproval),
        // so it WILL need updating if this project is ever redeployed to a
        // different subaccount, or released as a new major version.
        //
        // IMPORTANT: this sends a "step_number" context field that does
        // NOT exist yet in the BPA workflow's Context type — it needs to be
        // added in BPA Studio (Trigger node → Outputs/Context, same way
        // Strategy_id/approverEmail were added) before the callback step
        // (still to be built in BPA) can read it back.
        // "Sales Manager (SMG)" for an approval level (release code), for
        // notification texts. Just the ID if it has no description, '' if none.
        this._approvalLevelLabel = async function (releaseCodeId) {
            if (!releaseCodeId) { return ''; }
            try {
                const rc = await SELECT.one.from('mdm.portal.ReleaseCode')
                    .columns('description').where({ release_code_id: releaseCodeId });
                return rc && rc.description ? `${rc.description} (${releaseCodeId})` : releaseCodeId;
            } catch (e) {
                return releaseCodeId;
            }
        };

        // Rewrites notifications stored with the old step-number wording
        // ("Change Request X — step 2 needs your approval", "Step 2 of your
        // change request X was rejected." …) into the current wording, naming
        // the approval level of that step. Returns how many were changed.
        this._rewordOldNotifications = async function () {
            const aOld = await SELECT.from('mdm.portal.Notification')
                .columns('notification_id', 'cr_cr_id', 'subject', 'body')
                .where({ subject: { like: '% — step %' } })
                .or({ body: { like: 'Step % of your change request %' } })
                .or({ body: { like: "You've been assigned to review step %" } });
            let iChanged = 0;
            for (const n of aOld) {
                const mSubj = /^Change Request (\S+) — step (\d+) (needs your approval|approved)$/.exec(n.subject || '');
                const mBody = /^Step (\d+) of your change request (\S+) was (rejected|sent back for changes|approved and has moved to the next approver)\.(?: Comment: (.*))?$/s.exec(n.body || '');
                const sCr = n.cr_cr_id || (mSubj && mSubj[1]) || (mBody && mBody[2]);
                const iStep = Number((mSubj && mSubj[2]) || (mBody && mBody[1]) ||
                    ((/review step (\d+)/.exec(n.body || '') || [])[1]));
                if (!sCr || !iStep) { continue; }

                const step = await SELECT.one.from('mdm.portal.CRReleaseStep')
                    .columns('release_code_release_code_id', 'acted_by')
                    .where({ cr_cr_cr_id: sCr, step_number: iStep });
                const sLevel = await this._approvalLevelLabel(step && step.release_code_release_code_id);
                const sBy = step && step.acted_by
                    ? ` by ${step.acted_by}` + (sLevel ? `, ${sLevel}` : '')
                    : (sLevel ? ` at the ${sLevel} approval` : '');
                const sComment = mBody && mBody[4] ? ` Comment: "${mBody[4]}"` : '';

                let sSubject = n.subject, sBody = n.body;
                if (mSubj && mSubj[3] === 'needs your approval' || /review step \d+/.test(n.body || '')) {
                    const sAbout = await this._crShortDescription(sCr);
                    sSubject = sLevel ? `Change Request ${sCr} needs your approval as ${sLevel}` : `Change Request ${sCr} needs your approval`;
                    sBody = `Change request ${sCr}${sAbout} is waiting for your approval` +
                        (sLevel ? ` as ${sLevel}` : '') + '. Open My Approvals to review it.';
                } else if (mSubj && mSubj[3] === 'approved') {
                    sSubject = sLevel ? `Change Request ${sCr} approved by ${sLevel}` : `Change Request ${sCr} received an approval`;
                    sBody = `Your change request ${sCr} was approved${sBy}.${sComment}`;
                } else if (mBody && mBody[3] === 'rejected') {
                    sBody = `Your change request ${sCr} was rejected${sBy}.${sComment}`;
                } else if (mBody && mBody[3] === 'sent back for changes') {
                    sSubject = `Change Request ${sCr} was sent back for changes`;
                    sBody = `Your change request ${sCr} was sent back${sBy}. Please update it and submit it again.${sComment}`;
                }
                if (sSubject !== n.subject || sBody !== n.body) {
                    await UPDATE('mdm.portal.Notification').set({ subject: sSubject, body: sBody })
                        .where({ notification_id: n.notification_id });
                    iChanged++;
                }
            }
            return iChanged;
        };

        // " (Create · Organization)" — what a request is about, for notification texts
        this._crShortDescription = async function (crId) {
            try {
                const cr = await SELECT.one.from('mdm.portal.CRHeader')
                    .columns('request_type', 'bp_category_category_id').where({ cr_id: crId });
                if (!cr) { return ''; }
                const sType = cr.request_type
                    ? cr.request_type.charAt(0) + cr.request_type.slice(1).toLowerCase() : '';
                let sCategory = cr.bp_category_category_id || '';
                if (sCategory) {
                    const cat = await SELECT.one.from('mdm.portal.BPCategory')
                        .columns('description').where({ category_id: sCategory });
                    if (cat && cat.description) { sCategory = cat.description; }
                }
                const aParts = [sType, sCategory].filter(Boolean);
                return aParts.length ? ` (${aParts.join(' · ')})` : '';
            } catch (e) {
                return '';
            }
        };

        // approverEmail: one user, or an array of users — every active user of the
        // step's release code may approve it, so each one gets the notification.
        this._triggerApprovalWorkflow = async function (crId, stepNumber, strategyId, approverEmail, releaseCodeId) {
            const aRecipients = [...new Set([].concat(approverEmail || []).filter(Boolean))];
            // In-app notification for the approver(s) — written independently
            // of the BPA call below (own try/catch) so a temporarily broken
            // destination/BPA definition still leaves a visible, queryable
            // record that this step is now theirs to act on.
            // Worded by approval level (e.g. "Sales Manager (SMG)"), not by
            // step number: steps of a parallel stage start together, so
            // "step 2" would wrongly suggest step 1 was already done.
            try {
                const sLevel = await this._approvalLevelLabel(releaseCodeId);
                const sAbout = await this._crShortDescription(crId);
                if (aRecipients.length) {
                    await cds.db.run(
                        INSERT.into('mdm.portal.Notification').entries(aRecipients.map(sRecipient => ({
                            notification_id: uuid(),
                            cr_cr_id: crId,
                            event_type: 'ASSIGNED',
                            recipient: sRecipient,
                            channel: 'IN_APP',
                            subject: sLevel
                                ? `Change Request ${crId} needs your approval as ${sLevel}`
                                : `Change Request ${crId} needs your approval`,
                            body: `Change request ${crId}${sAbout} is waiting for your approval` +
                                (sLevel ? ` as ${sLevel}` : '') + `. Open My Approvals to review it.`,
                            status: 'SENT',
                            sent_at: new Date()
                        })))
                    );
                }
            } catch (notifyError) {
                console.error(
                    `[notify] Failed to write ASSIGNED notification for CR ${crId} step ${stepNumber}:`,
                    notifyError.message
                );
            }


            try {
                await this.workflow.send({
                    method: 'POST',
                    path: '/public/workflow/rest/v1/workflow-instances',
                    data: {
                        definitionId: 'us10.mdm-portal-nd2mtjke.mdmportalapproval.cR_Approval',
                        context: {
                            cr_id: crId,
                            step_number: stepNumber,
                            Strategy_id: strategyId,
                            // several approvers: comma-separated, as BPA's task recipients take them
                            approverEmail: aRecipients.join(',')
                        }
                    }
                });
                console.log(`[workflow] Started BPA workflow instance for CR ${crId}, step ${stepNumber} (approver(s): ${aRecipients.join(', ')})`);
            } catch (workflowError) {
                console.error(
                    `[workflow] Failed to start BPA workflow for ${crId} step ${stepNumber}:`,
                    workflowError.message,
                    workflowError.response?.status,
                    workflowError.response?.data
                );
            }
        };

        // Triggers a workflow instance for EVERY step in one "stage" (a
        // stage has more than one step when they're marked Parallel — e.g.
        // SMG + FIN running together) — each gets notified simultaneously.
        // Every active user of a step's release code is notified, as any of
        // them may approve it. When the code has exactly one active user, that
        // user is written to CRReleaseStep.assigned_to, so the request shows who
        // the step went to; with several users it stays empty (the release
        // code says who may act). When the code has no active user the
        // notification goes to fallbackApproverId and assigned_to stays empty.
        this._triggerStage = async function (crId, strategyId, stage, fallbackApproverId) {
            for (const step of (stage || [])) {
                const aApprovers = await this._lookupApproversForStep(step);
                if (aApprovers.length === 1) {
                    try {
                        await cds.db.run(UPDATE('mdm.portal.CRReleaseStep')
                            .set({ assigned_to: aApprovers[0] })
                            .where({ cr_cr_cr_id: crId, step_number: step.step_number, sequence_within_step: step.sequence_within_step }));
                    } catch (e) {
                        console.error(`[workflow] Could not record the approver of CR ${crId} step ${step.step_number}:`, e.message);
                    }
                } else if (!aApprovers.length) {
                    console.warn(`[workflow] CR ${crId} step ${step.step_number}: release code ` +
                        `${step.release_code_release_code_id} has no active user — notifying ${fallbackApproverId} instead.`);
                }
                const aRecipients = aApprovers.length ? aApprovers : [fallbackApproverId];
                await this._triggerApprovalWorkflow(crId, step.step_number, strategyId, aRecipients, step.release_code_release_code_id);
            }
        };

        // Tells the approvers who currently have the request that its
        // requester changed it. Never throws — a missing notification must
        // not block the change itself.
        this._notifyApproversOfChange = async function (crId, actorId) {
            try {
                // the stage waiting for approval: the first one with a step not yet approved
                const aStages = await this._computeApprovalStages(crId);
                const aOpen = (aStages.find(st => st.some(s => s.status !== 'APPROVED')) || [])
                    .filter(s => s.status !== 'APPROVED');
                const aApprovers = [];
                for (const s of aOpen) {
                    const aUsers = await this._lookupApproversForStep(s);
                    (aUsers.length ? aUsers : [s.assigned_to]).forEach(u => { if (u && !aApprovers.includes(u)) { aApprovers.push(u); } });
                }
                if (!aApprovers.length) { return; }
                const sAbout = await this._crShortDescription(crId);
                await cds.db.run(INSERT.into('mdm.portal.Notification').entries(aApprovers.map(a => ({
                    notification_id: uuid(),
                    cr_cr_id: crId,
                    event_type: 'ASSIGNED',
                    recipient: a,
                    channel: 'IN_APP',
                    subject: `Change Request ${crId} was changed and needs your approval`,
                    body: `Change request ${crId}${sAbout} was changed by ${actorId} while waiting for your approval. ` +
                        'Open My Approvals to review the current data.',
                    status: 'SENT',
                    sent_at: new Date()
                }))));
            } catch (e) {
                console.error(`[notify] Failed to tell the approvers about the change of CR ${crId}:`, e.message);
            }
        };

        // Shared core for recording one approve/reject/send-back decision
        // on a CR's release step — used by BOTH the manual approveReleaseStep
        // action and the BPA-facing recordApprovalDecision callback, so the
        // two stay consistent instead of duplicating logic that could drift
        // apart. On APPROVE, if this step's whole STAGE is now fully
        // approved, this also triggers the NEXT stage's workflow
        // instance(s) — or marks the CR fully APPROVED if this was the
        // last stage. This is the actual mechanism behind "approving
        // notifies the next approver".
        // seenModifiedAt (optional): modifiedAt of the request as the approver
        // saw it. The requester may still change a request until the first
        // decision, so a decision on an older version is refused.
        this._applyStepDecision = async function (crId, stepNumber, decision, comment, actorId, seenModifiedAt) {
            const db = cds.db;

            // Locked: see the same lock in SaveBPChangeRequest
            const oHeader = await SELECT.one.from('mdm.portal.CRHeader').where({ cr_id: crId }).forUpdate();
            if (seenModifiedAt && oHeader && oHeader.modifiedAt &&
                new Date(seenModifiedAt).getTime() !== new Date(oHeader.modifiedAt).getTime()) {
                const oChanged = new Error(`Request ${crId} was changed by the requester after you opened it. ` +
                    'Please review the current data and decide again.');
                oChanged.status = 409;
                throw oChanged;
            }

            const step = await SELECT.one.from('mdm.portal.CRReleaseStep')
                .where({ cr_cr_cr_id: crId, step_number: stepNumber });

            if (!step) {
                throw new Error(`Step ${stepNumber} not found for CR ${crId}`);
            }

            const validDecisions = ['APPROVE', 'REJECT', 'SEND_BACK'];
            if (!validDecisions.includes(decision)) {
                throw new Error(`Invalid decision: ${decision}`);
            }

            if (step.status !== 'PENDING' && step.status !== 'IN_PROGRESS') {
                const oDone = new Error(`Step ${stepNumber} of request ${crId} was already ` +
                    `${String(step.status || '').toLowerCase().replace(/_/g, ' ')}.`);
                oDone.status = 400;
                throw oDone;
            }

            // The users of a step's release code approve in parallel: the first
            // approval by any one of them completes the step and the request moves
            // on to the next level. One reject / send back ends it.
            if (decision === 'APPROVE') {
                const sActor = String(actorId || '').toLowerCase();
                const aApprovedBy = await this._approvalsOfStep(crId, step);
                if (aApprovedBy.includes(sActor)) {
                    const oTwice = new Error(`You have already approved step ${stepNumber} of request ${crId}.`);
                    oTwice.status = 400;
                    throw oTwice;
                }
            }

            // Final approval: run the SAP checks again (SAP data may have changed since
            // the request was submitted). E / T stop the approval before anything is written.
            if (decision === 'APPROVE') {
                const aStagesPre = await this._computeApprovalStages(crId);
                const iIdx = aStagesPre.findIndex(st => st.some(s => s.step_number === stepNumber));
                if (iIdx >= 0 && iIdx === aStagesPre.length - 1) {
                    const aOthers = await SELECT.from('mdm.portal.CRReleaseStep')
                        .where({ cr_cr_cr_id: crId, step_number: { in: aStagesPre[iIdx].map(s => s.step_number) } });
                    const bLast = aOthers.every(s => s.step_number === stepNumber || s.status === 'APPROVED');
                    if (bLast) { await this._runSapChecksForCr(crId); }
                }
            }

            await db.update('mdm.portal.CRReleaseStep')
                .where({
                    cr_cr_cr_id: crId,
                    step_number: stepNumber,
                    sequence_within_step: step.sequence_within_step
                })
                .set({
                    status: decision === 'APPROVE' ? 'APPROVED'
                        : decision === 'REJECT' ? 'REJECTED' : 'SENT_BACK',
                    acted_by: actorId,
                    acted_at: new Date(),
                    comment
                });

            await db.run(
                INSERT.into('mdm.portal.CRApprovalDecision').entries([{
                    decision_id: uuid(),
                    cr_cr_id: crId,
                    step_number: stepNumber,
                    sequence_within_step: step.sequence_within_step,
                    release_code_release_code_id: step.release_code_release_code_id,
                    action: decision,
                    acted_by: actorId,
                    acted_at: new Date(),
                    comment
                }])
            );

            let bTriggeredNextStage = false;
            let bFullyApproved = false;

            // NOTE: CRReleaseStrategy.overall_status / .current_step used to
            // be written once at submit time (createReleaseStrategySnapshot)
            // and never touched again here, which left them permanently
            // stale ('IN_PROGRESS' / 1) no matter how far the actual
            // approval progressed — CRReleaseStep.status and CRHeader.status
            // were always the real source of truth. The UI has been fixed
            // to derive everything from those instead of trusting this
            // entity, but these updates keep CRReleaseStrategy itself
            // honest too, for any other consumer (reports, future
            // integrations, direct queries) that might read it.
            if (decision === 'REJECT') {
                await db.update('mdm.portal.CRHeader').where({ cr_id: crId }).set({ status: 'REJECTED' });
                await db.update('mdm.portal.CRReleaseStrategy').where({ cr_cr_id: crId }).set({ overall_status: 'REJECTED' });
            } else if (decision === 'SEND_BACK') {
                await db.update('mdm.portal.CRHeader').where({ cr_id: crId }).set({ status: 'SENT_BACK' });
                // overall_status intentionally left untouched: the
                // OverallApprovalStatus enum (IN_PROGRESS/APPROVED/
                // REJECTED/CANCELLED) has no SENT_BACK value — unlike a
                // Reject, a Send Back isn't a final outcome, so leaving it
                // at IN_PROGRESS (its existing value) is the closest
                // accurate state rather than forcing it into one of the
                // other three, which would misrepresent it as final.
            } else if (decision === 'APPROVE') {
                const aStages = await this._computeApprovalStages(crId);
                const iCurrentStageIdx = aStages.findIndex((stage) =>
                    stage.some((s) => s.step_number === stepNumber)
                );
                const aCurrentStage = iCurrentStageIdx >= 0 ? aStages[iCurrentStageIdx] : [];

                // Re-read the current stage's steps fresh — the update
                // above only changed the one we just acted on; the others
                // (if this is a Parallel, multi-step stage) are whatever
                // they already were.
                const aCurrentStageFresh = aCurrentStage.length
                    ? await SELECT.from('mdm.portal.CRReleaseStep')
                        .where({ cr_cr_cr_id: crId, step_number: { in: aCurrentStage.map((s) => s.step_number) } })
                    : [];

                const bStageFullyApproved = aCurrentStageFresh.length > 0 &&
                    aCurrentStageFresh.every((s) => s.status === 'APPROVED');

                if (bStageFullyApproved) {
                    const oNextStage = aStages[iCurrentStageIdx + 1];
                    if (oNextStage) {
                        const cr = await SELECT.one.from('mdm.portal.CRHeader').where({ cr_id: crId });
                        await this._triggerStage(crId, cr ? cr.strategy_strategy_id : null, oNextStage, actorId);
                        bTriggeredNextStage = true;
                        // current_step tracks the lowest step_number in the
                        // newly-active stage — same "stage anchor" convention
                        // already used client-side (e.g. ApprovalDetail's
                        // _iCurrentStageNumber = aCurrentStage[0].step_number).
                        await db.update('mdm.portal.CRReleaseStrategy').where({ cr_cr_id: crId })
                            .set({ current_step: oNextStage[0].step_number });
                    } else {
                        // No more stages — every step across the whole CR is approved.
                        await db.update('mdm.portal.CRHeader').where({ cr_id: crId }).set({ status: 'APPROVED' });
                        await db.update('mdm.portal.CRReleaseStrategy').where({ cr_cr_id: crId })
                            .set({ overall_status: 'APPROVED' });
                        bFullyApproved = true;
                    }
                }
            }

            await this._notifyRequesterOfDecision(crId, stepNumber, decision, comment, bFullyApproved, {
                releaseCodeId: step.release_code_release_code_id,
                actorId: actorId,
                movedOn: bTriggeredNextStage
            });

            await this.createAuditLog('CR_RELEASE_STEP', `${crId}#${stepNumber}`, decision, actorId);

            // Last approval recorded — create / update / mark for deletion
            // the Business Partner in S/4HANA straight away (depending on
            // the request type) and write the BP number back to the CR.
            // _postApprovedCr never throws, so an S/4 problem leaves the
            // decision above intact and the CR in POSTING_FAILED (retry via
            // postChangeRequest).
            // The outcome goes back to the approver so the screen can tell
            // them right away whether it was posted or failed.
            let oPostResult = null;
            if (bFullyApproved) {
                oPostResult = await this._postApprovedCr(crId, actorId);
            }

            return {
                success: true,
                message: `${crId} ${({ APPROVE: 'approved', REJECT: 'rejected', SEND_BACK: 'sent back' })[decision]}.`,
                nextStageTriggered: bTriggeredNextStage,
                fullyApproved: bFullyApproved,
                postingAttempted: !!oPostResult,
                postingSuccess: oPostResult ? !!oPostResult.success : false,
                postingMessage: oPostResult ? (oPostResult.message || '') : '',
                postedObjectNo: oPostResult ? (oPostResult.posted_object_no || null) : null
            };
        };

        // Writes an IN_APP Notification for the CR's requester every time
        // ANY approver makes a decision on ANY of their steps — this is
        // what "share the response with the creator of the request" means
        // in the required flow: the requester hears about each individual
        // step's outcome as it happens, not just the final approve/reject.
        // Never throws — same philosophy as _triggerApprovalWorkflow: a
        // notification failure must never roll back or block the decision
        // that was already committed to CRReleaseStep/CRHeader above.
        // oInfo: { releaseCodeId, actorId, movedOn } — who decided, at which
        // approval level, and whether the request moved on to the next stage
        // (in a parallel stage it waits until every approver of it approved).
        this._notifyRequesterOfDecision = async function (crId, stepNumber, decision, comment, bFullyApproved, oInfo) {
            try {
                const cr = await SELECT.one.from('mdm.portal.CRHeader').where({ cr_id: crId });
                if (!cr || !cr.requester) { return; }

                const mEvent = { APPROVE: 'APPROVED', REJECT: 'REJECTED', SEND_BACK: 'SENT_BACK' };
                const sEvent = mEvent[decision] || 'APPROVED';

                const oI = oInfo || {};
                const sLevel = await this._approvalLevelLabel(oI.releaseCodeId);
                // "by jane@x.com, Sales Manager (SMG)" / "by jane@x.com" / "at the Sales Manager (SMG) approval"
                const sBy = [
                    oI.actorId ? ` by ${oI.actorId}` : '',
                    sLevel ? (oI.actorId ? `, ${sLevel}` : ` at the ${sLevel} approval`) : ''
                ].join('');
                const sComment = comment ? ` Comment: "${comment}"` : '';

                var sSubject, sBody;
                if (decision === 'REJECT') {
                    sSubject = `Change Request ${crId} was rejected`;
                    sBody = `Your change request ${crId} was rejected${sBy}.${sComment}`;
                } else if (decision === 'SEND_BACK') {
                    sSubject = `Change Request ${crId} was sent back for changes`;
                    sBody = `Your change request ${crId} was sent back${sBy}. Please update it and submit it again.${sComment}`;
                } else if (bFullyApproved) {
                    sSubject = `Change Request ${crId} is fully approved`;
                    sBody = `Your change request ${crId} has been approved by all required approvers.`;
                } else {
                    sSubject = sLevel
                        ? `Change Request ${crId} approved by ${sLevel}`
                        : `Change Request ${crId} received an approval`;
                    sBody = `Your change request ${crId} was approved${sBy}. ` +
                        (oI.movedOn
                            ? 'It has moved on to the next approval.'
                            : 'It is still waiting for the other approvals.') + sComment;
                }

                await cds.db.run(
                    INSERT.into('mdm.portal.Notification').entries([{
                        notification_id: uuid(),
                        cr_cr_id: crId,
                        event_type: sEvent,
                        recipient: cr.requester,
                        channel: 'IN_APP',
                        subject: sSubject,
                        body: sBody,
                        status: 'SENT',
                        sent_at: new Date()
                    }])
                );
            } catch (notifyError) {
                console.error(
                    `[notify] Failed to notify requester for CR ${crId} step ${stepNumber}:`,
                    notifyError.message
                );
            }
        };

        this.createAuditLog = async function (
            entityName,
            entityKey,
            action,
            actor,
            beforeValue,
            afterValue
        ) {
            const db = cds.db;
            await db.run(
                INSERT.into('mdm.portal.AuditLog').entries([
                    {
                        audit_id: uuid(),
                        entity_name: entityName,
                        entity_key: entityKey,
                        action,
                        actor,
                        acted_at: new Date(),
                        before_value: beforeValue ? JSON.stringify(beforeValue) : null,
                        after_value: afterValue ? JSON.stringify(afterValue) : null
                    },
                ])
            );
        };

        // =====================================================================
        //  AUDIT HOOKS — FieldMaster, FieldGroup, BPCategory, BPRole,
        //  StrategyCharacteristic, ReleaseStrategy
        //  Writes a row to AuditLog on every CREATE, UPDATE, DELETE so that
        //  the Change Log tab on each detail screen shows a full history.
        //  "key" may be a single field name (existing entities) or an array
        //  of field names for composite keys (StrategyCharacteristic /
        //  ReleaseStrategy both key on id + master_data_type) — entity_key
        //  is then the key values joined with "::".
        // =====================================================================

        const AUDIT_ENTITIES = [
            { entity: 'FieldMasters', name: 'FieldMaster', key: 'field_id' },
            { entity: 'FieldGroups', name: 'FieldGroup', key: 'group_id' },
            { entity: 'BPCategories', name: 'BPCategory', key: 'category_id' },
            { entity: 'BPRoles', name: 'BPRole', key: 'role_id' },
            { entity: 'ReleaseCodes', name: 'ReleaseCode', key: 'release_code_id' },
            { entity: 'ValueTables', name: 'ValueTable', key: 'value_table_id' },
            {
                entity: 'StrategyCharacteristics', name: 'StrategyCharacteristic',
                key: ['characteristic_id', 'master_data_type_master_data_type_id']
            },
            {
                entity: 'ReleaseStrategies', name: 'ReleaseStrategy',
                key: ['strategy_id', 'master_data_type_master_data_type_id']
            },
        ];

        // ── Field Group change log: record field assignments ──────────────
        // Assigning a field to a group is saved as a change to the FIELD
        // (its main_group / sub_group), so it only reached the Field Master log.
        // Write a matching entry into the Field Group's own log as well.
        const FG_LEVELS = [
            ['main_group_group_id', 'Main Group'],
            ['sub_group_group_id',  'Sub Group']
        ];
        const logGroupAssignments = async (before, after, actor) => {
            const sField = (after && after.field_id) || (before && before.field_id);
            if (!sField) { return; }
            for (const [col, level] of FG_LEVELS) {
                const was = before ? before[col] : null;
                const now = after ? after[col] : null;
                if ((was || null) === (now || null)) { continue; }
                if (was) {
                    await this.createAuditLog('FieldGroup', was, 'UPDATE', actor,
                        { field_removed: sField, level }, null);
                }
                if (now) {
                    await this.createAuditLog('FieldGroup', now, 'UPDATE', actor,
                        null, { field_assigned: sField, level });
                }
            }
        };
        this.after('CREATE', 'FieldMasters', async (data, req) => {
            try {
                const o = Array.isArray(data) ? data[0] : data;
                if (!o || !o.field_id) { return; }
                const aRow = await cds.db.read('mdm.portal.FieldMaster')
                    .where({ field_id: o.field_id });
                await logGroupAssignments(null, aRow && aRow[0], req.user?.id || 'system');
            } catch (e) { console.error('[audit] field-group assignment (create):', e.message); }
        });
        this.after('UPDATE', 'FieldMasters', async (data, req) => {
            try {
                const o = Array.isArray(data) ? data[0] : data;
                const sFieldId = (o && o.field_id) || req._auditKey;
                if (!sFieldId) { return; }
                const aRow = await cds.db.read('mdm.portal.FieldMaster').where({ field_id: sFieldId });
                await logGroupAssignments(req._auditBefore || null, aRow && aRow[0], req.user?.id || 'system');
            } catch (e) { console.error('[audit] field-group assignment (update):', e.message); }
        });

        // ── Field Master change log: record BP role assignments (Usage tab) ──
        // Assigning a field to a BP role / removing / changing it is saved on the
        // role-field link, not on the field itself, so it never reached the
        // field's Change Log. Write a matching entry under the field.
        const roleLinkKey = (req, o) => {
            const p0 = req.params && req.params[0];
            const src = (p0 && typeof p0 === 'object') ? p0 : {};
            return {
                role_role_id: (o && o.role_role_id) || src.role_role_id || (req.data && req.data.role_role_id),
                field_field_id: (o && o.field_field_id) || src.field_field_id || (req.data && req.data.field_field_id)
            };
        };
        const roleLinkRead = async (k) => {
            if (!k.role_role_id || !k.field_field_id) { return null; }
            const a = await cds.db.read('mdm.portal.BPRoleField').where(k);
            return a && a[0] ? a[0] : null;
        };
        // keys carry the role, so an edit still says which role it was about
        const roleLinkText = (r) => ({
            [`${r.role_role_id} field_status`]: r.field_status,
            [`${r.role_role_id} sequence`]: r.sequence
        });
        this.after('CREATE', 'BPRoleFields', async (data, req) => {
            try {
                const o = Array.isArray(data) ? data[0] : data;
                const row = await roleLinkRead(roleLinkKey(req, o));
                if (!row) { return; }
                await this.createAuditLog('FieldMaster', row.field_field_id, 'UPDATE',
                    req.user?.id || 'system', null, { role_assigned: row.role_role_id, field_status: row.field_status, sequence: row.sequence });
            } catch (e) { console.error('[audit] role assignment (create):', e.message); }
        });
        this.before('UPDATE', 'BPRoleFields', async (req) => {
            try { req._roleLinkBefore = await roleLinkRead(roleLinkKey(req)); } catch (e) { /* no before image */ }
        });
        this.after('UPDATE', 'BPRoleFields', async (data, req) => {
            try {
                const o = Array.isArray(data) ? data[0] : data;
                const k = roleLinkKey(req, o);
                const row = await roleLinkRead(k);
                if (!row) { return; }
                await this.createAuditLog('FieldMaster', row.field_field_id, 'UPDATE',
                    req.user?.id || 'system',
                    req._roleLinkBefore ? roleLinkText(req._roleLinkBefore) : null, roleLinkText(row));
            } catch (e) { console.error('[audit] role assignment (update):', e.message); }
        });
        this.before('DELETE', 'BPRoleFields', async (req) => {
            try { req._roleLinkBefore = await roleLinkRead(roleLinkKey(req)); } catch (e) { /* no before image */ }
        });
        this.after('DELETE', 'BPRoleFields', async (data, req) => {
            const oGone = req._roleLinkBefore || roleLinkKey(req);
            if (oGone.role_role_id && oGone.field_field_id) {
                await require('./role-layout').removeEmptySections(oGone.role_role_id, oGone.field_field_id);
            }
            try {
                const b = req._roleLinkBefore;
                if (!b) { return; }
                await this.createAuditLog('FieldMaster', b.field_field_id, 'UPDATE',
                    req.user?.id || 'system', { role_removed: b.role_role_id, field_status: b.field_status, sequence: b.sequence }, null);
            } catch (e) { console.error('[audit] role assignment (delete):', e.message); }
        });

        // ── Block deleting a Validation Rule that is still linked to fields ──
        this.before('DELETE', 'ValidationRules', async (req) => {
            const sId = req.data && req.data.validation_id;
            if (!sId) { return; }
            const aFields = await SELECT.from('mdm.portal.FieldMaster')
                .columns('field_id').where({ validation_validation_id: sId });
            const aCols = await SELECT.from('mdm.portal.GridColumn')
                .columns('field_field_id').where({ validation_validation_id: sId });
            const aLinked = [...new Set(
                aFields.map(f => f.field_id).concat(aCols.map(c => c.field_field_id))
            )];
            if (aLinked.length) {
                return req.reject(409,
                    `Validation rule "${sId}" is linked to field(s): ${aLinked.join(', ')}. ` +
                    `Remove the rule from those fields first, then delete it.`);
            }
        });

        // ── Block deleting a Field Master entry that is still assigned to BP roles ──
        this.before('DELETE', 'FieldMasters', async (req) => {
            const sFieldId = req.data && req.data.field_id;
            if (!sFieldId) { return; }

            const aAssigned = await SELECT.from('mdm.portal.BPRoleField')
                .columns('role_role_id').where({ field_field_id: sFieldId });
            const aPrereq = await SELECT.from('mdm.portal.BPRolePrereqField')
                .columns('role_role_id').where({ field_field_id: sFieldId });

            // Only block deletion for roles that still exist (ignore orphan references)
            const existingRoles = new Set((await SELECT.from('mdm.portal.BPRole').columns('role_id')).map(r => r.role_id));
            const aRoles = [...new Set(
                aAssigned.concat(aPrereq).map(r => r.role_role_id)
            )].filter(id => existingRoles.has(id));

            if (aRoles.length) {
                return req.reject(409,
                    `Field "${sFieldId}" is assigned to BP role(s): ${aRoles.join(', ')}. ` +
                    `Please remove it from those roles first, then delete it.`);
            }

            // Clean up orphan role-field references for deleted roles
            const aOrphanRoles = [...new Set(
                aAssigned.concat(aPrereq).map(r => r.role_role_id)
            )].filter(id => !existingRoles.has(id));
            if (aOrphanRoles.length) {
                await DELETE.from('mdm.portal.BPRoleField').where({ field_field_id: sFieldId, role_role_id: { in: aOrphanRoles } });
                await DELETE.from('mdm.portal.BPRolePrereqField').where({ field_field_id: sFieldId, role_role_id: { in: aOrphanRoles } });
            }

            // dropdown values belong to the field
            await DELETE.from('mdm.portal.FieldOption').where({ field_field_id: sFieldId });
            await DELETE.from('mdm.portal.GridColumnOption').where({ field_field_id: sFieldId });
        });

        // =====================================================================
        //  APPROVAL LEVELS: an approval flow (release strategy) has at most
        //  MAX_APPROVAL_LEVELS steps, numbered (Sequence) 1 to MAX_APPROVAL_LEVELS.
        // =====================================================================
        const checkStepNumber = (req, iStep) => {
            if (iStep === undefined || iStep === null) { return true; }
            const n = Number(iStep);
            if (!Number.isInteger(n) || n < 1 || n > MAX_APPROVAL_LEVELS) {
                req.error(400, `Sequence must be a number from 1 to ${MAX_APPROVAL_LEVELS}.`);
                return false;
            }
            return true;
        };
        this.before(['CREATE', 'UPDATE'], 'ReleaseStrategySteps', async (req) => {
            const d = req.data || {};
            if (!checkStepNumber(req, d.step_number)) { return; }
            if (req.event !== 'CREATE') { return; }
            // the approval flow: in the data, or the parent of /ReleaseStrategies(...)/steps
            const oParent = (req.params && req.params[0] && typeof req.params[0] === 'object') ? req.params[0] : {};
            const sStrategy = d.strategy_strategy_id || oParent.strategy_id;
            const sMdt = d.strategy_master_data_type_master_data_type_id || oParent.master_data_type_master_data_type_id;
            if (!sStrategy) { return; }
            const oWhere = { strategy_strategy_id: sStrategy };
            if (sMdt) { oWhere.strategy_master_data_type_master_data_type_id = sMdt; }
            const aSteps = await SELECT.from('mdm.portal.ReleaseStrategyStep').columns('step_number').where(oWhere);
            const iOthers = aSteps.filter(o => o.step_number !== Number(d.step_number)).length;
            if (iOthers >= MAX_APPROVAL_LEVELS) {
                req.error(400, `An approval flow can have at most ${MAX_APPROVAL_LEVELS} approval levels.`);
            }
        });
        this.before(['CREATE', 'UPDATE'], 'ReleaseStrategies', (req) => {
            const aSteps = (req.data && req.data.steps) || null;
            if (!Array.isArray(aSteps)) { return; }
            if (aSteps.length > MAX_APPROVAL_LEVELS) {
                return req.error(400, `An approval flow can have at most ${MAX_APPROVAL_LEVELS} approval levels.`);
            }
            aSteps.every(o => checkStepNumber(req, o.step_number));
        });

        // =====================================================================
        //  SECTIONS (Maintain Section = FieldGroup in HANA) ARE THE ONLY SOURCE
        //  for a field's main / sub group. A field may only point to a section
        //  that exists there, and a section can't be deleted while fields use it.
        // =====================================================================
        const SECTION_COLS = ['main_group_group_id', 'sub_group_group_id'];
        this.before(['CREATE', 'UPDATE'], 'FieldMasters', async (req) => {
            const aRows = Array.isArray(req.data) ? req.data : [req.data || {}];
            const aIds = [...new Set(aRows.flatMap(o => SECTION_COLS.map(c => o[c]).filter(Boolean)))];
            if (!aIds.length) { return; }
            const aFound = await SELECT.from('mdm.portal.FieldGroup')
                .columns('group_id', 'parent_group_id_group_id').where({ group_id: { in: aIds } });
            const mFound = new Map(aFound.map(g => [g.group_id, g]));
            const aMissing = aIds.filter(id => !mFound.has(id));
            if (aMissing.length) {
                return req.reject(400, `Section(s) ${aMissing.join(', ')} do not exist in Maintain Section. ` +
                    `Choose a main group and sub group maintained there.`);
            }
            for (const o of aRows) {
                const sMain = o.main_group_group_id, sSub = o.sub_group_group_id;
                const oSub = sSub && mFound.get(sSub);
                const sParent = oSub && oSub.parent_group_id_group_id;
                if (sMain && sParent && sParent !== sMain) {
                    return req.reject(400, `Sub group ${sSub} belongs to main group ${sParent}, not ${sMain}.`);
                }
            }
        });

        // A field uses either Data Check (sap_validation) or Search Help (display type
        // SEARCH_HELP), not both. Grid fields are not checked (their columns carry their
        // own display types).
        this.before(['CREATE', 'UPDATE'], 'FieldMasters', async (req) => {
            const d = req.data || {};
            if (Array.isArray(d)) { return; }
            if (!('sap_validation' in d) && !('display_type' in d) && !('grid' in d)) { return; }
            const sId = d.field_id || (req.params && req.params[0] && (req.params[0].field_id || req.params[0]));
            const oOld = (req.event === 'UPDATE' && sId)
                ? await SELECT.one.from('mdm.portal.FieldMaster')
                    .columns('sap_validation', 'display_type', 'grid').where({ field_id: sId })
                : null;
            const pick = k => (k in d ? d[k] : (oOld ? oOld[k] : null));
            const bOn = v => v === true || v === 1 || v === 'true';
            if (!bOn(pick('grid')) && bOn(pick('sap_validation')) && pick('display_type') === 'SEARCH_HELP') {
                return req.reject(400, (sId ? `Field ${sId}: ` : '') + 'select either Data Check or Search Help, not both.');
            }
        });

        this.before('DELETE', 'FieldGroups', async (req) => {
            const tx = cds.tx(req);
            const sDelId = req.data.group_id || (req.params && req.params[0] && (req.params[0].group_id || req.params[0]));
            if (!sDelId) { return; }

            // Block deletion only if the section is assigned to a BP role
            const aRoles = await tx.run(SELECT.from('mdm.portal.BPRoleSection').columns('role_role_id')
                .where({ section_id: sDelId }));
            const existingRoles = new Set((await tx.run(SELECT.from('mdm.portal.BPRole').columns('role_id'))).map(r => r.role_id));
            const aActiveRoles = aRoles.filter(r => existingRoles.has(r.role_role_id));
            if (aActiveRoles.length) {
                return req.reject(409, `Section "${sDelId}" is assigned to BP role(s): ${[...new Set(aActiveRoles.map(r => r.role_role_id))].join(', ')}. Remove it from those roles first.`);
            }

            // Clear field assignments for this section
            await tx.run(UPDATE('mdm.portal.FieldMaster')
                .set({ main_group_group_id: null, sub_group_group_id: null })
                .where({ main_group_group_id: sDelId }));
            await tx.run(UPDATE('mdm.portal.FieldMaster')
                .set({ sub_group_group_id: null })
                .where({ sub_group_group_id: sDelId }));

            // Promote child sections to parent sections
            const aChildren = await tx.run(SELECT.from('mdm.portal.FieldGroup').columns('group_id')
                .where({ parent_group_id_group_id: sDelId }));
            if (aChildren.length) {
                await tx.run(UPDATE('mdm.portal.FieldGroup')
                    .set({ parent_group_id_group_id: null })
                    .where({ parent_group_id_group_id: sDelId }));
                for (const child of aChildren) {
                    await tx.run(UPDATE('mdm.portal.FieldMaster')
                        .set({ main_group_group_id: child.group_id, sub_group_group_id: null })
                        .where({ sub_group_group_id: child.group_id }));
                }
            }

            // Clean up orphan role-section references
            await tx.run(DELETE.from('mdm.portal.BPRoleSection').where({ section_id: sDelId }));
            await tx.run(DELETE.from('mdm.portal.BPRoleInactiveSection').where({ section_id: sDelId }));
        });

        // =====================================================================
        //  SECTION ACTIVE STATUS FOLLOWS THE PARENT
        //  - deactivating a section deactivates all of its child sections
        //  - a child section can't be active (activated, created or moved)
        //    under a parent section that is inactive
        // =====================================================================
        const isOn = v => v === true || v === 1 || v === 'true';
        this.before(['CREATE', 'UPDATE'], 'FieldGroups', async (req) => {
            const d = req.data || {};
            const sId = d.group_id || (req.params && req.params[0] &&
                (req.params[0].group_id || req.params[0]));
            const oOld = (req.event === 'UPDATE' && sId)
                ? await SELECT.one.from('mdm.portal.FieldGroup')
                    .columns('active', 'parent_group_id_group_id', 'master_data_type_master_data_type_id', 'description')
                    .where({ group_id: sId })
                : null;
            const bActive = 'active' in d ? isOn(d.active) : (oOld ? isOn(oOld.active) : true);
            const sParent = 'parent_group_id_group_id' in d
                ? d.parent_group_id_group_id : (oOld && oOld.parent_group_id_group_id);
            const sMdt = d.master_data_type_master_data_type_id
                || (oOld && oOld.master_data_type_master_data_type_id) || '';

            // a child section must be in the same master data type as its parent section
            const oParent = sParent ? await SELECT.one.from('mdm.portal.FieldGroup')
                .columns('active', 'master_data_type_master_data_type_id').where({ group_id: sParent }) : null;
            if (oParent && sMdt && oParent.master_data_type_master_data_type_id !== sMdt) {
                return req.reject(400, `Master Data Type mismatch: child section is "${sMdt}" but its ` +
                    `parent section ${sParent} is "${oParent.master_data_type_master_data_type_id}". ` +
                    `A child section must use the same Master Data Type as its parent section.`);
            }

            // the label must be unique among the sections at the same level of the same
            // master data type: parent sections among parent sections, child sections
            // among the child sections of the same parent (case and spaces ignored).
            // Checked on create and on every edit of a section.
            const sDesc = 'description' in d ? d.description : (oOld && oOld.description);
            const norm = v => String(v || '').trim().replace(/\s+/g, ' ').toUpperCase();
            if (norm(sDesc) && sMdt) {
                const aSame = await SELECT.from('mdm.portal.FieldGroup')
                    .columns('group_id', 'description', 'parent_group_id_group_id')
                    .where({ master_data_type_master_data_type_id: sMdt });
                const oDup = aSame.find(g => g.group_id !== sId &&
                    (g.parent_group_id_group_id || null) === (sParent || null) &&
                    norm(g.description) === norm(sDesc));
                if (oDup) {
                    return req.reject(400, `The label "${String(sDesc).trim()}" already exists for ` +
                        (sParent ? `a child section of parent section ${sParent}` : `a parent section`) +
                        ` in Master Data Type "${sMdt}" (Section ID ${oDup.group_id}). Enter a different label.`);
                }
            }

            // ...and when a parent section moves to another master data type, its
            // child sections (at every level) move with it
            if (req.event === 'UPDATE' && sId && oOld && d.master_data_type_master_data_type_id &&
                d.master_data_type_master_data_type_id !== oOld.master_data_type_master_data_type_id) {
                const sNew = d.master_data_type_master_data_type_id;
                const aAll = await SELECT.from('mdm.portal.FieldGroup')
                    .columns('group_id', 'parent_group_id_group_id', 'master_data_type_master_data_type_id');
                const aKids = [], oSeen = new Set([sId]);
                for (let aLevel = [sId]; aLevel.length;) {
                    const aNext = aAll.filter(g => aLevel.includes(g.parent_group_id_group_id) && !oSeen.has(g.group_id));
                    aNext.forEach(g => { oSeen.add(g.group_id); aKids.push(g); });
                    aLevel = aNext.map(g => g.group_id);
                }
                const aMove = aKids.filter(g => g.master_data_type_master_data_type_id !== sNew);
                if (aMove.length) {
                    await UPDATE('mdm.portal.FieldGroup').set({ master_data_type_master_data_type_id: sNew })
                        .where({ group_id: { in: aMove.map(g => g.group_id) } });
                    const actor = req.user?.id || 'system';
                    for (const g of aMove) {
                        try {
                            await this.createAuditLog('FieldGroup', g.group_id, 'UPDATE', actor,
                                { master_data_type: g.master_data_type_master_data_type_id },
                                { master_data_type: sNew, reason: `Parent section ${sId} moved to ${sNew}` });
                        } catch (e) { /* the log must not block the save */ }
                    }
                }
            }

            if (!bActive || !sParent) { return; }
            if (oParent && !isOn(oParent.active)) {
                return req.reject(400, `Parent section ${sParent} is inactive. ` +
                    `Activate the parent section first, or keep this child section inactive.`);
            }
        });

        // Deactivates every active section that has an inactive parent at any
        // level above it. Runs after each section save and once at server start,
        // so sections deactivated earlier (before this rule) are corrected too.
        const syncSectionStatus = async (actor) => {
            const aAll = await SELECT.from('mdm.portal.FieldGroup')
                .columns('group_id', 'active', 'parent_group_id_group_id');
            const mById = new Map(aAll.map(g => [g.group_id, g]));
            const aOff = [];
            for (const g of aAll) {
                if (!isOn(g.active)) { continue; }
                const oSeen = new Set([g.group_id]);   // guards against a bad parent loop
                let p = mById.get(g.parent_group_id_group_id);
                while (p && !oSeen.has(p.group_id)) {
                    if (!isOn(p.active)) { aOff.push({ id: g.group_id, parent: p.group_id }); break; }
                    oSeen.add(p.group_id);
                    p = mById.get(p.parent_group_id_group_id);
                }
            }
            if (!aOff.length) { return; }
            await UPDATE('mdm.portal.FieldGroup').set({ active: false })
                .where({ group_id: { in: aOff.map(o => o.id) } });
            for (const o of aOff) {
                try {
                    await this.createAuditLog('FieldGroup', o.id, 'UPDATE', actor,
                        { active: true }, { active: false, reason: `Parent section ${o.parent} is inactive` });
                } catch (e) { /* the log must not block the save */ }
            }
        };
        this.after('UPDATE', 'FieldGroups', async (_res, req) => {
            const d = req.data || {};
            if ('active' in d && isOn(d.active)) { return; }   // activating never deactivates others
            await syncSectionStatus(req.user?.id || 'system');
        });
        cds.once('served', () => {
            syncSectionStatus('system')
                .catch(e => console.error('[sections] status sync at start failed:', e.message));
        });

        // a field that is no longer a grid keeps no grid columns (or their dropdown values)
        this.after('UPDATE', 'FieldMasters', async (_res, req) => {
            if (!req.data || req.data.grid !== false) { return; }
            const sFieldId = req.data.field_id;
            if (!sFieldId) { return; }
            await DELETE.from('mdm.portal.GridColumnOption').where({ field_field_id: sFieldId });
            await DELETE.from('mdm.portal.GridColumn').where({ field_field_id: sFieldId });
        });

        // When a field's section is being cleared, block if it's assigned to a BP role
        this.before('UPDATE', 'FieldMasters', async (req) => {
            const o = req.data;
            if (!o) { return; }
            const sFieldId = o.field_id || (req.params && req.params[0] && (req.params[0].field_id || req.params[0]));
            if (!sFieldId) { return; }
            const bMainCleared = 'main_group_group_id' in o && (o.main_group_group_id === null || o.main_group_group_id === '');
            const bSubCleared = 'sub_group_group_id' in o && (o.sub_group_group_id === null || o.sub_group_group_id === '');
            if (!bMainCleared && !bSubCleared) { return; }
            const aRoles = await SELECT.from('mdm.portal.BPRoleField').columns('role_role_id').where({ field_field_id: sFieldId });
            const existingRoles = new Set((await SELECT.from('mdm.portal.BPRole').columns('role_id')).map(r => r.role_id));
            const aActiveRoles = [...new Set(aRoles.filter(r => existingRoles.has(r.role_role_id)).map(r => r.role_role_id))];
            if (aActiveRoles.length) {
                return req.reject(409, `Field "${sFieldId}" is assigned to BP role(s): ${aActiveRoles.join(', ')}. Remove it from those roles first, then remove it from the section.`);
            }
        });

        function auditKeyFields(cfg) {
            return Array.isArray(cfg.key) ? cfg.key : [cfg.key];
        }
        // Builds the single entity_key string from any object holding the
        // key field(s) — degrades to the exact previous single-key
        // behavior (just the raw value, no separator) when cfg.key is a
        // plain string, so existing entities are unaffected.
        // CAP's after('CREATE', ...) handler can pass `data` as either a
        // plain object (single insert) or an array of created records
        // (confirmed via live testing) — normalize to a single object
        // before doing anything else with it.
        function auditNormalizeData(data) {
            if (Array.isArray(data)) { return data[0] || null; }
            return data || null;
        }
        function auditBuildKey(cfg, oSource) {
            if (!oSource) { return ''; }
            return auditKeyFields(cfg).map((k) => {
                const v = oSource[k];
                return (v !== undefined && v !== null) ? String(v) : '';
            }).join('::');
        }
        function auditBuildWhere(cfg, oSource) {
            const oWhere = {};
            auditKeyFields(cfg).forEach((k) => { oWhere[k] = oSource ? oSource[k] : undefined; });
            return oWhere;
        }
        function auditHasAllKeys(cfg, oSource) {
            return oSource && auditKeyFields(cfg).every((k) => oSource[k] !== undefined && oSource[k] !== null);
        }
        // For composite keys, CAP typically provides all key fields as an
        // object in req.params[0]; for single keys it's often just the raw
        // scalar. This normalizes both shapes into a lookup object.
        function auditKeySource(cfg, req, fallbackData) {
            const oParam0 = req.params && req.params[0];
            if (oParam0 && typeof oParam0 === 'object' && auditHasAllKeys(cfg, oParam0)) {
                return oParam0;
            }
            if (auditHasAllKeys(cfg, req.data)) { return req.data; }
            if (auditHasAllKeys(cfg, fallbackData)) { return fallbackData; }
            // Single-key fallback: req.params[0] as a raw scalar (original behavior)
            if (!Array.isArray(cfg.key) && oParam0 !== undefined && oParam0 !== null && typeof oParam0 !== 'object') {
                return { [cfg.key]: oParam0 };
            }
            return null;
        }

        for (const cfg of AUDIT_ENTITIES) {
            // AFTER CREATE
            this.after('CREATE', cfg.entity, async (data, req) => {
                const oData = auditNormalizeData(data);
                const sKey = auditBuildKey(cfg, oData);
                if (!sKey) return;
                // The raw event payload can be key-fields-only (confirmed
                // via live testing) rather than the full created record —
                // re-read explicitly so the "after" snapshot is complete,
                // the same way the before-snapshot is read for UPDATE.
                let oFull = oData;
                try {
                    const db = cds.db;
                    const aFull = await db.read(`mdm.portal.${cfg.name}`).where(auditBuildWhere(cfg, oData));
                    if (aFull && aFull[0]) { oFull = aFull[0]; }
                } catch (e) { /* fall back to whatever data we already have */ }
                try {
                    await this.createAuditLog(
                        cfg.name, sKey, 'CREATE',
                        req.user?.id || 'system',
                        null, oFull
                    );
                } catch (e) {
                    // Surface failures instead of letting them vanish
                    // silently — testing showed this specific hook can be
                    // intermittently unreliable; if this ever fires in
                    // practice it'll be visible in the server log.
                    console.error(`[audit] Failed to log CREATE for ${cfg.name} (${sKey}):`, e.message);
                }
            });

            // BEFORE UPDATE — read current values for the before snapshot
            this.before('UPDATE', cfg.entity, async (req) => {
                const db = cds.db;
                const oKeySrc = auditKeySource(cfg, req, req.data);
                if (!oKeySrc) return;
                const before = await db.read(`mdm.portal.${cfg.name}`).where(auditBuildWhere(cfg, oKeySrc));
                req._auditBefore = before?.[0] || null;
                req._auditKey = auditBuildKey(cfg, oKeySrc);
            });

            // AFTER UPDATE
            this.after('UPDATE', cfg.entity, async (data, req) => {
                const oData = auditNormalizeData(data) || req.data;
                const sKey = req._auditKey || auditBuildKey(cfg, auditKeySource(cfg, req, oData));
                if (!sKey) return;
                // Same reasoning as CREATE — re-read the full record so the
                // "after" snapshot isn't just the (possibly partial) PATCH
                // body or a key-fields-only event payload.
                let oFull = oData;
                try {
                    const db = cds.db;
                    const aFull = await db.read(`mdm.portal.${cfg.name}`).where(auditBuildWhere(cfg, oData));
                    if (aFull && aFull[0]) { oFull = aFull[0]; }
                } catch (e) { /* fall back to whatever data we already have */ }
                await this.createAuditLog(
                    cfg.name, sKey, 'UPDATE',
                    req.user?.id || 'system',
                    req._auditBefore || null,
                    oFull
                );
            });

            // BEFORE DELETE — capture the record's final state before it's
            // gone, so the Change Log can show what was actually deleted
            // (this hook didn't exist before at all, for any entity).
            this.before('DELETE', cfg.entity, async (req) => {
                const db = cds.db;
                const oKeySrc = auditKeySource(cfg, req, req.data);
                if (!oKeySrc) return;
                const before = await db.read(`mdm.portal.${cfg.name}`).where(auditBuildWhere(cfg, oKeySrc));
                req._auditBefore = before?.[0] || null;
                req._auditKey = auditBuildKey(cfg, oKeySrc);
            });

            // AFTER DELETE
            this.after('DELETE', cfg.entity, async (data, req) => {
                const sKey = req._auditKey || auditBuildKey(cfg, auditKeySource(cfg, req, req.data));
                await this.createAuditLog(
                    cfg.name, sKey || '', 'DELETE',
                    req.user?.id || 'system',
                    req._auditBefore || null, null
                );
            });
        }

        // =====================================================================
        //  SAVE BP CHANGE REQUEST
        //  Persists Create BP form state to CRHeader + CRBPRole + CRFieldValue.
        //  Called by both "Save Draft" (submit=false) and "Save & Create" (submit=true).
        // =====================================================================
        // Field values of a request as { "role/instance/field/column/row": value }
        const fieldValueMap = (aRows) => Object.fromEntries((aRows || []).map(fv => [
            [fv.role_id || '', fv.instance_no || 1, fv.field_field_id || fv.field_id, fv.column_name || '', fv.counter || 0].join('/'),
            String(fv.new_value ?? '')
        ]));

        // Grouping account groups, by its type: a Customer grouping needs a Customer
        // Account Group, a Vendor grouping a Vendor Account Group, a grouping one of
        // the two or both. Checked on create, and on change when one of them or the type
        // is changed (an older grouping without them can still be changed otherwise).
        this.before(['CREATE', 'UPDATE'], 'AccountGroups', async (req) => {
            const d = req.data || {};
            const bTouched = req.event === 'CREATE' ||
                'customer_account_group' in d || 'vendor_account_group' in d || 'type' in d;
            if (!bTouched) { return; }
            let sCust = d.customer_account_group, sVend = d.vendor_account_group, sType = d.type;
            if (req.event === 'UPDATE' && d.account_group_id &&
                (sCust === undefined || sVend === undefined || sType === undefined)) {
                const old = await SELECT.one.from('mdm.portal.AccountGroup')
                    .columns('customer_account_group', 'vendor_account_group', 'type')
                    .where({ account_group_id: d.account_group_id });
                if (sCust === undefined) { sCust = old && old.customer_account_group; }
                if (sVend === undefined) { sVend = old && old.vendor_account_group; }
                if (sType === undefined) { sType = old && old.type; }
            }
            const bCust = !!String(sCust || '').trim(), bVend = !!String(sVend || '').trim();
            if (sType === 'CUSTOMER' && !bCust) {
                req.error(400, 'A Customer grouping needs a Customer Account Group.');
            } else if (sType === 'VENDOR' && !bVend) {
                req.error(400, 'A Vendor grouping needs a Vendor Account Group.');
            } else if (!bCust && !bVend) {
                req.error(400, 'Fill the Customer Account Group, the Vendor Account Group or both.');
            }
        });

        // An approver changes the data of the BP roles their release code covers
        // (its BP_ROLE scope; no scope = every role of the request) before deciding.
        // Only the values of those roles are replaced; prerequisite fields and the
        // other roles stay as they are. Refused when the request was changed since
        // the approver opened it (seen_modified_at), when the step is not open for
        // them, or when they already approved it.
        this.on('saveApproverChanges', async (req) => {
            const { cr_id: sCrId, step_number: iStep, seen_modified_at, field_values } = req.data;
            const sActor = req.user.id;
            const sActorLc = String(sActor || '').toLowerCase();

            const oHeader = await SELECT.one.from('mdm.portal.CRHeader').where({ cr_id: sCrId }).forUpdate();
            if (!oHeader) { return req.error(404, `Request ${sCrId} not found.`); }
            if (oHeader.status !== 'IN_APPROVAL') {
                return req.error(400, `Request ${sCrId} is not waiting for approval and cannot be changed.`);
            }
            if (seen_modified_at && oHeader.modifiedAt &&
                new Date(seen_modified_at).getTime() !== new Date(oHeader.modifiedAt).getTime()) {
                return req.error(409, `Request ${sCrId} was changed after you opened it. ` +
                    'Please review the current data and make your changes again.');
            }

            const step = await SELECT.one.from('mdm.portal.CRReleaseStep').where({ cr_cr_cr_id: sCrId, step_number: iStep });
            if (!step || (step.status !== 'PENDING' && step.status !== 'IN_PROGRESS')) {
                return req.error(400, `Step ${iStep} of request ${sCrId} is not open for approval.`);
            }
            const aStages = await this._computeApprovalStages(sCrId);
            const aCurrent = aStages.find(st => st.some(s => s.status !== 'APPROVED')) || [];
            if (!aCurrent.some(s => s.step_number === iStep)) {
                return req.error(400, `Step ${iStep} of request ${sCrId} is not the current approval level.`);
            }
            const aUsers = (await this._lookupApproversForStep(step)).map(u => String(u).toLowerCase());
            if (!aUsers.includes(sActorLc) && String(step.assigned_to || '').toLowerCase() !== sActorLc) {
                return req.error(403, `You are not an approver of step ${iStep} of request ${sCrId}.`);
            }
            if ((await this._approvalsOfStep(sCrId, step)).includes(sActorLc)) {
                return req.error(400, `You have already approved step ${iStep} of request ${sCrId}.`);
            }

            // the roles this approver may change
            const aCrRoles = [...new Set((await SELECT.from('mdm.portal.CRBPRole').columns('role_role_id')
                .where({ cr_cr_id: sCrId })).map(r => r.role_role_id))];
            const aScope = (await SELECT.from('mdm.portal.ReleaseCodeScope').columns('scope_id')
                .where({ release_code_release_code_id: step.release_code_release_code_id, scope_type: 'BP_ROLE' }))
                .map(s => s.scope_id);
            const aEditable = aScope.length ? aCrRoles.filter(r => aScope.includes(r)) : aCrRoles;

            // A row with an empty value clears that field (grid: all its cells).
            const fnFilled = fv => fv.new_value !== null && fv.new_value !== undefined && String(fv.new_value).trim() !== '';
            const aSent = field_values || [];
            const aRows = aSent.filter(fnFilled);
            const aOutside = [...new Set(aRows.filter(fv => !aEditable.includes(fv.role_id)).map(fv => fv.role_id || '(none)'))];
            if (aOutside.length) {
                return req.error(400, `You can only change the roles ${aEditable.join(', ') || '(none)'}; ` +
                    `not ${aOutside.join(', ')}.`);
            }
            if (!aEditable.length) { return { success: true, message: 'Nothing to change.', changed: 0, modified_at: oHeader.modifiedAt }; }

            const aOld = await SELECT.from('mdm.portal.CRFieldValue')
                .where({ cr_cr_id: sCrId, role_id: { in: aEditable } });
            const fnKey = fv => [fv.role_id || '', fv.instance_no || 1, fv.field_field_id || fv.field_id,
                fv.column_name || '', fv.counter || 0].join('/');
            // the field a value belongs to (a grid field: all its cells)
            const fnFieldKey = fv => [fv.role_id || '', fv.instance_no || 1, fv.field_field_id || fv.field_id].join('/');
            const mPrereq = {}, mPrereqField = {};
            aOld.filter(fv => fv.prereq_indicator).forEach(fv => { mPrereq[fnKey(fv)] = true; mPrereqField[fnFieldKey(fv)] = true; });
            // Only the fields the screen sent are changed: a field it did not send keeps
            // its stored value (never deleted because it was missing from the call).
            // Prerequisite fields are not changed here.
            const mTouched = {};
            aSent.filter(fv => aEditable.includes(fv.role_id) && !fv.prereq_indicator && !mPrereqField[fnFieldKey(fv)])
                .forEach(fv => { mTouched[fnFieldKey(fv)] = true; });
            const aNew = aRows.filter(fv => !fv.prereq_indicator && !mPrereq[fnKey(fv)] && mTouched[fnFieldKey(fv)]);
            const aOldData = aOld.filter(fv => !fv.prereq_indicator && mTouched[fnFieldKey(fv)]);
            // Safety net: a role that has data but would be left with none was not read
            // correctly by the screen — refuse rather than wipe it.
            const aEmptied = aEditable.filter(r =>
                aOldData.some(fv => fv.role_id === r) && !aNew.some(fv => fv.role_id === r) &&
                !aOld.some(fv => fv.role_id === r && !fv.prereq_indicator && !mTouched[fnFieldKey(fv)]));
            if (aEmptied.length) {
                console.warn(`[approval] CR ${sCrId} step ${iStep}: refused — the call would remove all data of ${aEmptied.join(', ')}`);
                return req.error(400, `Your changes were not saved: the data of role ${aEmptied.join(', ')} would be removed completely. ` +
                    'Please reload the request and try again.');
            }

            const mOld = fieldValueMap(aOldData), mNew = fieldValueMap(aNew);
            const oBefore = {}, oAfter = {};
            new Set([...Object.keys(mOld), ...Object.keys(mNew)]).forEach(k => {
                if ((mOld[k] || '') === (mNew[k] || '')) { return; }
                oBefore[k] = mOld[k] || '';
                oAfter[k] = mNew[k] || '';
            });
            const iChanged = Object.keys(oAfter).length;
            if (!iChanged) {
                return { success: true, message: 'No changes.', changed: 0, modified_at: oHeader.modifiedAt };
            }

            // the value S/4HANA had (old_value) stays with its field
            const mOldValue = {};
            aOldData.forEach(fv => { mOldValue[fnKey(fv)] = fv.old_value; });
            for (const fv of aOldData) {
                await DELETE.from('mdm.portal.CRFieldValue').where({
                    cr_cr_id: sCrId, role_id: fv.role_id, instance_no: fv.instance_no,
                    field_field_id: fv.field_field_id, column_name: fv.column_name, counter: fv.counter
                });
            }
            if (aNew.length) {
                await INSERT.into('mdm.portal.CRFieldValue').entries(aNew.map(fv => ({
                    cr_cr_id: sCrId,
                    role_id: fv.role_id,
                    instance_no: fv.instance_no || 1,
                    field_field_id: fv.field_id,
                    column_name: fv.column_name || '',
                    counter: fv.counter || 0,
                    old_value: mOldValue[fnKey(fv)] ?? null,
                    new_value: String(fv.new_value),
                    source_level: fv.source_level || 'ROLE',
                    prereq_indicator: false
                })));
            }
            const dNow = new Date();
            await UPDATE('mdm.portal.CRHeader').where({ cr_id: sCrId }).set({ modifiedAt: dNow });
            await this.createAuditLog('CRHeader', sCrId, 'UPDATE', sActor,
                { changed_by_approver: true, step_number: iStep, values: oBefore },
                { changed_by_approver: true, step_number: iStep, values: oAfter });

            try {
                if (oHeader.requester) {
                    await INSERT.into('mdm.portal.Notification').entries([{
                        notification_id: uuid(),
                        cr_cr_id: sCrId,
                        event_type: 'ASSIGNED',
                        recipient: oHeader.requester,
                        channel: 'IN_APP',
                        subject: `Change Request ${sCrId} was changed by an approver`,
                        body: `${sActor} changed ${iChanged} value(s) of your change request ${sCrId} (roles ${aEditable.join(', ')}) during approval.`,
                        status: 'SENT',
                        sent_at: dNow
                    }]);
                }
            } catch (e) {
                console.error(`[notify] Failed to tell the requester about the approver's change of CR ${sCrId}:`, e.message);
            }
            console.log(`[approval] CR ${sCrId} step ${iStep}: ${sActor} changed ${iChanged} value(s) of ${aEditable.join(', ')}`);

            const oSaved = await SELECT.one.from('mdm.portal.CRHeader').columns('modifiedAt').where({ cr_id: sCrId });
            return { success: true, message: `${iChanged} value(s) changed.`, changed: iChanged,
                modified_at: oSaved && oSaved.modifiedAt ? new Date(oSaved.modifiedAt).toISOString() : dNow.toISOString() };
        });

        this.on('SaveBPChangeRequest', async (req) => {
            const db = cds.db;
            const {
                cr_id: existingCrId,
                request_type,
                bp_category,
                account_group,
                reference_object_no,
                bp_number,
                business_justification,
                priority,
                submit,
                bp_roles = [],
                field_values = []
            } = req.data;

            const actor = req.user?.id || 'system';

            // BP Account Group is marked required on the Create BP screen
            // (red asterisk) precisely because everything downstream —
            // Number Range, BP numbering, posting — depends on it. The
            // CRHeader.account_group column itself is nullable at the
            // schema level (so a half-finished draft can still be saved
            // mid-edit without other in-progress fields blocking it), but
            // it must never be silently accepted as blank by this action —
            // that previously let drafts persist with no Account Group at
            // all, which is misleading in My Requests and breaks once that
            // draft is edited and submitted. Enforce it explicitly here.
            if (!account_group) {
                return req.error(400, 'BP Account Group is required.');
            }

            const isNew = !existingCrId;
            let sCrId = isNew
                ? await generateNextCrId(cds.db)
                : existingCrId;
            const sStatus = submit ? 'IN_APPROVAL' : 'DRAFT';
            // CRHeader.priority is a CRPriority enum (NORMAL | HIGH) — guard
            // against anything else coming in from the client and fall back
            // to the schema default.
            const sPriority = (priority === 'HIGH') ? 'HIGH' : 'NORMAL';
            // CRHeader uses the @sap/cds/common `managed` aspect, which
            // normally auto-fills createdAt/createdBy/modifiedAt/modifiedBy.
            // That auto-fill only runs for requests CAP dispatches through
            // its own CREATE/UPDATE event pipeline for the entity — this
            // handler instead does a raw INSERT.into(...), which bypasses
            // that pipeline entirely, so those columns are left NULL unless
            // set explicitly here (this previously left "Created On" blank
            // in My Requests for every CR saved through this action).
            const dNow = new Date();
            // Set below when an existing POSTING_FAILED CR is being
            // corrected and resubmitted — its previous status/error are
            // kept for the audit log.
            let oResubmitOf = null;
            // Set below when a request that is waiting for its first
            // approval is being changed: { strategy_id, values } before the change.
            let oInApprovalEdit = null;

            try {
                if (isNew) {
                    // ── INSERT new CRHeader ──────────────────────────────
                    // Retry once on a (very rare) primary-key collision —
                    // two near-simultaneous saves could read the same "last
                    // sequence" value before either commits. On collision,
                    // re-derive the next sequence and retry exactly once.
                    let bInserted = false;
                    for (let iAttempt = 0; iAttempt < 2 && !bInserted; iAttempt++) {
                        try {
                            await INSERT.into('mdm.portal.CRHeader').entries({
                                cr_id: sCrId,
                                cr_group_id: sCrId,        // group = CR itself for now
                                request_type: request_type || 'CREATE',
                                master_data_type_master_data_type_id: 'BUSINESS PARTNER',
                                scenario_code: 'BP_CREATE',
                                bp_category_category_id: bp_category || null,
                                account_group_account_group_id: account_group || null,
                                reference_object_no: reference_object_no || null,
                                requester: actor,
                                priority: sPriority,
                                business_justification: business_justification || null,
                                status: sStatus,
                                submitted_at: submit ? dNow : null,
                                createdAt: dNow,
                                createdBy: actor,
                                modifiedAt: dNow,
                                modifiedBy: actor
                            });
                            bInserted = true;
                        } catch (eInsert) {
                            const sMsg = String(eInsert && eInsert.message || '').toLowerCase();
                            const bIsDupKey = sMsg.includes('unique') || sMsg.includes('constraint') || sMsg.includes('primary key');
                            if (bIsDupKey && iAttempt === 0) {
                                sCrId = await generateNextCrId(cds.db);
                                continue;
                            }
                            throw eInsert;
                        }
                    }
                } else {
                    // ── Verify existing CR can still be edited ────────────
                    // Locked, so an approval recorded at the same moment
                    // cannot slip in between the check and the update.
                    const [existing] = await SELECT.from('mdm.portal.CRHeader')
                        .where({ cr_id: sCrId }).forUpdate();
                    if (!existing) {
                        return req.error(404, `Change request ${sCrId} not found`);
                    }
                    // DRAFT: normal edit. POSTING_FAILED: the request was
                    // fully approved but S/4HANA rejected the posting —
                    // the requester corrects the data and it goes through
                    // the whole approval process again (the approvers
                    // never saw the corrected values). It can only be
                    // resubmitted, not parked as a draft: a DRAFT is
                    // hard-deleted on cancel, which must not happen to a
                    // request that already carries approval history.
                    // SENT_BACK: an approver asked for changes — corrected and
                    // resubmitted the same way.
                    // IN_APPROVAL: can be changed by its requester as long as
                    // no approver has decided yet; it stays in approval.
                    const bPostingFailed = existing.status === 'POSTING_FAILED';
                    const bSentBack = existing.status === 'SENT_BACK';
                    const bInApproval = existing.status === 'IN_APPROVAL';
                    if (existing.status !== 'DRAFT' && !bPostingFailed && !bSentBack && !bInApproval) {
                        return req.error(400, `Cannot update CR ${sCrId} — status is ${existing.status}`);
                    }
                    if ((bSentBack || bInApproval) && existing.requester !== actor) {
                        return req.error(403, `Only the requester (${existing.requester}) can change request ${sCrId}.`);
                    }
                    if ((bSentBack || bInApproval) && !submit) {
                        return req.error(400, `Request ${sCrId} was already submitted and cannot be saved as a draft.`);
                    }
                    if (bInApproval) {
                        const aSteps = await SELECT.from('mdm.portal.CRReleaseStep').where({ cr_cr_cr_id: sCrId });
                        if (aSteps.some(s => s.status !== 'PENDING')) {
                            return req.error(400,
                                `Request ${sCrId} can no longer be changed — an approver has already decided on it.`);
                        }
                        const aOld = await SELECT.from('mdm.portal.CRFieldValue').where({ cr_cr_id: sCrId });
                        oInApprovalEdit = { strategy_id: existing.strategy_strategy_id, values: fieldValueMap(aOld) };
                    }
                    if (bPostingFailed && !submit) {
                        return req.error(400,
                            `CR ${sCrId} failed posting to S/4HANA — it can only be corrected and resubmitted for approval, not saved as a draft.`);
                    }
                    if (bPostingFailed && existing.posted_object_no) {
                        // Should not happen (a successful post sets POSTED),
                        // but never let a CR that reached S/4 be re-approved
                        // and re-posted — for CREATE that's a duplicate BP.
                        return req.error(400,
                            `CR ${sCrId} already has Business Partner ${existing.posted_object_no} in S/4HANA and cannot be resubmitted.`);
                    }
                    if (bPostingFailed || bSentBack) {
                        oResubmitOf = { status: existing.status, posting_error: existing.posting_error };
                    }

                    // ── UPDATE header ────────────────────────────────────
                    await UPDATE('mdm.portal.CRHeader').where({ cr_id: sCrId }).set({
                        // A draft on an existing BP turns from CHANGE into
                        // EXTEND (or back) as roles/combinations are added
                        request_type                   : request_type || existing.request_type,
                        bp_category_category_id        : bp_category   || null,
                        account_group_account_group_id : account_group || null,
                        reference_object_no            : reference_object_no || null,
                        business_justification         : business_justification || null,
                        priority                        : sPriority,
                        status                         : sStatus,
                        // a change while waiting for approval keeps the original submit time
                        submitted_at                   : bInApproval ? existing.submitted_at : (submit ? dNow : null),
                        // The old S/4 error no longer applies to the
                        // corrected data — a new failure will set it again.
                        ...(oResubmitOf ? { posting_error: null } : {}),
                        modifiedAt                      : dNow,
                        modifiedBy                      : actor
                    });

                    // ── Delete old child rows and re-insert fresh ─────────
                    await DELETE.from('mdm.portal.CRBPRole').where({ cr_cr_id: sCrId });
                    await DELETE.from('mdm.portal.CRFieldValue').where({ cr_cr_id: sCrId });
                }

                // ── INSERT CRBPRole rows (one per resolved role) ──────────
                if (bp_roles.length) {
                    await INSERT.into('mdm.portal.CRBPRole').entries(
                        bp_roles.map(r => ({
                            cr_cr_id: sCrId,
                            role_role_id: r.role_id,
                            instance_no: r.instance_no || 1,
                            auto_pulled: r.auto_pulled || false
                        }))
                    );
                }

                // ── INSERT CRFieldValue rows (one per non-empty field) ────
                const aFvRows = (field_values || []).filter(fv =>
                    fv.new_value !== null &&
                    fv.new_value !== undefined &&
                    String(fv.new_value).trim() !== ''
                );

                if (aFvRows.length) {
                    await INSERT.into('mdm.portal.CRFieldValue').entries(
                        aFvRows.map(fv => ({
                            cr_cr_id: sCrId,
                            role_id: fv.role_id || '',
                            instance_no: fv.instance_no || 1,
                            field_field_id: fv.field_id,
                            // '' / 0 for ordinary single-value fields; only
                            // populated when field_id refers to a grid-type
                            // FieldMaster (fv.column_name / fv.counter come
                            // from the grid widget row/column the user edited).
                            column_name: fv.column_name || '',
                            counter: fv.counter || 0,
                            old_value: null,
                            new_value: String(fv.new_value),
                            source_level: fv.source_level || 'ROLE',
                            prereq_indicator: fv.prereq_indicator === true
                        }))
                    );
                }

                // Log which API mapping every field uses: "[api-mapping] CR <id>"
                await integration.logRequestMappings(sCrId, submit ? 'request submitted' : 'draft saved');

                // ── Determine release strategy + create snapshot ─────────
                // (submit only). Mirrors submitChangeRequest's own logic —
                // this action never called determineReleaseStrategy before,
                // so CRs submitted through the real Create BP screen never
                // got a strategy assigned or any CRReleaseStep rows created,
                // even when the data perfectly matched one (confirmed with
                // a real test CR — 0000000013 — before this fix).
                let sMatchedStrategyId = null;
                let strategyResult = null;
                if (submit) {
                    try {
                        strategyResult = await this.determineReleaseStrategy(
                            'BUSINESS PARTNER', // this action always creates BP requests — see the INSERT above
                            'BP_CREATE',
                            aFvRows.map(fv => ({ field_id: fv.field_id, value: fv.new_value })),
                            {
                                cr_id: sCrId,
                                account_group,
                                bp_category,
                                request_type,
                                roles: bp_roles.map(r => r.role_id)
                            }
                        );
                    } catch (eStrategy) {
                        console.error(`[SaveBPChangeRequest] Failed to determine release strategy for CR ${sCrId}:`, eStrategy.message);
                        // strategyResult stays undefined — handled by the
                        // same "no usable strategy" branch below, so a
                        // thrown error and a null match both block
                        // submission the same way.
                    }

                    if (!strategyResult || !strategyResult.strategy_id) {
                        // Previously this only logged to the console and let
                        // the save continue, returning a fake "submitted for
                        // approval" success message — the CR ended up
                        // IN_APPROVAL with no strategy, no CRReleaseStep
                        // rows, and no approver ever notified (confirmed
                        // with CR 0000000004). req.error() here rolls back
                        // this whole request's transaction — including the
                        // CRHeader/CRBPRole/CRFieldValue inserts already
                        // done above in this same call — so nothing
                        // half-created is left behind.
                        return req.error(400,
                            'No matching release strategy found for this request. Check that the ' +
                            'submitted field values (e.g. Sales Org, Company Code) match a configured ' +
                            'Release Strategy, or that a usable fallback strategy exists.'
                        );
                    }

                    sMatchedStrategyId = strategyResult.strategy_id;
                }

                // Changed while waiting for approval and the same approval
                // flow still applies: the steps and the approver's open task
                // stay as they are, the approver is only told about the change.
                const bKeepApprovalFlow = !!oInApprovalEdit && oInApprovalEdit.strategy_id === sMatchedStrategyId;
                if (bKeepApprovalFlow) {
                    await this._notifyApproversOfChange(sCrId, actor);
                } else if (submit) {
                    await UPDATE('mdm.portal.CRHeader').where({ cr_id: sCrId }).set({
                        strategy_strategy_id: sMatchedStrategyId,
                        strategy_master_data_type_master_data_type_id: 'BUSINESS PARTNER'
                    });

                    await this.createReleaseStrategySnapshot(sCrId, sMatchedStrategyId);
                }

                // Notify SAP Build Process Automation on submit — same
                // stage-based trigger used by submitChangeRequest.
                if (submit && !bKeepApprovalFlow) {
                    const aStages = await this._computeApprovalStages(sCrId);
                    if (aStages.length > 0) {
                        await this._triggerStage(sCrId, sMatchedStrategyId, aStages[0], actor);
                    }
                }

                // ── Audit log ─────────────────────────────────────────────
                if (oInApprovalEdit) {
                    // Only the values that were changed, before and after
                    const mNew = fieldValueMap(aFvRows);
                    const mOld = oInApprovalEdit.values;
                    const oBefore = {}, oAfter = {};
                    new Set([...Object.keys(mOld), ...Object.keys(mNew)]).forEach(k => {
                        if ((mOld[k] || '') === (mNew[k] || '')) { return; }
                        oBefore[k] = mOld[k] || '';
                        oAfter[k] = mNew[k] || '';
                    });
                    await this.createAuditLog('CRHeader', sCrId, 'UPDATE', actor,
                        { strategy_id: oInApprovalEdit.strategy_id, values: oBefore },
                        { strategy_id: sMatchedStrategyId, values: oAfter });
                } else {
                    await this.createAuditLog(
                        'CRHeader', sCrId,
                        isNew ? 'CREATE' : (submit ? 'SUBMIT' : 'UPDATE'),
                        actor,
                        oResubmitOf,
                        oResubmitOf ? { status: sStatus, resubmitted_after: oResubmitOf.status } : null
                    );
                }

                // Only a submitted CR has an approver to name; a draft has none.
                const sApprover = submit ? this._approverNote(strategyResult) : '';

                return {
                    cr_id  : sCrId,
                    status : sStatus,
                    strategy_id: submit ? sMatchedStrategyId : null,
                    first_release_code: submit && strategyResult ? (strategyResult.first_release_code || null) : null,
                    fallback: !!(submit && strategyResult && strategyResult.fallback),
                    message: oInApprovalEdit
                        ? `Changes to request ${sCrId} saved. ` + (bKeepApprovalFlow
                            ? 'It is still waiting for approval.'
                            : 'A different approval flow now applies.' + sApprover)
                        : oResubmitOf
                        ? `Change request ${sCrId} corrected and resubmitted for approval.` + sApprover
                        : submit
                            ? `Change request ${sCrId} submitted for approval.` + sApprover
                            : `Change request ${sCrId} saved as draft.`
                };

            } catch (err) {
                const msg = err?.message || String(err);
                console.error('[SaveBPChangeRequest]', msg, err);
                return req.error(500, `Failed to save change request: ${msg}`);
            }
        });

        // ─────────────────────────────────────────────────────────────────
        //  EXISTING BP SEARCH / DISPLAY — read live from S/4HANA through
        //  integration-service.js (destination DOX_SBX). A failed S/4 call
        //  is reported as 502 with S/4's own message; the Create BP screen
        //  treats all three as non-fatal.
        // ─────────────────────────────────────────────────────────────────

        this.on('SearchExistingBPs', async (req) => {
            const { query = '', country = '', category = '' } = req.data;
            try {
                return await integration.searchBusinessPartners({ query, country, category });
            } catch (err) {
                const sReason = integration.extractS4Error(err);
                console.error('[s4] SearchExistingBPs failed:', sReason);
                return req.error(502, `Business Partner search in S/4HANA failed: ${sReason}`);
            }
        });

        this.on('GetExistingBPData', async (req) => {
            const { bp_number } = req.data;
            if (!bp_number) return req.error(400, 'bp_number is required');
            try {
                return await integration.readBusinessPartnerSummary(bp_number);
            } catch (err) {
                const sReason = integration.extractS4Error(err);
                console.error(`[s4] GetExistingBPData ${bp_number} failed:`, sReason);
                return req.error(502, `Reading Business Partner ${bp_number} from S/4HANA failed: ${sReason}`);
            }
        });

        this.on('GetBPRoleInstances', async (req) => {
            const { bp_number, role_id } = req.data;
            if (!bp_number || !role_id) return req.error(400, 'bp_number and role_id are required');
            try {
                return await integration.readBPRoleInstances(bp_number, role_id);
            } catch (err) {
                const sReason = integration.extractS4Error(err);
                console.error(`[s4] GetBPRoleInstances ${bp_number}/${role_id} failed:`, sReason);
                return req.error(502, `Reading role ${role_id} data of Business Partner ${bp_number} from S/4HANA failed: ${sReason}`);
            }
        });

        // =====================================================================
        //  GENERATED IDS — FieldMaster, FieldGroup, BPRole, AccountGroup
        //  ID = prefix + running number of at least 3 digits (BPR001, ACG001),
        //  The next number is the highest stored one + 1, per prefix.
        //  The prefix of a role comes from its master data type (Business
        //  Partner → BPR, Material → MTR, other → first 2 letters + R; none: ROL).
        //  Sections (field groups), parent and child alike: BS0001 … for
        //  Business Partner, MG0001 … for Material (4 digits, always generated).
        //  Sections created before this rule (BPG…, MTG001) keep their IDs.
        //
        //  Fields: BF0001, BF0002 … for Business Partner, MF0001 … for Material
        //  (other types: first letter + F, none: FL). The Field ID is ALWAYS
        //  generated — an ID sent by the caller (manual create, copy or any
        //  upload) is ignored — so the sequence never has gaps or jumps.
        //  Fields created before this rule (BPF…, MTF…) keep their IDs.
        //  technical_name holds the S/4HANA reference and is unique; a field's may be
        //  used again in another section (checked in field-sections.js).
        // =====================================================================
        const fieldPrefixFor = (sObjClass) => {
            const c = String(sObjClass || '').toUpperCase().replace(/[^A-Z]/g, '');
            if (!c) { return 'FL'; }
            if (/^(BP|BUSINESSPARTNER)/.test(c)) { return 'BF'; }
            if (/^MATERIAL/.test(c))             { return 'MF'; }
            return c.charAt(0) + 'F';
        };
        const prefixFor = (sObjClass, sSuffix, sFallback) => {
            const c = String(sObjClass || '').toUpperCase().replace(/[^A-Z]/g, '');
            if (!c) { return sFallback; }
            if (/^(BP|BUSINESSPARTNER)/.test(c)) { return 'BP' + sSuffix; }
            if (/^MATERIAL/.test(c))             { return 'MT' + sSuffix; }
            return c.slice(0, 2) + sSuffix;
        };
        // Sections (FieldGroup): BS for Business Partner, MG for Material,
        // other types first letter + G, none SG
        const sectionPrefixFor = (sObjClass) => {
            const c = String(sObjClass || '').toUpperCase().replace(/[^A-Z]/g, '');
            if (!c) { return 'SG'; }
            if (/^(BP|BUSINESSPARTNER)/.test(c)) { return 'BS'; }
            if (/^MATERIAL/.test(c))             { return 'MG'; }
            return c.charAt(0) + 'G';
        };
        const loadObjectClasses = async () => {
            const aMdt = await SELECT.from('mdm.portal.MasterDataType')
                .columns('master_data_type_id', 'object_class');
            const mCls = {};
            aMdt.forEach(m => { mCls[m.master_data_type_id] = m.object_class; });
            return (sMdt) => mCls[sMdt] || sMdt;
        };

        const GENERATED_IDS = [
            {
                entity: 'FieldMasters', table: 'mdm.portal.FieldMaster', key: 'field_id', label: 'Field ID', genDigits: 4,
                alwaysGenerate: true,
                prefixes: async () => {
                    const objectClass = await loadObjectClasses();
                    const aGrp = await SELECT.from('mdm.portal.FieldGroup')
                        .columns('group_id', 'master_data_type_master_data_type_id');
                    const mGrp = {};
                    aGrp.forEach(g => { mGrp[g.group_id] = g.master_data_type_master_data_type_id; });
                    return (o) => fieldPrefixFor(objectClass(o.master_data_type_master_data_type_id || mGrp[o.main_group_group_id]));
                }
            },
            {
                entity: 'FieldGroups', table: 'mdm.portal.FieldGroup', key: 'group_id', label: 'Field Group ID',
                // Section IDs: parent and child sections share one prefix per master
                // data type and a 4-digit running number — BS0001 (Business Partner),
                // MG0001 (Material). Always generated, never taken from the caller.
                genDigits: 4,
                alwaysGenerate: true,
                // the section's technical name is not entered on screen: it is the Section ID
                techNameFromId: true,
                prefixes: async () => {
                    const objectClass = await loadObjectClasses();
                    const aGrp = await SELECT.from('mdm.portal.FieldGroup')
                        .columns('group_id', 'master_data_type_master_data_type_id');
                    const mGrp = {};
                    aGrp.forEach(g => { mGrp[g.group_id] = g.master_data_type_master_data_type_id; });
                    // a child section without its own type takes its parent's
                    return (o) => sectionPrefixFor(objectClass(
                        o.master_data_type_master_data_type_id || mGrp[o.parent_group_id_group_id]));
                }
            },
            {
                entity: 'BPRoles', table: 'mdm.portal.BPRole', key: 'role_id', label: 'BP Role ID',
                prefixes: async () => {
                    const objectClass = await loadObjectClasses();
                    return (o) => prefixFor(objectClass(o.master_data_type_master_data_type_id), 'R', 'ROL');
                }
            },
            {
                entity: 'AccountGroups', table: 'mdm.portal.AccountGroup', key: 'account_group_id', label: 'Account Group ID',
                prefixes: async () => () => 'ACG'
            }
        ];

        GENERATED_IDS.forEach(({ entity, table, key, label, prefixes, digits = 3, genDigits = digits, alwaysGenerate = false, techNameFromId = false }) => {
            const oIdFormat = new RegExp(`^[A-Z]+\\d{${digits},}$`);
            this.before('CREATE', entity, async (req) => {
                const aData = Array.isArray(req.data) ? req.data : [req.data];
                // IDs of this entity are never taken from the caller
                if (alwaysGenerate) { aData.forEach(o => { delete o[key]; }); }
                for (const o of aData) {
                    if (typeof o.technical_name === 'string') { o.technical_name = o.technical_name.trim(); }
                    if (o.technical_name && entity !== 'FieldMasters') {
                        const oDup = await SELECT.one.from(table).columns(key)
                            .where({ technical_name: o.technical_name });
                        if (oDup) {
                            return req.reject(409, `Technical Name "${o.technical_name}" already exists (${label} ${oDup[key]}).`);
                        }
                    }
                    // an ID supplied by the caller (e.g. a bulk upload) is kept,
                    // as long as it follows the numbering format
                    if (o[key]) {
                        if (!oIdFormat.test(o[key])) {
                            return req.reject(400, `${label} "${o[key]}" must be letters followed by at least ${digits} digits. Leave it empty to have it generated.`);
                        }
                        const oDupId = await SELECT.one.from(table).columns('technical_name').where({ [key]: o[key] });
                        if (oDupId) {
                            return req.reject(409, `${label} "${o[key]}" is already used by ${oDupId.technical_name}.`);
                        }
                    }
                }
                // empty technical name → the ID (once it is known)
                const fillTechName = () => {
                    if (!techNameFromId) { return; }
                    aData.forEach(o => { if (!o.technical_name) { o.technical_name = o[key]; } });
                };
                if (aData.every(o => o[key])) { fillTechName(); return; }

                const prefixOf = await prefixes();
                // Collect all used numbers per prefix (from DB + current batch)
                const mUsed = {};
                const collect = (sId) => {
                    const x = /^([A-Z]+)(\d+)$/.exec(sId || '');
                    if (x) { (mUsed[x[1]] = mUsed[x[1]] || new Set()).add(parseInt(x[2], 10)); }
                };
                (await SELECT.from(table).columns(key)).forEach(r => collect(r[key]));
                aData.forEach(o => collect(o[key]));
                // Assign the first available gap per prefix
                aData.filter(o => !o[key]).forEach(o => {
                    const sPre = prefixOf(o);
                    if (!mUsed[sPre]) { mUsed[sPre] = new Set(); }
                    let n = 1;
                    while (mUsed[sPre].has(n)) { n++; }
                    mUsed[sPre].add(n);
                    o[key] = sPre + String(n).padStart(genDigits, '0');
                });
                fillTechName();
            });

            // technical_name can be changed later, but must stay unique
            this.before('UPDATE', entity, async (req) => {
                const o = req.data;
                // a field's Master Data Type is fixed once it is created
                if (entity === 'FieldMasters' && o.master_data_type_master_data_type_id !== undefined) {
                    const oCur = await SELECT.one.from(table).columns('master_data_type_master_data_type_id')
                        .where({ [key]: o[key] || (req.params && req.params[0] && (req.params[0][key] || req.params[0])) });
                    if (oCur && oCur.master_data_type_master_data_type_id
                        && oCur.master_data_type_master_data_type_id !== o.master_data_type_master_data_type_id) {
                        return req.reject(400, 'Master Data Type cannot be changed after the field is created.');
                    }
                }
                if (typeof o.technical_name !== 'string' || entity === 'FieldMasters') { return; }
                o.technical_name = o.technical_name.trim();
                if (!o.technical_name) {
                    return req.reject(400, 'Technical Name is required.');
                }
                const oDup = await SELECT.one.from(table).columns(key)
                    .where({ technical_name: o.technical_name, [key]: { '!=': o[key] } });
                if (oDup) {
                    return req.reject(409, `Technical Name "${o.technical_name}" already exists (${label} ${oDup[key]}).`);
                }
            });
        });

        // SAP Level Validation: the check registry is read live from SAP
        this.on('READ', 'SapCheckRegistry', req => this._readCheckRegistry(req));

        // Submit: filled fields without an API mapping (warning only, never blocks)
        this.on('CheckUnmappedFields', async (req) => {
            const { bp_category, field_values = [] } = req.data;
            return integration.findUnmappedFields(field_values, bp_category);
        });

        // SAP Level Validation on Save & Create: one POST with every mapped check
        this.on('RunSapChecks', async (req) => {
            const { cr_id, field_values = [] } = req.data;
            const aChecks = await this._buildSapChecks(field_values);
            // RequestId = the CR number; a request not saved yet has none
            const sReqId = cr_id || ('NEW-' + new Date().toISOString().replace(/\D/g, '').slice(0, 14));
            const aRes = await this._sendSapChecks(sReqId, aChecks, 'SUBMIT');
            return aRes.map(r => ({
                check_id: r.CheckId, field_ref: r.FieldRef, role_id: r._role, instance_no: r._inst,
                field_id: r._field, status: r.Status, message: r.Message
            }));
        });

        // Local SQLite only: bring an existing db.sqlite up to the current model for the
        // Max/Min Length + SAP Level Validation change, without a full redeploy that
        // would drop data. HANA gets these through the normal HDI deploy.
        if (cds.env.requires.db && cds.env.requires.db.kind === 'sqlite') {
            try { await this._migrateSqliteSapCheck(); }
            catch (e) { console.warn('SQLite migration (SAP check / min length) skipped:', e.message); }
        }

        // fields created before they carried their own Master Data Type take the one of their main group
        try {
            await cds.run(`UPDATE mdm_portal_FieldMaster SET master_data_type_master_data_type_id =
                (SELECT g.master_data_type_master_data_type_id FROM mdm_portal_FieldGroup g
                  WHERE g.group_id = mdm_portal_FieldMaster.main_group_group_id)
                WHERE master_data_type_master_data_type_id IS NULL AND main_group_group_id IS NOT NULL`);
        } catch (e) { console.warn('FieldMaster master data type backfill skipped:', e.message); }

        // notifications written before they were worded by approval level still say
        // "step 2 needs your approval": reword them once (nothing matches afterwards)
        try {
            const n = await this._rewordOldNotifications();
            if (n) { console.log(`[notify] Reworded ${n} older notification(s) by approval level`); }
        } catch (e) { console.warn('Old notification rewording skipped:', e.message); }

        await super.init();
    }

    // ── SAP check registry (ZMDM_VALIDATION_SRV/CheckRegistrySet) ───────────
    // SAP owns the check IDs and their parameters (ZMDM_CHECK_REG, SM30); the
    // query is passed straight through to SAP via the S4_MDM destination.
    // Outside production, when SAP cannot be reached (no destination bound
    // locally), the rows come from srv/external/mock/CheckRegistrySet.json so the
    // screens can be used; after the first failure the mock is used directly.
    async _readCheckRegistry(req) {
        if (!(this._bCheckRegMock && !cds.env.production)) {
            try {
                const s4 = await cds.connect.to('ZMDM_VALIDATION_SRV');
                return await s4.run(req.query);
            } catch (e) {
                if (cds.env.production) {
                    console.error('[MDM] CheckRegistrySet read failed:', e.message);
                    return req.reject(502, `SAP check registry could not be read (ZMDM_VALIDATION_SRV): ${e.message}`);
                }
                console.warn(`[MDM] CheckRegistrySet: SAP not reachable (${e.message}) — using the local mock data`);
                this._bCheckRegMock = true;
            }
        }
        return this._mockCheckRegistry(req);
    }

    // Mock CheckRegistrySet (guide v2): one row per active check, sorted by CheckId.
    // A key read (/SapCheckRegistry('BP_TAX_NUMBER')) and an equality filter on
    // CheckId from req.data are honoured; anything else is filtered on the client.
    _mockCheckRegistry(req) {
        const aRows = this._mockRegistryRows();
        const oKeys = (req && req.data) || {};
        if (oKeys.CheckId) {
            const oRow = aRows.find(r => r.CheckId === oKeys.CheckId);
            return oRow || req.reject(404);
        }
        aRows.$count = aRows.length;
        return aRows;
    }

    _mockRegistryRows() {
        const path = require('path'), fs = require('fs');
        const sFile = path.join(cds.root, 'srv', 'external', 'mock', 'CheckRegistrySet.json');
        const aRows = fs.existsSync(sFile) ? JSON.parse(fs.readFileSync(sFile, 'utf8')) : [];
        return aRows.filter(r => r.Active === 'X').sort((a, b) => a.CheckId.localeCompare(b.CheckId));
    }

    // ── SAP checks at runtime (ZMDM_VALIDATION_SRV/ValidationRequestSet) ─────
    // Built from the stored mapping only (no registry read, as the guide asks):
    //   FieldValue   = value of the field that carries the Check ID (FieldMaster.sap_check_id)
    //   Param1–5     = values of SapCheck.param1_field … param5_field
    //   FieldRef     = <role>.<field id>[#instance], so the screen can show the message there
    // aFv: [{ role_id, instance_no, field_id, column_name, new_value }] (grid cells are skipped).
    // Returns [{ CheckId, FieldRef, FieldValue, Param1..5, _role, _inst, _field }].
    async _buildSapChecks(aFv) {
        const aSapFields = await SELECT.from('mdm.portal.FieldMaster')
            .columns('field_id', 'sap_check_id')
            .where({ sap_validation: true, sap_check_id: { '!=': null } });
        if (!aSapFields.length) { return []; }
        const mMap = {};
        (await SELECT.from('mdm.portal.SapCheck')).forEach(m => { mMap[m.check_id] = m; });

        // values per role + instance, and a fallback per field (first value on any role)
        const mGroup = {}, mAny = {};
        (aFv || []).forEach(fv => {
            if (fv.column_name) { return; }
            const v = fv.new_value === null || fv.new_value === undefined ? '' : String(fv.new_value);
            if (!v.trim()) { return; }
            const sKey = (fv.role_id || '') + '|' + (fv.instance_no || 1);
            (mGroup[sKey] = mGroup[sKey] || {})[fv.field_id] = v;
            if (!(fv.field_id in mAny)) { mAny[fv.field_id] = v; }
        });

        const aChecks = [];
        Object.keys(mGroup).forEach(sKey => {
            const [sRole, sInst] = sKey.split('|');
            const mVals = mGroup[sKey];
            aSapFields.forEach(f => {
                const sValue = mVals[f.field_id];
                if (!sValue) { return; }   // only filled fields are checked
                const oMap = mMap[f.sap_check_id] || {};
                const oCheck = {
                    CheckId: f.sap_check_id,
                    FieldRef: (sRole + '.' + f.field_id + (Number(sInst) > 1 ? '#' + sInst : '')).slice(0, 60),
                    FieldValue: sValue,
                    _role: sRole, _inst: Number(sInst) || 1, _field: f.field_id
                };
                for (let i = 1; i <= 5; i++) {
                    const sParamField = oMap['param' + i + '_field_field_id'];
                    if (!sParamField) { continue; }   // unused slot: left out
                    // the parameter's value from the same role/instance, else from any role
                    const v = mVals[sParamField] !== undefined ? mVals[sParamField] : mAny[sParamField];
                    oCheck['Param' + i] = v === undefined ? '' : v;
                }
                aChecks.push(oCheck);
            });
        });
        return aChecks;
    }

    // Sends the checks (max 50 per call) and stores every result against sRequestId.
    // Outside production, when SAP cannot be reached, a local mock answers instead.
    // In production an unreachable SAP gives Status T for every check.
    // Returns the checks with Status / MsgClass / MsgNo / Message filled.
    async _sendSapChecks(sRequestId, aChecks, sMoment) {
        if (!aChecks.length) { return []; }
        const aOut = [];
        let bMock = false;
        for (let i = 0; i < aChecks.length; i += 50) {
            const aChunk = aChecks.slice(i, i + 50);
            const aSend = aChunk.map(c => {
                const o = { CheckId: c.CheckId, FieldRef: c.FieldRef, FieldValue: String(c.FieldValue) };
                for (let s = 1; s <= 5; s++) {
                    if (c['Param' + s] !== undefined) { o['Param' + s] = String(c['Param' + s]); }
                }
                return o;
            });
            let aRes = null;
            if (!(this._bSapValMock && !cds.env.production)) {
                try {
                    const s4 = await cds.connect.to('ZMDM_VALIDATION_SRV');
                    const res = await s4.send({
                        method: 'POST',
                        path: '/ValidationRequestSet',
                        data: { RequestId: String(sRequestId).slice(0, 40), ToChecks: aSend }
                    });
                    // CAP removes the "d" wrapper; ToChecks may still be { results: [...] }
                    aRes = (res && res.ToChecks && (res.ToChecks.results || res.ToChecks)) || [];
                } catch (e) {
                    if (cds.env.production) {
                        console.error('[MDM] ValidationRequestSet failed:', e.message);
                        aRes = aSend.map(c => ({ ...c, Status: 'T', MsgClass: '', MsgNo: '',
                            Message: 'SAP validation could not be reached (ZMDM_VALIDATION_SRV): ' + e.message }));
                    } else {
                        console.warn(`[MDM] ValidationRequestSet: SAP not reachable (${e.message}) — using the local mock`);
                        this._bSapValMock = true;
                    }
                }
            }
            if (!aRes) { aRes = this._mockValidate(aSend); bMock = true; }
            // one result per check, in the order sent
            aChunk.forEach((c, j) => {
                const r = aRes[j] || {};
                aOut.push({ ...c, Status: r.Status || 'T', MsgClass: r.MsgClass || '', MsgNo: r.MsgNo || '',
                    Message: r.Message || (r.Status ? '' : 'No result returned by SAP for this check.') });
            });
        }

        // SAP keeps no log of these calls: store them. Written in its own transaction so a
        // blocked approval (which rolls back) still leaves the record.
        const aRows = aOut.map(r => ({
            request_id: String(sRequestId).slice(0, 40), moment: sMoment,
            check_id: r.CheckId, field_ref: r.FieldRef, field_value: String(r.FieldValue).slice(0, 255),
            params: JSON.stringify([1, 2, 3, 4, 5].reduce((o, s) => {
                if (r['Param' + s] !== undefined) { o['Param' + s] = r['Param' + s]; } return o; }, {})).slice(0, 1000),
            status: r.Status, msg_class: r.MsgClass, msg_no: r.MsgNo, message: String(r.Message || '').slice(0, 500),
            mock: bMock
        }));
        cds.spawn({ user: cds.User.privileged }, async () => {
            await INSERT.into('mdm.portal.SapCheckResult').entries(aRows);
        }).on('failed', e => console.error('[MDM] SapCheckResult not stored:', e.message));
        return aOut;
    }

    // Local stand-in for ValidationRequestSet: unknown / inactive check -> T,
    // no value -> E 007, a named input slot left blank -> E 001, else OK.
    _mockValidate(aSend) {
        const mReg = {};
        this._mockRegistryRows().forEach(r => { mReg[r.CheckId] = r; });
        return aSend.map(c => {
            const reg = mReg[c.CheckId];
            const fnRes = (Status, MsgNo, Message) => ({ ...c, Status, MsgClass: MsgNo ? 'ZMDM' : '', MsgNo, Message });
            if (!reg) { return fnRes('T', '', `Check ${c.CheckId} is not registered or not active (mock)`); }
            if (!String(c.FieldValue || '').trim()) { return fnRes('E', '007', 'No value sent to validate (mock)'); }
            for (let s = 1; s <= 5; s++) {
                if (reg['Param' + s] && !String(c['Param' + s] || '').trim()) {
                    return fnRes('E', '001', `Input ${reg['Param' + s]} is missing (mock)`);
                }
            }
            return fnRes('OK', '', '');
        });
    }

    // Final approval: the same POST again, from the values stored on the CR, because SAP
    // data may have changed since Save & Create. Throws (status 400) on E / T.
    async _runSapChecksForCr(crId) {
        const aFv = (await SELECT.from('mdm.portal.CRFieldValue')
            .columns('role_id', 'instance_no', 'field_field_id', 'column_name', 'new_value')
            .where({ cr_cr_id: crId }))
            .map(r => ({ role_id: r.role_id, instance_no: r.instance_no, field_id: r.field_field_id,
                         column_name: r.column_name, new_value: r.new_value }));
        const aChecks = await this._buildSapChecks(aFv);
        const aRes = await this._sendSapChecks(crId, aChecks, 'FINAL_APPROVAL');
        const aBlock = aRes.filter(r => r.Status === 'E' || r.Status === 'T');
        if (aBlock.length) {
            const mDesc = {};
            (await SELECT.from('mdm.portal.FieldMaster').columns('field_id', 'description')
                .where({ field_id: { in: [...new Set(aBlock.map(r => r._field))] } }))
                .forEach(f => { mDesc[f.field_id] = f.description; });
            const err = new Error('SAP validation failed, the request cannot be finally approved:\n' +
                aBlock.map(r => `• ${mDesc[r._field] || r._field} (${r._role}): ${r.Message || r.Status}`).join('\n'));
            err.status = 400;
            throw err;
        }
        return aRes;
    }

    async _migrateSqliteSapCheck() {
        const has = async (sType, sName) => (await cds.run(
            `SELECT name FROM sqlite_master WHERE type = '${sType}' AND name = '${sName}'`)).length > 0;
        const colsOf = async (sTable) => (await cds.run(`SELECT name FROM pragma_table_info('${sTable}')`))
            .map(c => c.name);
        const aCols = await colsOf('mdm_portal_FieldMaster');
        let bChanged = false;
        const mAdd = {
            min_length:     'INTEGER',
            long_description: 'NVARCHAR(255)',
            sap_validation: 'BOOLEAN NOT NULL DEFAULT FALSE',
            sap_check_id:   'NVARCHAR(30)'
        };
        for (const [sCol, sDef] of Object.entries(mAdd)) {
            if (!aCols.includes(sCol)) {
                await cds.run(`ALTER TABLE mdm_portal_FieldMaster ADD COLUMN ${sCol} ${sDef}`);
                bChanged = true;
            }
        }

        if (await has('table', 'mdm_portal_AccountGroup')) {
            const aAgCols = await colsOf('mdm_portal_AccountGroup');
            const mAgAdd = {
                bp_account_group       : 'NVARCHAR(10)',
                customer_account_group : 'NVARCHAR(10)',
                customer_ag_description: 'NVARCHAR(120)',
                vendor_account_group   : 'NVARCHAR(10)',
                vendor_ag_description  : 'NVARCHAR(120)'
            };
            for (const [sCol, sDef] of Object.entries(mAgAdd)) {
                if (!aAgCols.includes(sCol)) {
                    await cds.run(`ALTER TABLE mdm_portal_AccountGroup ADD COLUMN ${sCol} ${sDef}`);
                    bChanged = true;
                }
            }
        }

        // compiled from the source files: the runtime cds.model is already linked for
        // serving and no longer compiles to SQL
        const aDdl = cds.compile.to.sql(await cds.load('*'));
        const ddlFor = (sPrefix) => aDdl.find(s => s.startsWith(sPrefix + ' ') || s.startsWith(sPrefix + '\n') || s.startsWith(sPrefix + '('));

        // SapCheck of guide v1 (one row per check + parameter name): convert to one row
        // per check with param1_field … param5_field. The slot of each old parameter name
        // is taken from the mock registry; names it does not know are dropped (logged).
        let aOldMap = null;
        if (await has('table', 'mdm_portal_SapCheck') &&
            (await colsOf('mdm_portal_SapCheck')).includes('sap_parameter')) {
            aOldMap = await cds.run('SELECT check_id, sap_parameter, ref_field_field_id FROM mdm_portal_SapCheck');
            if (await has('view', 'MDMPortalService_SapChecks')) { await cds.run('DROP VIEW MDMPortalService_SapChecks'); }
            await cds.run('DROP TABLE mdm_portal_SapCheck');
        }

        if (!(await has('table', 'mdm_portal_SapCheck'))) {
            await cds.run(ddlFor('CREATE TABLE mdm_portal_SapCheck'));
            let aRows = [];
            if (aOldMap) {
                const mReg = {};
                this._mockRegistryRows().forEach(r => { mReg[r.CheckId] = r; });
                const mByCheck = {};
                aOldMap.forEach(o => {
                    const reg = mReg[o.check_id];
                    const iSlot = reg ? [1, 2, 3, 4, 5].find(s => reg['Param' + s] === o.sap_parameter) : null;
                    if (!iSlot || !o.ref_field_field_id) {
                        console.warn(`[MDM] SapCheck migration: ${o.check_id} / ${o.sap_parameter} has no slot in the registry, dropped`);
                        return;
                    }
                    const r = mByCheck[o.check_id] = mByCheck[o.check_id] || { check_id: o.check_id };
                    r['param' + iSlot + '_field_field_id'] = o.ref_field_field_id;
                });
                aRows = Object.values(mByCheck);
            } else {
                // seed from the CSV that a full deploy would load
                const path = require('path'), fs = require('fs');
                const sCsv = path.join(cds.root, 'db', 'data', 'mdm.portal-SapCheck.csv');
                if (fs.existsSync(sCsv)) {
                    const aLines = fs.readFileSync(sCsv, 'utf8').split(/\r?\n/).filter(Boolean);
                    const aHead = aLines.shift().split(',');
                    aRows = aLines.map(l => {
                        const a = l.split(','), o = {};
                        aHead.forEach((h, i) => { o[h] = a[i] === '' || a[i] === undefined ? null : a[i]; });
                        return o;
                    });
                }
            }
            if (aRows.length) { await INSERT.into('mdm.portal.SapCheck').entries(aRows); }
            bChanged = true;
        }

        if (!(await has('table', 'mdm_portal_SapCheckResult'))) {
            await cds.run(ddlFor('CREATE TABLE mdm_portal_SapCheckResult'));
            bChanged = true;
        }

        if (!(await has('table', 'mdm_portal_BPRoleSection'))) {
            await cds.run(ddlFor('CREATE TABLE mdm_portal_BPRoleSection'));
            bChanged = true;
        }

        if (!(await has('table', 'mdm_portal_BPRoleInactiveSection'))) {
            await cds.run(ddlFor('CREATE TABLE mdm_portal_BPRoleInactiveSection'));
            bChanged = true;
        }

        // service views list their columns explicitly: rebuild them so the new columns show up
        for (const sView of ['MDMPortalService_FieldMasters', 'MDMPortalService_SapChecks', 'MDMPortalService_SapCheckResults',
            'MDMPortalService_BPRoleSections', 'MDMPortalService_BPRoleInactiveSections', 'MDMPortalService_AccountGroups']) {
            const bExists = await has('view', sView);
            if (bExists && !bChanged) { continue; }
            if (!bExists && !(await has('view', 'MDMPortalService_FieldMasters'))) { continue; }  // no service views in this db
            const sDdl = ddlFor('CREATE VIEW ' + sView);
            if (!sDdl) { continue; }
            if (bExists) { await cds.run(`DROP VIEW ${sView}`); }
            await cds.run(sDdl);
        }
        if (bChanged) { console.log('[MDM] SQLite migrated: FieldMaster min_length / long_description / SAP check columns, SapCheck (slots), SapCheckResult, BPRoleSection, BPRoleInactiveSection, AccountGroup account group columns'); }
    }
}

module.exports = MDMPortalService;