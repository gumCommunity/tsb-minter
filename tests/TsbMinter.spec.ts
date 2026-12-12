// Sandbox tests on the REAL code: Getgems collection + item (the TSB code pinned in wrappers/codes.ts)
// and the real GUM jetton wallet (Jetton 2.0 library cell).
import { Blockchain, SandboxContract, TreasuryContract } from '@ton/sandbox';
import { Address, beginCell, Cell, contractAddress, fromNano, toNano } from '@ton/core';
import { compile } from '@ton/blueprint';
import '@ton/test-utils';
import { MINTER } from '../minter.config';
import { TSB } from '../tsb.config';
import { AMOUNTS, collectionData, decodeOffchainContent, NftCollection, NftItem, offchainContent, royaltyCell } from '../wrappers/NftCollection';
import { COLLECTION_CODE, ITEM_CODE } from '../wrappers/codes';
import { tsbCollectionConfig, tsbItem } from '../wrappers/tsb';
import { JettonWallet } from '../wrappers/Jetton';
import { collectionChangeOwnerBody, MinterError, minterBodies, purchaseBody, TsbMinter } from '../wrappers/TsbMinter';
import { GUM, giveJettons, installGumLibrary, jettonWalletAddress, OTHER_MASTER } from './helpers/gum';

const PRICE = MINTER.price;
/** What the app attaches to the buyer's jetton transfer. */
const APP_VALUE = toNano('0.15');

function textOf(c: Cell | null | undefined): string | null {
    if (!c) return null;
    const s = c.beginParse();
    if (s.remainingBits < 32 || s.loadUint(32) !== 0) return null;
    return s.loadStringTail();
}

