# Bechedaw Server

Backend API for Bechedaw.com — Community Buy & Sell Marketplace.

## Technology Stack

- **Runtime**: Bun
- **Framework**: Express.js
- **Language**: TypeScript (strict mode)
- **Validation**: Zod
- **Environment**: dotenv
- **Database**: MongoDB with Mongoose

## Project Structure

```
bechedaw-server/
├── src/
│   ├── app.ts              # Express application configuration
│   ├── server.ts           # HTTP server entry point
│   ├── config/
│   │   ├── env.ts          # Environment validation (Zod)
│   │   ├── auth.ts         # BetterAuth config + JWT plugin
│   │   ├── jwt.ts          # Express-side JWT verification (JWKS + jose)
│   │   └── mongoose.ts     # MongoDB connection with Mongoose
│   ├── routes/
│   │   └── me.ts           # Marketplace profile (/api/v1/me)
│   ├── shared/
│   │   ├── http/
│   │   │   ├── envelope.ts   # Standardized API response format
│   │   │   └── errors.ts     # Custom error classes
│   │   ├── middleware/
│   │   │   ├── authenticate.ts   # JWT verification + profile loader
│   │   │   └── error-handler.ts  # Centralized error handling
│   │   └── types/          # Shared type definitions
│   └── modules/            # Feature modules (to be added in later milestones)
├── package.json
├── tsconfig.json
├── .env.example            # Environment template
└── README.md
```

## Getting Started

### Prerequisites

