// Wrappers for Getgems nft-collection-editable + nft-item (pinned code in ./codes.ts).
// Layouts follow the contract sources in contracts/getgems/ and Getgems' own builders (NftCollection.data.ts).
import {
    Address,
    beginCell,
    Builder,
    Cell,
    Contract,
    contractAddress,
    ContractProvider,
    Dictionary,
    DictionaryValue,
    Sender,
    SendMode,
    Slice,
    StateInit,
    toNano,
    TupleBuilder,
} from '@ton/core';
import { COLLECTION_CODE, ITEM_CODE } from './codes';

export type Royalty = { factor: number; base: number; address: Address };

export type CollectionConfig = {
    owner: Address;
    /** URL of the collection JSON */
    collectionContent: string;
    /** prefix of every NFT's JSON URL */
    commonContent: string;
    royalty: Royalty;
};

/** Ops of nft-collection-editable (sent by the owner). */
export const Op = { mint: 1, batchMint: 2, changeOwner: 3, editContent: 4 } as const;

/**
 * Batch mint limit used by the scripts. The contract itself allows 249 (error 399 on the 250th), but each item costs
 * ~7,300 gas and a transaction has 1,000,000: 128 items fit, 130 run out of gas (measured in the sandbox, 2026-11).
 * 100 leaves room for gas price / limit changes.
 */
export const MAX_BATCH = 100;

export const AMOUNTS = {
    /** TON sent with the deploy; stays on the collection as its storage balance */
    deploy: toNano('0.05'),
    /**
     * TON passed to each new NFT; stays on it as its balance. nft-item keeps 0.05 TON reserved
     * (min_tons_for_storage), so with 0.05 a transfer only needs the usual wallet fee on top.
     */
    item: toNano('0.05'),
    /**
     * Extra TON for the collection's own fees: ~0.0011 TON per item (gas ~0.00063 + forward fee ~0.00045, sandbox
     * 2026-11). The collection returns no change and has no withdraw op: what is left stays on its balance and pays
     * its storage (~0.0025 TON/year). Too little is worse: if the fees do not fit, the action phase fails, nothing
     * is minted and the TON still stays on the collection (no bounce). So ~2-3x margin.
     */
    mintFee: toNano('0.003'),
    batchFeePerItem: toNano('0.002'),
};

/** 127 bytes fit in one cell; common content must also leave room for the 0x01 byte get_nft_content prepends. */
const MAX_ONE_CELL = 126;

function oneCellString(s: string, what: string): Builder {
    const bytes = Buffer.from(s, 'utf8');
    if (bytes.length > MAX_ONE_CELL) throw new Error(`${what} is ${bytes.length} bytes, max ${MAX_ONE_CELL}`);
    return beginCell().storeBuffer(bytes);
}

/** TEP-64 off-chain content: 0x01 + URL (snake). */
export function offchainContent(url: string): Cell {
    return beginCell().storeUint(0x01, 8).storeStringTail(url).endCell();
}

export function decodeOffchainContent(c: Cell): string {
    const s = c.beginParse();
    const tag = s.loadUint(8);
    if (tag !== 0x01) throw new Error(`not off-chain content (tag 0x${tag.toString(16)})`);
    return s.loadStringTail();
}

export function royaltyCell(r: Royalty): Cell {
    if (!(r.base > 0 && r.factor >= 0 && r.factor <= r.base && r.base < 65536)) throw new Error('bad royalty');
    return beginCell().storeUint(r.factor, 16).storeUint(r.base, 16).storeAddress(r.address).endCell();
}

// storage#_ owner_address:MsgAddress next_item_index:uint64
//           ^[collection_content:^Cell common_content:^Cell]
//           nft_item_code:^Cell royalty_params:^RoyaltyParams = Storage;
export function collectionData(c: CollectionConfig): Cell {
    return beginCell()
        .storeAddress(c.owner)
        .storeUint(0, 64)
        .storeRef(
            beginCell()
                .storeRef(offchainContent(c.collectionContent))
                .storeRef(oneCellString(c.commonContent, 'commonContent').endCell())
                .endCell(),
        )
        .storeRef(ITEM_CODE)
        .storeRef(royaltyCell(c.royalty))
        .endCell();
}

