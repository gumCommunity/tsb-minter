// The adapter against the real tin.js (test/fixtures/tin-v1.js — a copy of https://tin.bar/tin/v1.js)
// and a fake tin.bar host that speaks the bridge protocol v1 (hello → init + MessageChannel → calls).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TinApi, TinContext } from '../src/tin/tin';
import { checkTx, startSession, tinbarSession, WalletError } from '../src/tin/session';

const TIN_JS = readFileSync(new URL('./fixtures/tin-v1.js', import.meta.url), 'utf8');
const HOST = 'https://tin.bar';
const USER = 'UQBvW8Z5huBkMJYdnfAEM5JqTNkuWX3diqYENkWsIL0XggGG';

type Call = { method: string; params: unknown };
type Handler = (params: unknown) => { result: unknown } | { error: { code: string; message: string } };

const context = (over: Partial<TinContext> = {}): TinContext => ({
    v: 1,
    app: { slug: 'demo', name: 'Demo' },
    user: { wallet: USER },
    lang: 'ru',
    theme: { scheme: 'dark' },
    from: null,
    platform: 'mobile',
    ...over,
});

const opened: MessagePort[] = [];
afterEach(() => {
    opened.splice(0).forEach((p) => p.close());
    vi.unstubAllGlobals();
});

/** Runs tin.js in a fake framed window whose parent is a fake tin.bar. */
function fakeTinbar(ctx: TinContext, handlers: Record<string, Handler> = {}) {
    const calls: Call[] = [];
    const appListeners: Array<(e: unknown) => void> = [];
    let hostPort: MessagePort | null = null;
    const parent = {
        postMessage(msg: { tinbar?: string }, targetOrigin: string) {
            if (targetOrigin !== HOST || msg?.tinbar !== 'hello' || hostPort) return;
            const ch = new MessageChannel();
            hostPort = ch.port1;
            opened.push(ch.port1, ch.port2);
            ch.port1.onmessage = (e: MessageEvent) => {
                const { id, method, params } = e.data as { id: number; method: string; params: unknown };
                calls.push({ method, params });
                const h = handlers[method];
                ch.port1.postMessage({ id, ...(h ? h(params) : { result: method === 'getContext' ? ctx : true }) });
            };
            const init = { source: parent, origin: HOST, data: { tinbar: 'init', v: 1, context: ctx }, ports: [ch.port2] };
            setTimeout(() => appListeners.forEach((fn) => fn(init)));
        },
    };
    const win: Record<string, unknown> = {
        parent,
        addEventListener: (type: string, fn: (e: unknown) => void) => type === 'message' && appListeners.push(fn),
    };
    vm.runInNewContext(TIN_JS, {
        window: win,
        document: { currentScript: { src: `${HOST}/tin/v1.js` } },
        URL,
        setTimeout,
        clearTimeout,
        Promise,
        Error,
    });
    return {
        tin: win.Tin as TinApi,
        calls,
        emit: (event: string, data: unknown) => hostPort!.postMessage({ event, data }),
    };
}

const tick = () => new Promise((r) => setTimeout(r, 10));

