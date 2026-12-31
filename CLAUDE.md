# CLAUDE.md — mochingo_backend

Express 4 + TypeScript + Mongoose 8 API for the Mochingo QR platform (dynamic QR codes, digital ID cards, pet tag profiles, staff/sales tooling, CRM leads, onboarding webhooks). The frontend is a separate Next.js app (`../mochingo_frontend`).

## Commands

- `npm run dev` — nodemon + tsx, watches `src/` and `.env`, runs `src/server.ts`.
- `npm run build` — `tsc -p tsconfig.build.json` → `dist/`. Excludes `src/scripts`.
- `npm start` — runs `dist/server.js` (build first).
- `npm run seed:admin` — creates the super admin (`SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` / `SEED_ADMIN_NAME`, with defaults in `src/scripts/seed-admin.ts`).
- Manual scripts in `src/scripts/` (run with `npx tsx src/scripts/<name>.ts`): `create-test-card.ts`, `fix-broken-card-urls.ts` (one-time repair), `test-end-to-end-card.ts`. There is no test runner; these scripts are the only "tests".
- There is no lint script. Type-check with `npx tsc --noEmit`.

Default port is **5010**. Health check: `GET /api/health`.

## Project layout

- `src/server.ts` — entry: process handlers, `connectDB()`, `app.listen(PORT, '0.0.0.0')`.
- `src/app.ts` — express setup: CORS, cookie-parser, JSON body (10mb), request logger, route mounting, 404 and error handlers.
- `src/config/` — `env.ts` (single source for env vars; throws if `MONGODB_URI` or `JWT_SECRET` is missing), `db.ts`.
- `src/routes/*.routes.ts` → `src/controllers/*.controller.ts` → `src/services/*.service.ts` → `src/models/*.ts` (Mongoose).
- `src/repositories/` — exists only for admin, dynamic-qr, dynamic-qr-category. Most services query models directly; follow whichever pattern the neighbouring module uses.
- `src/dto/` — request/response shapes and hand-written validators (`validateLoginDto` etc.). No Joi usage found in the current code even though `joi` is a dependency.
- `src/middleware/` — `admin-auth`, `user-auth`, `webhook-api-key`, `error`.
- `src/utils/` — `token.util` (JWT sign/verify), `response.util` (`sendSuccess` / `sendError`), `crypto.util` (dynamic QR tokens `dq_<10 hex>`, URL normalisation), `cloudinary.util` (image upload, 800×800 limit).
- `dist/` is generated output. Never edit it.

## Conventions

- **ESM with `.js` extensions in imports**, even for `.ts` sources (e.g. `import app from './app.js'`). `"type": "module"` in package.json.
- Each module is `<name>.routes.ts`, `<name>.controller.ts`, `<name>.service.ts`, `<name>.dto.ts`, and usually a model in `src/models/`. Mirror this when adding a feature and register new routes in `src/app.ts`.
- Mongoose collections use explicit snake_case names (`'admins'`, `'dynamic_qr_groups'`, `'business_categories'`). Timestamps map to `created_at` / `updated_at`. Keep this style for new models.
- Responses always use the envelope `{ status: boolean, message: string, data }`. Use `sendSuccess` / `sendError` from `utils/response.util.ts`; do not call `res.json` with other shapes.
- Controllers catch errors and forward to `next(err)` or call `sendError` directly. The global error middleware returns `err.message` with HTTP 500, so throw meaningful messages but do not put secrets or stack traces in them.
- Validation is hand-written in `dto/` files. Throw `Error` with a user-readable message; controllers map it to a 4xx.
- Use `normalizeUrl` / `normalizeIdValue` from `crypto.util.ts` for user-supplied URLs and identifiers.

## Authentication and authorization

- **Admin / staff** (`/api/auth/*`, `/api/admin/*`): JWT in httpOnly cookie `mochingo_token` (`secure` only when `NODE_ENV=production`, `sameSite: lax`, 7 days). Enforced by `adminAuth` middleware, which sets `req.admin`.
- Admin roles: `super_admin`, `admin`, `sales_staff`. **There is no role-based guard.** `adminAuth` only checks that the token is valid. Routes such as `/api/admin/staff` and `/api/admin/sales` rely on the comment saying "must be admin/sales_staff", not on code. If you add a role check, add a middleware, do not inline it.
- **Consumer** (`/api/consumer/*`, `/api/card/my-cards`, `/api/pet-profile/setup`, etc.): `userAuth` accepts `Authorization: Bearer <jwt>` or cookie `mochingo_consumer_token`, and requires `role === 'consumer'`. Login is Google-only (`POST /api/consumer/auth/google`, verified with `google-auth-library` against `GOOGLE_CLIENT_ID`).
- **Webhooks** (`/api/webhook/*`): `x-api-key` header must equal `WEBHOOK_API_KEY`. If the variable is unset, all webhook calls return 503 (fail closed).
- Public routes (no auth): `/api/qr/dynamic/:token/resolve`, `/api/card/public/:token`, `/api/pet-profile/public/:token`, `/api/auth/login`, `/api/consumer/auth/google`.
- JWT secret: `JWT_SECRET`, expiry `JWT_EXPIRES_IN` (default `7d`).

