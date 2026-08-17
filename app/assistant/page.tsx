"use client";

// Payment assistant test page: natural language → LLM → validated
// PaymentIntent → ZGuard policy engine. The AI only proposes; ZGuard decides
// ALLOW/BLOCK; and neither can send anything — wallet signing (next step)
// always requires explicit user approval.

import { useEffect, useState } from "react";

import type { IntentParseResult } from "@/lib/ai/intentSchema";
import { evaluatePaymentIntent } from "@/lib/policy/engine";
import { loadSpendingState } from "@/lib/policy/spending";
import type {
  PaymentIntent,
  PolicyDecision,
  SpendingState,
  ZGuardPolicy,
} from "@/lib/policy/types";
import { ZATOSHIS_PER_ZEC } from "@/lib/zcash/network";

// User-owned policy. Never sent to the LLM and never writable by AI output.
const POLICY: ZGuardPolicy = {
  maxTransactionZec: 0.02,
  monthlyLimitZec: 0.1,
  shieldedOnly: true,
  requireUserApproval: true,
};

const box: React.CSSProperties = {
  border: "1px solid #ccc",
  borderRadius: 6,
  padding: 12,
  marginBottom: 16,
};

export default function AssistantPage() {
  const [message, setMessage] = useState(
    "Send 0.01 ZEC to John for invoice #123.",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parse, setParse] = useState<IntentParseResult | null>(null);
  const [manualAddress, setManualAddress] = useState("");
  const [intent, setIntent] = useState<PaymentIntent | null>(null);
  const [decision, setDecision] = useState<PolicyDecision | null>(null);
  const [spending, setSpending] = useState<SpendingState | null>(null);

  useEffect(() => {
    setSpending(loadSpendingState());
  }, []);

  const runZGuard = (candidate: PaymentIntent) => {
    const state = loadSpendingState();
    setSpending(state);
    setIntent(candidate);
    setDecision(evaluatePaymentIntent(candidate, POLICY, state));
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    setParse(null);
    setIntent(null);
    setDecision(null);
    setManualAddress("");
    try {
      const res = await fetch("/api/intent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message }),
      });
      const data = (await res.json()) as IntentParseResult & { error?: string };
      if (!res.ok) {
        setError(data.error ?? `Request failed (${res.status}).`);
        return;
      }
      setParse(data);
      if (data.status === "ok") {
        runZGuard(data.intent);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const completeWithAddress = () => {
    if (parse?.status !== "needs_address") return;
    // Deterministic application data: the user provides the address; the AI
    // had no part in it.
    runZGuard({
      recipient: parse.recipient,
      recipientAddress: manualAddress.trim(),
      amountZec: parse.amountZec,
      reference: parse.reference,
      privacyPreference: parse.privacyPreference,
    });
  };

  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: 24, fontFamily: "monospace" }}>
      <h1>ZGuard Payment Assistant — test page</h1>
      <p>
        The AI only extracts a payment intent. ZGuard (deterministic code)
        decides ALLOW/BLOCK. Neither can send funds — signing always requires
        explicit user approval and happens only in the browser wallet.
      </p>

      <section style={box}>
        <h2>1. Natural-language request</h2>
        <textarea
          style={{ width: "100%", minHeight: 60 }}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <button onClick={submit} disabled={busy} style={{ fontSize: 16, padding: "6px 14px" }}>
          {busy ? "Asking AI..." : "Extract payment intent"}
        </button>
        {error && <p style={{ color: "crimson" }}>ERROR: {error}</p>}
      </section>

      {parse?.status === "rejected" && (
        <section style={box}>
          <h2 style={{ color: "crimson" }}>AI output rejected</h2>
          <ul>
            {parse.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </section>
      )}

      {parse?.status === "needs_address" && !intent && (
        <section style={box}>
          <h2>Recipient address required</h2>
          <p>
            The AI extracted <b>{parse.recipient}</b> / {parse.amountZec} TAZ but
            no Zcash address was present in your message. The AI is not allowed
            to invent one — paste the recipient&apos;s testnet address:
          </p>
          <input
            style={{ width: "100%" }}
            placeholder="utest1... or ztestsapling1..."
            value={manualAddress}
            onChange={(e) => setManualAddress(e.target.value)}
          />
          <button onClick={completeWithAddress} disabled={manualAddress.trim() === ""}>
            Continue with this address
          </button>
        </section>
      )}

      {intent && (
        <section style={box}>
          <h2>2. AI payment intent (proposed, untrusted)</h2>
          <p>Recipient: {intent.recipient}</p>
          <p style={{ wordBreak: "break-all" }}>Address: {intent.recipientAddress}</p>
          <p>Amount: {intent.amountZec} TAZ</p>
          <p>Reference: {intent.reference || "—"}</p>
          <p>Privacy: {intent.privacyPreference}</p>
        </section>
      )}

      {decision && (
        <section style={box}>
          <h2>3. ZGuard policy decision (deterministic, not AI)</h2>
          <p>
            Policy: max {POLICY.maxTransactionZec} TAZ/tx, {POLICY.monthlyLimitZec} TAZ/month,
            shielded-only {POLICY.shieldedOnly ? "ON" : "OFF"}
            {spending &&
              ` — spent this month: ${Number(spending.spentZatoshis) / ZATOSHIS_PER_ZEC} TAZ`}
          </p>
          {decision.allowed ? (
            <>
              <p>✓ Amount within limit</p>
              <p>✓ Monthly limit available</p>
              <p>✓ Shielded payment required</p>
              <p>✓ Recipient valid</p>
              <h2 style={{ color: "green" }}>🟢 PAYMENT ALLOWED</h2>
              <p>
                Allowed by policy — NOT approved by the AI, and not sent. The
                next step (wallet signing) still requires your explicit
                approval.
              </p>
            </>
          ) : (
            <>
              <h2 style={{ color: "crimson" }}>🔴 PAYMENT BLOCKED</h2>
              <ul>
                {decision.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </main>
  );
}
