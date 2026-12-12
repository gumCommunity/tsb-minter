// Ton Street Boys minter: what goes into the minter contract at deploy time.
// The minter address is computed from these values (plus the admin): change any of them and the address changes.
import { toNano } from '@ton/core';

export const MINTER = {
    /** TSB collection (mainnet). The minter mints into it after the admin hands it over (collection op 3). */
    collection: 'EQBADs1CwwCrRPhLPol0JtAKssRJEs_ThojY2gEidShFHReJ',

    /** Admin = the current collection owner (gumcoin.ton). Withdraws GUM/TON, sets the price, pauses. */
    admin: 'UQBdy-NhPygyulK_m9q7sGDAQN3SN0lhorByCkDaPYp5V6gZ',

    /** GUM jetton master (mainnet), 9 decimals. */
    gumMaster: 'EQC8prgBYisGDdRZ2ZmmJHom1-a6WZDT5atEBn1ZvTA--GUM',
    gumDecimals: 9,

    /** Price of one NFT: 50 000 GUM (in jetton units). Can be changed later with set_price. */
    price: 50_000n * 1_000_000_000n,

    /** TON every new NFT gets (nft-item keeps 0.05 as min_tons_for_storage). */
    itemTon: toNano('0.05'),
    /** TON the minter sends to the collection with a mint: itemTon + the collection's own fees (~0.0011). */
    mintTon: toNano('0.055'),
};
