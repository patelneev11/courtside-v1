# Courtside UI

Run `npm run build` before consuming the package's compiled exports. Before root workspaces are available, install from this directory with `npm install --no-package-lock` on npm 11 (verified with Node 24).

- `@courtside/ui/tokens`: platform-independent day/night palette, typography, spacing, shape and touch targets. `getTheme(mode)` includes `hud` tracking/callout/scrubber colors and `glass` edge/surface tokens on both platforms; `toCssVariables(mode)` emits `--cs-hud-*` and `--cs-glass-*` on Web. Follow the [glass usage and fallback spec](../../docs/design/product-shell.md#dark-mode-glass); `Card` stays solid.
- `@courtside/ui/web` (also exported from `@courtside/ui`): Next.js client components.
- `@courtside/ui/native`: React Native components for Expo. The consuming app supplies React Native.

Both platforms use `<ThemeProvider mode="light" | "dark">` and expose the same component names and core props. `Button` uses `onPress` and `Input` uses `onChangeText` on both; web buttons additionally accept the HTML `type` attribute for form submission. Use `Text variant="metric"` only for live metrics, UTR, heart rate, and biomechanical angles.

- `Progress`: supply a visible `label` and optionally a percentage `value` from 0 to 100. Omit `value` for a static, indeterminate "In progress" state.
- `HudCallout`: supply a measurement `label`, `value`, optional `unit` and `status`. Omit `value` when the reading is missing; missing or non-finite numeric values show `status` or "Not measured".
- `LeaderboardRow`: render an authorized `rank`, `name` and `metric`, with optional `avatarSrc`, `delta` and `badge`. Set `isCurrentUser` only for a known viewer row. The row is noninteractive unless `onPress` is supplied.

On web, give each `Tabs` group a unique `idPrefix` when rendering matching panels. For example, with `idPrefix="club"` and a tab with `id="bookings"`, render its panel with `role="tabpanel" id="club-panel-bookings" aria-labelledby="club-tab-bookings"`. Set the tab item's `panelId` to use an existing panel ID instead. Without an explicit prefix, `Tabs` generates a unique prefix.

On native, keep `Modal` and `Sheet` mounted and control them with `open`. They move accessibility focus to the title when shown. Pass the opener's native view ref as `returnFocusRef` to restore accessibility focus after dismissal.

For an `Alert` whose message is rendered inside a custom component, pass the localized message as `accessibilityLabel`: `<Alert accessibilityLabel={message}><LocalizedMessage text={message} /></Alert>`. On iOS, that label is announced when the alert mounts or the label changes. Without it, the alert can announce only text or accessibility labels passed directly through its children, not text produced internally by a child component.

The consuming app owns font assets: load Inter and JetBrains Mono under those family names. Web falls back to the other configured families until the fonts load. Theme selection and all form behavior, including validation and submission, belong to the consuming screen.
