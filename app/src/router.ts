// A tiny router on the History API — enough for the template's pages (no library).
//
// Inside tin.bar, tin.js keeps the app's history itself: pushState / replaceState do not go into the
// browser tab's history, tin.bar learns the address. In full screen the tin.bar address shows the
// path (tin.bar/app/<slug>/links/a), back / swipe walks the app's pages; in the small window back
// walks only tin.bar. Your router does not need to know: use pushState / replaceState and popstate
// as usual (Vue Router, React Router and others work the same way).

/** Where index.html lives: `/miniapp-template/` on GitHub Pages, `/` in development. */
export const basePath = new URL('../', import.meta.url).pathname;

/**
 * GitHub Pages has no server: an unknown path (/miniapp-template/links/a — a shared link) gets
 * public/404.html, which sends it here as `?p=/links/a`. Put the path back without a new history entry.
 */
export function restoreFrom404(): void {
    const q = new URLSearchParams(location.search);
    const p = q.get('p');
    if (p === null) return;
    const [path, query = ''] = p.replace(/^\/+/, '').split('?');
    history.replaceState(history.state, '', `${basePath}${path}${query ? `?${query}` : ''}${location.hash}`);
}

/** The current page: path after the app root (`links/a`; `` — home) and the query. */
export function current(): { path: string; query: URLSearchParams } {
    const p = location.pathname;
    const path = p.startsWith(basePath) ? p.slice(basePath.length) : p.replace(/^\/+/, '');
    return { path: path.replace(/\/+$/, ''), query: new URLSearchParams(location.search) };
}

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
window.addEventListener('popstate', emit);

/** Another page of the app: a new history entry (`replace` — instead of the current one). */
export function go(to: string, opts: { replace?: boolean } = {}): void {
    const url = `${basePath}${to.replace(/^\/+/, '')}`;
    if (opts.replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
    emit();
}

/** Page changed (a link, back / forward, tin.bar back in full screen). Returns unsubscribe. */
export function onRoute(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** An `<a>` that changes the page without loading it again (the href works for "open in new tab" too). */
export function routeLink(to: string, text: string, cls = 'link'): HTMLAnchorElement {
    const a = document.createElement('a');
    a.className = cls;
    a.textContent = text;
    a.href = `${basePath}${to.replace(/^\/+/, '')}`;
    a.onclick = (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        go(to);
    };
    return a;
}
