import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { hasModifierChord, isReservedArrowChord, logicalArrowStep } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { AuthoredMutationWatcher } from "../utils/authored_mutation_watcher";
import { isHandedOver } from "../utils/element_morphs";
import { commitField, mirrorValues, writeFields } from "../utils/field_mirror";
import { inheritsFieldsetDisabled } from "../utils/focus_candidate";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { isInteractiveHost } from "../utils/interactive_host";
import { ItemFocus } from "../utils/item_focus";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { MoveCounter } from "../utils/move_counter";
import { RovingTabindex, rovingMove } from "../utils/roving_tabindex";
import type { StateReason } from "../utils/state_reason";

/** Item attributes whose retained-element changes can alter this controller's contract. */
const ITEM_ATTRIBUTES = [
  "aria-pressed",
  "tabindex",
  "data-value",
  "disabled",
  "hidden",
  "type",
  "href",
  "contenteditable",
  "controls",
];

/**
 * Headless, accessible toggle-button group behavior.
 *
 * Markup contract (identifier: `stimeo--toggle-group`):
 *   <div data-controller="stimeo--toggle-group"
 *        data-stimeo--toggle-group-mode-value="single"
 *        data-stimeo--toggle-group-name-value="styles[]"
 *        role="group" aria-label="Text style">
 *     <div data-stimeo--toggle-group-target="fields"></div>
 *     <button type="button" aria-pressed="true" tabindex="0" data-value="bold"
 *             data-stimeo--toggle-group-target="item">Bold</button>
 *     <!-- more items; exactly one navigable item has tabindex=0 -->
 *   </div>
 *
 * Implements the WAI-ARIA APG **Button (toggle)** pattern with **Toolbar**-style
 * roving navigation. Each item's pressed state is `aria-pressed` (the accessible
 * name never changes); the group is a single Tab stop. For strict mutually
 * exclusive selection with radio semantics, use `stimeo--radio-group` instead.
 *
 * `change` dispatches `{ value: string, pressed: boolean, values: string[], reason: StateReason }`;
 * `reconcile` dispatches `{ values: string[] }`.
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
 * Behavior only — the consumer styles off `[aria-pressed="true"]`. A supported
 * item is either `<button type="button">` or a non-interactive host such as
 * `<div role="button">`; other native interactive elements retain their own
 * activation model and this controller stands down on them.
 *
 * Click handling and keydown handling are delegated from the group, so items
 * added at runtime need only the `item` target. Per-item `data-action` bindings
 * to {@link toggle} and {@link onKeydown} are also accepted and are idempotent
 * when combined with delegation.
 *
 * Behavior provided:
 * - Click (or Space/Enter) toggles an item. In `single` mode pressing one item
 *   releases the others (0 or 1 pressed); `multiple` allows any number.
 * - `ArrowRight`/`ArrowDown` move focus to the next navigable item,
 *   `ArrowLeft`/`ArrowUp` to the previous (wrapping); `Home`/`End` to the
 *   first/last. Native-disabled and hidden items are skipped. ARIA-disabled
 *   items remain discoverable in the roving order but cannot be activated.
 * - `stimeo--toggle-group:change` is dispatched when a user activation or an explicit
 *   `toggle()` call changes the published pressed set. Its detail is
 *   `{ value: string, pressed: boolean, values: string[], reason: StateReason }`, where
 *   `values` is the DOM-ordered value list of every item left pressed. A press
 *   that a listener of its native `change` replaces with a press of its own
 *   dispatches no `change`: the newer press reports itself, so every `change`
 *   describes the set as it is when it goes out.
 * - `stimeo--toggle-group:reconcile` reports a pressed set the page moved
 *   instead — items arriving or leaving, a `mode` change, an in-place
 *   `aria-pressed` or `data-value` write, first-wins in `single` mode, a host
 *   the group stands down on — once per batch, and on connect only for a set
 *   that a morph changed as it moved the group. Its detail is
 *   `{ values: string[] }` alone, unlike `change`: a page-driven move changes
 *   the set, not one item's press.
 * - With a `fields` target the pressed values are mirrored into `name`d hidden
 *   inputs so the group can be submitted and read server-side — one per pressed
 *   item in DOM order, so `single` mode submits 0 or 1. `form` points them at a
 *   `<form>` by id when the group sits outside it. A toggle the user made emits
 *   a native bubbling `change` from the container, the way a form control does,
 *   so `stimeo--auto-submit` and form-level validation hear it. The mirror is
 *   refreshed silently on connect, on item churn, whenever `mode`, `name` or
 *   `form` changes, and when another element becomes the container.
 */
