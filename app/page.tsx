"use client";

// ZGuard hackathon MVP dashboard.
//
// "AI understands the payment. ZGuard controls the payment.
//  The user authorizes the payment."
//
// Same security architecture as before, unified into one page:
// natural language → /api/intent (server-side LLM) → strict PaymentIntent →
// ZGuard deterministic policy engine → explicit APPROVE & SIGN →
// authorizePayment() re-evaluation → WebZjs local signing → testnet broadcast.

import { useCallback, useEffect, useRef, useState } from "react";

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
  getBalance,
  getStoredSeed,
  initWallet,
  sendShielded,
  type BalanceSummary,
  type WalletHandle,
} from "@/lib/zcash/wallet";

// User-owned policy. Never sent to the LLM and never writable by AI output.
const POLICY: ZGuardPolicy = {
  maxTransactionZec: 0.02,
  monthlyLimitZec: 0.1,
  shieldedOnly: true,
  requireUserApproval: true,
};

type WalletStatus = "connecting" | "connected" | "error";

function fmtTaz(zatoshis: bigint | number): string {
  return `${Number(zatoshis) / ZATOSHIS_PER_ZEC} TAZ`;
}

interface CheckItem {
  label: string;
  ok: boolean;
}

// Derives the per-rule checklist from the engine's decision reasons. Purely
// presentational — the decision itself comes only from the policy engine.
function buildChecks(decision: PolicyDecision): CheckItem[] {
  const has = (fragment: string) =>
    decision.reasons.some((r) => r.includes(fragment));
  return [
    {
      label: `Transaction amount within limit (max ${POLICY.maxTransactionZec} TAZ)`,
      ok: !has("maximum transaction limit") && !has("Invalid amount"),
    },
    {
      label: `Monthly limit available (${POLICY.monthlyLimitZec} TAZ/month)`,
      ok: !has("Monthly spending limit") && !has("spending state"),
    },
    {
      label: "Testnet recipient valid (mainnet rejected)",
      ok: !has("Recipient is not a valid"),
    },
    {
      label: "Shielded payment required",
      ok: !has("shielded Zcash transaction"),
    },
    { label: "User approval required", ok: true },
  ];
}

