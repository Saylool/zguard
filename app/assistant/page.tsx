"use client";

// Payment assistant: natural language → LLM → validated PaymentIntent →
// ZGuard policy engine → explicit user approval → WebZjs signing/broadcast.
//
// Separation of responsibilities:
//   AI      — "here is what the user appears to want" (extraction only)
//   ZGuard  — "is this payment allowed by the user's rules?" (deterministic)
//   User    — "I explicitly approve this exact payment" (APPROVE & SIGN)
//   WebZjs  — sign locally in the browser and broadcast to Zcash testnet
//
// The AI can never reach the wallet: the only path to signing is
// authorizePayment(), which requires the explicit approval click and
// re-evaluates the exact reviewed intent through ZGuard at sign time.

import { useEffect, useRef, useState } from "react";

import type { IntentParseResult } from "@/lib/ai/intentSchema";
import { authorizePayment, classifySendError } from "@/lib/payment/authorize";
import type { PaymentState } from "@/lib/payment/authorize";
import { evaluatePaymentIntent } from "@/lib/policy/engine";
import { loadSpendingState, recordSpend } from "@/lib/policy/spending";
import type {
  PaymentIntent,
  PolicyDecision,
  SpendingState,
  ZGuardPolicy,
} from "@/lib/policy/types";
import {
  TESTNET_EXPLORER_TX_URL,
  ZATOSHIS_PER_ZEC,
} from "@/lib/zcash/network";
import {
  getStoredSeed,
  initWallet,
  sendShielded,
  type WalletHandle,
} from "@/lib/zcash/wallet";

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

function taz(zatoshis: bigint | number): string {
  return `${Number(zatoshis) / ZATOSHIS_PER_ZEC} TAZ`;
}

