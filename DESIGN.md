# Nickland Edusoft — design system

One system, three renderers: `mobile/src/theme.js` (phone + web app),
`src/renderer/src/styles/index.css` (desktop), and the print stylesheet in
`mobile/src/print.js`. Change a value in one and change it in all three.

## Colour

**Strategy: restrained.** Near-neutral greys, one accent doing real work. The
accent is violet until a school sets its own colour. It is never decorative — it marks the primary action, the current position, and
nothing else.

| Role | Token | Value | Why |
|---|---|---|---|
| Primary | `violet600` | `#5B3FE0` | 7.1:1 on white. Legible as text *and* as a button fill, so one hue covers both. |
| Primary pressed | `violet700` | `#4A2FC7` | |
| Canvas | `canvas` | `#F5F4FB` | White cards need somewhere to sit. Tinted toward violet, never toward warm. |
| Surface | `surface` | `#FFFFFF` | |
| Ink | `ink900` | `#14142B` | 15.8:1. Headings and figures. |
| Body | `ink700` | `#3A3A55` | 9.6:1. |
| Muted | `ink500` | `#61617E` | 5.6:1 — passes for body, so a caption is never below the floor. |
| Faint | `ink400` | `#8A8AA3` | 3.4:1. **Decoration and icons only.** Never body text. |
| Border | `line` | `#E7E5F2` | |
| Chrome | `ink950` | `#15132B` | Retired. Nothing in the app uses it. |

Judgement colours carry meaning, never decoration: `#0F7A43` good, `#9E5604`
attention, `#BE2F35` wrong, `#0B7878` computed/live. Each clears 4.5:1 as text
on white, on the canvas and on its own tint. An ordinary figure is ink: a row
of totals in four colours says nothing about any of them.

**Contrast floor: 4.5:1 for anything a person reads.** `ink400` is the only
token below it and it is barred from text. `npm run test:contrast` measures
every pairing and fails the build below the floor.

### Where colour is allowed to be

**No screen in the app is dark.** The splash was, and the sign-in page carried a
dark panel down one side; both are gone. The top bar, the drawer, the sidebar
and the bottom bar are all one white surface with hairline borders.

The accent marks where you are and what to press: the navigation item in force,
the line under the active tab, the primary button, a link, and the tile behind an
icon. A total or a person's profile is a white card with ink on it.

On a phone there is one block of solid colour, `hero`: the head of Home and the
top of the sign-in page. It is the pressed shade of the school's colour, taken
darker if white text on it would fall below 4.5:1.

The browser at desktop width is the exception: it wears the desktop program's
navy sidebar, from the sign-in page onwards, so the two feel like one system.

### Choosing from a list

A dropdown is a closed field that opens a panel anchored **under the field**, on
every screen size. It was a bottom sheet on phones, which put the list at the
opposite end of the screen from the field being answered.

The panel is one white card. Where the list has groups they sit across the top
as the same underlined tabs every module uses. A row is a circle, a name,
whatever qualifies it in muted text, and a tick on the one in force, with the
rule between rows inset to where the text starts.

It takes the room that is actually below the field, down to a margin off the
bottom of the window — not a fixed height. A search box appears only past
fourteen options; below that the tabs do the narrowing.

### Saying what just happened

A message about an action goes **against the thing that caused it** — the button,
the field, the card — never at the top of the screen. A teacher who presses Save
at the bottom of a register of forty and gets "Saved" above the fold presses
Save again.

It is a short line with a small round icon, not a slab with a paragraph in it.
A success clears itself after a few seconds; an error stays. Only a failure of
the whole screen — a load that did not, a class that is not yours — belongs at
the top, because that is what it is about.

## Type

System stack, no web font. A school PC has no internet at 7am and a font that
fails to load falls back to a serif — which is exactly the bug this system was
written to fix. Weight and letter-spacing carry the hierarchy instead.

```
'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system,
'Helvetica Neue', Arial, sans-serif
```

Six sizes and nothing between them: display 28 / title 21 / heading 16 / body 15
/ small 13 / micro 12. Nothing a person reads is below 12, and nothing is set in
capitals for effect. Figures are tabular so columns line up. Negative tracking
on the large weights only, floor −0.03em.

## Shape and depth

Radii: `xs 8 · sm 10 · control 12 · md 16 · lg 18 · xl 28 · pill`. A card is 18, a
figure card 16, a button and a field 12, a sheet 28. Cards do not go inside cards: a group within one is
a heading and a hairline.

Three elevations, and they mean resting / raised / floating. A screen where
everything floats has no hierarchy. Borders are hairline and do the structural
work; shadow is for things that genuinely sit above the page.

## Motion

`mobile/src/motion.jsx` and the `--ease-*` tokens in the desktop CSS.

- Durations: 120 / 180 / 320 / 600ms. 600 is for a figure counting up and a bar or
  ring filling; everything else is 320 or less.
- Curves: ease-out only — `cubic-bezier(0.16, 1, 0.3, 1)`. No bounce, no
  elastic. This is a school's records, not a game.
- What moves: cards and the first rows of a list, one after another (45ms apart,
  capped at 8); a figure counting up to itself once; the body of a tab, sliding
  from the side its tab is on; the marker in the bottom bar; a tick;
  the drawer, a sheet, a press (scale 0.97), the line sliding under a tab, a bar growing to its value once.
- **Content is visible by default.** A reveal enhances what is already painted;
  nothing is gated behind a transition that a headless render or a background
  tab would never fire.
- A figure always lands on its true value, even in a tab that is given no frames.
- `prefers-reduced-motion` removes movement and keeps a 120ms crossfade.

## Controls

- 44px is the smallest thing a finger is asked to hit; 36px with a mouse.
- Every icon is one stroke set. No emoji, no ticks or arrows typed as text.
- Every field has a visible label; every icon-only button has a spoken one; every
  screen and every card has a real heading.
- On a phone, a row's buttons go under its text, not beside it.
- A screen that could not load says so. It never shows GHS 0.00 instead.
- Dates are written `23 Dec 2026`, never `2026-12-23`.

## Banned

Side-stripe accent borders. Gradient text. Decorative glass. Nested cards.
Cream/sand neutrals. Any body text on `ink400`.
