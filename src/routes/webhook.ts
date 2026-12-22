import express, { type Request, type Response } from "express";
import { constructStripeWebhookEvent } from "../config/stripe.ts";
import { handleStripeWebhookEvent } from "../services/stripe-webhook.ts";
import { failure, success } from "../shared/http/envelope.ts";
import { ProviderError } from "../shared/http/errors.ts";

const router = express.Router();

/**
 * POST /api/v1/webhooks/stripe
 *
 * Mounted BEFORE global `express.json()` in `src/app.ts` so `express.raw()`
 * preserves the exact byte-stream required for `Stripe-Signature` verification.
 */
router.post(
  "/stripe",
  express.raw({ type: "application/json", limit: "1mb" }),
  async (req: Request, res: Response) => {
    const signatureHeader = req.headers["stripe-signature"];
    const signature = Array.isArray(signatureHeader)
      ? signatureHeader[0]
      : signatureHeader;

    if (!signature) {
      res
        .status(400)
        .json(failure("Missing Stripe-Signature header", "VALIDATION_ERROR"));
      return;
    }

    if (!Buffer.isBuffer(req.body)) {
      res
        .status(400)
        .json(failure("Expected raw JSON webhook body", "VALIDATION_ERROR"));
      return;
    }

    let event;
    try {
      event = await constructStripeWebhookEvent(req.body, signature);
    } catch (error) {
      if (error instanceof ProviderError) {
        res.status(500).json(failure(error.message, error.code));
        return;
      }
      res
        .status(400)
        .json(failure("Invalid Stripe webhook signature", "VALIDATION_ERROR"));
      return;
    }

    try {
      const result = await handleStripeWebhookEvent(event);
      res.status(200).json(success(result, "Webhook processed"));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Webhook processing failed";
      console.error(`[webhook] Transient error for event ${event.id}: ${message}`);
      res
        .status(500)
        .json(failure("Failed to process Stripe webhook", "INTERNAL_ERROR"));
    }
  },
);

export default router;
