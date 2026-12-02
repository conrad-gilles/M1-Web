# Design handoff: Sharing Platform (UI and layout only)

## What this is

**Sharing Platform** is a watch party web app (a university project for an M1 web
technologies course). Someone creates a **room**, shares its 6-character code, and
everyone in the room plays the same audio or video file at the same moment. Play,
pause and seek are synchronised by the server. There are no accounts: a display name
is enough. The room also has a chat, a per-participant file tree and a media library.

The interface is **bilingual (French by default, English available)** and has a
**light and a dark theme**. All the screenshots in this folder are in French.

## The brief

Improve the **visual design and layout** only: hierarchy, spacing, typography,
colour, component styling, responsive behaviour and overall polish.

### Do not change the technology

I do **not** want to switch technologies or add a UI framework. Keep:

- **Angular 22**: standalone components, Signals, `@if`/`@for` control flow, Reactive Forms;
- **plain component CSS** (one `.css` file per component) plus the global
  `frontend/src/styles.css`: **no** Tailwind, Bootstrap, Angular Material, SCSS or CSS-in-JS;
- **Media Chrome** web components for the player controls (`<media-play-button>`,
  `<media-time-range>`…), styled through their `--media-*` CSS variables;
- no new npm dependencies. A Google Font or an inline SVG icon set is fine.

### Do not change behaviour

Don't touch the TypeScript logic (sync, sockets, P2P, uploads) or the HTTP and
real-time contracts. Template (`.html`) changes are fine for structure and
markup, as long as bindings, events and the rules below stay the same.

## Rules the design must keep

1. **Colours come only from CSS variables** in `styles.css` (`var(--text)`,
   `var(--card-bg)`…). Every new token must be defined for **both** `:root` (light)
   and `:root[data-theme='dark']`. No hard-coded colours in component CSS.
   (A few exist today in the header and room bar: `#123d32`, `#276c57`, `#b3261e`,
   `white`. Moving them into tokens would be welcome.)
2. **No hard-coded visible text.** Text comes from `t('key')`; new strings need a key in
   both `FR` and `EN` in `frontend/src/app/shared/i18n/translations.ts`. French
   strings are often ~20% longer than English, so layouts must tolerate that.
3. **Accessibility stays**: touch targets of at least 44px (`min-height: 2.75rem`), a visible
   `:focus-visible` outline, ARIA roles (`tablist`/`tab`, `tree`/`treeitem`,
   `role="status"`/`alert`), `aria-pressed` toggles, `prefers-reduced-motion`.
4. **The video player is always dark** in both themes (`--video-bg`, `--overlay-*`).
   The player frame is a fixed **16:9** box; the controls sit on top of the
   bottom of the picture. In fullscreen, the whole `.stage` (video, controls and an
   optional chat side panel) goes fullscreen, never the `<video>` alone.
5. **Keep the class names and elements that the end-to-end tests (Playwright) select.** Restyle them, but don't rename or
   remove them: `.room-bar`, `.room-bar h1.code`, `.participants li`, `.card`,
   `.player`, `.now-playing`, `.stage`, `.controls`, `.controls .main`, `.bar`,
   `.local-pick`, `.quality`, `.chat-toast`, `.messages li`, `.text`, `.add-panel`,
   `.list-panel`, `.media-card`, `.media-actions button`, `button.download`,
   `.tree-card`, `input.search`, `.row.file`, `.row.user .label`, `.message.error`,
   `.theme-toggle`, the `app-*` component tags, and `body > app-root > header`.
   Tab labels and button texts are also used by the tests (they come from the
   translations, so keep the French wording or tell me which keys changed).
6. **Desktop layout constraint tested by e2e** (`e2e/tests/disposition.spec.js`), at
   1440×820 and 1280×720: the player and chat must sit **side by side within the first
   screen**; the add-media panel and the list may be below the fold; no horizontal scroll.
   On phones (390px wide) the panels stack.

## Screens

Screenshots (1440×900 desktop, 390×844 phone) are next to this file:

| File | What it shows |
|---|---|
| `01-home-light.png` / `02-home-dark.png` | Home page: two cards, "Créer un salon" (create a room) and "Rejoindre un salon" (join a room) |
| `09-home-mobile.png` | Home page on a phone |
| `03-room-empty-light.png` | Room just created, nothing added yet |
| `04-room-video-light.png` / `05-room-video-dark.png` | Room with a video playing, two participants, chat and file tree |
| `06-add-tab-local.png` / `07-add-tab-p2p.png` | The other two tabs of the add-media panel |
| `08-room-mobile.png` | Room on a phone, panels stacked |

### Home page (`components/home-page/`)
A header bar, then two centred cards. The join card has a monospace, spaced,
uppercase code field. The buttons stay disabled until the form is valid.

### App header (`components/app/`)
Dark green bar (`#123d32`). Outside a room it shows the name and tagline; inside
a room it hosts the **room bar** (injected through `HeaderSlotService`): the label
"CODE DU SALON" (room code) with the big monospace code, the actions (copy the link, leave,
change the code, close the room: the last two are for the host only, and
close is a red danger button), then the participant chips with a "vous" (you) badge. On the right:
the Home link, the FR/EN toggle and the light/dark toggle (🌙/☀️). Below 1000px the room
bar wraps to its own line; on phones the actions become a 2-column grid.

### Room page (`components/room-page/`)
CSS grid at ≥1000px:

