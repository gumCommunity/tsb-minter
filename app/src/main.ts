import './polyfills';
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
    // the first screen is drawn in tin.bar's theme — now hide tin.bar's loader (no light flash)
    requestAnimationFrame(() => void tin?.ready().catch(() => undefined));
} else {
    showOpenInTinbar();
}

/** Opened outside tin.bar: the app works inside tin.bar only. */
function showOpenInTinbar(): void {
    const lang = (navigator.language || 'en').toLowerCase().startsWith('ru') ? 'ru' : 'en';
    const T = pickLang(lang);
    document.documentElement.lang = lang;
    document.documentElement.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    const box = document.createElement('section');
    box.className = 'stub';
    const icon = document.createElement('img');
    icon.src = './icon.png';
    icon.alt = '';
    const title = document.createElement('h1');
    title.textContent = T.title;
    const text = document.createElement('p');
    text.className = 'muted';
    text.textContent = T.onlyInTinbar;
    const link = document.createElement('a');
    link.className = 'btn';
    link.href = TINBAR_APP_URL || 'https://tin.bar/apps';
    link.textContent = T.openInTinbar;
    box.append(icon, title, text, link);
    document.getElementById('app')!.append(box);
}
