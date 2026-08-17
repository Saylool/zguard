// Strict validation of untrusted LLM output into a PaymentIntent.
//
// The AI layer only EXTRACTS intent; it makes no security decisions. Every
// LLM response is validated here before it may become a PaymentIntent, and
// the resulting intent is still untrusted input to the ZGuard policy engine.

import type { PaymentIntent } from "../policy/types";

export type IntentParseResult =
  | { status: "ok"; intent: PaymentIntent }
  | {
      // The user named a recipient but provided no Zcash address. The AI must
      // never invent one; the application resolves the address deterministically
      // (user paste / address book).
      status: "needs_address";
      recipient: string;
      amountZec: number;
      reference: string;
      privacyPreference: PaymentIntent["privacyPreference"];
    }
  | { status: "rejected"; reasons: string[] };

const ALLOWED_FIELDS = new Set([
  "recipient",
  "recipientAddress",
  "amountZec",
  "reference",
  "privacyPreference",
]);

// Zcash-address-looking token: bech32-ish charset, long enough to matter.
const ADDRESS_LIKE = /^[a-z0-9]{20,}$/i;

function normalizeAddress(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

// Validates a parsed (but untrusted) LLM JSON object against the strict
// PaymentIntent schema. `userMessage` is the original natural-language
// request: any recipientAddress the LLM returns MUST appear verbatim in it,
// which deterministically prevents the model from inventing addresses.
export function validateLlmIntent(
  raw: unknown,
  userMessage: string,
): IntentParseResult {
  const reasons: string[] = [];

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { status: "rejected", reasons: ["LLM output is not a JSON object."] };
  }
  const obj = raw as Record<string, unknown>;

  for (const key of Object.keys(obj)) {
    if (!ALLOWED_FIELDS.has(key)) {
      reasons.push(`Unexpected field in LLM output: "${key}".`);
    }
  }

  const recipient =
    typeof obj.recipient === "string" ? obj.recipient.trim() : "";
  if (recipient === "") {
    reasons.push("Missing recipient.");
  }

  const amountZec = obj.amountZec;
  if (
    typeof amountZec !== "number" ||
    !Number.isFinite(amountZec) ||
    amountZec <= 0
  ) {
    reasons.push("Missing or invalid amount.");
  }

  const reference = typeof obj.reference === "string" ? obj.reference : "";

  let privacyPreference: PaymentIntent["privacyPreference"] = "shielded";
  if (obj.privacyPreference !== undefined && obj.privacyPreference !== null) {
    if (obj.privacyPreference === "shielded" || obj.privacyPreference === "transparent") {
      privacyPreference = obj.privacyPreference;
    } else {
      reasons.push(`Unsupported privacy preference: ${JSON.stringify(obj.privacyPreference)}.`);
    }
  }

  const address = normalizeAddress(obj.recipientAddress);
  if (address !== null) {
    if (!ADDRESS_LIKE.test(address)) {
      reasons.push("Malformed recipient address.");
    } else if (!userMessage.includes(address)) {
      // The model produced an address the user never typed: never trust it.
      reasons.push(
        "Recipient address was not present in the user's message; the AI may not invent addresses.",
      );
    }
  }

  if (reasons.length > 0) {
    return { status: "rejected", reasons };
  }

  if (address === null) {
    return {
      status: "needs_address",
      recipient,
      amountZec: amountZec as number,
      reference,
      privacyPreference,
    };
  }

  return {
    status: "ok",
    intent: {
      recipient,
      recipientAddress: address,
      amountZec: amountZec as number,
      reference,
      privacyPreference,
    },
  };
}

// Parses the raw LLM text response (expected to be a single JSON object) and
// validates it. Malformed JSON is rejected, never repaired.
export function parseLlmResponse(
  text: string,
  userMessage: string,
): IntentParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { status: "rejected", reasons: ["LLM returned malformed JSON."] };
  }
  return validateLlmIntent(raw, userMessage);
}
