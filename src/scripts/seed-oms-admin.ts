/**
 * Creates the first OMS admin. OMS accounts are separate from the Mochingo portal accounts.
 * Usage: set OMS_ADMIN_EMAIL, OMS_ADMIN_PASSWORD (10+ characters, letters and numbers) and optionally OMS_ADMIN_NAME,
 * then `npm run seed:oms-admin`. There is no default password on purpose.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import { ensureOmsReady } from '../modules/oms/bootstrap.js';
import OmsUser from '../modules/oms/models/OmsUser.js';
import { hashPassword } from '../modules/oms/services/auth.service.js';

const run = async (): Promise<void> => {
    const email = (process.env.OMS_ADMIN_EMAIL || '').trim().toLowerCase();
    const password = process.env.OMS_ADMIN_PASSWORD || '';
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Set OMS_ADMIN_EMAIL to a valid email address');
    if (password.length < 10 || password.length > 72 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        throw new Error('Set OMS_ADMIN_PASSWORD to 10–72 characters with letters and numbers');
    }
    await connectDB();
    await ensureOmsReady();
    if (await OmsUser.exists({ email })) {
        console.log(`An OMS employee with the email ${email} already exists. Nothing was changed.`);
    } else {
        await OmsUser.create({ name: process.env.OMS_ADMIN_NAME || 'Mochingo Admin', email, password_hash: await hashPassword(password), role: 'admin' });
        console.log(`OMS admin created: ${email}`);
    }
    await mongoose.disconnect();
};

run().catch((err) => {
    console.error('OMS admin was not created:', err.message);
    process.exit(1);
});
