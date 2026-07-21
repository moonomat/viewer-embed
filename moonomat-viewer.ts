import { attachFullscreen, type FullscreenController } from './fullscreen';
import { setStyles } from './styles';

const DEFAULT_VIEWER_BASE = 'https://moonomat.com/view/';

/**
 * Injects the element's default styles once per style scope, as a real
 * stylesheet rather than inline styles so consumer CSS can override them. The
 * layout defaults sit inside `:where()` (zero specificity — any consumer rule
 * wins, regardless of order); hiding direct <pre>/<code> children is behavior,
 * not theme, so that rule keeps normal specificity.
 *
 * The scope is the host's root node: a host inside another component's shadow
 * root gets the stylesheet injected THERE (document-level styles don't reach
 * shadow trees), everyone else shares one <style> in document.head.
 */
function ensureBaseStyles(host: HTMLElement): void {
    const root = host.getRootNode();
    const inShadow = root instanceof ShadowRoot;
    const scope: ParentNode = inShadow ? root : host.ownerDocument;
    const tag = host.localName;
    if (scope.querySelector(`style[data-moonomat-viewer-style="${tag}"]`)) return;
    const style = host.ownerDocument.createElement('style');
    style.setAttribute('data-moonomat-viewer-style', tag);
    style.textContent =
        `:where(${tag}){display:block;position:relative;aspect-ratio:4/3;` +
        `overflow:hidden;border-radius:12px;background:#0a0a0a}` +
        // Match the viewer's light background so the pre-load flash isn't dark.
        `:where(${tag}[theme=light]){background:#dcdcdc}` +
        `${tag}>pre,${tag}>code{display:none}`;
    (inShadow ? root : host.ownerDocument.head).appendChild(style);
}

class MoonomatViewer extends HTMLElement {
    static get observedAttributes(): string[] {
        return ['moon', 'src', 'poster', 'from-prev', 'viewer-base', 'title', 'theme'];
    }

    private iframe: HTMLIFrameElement | null = null;
    private activator: HTMLButtonElement | null = null;
    private targetOrigin = '*';
    private ready = false;
    private pending: string | null = null;
    private pendingTheme: string | null = null;
    /** Fetched same-origin `src` content awaiting the bridge (see syncSrcContent). */
    private pendingData: { name: string; data: ArrayBuffer } | null = null;
    /** Capabilities advertised by the viewer's `moonomat:ready` message. */
    private features = new Set<string>();
    private fetchToken = 0;
    private fullscreen: FullscreenController | null = null;
    /** The iframe URL last set (base, or `base?url=…` for a deferred remote src). */
    private iframeSrc = '';

    connectedCallback(): void {
        // A parser-created element can upgrade before its children (<code>,
        // <img>) are parsed — e.g. with the script in <head> without `defer` —
        // so wait for the DOM to complete before reading child sources.
        // The `once` + stable listener ref make repeated connects harmless.
        if (this.ownerDocument.readyState === 'loading') {
            this.ownerDocument.addEventListener('DOMContentLoaded', this.onDomContentLoaded, {
                once: true,
            });
            return;
        }
        this.init();
    }

    disconnectedCallback(): void {
        window.removeEventListener('message', this.onMessage);
        this.fullscreen?.destroy();
        this.fullscreen = null;
    }

    private onDomContentLoaded = (): void => {
        if (this.isConnected) this.init();
    };

    private init(): void {
        ensureBaseStyles(this);
        this.setTargetOriginFromBase();

        if (this.iframe) {
            // Reconnected after a DOM move: the browser reloads a moved iframe
            // and disconnectedCallback tore the bridge down — re-wire and wait
            // for the fresh ready signal before re-posting any inline source.
            // (`fullscreen` doubles as the "already wired" flag.)
            if (!this.fullscreen) {
                this.ready = false;
                this.wireIframe();
                this.resolveAndQueue();
                this.syncSrcContent();
            }
            return;
        }
        if (this.activator) return; // reconnected while showing the poster

        // Activator (click-to-load poster) is used when a poster source exists:
        // a `poster` attribute, or a child <img> (VitePress-friendly: child
        // <img src> gets its URL rewritten/hashed by the build, attributes don't).
        if (this.resolvePosterUrl()) {
            this.renderActivator();
        } else {
            this.mountIframe();
        }
    }

    attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
        if (oldValue === newValue) return;

        if (name === 'title') {
            if (this.iframe) this.iframe.title = newValue ?? 'Moonomat viewer';
            return;
        }

        if (name === 'poster') {
            const img = this.activator?.querySelector('img');
            if (img && newValue) img.src = newValue;
            return;
        }

        if (name === 'theme') {
            // Live-switch over the bridge — no iframe reload. The boot URL still
            // carries `?theme=` for the initial paint, and any later reload
            // recomputes the src from the current attribute anyway.
            if (this.iframe) {
                this.pendingTheme = newValue ?? 'dark';
                this.flush();
                // Keep the bookkeeping in step: the live switch changed what the
                // boot URL would be without reloading — record it so a later
                // source change doesn't see a theme-only diff and reload.
                this.iframeSrc = this.computeIframeSrc(
                    this.getAttribute('viewer-base') ?? DEFAULT_VIEWER_BASE,
                );
            }
            this.fullscreen?.setLight(newValue === 'light');
            return;
        }

        if (name === 'viewer-base') this.setTargetOriginFromBase();

        // Source changed after the iframe was mounted. A deferred remote `src`
        // (`?url=`) reloads the iframe; an inline source re-posts over the bridge.
        if (this.iframe) {
            const base = this.getAttribute('viewer-base') ?? DEFAULT_VIEWER_BASE;
            this.applyIframeSrc(this.computeIframeSrc(base));
            // Queue the inline source (if any): an inline→inline change re-posts now;
            // after a deferred(`?url=`)→inline reload it posts on the next ready signal
            // (without this, that transition left the viewer blank).
            this.resolveAndQueue();
            this.syncSrcContent();
        }
    }

    /** Reloads the iframe when `next` differs from the last URL we set. */
    private applyIframeSrc(next: string): void {
        if (!this.iframe || next === this.iframeSrc) return;
        this.iframeSrc = next;
        this.ready = false;
        this.fullscreen?.setReady(false);
        this.iframe.src = next;
    }

    private setTargetOriginFromBase(): void {
        const base = this.getAttribute('viewer-base') ?? DEFAULT_VIEWER_BASE;
        try {
            this.targetOrigin = new URL(base, window.location.href).origin;
        } catch {
            this.targetOrigin = '*';
        }
    }

    /**
     * Reads the poster URL from either the `poster` attribute or a direct
     * child <img>. The child-img form exists so build tools (VitePress, Vite)
     * can rewrite/hash the asset URL — they only do that for known asset
     * attributes like <img src>, not for arbitrary custom-element attributes.
     */
    private resolvePosterUrl(): string | null {
        const attr = this.getAttribute('poster');
        if (attr) return attr;
        const src = this.querySelector<HTMLImageElement>(':scope > img')?.src;
        return src && src.length > 0 ? src : null;
    }

    private renderActivator(): void {
        const poster = this.resolvePosterUrl();
        if (!poster) return;

        // Remove any child <img> we used as the poster source so it doesn't
        // render alongside our activator. We re-create the image inside the
        // button below.
        this.querySelectorAll(':scope > img').forEach((img) => img.remove());

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('aria-label', 'Load interactive viewer');
        setStyles(btn, {
            all: 'unset',
            display: 'block',
            width: '100%',
            height: '100%',
            cursor: 'pointer',
            position: 'relative',
            'box-sizing': 'border-box',
        });

        const img = document.createElement('img');
        img.src = poster;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        setStyles(img, {
            display: 'block',
            width: '100%',
            height: '100%',
            'object-fit': 'contain',
            'object-position': 'center',
        });

        const overlay = document.createElement('span');
        overlay.setAttribute('aria-hidden', 'true');
        setStyles(overlay, {
            position: 'absolute',
            inset: '0',
            display: 'grid',
            'place-items': 'center',
            background: 'linear-gradient(transparent 60%, rgba(0,0,0,0.25))',
            transition: 'background 150ms ease',
        });

        // Simple circular play affordance.
        const badge = document.createElement('span');
        setStyles(badge, {
            width: '64px',
            height: '64px',
            'border-radius': '50%',
            background: 'rgba(0,0,0,0.55)',
            'backdrop-filter': 'blur(4px)',
            '-webkit-backdrop-filter': 'blur(4px)',
            display: 'grid',
            'place-items': 'center',
            color: 'white',
            font: '600 13px/1 system-ui, sans-serif',
            'letter-spacing': '0.04em',
            transition: 'transform 150ms ease, background 150ms ease',
        });
        badge.textContent = '▶';

        btn.addEventListener('mouseenter', () => {
            badge.style.transform = 'scale(1.08)';
            badge.style.background = 'rgba(0,0,0,0.7)';
        });
        btn.addEventListener('mouseleave', () => {
            badge.style.transform = 'scale(1)';
            badge.style.background = 'rgba(0,0,0,0.55)';
        });

        overlay.appendChild(badge);
        btn.append(img, overlay);

        btn.addEventListener('click', () => this.activate());

        this.appendChild(btn);
        this.activator = btn;
    }

    private activate(): void {
        if (!this.activator) return;
        this.activator.remove();
        this.activator = null;
        this.mountIframe();
    }

    private hasInlineSource(): boolean {
        return (
            (this.getAttribute('moon')?.length ?? 0) > 0 ||
            this.hasAttribute('from-prev') ||
            extractCodeText(this) !== null
        );
    }

    /**
     * The absolute form of a `src` that shares the embedding page's origin
     * (including relative URLs), or null. Same-origin sources are fetched by
     * the ELEMENT (no CORS involved) and handed to the viewer as bytes over
     * the bridge — the viewer's own cross-origin fetch would be CORS-blocked.
     */
    private sameOriginSrcUrl(): string | null {
        const src = this.getAttribute('src');
        if (!src || this.hasInlineSource()) return null;
        try {
            const absolute = new URL(src, window.location.href);
            return absolute.origin === window.location.origin ? absolute.toString() : null;
        } catch {
            return null;
        }
    }

    /**
     * The iframe URL. A cross-origin remote `src` with no inline source is
     * DEFERRED to the viewer's own `?url=` loader — which fetches, rewrites
     * GitHub URLs to a CORS-enabled CDN, and unpacks `.moons`/`.moon.zip`
     * bundles before running. A same-origin `src` uses the bare viewer: the
     * element fetches it itself (syncSrcContent) and posts the bytes over the
     * bridge — unless `forceUrlParam` requests the `?url=` form (the fallback
     * when the viewer lacks the `load-data` feature or the local fetch fails).
     * Inline sources (the `moon` attribute, a child code block, `from-prev`)
     * always use the bare viewer + the postMessage bridge.
     *
     * The `theme` attribute (`light`; anything else means dark) rides along as
     * the viewer's `?theme=` boot param for the initial paint; later theme
     * changes go over the bridge (`moonomat:theme`) without a reload.
     */
    private computeIframeSrc(base: string, opts?: { forceUrlParam?: boolean }): string {
        const params: string[] = [];

        const theme = this.getAttribute('theme');
        if (theme) params.push(`theme=${encodeURIComponent(theme)}`);

        const src = this.getAttribute('src');
        if (src && !this.hasInlineSource()) {
            const bridged = !opts?.forceUrlParam && this.sameOriginSrcUrl() !== null;
            if (!bridged) {
                try {
                    const absolute = new URL(src, window.location.href).toString();
                    params.push(`url=${encodeURIComponent(absolute)}`);
                } catch {
                    /* malformed src → fall back to the bare viewer */
                }
            }
        }

        if (params.length === 0) return base;
        const sep = base.includes('?') ? '&' : '?';
        return `${base}${sep}${params.join('&')}`;
    }

    /**
     * Fetches a same-origin `src` ourselves and queues the bytes for the
     * bridge. On fetch failure, falls back to the `?url=` form so the viewer
     * surfaces its own error state instead of staying blank.
     */
    private syncSrcContent(): void {
        this.pendingData = null;
        const token = ++this.fetchToken;
        const url = this.sameOriginSrcUrl();
        if (!url) return;
        void fetch(url)
            .then(async (response) => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.arrayBuffer();
                if (token !== this.fetchToken) return; // superseded by a newer source
                const name = new URL(url).pathname.split('/').pop() || 'main.moon';
                this.pendingData = { name, data };
                this.flush();
            })
            .catch(() => {
                if (token !== this.fetchToken) return;
                this.reloadWithUrlParam();
            });
    }

    /** Reloads the iframe on the `?url=` form (the pre-`load-data` behavior). */
    private reloadWithUrlParam(): void {
        const base = this.getAttribute('viewer-base') ?? DEFAULT_VIEWER_BASE;
        this.applyIframeSrc(this.computeIframeSrc(base, { forceUrlParam: true }));
    }

    private mountIframe(): void {
        const base = this.getAttribute('viewer-base') ?? DEFAULT_VIEWER_BASE;

        const iframe = document.createElement('iframe');
        this.iframeSrc = this.computeIframeSrc(base);
        iframe.src = this.iframeSrc;
        iframe.loading = 'lazy';
        iframe.title = this.getAttribute('title') ?? 'Moonomat viewer';
        iframe.setAttribute('allow', 'fullscreen; xr-spatial-tracking');
        setStyles(iframe, { width: '100%', height: '100%', border: '0', display: 'block' });

        this.appendChild(iframe);
        this.iframe = iframe;

        this.wireIframe();
        this.resolveAndQueue();
        this.syncSrcContent();
    }

    private wireIframe(): void {
        window.addEventListener('message', this.onMessage);
        this.fullscreen = attachFullscreen(this);
    }

    private onMessage = (event: MessageEvent): void => {
        if (!this.iframe || event.source !== this.iframe.contentWindow) return;
        // If viewer content ever navigated the iframe off-origin, that page
        // could message us through the same window — require the viewer origin.
        if (this.targetOrigin !== '*' && event.origin !== this.targetOrigin) return;
        const data = event.data as { type?: unknown; features?: unknown } | null;
        if (data?.type === 'moonomat:ready') {
            this.features = new Set(
                Array.isArray(data.features)
                    ? data.features.filter((f): f is string => typeof f === 'string')
                    : [],
            );
            this.ready = true;
            this.fullscreen?.setReady(true);
            this.flush();
        }
    };

    private flush(): void {
        if (!this.ready) return;
        const win = this.iframe?.contentWindow;
        if (!win) return;
        if (this.pendingTheme !== null) {
            win.postMessage({ type: 'moonomat:theme', theme: this.pendingTheme }, this.targetOrigin);
            this.pendingTheme = null;
        }
        if (this.pendingData !== null) {
            if (this.features.has('load-data')) {
                const { name, data } = this.pendingData;
                win.postMessage({ type: 'moonomat:load', name, data }, this.targetOrigin);
                this.pendingData = null;
            } else {
                // Older deployed viewer without the bytes channel: fall back to
                // the `?url=` form (it may hit CORS, but the viewer then shows
                // its own error state instead of staying blank).
                this.pendingData = null;
                this.reloadWithUrlParam();
                return;
            }
        }
        if (this.pending !== null) {
            win.postMessage({ type: 'moonomat:load', moon: this.pending }, this.targetOrigin);
            this.pending = null;
        }
    }

    private resolveAndQueue(): void {
        // Mirror the CURRENT inline source, including null — a queued source
        // whose attribute was since removed must not post later (it would
        // overwrite content that arrived via `src` in the meantime).
        this.pending = this.resolve();
        this.flush();
    }

    /**
     * The INLINE source (moon attribute, child code, or `from-prev`) to post over
     * the bridge, or null. A remote `src` is intentionally NOT fetched here — it is
     * deferred to the iframe's `?url=` loader (see {@link computeIframeSrc}), which
     * also unpacks `.moons`/`.moon.zip` bundles and rewrites GitHub URLs.
     */
    private resolve(): string | null {
        const inline = this.getAttribute('moon');
        if (inline !== null && inline.length > 0) return inline;

        if (this.hasAttribute('from-prev')) {
            const text = extractCodeText(this.previousElementSibling);
            if (text) return text;
        }

        const child = extractCodeText(this);
        if (child) return child;

        return null;
    }
}

