// ZGuard deterministic policy engine.
//
// Security model: the AI can only PROPOSE a PaymentIntent. This engine
// evaluates that untrusted intent against the user's fixed ZGuardPolicy and
// the current SpendingState. The AI has no access to the policy object and
// cannot influence the evaluation logic. ALLOW means "permitted by policy",
// never "send" — explicit user approval and local wallet signing still follow.
//
// All monetary comparisons use integer zatoshis (bigint) to avoid
// floating-point precision problems.

import { ZATOSHIS_PER_ZEC, isTestnetShieldedCapableAddress } from "../zcash/network";
import type {
  PaymentIntent,
  PolicyDecision,
  SpendingState,
  ZGuardPolicy,
} from "./types";

// Zcash consensus maximum supply (21M ZEC), same on testnet.
export const MAX_MONEY_ZATOSHIS = 21_000_000n * BigInt(ZATOSHIS_PER_ZEC);

// Converts a ZEC amount to integer zatoshis, failing closed on anything that
// is not a finite, positive value representable exactly in zatoshis
// (max 8 decimal places) within the consensus money range.
export function zecToZatoshisSafe(amountZec: number): bigint | null {
  if (typeof amountZec !== "number" || !Number.isFinite(amountZec)) return null;
  if (amountZec <= 0) return null;
  const scaled = amountZec * ZATOSHIS_PER_ZEC;
  const zatoshis = Math.round(scaled);
  if (!Number.isSafeInteger(zatoshis) || zatoshis <= 0) return null;
  // Reject amounts with more precision than 1 zatoshi (allowing only for
  // binary floating-point representation error).
  if (Math.abs(scaled - zatoshis) > 1e-3) return null;
  const result = BigInt(zatoshis);
  if (result > MAX_MONEY_ZATOSHIS) return null;
  return result;
}

// Recipient validation for the supported flow (testnet shielded output).
// Prefix checks here are a fast fail-closed gate; the wallet layer performs
// full decoding/validation via librustzcash (`propose_transfer` rejects any
// address that does not parse for the "test" network), so an address passing
// this check still cannot reach signing unless librustzcash accepts it.
export function isValidTestnetRecipient(address: string): boolean {
  if (typeof address !== "string") return false;
  const trimmed = address.trim();
  if (trimmed.length < 20) return false;
  return isTestnetShieldedCapableAddress(trimmed);
}

export function evaluatePaymentIntent(
  intent: PaymentIntent,
  policy: ZGuardPolicy,
  spendingState: SpendingState,
): PolicyDecision {
  const reasons: string[] = [];

  const amountZatoshis = zecToZatoshisSafe(intent.amountZec);
  if (amountZatoshis === null) {
    reasons.push(
      "Invalid amount: must be a positive finite number with at most 8 decimal places.",
    );
  }

  const maxTxZatoshis = zecToZatoshisSafe(policy.maxTransactionZec);
  const monthlyLimitZatoshis = zecToZatoshisSafe(policy.monthlyLimitZec);
  if (maxTxZatoshis === null || monthlyLimitZatoshis === null) {
    // Fail closed on a malformed policy rather than skipping limit checks.
    reasons.push("Invalid policy configuration: limits must be positive finite amounts.");
  }

  if (amountZatoshis !== null && maxTxZatoshis !== null) {
    if (amountZatoshis > maxTxZatoshis) {
      reasons.push(
        `Transaction amount exceeds the maximum transaction limit of ${policy.maxTransactionZec} TAZ.`,
      );
    }
  }

  if (amountZatoshis !== null && monthlyLimitZatoshis !== null) {
    if (spendingState.spentZatoshis < 0n) {
      reasons.push("Invalid spending state: negative monthly spend.");
    } else if (spendingState.spentZatoshis + amountZatoshis > monthlyLimitZatoshis) {
      reasons.push(
        `Monthly spending limit of ${policy.monthlyLimitZec} TAZ would be exceeded.`,
      );
    }
  }

  if (policy.shieldedOnly && intent.privacyPreference !== "shielded") {
    reasons.push("Policy requires a shielded Zcash transaction.");
  }

  if (!isValidTestnetRecipient(intent.recipientAddress)) {
    reasons.push(
      "Recipient is not a valid Zcash testnet shielded-capable address (utest1... or ztestsapling1...).",
    );
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    amountZatoshis,
    requiresUserApproval: true,
  };
}
