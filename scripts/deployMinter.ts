// Deploys the TSB minter with the values from minter.config.ts. The deploy message also sets the minter's
// GUM wallet (asked from the GUM master), so it must come from the ADMIN wallet.
//
//   mainnet: npx blueprint run deployMinter --mainnet
//   testnet: npx blueprint run deployMinter --testnet <testnet admin wallet> <testnet TSB collection>
//
// Add --deeplink to get a ton:// link instead of connecting a wallet. If toncenter times out, use tonapi:
//   --custom https://tonapi.io --custom-version tonapi --custom-type mainnet
// The minter starts PAUSED. Then: npx blueprint run handOver (gives it the collection and starts sales).
import { NetworkProvider, compile } from '@ton/blueprint';
import { Address, beginCell, Cell, fromNano, toNano } from '@ton/core';
import { MINTER } from '../minter.config';
import { TsbMinter } from '../wrappers/TsbMinter';
import { explorer, netOf, saveDeployment } from './config';
import { fmt, GUM_MASTER, gum } from './minterAccess';

const DEPLOY_TON = toNano('0.1');

export async function run(provider: NetworkProvider, args: string[]) {
    const ui = provider.ui();
    const net = netOf(provider);
    let admin: Address, collection: Address;
    if (net === 'mainnet') {
        if (args.length) throw new Error('mainnet: admin and collection come from minter.config.ts only (do not pass addresses)');
        admin = Address.parse(MINTER.admin);
        collection = Address.parse(MINTER.collection);
    } else {
        if (args.length < 2) throw new Error('testnet: pass <your testnet admin wallet> <testnet TSB collection>');
        admin = Address.parse(args[0]);
        collection = Address.parse(args[1]);
    }

    const code = await compile('TsbMinter');
    const minter = provider.open(
        TsbMinter.createFromConfig({ admin, collection, price: MINTER.price, itemTon: MINTER.itemTon, mintTon: MINTER.mintTon }, code),
    );
    const res = await provider.provider(GUM_MASTER[net]).get('get_wallet_address', [
        { type: 'slice', cell: beginCell().storeAddress(minter.address).endCell() },
    ]);
    const gumWallet = res.stack.readAddress();

    ui.write(
        [
            `Network:     ${net}`,
            `Minter:      ${fmt(minter.address, net)}`,
            `Admin:       ${fmt(admin, net, true)}`,
            `Collection:  ${fmt(collection, net)}`,
            `GUM wallet:  ${fmt(gumWallet, net)} (of the minter)`,
            `Price:       ${gum(MINTER.price)}`,
            `Per mint:    ${fromNano(MINTER.mintTon)} TON to the collection, ${fromNano(MINTER.itemTon)} of it stays on the NFT`,
        ].join('\n'),
    );

    if (await provider.isContractDeployed(minter.address)) {
        ui.write('Already deployed.');
    } else {
        const me = provider.sender().address;
        if (me && !me.equals(admin)) throw new Error(`connected wallet ${me} is not the admin: the deploy body would fail (401)`);
        if (process.env.TSB_YES !== '1' && !(await ui.prompt(`Deploy for ${fromNano(DEPLOY_TON)} TON from the ADMIN wallet?`))) return;
        await minter.sendDeploy(provider.sender(), gumWallet, DEPLOY_TON);
        await provider.waitForDeploy(minter.address, 450);
    }

    const state = await provider.provider(minter.address).getState();
    if (state.state.type !== 'active') throw new Error(`minter is ${state.state.type}`);
    const codeHash = Cell.fromBoc(state.state.code!)[0].hash().toString('hex');
    if (codeHash !== code.hash().toString('hex')) throw new Error(`unexpected code hash ${codeHash}`);
    for (let i = 0; i < 20; i++) {
        const d = await minter.getMinterData();
        if (d.jettonWallet?.equals(gumWallet)) break;
        if (i === 19) throw new Error('GUM wallet is not set: was the deploy sent from the admin wallet?');
        await new Promise((r) => setTimeout(r, 3000));
    }
    const d = await minter.getMinterData();
    if (!d.admin.equals(admin) || !d.collection.equals(collection) || d.price !== MINTER.price) throw new Error('on-chain data differs from config');
    ui.write(`OK: code ${codeHash.slice(0, 8)}…, GUM wallet set, paused = ${d.paused}.`);
    ui.write(explorer(net, fmt(minter.address, net)));
    saveDeployment(net, { minter: fmt(minter.address, net), collection: fmt(collection, net), admin: fmt(admin, net, true), jettonWallet: fmt(gumWallet, net) });
    ui.write('Saved to deployments.json. Next: npx blueprint run handOver');
}