describe('TSB minter', () => {
    let code: Cell;
    let bc: Blockchain;
    let admin: SandboxContract<TreasuryContract>;
    let buyer: SandboxContract<TreasuryContract>;
    let stranger: SandboxContract<TreasuryContract>;
    let collection: SandboxContract<NftCollection>;
    let minter: SandboxContract<TsbMinter>;
    let minterGum: Address;
    let buyerGum: SandboxContract<JettonWallet>;

    beforeAll(async () => {
        code = await compile('TsbMinter');
    });

    async function deployCollection(nextIndex = 0n) {
        const cfg = tsbCollectionConfig(admin.address);
        let data = collectionData(cfg);
        if (nextIndex) {
            // same layout with another next_item_index (as if that many NFTs were minted already)
            data = beginCell()
                .storeAddress(admin.address)
                .storeUint(nextIndex, 64)
                .storeRef(beginCell().storeRef(offchainContent(cfg.collectionContent)).storeRef(beginCell().storeBuffer(Buffer.from(cfg.commonContent)).endCell()).endCell())
                .storeRef(ITEM_CODE)
                .storeRef(royaltyCell(cfg.royalty))
                .endCell();
        }
        const init = { code: COLLECTION_CODE, data };
        const c = bc.openContract(new NftCollection(contractAddress(0, init), init));
        await c.sendDeploy(admin.getSender());
        return c;
    }

    async function setup(opts: { nextIndex?: bigint; handOver?: boolean; start?: boolean } = {}) {
        collection = await deployCollection(opts.nextIndex ?? 0n);
        // the 3 NFTs that already exist on mainnet
        if (!opts.nextIndex) {
            for (let i = 0n; i < 3n; i++) await collection.sendMint(admin.getSender(), tsbItem(i, admin.address));
        }
        minter = bc.openContract(
            TsbMinter.createFromConfig(
                { admin: admin.address, collection: collection.address, price: PRICE, itemTon: MINTER.itemTon, mintTon: MINTER.mintTon },
                code,
            ),
        );
        minterGum = jettonWalletAddress(minter.address);
        const r = await minter.sendDeploy(admin.getSender(), minterGum);
        expect(r.transactions).toHaveTransaction({ to: minter.address, deploy: true, success: true });
        if (opts.handOver ?? true) {
            await admin.send({ to: collection.address, value: toNano('0.05'), body: collectionChangeOwnerBody(minter.address) });
            expect((await collection.getCollectionData()).owner.equals(minter.address)).toBe(true);
        }
        if (opts.start ?? true) {
            const next = (await collection.getCollectionData()).nextItemIndex;
            const s = await minter.sendBody(admin.getSender(), minterBodies.start(next));
            expect(s.transactions).toHaveTransaction({ to: minter.address, success: true });
        }
        buyerGum = bc.openContract(JettonWallet.createFromAddress(await giveJettons(bc, buyer.address, GUM(200_000))));
    }

    async function buy(opts: { amount?: bigint; forwardTon?: bigint; value?: bigint; from?: SandboxContract<TreasuryContract> } = {}) {
        const who = opts.from ?? buyer;
        const wallet = jettonWalletAddress(who.address);
        const forwardTon = opts.forwardTon ?? (await minter.getForwardTon());
        return who.send({
            to: wallet,
            value: opts.value ?? APP_VALUE,
            body: purchaseBody({ minter: minter.address, price: opts.amount ?? PRICE, buyer: who.address, forwardTon }),
        });
    }

    const gumOf = async (owner: Address) => bc.openContract(JettonWallet.createFromAddress(jettonWalletAddress(owner))).getBalance();
    const nftAt = async (index: bigint) => bc.openContract(NftItem.createFromAddress(await collection.getNftAddressByIndex(index)));

    beforeEach(async () => {
        bc = await Blockchain.create();
        installGumLibrary(bc);
        admin = await bc.treasury('admin');
        buyer = await bc.treasury('buyer');
        stranger = await bc.treasury('stranger');
    });

    it('initial state: paused, price 50 000 GUM, GUM wallet set at deploy', async () => {
        await setup({ start: false });
        const d = await minter.getMinterData();
        expect(d.paused).toBe(true);
        expect(d.price).toBe(GUM(50_000));
        expect(d.jettonWallet!.equals(minterGum)).toBe(true);
        expect(d.admin.equals(admin.address)).toBe(true);
        expect(await minter.getForwardTon()).toBe(MINTER.mintTon + toNano('0.015'));
    });

    it('a purchase mints the next NFT to the buyer with "<index>.json", GUM stays on the minter', async () => {
        await setup();
        const before = await buyer.getBalance();
        const r = await buy();
        expect(r.transactions).toHaveTransaction({ from: minter.address, to: collection.address, success: true });
        const item = await nftAt(3n);
        expect(r.transactions).toHaveTransaction({ from: collection.address, to: item.address, deploy: true, success: true });
        const d = await item.getNftData();
        expect(d.init).toBe(true);
        expect(d.index).toBe(3n);
        expect(d.owner!.equals(buyer.address)).toBe(true);
        expect(decodeOffchainContent(await collection.getNftContent(3n, d.content!))).toBe('https://cdn.gumcoin.org/tsb/3.json');
        expect((await collection.getCollectionData()).nextItemIndex).toBe(4n);
        expect((await minter.getMinterData()).nextIndex).toBe(4n);
        expect((await minter.getMinterData()).minted).toBe(1n);
        expect(await gumOf(minter.address)).toBe(PRICE);
        expect(await buyerGum.getBalance()).toBe(GUM(150_000));
        // the excess of the forwarded TON comes back to the buyer
        expect(r.transactions).toHaveTransaction({ from: minter.address, to: buyer.address, op: 0xd53276db });
        // 0.05 minus the NFT's own deploy gas (~0.0002)
        expect((await bc.getContract(item.address)).balance).toBeGreaterThan(toNano('0.0495'));
        const spent = before - (await buyer.getBalance());
        console.log(`buyer spent ${fromNano(spent)} TON (0.05 of it stays on the NFT), attached ${fromNano(APP_VALUE)}`);
        expect(spent).toBeLessThan(toNano('0.08'));
    });

    it('purchases in a row get consecutive numbers', async () => {
        await setup();
        await buy();
        await buy();
        await giveJettons(bc, stranger.address, GUM(50_000));
        await buy({ from: stranger });
        expect((await (await nftAt(3n)).getNftData()).owner!.equals(buyer.address)).toBe(true);
        expect((await (await nftAt(4n)).getNftData()).owner!.equals(buyer.address)).toBe(true);
        expect((await (await nftAt(5n)).getNftData()).owner!.equals(stranger.address)).toBe(true);
        expect((await collection.getCollectionData()).nextItemIndex).toBe(6n);
        expect(await gumOf(minter.address)).toBe(PRICE * 3n);
    });

    it('content string for 1-digit and 11-digit numbers; refunds after the last TSB number', async () => {
        await setup({ nextIndex: TSB.maxIndex });
        const r = await buy();
        expect(r.transactions).toHaveTransaction({ from: minter.address, to: collection.address, success: true });
        const d = await (await nftAt(TSB.maxIndex)).getNftData();
        expect(decodeOffchainContent(await collection.getNftContent(TSB.maxIndex, d.content!))).toBe(`https://cdn.gumcoin.org/tsb/${TSB.maxIndex}.json`);
        const r2 = await buy();
        expect(r2.transactions).not.toHaveTransaction({ from: minter.address, to: collection.address });
        expect(await buyerGum.getBalance()).toBe(GUM(150_000));
    });

    it('index 0 is "0.json"', async () => {
        bc = await Blockchain.create();
        installGumLibrary(bc);
        admin = await bc.treasury('admin');
        buyer = await bc.treasury('buyer');
        collection = await deployCollection(0n);
        minter = bc.openContract(
            TsbMinter.createFromConfig({ admin: admin.address, collection: collection.address, price: PRICE, itemTon: MINTER.itemTon, mintTon: MINTER.mintTon }, code),
        );
        minterGum = jettonWalletAddress(minter.address);
        await minter.sendDeploy(admin.getSender(), minterGum);
        await admin.send({ to: collection.address, value: toNano('0.05'), body: collectionChangeOwnerBody(minter.address) });
        await minter.sendBody(admin.getSender(), minterBodies.start(0n));
        buyerGum = bc.openContract(JettonWallet.createFromAddress(await giveJettons(bc, buyer.address, GUM(200_000))));
        await buy();
        const d = await (await nftAt(0n)).getNftData();
        expect(d.content!.beginParse().loadStringTail()).toBe('0.json');
        expect(d.owner!.equals(buyer.address)).toBe(true);
    });

    describe('refunds', () => {
        const expectRefund = async (r: Awaited<ReturnType<typeof buy>>, text: RegExp) => {
            expect(r.transactions).not.toHaveTransaction({ from: minter.address, to: collection.address });
            expect(await buyerGum.getBalance()).toBe(GUM(200_000));
            expect(await gumOf(minter.address)).toBe(0n);
            const note = r.transactions.find((t) => {
                const m = t.inMessage;
                return m?.info.type === 'internal' && m.info.dest.equals(buyer.address) && m.body.beginParse().preloadUint(32) === 0x7362d09c;
            });
            expect(note).toBeDefined();
            const s = note!.inMessage!.body.beginParse();
            s.skip(32 + 64);
            s.loadCoins();
            s.loadAddress();
            const payload = s.loadBit() ? s.loadRef() : s.asCell();
            expect(textOf(payload)).toMatch(text);
        };

        it('paused', async () => {
            await setup({ start: false });
            await expectRefund(await buy(), /paused/);
        });

        it('wrong amount (less and more)', async () => {
            await setup();
            await expectRefund(await buy({ amount: PRICE - 1n }), /wrong GUM amount/);
            await expectRefund(await buy({ amount: PRICE + GUM(1) }), /wrong GUM amount/);
        });

        it('not enough TON forwarded', async () => {
            await setup();
            await expectRefund(await buy({ forwardTon: toNano('0.05') }), /not enough TON/);
        });

        it('too little TON even for a refund: the GUM stays on the minter, the admin returns it', async () => {
            await setup();
            await buy({ forwardTon: toNano('0.01') });
            expect(await gumOf(minter.address)).toBe(PRICE);
            expect((await minter.getMinterData()).nextIndex).toBe(3n);
            const r = await minter.sendBody(admin.getSender(), minterBodies.withdrawJettons(minterGum, PRICE, buyer.address), toNano('0.1'));
            expect(r.transactions).toHaveTransaction({ from: minter.address, to: minterGum, success: true });
            expect(await buyerGum.getBalance()).toBe(GUM(200_000));
        });
    });

    describe('fakes', () => {
        it('transfer_notification not from our GUM wallet is ignored', async () => {
            await setup();
            const fake = beginCell()
                .storeUint(0x7362d09c, 32)
                .storeUint(0, 64)
                .storeCoins(PRICE)
                .storeAddress(stranger.address)
                .storeBit(false)
                .endCell();
            const r = await stranger.send({ to: minter.address, value: toNano('0.2'), body: fake });
            expect(r.transactions).not.toHaveTransaction({ from: minter.address });
            expect((await minter.getMinterData()).nextIndex).toBe(3n);
        });

        it('another jetton with the same wallet code is not GUM', async () => {
            await setup();
            const other = await giveJettons(bc, stranger.address, GUM(50_000), OTHER_MASTER);
            const r = await stranger.send({
                to: other,
                value: APP_VALUE,
                body: purchaseBody({ minter: minter.address, price: PRICE, buyer: stranger.address, forwardTon: toNano('0.1') }),
            });
            expect(r.transactions).not.toHaveTransaction({ from: minter.address, to: collection.address });
            expect((await minter.getMinterData()).nextIndex).toBe(3n);
            // the admin can take such jettons out
            const w = await minter.sendBody(admin.getSender(), minterBodies.withdrawJettons(jettonWalletAddress(minter.address, OTHER_MASTER), GUM(50_000)), toNano('0.1'));
            expect(w.transactions).toHaveTransaction({ to: jettonWalletAddress(admin.address, OTHER_MASTER), success: true });
        });
    });

    describe('bounces', () => {
        it('collection not handed over: the mint bounces, the minter pauses and rewinds', async () => {
            await setup({ handOver: false });
            const r = await buy();
            expect(r.transactions).toHaveTransaction({ from: minter.address, to: collection.address, success: false, exitCode: 401 });
            const d = await minter.getMinterData();
            expect(d.paused).toBe(true);
            expect(d.nextIndex).toBe(3n);
            expect(d.failedMints).toBe(1n);
            expect(await gumOf(minter.address)).toBe(PRICE); // returned by hand
            // the next buyer is refunded automatically (paused)
            const r2 = await buy();
            expect(r2.transactions).not.toHaveTransaction({ from: minter.address, to: collection.address });
            expect(await gumOf(minter.address)).toBe(PRICE);
        });

        it('a wrong counter (ahead): 402 bounce rewinds it', async () => {
            await setup({ start: false });
            await minter.sendBody(admin.getSender(), minterBodies.start(10n));
            const r = await buy();
            expect(r.transactions).toHaveTransaction({ from: minter.address, to: collection.address, success: false, exitCode: 402 });
            expect((await minter.getMinterData()).nextIndex).toBe(10n); // min(11, 10)
            expect((await minter.getMinterData()).paused).toBe(true);
        });
    });

    describe('admin', () => {
        it('admin ops are refused from anyone else', async () => {
            await setup();
            for (const b of [
                minterBodies.start(3n),
                minterBodies.setPaused(true),
                minterBodies.setPrice(1n),
                minterBodies.setAmounts(toNano('0.05'), toNano('0.06')),
                minterBodies.withdrawTon(0n),
                minterBodies.withdrawJettons(minterGum, PRICE),
                minterBodies.toCollection(collectionChangeOwnerBody(stranger.address)),
                minterBodies.proposeAdmin(stranger.address),
                minterBodies.setJettonWallet(stranger.address),
            ]) {
                const r = await minter.sendBody(stranger.getSender(), b, toNano('0.1'));
                expect(r.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.notAdmin });
            }
        });

        it('jetton wallet is set once', async () => {
            await setup();
            const r = await minter.sendBody(admin.getSender(), minterBodies.setJettonWallet(stranger.address));
            expect(r.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.jettonWalletAlreadySet });
        });

        it('set price: the new price is charged', async () => {
            await setup();
            await minter.sendBody(admin.getSender(), minterBodies.setPrice(GUM(10_000)));
            await buy({ amount: GUM(10_000) });
            expect((await collection.getCollectionData()).nextItemIndex).toBe(4n);
            expect(await gumOf(minter.address)).toBe(GUM(10_000));
            const bad = await minter.sendBody(admin.getSender(), minterBodies.setPrice(0n));
            expect(bad.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.badAmount });
        });

        it('set amounts: limits', async () => {
            await setup();
            const bad = await minter.sendBody(admin.getSender(), minterBodies.setAmounts(toNano('0.04'), toNano('0.06')));
            expect(bad.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.badAmount });
            const bad2 = await minter.sendBody(admin.getSender(), minterBodies.setAmounts(toNano('0.05'), toNano('0.051')));
            expect(bad2.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.badAmount });
            await minter.sendBody(admin.getSender(), minterBodies.setAmounts(toNano('0.06'), toNano('0.065')));
            expect(await minter.getForwardTon()).toBe(toNano('0.08'));
            await buy();
            expect((await bc.getContract((await nftAt(3n)).address)).balance).toBeGreaterThan(toNano('0.0595'));
        });

        it('withdraw GUM to the admin', async () => {
            await setup();
            await buy();
            await buy();
            const r = await minter.sendBody(admin.getSender(), minterBodies.withdrawJettons(minterGum, PRICE * 2n), toNano('0.1'));
            expect(r.transactions).toHaveTransaction({ from: minter.address, to: minterGum, success: true });
            expect(await gumOf(admin.address)).toBe(PRICE * 2n);
            expect(await gumOf(minter.address)).toBe(0n);
            const low = await minter.sendBody(admin.getSender(), minterBodies.withdrawJettons(minterGum, 1n), toNano('0.02'));
            expect(low.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.notEnoughTon });
        });

        it('withdraw TON keeps 0.05', async () => {
            await setup();
            await admin.send({ to: minter.address, value: toNano('1'), body: Cell.EMPTY });
            await minter.sendBody(admin.getSender(), minterBodies.withdrawTon(0n));
            const bal = (await bc.getContract(minter.address)).balance;
            expect(bal).toBeLessThanOrEqual(toNano('0.05'));
            expect(bal).toBeGreaterThan(toNano('0.04'));
            const big = await minter.sendBody(admin.getSender(), minterBodies.withdrawTon(toNano('0.01')));
            expect(big.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.notEnoughTon });
        });

        it('to_collection: mints refused, content edit works, giving the collection back pauses', async () => {
            await setup();
            const mint = beginCell().storeUint(1, 32).storeUint(0, 64).storeUint(3, 64).storeCoins(AMOUNTS.item).storeRef(Cell.EMPTY).endCell();
            const r1 = await minter.sendBody(admin.getSender(), minterBodies.toCollection(mint), toNano('0.1'));
            expect(r1.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.forbiddenOp });
            const batch = beginCell().storeUint(2, 32).storeUint(0, 64).storeRef(Cell.EMPTY).endCell();
            const r2 = await minter.sendBody(admin.getSender(), minterBodies.toCollection(batch), toNano('0.1'));
            expect(r2.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.forbiddenOp });

            // op 4: new collection metadata URL, same common content and royalty
            const cfg = tsbCollectionConfig(admin.address);
            const edit = beginCell()
                .storeUint(4, 32)
                .storeUint(0, 64)
                .storeRef(beginCell().storeRef(offchainContent('https://cdn.gumcoin.org/tsb/meta/collection2.json')).storeRef(beginCell().storeBuffer(Buffer.from(cfg.commonContent)).endCell()).endCell())
                .storeRef(royaltyCell(cfg.royalty))
                .endCell();
            const r3 = await minter.sendBody(admin.getSender(), minterBodies.toCollection(edit), toNano('0.05'));
            expect(r3.transactions).toHaveTransaction({ from: minter.address, to: collection.address, success: true });
            expect(decodeOffchainContent((await collection.getCollectionData()).content)).toBe('https://cdn.gumcoin.org/tsb/meta/collection2.json');
            expect((await minter.getMinterData()).paused).toBe(false);

            // op 3: the collection goes back to the admin, the minter stops
            await minter.sendBody(admin.getSender(), minterBodies.toCollection(collectionChangeOwnerBody(admin.address)), toNano('0.05'));
            expect((await collection.getCollectionData()).owner.equals(admin.address)).toBe(true);
            expect((await minter.getMinterData()).paused).toBe(true);
            await buy();
            expect(await buyerGum.getBalance()).toBe(GUM(200_000)); // refunded: paused
        });

        it('admin changes in two steps', async () => {
            await setup();
            await minter.sendBody(admin.getSender(), minterBodies.proposeAdmin(stranger.address));
            const wrong = await minter.sendBody(buyer.getSender(), minterBodies.acceptAdmin());
            expect(wrong.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.notPendingAdmin });
            await minter.sendBody(stranger.getSender(), minterBodies.acceptAdmin());
            const d = await minter.getMinterData();
            expect(d.admin.equals(stranger.address)).toBe(true);
            expect(d.pendingAdmin).toBeNull();
            const old = await minter.sendBody(admin.getSender(), minterBodies.setPaused(true));
            expect(old.transactions).toHaveTransaction({ to: minter.address, success: false, exitCode: MinterError.notAdmin });
        });

        it('plain TON and text comments are accepted as top-ups', async () => {
            await setup();
            const r = await stranger.send({ to: minter.address, value: toNano('0.1'), body: beginCell().storeUint(0, 32).storeStringTail('hi').endCell() });
            expect(r.transactions).toHaveTransaction({ to: minter.address, success: true });
        });
    });

    it('mainnet minter address for minter.config.ts', () => {
        const m = TsbMinter.createFromConfig(
            {
                admin: Address.parse(MINTER.admin),
                collection: Address.parse(MINTER.collection),
                price: MINTER.price,
                itemTon: MINTER.itemTon,
                mintTon: MINTER.mintTon,
            },
            code,
        );
        console.log('mainnet minter address:', m.address.toString());
    });
});
