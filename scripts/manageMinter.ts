// Admin panel: status, pause / resume, price, withdraw GUM / TON, take the collection back, change the admin.
//   npx blueprint run manageMinter --mainnet [--deeplink]
import { NetworkProvider } from '@ton/blueprint';
import { Address, toNano } from '@ton/core';
import { collectionChangeOwnerBody, minterBodies } from '../wrappers/TsbMinter';
import { JettonWallet } from '../wrappers/Jetton';
import { gum, status, toGum } from './minterAccess';

export async function run(provider: NetworkProvider, args: string[]) {
    const ui = provider.ui();
    const { minter, data, col, owns } = await status(provider, args[0]);
    const s = provider.sender();
    const me = s.address;

    if (me && data.pendingAdmin?.equals(me)) {
        if (await ui.prompt('You are the proposed admin. Accept now?')) await minter.sendBody(s, minterBodies.acceptAdmin());
        return;
    }
    if (me && !data.admin.equals(me)) ui.write(`\n⚠ Connected wallet ${me} is not the admin: actions will fail.`);

    const gumBalance = data.jettonWallet ? await provider.open(JettonWallet.createFromAddress(data.jettonWallet)).getBalance() : 0n;
    ui.write(`GUM on the minter: ${gum(gumBalance)}\n`);

    const action = await ui.choose(
        'Action:',
        [
            data.paused ? 'resume (start from the collection counter)' : 'pause',
            'set price',
            'withdraw GUM',
            'withdraw TON',
            'take the collection back (pauses the minter)',
            data.pendingAdmin ? 'cancel admin change' : 'propose new admin',
            'exit',
        ],
        (x) => x,
    );
    switch (action) {
        case 'pause':
            await minter.sendBody(s, minterBodies.setPaused(true));
            break;
        case 'resume (start from the collection counter)':
            if (!owns) throw new Error('the minter does not own the collection: run handOver');
            await minter.sendBody(s, minterBodies.start(col.nextItemIndex));
            break;
        case 'set price':
            await minter.sendBody(s, minterBodies.setPrice(toGum(await ui.input(`New price in GUM (now ${gum(data.price)})`))));
            break;
        case 'withdraw GUM': {
            const a = await ui.input(`Amount of GUM (on the minter: ${gum(gumBalance)})`);
            const to = (await ui.input('Send to (empty = admin; a buyer address to return a failed purchase)')).trim();
            await minter.sendBody(s, minterBodies.withdrawJettons(data.jettonWallet!, toGum(a), to ? Address.parse(to) : null), toNano('0.1'));
            break;
        }
        case 'withdraw TON': {
            const a = (await ui.input('Amount in TON (empty = everything except 0.05)')).trim();
            await minter.sendBody(s, minterBodies.withdrawTon(a ? toNano(a) : 0n));
            break;
        }
        case 'take the collection back (pauses the minter)':
            await minter.sendBody(s, minterBodies.toCollection(collectionChangeOwnerBody(data.admin)), toNano('0.05'));
            break;
        case 'propose new admin':
            await minter.sendBody(s, minterBodies.proposeAdmin(await ui.inputAddress('New admin wallet')));
            break;
        case 'cancel admin change':
            await minter.sendBody(s, minterBodies.proposeAdmin(null));
            break;
        default:
            return;
    }
    ui.write('Sent. Run manageMinter again in ~15 s to see the result.');
}
