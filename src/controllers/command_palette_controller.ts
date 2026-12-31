import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { syncActiveOption } from "../utils/active_option";
import { hasModifierChord, isReservedArrowChord } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { CompositionTracker } from "../utils/composition_tracker";
import { DetachGate } from "../utils/detach_gate";
import { FocusTrap } from "../utils/focus_trap";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { ListenerSet } from "../utils/listener_set";
import { LivedMark } from "../utils/lived_mark";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { isConcealed, leavePlaces, retreatFocus, vacate } from "../utils/retreat_focus";
import { ShownItem } from "../utils/shown_item";
import type { StateReason } from "../utils/state_reason";
import { SurfaceLease } from "../utils/surface_lease";

/**
 * Headless, highly accessible Command Palette behavior.
 *
 * Markup contract (identifier: `stimeo--command-palette`):
 *   <div data-controller="stimeo--command-palette"
 *        data-stimeo--command-palette-hotkey-value="mod+k">
 *     <div id="cmdk" data-stimeo--command-palette-target="dialog" role="dialog"
 *          aria-modal="true" aria-label="Command palette"
 *          data-action="click->stimeo--command-palette#closeOnBackdrop" hidden>
 *       <input data-stimeo--command-palette-target="input" role="combobox"
 *              aria-expanded="false" aria-controls="cmdk-list"
 *              aria-autocomplete="list" aria-label="Search commands" autocomplete="off"
 *              data-action="input->stimeo--command-palette#filter
 *                           keydown->stimeo--command-palette#onKeydown" />
 *       <ul id="cmdk-list" data-stimeo--command-palette-target="list" role="listbox">
 *         <li id="cmd-new" role="option" data-stimeo--command-palette-target="option"
 *             data-action="click->stimeo--command-palette#select">New…</li>
 *         <li id="cmd-heading" role="option" data-stimeo--command-palette-target="option"
 *             data-disabled="true">Disabled command (shown but not selectable)</li>
 *       </ul>
 *       <p data-stimeo--command-palette-target="empty" hidden>No commands</p>
 *     </div>
 *   </div>
 *
 * Implements a composite **Dialog (Modal)** + **Combobox** (Listbox options) pattern.
 * A customizable global hotkey (Command/Ctrl + K) toggles it, focus is trapped
 * within the dialog, virtual focus roves via `aria-activedescendant`, and filtering
 * is performed in memory.
 *
 * `select` dispatches `{ value: string, option: HTMLElement, reason: StateReason }`.
 *
 * @remarks
 * Behavior only. The combobox concerns (filtering, virtual focus, selection) live
 * here; the modal lifecycle — focus trap, scroll lock, background `inert`, focus
 * restore, and teardown reversal — is delegated to the shared `FocusTrap`
 * primitive. `Escape` closes and `Tab`/`Shift+Tab` cycle focus regardless of which
 * element inside the dialog holds focus (input, close button, …), because the trap
 * listens at the document level. IME composition is tracked from start to end:
 * intermediate input does not filter, and conversion-confirming keys never select a
 * command. Styling, transitions, and the actual command handlers remain the
 * consumer's.
 *
 * A Turbo morph leaves an open palette open, with its query's matches and its active option, also
 * where it moves the element of the controller on the page, while the dialog stands for the same
 * item: it has the same `id` (or `data-value`), or neither before nor after and the same words,
 * links and values of the server's. The palette follows the server where that renders it open (no
 * `hidden`, or an `open` Value of `true`) after closed or the reverse, and starts over as on a page
 * load where the morph brings another item. A dialog put in its place without a morph is told the
 * same way, and one of another item starts closed.
 */
export class CommandPaletteController extends Controller<HTMLElement> {
  static readonly #ORIGINAL_ARIA_DISABLED = "data-command-palette-original-aria-disabled";
  static readonly #ABSENT_ARIA_DISABLED = "absent";

  static override targets = ["dialog", "input", "list", "option", "empty"];
  static override values = {
    hotkey: { type: String, default: "mod+k" },
    open: { type: Boolean, default: false },
  };
  static actions = [
    "close",
    "closeOnBackdrop",
    "filter",
    "onKeydown",
    "open",
    "select",
    "toggle",
  ] as const;
  static events = ["select"] as const;

