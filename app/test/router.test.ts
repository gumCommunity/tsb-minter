// @vitest-environment happy-dom
// The template's router on the History API: pages, replace, a shared link through GitHub Pages 404.html.
import { describe, expect, it } from 'vitest';
import { basePath, current, go, onRoute, restoreFrom404, routeLink } from '../src/router';

describe('router', () => {
    it('go: a new entry or a replace; listeners hear both', () => {
        history.replaceState(null, '', basePath);
        const seen: string[] = [];
        const off = onRoute(() => seen.push(current().path));
        go('links/a');
        expect(current().path).toBe('links/a');
        go('links/b?tab=2', { replace: true });
        expect(location.pathname).toBe(`${basePath}links/b`);
        expect(current().query.get('tab')).toBe('2');
        off();
        go('links');
        expect(seen).toEqual(['links/a', 'links/b']);
    });

    it('a shared link via 404.html (?p=…) gets its path back, hash kept', () => {
        history.replaceState(null, '', `${basePath}?p=${encodeURIComponent('/links/a?item=42')}#tinbar=1`);
        restoreFrom404();
        expect(location.pathname).toBe(`${basePath}links/a`);
        expect(location.search).toBe('?item=42');
        expect(location.hash).toBe('#tinbar=1');
    });

    it('routeLink: a click changes the page in place; the href works for "open in new tab"', () => {
        history.replaceState(null, '', basePath);
        const a = routeLink('links/b', 'B');
        expect(new URL(a.href).pathname).toBe(`${basePath}links/b`);
        a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
        expect(current().path).toBe('links/b');
    });
});
