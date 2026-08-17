// Minimal type declarations for the vendored WebZjs wasm-pack package,
// loaded at runtime from /webzjs/webzjs-wallet/webzjs_wallet.js.
// Mirrors the subset of the generated webzjs_wallet.d.ts used by ZGuard.

export interface Proposal {
  free(): void;
  describe(): unknown;
}

export interface WalletSummary {
  toJSON(): object;
  free(): void;
  chain_tip_height: number;
  fully_scanned_height: number;
  readonly account_balances: [number, AccountBalance][];
}

export interface AccountBalance {
  sapling_balance: number;
  orchard_balance: number;
  unshielded_balance: number;
}

export interface WebWallet {
  free(): void;
  create_account(
    account_name: string,
    seed_phrase: string,
    account_hd_index: number,
    birthday_height?: number | null,
  ): Promise<number>;
  sync(): Promise<void>;
  get_wallet_summary(): Promise<WalletSummary | undefined>;
  propose_transfer(
    account_id: number,
    to_address: string,
    value: bigint,
  ): Promise<Proposal>;
  create_proposed_transactions(
    proposal: Proposal,
    seed_phrase: string,
    account_hd_index: number,
  ): Promise<Uint8Array>;
  send_authorized_transactions(txids: Uint8Array): Promise<void>;
  get_current_address(account_id: number): Promise<string>;
  get_latest_block(): Promise<bigint>;
  db_to_bytes(): Promise<Uint8Array>;
}

export interface WebZjsWalletModule {
  default(module_or_path?: unknown): Promise<unknown>;
  initThreadPool(num_threads: number): Promise<unknown>;
  start(): void;
  generate_seed_phrase(): string;
  WebWallet: new (
    network: string,
    lightwalletd_url: string,
    min_confirmations_trusted: number,
    min_confirmations_untrusted: number,
    db_bytes?: Uint8Array | null,
  ) => WebWallet;
}
