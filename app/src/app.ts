// Ton Street Boys mint, set as a street issue: the name across the page, the latest TSB NFTs one after
// another, the next number with the price and the mint button, the club's text with rarity, a contact
// sheet of the latest mints. Runs inside tin.bar (or the fake one in development).
//
// Data: the minter state and NFT ownership — get-methods through tin.bar (s.ton), updated by s.ton.watch;
// NFT pictures and attributes — the tin.bar NFT index (s.nft), the CDN metadata while the index is
// behind or down; the GUM balance — s.jettons.
import { Address } from '@ton/core';
import { COLLECTION_ADDRESS, EXPLORER, GUM_DECIMALS, GUM_MASTER, METADATA_URL, MINTER_ADDRESS, NFT_PAGE } from './config';
import { pickLang, type Texts } from './i18n';
import type { Jetton, Nft, NftPage } from './tin/api';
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

const SLIDE_MS = 3200;
/** While the mint is on its way the latest NFTs flick by this fast (in black and white). */
const SHUFFLE_MS = 120;
/** The new NFT prints over the flicker top to bottom in this time, then the sticker lands. */
const PRINT_MS = 1100;
/** Shown until the minter answers: the values of tsb-minter/minter.config.ts. */
const DEFAULTS = { price: 50_000n * 10n ** 9n, itemTon: 50_000_000n, mintTon: 55_000_000n };
const HISTORY = 20;
/** The wallet's own fee for the outgoing message, on top of the attached TON. */
const WALLET_FEE = 10_000_000n;
/** The portrait when there is nothing minted to show and tin.bar has no collection picture. */
const LOGO = './icon.png';

const $ = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
};
/** Fixed markup only (never data): arrows — forward (an action) and out (a link). */
const ICONS = {
    arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h19M14 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>',
    out: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 18.5 18 6M8 5.5h10.5V16" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>',
};
const icon = (name: keyof typeof ICONS) => {
    const i = $('span', 'icon');
    i.innerHTML = ICONS[name];
    return i;
};
/** Loads and decodes a picture (it is in the cache after that); never fails. */
const preload = (src: string) => {
    const img = new Image();
    img.src = src;
    return img.decode().catch(() => undefined);
};
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
/** A number as the page sets it: three digits at least (#007). */
const num = (n: bigint) => `#${String(n).padStart(3, '0')}`;
const gumText = (units: bigint) => fmtUnits(units, GUM_DECIMALS, 2);
const tonText = (nano: bigint) => fmtUnits(nano, 9, 3);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A tile of the history / a slide of the portrait. `nft` null — tin.bar has not indexed it yet. */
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
/** A smaller picture where there is one (tiles, rarity). */
const thumbOf = (it: Item) => it.nft?.media.thumb ?? it.image;

/** Newest first, at most `limit`. */
export const newest = (items: Item[], limit = HISTORY) => [...items].sort((a, b) => (a.index < b.index ? 1 : a.index > b.index ? -1 : 0)).slice(0, limit);

type Phase = 'idle' | 'confirm' | 'minting' | 'slow' | 'done';
type Kind = '' | 'ready' | 'go' | 'busy' | 'retry';

