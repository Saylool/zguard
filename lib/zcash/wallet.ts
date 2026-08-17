"use client";

// Client-side-only wrapper around the vendored WebZjs wasm package.
//
// SECURITY: everything in this file runs exclusively in the browser.
// The seed phrase and all spending authority never leave this context —
// they are never sent to any server, API route, or LLM.

import type { WebWallet, WebZjsWalletModule } from "@/types/webzjs";
import { LIGHTWALLETD_PROXY_URL, ZCASH_NETWORK, txidToHex } from "./network";

const WALLET_MODULE_URL = "/webzjs/webzjs-wallet/webzjs_wallet.js";

// localStorage keys (testnet-only demo persistence; a production build would
// encrypt the seed at rest or keep it in a hardware/extension signer).
const SEED_KEY = "zguard.testnet.seed";
const BIRTHDAY_KEY = "zguard.testnet.birthday";

let modulePromise: Promise<WebZjsWalletModule> | null = null;

async function loadModule(): Promise<WebZjsWalletModule> {
  if (!modulePromise) {
    modulePromise = (async () => {
      // Indirect dynamic import so the bundler (webpack/turbopack) leaves the
      // runtime URL untouched and the browser fetches the vendored module
      // directly from /public.
      const dynamicImport = new Function(
        "u",
        "return import(u)",
      ) as (u: string) => Promise<unknown>;
      const mod = (await dynamicImport(
        WALLET_MODULE_URL,
      )) as WebZjsWalletModule;
      await mod.default();
      await mod.initThreadPool(
        Math.min(navigator.hardwareConcurrency || 4, 8),
      );
      return mod;
    })();
  }
  return modulePromise;
}

export interface WalletHandle {
  wallet: WebWallet;
  accountId: number;
  seedPhrase: string;
  address: string;
  birthdayHeight: number;
}

export async function getLatestBlockHeight(): Promise<number> {
  const mod = await loadModule();
  const wallet = new mod.WebWallet(ZCASH_NETWORK, LIGHTWALLETD_PROXY_URL, 1, 1);
  const height = await wallet.get_latest_block();
  return Number(height);
}

export function getStoredSeed(): { seed: string; birthday: number } | null {
  const seed = localStorage.getItem(SEED_KEY);
  const birthday = localStorage.getItem(BIRTHDAY_KEY);
  if (!seed || !birthday) return null;
  return { seed, birthday: Number(birthday) };
}

export function clearStoredSeed(): void {
  localStorage.removeItem(SEED_KEY);
  localStorage.removeItem(BIRTHDAY_KEY);
}

export async function initWallet(restore?: {
  seed: string;
  birthday: number;
}): Promise<WalletHandle> {
  const mod = await loadModule();
  const wallet = new mod.WebWallet(ZCASH_NETWORK, LIGHTWALLETD_PROXY_URL, 1, 1);

  let seedPhrase: string;
  let birthdayHeight: number;
  if (restore) {
    seedPhrase = restore.seed;
    birthdayHeight = restore.birthday;
  } else {
    seedPhrase = mod.generate_seed_phrase();
    birthdayHeight = Number(await wallet.get_latest_block());
    localStorage.setItem(SEED_KEY, seedPhrase);
    localStorage.setItem(BIRTHDAY_KEY, String(birthdayHeight));
  }

  const accountId = await wallet.create_account(
    "zguard-testnet",
    seedPhrase,
    0,
    birthdayHeight,
  );
  const address = await wallet.get_current_address(accountId);
  return { wallet, accountId, seedPhrase, address, birthdayHeight };
}

export interface BalanceSummary {
  chainTipHeight: number;
  fullyScannedHeight: number;
  saplingZatoshis: number;
  orchardZatoshis: number;
  unshieldedZatoshis: number;
}

export async function getBalance(
  handle: WalletHandle,
): Promise<BalanceSummary | null> {
  const summary = await handle.wallet.get_wallet_summary();
  if (!summary) return null;
  const json = summary.toJSON() as {
    chain_tip_height: number;
    fully_scanned_height: number;
    account_balances: [
      number,
      {
        sapling_balance: number;
        orchard_balance: number;
        unshielded_balance: number;
      },
    ][];
  };
  const entry = json.account_balances.find(([id]) => id === handle.accountId);
  return {
    chainTipHeight: json.chain_tip_height,
    fullyScannedHeight: json.fully_scanned_height,
    saplingZatoshis: entry ? entry[1].sapling_balance : 0,
    orchardZatoshis: entry ? entry[1].orchard_balance : 0,
    unshieldedZatoshis: entry ? entry[1].unshielded_balance : 0,
  };
}

// Propose → prove+sign (in-browser webworker) → broadcast. Returns txids (hex).
export async function sendShielded(
  handle: WalletHandle,
  toAddress: string,
  valueZatoshis: bigint,
  onPhase?: (phase: "signing" | "broadcasting") => void,
): Promise<string[]> {
  onPhase?.("signing");
  const proposal = await handle.wallet.propose_transfer(
    handle.accountId,
    toAddress,
    valueZatoshis,
  );
  const txidsFlat = await handle.wallet.create_proposed_transactions(
    proposal,
    handle.seedPhrase,
    0,
  );
  onPhase?.("broadcasting");
  await handle.wallet.send_authorized_transactions(txidsFlat);
  const txids: string[] = [];
  for (let i = 0; i + 32 <= txidsFlat.length; i += 32) {
    txids.push(txidToHex(txidsFlat.slice(i, i + 32)));
  }
  return txids;
}
