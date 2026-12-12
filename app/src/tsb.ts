// Everything the app reads from or sends to the chain: the minter state, the purchase transfer,
// NFT addresses by number, rarity. No tin.bar calls here (see app.ts) — plain functions, tested.
import { Address, beginCell, Cell, contractAddress } from '@ton/core';
import type { Nft } from './tin/api';
import type { TinStackItem } from './tin/tin';

/** nft-item code of the TSB collection (Getgems, pinned in tsb-minter/wrappers/codes.ts). */
export const ITEM_CODE = Cell.fromBase64(
    'te6cckECDQEAAdAAART/APSkE/S88sgLAQIBYgMCAAmhH5/gBQICzgcEAgEgBgUAHQDyMs/WM8WAc8WzMntVIAA7O1E0NM/+kAg10nCAJp/AfpA1DAQJBAj4DBwWW1tgAgEgCQgAET6RDBwuvLhTYALXDIhxwCSXwPg0NMDAXGwkl8D4PpA+kAx+gAxcdch+gAx+gAw8AIEs44UMGwiNFIyxwXy4ZUB+kDUMBAj8APgBtMf0z+CEF/MPRRSMLqOhzIQN14yQBPgMDQ0NTWCEC/LJqISuuMCXwSED/LwgCwoAcnCCEIt3FzUFyMv/UATPFhAkgEBwgBDIywVQB88WUAX6AhXLahLLH8s/Im6zlFjPFwGRMuIByQH7AAH2UTXHBfLhkfpAIfAB+kDSADH6AIIK+vCAG6EhlFMVoKHeItcLAcMAIJIGoZE24iDC//LhkiGOPoIQBRONkchQCc8WUAvPFnEkSRRURqBwgBDIywVQB88WUAX6AhXLahLLH8s/Im6zlFjPFwGRMuIByQH7ABBHlBAqN1viDACCAo41JvABghDVMnbbEDdEAG1xcIAQyMsFUAfPFlAF+gIVy2oSyx/LPyJus5RYzxcBkTLiAckB+wCTMDI04lUC8ANqhGIu',
);
export const ITEM_CODE_HASH = '4c9123828682fa6f43797ab41732bca890cae01766e0674100250516e0bf8d42';

/** Same constant as the contract: on top of mint_ton the minter needs this for its gas and the excess message. */
export const MINT_GAS = 15_000_000n;
/** TON the buyer's own GUM wallet uses for the transfer (the unused part comes back). */
export const JETTON_GAS = 50_000_000n;
/** What a purchase really costs in network fees, measured in the sandbox (on top of item_ton): ~0.009. */
export const FEE_ESTIMATE = 10_000_000n;

export interface MinterState {
    admin: Address;
    collection: Address;
    jettonWallet: Address | null;
    price: bigint;
    nextIndex: bigint;
    paused: boolean;
    minted: bigint;
    failedMints: bigint;
    itemTon: bigint;
    mintTon: bigint;
}

const num = (it: TinStackItem | undefined): bigint => {
    if (!it || it.type !== 'num' || typeof it.value !== 'string') throw new Error('bad stack: expected a number');
    const v = it.value;
    return v.startsWith('-') ? -BigInt(v.slice(1)) : BigInt(v);
};

/** An address from a get-method stack item (a cell or slice with MsgAddress); null — addr_none. */
export function stackAddress(it: TinStackItem | undefined): Address | null {
    if (!it || (it.type !== 'cell' && it.type !== 'slice') || typeof it.value !== 'string') throw new Error('bad stack: expected an address');
    const a = Cell.fromBase64(it.value).beginParse().loadAddressAny();
    return a instanceof Address ? a : null;
}

/** get_minter_data of contracts/tsb_minter.fc. */
export function parseMinterData(stack: TinStackItem[]): MinterState {
    return {
        admin: stackAddress(stack[0])!,
        collection: stackAddress(stack[1])!,
        jettonWallet: stackAddress(stack[2]),
        price: num(stack[3]),
        nextIndex: num(stack[4]),
        paused: num(stack[5]) !== 0n,
        minted: num(stack[6]),
        failedMints: num(stack[7]),
        itemTon: num(stack[8]),
        mintTon: num(stack[9]),
    };
}

/** forward_ton_amount of the purchase: what the minter needs (get_forward_ton). */
export const forwardTon = (m: Pick<MinterState, 'mintTon'>) => m.mintTon + MINT_GAS;
/** TON attached to the message to the buyer's GUM wallet. */
export const attachTon = (m: Pick<MinterState, 'mintTon'>) => forwardTon(m) + JETTON_GAS;
/** Rough TON a purchase takes from the buyer: item_ton stays on the NFT + network fees. */
export const costTon = (m: Pick<MinterState, 'itemTon'>) => m.itemTon + FEE_ESTIMATE;

/** Buyer -> own GUM wallet: TEP-74 transfer of `price` GUM to the minter; the excess comes back to the buyer. */
export function purchaseBody(o: { minter: Address; buyer: Address; price: bigint; forwardTon: bigint; queryId?: bigint }): Cell {
    return beginCell()
        .storeUint(0x0f8a7ea5, 32)
        .storeUint(o.queryId ?? 0n, 64)
        .storeCoins(o.price)
        .storeAddress(o.minter)
        .storeAddress(o.buyer)
        .storeBit(false)
        .storeCoins(o.forwardTon)
        .storeBit(false)
        .endCell();
}

/** Address of NFT #index (as the collection's get_nft_address_by_index). */
export function nftAddress(collection: Address, index: bigint): Address {
    const data = beginCell().storeUint(index, 64).storeAddress(collection).endCell();
    return contractAddress(0, { code: ITEM_CODE, data });
}

/** Rarity from the metadata: "Legendary" — the green ones. */
export function rarityOf(n: Pick<Nft, 'attributes'> | null | undefined): string | null {
    return n?.attributes.find((a) => a.type.toLowerCase() === 'rarity')?.value ?? null;
}
export const isLegendary = (n: Pick<Nft, 'attributes'> | null | undefined) => /legend/i.test(rarityOf(n) ?? '');

/** Smallest units → whole: `1500000000`, 9 → `1.5` (up to `maxFrac` digits), thousands with a thin space. */
export function fmtUnits(units: string | bigint, decimals: number, maxFrac = 4): string {
    const v = BigInt(units);
    const neg = v < 0n;
    const u = neg ? -v : v;
    const base = 10n ** BigInt(decimals);
    const frac = (u % base).toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
    return `${neg ? '-' : ''}${(u / base).toLocaleString('en-US').replace(/,/g, ' ')}${frac ? `.${frac}` : ''}`;
}