function extractCodeText(el: Element | null): string | null {
    if (!el) return null;
    const code = el.matches('code') ? el : el.querySelector('code, pre');
    const text = (code ?? el).textContent;
    return text && text.trim().length > 0 ? dedent(text) : null;
}

/**
 * Strips surrounding blank lines and the common leading indentation that
 * pretty-printed HTML adds to a child code block, so authors can indent the
 * source with their markup. Relative indentation (YAML-significant) is kept.
 */
function dedent(text: string): string {
    const lines = text.replace(/^\n+/, '').trimEnd().split('\n');
    let indent = Infinity;
    for (const line of lines) {
        if (line.trim().length === 0) continue;
        indent = Math.min(indent, line.length - line.trimStart().length);
    }
    if (indent === 0 || !isFinite(indent)) return lines.join('\n');
    return lines.map((line) => line.slice(indent)).join('\n');
}

export function defineMoonomatViewer(tagName = 'moonomat-viewer'): void {
    if (!customElements.get(tagName)) {
        customElements.define(tagName, MoonomatViewer);
    }
}

export { MoonomatViewer };

/**
 * The `<moonomat-viewer>` attributes as JSX props. All values are plain
 * string attributes (see the README's attribute table); the extra members
 * cover the common JSX passthroughs so the tag is usable without casts.
 */
