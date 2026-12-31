import { AttributeLease, leasedAuthorValue } from "./attribute_lease";
import { DetachGate, type DetachGateHost } from "./detach_gate";
import { EscapeLayer } from "./escape_layer";
import {
  closestInFlatTree,
  deepActiveElement,
  elementHoldingPosition,
  flatTreeChildren,
  flatTreeContains,
  flatTreeParent,
  isRenderedForFocus,
  isTabStop,
  sequentialTabStops,
  type TabStopElement,
} from "./focus_candidate";
import {
  depositFocus,
  type FocusOrigin,
  focusedOrigins,
  focusFirst,
  focusOrigin,
  isFocusLost,
  takeDeposit,
} from "./focus_deposit";
import { ListenerSet } from "./listener_set";
import { MicrotaskCoalescer } from "./microtask_coalescer";
import { settleMorphFocus } from "./morph_focus";
import { queryOpenDescendants } from "./query_open_descendants";
import { dismissWithin, isConcealed } from "./retreat_focus";
import { TabindexLoan } from "./tabindex_loan";
import { type TrapEntry, type TrapRegistry, trapRegistries } from "./trap_registry";

/*
 * Modal focus-trap primitive shared by the modal-overlay controllers
 * (dialog / alert-dialog / confirm / drawer / command-palette / sidebar); the
 * non-modal focus scope (focus) reuses it with the modal side effects opted out.
 *
 * The WAI-ARIA APG modal pattern is more than "cycle Tab inside a box": a modal
 * also locks background scroll, makes the rest of the page `inert` (so assistive
 * technology and pointer/Tab cannot reach it, honoring `aria-modal="true"`),
 * sends focus inside on open, and restores it to the opener on close — and every
 * one of those side effects must be reverted if the element is torn down while
 * open (a Turbo navigation mid-dialog). `FocusTrap` owns that whole modal
 * lifecycle so each controller only decides *when* to open/close and *what*
 * "close" means.
 *
 * **Tab.** While active, the trap takes every `Tab` and `Shift+Tab` itself: it
 * cancels the engine's move and focuses the next or previous stop, wrapping at the
 * ends, so where focus goes does not depend on the engine's settings (macOS Safari
 * skips buttons and links by default). The order is HTML's sequential navigation order
 * within the container, as `sequentialTabStops` computes it: positive `tabindex`
 * first, ascending, then the rest in tree order; a radio group stops once; open shadow
 * roots are walked in flat-tree order. A move starts where the engine's sequential focus
 * navigation starting point would: at the stop holding focus; at the position a pointer
 * press hit when nothing holds focus, or when the element holding focus is not a stop and
 * holds that position (a container or region with `tabindex="-1"` the press focused); and,
 * once focus is lost (`<body>`), at the place of the last element that took focus, even after
 * it leaves or is hidden. From a position the move goes to the nearest stop after it, or
 * before it on `Shift+Tab`. Focus found outside the container, with no such position inside
 * it, enters at the first stop on `Tab` and at the last on `Shift+Tab`. `Alt+Tab` (Safari's key for
 * moving to every control) is handled like `Tab`; `Ctrl+Tab`, `Meta+Tab`, a key that is
 * part of an IME composition, and a `Tab` an inner handler already consumed are left
 * alone. A move into a text input selects its text, as the engine's own `Tab` does.
 *
 * **Pointer focus.** A press in the topmost, isolating trap can focus its container
 * when no closer ancestor of the target takes focus. The engine handles focus and text
 * selection inside. A press outside focuses the container and still dispatches its click.
 *
 * What the trap does not reach the way the engine does: an iframe is one stop, and
 * inside it the frame's own document moves focus, out of the frame included; a date
 * or time input is one stop, its fields left to the arrow keys; a scrollable region
 * with nothing focusable inside is not a stop unless it carries `tabindex="0"`; content
 * behind a closed shadow root is not reached; a `details` element without a `summary`
 * child is not reached, because script cannot focus the summary the engine generates for
 * it; an `embed` is not a stop.
 *
 * One listener per document resolves each `Tab` to one trap: the most recently
 * activated trap whose container is connected and rendered. A trap whose
 * container is gone or hidden passes the key to the one below it; with none left the
 * key is the engine's. The registry of each document — the stack, the listener, the
 * background and the scroll locks — is one per page (`sharedRegistry`), so the traps of
 * controllers imported from different files share it.
 *
 * **Background `inert` across traps.** The active traps of a document share one background. It
 * takes the shape of the most recently activated isolating trap: the other children of each element
 * from its container up to `body` in the flat tree are `inert` (a container inside an open shadow
 * root makes the rest of that shadow tree and the page around its host `inert`). Exceptions are
 * that trap's dismissal backdrop among those siblings, its container, the containers of later
 * traps and their ancestors. A modal opened over another modal it is not nested in (a confirm
 * at the end of `<body>` asked from inside a dialog) is therefore operable, and the modal below
 * it is background until it closes. Releasing
 * a trap, in any order, hands the background to the traps still active. The traps only ever release
 * the `inert` they applied; an element its author made `inert` is neither tracked nor cleared. The
 * traps hold `inert` in the stack every `AttributeLease` of it shares: background another owner
 * holds `inert` for a while (a part that is leaving, content that is loading) is the traps' as
 * well, and it stays `inert` until the traps and that owner have both let go, in either order. The
 * scroll lock is shared the same way: the first trap that locks the `body` saves its own
 * `overflow`, and the last one released gives it back to that `body`, also once another `body`
 * has taken its place in the document. A Turbo morph that drops the locked style and the saved
 * value while a trap is active is followed by a lock that saves the `overflow` the morph left.
 *
 * **Focus back across traps.** A release that restores focus tries a way back in order: the element
 * that held focus when the trap activated, then the open shadow hosts around that element,
 * innermost first (one that rendered its content again keeps no element to return to, and a host
 * that delegates focus or carries a `tabindex` still takes it), then `fallbackFocus`, then what
 * traps released before it handed over. A trap activated while focus sat inside another active
 * trap's container is opened from that trap, and when that trap is released first, with or without
 * restoring focus, it hands its way back to the trap opened from it, behind that trap's own.
 * Closing the last of a stack of traps therefore returns focus to where the first was opened from,
 * in whatever order the traps between them closed, unless an element earlier on the last trap's way
 * back, its own opener or its `fallbackFocus`, can still take focus. An element on the way back is
 * tried only while it is connected, can take focus and is rendered, and the next one is tried when
 * `focus()` leaves focus where it was. One that a Turbo frame replaced is found again by its id in
 * that frame; one in a frame that is loading waits for the end of the load when nothing else takes
 * focus (`focus_deposit.ts`), and a trap activated meanwhile takes that way back over as its own.
 * With nothing left to try, focus goes where activation sends
 * it in the trap that takes `Tab` now, unless that trap's `autoFocus` is off or focus is already
 * inside it. A release leaves focus alone while it sits in a trap activated after the released one
 * that takes `Tab`; focus still inside the released trap's own container counts only for a trap
 * nested inside that container.
 *
 * **Open shadow roots.** Where focus is, is read through open shadow roots, and which
 * container holds an element is read along the flat tree: a slotted element is inside the
 * slot it is assigned to, and an element in a shadow root is inside its host. Content behind
 * a closed shadow root reads as its host.
 *
 * **The Turbo cache.** An active trap keeps every side effect through `turbo:before-cache`,
 * which Turbo also dispatches on pages that stay (a frame navigation promoted to a visit, a
 * `popstate` without Turbo state, a refresh of a cached URL). A page Turbo restores is a copy,
 * taken at some point of the navigation, that can carry the side effects of a trap that was
 * active then. So the traps mark what they change: each element they make `inert` carries
 * `data-stimeo-focus-trap-inert` beside the record of their lease, a locked `body` carries its
 * saved `overflow` in
 * `data-stimeo-focus-trap-overflow`, and a container they lend a `tabindex` carries
 * `data-stimeo-focus-trap-tabindex-loan`. `FocusTrap.connect`,
 * `FocusTrap.activate` and `FocusTrap.refreshContainer` release the marked `inert` and
 * scroll lock no active trap holds, and `FocusTrap.connect` takes back every `tabindex`
 * the traps lent that no trap holds, unless the element holds focus. Turbo's morph keeps only the attributes the
 * server sent, so it drops the marks with what they mark: the next activation, release or
 * refresh marks an element that has lost its mark and makes it `inert` again where it is
 * background, in the place the traps' hold has among the other owners' holds. An `inert` the
 * server sent for it is then its author's, and stays on the element past the release. While a
 * trap is active, a morph (`turbo:morph` after a page morph, `turbo:morph-element` for each
 * element any morph renders) is followed, before the next task, by one pass that does so and
 * locks the `body` again: the background of an open modal never stays operable after a morph.
 *
 * **Lifecycle.** A controller calls `FocusTrap.connect` from its `connect()` and
 * `FocusTrap.disconnect` from its `disconnect()`. A disconnect releases an active trap at
 * once without moving focus. A `tabindex` kept on a container that held focus at a release
 * survives an in-page move (a disconnect the reconnect of the same controller follows in the
 * same mutation batch). Once focus leaves, the trap reclaims the attribute on a
 * definite detach. An ambiguous move waits a microtask, and a permanent element
 * in transit has until the next task to reconnect.
 *
 * **A place that goes.** A trap whose container sits in content that is hidden, or stays on
 * screen only for its exit transition, would hold the page with nothing to close it by. A
 * component closes the traps open inside what it hides before hiding it (`dismissWithin` in
 * `retreat_focus.ts`), each through its `onDismiss`, and a trap asked for in such a place is
 * not applied.
 *
 * It is intentionally **policy-free about closing**. Escape semantics differ per
 * widget (a plain dialog just closes; an alert-dialog closes *as a cancel* with a
 * reason; a drawer runs an exit transition), so the trap merely forwards Escape
 * to an onEscape callback and never decides on
 * its own what closing entails.
 *
 * @remarks
 * The container is read through a getter so a controller can hand over a Stimulus
 * target without worrying about when the trap instance is constructed relative to
 * `connect()`.
 */

