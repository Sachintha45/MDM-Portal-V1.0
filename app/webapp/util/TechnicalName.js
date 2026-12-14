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
            var oParams = { $select: sKey ? "technical_name," + sKey : "technical_name", $$groupId: "$direct" };
            return oModel.bindList("/" + sEntitySet, null, [], aFilters, oParams)
                .requestContexts(0, 100)
                .then(function (aCtx) {
                    // the record keeps its own name (a field's can also be in other sections)
                    var bOwn = !!sOwnId && aCtx.some(function (c) { return c.getProperty(sKey) === sOwnId; });
                    return aCtx.length > 0 && !bOwn;
                });
        }
    };
});
