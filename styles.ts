/**
 * Sets inline styles one declaration at a time via `setProperty`. Assigning
 * `style.cssText` is all-or-nothing in some DOM implementations (one
 * unparseable declaration drops the whole block); per-declaration application
 * degrades gracefully instead.
 */
export function setStyles(el: HTMLElement, styles: Record<string, string>): void {
    for (const [prop, value] of Object.entries(styles)) {
        el.style.setProperty(prop, value);
    }
}
