/**
 * Unit regression tests for AI search parsing, proxy trust configuration and
 * rate-limit client identity. No database or Gemini calls are made here.
 */

import { describe, it, expect } from "bun:test";
import {
  buildLocationFilter,
  detectConversationIntent,
  extractSearchTerms,
  parsePriceAmount,
} from "./src/services/ai";
import { parseTrustProxySetting } from "./src/config/trust-proxy";
import {
  normalizeAiClientIp,
  resolveAiRateLimitKey,
} from "./src/shared/middleware/ai-rate-limit";

describe("extractSearchTerms price parsing", () => {
  it('parses "under ৳30,000" as 30000 BDT', () => {
    expect(extractSearchTerms("Find a phone under ৳30,000.").maxPrice).toBe(30000);
  });

  it('parses "below ৳30,000" as 30000 BDT', () => {
    expect(extractSearchTerms("Find a phone below ৳30,000.").maxPrice).toBe(30000);
  });

  it('parses "under 30k" as 30000 BDT', () => {
    expect(extractSearchTerms("Find a phone under 30k.").maxPrice).toBe(30000);
  });

  it('parses "below 30k" as 30000 BDT', () => {
    expect(extractSearchTerms("Find a phone below 30k.").maxPrice).toBe(30000);
  });

  it("keeps existing price formats working", () => {
    expect(extractSearchTerms("Find an iPhone under 30000 BDT.").maxPrice).toBe(30000);
    expect(extractSearchTerms("Find headphones under 5000 BDT.").maxPrice).toBe(5000);
    expect(extractSearchTerms("Headphones under 20,000 taka.").maxPrice).toBe(20000);
    expect(extractSearchTerms("Phone less than 25k").maxPrice).toBe(25000);
    expect(extractSearchTerms("Phone up to ৳30,000").maxPrice).toBe(30000);
    expect(extractSearchTerms("Phone < 30000").maxPrice).toBe(30000);
    expect(extractSearchTerms("Phone under ৳ 30,000").maxPrice).toBe(30000);
    expect(extractSearchTerms("Phone below 30K taka").maxPrice).toBe(30000);
  });

  it("parses price floors with and without k/currency markers", () => {
    expect(extractSearchTerms("Laptop above 5000").minPrice).toBe(5000);
    expect(extractSearchTerms("Laptop over 25k").minPrice).toBe(25000);
    expect(extractSearchTerms("Laptop > ৳30,000").minPrice).toBe(30000);
    expect(extractSearchTerms("Laptop minimum 12,500").minPrice).toBe(12500);
  });

  it("does not treat unrelated words containing a keyword as a price", () => {
    expect(extractSearchTerms("Thunder 5000 headset").maxPrice).toBeUndefined();
    expect(extractSearchTerms("Thunder 5000 headset").minPrice).toBeUndefined();
  });

  it("keeps other filters intact for a combined query", () => {
    const filters = extractSearchTerms("Find a good phone under ৳30,000 in Dhaka.");
    expect(filters.q).toBe("Find a good phone under ৳30,000 in Dhaka.");
    expect(filters.maxPrice).toBe(30000);
    expect(filters.condition).toBe("good");
    expect(filters.location).toBe("dhaka");
    expect(filters.minPrice).toBeUndefined();
  });

  it("parsePriceAmount handles commas, decimals and the k multiplier", () => {
    expect(parsePriceAmount("30,000")).toBe(30000);
    expect(parsePriceAmount("30", "k")).toBe(30000);
    expect(parsePriceAmount("30", "K")).toBe(30000);
    expect(parsePriceAmount("1.5", "k")).toBe(1500);
    expect(parsePriceAmount("25,000", "taka")).toBe(25000);
    expect(parsePriceAmount(undefined)).toBeUndefined();
  });
});

describe("case-insensitive location matching", () => {
  it("treats Dhaka and dhaka equivalently while rejecting other places", () => {
    const filter = buildLocationFilter("dhaka");
    expect(filter.$options).toBe("i");
    const regex = new RegExp(filter.$regex, filter.$options);
    expect(regex.test("Dhaka")).toBe(true);
    expect(regex.test("dhaka")).toBe(true);
    expect(regex.test("DHAKA")).toBe(true);
    expect(regex.test("Dhaka, Dhaka")).toBe(true);
    expect(regex.test("Sylhet")).toBe(false);
    expect(regex.test("NotDhaka")).toBe(false);
    expect(regex.test("Dhaka City")).toBe(false);
  });

  it("escapes regex metacharacters in the location value", () => {
    const filter = buildLocationFilter("dhaka.*");
    const regex = new RegExp(filter.$regex, filter.$options);
    expect(regex.test("Dhaka")).toBe(false);
    expect(regex.test("dhaka.*")).toBe(true);
  });
});