/** Message the collection forwards to a new NFT: owner + ^individual content. */
function itemMessage(owner: Address, content: string): Cell {
    return beginCell()
        .storeAddress(owner)
        .storeRef(oneCellString(content, 'item content').endCell())
        .endCell();
}

export type MintItem = { index: bigint; owner: Address; content: string; amount?: bigint };

export function mintBody(item: MintItem, queryId = 0n): Cell {
    return beginCell()
        .storeUint(Op.mint, 32)
        .storeUint(queryId, 64)
        .storeUint(item.index, 64)
        .storeCoins(item.amount ?? AMOUNTS.item)
        .storeRef(itemMessage(item.owner, item.content))
        .endCell();
}

const batchValue: DictionaryValue<{ amount: bigint; msg: Cell }> = {
    serialize: (v, b) => b.storeCoins(v.amount).storeRef(v.msg),
    parse: (s: Slice) => ({ amount: s.loadCoins(), msg: s.loadRef() }),
};

export function batchMintBody(items: MintItem[], queryId = 0n): Cell {
    if (items.length === 0 || items.length > MAX_BATCH) throw new Error(`batch must have 1..${MAX_BATCH} items`);
    const dict = Dictionary.empty(Dictionary.Keys.BigUint(64), batchValue);
    for (const it of items) dict.set(it.index, { amount: it.amount ?? AMOUNTS.item, msg: itemMessage(it.owner, it.content) });
    return beginCell().storeUint(Op.batchMint, 32).storeUint(queryId, 64).storeRef(beginCell().storeDictDirect(dict).endCell()).endCell();
}

/** TON to attach to a mint message. */
export const mintValue = (items: MintItem[]) =>
    items.reduce((s, it) => s + (it.amount ?? AMOUNTS.item), 0n) +
    (items.length === 1 ? AMOUNTS.mintFee : AMOUNTS.batchFeePerItem * BigInt(items.length));

export class NftCollection implements Contract {
    constructor(
        readonly address: Address,
        readonly init?: StateInit,
    ) {}

    static createFromAddress(a: Address) {
        return new NftCollection(a);
    }

    static createFromConfig(c: CollectionConfig, workchain = 0) {
        const init = { code: COLLECTION_CODE, data: collectionData(c) };
        return new NftCollection(contractAddress(workchain, init), init);
    }

    async sendDeploy(provider: ContractProvider, via: Sender, value = AMOUNTS.deploy) {
        // any non-empty body would be parsed as an op; an empty one is ignored by the contract
        await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body: Cell.EMPTY });
    }

    async sendMint(provider: ContractProvider, via: Sender, item: MintItem, value = mintValue([item])) {
        await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body: mintBody(item) });
    }

    async sendBatchMint(provider: ContractProvider, via: Sender, items: MintItem[], value = mintValue(items)) {
        await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body: batchMintBody(items) });
    }

    async getCollectionData(provider: ContractProvider) {
        const s = (await provider.get('get_collection_data', [])).stack;
        return { nextItemIndex: s.readBigNumber(), content: s.readCell(), owner: s.readAddress() };
    }

    async getNftAddressByIndex(provider: ContractProvider, index: bigint): Promise<Address> {
        return (await provider.get('get_nft_address_by_index', [{ type: 'int', value: index }])).stack.readAddress();
    }

    async getRoyaltyParams(provider: ContractProvider) {
        const s = (await provider.get('royalty_params', [])).stack;
        return { factor: s.readNumber(), base: s.readNumber(), address: s.readAddress() };
    }

    async getNftContent(provider: ContractProvider, index: bigint, individual: Cell): Promise<Cell> {
        const t = new TupleBuilder();
        t.writeNumber(index);
        t.writeCell(individual);
        return (await provider.get('get_nft_content', t.build())).stack.readCell();
    }
}

export class NftItem implements Contract {
    constructor(readonly address: Address) {}

    static createFromAddress(a: Address) {
        return new NftItem(a);
    }

    async getNftData(provider: ContractProvider) {
        const s = (await provider.get('get_nft_data', [])).stack;
        return {
            init: s.readBoolean(),
            index: s.readBigNumber(),
            collection: s.readAddressOpt(),
            owner: s.readAddressOpt(),
            content: s.readCellOpt(),
        };
    }
}