## Route map (prefix → purpose)

- `/api/auth` — admin login / logout / me
- `/api/admin/qr` — dynamic QR CRUD, batches, template apply, scan-assign, analytics
- `/api/admin/qr/categories` — QR categories
- `/api/admin/users` — consumer users list / details. `GET /` accepts `filter=all|free_qr|free_qr_login|free_qr_generated|free_qr_idle|no_free_qr|has_qr` (free_qr = signed in via the free QR generator or generated at least one; free_qr_idle = signed in via it but never generated), `sort=newest|oldest|name_asc|name_desc|free_qr_desc|free_qr_asc|free_qr_recent` (default: free_qr_recent for free-QR filters, else newest), `joined=all|today|7d|30d|90d`, plus `search`, `page`, `limit`; it returns `counts` for every filter key (unaffected by search/date/active filter). Unknown values fall back safely. Each user carries `free_qr_count`, `free_qr_last_generated_at`, `signed_in_via_free_qr`. Their individual free QR links come from `GET /api/admin/free-qr/generations?user_id=`.
- `/api/admin/cards` — digital ID card admin
- `/api/admin/staff` — sales staff CRUD and analytics
- `/api/admin/sales` — assign QR to a customer, history
- `/api/admin/crm` — CRM categories and leads (customer data)
- `/api/admin/onboarding` — onboarding records, templates, status transitions
- `/api/consumer/auth`, `/api/consumer/qr` — consumer login and claimed QRs. `POST /api/consumer/auth/google` accepts an optional `source` (currently only `'free_qr'`); it sets `signup_source` on new users and adds to `login_sources` so we can count people who signed in through the free QR generator.
- `/api/consumer/free-qr` — `POST /generations` (consumer auth): records every "Generate QR" press on the public free QR generator (`FreeQrGeneration`: user, exact URL, options, timestamp) and bumps `free_qr_generation_count` / `free_qr_last_generated_at` on the user. Free QRs are static (they encode the URL directly), so nothing here drives a redirect.
- `/api/admin/free-qr` — `GET /stats` (totals, today, last 7 days, unique users, users signed in via free_qr, top URLs, per-day counts) and `GET /generations?page&limit&q&user_id&order=asc|desc` (newest first by default, with user name/email). There is no admin UI for these yet.
- `/api/card` — card setup and public profile
- `/api/pet-profile` — pet tag setup and public profile
- `/api/qr` — public QR resolution
- `/api/webhook` — external apps push onboarding data (API-key protected)
- **Smart QR** (customers buy re-pointable QR codes; completely separate from `DynamicQR` / `/api/qr`). Models in `models/SmartQrCommerce.ts` and `SmartQrCodes.ts`; rules in `services/smart-qr-{catalog,order,code,admin}.service.ts`; pure pricing helpers in `utils/smart-qr.util.ts` (throw `HttpError`; routes wrap handlers with `handle()`).
  - `/api/smart-qr` — public: `GET /catalog`, `POST /quote` (new purchases), `POST /resolve/:token` (called by the frontend `/q/[token]` page; counts unless the user agent is a bot).
  - `/api/smart-qr/demo` — the public "Try it" demo (`services/smart-qr-demo.service.ts`): create, status, change, end, resolve. **Memory only, never the database**; a 10-minute TTL (swept every minute and on each create), deleted at once when ended, gone on restart (needs a shared cache such as Redis if run on several instances). Changing needs the creator's `edit_key`. Demo scans show an interstitial, never an automatic redirect, so it cannot be used as an open redirect.
  - `/api/consumer/smart-qr` — quote, orders (create, read, cancel, `/test-pay`), dashboard, `qrs` create/read/update, `qrs/:id/analytics?days=7|30|90`.
  - `/api/admin/smart-qr` — `requireAdminRole`: stats, settings (terms, quantity slabs, price grid, automatic offers, GST, policy), packages, coupons, orders (`POST /orders` = offline purchase for a customer email, no limits), licences (renew, upgrade, expiry, delete expired), QRs on behalf of customers, `scans/clear`, audit.
  - Business rules: price order is list → automatic offer → coupon → tax, always computed on the server. The slab is chosen by the order total quantity. One order = one licence = one expiry. Same-term renewal costs the licence `renewal_price` (list price before offers/coupons). Levels: basic (no counting), count (counter), analytics (counter + timestamps only, no IP/device). Upgrades charge the full grid difference (not prorated) and raise `renewal_price`. Admin-created customers get `google_id: pending:<email>`; their first Google login claims it by email.
  - **Slots are allowances, not fixed types.** A licence's `slots` {basic,count,analytics} sum to how many codes it may hold; `count` / `analytics` are how many may have scan counting at the same time. `used` = how many codes sit at each level. A code can be moved between levels any time (`PATCH /qrs/:id {level}`, `changeLevel` in `smart-qr-code.service.ts`) if an allowance is free, so a spot turned off on one code can be given to another; collected numbers are kept. `POST /api/consumer/smart-qr/qrs/bulk` creates many Basic codes at once (max 1000; `name_prefix`, `start_number` default 1, optional `destination_url` where `{n}` is replaced by each code's number, e.g. `https://site.com/menu?table={n}`; or `destinations`: one link per code, in order, which wins over `destination_url` and must match `count`; every link is validated before anything is claimed). `cleanDestination` judges the host as typed, so `1111` / `https://1111` (which browsers read as `0.0.4.87`) are refused; a code with no destination resolves to state `unset`. Admin level changes and creations grow the allowances instead of failing.
  - **Payments are a dummy.** `markPaid()` is the only way an order becomes paid (idempotent); a real gateway must call it from its signature-verified webhook. `/test-pay` works only when `testPaymentsEnabled()` (`SMART_QR_TEST_PAYMENTS=true`, or unset with `NODE_ENV=development`).
  - Not built yet: gateway adapter and webhook, email reminders (no email provider).