export default function AssistantPage() {
  const [message, setMessage] = useState(
    "Send 0.01 ZEC to John for invoice #123.",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parse, setParse] = useState<IntentParseResult | null>(null);
  const [manualAddress, setManualAddress] = useState("");
  // The reviewed intent: frozen application state. This exact object is what
  // gets re-evaluated and signed; the UI cannot display one payment and sign
  // another.
  const [intent, setIntent] = useState<PaymentIntent | null>(null);
  const [decision, setDecision] = useState<PolicyDecision | null>(null);
  const [spending, setSpending] = useState<SpendingState | null>(null);
  const [payState, setPayState] = useState<PaymentState>("IDLE");
  const [payError, setPayError] = useState<string | null>(null);
  const [txids, setTxids] = useState<string[]>([]);
  const walletRef = useRef<WalletHandle | null>(null);
  const [walletStatus, setWalletStatus] = useState("loading wallet...");

  useEffect(() => {
    setSpending(loadSpendingState());
    (async () => {
      try {
        const stored = getStoredSeed();
        walletRef.current = await initWallet(stored ?? undefined);
        setWalletStatus(`wallet ready (${walletRef.current.address.slice(0, 16)}...)`);
      } catch (e) {
        setWalletStatus(
          `wallet error: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    })();
  }, []);

  const runZGuard = (candidate: PaymentIntent) => {
    setPayState("POLICY_CHECKING");
    const state = loadSpendingState();
    setSpending(state);
    setIntent(candidate);
    const result = evaluatePaymentIntent(candidate, POLICY, state);
    setDecision(result);
    setPayState(result.allowed ? "READY_FOR_APPROVAL" : "POLICY_BLOCKED");
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    setParse(null);
    setIntent(null);
    setDecision(null);
    setManualAddress("");
    setPayState("IDLE");
    setPayError(null);
    setTxids([]);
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

  const cancel = () => {
    setIntent(null);
    setDecision(null);
    setPayState("IDLE");
    setPayError(null);
  };

  const approveAndSign = async () => {
    if (!intent) return;
    const wallet = walletRef.current;
    if (!wallet) {
      setPayState("ERROR");
      setPayError("Wallet is not ready.");
      return;
    }

    // Explicit user approval + fresh ZGuard evaluation of the exact reviewed
    // intent, immediately before signing.
    const auth = authorizePayment(intent, POLICY, loadSpendingState(), true);
    if (!auth.authorized) {
      setPayState("POLICY_BLOCKED");
      setPayError(auth.reasons.join(" "));
      return;
    }

    try {
      setPayError(null);
      setPayState("SIGNING");
      // sendShielded proposes, proves+signs locally in a browser web worker,
      // then broadcasts through the testnet lightwalletd proxy. Whether the
      // outputs are genuinely shielded (Orchard/Sapling) is determined by
      // librustzcash from the recipient address and wallet notes — not by the
      // intent's privacyPreference string.
      const ids = await sendShielded(
        wallet,
        auth.toAddress,
        auth.valueZatoshis,
        (phase) => setPayState(phase === "signing" ? "SIGNING" : "BROADCASTING"),
      );
      setPayState("SUCCESS");
      setTxids(ids);
      setSpending(recordSpend(auth.valueZatoshis));
    } catch (e) {
      // Never auto-retry: an ambiguous failure could otherwise double-spend.
      setPayState(classifySendError(e));
      setPayError(e instanceof Error ? e.message : String(e));
    }
  };

  const monthlyRemainingZatoshis = spending
    ? BigInt(Math.round(POLICY.monthlyLimitZec * ZATOSHIS_PER_ZEC)) -
      spending.spentZatoshis
    : null;

  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: 24, fontFamily: "monospace" }}>
      <h1>ZGuard Payment Assistant — Zcash Testnet</h1>
      <p>
        AI proposes → ZGuard (deterministic) allows/blocks → you explicitly
        approve → the browser wallet signs and broadcasts. Testnet only.
      </p>
      <p style={{ color: "#666" }}>Wallet: {walletStatus}</p>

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

      {intent && decision && payState === "POLICY_BLOCKED" && (
        <section style={box}>
          <h2 style={{ color: "crimson" }}>🔴 PAYMENT BLOCKED by ZGuard</h2>
          <ul>
            {(payError ? [payError] : decision.reasons).map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </section>
      )}

      {intent &&
        decision?.allowed &&
        (payState === "READY_FOR_APPROVAL" ||
          payState === "SIGNING" ||
          payState === "BROADCASTING") && (
          <section style={{ ...box, borderColor: "green" }}>
            <h2 style={{ color: "green" }}>🟢 ZGUARD APPROVED — payment review</h2>
            <p>Recipient: {intent.recipient}</p>
            <p style={{ wordBreak: "break-all" }}>Address: {intent.recipientAddress}</p>
            <p>
              Amount: {intent.amountZec} TAZ ({decision.amountZatoshis?.toString()} zatoshis)
            </p>
            <p>Reference: {intent.reference || "—"}</p>
            <p>Privacy: {intent.privacyPreference}</p>
            <p>Network: Zcash TESTNET</p>
            <p>ZGuard: ✓ policy passed (limit {POLICY.maxTransactionZec} TAZ/tx)</p>
            {monthlyRemainingZatoshis !== null && (
              <p>Monthly remaining: {taz(monthlyRemainingZatoshis)}</p>
            )}
            <p>
              Nothing has been signed or sent. ZGuard re-checks this exact
              payment again when you approve.
            </p>
            {payState === "READY_FOR_APPROVAL" ? (
              <p>
                <button
                  onClick={approveAndSign}
                  style={{ fontSize: 16, padding: "8px 16px", marginRight: 8 }}
                >
                  APPROVE &amp; SIGN
                </button>
                <button onClick={cancel}>CANCEL</button>
              </p>
            ) : (
              <p>
                <b>
                  {payState === "SIGNING"
                    ? "Signing locally in your browser..."
                    : "Broadcasting to Zcash testnet..."}
                </b>
              </p>
            )}
          </section>
        )}

      {payState === "SUCCESS" && (
        <section style={{ ...box, borderColor: "green" }}>
          <h2 style={{ color: "green" }}>✓ Payment submitted to Zcash testnet</h2>
          {txids.map((id) => (
            <p key={id} style={{ wordBreak: "break-all" }}>
              TXID: {id}
              <br />
              <a href={`${TESTNET_EXPLORER_TX_URL}${id}`} target="_blank" rel="noreferrer">
                View on testnet explorer
              </a>
            </p>
          ))}
        </section>
      )}

      {(payState === "ERROR" || payState === "INSUFFICIENT_FUNDS") && (
        <section style={{ ...box, borderColor: "crimson" }}>
          <h2 style={{ color: "crimson" }}>
            {payState === "INSUFFICIENT_FUNDS"
              ? "Insufficient testnet funds"
              : "Transaction failed"}
          </h2>
          <p style={{ wordBreak: "break-all" }}>{payError}</p>
          <p>
            No transaction was broadcast.{" "}
            {payState === "INSUFFICIENT_FUNDS" &&
              "Fund the wallet's utest1... address (see the home page) via https://fauzec.com, sync, then try again."}
          </p>
          <button onClick={cancel}>Back</button>
        </section>
      )}
    </main>
  );
}
