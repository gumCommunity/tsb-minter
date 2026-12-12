// Types of tin.js v1 (https://tin.bar/tin/v1.js), loaded by a <script> tag in index.html.
import type { Collection, Jetton, Nft, NftPage, PageOptions, Transfer } from './api';

// Copied from the tin.bar repository (apps/web/public/tin/v1.d.ts); keep in sync when tin.js changes.

export type TinErrorCode =
    | 'unsupported'
    | 'bad_params'
    | 'user_rejected'
    | 'not_signed_in'
    | 'wallet_mismatch'
    | 'busy'
    | 'rate_limited'
    | 'too_large'
    | 'not_in_tinbar'
    | 'timeout'
    | 'not_found'
    | 'network'
    | 'unavailable'
    | 'internal';

export interface TinError extends Error {
    name: 'TinError';
    code: TinErrorCode;
}

export interface TinContext {
    v: number;
    app: { slug: string; name: string };
    /**
     * Signed in on tin.bar: wallet address `UQ…` and how many messages its wallet signs in one transfer
     * (v4 — 4, W5 — up to 32; older tin.bar — missing, then 4); null — guest.
     */
    user: { wallet: string; maxMessages?: number } | null;
    lang: string;
    theme: { scheme: 'light' | 'dark' };
    /** Opened from a collection page (`EQ…`). */
    from: { collection: string } | null;
    platform: 'mobile' | 'desktop';
    /**
     * Signed string about the signed-in user for your server (JWT EdDSA, valid for 1 hour). Verify
     * it on the server: `server/verifyInitData.ts`. null — guest or not received yet (a fresh one
     * comes with `getContext()` and the `walletChanged` event).
     */
    initData?: string | null;
}

export interface TinTxMessage {
    /** Recipient address (bounce flag is taken from the address form, as in TON Connect). */
    address: string;
    /** Nanotons, integer as a string. */
    amount: string;
    /** BOC, base64. */
    payload?: string;
    stateInit?: string;
}

export interface TinTx {
    /** Unix seconds; at most 5 minutes ahead (default: now + 5 minutes). */
    validUntil?: number;
    /** 1 to `Session.maxMessages` messages (what the signed-in wallet signs at once). */
    messages: TinTxMessage[];
}

export type TinEvent = 'walletChanged' | 'themeChanged' | 'visibilityChanged' | 'tonAccount';

/** TON account. `nonexist` — no account (for example, a burned NFT). */
export interface TinAccount {
    /** `0:hex`, lowercase. */
    raw: string;
    /** Nanotons, integer as a string. */
    balance: string;
    status: 'active' | 'uninit' | 'frozen' | 'nonexist';
    lastTxLt: string | null;
    lastTxHash: string | null;
    codeHash: string | null;
}

/** Get-method stack item, as in toncenter v3: `{ type: 'num', value: '0x…' }`, `cell` (cells and slices) — BOC base64. */
export interface TinStackItem {
    type: string;
    value?: unknown;
}

export interface TinGetMethodResult {
    /** 0 — success; otherwise the TVM exit code (11 — no such method). */
    exitCode: number;
    gasUsed: number | null;
    stack: TinStackItem[];
}

export type TinStackArg = { type: 'num' | 'cell' | 'slice'; value: string | number | bigint };

export interface TinApi {
    readonly version: 1;
    /** The page is inside a frame (maybe tin.bar; known for sure after `ready()`). */
    readonly inTinBar: boolean;
    readonly context: TinContext | null;
    /**
     * Hides the tin.bar loader: call it once the first screen is drawn (in the context theme) —
     * until then tin.bar keeps its loader (at most 2 s after load). true — inside tin.bar, false —
     * opened on its own.
     */
    ready(): Promise<boolean>;
    getContext(): Promise<TinContext>;
    close(): Promise<true>;
    openLink(url: string): Promise<true>;
    wallet: {
        connect(): Promise<{ wallet: string }>;
        sendTransaction(tx: TinTx): Promise<{ boc: string }>;
    };
    on(event: TinEvent, fn: (data: unknown) => void): () => void;
    /**
     * NFT data from the tin.bar open API (read-only, works outside tin.bar too). This template uses
     * its own typed client instead (`src/tin/api.ts`, `s.nft`): it also works if tin.js did not load.
     */
    /**
     * TON network: account and get-methods from the tin.bar warehouse (its own states and TVM);
     * retries by itself when tin.bar is overloaded — no keys needed.
     */
    ton: {
        account(address: string): Promise<TinAccount>;
        runGetMethod(address: string, method: string, args?: TinStackArg[]): Promise<TinGetMethodResult>;
        /**
         * Watch an account (inside tin.bar): `fn` gets its state right away and on every change (a new
         * transaction, the account is gone — e.g. an NFT was burned). Resolves with "stop watching".
         * At most 10 accounts at once.
         */
        watch(address: string, fn: (account: TinAccount) => void): Promise<() => void>;
        /** Jetton balances of a wallet (scam hidden unless `scam: true`). */
        jettons(address: string, o?: { master?: string; scam?: boolean }): Promise<{ items: Jetton[] }>;
    };
    nft: {
        /** Re-read an NFT from the network now (after your own transfer). */
        refresh(address: string): Promise<{ queued: boolean }>;
        item(address: string): Promise<Nft>;
        history(address: string, page?: PageOptions): Promise<{ transfers: Transfer[]; cursor: string | null }>;
        ofWallet(address: string, o?: PageOptions & { collection?: string | string[] }): Promise<NftPage>;
        /** NFT of the signed-in user (guest — `not_signed_in`, outside tin.bar — `not_in_tinbar`). */
        mine(o?: PageOptions & { collection?: string | string[] }): Promise<NftPage>;
        collection(address: string): Promise<Collection>;
        items(collection: string, o?: PageOptions & { traits?: string[] }): Promise<NftPage>;
    };
}

declare global {
    interface Window {
        /** Missing if https://tin.bar/tin/v1.js failed to load. */
        Tin?: TinApi;
    }
}