export default function Home() {
  // Wallet
  const walletRef = useRef<WalletHandle | null>(null);
  const [walletStatus, setWalletStatus] = useState<WalletStatus>("connecting");
  const [walletError, setWalletError] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [balance, setBalance] = useState<BalanceSummary | null>(null);
  const [syncing, setSyncing] = useState(false);
  const started = useRef(false);

  // Assistant flow
  const [message, setMessage] = useState(
    "Send 0.01 ZEC to John for invoice #123.",
  );
  const [analyzing, setAnalyzing] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [parse, setParse] = useState<IntentParseResult | null>(null);
  const [manualAddress, setManualAddress] = useState("");
  // Frozen reviewed intent: this exact object is re-evaluated and signed.
  const [intent, setIntent] = useState<PaymentIntent | null>(null);
  const [decision, setDecision] = useState<PolicyDecision | null>(null);
  const [spending, setSpending] = useState<SpendingState | null>(null);
  const [payState, setPayState] = useState<PaymentState>("IDLE");
  const [payError, setPayError] = useState<string | null>(null);
  const [txids, setTxids] = useState<string[]>([]);

  const refreshBalance = useCallback(async () => {
    const wallet = walletRef.current;
    if (!wallet) return;
    setSyncing(true);
    try {
      await wallet.wallet.sync();
      setBalance(await getBalance(wallet));
    } catch {
      // Balance refresh is best-effort; the dashboard shows "—" until synced.
    }
    setSyncing(false);
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    setSpending(loadSpendingState());
    (async () => {
      try {
        const stored = getStoredSeed();
        const handle = await initWallet(stored ?? undefined);
        walletRef.current = handle;
        setAddress(handle.address);
        setWalletStatus("connected");
        void refreshBalance();
      } catch (e) {
        setWalletStatus("error");
        setWalletError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [refreshBalance]);

  const runZGuard = (candidate: PaymentIntent) => {
    setPayState("POLICY_CHECKING");
    const state = loadSpendingState();
    setSpending(state);
    setIntent(candidate);
    const result = evaluatePaymentIntent(candidate, POLICY, state);
    setDecision(result);
    setPayState(result.allowed ? "READY_FOR_APPROVAL" : "POLICY_BLOCKED");
  };

  const analyze = async () => {
    setAnalyzing(true);
    setApiError(null);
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
        setApiError(data.error ?? `Request failed (${res.status}).`);
        return;
      }
      setParse(data);
      if (data.status === "ok") {
        runZGuard(data.intent);
      }
    } catch (e) {
      setApiError(e instanceof Error ? e.message : String(e));
    } finally {
      setAnalyzing(false);
    }
  };

  const completeWithAddress = () => {
    if (parse?.status !== "needs_address") return;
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
      setPayError("Wallet is not connected.");
      return;
    }

    // Explicit user approval + fresh ZGuard re-evaluation of the exact
    // reviewed intent, immediately before signing.
    const auth = authorizePayment(intent, POLICY, loadSpendingState(), true);
    if (!auth.authorized) {
      setPayState("POLICY_BLOCKED");
      setPayError(auth.reasons.join(" "));
      return;
    }

    try {
      setPayError(null);
      setPayState("SIGNING");
      const ids = await sendShielded(
        wallet,
        auth.toAddress,
        auth.valueZatoshis,
        (phase) =>
          setPayState(phase === "signing" ? "SIGNING" : "BROADCASTING"),
      );
      setPayState("SUCCESS");
      setTxids(ids);
      setSpending(recordSpend(auth.valueZatoshis));
      void refreshBalance();
    } catch (e) {
      // Never auto-retry: an ambiguous failure could otherwise double-spend.
      setPayState(classifySendError(e));
      setPayError(e instanceof Error ? e.message : String(e));
    }
  };

  const monthlySpent = spending ? spending.spentZatoshis : 0n;
  const monthlyRemaining =
    BigInt(Math.round(POLICY.monthlyLimitZec * ZATOSHIS_PER_ZEC)) -
    monthlySpent;
  const shieldedBalance = balance
    ? balance.orchardZatoshis + balance.saplingZatoshis
    : null;
  const checks = decision ? buildChecks(decision) : [];
  const inReview =
    payState === "READY_FOR_APPROVAL" ||
    payState === "SIGNING" ||
    payState === "BROADCASTING";

  return (
    <div className="zg-page">
      <main className="zg-container">
        <header className="zg-header">
          <div className="zg-logo">
            Z<span>Guard</span>
          </div>
          <div className="zg-tagline">AI Payment Firewall for Zcash</div>
        </header>
        <p className="zg-tagline">
          AI understands the payment. ZGuard controls the payment. You authorize
          the payment.
        </p>
        <div className="zg-banner">
          ZCASH TESTNET — TAZ has no monetary value
        </div>

        {/* Dashboard */}
        <div className="zg-grid">
          <div className="zg-card">
            <h3>Network</h3>
            <div className="zg-big">Zcash Testnet</div>
          </div>
          <div className="zg-card">
            <h3>Wallet</h3>
            <div className="zg-status-line">
              <span
                className={`zg-dot ${
                  walletStatus === "connected"
                    ? "zg-dot--green"
                    : walletStatus === "connecting"
                      ? "zg-dot--amber"
                      : "zg-dot--red"
                }`}
              />
              <span className="zg-big">
                {walletStatus === "connected"
                  ? "Connected"
                  : walletStatus === "connecting"
                    ? "Connecting..."
                    : "Not connected"}
              </span>
            </div>
            {walletStatus === "error" && (
              <p className="zg-note">{walletError}</p>
            )}
            {address && (
              <p className="zg-mono" style={{ marginTop: 8 }}>
                {address.slice(0, 22)}...
              </p>
            )}
          </div>
          <div className="zg-card">
            <h3>Testnet balance</h3>
            <div className="zg-big">
              {shieldedBalance === null
                ? syncing
                  ? "syncing..."
                  : "—"
                : fmtTaz(shieldedBalance)}
            </div>
            <p className="zg-note">
              shielded
              {balance ? ` · transparent ${fmtTaz(balance.unshieldedZatoshis)}` : ""}
            </p>
          </div>
          <div className="zg-card">
            <h3>Privacy</h3>
            <div className="zg-big">Shielded payments</div>
            <p className="zg-note">Policy: Active</p>
          </div>
        </div>

        <section className="zg-section">
          <h2>Your ZGuard policy</h2>
          <dl className="zg-kv">
            <dt>Maximum transaction</dt>
            <dd>{POLICY.maxTransactionZec} ZEC (TAZ)</dd>
            <dt>Monthly limit</dt>
            <dd>
              {POLICY.monthlyLimitZec} ZEC (TAZ) — spent {fmtTaz(monthlySpent)},
              remaining {fmtTaz(monthlyRemaining)}
            </dd>
            <dt>Shielded only</dt>
            <dd>ON</dd>
            <dt>Require user approval</dt>
            <dd>ON</dd>
          </dl>
          <p className="zg-note">
            The AI cannot read or change these limits. They are enforced by
            deterministic code.
          </p>
        </section>

        {/* Assistant */}
        <section className="zg-section">
          <h2>What would you like to pay?</h2>
          <textarea
            className="zg-input"
            rows={2}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder='e.g. "Send 0.01 ZEC to John for invoice #123."'
          />
          <div className="zg-actions">
            <button className="zg-btn" onClick={analyze} disabled={analyzing}>
              {analyzing ? "AI analyzing..." : "Analyze Payment"}
            </button>
          </div>
          {apiError && (
            <p className="zg-note zg-check-fail">Error: {apiError}</p>
          )}
        </section>

        {parse?.status === "rejected" && (
          <section className="zg-section">
            <span className="zg-label zg-label--blocked">
              Invalid AI output — rejected
            </span>
            <ul className="zg-list">
              {parse.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </section>
        )}

        {parse?.status === "needs_address" && !intent && (
          <section className="zg-section">
            <span className="zg-label zg-label--ai">
              AI generated proposal — not approved
            </span>
            <h2>Recipient address required</h2>
            <p className="zg-note">
              The AI understood <b>{parse.recipient}</b> / {parse.amountZec} TAZ,
              but your message contained no Zcash address. The AI is not allowed
              to invent one — paste the recipient&apos;s testnet address:
            </p>
            <div className="zg-actions">
              <input
                className="zg-input"
                placeholder="utest1... or ztestsapling1..."
                value={manualAddress}
                onChange={(e) => setManualAddress(e.target.value)}
              />
              <button
                className="zg-btn zg-btn--small"
                onClick={completeWithAddress}
                disabled={manualAddress.trim() === ""}
              >
                Continue with this address
              </button>
            </div>
          </section>
        )}

        {intent && (
          <section className="zg-section">
            <span className="zg-label zg-label--ai">
              AI generated proposal — not approved
            </span>
            <h2>AI proposal</h2>
            <dl className="zg-kv">
              <dt>Recipient</dt>
              <dd>{intent.recipient}</dd>
              <dt>Amount</dt>
              <dd>{intent.amountZec} ZEC (TAZ)</dd>
              <dt>Reference</dt>
              <dd>{intent.reference || "—"}</dd>
              <dt>Privacy</dt>
              <dd>{intent.privacyPreference}</dd>
              <dt>Address</dt>
              <dd className="zg-mono">{intent.recipientAddress}</dd>
            </dl>
          </section>
        )}

        {intent && decision && (
          <section className="zg-section">
            <span
              className={`zg-label ${
                decision.allowed ? "zg-label--guard" : "zg-label--blocked"
              }`}
            >
              ZGuard security check — deterministic, not AI
            </span>
            <ul className="zg-checks">
              {checks.map((c) => (
                <li
                  key={c.label}
                  className={c.ok ? "zg-check-pass" : "zg-check-fail"}
                >
                  {c.ok ? "✓" : "✗"} {c.label}
                </li>
              ))}
            </ul>
            <div
              className={`zg-verdict ${
                decision.allowed ? "zg-verdict--allowed" : "zg-verdict--blocked"
              }`}
            >
              {decision.allowed ? "🟢 PAYMENT ALLOWED" : "🔴 PAYMENT BLOCKED"}
            </div>
            {!decision.allowed && (
              <ul className="zg-list" style={{ marginTop: 10 }}>
                {(payError ? [payError] : decision.reasons).map((r) => (
                  <li key={r} className="zg-check-fail">
                    {r}
                  </li>
                ))}
              </ul>
            )}
            {decision.allowed && (
              <p className="zg-note">
                Allowed by policy — the AI did not make this decision, and
                nothing has been signed or sent.
              </p>
            )}
          </section>
        )}

        {intent && decision?.allowed && inReview && (
          <section className="zg-section" style={{ borderColor: "#1f5c3a" }}>
            <span className="zg-label zg-label--guard">Payment review</span>
            <dl className="zg-kv">
              <dt>Network</dt>
              <dd>Zcash Testnet</dd>
              <dt>Recipient</dt>
              <dd>{intent.recipient}</dd>
              <dt>Address</dt>
              <dd className="zg-mono">{intent.recipientAddress}</dd>
              <dt>Amount</dt>
              <dd>
                {intent.amountZec} ZEC (TAZ) —{" "}
                {decision.amountZatoshis?.toString()} zatoshis
              </dd>
              <dt>Reference</dt>
              <dd>{intent.reference || "—"}</dd>
              <dt>Privacy</dt>
              <dd>Shielded</dd>
              <dt>ZGuard</dt>
              <dd>PASSED</dd>
            </dl>
            <p className="zg-note">
              This transaction will not be signed until you approve it. ZGuard
              re-checks this exact payment again at the moment you approve.
            </p>
            {payState === "READY_FOR_APPROVAL" ? (
              <div className="zg-actions">
                <button
                  className="zg-btn zg-btn--approve"
                  onClick={approveAndSign}
                >
                  APPROVE &amp; SIGN
                </button>
                <button className="zg-btn zg-btn--ghost" onClick={cancel}>
                  CANCEL
                </button>
              </div>
            ) : (
              <div style={{ marginTop: 14 }}>
                <p className="zg-big">
                  {payState === "SIGNING"
                    ? "🔐 Signing locally..."
                    : "📡 Broadcasting to Zcash Testnet..."}
                </p>
                <p className="zg-note">
                  Your wallet keys remain in your browser.
                </p>
              </div>
            )}
          </section>
        )}

        {payState === "SUCCESS" && (
          <section className="zg-section" style={{ borderColor: "#1f5c3a" }}>
            <div className="zg-verdict zg-verdict--allowed">
              ✓ Payment submitted
            </div>
            {txids.map((id) => (
              <p key={id} className="zg-mono" style={{ marginTop: 12 }}>
                TXID: {id}
                <br />
                <a
                  href={`${TESTNET_EXPLORER_TX_URL}${id}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ textDecoration: "underline" }}
                >
                  View on testnet explorer
                </a>
              </p>
            ))}
          </section>
        )}

        {(payState === "ERROR" || payState === "INSUFFICIENT_FUNDS") && (
          <section className="zg-section" style={{ borderColor: "#6b2525" }}>
            <div className="zg-verdict zg-verdict--blocked">
              {payState === "INSUFFICIENT_FUNDS"
                ? "INSUFFICIENT TESTNET FUNDS"
                : "TRANSACTION FAILED"}
            </div>
            <p className="zg-note zg-mono" style={{ marginTop: 10 }}>
              {payError}
            </p>
            <p className="zg-note">
              No transaction was broadcast.{" "}
              {payState === "INSUFFICIENT_FUNDS" &&
                "Fund the wallet address shown above via https://fauzec.com, wait for sync, then try again."}
            </p>
            <div className="zg-actions">
              <button className="zg-btn zg-btn--ghost" onClick={cancel}>
                Back
              </button>
            </div>
          </section>
        )}

        {/* Security + privacy explanations */}
        <section className="zg-section">
          <h2>Wallet security</h2>
          <p style={{ fontSize: 14, marginBottom: 8 }}>
            Your private keys never leave your browser.
          </p>
          <dl className="zg-kv">
            <dt>AI never receives</dt>
            <dd>seed phrase · private key · spending key · wallet credentials</dd>
            <dt>AI cannot</dt>
            <dd>
              sign transactions · broadcast transactions · change your spending
              limits
            </dd>
          </dl>
        </section>

        <section className="zg-section">
          <h2>Why shielded?</h2>
          <p style={{ fontSize: 14 }}>
            Zcash allows shielded transactions that can hide transaction details
            from public blockchain observers. ZGuard requires shielded payments
            by policy, and the wallet layer (librustzcash) — not the AI —
            determines how the transaction is actually constructed.
          </p>
        </section>

        <div className="zg-footer-links">
          <a href="/wallet">Wallet internals</a>
          <a href="/policy">Policy engine tester</a>
        </div>
      </main>
    </div>
  );
}
