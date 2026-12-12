// The app works inside tin.bar only: the user is already signed in on tin.bar, every transfer is
// confirmed in the tin.bar window and then in the wallet. Opened anywhere else, `startSession()`
// returns null and the page shows "Open in tin.bar" (see main.ts). For local development
// (`npm run dev`) a fake tin.bar is used instead (src/tin/devTin.ts) — it is not in the build.
// The app code talks to `Session` only.

import { createTinbarApi, type Jetton, type NftPage, type PageOptions, type TinbarApi } from './api';
import type { TinApi, TinContext, TinErrorCode, TinTx } from './tin';

export type Scheme = 'light' | 'dark';

export class WalletError extends Error {
    readonly code: TinErrorCode;
    constructor(code: TinErrorCode, message?: string) {
        super(message || code);
        this.name = 'WalletError';
        this.code = code;
    }
}

/** NFT data from the tin.bar open API (read-only). */
export type NftData = TinbarApi['nft'] & {
    /** NFT of the signed-in wallet (not signed in — `not_signed_in`). */
    mine(o?: PageOptions & { collection?: string | string[] }): Promise<NftPage>;
};

/** Jetton balances (scam hidden unless `scam: true`). */
export interface JettonData {
    /** Jettons of the signed-in wallet (not signed in — `not_signed_in`). */
    mine(o?: { master?: string; scam?: boolean }): Promise<Jetton[]>;
    of(address: string, o?: { master?: string; scam?: boolean }): Promise<Jetton[]>;
}

export interface Session {
    /** tin.bar context: app, platform, `from.collection` when opened from a collection page. */
    readonly context: TinContext;
    /** tin.bar language (`ru`, `en`, …). */
    readonly lang: string;
    readonly scheme: Scheme;
    /** User-friendly address (`UQ…`) or null — a guest. Show it; do not trust it on a server. */
    readonly wallet: string | null;
    /**
     * How many messages the signed-in wallet signs in one transfer: 4 for v4 wallets, up to 32 for W5
     * (tin.bar learns it from the wallet; unknown — 4). More in one `sendTransaction` — `bad_params`;
     * split the work into several transfers instead.
     */
    readonly maxMessages: number;
    /**
     * Signed in: a string signed by tin.bar for your server (JWT, 1 hour). Send it to your server and
     * verify it there (`server/verifyInitData.ts`). null — a guest.
     */
    readonly initData: string | null;
    /** A fresh `initData` (asks tin.bar again; the one in `initData` may be close to expiry). */
    getInitData(): Promise<string | null>;
    /** Sign in on tin.bar (its window); resolves with the address. */
    connect(): Promise<string>;
    /** Same format as TON Connect. Confirmed in the tin.bar window and the wallet; resolves with the BOC. */
    sendTransaction(tx: TinTx): Promise<{ boc: string }>;
    /** Opens a link after the tin.bar "Leave to …?" window (tin.bar links — inside tin.bar). */
    openLink(url: string): Promise<void>;
    /** Closes the mini app (like "×" on tin.bar). */
    close(): Promise<void>;
    /** Wallet or theme changed. Returns unsubscribe. */
    onChange(fn: (s: Session) => void): () => void;
    /** NFT data: `s.nft.mine()`, `item`, `ofWallet`, `collection`, `items`, `history`. */
    readonly nft: NftData;
    /** Jetton balances: `s.jettons.mine()`, `s.jettons.of(address)`. */
    readonly jettons: JettonData;
    /**
     * TON network: `s.ton.account(address)`, `s.ton.runGetMethod(address, method, args)` — from the
     * tin.bar warehouse; `s.ton.watch(address, fn)` — changes without polling. tin.js retries under
     * load; errors — `WalletError` (`rate_limited`, `network`, …).
     */
    readonly ton: TinApi['ton'];
}

export interface SessionOptions {
    /** Default — `window.Tin` from https://tin.bar/tin/v1.js (or the fake one in development). */
    tin?: TinApi;
    /** tin.bar address for NFT data (`https://tin.bar`). */
    tinbarOrigin?: string;
    /** For tests: fetch of the NFT data client. */
    fetch?: typeof fetch;
}

/**
 * Limits of tin.bar (`checkBridgeTx`): checked here too, so a wrong transfer fails before any window.
 * `messages` — the tin.bar ceiling; the wallet's own limit is `Session.maxMessages` (unknown — `defaultMessages`).
 */
export const TX_LIMITS = { messages: 32, defaultMessages: 4, validSec: 300 } as const;
const NANO_RE = /^(0|[1-9]\d{0,29})$/;

/** The wallet's limit from the context: a whole number within the tin.bar ceiling; unknown — 4. */
export const maxMessagesOf = (user: { maxMessages?: number } | null | undefined): number => {
    const n = user?.maxMessages;
    return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? Math.min(n, TX_LIMITS.messages) : TX_LIMITS.defaultMessages;
};

