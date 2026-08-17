"use client";

// Minimal test UI for the deterministic ZGuard policy engine.
// No AI, no wallet interaction: this page only exercises
// evaluatePaymentIntent against an editable intent and policy.

import { useEffect, useState } from "react";

import { evaluatePaymentIntent } from "@/lib/policy/engine";
import {
  loadSpendingState,
  recordSpend,
  resetSpending,
} from "@/lib/policy/spending";
import type {
  PaymentIntent,
  PolicyDecision,
  SpendingState,
  ZGuardPolicy,
} from "@/lib/policy/types";
import { ZATOSHIS_PER_ZEC } from "@/lib/zcash/network";

const DEMO_TESTNET_UA =
  "utest1rrjdqay5yksewxmxtnzs0umzfc7zld37auvya0058zpnnnp4m2ec0y6tp7zqlvx8xmcfruq0eg4t4sy8mrg9qephv9rskhk568640fpduzd49hk74erx7sdqcu4f5vkq70xrkxcgpcun6984mkcp2qprstxlracgcte3havghnsq7u5n5rydq6zgldhyyjkqycsf9erkaft2krzkzg6";

const row: React.CSSProperties = { display: "flex", gap: 8, alignItems: "center", marginBottom: 6 };
const label: React.CSSProperties = { width: 180 };
const box: React.CSSProperties = { border: "1px solid #ccc", borderRadius: 6, padding: 12, marginBottom: 16 };

export default function PolicyTestPage() {
  const [intent, setIntent] = useState<PaymentIntent>({
    recipient: "John",
    recipientAddress: DEMO_TESTNET_UA,
    amountZec: 0.01,
    reference: "invoice #123",
    privacyPreference: "shielded",
  });
  const [policy, setPolicy] = useState<ZGuardPolicy>({
    maxTransactionZec: 0.02,
    monthlyLimitZec: 0.1,
    shieldedOnly: true,
    requireUserApproval: true,
  });
  const [spending, setSpending] = useState<SpendingState | null>(null);
  const [decision, setDecision] = useState<PolicyDecision | null>(null);

  useEffect(() => {
    setSpending(loadSpendingState());
  }, []);

  const evaluateNow = () => {
    const state = loadSpendingState();
    setSpending(state);
    setDecision(evaluatePaymentIntent(intent, policy, state));
  };

  const simulateSpend = () => {
    if (decision?.allowed && decision.amountZatoshis !== null) {
      setSpending(recordSpend(decision.amountZatoshis));
      setDecision(null);
    }
  };

  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: 24, fontFamily: "monospace" }}>
      <h1>ZGuard Policy Engine — test page</h1>
      <p>
        Deterministic policy evaluation only. No AI, no signing, no broadcast.
        ALLOW means &quot;permitted by policy&quot; — explicit user approval is
        still required before any transaction.
      </p>

      <section style={box}>
        <h2>Payment intent (untrusted AI output)</h2>
        <div style={row}>
          <span style={label}>Recipient</span>
          <input value={intent.recipient} onChange={(e) => setIntent({ ...intent, recipient: e.target.value })} />
        </div>
        <div style={row}>
          <span style={label}>Recipient address</span>
          <input
            style={{ flex: 1 }}
            value={intent.recipientAddress}
            onChange={(e) => setIntent({ ...intent, recipientAddress: e.target.value })}
          />
        </div>
        <div style={row}>
          <span style={label}>Amount (TAZ)</span>
          <input
            type="number"
            step="0.00000001"
            value={intent.amountZec}
            onChange={(e) => setIntent({ ...intent, amountZec: Number(e.target.value) })}
          />
        </div>
        <div style={row}>
          <span style={label}>Reference</span>
          <input value={intent.reference} onChange={(e) => setIntent({ ...intent, reference: e.target.value })} />
        </div>
        <div style={row}>
          <span style={label}>Privacy preference</span>
          <select
            value={intent.privacyPreference}
            onChange={(e) =>
              setIntent({ ...intent, privacyPreference: e.target.value as PaymentIntent["privacyPreference"] })
            }
          >
            <option value="shielded">shielded</option>
            <option value="transparent">transparent</option>
          </select>
        </div>
      </section>

      <section style={box}>
        <h2>ZGuard policy (user-owned, AI cannot modify)</h2>
        <div style={row}>
          <span style={label}>Max transaction (TAZ)</span>
          <input
            type="number"
            step="0.00000001"
            value={policy.maxTransactionZec}
            onChange={(e) => setPolicy({ ...policy, maxTransactionZec: Number(e.target.value) })}
          />
        </div>
        <div style={row}>
          <span style={label}>Monthly limit (TAZ)</span>
          <input
            type="number"
            step="0.00000001"
            value={policy.monthlyLimitZec}
            onChange={(e) => setPolicy({ ...policy, monthlyLimitZec: Number(e.target.value) })}
          />
        </div>
        <div style={row}>
          <span style={label}>Shielded only</span>
          <input
            type="checkbox"
            checked={policy.shieldedOnly}
            onChange={(e) => setPolicy({ ...policy, shieldedOnly: e.target.checked })}
          />
        </div>
        <div style={row}>
          <span style={label}>Require user approval</span>
          <span>ON (always enforced)</span>
        </div>
      </section>

      <section style={box}>
        <h2>Monthly spending state (browser-local, MVP limitation)</h2>
        {spending ? (
          <p>
            {spending.monthKey}: {Number(spending.spentZatoshis) / ZATOSHIS_PER_ZEC} TAZ spent
            ({spending.spentZatoshis.toString()} zatoshis)
          </p>
        ) : (
          <p>loading…</p>
        )}
        <button onClick={() => setSpending(resetSpending())}>Reset monthly spend</button>
      </section>

      <button onClick={evaluateNow} style={{ fontSize: 16, padding: "8px 16px" }}>
        Evaluate against policy
      </button>

      {decision && (
        <section style={{ ...box, marginTop: 16 }}>
          {decision.allowed ? (
            <>
              <h2 style={{ color: "green" }}>✓ POLICY PASSED</h2>
              <p>
                Amount: {decision.amountZatoshis?.toString()} zatoshis. User
                approval is still required before signing — policy ALLOW never
                sends a transaction.
              </p>
              <button onClick={simulateSpend}>
                Simulate approved spend (records against monthly limit)
              </button>
            </>
          ) : (
            <>
              <h2 style={{ color: "crimson" }}>🛡️ PAYMENT BLOCKED</h2>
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
