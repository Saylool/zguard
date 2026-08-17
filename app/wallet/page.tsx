"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BalanceSummary,
  WalletHandle,
  clearStoredSeed,
  getBalance,
  getStoredSeed,
  initWallet,
  sendShielded,
} from "@/lib/zcash/wallet";
import {
  TESTNET_EXPLORER_TX_URL,
  ZATOSHIS_PER_ZEC,
  isTestnetShieldedCapableAddress,
  zecToZatoshis,
} from "@/lib/zcash/network";

type Status = "idle" | "loading" | "ready" | "error";

const box: React.CSSProperties = {
  border: "1px solid #333",
  borderRadius: 8,
  padding: 16,
  marginBottom: 16,
};

const mono: React.CSSProperties = {
  fontFamily: "var(--font-geist-mono, monospace)",
  fontSize: 12,
  wordBreak: "break-all",
};

export default function Home() {
  const [status, setStatus] = useState<Status>("idle");
  const [log, setLog] = useState<string[]>([]);
  const [handle, setHandle] = useState<WalletHandle | null>(null);
  const [balance, setBalance] = useState<BalanceSummary | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [sending, setSending] = useState(false);
  const [toAddress, setToAddress] = useState("");
  const [amountZec, setAmountZec] = useState("0.001");
  const [txids, setTxids] = useState<string[]>([]);
  const [showSeed, setShowSeed] = useState(false);
  const started = useRef(false);

  const appendLog = useCallback((msg: string) => {
    setLog((l) => [...l, `${new Date().toISOString().slice(11, 19)} ${msg}`]);
  }, []);

  const boot = useCallback(
    async (fresh: boolean) => {
      setStatus("loading");
      try {
        const stored = fresh ? null : getStoredSeed();
        if (fresh) clearStoredSeed();
        appendLog("Loading WebZjs wasm module + thread pool...");
        const h = await initWallet(stored ?? undefined);
        setHandle(h);
        appendLog(
          `Wallet ready (${stored ? "restored" : "new"}), birthday height ${h.birthdayHeight}`,
        );
        appendLog(`Unified address: ${h.address}`);
        setStatus("ready");
      } catch (e) {
        appendLog(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
        setStatus("error");
      }
    },
    [appendLog],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void boot(false);
  }, [boot]);

  const doSync = useCallback(async () => {
    if (!handle) return;
    setSyncing(true);
    appendLog("Syncing with testnet lightwalletd...");
    try {
      await handle.wallet.sync();
      const b = await getBalance(handle);
      setBalance(b);
      appendLog(
        b
          ? `Synced. Tip ${b.chainTipHeight}, scanned ${b.fullyScannedHeight}. ` +
              `Orchard ${b.orchardZatoshis} zat, Sapling ${b.saplingZatoshis} zat, transparent ${b.unshieldedZatoshis} zat`
          : "Synced, no summary available yet",
      );
    } catch (e) {
      appendLog(`SYNC ERROR: ${e instanceof Error ? e.message : String(e)}`);
    }
    setSyncing(false);
  }, [handle, appendLog]);

  const doSend = useCallback(async () => {
    if (!handle) return;
    const amount = Number(amountZec);
    if (!Number.isFinite(amount) || amount <= 0) {
      appendLog("BLOCKED: invalid amount");
      return;
    }
    if (!isTestnetShieldedCapableAddress(toAddress.trim())) {
      appendLog(
        "BLOCKED: recipient must be a testnet shielded-capable address (utest1... or ztestsapling1...)",
      );
      return;
    }
    setSending(true);
    appendLog(
      `Proposing shielded transfer of ${amount} TAZ (${zecToZatoshis(amount)} zat)...`,
    );
    try {
      const ids = await sendShielded(
        handle,
        toAddress.trim(),
        zecToZatoshis(amount),
      );
      setTxids((t) => [...t, ...ids]);
      appendLog(`Broadcast OK. txid(s): ${ids.join(", ")}`);
    } catch (e) {
      appendLog(`SEND ERROR: ${e instanceof Error ? e.message : String(e)}`);
    }
    setSending(false);
  }, [handle, toAddress, amountZec, appendLog]);

  return (
    <main style={{ maxWidth: 860, margin: "0 auto", padding: 24 }}>
      <div
        style={{
          background: "#7a5c00",
          color: "#fff",
          padding: "6px 12px",
          borderRadius: 6,
          marginBottom: 16,
          fontWeight: 600,
        }}
      >
        ZCASH TESTNET — TAZ has no monetary value
      </div>
      <h1>ZGuard — wallet internals (developer page)</h1>
      <p style={{ opacity: 0.8 }}>
        WebZjs (librustzcash → Wasm) running entirely in this browser tab. Keys
        never leave the browser.
      </p>

      <section style={box}>
        <h2>Wallet</h2>
        <p>Status: {status}</p>
        {handle && (
          <>
            <p>Receive address (unified, testnet):</p>
            <p style={mono}>{handle.address}</p>
            <p>
              Birthday height: {handle.birthdayHeight}{" "}
              <button onClick={() => setShowSeed((s) => !s)}>
                {showSeed ? "Hide" : "Show"} seed (local only)
              </button>{" "}
              <button onClick={() => boot(true)}>New wallet</button>
            </p>
            {showSeed && <p style={mono}>{handle.seedPhrase}</p>}
          </>
        )}
      </section>

      <section style={box}>
        <h2>Sync &amp; balance</h2>
        <button onClick={doSync} disabled={!handle || syncing}>
          {syncing ? "Syncing..." : "Sync now"}
        </button>
        {balance && (
          <ul>
            <li>Chain tip: {balance.chainTipHeight}</li>
            <li>Fully scanned: {balance.fullyScannedHeight}</li>
            <li>
              Shielded (Orchard):{" "}
              {balance.orchardZatoshis / ZATOSHIS_PER_ZEC} TAZ
            </li>
            <li>
              Shielded (Sapling):{" "}
              {balance.saplingZatoshis / ZATOSHIS_PER_ZEC} TAZ
            </li>
            <li>
              Transparent: {balance.unshieldedZatoshis / ZATOSHIS_PER_ZEC} TAZ
            </li>
          </ul>
        )}
      </section>

      <section style={box}>
        <h2>Send shielded (testnet)</h2>
        <p>
          <input
            style={{ width: "100%" }}
            placeholder="utest1... or ztestsapling1..."
            value={toAddress}
            onChange={(e) => setToAddress(e.target.value)}
          />
        </p>
        <p>
          <input
            style={{ width: 120 }}
            value={amountZec}
            onChange={(e) => setAmountZec(e.target.value)}
          />{" "}
          TAZ{" "}
          <button onClick={doSend} disabled={!handle || sending || syncing}>
            {sending ? "Proving + signing..." : "Send shielded"}
          </button>
        </p>
        {txids.map((id) => (
          <p key={id} style={mono}>
            txid: {id} —{" "}
            <a
              href={`${TESTNET_EXPLORER_TX_URL}${id}`}
              target="_blank"
              rel="noreferrer"
            >
              view on explorer
            </a>
          </p>
        ))}
      </section>

      <section style={box}>
        <h2>Log</h2>
        <div style={{ ...mono, whiteSpace: "pre-wrap" }}>{log.join("\n")}</div>
      </section>
    </main>
  );
}
