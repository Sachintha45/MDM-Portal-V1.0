sap.ui.define([
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator"
], function (Filter, FilterOperator) {
    "use strict";

    return {
        /**
         * Whether another record of the entity set already uses this Technical
         * Name. Checked before a save: submitBatch does not fail when the server
         * rejects a single change. The server enforces uniqueness as well.
         *
         * @param {sap.ui.model.odata.v4.ODataModel} oModel - the OData model
         * @param {string} sEntitySet - e.g. "FieldGroups"
         * @param {string} sName - the Technical Name
         * @param {string} [sKey] - key property, e.g. "group_id"
         * @param {string} [sOwnId] - ID of the record being edited, which is
         *        left out of the check (empty for a new record)
         * @returns {Promise<boolean>} true if it is taken
         */
        exists: function (oModel, sEntitySet, sName, sKey, sOwnId) {
            if (!sName) { return Promise.resolve(false); }
            var aFilters = [new Filter("technical_name", FilterOperator.EQ, sName)];
            if (sOwnId) { aFilters.push(new Filter(sKey, FilterOperator.NE, sOwnId)); }
            return oModel.bindList("/" + sEntitySet, null, [], aFilters, { $select: "technical_name", $$groupId: "$direct" })
                .requestContexts(0, 1)
                .then(function (aCtx) { return aCtx.length > 0; });
        }
    };
});
