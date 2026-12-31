# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
While the version is `0.x`, the public API (the `stimeo--*` data attributes) may
change between releases.

## [Unreleased]

## [0.20.0] - 2026-12-31

### Added

- dirty-form: call `refresh` after a Sortable reorder to recheck the form.

### Changed

- **Breaking** idle: activity inside a notice no longer dismisses it. Bind its
  continue button to `stimeo--idle#resume`.
- **Breaking** drawer and overlay sidebar: release the focus trap
  and scroll lock when closing starts.
- Preserve more component state and keyboard focus across Turbo morphs.

## [0.19.5] - 2026-12-19

### Changed

- TypeScript declarations are now generated with TypeScript 7.

## [0.19.4] - 2026-12-17

### Fixed

- calendar and date-range-picker: keep focus within years 0100–9999.
- date-range-picker: avoid repeated month announcements.
- number-input: announce quantities while preserving custom value text.
- toast: improve screen reader announcements for polite messages.

## [0.19.3] - 2026-12-14

### Added

- calendar and date-range-picker: label selected dates with `selectedLabel`.
- data-grid: add optional announcements for row selection changes.

### Changed

- Inspector CLI and MCP report the manifest and check scope in `inspection`.

### Fixed

- Inspector preserves dynamic ERB values in ARIA checks.
- clipboard and anchored discard pending results on disconnect.

## [0.19.2] - 2026-11-29

### Changed

- VS Code Inspector checks the Rails importmap installation.
  After a gem update, rerun `bin/rails generate stimeo:install`.
- Updated VoiceOver and NVDA verification records.

## [0.19.1] - 2026-11-29

### Added

- combobox: search remote options and submit the selected record ID.
- submit-once: keep the form guarded after a successful Turbo Stream response.
- Add Rails recipes for task editing and URL filters.

### Changed

- Updated real screen reader sign-offs and supporting evidence.

## [0.19.0] - 2026-11-25

Minor release focused on keyboard focus, IME editing, and replacing component
markup during page updates.

### Changed

- **Breaking** tree-view: add a `group` target to each child group the controller
  should show or hide. `role="group"` still defines the hierarchy. Groups without
  the target keep the page's `hidden` state.
- **Breaking** focus traps now follow the browser's Tab starting position after
  a click on non-focusable content or when the focused element is removed or
  hidden. This affects dialog, alert-dialog, confirm, drawer, sidebar in overlay
  mode, command-palette, and focus.

### Fixed

- Tab and Shift+Tab enter an unchecked radio group at its first and last
  reachable options, respectively. Focus handoffs use the checked option when
  one exists.
- editable: Cancel discards the edit when pressing it blurs the input before the
  click. hover-card stays open while the pointer remains inside after focus moves.
- character-counter, currency-input, multi-select, and otp accept values written
  by the page after IME confirmation, including after focus leaves the field.
- Components restore authored attributes when targets leave their scope and
  preserve state when targets move within it.
- Menus, popups, and dialogs preserve their open state, pending actions, and
  Escape dismissal while their targets are replaced.
- tags-input, multi-select, file-dropzone, and toast keep later lists inactive
  until the first list leaves. multi-select announces removed chips by their
  former labels.

## [0.18.2] - 2026-11-21

Patch release focused on numeric stepping, focus, and text editing.

### Fixed

- auto-submit and toolbar: preserve IME composition tracking across unrelated
  edits inside a contenteditable field.
- number-input, slider, range-slider and separator: round midpoint values
  consistently and handle steps near numeric limits. Number-input disables
  buttons that cannot move the value.
- Continue Tab navigation from inside an open shadow root with a negative-tabindex
  host.
- input-mask: keep the caret and delete the intended character when the mask
  contains emoji literals.
- multi-select and tags-input: give input focus time to be announced before the
  last chip's removal message.
- Inspector names unknown diagnostic suppressions. Meter and Progress types
  support declaration generation in consuming projects.

## [0.18.1] - 2026-10-31

Patch release focused on keyboard ownership, focus handoff, masked selections,
and Inspector compatibility.

### Changed

- Inspector host contracts can admit the `<input>` types a controller composes
  with instead of replacing (`inputTypes`); any other `<input>` on such a host is
  still reported as `invalid-host`. The manifest carries this as `schemaVersion`
  17. Update Inspector engines and the VS Code extension together with their
  manifest; an older engine reading it may report an admitted input as
  `invalid-host`.
- Refresh pinned build and test tooling: Biome 2.6.3, happy-dom 21.0.4,
  tsup 9.0.0, and Rollup 4.66.0.

### Fixed

- command-palette and editable: respect keyboard events already handled by another
  listener, including global shortcuts and F2.
- multi-select: close on Tab from a chip and keep the list closed when that Tab
  reaches the input.
- popover: close when focus reaches an unrelated control after first falling to
  the document body, while preserving the destination focus.
- dismissible: release focus from hidden content when no fallback can receive
  focus.
- input-mask: preserve selected text when a single invalid typed character would
  replace it.
- pointer-drag: cancel active sessions when a handle loses its target declaration
  and restore the fallback handle when no declared handles remain.

## [0.18.0] - 2026-10-22

Minor release with no new components. IME composition, Turbo morphs, and form
submission now behave consistently across the input components, and several
contracts change, so read Changed before upgrading. The Inspector manifest moves
to schema v16; update `stimeo check` and the VS Code extension together and run
`stimeo check` before deploying.

### Added

- time-picker: `amLabel` and `pmLabel` Values set the meridiem text and its
  speech, and `hour12ZeroBased` shows and enters a twelve-hour clock's hours as
  0–11, as `午前` / `午後` time is written. The submitted value stays on the
  24-hour clock.

### Changed

- **Breaking** input-mask: a synchronized hidden field carries a unique internal
  DOM name; native FormData and native / Turbo submission restore the original
  name, and removing the source submits an empty entry. Find managed fields by id
  or the pairing attribute, use native FormData, and call
  `prepareInputMaskForm(form)` before reading FormData from a new detached form.
  input-mask clears only the raw value it wrote.
- **Breaking** otp: a pattern drop held for a composition is reported as
  `reconcile` before the edit's own `change` / `complete` / `invalid`, and a
  reconnect under another `pattern` drops what it rejects as `reconcile`. Use the
  edit events for submission.
- **Breaking** number-input: a range or step change made during IME composition
  applies when the user confirms, reported as `change`; a morph that changes
  neither holds nothing.
- **Breaking** currency-input: actions and events act only on the first `display`
  target, and a display already focused when the controller connects starts
  formatting at its next ordinary edit or composition end. Render the initial
  hidden and accessible values on the server. `stimeo check` warns about extra
  displays.
- **Breaking** tabs, calendar, date-range-picker, slider, range-slider,
  color-picker, multi-select, and tags-input read the writing direction from their
  layout targets instead of the root; carousel gains a `pickerList` and
  navigation-menu a `list` target.
- **Breaking** dirty-form and optimistic accept only the terminal event matching
  the latest start's source and token, and only `success: true` succeeds. For a
  custom save, call `markClean` or dispatch the paired events with `success`.
- **Breaking** local-time and relative-time read `datetime` strictly: a clock
  without a zone is UTC (relative-time read it as local time), and an incomplete
  or invalid value keeps the current display.
- **Breaking** presence and typing-indicator templates use `{count}`, `{name}`,
  and `{names}` instead of `%{…}`.
- **Breaking** modified `Home` / `End` / `PageUp` / `PageDown` go to the browser
  in widgets without a dedicated binding; pointer-drag cancels a keyboard grab
  when focus leaves the handle; time-picker accepts digits typed with `Shift`.
- **Breaking** progress, meter, pointer-drag, countdown, overflow-menu, listbox,
  submit-once, clipboard, announcer, and currency-input change their ownership
  markers (pointer-drag: `data-stimeo--pointer-drag-tabindex-loan`, listbox:
  `owns-label`); re-render persisted HTML from authored markup. progress and meter
  restore the authored `aria-valuetext` when the template is cleared or the
  controller disconnects.
- **Breaking** menubar, navigation-menu, menu, and context-menu treat an entry
  inside an `aria-disabled="true"` ancestor as disabled (it stays reachable with
  the arrow keys), and with nested entries refuse an action when any entry holding
  its target is disabled. A click is judged when it reaches the component, so a
  handler inside the component that disables its entry during the click keeps the
  open or close it started; a menubar top it leaves natively `disabled` then has
  its menu closed again, without a `close` event.
- **Breaking** pointer-drag: `reset()` returns the inline `translate` to the
  origin only when `follow` is on; otherwise it cancels the gesture in flight and
  leaves the author's `translate` alone.
- toggle-group writes `aria-pressed`, time-picker `aria-valuenow`, and radio-group
  its arrival and release `tabindex` only when the value changes.
- context-menu: the region contract drops `aria-haspopup`; give the region a role
  and name that fit its content and advertise the key with
  `aria-keyshortcuts="Shift+F10"`.
- `stimeo check` reports `missing-announcer` for the `stimeo-ui/cable`
  controllers (live-counter, presence, typing-indicator), and the
  `stimeo:install` generator writes commented-out pins and registrations for the
  opt-in `stimeo-ui/cable` and `stimeo-ui/positioning` entry points.

### Removed

- character-counter: the `announceTextValueChanged()` callback is gone from the
  shipped types; pending announcements still read the current `announceText`.

### Fixed

- IME composition no longer sticks after a page write, a move, or a Turbo morph
  in auto-submit, character-counter, combobox, command-palette, currency-input,
  editable, input-mask, multi-select, number-input, otp, tags-input, and toolbar.
  A morph leaves a field mid-composition alone, and a focused draft survives
  morphs and reconnection.
