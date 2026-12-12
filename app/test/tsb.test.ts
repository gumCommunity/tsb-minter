// Chain helpers of the app against the contract: get_minter_data parsing, the purchase transfer,
// NFT addresses by number (checked against real TSB NFTs on mainnet), rarity.
import { describe, expect, it } from 'vitest';
import { Address, beginCell, Cell, toNano } from '@ton/core';
import { newest, type Item } from '../src/app';
import { COLLECTION_ADDRESS, MINTER_ADDRESS } from '../src/config';
import { attachTon, costTon, fmtUnits, forwardTon, isLegendary, ITEM_CODE, ITEM_CODE_HASH, nftAddress, parseMinterData, purchaseBody } from '../src/tsb';

const addrCell = (a: Address | null) => ({ type: 'cell', value: beginCell().storeAddress(a).endCell().toBoc().toString('base64') });
const n = (v: bigint) => ({ type: 'num', value: v < 0n ? `-0x${(-v).toString(16)}` : `0x${v.toString(16)}` });

const ADMIN = Address.parse('UQBdy-NhPygyulK_m9q7sGDAQN3SN0lhorByCkDaPYp5V6gZ');
const COL = Address.parse(COLLECTION_ADDRESS);

describe('TSB chain helpers', () => {
    it('nft-item code is the pinned Getgems one', () => {
        expect(ITEM_CODE.hash().toString('hex')).toBe(ITEM_CODE_HASH);
    });

    it('NFT addresses by number match the minted TSB #0..#2 (tin.bar, 2026-12)', () => {
        expect(nftAddress(COL, 0n).equals(Address.parse('EQBN_Inzn0FjHEQc0Ru70aawvk5f5ZJbgTHBhz7faVghykUp'))).toBe(true);
        expect(nftAddress(COL, 1n).equals(Address.parse('EQBGWJ2-q3egoxsMTpqbcvErUi3wXkMPi7wsY7zIbdVerf6f'))).toBe(true);
        expect(nftAddress(COL, 2n).equals(Address.parse('EQBn5-OPvbZTiDxVeFqQP8iABK5r9_-rnCT0kUsGiDPOdjrB'))).toBe(true);
    });

    it('get_minter_data: addresses, numbers, paused flag (-1), addr_none', () => {
        const m = parseMinterData([
            addrCell(ADMIN),
            addrCell(COL),
            addrCell(null),
            n(50_000n * 10n ** 9n),
            n(3n),
            n(-1n),
            n(7n),
            n(0n),
            n(toNano('0.05')),
            n(toNano('0.055')),
            addrCell(null),
        ]);
        expect(m.admin.equals(ADMIN)).toBe(true);
        expect(m.collection.equals(COL)).toBe(true);
        expect(m.jettonWallet).toBeNull();
        expect(m.price).toBe(50_000_000_000_000n);
        expect(m.nextIndex).toBe(3n);
        expect(m.paused).toBe(true);
        expect(m.minted).toBe(7n);
        expect(forwardTon(m)).toBe(toNano('0.07'));
        expect(attachTon(m)).toBe(toNano('0.12'));
        expect(costTon(m)).toBe(toNano('0.06'));
    });

    it('purchase: TEP-74 transfer of the price to the minter, excess to the buyer', () => {
        const minter = Address.parse(MINTER_ADDRESS);
        const c = Cell.fromBoc(purchaseBody({ minter, buyer: ADMIN, price: 50_000n * 10n ** 9n, forwardTon: toNano('0.07') }).toBoc())[0];
        const s = c.beginParse();
        expect(s.loadUint(32)).toBe(0x0f8a7ea5);
        expect(s.loadUintBig(64)).toBe(0n);
        expect(s.loadCoins()).toBe(50_000_000_000_000n);
        expect(s.loadAddress().equals(minter)).toBe(true);
        expect(s.loadAddress().equals(ADMIN)).toBe(true);
        expect(s.loadBit()).toBe(false);
        expect(s.loadCoins()).toBe(toNano('0.07'));
        expect(s.loadBit()).toBe(false);
        expect(s.remainingBits).toBe(0);
    });

    it('rarity: Legendary (any case) is green, the rest common', () => {
        expect(isLegendary({ attributes: [{ type: 'Rarity', value: 'Legendary' }] })).toBe(true);
        expect(isLegendary({ attributes: [{ type: 'rarity', value: 'LEGENDARY' }] })).toBe(true);
        expect(isLegendary({ attributes: [{ type: 'Rarity', value: 'Common' }] })).toBe(false);
        expect(isLegendary({ attributes: [] })).toBe(false);
    });

    it('history: newest number first', () => {
        const it = (i: bigint): Item => ({ index: i, address: String(i), nft: null, image: null, legendary: false });
        expect(newest([it(1n), it(10n), it(2n)]).map((x) => x.index)).toEqual([10n, 2n, 1n]);
        expect(newest([it(1n), it(2n), it(3n)], 2).map((x) => x.index)).toEqual([3n, 2n]);
    });

    it('amounts', () => {
        expect(fmtUnits(50_000n * 10n ** 9n, 9, 2)).toBe('50 000');
        expect(fmtUnits(toNano('0.0595'), 9, 3)).toBe('0.059');
    });
});
