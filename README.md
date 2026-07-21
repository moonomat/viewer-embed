# `<moonomat-viewer>`

Embed interactive, parametric [Moonomat](https://moonomat.com) 3D designs in any web
page — one script, one element. Visitors can orbit the model, tweak its parameters, go
fullscreen, and remix any design into their own copy on moonomat.com.

```html
<moonomat-viewer src="https://github.com/you/designs/blob/main/example.moons"></moonomat-viewer>
```

The element is a thin wrapper around the Moonomat Viewer, which runs in an iframe on
`moonomat.com`. The wrapper adds ~3 kB to your page; the viewer app itself loads inside the iframe from moonomat.com, 
so it never counts against your bundle, your bandwidth, or your build times, and viewer updates ship
without you redeploying.

## Quick start

Pick your setup:

### Plain HTML page

```html
<script src="https://moonomat.com/embed/v1.js"></script>

<moonomat-viewer src="https://example.com/designs/example.moon.zip"></moonomat-viewer>
```

That's everything — the script registers the element on load.

### React / TypeScript app

```bash
npm install @moonomat/viewer-embed
```

```tsx
import '@moonomat/viewer-embed'; // side-effect import: registers <moonomat-viewer>

export const ProductViewer = () => (
  <moonomat-viewer src="https://…/example.moon.zip" poster="/example.webp" theme="light" />
);
```

All props are plain string attributes, so the element works in JSX without a wrapper
component. The package ships TypeScript definitions including the JSX declaration, so
the tag type-checks in `.tsx` out of the box. Vue, Svelte, and other frameworks with
custom-element support work the same way: import the package once, use the tag.

### Markdown / static site generators

Load the script once in your site's HTML shell. For VitePress that means a custom
theme entry (`.vitepress/theme/index.ts`) that adds the script tag on app start:

```ts
import DefaultTheme from 'vitepress/theme';

export default {
    extends: DefaultTheme,
    enhanceApp() {
        if (typeof window === 'undefined') return; // skip during SSR build
        const s = document.createElement('script');
        s.src = 'https://moonomat.com/embed/v1.js';
        s.defer = true;
        document.head.appendChild(s);
    },
};
```

Then, in any markdown file, follow a fenced code block with a live viewer using
`from-prev` (raw HTML is valid markdown):

````md
```yaml
moon: "1.0"
doc: A sphere with a radius of 0.5 meters
render:
    op: Sphere
    with:
        radius: 0.5
```

<moonomat-viewer from-prev></moonomat-viewer>
````

The viewer renders the design from the preceding, still-visible code listing — ideal
for tutorials and API docs. Moonomat's own docs are built this way.

## Loading designs

**Remote** — point `src` at a publicly reachable `.moon` (single file),
`.moons` / `.moon.zip` (multi-file bundle), or `.glb`:

```html
<moonomat-viewer src="https://github.com/you/designs/blob/main/example.moons"></moonomat-viewer>
```

GitHub URLs get special treatment: a plain `github.com` or `raw.githubusercontent.com`
file URL is automatically fetched through the jsDelivr CDN (GitHub itself serves no
CORS headers), so you can link files straight from a public repo. This is the snippet
format that Moonomat's **Publish → Embed** action generates for you.

Files hosted on **your own domain** need no CORS setup at all — for a same-origin (or
relative) `src`, the element fetches the file itself and hands the contents to the
viewer:

```html
<moonomat-viewer src="/designs/example.moons"></moonomat-viewer>
```

Only a `src` on a third-party host (that isn't GitHub) must serve the file with an
`Access-Control-Allow-Origin` header.

**Inline** — the design travels inside your HTML as a child code block:

```html
<moonomat-viewer>
  <code>
    moon: "1.0"
    doc: A sphere with a radius of 0.5 meters
    render:
        op: Sphere
        with:
            radius: 0.5
  </code>
</moonomat-viewer>
```

Indent it to match your markup — the element strips the common leading indentation
before running the source, so the top-level keys land at column 0 and the YAML is
valid as written above (relative indentation, which YAML cares about, is preserved).
The code block is hidden once the viewer takes over.

Inline sources win over `src` when both are present.

## Attributes of `<moonomat-viewer>`

| Attribute | Description |
|---|---|
| `src` | URL of a `.moon`, `.moons`, `.moon.zip`, or `.glb`. GitHub file URLs are CORS-rewritten automatically. |
| `moon` | Inline Moon source as an attribute value — fine for one-liners; prefer a child code block for multiline YAML. |
| `from-prev` | Boolean: read the inline source from the previous sibling's `<code>`/`<pre>`. |
| `poster` | Image URL shown as a click-to-load placeholder — no iframe or network activity until the visitor clicks. |
| `theme` | `light` for the light scheme; omit for dark (the default). Changes apply live, without reloading the viewer. |
| `title` | Accessible title for the embedded iframe (default: "Moonomat viewer"). |

All attributes are reactive: changing `src` reloads the viewer with the new design,
changing `moon` swaps the design in place, changing `theme` switches the scheme
instantly.

## Click-to-load poster

Below the fold or in link-heavy pages, avoid loading viewers the visitor may never
touch:

```html
<moonomat-viewer src="…" poster="/thumbnails/example.webp"></moonomat-viewer>
```

Alternatively, use a child `<img>` as the poster source — useful under bundlers
(Vite, VitePress) that rewrite and fingerprint `<img src>` asset URLs but leave
custom-element attributes alone:

```html
<moonomat-viewer src="…">
  <img src="./thumbnails/example.webp" alt="">
</moonomat-viewer>
```

Moonomat generates a `.moon.webp` thumbnail alongside every design, ready to use here.

## Theming

The viewer defaults to dark. For a light page:

```html
<moonomat-viewer theme="light" src="…"></moonomat-viewer>
```

There is deliberately no `auto` — the element cannot know what theme your page is
showing; only you do. If your site has a theme toggle, flip the attribute in the same
handler and the viewer follows instantly, without reloading:

```js
const applyTheme = (theme /* 'light' | 'dark' */) => {
  document.body.className = theme;            // your page
  viewerElement.setAttribute('theme', theme); // the embed follows
};
```

## Sizing & styling

The element is a normal block element with low-priority defaults — a 4:3 aspect
ratio, 12px rounded corners, and a theme-matched background. Any CSS rule of yours
overrides them, no `!important` needed:

```css
moonomat-viewer { aspect-ratio: 21 / 9; border-radius: 0; }
.product-page moonomat-viewer { max-width: 640px; margin-inline: auto; }
```

## Behavior notes

- **Lazy** — the iframe uses `loading="lazy"`; with `poster`, nothing loads until click.
- **Fullscreen** — a hover-revealed button (always visible on touch devices; omitted on
  iOS Safari, which has no element fullscreen API).
- **Remix** — the viewer's Moonomat menu offers "Remix in Moonomat" for designs small
  enough to travel in a URL: visitors get their own editable copy on moonomat.com.
  Publishing an embed is publishing the source.
- **Errors** — a broken `src` URL or invalid Moon source shows a readable error state
  inside the viewer, not a blank box.
- **Browser support** — evergreen browsers (ES2020, custom elements). No IE11.

Embedding is free and requires no registration.

## License

MIT © Moonomat