  declare readonly dialogTarget: HTMLElement;
  declare readonly dialogTargets: HTMLElement[];
  declare readonly inputTarget: HTMLInputElement;
  declare readonly inputTargets: HTMLInputElement[];
  declare readonly listTarget: HTMLElement;
  declare readonly optionTargets: HTMLElement[];
  declare readonly emptyTargets: HTMLElement[];

  declare readonly hasInputTarget: boolean;
  declare readonly hasListTarget: boolean;

  declare hotkeyValue: string;
  declare openValue: boolean;

  /** Stable ID of the active option; the live target is resolved before every use. */
  #activeId: string | null = null;
  /** Visible/selectable target ID order captured for removal fallback. */
  #activeOrder: string[] = [];
  #connected = false;
  /**
   * Marks the element at each connection and tells a new instance on a copy of the page Turbo
   * restores from its cache from a fresh render and from a reconnect of this instance.
   */
  readonly #lived = new LivedMark(this.identifier);
  /** The dialog the open state is written to, and the earlier ones not given back yet. */
  readonly #dialogs = new HeldTarget(
    this,
    "dialog",
    () => this.dialogTargets,
    (dialog) => this.#hidden.return(dialog),
  );
  /** The input that carries the combobox state, and the earlier ones not given back yet. */
  readonly #inputs = new HeldTarget(
    this,
    "input",
    () => this.inputTargets,
    (input) => {
      this.#expanded.return(input);
      this.#activeDescendant.return(input);
    },
  );
  /** The region that shows the empty state, and the earlier ones not given back yet. */
  readonly #empties = new HeldTarget(
    this,
    "empty",
    () => this.emptyTargets,
    (empty) => this.#emptyHidden.return(empty),
  );
  /** The logical state, including while the dialog is temporarily absent. */
  #openState = false;
  /** A newly opened palette seeds its active option once there is a dialog. */
  #seedOnDialogArrival = false;
  /**
   * Borrows `hidden` on the dialog and the empty region, to give back when one stops
   * being a target.
   */
  readonly #hidden = new SurfaceLease(this, (dialog) => vacate(this.#trap, null, dialog));
  /** Borrows `hidden` on each empty region, for the same return. */
  readonly #emptyHidden = new SurfaceLease(this, (empty) =>
    retreatFocus(empty, this.#inputs.current),
  );
  /** Borrows `hidden` on options excluded by the query. */
  readonly #optionHidden = new AttributeLease<HTMLElement>("hidden", this);
  /** Borrows active ARIA until an option leaves this scope. */
  readonly #optionSelected = new AttributeLease<HTMLElement>("aria-selected", this);
  /** Options already initialized in this instance, including retained targets on reconnect. */
  readonly #knownOptions = new WeakSet<HTMLElement>();
  /** Borrows `aria-disabled` while an option declares `data-disabled`. */
  readonly #optionDisabled = new AttributeLease<HTMLElement>("aria-disabled", this);
  /** The options, each with the attributes borrowed on it. */
  readonly #options = new HeldTargets(
    this,
    "option",
    () => this.optionTargets,
    (option) => this.#returnOption(option),
  );
  /** The query the options were filtered by last, which an option that arrives is held against. */
  #query = "";
  /** Borrows `aria-expanded` on the input, to give back when an element stops being the input. */
  readonly #expanded = new AttributeLease<HTMLElement>("aria-expanded", this);
  /** Borrows `aria-activedescendant` on the input, for the same return. */
  readonly #activeDescendant = new AttributeLease<HTMLElement>("aria-activedescendant", this);
  /** Borrows the `open` Value, which follows the state, on the element. */
  readonly #openLease = new AttributeLease<HTMLElement>(`data-${this.identifier}-open-value`, this);
  /** One pass per batch of target callbacks: `aria-expanded`, then the active option. */
  readonly #reconcile = new MicrotaskCoalescer(() => {
    this.#reflectExpanded();
    this.#reconcileActive();
  });

  /** Settles once on what a Turbo morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle());
  /** Starts the palette over once Turbo made another item of its dialog. */
  readonly #item = new ShownItem(this.#dialogs, (isReplaced) =>
    this.#follow(!isReplaced && this.#dialogs.current !== null && this.#readDeclared()),
  );
  /** Tells a move of the element within the page from its detach. */
  readonly #gate = new DetachGate();
  /** The state the server declared last: whether it renders the palette open. */
  #declared = false;

  /** Owns IME lifecycle state; confirmed text re-filters an open palette once. */
  readonly #composition = new CompositionTracker({
    onEnd: () => {
      if (this.#isOpen) this.filter();
    },
  });

  /**
   * Owns the modal side effects (focus trap, scroll lock, background `inert`, focus
   * restore). Escape closes, and so does the place that holds the palette when it goes; focus on open goes to the first input inside the dialog the
   * trap is taken on, and is restored to whatever opened the palette on close.
   */
  readonly #trap = new FocusTrap(() => this.#container(), {
    onDismiss: () => this.close(),
    onEscape: () => this.close(),
    initialFocus: () => {
      const dialog = this.#container();
      const inputs = [...this.inputTargets, this.#inputs.current];
      return inputs.find((input) => dialog.contains(input)) ?? null;
    },
  });

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  /**
   * Initializes the global hotkey handler and establishes the initial open state.
   *
   * A dialog the server renders without `hidden` opens, and so does an `open` Value of
   * `true`, which only seeds that first render. A reconnect of this instance (an in-page
   * move, a permanent element carried to the next page) keeps an open palette open, its
   * query and active option included, with the `FocusTrap` it holds after a move within the
   * page and one it takes again otherwise. A copy of the page
   * Turbo restores from its cache comes back closed, whatever opened the palette — the
   * server's markup, the `open` Value or the user — and the `open` Value is written
   * `false`: every connection leaves `data-<identifier>-lived` on the element, a copy
   * carries it, and a new instance that finds it is on such a copy. Otherwise the baseline
   * is normalized closed first, so {@link CommandPaletteController.open | open} runs its
   * full setup.
   */
  override connect(): void {
    const isMoved = this.#gate.pending;
    this.#gate.cancel();
    this.#connected = true;
    this.#options.connect();
    const connection = this.#lived.connect(this.element);
    this.#trap.connect();
    this.#listeners.add(document, "keydown", this.#onGlobalKeydown);
    if (this.hasInputTarget) this.#composition.observe(this.inputTarget);
    this.#syncOptionSemantics();
    for (const held of [this.#item, this.#inputs, this.#empties]) held.connect();
    const dialog = this.#dialogs.current;
    this.#openState = dialog && !isMoved ? !dialog.hidden : this.#openState;
    if (connection === "reconnect" && this.#isOpen) {
      this.#reconcileActive();
      if (!this.#trap.active) this.#trap.activate();
    } else {
      const shouldOpen = connection !== "restored" && (this.#isOpen || this.openValue);
      this.#clearDialog();
      if (this.#connected) {
        this.#resetToClosedState();
        if (shouldOpen) this.#open();
      }
    }
    // A listener of a modal closed there, or of a focus move, can turn the controller off.
    if (!this.#connected) return;
    this.#reconcile.activate();
    this.#morphs.observe(this.element);
    if (isMoved) {
      this.#settle();
      // In content of the page that is away this closes the palette.
      this.#item.whenSame(() => this.#trap.refreshContainer());
    } else {
      this.#item.observe(this.element);
      this.#declared = this.#readDeclared();
    }
  }

  /** Whether the server renders the palette open: on the dialog, or by the `open` Value. */
  #readDeclared(): boolean {
    const dialog = this.#dialogs.current;
    if (!dialog) return this.#declared;
    return this.#hidden.served(dialog) === null || this.#openLease.served(this.element) === "true";
  }

  /**
   * Settles on what a Turbo morph brought: the state the server declares where that is another
   * than before, and the one the palette has otherwise.
   */
  #settle(): void {
    const before = this.#declared;
    this.#declared = this.#readDeclared();
    if (this.#declared === before) this.#repair();
    else this.#follow(this.#declared);
  }

  /** Moves the palette to `open` for the server. */
  #follow(open: boolean): void {
    this.#declared = this.#readDeclared();
    if (open) this.#open();
    else this.#close(true);
    this.#repair();
    this.#trap.refreshContainer();
  }

  /** Judges what the page changed in this task before an action moves the state. */
  #settleNow(): void {
    if (this.#morphs.pending) this.#settle();
    this.#adoptDialog();
    this.#item.settle();
    // Whatever moved it last, the state is now the current dialog's, or the next one's to come.
    this.#dialogs.renew();
  }

  /**
   * Tears down the global hotkey listener and reverts the modal side effects, which go on where
   * the element only moves within the page. The open
   * state stays on the element: an in-page move reconnects this instance onto it, and a
   * restored copy of the page is closed by the instance that connects to it.
   */
  override disconnect(): void {
    this.#connected = false;
    this.#lived.disconnect();
    this.#morphs.disconnect();
    this.#reconcile.cancel();
    this.#listeners.dispose();
    this.#composition.disconnect();
    // An element Turbo carries to the next page leaves the document on the way.
    if (this.element.isConnected) this.#gate.disconnected(this, () => this.#end());
    else this.#end();
  }

  /** Reverts the modal side effects with the connection, without moving focus. */
  #end(): void {
    this.#item.disconnect();
    this.#trap.disconnect(this);
    // The identifier has left an element that stays on the page.
    if (this.element.isConnected && !this.scope.containsElement(this.element)) {
      this.#openLease.return(this.element);
    }
  }

  /** Adopts any preserved disabled baseline and initializes the option's semantics. */
  optionTargetConnected(option: HTMLElement): void {
    const original = option.getAttribute(CommandPaletteController.#ORIGINAL_ARIA_DISABLED);
    if (original !== null) {
      option.removeAttribute(CommandPaletteController.#ORIGINAL_ARIA_DISABLED);
      if (option.getAttribute("aria-disabled") === "true") {
        if (original === CommandPaletteController.#ABSENT_ARIA_DISABLED) {
          option.removeAttribute("aria-disabled");
        } else {
          option.setAttribute("aria-disabled", original);
        }
      }
    }
    this.#syncOptionSemanticsFor(option);
    if (!this.#knownOptions.has(option)) {
      this.#knownOptions.add(option);
      syncActiveOption([option], null, this.#optionSelected);
      option.removeAttribute("data-active");
    }
    if (this.#isOpen) this.#filterOption(option);
    this.#queueOptionReconciliation();
  }

  /** Returns borrowed attributes, clears the option's active state, and reconciles. */
  optionTargetDisconnected(option: HTMLElement): void {
    this.#options.depart(option);
    if (this.#connected) this.#queueOptionReconciliation();
  }

  /** Returns the borrowed attributes and removes the active styling hook. */
  #returnOption(option: HTMLElement): void {
    this.#knownOptions.delete(option);
    this.#optionHidden.return(option);
    this.#optionDisabled.return(option);
    this.#optionSelected.return(option);
    option.removeAttribute("data-active");
  }

  /** Tracks an input added initially or after connect without extra consumer actions. */
  inputTargetConnected(input: HTMLInputElement): void {
    this.#composition.observe(input);
    if (this.#connected) this.#queueOptionReconciliation();
  }

  /**
   * Removes composition listeners, gives an input that no longer resolves as one back its
   * `aria-expanded` and `aria-activedescendant` — after `disconnect()` too, since dropping
   * the identifier leaves the element on the page — and reconciles the input that stays.
   */
  inputTargetDisconnected(input: HTMLInputElement): void {
    this.#composition.unobserve(input);
    this.#inputs.depart(input);
    this.#queueOptionReconciliation();
  }

  /** Applies the open state to a dialog that arrives after connect in front of the others. */
  dialogTargetConnected(): void {
    if (this.#connected) this.#adoptDialog();
  }

  /**
   * Gives a dialog that no longer resolves as the target its own `hidden` back — after
   * `disconnect()` too, since dropping the identifier leaves the element on the page — and,
   * while connected, applies the open state to the dialog left.
   */
  dialogTargetDisconnected(dialog: HTMLElement): void {
    this.#dialogs.depart(dialog);
    if (this.#connected) this.#adoptDialog();
  }

  /** Reflects the empty state onto a region that arrives after connect. */
  emptyTargetConnected(): void {
    this.#queueOptionReconciliation();
  }

  /**
   * Gives a region that no longer resolves as the target its own `hidden` back, after
   * `disconnect()` too, and reflects the empty state onto the region left.
   */
  emptyTargetDisconnected(empty: HTMLElement): void {
    this.#empties.depart(empty);
    this.#queueOptionReconciliation();
  }

  /** Toggles the open state of the command palette. */
  toggle(): void {
    if (this.#connected) this.#settleNow();
    if (this.#isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  /**
   * Opens the palette, traps focus, and shifts focus to the input. In content of the page that
   * is hidden or on its way out it stays closed.
   */
  open(): void {
    if (this.#connected) this.#settleNow();
    this.#open();
  }

  /** Opens the palette with an empty query, unless it is open or its place is concealed. */
  #open(): void {
    this.#adoptDialog();
    if (!this.#connected || this.#isOpen) return;
    if (isConcealed(this.element, this.#dialogs.current)) return;
    this.#openState = true;
    this.#reflectDialog();
    this.#openLease.write(this.element, "true");
    this.#reflectExpanded();
    this.#seedOnDialogArrival = this.#dialogs.current === null;
    if (!this.#seedOnDialogArrival) this.#resetFilter();
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    this.#trap.activate();
  }

  /** Closes the palette and restores focus back to the opener. */
  close(): void {
    this.#close(true);
  }

  /**
   * Applies the open state to the dialog that is now first, when that dialog changed. An
   * open palette moves its modal trap onto it, keeping the trap's place among the page's
   * modals and the opener focus returns to; focus moves inside unless it is already there or
   * a modal opened over this one takes `Tab`. During an absence the open state, stack
   * position and way back remain available for Escape or a successor.
   */
  #adoptDialog(): void {
    if (!this.#item.take()) return;
    this.#trap.dismissWithin(...this.#dialogs.earlier);
    if (!this.#openState) this.#clearDialog();
    this.#reflectDialog();
    // What a morph rendered is judged against the state declared before it.
    if (!this.#item.pending) this.#declared = this.#readDeclared();
    if (this.#dialogs.current && this.#seedOnDialogArrival) {
      this.#seedOnDialogArrival = false;
      this.#resetFilter();
    }
    this.#item.whenSame(() => this.#trap.refreshContainer());
  }

  /**
   * Closes the modals open inside the current dialog, about to be hidden, and moves focus out
   * of it: to the nearest control of the page.
   */
  #clearDialog(): void {
    vacate(this.#trap, null, this.#dialogs.current);
  }

  /** The dialog the trap is taken on; throws while there is none, which the trap reads as absence. */
  #container(): HTMLElement {
    return this.#dialogs.current ?? this.dialogTarget;
  }

  /** Shows the dialog while open and hides it otherwise, and hides an earlier one still held. */
  #reflectDialog(): void {
    this.#dialogs.each((dialog, isCurrent) =>
      this.#hidden.write(dialog, isCurrent && this.#openState ? null : ""),
    );
  }

  /** The input whose query and combobox attributes count, resolved now. */
  #resolveInput(): HTMLInputElement | null {
    return this.#inputs.resolve();
  }

  /** Writes `aria-expanded` on the input; an earlier one still held reads as closed. */
  #reflectExpanded(): void {
    this.#inputs.show((input, isCurrent) =>
      this.#expanded.write(input, String(isCurrent && this.#openState)),
    );
  }

  /** Points the input at the active option; an earlier one still held points at none. */
  #reflectActiveDescendant(id: string | null): void {
    this.#inputs.each((input, isCurrent) =>
      this.#activeDescendant.write(input, isCurrent ? id : null),
    );
  }

  /**
   * Closes the modals open inside the palette, then releases the modal resources, optionally
   * restoring the opener's focus.
   */
  #close(restoreFocus: boolean): void {
    this.#trap.dismissWithin(this.#dialogs.current);
    if (!this.#isOpen) return;
    this.#resetToClosedState();
    this.#trap.deactivate({ restoreFocus });
  }

  /** Filters option elements in-memory matching the input value. Bound to input target. */
  filter(event?: InputEvent): void {
    // Intermediate pre-conversion text does not filter; `compositionend` applies the
    // confirmed query once.
    const input = this.#resolveInput();
    if (!input || this.#composition.isComposing(event)) return;
    this.#setActiveIndex(this.#applyQuery(input) ? 0 : -1);
  }

  /**
   * Updates query visibility while preserving authored `hidden` values.
   * Reflects the empty state and reports whether a visible match can receive virtual focus.
   */
  #applyQuery(input: HTMLInputElement): boolean {
    this.#query = input.value.trim().toLowerCase();
    for (const option of this.#options.all) this.#filterOption(option);

    return this.#reflectEmptyState();
  }

  /** Shows `option` as authored where it matches the query, and hides it otherwise. */
  #filterOption(option: HTMLElement): void {
    const searchText = (option.dataset.searchValue || option.textContent || "")
      .trim()
      .toLowerCase();
    if (searchText.includes(this.#query)) {
      this.#optionHidden.return(option);
    } else if (!option.hasAttribute("hidden")) {
      this.#optionHidden.write(option, "true");
    }
  }

  /**
   * Writes the palette's state again over what the server rendered: the
   * dialog shown while the palette is open and hidden otherwise and, while open, the matches
   * of the query the input still holds. The reconcile pass it schedules puts `aria-expanded`,
   * the option semantics and the active option back.
   */
  #repair(): void {
    this.#reflectDialog();
    if (this.#openLease.displaced(this.element) || this.#openLease.isOther(this.element)) {
      this.#openLease.write(this.element, String(this.#openState));
    }
    const input = this.#resolveInput();
    if (this.#openState && input) this.#applyQuery(input);
    this.#reconcile.schedule();
  }

  /** Selects an owned option or descendant; API calls preserve external focus. */
  select(source: Event | HTMLElement): void {
    const { event, host, origin, reason } = actionSource(source);
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    const option = this.#options.ownerOf(host);
    if (!option) return;
    this.#syncOptionSemanticsFor(option);
    // Ignore clicks on disabled options (e.g. group headings) so they never fire select.
    if (!option.hasAttribute("hidden") && !this.#isDisabled(option)) {
      this.#confirmSelection(
        option,
        reason,
        event !== null || this.element.contains(document.activeElement),
      );
    }
  }

  /** Closes when the backdrop (the dialog target itself) is clicked, ignoring inner clicks. */
  closeOnBackdrop(event: MouseEvent): void {
    this.#adoptDialog();
    if (event.target === this.#dialogs.current) this.close();
  }

  /**
   * Combobox navigation keys (arrows / Home / End / Enter), bound to the input.
   * `Tab` (focus trap) and `Escape` (close) are owned by the shared `FocusTrap` at
   * the document level, so they work no matter which element inside the dialog has
   * focus — not only the input.
   */
  onKeydown(event: KeyboardEvent): void {
    // A descendant widget that already claimed the key (a grabbed drag handle, a
    // nested menu) must not ALSO act on it — composition depends on this yield.
    if (event.defaultPrevented) return;
    if (isReservedArrowChord(event)) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;
    // Composition-confirming Enter must stay with the IME instead of selecting a
    // command. Controller-owned lifecycle state covers events that omit isComposing.
    if (this.#composition.isComposing(event) || !this.#isOpen) return;
    this.#adoptDialog();
    if (!this.#dialogs.current) return;
    this.#reconcileActive();

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        this.#navigate(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        this.#navigate(-1);
        break;
      case "Home":
        event.preventDefault();
        this.#setActiveIndex(0);
        break;
      case "End":
        event.preventDefault();
        this.#setActiveIndex(this.#visibleOptions.length - 1);
        break;
      case "Enter": {
        event.preventDefault();
        const visible = this.#visibleOptions;
        const activeIndex = this.#findActiveIndex(visible);
        const activeOption = activeIndex < 0 ? undefined : visible[activeIndex];
        if (activeOption) this.#confirmSelection(activeOption);
        break;
      }
    }
  }

  #navigate(direction: number): void {
    const visible = this.#visibleOptions;
    if (visible.length === 0) return;

    let newIndex = this.#findActiveIndex(visible) + direction;
    if (newIndex >= visible.length) newIndex = 0;
    if (newIndex < 0) newIndex = visible.length - 1;

    this.#setActiveIndex(newIndex);
  }

  #setActiveIndex(index: number): void {
    this.#syncOptionSemantics();
    const visible = this.#visibleOptions;
    const activeOption = visible[index] ?? null;

    syncActiveOption(this.#options.all, activeOption, this.#optionSelected);
    // `data-active` is a styling hook, not ARIA, so it stays here. It is always the
    // literal `"true"` (never the `""` that `toggleAttribute` writes); reconciliation
    // reads only its presence.
    for (const option of this.#options.all) {
      if (option === activeOption) option.setAttribute("data-active", "true");
      else option.removeAttribute("data-active");
    }

    if (activeOption) {
      activeOption.scrollIntoView({ block: "nearest" });
    }

    this.#activeId = activeOption?.id || null;
    this.#activeOrder = activeOption ? visible.map((option) => option.id).filter(Boolean) : [];

    this.#reflectActiveDescendant(activeOption?.id || null);
  }

  /** Re-resolves active identity and component-specific fallback against live targets. */
  #reconcileActive(): void {
    if (!this.#isOpen) {
      this.#setActiveIndex(-1);
      this.#reflectEmptyState();
      return;
    }

    const visible = this.#visibleOptions;
    const input = this.#resolveInput();
    const currentIndex = this.#findActiveIndex(visible);
    if (currentIndex >= 0) {
      const active = visible[currentIndex] ?? null;
      const options = this.#options.all;
      const marked = options.filter((option) => option.hasAttribute("data-active"));
      const selected = options.filter((option) => option.getAttribute("aria-selected") === "true");
      const stateMatches =
        this.#activeId === (active?.id || null) &&
        marked.length === 1 &&
        marked[0] === active &&
        selected.length === 1 &&
        selected[0] === active &&
        (!input || input.getAttribute("aria-activedescendant") === (active?.id || null));

      if (stateMatches) {
        // Refresh the fallback order after target churn without invoking
        // scrollIntoView for an option whose active state is already coherent.
        this.#activeOrder = visible.map((option) => option.id).filter(Boolean);
      } else {
        this.#setActiveIndex(currentIndex);
      }
      this.#reflectEmptyState();
      return;
    }

    const activeId = input?.getAttribute("aria-activedescendant") ?? this.#activeId;
    this.#setActiveIndex(activeId ? this.#findFallbackIndex(visible, activeId) : -1);
    this.#reflectEmptyState();
  }

  /** Resolves stable ID first, then active markers for the existing ID-less case. */
  #findActiveIndex(options: readonly HTMLElement[]): number {
    const activeId = this.#resolveInput()?.getAttribute("aria-activedescendant") ?? this.#activeId;
    if (activeId) return options.findIndex((option) => option.id === activeId);
    return options.findIndex(
      (option) =>
        option.hasAttribute("data-active") || option.getAttribute("aria-selected") === "true",
    );
  }

  /** Chooses a surviving former successor, then predecessor, from selectable targets only. */
  #findFallbackIndex(options: readonly HTMLElement[], activeId: string): number {
    const oldIndex = this.#activeOrder.indexOf(activeId);
    if (oldIndex < 0) return -1;
    const indexesById = new Map(options.map((option, index) => [option.id, index]));
    for (let index = oldIndex + 1; index < this.#activeOrder.length; index += 1) {
      const fallback = indexesById.get(this.#activeOrder[index] ?? "");
      if (fallback !== undefined) return fallback;
    }
    for (let index = oldIndex - 1; index >= 0; index -= 1) {
      const fallback = indexesById.get(this.#activeOrder[index] ?? "");
      if (fallback !== undefined) return fallback;
    }
    return -1;
  }

  /**
   * Shows the empty region while no visible, navigable command remains, and hides it otherwise,
   * once the modals open inside it are closed and focus has gone to the input. An earlier region
   * still held is hidden. Says whether such a command remained when it decided.
   *
   * A `data-disabled` option (a group heading) may still be shown but does not count. One with
   * an authored `aria-disabled` does: hiding the list behind an empty state would deny that the
   * command exists at all.
   */
  #reflectEmptyState(): boolean {
    const empty = this.#empties.resolve();
    const shown = this.#visibleOptions.length > 0 ? empty : null;
    leavePlaces([...this.#empties.earlier, shown], this.#inputs.current);
    const selectable = this.#visibleOptions.length > 0;
    this.#empties.show((region, isCurrent) =>
      this.#emptyHidden.write(region, isCurrent && !selectable ? null : ""),
    );
    return selectable;
  }

  /** Coalesces all target callbacks from one MutationObserver batch. */
  #queueOptionReconciliation(): void {
    this.#reconcile.schedule();
  }

  /**
   * Runs `option`: dispatches `select` and closes.
   *
   * Activation is refused here for every path. Every path that runs a command funnels
   * through this method, so one check covers keyboard, pointer, and anything added
   * later; `select` also skips a disabled option before it gets here.
   */
  #confirmSelection(option: HTMLElement, reason: StateReason = "user", restoreFocus = true): void {
    if (this.#isDisabled(option)) return;
    const value = option.dataset.value || option.textContent || "";
    this.dispatch("select", { detail: { value, option, reason } });
    this.#close(
      restoreFocus && (reason !== "api" || this.element.contains(document.activeElement)),
    );
  }

  #resetFilter(): void {
    const input = this.#resolveInput();
    if (input) input.value = "";
    this.#query = "";
    for (const option of this.#options.all) this.#filterOption(option);
    this.#setActiveIndex(this.#reflectEmptyState() ? 0 : -1);
  }

  get #visibleOptions(): HTMLElement[] {
    // Shown and navigable. Activation is refused separately, in
    // `#confirmSelection`, so an `aria-disabled` command belongs in this set.
    return this.#options.all.filter(
      (option) => !option.hasAttribute("hidden") && this.#isNavigable(option),
    );
  }

  /**
   * Whether virtual focus may land on `option`.
   *
   * Only `data-disabled` disqualifies. That attribute is this controller's own —
   * authors reach for it to mark a row that is not a destination at all, such as
   * a group heading — so it can mean "skip entirely" without contradicting ARIA.
   *
   * **`aria-disabled` does not disqualify.** It marks a command that must stay
   * *discoverable*: `aria-activedescendant` names it, so a reader announces it as
   * unavailable rather than hiding its existence. Virtual focus does
   * not change that — pointing `aria-activedescendant` at a disabled option is
   * ordinary ARIA. Keeping the two attributes distinct is what leaves both
   * meanings expressible; collapsing them would take "show it, say it is
   * unavailable, do not run it" away from consumers.
   */
  #isNavigable(option: HTMLElement): boolean {
    return option.dataset.disabled !== "true";
  }

  /** Whether activating `option` may run. Suppressed for either disabled marker. */
  #isDisabled(option: HTMLElement): boolean {
    return option.dataset.disabled === "true" || option.getAttribute("aria-disabled") === "true";
  }

  /** Synchronizes every option's controller-owned disabled semantics. */
  #syncOptionSemantics(): void {
    for (const option of this.#options.all) this.#syncOptionSemanticsFor(option);
  }

  /**
   * Reflects `data-disabled` to ARIA without losing a pre-existing authored value.
   * Active-option synchronization owns `aria-selected` separately.
   */
  #syncOptionSemanticsFor(option: HTMLElement): void {
    if (option.dataset.disabled !== "true") this.#optionDisabled.return(option);
    else if (option.getAttribute("aria-disabled") !== "true") {
      this.#optionDisabled.write(option, "true");
    }
  }

  get #isOpen(): boolean {
    return this.#openState;
  }

  readonly #onGlobalKeydown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    if (this.#composition.isComposing(event) || !this.#matchesHotkey(event)) return;

    event.preventDefault();
    this.toggle();
  };

  /** Matches the configured `mod+key` or bare-key hotkey without extra modifiers. */
  #matchesHotkey(event: KeyboardEvent): boolean {
    const hotkey = this.#parseHotkey();
    if (!hotkey || event.altKey || event.shiftKey) return false;

    if (hotkey.requiresMod) {
      // "mod" accepts exactly one of Cmd or Ctrl on every platform.
      const hasExactlyOneModKey = event.metaKey !== event.ctrlKey;
      if (!hasExactlyOneModKey) return false;
    } else if (event.metaKey || event.ctrlKey) {
      return false;
    }

    return event.key.toLowerCase() === hotkey.key;
  }

  /** Parses the intentionally small public hotkey grammar. */
  #parseHotkey(): { key: string; requiresMod: boolean } | null {
    const parts = this.hotkeyValue.toLowerCase().split("+");
    if (parts.length === 1 && parts[0] && parts[0] !== "mod") {
      return { key: parts[0], requiresMod: false };
    }
    if (parts.length === 2 && parts[0] === "mod" && parts[1]) {
      return { key: parts[1], requiresMod: true };
    }
    return null;
  }

  /** Closes the palette and clears its active option. */
  #resetToClosedState(): void {
    this.#openState = false;
    this.#seedOnDialogArrival = false;
    this.#activeId = null;
    this.#activeOrder = [];
    this.#openLease.write(this.element, "false");

    syncActiveOption(this.#options.all, null, this.#optionSelected);
    for (const option of this.#options.all) option.removeAttribute("data-active");

    this.#item.take();
    this.#reflectDialog();
    this.#reflectExpanded();
    this.#reflectActiveDescendant(null);
  }
}
