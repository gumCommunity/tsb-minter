// Shared by the scripts: which minter / collection / GUM master to use on the chosen network.
import { NetworkProvider } from '@ton/blueprint';
import { Address, fromNano } from '@ton/core';
import { MINTER } from '../minter.config';
import { NftCollection } from '../wrappers/NftCollection';
import { TsbMinter } from '../wrappers/TsbMinter';
import { loadDeployments, Net, netOf } from './config';

export const GUM_MASTER: Record<Net, Address> = {
    mainnet: Address.parse(MINTER.gumMaster),
    testnet: Address.parse('0:81fa8e5475134728231b174561afc2b09859b98c89db8db915daebe21eccdb41'),
};

export const fmt = (a: Address, net: Net, wallet = false) => a.toString({ testOnly: net === 'testnet', bounceable: !wallet });
export const gum = (units: bigint) => `${(Number(units) / 10 ** MINTER.gumDecimals).toLocaleString('en-US')} GUM`;
export const toGum = (s: string) => {
    const [w, f = ''] = s.trim().replace(/[\s_]/g, '').split('.');
    if (!/^\d+$/.test(w) || !/^\d*$/.test(f) || f.length > MINTER.gumDecimals) throw new Error(`bad GUM amount "${s}"`);
    return BigInt(w) * 10n ** BigInt(MINTER.gumDecimals) + BigInt(f.padEnd(MINTER.gumDecimals, '0'));
};

/** The deployed minter from deployments.json (or the address given as the first argument). */
export async function openMinter(provider: NetworkProvider, arg?: string) {
    const net = netOf(provider);
    const addr = arg ?? loadDeployments()[net]?.minter;
    if (!addr) throw new Error(`no minter for ${net} in deployments.json: run deployMinter first or pass the address`);
    const minter = provider.open(TsbMinter.createFromAddress(Address.parse(addr)));
    const data = await minter.getMinterData();
    const collection = provider.open(NftCollection.createFromAddress(data.collection));
    return { net, minter, data, collection };
}

export async function status(provider: NetworkProvider, arg?: string) {
    const ui = provider.ui();
    const { net, minter, data, collection } = await openMinter(provider, arg);
    const ton = (await provider.provider(minter.address).getState()).balance;
    const col = await collection.getCollectionData();
    const owns = col.owner.equals(minter.address);
    ui.write(
        [
            `Minter:        ${fmt(minter.address, net)}`,
            `Admin:         ${fmt(data.admin, net, true)}${data.pendingAdmin ? `  (pending: ${fmt(data.pendingAdmin, net, true)})` : ''}`,
            `Collection:    ${fmt(data.collection, net)}  owner: ${owns ? 'the minter' : fmt(col.owner, net, true)}`,
            `GUM wallet:    ${data.jettonWallet ? fmt(data.jettonWallet, net) : 'NOT SET'}`,
            `Price:         ${gum(data.price)}`,
            `Next NFT:      #${data.nextIndex}  (collection: #${col.nextItemIndex})`,
            `Paused:        ${data.paused}`,
            `Minted here:   ${data.minted}`,
            `TON per mint:  ${fromNano(data.mintTon)} (NFT gets ${fromNano(data.itemTon)})`,
            `TON balance:   ${fromNano(ton)}`,
        ].join('\n'),
    );
    if (data.failedMints > 0n)
        ui.write(`\n⚠ Failed mints: ${data.failedMints}. A mint bounced: the buyer paid GUM and got no NFT. Find the purchase in the minter's history and return the GUM (withdraw GUM to the buyer).`);
    if (!owns) ui.write('\n⚠ The minter does not own the collection: purchases will bounce. Run handOver.');
    else if (data.nextIndex !== col.nextItemIndex) ui.write('\n⚠ Counter differs from the collection: run handOver (it reads the collection and starts with the right number).');
    return { net, minter, data, collection, col, owns };
}
