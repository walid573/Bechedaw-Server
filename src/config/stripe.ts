import Stripe from "stripe";
import { env } from "./env";
import { ProviderError } from "../shared/http/errors";

export interface CheckoutSessionParams {
  mode: "payment";
  payment_method_types: ["card"];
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

export interface StripeGateway {
  createCheckoutSession(
    params: CheckoutSessionParams,
    idempotencyKey: string,
  ): Promise<StripeCheckoutSessionResult>;
  retrieveCheckoutSession(
    sessionId: string,
  ): Promise<{ id: string; status: string | null; url: string | null; expires_at: number }>;
  expireCheckoutSession(sessionId: string): Promise<void>;
}

let cachedClient: Stripe | null = null;
let gatewayOverride: StripeGateway | null = null;

/**
 * Returns the configured Stripe SDK client (strictly test mode).
 * Throws `ProviderError` if `STRIPE_SECRET_KEY` is missing or not a test key.
 */
export function getStripeClient(): Stripe {
  const key = env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new ProviderError(
      "Stripe test mode is not configured (missing STRIPE_SECRET_KEY)",
    );
  }
  if (!key.startsWith("sk_test_")) {
    throw new ProviderError(
      "Only Stripe test-mode secret keys (sk_test_...) are permitted",
    );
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
      `${defaultOrigin}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl: env.STRIPE_CANCEL_URL ?? `${defaultOrigin}/payment/cancel`,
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
  };
}

/** Test-only hook to inject a fake Stripe gateway adapter. */
export function setStripeGatewayForTesting(gateway: StripeGateway | null): void {
  gatewayOverride = gateway;
}
