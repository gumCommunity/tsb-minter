// Ton Street Boys mint: the portrait (the latest TSB NFTs over a halo of their own colors), the mint
// panel (GUM price, balance, fee), the description with rarity and the latest mints. Runs inside
// tin.bar (or the fake one in development).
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

const SLIDE_MS = 3400;
/** While the mint is on its way the latest NFTs flick by this fast. */
const SHUFFLE_MS = 160;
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
/** Fixed markup only (never data): small stroke icons. */
const ICONS = {
    arrow: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 11 11 5M6.2 5H11v4.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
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
/** A smaller picture where there is one (tiles, the halo). */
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
    /** The tin.bar index answered (otherwise the history comes from the CDN alone). */
    let indexOk = true;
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
    // header: logo, name + mint status, wallet
    const header = $('header', 'top');
    const logo = $('img', 'logo');
    logo.alt = '';
    logo.src = './logo.jpg';
    const brand = $('div', 'brand');
    const liveLine = $('p', 'live');
    const liveText = $('span');
    liveLine.append($('i', 'pulse'), liveText);
    brand.append($('h1', 'wordmark', T.title), liveLine);
    const walletBox = $('div', 'wallet');
    header.append(logo, brand, walletBox);

    // portrait: two stacked pictures cross-fade; behind them a blurred copy glows in their colors
    const stage = $('section', 'stage');
    const halo = $('div', 'halo');
    halo.setAttribute('aria-hidden', 'true');
    const glows = [$('img'), $('img')];
    for (const g of glows) {
        g.alt = '';
        halo.append(g);
    }
    const art = $('button', 'art');
    art.type = 'button';
    art.style.setProperty('--slide', `${SLIDE_MS}ms`);
    const imgA = $('img', 'slide');
    const imgB = $('img', 'slide');
    for (const i of [imgA, imgB]) i.alt = '';
    const bars = $('div', 'bars');
    bars.setAttribute('aria-hidden', 'true');
    const caption = $('div', 'caption');
    const capText = $('div', 'cap-text');
    const capNum = $('strong', 'cap-num');
    capText.append($('span', 'cap-kicker', T.title), capNum);
    const capChip = $('span', 'chip');
    caption.append(capText, capChip);
    const mystery = $('div', 'mystery', '?');
    mystery.setAttribute('aria-hidden', 'true');
    const openHint = icon('arrow');
    openHint.classList.add('open-hint');
    art.append(imgA, imgB, $('div', 'scrim'), bars, caption, mystery, openHint, $('div', 'flash'));
    const sparks = $('div', 'sparks');
    sparks.setAttribute('aria-hidden', 'true');
    stage.append(halo, art, sparks);

    // mint panel
    const buy = $('section', 'buy');
    const hero = $('div', 'hero');
    hero.setAttribute('aria-hidden', 'true'); // the same name as the header, bigger: for wide screens
    hero.append($('p', 'display', T.title), $('p', 'lead', T.tagline));
    const priceRow = $('div', 'price-row');
    const priceBox = $('div', 'price');
    const gumIcon = $('img', 'gum-icon');
    gumIcon.alt = '';
    gumIcon.src = './gum.png';
    const priceValue = $('strong', 'price-value');
    const amount = $('div', 'amount');
    amount.append(gumIcon, priceValue, $('span', 'unit', 'GUM'));
    priceBox.append($('span', 'label', T.price), amount);
    const nextBox = $('div', 'next');
    const nextValue = $('strong', 'next-value');
    nextBox.append($('span', 'label', T.next), nextValue);
    priceRow.append(priceBox, nextBox);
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
    const actions = $('div', 'actions');
    const mintBtn = $('button', 'mint-btn');
    mintBtn.type = 'button';
    const mintLabel = $('span', 'btn-label');
    mintBtn.append(mintLabel);
    const openBtn = $('button', 'ghost-btn');
    openBtn.type = 'button';
    openBtn.append(T.open, icon('arrow'));
    openBtn.hidden = true;
    actions.append(mintBtn, openBtn);
    const status = $('p', 'status');
    status.setAttribute('role', 'status');
    const feeHint = $('p', 'hint');
    buy.append(hero, priceRow, facts, actions, status, feeHint);

    // description and rarity (each rarity shown by a real NFT once there is one)
    const about = $('section', 'about');
    const aboutText = $('div', 'about-text');
    const aboutBuy = $('p', 'buy-for');
    aboutText.append($('h2', 'label', T.aboutTitle), $('p', 'about-p', T.about), aboutBuy);
    const rarity = $('div', 'rarity');
    const rareRow = (cls: string, title: string, hint: string) => {
        const row = $('div', `rare ${cls}`);
        const pic = $('span', 'rare-pic');
        const img = $('img');
        img.alt = '';
        img.onload = () => pic.classList.add('loaded');
        img.onerror = () => img.removeAttribute('src');
        pic.append(img);
        const text = $('div', 'rare-text');
        text.append($('strong', '', title), $('span', '', hint));
        row.append(pic, text);
        return { row, img };
    };
    const rareLegendary = rareRow('legendary', T.legendary, T.legendaryHint);
    const rareCommon = rareRow('common', T.common, T.commonHint);
    rarity.append($('h2', 'label', T.rarityTitle), rareLegendary.row, rareCommon.row);
    about.append(aboutText, rarity);

    // history
    const history = $('section', 'history');
    const histHead = $('div', 'sec-head');
    const histCount = $('span', 'count');
    histHead.append($('h2', 'label', T.historyTitle), histCount);
    const grid = $('div', 'grid');
    history.append(histHead, grid);

    // links: the collection's own (from its metadata) and the minter contract
    const foot = $('footer', 'foot');

    // a floating mint bar while the panel's button is off screen
    const dock = $('div', 'dock');
    const dockPrice = $('div', 'dock-price');
    const dockIcon = $('img', 'gum-icon');
    dockIcon.alt = '';
    dockIcon.src = './gum.png';
    const dockValue = $('strong');
    dockPrice.append(dockIcon, dockValue);
    const dockBtn = $('button', 'dock-btn');
    dockBtn.type = 'button';
    dock.append(dockPrice, dockBtn);

    [header, stage, buy, about, history, foot].forEach((el, i) => el.style.setProperty('--i', String(i)));
    app.append(header, stage, buy, about, history, foot);
    document.body.append(dock); // outside <main>: its entrance transform must not hold a fixed bar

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
    /** The new NFT whose reveal has played (or `revealing` — is loading its picture to play). */
    let revealed: string | null = null;
    let revealing = false;
    let glowFront = 0;
    caption.hidden = true;
    art.classList.add('linkless', 'waiting'); // waiting — no picture on yet: a skeleton

    function setGlow(src: string | null) {
        const cur = glows[glowFront];
        if (!src) return;
        if (cur.getAttribute('src') === src && cur.classList.contains('on')) return;
        const back = glows[1 - glowFront];
        const swap = () => {
            if (back.getAttribute('src') !== src) return;
            back.classList.add('on');
            cur.classList.remove('on');
            glowFront = 1 - glowFront;
        };
        if (back.getAttribute('src') === src) return swap();
        back.src = src;
        back.decode().then(swap, () => undefined);
    }

    /** `quiet` — a shuffle frame: only the picture changes. `then` — after the picture is on. */
    function showSlide(it: Item | null, src: string | null, o: { quiet?: boolean; then?: () => void } = {}) {
        const at = slide;
        // the caption, the green frame and the bar change together with the picture (once it has loaded)
        const finish = () => {
            if (o.quiet) return;
            shown = it;
            art.classList.toggle('legendary', !!it?.legendary);
            art.classList.toggle('linkless', !it);
            art.setAttribute('aria-label', it ? `${T.open} TSB #${it.index}` : T.title);
            caption.hidden = !it;
            if (it) {
                capNum.textContent = `#${it.index}`;
                capChip.textContent = it.legendary ? T.legendary : T.common;
                capChip.className = `chip ${it.legendary ? 'legendary' : 'common'}`;
            }
            setGlow(it ? thumbOf(it) : src);
            markBars(at);
            art.classList.toggle('waiting', !front.classList.contains('on'));
            o.then?.();
        };
        if (!src || (front.getAttribute('src') === src && front.classList.contains('on'))) return finish();
        const back = front === imgA ? imgB : imgA;
        const swap = () => {
            back.classList.add('on');
            front.classList.remove('on');
            front = back;
            finish();
        };
        if (back.getAttribute('src') !== src) back.src = src;
        // swap only when the picture is decoded: no half-drawn frame during the fade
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

    function buildBars(n: number) {
        bars.replaceChildren(...Array.from({ length: n }, () => $('span')));
        bars.hidden = n < 2;
    }
    function markBars(at: number) {
        [...bars.children].forEach((b, i) => {
            b.classList.toggle('done', i < at);
            if (i === at) {
                b.classList.remove('now');
                void (b as HTMLElement).offsetWidth; // restart the fill
                b.classList.add('now');
            } else b.classList.remove('now');
        });
    }

    function renderPortrait() {
        // minting: the latest NFTs shuffle until the new one is found and its picture is here
        if (phase === 'minting' || (phase === 'done' && revealWait && result && !result.image)) {
            startShuffle();
            return;
        }
        if (result) {
            const it = result;
            if (revealed !== it.address) {
                // keep shuffling while the new picture loads, then stop and reveal it at once
                revealed = it.address;
                revealing = true;
                const src = it.image ?? cover ?? LOGO;
                void preload(src).then(() => {
                    revealing = false;
                    const cur = result;
                    if (cur?.address !== it.address) return renderPortrait();
                    stopShuffle();
                    mode = 'result';
                    stopSlides();
                    buildBars(0);
                    showSlide(cur, src, { then: () => playReveal(cur) });
                });
                return;
            }
            if (revealing) return; // the reveal is on its way
            stopShuffle();
            mode = 'result';
            stopSlides();
            buildBars(0);
            showSlide(it, it.image ?? cover ?? LOGO);
            return;
        }
        stopShuffle();
        art.classList.remove('reveal');
        const next = items.filter((i) => i.image).slice(0, 8);
        if (next.length) {
            const same = mode === 'slides' && next.length === slides.length && next.every((x, i) => x.address === slides[i].address && x.image === slides[i].image);
            if (same) return;
            mode = 'slides';
            slides = next;
            slide = 0;
            stopSlides();
            buildBars(slides.length);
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
        // nothing minted (or the index is down): the collection picture; the skeleton while loading
        const pic = cover ?? (historyLoaded || historyFailed ? LOGO : null);
        if (mode === 'empty' && emptyPic === pic) return;
        mode = 'empty';
        emptyPic = pic;
        slides = [];
        stopSlides();
        buildBars(0);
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
        art.classList.add('shuffle');
        const pool = slides.length ? slides : items.filter((i) => i.image).slice(0, 8);
        if (pool.length < 2 || calm()) return; // a still, blurred picture is enough
        shuffleTimer = setInterval(() => {
            if (document.hidden) return;
            slide = (slide + 1) % pool.length;
            showSlide(pool[slide], pool[slide].image, { quiet: true });
        }, SHUFFLE_MS);
    }
    function stopShuffle() {
        if (!shuffling) return;
        shuffling = false;
        if (shuffleTimer) clearInterval(shuffleTimer);
        shuffleTimer = null;
        art.classList.remove('shuffle');
    }

    /** The new NFT is on: sharpen, flash, sparks; the status and the button change with it. */
    function playReveal(it: Item) {
        revealWait = false;
        art.classList.remove('reveal');
        void art.offsetWidth;
        art.classList.add('reveal');
        const pic = front; // the picture coming out of the blur (a later swap must not replay it)
        pic.classList.add('unblur');
        setTimeout(() => pic.classList.remove('unblur'), 1400);
        if (!calm()) burst(it.legendary);
        showStatus(T.yours(String(it.index)), 'ok');
        renderPanel();
    }

    function burst(legendary: boolean) {
        const r = art.clientWidth / 2;
        const n = 28;
        const dots: HTMLElement[] = [];
        for (let i = 0; i < n; i++) {
            const d = $('i', legendary && i % 2 === 0 ? 'g' : '');
            const a = (i / n) * Math.PI * 2 + Math.random() * 0.5;
            const dist = r * (0.75 + Math.random() * 0.55);
            d.style.setProperty('--dx', `${Math.cos(a) * dist}px`);
            d.style.setProperty('--dy', `${Math.sin(a) * dist}px`);
            d.style.setProperty('--s', (0.5 + Math.random()).toFixed(2));
            d.style.setProperty('--d', `${Math.round(Math.random() * 140)}ms`);
            dots.push(d);
        }
        sparks.replaceChildren(...dots);
        setTimeout(() => sparks.replaceChildren(), 2000);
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
        dockValue.textContent = `${gumText(shownState.price)} GUM`;
        const have = gum ? BigInt(gum.balance) : 0n;
        factBalance.textContent = !s.wallet ? '—' : gumLoaded ? `${gumText(have)} GUM` : '…';
        factBalance.classList.toggle('low', !!s.wallet && gumLoaded && !!m && have < m.price);
        factFee.textContent = T.feeValue(tonText(costTon(shownState)));
        nextValue.textContent = m ? `#${m.nextIndex}` : '—';
        feeHint.textContent = T.feeHint(tonText(shownState.itemTon), tonText(attachTon(shownState)));
        aboutBuy.textContent = T.buyFor(gumText(shownState.price));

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

        dockBtn.textContent = kind === 'ready' ? T.mintShort : !s.wallet && kind === 'go' ? T.signInShort : label;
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
        const t = $('button', `tile${it.legendary ? ' legendary' : ''}`);
        t.type = 'button';
        t.setAttribute('aria-label', `TSB #${it.index}${it.legendary ? `, ${T.legendary}` : ''}`);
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
        const owner = it.nft?.owner;
        const mine = !!owner && !!s.wallet && safeEq(owner, s.wallet);
        const meta = $('span', 'tile-meta');
        meta.append(
            $('strong', '', `#${it.index}`),
            $('span', mine ? 'you' : 'who', owner ? (mine ? T.you : short(owner)) : indexOk ? T.justMinted : ''),
        );
        t.append(pic, meta);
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
            } else grid.replaceChildren(...Array.from({ length: 6 }, () => $('div', 'tile skeleton')));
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
        foot.replaceChildren(
            ...list.map(([label, url]) => {
                const b = $('button', 'foot-link');
                b.type = 'button';
                b.append($('span', '', label), icon('arrow'));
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
            indexOk = !!page;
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
        renderCount();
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
            const chip = $('span', 'wallet-chip');
            chip.title = s.wallet;
            chip.append($('i', 'dot'), $('span', 'addr', short(s.wallet)));
            walletBox.replaceChildren(chip);
        } else {
            const b = $('button', 'wallet-chip guest', T.signInShort);
            b.type = 'button';
            b.onclick = () => void s.connect().catch(showError);
            walletBox.replaceChildren(b);
        }
    }

    function render() {
        document.documentElement.dataset.theme = s.scheme;
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', s.scheme === 'dark' ? '#0a0a0b' : '#f4f3ef');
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
