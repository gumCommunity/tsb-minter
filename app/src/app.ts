// Ton Street Boys mint: a portrait with the latest TSB NFTs, the mint button (GUM price, balance, fee),
// a description and the latest mints. Runs inside tin.bar (or the fake one in development).
//
// Data: the minter state and NFT ownership — get-methods through tin.bar (s.ton), updated by s.ton.watch;
// NFT pictures and attributes — the tin.bar NFT index (s.nft); the GUM balance — s.jettons.
import { Address } from '@ton/core';
import { COLLECTION_ADDRESS, GUM_DECIMALS, GUM_MASTER, METADATA_URL, MINTER_ADDRESS, NFT_PAGE } from './config';
import { pickLang, type Texts } from './i18n';
import type { Jetton, Nft } from './tin/api';
import { WalletError, type Session } from './tin/session';
import type { TinAccount } from './tin/tin';
import {
    attachTon,
    costTon,
    fmtUnits,
    forwardTon,
    isLegendary,
    nftAddress,
    parseMinterData,
    purchaseBody,
    stackAddress,
    type MinterState,
} from './tsb';

const SLIDE_MS = 3400;
/** Shown until the minter answers: the values of tsb-minter/minter.config.ts. */
const DEFAULTS = { price: 50_000n * 10n ** 9n, itemTon: 50_000_000n, mintTon: 55_000_000n };
const HISTORY = 20;
/** The wallet's own fee for the outgoing message, on top of the attached TON. */
const WALLET_FEE = 10_000_000n;

const $ = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
};
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const gumText = (units: bigint) => fmtUnits(units, GUM_DECIMALS, 2);
const tonText = (nano: bigint) => fmtUnits(nano, 9, 3);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A row of the history / a slide of the portrait. `nft` null — tin.bar has not indexed it yet. */
export interface Item {
    index: bigint;
    address: string;
    nft: Nft | null;
    image: string | null;
    legendary: boolean;
}

const fromNft = (n: Nft): Item => ({
    index: BigInt(n.index),
    address: n.address,
    nft: n,
    image: n.media.large ?? n.media.thumb,
    legendary: isLegendary(n),
});

/** Newest first, at most `limit`. */
export const newest = (items: Item[], limit = HISTORY) => [...items].sort((a, b) => (a.index < b.index ? 1 : a.index > b.index ? -1 : 0)).slice(0, limit);

type Phase = 'idle' | 'confirm' | 'minting' | 'slow' | 'done';

