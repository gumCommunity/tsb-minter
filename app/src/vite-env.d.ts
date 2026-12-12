/// <reference types="vite/client" />

interface ImportMetaEnv {
    /** Link to this app on tin.bar (`https://tin.bar/app/<slug>`), shown when the page is opened elsewhere. */
    readonly VITE_TINBAR_APP_URL?: string;
    /** tin.bar for NFT data (default `https://tin.bar`). */
    readonly VITE_TINBAR_ORIGIN?: string;
    /** `npm run dev` only: wallet of the fake tin.bar (`UQ…`); empty — a guest. */
    readonly VITE_DEV_WALLET?: string;
    /** `npm run dev` only: messages the fake wallet signs at once (default 4; W5 — 32). */
    readonly VITE_DEV_MAX_MESSAGES?: string;
    /** `npm run dev` only: language of the fake tin.bar (`ru`, `en`); default — the browser's. */
    readonly VITE_DEV_LANG?: string;
    /** TSB minter address (default — the mainnet one). */
    readonly VITE_MINTER_ADDRESS?: string;
}
