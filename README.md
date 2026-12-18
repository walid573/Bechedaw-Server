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
│   │   └── mongoose.ts     # MongoDB connection with Mongoose
│   ├── shared/
│   │   ├── http/
│   │   │   ├── envelope.ts   # Standardized API response format
│   │   │   └── errors.ts     # Custom error classes
│   │   ├── middleware/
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
   - `JWT_SECRET`: At least 32 characters (required for Phase 2+)
   - `MONGODB_URI`: MongoDB connection string (required for database connectivity)
   - `MONGODB_DB_NAME`: Optional database name override (extracted from URI if not provided)
   - `MONGODB_NAME`: Alternative name for database (for compatibility)
   - `MONGODB_PASSWORD`: Password to substitute into URI placeholder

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
| `JWT_SECRET` | Yes (Phase 2+) | - | JWT signing secret (min 32 chars) |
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