export class ToggleGroupController extends Controller<HTMLElement> {
  readonly #moves = new MoveCounter();
  #connectionGeneration = 0;
  static override targets = ["item", "fields"];
  static override values = {
    mode: { type: String, default: "multiple" },
    name: { type: String, default: "values[]" },
    form: { type: String, default: "" },
  };
  static actions = ["onKeydown", "toggle"] as const;
  static events = ["change", "reconcile"] as const;

  declare readonly itemTargets: HTMLElement[];
  declare readonly fieldsTargets: HTMLElement[];
  declare modeValue: string;
  declare nameValue: string;
  declare formValue: string;

  /** @stimeoFollowsServer The choice is a form value, read back from the items. */
  readonly #pressed = new AttributeLease<HTMLElement>("aria-pressed", this, {
    afterMorph: "server",
  });
  readonly #tabindex = new AttributeLease<HTMLElement>("tabindex", this);
  readonly #roving = new RovingTabindex(
    () => this.#managedTargets,
    (item, value) => this.#writeAttribute(item, "tabindex", String(value)),
  );
  /** The items in document order; one that leaves the group gets its own attributes back. */
  readonly #items = new HeldTargets(
    this,
    "item",
    () => this.itemTargets,
    (item) => this.#releaseItem(item),
  );
  /** The container that submits the pressed values, and the earlier ones still held. */
  readonly #fieldSets = new HeldTarget(this, "fields", () => this.fieldsTargets);
  readonly #handledEvents = new WeakSet<Event>();
  readonly #managedItems = new Set<HTMLElement>();
  /** One pass per batch of item, Value, and retained-element changes. */
  readonly #pass = new MorphRenderWatcher(() => this.#reconcileDom(), { acrossMoves: true });
  readonly #observer = new AuthoredMutationWatcher((records) => {
    this.#releaseAuthoredPressed(records);
    this.#pass.schedule();
  });
  /** Where the focus goes from an item that a morph takes. */
  readonly #itemFocus = new ItemFocus(() => this.itemTargets);
  #connected = false;
  /**
   * The pressed set last published: read on connect, unless a morph moved the group, then
   * committed or reported.
   */
  #committedValues: string[] = [];

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  /**
   * Normalizes state and establishes one roving entry point. A single authored
   * `tabindex="0"` survives reconnect; otherwise the first pressed, navigable
   * item wins, falling back to the first navigable item. The pressed set it
   * settles on is the one a later move is measured from; connecting reports
   * nothing. As a morph moves the group, the pass it resumes measures from the
   * set published last.
   */
  override connect(): void {
    this.#releaseDefaultsRewrittenWhileAway();
    this.#fieldSets.connect();
    this.#items.connect();
    const authoredStops = this.#items.all.filter(
      (item) =>
        this.#isSupportedHost(item) &&
        item.getAttribute("tabindex") === "0" &&
        this.#isNavigable(item),
    );
    const preferred = authoredStops.length === 1 ? authoredStops[0] : null;

    for (const item of this.#items.all) this.#reconcileHost(item, false);
    this.#normalizeSelection();
    this.#ensureTabStop(preferred);
    this.#mirrorFields(false);
    if (!this.#pass.isResuming(this.element)) this.#committedValues = this.#pressedValues();

    this.#listeners.add(this.element, "click", this.#onClickCapture, { capture: true });
    this.#listeners.add(this.element, "keydown", this.#onKeydownCapture, { capture: true });
    this.#listeners.add(this.element, "click", this.#onClick);
    this.#listeners.add(this.element, "keydown", this.#onKeydown);
    this.#listeners.add(this.element, "focusin", this.#onFocusin);
    this.#connected = true;
    this.#pass.observe(this.element);
    this.#itemFocus.observe(this.element);
    this.#observeMutations();
  }

  /**
   * Releases every listener, the observer, and a pass still queued, while
   * retaining DOM state for Turbo cache/reconnect.
   */
  override disconnect(): void {
    this.#releaseAuthoredPressed(this.#observer.take());
    this.#connectionGeneration += 1;
    this.#connected = false;
    this.#pass.disconnect();
    this.#itemFocus.disconnect();
    this.#listeners.dispose();
    this.#observer.disconnect();
  }

  /** Drops a newly connected item from the Tab sequence before the batch is reconciled. */
  itemTargetConnected(item: HTMLElement): void {
    if (!this.#connected) return;
    this.#reconcileHost(item, true);
    this.#pass.schedule();
  }

  /** Restores attributes owned only while an element is an item, then reconciles the batch. */
  itemTargetDisconnected(item: HTMLElement): void {
    this.#releaseAuthoredPressed(this.#observer.take());
    this.#items.depart(item);
    if (this.#connected) this.#pass.schedule();
  }

  /** Fills a container of the hidden fields that arrives after connect, on the next pass. */
  fieldsTargetConnected(): void {
    this.#pass.schedule();
  }

  /** Lets go of a container that is not one any more, and fills the one that stays. */
  fieldsTargetDisconnected(fields: HTMLElement): void {
    this.#fieldSets.depart(fields);
    this.#pass.schedule();
  }

  /** Reconciles the single-selection invariant when the Stimulus Value changes. */
  modeValueChanged(): void {
    this.#pass.schedule();
  }

  /** Rebuilds the submitted fields when the public name changes at runtime. */
  nameValueChanged(): void {
    this.#pass.schedule();
  }

  /** Repoints the submitted fields when the owning form changes at runtime. */
  formValueChanged(): void {
    this.#pass.schedule();
  }

  /**
   * Toggles the action's item. Per-item action wiring is optional because click
   * is also delegated from the group.
   */
  toggle(source: Event | HTMLElement): void {
    const { event, host, origin, reason } = actionSource(source);
    const item = this.#items.ownerOf(host);
    if (!item) return;
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    if (event?.defaultPrevented) return;
    if (event) this.#handledEvents.add(event);
    this.#toggleItem(item, reason);
  }

  /**
   * Moves focus or activates the action's item. Per-item action wiring is
   * optional because keydown is also delegated from the group.
   */
  onKeydown(event: KeyboardEvent): void {
    const item = event.currentTarget as HTMLElement | null;
    if (!item || !this.#items.includes(item)) return;
    this.#handleKeydown(event, item);
  }

  /** Blocks disabled activation before per-item or consumer event handlers run. */
  readonly #onClickCapture = (event: MouseEvent): void => {
    const item = this.#itemForEventTarget(event.target);
    if (!item || !this.#isSupportedHost(item) || !this.#isActivationDisabled(item)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  /** Blocks disabled keyboard activation while leaving navigation keys available. */
  readonly #onKeydownCapture = (event: KeyboardEvent): void => {
    if (event.key !== " " && event.key !== "Enter") return;
    const item = this.#itemForEventTarget(event.target);
    if (!item || !this.#isSupportedHost(item) || !this.#isActivationDisabled(item)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  /** Delegated click path for static and runtime-added items without actions. */
  readonly #onClick = (event: MouseEvent): void => {
    if (this.#handledEvents.delete(event) || event.defaultPrevented) return;
    const item = this.#itemForEventTarget(event.target);
    if (item) this.#toggleItem(item);
  };

  /** Delegated keydown path for static and runtime-added items without actions. */
  readonly #onKeydown = (event: KeyboardEvent): void => {
    const item = this.#itemForEventTarget(event.target);
    if (item) this.#handleKeydown(event, item);
  };

  /** Keeps programmatic and pointer focus as the group's next Tab entry point. */
  readonly #onFocusin = (event: FocusEvent): void => {
    const item = this.#itemForEventTarget(event.target);
    if (!item || !this.#isNavigable(item)) return;
    this.#setActive(item);
  };

  /** Applies the APG navigation and activation key map to one supported item. */
  #handleKeydown(event: KeyboardEvent, item: HTMLElement): void {
    if (event.defaultPrevented || !this.#isSupportedHost(item)) return;
    if (event.isComposing) return;
    if (isReservedArrowChord(event)) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;

    if (!this.#managedItems.has(item)) this.#reconcileHost(item, true);
    this.#ensureTabStop();
    const items = this.#managedTargets;
    const current = items.indexOf(item);

    if (event.key === " " || event.key === "Enter") {
      if (this.#isActivationDisabled(item)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (item instanceof HTMLButtonElement) {
        if (event.repeat) event.preventDefault();
        return;
      }
      event.preventDefault();
      if (!event.repeat) this.#toggleItem(item);
      return;
    }

    const step = logicalArrowStep(event.key, this.element);
    let destination: HTMLElement | undefined;
    if (step !== 0) {
      destination = this.#nextNavigable(current, step);
    } else if (event.key === "Home") {
      destination = this.#navigableItems[0];
    } else if (event.key === "End") {
      const navigable = this.#navigableItems;
      destination = navigable[navigable.length - 1];
    } else {
      return;
    }

    event.preventDefault();
    if (destination) this.#setActive(destination, true);
  }

  /**
   * Applies one accepted toggle and reports a changed published pressed set. The
   * set it leaves is taken as published before either report goes out, so a
   * listener that presses again or writes `aria-pressed` is measured from it. A
   * listener of the native `change` that presses again has had that newer press
   * reported, so this press's `change` would describe a set that is gone and is
   * not dispatched.
   *
   * @stimeoRuntimeOnly `mode` is the rule this one press follows; the lasting single-press
   *   normalisation is a render root of its own.
   */
  #toggleItem(item: HTMLElement, reason: StateReason = "user"): void {
    if (!this.#isSupportedHost(item) || this.#isActivationDisabled(item)) return;
    const generation = this.#connectionGeneration;
    if (!this.#managedItems.has(item)) this.#reconcileHost(item, true);
    const willPress = !this.#isPressed(item);
    if (this.modeValue === "single") {
      for (const other of this.#managedTargets)
        this.#setPressed(other, other === item && willPress);
    } else {
      this.#setPressed(item, willPress);
    }
    this.#setActive(item);
    const values = this.#pressedValues();
    const previous = this.#committedValues;
    const changed =
      values.length !== previous.length || values.some((value, index) => value !== previous[index]);
    this.#committedValues = values;
    if (!changed) {
      this.#mirrorFields(false);
      return;
    }
    const token = this.#moves.record();
    this.#mirrorFields(true);
    if (generation !== this.#connectionGeneration || !this.#moves.isLatest(token)) return;
    this.dispatch("change", {
      detail: { value: this.#itemValue(item), pressed: willPress, values: [...values], reason },
    });
  }

  /**
   * Mirrors the pressed values into the optional fields container.
   *
   * @stimeoRenderRoot
   */
  #mirrorFields(notify: boolean): void {
    const options = { name: this.nameValue, form: this.formValue };
    const write: typeof writeFields = (container, values) => {
      const removed = [...container.childNodes];
      const changed = writeFields(container, values, options);
      if (changed) {
        this.#observer.claimChildList(container, [...container.childNodes], removed);
      }
      return changed;
    };
    const fields = mirrorValues(this.#fieldSets, this.#pressedValues(), options, write);
    if (fields && notify) commitField(fields);
  }

  /** Repairs authored state while excluding own writes before notifying subscribers. */
  #reconcileDom(): void {
    this.#releaseAuthoredPressed(this.#observer.take());
    for (const item of this.#items.all) this.#reconcileHost(item, true);
    this.#normalizeSelection();
    this.#ensureTabStop();
    this.#mirrorFields(false);
    const authored = this.#observer.take();
    this.#releaseAuthoredPressed(authored);
    if (authored.length > 0) this.#pass.schedule();
    this.#reportMove();
  }

  /** Reports a pressed set that moved since the one this group last published. */
  #reportMove(): void {
    const values = this.#pressedValues();
    const previous = this.#committedValues;
    if (values.length === previous.length && values.every((value, i) => value === previous[i])) {
      return;
    }
    this.#committedValues = values;
    this.dispatch("reconcile", { detail: { values: [...values] } });
  }

  /** Begins or ends ownership according to the item's current host semantics. */
  #reconcileHost(item: HTMLElement, dropFromTabSequence: boolean): void {
    if (!this.#isSupportedHost(item)) {
      this.#releaseItem(item);
      return;
    }
    if (!this.#managedItems.has(item)) {
      this.#managedItems.add(item);
      if (dropFromTabSequence) this.#writeAttribute(item, "tabindex", "-1");
    }
    this.#normalizePressed(item);
  }

  /** Returns authored attributes when the item leaves this group's ownership. */
  #releaseItem(item: HTMLElement): void {
    this.#managedItems.delete(item);
    this.#tabindex.return(item);
    this.#pressed.return(item);
  }

  /** Supplies a missing pressed state and normalizes invalid ARIA tokens. */
  #normalizePressed(item: HTMLElement): void {
    const value = item.getAttribute("aria-pressed");
    if (value !== "true" && value !== "false") this.#writePressed(item, "false");
  }

  /**
   * Makes the first DOM-ordered pressed item the sole pressed item in single mode.
   *
   * @stimeoRenderRoot
   */
  #normalizeSelection(): void {
    if (this.modeValue !== "single") return;
    let found = false;
    for (const item of this.#managedTargets) {
      if (!this.#isPressed(item)) continue;
      if (!found) found = true;
      else this.#setPressed(item, false);
    }
  }

  /** Keeps one navigable Tab stop, preferring current DOM state after initial connect. */
  #ensureTabStop(initialPreference?: HTMLElement | null): void {
    const navigable = this.#navigableItems;
    let active: HTMLElement | undefined;
    if (initialPreference !== undefined) {
      active = initialPreference ?? undefined;
    } else {
      const current = this.#managedTargets.filter(
        (item) => item.tabIndex === 0 && this.#isNavigable(item),
      );
      if (current.length === 1) active = current[0];
    }
    active ??= navigable.find((item) => this.#isPressed(item));
    active ??= navigable[0];
    this.#setActive(active ?? null);
  }

  /** Moves through the full item order until a navigable destination is found. */
  #nextNavigable(fromIndex: number, delta: 1 | -1): HTMLElement | undefined {
    const items = this.#managedTargets;
    let index = fromIndex;
    for (let step = 0; step < items.length; step++) {
      index = rovingMove(index, items.length, delta, "wrap");
      const candidate = items[index];
      if (candidate && this.#isNavigable(candidate)) return candidate;
    }
    return undefined;
  }

  /** Assigns the single roving Tab stop and optionally moves DOM focus. */
  #setActive(item: HTMLElement | null, focus = false): void {
    this.#roving.setActive(this.#managedTargets.indexOf(item as HTMLElement), { focus });
  }

  /** Finds this group's item containing an event target, excluding nested groups. */
  #itemForEventTarget(target: EventTarget | null): HTMLElement | null {
    if (!this.#ownsEventTarget(target)) return null;
    return this.#items.ownerOf(target);
  }

  /**
   * Whether the closest element carrying this controller's identifier around a target is
   * this instance.
   */
  #ownsEventTarget(target: EventTarget | null): boolean {
    return (
      target instanceof Element &&
      target.closest(`[data-controller~="${this.identifier}"]`) === this.element
    );
  }

  /** Hosts whose activation model can be owned without conflicting native behavior. */
  #isSupportedHost(item: HTMLElement): boolean {
    if (item instanceof HTMLButtonElement) return item.type === "button";
    return !isInteractiveHost(item);
  }

  /** Items eligible for roving focus (ARIA-disabled deliberately remains eligible). */
  #isNavigable(item: HTMLElement): boolean {
    if (!this.#isSupportedHost(item) || this.#isHidden(item)) return false;
    if (!(item instanceof HTMLButtonElement)) return true;
    return !item.disabled && !inheritsFieldsetDisabled(item);
  }

  /** Whether hidden applies on the path from an item up to the group root. */
  #isHidden(item: HTMLElement): boolean {
    let current: HTMLElement | null = item;
    while (current && current !== this.element) {
      if (current.hasAttribute("hidden")) return true;
      current = current.parentElement;
    }
    return false;
  }

  /** Whether ARIA, visibility, or native HTML semantics suppress activation. */
  #isActivationDisabled(item: HTMLElement): boolean {
    if (!this.#isNavigable(item)) return true;
    let current: HTMLElement | null = item;
    while (current) {
      if (current.getAttribute("aria-disabled") === "true") return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * Takes in attribute writes the page made while observation stayed active. The observer goes on
   * reporting an item that went over to another group, which writes there itself.
   */
  #releaseAuthoredPressed(records: MutationRecord[]): void {
    for (const record of records) {
      const item = record.target as HTMLElement;
      if (isHandedOver(this, item)) continue;
      if (record.attributeName === "aria-pressed") this.#pressed.adopt(item);
      else if (record.attributeName === "tabindex") this.#tabindex.adopt(item);
    }
  }

  /** Watches retained state, target membership, and inherited host semantics. */
  #observeMutations(): void {
    this.#observer.observe(this.element, {
      subtree: true,
      childList: true,
      attributes: ITEM_ATTRIBUTES,
      ancestorAttributes: ["contenteditable", "disabled"],
    });
  }

  /** Takes in authored values changed during a disconnected lifetime. */
  #releaseDefaultsRewrittenWhileAway(): void {
    for (const item of this.#managedItems) {
      this.#pressed.adopt(item, { ifChanged: true });
      this.#tabindex.adopt(item, { ifChanged: true });
    }
  }

  /** Supported targets currently managed by the roving primitive. */
  get #managedTargets(): HTMLElement[] {
    return this.#items.all.filter((item) => this.#managedItems.has(item));
  }

  /** Managed items eligible for the roving Tab stop. */
  get #navigableItems(): HTMLElement[] {
    return this.#managedTargets.filter((item) => this.#isNavigable(item));
  }

  /** Whether an item is currently pressed. */
  #isPressed(item: HTMLElement): boolean {
    return item.getAttribute("aria-pressed") === "true";
  }

  /** Reflects pressed state while distinguishing controller writes from authored morphs. */
  #setPressed(item: HTMLElement, pressed: boolean): void {
    const value = pressed ? "true" : "false";
    this.#writePressed(item, value);
  }

  /** The DOM-ordered values of every currently pressed managed item. */
  #pressedValues(): string[] {
    return this.#managedTargets
      .filter((item) => this.#isPressed(item))
      .map((item) => this.#itemValue(item));
  }

  /** An item's value (`data-value`, defaulting to empty). */
  #itemValue(item: HTMLElement): string {
    return item.getAttribute("data-value") ?? "";
  }
  /** Writes the pressed state through its attribute lease. */
  #writePressed(item: HTMLElement, value: string | null): void {
    this.#writeAttribute(item, "aria-pressed", value);
  }

  /** Claims only an actual leased write that still carries the requested value. */
  #writeAttribute(
    item: HTMLElement,
    name: "aria-pressed" | "tabindex",
    value: string | null,
  ): void {
    const lease = name === "aria-pressed" ? this.#pressed : this.#tabindex;
    lease.write(item, value, () => this.#observer.claim(item, name, value));
  }
}
