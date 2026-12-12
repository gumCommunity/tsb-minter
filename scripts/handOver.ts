// Gives the TSB collection to the minter and starts sales. Run from the COLLECTION OWNER (= minter admin).
//   1. owner -> collection: op 3 change_owner(new_owner = minter)
//   2. owner -> minter:     start(next_index read from the collection right before)
// Safe to run again: a step that is already done is skipped (e.g. after the collection was taken back and minted by hand).
//
//   npx blueprint run handOver --mainnet [--deeplink]
import { NetworkProvider } from '@ton/blueprint';
import { toNano } from '@ton/core';
import { collectionChangeOwnerBody, minterBodies } from '../wrappers/TsbMinter';
import { status } from './minterAccess';

const wait = async (ok: () => Promise<boolean>, what: string) => {
    for (let i = 0; i < 300; i++) {
        if (await ok().catch(() => false)) return;
        await new Promise((r) => setTimeout(r, 3000));
    }
    throw new Error(`timed out waiting for: ${what}`);
};

export async function run(provider: NetworkProvider, args: string[]) {
    const ui = provider.ui();
    let { minter, data, collection, col, owns } = await status(provider, args[0]);
    const s = provider.sender();

    if (!owns) {
        if (!(await ui.prompt('\nStep 1: send the collection to the minter (op 3, 0.05 TON from the collection owner)?'))) return;
        await provider.provider(collection.address).internal(s, { value: toNano('0.05'), body: collectionChangeOwnerBody(minter.address) });
        await wait(async () => (await collection.getCollectionData()).owner.equals(minter.address), 'collection owner = minter');
        ui.write('The minter owns the collection.');
    }

    col = await collection.getCollectionData();
    data = await minter.getMinterData();
    if (!data.paused && data.nextIndex === col.nextItemIndex) {
        ui.write(`Already selling: next NFT #${data.nextIndex}.`);
        return;
    }
    if (!(await ui.prompt(`\nStep 2: start sales from NFT #${col.nextItemIndex} (0.05 TON, the rest comes back)?`))) return;
    await minter.sendBody(s, minterBodies.start(col.nextItemIndex));
    await wait(async () => {
        const d = await minter.getMinterData();
        return !d.paused && d.nextIndex === col.nextItemIndex;
    }, 'minter started');
    ui.write(`Selling: next NFT #${col.nextItemIndex} for the price above. Done.`);
}
