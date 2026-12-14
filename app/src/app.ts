// Ton Street Boys mint, made as a wall: the club's piece sprayed on a painted patch, the latest TSB NFTs
// pasted over its edge one over another, a name tag with the next number, a strip of tape to mint, the
// club's text with rarity, the latest mints as stickers. Runs inside tin.bar (or the fake one in development).
//
// Data: the minter state and NFT ownership — get-methods through tin.bar (s.ton), updated by s.ton.watch;
// NFT pictures and attributes — the tin.bar NFT index (s.nft), the CDN metadata while the index is
// behind or down; the GUM balance — s.jettons.
import { Address } from '@ton/core';
import { COLLECTION_ADDRESS, EXPLORER, GUM_DECIMALS, GUM_MASTER, METADATA_URL, MINTER_ADDRESS, NFT_PAGE } from './config';
import { pickLang, type Texts } from './i18n';
import { makePiece } from './piece';
import { spray, zigzag, type Spraying } from './spray';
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
/** While the mint is on its way the latest NFTs are pasted over one another this fast (photocopies). */
const SHUFFLE_MS = 140;
/** The new NFT is sprayed over them in this time (then it settles), then the sticker lands. */
const PRINT_MS = 1300;
/** Shown until the minter answers: the values of tsb-minter/minter.config.ts. */
const DEFAULTS = { price: 50_000n * 10n ** 9n, itemTon: 50_000_000n, mintTon: 55_000_000n };
const HISTORY = 20;
/** The wallet's own fee for the outgoing message, on top of the attached TON. */
const WALLET_FEE = 10_000_000n;
/** The new NFT's picture when it is nowhere to be found (the collection's own). */
const LOGO = './icon.png';
/** The flyer with no picture: nothing minted to show (or the index is down). */
const BLANK = 'blank';
/** The opening: the first flyer goes up this long after the piece starts being sprayed (its letters are on). */
const OPENING_MS = 1100;
/** The NFTs are still not here this long after the opening: the flyer with no picture goes up meanwhile. */
const LATE_MS = 2600;

