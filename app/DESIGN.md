---
name: Predictorial
description: A night-indigo sportsbook for same-game combos, priced as one bet on Solana devnet.
colors:
  ink-0: "#0d0b26"
  ink-side: "#09081c"
  surface: "#17143b"
  surface-2: "#211d4d"
  surface-3: "#2c2763"
  line: "rgb(167 156 255 / 0.13)"
  line-strong: "rgb(167 156 255 / 0.24)"
  text: "#f4f2ff"
  muted: "#a8a3d1"
  faint: "#7d78ab"
  violet: "#7449ff"
  violet-hi: "#a586ff"
  violet-deep: "#4b1fc4"
  violet-soft: "rgb(116 73 255 / 0.18)"
  grad-start: "#8a5bff"
  grad-mid: "#6a2cf5"
  grad-end: "#5317d6"
  live: "#ff3d6e"
  live-deep: "#df1f55"
  live-soft: "rgb(255 61 110 / 0.16)"
  good: "#3fdc9a"
  good-soft: "rgb(63 220 154 / 0.14)"
  warn: "#ffb44d"
  warn-soft: "rgb(255 180 77 / 0.13)"
  white: "#ffffff"
  light-ink: "#1b1046"
typography:
  display:
    fontFamily: "Big Shoulders Display Variable, Big Shoulders Display, Manrope Variable, sans-serif"
    fontSize: "clamp(2.4rem, 3.7vw, 4rem)"
    fontWeight: 800
    lineHeight: 0.92
    letterSpacing: "-0.005em"
  headline:
    fontFamily: "Big Shoulders Display Variable, Big Shoulders Display, Manrope Variable, sans-serif"
    fontSize: "2.6rem"
    fontWeight: 800
    lineHeight: 1
  title:
    fontFamily: "Big Shoulders Display Variable, Big Shoulders Display, Manrope Variable, sans-serif"
    fontSize: "1.65rem"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "0.01em"
  numeral:
    fontFamily: "Big Shoulders Display Variable, Big Shoulders Display, Manrope Variable, sans-serif"
    fontSize: "3.2rem"
    fontWeight: 800
    lineHeight: 0.95
  body:
    fontFamily: "Manrope Variable, Manrope, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 500
    lineHeight: 1.5
    fontFeature: "tnum"
  body-strong:
    fontFamily: "Manrope Variable, Manrope, system-ui, sans-serif"
    fontSize: "1.02rem"
    fontWeight: 750
    lineHeight: 1.3
  label:
    fontFamily: "Manrope Variable, Manrope, system-ui, sans-serif"
    fontSize: "0.78rem"
    fontWeight: 750
    lineHeight: 1.2
  odds:
    fontFamily: "Manrope Variable, Manrope, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 800
    lineHeight: 1.2
    fontFeature: "tnum"
rounded:
  sm: "11px"
  field: "13px"
  md: "16px"
  lg: "22px"
  stage: "28px"
  pill: "999px"
spacing:
  xs: "8px"
  sm: "14px"
  md: "16px"
  lg: "24px"
  xl: "30px"
components:
  button-primary:
    backgroundColor: "{colors.violet}"
    textColor: "{colors.white}"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "44px"
  button-primary-block:
    backgroundColor: "{colors.violet}"
    textColor: "{colors.white}"
    rounded: "{rounded.pill}"
    height: "52px"
    width: "100%"
  button-light:
    backgroundColor: "{colors.white}"
    textColor: "{colors.light-ink}"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "44px"
  button-ghost:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "44px"
  button-ghost-hover:
    backgroundColor: "{colors.surface-3}"
  odds-button:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
    typography: "{typography.odds}"
    rounded: "{rounded.field}"
    padding: "8px 6px"
    height: "56px"
  odds-button-hover:
    backgroundColor: "{colors.surface-3}"
  odds-button-picked:
    backgroundColor: "{colors.violet}"
    textColor: "{colors.white}"
  match-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    padding: "16px"
  pill-state:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "3px 10px"
  pill-soon:
    backgroundColor: "{colors.violet-soft}"
    textColor: "{colors.violet-hi}"
  pill-live:
    backgroundColor: "{colors.live-deep}"
    textColor: "{colors.white}"
  nav-item:
    backgroundColor: "{colors.ink-side}"
    textColor: "{colors.muted}"
    rounded: "12px"
    padding: "10px 12px"
  nav-item-active:
    backgroundColor: "{colors.violet}"
    textColor: "{colors.white}"
  search-field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    padding: "0 14px"
    height: "44px"
  stake-input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "14px"
    padding: "0 14px"
    height: "52px"
  combo-odds-panel:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
    typography: "{typography.numeral}"
    rounded: "{rounded.md}"
    padding: "16px"
