import 'dotenv/config';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import { ensureOmsReady } from '../modules/oms/bootstrap.js';
import { ALL_PERMISSIONS } from '../modules/oms/constants/permissions.js';
import OmsCategory from '../modules/oms/models/OmsCategory.js';
import OmsProduct from '../modules/oms/models/OmsProduct.js';
import OmsUser from '../modules/oms/models/OmsUser.js';
import { categoryService, productService } from '../modules/oms/services/catalog.service.js';
import type { Actor } from '../modules/oms/types/index.js';

/**
 * Mochingo's own products: npm run seed:oms-products
 * A product whose name is already there is left as it is, so this can be run again safely. Stock starts at 0.
 */
const CATEGORY = 'Social Media Stands';
const PRODUCTS: [string, number][] = [
    ['NFC GOOGLE STAND', 699], ['NFC GOOGLE CARD', 599],
    ['GOOGLE QR ONLY STAND', 450], ['GOOGLE QR ONLY CARD', 350],
    ['NFC INSTA STAND', 699], ['NFC INSTA CARD', 599],
    ['NFC INSTA QR ONLY STAND', 450], ['NFC INSTA QR ONLY CARD', 350],
    ['NFC WA STAND', 699], ['NFC WA CARD', 599],
    ['WA QR ONLY STAND', 450], ['WA QR ONLY CARD', 350],
    ['NFC ALL IN ONE STAND', 1299], ['NFC ALL IN ONE CARD', 1199],
    ['INSTA GOOGLE COMBINED STAND', 550], ['INSTA GOOGLE COMBINED CARD', 450],
    ['INSTA WA COMBINED STAND', 550], ['INSTA WA COMBINED CARD', 450],
    ['NFC BUSINESS CARD', 500], ['NFC BUSINESS CARD CUSTOM', 500],
    // No fixed price: 0 makes the order form ask for one. Made to order, so there is no stock to count.
    ['CUSTOM STANDS', 0],
];

const run = async () => {
    await connectDB();
    await ensureOmsReady();
    const boss = await OmsUser.findOne({ role: 'admin', is_active: true }).sort({ created_at: 1 }).lean();
    if (!boss) throw new Error('Create an admin first with: npm run seed:oms-admin');
    const admin: Actor = { id: String(boss._id), name: boss.name, email: boss.email, role: 'admin', permissions: new Set(ALL_PERMISSIONS), session_id: '', must_change_password: false, ip: '' };
    const category = (await OmsCategory.findOne({ name_key: CATEGORY.toLowerCase() }).lean()) ?? (await categoryService.create(admin, { name: CATEGORY }));
    let added = 0;
    for (const [name, default_price] of PRODUCTS) {
        if (await OmsProduct.exists({ name })) continue;
        await productService.create(admin, {
            name, category: String(category._id), default_price, currency: 'INR', product_type: 'physical', track_stock: default_price > 0,
            description: default_price ? '' : 'The price depends on the design. Enter it on each order.',
        });
        added++;
    }
    console.log(`Products added: ${added}. Already there: ${PRODUCTS.length - added}.`);
    await mongoose.disconnect();
};

run().catch((err) => {
    console.error('Stopped:', err.message);
    process.exit(1);
});