export interface MoonomatViewerAttributes {
    /** URL of a `.moon`, `.moons`, `.moon.zip`, or `.glb`. */
    src?: string;
    /** Inline Moon source (prefer a child code block for multiline YAML). */
    moon?: string;
    /** Read the inline source from the previous sibling's code block. */
    'from-prev'?: boolean | '';
    /** Click-to-load placeholder image URL. */
    poster?: string;
    /** `light` for the light scheme; omit for dark (the default). */
    theme?: string;
    /** Accessible title for the embedded iframe. */
    title?: string;
    'viewer-base'?: string;
    id?: string;
    slot?: string;
    hidden?: boolean;
    class?: string;
    className?: string;
    style?: string | Record<string, string | number>;
    children?: unknown;
    key?: string | number | null;
    ref?: unknown;
    [dataAttr: `data-${string}`]: string | undefined;
}

// JSX typings so the tag type-checks in .tsx out of the box. The `react`
// augmentation is what React 19 reads (JSX moved into the module; the
// jsx-runtime namespaces extend React.JSX, so this flows through); the
// global namespace covers React ≤ 18 and other global-JSX consumers.
declare global {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace JSX {
        interface IntrinsicElements {
            'moonomat-viewer': MoonomatViewerAttributes;
        }
    }
}
declare module 'react' {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace JSX {
        interface IntrinsicElements {
            'moonomat-viewer': MoonomatViewerAttributes;
        }
    }
}
