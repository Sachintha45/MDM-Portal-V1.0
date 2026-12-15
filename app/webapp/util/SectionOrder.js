sap.ui.define([], function () {
    "use strict";

    // Order of the sections (main / sub groups) of a BP role, shared by the Field
    // Assignment tab of the role and the Create BP screen so both show the same.
    // A section is the group its fields are assigned to: the sub group, or the main
    // group itself for fields without one.
    //  - With a saved order (BPRoleSections): that order; the sections of one main
    //    group stay together, and a section not in it yet follows the others.
    //  - Without one: main groups by their Sequence (Sections), sub groups by the
    //    sequence of their first field.
    return {
        /**
         * @param {object[]} aFields  [{ section, main, sequence }], one per field
         * @param {string[]} aSaved   section ids in the saved order (empty = none)
         * @param {object}   mGroupSeq group_id -> Sequence of the group
         * @returns {object[]} [{ id, main }] in display order
         */
        sort: function (aFields, aSaved, mGroupSeq) {
            var mSaved = {}, mSec = {}, mMain = {};
            (aSaved || []).forEach(function (s, i) { mSaved[s] = i; });
            aFields.forEach(function (f) {
                var s = mSec[f.section] = mSec[f.section] || {
                    id: f.section, main: f.main, first: Infinity,
                    saved: mSaved[f.section] === undefined ? Infinity : mSaved[f.section]
                };
                s.first = Math.min(s.first, f.sequence || 0);
                mMain[f.main] = Math.min(mMain[f.main] === undefined ? Infinity : mMain[f.main], s.saved);
            });
            var cmp = function (a, b) { return a === b ? 0 : (a < b ? -1 : 1); };
            return Object.keys(mSec).map(function (k) { return mSec[k]; }).sort(function (a, b) {
                if (a.main !== b.main) {
                    return cmp(mMain[a.main], mMain[b.main]) ||
                        cmp((mGroupSeq || {})[a.main] || 0, (mGroupSeq || {})[b.main] || 0) ||
                        cmp(a.main, b.main);
                }
                return cmp(a.saved, b.saved) || cmp(a.first, b.first) || cmp(a.id, b.id);
            }).map(function (s) { return { id: s.id, main: s.main }; });
        },

        /**
         * Moves section sId to the place of section sTarget. Within one main group the
         * section itself moves; onto another main group, its whole main group moves.
         * @param {object[]} aOrder [{ id, main }] in display order
         * @param {string} sEdge "before" (dropped above the target's header), "after"
         *   (dropped below its last field) or "" (in between: the moved group takes the
         *   target's place, i.e. goes after it when moved down, before it when moved up)
         * @returns {object[]} the new order (aOrder itself is not changed)
         */
        move: function (aOrder, sId, sTarget, sEdge) {
            var find = function (s) { return aOrder.find(function (o) { return o.id === s; }); };
            var oFrom = find(sId), oTo = find(sTarget);
            if (!oFrom || !oTo || oFrom === oTo) { return aOrder.slice(); }
            var bMain  = oFrom.main !== oTo.main;
            var inFrom = function (o) { return bMain ? o.main === oFrom.main : o === oFrom; };
            var inTo   = function (o) { return bMain ? o.main === oTo.main : o === oTo; };
            var aTo    = aOrder.filter(inTo);
            var bDown  = aOrder.findIndex(inFrom) < aOrder.findIndex(inTo);
            var bAfter = bDown;
            if (sEdge === "before" && oTo === aTo[0]) { bAfter = false; }
            if (sEdge === "after" && oTo === aTo[aTo.length - 1]) { bAfter = true; }

            var aRest = aOrder.filter(function (o) { return !inFrom(o); });
            var iAt   = aRest.indexOf(bAfter ? aTo[aTo.length - 1] : aTo[0]) + (bAfter ? 1 : 0);
            return aRest.slice(0, iAt).concat(aOrder.filter(inFrom), aRest.slice(iAt));
        }
    };
});
