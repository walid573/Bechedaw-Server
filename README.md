# Bechedaw Server

Backend API for Bechedaw.com — Community Buy & Sell Marketplace.

## Technology Stack

- **Runtime**: Bun
- **Framework**: Express.js
- **Language**: TypeScript (strict mode)
- **Validation**: Zod
- **Environment**: dotenv

## Project Structure

```
bechedaw-server/
├── src/
│   ├── app.ts              # Express application configuration
│   ├── server.ts           # HTTP server entry point
│   ├── config/
│   │   └── env.ts          # Environment validation (Zod)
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
| GET | `/api/health` | Health check |

### Health Check Response

```json
{
  "success": true,
  "message": "Service healthy",
  "data": {
    "status": "ok",
    "timestamp": "2026-12-16T23:00:00.000Z",
    "uptime": 123.45,
    "environment": "development"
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
| `MONGODB_URI` | Phase 1+ | - | MongoDB connection string |

See `.env.example` for all available variables.

## Architecture Notes

This backend follows a modular architecture:

- **app.ts** - Express configuration (middleware, routes, error handling)
- **server.ts** - HTTP server lifecycle (startup, graceful shutdown)
- **config/env.ts** - Validated environment variables
- **shared/** - Cross-cutting concerns (HTTP helpers, errors, middleware)

## Phase 0 Status: Complete ✅

- [x] Project initialized with Bun
- [x] TypeScript configured with strict settings
- [x] Express.js set up
- [x] `src/app.ts` and `src/server.ts` created
- [x] `GET /api/health` endpoint implemented
- [x] Environment variables with validation
- [x] Centralized error-handling middleware
- [x] `.gitignore` and `.env.example` configured
- [x] Development and production scripts added

---

**Next**: Backend Milestone 2 — Database & Authentication Foundation