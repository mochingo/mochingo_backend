import { DEFAULT_ROLES } from './constants/permissions.js';
import OmsActivityLog from './models/OmsActivityLog.js';
import OmsCategory from './models/OmsCategory.js';
import OmsCourier from './models/OmsCourier.js';
import OmsCustomer from './models/OmsCustomer.js';
import OmsInventoryMovement from './models/OmsInventoryMovement.js';
import OmsMaterial, { OmsMaterialMovement } from './models/OmsMaterial.js';
import { OmsCounter, OmsFile, OmsSettings } from './models/OmsMeta.js';
import OmsDeletedOrder from './models/OmsDeletedOrder.js';
import OmsOrder from './models/OmsOrder.js';
import OmsOrderDraft from './models/OmsOrderDraft.js';
import OmsPayment from './models/OmsPayment.js';
import OmsProduct, { OmsVariant } from './models/OmsProduct.js';
import OmsRole from './models/OmsRole.js';
import { OmsOrderSource, OmsSalesPerson } from './models/OmsSales.js';
import OmsSession from './models/OmsSession.js';
import OmsUser from './models/OmsUser.js';
import { recoverStockTasks } from './jobs/recover-stock.job.js';

export const OMS_MODELS = [
    OmsActivityLog, OmsCategory, OmsCourier, OmsCustomer, OmsInventoryMovement, OmsMaterial, OmsMaterialMovement, OmsCounter, OmsFile, OmsSettings,
    OmsDeletedOrder, OmsOrder, OmsOrderDraft, OmsPayment, OmsProduct, OmsVariant, OmsRole, OmsSalesPerson, OmsOrderSource, OmsSession, OmsUser,
];

let ready: Promise<void> | null = null;

/**
 * Runs once, before the first OMS request is served: waits for the unique indexes (they are what prevents duplicate
 * customers, order numbers and stock movements), and creates roles, settings and a first courier that are missing. Never overwrites.
 */
export const ensureOmsReady = (): Promise<void> => {
    ready ??= (async () => {
        await Promise.all(OMS_MODELS.map((m) => m.init()));
        for (const role of DEFAULT_ROLES) await OmsRole.updateOne({ key: role.key }, { $setOnInsert: role }, { upsert: true });
        await OmsSettings.updateOne({ _id: 'main' }, { $setOnInsert: { _id: 'main' } }, { upsert: true, setDefaultsOnInsert: true });
        // DTDC is the courier used by default. Only for an empty list, so one that was renamed or switched off never comes back.
        if (!(await OmsCourier.exists({}))) await OmsCourier.updateOne({ name_key: 'dtdc' }, { $setOnInsert: { name: 'DTDC', name_key: 'dtdc' } }, { upsert: true, setDefaultsOnInsert: true });
        await recoverStockTasks();
    })().catch((err) => {
        ready = null;
        throw err;
    });
    return ready;
};
