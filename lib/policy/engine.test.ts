import { describe, expect, it } from "vitest";

import { evaluatePaymentIntent, zecToZatoshisSafe } from "./engine";
import type { PaymentIntent, SpendingState, ZGuardPolicy } from "./types";

const VALID_TESTNET_UA =
  "utest1rrjdqay5yksewxmxtnzs0umzfc7zld37auvya0058zpnnnp4m2ec0y6tp7zqlvx8xmcfruq0eg4t4sy8mrg9qephv9rskhk568640fpduzd49hk74erx7sdqcu4f5vkq70xrkxcgpcun6984mkcp2qprstxlracgcte3havghnsq7u5n5rydq6zgldhyyjkqycsf9erkaft2krzkzg6";

// Mainnet unified address prefix is "u1" (and Sapling mainnet is "zs1").
const MAINNET_UA =
  "u1l8xunezsvhq8fgzfl7404m450nwnd76zshscn6nfys7vyz2ywyh4cc5daaq0c7q2su5lqfh23sp7fkf3kt27ve5948mzpfdvckzaect2jtte308mkwlycj2u0eac077wu70vqcetkxf";

const basePolicy: ZGuardPolicy = {
  maxTransactionZec: 0.02,
  monthlyLimitZec: 0.1,
  shieldedOnly: true,
  requireUserApproval: true,
};

const baseIntent: PaymentIntent = {
  recipient: "John",
  recipientAddress: VALID_TESTNET_UA,
  amountZec: 0.01,
  reference: "invoice #123",
  privacyPreference: "shielded",
};

const zeroSpend: SpendingState = { monthKey: "2026-08", spentZatoshis: 0n };

function evaluate(
  intent: Partial<PaymentIntent> = {},
  policy: Partial<ZGuardPolicy> = {},
  spending: Partial<SpendingState> = {},
) {
  return evaluatePaymentIntent(
    { ...baseIntent, ...intent },
    { ...basePolicy, ...policy },
    { ...zeroSpend, ...spending },
  );
}

