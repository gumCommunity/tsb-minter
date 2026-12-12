// Wrapper for contracts/tsb_minter.fc. Layouts follow the contract source.
import { Address, beginCell, Cell, Contract, contractAddress, ContractProvider, Sender, SendMode, toNano } from '@ton/core';

export const MinterOp = {
    setJettonWallet: 0x18cb206a,
    start: 0x2b8e9a51,
    setPaused: 0x00dc73fc,
    setPrice: 0x6a1f0c3d,
    setAmounts: 0x4b2d9f17,
    withdrawTon: 0x30ee853f,
    withdrawJettons: 0x7bd18a75,
    toCollection: 0x6c1f3a22,
    proposeAdmin: 0x027ced09,
    acceptAdmin: 0x7d5cdfed,
} as const;

export const MinterError = {
    notAdmin: 401,
    jettonWalletAlreadySet: 405,
    notEnoughTon: 406,
    noJettonWallet: 407,
    notPendingAdmin: 408,
    badAddress: 409,
    forbiddenOp: 410,
    badAmount: 411,
} as const;

/** Same constants as the contract. */
export const MINTER_TON = {
    mintGas: toNano('0.015'),
    refund: toNano('0.04'),
    jettonTransfer: toNano('0.05'),
    minStorage: toNano('0.05'),
};

export type MinterConfig = {
    admin: Address;
    collection: Address;
    price: bigint;
    itemTon: bigint;
    mintTon: bigint;
};

// admin collection jetton_wallet(addr_none) price next_index(0) paused(true)
// ^[ item_ton mint_ton minted(0) failed_mints(0) pending_admin(addr_none) ]
export function minterData(c: MinterConfig): Cell {
    return beginCell()
        .storeAddress(c.admin)
        .storeAddress(c.collection)
        .storeAddress(null)
        .storeCoins(c.price)
        .storeUint(0, 64)
        .storeBit(true)
        .storeRef(beginCell().storeCoins(c.itemTon).storeCoins(c.mintTon).storeUint(0, 64).storeUint(0, 32).storeAddress(null).endCell())
        .endCell();
}

const body = (op: number, queryId = 0n) => beginCell().storeUint(op, 32).storeUint(queryId, 64);

export const minterBodies = {
    setJettonWallet: (wallet: Address) => body(MinterOp.setJettonWallet).storeAddress(wallet).endCell(),
    start: (nextIndex: bigint) => body(MinterOp.start).storeUint(nextIndex, 64).endCell(),
    setPaused: (paused: boolean) => body(MinterOp.setPaused).storeBit(paused).endCell(),
    setPrice: (price: bigint) => body(MinterOp.setPrice).storeCoins(price).endCell(),
    setAmounts: (itemTon: bigint, mintTon: bigint) => body(MinterOp.setAmounts).storeCoins(itemTon).storeCoins(mintTon).endCell(),
    /** 0 = everything except 0.05 TON */
    withdrawTon: (amount: bigint) => body(MinterOp.withdrawTon).storeCoins(amount).endCell(),
    /** `wallet` = one of the minter's jetton wallets; `to` null = admin */
    withdrawJettons: (wallet: Address, amount: bigint, to: Address | null = null) =>
        body(MinterOp.withdrawJettons).storeAddress(wallet).storeCoins(amount).storeAddress(to).endCell(),
    toCollection: (msg: Cell) => body(MinterOp.toCollection).storeRef(msg).endCell(),
    proposeAdmin: (admin: Address | null) => body(MinterOp.proposeAdmin).storeAddress(admin).endCell(),
    acceptAdmin: () => body(MinterOp.acceptAdmin).endCell(),
};

/** Collection op 3 (change owner), to send from the current owner. */
export const collectionChangeOwnerBody = (newOwner: Address) => beginCell().storeUint(3, 32).storeUint(0, 64).storeAddress(newOwner).endCell();

/** Buyer -> own GUM wallet: jetton transfer of `price` to the minter. */
export function purchaseBody(opts: { minter: Address; price: bigint; buyer: Address; forwardTon: bigint; queryId?: bigint }): Cell {
    return beginCell()
        .storeUint(0x0f8a7ea5, 32)
        .storeUint(opts.queryId ?? 0n, 64)
        .storeCoins(opts.price)
        .storeAddress(opts.minter)
        .storeAddress(opts.buyer) // response_destination: the jetton excess comes back to the buyer
        .storeBit(false)
        .storeCoins(opts.forwardTon)
        .storeBit(false)
        .endCell();
}

export type MinterState = {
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
    pendingAdmin: Address | null;
};

export class TsbMinter implements Contract {
    constructor(
        readonly address: Address,
        readonly init?: { code: Cell; data: Cell },
    ) {}

    static createFromAddress(a: Address) {
        return new TsbMinter(a);
    }

    static createFromConfig(c: MinterConfig, code: Cell, workchain = 0) {
        const init = { code, data: minterData(c) };
        return new TsbMinter(contractAddress(workchain, init), init);
    }

    /** Deploy; the body sets the minter's GUM wallet at once (the deployer must be the admin). */
    async sendDeploy(provider: ContractProvider, via: Sender, jettonWallet: Address, value = toNano('0.1')) {
        await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body: minterBodies.setJettonWallet(jettonWallet) });
    }

    async sendBody(provider: ContractProvider, via: Sender, b: Cell, value = toNano('0.05')) {
        await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body: b });
    }

    async getMinterData(provider: ContractProvider): Promise<MinterState> {
        const s = (await provider.get('get_minter_data', [])).stack;
        return {
            admin: s.readAddress(),
            collection: s.readAddress(),
            jettonWallet: s.readAddressOpt(),
            price: s.readBigNumber(),
            nextIndex: s.readBigNumber(),
            paused: s.readBoolean(),
            minted: s.readBigNumber(),
            failedMints: s.readBigNumber(),
            itemTon: s.readBigNumber(),
            mintTon: s.readBigNumber(),
            pendingAdmin: s.readAddressOpt(),
        };
    }

    async getForwardTon(provider: ContractProvider): Promise<bigint> {
        return (await provider.get('get_forward_ton', [])).stack.readBigNumber();
    }
}