export function runApp(s: Session): void {
    const T: Texts = pickLang(s.lang);
    const app = document.getElementById('app')!;
    const collection = Address.parse(COLLECTION_ADDRESS);

    // ---------- state ----------
    let minter: MinterState | null = null;
    let minterMissing = false;
    let gum: Jetton | null = null;
    let gumLoaded = false;
    let ton: bigint | null = null;
    let items: Item[] = [];
    let historyLoaded = false;
    let cover: string | null = null;
    let phase: Phase = 'idle';
    let pending: { from: bigint; wallet: Address; until: number } | null = null;
    let result: Item | null = null;

    // ---------- layout ----------
    const header = $('header', 'top');
    const logo = $('img', 'logo');
    logo.alt = '';
    const titles = $('div');
    titles.append($('h1', '', T.title), $('p', 'muted', T.tagline));
    header.append(logo, titles);

    // portrait: two stacked pictures cross-fade
    const portrait = $('section', 'portrait');
    const frame = $('div', 'frame');
    const imgA = $('img', 'slide');
    const imgB = $('img', 'slide');
    for (const i of [imgA, imgB]) i.alt = '';
    const caption = $('div', 'caption');
    const capName = $('span', 'cap-name');
    const capChip = $('span', 'chip');
    caption.append(capName, capChip);
    const burst = $('div', 'burst');
    frame.append(imgA, imgB, $('div', 'shine'), caption, burst);
    const dots = $('div', 'dots');
    portrait.append(frame, dots);

    // mint panel
    const panel = $('section', 'card mint');
    const priceRow = $('div', 'price');
    const priceLabel = $('span', 'muted small', T.price);
    const priceValue = $('strong', 'price-value');
    const gumIcon = $('img', 'gum-icon');
    gumIcon.alt = '';
    const priceLine = $('div', 'price-line');
    priceLine.append(gumIcon, priceValue);
    priceRow.append(priceLabel, priceLine);
    const stats = $('dl', 'stats');
    const statBalance = $('dd');
    const statFee = $('dd');
    const statNext = $('dd');
    for (const [k, v] of [
        [T.balance, statBalance],
        [T.fee, statFee],
        [T.next, statNext],
    ] as const) {
        const box = $('div');
        box.append($('dt', '', k), v);
        stats.append(box);
    }
    const mintBtn = $('button', 'mint-btn');
    mintBtn.type = 'button';
    const status = $('p', 'status');
    const feeHint = $('p', 'muted tiny');
    panel.append(priceRow, stats, mintBtn, status, feeHint);

    // description
    const about = $('section', 'card');
    const aboutBuy = $('p', 'buy-for');
    const legend = $('div', 'legend');
    const legendRow = (cls: string, title: string, hint: string) => {
        const row = $('div', `legend-row ${cls}`);
        const text = $('div');
        text.append($('strong', '', title), $('span', 'muted small', hint));
        row.append($('span', 'swatch'), text);
        return row;
    };
    legend.append(legendRow('legendary', T.legendary, T.legendaryHint), legendRow('common', T.common, T.commonHint));
    about.append($('h2', '', T.aboutTitle), $('p', 'about', T.about), legend, aboutBuy);

    // history
    const history = $('section', 'card');
    const list = $('div', 'history');
    history.append($('h2', '', T.historyTitle), list);

    app.append(header, portrait, panel, about, history);

    // ---------- portrait ----------
    let slides: Item[] = [];
    let slide = 0;
    let front = imgA;
    let timer: ReturnType<typeof setInterval> | null = null;

    function showSlide(it: Item | null, src: string | null) {
        const back = front === imgA ? imgB : imgA;
        const at = slide;
        // the caption, the green frame and the dot change together with the picture (once it has loaded)
        const reveal = () => {
            if (src) {
                back.classList.add('on');
                if (front !== back) front.classList.remove('on');
                front = back;
            }
            frame.classList.toggle('legendary', !!it?.legendary);
            caption.hidden = !it;
            if (it) {
                capName.textContent = `TSB #${it.index}`;
                capChip.textContent = it.legendary ? T.legendary : T.common;
                capChip.className = `chip ${it.legendary ? 'legendary' : 'common'}`;
            }
            [...dots.children].forEach((d, i) => d.classList.toggle('on', i === at));
        };
        if (src && back.getAttribute('src') !== src) {
            back.src = src;
            // swap only when the picture is decoded: no half-drawn frame during the fade
            back.decode().then(reveal, () => {
                if (back.getAttribute('src') !== src) return; // another slide took this layer meanwhile
                back.removeAttribute('src');
                reveal();
            });
        } else reveal();
    }

    function renderPortrait() {
        if (result) {
            stopSlides();
            dots.replaceChildren();
            frame.classList.add('won');
            showSlide(result, result.image);
            return;
        }
        frame.classList.remove('won');
        const next = items.filter((i) => i.image).slice(0, 8);
        const same = next.length === slides.length && next.every((x, i) => x.address === slides[i].address && x.image === slides[i].image);
        if (same && (timer || slides.length < 2)) return;
        slides = next;
        slide = 0;
        dots.replaceChildren(...slides.map(() => $('span')));
        dots.hidden = slides.length < 2;
        if (!slides.length) {
            frame.classList.toggle('empty', !cover);
            showSlide(null, cover);
            return;
        }
        frame.classList.remove('empty');
        showSlide(slides[0], slides[0].image);
        stopSlides();
        if (slides.length > 1) {
            timer = setInterval(() => {
                if (document.hidden) return;
                slide = (slide + 1) % slides.length;
                showSlide(slides[slide], slides[slide].image);
            }, SLIDE_MS);
        }
    }
    function stopSlides() {
        if (timer) clearInterval(timer);
        timer = null;
    }
    frame.onclick = () => {
        const it = result ?? slides[slide];
        if (it) void s.openLink(NFT_PAGE(it.address)).catch(showError);
    };

    // ---------- mint panel ----------
    function needTon(m: Pick<MinterState, "mintTon">) {
        return attachTon(m) + WALLET_FEE;
    }

    function renderPanel() {
        const m = minter;
        const shown = m ?? DEFAULTS;
        priceValue.textContent = `${gumText(shown.price)} GUM`;
        if (gum?.image) gumIcon.src = gum.image;
        gumIcon.hidden = !gumIcon.getAttribute('src');
        statBalance.textContent = !s.wallet ? '—' : gumLoaded ? `${gumText(gum ? BigInt(gum.balance) : 0n)} GUM` : '…';
        statFee.textContent = T.feeValue(tonText(costTon(shown)));
        statNext.textContent = m ? `#${m.nextIndex}` : '—';
        feeHint.textContent = T.feeHint(tonText(shown.itemTon), tonText(attachTon(shown)));

        let label = '';
        let enabled = false;
        let kind = '';
        const have = gum ? BigInt(gum.balance) : 0n;
        if (phase === 'confirm' || phase === 'minting') {
            label = phase === 'confirm' ? T.confirm : T.minting;
            kind = 'busy';
        } else if (phase === 'done' && result) {
            label = T.again;
            enabled = true;
        } else if (minterMissing) {
            label = T.soon;
        } else if (!m) {
            label = T.loading;
        } else if (m.paused) {
            label = T.paused;
        } else if (!s.wallet) {
            label = T.signIn;
            enabled = true;
        } else if (!gumLoaded) {
            label = T.loading;
        } else if (have < m.price) {
            label = T.notEnough(gumText(m.price - have));
        } else if (ton !== null && ton < needTon(m)) {
            label = T.noTon(tonText(needTon(m)));
        } else {
            label = T.mint(gumText(m.price));
            enabled = true;
            kind = 'ready';
        }
        mintBtn.textContent = label;
        mintBtn.disabled = !enabled;
        mintBtn.className = `mint-btn ${kind}`;
        aboutBuy.textContent = T.buyFor(gumText(shown.price));
    }

    mintBtn.onclick = async () => {
        if (phase === 'done') {
            phase = 'idle';
            result = null;
            showStatus('');
            render();
            return;
        }
        if (!s.wallet) {
            s.connect().catch(showError);
            return;
        }
        const m = minter;
        if (!m || !gum) return;
        phase = 'confirm';
        showStatus('');
        render();
        try {
            const buyer = Address.parse(s.wallet);
            const payload = purchaseBody({ minter: Address.parse(MINTER_ADDRESS), buyer, price: m.price, forwardTon: forwardTon(m) });
            await s.sendTransaction({
                messages: [{ address: gum.wallet, amount: attachTon(m).toString(), payload: payload.toBoc().toString('base64') }],
            });
            pending = { from: m.nextIndex, wallet: buyer, until: Date.now() + 120_000 };
            phase = 'minting';
            render();
            void followMint();
        } catch (e) {
            phase = 'idle';
            showError(e);
            render();
        }
    };

    /** After the transfer: look for an NFT owned by the buyer among the numbers minted since. */
    async function followMint() {
        while (pending && phase === 'minting') {
            if (await checkMine()) return;
            if (Date.now() > pending.until) {
                phase = 'slow';
                showStatus(T.slow, 'warn');
                render();
                // keep looking a while longer in the background
                pending.until = Date.now() + 600_000;
                while (pending && phase === 'slow' && Date.now() < pending.until) {
                    if (await checkMine()) return;
                    await sleep(6000);
                }
                return;
            }
            await sleep(4000);
        }
    }

    let checking = false;
    async function checkMine(): Promise<boolean> {
        if (!pending || checking) return false;
        checking = true;
        try {
            await loadMinter();
            if (!minter || !pending) return false;
            for (let i = pending.from; i < minter.nextIndex; i++) {
                const address = nftAddress(collection, i).toString();
                const r = await s.ton.runGetMethod(address, 'get_nft_data').catch(() => null);
                if (!r || r.exitCode !== 0) continue;
                const owner = stackAddress(r.stack[3]);
                if (owner?.equals(pending.wallet)) {
                    pending = null;
                    await won(i, address);
                    return true;
                }
            }
            return false;
        } finally {
            checking = false;
        }
    }

    async function won(index: bigint, address: string) {
        result = { index, address, nft: null, image: null, legendary: false };
        phase = 'done';
        showStatus(T.yours(String(index)), 'ok');
        render();
        burst.classList.remove('go');
        void burst.offsetWidth;
        burst.classList.add('go');
        // the picture: tin.bar indexes the new NFT within seconds; the metadata on the CDN is there at once
        void s.nft.refresh(address).catch(() => undefined);
        const meta = fetchMeta(index).then((x) => {
            if (result?.address === address && !result.nft && x) {
                result = { ...result, image: x.image, legendary: x.legendary };
                renderPortrait();
            }
        });
        for (let t = 0; t < 10 && result?.address === address; t++) {
            const n = await s.nft.item(address).catch(() => null);
            if (n?.media.large || n?.media.thumb) {
                result = fromNft(n);
                renderPortrait();
                break;
            }
            await sleep(3000);
        }
        await meta;
        void loadHistory();
        void loadGum();
    }

    // ---------- history ----------
    function row(it: Item): HTMLElement {
        const r = $('button', `h-row${it.legendary ? ' legendary' : ''}`);
        r.type = 'button';
        const img = $('img', 'h-img');
        img.alt = '';
        img.loading = 'lazy';
        if (it.image) img.src = it.nft?.media.thumb ?? it.image;
        img.onerror = () => img.removeAttribute('src');
        const text = $('div', 'h-text');
        const owner = it.nft?.owner;
        const mine = owner && s.wallet && safeEq(owner, s.wallet);
        text.append(
            $('strong', '', `TSB #${it.index}`),
            $('span', 'muted small', owner ? (mine ? T.you : short(owner)) : T.justMinted),
        );
        r.append(img, text, $('span', `chip ${it.legendary ? 'legendary' : 'common'}`, it.legendary ? T.legendary : T.common));
        r.onclick = () => void s.openLink(NFT_PAGE(it.address)).catch(showError);
        return r;
    }

    function renderHistory() {
        if (!historyLoaded) {
            list.replaceChildren(...Array.from({ length: 3 }, () => $('div', 'h-row skeleton')));
            return;
        }
        list.replaceChildren(...(items.length ? items.map(row) : [$('p', 'muted', T.historyEmpty)]));
    }

    /** Metadata from the CDN (published for minted numbers only): picture and rarity. */
    async function fetchMeta(index: bigint): Promise<{ image: string | null; legendary: boolean } | null> {
        try {
            const r = await fetch(METADATA_URL(index), { credentials: 'omit' });
            if (!r.ok) return null;
            const j = (await r.json()) as { image?: string; attributes?: { trait_type?: string; value?: string }[] };
            const attributes = (j.attributes ?? []).map((a) => ({ type: a.trait_type ?? '', value: a.value ?? '' }));
            return { image: j.image ?? null, legendary: isLegendary({ attributes }) };
        } catch {
            return null;
        }
    }

    let historyBusy = false;
    async function loadHistory() {
        if (historyBusy) return;
        historyBusy = true;
        try {
            // a small collection fits in one page of the tin.bar index: sort it by number
            const page = await s.nft.items(COLLECTION_ADDRESS, { limit: 50 });
            let next = page.items.map(fromNft);
            const top = await collectionNext();
            if (page.cursor || (top !== null && next.length < Math.min(Number(top), HISTORY))) {
                // more than a page (or the index is behind): the newest numbers one by one
                const from = top ?? BigInt(next.length);
                const want: bigint[] = [];
                for (let i = from - 1n; i >= 0n && want.length < HISTORY; i--) want.push(i);
                const known = new Map(next.map((x) => [x.index, x]));
                next = await Promise.all(
                    want.map(async (i): Promise<Item> => {
                        const hit = known.get(i);
                        if (hit) return hit;
                        const address = nftAddress(collection, i).toString();
                        const n = await s.nft.item(address).catch(() => null);
                        if (n) return fromNft(n);
                        const meta = await fetchMeta(i);
                        return { index: i, address, nft: null, image: meta?.image ?? null, legendary: meta?.legendary ?? false };
                    }),
                );
            }
            items = newest(next);
            historyLoaded = true;
        } catch (e) {
            if (!historyLoaded) list.replaceChildren($('p', 'err small', errText(e)));
            return;
        } finally {
            historyBusy = false;
        }
        renderHistory();
        renderPortrait();
    }

    async function collectionNext(): Promise<bigint | null> {
        const r = await s.ton.runGetMethod(COLLECTION_ADDRESS, 'get_collection_data').catch(() => null);
        const v = r?.exitCode === 0 ? r.stack[0] : null;
        return v && typeof v.value === 'string' ? BigInt(v.value) : null;
    }

    /** `npm run dev` + `/?demo` (or `/?demo=1000` for another price): a fake minter state to see the ready screen before the deploy. */
    function devDemo() {
        minterMissing = false;
        const price = Number(new URLSearchParams(location.search).get('demo')); // ?demo=1000 — another price
        minter = { ...DEFAULTS, ...(price > 0 ? { price: BigInt(price) * 10n ** 9n } : {}), admin: collection, collection, jettonWallet: null, nextIndex: 3n, paused: false, minted: 0n, failedMints: 0n };
    }

    // ---------- chain data ----------
    async function loadMinter() {
        try {
            const r = await s.ton.runGetMethod(MINTER_ADDRESS, 'get_minter_data');
            if (r.exitCode !== 0) {
                minterMissing = true;
                if (import.meta.env.DEV && new URLSearchParams(location.search).has('demo')) devDemo();
                return;
            }
            minter = parseMinterData(r.stack);
            minterMissing = false;
        } catch (e) {
            if (!minter) minterMissing = true;
            console.warn('minter:', e);
        } finally {
            renderPanel();
        }
    }

    let gumOf: string | null = null;
    async function loadGum() {
        if (!s.wallet) {
            gum = null;
            gumLoaded = false;
            gumOf = null;
            return renderPanel();
        }
        const mine = s.wallet;
        if (gumOf !== mine) gumLoaded = false;
        gumOf = mine;
        try {
            const list = await s.jettons.mine({ master: GUM_MASTER });
            if (s.wallet !== mine) return;
            gum = list.find((j) => safeEq(j.master, GUM_MASTER)) ?? null;
            gumLoaded = true;
        } catch (e) {
            console.warn('jettons:', e);
        }
        renderPanel();
    }

    // live: the minter (every purchase) and the wallet (TON balance, GUM spent) — pushed by tin.bar
    let minterChanged: ReturnType<typeof setTimeout> | null = null;
    void s.ton
        .watch(MINTER_ADDRESS, (acc: TinAccount) => {
            if (acc.status === 'nonexist' || acc.status === 'uninit') {
                minterMissing = !minter;
                return renderPanel();
            }
            if (minterChanged) clearTimeout(minterChanged);
            minterChanged = setTimeout(() => {
                void loadMinter();
                if (pending) void checkMine();
                // tin.bar indexes the new NFT a few seconds after the mint
                setTimeout(() => void loadHistory(), 4000);
            }, 500);
        })
        .catch(() => setInterval(() => void loadMinter(), 15_000));

    let watched: string | null = null;
    let stopWallet: (() => void) | null = null;
    async function watchWallet() {
        if (s.wallet === watched) return;
        stopWallet?.();
        stopWallet = null;
        ton = null;
        watched = s.wallet;
        if (!s.wallet) return;
        const mine = s.wallet;
        try {
            const stop = await s.ton.watch(mine, (acc) => {
                if (watched !== mine) return;
                ton = BigInt(acc.balance);
                void loadGum();
            });
            if (watched === mine) stopWallet = stop;
            else stop();
        } catch {
            ton = await s.ton
                .account(mine)
                .then((a) => BigInt(a.balance))
                .catch(() => null);
            renderPanel();
        }
    }

    // ---------- status ----------
    function showStatus(text: string, kind: '' | 'ok' | 'warn' | 'err' = '') {
        status.className = `status ${kind}`;
        status.textContent = text;
    }
    const errText = (e: unknown) => `${T.error} ${(e as Error).message}`;
    function showError(e: unknown) {
        const code = e instanceof WalletError ? e.code : 'internal';
        if (code === 'user_rejected') showStatus(T.rejected, 'warn');
        else if (code === 'busy') showStatus(T.busy, 'warn');
        else if (code === 'wallet_mismatch') showStatus(T.mismatch, 'err');
        else showStatus(errText(e), 'err');
    }

    function render() {
        document.documentElement.dataset.theme = s.scheme;
        renderPanel();
        renderPortrait();
        void watchWallet();
        void loadGum();
    }

    s.onChange(() => {
        render();
        renderHistory();
    });
    render();
    renderHistory();
    void loadMinter();
    void loadHistory();
    s.nft
        .collection(COLLECTION_ADDRESS)
        .then((c) => {
            cover = c.media.large ?? c.media.thumb;
            if (c.media.thumb) logo.src = c.media.thumb;
            renderPortrait();
        })
        .catch(() => undefined);
}

function safeEq(a: string, b: string): boolean {
    try {
        return Address.parse(a).equals(Address.parse(b));
    } catch {
        return a === b;
    }
}
