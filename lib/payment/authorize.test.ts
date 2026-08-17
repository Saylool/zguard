import { describe, expect, it } from "vitest";

import { validateLlmIntent } from "../ai/intentSchema";
import type { PaymentIntent, SpendingState, ZGuardPolicy } from "../policy/types";
import { ZCASH_NETWORK } from "../zcash/network";
import { authorizePayment, classifySendError } from "./authorize";

const VALID_TESTNET_UA =
  "utest1rrjdqay5yksewxmxtnzs0umzfc7zld37auvya0058zpnnnp4m2ec0y6tp7zqlvx8xmcfruq0eg4t4sy8mrg9qephv9rskhk568640fpduzd49hk74erx7sdqcu4f5vkq70xrkxcgpcun6984mkcp2qprstxlracgcte3havghnsq7u5n5rydq6zgldhyyjkqycsf9erkaft2krzkzg6";

const MAINNET_UA =
  "u1l8xunezsvhq8fgzfl7404m450nwnd76zshscn6nfys7vyz2ywyh4cc5daaq0c7q2su5lqfh23sp7fkf3kt27ve5948mzpfdvckzaect2jtte308mkwlycj2u0eac077wu70vqcetkxf";

const policy: ZGuardPolicy = {
  maxTransactionZec: 0.02,
  monthlyLimitZec: 0.1,
  shieldedOnly: true,
  requireUserApproval: true,
};
const zeroSpend: SpendingState = { monthKey: "2026-08", spentZatoshis: 0n };

const intent: PaymentIntent = {
  recipient: "John",
  recipientAddress: VALID_TESTNET_UA,
  amountZec: 0.01,
  reference: "invoice #123",
  privacyPreference: "shielded",
};

describe("authorizePayment — the only path to signing", () => {
  it("1. policy ALLOW without explicit user approval -> no signing", () => {
    const result = authorizePayment(intent, policy, zeroSpend, false);
    expect(result.authorized).toBe(false);
    if (!result.authorized) {
      expect(result.reasons.join(" ")).toContain("user approval");
    }
  });

  it("2. BLOCKED transaction -> no signing even with user approval", () => {
    const result = authorizePayment(
      { ...intent, amountZec: 100 },
      policy,
      zeroSpend,
      true,
    );
    expect(result.authorized).toBe(false);
  });

  it("3. amount changed after the earlier ALLOW -> re-evaluation blocks it", () => {
    // Earlier evaluation allowed 0.01; the signed intent must be re-checked.
    const earlier = authorizePayment(intent, policy, zeroSpend, true);
    expect(earlier.authorized).toBe(true);
    const tampered = authorizePayment(
      { ...intent, amountZec: 5 },
      policy,
      zeroSpend,
      true,
    );
    expect(tampered.authorized).toBe(false);
  });

  it("4. recipient changed after review -> re-evaluation blocks invalid/mainnet recipient", () => {
    const tampered = authorizePayment(
      { ...intent, recipientAddress: MAINNET_UA },
      policy,
      zeroSpend,
      true,
    );
    expect(tampered.authorized).toBe(false);
  });

  it("5. user cancellation (no approval flag) -> no signing", () => {
    expect(authorizePayment(intent, policy, zeroSpend, false).authorized).toBe(false);
  });

  it("6. AI output cannot reach the wallet directly", () => {
    // The AI layer produces plain data that must pass schema validation and
    // then this gate; validated intents contain no callable/wallet fields.
    const parsed = validateLlmIntent(
      {
        recipient: "John",
        recipientAddress: VALID_TESTNET_UA,
        amountZec: 0.01,
        reference: "",
        sendNow: true,
      },
      `Send 0.01 to ${VALID_TESTNET_UA} now`,
    );
    expect(parsed.status).toBe("rejected"); // unexpected field rejected
  });

  it("7. AI never receives wallet secrets (schema admits no secret fields)", () => {
    const parsed = validateLlmIntent(
      { recipient: "J", amountZec: 0.01, reference: "", seedPhrase: "x" },
      "msg",
    );
    expect(parsed.status).toBe("rejected");
  });

  it("8. mainnet network cannot be selected", () => {
    // The network is a hardcoded constant with no UI/config path to change it.
    expect(ZCASH_NETWORK).toBe("test");
    const result = authorizePayment(intent, policy, zeroSpend, true);
    expect(result.authorized && result.network).toBe("test");
  });

  it("9. shielded-only policy cannot be bypassed at sign time", () => {
    const result = authorizePayment(
      { ...intent, privacyPreference: "transparent" },
      policy,
      zeroSpend,
      true,
    );
    expect(result.authorized).toBe(false);
  });

  it("10. authorized value is exact integer zatoshis", () => {
    const result = authorizePayment(intent, policy, zeroSpend, true);
    expect(result.authorized).toBe(true);
    if (result.authorized) {
      expect(result.valueZatoshis).toBe(1_000_000n);
      expect(typeof result.valueZatoshis).toBe("bigint");
    }
  });

  it("11. insufficient funds maps to a clear non-retrying error state", () => {
    expect(
      classifySendError(
        new Error(
          "An generic error occurred: something bad happened when calling propose transfer. Possibly insufficient balance..",
        ),
      ),
    ).toBe("INSUFFICIENT_FUNDS");
    expect(classifySendError(new Error("network down"))).toBe("ERROR");
  });

  it("monthly limit is enforced at sign time with current spending state", () => {
    const nearLimit: SpendingState = {
      monthKey: "2026-08",
      spentZatoshis: 9_500_000n, // 0.095 spent of 0.10
    };
    expect(authorizePayment(intent, policy, nearLimit, true).authorized).toBe(false);
  });
});
