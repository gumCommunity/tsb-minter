// The tin.bar open API client (page and server): addresses, key header, errors.
import { describe, expect, it, vi } from 'vitest';
import { createTinbarApi, TinbarApiError } from '../src/tin/api';

function fakeFetch(status = 200, body: unknown = { nft: { address: 'EQ1' }, items: [], cursor: null, collection: {}, transfers: [] }) {
    return vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
}

describe('createTinbarApi', () => {
    it('page: no key, no cookies; lists and filters in the query', async () => {
        const f = fakeFetch();
        const api = createTinbarApi({ fetch: f as unknown as typeof fetch });
        expect(await api.nft.item('EQ1')).toEqual({ address: 'EQ1' });
        await api.nft.ofWallet('UQ2', { collection: ['EQa', 'EQb'], limit: 10 });
        await api.nft.items('EQc', { traits: ['Цвет:Синий'], cursor: 'k' });
        await api.nft.history('EQ1', { limit: 5 });
        await api.nft.collection('EQc');
        expect(f.mock.calls.map((c) => c[0])).toEqual([
            'https://tin.bar/api/v1/nfts/EQ1',
            'https://tin.bar/api/v1/wallets/UQ2/nfts?limit=10&collection=EQa&collection=EQb',
            `https://tin.bar/api/v1/collections/EQc/nfts?cursor=k&trait=${encodeURIComponent('Цвет:Синий')}`,
            'https://tin.bar/api/v1/nfts/EQ1/history?limit=5',
            'https://tin.bar/api/v1/collections/EQc',
        ]);
        for (const [, init] of f.mock.calls) {
            expect(init?.credentials).toBe('omit');
            expect(init?.headers).toEqual({});
        }
    });

    it('refresh: POST without a body', async () => {
        const f = fakeFetch(200, { queued: true });
        const api = createTinbarApi({ fetch: f as unknown as typeof fetch });
        expect(await api.nft.refresh('EQ1')).toEqual({ queued: true });
        expect(f.mock.calls[0]![0]).toBe('https://tin.bar/api/v1/nfts/EQ1/refresh');
        expect(f.mock.calls[0]![1]?.method).toBe('POST');
    });

    it('server: the key goes in Authorization; another tin.bar (stand) by origin', async () => {
        const f = fakeFetch(200, { app: { id: 17 } });
        const api = createTinbarApi({ origin: 'https://test.tin.bar/', key: 'tin_sk_x', fetch: f as unknown as typeof fetch });
        expect(await api.app()).toEqual({ id: 17 });
        expect(f.mock.calls[0]![0]).toBe('https://test.tin.bar/api/v1/app');
        expect(f.mock.calls[0]![1]?.headers).toEqual({ authorization: 'Bearer tin_sk_x' });
    });

    it('errors: code by HTTP status, message from tin.bar; network', async () => {
        const api = createTinbarApi({ fetch: fakeFetch(404, { error: { code: 'not_found', message: 'NFT not found' } }) as unknown as typeof fetch });
        await expect(api.nft.item('EQ1')).rejects.toMatchObject({ name: 'TinbarApiError', code: 'not_found', status: 404, message: 'NFT not found' });
        const limited = createTinbarApi({ fetch: fakeFetch(429, { error: {} }) as unknown as typeof fetch });
        await expect(limited.nft.item('EQ1')).rejects.toMatchObject({ code: 'rate_limited' });
        const offline = createTinbarApi({
            fetch: (async () => {
                throw new TypeError('offline');
            }) as unknown as typeof fetch,
        });
        const err = await offline.nft.item('EQ1').catch((e) => e);
        expect(err).toBeInstanceOf(TinbarApiError);
        expect(err.code).toBe('network');
    });
});
