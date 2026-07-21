/**
 * Unit tests for the <moonomat-viewer> custom element (jsdom).
 *
 * jsdom never navigates iframes, so the tests drive the embed protocol by
 * hand: dispatching `moonomat:ready` MessageEvents sourced from the iframe's
 * contentWindow and spying on `contentWindow.postMessage` to observe the
 * `moonomat:load` replies.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineMoonomatViewer } from './moonomat-viewer';

defineMoonomatViewer();

const VIEWER_BASE = 'https://moonomat.com/view/';
const VIEWER_ORIGIN = 'https://moonomat.com';

function mount(attrs: Record<string, string> = {}, innerHTML = ''): HTMLElement {
    const el = document.createElement('moonomat-viewer');
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    if (innerHTML) el.innerHTML = innerHTML;
    document.body.appendChild(el);
    return el;
}

function iframeOf(el: HTMLElement): HTMLIFrameElement {
    const iframe = el.querySelector('iframe');
    if (!iframe) throw new Error('no iframe mounted');
    return iframe;
}

function postReady(
    iframe: HTMLIFrameElement,
    features?: string[],
    origin: string = VIEWER_ORIGIN,
): void {
    window.dispatchEvent(
        new MessageEvent('message', {
            data: { type: 'moonomat:ready', ...(features ? { features } : {}) },
            origin,
            source: iframe.contentWindow,
        }),
    );
}

function spyPost(iframe: HTMLIFrameElement): ReturnType<typeof vi.fn> {
    const win = iframe.contentWindow;
    if (!win) throw new Error('no contentWindow');
    const spy = vi.fn();
    win.postMessage = spy;
    return spy;
}

beforeEach(() => {
    document.body.innerHTML = '';
    document.head.querySelectorAll('style[data-moonomat-viewer-style]').forEach((s) => s.remove());
});

describe('<moonomat-viewer> sources', () => {
    it('mounts the bare viewer and posts an inline `moon` attribute after ready', () => {
        const el = mount({ moon: 'render: box' });
        const iframe = iframeOf(el);
        expect(iframe.src).toBe(VIEWER_BASE);

        const post = spyPost(iframe);
        expect(post).not.toHaveBeenCalled(); // nothing before the handshake
        postReady(iframe);
        expect(post).toHaveBeenCalledWith(
            { type: 'moonomat:load', moon: 'render: box' },
            VIEWER_ORIGIN,
        );
    });

    it('defers a remote `src` to the viewer ?url= loader', () => {
        const el = mount({ src: 'https://example.com/design.moon.zip' });
        expect(iframeOf(el).src).toBe(
            `${VIEWER_BASE}?url=${encodeURIComponent('https://example.com/design.moon.zip')}`,
        );
    });

    it('fetches a same-origin `src` itself and posts the bytes over the bridge', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('moon: "1.0"')));
        try {
            const el = mount({ src: '/models/a.moon' });
            const iframe = iframeOf(el);
            expect(iframe.src).toBe(VIEWER_BASE); // bare viewer — no ?url=

            const post = spyPost(iframe);
            postReady(iframe, ['load-data']);
            await vi.waitFor(() => expect(post).toHaveBeenCalled());

            const [msg, origin] = post.mock.calls[0] as [
                { type: string; name: string; data: ArrayBuffer },
                string,
            ];
            expect(origin).toBe(VIEWER_ORIGIN);
            expect(msg.type).toBe('moonomat:load');
            expect(msg.name).toBe('a.moon');
            expect(new TextDecoder().decode(msg.data)).toBe('moon: "1.0"');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('defers the same-origin src fetch until poster activation', () => {
        const fetchSpy = vi.fn().mockResolvedValue(new Response('moon: "1.0"'));
        vi.stubGlobal('fetch', fetchSpy);
        try {
            const el = mount({ src: '/models/a.moon', poster: '/p.webp' });
            expect(el.querySelector('iframe')).toBeNull();
            expect(fetchSpy).not.toHaveBeenCalled(); // nothing until the visitor clicks

            el.querySelector('button')?.click();
            expect(el.querySelector('iframe')).not.toBeNull();
            expect(fetchSpy).toHaveBeenCalledWith(
                new URL('/models/a.moon', window.location.href).toString(),
            );
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('falls back to the ?url= form when the viewer lacks the load-data feature', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('moon: "1.0"')));
        try {
            const el = mount({ src: '/models/a.moon' });
            const iframe = iframeOf(el);
            postReady(iframe); // an older viewer: no features advertised

            const absolute = new URL('/models/a.moon', window.location.href).toString();
            await vi.waitFor(() =>
                expect(iframe.src).toBe(`${VIEWER_BASE}?url=${encodeURIComponent(absolute)}`),
            );
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('falls back to the ?url= form when the local fetch fails', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
        try {
            const el = mount({ src: '/models/missing.moon' });
            const iframe = iframeOf(el);
            const absolute = new URL('/models/missing.moon', window.location.href).toString();
            await vi.waitFor(() =>
                expect(iframe.src).toBe(`${VIEWER_BASE}?url=${encodeURIComponent(absolute)}`),
            );
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('posts a child code block as inline source', () => {
        const el = mount({}, '<code>render: sphere</code>');
        const iframe = iframeOf(el);
        expect(iframe.src).toBe(VIEWER_BASE);
        const post = spyPost(iframe);
        postReady(iframe);
        expect(post).toHaveBeenCalledWith(
            { type: 'moonomat:load', moon: 'render: sphere' },
            VIEWER_ORIGIN,
        );
    });

    it('dedents an indented child code block (pretty-printed HTML)', () => {
        const el = mount(
            {},
            '<code>\n    moon: "1.0"\n    render:\n        op: Sphere\n  </code>',
        );
        const iframe = iframeOf(el);
        const post = spyPost(iframe);
        postReady(iframe);
        expect(post).toHaveBeenCalledWith(
            { type: 'moonomat:load', moon: 'moon: "1.0"\nrender:\n    op: Sphere' },
            VIEWER_ORIGIN,
        );
    });

    it('posts the previous sibling code block with `from-prev`', () => {
        const pre = document.createElement('pre');
        pre.textContent = 'render: torus';
        document.body.appendChild(pre);
        const el = mount({ 'from-prev': '' });
        const iframe = iframeOf(el);
        const post = spyPost(iframe);
        postReady(iframe);
        expect(post).toHaveBeenCalledWith(
            { type: 'moonomat:load', moon: 'render: torus' },
            VIEWER_ORIGIN,
        );
    });

    it('ignores ready signals not sourced from its own iframe', () => {
        const el = mount({ moon: 'render: box' });
        const post = spyPost(iframeOf(el));
        window.dispatchEvent(
            new MessageEvent('message', { data: { type: 'moonomat:ready' }, source: null }),
        );
        expect(post).not.toHaveBeenCalled();
    });

    it('ignores ready signals from a foreign origin (iframe navigated away)', () => {
        const el = mount({ moon: 'render: box' });
        const iframe = iframeOf(el);
        const post = spyPost(iframe);
        postReady(iframe, undefined, 'https://evil.example.com');
        expect(post).not.toHaveBeenCalled();

        postReady(iframe); // the real viewer origin still works
        expect(post).toHaveBeenCalled();
    });
});

describe('<moonomat-viewer> attribute changes', () => {
    it('re-posts when the inline `moon` attribute changes, without reloading', () => {
        const el = mount({ moon: 'render: box' });
        const iframe = iframeOf(el);
        const post = spyPost(iframe);
        postReady(iframe);
        el.setAttribute('moon', 'render: sphere');
        expect(post).toHaveBeenLastCalledWith(
            { type: 'moonomat:load', moon: 'render: sphere' },
            VIEWER_ORIGIN,
        );
        expect(iframe.src).toBe(VIEWER_BASE);
    });

    it('reloads the iframe when a deferred `src` changes', () => {
        const el = mount({ src: 'https://example.com/a.moon' });
        const iframe = iframeOf(el);
        postReady(iframe);
        el.setAttribute('src', 'https://example.com/b.moon');
        expect(iframe.src).toBe(
            `${VIEWER_BASE}?url=${encodeURIComponent('https://example.com/b.moon')}`,
        );
    });

    it('recovers from a deferred `src` → inline transition (posts after the reload ready)', () => {
        const el = mount({ src: 'https://example.com/a.moon' });
        const iframe = iframeOf(el);
        postReady(iframe);
        el.setAttribute('moon', 'render: box'); // inline now wins → bare viewer + bridge
        expect(iframe.src).toBe(VIEWER_BASE);
        const post = spyPost(iframe);
        postReady(iframe); // the reloaded viewer announces ready again
        expect(post).toHaveBeenCalledWith(
            { type: 'moonomat:load', moon: 'render: box' },
            VIEWER_ORIGIN,
        );
    });

    it('pins postMessage to the viewer-base origin and follows changes', () => {
        const el = mount({ moon: 'render: box', 'viewer-base': 'https://staging.example.com/view/' });
        const iframe = iframeOf(el);
        expect(iframe.src).toBe('https://staging.example.com/view/');
        const post = spyPost(iframe);
        postReady(iframe, undefined, 'https://staging.example.com');
        expect(post).toHaveBeenLastCalledWith(expect.anything(), 'https://staging.example.com');

        el.setAttribute('viewer-base', 'https://other.example.com/view/');
        expect(iframe.src).toBe('https://other.example.com/view/');
        // jsdom replaces contentWindow on the src change — spy on the new one.
        const postAfterReload = spyPost(iframe);
        postReady(iframe, undefined, 'https://other.example.com'); // reloaded viewer announces ready again
        expect(postAfterReload).toHaveBeenLastCalledWith(
            expect.anything(),
            'https://other.example.com',
        );
    });

    it('threads `theme` into the boot URL and live-switches over the bridge without reload', () => {
        const el = mount({ moon: 'render: box', theme: 'light' });
        const iframe = iframeOf(el);
        expect(iframe.src).toBe(`${VIEWER_BASE}?theme=light`);

        const post = spyPost(iframe);
        postReady(iframe);
        el.setAttribute('theme', 'dark');
        expect(iframe.src).toBe(`${VIEWER_BASE}?theme=light`); // no reload
        expect(post).toHaveBeenLastCalledWith(
            { type: 'moonomat:theme', theme: 'dark' },
            VIEWER_ORIGIN,
        );
    });

    it('queues a theme change until the viewer is ready', () => {
        const el = mount({ moon: 'render: box' });
        const iframe = iframeOf(el);
        const post = spyPost(iframe);
        el.setAttribute('theme', 'light'); // before the handshake
        expect(post).not.toHaveBeenCalled();

        postReady(iframe);
        expect(post).toHaveBeenCalledWith(
            { type: 'moonomat:theme', theme: 'light' },
            VIEWER_ORIGIN,
        );
        expect(post).toHaveBeenCalledWith(
            { type: 'moonomat:load', moon: 'render: box' },
            VIEWER_ORIGIN,
        );
    });

    it('combines `theme` with a deferred `src`', () => {
        const el = mount({ src: 'https://example.com/a.moon', theme: 'light' });
        expect(iframeOf(el).src).toBe(
            `${VIEWER_BASE}?theme=light&url=${encodeURIComponent('https://example.com/a.moon')}`,
        );
    });

    it('does not reload when a source change follows a live theme switch', () => {
        const el = mount({ moon: 'render: box', theme: 'light' });
        const iframe = iframeOf(el);
        const post = spyPost(iframe);
        postReady(iframe);

        el.setAttribute('theme', 'dark'); // live switch — iframe untouched
        el.setAttribute('moon', 'render: sphere');
        expect(iframe.src).toBe(`${VIEWER_BASE}?theme=light`); // still the boot URL — no reload
        expect(post).toHaveBeenLastCalledWith(
            { type: 'moonomat:load', moon: 'render: sphere' },
            VIEWER_ORIGIN,
        );
    });

    it('drops a queued inline source whose attribute was removed before ready', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('moon: "1.0"')));
        try {
            const el = mount({ moon: 'render: box' }); // queued while iframe boots
            const iframe = iframeOf(el);
            const post = spyPost(iframe);

            el.removeAttribute('moon');
            el.setAttribute('src', '/models/b.moon'); // same-origin → bridge bytes

            postReady(iframe, ['load-data']);
            await vi.waitFor(() => expect(post).toHaveBeenCalled());

            const messages = post.mock.calls.map(([m]) => m as { moon?: string; name?: string });
            expect(messages.some((m) => typeof m.moon === 'string')).toBe(false); // no stale inline
            expect(messages.some((m) => m.name === 'b.moon')).toBe(true);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('keeps the iframe title in sync with the `title` attribute', () => {
        const el = mount({ moon: 'render: box', title: 'My design' });
        const iframe = iframeOf(el);
        expect(iframe.title).toBe('My design');
        el.setAttribute('title', 'Other');
        expect(iframe.title).toBe('Other');
    });
});

describe('<moonomat-viewer> poster', () => {
    it('shows a click-to-load poster and mounts the iframe on activation', () => {
        const el = mount({ poster: '/thumb.webp', moon: 'render: box' });
        expect(el.querySelector('iframe')).toBeNull();
        const btn = el.querySelector('button');
        expect(btn?.querySelector('img')?.getAttribute('src')).toBe('/thumb.webp');

        btn?.click();
        const iframe = iframeOf(el);
        const post = spyPost(iframe);
        postReady(iframe);
        expect(post).toHaveBeenCalledWith(
            { type: 'moonomat:load', moon: 'render: box' },
            VIEWER_ORIGIN,
        );
    });

    it('uses a child <img> as poster source and consumes it', () => {
        const el = mount({}, '<img src="/thumb.webp"><code>render: box</code>');
        expect(el.querySelector('button')).not.toBeNull();
        expect(el.querySelectorAll(':scope > img').length).toBe(0); // moved into the button
        expect(el.querySelector('iframe')).toBeNull();
    });

    it('falls back to the iframe when `poster` is empty and no child <img> exists', () => {
        const el = mount({ poster: '', moon: 'render: box' });
        expect(el.querySelector('iframe')).not.toBeNull();
        expect(el.querySelector('button')).toBeNull();
    });
});

describe('<moonomat-viewer> lifecycle', () => {
    it('survives a DOM move: the bridge re-wires and re-posts after the reload ready', () => {
        const el = mount({ moon: 'render: box' });
        const iframe = iframeOf(el);
        postReady(iframe);

        const holder = document.createElement('div');
        document.body.appendChild(holder);
        holder.appendChild(el); // disconnect + reconnect (browsers reload a moved iframe)

        const post = spyPost(iframe);
        postReady(iframe);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith(
            { type: 'moonomat:load', moon: 'render: box' },
            VIEWER_ORIGIN,
        );
    });

    it('stops listening after removal from the DOM', () => {
        const el = mount({ moon: 'render: box' });
        const iframe = iframeOf(el);
        const post = spyPost(iframe);
        el.remove();
        postReady(iframe);
        expect(post).not.toHaveBeenCalled();
    });

    it('defers init until DOMContentLoaded while the document is parsing', () => {
        Object.defineProperty(document, 'readyState', {
            configurable: true,
            get: () => 'loading',
        });
        let el: HTMLElement;
        try {
            el = mount({}, '<code>render: box</code>');
            expect(el.querySelector('iframe')).toBeNull();
        } finally {
            Reflect.deleteProperty(document, 'readyState');
        }
        document.dispatchEvent(new Event('DOMContentLoaded'));
        expect(el.querySelector('iframe')).not.toBeNull();
    });

    it('injects its stylesheet into a containing shadow root', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const shadow = host.attachShadow({ mode: 'open' });
        const el = document.createElement('moonomat-viewer');
        el.setAttribute('moon', 'render: box');
        shadow.appendChild(el);

        // Document-level styles don't reach shadow trees — the sheet must be here.
        expect(
            shadow.querySelector('style[data-moonomat-viewer-style="moonomat-viewer"]'),
        ).not.toBeNull();
        expect(el.querySelector('iframe')).not.toBeNull();
    });

    it('injects the base stylesheet once per document', () => {
        mount({ moon: 'a' });
        mount({ moon: 'b' });
        const styles = document.head.querySelectorAll('style[data-moonomat-viewer-style]');
        expect(styles.length).toBe(1);
        expect(styles[0]?.textContent).toContain(':where(moonomat-viewer)');
    });
});

describe('<moonomat-viewer> fullscreen button', () => {
    const fullscreenBtn = (el: HTMLElement): HTMLButtonElement | null =>
        el.querySelector('button[aria-label="Toggle fullscreen"]');

    it('is omitted when the host has no fullscreen API (e.g. iPhone Safari)', () => {
        const el = mount({ moon: 'render: box' });
        expect(fullscreenBtn(el)).toBeNull();
    });

    it('attaches when the API exists, reveals on ready + hover, and toggles', () => {
        const el = document.createElement('moonomat-viewer');
        el.setAttribute('moon', 'render: box');
        const request = vi.fn();
        Object.defineProperty(el, 'requestFullscreen', { configurable: true, value: request });
        document.body.appendChild(el);

        const btn = fullscreenBtn(el);
        expect(btn).not.toBeNull();
        expect(btn?.style.opacity).toBe('0');

        postReady(iframeOf(el));
        el.dispatchEvent(new Event('mouseenter'));
        expect(btn?.style.opacity).toBe('1');

        btn?.click();
        expect(request).toHaveBeenCalled();
    });

    it('uses the light palette for theme="light" hosts and follows changes', () => {
        const el = document.createElement('moonomat-viewer');
        el.setAttribute('moon', 'render: box');
        el.setAttribute('theme', 'light');
        Object.defineProperty(el, 'requestFullscreen', { configurable: true, value: vi.fn() });
        document.body.appendChild(el);

        const btn = fullscreenBtn(el);
        expect(btn?.style.background).toContain('255'); // light pill

        el.setAttribute('theme', 'dark');
        expect(btn?.style.background).not.toContain('255'); // back to the dark pill
    });

    it('stays visible without hover on touch-only devices', () => {
        const matchMedia = vi.fn().mockImplementation((query: string) => ({
            matches: query === '(hover: none)',
        }));
        vi.stubGlobal('matchMedia', matchMedia);
        try {
            const el = document.createElement('moonomat-viewer');
            el.setAttribute('moon', 'render: box');
            Object.defineProperty(el, 'requestFullscreen', { configurable: true, value: vi.fn() });
            document.body.appendChild(el);

            const btn = fullscreenBtn(el);
            expect(btn?.style.opacity).toBe('0'); // still hidden until ready
            postReady(iframeOf(el));
            expect(btn?.style.opacity).toBe('1'); // no hover needed
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
