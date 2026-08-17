// Final authorization gate between ZGuard and the WebZjs wallet.
//
// The ONLY path to transaction signing is authorizePayment(): it requires an
// explicit user approval flag AND re-evaluates the exact intent through the
// ZGuard policy engine at sign time, so a stale ALLOW (or any mutation of the
// reviewed data) can never reach the wallet. The AI layer has no access to
// this module or to the wallet.

import { evaluatePaymentIntent } from "../policy/engine";
import type { PaymentIntent, SpendingState, ZGuardPolicy } from "../policy/types";
import { ZCASH_NETWORK } from "../zcash/network";

export type PaymentState =
  | "IDLE"
  | "POLICY_CHECKING"
  | "POLICY_BLOCKED"
  | "READY_FOR_APPROVAL"
  | "SIGNING"
  | "BROADCASTING"
  | "SUCCESS"
  | "ERROR"
  | "INSUFFICIENT_FUNDS";

export type AuthorizationResult =
  | {
      authorized: true;
      toAddress: string;
      valueZatoshis: bigint;
      network: "test";
    }
  | { authorized: false; reasons: string[] };

export function authorizePayment(
  intent: PaymentIntent,
  policy: ZGuardPolicy,
  spendingState: SpendingState,
  userApproved: boolean,
): AuthorizationResult {
  // Hardcoded testnet: there is no mainnet configuration anywhere in the app,
  // but fail closed anyway if the constant were ever changed.
  if (ZCASH_NETWORK !== "test") {
    return { authorized: false, reasons: ["Network is not Zcash testnet."] };
  }

  if (!userApproved) {
    return {
      authorized: false,
      reasons: ["Explicit user approval is required before signing."],
    };
  }

  // Re-evaluate the exact intent at sign time; never trust an earlier ALLOW.
  const decision = evaluatePaymentIntent(intent, policy, spendingState);
  if (!decision.allowed || decision.amountZatoshis === null) {
    return {
      authorized: false,
      reasons: decision.reasons.length
        ? decision.reasons
        : ["Policy did not allow this payment."],
    };
  }

  return {
    authorized: true,
    toAddress: intent.recipientAddress.trim(),
    valueZatoshis: decision.amountZatoshis,
    network: "test",
  };
}

// Maps a wallet-layer failure to a UI state without ever retrying: a send
// that failed in an unknown way must surface as ERROR (possible duplicate
// spend risk), never as an automatic retry.
export function classifySendError(error: unknown): "INSUFFICIENT_FUNDS" | "ERROR" {
  const msg = error instanceof Error ? error.message : String(error);
  return /insufficient/i.test(msg) ? "INSUFFICIENT_FUNDS" : "ERROR";
}
