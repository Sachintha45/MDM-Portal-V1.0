/* ZMDM_VALIDATION_SRV — SAP MDM validation service (OData V2, on-premise via the
 * S4_MDM destination). See "MDM SAP Validation – CAP Integration Guide" v2.
 *
 * Written by hand from the guide until the SAP team sends the metadata.
 * When ZMDM_VALIDATION_SRV.edmx arrives, replace this file with:
 *     cds import ZMDM_VALIDATION_SRV.edmx --as cds
 * (keep the file name, so package.json and srv/mdm-service.cds need no change).
 * The names of the ToChecks child entity and its keys are not in the guide: take
 * them from the EDMX. The portal sends the POST by path (s4.send), so only
 * CheckRegistrySet's shape matters to the CAP model.
 *
 * SAP owns the check IDs and the names of their input parameters (table
 * ZMDM_CHECK_REG, inputs in PARAM1–PARAM5): the portal only reads them, it never
 * stores or edits them.
 */
@cds.external : true
@cds.persistence.skip
service ZMDM_VALIDATION_SRV {

    // One row per active check; the names of its inputs in Param1–Param5 (slot
    // order). An empty slot is not used by that check.
    @cds.persistence.skip
    @readonly
    entity CheckRegistrySet {
        key CheckId   : String(30);      // check ID, sent back in the validation call
            CheckDesc : String(60);      // check description (dropdown)
            Param1    : String(30);      // input parameter names, in slot order
            Param2    : String(30);
            Param3    : String(30);
            Param4    : String(30);
            Param5    : String(30);
            BusObject : String(10);      // BP, MATERIAL, ...
            Active    : String(1);       // X = active
            ChangedAt : Decimal(21, 7);  // last change in SAP (timestamp), to spot drift
            ChangedBy : String(12);      // SAP user who changed it
            ClassName : String(30);      // SAP class behind the check; not used by the portal
    }

    // POST (deep insert) runs every check of one request; read-only in SAP.
    @cds.persistence.skip
    entity ValidationRequestSet {
        key RequestId : String(40);      // portal request number
            ToChecks  : Composition of many ValidationCheckSet on ToChecks.RequestId = $self.RequestId;
    }

    // One check of a validation request: sent with CheckId / FieldRef / FieldValue /
    // Param1–Param5, returned with Status (OK, W, E, T) and the message.
    @cds.persistence.skip
    entity ValidationCheckSet {
        key RequestId  : String(40);
        key CheckId    : String(30);
        key FieldRef   : String(60);     // screen field that shows the message
            FieldValue : String(255);    // the value being validated
            Param1     : String(255);    // input values, same slot order as CheckRegistrySet
            Param2     : String(255);
            Param3     : String(255);
            Param4     : String(255);
            Param5     : String(255);
            Status     : String(2);
            MsgClass   : String(20);
            MsgNo      : String(3);
            Message    : String(220);
    }
}