describe('inside tin.bar (real tin.js)', () => {
    it('takes wallet, language and theme from tin.bar', async () => {
        const { tin, calls } = fakeTinbar(context({ initData: 'jwt-1' }));
        const s = (await startSession({ tin }))!;
        expect(s.wallet).toBe(USER);
        expect(s.lang).toBe('ru');
        expect(s.scheme).toBe('dark');
        expect(s.initData).toBe('jwt-1');
        // ready() is the app's call once its first screen is drawn (main.ts), not the session's
        expect(calls.map((c) => c.method)).toEqual(['getContext']);
    });

    it('sends a transfer through the bridge with tin.bar limits applied', async () => {
        const { tin, calls } = fakeTinbar(context(), { 'wallet.sendTransaction': () => ({ result: { boc: 'te6c' } }) });
        const s = (await startSession({ tin }))!;
        const now = Math.floor(Date.now() / 1000);
        const res = await s.sendTransaction({ validUntil: now + 3600, messages: [{ address: USER, amount: '10000000' }] });
        expect(res).toEqual({ boc: 'te6c' });
        const p = calls.at(-1)!.params as { validUntil: number; messages: unknown[] };
        expect(calls.at(-1)!.method).toBe('wallet.sendTransaction');
        expect(p.validUntil).toBeLessThanOrEqual(now + 301);
        expect(p.messages).toEqual([{ address: USER, amount: '10000000' }]);
    });

    it('turns tin.bar errors into WalletError codes', async () => {
        const { tin } = fakeTinbar(context(), {
            'wallet.sendTransaction': () => ({ error: { code: 'user_rejected', message: 'no' } }),
        });
        const s = (await startSession({ tin }))!;
        const err = await s.sendTransaction({ messages: [{ address: USER, amount: '1' }] }).catch((e) => e);
        expect(err).toBeInstanceOf(WalletError);
        expect(err.code).toBe('user_rejected');
    });

    it('a guest signs in through tin.bar; wallet and theme events update the session', async () => {
        const { tin, emit } = fakeTinbar(context({ user: null, theme: { scheme: 'light' } }), {
            'wallet.connect': () => ({ result: { wallet: USER } }),
        });
        const s = (await startSession({ tin }))!;
        const changes = vi.fn();
        s.onChange(changes);
        expect(s.wallet).toBeNull();
        expect(await s.connect()).toBe(USER);
        expect(s.wallet).toBe(USER);
        expect(s.maxMessages).toBe(4); // older tin.bar: no number — as a v4 wallet
        emit('walletChanged', { wallet: USER, initData: 'jwt-2', maxMessages: 32 });
        await tick();
        expect(s.initData).toBe('jwt-2');
        expect(s.maxMessages).toBe(32); // the same wallet, its limit became known — a change too
        emit('walletChanged', { wallet: null, initData: null });
        emit('themeChanged', { scheme: 'dark' });
        await tick();
        expect(s.wallet).toBeNull();
        expect(s.initData).toBeNull();
        expect(s.scheme).toBe('dark');
        expect(s.maxMessages).toBe(4);
        expect(changes).toHaveBeenCalledTimes(4);
    });


    it('getInitData asks tin.bar for a fresh string', async () => {
        let n = 0;
        const { tin } = fakeTinbar(context(), {
            getContext: () => ({ result: context({ initData: `jwt-${++n}` }) }),
        });
        const s = (await startSession({ tin }))!;
        expect(s.initData).toBe('jwt-1');
        expect(await s.getInitData()).toBe('jwt-2');
        expect(s.initData).toBe('jwt-2');
    });

    it('s.jettons — of a wallet and mine; scam only when asked', async () => {
        const urls: string[] = [];
        const fetch = (async (url: string) => {
            urls.push(url);
            return new Response(JSON.stringify({ items: [{ symbol: 'USDT' }] }), { status: 200 });
        }) as unknown as typeof globalThis.fetch;
        const s = (await startSession({ tin: fakeTinbar(context()).tin, fetch }))!;
        expect(await s.jettons.mine()).toEqual([{ symbol: 'USDT' }]);
        await s.jettons.of('UQx', { master: 'EQm', scam: true });
        expect(urls).toEqual([
            `https://tin.bar/api/v1/wallets/${USER}/jettons`,
            'https://tin.bar/api/v1/wallets/UQx/jettons?master=EQm&scam=1',
        ]);
        const guest = (await startSession({ tin: fakeTinbar(context({ user: null })).tin, fetch }))!;
        await expect(guest.jettons.mine()).rejects.toMatchObject({ code: 'not_signed_in' });
    });

    it('s.nft.mine — NFT of the signed-in wallet; a guest gets not_signed_in', async () => {
        const urls: string[] = [];
        const fetch = (async (url: string) => {
            urls.push(url);
            return new Response(JSON.stringify({ items: [], cursor: null }), { status: 200 });
        }) as unknown as typeof globalThis.fetch;
        const signed = (await startSession({ tin: fakeTinbar(context()).tin, fetch }))!;
        expect(await signed.nft.mine({ limit: 3 })).toEqual({ items: [], cursor: null });
        expect(urls).toEqual([`https://tin.bar/api/v1/wallets/${USER}/nfts?limit=3`]);
        const guest = (await startSession({ tin: fakeTinbar(context({ user: null })).tin, fetch }))!;
        await expect(guest.nft.mine()).rejects.toMatchObject({ code: 'not_signed_in' });
    });

    it('openLink and close go to tin.bar', async () => {
        const { tin, calls } = fakeTinbar(context());
        const s = (await startSession({ tin }))!;
        await s.openLink('https://ton.org');
        await s.close();
        expect(calls.slice(-2)).toEqual([
            { method: 'openLink', params: { url: 'https://ton.org' } },
            { method: 'close', params: undefined },
        ]);
    });
});