/** Names the records the traps leave on the elements they change. */
const FOCUS_TRAP_OWNER = "stimeo-focus-trap";
/** Marks an element a trap made `inert`. */
const INERT_MARK = `data-${FOCUS_TRAP_OWNER}-inert`;
/** Holds, on a `body` a trap locked, the inline `overflow` it had before. */
const OVERFLOW_MARK = `data-${FOCUS_TRAP_OWNER}-overflow`;

/** Behavior hooks a controller supplies when constructing a {@link FocusTrap}. */
export interface FocusTrapOptions {
  /**
   * Closes the controller because the place its container sits in is going, or is already away
   * when the trap is asked for: the controller closes as it does for a user, with `"container"`
   * as the reason it reports, and deactivates the trap. When omitted, or when the controller is
   * closing already and has not released the trap yet, the trap is deactivated.
   */
  onDismiss?: () => void;
  /**
   * Called when `Escape` is pressed while the trap is active. When omitted,
   * `Escape` is left alone (the trap never joins the Escape stack). Dismissal
   * is resolved by the shared {@link EscapeLayer}: an Escape already consumed
   * by an inner handler is ignored, and among active layers the most recently
   * activated claiming one owns the press. The resolver consumes the event
   * before invoking the callback.
   */
  onEscape?: () => void;
  /**
   * Returns the element to focus when the trap activates. When it returns `null`
   * (or is omitted), the first stop of the trap's order is used, falling back to the
   * container itself. A container without a `tabindex` is lent `tabindex="-1"` for that,
   * taken back on release and when the trap moves onto another container, except while the
   * container holds focus: then the loan stays until a later release or move of the trap, or
   * the controller's detach, finds focus elsewhere; an in-page move of the controller keeps it.
   */
  initialFocus?: () => HTMLElement | null;
  /**
   * Returns the element to focus on deactivation (e.g. the trigger) when nothing was
   * focused before the trap opened, or the element focused before opening cannot take
   * focus at deactivation. The element focused before opening takes precedence while it
   * can.
   */
  fallbackFocus?: () => HTMLElement | null;
  /**
   * Lock background scroll (`body` overflow) while active. Defaults to `true` for
   * the modal overlays; a lighter focus scope passes `false`. Read on `activate`.
   */
  lockScroll?: boolean | (() => boolean);
  /**
   * Make background siblings `inert` while active (the `aria-modal` isolation).
   * Defaults to `true` for the modal overlays; a soft focus scope can opt out so
   * the background stays reachable while `Tab` still cycles inside. Read on `activate`,
   * and again on {@link FocusTrap.refreshIsolation}.
   */
  isolate?: boolean | (() => boolean);
  /**
   * A non-focusable dismissal surface. The most recent isolating trap leaves its backdrop
   * out of the background if it is a flat-tree sibling of the container or any ancestor
   * below `body`. A backdrop inside a background sibling stays isolated with that sibling.
   * An unreadable backdrop grants no exemption.
   */
  backdrop?: () => HTMLElement | null;
  /**
   * Move focus inside on `activate`. Defaults to `true`; a focus scope that only
   * wants the `Tab` handling (no focus move) passes `false`. Read on `activate`, on
   * {@link FocusTrap.refreshContainer}, and when another trap is released with nowhere
   * to return focus to while `Tab` resolves to this trap.
   */
  autoFocus?: boolean | (() => boolean);
}

