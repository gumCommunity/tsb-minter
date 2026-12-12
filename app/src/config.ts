// Build-time settings from .env.local (see .env.example and README).
const env = import.meta.env;

/** `https://tin.bar/app/<slug>` — where "Open in tin.bar" leads (the TSB app on tin.bar). */
export const TINBAR_APP_URL: string = env.VITE_TINBAR_APP_URL || 'https://tin.bar/app/2ea506to';

/** tin.bar for NFT data (`/api/v1`); another one only for a test stand. */
export const TINBAR_ORIGIN: string = env.VITE_TINBAR_ORIGIN || 'https://tin.bar';

/** tin.bar works on mainnet. */
export const EXPLORER = 'https://tonviewer.com';

/** TSB minter (tsb-minter/minter.config.ts, mainnet). */
export const MINTER_ADDRESS: string = env.VITE_MINTER_ADDRESS || 'EQABUich7ivQpN78jDV9fhhLULV5zTCcPMzZJvkXI1yrhNx_';

/** Ton Street Boys collection (mainnet). */
export const COLLECTION_ADDRESS = 'EQBADs1CwwCrRPhLPol0JtAKssRJEs_ThojY2gEidShFHReJ';

/** GUM jetton master (mainnet), 9 decimals. */
export const GUM_MASTER = 'EQC8prgBYisGDdRZ2ZmmJHom1-a6WZDT5atEBn1ZvTA--GUM';
export const GUM_DECIMALS = 9;

/** NFT metadata (only minted numbers are published). */
export const METADATA_URL = (index: bigint | string) => `https://cdn.gumcoin.org/tsb/${index}.json`;

/** NFT page on tin.bar. */
export const NFT_PAGE = (address: string) => `https://tin.bar/nft/${address}`;
