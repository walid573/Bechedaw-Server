import type { Request, Response, NextFunction } from "express";
import type { z } from "zod";

declare global {
  namespace Express {
    interface Request {
      validatedBody?: unknown;
      validatedQuery?: unknown;
      validatedParams?: unknown;
    }
  }
}

/**
 * Validates request body against a Zod schema.
 * On success, attaches the parsed/transformed data to req.validatedBody and calls next().
 * On failure, sends a 400 Bad Request response with Zod error details.
 */
export function validateBody(schema: z.ZodObject<any, any>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);

    if (!result.success) {
      const errorDetails = result.error.issues.map((err) => ({
        path: err.path.join("."),
        message: err.message,
      }));

      res.status(400).json({
        success: false,
        message: "Validation failed",
        error: {
          code: "VALIDATION_ERROR",
          details: errorDetails,
        },
      });
      return;
    }

    req.validatedBody = result.data;
    next();
  };
}

/**
 * Validates request query against a Zod schema.
 * On success, attaches the parsed query data to req.validatedQuery and calls next().
 */
export function validateQuery(schema: z.ZodObject<any, any>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.query);

    if (!result.success) {
      const errorDetails = result.error.issues.map((err) => ({
        path: err.path.join("."),
        message: err.message,
      }));

      res.status(400).json({
        success: false,
        message: "Validation failed",
        error: {
          code: "VALIDATION_ERROR",
          details: errorDetails,
        },
      });
      return;
    }

    req.validatedQuery = result.data;
    next();
  };
}

/**
 * Validates request params against a Zod schema.
 * On success, attaches the parsed params data to req.validatedParams and calls next().
 */
export function validateParams(schema: z.ZodObject<any, any>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.params);

    if (!result.success) {
      const errorDetails = result.error.issues.map((err) => ({
        path: err.path.join("."),
        message: err.message,
      }));

      res.status(400).json({
        success: false,
        message: "Validation failed",
        error: {
          code: "VALIDATION_ERROR",
          details: errorDetails,
        },
      });
      return;
    }

    req.validatedParams = result.data;
    next();
  };
}

/**
 * Convenience: validates body, query, and params in one call.
 * schema can have body, query, and/or params properties with Zod schemas.
 */
export function validate(schema: {
  body?: z.ZodObject<any, any>;
  query?: z.ZodObject<any, any>;
  params?: z.ZodObject<any, any>;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const data: Record<string, any> = {};

    if (schema.body) {
      const result = schema.body.safeParse(req.body);
      if (!result.success) {
        const errorDetails = result.error.issues.map((err) => ({
          path: err.path.join("."),
          message: err.message,
        }));
        res.status(400).json({
          success: false,
          message: "Validation failed",
          error: {
            code: "VALIDATION_ERROR",
            details: errorDetails,
          },
        });
        return;
      }
      data.body = result.data;
    }

    if (schema.query) {
      const result = schema.query.safeParse(req.query);
      if (!result.success) {
        const errorDetails = result.error.issues.map((err) => ({
          path: err.path.join("."),
          message: err.message,
        }));
        res.status(400).json({
          success: false,
          message: "Validation failed",
          error: {
            code: "VALIDATION_ERROR",
            details: errorDetails,
          },
        });
        return;
      }
      data.query = result.data;
    }

    if (schema.params) {
      const result = schema.params.safeParse(req.params);
      if (!result.success) {
        const errorDetails = result.error.issues.map((err) => ({
          path: err.path.join("."),
          message: err.message,
        }));
        res.status(400).json({
          success: false,
          message: "Validation failed",
          error: {
            code: "VALIDATION_ERROR",
            details: errorDetails,
          },
        });
        return;
      }
      data.params = result.data;
    }

    // Attach whatever was validated to req for downstream use
    if (data.body) req.validatedBody = data.body;
    if (data.query) req.validatedQuery = data.query;
    if (data.params) req.validatedParams = data.params;

    next();
  };
}