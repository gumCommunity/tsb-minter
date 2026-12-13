import './polyfills';
import '@fontsource-variable/sofia-sans-extra-condensed/wght.css';
import '@fontsource-variable/sofia-sans/wght.css';
import './style.css';
import { runApp } from './app';
import { TINBAR_APP_URL, TINBAR_ORIGIN } from './config';
import { pickLang } from './i18n';
import { restoreFrom404 } from './router';
import { startSession } from './tin/session';

// a shared link to a page (GitHub Pages sent it through public/404.html) — put its path back first
restoreFrom404();

// In development (`npm run dev`, not inside tin.bar) — a fake tin.bar; not in the production build.
const tin =
    import.meta.env.DEV && !window.Tin?.inTinBar ? (await import('./tin/devTin')).devTin(window.Tin) : window.Tin;
const s = await startSession({ tin, tinbarOrigin: TINBAR_ORIGIN });

if (s) {
    document.documentElement.lang = s.lang;
    runApp(s);
    // the first screen is drawn in tin.bar's theme and its fonts (at most a short wait) — now hide
    // tin.bar's loader (no light flash, no font jump) and let the screen come in
    void fontsReady().then(() => {
        document.documentElement.classList.add('in');
        requestAnimationFrame(() => void tin?.ready().catch(() => undefined));
    });
} else {
    showOpenInTinbar();
    void fontsReady().then(() => document.documentElement.classList.add('in'));
}

function fontsReady(): Promise<unknown> {
    const load = Promise.all([
        document.fonts.load('900 16px "Sofia Sans Extra Condensed Variable"'),
        document.fonts.load('400 16px "Sofia Sans Variable"'),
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
    // the same masthead as the app; the club's mark, one line, the way in
    const box = el('section', 'stub');
    const logo = el('img', 'stub-logo');
    logo.src = './icon.png';
    logo.alt = '';
    const title = el('h1', 'mast');
    title.append(el('span', '', T.title));
    const link = el('a', 'cta');
    link.href = TINBAR_APP_URL || 'https://tin.bar/apps';
    link.append(el('span', '', T.openInTinbar));
    link.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h19M14 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>');
    box.append(title, el('p', 'dateline', T.tagline), logo, el('p', 'stub-text', T.onlyInTinbar), link);
    document.getElementById('app')!.append(box);
}