- switch, otp, currency-input, and input-mask keep their hidden form values right
  across Turbo morphs and removal.
- State events and reconciliation stay right when a `change` listener disconnects
  the controller or the page edits state during a repair.
- Components release what an earlier connection registered when connected twice,
  and keep authored text, ARIA, and tab stops through restores.
- relative-time follows live `datetime` changes; template substitution leaves
  inherited names such as `{constructor}` unchanged.
- menubar, navigation-menu, menu, and context-menu refuse a `hidden`, natively
  `disabled`, or `aria-disabled` entry on every route — an explicit element, any
  event, or hover — as a click on it already was; `context-menu#activate` takes
  the optional event.
- The MCP server accepts JSON-RPC batches in sessions that negotiated protocol
  version 2025-03-26; other versions, and batches before `initialize`, are still
  rejected.

## [0.17.0] - 2026-10-04

### Changed

- **Breaking** Replace `reset-before-cache` with `reset-on-restore` (class, export,
  and subpath).
  Reset runs on restoration; remove `dispatchReset` and `:request` bindings.
  Restored drawers and command palettes start closed.
- **Breaking** Rename calendar, combobox, and command-palette `selectByClick`, and
  tree-view `onClick`, to `select`; replace calendar `selectDayElement` with
  `select(element)`.
  Accordion `toggle`, theme `set`, and scrollspy `scrollTo` require owned targets.
- **Breaking** State events are silent for unchanged state and superseded pending
  reports.
  For child edits within partial checkbox groups, use the children's native `change`.
  Number Values and action params enforce finite values and their declared domains.
  Update Inspector integrations to schema v15 and run `stimeo check` before deploying.
- Target actions accept owned elements; user state reports include `detail.reason`.
  Toast duration, persist debounce, and count-up duration changes apply to the next
  operation. Portal destination changes update mounts; Cable params cannot replace
  the declared channel.

### Fixed

- Preserve live state across Turbo caching, repair derived state after retained
  morphs, and restore focus reliably across nested layers and Shadow DOM.

## [0.16.0] - 2026-09-26

