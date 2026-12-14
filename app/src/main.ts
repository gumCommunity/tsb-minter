import './polyfills';
import '@fontsource-variable/sofia-sans-extra-condensed/wght.css';
import '@fontsource-variable/sofia-sans/wght.css';
import '@fontsource/permanent-marker/400.css';
import './style.css';
import { runApp } from './app';
import { TINBAR_APP_URL, TINBAR_ORIGIN } from './config';
import { pickLang } from './i18n';
import { makePiece } from './piece';
import { restoreFrom404 } from './router';
import { startSession } from './tin/session';

// a shared link to a page (GitHub Pages sent it through public/404.html) — put its path back first
restoreFrom404();

// In development (`npm run dev`, not inside tin.bar) — a fake tin.bar; not in the production build.
const tin =
    import.meta.env.DEV && !window.Tin?.inTinBar ? (await import('./tin/devTin')).devTin(window.Tin) : window.Tin;
const s = await startSession({ tin, tinbarOrigin: TINBAR_ORIGIN });

// the first screen is drawn in tin.bar's theme and its fonts (at most a short wait) — then tin.bar's
// loader goes (no light flash, no font jump), the screen comes in and the piece is sprayed
const entered = fontsReady().then(() => {
    document.documentElement.classList.add('in');
    if (s) requestAnimationFrame(() => void tin?.ready().catch(() => undefined));
    return new Promise((r) => setTimeout(r, 160));
});
if (s) {
    document.documentElement.lang = s.lang;
    runApp(s, entered);
} else {
    showOpenInTinbar();
}

function fontsReady(): Promise<unknown> {
    const load = Promise.all([
        document.fonts.load('900 16px "Sofia Sans Extra Condensed Variable"'),
        document.fonts.load('400 16px "Sofia Sans Variable"'),
        document.fonts.load('400 16px "Permanent Marker"'),
    ]);
    return Promise.race([load, new Promise((r) => setTimeout(r, 700))]).catch(() => undefined);
}

/** Opened outside tin.bar: the app works inside tin.bar only. */
function showOpenInTinbar(): void {
    const lang = (navigator.language || 'en').toLowerCase().startsWith('ru') ? 'ru' : 'en';
    const T = pickLang(lang);
    document.documentElement.lang = lang;
    document.documentElement.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
        const e = document.createElement(tag);
        e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    };
    // the same wall as the app: the piece sprayed on its patch, one line, the way in on a strip of tape
    const box = el('section', 'stub');
    const panel = el('div', 'panel');
    const piece = makePiece(T.title);
    panel.append(piece.el);
    for (let i = 0; i < 3; i++) panel.append(el('i', `roll r${i}`));
    const link = el('a', 'mint-btn ready');
    link.href = TINBAR_APP_URL || 'https://tin.bar/apps';
    link.append(el('span', 'btn-label', T.openInTinbar));
    link.insertAdjacentHTML(
        'beforeend',
        '<span class="icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12.6c5.6-.9 11.3-1.1 17.4-.4M13.6 5.4c2.9 2.2 5 4.3 7 6.6-2.5 1.9-4.7 3.9-6.6 6.4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>',
    );
    const wrap = el('div', 'tape-wrap ready');
    wrap.append(link);
    const text = el('div', 'stub-text');
    text.append(el('h1', 'sr', T.title), el('p', 'stub-tagline', T.tagline), el('p', 'stub-note', T.onlyInTinbar), wrap);
    box.append(panel, text);
    document.getElementById('app')!.append(box);
    void entered.then(() => piece.paint(window.matchMedia('(prefers-reduced-motion: reduce)').matches));
}