---

# Design System: Predictorial

## Overview

**Creative North Star: "The Night Game Ticket"**

Predictorial looks like a sportsbook at kickoff under floodlights: a deep night-indigo ground, a cooler near-black rail for navigation and the bet slip, and violet that only lights up where the bettor acts or has chosen. The combo is the hero. The single most important object on any screen is a ticket: picks stacked as rows, one combined price in tall condensed numerals, one violet action. Everything else (match cards, pills, sidebar) is quiet indigo furniture that makes that price easy to read.

Density is sportsbook density, not dashboard density: cards in an auto-fill grid, odds as a row of equal pills, generous 14-16px gaps, and no tables or charts on the betting path. Mechanism panels (heat map, solvency, LP, practice controls) survive from the older demo and are re-skinned with the same tokens, but they live behind How it works and Practice and never lead a betting surface.

The look follows the owner's sportsbook reference (navy/indigo, violet gradients, left sidebar, bold hero, match cards with odds buttons, pink live pills) without copying that reference's brand.

**Key Characteristics:**
- Night-indigo ground (ink-0) with a darker rail (ink-side) for sidebar and slip.
- Violet gradient reserved for action and selection: primary buttons, picked odds, active nav, the hero field.
- Big Shoulders Display, uppercase, for headlines and every large price; Manrope for everything else, always tabular numerals.
- Pink-red means in play, and nothing else.
- Pill-shaped controls, softly rounded cards, hairline violet-tinted borders, shadows only as violet glow under lit elements.

## Colors

A single-accent dark palette: four indigo steps for depth, violet for choice, and three semantic signals (live, good, warn) that never decorate.

### Primary
- **Floodlight Violet** (violet): the solid accent; focus outlines' family, input focus borders, the count badge in the slip header, the review box border. Rendered as the **Violet Field gradient** (grad-start to grad-mid to grad-end at 135deg) on primary buttons, picked odds, active nav items, step numbers and the mobile slip bar.
- **Lifted Violet** (violet-hi): violet as text and icon color on dark ground; links, category icons, pick prices in the slip and ticket, the devnet badge.
- **Deep Violet** (violet-deep): ink on white, e.g. the count inside the mobile slip bar.
- **Violet Wash** (violet-soft): tinted fill for picked rows on the game page and the "starts soon" pill.

### Tertiary (signals)
- **In-Play Pink** (live) with **Pink Wash** (live-soft): games in play only; the live pill, the pulsing live dot, the in-play nav count.
- **Payout Green** (good) with good-soft: payout amount, placed-bet confirmation, won bets, success notes.
- **Amber Caution** (warn) with warn-soft: guard warnings and faucet errors.

### Neutral
- **Night Ink** (ink-0): page ground and sticky top bar (at 92% with blur).
- **Rail Ink** (ink-side): sidebar, bet slip column and the mobile slip sheet; one step darker than the page so the frame recedes.
- **Card Indigo** (surface): match cards, panels, the search field, stake input, inactive league chips.
- **Raised Indigo** (surface-2): odds buttons at rest, pills, ghost buttons, rows inside cards (ticket legs, bet picks), menus.
- **Pressed Indigo** (surface-3): hover for surface-2 controls, toasts, the selected quick-stake chip.
- **Hairline** (line) and **Strong Hairline** (line-strong): 1px violet-tinted borders; line-strong for hover, dashed empty states, menus and the stake field.
- **Moon White** (text), **Lavender Grey** (muted), **Dusk Grey** (faint): primary text, secondary text, tertiary meta.
- **Paper White** (white) with **Ink Plum** (light-ink): the light button (connect wallet), the only light surface in the system.