const $ = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
};
/** Fixed markup only (never data): arrows drawn by hand with a marker — forward (an action) and out (a link). */
const ICONS = {
    arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12.6c5.6-.9 11.3-1.1 17.4-.4M13.6 5.4c2.9 2.2 5 4.3 7 6.6-2.5 1.9-4.7 3.9-6.6 6.4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    out: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.2 18.9c4-4.4 8.1-8.6 12.6-12.7M8.6 5.6c3.2-.3 6.3-.4 9.5-.2.4 3.3.4 6.6.1 9.9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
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

/** `entered` — the first screen is shown (tin.bar's loader is gone): the piece is sprayed then. */
export function runApp(s: Session, entered: Promise<unknown>): void {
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
    // the top line: is the mint open; the wallet
    const header = $('header', 'top');
    const liveLine = $('span', 'live');
    const liveText = $('span');
    liveLine.append($('i', 'dot'), liveText);
    const walletBox = $('div', 'wallet');
    header.append(liveLine, walletBox);

    // the hero: the club's piece on a painted patch of wall, the latest NFTs pasted over its edge one
    // over another, a name tag with the next number stuck on them
    const hero = $('section', 'hero');
    const title = $('h1', 'sr', T.title);
    const panel = $('div', 'panel');
    const piece = makePiece(T.title);
    panel.append(piece.el);
    for (let i = 0; i < 3; i++) panel.append($('i', `roll r${i}`)); // the roller's own drips
    const board = $('button', 'board');
    board.type = 'button';
    const stack = $('div', 'stack');
    const mystery = $('div', 'mystery', '?');
    mystery.setAttribute('aria-hidden', 'true');
    const sprayCanvas = $('canvas', 'print');
    sprayCanvas.setAttribute('aria-hidden', 'true');
    // after a mint a round sticker lands on the new NFT
    const sticker = $('div', 'sticker');
    sticker.setAttribute('aria-hidden', 'true');
    const stickerTitle = $('strong');
    const stickerNum = $('span');
    sticker.append(stickerTitle, stickerNum);
    board.append(stack, mystery, sprayCanvas, sticker);
    // the name tag: "hello, my name is TSB #012" — the number the next mint gets
    const nametag = $('div', 'nametag');
    const ntHead = $('div', 'nt-head');
    ntHead.append($('strong', '', T.hello), $('span', '', T.myNameIs));
    const ntName = $('strong', 'nt-name');
    nametag.append(ntHead, ntName, $('span', 'nt-foot', T.next));
    const caption = $('p', 'caption');
    const capNum = $('strong', 'cap-num');
    const capRare = $('span', 'cap-rare');
    const capOwner = $('span', 'cap-owner');
    const capGo = icon('out');
    capGo.classList.add('cap-go');
    caption.append(capNum, capRare, capOwner, capGo);
    // the spot on the wall where the flyers go (the tag is stuck beside, not on the button)
    const spot = $('div', 'spot');
    const frame = $('div', 'frame');
    frame.append(board, nametag);
    spot.append(frame, caption);
    hero.append(title, panel, spot);

    // the mint: a strip of tape to press, then the small print
    const buy = $('section', 'buy');
    const actions = $('div', 'actions');
    const mintBtn = $('button', 'mint-btn');
    mintBtn.type = 'button';
    const mintLabel = $('span', 'btn-label');
    mintBtn.append(mintLabel, icon('arrow'));
    const mintWrap = $('div', 'tape-wrap');
    mintWrap.append(mintBtn);
    const openBtn = $('button', 'ghost-btn');
    openBtn.type = 'button';
    openBtn.append($('span', '', T.open), icon('out'));
    openBtn.hidden = true;
    actions.append(mintWrap, openBtn);
    const status = $('p', 'status');
    status.setAttribute('role', 'status');
    const facts = $('dl', 'facts');
    const factPrice = $('dd');
    const factBalance = $('dd');
    const factFee = $('dd');
    for (const [k, v] of [
        [T.price, factPrice],
        [T.balance, factBalance],
        [T.fee, factFee],
    ] as const) {
        const row = $('div');
        row.append($('dt', '', k), $('i'), v);
        facts.append(row);
    }
    const feeHint = $('p', 'hint');
    buy.append(actions, status, facts, feeHint);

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

    // the latest mints: stickers slapped on the wall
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

    // a strip of tape along the bottom while the panel's button is off screen
    const dock = $('div', 'dock');
    const dockBtn = $('button', 'dock-btn');
    dockBtn.type = 'button';
    const dockLabel = $('span', 'dock-label');
    const dockMeta = $('span', 'dock-meta');
    dockBtn.append(dockLabel, dockMeta, icon('arrow'));
    dock.append(dockBtn);

    // the spread: the wall beside the mint and the club's text (on wide screens; on phones one under another)
    const spread = $('div', 'spread');
    spread.append(hero, buy, about);
    app.append(header, spread, history, foot);
    document.body.append(dock); // outside <main>: its entrance must not hold a fixed bar
    void entered.then(() => piece.paint(calm()));

    // ---------- portrait: flyers pasted one over another ----------
    /** Each new flyer lies at its own angle: the ones under it show at the edges. */
    const ANGLES = [-2.2, 1.7, -0.9, 2.5, -1.7, 0.7];
    let turn = 0;
    let slides: Item[] = [];
    let slide = 0;
    let timer: ReturnType<typeof setInterval> | null = null;
    let shuffleTimer: ReturnType<typeof setInterval> | null = null;
    let shuffling = false;
    /** What the portrait is doing. */
    let mode: '' | 'slides' | 'empty' | 'shuffle' | 'result' = '';
    /** What the portrait shows now (a click opens it). */
    let shown: Item | null = null;
    /** The new NFT whose reveal has played (`revealing` — its picture is loading; `landing` — it is sprayed on). */
    let revealed: string | null = null;
    let revealing = false;
    let landing = false;
    /** The latest paste wins: an older one still decoding is dropped. */
    let ticket = 0;
    let printing: Spraying | null = null;
    /** `opened` — the piece is mostly sprayed: flyers may go up; `late` — the NFTs are slow: the blank one may. */
    let opened = false;
    let late = false;
    board.classList.add('linkless');
    setCaption(null);
    void entered.then(async () => {
        await sleep(calm() ? 0 : OPENING_MS);
        opened = true;
        renderPortrait();
        await sleep(LATE_MS - OPENING_MS);
        late = true;
        renderPortrait();
    });

    /** `mystery` — the mint is on its way: the number is not known yet. */
    function setCaption(it: Item | null, mystery = false) {
        caption.classList.toggle('legendary', !!it?.legendary);
        caption.classList.toggle('blank', !it && !mystery);
        caption.classList.toggle('guess', mystery);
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
            board.classList.remove('jolt');
            return;
        }
        sticker.classList.toggle('legendary', it.legendary);
        stickerTitle.textContent = it.legendary ? T.stickerLegend : T.stickerClub;
        stickerNum.textContent = `TSB ${num(it.index)}`;
        if (slap && !calm()) {
            sticker.classList.remove('slap');
            board.classList.remove('jolt');
            void sticker.offsetWidth; // restart the animations
            sticker.classList.add('slap');
            board.classList.add('jolt');
        }
    }

    /** A flyer: the picture (BLANK — a sheet with a question mark), two bits of tape (`bare` — none: a flicker frame). */
    function flyer(src: string, legendary: boolean, bare = false): HTMLElement {
        const p = $('div', `poster${legendary ? ' legendary' : ''}${bare ? ' bare' : ''}${src === BLANK ? ' blank' : ''}`);
        p.dataset.src = src;
        if (src === BLANK) p.append($('span', 'blank-mark', '?'));
        else {
            const img = $('img');
            img.alt = '';
            img.decoding = 'async';
            if (!bare) img.fetchPriority = 'high'; // the portrait before the history's pictures
            img.src = src;
            p.append(img);
        }
        if (!bare) p.append($('i', 'tape t1'), $('i', 'tape t2'));
        const r = ANGLES[turn++ % ANGLES.length] + (Math.random() - 0.5) * 0.8;
        p.style.setProperty('--r', `${r.toFixed(2)}deg`);
        p.style.setProperty('--x', `${((Math.random() - 0.5) * 8).toFixed(1)}px`);
        p.style.setProperty('--y', `${((Math.random() - 0.5) * 6).toFixed(1)}px`);
        return p;
    }
    /** Pastes it on top; the stack keeps the three latest. */
    function pasteOn(p: HTMLElement, slap: boolean) {
        if (slap && !calm()) p.classList.add('slap');
        stack.append(p);
        const all = stack.children;
        while (all.length > 3) all[0].remove();
    }
    const topSrc = () => (stack.lastElementChild as HTMLElement | null)?.dataset.src ?? null;

    /**
     * `quiet` — a flicker frame: only a new sheet on top. `print` — the picture is sprayed over what is
     * there, then pasted. `then` — after the picture is on.
     */
    function showSlide(it: Item | null, src: string | null, o: { quiet?: boolean; print?: boolean; then?: () => void } = {}) {
        // the caption and the frame change together with the picture (once it is on)
        const finish = () => {
            if (o.quiet) return;
            shown = it;
            board.classList.toggle('legendary', !!it?.legendary);
            board.classList.toggle('linkless', !it);
            board.setAttribute('aria-label', it ? `${T.open} TSB #${it.index}` : T.title);
            setCaption(it);
            o.then?.();
        };
        if (!src || (!o.print && topSrc() === src)) return finish();
        if (o.quiet) {
            // a flicker frame goes on whenever it is ready, while the flicker lasts
            const p = flyer(src, !!it?.legendary, true);
            void p.querySelector('img')?.decode().then(
                () => {
                    if (shuffling) pasteOn(p, false);
                },
                () => undefined,
            );
            return;
        }
        const mine = ++ticket;
        if (o.print && !calm()) {
            const pic = new Image();
            pic.src = src;
            pic.decode().then(
                () => {
                    if (mine !== ticket) return;
                    // sprayed at the angle of the flyer it becomes: no jump when that is pasted
                    const p = flyer(src, !!it?.legendary);
                    for (const k of ['--r', '--x', '--y']) sprayCanvas.style.setProperty(k, p.style.getPropertyValue(k));
                    board.classList.add('printing');
                    printing = spray(sprayCanvas, pic, { path: zigzag(5, 0.12), ms: PRINT_MS, settle: 300, density: 1.1 });
                    void printing.done.then(() => {
                        printing = null;
                        if (mine === ticket) {
                            p.classList.add('taped');
                            pasteOn(p, false);
                        }
                        board.classList.remove('printing');
                        sprayCanvas.getContext('2d')?.clearRect(0, 0, sprayCanvas.width, sprayCanvas.height);
                        if (mine === ticket) finish();
                    });
                },
                () => {
                    if (mine === ticket) finish();
                },
            );
            return;
        }
        const p = flyer(src, !!it?.legendary);
        const img = p.querySelector('img');
        (img ? img.decode() : Promise.resolve()).then(
            () => {
                if (mine !== ticket) return;
                pasteOn(p, true);
                finish();
            },
            () => {
                if (mine === ticket) finish();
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
                // keep flickering while the new picture loads, then spray it over the flicker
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
                    landing = true;
                    showSlide(cur, src, { print, then: () => playReveal(cur) });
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
        if (!opened) return; // the opening: the wall stays bare while the piece is sprayed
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
        // nothing to show (nothing minted, the index down, or still loading for long): a sheet with a question mark
        if (mode === 'empty') return;
        if (!historyLoaded && !historyFailed && !late) return; // the NFTs are on their way: no stand-in yet
        mode = 'empty';
        slides = [];
        stopSlides();
        showSlide(null, BLANK);
    }
    function stopSlides() {
        if (timer) clearInterval(timer);
        timer = null;
    }

    function startShuffle() {
        if (shuffling) return;
        shuffling = true;
        mode = 'shuffle';
        ticket++; // a slide still on its way stays off
        stopSlides();
        setSticker(null);
        setCaption(null, true);
        board.classList.add('shuffle');
        const pool = slides.length ? slides : items.filter((i) => i.image).slice(0, 8);
        if (pool.length < 2 || calm()) return; // a still black-and-white picture is enough
        shuffleTimer = setInterval(() => {
            if (document.hidden) return;
            slide = (slide + 1) % pool.length;
            const it = pool[slide];
            showSlide(it, thumbOf(it), { quiet: true }); // small pictures: they only flash by
        }, SHUFFLE_MS);
    }
    /** `keepLook` — the flicker stops, its black and white stays under the spray. */
    function stopShuffle(keepLook = false) {
        if (!shuffling) return;
        shuffling = false;
        if (shuffleTimer) clearInterval(shuffleTimer);
        shuffleTimer = null;
        if (!keepLook) board.classList.remove('shuffle');
    }

    /** The new NFT is on: the sticker lands, the status and the button change. */
    function playReveal(it: Item) {
        landing = false;
        board.classList.remove('shuffle');
        revealWait = false;
        setSticker(it, true);
        showStatus(T.yours(num(it.index)), 'ok');
        renderPanel();
    }

    board.onclick = () => {
        if (shuffling || printing || !shown) return;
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
        factPrice.textContent = `${gumText(shownState.price)} GUM`;
        const have = gum ? BigInt(gum.balance) : 0n;
        factBalance.textContent = !s.wallet ? '—' : gumLoaded ? `${gumText(have)} GUM` : '…';
        factBalance.classList.toggle('low', !!s.wallet && gumLoaded && !!m && have < m.price);
        factFee.textContent = T.feeValue(tonText(costTon(shownState)));
        // the next number is the collection's counter (the minter keeps the same), known even without the minter
        const top = m?.nextIndex ?? collectionTop;
        const name = top !== null ? `TSB ${num(top)}` : 'TSB #…';
        if (ntName.textContent !== name) {
            ntName.textContent = name;
            nametag.setAttribute('aria-label', `${T.next}: ${name}`);
            // the new number is written on the tag by hand
            if (top !== null && !calm()) {
                ntName.classList.remove('write');
                void ntName.offsetWidth;
                ntName.classList.add('write');
            }
        }
        nametag.classList.toggle('unknown', top === null);
        feeHint.textContent = T.feeHint(tonText(shownState.itemTon), tonText(attachTon(shownState)));

        // the mint status in the top line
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
        mintWrap.className = `tape-wrap ${kind}`;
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
            landing = false;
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
    ).observe(actions); // not the button: the tape it is on is unrolled with a clip, which counts as hidden
    function renderDock() {
        dock.classList.toggle('show', dockWanted && !ctaSeen);
        dock.inert = !dock.classList.contains('show');
    }
    dockBtn.onclick = () => {
        // a purchase: bring the portrait into view, the mint plays there
        if (phase !== 'done' && s.wallet && minter) hero.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' });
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
        // each sticker went on a little crooked, its own way; the number is written under it with a marker
        const n = Number(it.index % 9973n);
        t.style.setProperty('--r', `${(((n * 37) % 9) - 4) * 0.7}deg`);
        t.style.setProperty('--y', `${((n * 53) % 7) - 3}px`);
        t.append(pic, $('span', 'tag', num(it.index)));
        if (mine) t.append($('em', 'you', T.you));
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
            } else
                grid.replaceChildren(
                    ...Array.from({ length: 9 }, (_, i) => {
                        const t = $('div', 'tile skeleton');
                        t.style.setProperty('--r', `${(((i * 37) % 9) - 4) * 0.7}deg`);
                        t.append($('span', 'tile-pic'));
                        return t;
                    }),
                );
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
            w.append($('span', '', short(s.wallet)));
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
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', s.scheme === 'dark' ? '#141012' : '#e9e4dc');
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
