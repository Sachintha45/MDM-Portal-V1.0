sap.ui.define([
  "sap/m/ComboBox"
], function (ComboBox) {
  "use strict";

  /**
   * Searchable dropdown used across the MDM app.
   *  - typing filters the list by key OR description (contains, any position)
   *  - an empty input shows every value
   *  - emptying the input (or the clear icon) clears the selection and fires
   *    selectionChange, so existing handlers react exactly as for a pick
   *  - text that matches no entry is reverted to the previous valid choice
   * Drop-in for sap.m.Select: use selectionChange (not change) for handlers.
   */
  return ComboBox.extend("mdm.portal.control.SearchComboBox", {
    metadata: {},
    renderer: {},

    init: function () {
      ComboBox.prototype.init.apply(this, arguments);
      this.setShowClearIcon(true);
      this.setFilterFunction(function (sTerm, oItem) {
        var t = (sTerm || "").toLowerCase();
        return !t ||
          (oItem.getText() || "").toLowerCase().indexOf(t) > -1 ||
          (oItem.getKey() || "").toLowerCase().indexOf(t) > -1;
      });
      this.attachChange(this._onTypedChange, this);
    },

    onAfterRenderingPicker: function () {
      ComboBox.prototype.onAfterRenderingPicker.apply(this, arguments);
      var oPicker = this.getPicker();
      if (oPicker && oPicker.setContentMinWidth) { oPicker.setContentMinWidth("40rem"); }
    },

    _onTypedChange: function () {
      var sVal = (this.getValue() || "").trim();
      if (!sVal) {
        if (this.getSelectedKey()) {
          this.setSelectedKey("");
          this.fireSelectionChange({ selectedItem: null });
        }
        return;
      }
      if (!this.getSelectedItem()) {
        var sKey = this.getSelectedKey();
        var oIt = sKey && this.getItemByKey(sKey);
        this.setValue(oIt ? oIt.getText() : "");
        if (!oIt) { this.setSelectedKey(""); }
        sap.m.MessageToast.show("Pick a value from the list.");
      }
    }
  });
});
