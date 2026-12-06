# 0003 · UI kit: shadcn/ui on Tailwind CSS

- Status: accepted
- Date: 2026-12-03
- Issue: #78

## Context

The web app was built with no design library: one hand-written 3,000-line stylesheet, more
than 150 hard-coded colours, inline styles, and the Inter font named but never loaded.
Each screen was patched towards its design draft on its own, so screens drifted from the
drafts and from each other.

## Decision

Rebuild the web app on **shadcn/ui**: accessible Radix primitives styled with **Tailwind
CSS**, with the component source copied into `apps/web/src/components/ui` (our code, not a
package). The theme comes from the design drafts: colours as CSS variables in
`apps/web/src/index.css`, Inter and JetBrains Mono self-hosted (Fontsource), radii and
44 px controls.

Considered: Mantine and MUI (complete packages, but with their own look to fight), Chakra UI
(version 3 changed a lot), and our own CSS kit (no dependencies, but accessible menus,
dialogs and date pickers by hand).

## Consequences

- Screens can match the drafts exactly, since the components are ours to change.
- Radix handles keyboard use, focus and screen readers for menus, dialogs and popovers.
- It's the UI code AI tools write most reliably, which keeps later work consistent.
- Licences: shadcn/ui, Radix, Tailwind and Fontsource packages are MIT (fonts OFL-1.1),
  class-variance-authority is Apache-2.0, lucide-react is ISC: all compatible with AGPL-3.0.
- Every screen has moved over (#78): the old stylesheet and its `legacy` CSS layer are
  gone. Styles come only from Tailwind utilities, the theme tokens in `src/index.css` and the
  components in `src/components/ui`.
- After `shadcn add`, check `package.json`: the CLI may add an npm package named `cn`
  instead of using `@/lib/utils`.
- Dark mode (#353): every colour is a token in `src/index.css`, with a `.dark` value for each.
  Components use token classes (`bg-primary-soft`, `border-line-soft`, `text-primary-foreground`
  on `bg-primary`), never a hex or `text-white`, so both themes follow. `public/theme.js` sets
  the class before the first paint, from the person's choice (account menu: System, Light,
  Dark, kept on the device) or the system. `theme.test.ts` checks the contrast of both palettes.
  Time-off types keep their own tested palette in both themes.