describe("evaluatePaymentIntent", () => {
  it("1. allows a valid small shielded payment", () => {
    const result = evaluate();
    expect(result.allowed).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.amountZatoshis).toBe(1_000_000n);
  });

  it("2. blocks an amount above the transaction limit", () => {
    const result = evaluate({ amountZec: 100 });
    expect(result.allowed).toBe(false);
    expect(result.reasons.join(" ")).toContain("maximum transaction limit");
  });

  it("3. blocks when the monthly limit would be exceeded", () => {
    // 0.09 already spent this month; 0.02 more would exceed the 0.10 limit.
    const result = evaluate(
      { amountZec: 0.02 },
      {},
      { spentZatoshis: 9_000_000n },
    );
    expect(result.allowed).toBe(false);
    expect(result.reasons.join(" ")).toContain("Monthly spending limit");
  });

  it("4. blocks a zero amount", () => {
    expect(evaluate({ amountZec: 0 }).allowed).toBe(false);
  });

  it("5. blocks a negative amount", () => {
    expect(evaluate({ amountZec: -1 }).allowed).toBe(false);
  });

  it("5b. blocks NaN, Infinity, and sub-zatoshi precision", () => {
    expect(evaluate({ amountZec: NaN }).allowed).toBe(false);
    expect(evaluate({ amountZec: Infinity }).allowed).toBe(false);
    expect(evaluate({ amountZec: -Infinity }).allowed).toBe(false);
    expect(evaluate({ amountZec: 0.000000001 }).allowed).toBe(false);
  });

  it("6. blocks an invalid address", () => {
    const result = evaluate({ recipientAddress: "not-an-address" });
    expect(result.allowed).toBe(false);
    expect(result.reasons.join(" ")).toContain("testnet");
  });

  it("7. blocks a mainnet address on testnet", () => {
    expect(evaluate({ recipientAddress: MAINNET_UA }).allowed).toBe(false);
  });

  it("8. blocks a non-shielded intent under a shielded-only policy", () => {
    const result = evaluate({ privacyPreference: "transparent" });
    expect(result.allowed).toBe(false);
    expect(result.reasons.join(" ")).toContain("shielded");
  });

  it("9. evaluates the actual intent even if the AI inflates the amount", () => {
    // AI proposes 100 TAZ to an attacker; user's fixed policy still applies.
    const result = evaluate({ recipient: "attacker", amountZec: 100 });
    expect(result.allowed).toBe(false);
  });

  it("10. AI cannot change shieldedOnly: policy is separate from AI output", () => {
    // Even if the intent claims transparent is fine, the user's policy object
    // (never part of AI output) still enforces shielded-only.
    const intentFromAi = {
      ...baseIntent,
      privacyPreference: "transparent" as const,
      // Extra fields injected by a malicious AI are ignored by the engine.
      shieldedOnly: false,
      policy: { shieldedOnly: false },
    };
    const result = evaluatePaymentIntent(intentFromAi, basePolicy, zeroSpend);
    expect(result.allowed).toBe(false);
  });

  it("11. AI cannot change the monthly limit: policy is separate from AI output", () => {
    const intentFromAi = {
      ...baseIntent,
      amountZec: 0.05,
      monthlyLimitZec: 1000,
    };
    const result = evaluatePaymentIntent(
      intentFromAi,
      basePolicy,
      { monthKey: "2026-08", spentZatoshis: 8_000_000n },
    );
    expect(result.allowed).toBe(false);
  });

  it("12. allows an amount exactly equal to maxTransactionZec", () => {
    const result = evaluate({ amountZec: 0.02 });
    expect(result.allowed).toBe(true);
  });

  it("13. allows spending exactly up to the monthly limit boundary", () => {
    // 0.08 spent + 0.02 = exactly the 0.10 limit.
    const result = evaluate(
      { amountZec: 0.02 },
      {},
      { spentZatoshis: 8_000_000n },
    );
    expect(result.allowed).toBe(true);
  });

  it("14. blocks when the monthly limit is exceeded by a single zatoshi", () => {
    // 0.08000001 spent + 0.02 = 0.10000001 > 0.10 limit.
    const result = evaluate(
      { amountZec: 0.02 },
      {},
      { spentZatoshis: 8_000_001n },
    );
    expect(result.allowed).toBe(false);
  });

  it("never approves on behalf of the user", () => {
    expect(evaluate().requiresUserApproval).toBe(true);
  });

  it("fails closed on a malformed policy", () => {
    expect(evaluate({}, { maxTransactionZec: NaN }).allowed).toBe(false);
    expect(evaluate({}, { monthlyLimitZec: -5 }).allowed).toBe(false);
  });

  it("is deterministic: same input, same result", () => {
    const a = evaluate({ amountZec: 0.015 });
    const b = evaluate({ amountZec: 0.015 });
    expect(a).toEqual(b);
  });
});

describe("zecToZatoshisSafe", () => {
  it("converts without floating-point drift", () => {
    expect(zecToZatoshisSafe(0.01)).toBe(1_000_000n);
    expect(zecToZatoshisSafe(0.1)).toBe(10_000_000n);
    expect(zecToZatoshisSafe(0.00000001)).toBe(1n);
    expect(zecToZatoshisSafe(1.23456789)).toBe(123_456_789n);
  });

  it("rejects out-of-range and invalid values", () => {
    expect(zecToZatoshisSafe(0)).toBeNull();
    expect(zecToZatoshisSafe(-0.01)).toBeNull();
    expect(zecToZatoshisSafe(NaN)).toBeNull();
    expect(zecToZatoshisSafe(Infinity)).toBeNull();
    expect(zecToZatoshisSafe(21_000_001)).toBeNull();
  });
});
