import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import authRoutes from './routes/auth.routes.js';
import adminQRRoutes from './routes/admin-qr.routes.js';
import adminQRCategoryRoutes from './routes/admin-qr-category.routes.js';
import adminUsersRoutes from './routes/admin-users.routes.js';
import adminCardRoutes from './routes/admin-card.routes.js';
import adminCardTemplateRoutes from './routes/admin-card-template.routes.js';
import consumerAuthRoutes from './routes/consumer-auth.routes.js';
import consumerQRRoutes from './routes/consumer-qr.routes.js';
import publicQRRoutes from './routes/public-qr.routes.js';
import petProfileRoutes from './routes/pet-profile.routes.js';
import cardProfileRoutes from './routes/card-profile.routes.js';
import staffRoutes from './routes/staff.routes.js';
import salesRoutes from './routes/sales.routes.js';
import crmRoutes from './routes/crm.routes.js';
import webhookRoutes from './routes/webhook.routes.js';
import onboardingAdminRoutes from './routes/onboarding-admin.routes.js';
import consumerFreeQrRoutes from './routes/consumer-free-qr.routes.js';
import adminFreeQrRoutes from './routes/admin-free-qr.routes.js';
import storePublicRoutes from './routes/store-public.routes.js';
import consumerStoresRoutes from './routes/consumer-stores.routes.js';
import adminStoresRoutes from './routes/admin-stores.routes.js';
import { smartQrConsumerRoutes, smartQrPublicRoutes } from './routes/smart-qr.routes.js';
import adminSmartQrRoutes from './routes/admin-smart-qr.routes.js';
import { omsRoutes } from './modules/oms/index.js';
import { errorMiddleware } from './middleware/error.middleware.js';

const app = express();

// ─── CORS ────────────────────────────────────────────────────────────────────
app.use(cors({
    origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        const localNetPattern = /^https?:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|localhost|127\.0\.0\.1)(:\d+)?$/;
        const isAllowed = env.corsAllowedOrigins.includes(origin) || localNetPattern.test(origin);
        if (isAllowed) return callback(null, true);
        callback(new Error(`CORS: origin "${origin}" not allowed`));
    },
    credentials: true,
}));

// ─── Core Middleware ─────────────────────────────────────────────────────────
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// ─── Request Logger ──────────────────────────────────────────────────────────
app.use((req, _res, next) => {
    console.log(`→ ${req.method} ${req.url}`);
    next();
});

// ─── Health ──────────────────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'mochingo-backend', timestamp: new Date().toISOString() });
});

// ─── Routes ──────────────────────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/admin/qr/categories', adminQRCategoryRoutes);
app.use('/api/admin/qr', adminQRRoutes);
app.use('/api/admin/users', adminUsersRoutes);
app.use('/api/admin/cards', adminCardRoutes);
app.use('/api/admin/card-templates', adminCardTemplateRoutes);
app.use('/api/consumer/auth', consumerAuthRoutes);
app.use('/api/consumer/qr', consumerQRRoutes);
app.use('/api/pet-profile', petProfileRoutes);
app.use('/api/card', cardProfileRoutes);
app.use('/api/qr', publicQRRoutes);
app.use('/api/admin/staff', staffRoutes);
app.use('/api/admin/sales', salesRoutes);
app.use('/api/admin/crm', crmRoutes);
app.use('/api/webhook', webhookRoutes);
app.use('/api/admin/onboarding', onboardingAdminRoutes);
app.use('/api/consumer/free-qr', consumerFreeQrRoutes);
app.use('/api/admin/free-qr', adminFreeQrRoutes);
app.use('/api/store', storePublicRoutes);
app.use('/api/consumer/stores', consumerStoresRoutes);
app.use('/api/admin/stores', adminStoresRoutes);
app.use('/api/smart-qr', smartQrPublicRoutes);
app.use('/api/consumer/smart-qr', smartQrConsumerRoutes);
app.use('/api/admin/smart-qr', adminSmartQrRoutes);
app.use('/api/v1/oms', omsRoutes);

// ─── 404 ─────────────────────────────────────────────────────────────────────
app.use((_req, res) => {
    res.status(404).json({ status: false, message: 'Route not found' });
});

// ─── Global Error Handler ────────────────────────────────────────────────────
app.use(errorMiddleware);

export default app;
