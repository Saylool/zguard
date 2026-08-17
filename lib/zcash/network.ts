// Zcash Testnet configuration for ZGuard.
// TESTNET ONLY — never point this at mainnet infrastructure.

export const ZCASH_NETWORK = "test";

// gRPC-web proxy in front of a testnet lightwalletd (testnet.zec.rocks:443).
// WebZjs requires a gRPC-web proxy; a plain lightwalletd URL will not work
// from a browser. Fallback: self-host with `grpcwebproxy` (see WebZjs justfile
// `run-test-proxy`).
export const LIGHTWALLETD_PROXY_URL = "https://zcash-testnet.chainsafe.dev";

export const TESTNET_EXPLORER_TX_URL =
  "https://testnet.zcashexplorer.app/transactions/";

export const ZATOSHIS_PER_ZEC = 100_000_000;

export function isTestnetShieldedCapableAddress(address: string): boolean {
  return address.startsWith("utest1") || address.startsWith("ztestsapling1");
}

export function zecToZatoshis(amountZec: number): bigint {
  return BigInt(Math.round(amountZec * ZATOSHIS_PER_ZEC));
}

// Zcash txids are displayed in reverse byte order relative to their raw bytes.
export function txidToHex(txidBytes: Uint8Array): string {
  return Array.from(txidBytes)
    .reverse()
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