describe('checkTx (same limits as tin.bar)', () => {
    const m = { address: USER, amount: '1' };
    it('1 to the wallet limit, nanotons as integer strings, validUntil within 5 minutes', () => {
        expect(() => checkTx({ messages: [] })).toThrow(WalletError);
        expect(() => checkTx({ messages: [m, m, m, m, m] })).toThrow(/messages/);
        expect(checkTx({ messages: [m, m, m, m, m] }, 1000, 32).messages).toHaveLength(5);
        expect(() => checkTx({ messages: [{ ...m, amount: '0.01' }] })).toThrow(/amount/);
        expect(() => checkTx({ messages: [{ ...m, amount: '01' }] })).toThrow(/amount/);
        expect(() => checkTx({ validUntil: 100, messages: [m] }, 200)).toThrow(/validUntil/);
        expect(checkTx({ messages: [m] }, 1000).validUntil).toBe(1300);
        expect(checkTx({ validUntil: 1100, messages: [m] }, 1000).validUntil).toBe(1100);
    });
});

describe('s.ton — TON network through tin.js', () => {
    it('passes calls to Tin.ton; its errors become WalletError codes', async () => {
        const result = { exitCode: 0, gasUsed: 5, stack: [{ type: 'num', value: '0x1' }] };
        const runGetMethod = vi.fn(async () => result);
        const busy = Object.assign(new Error('busy'), { name: 'TinError', code: 'rate_limited' });
        const tin = {
            on: () => () => {},
            ton: { runGetMethod, account: vi.fn(async () => Promise.reject(busy)) },
        } as unknown as TinApi;
        const s = tinbarSession(tin, context());
        const args = [{ type: 'num' as const, value: 255 }];
        const stop = () => {};
        (tin.ton as unknown as { watch: unknown }).watch = vi.fn(async (_a: string, fn: (x: unknown) => void) => {
            fn({ status: 'active' });
            return stop;
        });
        const seen: unknown[] = [];
        expect(await s.ton.watch('EQx', (acc) => seen.push(acc))).toBe(stop);
        expect(seen).toEqual([{ status: 'active' }]);
        expect(await s.ton.runGetMethod('EQx', 'get_denomination', args)).toBe(result);
        expect(runGetMethod).toHaveBeenCalledWith('EQx', 'get_denomination', args);
        const err = await s.ton.account('EQx').catch((e) => e);
        expect(err).toBeInstanceOf(WalletError);
        expect(err.code).toBe('rate_limited');
    });
});

describe('outside tin.bar', () => {
    it('opened on its own or tin.js did not load — no session (the page shows "Open in tin.bar")', async () => {
        const notInside = {
            getContext: async () => Promise.reject(Object.assign(new Error('x'), { code: 'not_in_tinbar' })),
        } as unknown as TinApi;
        expect(await startSession({ tin: notInside })).toBeNull();
        expect(await startSession({ tin: undefined })).toBeNull();
    });
});

describe('fake tin.bar for npm run dev', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });
    function devWindow(confirmAnswer: boolean) {
        const confirm = vi.fn(() => confirmAnswer);
        vi.stubGlobal('window', {
            matchMedia: () => ({ matches: false, addEventListener() {} }),
            confirm,
            prompt: () => null,
            open: vi.fn(),
        });
        return confirm;
    }

    it('wallet from VITE_DEV_WALLET; a transfer is only shown, not sent', async () => {
        vi.stubEnv('VITE_DEV_WALLET', USER);
        const confirm = devWindow(true);
        const { devTin } = await import('../src/tin/devTin');
        const s = (await startSession({ tin: devTin(undefined) }))!;
        expect(s.wallet).toBe(USER);
        expect(s.initData).toBeNull();
        const res = await s.sendTransaction({ messages: [{ address: USER, amount: '1' }] });
        expect(res).toEqual({ boc: 'dev-not-sent' });
        expect(confirm).toHaveBeenCalledOnce();
    });

    it('a guest: "Sign in" cancelled — user_rejected; transfer cancelled — user_rejected', async () => {
        vi.stubEnv('VITE_DEV_WALLET', '');
        devWindow(false);
        const { devTin } = await import('../src/tin/devTin');
        const s = (await startSession({ tin: devTin(undefined) }))!;
        expect(s.wallet).toBeNull();
        await expect(s.connect()).rejects.toMatchObject({ code: 'user_rejected' });
        await expect(s.sendTransaction({ messages: [{ address: USER, amount: '1' }] })).rejects.toMatchObject({
            code: 'user_rejected',
        });
    });
});