export function runApp(s: Session): void {
    const T: Texts = pickLang(s.lang);
    const app = document.getElementById('app')!;
    const collection = Address.parse(COLLECTION_ADDRESS);
    const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // ---------- state ----------
    let minter: MinterState | null = null;
    let minterMissing = false;
    let minterError = false;
    let gum: Jetton | null = null;
    let gumLoaded = false;
    let ton: bigint | null = null;
    let items: Item[] = [];
    let historyLoaded = false;
    let historyFailed = false;
    /** NFTs in the collection by its own counter (the minter's next number says the same). */
    let collectionTop: bigint | null = null;
    let cover: string | null = null;
    let links: string[] = [];
    let phase: Phase = 'idle';
    let pending: { from: bigint; wallet: Address; until: number } | null = null;
    let result: Item | null = null;
    /** The new NFT is found, its picture is on the way: the portrait keeps shuffling. */
    let revealWait = false;

    // ---------- layout ----------
    // the top line: the club's mark, the wallet
    const header = $('header', 'top');
    const logo = $('img', 'logo');
    logo.alt = '';
    logo.src = './logo.jpg';
    const walletBox = $('div', 'wallet');
    header.append(logo, walletBox);

    // the masthead: the name across the page; under a rule the tagline and the mint status
    const masthead = $('div', 'masthead');
    const mast = $('h1', 'mast');
    mast.append($('span', '', T.title));
    const dateline = $('p', 'dateline');
    const liveLine = $('span', 'live');
    const liveText = $('span');
    liveLine.append($('i', 'mark'), liveText);
    dateline.append($('span', 'tagline', T.tagline), liveLine);
    masthead.append(mast, dateline);

    // portrait: the latest NFTs one after another (hard cuts between two stacked pictures), a caption under it
    const stage = $('section', 'stage');
    const art = $('button', 'art');
    art.type = 'button';
    const imgA = $('img', 'slide');
    const imgB = $('img', 'slide');
    for (const i of [imgA, imgB]) i.alt = '';
    const mystery = $('div', 'mystery', '?');
    mystery.setAttribute('aria-hidden', 'true');
    const scan = $('div', 'scan');
    scan.setAttribute('aria-hidden', 'true');
    // after a mint a sticker lands on the new NFT
    const sticker = $('div', 'sticker');
    sticker.setAttribute('aria-hidden', 'true');
    const stickerTitle = $('strong');
    const stickerNum = $('span');
    sticker.append(stickerTitle, stickerNum);
    art.append(imgA, imgB, mystery, scan, sticker);
    const caption = $('p', 'caption');
    const capNum = $('strong', 'cap-num');
    const capRare = $('span', 'cap-rare');
    const capOwner = $('span', 'cap-owner');
    const capGo = icon('out');
    capGo.classList.add('cap-go');
    caption.append(capNum, capRare, capOwner, capGo);
    stage.append(art, caption);

    // the mint: the next number and the price, the button, then the small print
    const buy = $('section', 'buy');
    const lot = $('div', 'lot');
    const nextValue = $('strong', 'next-value');
    const lotNum = $('div', 'lot-num');
    lotNum.append($('span', 'label', T.next), nextValue);
    const priceValue = $('strong', 'price-value');
    const priceLine = $('span', 'price-line');
    priceLine.append(priceValue, $('span', 'unit', 'GUM'));
    const lotPrice = $('div', 'lot-price');
    lotPrice.append($('span', 'label', T.price), priceLine);
    lot.append(lotNum, lotPrice);
    const actions = $('div', 'actions');
    const mintBtn = $('button', 'mint-btn');
    mintBtn.type = 'button';
    const mintLabel = $('span', 'btn-label');
    mintBtn.append($('i', 'halo'), mintLabel, icon('arrow'));
    const openBtn = $('button', 'ghost-btn');
    openBtn.type = 'button';
    openBtn.append($('span', '', T.open), icon('out'));
    openBtn.hidden = true;
    actions.append(mintBtn, openBtn);
    const status = $('p', 'status');
    status.setAttribute('role', 'status');
    const facts = $('dl', 'facts');
    const factBalance = $('dd');
    const factFee = $('dd');
    for (const [k, v] of [
        [T.balance, factBalance],
        [T.fee, factFee],
    ] as const) {
        const row = $('div');
        row.append($('dt', '', k), v);
        facts.append(row);
    }
    const feeHint = $('p', 'hint');
    buy.append(lot, actions, status, facts, feeHint);

    // the club: the text, then the two kinds of NFT, each shown by a real one once there is one
    const about = $('section', 'about');
    const rarity = $('div', 'rarity');
    const rareRow = (cls: string, title: string, hint: string) => {
        const fig = $('figure', `rare ${cls}`);
        const pic = $('span', 'rare-pic');
        const img = $('img');
        img.alt = '';
        img.onload = () => pic.classList.add('loaded');
        img.onerror = () => img.removeAttribute('src');
        pic.append(img);
        const cap = $('figcaption');
        cap.append($('strong', '', title), $('span', '', hint));
        fig.append(pic, cap);
        return { fig, img };
    };
    const rareLegendary = rareRow('legendary', T.legendary, T.legendaryHint);
    const rareCommon = rareRow('common', T.common, T.commonHint);
    rarity.append(rareLegendary.fig, rareCommon.fig);
    about.append($('h2', 'sec-title', T.aboutTitle), $('p', 'about-p', T.about), rarity);

    // the latest mints: a contact sheet
    const history = $('section', 'history');
    const histHead = $('div', 'sec-head');
    const histCount = $('span', 'count');
    histHead.append($('h2', 'sec-title', T.historyTitle), histCount);
    const grid = $('div', 'grid');
    history.append(histHead, grid);

    // links: the collection's own (from its metadata) and the minter contract
    const foot = $('footer', 'foot');
    const linksNav = $('nav', 'links');
    foot.append(linksNav);

    // a mint bar along the bottom while the panel's button is off screen
    const dock = $('div', 'dock');
    const dockBtn = $('button', 'dock-btn');
    dockBtn.type = 'button';
    const dockLabel = $('span', 'dock-label');
    const dockMeta = $('span', 'dock-meta');
    dockBtn.append(dockLabel, dockMeta, icon('arrow'));
    dock.append(dockBtn);

    // the spread: the art beside the mint and the club's text (on wide screens; on phones one under another)
    const spread = $('div', 'spread');
    spread.append(stage, buy, about);
    app.append(header, masthead, spread, history, foot);
    document.body.append(dock); // outside <main>: its entrance must not hold a fixed bar

    // ---------- portrait ----------
    let slides: Item[] = [];
    let slide = 0;
    let front = imgA;
    let timer: ReturnType<typeof setInterval> | null = null;
    let shuffleTimer: ReturnType<typeof setInterval> | null = null;
    let shuffling = false;
    /** What the portrait is doing; `emptyPic` — the picture of the empty mode. */
    let mode: '' | 'slides' | 'empty' | 'shuffle' | 'result' = '';
    let emptyPic: string | null = null;
    /** What the portrait shows now (a click opens it). */
    let shown: Item | null = null;
    /** The new NFT whose reveal has played (`revealing` — its picture is loading; `landing` — it prints). */
    let revealed: string | null = null;
    let revealing = false;
    let landing = false;
    art.classList.add('linkless', 'waiting'); // waiting — no picture on yet: a hatched blank
    setCaption(null);

    /** `mystery` — the mint is on its way: the number is not known yet. */
    function setCaption(it: Item | null, mystery = false) {
        caption.classList.toggle('legendary', !!it?.legendary);
        caption.classList.toggle('blank', !it && !mystery);
        if (!it) {
            capNum.textContent = mystery ? 'TSB #???' : '';
            capRare.textContent = '';
            capOwner.textContent = mystery ? T.surprise : '';
            return;
        }
        capNum.textContent = `TSB ${num(it.index)}`;
        capRare.textContent = it.legendary ? T.legendary : T.common;
        const owner = it.nft?.owner ?? (it === result ? s.wallet : null);
        capOwner.textContent = owner ? (s.wallet && safeEq(owner, s.wallet) ? T.you : short(owner)) : '';
    }

    /** `slap` — the sticker lands now (after a mint); without — it is just there (or gone: null). */
    function setSticker(it: Item | null, slap = false) {
        sticker.classList.toggle('on', !!it);
        if (!it) {
            sticker.classList.remove('slap');
            art.classList.remove('jolt');
            return;
        }
        sticker.classList.toggle('legendary', it.legendary);
        stickerTitle.textContent = it.legendary ? T.stickerLegend : T.stickerClub;
        stickerNum.textContent = `TSB ${num(it.index)}`;
        if (slap && !calm()) {
            sticker.classList.remove('slap');
            art.classList.remove('jolt');
            void sticker.offsetWidth; // restart the animations
            sticker.classList.add('slap');
            art.classList.add('jolt');
        }
    }

    /**
     * `quiet` — a flicker frame: only the picture changes. `print` — the picture prints over the one
     * before, top to bottom. `then` — after the picture is on.
     */
    function showSlide(it: Item | null, src: string | null, o: { quiet?: boolean; print?: boolean; then?: () => void } = {}) {
        // the caption and the green frame change together with the picture (once it has loaded)
        const finish = () => {
            if (o.quiet) return;
            shown = it;
            art.classList.toggle('legendary', !!it?.legendary);
            art.classList.toggle('linkless', !it);
            art.setAttribute('aria-label', it ? `${T.open} TSB #${it.index}` : T.title);
            setCaption(it);
            art.classList.toggle('waiting', !front.classList.contains('on'));
            o.then?.();
        };
        if (!src || (front.getAttribute('src') === src && front.classList.contains('on'))) return finish();
        const back = front === imgA ? imgB : imgA;
        const swap = () => {
            const old = front;
            back.classList.remove('print');
            back.classList.add('on', 'front');
            old.classList.remove('front');
            front = back;
            if (o.print && !calm()) {
                back.classList.add('print');
                art.classList.add('printing');
                setTimeout(() => {
                    if (front === back) old.classList.remove('on');
                    back.classList.remove('print');
                    art.classList.remove('printing');
                }, PRINT_MS);
            } else old.classList.remove('on');
            finish();
        };
        if (back.getAttribute('src') !== src) back.src = src;
        // swap only when the picture is decoded: no half-drawn frame
        back.decode().then(
            () => {
                if (back.getAttribute('src') === src) swap(); // else another slide took this layer meanwhile
            },
            () => {
                if (back.getAttribute('src') !== src) return;
                back.removeAttribute('src');
                finish();
            },
        );
    }

    function renderPortrait() {
        // minting: the latest NFTs flicker until the new one is found and its picture is here
        if (phase === 'minting' || (phase === 'done' && revealWait && result && !result.image)) {
            startShuffle();
            return;
        }
        if (result) {
            const it = result;
            if (revealed !== it.address) {
                // keep flickering while the new picture loads, then print it over the flicker
                revealed = it.address;
                revealing = true;
                const src = it.image ?? cover ?? LOGO;
                void preload(src).then(() => {
                    revealing = false;
                    const cur = result;
                    if (cur?.address !== it.address) return renderPortrait();
                    const print = shuffling;
                    stopShuffle(print);
                    mode = 'result';
                    stopSlides();
                    showSlide(cur, src, { print, then: () => playReveal(cur, print) });
                });
                return;
            }
            if (revealing || landing) return; // the reveal is on its way
            stopShuffle();
            mode = 'result';
            stopSlides();
            showSlide(it, it.image ?? cover ?? LOGO);
            setSticker(it);
            return;
        }
        stopShuffle();
        setSticker(null);
        const next = items.filter((i) => i.image).slice(0, 8);
        if (next.length) {
            const same = mode === 'slides' && next.length === slides.length && next.every((x, i) => x.address === slides[i].address && x.image === slides[i].image);
            if (same) return;
            mode = 'slides';
            slides = next;
            slide = 0;
            stopSlides();
            showSlide(slides[0], slides[0].image);
            if (slides.length > 1) {
                timer = setInterval(() => {
                    if (document.hidden) return;
                    slide = (slide + 1) % slides.length;
                    showSlide(slides[slide], slides[slide].image);
                }, SLIDE_MS);
            }
            return;
        }
        // nothing minted (or the index is down): the collection picture; the hatched blank while loading
        const pic = cover ?? (historyLoaded || historyFailed ? LOGO : null);
        if (mode === 'empty' && emptyPic === pic) return;
        mode = 'empty';
        emptyPic = pic;
        slides = [];
        stopSlides();
        if (pic) showSlide(null, pic);
    }
    function stopSlides() {
        if (timer) clearInterval(timer);
        timer = null;
    }

    function startShuffle() {
        if (shuffling) return;
        shuffling = true;
        mode = 'shuffle';
        stopSlides();
        setSticker(null);
        setCaption(null, true);
        art.classList.add('shuffle');
        const pool = slides.length ? slides : items.filter((i) => i.image).slice(0, 8);
        if (pool.length < 2 || calm()) return; // a still black-and-white picture is enough
        shuffleTimer = setInterval(() => {
            if (document.hidden) return;
            slide = (slide + 1) % pool.length;
            showSlide(pool[slide], pool[slide].image, { quiet: true });
        }, SHUFFLE_MS);
    }
    /** `keepLook` — the flicker stops, its black and white stays under the print. */
    function stopShuffle(keepLook = false) {
        if (!shuffling) return;
        shuffling = false;
        if (shuffleTimer) clearInterval(shuffleTimer);
        shuffleTimer = null;
        if (!keepLook) art.classList.remove('shuffle');
    }

    /** The new NFT is on (printing): when it is printed the sticker lands, the status and the button change. */
    function playReveal(it: Item, printed: boolean) {
        landing = true;
        const land = () => {
            landing = false;
            art.classList.remove('shuffle');
            revealWait = false;
            setSticker(it, true);
            showStatus(T.yours(String(it.index)), 'ok');
            renderPanel();
        };
        if (printed && !calm()) setTimeout(land, PRINT_MS);
        else land();
    }

    art.onclick = () => {
        if (shuffling || !shown) return;
        void s.openLink(NFT_PAGE(shown.address)).catch(showError);
    };
    openBtn.onclick = () => {
        if (result) void s.openLink(NFT_PAGE(result.address)).catch(showError);
    };

    // ---------- mint panel ----------
    function needTon(m: Pick<MinterState, 'mintTon'>) {
        return attachTon(m) + WALLET_FEE;
    }

    function renderPanel() {
        const m = minter;
        const shownState = m ?? DEFAULTS;
        priceValue.textContent = gumText(shownState.price);
        const have = gum ? BigInt(gum.balance) : 0n;
        factBalance.textContent = !s.wallet ? '—' : gumLoaded ? `${gumText(have)} GUM` : '…';
        factBalance.classList.toggle('low', !!s.wallet && gumLoaded && !!m && have < m.price);
        factFee.textContent = T.feeValue(tonText(costTon(shownState)));
        // the next number is the collection's counter (the minter keeps the same), known even without the minter
        const top = m?.nextIndex ?? collectionTop;
        nextValue.textContent = top !== null ? num(top) : '#—';
        nextValue.classList.toggle('unknown', top === null);
        feeHint.textContent = T.feeHint(tonText(shownState.itemTon), tonText(attachTon(shownState)));

        // the mint status under the name
        const live = m ? (m.paused ? 'paused' : 'live') : minterMissing ? 'soon' : '';
        liveLine.className = live ? `live is-${live}` : 'live';
        liveLine.hidden = !live;
        liveText.textContent = live === 'live' ? T.live : live === 'paused' ? T.paused : live === 'soon' ? T.soon : '';

        let label = '';
        let enabled = false;
        let kind: Kind = '';
        if (phase === 'confirm' || phase === 'minting' || (phase === 'done' && revealWait)) {
            label = phase === 'confirm' ? T.confirm : T.minting;
            kind = 'busy';
        } else if (phase === 'done' && result) {
            label = T.again;
            enabled = true;
            kind = 'go';
        } else if (minterMissing) {
            label = T.soon;
        } else if (!m && minterError) {
            label = T.offline;
            enabled = true;
            kind = 'retry';
        } else if (!m) {
            label = T.loading;
        } else if (m.paused) {
            label = T.paused;
        } else if (!s.wallet) {
            label = T.signIn;
            enabled = true;
            kind = 'go';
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
        mintLabel.textContent = label;
        mintBtn.disabled = !enabled;
        mintBtn.className = `mint-btn ${kind}`;
        mintBtn.setAttribute('aria-busy', String(kind === 'busy'));
        openBtn.hidden = !(phase === 'done' && result && !revealWait);

        dockLabel.textContent = kind === 'ready' ? T.mintShort : !s.wallet && kind === 'go' ? T.signInShort : label;
        dockMeta.textContent = m && (kind === 'ready' || kind === 'go') ? `${num(m.nextIndex)} · ${gumText(m.price)} GUM` : '';
        dockBtn.disabled = !enabled;
        dockBtn.className = `dock-btn ${kind}`;
        dockWanted = enabled || kind === 'busy';
        renderDock();
        renderCount();
    }

    mintBtn.onclick = async () => {
        if (phase === 'done') {
            phase = 'idle';
            result = null;
            showStatus('');
            render();
            return;
        }
        if (!minter && minterError) {
            mintLabel.textContent = T.loading;
            void loadMinter();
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

    // the floating bar: the same button while the panel's own is off screen
    let dockWanted = false;
    let ctaSeen = true;
    new IntersectionObserver(
        (entries) => {
            ctaSeen = entries[entries.length - 1].intersectionRatio >= 0.6;
            renderDock();
        },
        { threshold: 0.6 },
    ).observe(mintBtn);
    function renderDock() {
        dock.classList.toggle('show', dockWanted && !ctaSeen);
        dock.inert = !dock.classList.contains('show');
    }
    dockBtn.onclick = () => {
        // a purchase: bring the portrait into view, the mint plays there
        if (phase !== 'done' && s.wallet && minter) stage.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' });
        mintBtn.click();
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
        revealWait = true; // the portrait shuffles on until the picture is here, then reveals it
        render();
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
        if (revealWait && result?.address === address) {
            revealWait = false; // no picture anywhere: reveal the number on the collection picture
            renderPortrait();
        }
        void loadHistory();
        void loadGum();
    }

    // ---------- history ----------
    function tile(it: Item): HTMLElement {
        const owner = it.nft?.owner;
        const mine = !!owner && !!s.wallet && safeEq(owner, s.wallet);
        const t = $('button', `tile${it.legendary ? ' legendary' : ''}${mine ? ' mine' : ''}`);
        t.type = 'button';
        t.setAttribute('aria-label', `TSB #${it.index}${it.legendary ? `, ${T.legendary}` : ''}${mine ? `, ${T.you}` : ''}`);
        if (owner) t.title = owner;
        const pic = $('span', 'tile-pic');
        const img = $('img');
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.onload = () => pic.classList.add('loaded');
        img.onerror = () => img.removeAttribute('src');
        const src = thumbOf(it);
        if (src) img.src = src;
        pic.append(img);
        // the frame number, as on a contact sheet; yours and the legendary ones are marked
        const tag = $('span', 'tag', num(it.index));
        if (mine) tag.append($('em', '', T.you));
        t.append(pic, tag);
        t.onclick = () => void s.openLink(NFT_PAGE(it.address)).catch(showError);
        return t;
    }

    function renderHistory() {
        if (!historyLoaded) {
            if (historyFailed) {
                const retry = $('button', 'link-btn', T.retry);
                retry.type = 'button';
                retry.onclick = () => {
                    historyFailed = false;
                    renderHistory();
                    void loadHistory();
                };
                const box = $('div', 'empty');
                box.append($('span', '', T.historyError), retry);
                grid.replaceChildren(box);
            } else grid.replaceChildren(...Array.from({ length: 9 }, () => $('div', 'tile skeleton')));
            return;
        }
        grid.replaceChildren(...(items.length ? items.map(tile) : [$('p', 'empty', T.historyEmpty)]));
        renderRarity();
    }

    function renderRarity() {
        const set = (r: { img: HTMLImageElement }, it: Item | undefined) => {
            const src = it && thumbOf(it);
            if (src && r.img.getAttribute('src') !== src) r.img.src = src;
        };
        set(rareLegendary, items.find((i) => i.legendary && i.image));
        set(rareCommon, items.find((i) => !i.legendary && i.image));
    }

    function renderCount() {
        const n = minter?.nextIndex ?? collectionTop;
        histCount.textContent = n !== null && n > 0n ? T.total(String(n)) : '';
    }

    function renderLinks() {
        const list: [string, string][] = links
            .filter((u) => /^https:\/\/[^\s]+$/i.test(u))
            .slice(0, 4)
            .map((u) => [u.replace(/^https:\/\//i, '').replace(/\/$/, ''), u]);
        list.push([T.contract, `${EXPLORER}/${MINTER_ADDRESS}`]);
        linksNav.replaceChildren(
            ...list.map(([label, url]) => {
                const b = $('button', 'link');
                b.type = 'button';
                b.append($('span', '', label), icon('out'));
                b.onclick = () => void s.openLink(url).catch(showError);
                return b;
            }),
        );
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
            let page: NftPage | null = null;
            let indexError: unknown = null;
            try {
                page = await s.nft.items(COLLECTION_ADDRESS, { limit: 50 });
            } catch (e) {
                indexError = e;
            }
            let next = page ? page.items.map(fromNft) : [];
            let top = await collectionNext();
            if (top !== null) collectionTop = top;
            top ??= minter?.nextIndex ?? null;
            if (!page && top === null) throw indexError;
            if (!page || page.cursor || (top !== null && next.length < Math.min(Number(top), HISTORY))) {
                // more than a page, the index is behind or down: the newest numbers one by one
                const from = top ?? BigInt(next.length);
                const want: bigint[] = [];
                for (let i = from - 1n; i >= 0n && want.length < HISTORY; i--) want.push(i);
                const known = new Map(next.map((x) => [x.index, x]));
                next = await Promise.all(
                    want.map(async (i): Promise<Item> => {
                        const hit = known.get(i);
                        if (hit) return hit;
                        const address = nftAddress(collection, i).toString();
                        const n = page ? await s.nft.item(address).catch(() => null) : null;
                        if (n) return fromNft(n);
                        const meta = await fetchMeta(i);
                        return { index: i, address, nft: null, image: meta?.image ?? null, legendary: meta?.legendary ?? false };
                    }),
                );
            }
            items = newest(next);
            historyLoaded = true;
            historyFailed = false;
        } catch (e) {
            console.warn('history:', e);
            if (!historyLoaded) {
                historyFailed = true;
                renderHistory();
                renderPortrait();
            }
            return;
        } finally {
            historyBusy = false;
        }
        renderHistory();
        renderPortrait();
        renderPanel();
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
            minterError = false;
            if (r.exitCode !== 0) {
                minterMissing = true;
                if (import.meta.env.DEV && new URLSearchParams(location.search).has('demo')) devDemo();
                return;
            }
            minter = parseMinterData(r.stack);
            minterMissing = false;
        } catch (e) {
            // tin.bar did not answer (it retries by itself for 30 s): offer a retry, keep what we had
            minterError = true;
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

    function renderWallet() {
        if (s.wallet) {
            const w = $('span', 'wallet-addr');
            w.title = s.wallet;
            w.append($('i', 'mark'), $('span', '', short(s.wallet)));
            walletBox.replaceChildren(w);
        } else {
            const b = $('button', 'wallet-in');
            b.append($('span', '', T.signInShort), icon('arrow'));
            b.type = 'button';
            b.onclick = () => void s.connect().catch(showError);
            walletBox.replaceChildren(b);
        }
    }

    function render() {
        document.documentElement.dataset.theme = s.scheme;
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', s.scheme === 'dark' ? '#100d0c' : '#ece7df');
        renderWallet();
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
    renderLinks();
    void loadMinter();
    void loadHistory();
    s.nft
        .collection(COLLECTION_ADDRESS)
        .then((c) => {
            cover = c.media.large ?? c.media.thumb;
            links = c.links ?? [];
            renderLinks();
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
