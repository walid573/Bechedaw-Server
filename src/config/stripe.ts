import Stripe from "stripe";
import { env } from "./env.ts";
import {
  PROVIDER_PUBLIC_MESSAGES,
  ProviderError,
} from "../shared/http/errors.ts";

export interface CheckoutSessionParams {
  mode: "payment";
  line_items: Array<{
    price_data: {
      currency: string;
      unit_amount: number;
      product_data: {
        name: string;
        description?: string;
      };
    };
    quantity: 1;
  }>;
  success_url: string;
  cancel_url: string;
  metadata: Record<string, string>;
  client_reference_id?: string;
}

export interface StripeCheckoutSessionResult {
  id: string;
  url: string | null;
  expires_at: number;
}

export interface StripeRefundResult {
  id: string;
  /** `pending` | `succeeded` | `failed` | `canceled` (or null when unknown). */
  status: string | null;
  /** Minor units (paisa) refunded by Stripe. */
  amount: number;
  currency: string;
  paymentIntentId: string | null;
  created: number | null;
}

export interface CreateRefundParams {
  paymentIntentId: string;
  /** Full refund amount in minor units (paisa), server-derived. */
  amount: number;
  metadata?: Record<string, string>;
}

export interface StripeGateway {
  createCheckoutSession(
    params: CheckoutSessionParams,
    idempotencyKey: string,
  ): Promise<StripeCheckoutSessionResult>;
  retrieveCheckoutSession(
    sessionId: string,
  ): Promise<{ id: string; status: string | null; url: string | null; expires_at: number }>;
  expireCheckoutSession(sessionId: string): Promise<void>;
  /** Initiates a full refund using the stored PaymentIntent (idempotent). */
  createRefund(
    params: CreateRefundParams,
    idempotencyKey: string,
  ): Promise<StripeRefundResult>;
}

let cachedClient: Stripe | null = null;
let gatewayOverride: StripeGateway | null = null;
let webhookSecretOverride: string | null = null;

/**
 * Verifies a Stripe webhook signature against the exact raw request body
 * using `constructEventAsync` (Web Crypto API, compatible with Bun).
 */
export async function constructStripeWebhookEvent(
  rawBody: Buffer | string,
  signature: string,
): Promise<Stripe.Event> {
  const secret = webhookSecretOverride ?? env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    console.error(
      "[stripe] Webhook verification is not configured (missing STRIPE_WEBHOOK_SECRET)",
    );
    throw new ProviderError(PROVIDER_PUBLIC_MESSAGES.generic);
  }
  return Stripe.webhooks.constructEventAsync(rawBody, signature, secret);
}

/** Test-only hook to set a test `whsec_...` secret for signed webhook tests. */
export function setStripeWebhookSecretForTesting(secret: string | null): void {
  webhookSecretOverride = secret;
}

/**
 * Returns the configured Stripe SDK client (strictly test mode).
 * Throws `ProviderError` if `STRIPE_SECRET_KEY` is missing or not a test key.
 */
export function getStripeClient(): Stripe {
  const key = env.STRIPE_SECRET_KEY;
  if (!key) {
    console.error(
      "[stripe] Stripe test-mode client requested but STRIPE_SECRET_KEY is not configured",
    );
    throw new ProviderError(PROVIDER_PUBLIC_MESSAGES.payment);
  }
  if (!key.startsWith("sk_test_")) {
    console.error(
      "[stripe] Refusing to initialise Stripe client: configured key is not a test-mode secret key",
    );
    throw new ProviderError(PROVIDER_PUBLIC_MESSAGES.payment);
  }

  if (!cachedClient) {
    cachedClient = new Stripe(key);
  }
  return cachedClient;
}

export function getStripeCheckoutUrls(): { successUrl: string; cancelUrl: string } {
  const defaultOrigin = env.CLIENT_ORIGINS[0] ?? "http://localhost:3000";
  return {
    successUrl:
      env.STRIPE_SUCCESS_URL ??
      `${defaultOrigin}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl: env.STRIPE_CANCEL_URL ?? `${defaultOrigin}/checkout/cancel`,
  };
}

/**
 * Returns the active Stripe gateway adapter (allows dependency injection in tests).
 */
export function getStripeGateway(): StripeGateway {
  if (gatewayOverride) return gatewayOverride;

  const client = getStripeClient();
  return {
    async createCheckoutSession(params, idempotencyKey) {
      const session = await client.checkout.sessions.create(params, {
        idempotencyKey,
      });
      return {
        id: session.id,
        url: session.url,
        expires_at: session.expires_at,
      };
    },
    async retrieveCheckoutSession(sessionId) {
      const session = await client.checkout.sessions.retrieve(sessionId);
      return {
        id: session.id,
        status: session.status,
        url: session.url,
        expires_at: session.expires_at,
      };
    },
    async expireCheckoutSession(sessionId) {
      await client.checkout.sessions.expire(sessionId);
    },
    async createRefund(params, idempotencyKey) {
      const refund = await client.refunds.create(
        {
          payment_intent: params.paymentIntentId,
          amount: params.amount,
          ...(params.metadata ? { metadata: params.metadata } : {}),
        },
        { idempotencyKey },
      );
      const paymentIntent = refund.payment_intent;
      const paymentIntentId =
        typeof paymentIntent === "string"
          ? paymentIntent
          : typeof paymentIntent === "object" && paymentIntent !== null
            ? paymentIntent.id
            : null;
      return {
        id: refund.id,
        status: refund.status ?? null,
        amount: refund.amount,
        currency: refund.currency,
        paymentIntentId,
        created: typeof refund.created === "number" ? refund.created : null,
      };
    },
  };
}

/** Test-only hook to inject a fake Stripe gateway adapter. */
export function setStripeGatewayForTesting(gateway: StripeGateway | null): void {
  gatewayOverride = gateway;
}