/**
 * Owns the modal side effects (scroll lock, background `inert`, `Tab` handling, focus
 * restore) for a single container, applied on {@link activate} and reverted on
 * {@link deactivate}.
 */
export class FocusTrap {
  /** Input types whose text a move into the field selects. */
  static readonly #TEXT_ENTRY_TYPES = new Set([
    "text",
    "search",
    "email",
    "url",
    "tel",
    "password",
    "number",
  ]);

  /**
   * The element focused before activation and the open shadow hosts around it, innermost
   * first, then a way back that waited for a loading frame: the start of the way back.
   */
  #openers: FocusOrigin[] = [];
  /** This activation as its document's registry holds it. */
  #entry: TrapEntry;
  /** The `tabindex` lent to each container that may receive focus itself. */
  readonly #tabindexLoans = new Map<HTMLElement, TabindexLoan>();
  /** The pointer focus listener for this activation. */
  readonly #press = new ListenerSet();
  /** Whether the modal side effects are currently applied. */
  #activeState = false;
  /** Registers the trap on the shared Escape stack while active (see {@link EscapeLayer}). */
  readonly #escapeLayer = new EscapeLayer();
  /** Tells an in-page move of the controller from its detach, for a kept `tabindex`. */
  readonly #gate = new DetachGate();

  /** Returns the trapped element; called on every operation for the live target. */
  readonly #getContainer: () => HTMLElement;
  /** Closing/focus hooks; see {@link FocusTrapOptions}. */
  readonly #options: FocusTrapOptions;

  /**
   * @param getContainer - Returns the trapped element. Called on every operation
   *   so the live target is always used.
   * @param options - Closing/focus hooks; see {@link FocusTrapOptions}.
   */
  constructor(getContainer: () => HTMLElement, options: FocusTrapOptions = {}) {
    this.#getContainer = getContainer;
    this.#options = options;
    this.#entry = this.#createEntry();
  }

  /** Gives each activation its own identity and way-back links in the shared registry. */
  #createEntry(): TrapEntry {
    const entry: TrapEntry = {
      container: () => this.#readContainer(),
      backdrop: this.#options.backdrop,
      moveFocus: (backward) => this.#moveFocus(backward),
      refocus: () => this.#refocus(),
      dismiss: () => this.#dismiss(),
      isolated: false,
      lockedBody: null,
      openedFrom: null,
      handedBack: [],
      returnTargets: () => this.#activeReturnTargets(entry),
    };
    return entry;
  }

  /** Whether the trap is currently active. */
  get active(): boolean {
    return this.#activeState;
  }

  /**
   * Applies the trap: releases the marked `inert` and scroll lock no active trap holds,
   * records the current focus and the active trap it sits in, optionally locks background
   * scroll and makes background siblings `inert`, takes the top of the document's `Tab`
   * resolver, joins the Escape stack when `onEscape` is given, and (unless `autoFocus` is off)
   * moves focus inside. No-ops if already active. In a place that is away (`isConcealed` in
   * `retreat_focus.ts`) it applies nothing and calls `onDismiss` instead.
   */
  activate(): void {
    if (this.#activeState) return;
    if (this.#dismissConcealed()) return;
    FocusTrap.#sweep();
    this.#entry = this.#createEntry();
    this.#activeState = true;
    this.#openers = [...focusedOrigins(), ...takeDeposit()];
    this.#entry.openedFrom = FocusTrap.#trapHolding(this.#openers[0]?.element ?? null);
    if (this.#flag(this.#options.lockScroll, true)) this.#lockScroll();
    this.#entry.isolated = this.#flag(this.#options.isolate, true);
    this.#joinStack();
    this.#press.add(document, "pointerdown", (event) => this.#focusOnPress(event), {
      capture: true,
    });
    FocusTrap.#reconcileBackground(document);
    const onEscape = this.#options.onEscape;
    if (onEscape) {
      this.#escapeLayer.activate(document, {
        onDismiss: () => onEscape(),
        regions: () => [this.#readContainer()],
      });
    }
    if (this.#flag(this.#options.autoFocus, true)) this.#focusInitial();
  }

  /**
   * Reverts every side effect applied by {@link activate}, hands the way back to each active
   * trap opened from this one, and, once focus has moved, takes back the `tabindex` lent to a
   * container that does not hold focus. While inactive it only takes back a `tabindex` kept on
   * a container that no longer holds focus, so a controller can call it defensively from
   * `close()`. A controller's `disconnect()` calls {@link disconnect} instead.
   *
   * @param restoreFocus - Move focus back along the way back (default `true`): the opener,
   *   `fallbackFocus`, then what was handed over. Pass `false` where yanking focus is
   *   undesirable; the way back is handed over either way.
   */
  deactivate({ restoreFocus = true }: { restoreFocus?: boolean } = {}): void {
    if (!this.#activeState) {
      this.#returnTabindexes();
      return;
    }
    const entry = this.#entry;
    const parent = entry.openedFrom;
    const openers = this.#openers;
    this.#openers = [];
    this.#activeState = false;
    this.#press.dispose();
    this.#escapeLayer.deactivate();
    const above = this.#leaveStack(entry);
    this.#unlockScroll(entry);
    FocusTrap.#reconcileBackground(document);
    try {
      const wayBack = this.#handOver(entry, openers, above);
      if (restoreFocus) this.#restore(wayBack, above, parent);
    } finally {
      this.#returnTabindexes();
    }
  }

  /**
   * Call from the controller's `connect()`: a reconnect that follows {@link disconnect} in the
   * same mutation batch is an in-page move, and a `tabindex` kept on a container that held
   * focus at a release stays lent. Releases the marked `inert` and scroll lock no active trap
   * holds, and takes back every `tabindex` the traps lent that no trap holds, unless the
   * element holds focus: what a page restored from Turbo's cache carries, on the container
   * and on one a trap moved off.
   */
  connect(): void {
    this.#gate.cancel();
    FocusTrap.#sweep();
    new TabindexLoan("-1", FOCUS_TRAP_OWNER).reclaimWithin(document);
  }

  /**
   * Call from the controller's `disconnect()`, passing the controller. An active trap is
   * released at once without moving focus, as {@link deactivate} with `restoreFocus: false`
   * does. Once focus leaves the container, a definite detach reclaims its retained
   * `tabindex` immediately. An ambiguous move waits a microtask, or until the next
   * task for a permanent element in transit. {@link connect} cancels that wait.
   *
   * @param host - The controller: its `element` and `identifier` tell a detach from an
   *   in-page move.
   */
  disconnect(host: DetachGateHost): void {
    if (this.#activeState) this.deactivate({ restoreFocus: false });
    this.#gate.disconnected(host, () => this.#returnTabindexes());
  }

  /**
   * Re-reads `isolate` while active and applies the difference in place: the shared
   * background is brought in line with the traps' new state, so it is made `inert` when
   * this trap's isolation turned on and released when it turned off — only ever the
   * `inert` the traps applied. The recorded opener, the Escape layer, the place in the
   * trap stack and the scroll lock are left as they are. No-op while inactive or when
   * the option reads as it did.
   *
   * Focus moves only when isolating would strand it: an element in the background this
   * call just made `inert` loses focus to `<body>`, so focus goes where activation sends
   * it — the initial target, the first stop, the container. Focus already inside, on
   * `<body>`, or anywhere a release reaches stays where it is.
   */
  refreshIsolation(): void {
    if (!this.#activeState) return;
    const isolate = this.#flag(this.#options.isolate, true);
    if (isolate === this.#entry.isolated) return;
    this.#entry.isolated = isolate;
    const stranded = FocusTrap.#reconcileBackground(document);
    const active = deepActiveElement(document);
    if (stranded.some((element) => flatTreeContains(element, active))) this.#focusInitial();
  }

  /**
   * Moves the active trap onto the container its getter returns now, keeping its place in the
   * trap stack, the way back (the recorded opener, what was handed over and the trap it was
   * opened from), the Escape layer and the scroll lock. Releases the marked `inert` no active
   * trap holds, as {@link activate} does (a container cloned from background carries it),
   * brings the shared background in line with the new container, and takes back the `tabindex`
   * lent to the old one unless it holds focus; that loan stays until a later release or move of
   * the trap, or the controller's detach, finds focus elsewhere. Focus moves where activation sends it only when `Tab`
   * resolves to this trap, `autoFocus` is on and focus is outside the new container. No-op
   * while inactive. A new container in a place that is away calls `onDismiss` instead.
   */
  refreshContainer(): void {
    if (!this.#activeState || this.#dismissConcealed()) return;
    FocusTrap.#sweep();
    FocusTrap.#reconcileBackground(document);
    this.#returnTabindexes();
    if (this.#ownsTab()) this.#refocus();
  }

  /**
   * Closes the modals open inside `places`, which the controller is about to hide, and leaves
   * this trap alone; the controller reads its own state again afterwards.
   */
  dismissWithin(...places: (HTMLElement | null | undefined)[]): void {
    dismissWithin(places, this.#entry);
  }

  /**
   * Closes the controller through `onDismiss`, then releases the trap if it still holds a
   * container that is away: the controller gave no `onDismiss`, or is closing already and
   * reporting that, with the release still to come. Its focus goes back now, so the place can
   * move it out. A trap that `onDismiss` leaves on a container that is on screen stays.
   */
  #dismiss(): void {
    this.#options.onDismiss?.();
    if (this.#isAway) this.deactivate();
  }

  /** Closes the controller when its container is in a place that is away, and says whether it did. */
  #dismissConcealed(): boolean {
    if (!this.#isAway) return false;
    this.#dismiss();
    return true;
  }

  /** Whether the container is on the page, in a place that is hidden or on its way out. */
  get #isAway(): boolean {
    const container = this.#readContainer();
    return !!container?.isConnected && isConcealed(container, container, []);
  }

  /** Resolves a boolean-or-getter option, defaulting when it was not provided. */
  #flag(option: boolean | (() => boolean) | undefined, fallback: boolean): boolean {
    if (option === undefined) return fallback;
    return typeof option === "function" ? option() : option;
  }

  /**
   * Puts this trap on top of the document's stack; the first trap installs the `Tab` listener,
   * the morph listener and the listeners that track the starting point.
   */
  #joinStack(): void {
    const registry = FocusTrap.#registry(document);
    if (registry.stack.length === 0) {
      document.addEventListener("keydown", registry.onKeydown);
      document.addEventListener("turbo:morph", registry.onMorph);
      document.addEventListener("turbo:morph-element", registry.onMorph);
      document.addEventListener("pointerdown", registry.onPointerDown, {
        capture: true,
        passive: true,
      });
      document.addEventListener("focusin", registry.onFocusIn, { capture: true });
    }
    registry.stack.push(this.#entry);
  }

  /**
   * Takes this trap off the document's stack and returns the traps activated after it; the last
   * trap removes the listeners and forgets the starting point. A pass a morph scheduled before
   * then finds no trap and changes nothing.
   */
  #leaveStack(entry: TrapEntry): TrapEntry[] {
    const registry = FocusTrap.#registry(document);
    const index = registry.stack.indexOf(entry);
    const above = registry.stack.slice(index + 1);
    registry.stack.splice(index, 1);
    if (registry.stack.length === 0) {
      document.removeEventListener("keydown", registry.onKeydown);
      document.removeEventListener("turbo:morph", registry.onMorph);
      document.removeEventListener("turbo:morph-element", registry.onMorph);
      document.removeEventListener("pointerdown", registry.onPointerDown, { capture: true });
      document.removeEventListener("focusin", registry.onFocusIn, { capture: true });
      registry.start = null;
      registry.pressed = false;
    }
    return above;
  }

  /**
   * The most recently activated trap on the document's stack whose container holds `element`
   * in the flat tree.
   */
  static #trapHolding(element: HTMLElement | null): TrapEntry | null {
    for (const trap of [...FocusTrap.#registry(document).stack].reverse()) {
      const container = trap.container();
      if (container && flatTreeContains(container, element)) return trap;
    }
    return null;
  }

  /**
   * Ends this activation's way back: the opener and the shadow hosts around it, `fallbackFocus` and
   * what was handed over, in that order. Each trap in `above` opened from this one gets it behind
   * its own and is pointed at the trap this one was opened from, so the links only ever lead to
   * traps activated earlier. The released record is cleared before the fallback getter runs, so an
   * activation that getter or a focus listener starts keeps its own. A throwing getter still hands
   * the opener and inherited way back to the remaining children before its error propagates.
   */
  #handOver(entry: TrapEntry, openers: FocusOrigin[], above: TrapEntry[]): FocusOrigin[] {
    const wayBack = [...openers];
    const parent = entry.openedFrom;
    const handedBack = entry.handedBack;
    entry.openedFrom = null;
    entry.handedBack = [];
    try {
      const fallback = this.#options.fallbackFocus?.();
      if (fallback) wayBack.push(focusOrigin(fallback));
    } finally {
      wayBack.push(...handedBack);
      for (const trap of above) {
        if (trap.openedFrom !== entry) continue;
        trap.handedBack = [...trap.handedBack, ...wayBack];
        trap.openedFrom = parent;
      }
    }
    return wayBack;
  }

  /**
   * Moves focus back after a release, unless focus sits in a trap of `above` that takes `Tab`
   * (focus inside this trap's own container counts only for a trap nested inside it): to the
   * first place of `wayBack` that {@link focusFirst} can focus. If an opener belonged
   * to a trap whose container is unavailable, its return targets can supply a destination.
   * With none, gives focus to the trap that takes `Tab` now unless its `autoFocus` is off or
   * focus is already inside it. While focus is still nowhere, or in this trap's container, a way
   * back into a frame that is loading waits for the load. A focus listener that activates this
   * trap again ends it.
   */
  #restore(wayBack: FocusOrigin[], above: TrapEntry[], parent: TrapEntry | null): void {
    const active = deepActiveElement(document);
    const released = this.#readContainer();
    const holds = (trap: TrapEntry): boolean => {
      const container = trap.container();
      if (!container || !FocusTrap.#takesTab(trap) || !flatTreeContains(container, active)) {
        return false;
      }
      return (
        !released || !flatTreeContains(released, active) || flatTreeContains(released, container)
      );
    };
    if (above.some(holds)) return;
    const candidates = FocusTrap.#returnCandidates(wayBack, parent);
    if (focusFirst(candidates, {}, () => this.#activeState)) return;
    FocusTrap.#tabOwner(FocusTrap.#registry(document).stack)?.refocus();
    if (isFocusLost(released)) depositFocus(wayBack);
  }

  /** Yields the opener path of this activation without consuming or transferring it. */
  *#activeReturnTargets(entry: TrapEntry): Iterable<FocusOrigin> {
    if (!this.#activeState || this.#entry !== entry) return;
    yield* this.#openers;
    const fallback = this.#options.fallbackFocus?.();
    if (fallback) yield focusOrigin(fallback);
    yield* entry.handedBack;
  }

  /** Falls back through still-active traps that have no available focus container. */
  static *#returnCandidates(
    wayBack: FocusOrigin[],
    parent: TrapEntry | null,
  ): Iterable<FocusOrigin> {
    yield* wayBack;
    for (let entry = parent; entry && !FocusTrap.#takesTab(entry); entry = entry.openedFrom) {
      yield* entry.returnTargets();
    }
  }

  /** Focuses where activation does, unless `autoFocus` is off or focus is already inside. */
  #refocus(): void {
    if (!this.#flag(this.#options.autoFocus, true)) return;
    settleMorphFocus();
    if (flatTreeContains(this.#getContainer(), deepActiveElement(document))) return;
    this.#focusInitial();
  }

  /** Lends `container` `tabindex="-1"` so it can take focus; no-op when it carries a `tabindex`. */
  #lendTabindex(container: HTMLElement): void {
    const loan = this.#tabindexLoans.get(container) ?? new TabindexLoan("-1", FOCUS_TRAP_OWNER);
    loan.lend(container);
    this.#tabindexLoans.set(container, loan);
  }

  /**
   * Takes back each lent `tabindex` except the one on the element that holds focus: removing
   * it there drops focus to `<body>`, and that element can be where the next trap returns
   * focus to. That loan stays until a later release or move of this trap, or the controller's
   * detach, finds focus elsewhere.
   */
  #returnTabindexes(): void {
    const focused = deepActiveElement(document);
    for (const [element, loan] of [...this.#tabindexLoans]) {
      if (element === focused) continue;
      // A tabindex removal can synchronously reactivate the trap and lend a fresh loan.
      this.#tabindexLoans.delete(element);
      loan.returnAll();
    }
  }

  /**
   * Locks the `body`'s scroll for this trap. A lock on a `body` that carries no saved
   * `overflow` saves its inline one on it: the first lock does, and so does a lock taken
   * after a Turbo morph dropped the saved value along with the locked style, while a lock
   * taken over another one does not save the locked value as the page's own.
   */
  #lockScroll(): void {
    const registry = FocusTrap.#registry(document);
    const body = document.body;
    if (!body.hasAttribute(OVERFLOW_MARK)) body.setAttribute(OVERFLOW_MARK, body.style.overflow);
    registry.scrollLocks.add(this.#entry);
    this.#entry.lockedBody = body;
    body.style.overflow = "hidden";
  }

  /**
   * Releases this trap's scroll lock, if it holds one. The last lock on the `body` it locked,
   * released in whatever order, gives that `body` its saved `overflow` back, while the `body`
   * still carries it.
   */
  #unlockScroll(entry: TrapEntry): void {
    const registry = FocusTrap.#registry(document);
    const body = entry.lockedBody;
    entry.lockedBody = null;
    if (!registry.scrollLocks.delete(entry) || !body) return;
    if (!FocusTrap.#isLocked(registry, body)) FocusTrap.#unlock(body);
  }

  /** Whether an active trap holds a scroll lock on `body`. */
  static #isLocked(registry: TrapRegistry, body: HTMLElement): boolean {
    return [...registry.scrollLocks].some((trap) => trap.lockedBody === body);
  }

  /** Gives `body` the `overflow` its mark saved and drops the mark; no mark, no change. */
  static #unlock(body: HTMLElement): void {
    const saved = body.getAttribute(OVERFLOW_MARK);
    if (saved === null) return;
    body.removeAttribute(OVERFLOW_MARK);
    body.style.overflow = saved;
  }

  /**
   * Releases the marked side effects no active trap holds: the `inert` of each marked
   * element the traps do not track, and the scroll lock of a marked `body` no trap locked.
   */
  static #sweep(): void {
    const registry = FocusTrap.#registry(document);
    for (const element of queryOpenDescendants<HTMLElement>(document, `[${INERT_MARK}]`)) {
      if (registry.inerted.has(element)) continue;
      element.removeAttribute(INERT_MARK);
      registry.inert.return(element);
    }
    if (!FocusTrap.#isLocked(registry, document.body)) FocusTrap.#unlock(document.body);
  }

  /** The document's trap registry, created on first use. */
  static #registry(ownerDocument: Document): TrapRegistry {
    const existing = trapRegistries.get(ownerDocument);
    if (existing) return existing;
    const morphs = new MicrotaskCoalescer(() => FocusTrap.#reapply(registry));
    morphs.activate();
    const registry: TrapRegistry = {
      stack: [],
      onKeydown: (event) => FocusTrap.#resolveTab(registry.stack, event),
      onMorph: () => morphs.schedule(),
      onPointerDown: (event) => FocusTrap.#recordPress(registry, event),
      onFocusIn: (event) => FocusTrap.#recordFocus(registry, event),
      inerted: new Set(),
      // @stimeoFollowsServer Every trap of the document shares it, whichever component opened one.
      // The active traps write it again once a morph is over.
      inert: new AttributeLease<HTMLElement>("inert", null, { owner: FOCUS_TRAP_OWNER }),
      scrollLocks: new Set(),
      start: null,
      pressed: false,
    };
    trapRegistries.set(ownerDocument, registry);
    return registry;
  }

  /**
   * Puts back what a Turbo morph took from the active traps, which keeps only the attributes
   * the server sent: the background's `inert` and marks, and a locked `body`'s `overflow`
   * with its saved value, saving the `overflow` the morph left.
   */
  static #reapply(registry: TrapRegistry): void {
    FocusTrap.#reconcileBackground(document);
    const body = document.body;
    if (!FocusTrap.#isLocked(registry, body)) return;
    if (!body.hasAttribute(OVERFLOW_MARK)) body.setAttribute(OVERFLOW_MARK, body.style.overflow);
    body.style.overflow = "hidden";
  }

  /**
   * Brings the document's background `inert` in line with its stack of active traps, as
   * `#backgroundOf` computes it: an element the traps made `inert` that is no longer
   * background is released, and background the traps do not hold with their mark is made
   * `inert`, marked and tracked. A Turbo morph keeps only the attributes the server sent,
   * taking the mark with the `inert`. A tracked element left without the mark stays the
   * traps', and their hold keeps its place among the other owners' holds on its `inert`: it
   * is marked and made `inert` again where it is still background, and released where it is
   * not, to the `inert` the server sent if it sent one. Returns the elements this call made
   * `inert`.
   */
  static #reconcileBackground(ownerDocument: Document): HTMLElement[] {
    const registry = FocusTrap.#registry(ownerDocument);
    const background = FocusTrap.#backgroundOf(registry);
    for (const element of registry.inerted) {
      if (background.has(element)) continue;
      element.removeAttribute(INERT_MARK);
      registry.inert.return(element);
      registry.inerted.delete(element);
    }
    const added: HTMLElement[] = [];
    for (const element of background) {
      if (registry.inerted.has(element) && element.hasAttribute(INERT_MARK)) continue;
      element.setAttribute(INERT_MARK, "");
      registry.inert.write(element, "");
      registry.inerted.add(element);
      added.push(element);
    }
    return added;
  }

  /**
   * Whether `element` is `inert` by its author's own value: `inert` with no lease on it, or
   * with one that says its author wrote the attribute.
   */
  static #inertByAuthor(element: HTMLElement): boolean {
    return element.inert && leasedAuthorValue(element, "inert") !== null;
  }

  /**
   * The elements the stack wants `inert`. Without an isolating trap, none. Otherwise the shape of
   * the most recently activated isolating trap: its container and the container's ancestors below
   * `body` are kept, and every other child of their parents is background, all in the flat tree.
   * Only that trap's dismissal backdrop among those siblings is exempt. A later trap opening
   * another branch does not extend the exemption to a backdrop buried in that branch.
   * Scanning only `body`'s children would miss the branch a container sits in, and a nested
   * container is the ordinary case. A trap activated after it that sits in that background is
   * carved out of it the same way, down its own branch; one inside the kept part adds nothing, so a
   * trap that does not isolate never makes more of the page `inert`. An element its author made
   * `inert` before the traps did is left out, so it is neither tracked, lifted nor released; one
   * that is `inert` only through another owner's lease is background like any other.
   * A trap whose container cannot be read counts as neither isolating nor kept.
   */
  static #backgroundOf(registry: TrapRegistry): Set<HTMLElement> {
    const containers = registry.stack.map((trap) => trap.container());
    let top = -1;
    registry.stack.forEach((trap, index) => {
      if (trap.isolated && containers[index]) top = index;
    });
    const background = new Set<HTMLElement>();
    if (top < 0) return background;
    const kept = new Set<Element>();
    let backdrop: HTMLElement | null | undefined;
    try {
      backdrop = registry.stack[top]?.backdrop?.();
    } catch {
      backdrop = null;
    }
    const keep = (path: Element[]): void => {
      for (const node of path) {
        kept.add(node);
        background.delete(node as HTMLElement);
      }
      for (const node of path) {
        const parent = flatTreeParent(node);
        for (const sibling of parent ? flatTreeChildren(parent) : []) {
          if (!(sibling instanceof HTMLElement) || kept.has(sibling)) continue;
          if (FocusTrap.#inertByAuthor(sibling) && !registry.inerted.has(sibling)) continue;
          background.add(sibling);
        }
      }
    };
    containers.slice(top).forEach((container, index) => {
      const path: Element[] = [];
      for (
        let node: Element | null = container;
        node && node !== document.body && !kept.has(node);
      ) {
        path.push(node);
        node = flatTreeParent(node);
      }
      if (index === 0 || path.some((node) => background.has(node as HTMLElement))) keep(path);
      if (index === 0 && backdrop && background.delete(backdrop)) kept.add(backdrop);
    });
    return background;
  }

  /**
   * The container, or `null` when the getter throws (a controller whose target has left
   * the page). The shared stack reads every trap's container; one that cannot be read
   * must not break `Tab` or the background for the others.
   */
  #readContainer(): HTMLElement | null {
    try {
      return this.#getContainer();
    } catch {
      return null;
    }
  }

  /**
   * Hands a keydown to the trap that takes it. The shared listener runs in the document
   * bubble phase, after element-level handlers, so a `Tab` an inner widget consumed is
   * left to that widget.
   */
  static #resolveTab(stack: TrapEntry[], event: KeyboardEvent): void {
    if (event.key !== "Tab" || event.defaultPrevented) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey) return;
    const owner = FocusTrap.#tabOwner(stack);
    if (!owner) return;
    event.preventDefault();
    owner.moveFocus(event.shiftKey);
  }

  /** The most recently activated trap whose container can take `Tab`, or `null`. */
  static #tabOwner(stack: TrapEntry[]): TrapEntry | null {
    for (const trap of [...stack].reverse()) {
      if (FocusTrap.#takesTab(trap)) return trap;
    }
    return null;
  }

  /**
   * Whether the trap's container can be read, is connected and is rendered (no `hidden` on it
   * or on a flat-tree ancestor), so the trap can take `Tab`.
   */
  static #takesTab(trap: TrapEntry): boolean {
    const container = trap.container();
    if (!container) return false;
    return (
      container.isConnected &&
      !closestInFlatTree(container, "[hidden]") &&
      isRenderedForFocus(container)
    );
  }

  /** Whether this trap is the one its document's `Tab` resolves to. */
  #ownsTab(): boolean {
    return FocusTrap.#tabOwner(FocusTrap.#registry(document).stack) === this.#entry;
  }

  /**
   * Gives the engine a focusable ancestor for text and blank space inside a modal.
   * A touch can yield compatibility mouse events only on interactive surfaces in some engines.
   * Outside, redirecting the press suppresses the default focus move but keeps the click
   * available to a dismissal backdrop.
   */
  #focusOnPress(event: PointerEvent): void {
    if (event.defaultPrevented || !this.#entry.isolated || !this.#ownsTab()) return;
    const container = this.#getContainer();
    this.#lendTabindex(container);
    if (event.composedPath().includes(container)) return;
    event.preventDefault();
    container.focus({ preventScroll: true });
  }

  /**
   * Focuses the next stop from where the move starts (the previous one when `backward`),
   * wrapping at the ends; {@link FocusTrap.#start} says where that is. The stops are checked before focusing, and a `focus()` that
   * still leaves focus where it was (an engine without `checkVisibility` cannot see a
   * stop hidden by CSS) moves on to the following stop, each stop tried at most once.
   * Focus and blur listeners run inside `focus()` and can release this trap or activate
   * another one, so every attempt first checks that this trap still owns `Tab`. A
   * listener that sends focus elsewhere is left to do so.
   */
  #moveFocus(backward: boolean): void {
    const from = FocusTrap.#start();
    for (const stop of sequentialTabStops(this.#getContainer(), from, backward)) {
      if (!this.#ownsTab()) return;
      const before = deepActiveElement(document);
      stop.focus();
      const after = deepActiveElement(document);
      if (after === before) continue;
      if (after === stop) FocusTrap.#selectOnEntry(stop);
      return;
    }
  }

  /**
   * Where a move starts, as the engine's sequential focus navigation starting point does. A
   * stop holding focus starts the move, as does any other element holding focus, unless it is
   * not a stop and holds the recorded point (a container or region with `tabindex="-1"` a press
   * inside it focused): then the point does. With nothing holding focus (`<body>`), the
   * recorded point does: the position the last press hit, or the place of the last element
   * that took focus, even when that element has since left or been hidden. A point outside the
   * trap's container moves as focus outside it does, to the first or last stop.
   */
  static #start(): Element | Range | null {
    const active = deepActiveElement(document);
    const start = FocusTrap.#registry(document).start;
    if (active && active !== document.body) {
      const at = start ? elementHoldingPosition(start.startContainer, start.startOffset) : null;
      const pointInside =
        !(active instanceof HTMLElement && isTabStop(active)) && flatTreeContains(active, at);
      return pointInside ? start : active;
    }
    return start ?? active;
  }

  /**
   * Records where a pointer press hit as the starting point: the caret position under the
   * pointer when the engine reports one inside the pressed element that is a position in the
   * tree, or else the start of that element (a caret in a text field's value is a place in the
   * value, not in the tree). Every button and pointer type counts, cancelled presses included.
   */
  static #recordPress(registry: TrapRegistry, event: PointerEvent): void {
    const path = event.composedPath();
    const target = path[0] as Node;
    const owner = target.ownerDocument ?? document;
    const roots = path.filter((node): node is ShadowRoot => node instanceof ShadowRoot);
    const caret = FocusTrap.#caretAt(owner, event.clientX, event.clientY, roots);
    const range = owner.createRange();
    const fits =
      caret !== null &&
      target.contains(caret.node) &&
      caret.offset <=
        (caret.node instanceof CharacterData ? caret.node.length : caret.node.childNodes.length);
    if (fits) range.setStart(caret.node, caret.offset);
    else range.setStart(target, 0);
    range.collapse(true);
    registry.start = range;
    registry.pressed = true;
  }

  /**
   * Records the element that took focus as the starting point, as a range around it, unless it
   * is not a stop and holds the point the press that focused it left: that point stays.
   */
  static #recordFocus(registry: TrapRegistry, event: FocusEvent): void {
    const target = event.composedPath()[0] as Element;
    const point = registry.pressed ? registry.start : null;
    const at = point ? elementHoldingPosition(point.startContainer, point.startOffset) : null;
    const keep =
      !(target instanceof HTMLElement && isTabStop(target)) && flatTreeContains(target, at);
    registry.pressed = false;
    if (keep) return;
    const range = target.ownerDocument.createRange();
    range.selectNode(target);
    registry.start = range;
  }

  /**
   * The caret position the engine reports at (`x`, `y`), looking into the open shadow roots
   * `roots`, or `null` when the engine reports none.
   */
  static #caretAt(
    owner: Document,
    x: number,
    y: number,
    roots: ShadowRoot[],
  ): { node: Node; offset: number } | null {
    if (typeof owner.caretPositionFromPoint === "function") {
      const position = owner.caretPositionFromPoint(x, y, { shadowRoots: roots });
      return position ? { node: position.offsetNode, offset: position.offset } : null;
    }
    const legacy = owner as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    if (typeof legacy.caretRangeFromPoint === "function") {
      const range = legacy.caretRangeFromPoint(x, y);
      return range ? { node: range.startContainer, offset: range.startOffset } : null;
    }
    return null;
  }

  /** Selects the text of an input that focus moved into, as the engine's own `Tab` does. */
  static #selectOnEntry(stop: TabStopElement): void {
    if (stop instanceof HTMLInputElement && FocusTrap.#TEXT_ENTRY_TYPES.has(stop.type)) {
      stop.select();
    }
  }

  /** Moves focus to the initial target, the first stop of the trap's order, or the container. */
  #focusInitial(): void {
    const container = this.#readContainer();
    if (!container) return;
    const preferred = this.#options.initialFocus?.();
    if (preferred) {
      preferred.focus();
      return;
    }
    const [first] = sequentialTabStops(container);
    if (first) {
      first.focus();
      return;
    }
    this.#lendTabindex(container);
    container.focus();
  }
}