- **Order management (OMS)** — `/api/v1/oms`, everything in `src/modules/oms` (the app only imports its `index.ts`), used by `../mochingo_oms_frontend`. Own employees, roles, permissions and tokens: portal and consumer tokens do not work there. Setup, deployment and backup: `../mochingo_oms_frontend/README.md`.
  - Permissions are checked per route (`allow(...)`) and in services. Packing staff never receive prices. Bodies are validated with Joi (`validators/schemas.ts`), only in this module.
  - Stock lives on variants (a product without variants has one hidden default variant) and is only changed through `inventory.service.ts`, which writes a movement with a unique `idempotency_key`. It is deducted once, at Packed; returned or cancelled goods come back after inspection.
  - Raw materials (`OmsMaterial`, `material.service.ts`, `/inventory/materials`) are bought, not sold, and have their own history. A purchase, also the first one on a new material, needs a vendor (`supplier`) and the total paid (`cost`). They are only deducted when an employee says so: by hand, or with `materials_used` while adding finished stock, a new product or a new variant (all or nothing). An order takes them only as parts.
  - A product with `parts` (raw materials or variants of other products, `parts.service.ts`) is made while packing: Packed deducts the parts, and the product has no stock of its own (`track_stock` false). `orderStock.deduct` copies the parts to the order line, and everything that comes back uses that copy. A part must have its own stock, so there are no parts of parts.
  - `pickup: true` on an order = the customer collects it at the office: no address, courier or label, packed goes straight to `delivered` (shown as "Picked up") and `shipped_at` stays empty. Older orders lack the field, so filter with `{ $ne: true }`.
  - Deleting an order (`order-delete.service.ts`): an admin deletes, staff only set `delete_request` for an admin to approve or refuse. A full copy with its payments moves to `oms_deleted_orders`, which nothing reads, so no list or total needs a filter.
  - Order writes go through `withOrder` (lock + recovery) and `runAtomic` (a transaction when MongoDB has them). Amounts are calculated on the server in minor units (`utils/money.ts`); payments are corrected or reversed, never edited, and only deleted together with their order.
  - Tests: `src/tests/oms-*.test.ts`. They need a local MongoDB and create their own database.
