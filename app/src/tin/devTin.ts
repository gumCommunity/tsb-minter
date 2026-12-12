// A fake tin.bar for `npm run dev` on your computer (tin.bar opens published https sites only).
// main.ts imports it only when `import.meta.env.DEV` — it is not in the production build.
//  - wallet: VITE_DEV_WALLET from .env.local (empty — a guest; "Sign in" asks for an address),
//    how many messages it signs at once: VITE_DEV_MAX_MESSAGES (default 4, a W5 wallet — 32);
//  - a transfer is not sent anywhere: it is shown in a confirm window and in the console;
//  - NFT data is real (tin.bar open API).
import type { TinApi, TinContext, TinEvent } from './tin';

const tinError = (code: string, message?: string) =>
    Object.assign(new Error(message || code), { name: 'TinError', code });

export function devTin(real: TinApi | undefined): TinApi {
    const env = import.meta.env;
    let wallet: string | null = env.VITE_DEV_WALLET || null;
    const listeners = new Map<TinEvent, Set<(data: unknown) => void>>();
    const emit = (event: TinEvent, data: unknown) => listeners.get(event)?.forEach((fn) => fn(data));
    const dark = window.matchMedia('(prefers-color-scheme: dark)');
    dark.addEventListener('change', () => emit('themeChanged', { scheme: dark.matches ? 'dark' : 'light' }));

    const context = (): TinContext => ({
        v: 1,
        app: { slug: 'dev', name: 'Dev' },
        user: wallet ? { wallet, maxMessages: Number(env.VITE_DEV_MAX_MESSAGES) || 4 } : null,
        lang: env.VITE_DEV_LANG || (navigator.language || 'en').slice(0, 2),
        theme: { scheme: dark.matches ? 'dark' : 'light' },
        from: null,
        platform: window.matchMedia('(pointer: coarse)').matches ? 'mobile' : 'desktop',
        initData: null, // signed by tin.bar only: test your server inside tin.bar
    });

    console.info('[dev tin.bar] fake tin.bar: transfers are not sent; wallet =', wallet ?? 'guest');
    return {
        version: 1,
        inTinBar: true,
        get context() {
            return context();
        },
        ready: async () => true,
        getContext: async () => context(),
        close: async () => {
            console.info('[dev tin.bar] close()');
            return true;
        },
        openLink: async (url) => {
            window.open(url, '_blank', 'noopener');
            return true;
        },
        wallet: {
            async connect() {
                wallet ??= window.prompt('Dev tin.bar: wallet address (UQ…)')?.trim() || null;
                if (!wallet) throw tinError('user_rejected');
                emit('walletChanged', { wallet, initData: null });
                return { wallet };
            },
            async sendTransaction(tx) {
                console.info('[dev tin.bar] sendTransaction', tx);
                if (!window.confirm(`Dev tin.bar — this would go to the wallet:\n\n${JSON.stringify(tx, null, 2)}`)) {
                    throw tinError('user_rejected');
                }
                return { boc: 'dev-not-sent' };
            },
        },
        nft: real?.nft ?? ({} as TinApi['nft']),
        // real network data: the tin.bar warehouse through the real tin.js
        ton: real
            ? {
                  ...real.ton,
                  // no bridge outside tin.bar: watch by asking every 5 s (tin.bar pushes changes instead)
                  async watch(address, fn) {
                      let last = '';
                      const check = async () => {
                          const acc = await real.ton.account(address).catch(() => null);
                          const key = acc ? `${acc.status}:${acc.lastTxLt}` : '';
                          if (acc && key !== last) {
                              last = key;
                              fn(acc);
                          }
                      };
                      await check();
                      const timer = setInterval(() => void check(), 5_000);
                      return () => clearInterval(timer);
                  },
              }
            : ({} as TinApi['ton']),
        on(event, fn) {
            const set = listeners.get(event) ?? new Set();
            listeners.set(event, set.add(fn));
            return () => void set.delete(fn);
        },
    };
}
