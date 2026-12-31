import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { hasModifierChord, isReservedArrowChord } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { AuthoredMutationWatcher } from "../utils/authored_mutation_watcher";
import { DetachGate } from "../utils/detach_gate";
import { isHandedOver } from "../utils/element_morphs";
import { commitField, mirrorValue } from "../utils/field_mirror";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { MoveCounter } from "../utils/move_counter";
import { scrollOptionIntoView } from "../utils/option_scroll";
import { OwnedText } from "../utils/owned_text";
import type { StateReason } from "../utils/state_reason";
import { targetSelector } from "../utils/target_selector";
import { findTypeaheadMatch, isTypeaheadKey, Typeahead } from "../utils/typeahead";

/** Option attributes a page can rewrite in place that move the published selection. */
const OBSERVED_ATTRIBUTES = ["aria-selected", "data-value"];

/** The published selection: the selected option and the value its field submits. */
interface Selection {
  readonly option: HTMLElement | null;
  readonly value: string;
}

/**
 * Headless, accessible select-only listbox behavior.
 *
 * Markup contract (identifier: `stimeo--listbox`):
 *   <div data-controller="stimeo--listbox">
 *     <span id="lb-label">Favorite fruit</span>
 *     <button type="button" id="lb-trigger" role="combobox" aria-haspopup="listbox"
 *             aria-expanded="false" aria-controls="lb-list"
 *             aria-labelledby="lb-label lb-value"
 *             data-stimeo--listbox-target="trigger"
 *             data-action="click->stimeo--listbox#toggle
 *                          keydown->stimeo--listbox#onTriggerKeydown">
 *       <span id="lb-value" data-stimeo--listbox-target="value">Choose…</span>
 *     </button>
 *     <ul id="lb-list" role="listbox" aria-label="Options" hidden
 *         data-stimeo--listbox-target="list">
 *       <li id="opt-1" role="option" aria-selected="false" data-value="1"
 *           data-stimeo--listbox-target="option"
 *           data-action="click->stimeo--listbox#select">Option 1</li>
 *       <!-- more options -->
 *     </ul>
 *     <input type="hidden" data-stimeo--listbox-target="field" />
 *   </div>
 *
 * Implements the WAI-ARIA APG **Listbox** pattern in its collapsed
 * (Select-Only Combobox) form. Focus stays on the trigger; the active option is
 * tracked with `aria-activedescendant` rather than by moving DOM focus. For a
 * text-filtered popup use `stimeo--combobox`; for multiple selection use
 * `stimeo--multi-select`.
 *
 * `change` dispatches `{ value: string, option: HTMLElement, reason: StateReason }`
 * whenever the controller moves the selection itself — `reason` tells a user's
 * choice from an `api` call. `reconcile` dispatches
 * `{ value: string, option: HTMLElement | null }` — the `value` and `option` of
 * `change`, with `option: null` and `value: ""` once nothing is selected — when the
 * page moves the selection instead.
 *
 * User `change` reports compare the resulting state with the last published
 * state. A pending page write handled in the same script joins that confirmation;
 * a browser-delivered listener may settle it first as `reconcile`. Confirming
 * the last published state reports nothing.
 *
 * A synchronous subscriber that confirms another state replaces reports still
 * pending for the outer confirmation. Reading state or confirming it unchanged
 * does not replace them. An event already being dispatched cannot be recalled.
 *
 * @remarks
 * Behavior only. Static placement is the consumer's CSS; dynamic placement is
 * delegated to the opt-in `stimeo-ui/positioning` module. The look is keyed off
 * `aria-selected` / `data-active`. Because `role="combobox"` is not named by its
 * contents, give the trigger an accessible name via `aria-labelledby` (a visible
 * label plus the value span) or `aria-label`.
 *
 * Behavior provided:
 * - Open/close the list, syncing `aria-expanded` and the list's `hidden`.
 * - `ArrowDown`/`ArrowUp` (wrapping), `Home`/`End`, and printable-character
 *   typeahead move the active option; opening picks the selected option (else
 *   the first).
 * - Single selection syncs `aria-selected`, reflects the label into the trigger
 *   value and the field's value, and dispatches `stimeo--listbox:change` plus a
 *   native bubbling `change` on the field when its value actually changed.
 *   Making the field a validatable mirror (`<input type="text" hidden required>`
 *   instead of `type="hidden"`) lets `stimeo--form-validation` enforce native
 *   constraints on the committed value with no extra JavaScript.
 * - With nothing selected the trigger value shows `placeholder` when it is set,
 *   else the text it held before the controller first wrote into it; it keeps no
 *   text of an option that is not selected. A value the page rewrote, or added an
 *   element to, after the controller wrote into it is the page's instead, and stays
 *   exactly as the page left it until the next selection.
 * - A selection the page moves — the selected option removed or dropped from the
 *   targets, a morph or a script writing an option's `aria-selected` or the
 *   selected option's `data-value`, a selected option that arrives ahead of the
 *   selection — updates the label and the field silently and dispatches
 *   `stimeo--listbox:reconcile`: once per batch, and only when the selected
 *   option or its value differs from the selection last settled (on connect, by
 *   a selection — a user's choice or a `select()` call — or by the previous
 *   `reconcile`). Connecting reports nothing, except a selection that changed as
 *   the element moved within the page. While connected a `MutationObserver`
 *   watches the options' `aria-selected` and `data-value`; `disconnect()`
 *   releases it.
 * - Across a Turbo morph the trigger's `id` says that it is still the same field: an open list
 *   and the active option stay. The selection is the server's.
 * - `Enter`/`Space` select and close; `Escape` and outside click / `Tab` close;
 *   closing via select/Escape returns focus to the trigger.
 */
