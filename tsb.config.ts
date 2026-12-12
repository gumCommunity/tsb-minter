// Ton Street Boys: everything that goes into the collection contract at deploy time.
// The collection address is computed from these values: change any of them and the address changes.

export const TSB = {
    name: 'Ton Street Boys',

    /** Collection owner: the only wallet that can mint, change metadata (op 4) or hand over ownership (op 3). */
    owner: 'UQBdy-NhPygyulK_m9q7sGDAQN3SN0lhorByCkDaPYp5V6gZ',

    /** Collection metadata (TEP-64 off-chain: stored on-chain as 0x01 + this URL). */
    collectionContent: 'https://cdn.gumcoin.org/tsb/meta/collection.json',

    /** Common part of every NFT's metadata URL (stored WITHOUT 0x01: get_nft_content adds it). */
    commonContent: 'https://cdn.gumcoin.org/tsb/',

    /** Individual part stored in NFT #index: full URL = commonContent + itemContent(index). */
    itemContent: (index: bigint) => `${index}.json`,

    /** Royalty (TEP-66): factor / base = 100 / 1000 = 10%. Paid to `address` (null = the owner). */
    royalty: { factor: 100, base: 1000, address: null as string | null },

    /** Highest NFT number. Numbers are minted in order: 0, 1, 2, ... (the contract enforces it). */
    maxIndex: 21_134_615_039n,
};