- **Catalog (store) system** — `Store` owns a snapshot subscription (limits, feature flags, expiry; 7 days visible after expiry, data kept 90 days; see `config/store.config.ts`). Services are `services/store-*.service.ts`; images go through `utils/store-storage.util.ts` (Cloudinary now, `StoreMedia` rows hold `provider` + `public_id` for a later S3 move; 3 MB per photo; folder `mochingo/store_images/<storeId>/...`).
  - `/api/store` — public: `GET /plans`, `POST /requests` (saves the request, returns a WhatsApp link built from `STORE_REQUEST_WHATSAPP`), `GET /public/:slug`, `/public/:slug/products`, `/public/:slug/products/:id`, `POST /public/:slug/events`
  - `/api/consumer/stores` — owner (userAuth): `GET /` (their stores; stores invited by Gmail are linked here), then `/:storeId/...` manage routes
  - `/api/admin/stores` — `super_admin`/`admin` only (`requireAdminRole`): plans, addons, requests, store CRUD, plan/limits/expiry/status/owner/qr, audit, and `/:storeId/manage/...` which is the same manage router as the owner's (`?override=1` skips plan limits). Admin can edit any store.
  - Manage routes (`routes/store-manage.routes.ts`): `/profile`, `/enquiry`, `/media`, `/logo`, `/:kind` (products|categories|brands|filters|banners) CRUD. Limits and features are enforced in `store-core.service.ts`, never only in the UI.
  - Products can have **variants** (`option_names` + `variants[]`, each with its own stock and optional price/offer); `min_price` is derived on save and drives price filters and sorting. Filters have a `type`: `options` (pick from a list) or `range` (a number per product, grouped into `buckets` like 100-200, matched with `$expr` in the public listing).
  - `StorePurchase` (`store_purchases`) is the ledger of what a store bought: `initial`, `renewal`, `plan_change`, `addon`. Written by `applyPlanToStore` and `addAddon` in `store-admin.service.ts`; admin detail returns `purchases`.
  - **Store filters**: the `store_filters` plan feature turns the filter panel on (older stores without the key count as on). The owner picks which built-in sections show via `PATCH .../storefront-filters` (`settings.filters`: category, brand, price, availability); `GET /public/:slug` returns `filter_panel` (null = no panel) and custom filters only appear when both `store_filters` and `custom_filters` are on.
  - `POST /api/store/requests` needs a signed-in consumer (userAuth): name/email come from their account, `store_name` and `message` (custom requirement) from the body.
  - Env: `STORE_REQUEST_WHATSAPP` (digits with country code). Defaults to Mochingo's number in `config/store.config.ts`; a bare 10-digit value is treated as Indian (+91).

## Environment variables

Defined in `.env` (never commit). Template: `.env.example`.

- `PORT` (default 5010), `NODE_ENV`
- `MONGODB_URI` (required), `JWT_SECRET` (required), `JWT_EXPIRES_IN`
- `FRONTEND_URL` — sanitised in `env.ts`; used for building public card and QR links. Default `https://www.mochingo.com`.
- `CORS_ALLOWED_ORIGINS` — comma-separated. LAN and localhost origins are always allowed by a regex in `app.ts`.
- `GOOGLE_CLIENT_ID`
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- `WEBHOOK_API_KEY`
- `SMART_QR_TEST_PAYMENTS` — dummy Smart QR payment. Must be `false` in production.
- `SEED_ADMIN_*` (optional, for the seed script)

## Things to be careful about

- **Secrets**: `.env.example` currently contains real-looking Cloudinary credentials and a Google client ID. Treat them as exposed: rotate the Cloudinary secret and replace the example values with placeholders. Do not copy them into code, docs, or chat.
- The seed script falls back to a hard-coded default password (`Admin@123`) if `SEED_ADMIN_PASSWORD` is not set. Always set it explicitly outside local development.
- CORS origin matching is a regex on the request origin. Don't loosen it without reviewing the list of allowed origins.
- The error middleware sends raw `err.message` to clients. Keep messages safe to show.
- `uncaughtException` is logged and swallowed in `server.ts`, so the process keeps running after an unexpected error. Don't rely on it for crash behaviour.
- `test-end-to-end-card.ts` and `create-test-card.ts` write to the database they connect to (`MONGODB_URI`). Point `MONGODB_URI` at a local DB before running them.
- `fix-broken-card-urls.ts` rewrites existing `DynamicQR` records. Dry-run before running it on real data.
- Dynamic QR `token` values are stored lower-cased. Compare with lower-cased input.

## Working in this repo

- Keep changes scoped to the module you're touching. Match existing naming, folder layout, and the response envelope.
- Run `npx tsc --noEmit` after changes. Run `npm run build` before claiming a production change works.
- Don't add new dependencies without a reason. Prefer what is already installed: `multer` for uploads, `google-auth-library` for Google sign-in. `joi` is installed but unused, so use it only if you're deliberately adopting it, and follow the hand-written `dto/` validators otherwise.
- Don't commit `.env`, `dist/`, or `node_modules/`.
