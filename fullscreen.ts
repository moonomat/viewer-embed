import { setStyles } from './styles';

const ICON_EXPAND = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/>
  <line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>
</svg>`;

const ICON_COMPRESS = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/>
  <line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>
</svg>`;

// Vendor-prefixed shims for older Safari. Modern Safari (16.4+) supports the
// unprefixed API, but the prefixed names still exist as aliases on some builds
// of iOS/macOS Safari and don't hurt to keep.
interface FullscreenShims {
    webkitRequestFullscreen?: () => Promise<void> | void;
    webkitExitFullscreen?: () => Promise<void> | void;
    webkitFullscreenElement?: Element | null;
}

export interface FullscreenController {
    /** Call when the viewer signals it's ready, to reveal the button. */
    setReady(ready: boolean): void;
    /** Switch the button between the dark (default) and light palettes. */
    setLight(light: boolean): void;
    /** Remove listeners and the button. Call from `disconnectedCallback`. */
    destroy(): void;
}

/** Button colors per host theme — a dark pill reads as obtrusive on the light viewer. */
const PALETTES = {
    dark: { bg: 'rgba(0,0,0,0.6)', bgHover: 'rgba(0,0,0,0.85)', fg: 'white' },
    light: { bg: 'rgba(255,255,255,0.7)', bgHover: 'rgba(255,255,255,0.95)', fg: '#333' },
};

/**
 * Attaches a YouTube-style fullscreen toggle to a host element.
 *
 * The host must be `position: relative` (or otherwise a containing block)
 * because the button is absolutely positioned in its bottom-right corner.
 *
 * The button stays hidden until `setReady(true)` is called — there's no point
 * letting users fullscreen a blank/loading iframe.
 */
export function attachFullscreen(host: HTMLElement): FullscreenController {
    // No element-fullscreen API at all (iPhone Safari) or fullscreen blocked
    // by permissions policy: return an inert controller instead of a dead button.
    const hostShims = host as HTMLElement & FullscreenShims;
    const supported =
        typeof hostShims.requestFullscreen === 'function' ||
        typeof hostShims.webkitRequestFullscreen === 'function';
    if (!supported || document.fullscreenEnabled === false) {
        return { setReady: () => undefined, setLight: () => undefined, destroy: () => undefined };
    }

    let palette = host.getAttribute('theme') === 'light' ? PALETTES.light : PALETTES.dark;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Toggle fullscreen');
    btn.innerHTML = ICON_EXPAND;
    setStyles(btn, {
        all: 'unset',
        position: 'absolute',
        bottom: '12px',
        right: '12px',
        'z-index': '10',
        width: '32px',
        height: '32px',
        'border-radius': '6px',
        background: palette.bg,
        'backdrop-filter': 'blur(4px)',
        '-webkit-backdrop-filter': 'blur(4px)',
        display: 'grid',
        'place-items': 'center',
        cursor: 'pointer',
        color: palette.fg,
        opacity: '0',
        'pointer-events': 'none',
        transition: 'opacity 150ms ease, transform 150ms ease, background 150ms ease',
        'box-sizing': 'border-box',
    });

    let ready = false;
    let hovered = false;

    // Touch-first devices never hover: keep the button visible whenever ready.
    const hoverless =
        typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches;

    const updateVisibility = (): void => {
        const shouldShow = ready && (hoverless || hovered || isFullscreen());
        btn.style.opacity = shouldShow ? '1' : '0';
        btn.style.pointerEvents = shouldShow ? 'auto' : 'none';
    };

    const onHostEnter = (): void => { hovered = true; updateVisibility(); };
    const onHostLeave = (): void => { hovered = false; updateVisibility(); };

    const onBtnEnter = (): void => {
        btn.style.background = palette.bgHover;
        btn.style.transform = 'scale(1.08)';
    };
    const onBtnLeave = (): void => {
        btn.style.background = palette.bg;
        btn.style.transform = 'scale(1)';
    };

    const isFullscreen = (): boolean => {
        const doc = document as Document & FullscreenShims;
        const el = document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
        return el === host;
    };

    const requestFs = (): Promise<void> | void => {
        const el = host as HTMLElement & FullscreenShims;
        if (el.requestFullscreen) return el.requestFullscreen();
        if (el.webkitRequestFullscreen) return el.webkitRequestFullscreen();
    };

    const exitFs = (): Promise<void> | void => {
        const doc = document as Document & FullscreenShims;
        if (document.exitFullscreen) return document.exitFullscreen();
        if (doc.webkitExitFullscreen) return doc.webkitExitFullscreen();
    };

    const onClick = (): void => {
        try {
            if (isFullscreen()) void exitFs();
            else void requestFs();
        } catch (err) {
            console.error('[moonomat-viewer] fullscreen toggle failed:', err);
        }
    };

    const onFullscreenChange = (): void => {
        btn.innerHTML = isFullscreen() ? ICON_COMPRESS : ICON_EXPAND;
        // While fullscreen, keep the button visible even without hover.
        updateVisibility();
    };

    host.addEventListener('mouseenter', onHostEnter);
    host.addEventListener('mouseleave', onHostLeave);
    btn.addEventListener('mouseenter', onBtnEnter);
    btn.addEventListener('mouseleave', onBtnLeave);
    btn.addEventListener('click', onClick);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);

    host.appendChild(btn);

    return {
        setReady(value: boolean): void {
            ready = value;
            updateVisibility();
        },
        setLight(light: boolean): void {
            palette = light ? PALETTES.light : PALETTES.dark;
            btn.style.background = palette.bg;
            btn.style.color = palette.fg;
        },
        destroy(): void {
            host.removeEventListener('mouseenter', onHostEnter);
            host.removeEventListener('mouseleave', onHostLeave);
            btn.removeEventListener('mouseenter', onBtnEnter);
            btn.removeEventListener('mouseleave', onBtnLeave);
            btn.removeEventListener('click', onClick);
            document.removeEventListener('fullscreenchange', onFullscreenChange);
            document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
            btn.remove();
        },
    };
}
