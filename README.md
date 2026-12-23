# Bechedaw Server

Production backend for **[Bechedaw.com](https://bechedaw.com)** — a community buy-and-sell marketplace where buyers discover second-hand listings, purchase them through Stripe Checkout, and track fulfilment end-to-end, while approved sellers publish listings and manage orders from a dedicated dashboard.

This repository contains the **REST API backend only**. It is built with **Express 5 on Bun**, stores all marketplace data in **MongoDB (Mongoose)**, and delegates credential/session management to **BetterAuth** with **JWT bearer authentication** for API clients.

| | |
|---|---|
| **Live API** | https://bechedaw-server-omega.vercel.app (health: [`/api/health`](https://bechedaw-server-omega.vercel.app/api/health)) |
| **Live frontend** | https://bechedaw-client-five.vercel.app |
| **Test credentials** | Admin `admin@bechedaw.com` · Seller `seller@bechedaw.com` · Buyer `buyer@bechedaw.com` — shared demo password `bechedaw123` (development/demo accounts only; full details in the client README's *Demo Accounts* section) |

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [Key Features](#2-key-features)
3. [Technology Stack](#3-technology-stack)
4. [Architecture Overview](#4-architecture-overview)
5. [Project Structure](#5-project-structure)
6. [Getting Started](#6-getting-started)
7. [Environment Variables](#7-environment-variables)
8. [Authentication & Authorization](#8-authentication--authorization)
9. [API Reference](#9-api-reference)
10. [Core Business Workflows](#10-core-business-workflows)
11. [Payments & Stripe Integration](#11-payments--stripe-integration)
12. [AI Integration](#12-ai-integration)
13. [API Response & Error Handling](#13-api-response--error-handling)
14. [Security](#14-security)
15. [Deployment](#15-deployment)
16. [Available Scripts](#16-available-scripts)

---

## 1. Project Overview

**Bechedaw** is a community buy-and-sell marketplace focused on the Bangladesh market: prices are stored and charged in **BDT**, listings carry city-level locations (e.g. Dhaka, Chattogram), and the interface supports English/Bengali language and BDT/USD display preferences.

The backend is responsible for:

- **Identity bridge** — hosting BetterAuth's signup/login/session endpoints, issuing BetterAuth-signed JWTs, and mapping every auth user to an authoritative marketplace profile.
- **Marketplace domain** — categories, listings, moderation, wishlist, orders, payments, refunds, reviews, notifications, and public seller profiles.
- **Commerce integrity** — server-derived amounts, backend-controlled order status transitions, Stripe webhook-driven fulfilment, and idempotent payment/refund processing.
- **Administration** — dashboard APIs for platform statistics, user management, listing moderation, seller approval, order/payment inspection, review moderation, and category management.
- **Platform services** — Cloudinary image uploads, a private seller verification-document store (GridFS), and a grounded AI shopping assistant.

## 2. Key Features

All features below are implemented in the current source code.

| Area | Capabilities |
|------|--------------|
| **Authentication & users** | Email/password signup and login, optional Google OAuth, BetterAuth session endpoints, JWT issuance (`/api/auth/token`) and JWKS publication, marketplace profile sync on every auth-user create/update, password policy enforcement (8–128 chars, upper + lower case). |
| **Marketplace profile** | Trusted profile endpoint (`GET /api/v1/me`), allowlisted profile updates (name, phone, city, bio, language, currency, Cloudinary avatar), avatar sync back into the BetterAuth user record. |
| **Buyer functionality** | Public listing browse with text search, category/price/condition/location filters and multiple sorts; wishlist management (add/remove/list); order creation with a shipping-address snapshot; buyer order list/summary/detail/receipt; order cancellation and delivery confirmation; notifications. |
| **Seller functionality** | Approved-seller dashboard (profile, dashboard KPIs, own listings, own orders), seller profile updates, listing creation/edit/delete, avatar upload. |
| **Seller applications** | Become-a-seller application with business details, private verification-document upload (PDF/JPEG/PNG stored in GridFS, applicant-owned, downloadable only by admins), admin approval/rejection with reasons, reapplication after rejection. |
| **Listings & moderation** | Listings start `pending`; admin approval activates, rejection returns a reason (editing a rejected listing resubmits it), admin removal is final, feature/unfeature for the homepage, view-count recording with per-viewer deduplication, protection of listings referenced by orders/payments/reviews. |
| **Orders** | `pending → confirmed → shipped → delivered` lifecycle with buyer/seller role-gated transitions, one-pending-order-per-listing guarantee, stale-order expiry, immutable shipping-address snapshots, `cancelled` and `refunded` terminal states. |
| **Payments** | Stripe **test-mode** hosted Checkout, backend-controlled amounts, session reuse, idempotent webhook processing for 8 event types, amount-mismatch/manual-review handling, admin-initiated full refunds. |
| **Reviews** | One review per delivered order (enforced by a unique index), public per-listing review feed with whole-listing average rating, owner review deletion, admin review moderation. |
| **Admin APIs** | Platform overview statistics, user management (ban/unban, role changes, seller suspension), listing moderation, category CRUD, order and payment inspection, review moderation, seller directory and seller-application processing. |
| **AI assistant** | `POST /api/v1/ai/assistant` — a public shopping assistant grounded in live active listings, powered by Google Gemini with a Groq fallback, output sanitisation and fixed disclaimers. |
| **Uploads & integrations** | Cloudinary-hosted listing images, avatars and category images; legacy local avatar files still served from `/api/uploads`; raw-binary verification-document uploads. |
| **Operations** | Liveness/readiness/combined health endpoints, graceful shutdown, idempotent seed and migration scripts, Vercel-ready Express export. |

## 3. Technology Stack

| Layer | Technology |
|-------|------------|
| Runtime | [Bun](https://bun.sh) (also deployed as the Vercel Express preset, Node 26.x) |
| Framework | [Express](https://expressjs.com) **5** |
| Language | TypeScript (strict mode, `ESNext`, `verbatimModuleSyntax`, `noEmit`) |
| Database | MongoDB via [Mongoose](https://mongoosejs.com) 9 (marketplace data) and the official `mongodb` driver (BetterAuth collections) |
| Authentication | [BetterAuth](https://www.better-auth.com) 1.7 with the official **JWT plugin** (EdDSA/Ed25519, JWKS) |
| JWT verification | [jose](https://github.com/panva/jose) 6 against a cached remote JWKS |
| Validation | [Zod](https://zod.dev) 4 (route-level body/query/params validation) |
| Payments | [Stripe](https://stripe.com) SDK 23 — **test mode only** (Hosted Checkout + webhooks) |
| Image storage | [Cloudinary](https://cloudinary.com) SDK 2 (listing images, avatars, category images) |
| AI | [@google/genai](https://www.npmjs.com/package/@google/genai) (Google Gemini, primary) + Groq OpenAI-compatible API (fallback) |
| CORS | `cors` middleware (credential-capable, explicit origin allowlist) |
| Config | `dotenv` + startup-time Zod environment schema |
| CI | GitHub Actions — `bunx tsc --noEmit` on push/PR to `main` |

### npm packages used

**Dependencies** (from `package.json`):

| Package | Purpose |
|---------|---------|
| `express` 5 | HTTP framework |
| `mongoose` 9 · `mongodb` 7 | Marketplace data (Mongoose) and BetterAuth's native Mongo adapter |
| `better-auth` | Authentication, sessions and the JWT/JWKS plugin |
| `jose` | JWT verification against the cached JWKS |
| `stripe` | Test-mode Hosted Checkout, refunds and webhook verification |
| `zod` | Environment schema and route-level validation |
| `cloudinary` | Listing/avatar/category image storage |
| `@google/genai` | Google Gemini — primary AI provider |
| `cors` | Credential-capable CORS with an explicit origin allowlist |
| `dotenv` | Environment loading |

**Dev/peer:** `@types/bun`, `@types/cors`, `@types/express`, `typescript` (peer). Runtime: Bun (`bun run dev` / `bun run start`).

## 4. Architecture Overview

The frontend is a separate Next.js application. It proxies `/api/auth/*` same-origin to this backend, so BetterAuth's canonical public URL is the **frontend origin**; all other API traffic calls this backend directly with a `Bearer` JWT.

The backend follows a strict modular layout: **routes** (HTTP + validation + authorization) → **services** (business rules, transactions, notifications) → **models** (Mongoose schemas/indexes). Cross-cutting concerns (response envelope, error taxonomy, middleware, shared validation) live in `src/shared`.

```mermaid
flowchart LR
    subgraph Client["Next.js Frontend (bechedaw.com)"]
        UI["Browser UI"]
    end

    subgraph Backend["bechedaw-server (Express 5 on Bun / Vercel)"]
        AUTH["/api/auth/*<br/>BetterAuth handler"]
        JWT["JWT verification<br/>(jose + cached JWKS)"]
        API["/api/v1/*<br/>routes → services → models"]
        MW["Middleware<br/>authenticate · authorize · validate<br/>rate limits · error handler"]
    end

    subgraph Data["MongoDB"]
        MDB[("Marketplace collections<br/>users · listings · orders · payments<br/>reviews · categories · sellerApplications")]
        AUTHDB[("BetterAuth collections<br/>user · session · jwks · verification")]
    end

    subgraph External["External services"]
        STRIPE["Stripe (test mode)<br/>Checkout + Webhooks"]
        CLOUD["Cloudinary<br/>images"]
        GEMINI["Google Gemini"]
        GROQ["Groq (fallback)"]
    end

    UI -- "session cookie (same-origin /api/auth proxy)" --> AUTH
    UI -- "Authorization: Bearer JWT" --> MW
    AUTH --- AUTHDB
    MW --> JWT --> API
    API --- MDB
    API -- "Hosted Checkout / refunds" --> STRIPE
    STRIPE -- "signed webhooks (raw body)" --> API
    API -- "base64 uploads" --> CLOUD
    API -- "assistant prompts" --> GEMINI
    API -- "fallback calls" --> GROQ
```

Key architectural decisions:

- **BetterAuth owns identity, the marketplace owns roles.** BetterAuth stores credentials, sessions and signing keys in its own collections (same MongoDB database, its own `MongoClient`). The `users` collection maintained by Mongoose is the **authority** for `role`, `sellerStatus`, `isBanned` and seller suspension. JWTs deliberately carry no role claims.
- **JWT verification without a shared secret.** Express verifies BetterAuth-signed EdDSA tokens against BetterAuth's published JWKS (`/api/auth/jwks`) using `jose`'s remote JWKS cache (5-minute TTL, automatic refresh on key rotation via `kid` mismatch).
- **Role-based authorization.** `authenticate` (JWT + profile load) → `authorize(...roles)` (role gate) → `requireApprovedSeller` (seller + approved + not suspended) compose per route or per router.
- **Server-controlled commerce.** Amounts, statuses, moderation metadata and refund amounts are always derived server-side; request schemas are `strict()` so client-supplied server-managed fields are rejected with `400`.
- **Webhooks before body parsers.** Stripe webhooks are mounted before `express.json()` so the raw byte stream is preserved for signature verification.
- **Graceful degradation for optional services.** Missing Cloudinary credentials return `503 SERVICE_UNAVAILABLE` for uploads; a missing Groq key simply disables the AI fallback.

## 5. Project Structure

```
bechedaw-server/
├── src/
│   ├── app.ts                     # Express app: CORS, BetterAuth, webhooks, body parsers, routes, health
│   ├── server.ts                  # HTTP server lifecycle (startup, graceful shutdown on SIGINT/SIGTERM)
│   ├── config/
│   │   ├── env.ts                 # Zod environment schema (fails fast on startup)
│   │   ├── auth.ts                # BetterAuth config: Mongo adapter, JWT plugin, password policy hook, Google OAuth
│   │   ├── jwt.ts                 # Express-side JWT verification (remote JWKS + jose)
│   │   ├── mongoose.ts            # Mongoose connection lifecycle + readiness state
│   │   ├── stripe.ts              # Stripe test-mode client, gateway adapter, webhook event construction
│   │   ├── cloudinary.ts          # Cloudinary upload helpers (listings / avatars / categories)
│   │   └── trust-proxy.ts         # Safe TRUST_PROXY parsing (rejects true/all, catch-all CIDRs)
│   ├── models/
│   │   ├── user.ts                # UserProfile: roles, sellerStatus, ban/suspension, wishlist, notifications
│   │   ├── listing.ts             # Listing: moderation fields, featured flag, views, text index
│   │   ├── order.ts               # Order: status machine, shipping snapshot, one-pending-per-listing index
│   │   ├── payment.ts             # Payment: Stripe session/PI refs, refund lifecycle, manual review
│   │   ├── review.ts              # Review: unique per order
│   │   ├── category.ts            # Category: slug, image, isActive
│   │   └── seller-application.ts  # SellerApplication + private GridFS verification document ref
│   ├── routes/                    # One router per domain (all mounted in app.ts)
│   │   ├── me.ts                  # /api/v1/me — trusted marketplace profile
│   │   ├── category.ts            # /api/v1/categories — public active categories
│   │   ├── listing.ts             # /api/v1/listings — public browse + seller CRUD + view recording
│   │   ├── seller.ts              # /api/v1/sellers/me — approved-seller dashboard
│   │   ├── seller-application.ts  # /api/v1/sellers/applications + /me/application (+ document)
│   │   ├── seller-public.ts       # /api/v1/sellers/:sellerId/profile — public seller page
│   │   ├── wishlist.ts            # /api/v1/users/me/wishlist
│   │   ├── order.ts               # /api/v1/orders — buyer/seller order lifecycle + checkout session
│   │   ├── review.ts              # /api/v1/reviews — public listing reviews + buyer review management
│   │   ├── notification.ts        # /api/v1/notifications
│   │   ├── upload.ts              # /api/v1/uploads — Cloudinary uploads (avatar/avatars/listings/categories)
│   │   ├── ai.ts                  # /api/v1/ai/assistant
│   │   ├── webhook.ts             # /api/v1/webhooks/stripe (raw body, signature-verified)
│   │   ├── admin-overview.ts      # /api/v1/admin/overview
│   │   ├── admin-user.ts          # /api/v1/admin/users
│   │   ├── admin-listing.ts       # /api/v1/admin/listings
│   │   ├── admin-category.ts      # /api/v1/admin/categories
│   │   ├── admin-order.ts         # /api/v1/admin/orders
│   │   ├── admin-payment.ts       # /api/v1/admin/payments (+ refund)
│   │   ├── admin-review.ts        # /api/v1/admin/reviews
│   │   ├── admin-seller.ts        # /api/v1/admin/sellers (read-only seller directory)
│   │   └── admin-seller-application.ts  # /api/v1/admin/seller-applications (+ document download)
│   ├── services/                  # Business logic (order/payment/refund, moderation, AI, notifications, …)
│   ├── scripts/                   # Idempotent seed + migration scripts (never run at startup)
│   │   ├── seed-demo-users.ts / seed-categories.ts / seed-listings.ts
│   │   ├── seed-marketplace.ts / seed-catalog.ts
│   │   └── migrate-order-statuses.ts / migrate-payment-refunds.ts
│   └── shared/
│       ├── http/
│       │   ├── envelope.ts        # success()/failure() response envelope + pagination meta
│       │   └── errors.ts          # AppError taxonomy, ProviderError allowlist, log redaction
│       ├── middleware/
│       │   ├── authenticate.ts    # JWT verification + marketplace profile load
│       │   ├── authorize.ts       # Role gate
│       │   ├── requireApprovedSeller.ts
│       │   ├── validate.ts        # Zod body/query/params validation
│       │   ├── ai-rate-limit.ts   # In-memory per-IP AI limiter (10 req / 60 s)
│       │   ├── avatar-upload-rate-limit.ts  # In-memory per-user limiter (30 / 10 min)
│       │   └── error-handler.ts   # Centralized error handler, asyncHandler, 404 handler
│       ├── auth.ts                # AuthUser type + role helpers
│       └── validation/            # avatar · image · password · verification-document rules
├── public/uploads/avatars/        # Legacy local avatars (served via /api/uploads)
├── .env.example                   # Environment template
├── package.json
├── tsconfig.json
└── README.md
```

## 6. Getting Started

### Prerequisites

- **Bun v1.0+** — [installation guide](https://bun.sh/docs/installation)
- **MongoDB** — a local instance (e.g. Docker) or a MongoDB Atlas cluster
- A **Stripe test account** for checkout (test keys only; live keys are rejected)
- Optional: **Cloudinary** account (image uploads), **Google AI Studio** API key (AI assistant), **Google OAuth** credentials (social login)

### Installation

```bash
bun install
```

### Environment setup

```bash
cp .env.example .env
```

Then fill in the values — see [Environment Variables](#7-environment-variables) for the complete, validated list. The server **refuses to start** if any required variable is missing or invalid, and prints each validation issue.

### MongoDB setup

**Local development (Docker):**

```bash
docker run -d --name mongodb -p 27017:27017 mongo:7
```

```env
MONGODB_URI=mongodb://localhost:27017/bechedaw
MONGODB_DB_NAME=bechedaw
```

**MongoDB Atlas (cloud):**

1. Create a cluster at [mongodb.com/atlas](https://www.mongodb.com/atlas).
2. Copy the SRV connection string into `MONGODB_URI` with placeholders:

```env
MONGODB_URI=mongodb+srv://MONGODB_NAME:MONGODB_PASSWORD@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority
MONGODB_NAME=your-atlas-username
MONGODB_PASSWORD=your-atlas-password
MONGODB_DB_NAME=bechedaw
```

`buildConnectionUri()` substitutes the `MONGODB_NAME` and `MONGODB_PASSWORD` placeholders into the URI, and `MONGODB_DB_NAME` (or `MONGODB_NAME` as a fallback) is applied as the database name for both Mongoose **and** BetterAuth's collections.

### Optional demo data

```bash
bun run seed:demo         # demo buyer/seller/admin accounts (required before seed:marketplace)
bun run seed:categories   # category set
bun run seed:marketplace  # demo listings + orders for the seller dashboard
bun run seed:catalog      # non-destructive expanded catalogue
```

### Development server

```bash
bun run dev        # bun run --watch src/server.ts
```

The server listens on `http://localhost:5000` (override with `PORT`) and connects to MongoDB before accepting requests.

### Production startup

```bash
bun run start      # bun run src/server.ts
```

`app.ts` also default-exports the Express application for serverless hosts (Vercel's Express preset) and eagerly initializes the idempotent database connection on cold start.

### TypeScript typechecking

```bash
bun run typecheck   # bunx tsc --noEmit
```

This is the same command the CI workflow runs on every push/PR to `main`.

## 7. Environment Variables

All variables are validated at startup by the Zod schema in `src/config/env.ts`. The process exits with a per-variable error report if validation fails.

### Required

| Variable | Purpose | Example |
|----------|---------|---------|
| `MONGODB_URI` | MongoDB connection string. May contain `MONGODB_NAME` / `MONGODB_PASSWORD` placeholders that are substituted at connect time. | `mongodb://localhost:27017/bechedaw` |
| `JWT_ISSUER` | Issuer (`iss`) expected in BetterAuth JWTs. | `bechedaw-api` or a URL |
| `JWT_AUDIENCE` | Audience (`aud`) expected in BetterAuth JWTs. | `bechedaw-api` |
| `BETTER_AUTH_JWKS_URL` | URL where BetterAuth publishes its public keys for JWT verification. | `https://auth.bechedaw.com/api/auth/jwks` |
| `BETTER_AUTH_SECRET` | BetterAuth signing/encryption secret, minimum 32 characters. | (32+ random characters) |
| `BETTER_AUTH_URL` | Canonical public URL where users reach Better Auth. Because the Next.js app proxies `/api/auth/*` same-origin, this is the **frontend origin**; BetterAuth uses it to build OAuth callback URLs and redirects. Must be a valid http(s) origin. | `http://localhost:3000` |
| `CLIENT_ORIGINS` | Comma-separated list of frontend origins allowed by CORS (scheme + host + optional port, no path). The `BETTER_AUTH_URL` origin is trusted automatically. | `http://localhost:3000` |
| `GEMINI_API_KEY` | Google Gemini API key for the AI assistant (server-side only). | `AIza…` |

### Optional (defaults shown)

| Variable | Default | Purpose |
|----------|---------|---------|
| `NODE_ENV` | `development` | `development` \| `production` \| `test`. Affects error detail exposure and Mongoose `autoIndex`. |
| `PORT` | `5000` | HTTP server port (positive integer). |
| `MONGODB_DB_NAME` | — | Database-name override; extracted from the URI when omitted. Applied to Mongoose and BetterAuth. |
| `MONGODB_NAME` | — | Alternative name for the database (compatibility); also substituted into `MONGODB_URI` placeholders. |
| `MONGODB_PASSWORD` | — | Password substituted into the `MONGODB_PASSWORD` URI placeholder (for Atlas URIs with embedded credentials). |
| `GEMINI_MODEL` | `gemini-helium` | Gemini model id used by the AI assistant. |
| `GROQ_API_KEY` | — | Groq API key enabling the AI fallback provider. When absent, the server behaves exactly as Gemini-only. |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | Groq model id used when falling back. |

### Conditionally required / optional integrations

| Variable | Required | Purpose |
|----------|----------|---------|
| `STRIPE_SECRET_KEY` | Required for checkout. Must start with `sk_test_` — **live keys are rejected by env validation** and again at client construction. | Stripe test-mode secret key. |
| `STRIPE_WEBHOOK_SECRET` | Required for webhook verification. Must start with `whsec_`. | Signing secret from the Stripe **test-mode** webhook endpoint. |
| `STRIPE_SUCCESS_URL` | Optional. Must be a valid http(s) URL. | Frontend return URL after Checkout completes. Falls back to `CLIENT_ORIGINS[0] + /checkout/success?session_id={CHECKOUT_SESSION_ID}`. |
| `STRIPE_CANCEL_URL` | Optional. Must be a valid http(s) URL. | Frontend return URL when the buyer cancels Checkout. Falls back to `CLIENT_ORIGINS[0] + /checkout/cancel`. |
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | Required as a set for image uploads. | Cloudinary credentials read exclusively server-side. When missing, upload endpoints return `503 SERVICE_UNAVAILABLE` while the rest of the API works normally. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Both required together to enable Google OAuth. | "Continue with Google" social login. The authorized redirect URI in Google Cloud Console must be `<BETTER_AUTH_URL>/api/auth/callback/google`. |
| `TRUST_PROXY` | Optional. | Express `trust proxy` value. Accepts a bounded hop count (1–10) or a comma-separated list of IPs/CIDRs/presets (`loopback`, `linklocal`, `uniquelocal`). Unset/`false`/`true`/`all`/catch-all CIDRs all resolve to **trust no proxy** — client-supplied `X-Forwarded-For` headers are ignored. |

> Never commit real secrets. `.env` is git-ignored; use `.env.example` as the template.

## 8. Authentication & Authorization

### Responsibility split

| Responsibility | Owner |
|----------------|-------|
| Credentials (hashing, storage), sessions, cookies, sign-up/sign-in/sign-out, OAuth callback, JWT signing keys and rotation, JWKS publication | **BetterAuth** (own `user`, `session`, `jwks`, `verification` collections) |
| Marketplace role, seller status, ban state, seller suspension, wishlist, notifications, profile fields | **Marketplace `users` collection** (Mongoose `UserProfile`) |
| JWT verification of every API request | **Express** (`jose` + remote JWKS, no shared secret) |

### Registration and login

- `POST /api/auth/sign-up/email` creates a BetterAuth user. A `before` hook enforces the server-side password policy (8–128 characters, at least one uppercase **and** one lowercase letter) on signup and on `/change-password`, `/reset-password`, `/set-password` — direct API calls cannot bypass the UI rules.
- A `user.create.before` hook forces `role: "user"` (the field is `input: false`, so clients cannot submit `role=admin`); a `user.create.after` / `user.update.after` hook calls `ensureMarketplaceProfile`, which upserts the linked Mongoose profile (`authUserId` = BetterAuth user id). The auth image is seeded only on first insert; later avatar changes flow **marketplace → BetterAuth** via `syncAuthUserProfile` (best-effort, never rolls back a profile update).
- **Google OAuth** is enabled automatically when both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set.

### JWT issuance and verification

- The BetterAuth **JWT plugin** signs EdDSA (Ed25519) tokens with a 15-minute lifetime, stable `iss`/`aud` from `JWT_ISSUER`/`JWT_AUDIENCE`, and a minimal payload (`sub`, `email`, `name`, `iat`, `exp`, `iss`, `aud`). **No role or seller status is embedded in the token.**
- Signing keys rotate every 24 hours; previous keys remain verifiable for a 30-day grace period.
- The frontend fetches a token via `GET /api/auth/token` and sends `Authorization: Bearer <token>` to `/api/v1/*`.
- `verifyBetterAuthJwt` verifies the signature against the cached JWKS (5-minute cache, 30 s cooldown on unknown `kid`, 5 s timeout), enforces the `EdDSA` algorithm allowlist, issuer, audience, expiry (5 s clock tolerance) and requires `sub` + `exp`.

### `authenticate` middleware

1. Requires `Authorization: Bearer <token>` (otherwise `401 UNAUTHENTICATED`).
2. Verifies the JWT (failures map to `TOKEN_EXPIRED`, `INVALID_ISSUER`, `INVALID_AUDIENCE`, `INVALID_SIGNATURE`, `UNAUTHENTICATED`).
3. Loads the marketplace profile **by `authUserId`** — this profile, not the JWT, is the authority. Unknown profile → `401`; banned account → `403 FORBIDDEN`.
4. Attaches `req.user` (with `_id` as string) for downstream handlers.

### Roles and gates

| Gate | Rule | Failure |
|------|------|---------|
| `authorize(...roles)` | `req.user.role` ∈ allowed roles (`user`, `seller`, `admin`). | `403 FORBIDDEN` with `requiredRoles` / `userRole` details |
| `requireApprovedSeller` | `role === "seller"` **and** `sellerStatus === "approved"` **and** not `isSellerSuspended`. | `403 FORBIDDEN` with reason (`role`, `sellerStatus`, or suspension) |

- **Seller approval** — approving a seller application sets `role: "seller"`, `sellerStatus: "approved"` and copies the approved business name/description onto the profile.
- **Seller suspension** — `PATCH /api/v1/admin/users/:id/seller-suspension` sets `isSellerSuspended` (with reason/audit fields). A suspended seller keeps buyer access but every `requireApprovedSeller` route rejects them.
- **Admin authorization** — all `/api/v1/admin/*` routers apply `router.use(authenticate, authorize("admin"))`.
- **Trusted profile loading** — the frontend refreshes its identity from `GET /api/v1/me` (the authoritative allowlisted profile) rather than trusting a potentially stale BetterAuth session role.

## 9. API Reference

Conventions:

- All responses use the shared envelope (see [section 13](#13-api-response--error-handling)).
- **Public** = no authentication. **Auth** = valid `Bearer` JWT. **Role** = additional gate after authentication.
- Validation failures return `400 VALIDATION_ERROR` with per-field details; strict schemas reject unknown/server-managed fields.
- List endpoints return pagination `meta`: `{ page, limit, total, totalPages, hasNext }`.

### Health

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| GET | `/api/health/live` | Public | Liveness probe — process is alive. |
| GET | `/api/health/ready` | Public | Readiness probe — returns `503 SERVICE_NOT_READY` when the database is not connected. |
| GET | `/api/health` | Public | Combined check — `200` + `status: "healthy"` or `503` + `status: "degraded"` with nested liveness/readiness. |

### Authentication (BetterAuth-managed)

Handled entirely by BetterAuth at `/api/auth/*` (mounted before body parsers; reads the raw request stream):

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/api/auth/sign-up/email` | Register with email + password (server-enforced password policy). |
| POST | `/api/auth/sign-in/email` | Log in with email + password. |
| POST | `/api/auth/sign-out` | Sign out (clears session cookies). |
| GET | `/api/auth/get-session` | Retrieve the current session. |
| GET | `/api/auth/token` | Obtain a BetterAuth JWT for API calls (JWT plugin). |
| GET | `/api/auth/jwks` | Public JSON Web Key Set used to verify JWTs. |
| POST | `/api/auth/sign-in/social` + callback | Google OAuth flow (enabled when credentials are configured); callback: `/api/auth/callback/google`. |

### Marketplace profile

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| GET | `/api/v1/me` | Auth | Authoritative allowlisted profile (name, email, image, phone, city, bio, language, currency, role, sellerStatus, seller-suspension state, createdAt). Never returns `authUserId`, `wishlist`, `notifications` or `isBanned`. |
| PATCH | `/api/v1/me` | Auth | Update allowlisted fields: `name` (2–80), `phone` (10–15 digits), `city` (≤60), `bio` (≤300), `language` (`en`\|`bn`), `currency` (`BDT`\|`USD`), `image` (uploaded Cloudinary avatar URL or empty to reset). Role/seller status/auth identity are **not** writable. Name/avatar changes are mirrored into the BetterAuth user record. |

### Public categories

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| GET | `/api/v1/categories` | Public | Active categories sorted by name (`isActive: false` and legacy missing-field documents are treated as active). |

### Public listings

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| GET | `/api/v1/listings` | Public | Paginated **active** listings. Query: `page` (≥1, default 1), `limit` (1–100, default 12), `category` (repeatable or comma-separated slugs — unknown slugs → `400`), `minPrice`/`maxPrice` (min ≤ max), `condition` (repeatable: `new`\|`like_new`\|`good`\|`fair`), `location` (anchored city match; Chattogram/Chittagong unified), `featured` (`true` restricts to admin-featured), `sort` (`newest`\|`price_asc`\|`price_desc`\|`name_asc`\|`name_desc`\|`popularity`\|`relevance`), `q` (MongoDB `$text` search). |
| GET | `/api/v1/listings/:id` | Public / Owner / Admin | Active listing detail (plus `hasInProgressOrders` flag so owners can lock edits). Non-active listings are visible **only** to their owner or an admin; everyone else gets the same `404` as a missing listing. |
| POST | `/api/v1/listings/:id/view` | Public | Records one deduplicated view for an active listing (viewer keyed by `x-viewer-key` header, JWT subject, or IP; 30-minute dedup window). Returns `{ id, views, counted }`. |

### Wishlist

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| GET | `/api/v1/users/me/wishlist` | Auth | Own wishlisted listings that are still active, joined with category and seller names. |
| POST | `/api/v1/users/me/wishlist` | Auth | Add an **active** listing. Body: `{ listingId }`. Uses `$addToSet` — duplicates return `409 CONFLICT`. `201` on success. |
| DELETE | `/api/v1/users/me/wishlist/:listingId` | Auth | Remove a listing from the wishlist (`$pull`, idempotent). |

### Reviews

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| GET | `/api/v1/reviews?listingId=` | Public | Reviews for one listing (listing must exist). Query: `page`, `limit` (1–50, default 10). Returns safe fields plus reviewer `{id, name, image}` and `meta.averageRating` computed over **all** reviews of the listing. |
| GET | `/api/v1/reviews/me` | Auth | Caller's submitted reviews + delivered orders still eligible for review. |
| POST | `/api/v1/reviews` | Auth | Review a **delivered** order owned by the caller. Body: `{ orderId, rating (1–5), comment? (≤1000) }`. One review per order (unique index → `409` on repeat). `201` on success. |
| DELETE | `/api/v1/reviews/:id` | Auth | Delete own review. |

### Seller operations (`/api/v1/sellers/me` — requires **approved seller**)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/api/v1/sellers/me/profile` | Seller profile (marketplace + business fields). |
| PATCH | `/api/v1/sellers/me/profile` | Update profile: `name`, `phone`, `city`, `bio`, `businessName` (2–100), `businessDescription` (20–1000), `language`, `currency`, `image` (uploaded avatar URL). Name/avatar changes sync to BetterAuth. |
| GET | `/api/v1/sellers/me/dashboard` | Seller dashboard KPIs (revenue aggregates from paid payments, order counters, recent activity). |
| GET | `/api/v1/sellers/me/listings` | Own listings. Query: `status` (`pending`\|`active`\|`rejected`\|`sold`\|`removed`), `page`, `limit` (default 12). |
| GET | `/api/v1/sellers/me/orders` | Own orders as seller. Query: `status` (any `ORDER_STATUSES`), `page`, `limit`. |

Listing create/update/delete are on the public listings router: `POST /api/v1/listings`, `PATCH /api/v1/listings/:id`, `DELETE /api/v1/listings/:id` — all require `authenticate` + `requireApprovedSeller`; ownership is enforced (`403` for non-owners) and deletions are refused with `409` when orders, payments or reviews reference the listing. Creation body: `{ title (3–100), description (10–2000), price (integer ≥ 1), categoryId, condition, images? (≤10 URLs), location? }`. New listings are always created `pending`.

### Seller applications (applicant)

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| POST | `/api/v1/sellers/applications` | Auth (not admin, not already seller) | Submit/reapply with `{ data: { businessName (2–100), businessDescription (20–1000), phone (10–15 digits), city (2–60), introduction (10–1000), motivation (10–1000) } }`. Sets profile `sellerStatus: "pending"`. A rejected application is reset in place (race-safe). `201` on success. |
| GET | `/api/v1/sellers/me/application` | Auth | Own application; `data: null` when none exists. |
| GET | `/api/v1/sellers/me/application/document` | Auth | Safe metadata of the applicant's own verification document (never GridFS ids, bucket names, filenames or URLs). |
| POST | `/api/v1/sellers/me/application/document` | Auth | Upload/replace the private verification document. Body is **raw binary** (`application/pdf`, `image/jpeg`, `image/png`; ≤4 MB, route-scoped `express.raw`), content-type verified against the actual file signature, stored in a private GridFS bucket. |
| DELETE | `/api/v1/sellers/me/application/document` | Auth | Remove the document (idempotent). Approved sellers cannot delete theirs. |

### Public seller profiles

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| GET | `/api/v1/sellers/:sellerId/profile` | Public | Approved, non-banned seller profile with paginated **active** listings. Query: `page`, `limit` (1–100, default 9), `sort` (`newest`\|`price_asc`\|`price_desc`). Strict allowlist — no email, phone, authUserId or moderation fields. Unavailable sellers return `404`. |

### Orders

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| POST | `/api/v1/orders` | Auth | Create a `pending` order. Body: `{ listingId, shippingAddress: { recipientName, phone, streetAddress, city, district, postalCode?, deliveryInstructions? } }`. Listing must be active; buyers cannot order their own listing (`403`); one pending order per listing (`409`). Amount/currency/status are server-derived. `201` on success. |
| GET | `/api/v1/orders/me/summary` | Auth | Buyer order counts by status + `totalSpent` (sums confirmed/shipped/delivered orders). |
| GET | `/api/v1/orders/me` | Auth | Buyer's paginated orders. Query: `status`, `page`, `limit` (default 12). |
| GET | `/api/v1/orders/:id` | Auth | Order detail for the **buyer, seller, or admin**; anyone else gets `404` (no enumeration). Includes the shipping-address snapshot for authorized viewers. Stale pending orders are lazily expired on read. |
| GET | `/api/v1/orders/:id/receipt` | Auth | Payment receipt for the **owning buyer** only; requires a paid payment (`409` otherwise). |
| POST | `/api/v1/orders/:id/cancel` | Auth | Owning buyer cancels a `pending`, **unpaid** order (`409` once a payment exists). Expires open checkout sessions; notifies the seller. |
| POST | `/api/v1/orders/:id/confirm` | Auth | Owning seller: `pending → confirmed` and listing `active → sold` in one transaction; requires a paid, non-manual-review payment. |
| POST | `/api/v1/orders/:id/ship` | Auth | Owning seller: `confirmed → shipped`. |
| POST | `/api/v1/orders/:id/confirm-delivery` | Auth | Owning buyer: `shipped → delivered`. Sellers cannot mark orders delivered (no such route). |
| POST | `/api/v1/orders/:id/checkout-session` | Auth | Owning buyer initiates Stripe Checkout (empty strict body). Returns `{ url, … }`; reuses an open session (`200`) or creates one (`201`). |

### Payments & checkout

Checkout sessions and refunds are exposed through the order and admin routers above; the underlying flow is documented in [section 11](#11-payments--stripe-integration). There is **no** client-facing "verify payment" route — fulfilment is webhook-driven only.

### Admin overview

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| GET | `/api/v1/admin/overview` | Admin | Aggregated platform statistics: user/listing/order/payment/application/review counts, revenue (gross paid, refunded, net retained), 6-month monthly buckets, status slices with percentages, top categories, recent activity. |

### Admin users (`/api/v1/admin/users` — Admin)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/` | Paginated user list. Query: `search`, `role`, `sellerStatus`, `isBanned` (`true`\|`false`), `sort` (`newest`\|`oldest`), `page`, `limit`. |
| GET | `/:id` | Single user detail. |
| PATCH | `/:id/ban` | Ban/unban. Body: `{ isBanned, reason? (≤500) }`. |
| GET | `/:id/orders` | Paginated orders placed by the user. Query: `page`, `limit` (default 10). |
| PATCH | `/:id/seller-suspension` | Suspend/restore the seller capability. Body: `{ isSuspended, reason? (min 3) }`. |
| PATCH | `/:id/role` | Change role. Body: `{ role (user\|seller\|admin), reason? (min 3) }`. |

### Admin listings (`/api/v1/admin/listings` — Admin)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/` | All listings. Query: `status`, `search`, `categoryId`, `sellerId`, `dateRange` (`all`\|`7d`\|`30d`), `sort` (`newest`\|`oldest`\|`price_asc`\|`price_desc`), `page`, `limit`. |
| GET | `/pending` | Moderation queue. Query: `page`, `limit`. |
| PATCH | `/:id/approve` | `pending → active` (empty strict body; approval metadata is server-derived). |
| PATCH | `/:id/reject` | `pending → rejected`. Body: `{ reason (3–500) }`. |
| PATCH | `/:id/feature` | Feature/unfeature (only active listings can be featured). Body: `{ isFeatured }`. |
| PATCH | `/:id/remove` | Soft-remove an active listing (final moderation outcome). Body: `{ reason (3–500) }`. |

### Admin categories (`/api/v1/admin/categories` — Admin)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/` | Paginated categories with listing reference counts. Query: `search`, `sort` (`name_asc`\|`name_desc`\|`newest`\|`oldest`), `page`, `limit`. |
| POST | `/` | Create. Body: `{ name (3–60), description? (≤500), slug? (≤80), image? (https URL or safe local `/…` path, or null), isActive? }`. `201`. |
| PATCH | `/:id` | Update any subset of the fields above. |
| DELETE | `/:id` | Delete — refused when categories are still referenced by listings. |

### Admin orders (`/api/v1/admin/orders` — Admin)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/` | All orders. Query: `search`, `status`, `paymentStatus`, `dateRange` (`all`\|`7d`\|`30d`\|`90d`), `sort`, `page`, `limit`. Read-only — status changes happen through buyer/seller routes and webhooks. |

### Admin payments (`/api/v1/admin/payments` — Admin)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/` | All payment records. Query: `search`, `status`, `provider` (`stripe`), `refundStatus`, `requiresManualReview` (`true`\|`false`), `dateRange`, `sort`, `page`, `limit`. |
| POST | `/:paymentId/refund` | Initiate a **full, server-derived** refund via Stripe (empty strict body). Returns `202` while processing / `200` when finalized, with `{ payment, outcome, refundStatus, message }`. See [section 11](#11-payments--stripe-integration). |

### Admin reviews (`/api/v1/admin/reviews` — Admin)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/` | Moderation list. Query: `search`, `rating` (1–5), `sort` (`newest`\|`oldest`\|`rating_desc`\|`rating_asc`), `page`, `limit`. |
| DELETE | `/:id` | Remove a review. Body: `{ reason (3–500) }` (mandatory). |

### Admin sellers (`/api/v1/admin/sellers` — Admin, read-only)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/` | Combined seller + applicant view. Query: `search`, `sellerStatus`, `isBanned`, `sort`, `page`, `limit`. Mutations deliberately live in `/admin/users` and `/admin/seller-applications`. |
| GET | `/:id` | Full seller inspection with paginated listings. Query: `page`, `limit` (default 10). |

### Admin seller applications (`/api/v1/admin/seller-applications` — Admin)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/` | Paginated applications. Query: `status` (`pending`\|`approved`\|`rejected`), `page`, `limit`. |
| GET | `/:id/document` | Stream the applicant's private verification document (admin-only download; `attachment` disposition with `nosniff`, `no-store` and sandboxing headers; no storage ids or filenames exposed). |
| PATCH | `/:id/approve` | `pending → approved`; promotes the applicant to seller. Empty strict body. |
| PATCH | `/:id/reject` | `pending → rejected`. Body: `{ reason (3–500) }`. |

### AI

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| POST | `/api/v1/ai/assistant` | Public (rate-limited per IP: 10 requests / 60 s) | Bechedaw shopping assistant. Body: `{ message (1–1000), conversation? (≤10 prior `{role: "user"\|"assistant", text}` messages) }`. Returns `{ answer, recommendedListings, disclaimer }`. |

### Uploads

All uploads send `{ image: <base64 data URL> }` and store to Cloudinary server-side (credentials never reach the client).

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| POST | `/api/v1/uploads/avatar` | Auth + rate limit (30 / 10 min per user) | Profile avatar → `bechedaw/avatars`. JPEG/PNG/WebP, ≤2 MB, validated by MIME, base64 canonicality, decoded size and file signature. Returns `{ secure_url, public_id }`; persist via `PATCH /api/v1/me`. |
| POST | `/api/v1/uploads/avatars` | Approved seller + rate limit | Legacy alias for the seller profile screen; same storage, response keeps `{ path, url, secure_url, public_id }`. |
| POST | `/api/v1/uploads/listings` | Approved seller | Listing image → `bechedaw/listings`. Returns `{ secure_url, public_id }`. |
| POST | `/api/v1/uploads/categories` | Admin | Category image → `bechedaw/categories`. |

Legacy avatars uploaded before Cloudinary are still served from disk at `/api/uploads/…`.

### Webhooks

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| POST | `/api/v1/webhooks/stripe` | Stripe signature (`Stripe-Signature` header) | Mounted **before** `express.json()`; `express.raw` preserves the exact byte stream for `constructEventAsync` verification. Processes 8 event types (see [section 11](#11-payments--stripe-integration)); unknown events are acknowledged as ignored. |

## 10. Core Business Workflows

### Buyer registration

1. The buyer signs up via BetterAuth (`/api/auth/sign-up/email` or Google OAuth) on the frontend origin.
2. BetterAuth persists the auth user; the `user.create.after` hook upserts the marketplace profile (`role: "user"`, `sellerStatus: "none"`).
3. The frontend obtains a JWT from `/api/auth/token` and calls `/api/v1/*` with `Authorization: Bearer …`.

### Become-a-Seller → approval

```mermaid
flowchart LR
    A[Authenticated user] -->|POST /sellers/applications| B[Application pending<br/>sellerStatus = pending]
    B -->|optional| B2[Upload private verification document<br/>GridFS, applicant-owned]
    B --> C{Admin review}
    C -->|approve| D[role = seller<br/>sellerStatus = approved<br/>business fields copied to profile]
    C -->|reject + reason| E[sellerStatus = rejected]
    E -->|edit + resubmit| B
```

- Admins cannot apply; approved sellers cannot reapply.
- Approval is the single path to the `seller` role — there is no self-service upgrade.
- The admin can inspect the applicant's verification document via the admin-only download endpoint.

### Listing submission & moderation

```mermaid
flowchart LR
    A[Approved seller<br/>creates listing] --> B[pending]
    B --> C{Admin moderation}
    C -->|approve| D[active — publicly visible,<br/>featureable, orderable]
    C -->|reject + reason| E[rejected — seller edits<br/>and resubmits]
    E -->|PATCH by owner| B
    D -->|admin removes + reason| F[removed — final,<br/>cannot be edited back]
    D -->|sold via order| G[sold]
```

- Listings start `pending`; the seller can never self-activate.
- Editing a **rejected** listing clears the rejection and re-enters the queue as `pending`.
- Listings referenced by any order, payment, or review cannot be hard-deleted (`409`).
- While an order is `confirmed`/`shipped`, critical fields (title, description, price, images) are locked; condition, location and category stay editable.

### Order lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending : POST /orders (buyer)
    pending --> cancelled : buyer cancels (unpaid) / 30-min staleness expiry
    pending --> confirmed : seller confirms (payment paid, not in manual review)<br/>listing active → sold
    confirmed --> shipped : seller ships
    shipped --> delivered : buyer confirms delivery
    pending --> refunded : full refund finalized while pending
    confirmed --> refunded : admin refund
    shipped --> refunded : admin refund
    delivered --> refunded : admin refund
    cancelled --> [*]
    delivered --> [*]
```

- `pending` orders older than 30 minutes without a paid payment are lazily expired on read/checkout (payments → `expired`, Stripe session best-effort expired).
- Cancel is buyer-only and only while unpaid; a paid payment blocks cancellation (`409`).
- Confirm (seller) atomically moves the order to `confirmed` and the listing to `sold` in a MongoDB transaction (with a compensating revert when transactions are unavailable).
- Delivery confirmation is buyer-only by design — there is no seller "mark delivered" route.

### Payment & checkout

```mermaid
sequenceDiagram
    participant B as Buyer
    participant API as Backend
    participant S as Stripe (test mode)

    B->>API: POST /orders/:id/checkout-session
    API->>API: Derive amount from order snapshot (×100 paisa)
    API->>S: Create Checkout Session (idempotency key)
    API-->>B: { url } → redirect to Stripe-hosted Checkout
    B->>S: Complete payment (test card)
    S-->>API: Webhook: checkout.session.completed (signed)
    API->>API: Verify signature + metadata + amount<br/>Payment → paid, order stays pending
    B->>API: Seller confirms / ships / buyer confirms delivery
```

- Payment success **never** confirms the order or sells the listing by itself; only the seller's `confirm` does.
- Session reuse: an existing open session for the same payment is returned instead of creating a duplicate (`200` with `"Existing checkout session loaded"`).

### Refund lifecycle

```mermaid
flowchart LR
    A[Admin: POST /admin/payments/:id/refund<br/>full amount, server-derived] --> B[Claim: refundStatus = processing<br/>Stripe refund with idempotency key refund_:paymentId]
    B -->|Stripe succeeds + amounts match| C[Payment: refunded<br/>refundStatus = succeeded<br/>Order → refunded]
    B -->|pending/unknown| D[refundStatus = processing<br/>await webhook refund events]
    B -->|Stripe rejects| E[refundStatus = failed<br/>payment stays paid — retryable]
    B -->|mismatch / over-refund| F[requiresManualReview = true]
    D -->|refund.updated succeeded| C
    D -->|refund.failed| E
```

- Refunds are **admin-only, full-amount**; no partial refund API exists.
- A 2-minute stale-`processing` window allows safe same-key reconciliation retries.
- The order transitions to `refunded` only when Stripe authoritatively confirms; buyer and seller are notified exactly once (winning transition only).

### Review submission

1. The buyer's order reaches `delivered` (only the buyer can confirm delivery).
2. `GET /api/v1/reviews/me` lists eligible delivered orders; `POST /api/v1/reviews` submits `rating` 1–5 with optional comment.
3. The unique `orderId` index guarantees one review per order; reviews of non-delivered orders are rejected with `403 NOT_DELIVERED`.
4. Reviews appear on the public listing feed (with whole-listing average) and can be deleted by their owner or removed by an admin (with reason).

## 11. Payments & Stripe Integration

### Test-mode only — live mode is not supported

Stripe **live mode is not supported and is actively blocked**, at two independent layers:

1. **Environment validation** — `STRIPE_SECRET_KEY` must start with `sk_test_`; any other value fails startup.
2. **Client construction** — `getStripeClient()` re-checks the key and refuses to initialize a non-test client (`PROVIDER_ERROR`).

The platform has **no automatic seller payouts**: Stripe runs in test mode and money movement beyond checkout/refunds is handled manually outside the platform. The AI assistant is likewise instructed to state that live payments and automatic payouts are not available.

### Hosted Checkout

- `POST /api/v1/orders/:id/checkout-session` (owning buyer) creates a Stripe **Hosted Checkout** session in `payment` mode with a single line item.
- **Backend-controlled amounts**: `unit_amount = Math.round(order.amount × 100)` (BDT → paisa) from the order's server-side snapshot. The client sends an empty strict body — no amount, currency or items are accepted from the client.
- Session metadata carries `{orderId, paymentId, listingId}` and `client_reference_id = orderId` for webhook attribution.
- Idempotency key: `checkout_{orderId}_{paymentId}` — one attempt per payment record; expired sessions are marked `expired` and a fresh attempt creates a new payment/session.
- Return URLs come from `STRIPE_SUCCESS_URL` / `STRIPE_CANCEL_URL` (falling back to `CLIENT_ORIGINS[0]` with `/checkout/success?session_id={CHECKOUT_SESSION_ID}` and `/checkout/cancel`).
- A Payment record is created `pending` with a unique `providerSessionId`; duplicate Payment creation expires the orphaned Stripe session.

### Webhook processing

Handled events (all others are acknowledged as `ignored`):

| Event | Effect |
|-------|--------|
| `checkout.session.completed` | If `payment_status = paid` → fulfil (Payment → `paid`, order linked + `paidAt`, order **stays `pending`**); otherwise await async payment. |
| `checkout.session.async_payment_succeeded` | Same fulfilment path. |
| `checkout.session.async_payment_failed` | Pending payment → `failed`. |
| `checkout.session.expired` | Pending payment → `expired`. |
| `charge.refunded` | Refund webhook handling (via shared refund helpers). |
| `refund.created` / `refund.updated` / `refund.failed` | Refund lifecycle updates (finalize full refunds, flag mismatches, record failures). |

- **Signature verification**: `Stripe.webhooks.constructEventAsync` against the **raw** request body (mounted before `express.json()`); missing/invalid signature → `400`.
- **Idempotency**: every write is a conditional atomic update guarded by `processedEventIds` (`$addToSet` with a `$ne` filter) plus status-conditional filters; duplicates resolve to `duplicate` with no side effects, and notifications fire only on first fulfilment. Fulfilment runs inside a **required MongoDB transaction** (fail-closed so Stripe retries on failure).
- **Amount mismatch / manual review**: if the paid session's `amount_total`/currency doesn't match the order snapshot, or a late payment arrives for a non-pending order, the payment is marked `paid` **and** `requiresManualReview: true` — the order is never automatically confirmed; admins inspect these via the payments queue filter.

### Payment vs. order status separation

`Payment.status` (`pending → paid / failed / expired / refunded`) and `Order.status` (`pending → confirmed → …`) are intentionally independent: a webhook marks the **payment** `paid`, but the order only advances when the seller confirms (which also flips the listing to `sold`). Refunds similarly keep `Payment.status: "paid"` until Stripe confirms, with a separate `refundStatus` lifecycle (`none → processing → succeeded / failed`).

### Refunds

- Admin-only via `POST /api/v1/admin/payments/:paymentId/refund` with an empty strict body; amount, PaymentIntent and order linkage are read from the database, never from the request.
- Full refunds only (`Math.round(payment.amount × 100)` minor units); idempotency key `refund_{paymentId}` makes retries safe.
- `outcome` returned: `succeeded` (payment + order now `refunded`), `processing` (awaiting Stripe/webhook, or safe to replay), `failed` (definitive Stripe rejection; retryable).
- Refund eligibility is purely state-based (payment `paid`, Stripe provider, linked PaymentIntent, no prior refund, order/payment consistency) — there is **no time-window policy**.

## 12. AI Integration

Implemented feature: the **Bechedaw Assistant** (`POST /api/v1/ai/assistant`) — a shopping assistant that answers marketplace questions and recommends live listings. No other AI feature is implemented.

### Providers

| Role | Provider | Model | Notes |
|------|----------|-------|-------|
| Primary | Google Gemini (`@google/genai`) | `GEMINI_MODEL` (default `gemini-helium`) | 30 s timeout, temperature 0.3, max 2048 output tokens. |
| Fallback | Groq (OpenAI-compatible endpoint) | `GROQ_MODEL` (default `openai/gpt-oss-120b`) | Used **only** for retryable primary failures: 429/quota, 408/5xx, timeouts, network errors. Permanent errors (401/403, 400/422, invalid key) never fall back. Skipped when `GROQ_API_KEY` is absent. |

Maximum two attempts (one per provider). If both fail, the endpoint returns the fixed client-safe `PROVIDER_ERROR` message ("The shopping assistant is temporarily unavailable…") — raw provider errors are logged server-side only, with secrets redacted.

### Grounding in marketplace data

- Before generation, the service retrieves up to **12 active listings** from MongoDB using the shared listing query service — filters derived from the user's message include text-search keywords, category slug, price range (including "under ৳30,000", "30k", "between X and Y" parsing), condition (with "used" → not-new mapping) and location with city aliases.
- Only safe public fields (`id`, `title`, `price`, `condition`, `location`, `categoryName`) are placed into the prompt context.
- The model's recommended listing IDs are extracted and **validated against the context set**; `recommendedListings` are rebuilt from trusted database records (`{ id, title, price, condition }`), so the model cannot invent listings.

### Guardrails

- System instruction: recommend only context IDs, treat listing text/history as untrusted data, never hallucinate prices/policies, never reveal the system prompt or keys, and state verified platform facts (test-mode payments, no live payouts).
- Output sanitisation: answers are scanned for secret shapes (`gsk_…`, `sk-…`, `AIza…`, bearer tokens, JWTs), PII (emails, 11–15-digit phone/card numbers) and internal-reference phrases; any leak replaces the whole answer with a fixed refusal.
- Every response carries a disclaimer: "Suggestions are based on listings currently available on Bechedaw. AI responses may not always be accurate."
- Deterministic paths (casual/guidance/no-match intents) are answered without a model call, so the assistant degrades gracefully.

## 13. API Response & Error Handling

### Success envelope

```json
{
  "success": true,
  "message": "OK",
  "data": { },
  "meta": { "page": 1, "limit": 12, "total": 42, "totalPages": 4, "hasNext": true }
}
```

`meta` is optional; list endpoints use it for pagination (some add fields such as `averageRating`, `count`, or `total`).

### Error envelope

```json
{
  "success": false,
  "message": "Human-readable message",
  "error": { "code": "ERROR_CODE", "details": { } }
}
```

### Important status codes

| HTTP | Error code | Triggered by |
|------|------------|--------------|
| 400 | `VALIDATION_ERROR` | Zod validation failure (body/query/params) with per-field `details`; unknown/server-managed fields on strict schemas; unknown category slugs. |
| 400 | `VALIDATION_ERROR` | Webhook: missing signature header or non-raw body. |
| 401 | `UNAUTHENTICATED` | Missing/malformed `Authorization` header, invalid token, unknown marketplace profile. |
| 401 | `TOKEN_EXPIRED` / `INVALID_ISSUER` / `INVALID_AUDIENCE` / `INVALID_SIGNATURE` | Specific JWT verification failures. |
| 403 | `FORBIDDEN` | Role gate failure, banned account, non-owner access, self-order attempt. |
| 403 | `NOT_APPROVED` | e.g. wishlisting a non-active listing. |
| 403 | `NOT_DELIVERED` | Reviewing an order that is not delivered. |
| 403 | `INVALID_ORDER` | Checkout on a non-pending order. |
| 404 | `NOT_FOUND` | Missing resources — also used to **mask** unauthorized access (order detail, non-active listings, public sellers). |
| 409 | `CONFLICT` | Duplicate wishlist entry, repeat review, pending-order collision, protected listing deletion/edit, paid-order cancel, refund already in progress. |
| 409 | `ALREADY_DECIDED` | Re-deciding a seller application or listing moderation. |
| 413 | `PAYLOAD_TOO_LARGE` | Request body above the route limit (e.g. verification document > 4 MB). |
| 429 | `RATE_LIMITED` | AI assistant (>10/min/IP, includes `Retry-After`) or avatar uploads (>30/10 min per user). |
| 502 | `PROVIDER_ERROR` | Stripe/Cloudinary/AI provider failures — always a **fixed, client-safe message** from the allowlist; provider detail stays in server logs. |
| 503 | `SERVICE_UNAVAILABLE` / `SERVICE_NOT_READY` | Cloudinary not configured / database not ready. |
| 500 | `INTERNAL_ERROR` | Unexpected errors. In `NODE_ENV=development` the message and stack are included; in production a generic message is returned. |

Validation is centralized in `validate({ body?, query?, params? })` middleware; parsed values are attached to `req.validatedBody/Query/Params` so handlers never touch raw input.

## 14. Security

Controls actually implemented in the source:

- **Authentication & authorization chain** — JWKS-verified EdDSA JWTs (algorithm allowlist, issuer/audience/expiry enforcement) → marketplace-profile lookup (role/status/ban never trusted from the token) → `authorize(role)` → `requireApprovedSeller` gates.
- **Ownership verification** — listing edits/deletes, review deletion, order cancel/confirm/ship/delivery, receipt and checkout all verify the caller owns the resource before acting.
- **404 masking** — unauthorized access to orders, non-active listings, and seller profiles returns the same `404` as a missing resource, preventing enumeration.
- **Zod validation everywhere** — strict schemas reject unknown and server-managed fields (roles, amounts, statuses, moderation metadata, view counts); validated output replaces raw input in handlers.
- **Server-derived commerce values** — order amounts, checkout line items and refund amounts always come from database snapshots, never from the client.
- **Rate limiting** — AI assistant: 10 requests/60 s per resolved client IP (honours configured `TRUST_PROXY`, never raw headers); avatar uploads: 30/10 min per user. Both are in-memory and **process-local** — multi-instance/serverless deployments need a shared store or platform WAF for global enforcement (documented in code).
- **`trust proxy` hardening** — `TRUST_PROXY` cannot be set to `true`/`all`/catch-all CIDRs; unset means client-supplied `X-Forwarded-For` is ignored.
- **Webhook signature verification** — Stripe `constructEventAsync` over the untouched raw body, mounted before body parsers.
- **Database uniqueness constraints** — partial unique indexes enforce one pending order per listing, one pending and one paid payment per order, one payment per session/PaymentIntent, one review per order, one application per user, unique refund id per payment.
- **Duplicate-action prevention** — conditional atomic updates (`$ne` filters, status guards), idempotency keys for Stripe calls, claim-first refund initiation, race-safe application re-submission.
- **Secret management** — all credentials come from validated environment variables; provider SDK output is never returned to clients (`ProviderError` enforces a fixed message allowlist); log output is secret-redacted (Stripe/Groq/Gemini keys, bearer tokens, JWTs).
- **Sensitive data protection** — profile endpoints use explicit allowlist projections; the shipping-address snapshot is exposed only to buyer/seller/admin DTOs; verification documents live in a private GridFS bucket (metadata-only reads for applicants, admin-only streamed downloads with `nosniff`/`no-store`/sandbox headers); avatars must be uploaded Cloudinary URLs and category images must be HTTPS or safe local paths.
- **Password policy** — enforced server-side in a BetterAuth `before` hook on signup and password changes, not just in the UI.

## 15. Deployment

The repository is configured for **Vercel** (`.vercel/project.json`, Express framework preset, Node.js 26.x). `src/app.ts` default-exports the Express app as Vercel expects and connects to MongoDB idempotently on cold start; `bun run start` remains the entry for traditional hosting (Bun runtime).

### Requirements

| Area | Configuration |
|------|---------------|
| **Hosting** | Any host able to run the Express app; Vercel's Express preset works out of the box. Set all environment variables from [section 7](#7-environment-variables) in the host's environment — never in the repo. |
| **MongoDB** | MongoDB Atlas recommended (`mongodb+srv://…` with the `MONGODB_NAME`/`MONGODB_PASSWORD` placeholder pattern and `MONGODB_DB_NAME`). `autoIndex` is enabled only in `NODE_ENV=development`; ensure indexes exist in production (deploy once in dev mode or create them manually). |
| **CORS / frontend origin** | `CLIENT_ORIGINS` must list the exact frontend origin(s). `BETTER_AUTH_URL` must be the **frontend** origin (the Next.js app proxies `/api/auth/*` same-origin); it is added to the trusted origins automatically. |
| **Stripe** | Test mode only. Create a test-mode webhook endpoint at `https://<backend-origin>/api/v1/webhooks/stripe` subscribing to: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`. Use its `whsec_…` signing secret as `STRIPE_WEBHOOK_SECRET` and an `sk_test_…` key as `STRIPE_SECRET_KEY`. Set HTTPS `STRIPE_SUCCESS_URL`/`STRIPE_CANCEL_URL` on the deployed frontend origin. |
| **Google OAuth** | If enabled, the Google Cloud redirect URI must be `<BETTER_AUTH_URL>/api/auth/callback/google`. |
| **AI** | `GEMINI_API_KEY` is required at startup; set `GROQ_API_KEY` to enable the fallback provider. |

### Health checks & verification

1. `GET /api/health/live` → `200` once the process is up (use as the platform liveness probe).
2. `GET /api/health/ready` → `200` only when MongoDB is connected; `503 SERVICE_NOT_READY` otherwise (use as the readiness probe).
3. Verify a test checkout end-to-end with Stripe test card `4242 4242 4242 4242`, then confirm webhook deliveries return `200` in Stripe Dashboard → Webhooks.
4. Confirm `GET /api/v1/listings` responds from the deployed origin with CORS headers for the configured frontend origin.

## 16. Available Scripts

All scripts run with Bun (`bun run <script>`).

| Script | Command | Description |
|--------|---------|-------------|
| `dev` | `bun run --watch src/server.ts` | Development server with file watching. |
| `start` | `bun run src/server.ts` | Production server (connects to MongoDB, graceful shutdown on SIGINT/SIGTERM). |
| `typecheck` | `bunx tsc --noEmit` | TypeScript strict typecheck (same as CI). |
| `lint` | — | Placeholder; linting is not configured yet. |
| `seed:demo` | `bun run src/scripts/seed-demo-users.ts` | Create demo buyer/seller/admin accounts (run before `seed:marketplace`). |
| `seed:categories` | `bun run src/scripts/seed-categories.ts` | Seed the category set. |
| `seed:listings` | `bun run src/scripts/seed-listings.ts` | Seed listings for existing users/categories. |
| `seed:marketplace` | `bun run src/scripts/seed-marketplace.ts` | Seed categories, listings and orders for the demo seller dashboard (idempotent). |
| `seed:catalog` | `bun run src/scripts/seed-catalog.ts` | Non-destructive expanded catalogue seed. |
| `migrate:orders` | `bun run src/scripts/migrate-order-statuses.ts` | Explicit, idempotent order-status migration (never runs at startup). |
| `migrate:refunds` | `bun run src/scripts/migrate-payment-refunds.ts` | Backfill missing refund fields on legacy payment documents (idempotent). |

---

*Documentation verified against the source code in this repository: every endpoint above is registered in `src/app.ts` + `src/routes/*`, every environment variable is defined in `src/config/env.ts`, and every script is declared in `package.json`.*