```
┌ header + room bar ───────────────────────────────────────────┐
│ player (max-content, ~50vw) │ chat (1fr)  │ file tree (1fr)   │
│ add-media panel (tabs)      │ room media library               │
└───────────────────────────────────────────────────────────────┘
```
The chat and tree stretch to the player's height (`contain: size`, min 22rem)
and scroll internally. Below 1000px everything stacks in a single column.

### Player (`components/sync-player/`)
Card header: the title "Lecteur du salon" (room player), "Lecture : <title>" (now playing) and a status pill
(green when in sync, red when offline; e.g. "Rattrapage…" (catching up)). Then the 16:9 stage with
Media Chrome controls over a gradient: timeline, play, ±10s, mute, volume,
time, spacer, chat toggle (fullscreen only) and fullscreen. Controls fade out after 3s
of inactivity during playback. Contextual elements: a local-file picker
(`.local-pick`), a P2P quality toggle (`.quality`, Original/Adaptive), an "enable sound"
gesture button, "waiting for X" and P2P speed messages, and an error with a retry button.

### Chat (`components/chat/`)
Speech-bubble messages (`.mine` on the right, highlighted), a meta line with the name and time,
an input and a Send button. It is reused inside the fullscreen stage (`:host(.in-stage)`).

### File tree, "Fichiers par participant" (files per participant) (`components/media-tree/`)
Search, Expand all / Collapse all, then a tree: participant (👤, a "vous" badge, online/
offline tag) → folders (📁) → files (🎬/🎵 and a source tag such as envoyé (uploaded)/local/p2p). The active file
is filled with the accent colour. Emoji are used as icons today.

### Add media (`components/media-library/` and `local-media/`, `p2p-share/`)
A card with 3 tabs: **Envoyer** (upload to the server), **Fichier local** (each
viewer picks their own copy, nothing is uploaded), **En direct (P2P)** (streamed from the sharer's
browser). Each tab has a title field, a native file input, an optional folder
input, status messages (`.message.error|warning|success|loading`) and progress bars.

### Room media list (`components/media-library/`)
A Refresh button, a filter field, then `.media-card` rows: title, filename, meta
(type · size · date), badges (local/P2P, "Dans le lecteur" (in the player)), and actions ▶ / ⬇ /
Delete (red outline). Pagination: Previous, Page X / Y, Next.

## Current design tokens (`frontend/src/styles.css`)

| Token | Light | Dark |
|---|---|---|
| `--text` | `#17312a` | `#e3eee9` |
| `--page-bg` | `#f3f7f5` | `#0f1714` |
| `--card-bg` | `#ffffff` | `#18231f` |
| `--card-shadow` | `#17312a14` | `#00000066` |
| `--soft-bg` | `#e6f0ec` | `#22322c` |
| `--border` | `rgba(0,0,0,.12)` | `rgba(255,255,255,.14)` |
| `--input-bg` / `--input-border` | `#fff` / `#b8cbc5` | `#111a17` / `#3d544c` |
| `--accent` / `--link` | `#1d755e` | `#3fa585` / `#6fd1b0` |
| `--highlight` | `rgba(30,42,92,.06)` | `rgba(111,209,176,.1)` |
| `--error-bg/fg` | `#fdecea` / `#611a15` | `#3b1a17` / `#ffb4ab` |
| `--warning-bg/fg/border` | `#fff4e5` / `#663c00` / `#b26a00` | `#3a2a10` / `#ffd59a` / `#e0a040` |
| `--success-bg/fg` | `#e6f4ea` / `#1e4620` | `#183324` / `#a6e3b8` |
| `--info-bg/fg` | `#eef2ff` / `#1e2a5c` | `#1c2340` / `#c7d0ff` |
| `--badge-bg/fg` | `#1e2a5c` / `#fff` | `#c7d0ff` / `#141a33` |
| `--danger` | `#b3261e` | `#ff8a80` |
| `--video-bg`, `--overlay-bg/fg` | black, `rgba(0,0,0,.72)`, white | same |

Hard-coded today: the header `#123d32`, the room bar gradient `#123d32 → #276c57`, the focus
outline `#f2b705`, and the danger button `#b3261e`.

Typography: `Inter, system-ui, sans-serif` (not loaded, so it falls back to the system font); monospace
for room codes. Radii: cards 16px (12px in the library), inputs and buttons 8px,
pills 999px. Breakpoints: 1000px (room grid), 720px, 600px (compact header),
480px (phone tweaks).

## Weak spots I see (starting points, not requirements)

- The header with the room bar is crowded: 4 buttons, a participants block, nav, the language and theme
  toggles all in one row; there's no clear primary action.
- Buttons all look alike (solid green); there's no secondary/ghost/icon button hierarchy.
  Disabled buttons are washed-out green.
- Native `<input type="file">` controls ("Choose File / No file chosen") look
  unstyled and inconsistent; a styled drop zone would fit better.
- The upload tab is long and form-heavy; the hint text is low-contrast.
- Media list rows are tall, with redundant info (the title is repeated as the filename); actions are
  three big blocks.
- The file tree uses emoji icons and italic tags; spacing is uneven.
- The home page is two bare cards in empty space: no identity, no explanation of
  what the app does.
- The empty room state (`03`) gives no guidance.
- On phones the room page is a very long scroll; the order and density could improve.
- There's no type scale or spacing scale defined as tokens.

## How to hand back changes

Give me changes **file by file** (full `.css` files, or a precise diff for `.html`) under
`frontend/src/`: `styles.css`, `app/components/<name>/<name>.css|html`. List any
new translation keys (FR and EN) and any new tokens (light and dark). I'll apply them and
run the unit, build and e2e suites.
