// ZGuard policy engine types.
//
// The policy engine is the deterministic security boundary between an
// (untrusted) AI-generated payment intent and the Zcash wallet. It never
// consults an LLM and the same input always produces the same result.

// A payment intent as proposed by the AI layer. This structure is UNTRUSTED
// input: every field must be validated by the policy engine before use.
export interface PaymentIntent {
  recipient: string;
  recipientAddress: string;
  amountZec: number;
  reference: string;
  privacyPreference: "shielded" | "transparent";
}

// User-defined policy. This is owned by the user/application and is never
// part of, or writable by, AI output.
export interface ZGuardPolicy {
  maxTransactionZec: number;
  monthlyLimitZec: number;
  shieldedOnly: boolean;
  requireUserApproval: boolean;
}

// Deterministic spending state for the current calendar month.
// Amounts are tracked in zatoshis (integer smallest unit) to avoid
// floating-point precision issues.
export interface SpendingState {
  // Calendar month key, e.g. "2026-08".
  monthKey: string;
  // Total zatoshis already spent in `monthKey`.
  spentZatoshis: bigint;
}

export interface PolicyDecision {
  allowed: boolean;
  reasons: string[];
  // The validated amount in zatoshis; null when the amount itself is invalid.
  amountZatoshis: bigint | null;
  // ALLOW never means "send": explicit user approval is always required
  // before signing, regardless of policy configuration.
  requiresUserApproval: true;
}
