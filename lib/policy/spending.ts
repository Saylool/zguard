"use client";

// MVP monthly spending state, persisted in browser localStorage.
//
// LIMITATION (documented, by design for the hackathon MVP): client-side
// accounting can be reset by clearing browser storage and is not
// production-grade financial accounting. The policy engine only depends on
// the SpendingState interface, so this module can later be replaced by a
// server-side ledger or a spending state derived from on-chain transactions
// without touching the engine.

import type { SpendingState } from "./types";

const SPEND_KEY = "zguard.spending.v1";

export function currentMonthKey(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function loadSpendingState(now: Date = new Date()): SpendingState {
  const monthKey = currentMonthKey(now);
  try {
    const raw = localStorage.getItem(SPEND_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { monthKey: string; spentZatoshis: string };
      if (parsed.monthKey === monthKey && /^\d+$/.test(parsed.spentZatoshis)) {
        return { monthKey, spentZatoshis: BigInt(parsed.spentZatoshis) };
      }
    }
  } catch {
    // Corrupt state: fall through to a fresh month.
  }
  return { monthKey, spentZatoshis: 0n };
}

export function recordSpend(
  amountZatoshis: bigint,
  now: Date = new Date(),
): SpendingState {
  const state = loadSpendingState(now);
  const next: SpendingState = {
    monthKey: state.monthKey,
    spentZatoshis: state.spentZatoshis + amountZatoshis,
  };
  localStorage.setItem(
    SPEND_KEY,
    JSON.stringify({ monthKey: next.monthKey, spentZatoshis: next.spentZatoshis.toString() }),
  );
  return next;
}

export function resetSpending(): SpendingState {
  localStorage.removeItem(SPEND_KEY);
  return { monthKey: currentMonthKey(), spentZatoshis: 0n };
}