export class ListboxController extends Controller<HTMLElement> {
  /** Selection labels retain the empty-state wording in the DOM record. */
  readonly #labelText = new OwnedText(`data-${this.identifier}-owns-label`);
  readonly #moves = new MoveCounter();
  #connectionGeneration = 0;
  static override targets = ["trigger", "value", "list", "option", "field"];
  static override values = {
    placeholder: { type: String, default: "" },
  };
  static actions = ["close", "onTriggerKeydown", "open", "select", "toggle"] as const;
  static events = ["change", "reconcile"] as const;

  declare readonly triggerTargets: HTMLElement[];
  declare readonly valueTargets: HTMLElement[];
  declare readonly listTargets: HTMLElement[];
  declare readonly optionTargets: HTMLElement[];
  declare readonly fieldTargets: HTMLInputElement[];
  declare placeholderValue: string;

  /** Stable ID of the active option; DOM targets are resolved afresh before use. */
  #activeId: string | null = null;
  /** The `data-value` of the active option, which tells it from another one with its ID. */
  #activeValue: string | undefined;
  /** Target ID order captured while an option is active, used only for removal fallback. */
  #activeOrder: string[] = [];
  /**
   * Collapses the target callbacks, Value changes and observed option writes of
   * one DOM mutation into a single pass; refused before `connect()` and after
   * `disconnect()`.
   */
  readonly #reconcile = new MicrotaskCoalescer(() => this.#reconcileOptions());
  /** Settles once on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle());
  /** Watches the option attributes a page can rewrite in place; set while connected. */
  readonly #observer = new AuthoredMutationWatcher((records) => {
    this.#adoptOptionWrites(records);
    if (this.#concernsOptions(records)) this.#reconcile.schedule();
  });
  /**
   * Borrows selection attributes until an option leaves this scope.
   *
   * @stimeoFollowsServer The choice is a form value, read back from the options.
   */
  readonly #selected = new AttributeLease<HTMLElement>("aria-selected", this, {
    afterMorph: "server",
  });
  /** Options whose selection attributes belong to this controller. */
  readonly #managedOptions = new Set<HTMLElement>();
  /** The selection last settled: on connect, by a selection, or by a reported pass. */
  #settled: Selection = { option: null, value: "" };
  /** The list that shows the open state, and the earlier ones not given back yet. */
  readonly #lists = new HeldTarget(
    this,
    "list",
    () => this.listTargets,
    (list) => {
      // Its own `hidden` can hide a departing list, so the state is read first: one this
      // listbox opened, found hidden, was closed by the page.
      if (list === this.#lists.current) this.#open = !list.hidden;
      this.#listHidden.return(list);
    },
  );
  /** The trigger that shows the open state and the active option, and the earlier ones held. */
  readonly #triggers = new HeldTarget(
    this,
    "trigger",
    () => this.triggerTargets,
    (trigger) => {
      this.#expanded.return(trigger);
      this.#activeDescendant.return(trigger);
    },
  );
  /** The trigger value and the field that carry the selection, which they keep once let go. */
  readonly #labels = new HeldTarget(this, "value", () => this.valueTargets);
  readonly #fields = new HeldTarget(this, "field", () => this.fieldTargets);
  /** The open state retained while the list is absent. */
  #open = false;
  /** Whether the open state was last applied without a list, so nothing could be active. */
  #listless = false;
  /** Borrows `hidden` on the list, to give back when an element stops being the list. */
  readonly #listHidden = new AttributeLease<HTMLElement>("hidden", this);
  /**
   * Borrows `aria-expanded` on the trigger, to give back when an element stops being the
   * trigger.
   */
  readonly #expanded = new AttributeLease<HTMLElement>("aria-expanded", this);
  /** Borrows `aria-activedescendant` on the trigger, for the same return. */
  readonly #activeDescendant = new AttributeLease<HTMLElement>("aria-activedescendant", this);
  /** Accumulated typeahead query and its idle-reset timer. */
  readonly #typeahead = new Typeahead();

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();
  /** Tells a move within the page, which an open list stays open through, from a detach. */
  readonly #gate = new DetachGate();

  /**
   * Establishes the ARIA baseline, settles the selection without reporting it,
   * starts closed, and listens for outside clicks. A listbox that only moved within the page
   * goes on as it was, and settles on what a morph brought as after any other morph.
   */
  override connect(): void {
    const isMove = this.#gate.pending;
    this.#gate.cancel();
    const options = new Set(this.optionTargets);
    for (const option of this.#managedOptions) {
      this.#selected.adopt(option, { ifChanged: true });
      if (!options.has(option)) this.#releaseOption(option);
    }
    for (const held of [this.#lists, this.#triggers, this.#labels, this.#fields]) held.connect();
    if (!isMove) {
      this.#normalizeSelection();
      this.close();
      this.#settled = this.#selection();
    }
    this.#listeners.add(document, "click", this.#onOutsideClick, { capture: true });
    this.#reconcile.activate();
    this.#morphs.observe(this.element);
    if (isMove) this.#morphs.schedule();
    this.#observeOptions();
  }

  /**
   * Establishes an inactive baseline for a late option, then re-applies the
   * selection baseline and re-resolves active identity once the batch is in.
   */
  optionTargetConnected(option: HTMLElement): void {
    if (!this.#managedOptions.has(option)) option.removeAttribute("data-active");
    this.#reconcile.schedule();
  }

  /** Returns a departing option's selection attribute and removes its active output. */
  optionTargetDisconnected(option: HTMLElement): void {
    if (!this.scope.containsElement(option) || !this.optionTargets.includes(option)) {
      this.#flushMutations();
      this.#releaseOption(option);
    }
    this.#reconcile.schedule();
  }

  /** Releases one option without rewinding the label or the field's content. */
  #releaseOption(option: HTMLElement): void {
    this.#managedOptions.delete(option);
    this.#selected.return(option);
    option.removeAttribute("data-active");
  }

  /** Brings a trigger inserted or replaced at runtime to the open state. */
  triggerTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /**
   * Gives a trigger that is no longer a target back the `aria-expanded` and
   * `aria-activedescendant` its markup carried, unless the page rewrote them after this
   * listbox did, and brings the trigger that stays to the open state.
   */
  triggerTargetDisconnected(trigger: HTMLElement): void {
    this.#triggers.depart(trigger);
    this.#reconcile.schedule();
  }

  /** Brings a list inserted or replaced at runtime to the open state. */
  listTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /**
   * Gives a list that is no longer a target back the `hidden` its markup carried, unless
   * the page rewrote it after this listbox did, and brings the list that stays to the
   * open state.
   */
  listTargetDisconnected(list: HTMLElement): void {
    this.#lists.depart(list);
    this.#reconcile.schedule();
  }

  /** Fills a form field inserted or replaced at runtime with the current selection. */
  fieldTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Brings the field that stays to the current selection when an earlier one leaves. */
  fieldTargetDisconnected(field: HTMLInputElement): void {
    this.#fields.depart(field);
    this.#reconcile.schedule();
  }

  /** Writes the current selection into a trigger value inserted or replaced at runtime. */
  valueTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Brings the trigger value that stays to the current selection when an earlier one leaves. */
  valueTargetDisconnected(label: HTMLElement): void {
    this.#labels.depart(label);
    this.#reconcile.schedule();
  }

  /**
   * Re-renders the empty-selection label when application code (or a Turbo morph)
   * changes `placeholder` at runtime.
   */
  placeholderValueChanged(): void {
    this.#reconcile.schedule();
  }

  /**
   * Brings the authored DOM to the shape the APG requires, and derives the state
   * that follows from the selection.
   *
   * Three things happen, and only these three — which option is chosen is the
   * author's, and is never changed:
   *
   * 1. Every option gets an explicit value. APG has every selectable but unselected
   *    option carry `aria-selected="false"`; the controller writes it rather than
   *    relying on the role's implicit default.
   * 2. At most one stays `true`. The first in DOM order wins, since that is the
   *    only deterministic reading of "which one did the author mean"; an option
   *    the page inserts ahead of the selection, already selected, takes it over.
   * 3. The trigger label and the hidden field are derived from that selection,
   *    an empty one included. Without this the widget announces a choice it does
   *    not submit: the popup says "Banana", the trigger still says "Choose…", and
   *    the form posts "".
   *
   * Nothing is reported here: `connect()` describes the initial state, and a
   * page-driven pass reports a moved selection itself. The scan is the `option`
   * target set: a `role="option"` without the target is outside the contract and
   * is neither counted nor written.
   */
  #normalizeSelection(): void {
    const selected = this.optionTargets.find(
      (option) => option.getAttribute("aria-selected") === "true",
    );
    this.#applySelection(selected);
  }

  /**
   * The pass the page's changes run: the selection is normalized and mirrored,
   * the active option re-resolved, then a selection that moved is reported. The
   * report comes last, so options a subscriber rewrites are the next pass's to
   * settle.
   */
  #reconcileOptions(): void {
    this.#normalizeSelection();
    this.#reconcileOpenState();
    this.#reconcileActive();
    // The trigger shows the state of the popup from here on, whichever item it stands for.
    this.#triggers.renew();
    this.#reportMove();
  }

  /**
   * Brings the popup in line with what a morph rendered. It stays open while the trigger stands
   * for the same item and the server renders the `aria-expanded` it rendered before; another one
   * decides the state, as does a list the page hid. The selection is the server's.
   */
  #settle(): void {
    const trigger = this.#triggers.resolve();
    const list = this.#lists.current;
    const wasOpen = this.#open;
    if (this.#triggers.isOther || (trigger && this.#expanded.isOther(trigger))) this.#open = false;
    else if (trigger && this.#expanded.displaced(trigger)) {
      this.#open = trigger.getAttribute("aria-expanded") === "true";
    } else if (list?.hidden && !this.#listHidden.isOther(list)) this.#open = false;
    this.#reflectOpenState();
    if (this.#open) this.#settleActive(wasOpen);
    this.#reconcileOptions();
  }

  /**
   * Finds the active option again in the options a morph rendered. It is the one with the same
   * `id` and `data-value`. Where its element stands for another option now, or the server opened
   * the list, the list starts at the selected option as {@link open} does.
   */
  #settleActive(wasOpen: boolean): void {
    const id = this.#activeId;
    const value = this.#activeValue;
    const options = this.optionTargets;
    const index = options.findIndex(
      (option) => option.dataset.value === value && (option.id || null) === id,
    );
    if (!wasOpen || (index === -1 && options.some((option) => option.id === id))) {
      this.#activateInitialOption();
    } else if (index !== -1 && (id !== null || value !== undefined)) this.#setActive(index);
  }

  /**
   * Transfers the open state before handling an interaction or a target change.
   * The visibility of the previous list includes later page writes. While no list
   * is present, the trigger still describes the retained open state.
   */
  #reconcileOpenState(): void {
    this.#open = !this.#isClosed;
    const listless = this.#listless;
    this.#triggers.take();
    if (this.#lists.take()) this.#reflectOpenState();
    else this.#reflectExpanded();
    if (listless && !this.#listless && this.#open && this.#activeId === null) {
      this.#activateInitialOption();
    }
  }

  /** Shows the current list while open, hides an earlier one, and says so on the trigger. */
  #reflectOpenState(): void {
    this.#listless = this.#lists.current === null;
    this.#lists.each((list, isCurrent) =>
      this.#listHidden.write(list, isCurrent && this.#open ? null : ""),
    );
    this.#reflectExpanded();
  }

  /** Writes the open state onto the trigger that is first, and onto earlier ones. */
  #reflectExpanded(): void {
    this.#triggers.each((trigger) => this.#expanded.write(trigger, String(this.#open)));
  }

  /**
   * Reports the selection as `reconcile` when its option or value differs from the
   * selection last settled. The settled selection is replaced before dispatching,
   * so a move a subscriber makes is measured against what it was told.
   */
  #reportMove(): void {
    const { option, value } = this.#selection();
    if (option === this.#settled.option && value === this.#settled.value) return;
    this.#settled = { option, value };
    this.dispatch("reconcile", { detail: { value, option } });
  }

  /** The selected option target, if any, and the value its field submits. */
  #selection(): Selection {
    const option =
      this.optionTargets.find((candidate) => candidate.getAttribute("aria-selected") === "true") ??
      null;
    return { option, value: option ? this.#optionValue(option) : "" };
  }

  /**
   * Releases the outside-click listener and the option observer, drops a queued
   * pass, and clears the typeahead timer unless the element is only on the way to
   * another place on the page.
   */
  override disconnect(): void {
    this.#flushMutations();
    this.#connectionGeneration += 1;
    this.#reconcile.cancel();
    this.#morphs.disconnect();
    this.#observer.disconnect();
    this.#listeners.dispose();
    // The typeahead keeps its idle reset in a `SafeTimeout` of its own, so this is
    // the only teardown that reaches it — there is no controller-level registry to
    // fall back on. Every timer this controller can schedule lives in there.
    const letGo = () => this.#typeahead.reset();
    if (this.element.isConnected) this.#gate.disconnected(this, letGo);
    else letGo();
  }

  /**
   * Toggles the list on a real mouse click. Keyboard activation of the
   * `<button>` also fires a click (`detail === 0`); the keydown handler already
   * drives that, so the synthetic click is ignored to avoid double-toggling.
   */
  toggle(event: MouseEvent): void {
    if (event.detail === 0) return;
    if (this.#isClosed) {
      this.open();
    } else {
      this.close();
    }
  }

  /** Yields claimed keys; otherwise routes the APG select-only keyboard model. */
  onTriggerKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    if (isReservedArrowChord(event)) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;
    this.#reconcileOpenState();
    if (!this.#isClosed) this.#reconcileActive();
    const options = this.#lists.current ? this.optionTargets : [];
    const length = options.length;
    const activeIndex = this.#findActiveIndex(options);
    if (this.#isClosed) {
      switch (event.key) {
        case "Enter":
        case " ":
        case "ArrowDown":
        case "ArrowUp":
          event.preventDefault();
          this.open();
          break;
        default:
          break;
      }
      return;
    }

    // With no options, only Escape/Tab are meaningful; ignore navigation and
    // typeahead so the active index can never become NaN (`% 0`).
    if (length === 0 && event.key !== "Escape" && event.key !== "Tab") {
      return;
    }

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        this.#setActive((activeIndex + 1) % length);
        break;
      case "ArrowUp":
        event.preventDefault();
        this.#setActive(activeIndex < 0 ? length - 1 : (activeIndex - 1 + length) % length);
        break;
      case "Home":
        event.preventDefault();
        this.#setActive(0);
        break;
      case "End":
        event.preventDefault();
        this.#setActive(length - 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        this.#commitActive();
        break;
      case "Escape":
        // The entry guard already yields a press another handler owned. A press
        // during IME composition never dismisses, keeping one rule across the
        // widgets (the trigger is a button, so composition does not start here).
        // The repeats of a held key are consumed and close nothing.
        if (event.isComposing) break;
        event.preventDefault();
        if (event.repeat) break;
        this.close();
        this.#triggers.current?.focus();
        break;
      case "Tab":
        // Let focus leave naturally; just don't keep a stale popup open.
        this.close();
        break;
      default:
        if (isTypeaheadKey(event)) {
          event.preventDefault();
          this.#typeaheadTo(options, activeIndex, event.key);
        }
        break;
    }
  }

  /** Selects an owned option and closes; element calls return focus only from inside. */
  select(source: Event | HTMLElement): void {
    const { event, host, origin, reason } = actionSource(source);
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    const option = host?.closest<HTMLElement>(targetSelector(this.identifier, "option"));
    if (!option || !this.optionTargets.includes(option)) return;
    const focus = event !== null || this.element.contains(document.activeElement);
    if (!this.#selectOption(option, reason)) return;
    this.close();
    if (focus && (event !== null || this.element.contains(document.activeElement))) {
      this.#triggers.current?.focus();
    }
  }

  /** Opens the list and activates the selected option (else the first). */
  open(): void {
    if (!this.#triggers.resolve()) return;
    this.#lists.take();
    this.#open = true;
    this.#reflectOpenState();
    if (this.#lists.current) this.#activateInitialOption();
  }

  /** Activates the selected option, or the first when none is selected. */
  #activateInitialOption(): void {
    const selected = this.optionTargets.findIndex(
      (option) => option.getAttribute("aria-selected") === "true",
    );
    this.#setActive(selected === -1 ? 0 : selected);
  }

  /** Closes the list, clears the active option, and resets the typeahead buffer. */
  close(): void {
    this.#triggers.take();
    this.#lists.take();
    this.#open = false;
    this.#reflectOpenState();
    this.#setActive(-1);
    this.#typeahead.reset();
  }

  /** Commits the active option (keyboard) and closes, returning focus. */
  #commitActive(): void {
    const options = this.optionTargets;
    const activeIndex = this.#findActiveIndex(options);
    const option = options[activeIndex];
    if (option) this.#selectOption(option);
    this.close();
    this.#triggers.current?.focus();
  }

  /** Applies selection: `aria-selected`, trigger label, hidden field, `change`. */
  #selectOption(option: HTMLElement, reason: StateReason = "user"): boolean {
    const generation = this.#connectionGeneration;
    const { value, changedField } = this.#applySelection(option);
    // Settled before anything is reported, so a listener that moves the selection
    // again is measured against this one.
    const changed = option !== this.#settled.option || value !== this.#settled.value;
    this.#settled = { option, value };
    if (!changed) return true;
    const token = this.#moves.record();
    // Matching <select> semantics: only on an actual value change, so
    // form-level behaviors — validation re-checks, auto-submit — hear the
    // commit without knowing this widget.
    if (changedField) commitField(changedField);
    if (generation !== this.#connectionGeneration || !this.#moves.isLatest(token)) return false;
    this.dispatch("change", { detail: { value, option, reason } });
    return this.#moves.isLatest(token);
  }

  /**
   * Writes `option` — or, when it is `undefined`, no selection — into
   * `aria-selected`, the trigger label and the hidden field. Emits nothing: a
   * commit — a user's choice or a `select()` call — and a page-driven pass each
   * report it their own way, and `connect()` only describes the state it finds.
   */
  #applySelection(option: HTMLElement | undefined): {
    value: string;
    changedField: HTMLInputElement | null;
  } {
    this.#flushMutations();
    for (const candidate of this.optionTargets) {
      this.#writeSelection(candidate, candidate === option ? "true" : "false");
    }
    this.#flushMutations();
    const value = option ? this.#optionValue(option) : "";
    this.#labels.show((label) => this.#renderLabel(label, option));
    return { value, changedField: mirrorValue(this.#fields, value) };
  }

  /**
   * Keeps the trigger value on the selection: the selected option's text, or, with
   * nothing selected, `placeholder` when it is set, else the text the value held
   * before this controller first wrote into it.
   *
   * The value is this controller's only while it holds the text last written into
   * it and nothing else — `owns-label` carries `["text", original, written]`,
   * including the text it held before. A value the page rewrote or added an element
   * to after that — the record is still there but its written text does not match —
   * is the page's: with nothing selected it is left exactly as it is, `placeholder`
   * or not, and the next selection remembers its text before replacing it. A value
   * with no record at all — the author's, or one a morph put back without the
   * record — is taken over the same way by `placeholder` or by a selection. A value
   * that only ever showed a selection has no text of its own to return to, so it is
   * emptied rather than left naming an option that is not selected.
   *
   * @stimeoRenderRoot
   */
  #renderLabel(label: HTMLElement, option: HTMLElement | undefined): void {
    const owned = this.#labelText.owns(label);
    if (option === undefined && !owned && this.#labelText.hasRecord(label)) return;
    const text = option ? this.#optionLabel(option) : this.placeholderValue || null;
    if (text === null) {
      this.#labelText.restore(label);
      return;
    }
    const current = (label.textContent ?? "").trim();
    // Text that already shows this selection is not an empty-state label.
    const original = owned
      ? undefined
      : option === undefined || current !== text
        ? current
        : (this.#labelText.read(label)?.original ?? "");
    this.#labelText.write(label, text, original);
  }

  /** An option's visible label: its own text, trimmed. */
  #optionLabel(option: HTMLElement): string {
    return (option.textContent ?? "").trim();
  }

  /** The value an option submits: its `data-value`, else its label. */
  #optionValue(option: HTMLElement): string {
    return option.dataset.value ?? this.#optionLabel(option);
  }

  /** Watches authored state on this component's targets without discarding page records. */
  #observeOptions(): void {
    this.#observer.observe(this.element, {
      subtree: true,
      attributes: OBSERVED_ATTRIBUTES,
    });
  }

  /**
   * Whether any record is about one of this listbox's own options. A widget nested
   * inside it writes the same attributes on its own elements, and those are no
   * reason to reconcile the listbox.
   */
  #concernsOptions(records: readonly MutationRecord[]): boolean {
    const options = new Set<Node>(this.optionTargets);
    return records.some((record) => options.has(record.target));
  }

  /**
   * Takes observed page selection writes, including a repeated owned value, as authored. The
   * observer goes on reporting an option that went over to another listbox, which writes there
   * itself.
   */
  #adoptOptionWrites(records: readonly MutationRecord[]): void {
    for (const record of records) {
      const option = record.target as HTMLElement;
      if (isHandedOver(this, option)) continue;
      if (record.attributeName === "aria-selected" && this.#managedOptions.has(option)) {
        this.#selected.adopt(option);
      }
    }
  }

  /** Expires own claims while keeping queued authored options changes observable. */
  #flushMutations(): void {
    const records = this.#observer.take();
    this.#adoptOptionWrites(records);
    if (this.#concernsOptions(records)) this.#reconcile.schedule();
  }

  /**
   * Marks the option at `index` active via `data-active` and the trigger's
   * `aria-activedescendant`. Pass `-1` to clear it (the attribute is removed, not
   * set to empty, per the APG).
   */
  #setActive(index: number): void {
    const options = this.optionTargets;
    const active = options[index] ?? null;
    // Only the options whose marker actually changes are written, so a held arrow
    // key costs two attribute writes rather than one per option. The whole set is
    // still read: that is what makes a stray marker — one a morph left behind on
    // an element that never re-connected as a target — heal on the next move.
    for (const option of options) {
      const marked = option.hasAttribute("data-active");
      if (option === active) {
        if (!marked) option.setAttribute("data-active", "");
      } else if (marked) {
        option.removeAttribute("data-active");
      }
    }
    this.#activeId = active?.id || null;
    this.#activeValue = active?.dataset.value;
    this.#reflectActiveDescendant(this.#activeId);
    this.#activeOrder = active ? options.map((option) => option.id).filter(Boolean) : [];
    // Virtual focus never triggers the browser's native focus-scrolling, so a
    // scrollable list must follow the active option itself (list-only scroll).
    const list = this.#lists.current;
    if (active && list) scrollOptionIntoView(list, active);
  }

  /** Points the trigger that is first, and earlier ones, at the active option, or at none. */
  #reflectActiveDescendant(id: string | null): void {
    this.#triggers.each((trigger) => this.#activeDescendant.write(trigger, id));
  }

  /** Resolves active state against the current target collection. */
  #reconcileActive(): void {
    if (this.#isClosed) {
      this.#setActive(-1);
      return;
    }
    // An absent trigger or list comes back to the option that was active.
    const trigger = this.#triggers.current;
    if (!trigger || !this.#lists.current) {
      this.#reflectActiveDescendant(null);
      return;
    }

    const options = this.optionTargets;
    const currentIndex = this.#findActiveIndex(options);
    if (currentIndex >= 0) {
      const active = options[currentIndex] ?? null;
      const marked = options.filter((option) => option.hasAttribute("data-active"));
      const stateMatches =
        this.#activeId === (active?.id || null) &&
        marked.length === 1 &&
        marked[0] === active &&
        trigger.getAttribute("aria-activedescendant") === (active?.id || null);

      if (stateMatches) {
        // Keep the deletion fallback snapshot current without re-scrolling the
        // already-active option before every keyboard command.
        this.#activeOrder = options.map((option) => option.id).filter(Boolean);
      } else {
        this.#setActive(currentIndex);
      }
      return;
    }

    const activeId = trigger.getAttribute("aria-activedescendant") ?? this.#activeId;
    this.#setActive(this.#findFallbackIndex(options, activeId));
  }

  /** Finds the live target carrying the stable ID, or the active marker for an ID-less option. */
  #findActiveIndex(options: readonly HTMLElement[]): number {
    const activeId =
      this.#triggers.current?.getAttribute("aria-activedescendant") ?? this.#activeId;
    if (activeId) return options.findIndex((option) => option.id === activeId);
    return options.findIndex((option) => option.hasAttribute("data-active"));
  }

  /** Chooses a surviving former successor, then a former predecessor. */
  #findFallbackIndex(options: readonly HTMLElement[], activeId: string | null): number {
    const oldIndex = this.#activeOrder.indexOf(activeId ?? "");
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
   * Advances the typeahead query and activates the next matching option.
   *
   * The search resumes just after the active option so repeating a character
   * cycles through the options starting with it, rather than re-activating the
   * same first match on every press.
   */
  #typeaheadTo(options: HTMLElement[], activeIndex: number, char: string): void {
    const index = findTypeaheadMatch(options, activeIndex, this.#typeahead.push(char));
    if (index !== -1) this.#setActive(index);
  }

  /** Closes on an outside click before an inside handler can detach its target. */
  readonly #onOutsideClick = (event: MouseEvent): void => {
    if (!this.#isClosed && !this.element.contains(event.target as Node)) this.close();
  };

  /**
   * Whether the list is currently hidden. A `hidden` a morph wrote on it says nothing until
   * {@link #settle} has answered it.
   */
  get #isClosed(): boolean {
    const list = this.#lists.current;
    return list && !this.#listHidden.displaced(list) ? list.hidden !== false : !this.#open;
  }

  /**
   * Records one changed selection attribute before this controller's mutation watcher
   * receives it.
   */
  #writeSelection(target: HTMLElement, value: string | null): void {
    this.#managedOptions.add(target);
    this.#selected.write(target, value, () => {
      this.#observer.claim(target, "aria-selected", value);
    });
  }
}