Minor release with no new components. Widgets now report their own state
changes — `open` / `close`, and `reconcile` when the page rather than the user
moves committed state — mirror their value into hidden form fields that fire a
native `change`, and no longer write normalized values back to their Values.
Several event, detail, action, and Value names were unified, so read Changed and
Removed before upgrading. The Inspector manifest moves to schema v14, and
**`stimeo check` can report errors on views that passed under 0.15.0** (row
templates, action params, event names, submit-once's `idle` / `busy` pairs), so
run it before deploying.

### Added

- accordion, collapsible, context-menu, dialog, drawer, dropdown, hover-card,
  menu, menubar, navigation-menu, popover, read-more, sidebar, and tooltip:
  `open` / `close` events whose `detail.reason` says why the state moved, typed
  by the new `StateReason` type export. accordion also carries
  `{ index, trigger, panel }`, menubar `{ index, menu }`, navigation-menu
  `{ index, panel }`, and sidebar `{ mode }`.
- tabs: a `change` event with `{ index, total, previous }`.
- A `reconcile` event, once per batch and never on connect, when the page — code
  writing a Value or an attribute, or a morph — rather than the user moves
  committed state: calendar `{ date }`, currency-input `{ value, formatted }`,
  data-grid `{ rows }`, date-range-picker `{ start, end }`, listbox
  `{ value, option }`, pagination `{ page, total, previous }`, range-slider
  `{ start, end }`, resizable `{ value, fraction }`, separator and slider
  `{ value }`, stepper `{ index, previous, total, step }`, switch `{ checked }`,
  theme `{ mode, resolved }`, toggle-group `{ values }`, and tree-view
  `{ item }`. sidebar reports `reconcile` `{ mode, open }` when crossing its
  breakpoint switches the mode.
- Hidden form fields that fire a native `change` on a user commit and stay
  silent on connect, morphs, and Value writes: calendar `field` / `monthField`,
  range-slider `startField` / `endField`, and a `field` on slider, switch
  (`"true"` / `"false"`), and tree-view (the selected item's `data-value`).
  toggle-group and data-grid mirror into a `fields` container with `name`
  (`values[]` / `rows[]`) and `form` Values, data-grid from the selected rows'
  `data-value`. tags-input gains the `form` Value multi-select already has.
- Label pairs the controller swaps with the state: `expandedLabel` /
  `collapsedLabel` on accordion, collapsible, and read-more, and `onLabel` /
  `offLabel` on carousel's play toggle and password-reveal. Regions it shows
  only in their state: `empty` on combobox and multi-select, `hasNew` on
  stick-to-bottom, and `prompt` / `idle` on idle, which also sets `data-prompt`
  while the warning stands.
- listbox: a `placeholder` Value the trigger shows while nothing is selected.
- clipboard: `copy` carries `message`, the `copiedLabel` or `errorLabel` for the
  outcome, so `stimeo--clipboard:copy->stimeo--toast#show` needs no script.
- stepper: `change` also carries `total`, so it wires straight into
  step-indicator's `setIndex`.
- Inspector: `unknown-action-event`, `invalid-template-root`, and action-param
  checks (`missing-action-param`, `invalid-action-param`, and the warning
  `confusable-action-param`) for overflow-indicator's `direction`, stepper's
  `index`, toast's `type`, and announcer's `assertive`.

### Changed

- **Breaking** switch: the event is `change` (was `changed`).
- **Breaking** step-indicator: the `current` Value is `index`, `setCurrent` is
  `setIndex` and reads `detail.index`, and `change` carries
  `{ index, previous, total }`.
- **Breaking** toast: `body` → `message` (param, detail, and
  `data-toast-slot`).
- **Breaking** toast, tags-input, multi-select, and file-dropzone: the row
  `<template>` must hold exactly one element, and that element carries the
  `item` / `tag` target itself. A wrapped row or a second element adds nothing;
  tags-input, multi-select, and file-dropzone say so on the console once per
  connection, and `stimeo check` reports `invalid-template-root`.
- **Breaking** detail keys: filter `visible` → `visibleCount`, overflow-menu
  `{ visible, hidden }` → `{ overflowCount, total }`, portal `mount`
  `target` → `destination`.
- **Breaking** slider, range-slider, separator, resizable, rating, color-picker,
  stepper, pagination, bulk-select, carousel (`autoplay`), and calendar (`month`)
  no longer write a normalized value back to their Values: the attribute keeps
  what the page wrote, only a user move writes it, and a declared value takes
  effect again once the bounds allow it. Read the published state
  from ARIA, the hidden field, or the events. theme still writes a stored choice
  back to `mode`.
- **Breaking** a page-driven move reports `reconcile`, not `change`:
  currency-input on a `locale`, `currency`, or `precision` change, a swapped-in
  display, or a reconnect that re-rounds; otp on a native form reset or a
  `pattern` change that drops entered characters, with no `complete` either.
  rating's `reconcile` reports every move of the shown rating the page causes, an
  in-range `value` write included, and nothing for a clamp that leaves it where
  it was.
- **Breaking** color-picker, date-range-picker, multi-select, rating, and
  tags-input fire a native `change` on a user commit — from the hidden `field`,
  or from the `fields` container on multi-select and tags-input — so a form with
  `stimeo--auto-submit` or a `change` listener now reacts to it.
- **Breaking** number-input: a step from the buttons, the arrow and Page keys,
  Home and End, or press-and-hold fires the native `input` and `change` a typed
  value does, ahead of `stimeo--number-input:change`, so a form with
  `stimeo--auto-submit` or a `change` listener now reacts to each step.
- **Breaking** calendar: without a `month`, the grid opens on the selected day's
  month instead of today's and leaves `month` empty (read the shown month from
  `monthField`). A `selected` day outside `min` / `max` is withheld — no
  `aria-selected`, an empty `field` — and published again once the bounds allow
  it; the `selected` Value is never rewritten. Focus inside the grid follows a
  `month` change that moves the painted month to the new month's tab stop.
- **Breaking** date-range-picker: a confirmed range whose ends `min`, `max`, or
  `disabledDates` exclude narrows to the nearest selectable days, or clears when
  none remain, and reports `reconcile`; `connect()` narrows a range read from its
  fields the same way, silently.
- **Breaking** flash and toast never evict a hovered or focused notification for
  `max`: the stack stays over the cap until that hold ends, then the oldest
  unheld ones go. toast evicts with reason `limit` (was `timeout`), and a `max`
  of `0` or less, or not a finite number, means no limit (toast used to remove
  every toast).
- **Breaking** carousel: the `autoplay` Value is no longer switched off at the
  end of a non-looping set or under reduced motion. The declared rotation
  resumes once a slide lies ahead again; reduced motion holds it until the user
  presses play or the page changes `autoplay`.
- **Breaking** resizable and filter dispatch `change` only when the outcome
  moved: resizable's position, filter's `{ active, visibleCount, total }`.
- **Breaking** slider, range-slider, and separator decide a user move's
  `change` against the last published value; toggle-group, calendar, and
  date-range-picker skip a `change` or `select` that a listener superseded.
- Components follow more runtime changes: calendar repaints on `min`, `max`, and
  `weekStart`, and a consumer's `aria-disabled` moves with its date to the cell
  that shows it; countdown follows `completeLabel`; clipboard rewrites a shown
  result on `copiedLabel` / `errorLabel`; flash applies a changed `max` at once;
  theme applies a `mode` declaration, reported as `reconcile`, while a stored
  choice still wins; overflow-menu relabels its More trigger on `moreLabel`;
  stepper re-derives every step when steps are added or removed.
- countdown: the completion text it wrote, marked
  `data-stimeo--countdown-owns-status`, is taken back when the timer leaves
  `complete`, and a `deadline` moved forward returns it to `paused`.
  overflow-menu marks the More label it wrote the same way
  (`data-stimeo--overflow-menu-owns-label`) and leaves alone a trigger the
  consumer put elements or a name into.
- listbox: with nothing selected the trigger shows `placeholder`, else the text
  it held before the first selection, instead of keeping the last selected
  option's text.
- number-input: a text-type spinbutton reads full-width digits and signs
  (`３４`, `－５`) as numbers.
- color-picker: a repaint that does not move the color no longer overwrites text
  being typed into the hex input.
- carousel: an in-page move keeps a running rotation without a new `play`, and a
  real detach while the element stays in the document emits `pause`.
- Target attributes are read as a token list: calendar, date-range-picker,
  flash, nested-form, and toast find a target that also carries other names, and
  `stimeo check` resolves them the same way.
- currency-input, input-mask, number-input, and otp hold a page write that
  arrives during IME composition until the composition ends.
- Inspector: submit-once's `idle` / `busy` pair is checked per submit control,
  so a button holding one half is reported (`missing-conditional-target`) even
  when another button holds both.

### Removed

- **Breaking** overflow-indicator: the `update` action. The controller listens
  to its viewport's `scroll` itself, and `stimeo check` reports a leftover
  `scroll->stimeo--overflow-indicator#update` as `unknown-action-method`.
- **Breaking** calendar: the public `render()` method; the grid repaints itself
  when `min`, `max`, or `weekStart` change.

### Fixed

- A user-clicked form reset re-derives checkbox, conditional-fields, and otp
  state.
- pointer-drag: a `setPointerCapture()` that throws no longer locks the handle
  out of both pointer and keyboard dragging. slider, range-slider, and
  color-picker: another element taking the pointer capture mid-drag no longer
  ends the drag.
- otp: an edit that reaches a field right after an IME confirmation without a
  keystroke — dictation, autofill, a drop — is taken instead of dropped.
- otp: the authored `aria-invalid`, `aria-errormessage`, and `aria-describedby`
  come back even when a page cached while an error showed is restored under
  another connection; while the error shows, each field carries a
  `data-otp-*-lease` marker holding them.
- tags-input, multi-select, and file-dropzone: a row whose root is itself the
  `remove` button or the `label` can be removed, focused, and relabelled.
- stepper: `goto` stays put on an `index` param that is empty or that Stimulus
  reads as a boolean, `null`, or an array (`"true"`, `"null"`, `"[1]"`), instead
  of jumping to a step; `stimeo check` already reports these params.
- The type declarations link `open`, `close`, `confirm`, and `scrollTo` to the
  component's own method instead of the DOM global of the same name.

## [0.15.0] - 2026-09-20

Minor release with no new components. Shared internals were consolidated across
five refactors; toast and the locale-aware components change behaviour, so read
Changed before upgrading. The Inspector manifest stays on schema v12.

### Added

- calendar, date-range-picker: a `locale` Value.

### Changed

- toast: a toast whose dismiss deadline has already lapsed is no longer removed
  the moment a pointer or focus enters it. It stays, marked `data-paused="true"`,
  and leaves 1ms after the last hold is released — so focus never drops to
  `<body>` from under the close button it was on.
- calendar, date-range-picker: the month label resolves its locale as the
  `locale` Value, then the nearest `lang` (the element itself included), then the
  runtime default — instead of `<html lang>` with an `"en"` fallback.
- currency-input: `locale` no longer defaults to `"en-US"` and resolves the same
  way, so a page under `<html lang="de">` reads and writes `1.234,56`. The hidden
  value stays in its ASCII normal form, and a declaration `Intl` rejects still
  falls back to `"en-US"`.
- auto-submit: the `stimeo--announcer:announce` it bridges carries
  `assertive: false` and a trimmed `message`; a message of only whitespace is not
  announced.

### Fixed

- announcer: region timers are released on `disconnect()` and before a Turbo
  snapshot, so an announcement made after reconnecting can no longer cancel the
  auto-clear of a different live region.

## [0.14.0] - 2026-09-19

Minor release with no new components. input-mask changes what a broken `tokens`
source falls back to, and currency-input, local-time, and relative-time narrow
which failures they absorb, so read Changed before upgrading. The Inspector
manifest stays on schema v12.

### Added

- Inspector: `missing-action-event` (error) — a `data-action` that omits the
  event on an element with no default one binds nothing, while the markup still
  reads as wired. The elements that have a default are `<a>`, `<button>`,
  `<details>`, `<form>`, `<input>`, `<select>`, and `<textarea>`.
- Inspector: `valueSyntaxConstraints` reports a `stimeo--otp` `pattern` that is
  not a regular expression, and a `stimeo--input-mask` `tokens` that is not a
  JSON object of them, before the page runs.

### Changed

- input-mask: a `tokens` source that does not compile leaves that key on its
  default (`9`, `a`, `*`) instead of dropping the key, and a source that
  compiles only against the anchors the controller adds — `0)|(1` — is refused.
- currency-input, local-time, and relative-time absorb only what a declaration
  can get wrong: a locale, time zone, currency code, or digit count `Intl`
  rejects. Any other failure surfaces.
- Inspector: a `data-action` that omits the event resolves to the one Stimulus
  binds for that element, so a shorthand on a `<form>` reports
  `missing-action-completion` where it passed in silence.
- The markup examples in the published types name the event
  (`click->stimeo--dialog#open`).

## [0.13.0] - 2026-09-13

Minor release with no new components. The three server-bound components are
reworked — live-counter, presence, and optimistic — and each changed a contract,
so read Changed before upgrading. The Inspector manifest stays on schema v12.

### Changed

- live-counter: a broadcast whose `count` or `delta` is not an integer is
  ignored, a `delta` param that is not an integer falls back to `1`, and a
  declared `channel` keeps the gate closed until the subscription is confirmed.
  A delta carrying your own `id` is applied unless an optimistic add of the same
  size is still outstanding. Runtime changes to `channel` / `params`
  re-subscribe.
- presence: on `disconnect()` a leave notice is sent by the last element claiming
  that `id` rather than by every element; `pagehide` still sends from each one,
  because the whole page is going away. A `channel` key in `params` no longer
  overrides the declared `channel`, `heartbeat` / `timeout` fall back to their
  defaults unless finite, positive and within the browser timer ceiling
  (2147483647 ms) — typing-indicator's `timeout` takes the same bound — and
  `template` clones only its root element.
- optimistic: `turbo:submit-end` is matched to the submission it names instead of
  to any ending that reaches the element, so a submission whose ending never
  arrives no longer strands the element. The `data-optimistic-toggled` marker
  carries the authored value to restore instead of `"true"`, `aria-busy` gets the
  same record (`data-optimistic-busy`), and a rollback writes those records back
  rather than inverting the current value — `hidden="until-found"` no longer
  degrades to a bare `hidden`, and an element registered for both `show` and
  `hide` returns to its authored state.

### Fixed

- calendar: a malformed `<html lang>` (an `en_US`-style tag that `Intl` rejects)
  no longer stops the month grid from painting. The month label falls back to
  English while the 42 cells, the single tab stop, and the `monthchange` /
  `select` conditions stay as they were; any other failure of the label
  formatter still propagates.

## [0.12.0] - 2026-09-06

Minor release with no new components. Six existing ones are reworked — count-up,
intersection, lazy-frame, reading-progress, smart-sticky-header, and sortable —
and the number reading count-up gained reaches live-counter too. Most of them
changed a contract, so read Removed and Changed before upgrading. The Inspector
manifest stays on schema v12.

### Removed

- sortable: the `status` target, its `data-grabbed` / `data-moved` /
  `data-dropped` / `data-canceled` templates, and the English fallback wording.
  Seat a `stimeo--announcer` on the page and set `announceGrabbedText` /
  `announceMovedText` / `announceDroppedText` / `announceCanceledText`
  (`{name}` / `{position}` / `{total}`); an unset one announces nothing.
  `stimeo check` stops asking for the live region and warns when no announcer
  is seated.

### Changed

- count-up: only the text node holding the number is animated, and while it
  ticks it is wrapped in a `role="img"` element named with the authored text —
  the host's own `aria-label` and `role` are never touched, and sibling markup
  stays where it was.
- count-up and live-counter read a formatted number by one rule: the first
  numeric token, group separators dropped, the fraction truncated, and a hyphen
  a sign only where it opens the token — `"Sign-ups: 1,200"` reads 1200, not
  -1200.
- intersection: `0` is always among the observed lines, so a non-zero
  `threshold` also reports the element leaving for good (one more `change`;
  `data-passed` and the ratio property follow the departure to its end), and an
  exit across the start edge reports `position: "before"` while the element
  still overlaps the root.
- lazy-frame: a re-fetch needs a genuine re-entry — the frame is seen inside the
  observed area, leaves it, and comes back; where a connection or a
  focus-started load first finds it is the baseline. A frame with `once` off is
  armed again after a cache restore, and `load` names the URL that was fetched.
- reading-progress: an article with no layout box is not measured, the
  article's own box is watched so late-settling content re-measures, and the
  connect frame is the baseline — a restored scroll position does not fire
  `complete`. Both faces of the custom property are leased: the element's copy
  is returned on `disconnect()` too, an authored `:root` declaration comes back,
  and a later writer is left alone.
- smart-sticky-header: `change` fires on transitions only (connecting is
  silent), and the `offset` zone is decided ahead of the jitter guard.
- sortable: insertion is relative to the neighbouring item — the `list`-less
  markup works and the last slot is after the last item — and a drag signal from
  a pointer-drag nested inside an item no longer moves the card. The pickup slot
  is remembered as neighbours, so rows inserted or removed mid-drag shift neither
  the restore nor `from`; only laid-out siblings take part in pointer following;
  and a session whose item leaves the item set ends instead of refusing every
  later grab. pointer-drag consumes `Home` / `End` while grabbed.
- A declaration that cannot be read falls back to its default: count-up's
  `duration` / `from`, smart-sticky-header's `offset`, and a `rootSelector` /
  `containerSelector` that does not parse (intersection, sticky-observer,
  smart-sticky-header) observes the viewport or the window. Runtime changes to
  intersection's `threshold`, lazy-frame's `url` / `rootMargin`, and
  smart-sticky-header's `offset` are followed.

### Fixed

- lazy-frame: focus moving inside a loaded frame no longer re-fetches it, the
  first intersection after a focus-started load is not a re-entry, and an empty
  `url` is never written to `src`.
- intersection: with `once`, a handler calling `refresh()` from `enter` no longer
  clears the one-shot marker, so a cache restore does not fire `enter` again.
- reading-progress: hiding a half-read article no longer publishes `1` and
  `complete`.

## [0.11.0] - 2026-09-05

Minor release with no new components. Eight existing ones are reworked — the three
cable controllers (live-counter, presence, typing-indicator) plus pointer-drag,
portal, preview-guard, roving, and stick-to-bottom. Two of them changed a contract,
so read Removed before upgrading. The Inspector manifest stays on schema v12.

### Removed

- preview-guard: the `mode` Value. `placeholder` alone decides the guard's form —
  empty (the default) hides the element with `visibility`, and any other text takes
  the place of its content.
- typing-indicator: the live region on the `status` target. It is a plain visible
  slot now — drop its `aria-live`, seat a `stimeo--announcer` on the page, and set
  `announceOneText` / `announceManyText`. `stimeo check` stops asking for the
  live-region semantics too.

### Added

- typing-indicator: `announceOneText` / `announceManyText` (`{name}` / `{names}` /
  `{count}`), debounced through the shared announcer.
- pointer-drag: a `reset` action that returns the element to its origin — dropping
  the committed follow offset and cancelling an in-flight drag.

### Changed

- The cable controllers share one wire subscription per identifier (channel +
  params), so a second widget on the same stream sends instead of waiting on a
  confirmation that never comes. A caller joining a confirmed or refused
  identifier is told so on the next microtask, and the wire is released when the
  last one leaves.
- Cable identifier parameters are read by the controller, so an unreadable
  `params` declaration falls back to the channel alone instead of stopping the
  subscription from being created at all.
- An element moved within the page keeps what it was carrying: pointer-drag's
  session and the attributes it lends its handles, portal's teleport,
  preview-guard's guard, and roving's tab stop.
- A declaration that cannot be read falls back to its default — typing-indicator's
  `timeout` / `throttle`, stick-to-bottom's `threshold`, and portal's `to`, which
  now lands the node at the default destination instead of leaving it in place.
- A key that steers an IME conversion is left to the composition (pointer-drag,
  roving), roving passes a modified `Home` / `End` through to the browser, and
  pointer-drag leaves a press to a native control or editing surface inside the
  handle.
- roving: an item that cannot take focus — `hidden`, natively `disabled`,
  including through a `fieldset` — is neither a move target nor a tab-stop
  candidate, and the horizontal arrow pair follows the writing direction.
- pointer-drag: the `touch-action` and `tabindex` lent to a handle are given back
  when an element stops being one, and a handle that leaves the controller ends
  its session in `cancel`.
- preview-guard: the rewind Turbo's snapshot needs runs on `turbo:before-cache`,
  the inline `visibility` is leased so an authored declaration survives, and the
  child markup a placeholder displaced is put back intact.
- Transient state is re-derived on connect rather than trusted from a restored
  snapshot: the cable controllers' rejection hooks, stick-to-bottom's
  `data-pinned` / `data-has-new`, and preview-guard's `data-preview-hidden`.
- A swap at runtime is followed rather than left behind: typing-indicator repaints
  a `status` slot swapped in mid-conversation, stick-to-bottom moves its append
  watch onto a `content` target that arrives or leaves and re-derives pinned from a
  `threshold` changed on the element, and preview-guard re-forms a guard that is
  already up to match a changed `placeholder`.

### Fixed

- stick-to-bottom: a container connected without a box holds unpinned until the
  layout arrives, so what arrives meanwhile is flagged rather than followed into a
  box that cannot move.
- pointer-drag: an in-flight follow offset leaves the DOM on teardown, so a
  re-inserted element does not read it back as a committed base.
- portal: an instance that has been replaced on the same element no longer rewinds
  the teleport the live one holds.
- typing-indicator: a name carrying `$&`, `` $` ``, `$'` or `$$` is written into the
  status copy literally instead of expanding into the template's own text.

## [0.10.0] - 2026-08-31

Minor release with no new components. Eight existing ones are reworked — anchored,
focus, password-reveal, password-strength, scroll-restore, scroll-visibility,
theme, and transition — and a shared change to the focus trap reaches the six
modal overlays too. Most of them changed a contract, so read Removed and Changed
before upgrading. The Inspector manifest stays on schema v12.

### Removed

- theme: the `mode` action param. Options declare their mode with
  `data-value="light|dark|system"` — migrate every option or it can never become
  the selection.
- password-strength: the live region on the `label` target. Drop its `aria-live`,
  seat a `stimeo--announcer` on the page, and set `announceText`.
- focus: `[autofocus]` initial focus and the optional scroll lock, neither of
  which was ever implemented. Initial focus is the `initial` target, else the
  first focusable descendant, else the container.

### Added

- password-strength: `announceText` (`{level}` / `{score}` / `{max}` / `{band}`),
  a `setScore` action for a score computed outside the built-in heuristic, and a
  `reconcile` event.
- `stimeo check` warns when a page uses password-strength with no
  `stimeo--announcer`.

### Changed

- alert-dialog, command-palette, confirm, dialog, drawer, sidebar, and focus:
  background isolation walks from the element up to `<body>` and inerts each
  ancestor's other children, so one nested below `<body>` isolates its own branch.
- transition: declare a token as a stage Value **or** author it as a standing
  class, not both — a token already on the element is the consumer's and is never
  applied or removed. `connect()` no longer strips half-applied stage classes.
- A half-applied state is rewound before Turbo caches the page, silently:
  transition's stage classes, focus's `data-focus-trapped`, password-reveal's
  revealed field, and everything password-strength derives from the field value.
- focus reads its declarations at fixed moments: only `trap` is watched, `auto`
  and `inert` are read when the trap turns on, and `restore` when it turns off.
- A declaration that cannot be read falls back to its default instead of poisoning
  the widget — anchored's `placement` / `offset` / `padding`, theme's `mode` /
  `target`, scroll-visibility's `offset` / `root` / `focusSelector`,
  password-strength's `minScore` / `levels`.
- Targets and declarations swapped in at runtime are followed: anchored's `anchor`
  / `floating`, password-reveal's `input` / `toggle`, password-strength's targets,
  theme's options, scroll-visibility's `element` / `offset` / `mode`, and
  scroll-restore's `key` / `axis`.
- Events report transitions only — theme's `change` when `mode` or `resolved`
  actually moved, scroll-visibility's `change` on a real visibility change
  (connecting is silent), password-strength's announcement when the level changes.
  A scroll with no vertical movement leaves scroll-visibility alone.
- Smaller contract shifts: password-strength's `data-strength` bands anchor both
  ends of the declared scale (a level count other than four moves the boundaries)
  and its `meter` target needs an accessible name; scroll-restore always restores
  instantly (so `scroll-behavior: smooth` no longer animates it) and writes
  nothing for an element it never restored and the reader never scrolled; theme writes
  `aria-pressed` only on a button and passes modified `Home` / `End` through.

### Fixed

- transition: `enter()` from `hidden` runs the CSS transition instead of popping
  in, so `entered` arrives on the real terminal event rather than the safety
  timeout.
- A control that owns focus is no longer hidden or stranded: scroll-visibility
  holds the hide until it blurs and `toTop` focuses without scrolling, and focus's
  state hook and events follow the controller's own record of trapping.
- Stored and measured state holds: scroll-restore keeps a saved offset that a
  clamped restore would have overwritten and never republishes it under a new
  `key`; password-reveal arms the `autoHide` it skipped on an already-revealed
  field; anchored measures a target swapped in at runtime and writes no stale
  placement after teardown.

## [0.9.0] - 2026-08-28

Minor release with no new components. Ten existing ones are reworked —
bulk-select, clipboard, color-picker, data-grid, editable, filter, masonry, otp,
reset-before-cache, and resizable — and of those, bulk-select, clipboard,
data-grid, and editable also changed their markup contracts, so read Removed and
Changed before upgrading. The Inspector manifest stays on schema v12.

### Removed

- bulk-select: `announce`, and the `aria-live` on the `bar` target that went with
  it — the count goes through the page's `stimeo--announcer` now.
- clipboard: the live-region requirement on the `feedback` target. Drop the
  `role="status"` and `aria-live`; the slot is a plain visible label.
- editable: the `onBlur` action. Drop `blur->stimeo--editable#onBlur` — the
  departure is watched on the controller element.

### Added

- bulk-select: `announceText`, carrying `{count}`, and a `reconcile` event.
- clipboard: `announceCopiedText` and `announceErrorText`. Like `announceText`
  they default to empty, so seat a `stimeo--announcer` on the page and write the
  wording you want read.
- editable: `save` / `cancel` / `revert` actions, and `data-value` on the
  `display` target for a display that renders the value rather than being it.
- color-picker: `data-value-text`, an `aria-valuetext` template whose `{value}`
  carries the channel value, for pages that are not in English.
- Declarations read once are followed when they change — filter's `match`,
  masonry's `minColumnWidth` / `gap`, resizable's `min` / `max` — as are targets
  swapped in later by color-picker, editable, masonry, and resizable, and masonry
  also relays out when a descendant resource finishes loading.

### Changed

- bulk-select: `selectAllPages` checks the rows on the page too, so a row that
  arrives while the mode is on lands checked. Hiding the bar hands focus to the
  select-all box, and a `bar` carrying `role="toolbar"` wants `stimeo--toolbar`
  alongside it for the arrow keys and the single tab stop.
- clipboard: `copied` and `error` are transient `data-state` values — a
  `connect()` that finds either returns to `idle`, and the state is rewound
  before Turbo caches the page. Any other authored `data-state` is left alone.
- color-picker: `aria-valuenow` / `aria-valuetext` / `aria-valuemin` /
  `aria-valuemax` are controller-owned, so the markup supplies `role="slider"`
  and a name; an omitted range resolves to the channel default (hue `0`–`360`,
  the rest `0`–`100`). Only a primary-button press drags, and an `alpha` slider
  is inert unless `alpha` is on.
- data-grid: a keystroke or click that reached a control inside a cell, and one
  an IME is composing, belongs to that control — no move, no sort, no selection.
  The exception is a click on a sortable header's own `<button>`, which needs
  `tabindex="-1"`; host `gridcell` / `columnheader` on `td` / `th`.
- editable: the mode is read back from the DOM and the controller writes no ARIA.
  Focus landing inside the component has not left the edit, so a Save or Cancel
  button beside the input keeps it open, and the value is trimmed once at the save.
- reset-before-cache: `data-reset-value` returns a field to what the markup
  declares — `defaultValue`, `defaultChecked`, the `selected` option — instead of
  emptying it; a file input empties and `hidden` / `submit` / `reset` / `button` /
  `image` are left alone.
- resizable: a separator with no `aria-orientation` reads as `horizontal`, and
  `toggle` reopens at the position the pane collapsed from. Pointer capture and
  the drag listeners sit on the `separator` target, not on `event.target` and
  `document`.
- masonry: `layout` fires when the result moves, not only on a column count
  change, and every relayout after the first is deferred to a microtask. otp:
  `reconcile` reports a move in the pair (joined value, `data-state`).
- A declaration that cannot be read falls back to its default instead of reaching
  ARIA or CSS as `NaN` — masonry's `minColumnWidth` / `gap`, resizable's `min` /
  `max` / `value` / `step`, bulk-select's `totalCount`, and reset-before-cache's
  `scope`, which no longer aborts the whole sweep.
- Inspector: clipboard's `feedback` is no longer required, a color-picker
  `slider` is checked for `role` and a name only, and bulk-select and clipboard
  join the components that need a `stimeo--announcer`.

### Fixed

- data-grid: `Enter` and `Space` on a `<button>` nested in a cell reach it, so a
  row-action button is keyboard-reachable, and rows coming and going at runtime
  re-establish exactly one tab stop. editable: tabbing past a Save or Cancel
  button no longer strands the editor open, and a display removed mid-edit no
  longer throws. bulk-select: a nested bulk-select's rows stay out of the outer
  container's count.
- clipboard: a copy that resolved after disconnect wrote to the detached element
  and armed a timer past the teardown, and a repeat inside the feedback window is
  read out again. In color-picker a drag belongs to the pointer that started it,
  in masonry an item removed and re-appended in one batch keeps its layout hooks,
  and in resizable `data-dragging` no longer rides a Turbo snapshot.
- reset-before-cache: `data-reset-value` wrote an empty string into a checkbox's
  `value` attribute, and could leave a select with nothing selected at all.

## [0.8.0] - 2026-08-22

Minor release with no new components. Eight existing ones are reworked —
auto-submit, carousel, currency-input, file-dropzone, input-mask, nested-form,
otp, and textarea-autosize — and of those, carousel, otp, and file-dropzone also
changed their markup contracts, so read Removed and Changed before upgrading. The
Inspector manifest stays on schema v12.

### Removed

- otp: `length` — the number of `field` targets is the passcode length.
- file-dropzone: the `status` target, `dragLabel`, and the
  `data-file-dropzone-slot` attributes.

### Added

- `reconcile` on auto-submit, direct-upload, file-dropzone, flash, frame-loading,
  input-mask, nested-form, otp, spinner, and submit-once — it also reports the
  state a Turbo rewind discarded, carrying what that component lost
  (`{ files }`, `{ ids }`, `{ forms }`, `{ removed }`, or `{}`).
- carousel: `data-state`, `inert` on inactive slides, `prefers-reduced-motion`,
  and optional pickers. otp: `clear` / `onPointerDown`, and text carrying several
  characters spread across the following fields. file-dropzone:
  `allowDuplicates`, a `thumb` target, and the `announce*Text` wording.
- Characters an IME commits full-width are read as their half-width form in
  input-mask, otp, and currency-input.
- Inspector: rules for the reworked markup — carousel's controller-owned ARIA,
  the `playToggle` an `autoplay` carousel needs, the `prev` / `next` pair, a
  finite positive `interval`, otp's group and field names, and the parts
  file-dropzone's item template must contain.

### Changed

- carousel: drop the `data-action` wiring and any authored `aria-pressed` —
  clicks, picker keys, hover, and focus are delegated, and `aria-pressed` /
  `aria-disabled` / `aria-live` / `aria-atomic` are controller-owned. Name the
  toggle with `aria-label`, pair `prev` with `next`, and give an `autoplay`
  carousel a `playToggle` (WCAG 2.2.2).
- otp: the root needs `role="group"` and a name, and each `field` its own.
  `invalid` reports only input that filled no field.
- file-dropzone: put a `stimeo--announcer` on the page, set the `announce*Text`
  wording, and use `name` / `thumb` / `remove` targets in the item template with
  an authored `aria-label`. Validation runs `type` → `size` → `duplicate` →
  `count`, and `change` precedes `reject`.
- input-mask: `change` fires only for a user edit; normalization and runtime
  Value changes report `reconcile`. The manifest reports `tokens` as `String`
  where it reported `Object`.
- textarea-autosize: `resize` no longer fires when a connect leaves the height
  unchanged; width, font, and runtime `minRows` / `maxRows` changes are followed.
- currency-input keeps what was typed while typing and rounds on blur;
  nested-form absorbs rows added or removed outside it; auto-submit follows a
  swapped `form` target.

### Fixed

- carousel: the play toggle stops rotation — the `focusin` before the click no
  longer makes the press resume instead. otp: a full-width commit into one field
  fills the following ones. currency-input: a locale with non-Latin digits
  reparses its own output. nested-form: a discarded-but-visible row's remove
  button no longer swallows the click.

## [0.7.0] - 2026-08-16

Minor release reworking the form stack, separator, and scroll-area, with
announcements moving onto the shared `stimeo--announcer`. The Inspector manifest
moves to schema v12, so `stimeo check` can report on views that passed under
0.6.0.

### Removed

- **Breaking** — direct-upload: the `status` target and the `announce` /
  `doneLabel` / `errorLabel` Values. Use `announceDoneText` /
  `announceErrorText` with `{name}` instead of `%{name}`.
- **Breaking** — persist: the unversioned draft format. Drafts written by earlier
  releases are discarded, not migrated.

### Added

- separator `min` / `max` / `value`; submit-once `finish` / `cancel` and
  `idle` / `busy` targets; dirty-form `acceptRestore`; character-counter
  `announceText`; form-field `setError(message, { focus })`; persist `error`;
  `reconcile` on character-counter and conditional-fields.
- form-validation: localized constraint wording through
  `data-stimeo--form-validation-message[-<constraint>]`, a declarative
  `disallow="whitespace"`, and controls attached with `form="id"`.
- Inspector: schema v12 (`requiredActions`, `actionCompletion`) with the
  `missing-required-action`, `missing-action-completion`, and
  `missing-announcer` diagnostics.

### Changed

- **Breaking** — announcing components need a `stimeo--announcer` on the page
  plus the wording: character-counter `announceText`, direct-upload
  `announceDoneText` / `announceErrorText`, submit-once `announceText` /
  `announceReadyText`. Drop `role="alert"` from form-field's `error` target and
  `aria-live` from character-counter's `output`.
- **Breaking** — separator: the Values are the only runtime input, so move
  `role`, `tabindex`, and the orientation / range ARIA into `orientation`,
  `focusable`, `min`, `max`, `step`, and `value`. A `focusable` separator also
  needs `keydown->stimeo--separator#onKeydown` on itself and an accessible name.
- **Breaking** — submit-once: sessions are per form, and `preventDefault()` no
  longer ends one — wire `finish` or `cancel`, or set a `timeout`. `start` /
  `end` carry `{ form, submitter, … }`.
- **Breaking** — direct-upload: `done` fires only on success, and a row that
  reached `error` stays there.
- **Breaking** — dirty-form: a successful submit re-baselines to what Turbo
  submitted, so later edits stay dirty, and one native confirmation covers every
  dirty form per navigation. With persist, add
  `data-action="stimeo--persist:restore->stimeo--dirty-form#acceptRestore"`.
- **Breaking** — character-counter: `change` fires only when a committed edit
  changes the length. form-field: `validate` fires only for `setError` /
  `clearError`.
- persist: `exclude` defaults to Rails' `authenticity_token` / `_method` /
  `utf8`; `password` is always excluded regardless of the list.

### Fixed

- Attribute and style leases are released by the subscriber that owns the
  lifecycle, so a cached page no longer retains detached elements.
- localStorage access goes through one guarded helper, so persist, sidebar, and
  theme keep working when the browser denies storage.

## [0.6.0] - 2026-08-15

Minor release that separates reconciled state from user edits: `change` now
means the user committed a value, and a controller that re-derives its own state
reports `reconcile` instead. Several markup contracts tightened, and authored
prose — remove-button names, announcements — moved out of the library. The
Inspector manifest stays on schema v11, but **`stimeo check` can report errors on
views that passed under 0.5.0**, so run it before deploying.

### Upgrade notes

- Listening to `change` to observe controller-driven repair? Subscribe to
  `reconcile` too: carousel, checkbox, color-picker, multi-select, number-input,
  radio-group, rating, tags-input, time-picker. Neither fires on connect.
- rating: delete `max` and every `data-rating-value`. The DOM order of the
  `symbol` targets is the scale.
- aspect-ratio: delete the `content` target.
- toggle-group, radio-group: items must be `<button type="button">` or a
  non-interactive host with `role="button"` / `role="radio"`. Others are left
  untouched at runtime.
- tags-input, multi-select: delete the `status` target, put a
  `stimeo--announcer` on the page, and set `announceText` /
  `announceRemovedText`. In the chip template add `label` and `remove` targets
  and author the remove button's `aria-label` (`{label}` / `{value}` expand).
  Drop `data-*-slot="label"` and tags-input's `removeTag` action.
- date-range-picker: declare unavailable days with `disabled-dates`; an
  `aria-disabled` you write on a cell is overwritten on the next paint.
- time-picker: AM/PM is a `role="spinbutton"` segment, not an `aria-pressed`
  toggle. `seconds` only decides whether the composed value carries seconds.
- List values are read as JSON strings — idle's `events`, password-strength's
  `levels`, persist's `exclude`, date-range-picker's `disabled-dates`. The
  markup is unchanged; the manifest reports `String` where it reported `Array`.

### Removed

- **Breaking** — rating: `max` and `data-rating-value`. aspect-ratio: the
  `content` target. tags-input, multi-select: the `status` target, tags-input's
  `removeTag` action, and the English `Remove {value}` label the library wrote
  onto generated remove buttons.

### Added

- A `reconcile` event, carrying the same `detail` as that component's `change`,
  on carousel, checkbox, color-picker, multi-select, number-input, radio-group,
  rating, tags-input, and time-picker.
- checkbox: a group works without a `parent`; the root still reports
  `all` / `partial` / `none`.
- rating: `Delete` and `Backspace` clear the rating when `clearable`.
- date-range-picker: `disabled-dates`, a `monthchange` event,
  `Shift+PageUp` / `Shift+PageDown` for stepping a year, and month labels
  formatted from `documentElement.lang`.
- multi-select: a `fields` target holding one hidden input per selected value,
  with `name` and `form`, plus `announceText` / `announceRemovedText`.
  tags-input: `label` and `remove` targets and the same two announce values.
- avatar: an `empty` state beside `loading`, `loaded`, and `error`.
- Inspector: `invalid-host` for radio-group and toggle-group items;
  chip-template parts required *inside* the template; `aria-label` on remove
  buttons and the group role on toggle groups; at most one checkbox `parent`
  and one checked radio; a positive integer time-picker `step`. An empty
  attribute value no longer satisfies a requirement that asks only for the
  attribute's presence.

### Changed

- **Breaking** — `change` is reserved for user-committed values. DOM
  normalization, target churn, morphs, and runtime value changes report
  `reconcile`, and a repair that leaves the committed state unchanged reports
  nothing.
- **Breaking** — radio-group, time-picker: the hidden `field` fires a native
  `change` only for user edits, so a server-rendered repaint cannot drive an
  `auto-submit` companion into a resubmit loop.
- **Breaking** — multi-select: `max` is enforced at all times, not only on the
  click path; surplus options normalize to `aria-selected="false"`.
- **Breaking** — avatar: a present `src` value wins over an authored `src`, and
  an empty one means "no image". Remove the attribute to hand the element's own
  `src` back.
- **Breaking** — checkbox: a parent toggle sets each child's `checked` without
  synthesizing a native `change` per child; the root reports one event.
- toggle-group, radio-group, tags-input, multi-select: interaction is delegated
  from the container, so items added at runtime work without per-item
  `data-action`. Existing per-item actions stay compatible.
- toggle-group, radio-group: `aria-disabled` items stay reachable by arrow keys
  with activation suppressed; natively disabled and `hidden` items are skipped.
- number-input, rating, scroll-area, time-picker: ARIA and `tabindex` the
  controller writes are treated as loans and handed back to their authored
  values, without overwriting a change you made in the meantime.
- date-range-picker: a preset that only partly overlaps `min` / `max` is
  narrowed to the selectable span instead of committing an unavailable endpoint.
- multi-select, tags-input: `Backspace` in an empty input removes the last chip
  and keeps focus in the input.
- time-picker: a unit that wraps past noon or midnight carries AM/PM with it,
  and one operation reports one `change` with the final value.

### Fixed

- avatar, carousel, checkbox, radio-group, rating, roving, toggle-group: targets
  added, removed, or morphed at runtime settle on one state — a single tab stop,
  a single checked or pressed item, and focus on a surviving item.
- date-range-picker: an unavailable day cannot become a committed endpoint
  through a preset, a preview, or Enter/Space; a reversed stored range is
  normalized on connect; a pending selection is rewound before Turbo caches the
  page.
- number-input: commits compare numbers rather than the displayed text, and IME
  composition never commits a value.
- time-picker: with `wrap` disabled, 11 and 12 no longer step into each other,
  and an unfinished direct-entry buffer is discarded when focus leaves.
- multi-select, tags-input: a chip is built only when the template can produce a
  complete one, only the `remove` target inside a chip acts on it, and a
  replaced `tags` container is re-wired.
- file-dropzone, scroll-area: a replaced `list` / `viewport` keeps its state and
  takes over the listeners; the old element stops responding.
- idle, password-strength, persist, date-range-picker: a malformed list value
  falls back to its default instead of stopping the controller from connecting
  and leaving the whole element inert.

## [0.5.0] - 2026-08-13

### Changed

- **Breaking** — every CSS custom property the library writes now carries the
  `--stimeo--` namespace (two hyphens). Rename them in your stylesheets: a name
  you miss raises no error, it just falls back to `var()`'s default and the bar
  or thumb stops moving.
  - `--stimeo-range-start` / `--stimeo-range-end` →
    `--stimeo--range-slider-start` / `--stimeo--range-slider-end`
  - `--stimeo-<name>` → `--stimeo--<name>` for `aspect-ratio`,
    `collapsible-content-height`, `color`, `context-menu-x`, `context-menu-y`,
    `masonry-columns`, `meter-ratio`, `password-strength`, `progress-ratio`,
    `scroll-progress`, `step-indicator-ratio`, `textarea-rows`,
    `upload-progress`
- **Breaking** — spinner's `indicator`, the network-status banners, and
  countdown's `status` slot are no longer live regions. Drop `role="status"` /
  `role="alert"` / `aria-live` from them and set `announceText` (and its
  siblings) with a `stimeo--announcer` on the page; keeping the role reads the
  change twice.
- time-picker: committing a field change dispatches a native `change` from the
  `field` target, and `stimeo--time-picker:change` reports the composed value
  even when no `field` target is present.
- tree-view: more native elements count as nested-interactive (`label`,
  `summary`, `details`, `area[href]`, media with `controls`, `iframe`, `object`,
  `embed`), so a click or key inside one is left alone instead of moving the
  tree selection.

### Added

- Inspector: the manifest advances from schema v8 to **v11** — tools that read it
  raw must accept the new `valueConstraints`, `hosts`, and `valueRelations`
  fields. Two diagnostics are new, so **re-run `stimeo check` before deploying;
  it can report errors on views that passed under 0.4.0**:
  - `invalid-value` — slider, range-slider, and number-input need a finite,
    positive `step`; range-slider needs finite `min`, `max`, `start`, and `end`
    with `min` at or below `max`.
  - `invalid-host` — switch, time-picker, and tree-view report an unsupported
    host element before it reaches the browser.

### Fixed

- range-slider: two thumbs resting on the same value can be pulled apart with
  the pointer again, and invalid or reversed bounds fall back to a finite
  ordered range.
- slider, range-slider, number-input: an endpoint that does not sit on the step
  grid is reachable, and an invalid `step` falls back to `1`.
- slider, range-slider: a Turbo morph that swaps a value repaints instead of
  freezing, a replaced thumb or track picks up the current state, and a drag
  stays with the pointer that started it.
- switch: holding Space no longer scrolls a non-`<button>` host, and an ancestor
  `fieldset[disabled]` or `aria-disabled` blocks activation.
- flash: hover and focus pause the auto-dismiss independently, a flash paused
  after its deadline dismisses instead of staying forever, a second dismiss on a
  leaving flash is ignored, and a replaced `region` target is picked up.
- frame-loading: `aria-busy`, the skeleton, and `inert` are rolled back when the
  controller is detached, instead of burning in with nothing left to finish the
  load.
- empty-state: a replaced `list` or `empty` element and a runtime `itemSelector`
  change are followed, so the placeholder no longer sticks beside a filled list.
- highlight: a highlight that outlives a Turbo navigation is cleaned up on the
  way back instead of staying marked.
- idle: `data-idle` is cleared when a new measurement cycle connects, and
  `disconnect()` removes the listeners it actually registered even when `events`
  changed while connected.
- skeleton: a skeleton moved within the page keeps its ready intent.

## [0.4.0] - 2026-08-11

The feedback and status components announce through the shared
`stimeo--announcer` and survive Turbo caching and morphs. The Inspector reads the
`data:` hashes Rails helpers render. Two public API entries were removed.

### Removed

- **Breaking** — sidebar: the `beforeCache` action. Delete
  `data-action="turbo:before-cache@document->stimeo--sidebar#beforeCache"`; the
  behavior is built in, and leaving it makes `stimeo check` report an unknown
  action.
- **Breaking** — empty-state: the `announce` boolean, and the `role="status"` /
  `aria-live="polite"` it applied to the `empty` target. Use `announceText` /
  `announceFilledText` instead.

### Added

- countdown, empty-state, frame-loading, meter, network-status, progress,
  skeleton, spinner: `announceText`, plus `announceFilledText` /
  `announceOnlineText` / `announceReadyText` where a component has two
  transitions to report. Wording is yours and defaults to empty, and the page
  needs a `stimeo--announcer` for any of it to be read.
- spinner: `timeout`, with a `stimeo--spinner:timeout` event. Off by default.
- stick-to-bottom: `pinOnConnect`. Off by default.
- Inspector: Stimulus wiring in a Rails helper's literal `data:` hash is checked
  like static attributes. Re-run `stimeo check` — it can report new diagnostics.

### Changed

- meter, progress: an `aria-valuetext` you authored is preserved across renders.
- local-time, relative-time: the locale falls back to the nearest ancestor
  carrying `lang`, not just the element's own and then the document's.
- countdown: `data-state` is the source of truth for the run state; `autostart`
  governs only markup that states none.

### Fixed

- Turbo caching and morphs across announcer, color-picker, countdown,
  date-range-picker, frame-loading, local-time, meter, overflow-menu, progress,
  range-slider, rating, relative-time, sidebar, spinner, step-indicator: the
  page is rewound before the snapshot and repaints when values are swapped,
  instead of restoring stuck state or leaving a stale reading.
- network-status: transitions are actually announced.
- countdown: resume steps by one unit, and a settled timer no longer re-emits
  `complete` on reconnect.
- step-indicator: runtime step changes re-derive the set, and a non-numeric
  `current` falls back to the first step.
- local-time: a `datetime` with a space separator (`2026-06-08 12:30`) parses.
- relative-time: a malformed `locale` no longer throws.
- skeleton, frame-loading: a repeated signal no longer restarts or stacks the
  minimum-duration wait.
- Empty, inverted, and non-numeric ranges floor to `0` across meter, progress,
  slider, and range-slider.

## [0.3.0] - 2026-08-09

Minor release focused on consistent keyboard and selection behavior, resilient
runtime DOM changes, and substantially stronger Inspector diagnostics. No
controller, target, value, action, event, or package export was removed. The
Inspector manifest advances from schema v5 to v8, so tools that read the raw
manifest must accept the new schema and fields.

### Upgrade notes

- Run `stimeo check` against existing views before deploying. New structural
  checks can report errors for incomplete optional target groups, missing
  companion controllers, undeclared role-bearing targets, and invalid
  cardinality. New ARIA checks can also add warnings without failing the command.
- In RTL containers, horizontal arrow keys now follow logical inline direction
  across composite widgets. LTR behavior is unchanged.
- Slider, range-slider, and color-picker pointer/arrow mirroring remains opt-in:
  set their new `logicalTrack` value only when the consuming CSS mirrors the
  track in RTL.
- calendar's `stimeo--calendar:monthchange` no longer fires while the grid
  settles on its initial month, so code that ran from that first event must now
  run once at initialization. Listeners that re-apply per-date `aria-disabled`
  marks are the common case.

### Added

- breadcrumb: a public `update` action for reconciling collapsible state after
  application-driven DOM changes.
- tree-view: a public `toggle` action for explicitly expanding or collapsing an
  item from application markup.
- scrollspy: a `focusSection` value for opting into focus movement when a link
  activates a section.
- slider, range-slider, color-picker: the `logicalTrack` value described above.
- Inspector schema v6-v8: conditional target requirements and the new
  `missing-companion`, `undeclared-target`, `cardinality-violation`,
  `forbidden-aria`, and `missing-conditional-target` diagnostics. Rules can now
  depend on controller values, element/document conditions, contained targets,
  and ARIA requirement severity.

### Changed

- accordion, carousel, calendar, combobox, command-palette, context-menu,
  data-grid, date-range-picker, listbox, menu, menubar, multi-select,
  navigation-menu, OTP, radio-group, roving, tabs, tags-input, time-picker,
  toggle-group, toolbar, tree-view, and related horizontal controls now resolve
  Left/Right behavior from the effective text direction. Sortable geometry also
  follows logical inline direction.
- Arrow-key handlers yield modified browser shortcuts, and composite handlers
  yield events already consumed by a nested widget. IME composition continues to
  take precedence over component shortcuts.
- Selection widgets normalize controller-owned `aria-selected` state, preserve a
  single active/selected item where the pattern requires one, and reconcile that
  state when options are inserted, removed, or replaced at runtime.
- menu and overflow-menu delegate item interaction from their containers, so
  dynamically added items work without per-item actions. Existing action markup
  remains compatible.
- `aria-disabled="true"` items remain discoverable by composite keyboard
  navigation while activation, expansion, and consumer actions are suppressed.
- Outside pointer listeners for dismissible composites — click and context-menu
  alike — run in the capture phase so nested application code cannot leave an
  open layer stuck by stopping bubbling.
- Inspector accessible-name diagnostics now follow ARIA's Required, Recommended,
  and conditional levels instead of treating every role alike.

### Fixed

- combobox, command-palette, listbox, and multi-select no longer retain stale
  active IDs, selection, chips, or hidden fields after Turbo morphs and runtime
  target replacement. A disconnect/reconnect in the same task can no longer let
  an old reconciliation microtask consume the fresh generation's pass.
- breadcrumb fails open when its optional disclosure targets are incomplete and
  restores items that leave the collapsible set instead of leaving them hidden.
- menu, menubar, navigation-menu, overflow-menu, pagination, and tree-view now
  recover focus consistently across empty lists, disabled fieldsets, hidden
  ancestors, item banking, and runtime item removal.
- toolbar restores its single tab stop when an enclosing `<fieldset>` is
  re-enabled, so unlocking a form brings the group back into the Tab sequence.
- multi-select keeps chip focus when the selection was made in an order other
  than the option order. The chips are reconciled against the selected value set
  rather than position by position, and their labels are paired by value.
- overflow-menu measures items adopted from server-rendered overflow in the bar
  rather than inside the closed menu, so an already-overflowed bar no longer
  returns every item to the bar on first paint.
- combobox commits a clicked option after its input target is removed instead of
  throwing, matching the tolerance the popup already had for that state.
- color-picker falls back to the per-channel range when a slider omits
  `aria-valuemin` / `aria-valuemax`, instead of pinning the channel at zero.
- calendar maintains exactly one roving tab stop while selection and available
  days change.
- calendar reports `monthchange` from the month it paints, so a malformed
  `month` value can no longer put a raw non-`YYYY-MM` string in `detail.month`.
  The report is driven by the repaint rather than by the `month` value, so a
  fallback month moved by `selected` or by selecting a neighbouring month's cell
  is announced as it happens instead of arriving on a later repaint. Re-applying
  the same month, as a Turbo cache restore does, stays silent.
- scrollspy re-evaluates links and sections after every supported entry path;
  intersection-based controllers align fallback thresholds, hidden-layout
  handling, and reduced-motion behavior.
- `stimeo catalog --json` and large `stimeo check --json` reports are no longer
  truncated when stdout is piped; the CLI now lets buffered output flush before
  exiting, and the build audit exercises the real piped catalog.

## [0.2.1] - 2026-07-26

Patch release from a review of the disclosure and layout components, plus a
packaging fix. No breaking changes, but `stimeo check` now reports two markup
requirements that existing pages may need to satisfy.

### Added

- sidebar: `beforeCache` action for Turbo page caching — wire
  `data-action="turbo:before-cache@document->stimeo--sidebar#beforeCache"` to close
  an open overlay and release its modal side effects before the snapshot is taken.
- sidebar, stepper: the `breakpoint` and `index` values now take effect when
  changed at runtime. An invalid `breakpoint` falls back to 768px.
- Inspector: `stimeo check` verifies that the tabs `role="tablist"` element has an
  accessible name.

### Changed

- tabs: the tablist container is now a required `list` target. Add
  `data-stimeo--tabs-target="list"` to it, or `stimeo check` reports an error.
  Runtime behavior is unchanged.
- Inspector: `stimeo check` reports an error when `stimeo--sidebar` markup has no
  `panel` target.

### Fixed

- package exports: 26 controllers — including sidebar, drawer, collapsible,
  read-more, alert-dialog, carousel and tree-view — had no build output behind the
  `./controllers/*` subpath their `package.json` `exports` declares, so
  `import … from "stimeo-ui/controllers/<name>_controller"` failed to resolve in
  0.2.0. Every controller in the catalog now ships one.
- transition, flash, toast, sidebar, drawer, collapsible: animations now wait for
  every declared transition property and its `transition-delay`, not just the
  first duration. Multi-property and delayed animations are no longer cut short, a
  cancelled transition settles immediately, and pseudo-element transitions no
  longer end the wait early — so `hidden`, events, focus restore and scroll unlock
  land at the right moment.
- sidebar, drawer, collapsible: an interrupted close animation no longer leaves the
  panel stuck open with the focus trap, background `inert` or scroll lock in place.
- sidebar, drawer, collapsible, read-more, sticky-observer, overflow-indicator:
  targets swapped in or added after connect (Turbo morph, lazily loaded Frames,
  Streams) are now reconciled with the current state instead of keeping the value
  they were rendered with.
- overflow-indicator, scroll-area: horizontal position is read logically, so the
  overflow attributes, the `scrollByPage` action, `data-scroll` and
  `--stimeo-scroll-progress` behave correctly inside `dir="rtl"` containers.
- overflow-indicator: reaching an edge while a page button has focus no longer
  drops focus to the page body — the button stays focused and inert via
  `aria-disabled`, becoming natively `disabled` only once blurred.
- read-more: the toggle is no longer hidden while it holds keyboard focus when the
  text starts to fit; overflow is re-checked on blur, on content changes, and when
  media inside it finishes loading.
- sticky-observer: `data-stuck="true"` is set only once the sentinel has actually
  scrolled past the top edge — one that is merely out of view, or inside a hidden
  container, no longer marks the element as stuck. Negative `offset` values are now
  accepted.
- intersection: an element with no layout box (hidden ancestor, collapsed
  `<details>`) is no longer reported as scrolled past.

## [0.2.0] - 2026-07-22

First release off the beta channel: `npm install stimeo-ui` now resolves
this version as `latest`, and the gem no longer needs a prerelease pin. The
library is still `0.x`, so the `stimeo--*` attribute API may change before
1.0. The changes below come from a component-by-component hardening review
of the catalog, centered on layered Escape handling, IME-safe input, and
focus/dismissal correctness in the overlay controllers.

### Added

- dropdown: the trigger is now associated with its menu — on connect the
  controller sets `aria-controls`, minting a menu id when needed. Authored
  markup is never overwritten.
- toast: item interaction (dismiss click, Escape, hover/focus pause) is now
  delegated from the list container, so dynamically appended toasts work
  without per-item `data-action` attributes; the dismiss button is the
  element carrying the new `data-toast-dismiss` attribute. Existing per-item
  markup keeps working.
- Inspector: new checks — the menu target of `stimeo--menu` must carry an
  accessible name, and every command-palette option needs a unique `id`.

### Changed

- tooltip, hover-card: Escape dismissal is now owned by the shared layer
  stack, so the redundant `onKeydown` action was removed from the
  controllers and the documented trigger markup. Markup still binding it
  logs a Stimulus missing-action warning; dismissal keeps working.
- toast: the live-region role (`status`/`alert`) now applies to the body
  slot instead of the toast item, so screen readers announce only the
  message text.
- menu, overflow-menu: the documented markup contract now requires an
  accessible name on the `role="menu"` element (`aria-labelledby` or
  `aria-label`). Existing markup keeps working; the new Inspector check
  flags the missing name.
- command-palette: option ARIA is now controller-managed — `data-disabled`
  and authored `aria-disabled` stay in sync, and every option gets a
  baseline `aria-selected="false"`.

### Fixed

- Escape now dismisses exactly one overlay layer per press — the most
  recently opened one — when overlays are stacked: nested dialogs no longer
  close together, a tooltip or hover card shown above an open menu or dialog
  no longer closes the layer beneath it, a press already handled by a nested
  component (an inline edit, a listbox, a toast) is never acted on twice,
  and an Escape aimed at another layer no longer closes an overlay
  underneath or yanks focus back to its trigger. This covers dropdown,
  popover, menu, menubar, context-menu, navigation-menu, hover-card,
  tooltip, and the modal overlays; a combobox with its list closed now lets
  Escape reach the enclosing dialog.
- Escape or Enter pressed during an IME composition now steers the
  composition only: cancelling a Japanese/Chinese/Korean conversion no
  longer closes overlays, dismisses a toast or dismissible, or cancels an
  inline edit, a drag, or a pending date-range start — and a
  conversion-confirming Enter no longer saves an edit, commits a tag, or
  selects a command. Filtering inputs (combobox, multi-select,
  command-palette) apply the confirmed text once on `compositionend` instead
  of filtering intermediate text. The guards track the composition lifecycle
  instead of the deprecated `keyCode === 229` heuristic, and otp ignores
  events flagged `isComposing` even without a preceding `compositionstart`.
- command-palette: the open/close hotkey no longer misfires when Shift or
  Alt is held or when both Cmd and Ctrl are down, an unsupported hotkey
  value now does nothing, and stale `aria-activedescendant`/active-option
  state is cleaned up correctly.
- menu, context-menu: `aria-disabled="true"` items are truly inert —
  activating one runs no consumer handlers and the menu stays open — and
  Tab now lets the browser move focus before the menu closes. context-menu
  also closes on an outside right-click without stealing focus from the
  new target.
- popover, navigation-menu, dropdown: outside-interaction handling
  corrected — an outside click closes without refocusing the trigger,
  clicking non-focusable panel content or deactivating the browser window
  no longer dismisses an open panel, and dropdown's outside-click listener
  runs in the capture phase so a widget that stops click propagation can no
  longer leave a stuck menu.
- tooltip, hover-card: keyboard focus and pointer hover are now tracked as
  separate reasons to stay open (per WCAG 1.4.13), and a pending show/hide
  delay no longer leaves the element permanently stuck after a
  disconnect/reconnect cycle (e.g. a Turbo restore). The documented
  hover-card markup now also closes the card after keyboard focus leaves it.
- toast: runtime `duration` changes now take effect (0 or below makes
  toasts persistent), a toast paused after its time fully elapsed dismisses
  immediately, and dismissal is idempotent — the dismiss event fires exactly
  once per removal.
- dismissible: the `closeOnEscape` value is live after connect, and focus
  retreat now skips unfocusable candidates instead of silently dropping
  focus to `<body>`.

## [0.1.0-beta.3] - 2026-07-18

Maintenance release: one bug fix in the focus-trap primitive shared by the
modal overlay controllers.

### Fixed

- dialog, alert-dialog, confirm, drawer, command-palette, sidebar: navigating
  away while the overlay is open no longer bakes the background scroll lock
  into Turbo's page cache. A restored page previously treated the locked
  `<body>` as its baseline, so closing the overlay could leave the page
  unscrollable; the shared focus trap now reverts its side effects on
  `turbo:before-cache`.
- drawer: the usage example in the API reference now shows the backdrop
  overlay `hidden` at rest and a neutral `<div>` as the panel element.

## [0.1.0-beta.2] - 2026-07-12

The Inspector grows two new faces: an MCP server for AI coding agents and a
VS Code extension that checks markup as you type.

### Added

- **MCP server** (`stimeo-ui mcp`): the Inspector engine now runs as a Model
  Context Protocol server, so AI coding agents (Claude Code, Cursor, …) can
  discover the catalog, fetch a controller's exact contract and verified
  example markup, and check generated HTML/ERB before presenting it. Four
  read-only tools (`stimeo_check`, `stimeo_catalog`, `stimeo_controller`,
  `stimeo_example`), preloadable resources (`stimeo://manifest`,
  `stimeo://examples/<id>`), and two prompts (`stimeo_build_ui`,
  `stimeo_fix_markup`) — hand-written like the rest of the Inspector, adding
  zero runtime dependencies.
- **VS Code extension — Stimeo UI Inspector**: live diagnostics, quick fixes,
  manifest-driven completions, and contract hovers for `stimeo--*` markup in
  HTML/ERB, published on the
  [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=stimeo-labs.stimeo-ui)
  and [Open VSX](https://open-vsx.org/extension/stimeo-labs/stimeo-ui).
- Ten new components — the catalog now spans **111 controllers**: count-up,
  intersection, optimistic, pointer-drag, reading-progress,
  smart-sticky-header, sortable, and — backed by Action Cable — live-counter,
  presence, and typing-indicator.
- pointer-drag: opt-in follow mode that translates the dragged element while
  the pointer moves.
- Inspector: checks now also cover keyboard-focusability prerequisites,
  controller-managed ARIA that must not be hardcoded, and conditional
  cross-controller composition rules (manifest schema v5). Verified example
  markup for every component ships with the package.

### Fixed

- listbox, combobox, and multi-select: the active option now scrolls into
  view while navigating with the keyboard (`aria-activedescendant` lists
  keep the highlighted option visible).

## [0.1.0-beta.1] - 2026-06-30

First beta. The 101 core components meet the accessibility quality bar, so the
library graduates from the `alpha` channel to `beta`.

### Added

- multi-select: emits named hidden fields so the current selection submits with
  the form, no application JavaScript required.
- form-validation: declarative per-constraint messages and a `disallow=whitespace`
  rule.
- hover-card, tooltip, and popover: opt-in dismiss when the page scrolls.
- submit-once: auto-subscribes to `turbo:submit-start` on connect.

### Fixed

- Ignore keydown events fired during IME composition in tags-input, multi-select,
  and combobox, so selecting a candidate no longer triggers shortcuts.

## [0.1.0-alpha.1] - 2026-06-20

Initial public alpha: 101 behavior-only, accessible Stimulus controllers driven
by `data-*` attributes, shipping no CSS. Published to npm (with provenance) and
RubyGems.

[0.20.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.20.0
[0.19.5]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.19.5
[0.19.4]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.19.4
[0.19.3]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.19.3
[0.19.2]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.19.2
[0.19.1]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.19.1
[0.19.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.19.0
[0.18.2]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.18.2
[0.18.1]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.18.1
[0.18.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.18.0
[0.17.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.17.0
[0.16.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.16.0
[0.15.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.15.0
[0.14.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.14.0
[0.13.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.13.0
[0.12.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.12.0
[0.11.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.11.0
[0.10.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.10.0
[0.9.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.9.0
[0.8.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.8.0
[0.7.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.7.0
[0.6.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.6.0
[0.5.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.5.0
[0.4.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.4.0
[0.3.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.3.0
[0.2.1]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.2.1
[0.2.0]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.2.0
[0.1.0-beta.3]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.1.0-beta.3
[0.1.0-beta.2]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.1.0-beta.2
[0.1.0-beta.1]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.1.0-beta.1
[0.1.0-alpha.1]: https://github.com/taiyaky/stimeo-ui/releases/tag/v0.1.0-alpha.1
