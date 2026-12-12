// tin.bar open API v1 (read-only NFT data). One client for the page and for your server:
//  - page (no key): works inside tin.bar and on its own; anyone may read, 120 requests/min per IP;
//  - server (secret key `tin_sk_…`): 600 requests/min per app. Never pass the key in a browser.
// No dependencies: browsers and Node 18+ (fetch).

export interface Amount {
    /** `TON` or a jetton master address. */
    currency: string;
    symbol: string;
    decimals: number;
    /** Integer string in the smallest units (`decimals`). */
    amount: string;
}

export interface Media {
    thumb: string | null;
    large: string | null;
    animation: { kind: 'lottie' | 'video'; url: string } | null;
}

/** A listing on the tin.bar market. */
export interface Sale {
    kind: 'sale' | 'auction';
    contract: string;
    seller: string;
    prices: Amount[];
    auction: {
        currency: string;
        symbol: string;
        decimals: number;
        minBid: string;
        lastBid: string | null;
        nextMinBid: string;
        bids: number;
        endTime: string;
    } | null;
    ended: boolean;
}

export interface Nft {
    address: string;
    /** `0:hex`, lowercase. */
    raw: string;
    collection: { address: string; name: string | null };
    index: string;
    name: string | null;
    description: string | null;
    media: Media;
    attributes: { type: string; value: string }[];
    /** Owner (the seller if it is on sale); null — burned. */
    owner: string | null;
    sale: Sale | null;
    /** Metadata URL of the NFT (its kind in the collection, without a get-method); null — unknown. */
    content: string | null;
    nsfw: boolean;
    scam: boolean;
    updatedAt: string;
}

export interface Collection {
    address: string;
    raw: string;
    name: string | null;
    description: string | null;
    media: Media;
    cover: string | null;
    owner: string | null;
    links: string[];
    itemsCount: number;
    total: number | null;
    ownersCount: number | null;
    complete: boolean;
    market: { listed: number; floors: Amount[]; sales: number; volumes: Amount[] } | null;
}

/** Jetton balance of a wallet. */
export interface Jetton {
    /** Jetton master (`EQ…`). */
    master: string;
    /** The owner's jetton wallet (`EQ…`): a jetton transfer is a message to it. */
    wallet: string;
    /** Integer string in the smallest units (`decimals`). */
    balance: string;
    symbol: string | null;
    name: string | null;
    decimals: number;
    image: string | null;
    /** Marked as scam (by the indexer, or a link in its name) — hidden unless asked. */
    scam: boolean;
    nsfw: boolean;
}

export interface Transfer {
    txHash: string;
    nft: string;
    collection: string;
    /** null — minted. */
    from: string | null;
    /** null — burned. */
    to: string | null;
    lt: string;
    at: string;
    comment: string | null;
}

/** Next page: pass `cursor` from the previous answer; `cursor: null` — the last page. */
export interface PageOptions {
    limit?: number;
    cursor?: string;
}
export interface NftPage {
    items: Nft[];
    cursor: string | null;
}

export type ApiErrorCode = 'bad_params' | 'unauthorized' | 'forbidden' | 'not_found' | 'rate_limited' | 'network' | 'internal';

export class TinbarApiError extends Error {
    readonly code: ApiErrorCode;
    readonly status: number;
    constructor(code: ApiErrorCode, status: number, message?: string) {
        super(message || code);
        this.name = 'TinbarApiError';
        this.code = code;
        this.status = status;
    }
}

export interface ApiOptions {
    /** `https://tin.bar` (default). */
    origin?: string;
    /** Secret key — server only. */
    key?: string;
    fetch?: typeof fetch;
}

const CODES: Record<number, ApiErrorCode> = {
    400: 'bad_params',
    401: 'unauthorized',
    403: 'forbidden',
    404: 'not_found',
    429: 'rate_limited',
};

export function createTinbarApi(opts: ApiOptions = {}) {
    const base = `${(opts.origin ?? 'https://tin.bar').replace(/\/$/, '')}/api/v1`;
    const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));

    async function get<T>(path: string, query: Record<string, unknown> = {}, method: 'GET' | 'POST' = 'GET'): Promise<T> {
        const q = new URLSearchParams();
        for (const [k, v] of Object.entries(query)) {
            for (const x of Array.isArray(v) ? v : [v]) if (x !== undefined && x !== null && x !== '') q.append(k, String(x));
        }
        const url = `${base}${path}${q.size ? `?${q}` : ''}`;
        let res: Response;
        try {
            res = await doFetch(url, {
                method,
                credentials: 'omit',
                headers: opts.key ? { authorization: `Bearer ${opts.key}` } : {},
            });
        } catch (e) {
            throw new TinbarApiError('network', 0, (e as Error).message);
        }
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        if (!res.ok || !body) throw new TinbarApiError(CODES[res.status] ?? 'internal', res.status, body?.error?.message);
        return body as T;
    }
    const seg = (a: string) => `/${encodeURIComponent(a)}`;

    return {
        /** With a key: which app the key belongs to. */
        app: () => get<{ app: { id: number; slug: string; name: string; origin: string; status: string; verified: boolean } }>('/app').then((r) => r.app),
        /** Jetton balances of a wallet (tin.bar keeps them fresh from the network-wide feed). */
        jettons: (address: string, o: { master?: string; scam?: boolean } = {}) =>
            get<{ items: Jetton[] }>(`/wallets${seg(address)}/jettons`, { master: o.master, scam: o.scam ? '1' : undefined }).then(
                (r) => r.items,
            ),
        nft: {
            /** Re-read an NFT from the network now (after your own transfer): 10 a minute. */
            refresh: (address: string) => get<{ queued: boolean }>(`/nfts${seg(address)}/refresh`, {}, 'POST'),
            item: (address: string) => get<{ nft: Nft }>(`/nfts${seg(address)}`).then((r) => r.nft),
            history: (address: string, o: PageOptions = {}) =>
                get<{ transfers: Transfer[]; cursor: string | null }>(`/nfts${seg(address)}/history`, { ...o }),
            ofWallet: (address: string, o: PageOptions & { collection?: string | string[] } = {}) =>
                get<NftPage>(`/wallets${seg(address)}/nfts`, { limit: o.limit, cursor: o.cursor, collection: o.collection }),
            collection: (address: string) => get<{ collection: Collection }>(`/collections${seg(address)}`).then((r) => r.collection),
            items: (collection: string, o: PageOptions & { traits?: string[] } = {}) =>
                get<NftPage>(`/collections${seg(collection)}/nfts`, { limit: o.limit, cursor: o.cursor, trait: o.traits }),
        },
    };
}

export type TinbarApi = ReturnType<typeof createTinbarApi>;