describe("casual conversation intent detection", () => {
  it("classifies simple greetings, how-are-you, thanks, capabilities and identity as casual", () => {
    const cases: Array<[string, string]> = [
      ["Hi!", "greeting"],
      ["Hello!", "greeting"],
      ["Good morning!", "greeting"],
      ["How are you?", "how_are_you"],
      ["Thank you!", "thanks"],
      ["What can you do?", "capabilities"],
      ["Who are you?", "identity"],
    ];

    for (const [message, expectedIntent] of cases) {
      const detected = detectConversationIntent(message);
      expect(detected.kind).toBe("casual");
      expect(detected.intents).toContain(expectedIntent as never);
      expect(detected.shoppingText).toBe("");
    }
  });

  it("classifies seller onboarding questions as casual seller FAQ intents", () => {
    const sellerQuestions = [
      "How can I be a seller?",
      "How can I become a seller?",
      "How do I become a seller?",
      "How can I sell on Bechedaw?",
      "How do I start selling?",
      "How can I open a seller account?",
      "What do I need to do to sell products?",
      "How can I apply to become a seller?",
      "How do I register as a seller?",
      "How do I sign up as a seller?",
    ];

    for (const message of sellerQuestions) {
      const detected = detectConversationIntent(message);
      expect(detected.kind).toBe("casual");
      expect(detected.intents).toEqual(["platform_seller_onboarding"]);
      expect(detected.shoppingText).toBe("");
    }
  });

  it("splits mixed seller onboarding and shopping requests", () => {
    const mixed = detectConversationIntent(
      "How can I become a seller, and do you have used laptops?",
    );
    expect(mixed.kind).toBe("mixed");
    expect(mixed.intents).toEqual(["platform_seller_onboarding"]);
    expect(mixed.shoppingText).toBe("do you have used laptops?");
  });

  it("does not treat arbitrary seller/product searches as onboarding FAQs", () => {
    for (const message of [
      "Find a seller selling used laptops",
      "I want to buy a laptop from a seller",
      "Show me listings from verified sellers under 30000",
    ]) {
      const detected = detectConversationIntent(message);
      expect(detected.kind).toBe("shopping");
      expect(detected.intents).toEqual([]);
      expect(detected.shoppingText).toBe(message);
    }
  });

  it("handles mixed messages by preserving the shopping request", () => {
    const greetingAndShopping = detectConversationIntent(
      "Hi, can you find me a used laptop?",
    );
    expect(greetingAndShopping.kind).toBe("mixed");
    expect(greetingAndShopping.intents).toEqual(["greeting"]);
    expect(greetingAndShopping.shoppingText).toBe(
      "can you find me a used laptop?",
    );

    const thanksAndShopping = detectConversationIntent(
      "Thanks! Can you show me cheaper phones?",
    );
    expect(thanksAndShopping.kind).toBe("mixed");
    expect(thanksAndShopping.intents).toEqual(["thanks"]);
    expect(thanksAndShopping.shoppingText).toBe(
      "Can you show me cheaper phones?",
    );

    const howAreYouAndShopping = detectConversationIntent(
      "How are you? I need headphones under 20k.",
    );
    expect(howAreYouAndShopping.kind).toBe("mixed");
    expect(howAreYouAndShopping.intents).toEqual(["how_are_you"]);
    expect(howAreYouAndShopping.shoppingText).toBe(
      "I need headphones under 20k.",
    );
  });

  it("removes a greeting before condition parsing so 'Good morning' is not condition 'good'", () => {
    const detected = detectConversationIntent(
      "Good morning! I need headphones under 20k.",
    );
    expect(detected.kind).toBe("mixed");
    expect(detected.shoppingText).toBe("I need headphones under 20k.");

    const filters = extractSearchTerms(detected.shoppingText);
    expect(filters.condition).toBeUndefined();
    expect(filters.maxPrice).toBe(20000);
  });

  it("does not misclassify ordinary shopping queries as greetings", () => {
    for (const message of [
      "Find a good phone under ৳30,000 in Dhaka.",
      "Hello Kitty plush toy",
      "Hi-Fi speaker under 5000",
      "Can you help me find a laptop?",
    ]) {
      const detected = detectConversationIntent(message);
      expect(detected.kind).toBe("shopping");
      expect(detected.intents).toEqual([]);
      expect(detected.shoppingText).toBe(message);
    }
  });

  it("answers verified platform questions and flags unsupported policies", () => {
    const payment = detectConversationIntent("How do I pay on Bechedaw?");
    expect(payment.kind).toBe("casual");
    expect(payment.intents).toEqual(["platform_payment"]);

    const howItWorks = detectConversationIntent("How does Bechedaw work?");
    expect(howItWorks.kind).toBe("casual");
    expect(howItWorks.intents).toEqual(["platform_how_it_works"]);

    const conditions = detectConversationIntent(
      "What listing conditions are supported?",
    );
    expect(conditions.kind).toBe("casual");
    expect(conditions.intents).toEqual(["platform_conditions"]);

    const unsupported = detectConversationIntent("Do you offer delivery?");
    expect(unsupported.kind).toBe("casual");
    expect(unsupported.intents).toEqual(["platform_unverified"]);
  });
});