export function checkTx(
    tx: TinTx,
    nowSec = Math.floor(Date.now() / 1000),
    maxMessages: number = TX_LIMITS.defaultMessages,
): Required<TinTx> {
    const list = tx?.messages;
    if (!Array.isArray(list) || list.length < 1 || list.length > maxMessages) {
        throw new WalletError('bad_params', `messages: 1 to ${maxMessages} (this wallet's limit)`);
    }
    list.forEach((m, i) => {
        if (!m || typeof m.address !== 'string' || !m.address) throw new WalletError('bad_params', `messages[${i}].address`);
        if (typeof m.amount !== 'string' || !NANO_RE.test(m.amount)) {
            throw new WalletError('bad_params', `messages[${i}].amount: nanotons as an integer string`);
        }
    });
    const max = nowSec + TX_LIMITS.validSec;
    if (tx.validUntil !== undefined && tx.validUntil <= nowSec) throw new WalletError('bad_params', 'validUntil: already passed');
    return { validUntil: Math.min(tx.validUntil ?? max, max), messages: list };
}

/** Inside tin.bar — the session; anywhere else — null (show "Open in tin.bar"). */
export async function startSession(opts: SessionOptions = {}): Promise<Session | null> {
    const tin = 'tin' in opts ? opts.tin : window.Tin;
    if (!tin) return null;
    // outside tin.bar getContext fails (not_in_tinbar). tin.ready() is NOT called here: it hides
    // tin.bar's loader, so the app calls it once its first screen is drawn (main.ts)
    let ctx: TinContext;
    try {
        ctx = await tin.getContext();
    } catch {
        return null;
    }
    const s = tinbarSession(tin, ctx);
    const api = createTinbarApi({ origin: opts.tinbarOrigin, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
    (s as Mutable<Session>).jettons = {
        of: (address, o = {}) => api.jettons(address, o),
        mine: (o = {}) => (s.wallet ? api.jettons(s.wallet, o) : Promise.reject(new WalletError('not_signed_in'))),
    };
    (s as Mutable<Session>).nft = {
        ...api.nft,
        mine: (o = {}) => (s.wallet ? api.nft.ofWallet(s.wallet, o) : Promise.reject(new WalletError('not_signed_in'))),
    };
    return s;
}

// ---------- inside tin.bar ----------

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function toWalletError(e: unknown): WalletError {
    if (e instanceof WalletError) return e;
    const err = e as { name?: string; code?: string; message?: string } | null;
    if (err?.name === 'TinError' && err.code) return new WalletError(err.code as TinErrorCode, err.message);
    return new WalletError('internal', err?.message ?? String(e));
}

async function wrap<T>(p: Promise<T>): Promise<T> {
    try {
        return await p;
    } catch (e) {
        throw toWalletError(e);
    }
}

export function tinbarSession(tin: TinApi, context: TinContext): Session {
    const fns = new Set<(s: Session) => void>();
    const emit = () => {
        for (const fn of [...fns]) fn(s);
    };
    const s: Mutable<Session> = {
        context,
        lang: context.lang,
        scheme: context.theme?.scheme === 'dark' ? 'dark' : 'light',
        wallet: context.user?.wallet ?? null,
        maxMessages: maxMessagesOf(context.user),
        initData: context.initData ?? null,
        async getInitData() {
            const fresh = await wrap(tin.getContext());
            s.initData = fresh.initData ?? null;
            return s.initData;
        },
        async connect() {
            if (s.wallet) return s.wallet;
            const { wallet } = await wrap(tin.wallet.connect());
            setWallet(wallet);
            return wallet;
        },
        sendTransaction: (tx) => wrap(tin.wallet.sendTransaction(checkTx(tx, undefined, s.maxMessages))),
        async openLink(url) {
            await wrap(tin.openLink(url));
        },
        async close() {
            await wrap(tin.close());
        },
        onChange(fn) {
            fns.add(fn);
            return () => void fns.delete(fn);
        },
        nft: null as unknown as NftData, // set by startSession
        jettons: null as unknown as JettonData, // set by startSession
        ton: {
            account: (address) => wrap(tin.ton.account(address)),
            runGetMethod: (address, method, args) => wrap(tin.ton.runGetMethod(address, method, args)),
            watch: (address, fn) => wrap(tin.ton.watch(address, fn)),
            jettons: (address, o) => wrap(tin.ton.jettons(address, o)),
        },
    };
    const setWallet = (w: string | null): boolean => {
        if (s.wallet === w) return false;
        s.wallet = w;
        emit();
        return true;
    };
    tin.on('walletChanged', (d) => {
        const data = d as { wallet?: string | null; initData?: string | null; maxMessages?: number } | null;
        s.initData = data?.initData ?? null;
        const max = maxMessagesOf(data?.wallet ? data : null);
        const changed = max !== s.maxMessages;
        s.maxMessages = max;
        if (!setWallet(data?.wallet ?? null) && changed) emit(); // same wallet, its limit became known
    });
    tin.on('themeChanged', (d) => {
        const scheme = (d as { scheme?: string } | null)?.scheme;
        if ((scheme === 'light' || scheme === 'dark') && scheme !== s.scheme) {
            s.scheme = scheme;
            emit();
        }
    });
    return s;
}