### Named Rules
**The Lit-When-Chosen Rule.** The Violet Field gradient appears only on things the bettor acts on or has chosen: primary action, picked odds, active nav, the hero field. A card, panel or heading never gets it.

**The Pink Means Play Rule.** In-Play Pink is the in-play signal and nothing else; never use it for errors, sell actions or emphasis. "No" outcomes in legacy panels use a separate soft rose (#ff7a95).

**The Faint-on-Ground Rule.** Dusk Grey (faint) passes for small text only on ink-0 and ink-side (4.7:1 and up). On surface it drops to 4.3:1 and on surface-2 to 3.8:1; text on cards uses Lavender Grey (muted) instead.

## Typography

**Display Font:** Big Shoulders Display (variable, via fontsource) with Manrope fallback
**Body Font:** Manrope (variable, via fontsource) with system-ui fallback
**Mono:** system monospace stack, for addresses and code in legacy panels only

**Character:** A tall condensed stadium-scoreboard face set uppercase at weight 800 against a round, sturdy grotesque. The display face carries headlines and big prices; Manrope carries every sentence, label and small number at weights 500 to 800.

### Hierarchy
- **Display** (800, clamp(2.4rem, 3.7vw, 4rem), 0.92, uppercase): the hero headline only.
- **Headline** (800, 2.6rem, 1, uppercase): page titles (My bets, Practice, How it works), with a violet-hi Tabler icon beside them.
- **Title** (800, 1.45-1.65rem, 1, uppercase): section titles ("Starting soon"), the slip header, the picks panel heading, the "bet placed" confirmation.
- **Numeral** (800, 2.8-3.2rem, 0.9-0.95): combined odds on the hero ticket and in the slip. Large prices always use the display face.
- **Body** (500, 15px, 1.5, tabular numerals): running text; long copy capped at 46-60ch.
- **Body strong** (750-800, ~1rem): team names, card titles, pick names, panel h3s.
- **Label** (650-750, 0.76-0.86rem, sentence case): pill text, meta lines, form labels, sidebar group headings.
- **Odds** (800, 1rem, tabular): the number inside an odds button.

### Named Rules
**The Scoreboard Rule.** Any price that is the point of the view (combo odds, ticket odds) is set in Big Shoulders Display 800. Prices inside buttons and rows stay in Manrope 800 so the big one wins.

**The Tabular Everything Rule.** `font-variant-numeric: tabular-nums` is set on body; numbers never jitter as odds update.

**The Sentence-Case Labels Rule.** Uppercase belongs to the display face only. Small Manrope labels, pills and sidebar group headings are sentence case with no added tracking.

## Layout

A three-column app shell: sticky sidebar (244px), fluid main column, and a docked bet slip (348px), each column full height. The main column has a sticky blurred top bar (search, devnet badge, balance, wallet) and content capped at 1180px with 24px 28px 40px padding and a 30px vertical gap between sections. Sections stack title, optional note and content with a 14px gap.

Match cards and bets use auto-fill grids (min 300px and 320px columns, 16px and 14px gaps). How-it-works steps use a 280px auto-fill grid. Odds sit in an equal-width row of up to four plus a "+N" more button.

Responsive behavior:
- **≤1240px:** the slip column leaves the grid and becomes a bottom sheet; a gradient pill bar (56px tall, max 420px wide) shows the pick count and opens the sheet (max 86vh, top radius 24px).
- **≤900px:** single column. The sidebar becomes an off-canvas drawer (max 300px) with a scrim; a menu button and brand appear in the top bar; league chips appear on the home page in place of the sidebar list. The hero stacks and the ticket loses its tilt.
- **≤640px:** cards and bets go to one column; the hero hides its paragraph and secondary button so headline, action and the live ticket fill the first viewport; pick rows stack their two odds buttons full width.

Spacing rhythm is 8 / 14 / 16 / 24 / 30px; inner rows use 8-12px.

## Elevation & Depth

Depth is tonal first: ink-side, ink-0, surface, surface-2 and surface-3 are successive steps up, separated by violet-tinted hairlines. Shadows are not used to lift neutral cards. They appear in two roles only: a **violet glow** under lit elements (primary button, picked odd, active nav, hero, mobile slip bar), and a **dark drop** under things that float over content (menus, toasts, the ticket, the open drawer and sheet).

### Shadow Vocabulary
- **Glow, small** (`box-shadow: 0 10px 22px -12px rgb(116 73 255 / 1)`): picked odds button; active nav uses `0 10px 24px -12px rgb(116 73 255 / 0.9)`.
- **Glow, button** (`box-shadow: 0 12px 26px -14px rgb(116 73 255 / 0.95)`): primary button; hover deepens to `0 14px 30px -12px rgb(138 91 255 1)`.
- **Glow, field** (`box-shadow: 0 30px 60px -30px rgb(90 40 230 / 0.8)`): the hero banner.
- **Float** (`box-shadow: 0 24px 48px -16px rgb(0 0 0 / 0.6)`): wallet menu; toasts use `0 18px 40px -16px rgb(0 0 0 / 0.7)`.
- **Ticket** (`box-shadow: 0 2px 0 rgb(255 255 255 / 0.06) inset, 0 28px 50px -18px rgb(10 0 60 / 0.85)`): the hero's live combo ticket.

### Named Rules
**The Glow Follows Violet Rule.** A colored shadow only ever sits under a violet-gradient element; neutral cards stay flat and change their border on hover instead.

## Shapes

Every control is a pill (999px): buttons, search, balance, wallet address, league chips, state pills, counts. Containers are softly rounded: 22px for cards, panels and bets; 16px for inner panels (combo odds, review box, banners); 28px for the two stage surfaces (hero, game header). Small inner pieces sit at 11-14px (odds buttons 13px, ticket legs and slip picks 12-14px, stake field 14px). Team badges are circles: a two-letter monogram on a hue hashed from the team name, with a soft top-left highlight. Empty states use a dashed line-strong border. The hero ticket carries tear notches on both sides and a 2px dashed perforation above its total.

## Components

### Buttons
Confident, round and tactile; they press in (scale 0.97) on click.
- **Shape:** full pill (999px), 44px tall, 18px side padding, Manrope 750 at 0.95rem, 8px icon gap.
- **Primary:** Violet Field gradient, white text, violet glow. Hover deepens the glow. Used for "Bet this combo", place bet, confirm.
- **Light:** Paper White with Ink Plum text; hover #ece6ff. The connect-wallet action in the top bar and hero.
- **Ghost:** surface-2 with a hairline, text color; hover surface-3. Ghost-light (white at 12% with a 28% white border) is its version on the violet hero.
- **Sizes:** small 40px / 14px padding; block full width at 52px for the slip's place-bet action.
- **Disabled:** 45% opacity, not-allowed cursor.
- **Icon button:** 38px square, 12px radius, transparent, muted icon; hover surface-2.

### Odds Button (signature)
The atom of the product. A stacked label (muted, Manrope 700, ellipsized) over a price (Manrope 800, tabular), 56px min height, 13px radius, surface-2 at rest, surface-3 on hover, scale 0.95 on press. Picked: Violet Field gradient with a violet glow and the label at 85% white; `aria-pressed` carries the state. Closed: half-opacity surface-2 with a lock glyph in faint.

### Live Combo Ticket (signature)
The hero's right side: a dark ticket (#120e36) tilted -2.2deg that straightens and lifts 3px on hover. Two overlapping team badges and a kickoff pill head it; three legs sit as surface-2 rows with violet-hi prices; a dashed perforation and side notches separate the total, set in Numeral type, beside a primary button. Built from the next real game, never an illustration. Flat and full width at 900px and below.

### Chips / Pills
- **State pill:** pill, surface-2, muted, label type. Variants: starts soon (violet wash, violet-hi), in play (In-Play Pink, white, pulsing dot), final or void (transparent with a line-strong border).
- **League chip:** 42px pill, surface with hairline, violet-hi icon, faint count; hover surface-2 with line-strong. Mobile only.
- **Count:** small pill (22px) in surface-2 and muted; solid violet with white in the slip header.

### Cards / Containers
- **Corner Style:** 22px.
- **Background:** surface with a 1px hairline; hover changes only the border to line-strong.
- **Shadow Strategy:** none at rest (see Elevation & Depth).
- **Internal Padding:** 16px (match cards, bets), 18px (panels, steps).
- **Match card:** category with icon and state pill on top; team rows with badges (or a title for non-game pools); a faint pool-size line with a chevron; odds row pinned to the bottom.

### Inputs / Fields
- **Search:** 44px pill on surface with a hairline and a faint leading icon; focus-within turns the border violet.
- **Stake:** 52px field, 14px radius, surface with line-strong, value in Manrope 800 at 1.25rem, "USDC" unit in muted; focus-within border violet. A four-up row of 36px quick-amount chips sits below.
- **Focus (global):** 2px violet-hi outline at 2px offset on every focusable element.

### Navigation
- **Sidebar:** ink-side rail with a hairline right border. Items are 12px-radius rows (icon, label, optional count) in muted Manrope 650; hover surface with text color; active is the Violet Field gradient with white text and a violet glow. Group headings ("Sports", "You") are faint sentence-case labels. A devnet badge and test-USDC note anchor the foot.
- **Top bar:** sticky, ink-0 at 92% with 14px blur and a hairline bottom border.
- **Mobile:** sidebar becomes a slide-in drawer with a scrim; the menu button appears in the top bar.

### Bet Slip
The right rail on desktop, a bottom sheet behind a gradient pill bar below 1240px. Picks animate in (slide down 6px, 0.28s) as surface rows; the combo odds panel is surface-2 with a violet radial wash in the corner and the price in Numeral type, followed by a one-line comparison with multiplied single odds. Payout shows in Payout Green. Placed bets confirm in a good-soft box with a display-type "bet placed" title and explorer links.

### Motion
One easing, `cubic-bezier(0.22, 1, 0.36, 1)`, at 0.16-0.2s for hovers and presses, 0.28-0.32s for slip rows, toasts and the sheet, 0.4s for the ticket. Skeletons shimmer between surface-2 and surface-3. All motion collapses under `prefers-reduced-motion`.

## Do's and Don'ts

### Do:
- **Do** let one ticket-like object own every betting view: picks as rows, one big display-type price, one violet action.
- **Do** keep the Violet Field gradient (#8a5bff to #6a2cf5 to #5317d6, 135deg) for action, selection and the hero field only.
- **Do** set large prices in Big Shoulders Display 800 and every other number in tabular Manrope.
- **Do** use pills (999px) for every control and 22px corners for cards.
- **Do** show state on match cards with the state pill: violet wash for soon, In-Play Pink for in play.
- **Do** use Tabler line icons at stroke 1.75, colored violet-hi when they mark a category or title.
- **Do** label test USDC and devnet wherever money appears.

### Don't:
- **Don't** lead a betting surface with the mechanism dashboard (heat maps, solvency tables, LP panels); those stay behind How it works and Practice.
- **Don't** use In-Play Pink for anything but games in play, and don't set text in white on it (3.4:1); the live pill uses the deeper live-deep (#df1f55, 4.7:1 with white).
- **Don't** put a colored shadow under a neutral card or panel.
- **Don't** set small Manrope labels in uppercase or add letter-spacing to them; uppercase belongs to the display face.
- **Don't** use Dusk Grey (faint) for small text on surface or surface-2; use Lavender Grey (muted).
- **Don't** introduce a second accent hue; violet is the only one.