- Bun v1.0+ installed ([installation guide](https://bun.sh/docs/installation))

### Installation

```bash
# Install dependencies
bun install
```

### Configuration

1. Copy the environment template:
   ```bash
   cp .env.example .env
   ```

2. Edit `.env` with your configuration:
   - `NODE_ENV`: `development` | `production` | `test`
   - `PORT`: Server port (default: 5000)
   - `JWT_ISSUER`: Issuer (iss) expected in BetterAuth JWTs (e.g. `http://localhost:5000`)
   - `JWT_AUDIENCE`: Audience (aud) expected in BetterAuth JWTs (e.g. `http://localhost:5000`)
   - `BETTER_AUTH_JWKS_URL`: URL where BetterAuth publishes public keys (`http://localhost:5000/api/auth/jwks`)
   - `BETTER_AUTH_SECRET`: Better Auth signing/encryption secret (min 32 chars)
   - `BETTER_AUTH_URL`: Public frontend origin where Better Auth is reached (e.g. `http://localhost:3000`). The Next.js app proxies `/api/auth/*` to this backend, so OAuth callbacks and cookies use this frontend origin.
   - `CLIENT_ORIGINS`: Allowed frontend origins (comma-separated). The `BETTER_AUTH_URL` origin is trusted automatically.
   - `MONGODB_URI`: MongoDB connection string (required for database connectivity)
   - `MONGODB_DB_NAME`: Optional database name override (extracted from URI if not provided)
   - `MONGODB_NAME`: Alternative name for database (for compatibility)
   - `MONGODB_PASSWORD`: Password to substitute into URI placeholder
   - `STRIPE_SECRET_KEY`: Stripe **test-mode** secret key (`sk_test_...`; live keys are rejected)
   - `STRIPE_WEBHOOK_SECRET`: Signing secret (`whsec_...`) from the test-mode webhook endpoint
   - `STRIPE_SUCCESS_URL` / `STRIPE_CANCEL_URL`: Frontend return URLs (`https://<frontend-origin>/checkout/success?session_id={CHECKOUT_SESSION_ID}` / `/checkout/cancel` in production)

### Stripe Test-Mode Deployment Setup

1. In Stripe Dashboard (ensure **Test mode** is enabled) → Developers → Webhooks, add an endpoint:
   - URL: `https://<backend-origin>/api/v1/webhooks/stripe` (for this project's Vercel backend: `https://bechedaw-server-omega.vercel.app/api/v1/webhooks/stripe`)
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`
2. Use the **test-mode** endpoint's signing secret (`whsec_...`) as `STRIPE_WEBHOOK_SECRET`, and the test secret key (`sk_test_...`) as `STRIPE_SECRET_KEY` in the deployed backend environment.
3. Set the frontend return URLs on the deployed frontend origin (HTTPS), e.g. `STRIPE_SUCCESS_URL=https://bechedaw-client-five.vercel.app/checkout/success?session_id={CHECKOUT_SESSION_ID}` and `STRIPE_CANCEL_URL=https://bechedaw-client-five.vercel.app/checkout/cancel`. If omitted, the backend falls back to `CLIENT_ORIGINS[0]` with the same paths.
4. Deploy the backend and verify a test checkout (Stripe test card `4242 4242 4242 4242`) plus webhook delivery (`200` in Dashboard → Webhooks → endpoint). Live-mode keys are intentionally rejected.

### MongoDB Setup

**Local Development (Docker):**
```bash
# Start MongoDB in Docker
docker run -d --name mongodb -p 27017:27017 mongo:7

# Connection URI for local MongoDB
MONGODB_URI=mongodb://localhost:27017/bechedaw
```

**MongoDB Atlas (Cloud):**
1. Create a cluster at [MongoDB Atlas](https://www.mongodb.com/atlas)
2. Get your connection string from the Atlas dashboard
3. Replace placeholders in the URI:
   - `MONGODB_NAME` → your database username
   - `MONGODB_PASSWORD` → your database password
   - `MONGODB_DB_NAME` → your database name (e.g., `bechedaw`)

Example Atlas URI in `.env`:
```env
MONGODB_URI=mongodb+srv://MONGODB_NAME:MONGODB_PASSWORD@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority
MONGODB_NAME=your-atlas-username
MONGODB_PASSWORD=your-atlas-password
MONGODB_DB_NAME=bechedaw
```

### Development

```bash
# Start development server with hot reload
bun run dev
```

Server will be available at `http://localhost:5000`.

### Production

```bash
# Start production server
bun run start
```

### Type Checking

```bash
# Run TypeScript compiler in check mode
bun run typecheck
```

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/health/live` | Liveness probe (process is alive) |
| GET | `/api/health/ready` | Readiness probe (can accept requests) |
| GET | `/api/health` | Combined health check (backward compatible) |

### Authentication Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/sign-up/email` | Register with email + password |
| POST | `/api/auth/sign-in/email` | Login with email + password |
| POST | `/api/auth/sign-out` | Logout (clears session cookies) |
| GET | `/api/auth/get-session` | Retrieve current session |
| GET | `/api/auth/jwks` | Public JSON Web Key Set (for JWT verification) |
| GET | `/api/auth/token` | Get a BetterAuth JWT (frontend) |

### Protected API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/v1/me` | Demo: returns trusted marketplace profile from JWT |

## JWT Authentication Flow

### How JWTs Are Generated

BetterAuth (with its official JWT plugin) issues JWTs:

1. **Issuer**: `JWT_ISSUER` (e.g. `http://localhost:5000`)
2. **Audience**: `JWT_AUDIENCE` (e.g. `http://localhost:5000`)
3. **Subject**: BetterAuth user ID (`user.id`)
4. **Expiration**: 15 minutes (`jwt.expirationTime`)
5. **Algorithm**: EdDSA (Ed25519) asymmetric key pair
6. **Signing key**: Managed by BetterAuth, stored in `jwks` collection
7. **Key rotation**: Every 24 hours; old keys verifiable for 30 days

The JWT payload contains only `sub`, `email`, `name`, `iat`, `exp`, `iss`, `aud` — **no role or sellerStatus**. Those come from the marketplace `users` collection (authority).

### Frontend Retrieval

```ts
import { authClient, getAuthToken } from "@/lib/auth-client";

// After sign-in:
const token = await getAuthToken(); // → string | null
```

The client calls `GET /api/auth/token` (BetterAuth JWT plugin endpoint) which returns the signed token. The session cookie is also used for browser navigation; the JWT is used for protected API calls.

### Express Verification

```
Authorization: Bearer <token>
    ↓
authenticate middleware
    ↓
verifyBetterAuthJwt(token)
    ├── jose.jwtVerify against cached JWKS (signature, alg, issuer, audience, exp)
    ├── Load marketplace profile by authUserId (sub)
    ├── Reject if profile missing
    ├── Reject if isBanned
    └── Attach req.user (trusted marketplace profile)
```

JWKS is fetched once from `GET /api/auth/jwks` and cached for 5 minutes with automatic refresh on key rotation (`kid` mismatch triggers refetch).

### Testing JWT Verification

| Case | Expected |
|------|----------|
| Valid JWT + valid profile | 200 OK, `{ user: ... }` |
| Missing Authorization header | 401 `UNAUTHENTICATED` |
| Malformed Bearer header | 401 `UNAUTHENTICATED` |
| Invalid signature | 401 `INVALID_SIGNATURE` |
| Expired token | 401 `TOKEN_EXPIRED` |
| Wrong issuer | 401 `INVALID_ISSUER` |
| Wrong audience | 401 `INVALID_AUDIENCE` |
| Unknown marketplace profile | 401 `UNAUTHENTICATED` |
| Banned account | 403 `FORBIDDEN` |

BetterAuth session (`/api/auth/get-session`) continues to work independently alongside JWT verification.

### Liveness Check Response

```json
{
  "success": true,
  "message": "Service is alive",
  "data": {
    "status": "alive",
    "timestamp": "2026-12-18T12:35:54.400Z",
    "uptime": 32.98
  }
}
```

### Readiness Check Response

```json
{
  "success": true,
  "message": "Service is ready",
  "data": {
    "status": "ready",
    "timestamp": "2026-12-18T12:35:58.391Z",
    "uptime": 36.97,
    "database": {
      "connected": true,
      "connecting": false,
      "error": null
    },
    "environment": "development"
  }
}
```

### Combined Health Check Response

```json
{
  "success": true,
  "message": "Service healthy",
  "data": {
    "status": "healthy",
    "timestamp": "2026-12-18T12:36:01.568Z",
    "uptime": 40.15,
    "environment": "development",
    "liveness": {
      "status": "alive"
    },
    "readiness": {
      "status": "ready",
      "database": {
        "connected": true,
        "connecting": false,
        "error": null
      }
    }
  }
}
```

When database is not ready, `/api/health/ready` and `/api/health` return HTTP 503:
```json
{
  "success": false,
  "message": "Service not ready",
  "error": {
    "code": "SERVICE_NOT_READY",
    "details": { ... }
  }
}
```

## Error Response Format

All errors follow a consistent format:

```json
{
  "success": false,
  "message": "Human readable message",
  "error": {
    "code": "ERROR_CODE",
    "details": {}
  }
}
```

## Success Response Format

```json
{
  "success": true,
  "message": "OK",
  "data": {},
  "meta": {}
}
```

## Available Scripts

| Command | Description |
|---------|-------------|
| `bun run dev` | Start development server with file watching |
| `bun run start` | Start production server |
| `bun run typecheck` | Run TypeScript compiler check |

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `NODE_ENV` | No | `development` | Application environment |
| `PORT` | No | `5000` | HTTP server port |
| `JWT_ISSUER` | Yes | - | JWT issuer (iss claim) expected in BetterAuth JWTs |
| `JWT_AUDIENCE` | Yes | - | JWT audience (aud claim) expected in BetterAuth JWTs |
| `BETTER_AUTH_JWKS_URL` | Yes | - | URL where BetterAuth publishes public keys |
| `BETTER_AUTH_SECRET` | Yes | - | Better Auth signing/encryption secret (min 32 chars) |
| `BETTER_AUTH_URL` | Yes | - | Public base URL of the Better Auth server |
| `CLIENT_ORIGINS` | Yes | - | Allowed frontend origins (comma-separated) |
| `MONGODB_URI` | Yes | - | MongoDB connection string |
| `MONGODB_DB_NAME` | No | - | Database name override |
| `MONGODB_NAME` | No | - | Alternative database name (for compatibility) |
| `MONGODB_PASSWORD` | No | - | Password for URI placeholder substitution |

See `.env.example` for all available variables.

## Architecture Notes

This backend follows a modular architecture:

- **app.ts** - Express configuration (middleware, routes, error handling)
- **server.ts** - HTTP server lifecycle (startup, graceful shutdown)
- **config/env.ts** - Validated environment variables
- **config/mongoose.ts** - MongoDB connection lifecycle and readiness state
- **shared/** - Cross-cutting concerns (HTTP helpers, errors, middleware)

## Milestone 1 Status: Complete ✅

- [x] Project initialized with Bun
- [x] TypeScript configured with strict settings
- [x] Express.js set up
- [x] `src/app.ts` and `src/server.ts` created
- [x] `GET /api/health` endpoint implemented
- [x] Environment variables with validation
- [x] Centralized error-handling middleware
- [x] `.gitignore` and `.env.example` configured
- [x] Development and production scripts added

## Milestone 2 Status: Complete ✅

- [x] MongoDB connection module with Mongoose (`src/config/mongoose.ts`)
- [x] Environment validation for MongoDB variables (URI, DB name, password)
- [x] Connection lifecycle management (connect, disconnect, retry)
- [x] Graceful shutdown with database disconnect
- [x] Liveness endpoint: `GET /api/health/live`
- [x] Readiness endpoint: `GET /api/health/ready` (checks DB connection)
- [x] Combined health endpoint: `GET /api/health` (backward compatible)
- [x] Server refuses requests when database is not ready (503 on readiness)
- [x] Updated `.env.example` and README with MongoDB configuration

---

**Next**: Backend Milestone 3 — Auth Bridge & RBAC (BetterAuth + JWT)