describe("parseTrustProxySetting", () => {
  it("trusts no proxy by default or for disabled values", () => {
    expect(parseTrustProxySetting(undefined)).toBe(false);
    expect(parseTrustProxySetting("")).toBe(false);
    expect(parseTrustProxySetting("   ")).toBe(false);
    expect(parseTrustProxySetting("false")).toBe(false);
    expect(parseTrustProxySetting("0")).toBe(false);
    expect(parseTrustProxySetting("none")).toBe(false);
  });

  it("never accepts blanket trust values or catch-all CIDRs", () => {
    expect(parseTrustProxySetting("true")).toBe(false);
    expect(parseTrustProxySetting("all")).toBe(false);
    expect(parseTrustProxySetting("*")).toBe(false);
    expect(parseTrustProxySetting("0.0.0.0/0")).toBe(false);
    expect(parseTrustProxySetting("::/0")).toBe(false);
  });

  it("accepts bounded hop counts", () => {
    expect(parseTrustProxySetting("1")).toBe(1);
    expect(parseTrustProxySetting("2")).toBe(2);
    expect(parseTrustProxySetting("10")).toBe(10);
    expect(parseTrustProxySetting("11")).toBe(false);
    expect(parseTrustProxySetting("-1")).toBe(false);
  });

  it("accepts explicit proxy IPs, CIDRs and presets only", () => {
    expect(parseTrustProxySetting("loopback")).toBe("loopback");
    expect(parseTrustProxySetting("10.0.0.1, 10.0.0.0/8")).toBe("10.0.0.1,10.0.0.0/8");
    expect(parseTrustProxySetting("::1")).toBe("::1");
    expect(parseTrustProxySetting("not-a-proxy")).toBe(false);
    expect(parseTrustProxySetting("10.0.0.1, garbage")).toBe(false);
    expect(parseTrustProxySetting("10.0.0.0/33")).toBe(false);
  });
});

describe("AI rate-limit client identity", () => {
  it("normalizes IPv4-mapped IPv6 addresses", () => {
    expect(normalizeAiClientIp("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(normalizeAiClientIp("203.0.113.5")).toBe("203.0.113.5");
    expect(normalizeAiClientIp("::1")).toBe("::1");
  });

  it("uses the resolved req.ip and ignores spoofed identity headers", () => {
    const real = resolveAiRateLimitKey({
      ip: "127.0.0.1",
      socket: { remoteAddress: "127.0.0.1" },
    });
    const spoofed = resolveAiRateLimitKey({
      ip: "127.0.0.1",
      socket: { remoteAddress: "127.0.0.1" },
      headers: {
        "x-forwarded-for": "203.0.113.99",
        "x-real-ip": "198.51.100.7",
        "x-client-id": "attacker-supplied",
      },
    });
    expect(spoofed).toBe(real);
  });

  it("falls back to the socket address, then anonymous", () => {
    expect(resolveAiRateLimitKey({ socket: { remoteAddress: "::ffff:10.0.0.5" } })).toBe(
      "10.0.0.5",
    );
    expect(resolveAiRateLimitKey({})).toBe("anonymous");
  });
});
