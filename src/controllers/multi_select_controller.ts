import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { announce, fillTemplate } from "../utils/announce";
import { authoredId, ensureId } from "../utils/aria_ids";
import { hasModifierChord, isReservedArrowChord, logicalArrowKey } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { setAttributeIfChanged } from "../utils/attribute_write";
import { ChipRow } from "../utils/chip_row";
import { CompositionTracker } from "../utils/composition_tracker";
import { DetachGate } from "../utils/detach_gate";
import { matchingPart, readLabel, writeLabel } from "../utils/element_part";
import { holdsEscapeLayer } from "../utils/escape_layer";
import { ExitCover } from "../utils/exit_cover";
import { commitField, mirrorValues } from "../utils/field_mirror";
import { FocusedPart } from "../utils/focused_part";
import { HeldTarget, isOwnTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { MoveCounter } from "../utils/move_counter";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { scrollOptionIntoView } from "../utils/option_scroll";
import { dismissWithin, focusRegions, retreatFocus } from "../utils/retreat_focus";
import type { StateReason } from "../utils/state_reason";
import { StateRegions } from "../utils/state_regions";
import { TabindexLoan } from "../utils/tabindex_loan";
import { targetSelector } from "../utils/target_selector";
import { TemplateRow } from "../utils/template_row";
import { TemporaryFocus } from "../utils/temporary_focus";
import { TextDraft } from "../utils/text_draft";

/** What names the active option in the DOM: its `id`, generated or not, and its value. */
interface ActiveOption {
  readonly id: string;
  readonly value: string;
}

/**
 * Headless, accessible multi-select combobox with chips.
 *
 * Selection fields, chips and keyboard stops are settled before notification.
 * Confirmations compare with the last published selection; synchronous replacement
 * selections suppress the older notifications and announcements still pending.
 *
 * Markup contract (identifier: `stimeo--multi-select`):
 *   <div data-controller="stimeo--multi-select"
 *        data-stimeo--multi-select-announce-text-value="{label} selected; {count} total"
 *        data-stimeo--multi-select-announce-removed-text-value="{label} removed; {count} total">
 *     <ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
 *     <input type="text" id="fruits" role="combobox" aria-expanded="false"
 *            aria-autocomplete="list" aria-controls="ms-list" autocomplete="off"
 *            data-stimeo--multi-select-target="input"
 *            data-action="input->stimeo--multi-select#filter
 *                         keydown->stimeo--multi-select#onKeydown
 *                         focus->stimeo--multi-select#open" />
 *     <ul id="ms-list" role="listbox" aria-multiselectable="true" hidden
 *         data-stimeo--multi-select-target="list">
 *       <li id="ms-opt-1" role="option" aria-selected="false" data-value="apple"
 *           data-stimeo--multi-select-target="option"
 *           data-action="click->stimeo--multi-select#toggleOption">Apple</li>
 *     </ul>
 *     <!-- Optional: the message shown while the open list has no match. -->
 *     <p data-stimeo--multi-select-target="empty" hidden>No fruits match</p>
 *     <!-- Optional: submit the selection as name="fruits[]" hidden inputs. -->
 *     <div data-stimeo--multi-select-target="fields"></div>
 *     <template data-stimeo--multi-select-target="tagTemplate">
 *       <li data-stimeo--multi-select-target="tag">
 *         <span data-stimeo--multi-select-target="label"></span>
 *         <button type="button" tabindex="-1" aria-label="Remove {label}"
 *                 data-stimeo--multi-select-target="remove">×</button>
 *       </li>
 *     </template>
 *   </div>
 *
 * Combines an editable combobox with a multiselect listbox and removable chips.
 * Focus stays on the input while navigating options. `aria-activedescendant`
 * tracks the active option, and `aria-selected` tracks selection. For single
 * selection use `stimeo--listbox` or `stimeo--combobox`. For free-text tags use
 * `stimeo--tags-input`.
 *
 * Behavior provided:
 * - Typing filters options by substring and opens the list; `ArrowDown`/`ArrowUp`
 *   (wrapping), `Home`/`End` move the active option; `Enter` toggles it (the list
 *   stays open); `Escape`/`Tab`/outside click close.
 * - Toggling syncs `aria-selected`, expands the author-localized remove-button
 *   name from the chip template, adds/removes the chip, sends localized text to
 *   the shared announcer, and dispatches
 *   `stimeo--multi-select:change` with `values`; filtering dispatches
 *   `stimeo--multi-select:filter` for async candidates. Option churn or a lowered
 *   `max` that moves the selection without a user edit is reported as
 *   `stimeo--multi-select:reconcile`, carrying the same `values` detail.
 * - The chips are one roving Tab stop: `ArrowLeft`/`ArrowRight` move between them,
 *   `Delete`/`Backspace` remove the focused chip, and `Backspace` on an empty
 *   input removes the last and keeps input focus; removal from a chip re-homes
 *   focus to a neighbor or the input.
 *   The current `tags` container defines horizontal direction for the chips and input boundary.
 * - An open list with nothing left to offer is reported on the root as
 *   `data-stimeo--multi-select-empty`, and any declared `empty` region is shown
 *   for exactly that state and hidden for its opposite, whatever the markup
 *   authored: this controller owns the region's `hidden` and writes it at every
 *   reflection of the state, including the one a region gets as it connects.
 * - `max` is a permanent selection invariant across initial markup, interaction,
 *   runtime options, and runtime cap changes (`0` = unlimited).
 * - With a `fields` target the selected values are mirrored into named hidden
 *   inputs (default name `options[]`), so the selection submits with a normal
 *   form and no consumer JS — parity with `stimeo--tags-input`. An optional
 *   `form` value sets the hidden inputs' `form` attribute, associating them with a
 *   `<form>` by id even when the picker lives outside it. Without a `fields`
 *   target the hidden inputs are simply not written. A selection the controller
 *   changes — a user's choice or a `toggleOption()` call — emits a native bubbling
 *   `change` from the container, the way a form control does, so
 *   `stimeo--auto-submit` and form-level validation hear it; the rebuilds that
 *   follow connect, a replacement container, option churn, or a `name` / `form`
 *   change stay silent.
 * - Across a Turbo morph the input's `id` says that it is still the same field: an open list, the
 *   text being typed and the active option stay. The chips and the selection are the server's.
 * `change` dispatches `{ values: string[], reason: StateReason }`;
 * `reconcile` carries `{ values }`. `filter` dispatches `{ query: string }`.
 *
 * When several `tags` containers coexist, only the first row supplies chips and
 * owns their delegated interaction. Every later row is inert, including an empty
 * one; focus in a row becoming inert moves to the input first. A row's authored
 * inert value is returned when it becomes current or leaves the target scope.
 * Hidden state and ARIA on later rows are left with the page.
 */
export class MultiSelectController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  /** Identifies the latest published state transition. */
  readonly #moves = new MoveCounter();

  static override targets = [
    "input",
    "list",
    "option",
    "tags",
    "tag",
    "tagTemplate",
    "label",
    "remove",
    "fields",
    "empty",
  ];
  static override values = {
    max: { type: Number, default: 0 },
    name: { type: String, default: "options[]" },
    form: { type: String, default: "" },
    announceText: { type: String, default: "" },
    announceRemovedText: { type: String, default: "" },
  };

  static valueConstraints = {
    max: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof MultiSelectController.values>;
  static actions = ["close", "filter", "onKeydown", "open", "toggleOption"] as const;
  static events = ["change", "filter", "reconcile"] as const;

  declare readonly inputTargets: HTMLInputElement[];
  declare readonly listTargets: HTMLElement[];
  declare readonly optionTargets: HTMLElement[];
  declare readonly emptyTargets: HTMLElement[];
  declare readonly tagsTargets: HTMLElement[];
  declare readonly tagTargets: HTMLElement[];
  declare readonly tagTemplateTargets: HTMLTemplateElement[];
  declare readonly labelTargets: HTMLElement[];
  declare readonly removeTargets: HTMLButtonElement[];
  declare readonly fieldsTargets: HTMLElement[];

  declare maxValue: number;
  declare nameValue: string;
  declare formValue: string;
  declare readonly hasFormValue: boolean;
  declare announceTextValue: string;
  declare announceRemovedTextValue: string;

  /** The active option as the DOM names it; the current target is resolved by these. */
  #active: ActiveOption | null = null;
  /** The query while the user types it, which a morph leaves in the input. */
  readonly #draft = new TextDraft(() => this.inputTargets.slice(0, 1));
  /** Whether the options in sight are those that match a query. */
  #isFiltered = false;
  /** Whether the root borrowed a tab stop to catch focus, so teardown can undo it. */
  readonly #tabindex = new TabindexLoan("-1", this.identifier);
  /** Last reconciled selection, used to distinguish state changes from derived-DOM repair. */
  #selectionValues: string[] = [];
  /**
   * Each last-published chip and its displayed label, replaced at every publication.
   * A removed value reads that chip's current label while its value still matches,
   * otherwise the label captured before a morph changed it into another value.
   */
  #selectionChips = new Map<string, { readonly chip: HTMLElement; readonly label: string }>();
  /** Whether initial normalization finished, so a fields callback cannot mirror stale state. */
  #connected = false;
  /** The focus this controller moves, which leaves the list as it is: the user did not enter. */
  readonly #ownFocus = new TemporaryFocus(this.identifier);
  /** Sends the focus of a chip a morph took to the input. */
  readonly #focusedChip = new FocusedPart(
    () => this.#chips,
    () => this.#focusInput(true),
  );
  /** An empty result can contain an action outside the listbox. */
  readonly #emptyRegion = new StateRegions(
    focusRegions(
      () => this.emptyTargets,
      () => this.#connected,
      (region) =>
        retreatFocus(region, [this.#resolveInput(), this.element], { temporary: this.#ownFocus }),
    ),
    this,
  );
  /** Borrows list and filtered-option visibility until their final target role ends. */
  readonly #hidden = new AttributeLease<HTMLElement>("hidden", this);
  /**
   * Gives selected state back to the author when an option leaves this widget.
   *
   * @stimeoFollowsServer The choice is a form value, and the chips and the fields are made from it.
   */
  readonly #selected = new AttributeLease<HTMLElement>("aria-selected", this, {
    afterMorph: "server",
  });
  /** Borrows `aria-expanded` on the input, to give back when an element stops being the input. */
  readonly #expanded = new AttributeLease<HTMLElement>("aria-expanded", this);
  /** Borrows `aria-activedescendant` on the input, for the same return. */
  readonly #activeDescendant = new AttributeLease<HTMLElement>("aria-activedescendant", this);
  /** Whether this widget holds the list open; a list that takes over is shown to match. */
  #open = false;
  /** The list that shows the open state, and the earlier ones not given back yet. */
  readonly #lists = new HeldTarget(
    this,
    "list",
    () => this.listTargets,
    (list) => {
      // Its own `hidden` can hide a departing list, so a close by the page is read first.
      if (list === this.#lists.current) this.#adoptPageClose();
      if (!this.optionTargets.includes(list)) this.#hidden.return(list);
    },
  );
  /** The input that shows the open state and the active option, and the earlier ones held. */
  readonly #inputs = new HeldTarget(
    this,
    "input",
    () => this.inputTargets,
    (input) => {
      this.#expanded.return(input);
      this.#activeDescendant.return(input);
    },
  );
  /** The `tags` container that shows the chips, and the earlier ones held. */
  readonly #tagsRows = new HeldTarget(
    this,
    "tags",
    () => this.tagsTargets,
    (tags) => this.#rowCover.release(tags),
  );
  /** The container of the submitted fields, which it keeps once let go, and the earlier ones. */
  readonly #fieldSets = new HeldTarget(this, "fields", () => this.fieldsTargets);
  /** The template the chips are cloned from. */
  readonly #templates = new HeldTarget(this, "tagTemplate", () => this.tagTemplateTargets);
  /** Collapses one batch of target callbacks into a single final-DOM reconciliation. */
  readonly #reconcile = new MicrotaskCoalescer(() => this.#reconcileOptions());
  /** Settles once on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle());
  /** Owns IME lifecycle state; confirmed text emits one filter result. */
  readonly #composition = new CompositionTracker({
    // Apply the confirmed query even in browsers that omit a final input event;
    // where one follows, the tracker folds it so consumers receive one filter
    // event for the confirmed text, not two.
    onEnd: () => this.filter(),
  });
  /** Builds one chip from the authored template and owns its diagnostic. */
  readonly #rows = new TemplateRow({
    identifier: this.identifier,
    root: "tag",
    required: ["label"],
    button: "remove",
    outcome: "changed no selection",
    noun: "chip template",
  });
  /** Keeps each tags container behind the current one out of use. */
  readonly #rowCover = new ExitCover(this.identifier);
  /** Shared delegated interaction for the replaceable row of removable chips. */
  readonly #chipRow = new ChipRow({
    getDirectionElement: () => this.#chipDirectionElement,
    getItems: () => this.#chips,
    getButton: (tag) =>
      matchingPart<HTMLButtonElement>(tag, `button${this.#rows.selector("remove")}`),
    onRemove: (index) => this.#removeTagAt(index),
    focusAfterEnd: () => this.#resolveInput()?.focus(),
  });

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();
  /** Tells a move within the page, which an open list stays open through, from a detach. */
  readonly #gate = new DetachGate();

  /** Associates chip Tab with its next focus action. */
  #tab: Event | null = null;

  /**
   * Starts closed, syncs chips for any pre-selected options, and listens out. A multi-select that
   * only moved within the page goes on as it was, and settles on what a morph brought as after
   * any other morph.
   */
  override connect(): void {
    // The gate's probe takes nothing down here, so a move need not cancel it.
    const isMove = this.#gate.pending;
    this.#tab = null;
    this.#tabindex.reclaim(this.element);
    this.#rows.connect();
    for (const held of [this.#lists, this.#inputs, this.#tagsRows, this.#fieldSets]) held.connect();
    this.#templates.connect();
    this.#settleTagsRows();
    // Set once the row in use is settled: the rows behind are covered last, below.
    this.#connected = true;
    if (!isMove) this.#start();
    // A listener can turn the controller off there.
    if (!this.#connected) return;
    this.#listeners.add(document, "click", this.#onOutsideClick, { capture: true });
    this.#listeners.add(this.element, "keydown", this.#onTab);
    for (const type of ["focus", "keydown", "keyup", "pointerdown"] as const)
      this.#listeners.add(document, type, this.#trackTab, { capture: true });
    this.#focusedChip.observe(this.element);
    this.#reconcile.activate();
    this.#draft.observe(this.element);
    this.#morphs.observe(this.element);
    if (isMove) this.#morphs.schedule();
    this.#coverRowsBehind();
  }

  /** Closes the list and derives everything else from the selection the page came with. */
  #start(): void {
    // No prior selection to preserve: deterministic DOM order decides which
    // authored selections survive a finite max.
    this.#normalizeSelection([]);
    this.close();
    while (!this.#rebuildTags() && this.#connected) {
      // Each pass derives from the selection the listeners of the one before left.
    }
    if (!this.#connected) return;
    this.#selectionValues = this.#values;
    this.#selectionChips = this.#chipsByValue;
    // Seed the hidden fields from any pre-selected options so the form submits
    // the initial selection without an interaction.
    this.#syncFields();
  }

  /**
   * Derives the chips from the selected options, idempotently: a Turbo Drive cache
   * restore or morph can re-connect with chips already in the DOM, so they are
   * cleared before deriving afresh to avoid duplicates. Focus inside one goes to the input.
   *
   * @returns `false` when the chips stay instead, for the caller to derive from what the
   *   selection is now: a modal open inside one was closed, or a listener of the focus move
   *   out of one moved the selection or turned the controller off.
   */
  #rebuildTags(): boolean {
    const row = this.#tagsRow;
    if (!row || !this.#templates.resolve()) return true;
    const chips: HTMLElement[] = [];
    for (const option of this.#selectedOptions) {
      const chip = this.#buildTag(option);
      if (!chip) return true;
      chips.push(chip);
    }
    if (dismissWithin(this.#chips)) return false;
    const values = this.#values;
    for (const tag of this.#chips) this.#leaveTag(tag);
    if (!this.#connected || !this.#sameSelection(values, this.#values)) return false;
    for (const tag of this.#chips) this.#dropTag(tag);
    row.append(...chips);
    this.#chipRow.ensureTabStop();
    return true;
  }

  /** Tears down document and chip listeners on disconnect (Turbo included). */
  override disconnect(): void {
    this.#ownFocus.dispose();
    this.#focusedChip.disconnect();
    this.#connected = false;
    this.#reconcile.cancel();
    this.#morphs.disconnect();
    this.#draft.disconnect();
    this.#composition.disconnect();
    this.#chipRow.disconnect();
    this.#rowCover.handOver();
    this.#listeners.dispose();
    this.#tab = null;
    this.#releaseTabindex();
    if (this.element.isConnected) this.#gate.disconnected(this, () => {});
  }

  /** Reconciles active state after an option target is added at runtime. */
  optionTargetConnected(): void {
    this.#scheduleOptionReconcile();
  }

  /** Cleans a removed target and reconciles active state against the surviving DOM. */
  optionTargetDisconnected(option: HTMLElement): void {
    if (this.optionTargets.includes(option)) return;
    option.removeAttribute("data-active");
    this.#selected.return(option);
    if (!this.listTargets.includes(option)) this.#hidden.return(option);
    this.#scheduleOptionReconcile();
  }

  /** Settles a region inserted after connect on the side of the current state. */
  emptyTargetConnected(): void {
    if (this.#connected) this.#reflectEmpty();
  }

  /** Gives a region that is no empty region any more the author's `hidden` back. */
  emptyTargetDisconnected(region: HTMLElement): void {
    if (!isOwnTarget(this, this.emptyTargets, region)) this.#emptyRegion.depart(region);
  }

  /** Rebinds delegated chip interaction when Turbo replaces the tags container. */
  tagsTargetConnected(_tags: HTMLElement): void {
    this.#scheduleOptionReconcile();
  }

  /** Releases only the row that actually disconnected, never a newer replacement. */
  tagsTargetDisconnected(tags: HTMLElement): void {
    this.#tagsRows.depart(tags);
    this.#chipRow.disconnect(tags);
    this.#scheduleOptionReconcile();
  }

  /** Takes hold of the template a chip is made from when it arrives. */
  tagTemplateTargetConnected(): void {
    this.#templates.resolve();
  }

  /** Lets go of a template that no longer resolves as the target. */
  tagTemplateTargetDisconnected(template: HTMLTemplateElement): void {
    this.#templates.depart(template);
  }

  /** Seeds a fields target inserted after connect, in the next reconcile. */
  fieldsTargetConnected(): void {
    this.#scheduleOptionReconcile();
  }

  /** Seeds the fields target that stays when an earlier one leaves, in the next reconcile. */
  fieldsTargetDisconnected(fields: HTMLElement): void {
    this.#fieldSets.depart(fields);
    this.#scheduleOptionReconcile();
  }

  /** Brings the list that is first to the open state, then reconciles options. */
  listTargetConnected(_list: HTMLElement): void {
    if (!this.#connected) return;
    this.#reconcileOpenState();
    this.#scheduleOptionReconcile();
  }

  /**
   * Gives a list that no longer resolves as one back its `hidden` — after `disconnect()`
   * too, since dropping the identifier leaves the element on the page — and, while
   * connected, brings the list that stays to the open state.
   */
  listTargetDisconnected(list: HTMLElement): void {
    this.#lists.depart(list);
    if (!this.#connected) return;
    this.#reconcileOpenState();
    this.#scheduleOptionReconcile();
  }

  /** Reconciles a runtime max change, including dropping any newly invalid overflow. */
  maxValueChanged(): void {
    this.#scheduleOptionReconcile();
  }

  /** Rebuilds submitted fields when their public name changes at runtime. */
  nameValueChanged(): void {
    this.#scheduleOptionReconcile();
  }

  /** Rebuilds submitted fields when their associated form changes at runtime. */
  formValueChanged(): void {
    this.#scheduleOptionReconcile();
  }

  /**
   * Brings the popup in line with what a morph rendered. It stays open while the input stands for
   * the same item and the server renders the `aria-expanded` it rendered before; another one
   * decides the state, as does a list the page hid. The text being typed stays, and filters the
   * options rendered now. The selection is the server's.
   */
  #settle(): void {
    const input = this.#resolveInput();
    const list = this.#lists.current;
    if (this.#inputs.isOther || (input && this.#expanded.isOther(input))) this.#open = false;
    else if (input && this.#expanded.displaced(input)) {
      this.#open = input.getAttribute("aria-expanded") === "true";
    } else if (list?.hidden && !this.#hidden.isOther(list)) this.#open = false;
    if (input && this.#isFiltered) this.#filterOptions(input);
    // The same `id` with another `data-value` is another option.
    const { value = this.#active?.value } = this.#activeOption?.dataset ?? {};
    if (value !== this.#active?.value) this.#active = null;
    if (input && this.#open) this.open();
    else this.close();
    this.#reconcileOptions();
  }

  /** Schedules one reconciliation after all callbacks in the mutation batch. */
  #scheduleOptionReconcile(): void {
    this.#reconcile.schedule();
  }

  /**
   * Keeps a surviving/same-id active target, otherwise falls back to the first
   * visible one — and brings the derived state back in line with the new option set.
   *
   * The baseline pass fills in any missing `aria-selected`, and the chips and
   * hidden fields are re-derived from it, because the options are the truth source
   * for the selection. The chips are rebuilt only when their current value set
   * differs from the selected option values. Rebuilding removes and recreates
   * every chip, so doing it for an unrelated option would send focus from a chip's
   * remove button to the input, losing the keyboard user's place for something that
   * did not concern them. A modal open inside a chip closes before the rebuild, and the
   * pass then starts over from the selection its listeners left.
   *
   * @stimeoRenderRoot
   */
  #reconcileOptions(): void {
    // The input shows the state of the popup from here on, whichever item it stands for.
    this.#inputs.renew();
    dismissWithin(this.#rowsBehind);
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    this.#settleTagsRows();
    // So can a listener of the focus move out of a row behind.
    if (!this.#connected) return;
    const visible = this.#visibleOptions;
    const active = this.#activeOption;
    const next = this.#isClosed ? null : active && !active.hidden ? active : (visible[0] ?? null);
    this.#setActive(next);
    this.#reflectEmpty();

    const previousLabels = new Map(
      Array.from(this.#selectionChips, ([value, { chip, label }]) => [
        value,
        chip.dataset.value === value
          ? readLabel(matchingPart(chip, this.#rows.selector("label")))
          : label,
      ]),
    );
    // Prefer the interaction order represented by live chips. A tags target can
    // be replaced with an empty container, so the last reconciled option set is
    // the fallback that prevents a derived-DOM repair from evicting user choices.
    const priority = [
      ...new Set([...this.#chips.map((tag) => tag.dataset.value ?? ""), ...this.#selectionValues]),
    ];
    this.#normalizeSelection(priority);
    const selected = this.#selectedOptions;
    // Compared as a set, not a sequence: the chips are in selection order while
    // the options are in DOM order, so an index-wise comparison reports a change
    // for every selection the user made out of DOM order and rebuilds forever.
    const nextValues = selected.map((option) => this.#optionValue(option)).sort();
    const tagValues = this.#chips.map((tag) => tag.dataset.value ?? "").sort();
    const unchanged =
      nextValues.length === tagValues.length &&
      nextValues.every((value, index) => value === tagValues[index]);
    if (unchanged) {
      this.#refreshTagLabels(selected);
      this.#refreshRoving();
    } else if (!this.#rebuildTags()) {
      if (this.#connected) this.#reconcileOptions();
      return;
    }
    this.#syncFields();

    // Read only now: a listener of the focus move out of a chip can have reported a selection.
    const previous = this.#selectionValues;
    const values = this.#values;
    const changed = !this.#sameSelection(previous, values);
    this.#selectionValues = values;
    this.#selectionChips = this.#chipsByValue;
    if (!changed) return;
    const token = this.#moves.record();

    const options = new Map(selected.map((option) => [this.#optionValue(option), option]));
    for (const value of previous) {
      if (!this.#moves.isLatest(token)) return;
      if (!values.includes(value)) {
        this.#announceTransition(false, previousLabels.get(value) || value, value, values.length);
      }
    }
    for (const value of values) {
      if (!this.#moves.isLatest(token)) return;
      if (previous.includes(value)) continue;
      // `values` is derived from `selected`, so this lookup is total.
      const option = options.get(value) as HTMLElement;
      this.#announceTransition(true, this.#optionLabel(option), value, values.length);
    }
    // Runtime option churn and the `max` cap move the selection by this
    // controller's rules, so the repair is reported apart from `change`, which
    // stays reserved for the user's own add and remove.
    if (!this.#moves.isLatest(token)) return;
    this.dispatch("reconcile", { detail: { values } });
  }

  /**
   * Gives every option an explicit `aria-selected` and enforces the current cap.
   * Priority preserves existing chip order at runtime; a fresh connection passes
   * no priority, so deterministic option DOM order chooses the initial survivors.
   */
  #normalizeSelection(priority: readonly string[]): void {
    const selected = this.optionTargets.filter(
      (option) => option.getAttribute("aria-selected") === "true",
    );
    const limit = this.#selectionLimit;
    const kept = new Set<HTMLElement>();

    if (limit === 0) {
      for (const option of selected) kept.add(option);
    } else {
      for (const value of priority) {
        if (kept.size >= limit) break;
        const option = selected.find(
          (candidate) => !kept.has(candidate) && this.#optionValue(candidate) === value,
        );
        if (option) kept.add(option);
      }
      for (const option of selected) {
        if (kept.size >= limit) break;
        kept.add(option);
      }
    }

    for (const option of this.optionTargets) {
      this.#writeSelected(option, kept.has(option));
    }
  }

  /** Borrows selection only for a transition; an unchanged authored value stays unclaimed. */
  #writeSelected(option: HTMLElement, selected: boolean): void {
    const value = String(selected);
    if (option.getAttribute("aria-selected") !== value) this.#selected.write(option, value);
  }

  /**
   * Tracks an input added initially or after connect, and makes it describe the
   * widget that is actually on screen: a swapped-in input arrives with the
   * authored ARIA of a fresh node while this controller still holds the popup
   * state, and the open path cannot repair that (it seeds an active option only
   * when there is none), so a live list would go unannounced.
   */
  inputTargetConnected(input: HTMLInputElement): void {
    this.#composition.observe(input);
    if (this.#connected) this.#describeInput();
    this.#scheduleOptionReconcile();
  }

  /**
   * Removes the departing input's composition listeners and gives an input that no
   * longer resolves as one back its `aria-expanded` and `aria-activedescendant`, after
   * `disconnect()` too. While connected, it describes the widget to the input that
   * stays, which the popup state may have moved past while both were present.
   */
  inputTargetDisconnected(input: HTMLInputElement): void {
    this.#composition.unobserve(input);
    this.#inputs.depart(input);
    if (this.#connected) this.#describeInput();
    this.#scheduleOptionReconcile();
  }

  /** Writes the popup state and the active option onto the input that is first. */
  #describeInput(): void {
    this.#reflectExpanded();
    const active = this.#activeOption;
    this.#reflectActiveDescendant(active ? ensureId(active, "stimeo-ms-opt") : null);
  }

  /** Shows the current list while open, and hides an earlier one still held. */
  #reflectList(): void {
    this.#lists.each((list, isCurrent) =>
      this.#hidden.write(list, isCurrent && this.#open ? null : ""),
    );
  }

  /** Writes `aria-expanded` on the input; an earlier one still held reads as closed. */
  #reflectExpanded(): void {
    this.#inputs.show((input, isCurrent) =>
      this.#expanded.write(input, String(isCurrent && !this.#isClosed)),
    );
  }

  /** Points the input at the active option, or at none, as an earlier one still held does. */
  #reflectActiveDescendant(id: string | null): void {
    this.#inputs.show((input, isCurrent) =>
      this.#activeDescendant.write(input, isCurrent ? id : null),
    );
  }

  /** The input whose text and combobox attributes count, resolved now. */
  #resolveInput(): HTMLInputElement | null {
    return this.#inputs.resolve();
  }

  /**
   * Brings the list and the input that are first to one open state. A list that takes
   * over from the one the state was applied to is shown or hidden to match it; the list
   * it was applied to, found hidden while open, was closed by the page. The input's
   * `aria-expanded` describes the logical state even while no list is present.
   */
  #reconcileOpenState(): void {
    this.#adoptPageClose();
    if (this.#lists.take()) this.#reflectList();
    this.#reflectExpanded();
  }

  /** Treats the widget as closed when the list the open state was applied to is hidden. */
  #adoptPageClose(): void {
    const list = this.#lists.current;
    if (list?.hidden && !this.#hidden.displaced(list)) this.#open = false;
  }

  /** Filters confirmed input text, opens, and re-seeds the active option. */
  filter(event?: InputEvent): void {
    const input = this.#resolveInput();
    if (!input) return;
    if (event && this.#composition.consumesConfirmedInput(event)) return;
    if (this.#composition.isComposing(event)) return;
    const query = this.#filterOptions(input);
    this.open();
    const visible = this.#visibleOptions;
    this.#setActive(visible[0] ?? null);
    this.dispatch("filter", { detail: { query } });
  }

  /**
   * Hides each option whose label lacks the input's trimmed text, ignoring case, and gives every
   * other option back the `hidden` the filter wrote on it. Returns the query it filtered by.
   */
  #filterOptions(input: HTMLInputElement): string {
    const query = input.value.trim().toLowerCase();
    this.#isFiltered = query !== "";
    for (const option of this.optionTargets) {
      if (this.#optionLabel(option).toLowerCase().includes(query)) this.#hidden.return(option);
      else if (!option.hidden) this.#hidden.write(option, "");
    }
    return query;
  }

  /**
   * Opens the list and activates the first visible option when none is active.
   *
   * Needs the input, which owns `aria-expanded` and `aria-activedescendant`: a
   * list shown without one is a popup no assistive technology is told about. So
   * opening is skipped entirely, where {@link MultiSelectController.close | close}
   * still closes.
   * A focus action leaves the list as it is when this controller moved focus there, and
   * keeps it closed when a chip's Tab did.
   */
  open(event?: Event): void {
    if (this.#ownFocus.moving) return;
    if (event instanceof FocusEvent && event === this.#tab) {
      this.#tab = null;
      return;
    }
    if (!this.#resolveInput()) {
      this.#reflectEmpty();
      return;
    }
    this.#open = true;
    this.#lists.take();
    this.#reflectList();
    this.#reflectExpanded();
    if (!this.#activeOption) this.#setActive(this.#visibleOptions[0] ?? null);
    this.#reflectEmpty();
  }

  /**
   * Closes the list and clears the active option.
   *
   * Survives a missing input in both directions. `connect()` calls this before it
   * builds the chips, so dereferencing the input here would throw before the chips,
   * the roving seed, the chip listeners, the hidden fields and the outside-click
   * listener — and Stimulus keeps the controller alive after that throw, so none of
   * them would ever run and the selection would silently stop submitting. An input
   * removed while the list is open must still let it come down *and* forget its
   * active option.
   */
  close(): void {
    this.#open = false;
    this.#lists.take();
    this.#reflectList();
    this.#setActive(null);
    this.#reflectExpanded();
    this.#reflectEmpty();
  }

  /** Routes input keyboard interaction per the multi-select combobox model. */
  onKeydown(event: KeyboardEvent): void {
    // A descendant widget that already claimed the key must not ALSO open the
    // list or move the active option — composition depends on this yield.
    if (event.defaultPrevented) return;
    if (isReservedArrowChord(event)) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;
    const input = this.#resolveInput();
    if (!input) return;
    // Ignore keys fired during IME composition: the `Enter` that confirms a
    // candidate (and arrows that move within it) must not select an option or
    // navigate the chip list. Controller-owned lifecycle state covers confirming
    // events that omit the standard per-event signal.
    if (this.#composition.isComposing(event)) return;
    // Target callbacks are MutationObserver-driven. Resolve a replacement now, or
    // clear a removed id now, so a synchronously dispatched key cannot commit a
    // detached node before the callback gets its turn.
    this.#reconcileOpenState();
    this.#reconcileActiveForInteraction();
    // The tags container defines the same logical boundary as its chip buttons.
    switch (logicalArrowKey(event.key, this.#chipDirectionElement)) {
      case "ArrowDown":
        event.preventDefault();
        if (this.#isClosed) this.open();
        else this.#moveActive(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        if (this.#isClosed) this.open();
        else this.#moveActive(-1);
        break;
      case "Home":
        if (!this.#isClosed) {
          event.preventDefault();
          this.#setActive(this.#visibleOptions[0] ?? null);
        }
        break;
      case "End": {
        if (!this.#isClosed) {
          event.preventDefault();
          const visible = this.#visibleOptions;
          this.#setActive(visible[visible.length - 1] ?? null);
        }
        break;
      }
      case "Enter": {
        const active = this.#activeOption;
        if (!this.#isClosed && active) {
          event.preventDefault();
          this.#toggleSelection(active);
        }
        break;
      }
      case "Escape":
        // A press an inner handler already owned is yielded at the top of this
        // handler. Escape is consumed only while the list is open: with it closed
        // the press stays free for the shared resolver, so an enclosing dialog
        // still closes from a focused input. The repeats of a held key close nothing.
        // A layer open in the empty region, which goes with the list, is what the press closes.
        if (this.#isClosed || this.emptyTargets.some((region) => holdsEscapeLayer(region))) break;
        event.preventDefault();
        if (!event.repeat) this.close();
        break;
      case "Backspace":
        if (input.value === "") {
          const last = this.#chipRow.lastIndex;
          if (last >= 0) {
            event.preventDefault();
            this.#removeTagAt(last, "input");
          }
        }
        break;
      case "ArrowLeft":
        if (input.value === "" && this.#chipRow.length > 0) {
          event.preventDefault();
          this.#chipRow.focusLast();
        }
        break;
      case "Tab":
        this.close();
        break;
      default:
        break;
    }
  }

  /** Closes on chip Tab without moving focus. */
  readonly #onTab = (event: KeyboardEvent): void => {
    if (
      event.key !== "Tab" ||
      event.defaultPrevented ||
      event.isComposing ||
      !this.#tagsRow?.contains(event.target as Node)
    )
      return;
    this.#tab = event;
    this.close();
  };

  /** Associates the next input focus with chip Tab; other gestures release it. */
  readonly #trackTab = (event: Event): void => {
    const key = this.#tab;
    this.#tab =
      event.type === "focus" &&
      key instanceof KeyboardEvent &&
      !key.defaultPrevented &&
      event.target === this.#resolveInput()
        ? event
        : null;
  };

  /**
   * Toggles an owned option or descendant. For action events, focus is
   * re-homed to the input afterwards: options are non-focusable, so the click blurs
   * the input to `body` — and with the list deliberately staying open, every
   * keyboard affordance (Escape, arrows, typing) is bound to the input and would
   * otherwise go dead until the user clicks back in ("focus stays on the input").
   */
  toggleOption(source: Event | HTMLElement): void {
    const { event, host, origin, reason } = actionSource(source);
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    const option = host?.closest<HTMLElement>(targetSelector(this.identifier, "option"));
    if (!option || !this.optionTargets.includes(option)) return;
    const focus = event !== null || this.element.contains(document.activeElement);
    if (!this.#toggleSelection(option, reason)) return;
    if (focus && (event !== null || this.element.contains(document.activeElement)))
      this.#focusInput();
  }

  /** The chips in the first container, or the declared chips while no row exists. */
  get #chips(): HTMLElement[] {
    const row = this.#tagsRow;
    if (!row) return this.tagTargets;
    return this.tagTargets.filter((tag) => row.contains(tag));
  }

  /** Each current chip paired with its value and displayed label. */
  get #chipsByValue(): Map<string, { readonly chip: HTMLElement; readonly label: string }> {
    return new Map(
      this.#chips.map((tag) => [
        tag.dataset.value ?? "",
        { chip: tag, label: readLabel(matchingPart(tag, this.#rows.selector("label"))) },
      ]),
    );
  }

  /** Settles one interactive row, returning its inert before binding chip interaction. */
  #settleTagsRows(): void {
    const current = this.#tagsRows.resolve();
    if (!current) return;
    this.#rowCover.release(current);
    this.#chipRow.connect(current);
    if (this.#connected) this.#coverRowsBehind();
  }

  /**
   * Closes the modals open in each row behind, sends its focus to the input and covers it. It
   * is the last step of `connect()`: a listener of one of them can turn the controller off.
   */
  #coverRowsBehind(): void {
    for (const row of this.#rowsBehind) {
      retreatFocus(row, this.#resolveInput(), { temporary: this.#ownFocus });
      if (!this.#connected) return;
      this.#rowCover.cover(row);
    }
  }

  /** Current tags container, or the root while the target is absent. */
  get #chipDirectionElement(): HTMLElement {
    return this.#tagsRow ?? this.element;
  }

  /** The `tags` container that shows the chips: the first, or the one still held. */
  get #tagsRow(): HTMLElement | null {
    return this.#tagsRows.resolve();
  }

  /** The `tags` containers behind the current one. */
  get #rowsBehind(): HTMLElement[] {
    const current = this.#tagsRow;
    return this.tagsTargets.filter((row) => row !== current);
  }

  /** Re-homes focus to the input, or leaves it where it is when there is none. */
  #focusInput(preventScroll = false): void {
    const input = this.#resolveInput();
    if (input) this.#ownFocus.focus(input, preventScroll);
  }

  /**
   * Re-homes focus ahead of the removal of the last chip, `tag`: to the input, else the root.
   *
   * Unlike the other {@link #focusInput} callers, the element that holds focus is about
   * to leave the DOM, so "leave it alone" is not an option — the browser would drop
   * it to `<body>`. The root borrows a `tabindex="-1"` just-in-time (not a
   * Tab stop, returned on teardown or reclaimed on restoration). Focus on another
   * element is left alone, so a chip removed out of band never steals it.
   */
  #focusPastLastTag(tag: HTMLElement): void {
    if (this.#resolveInput()) {
      this.#focusInput();
      return;
    }
    const doc = this.element.ownerDocument;
    const active = doc.activeElement;
    // Anything else holding focus keeps it; `<body>` and the root element mean that nothing does.
    const isLost = !active || active === doc.body || active === doc.documentElement;
    if (!isLost && !tag.contains(active)) return;
    this.#tabindex.lend(this.element);
    this.element.focus();
  }

  /**
   * Returns the borrowed tab stop. Owning the borrow is not enough — the value
   * has to still be the one this instance wrote, since a consumer that changed it
   * afterwards owns it now.
   */
  #releaseTabindex(): void {
    this.#tabindex.returnAll();
  }

  /** Moves the active option by `delta` among visible options, wrapping. */
  #moveActive(delta: number): void {
    const visible = this.#visibleOptions;
    const active = this.#activeOption;
    // `null` is the deliberate "not found" sentinel; Array#indexOf accepts it
    // at runtime and returns -1, although this array's static item type excludes it.
    const current = visible.indexOf(active as HTMLElement);
    const candidate = current === -1 ? (delta > 0 ? 0 : visible.length - 1) : current + delta;
    const next = (candidate + visible.length) % visible.length;
    this.#setActive(visible[next] ?? null);
  }

  /** Selects/deselects `option`, honoring `max`, and syncs chip + announcement. */
  #toggleSelection(option: HTMLElement, reason: StateReason = "user"): boolean {
    const selected = option.getAttribute("aria-selected") === "true";
    const limit = this.#selectionLimit;
    if (!selected && limit > 0 && this.#selectedOptions.length >= limit) {
      return true;
    }
    if (selected) {
      dismissWithin([this.#tagFor(option)]);
      // A listener of a modal closed there can have put another chip in its place.
      const tag = this.#tagFor(option);
      if (tag) this.#dropTag(tag);
      this.#writeSelected(option, false);
    } else {
      // Chips are a display affordance here, not the value model: the selection
      // lives on `aria-selected` and the hidden fields, so a field authored
      // without a chip template still selects. An authored template that cannot
      // be completed is the opposite case — leaving a selection whose chip is
      // missing would be the half-applied state, so that one aborts instead.
      if (this.#templates.resolve() && !this.#appendTag(option)) return true;
      this.#writeSelected(option, true);
    }
    this.#refreshRoving();
    return this.#publishSelection(
      !selected,
      this.#optionLabel(option),
      this.#optionValue(option),
      reason,
    );
  }

  /**
   * Re-reads each chip's label from its option, in place.
   *
   * The value order alone does not say the chips are still correct: a server can
   * re-render the same candidate with a new label ("Apple" → "Green Apple"), and
   * the chip text and its `Remove {label}` name are both derived from the option.
   * Updating them here avoids a focus-losing rebuild when the chip values already
   * match the selected option values.
   */
  #refreshTagLabels(selected: readonly HTMLElement[]): void {
    // Paired by value rather than by position: the chips are in selection order
    // and the options in DOM order, so the two lists hold the same values in
    // different places and an index-wise pairing would relabel the wrong chip.
    const options = new Map(selected.map((option) => [this.#optionValue(option), option]));
    for (const tag of this.#chips) {
      // The caller established equal selected/tag value sets before refreshing.
      const option = options.get(tag.dataset.value ?? "") as HTMLElement;
      const text = this.#optionLabel(option);
      const label = matchingPart(tag, this.#rows.selector("label"));
      const button = matchingPart<HTMLButtonElement>(tag, `button${this.#rows.selector("remove")}`);
      const name = this.#removeName(text, this.#optionValue(option));
      // Relabelling is one transaction, like building the chip is. Writing the
      // visible text without its accessible name would leave the button naming
      // a value the chip no longer shows, so a name this template cannot produce
      // holds the old text in place too.
      if (!label || !button || !name) continue;
      if (readLabel(label) !== text) writeLabel(label, text);
      setAttributeIfChanged(button, "aria-label", name);
    }
  }

  /** Builds one chip from the template for `option`. */
  #appendTag(option: HTMLElement): boolean {
    const row = this.#tagsRow;
    if (!row) {
      this.#rows.report('a "tags" target to append the chip to');
      return false;
    }
    const chip = this.#buildTag(option);
    if (!chip) return false;
    row.appendChild(chip);
    return true;
  }

  /**
   * Builds one fully named chip without mutating the live tag row, or `null`
   * when the authored template cannot produce one — in which case the selection
   * stays untouched and the row names the missing part once per connection.
   * Both callers establish the template first: a field authored without
   * `tagTemplate` renders no chips at all — a supported configuration — and
   * never reaches here.
   */
  #buildTag(option: HTMLElement): HTMLElement | null {
    const text = this.#optionLabel(option);
    const value = this.#optionValue(option);
    const template = this.#templates.resolve();
    const row = template && this.#rows.instantiate(template, { label: text, value });
    if (!row) return null;
    row.root.dataset.value = value;
    writeLabel(row.slots.label, text);
    // Chip buttons are a single Tab stop the roving helper hands out.
    row.button.tabIndex = -1;
    return row.root;
  }

  /** Expands the current template's localized remove-button name. */
  #removeName(label: string, value: string): string | null {
    const template = this.#templates
      .resolve()
      ?.content.querySelector<HTMLButtonElement>(`button${this.#rows.selector("remove")}`)
      ?.getAttribute("aria-label")
      ?.trim();
    return template ? fillTemplate(template, { label, value }) : null;
  }

  /** The chip mirroring `option`, if present. */
  #tagFor(option: HTMLElement): HTMLElement | undefined {
    const value = this.#optionValue(option);
    return this.#chips.find((candidate) => candidate.dataset.value === value);
  }

  /** Closes the modals inside a chip nobody pressed, then sends its focus to the input. */
  #leaveTag(tag: HTMLElement): void {
    retreatFocus(tag, this.#resolveInput(), { temporary: this.#ownFocus });
  }

  /** Removes a chip nobody pressed, once focus has left it. */
  #dropTag(tag: HTMLElement): void {
    this.#leaveTag(tag);
    tag.remove();
  }

  /**
   * Closes the modals open inside chip `index`, re-homes focus, then removes the chip and
   * deselects its option.
   */
  #removeTagAt(index: number, focus: "neighbor" | "input" = "neighbor"): void {
    const tag = this.#chips[index];
    if (!tag) return;
    dismissWithin([tag]);
    // A listener of a modal closed there can remove chips, this one included.
    const tags = this.#chips;
    const at = tags.indexOf(tag);
    if (at === -1) return;
    if (focus === "neighbor" && !this.#chipRow.focusBeside(at)) this.#focusPastLastTag(tag);
    // So can a listener of that focus move.
    if (!this.#chips.includes(tag)) return;
    const afterFocus = focus === "neighbor" && tags.length === 1 && this.#resolveInput() !== null;
    const value = tag.dataset.value ?? "";
    // Match by the option's stable value, which falls back to its label when no
    // data-value is present, so a label-keyed chip still finds its option.
    const option = this.optionTargets.find((candidate) => this.#optionValue(candidate) === value);
    if (option) this.#writeSelected(option, false);
    tag.remove();
    // Prefer the option's display label for the announcement (e.g. "Apple"),
    // which can differ from its data-value (e.g. "apple").
    this.#refreshRoving();
    const label = option ? this.#optionLabel(option) : value;
    if (!this.#publishSelection(false, label, value, "user", afterFocus)) return;
    if (focus === "input") this.#focusInput();
  }

  /**
   * Marks `option` active via `data-active` and the input's
   * `aria-activedescendant` (the attribute is removed, not emptied, when null).
   *
   * The state half runs even with no input, so a `close()` that cannot touch ARIA
   * still clears it: {@link MultiSelectController.open | open} seeds an active
   * option only when there is none, so a stale one makes the next open skip the
   * seeding and a replacement input gets no `aria-activedescendant` at all.
   */
  #setActive(option: HTMLElement | null): void {
    const activeId = option ? ensureId(option, "stimeo-ms-opt") : null;
    this.#active = option && activeId ? { id: activeId, value: this.#optionValue(option) } : null;
    for (const candidate of this.optionTargets) {
      candidate.toggleAttribute("data-active", candidate === option);
    }
    // Virtual focus never triggers the browser's native focus-scrolling, so a
    // scrollable list must follow the active option itself (list-only scroll).
    const list = this.#lists.current;
    if (option && list) scrollOptionIntoView(list, option);
    this.#reflectActiveDescendant(activeId);
  }

  /** Repairs only active identity before a key; the fallback waits for the target callback. */
  #reconcileActiveForInteraction(): void {
    if (!this.#active) return;
    const resolved = this.#activeOption;
    const active = resolved && !resolved.hidden ? resolved : null;
    const marked = this.optionTargets.filter((candidate) => candidate.hasAttribute("data-active"));
    const idref = this.#resolveInput()?.getAttribute("aria-activedescendant");
    if (!active || marked.length !== 1 || marked[0] !== active || idref !== active.id) {
      this.#setActive(active);
    }
  }

  /**
   * Reflects whether the open list currently has no visible option targets, on
   * the root's state attribute and on the regions declared for that state.
   */
  #reflectEmpty(): void {
    const empty =
      this.#lists.current !== null && !this.#isClosed && this.#visibleOptions.length === 0;
    this.element.toggleAttribute(`data-${this.identifier}-empty`, empty);
    this.#emptyRegion.reflect(this.element, empty);
  }

  /**
   * Mirrors the selected values into named hidden inputs under the `fields`
   * target so the selection submits with a normal form (parity with tags-input), and
   * empties an earlier target still held, so the form submits the selection once.
   * Returns the target whose fields changed. When the
   * `form` value is set, each input gets a matching `form` attribute so the picker
   * can submit with a `<form>` it lives outside of.
   */
  #syncFields(): HTMLElement | null {
    const options = { name: this.nameValue, form: this.formValue };
    return mirrorValues(this.#fieldSets, this.#values, options);
  }

  /** Settles the selection before its field, announcement and custom reports. */
  #publishSelection(
    selected: boolean,
    label: string,
    value: string,
    reason: StateReason = "user",
    afterFocus = false,
  ): boolean {
    const values = this.#values;
    const changed = !this.#sameSelection(this.#selectionValues, values);
    const changedFields = this.#syncFields();
    this.#selectionValues = values;
    this.#selectionChips = this.#chipsByValue;
    if (!changed) return true;
    const token = this.#moves.record();
    if (changedFields) commitField(changedFields);
    if (!this.#moves.isLatest(token)) return false;
    this.#announceTransition(selected, label, value, values.length, afterFocus);
    if (!this.#moves.isLatest(token)) return false;
    this.dispatch("change", { detail: { values, reason } });
    return this.#moves.isLatest(token);
  }

  /** Keeps exactly one chip remove button tabbable after the set changes. */
  #refreshRoving(): void {
    this.#chipRow.ensureTabStop();
  }

  /**
   * Sends one localized selection transition through the page's shared announcer.
   *
   * @stimeoRuntimeOnly The texts word the one announcement of this change.
   */
  #announceTransition(
    selected: boolean,
    label: string,
    value: string,
    count: number,
    afterFocus = false,
  ): void {
    const template = selected ? this.announceTextValue : this.announceRemovedTextValue;
    announce(fillTemplate(template, { label, value, count }), { afterFocus });
  }

  /** Whether two arrays represent the same selection set, independent of DOM order. */
  #sameSelection(left: readonly string[], right: readonly string[]): boolean {
    if (left.length !== right.length) return false;
    const a = [...left].sort();
    const b = [...right].sort();
    return a.every((value, index) => value === b[index]);
  }

  /** Closes the list on a click outside the controller element. */
  readonly #onOutsideClick = (event: MouseEvent): void => {
    if (!this.#isClosed && !this.element.contains(event.target as Node)) this.close();
  };

  /** Trimmed visible label of an option. */
  #optionLabel(option: HTMLElement): string {
    return (option.textContent ?? "").trim();
  }

  /** An option's stable value: its `data-value`, else its display label. */
  #optionValue(option: HTMLElement): string {
    return option.dataset.value ?? this.#optionLabel(option);
  }

  /** Options not hidden by the current filter. */
  get #visibleOptions(): HTMLElement[] {
    return this.#lists.current ? this.optionTargets.filter((option) => !option.hidden) : [];
  }

  /**
   * The current target of the active option, never a detached node reference: the one with its
   * `id`. A generated `id` stays with its element, where a morph can render another option: that
   * one names the option only together with its value, which finds the option elsewhere too.
   */
  get #activeOption(): HTMLElement | null {
    const active = this.#active;
    if (!active || !this.#lists.current) return null;
    const { id, value } = active;
    const named = this.optionTargets.find((option) => option.id === id);
    const isValued = (option: HTMLElement) => this.#optionValue(option) === value;
    if (named && (authoredId(named) || isValued(named))) return named;
    return this.optionTargets.find((option) => !authoredId(option) && isValued(option)) ?? null;
  }

  /** Options currently selected. */
  get #selectedOptions(): HTMLElement[] {
    return this.optionTargets.filter((option) => option.getAttribute("aria-selected") === "true");
  }

  /** Selected values in option order. */
  get #values(): string[] {
    return this.#selectedOptions.map((option) => this.#optionValue(option));
  }

  /**
   * Normalized cardinality cap: zero and below are unlimited; a positive value floors,
   * never below 1.
   */
  get #selectionLimit(): number {
    if (this.#safeMax <= 0) return 0;
    return Math.max(1, Math.floor(this.#safeMax));
  }

  /**
   * Whether the list is currently hidden. A `hidden` a morph wrote on it says nothing until
   * {@link #settle} has answered it.
   */
  get #isClosed(): boolean {
    const list = this.#lists.current;
    return list && !this.#hidden.displaced(list) ? list.hidden !== false : !this.#open;
  }
  /** Current `max` declaration resolved against its numeric contract. */
  get #safeMax(): number {
    return this.#numbers.read(
      this,
      "max",
      this.maxValue,
      MultiSelectController.values.max.default,
      MultiSelectController.valueConstraints.max,
    );
  }
}
