import { Controller } from "@hotwired/stimulus";
import { announce, fillTemplate } from "../utils/announce";
import { isReservedArrowChord, logicalArrowKey } from "../utils/arrow_step";
import { ChipRow } from "../utils/chip_row";
import { CompositionTracker } from "../utils/composition_tracker";
import { matchingPart, writeLabel } from "../utils/element_part";
import { ExitCover } from "../utils/exit_cover";
import { commitField, mirrorValues } from "../utils/field_mirror";
import { FocusedPart } from "../utils/focused_part";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { MoveCounter } from "../utils/move_counter";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { dismissWithin } from "../utils/retreat_focus";
import { TemplateRow } from "../utils/template_row";
import { TextDraft } from "../utils/text_draft";

/**
 * Headless, accessible free-input tags / chips field.
 *
 * Tags, fields and keyboard stops are settled before notification. Confirmations
 * compare with the last published tags; synchronous replacements suppress older
 * notifications and announcements that have not yet been sent.
 *
 * Markup contract (identifier: `stimeo--tags-input`):
 *   <div data-controller="stimeo--tags-input"
 *        data-stimeo--tags-input-delimiter-value=","
 *        data-stimeo--tags-input-announce-text-value="{label} added; {count} total"
 *        data-stimeo--tags-input-announce-removed-text-value="{label} removed; {count} total">
 *     <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
 *     <input type="text" aria-label="Add tag" aria-describedby="tags-help"
 *            data-stimeo--tags-input-target="input"
 *            data-action="keydown->stimeo--tags-input#onKeydown" />
 *     <div data-stimeo--tags-input-target="fields"></div>
 *     <template data-stimeo--tags-input-target="tagTemplate">
 *       <li role="listitem" data-stimeo--tags-input-target="tag">
 *         <span data-stimeo--tags-input-target="label"></span>
 *         <!-- Removal is delegated on the tags container; no per-chip action needed. -->
 *         <button type="button" tabindex="-1" aria-label="Remove {label}"
 *                 data-stimeo--tags-input-target="remove">×</button>
 *       </li>
 *     </template>
 *   </div>
 *
 * There is no single established APG pattern; this composes a labeled text input
 * with a roving-tabindex list of removable chips, mapping to WCAG 2.1.1, 2.4.7,
 * 4.1.2, 4.1.3, and 1.3.1. Unlike `stimeo--multi-select` (pick from a candidate
 * list) the user types arbitrary strings.
 *
 * Behavior provided:
 * - `Enter` or the configured delimiter commits the trimmed input as a tag.
 * - Empty / duplicate / over-limit additions are rejected with
 *   `stimeo--tags-input:reject`; duplicates are allowed when `allowDuplicates`.
 * - Tags render transactionally from the `tagTemplate`; its author-localized
 *   remove-button `aria-label` expands `{label}` / `{value}`. The
 *   `fields` container mirrors the tag set as `name`d hidden inputs for form
 *   submission; `form` associates them with a `<form>` by id when the field
 *   sits outside it. A tag the user added or removed also emits a native
 *   bubbling `change` from that container, the way a form control does, so
 *   `stimeo--auto-submit` and form-level validation hear it; the rebuilds that
 *   follow connect, a replacement container, tag churn, or a `name` / `form`
 *   change stay silent. User changes dispatch `stimeo--tags-input:change`;
 *   DOM/Turbo tag changes dispatch `stimeo--tags-input:reconcile`; authored
 *   templates route localized addition/removal text to the shared announcer.
 * - The remove buttons form one roving Tab stop: `ArrowLeft`/`ArrowRight` move
 *   between them (past the logical end returns to the input), `Delete`/`Backspace`
 *   delete the focused tag, and `Backspace` on an empty input deletes the last.
 *   The current `tags` container defines horizontal direction for the chips and input boundary.
 * - Removing from a chip moves focus to its neighbor (else the input); removing
 *   via empty-input `Backspace` keeps focus in the input for continued editing.
 * `change` and `reconcile` dispatch `{ tags: string[] }`; `reject` dispatches
 * `{ value: string, reason: "duplicate" | "empty" | "max" }`.
 *
 * When several `tags` containers coexist, only the first row supplies chips and
 * owns their delegated interaction. Every later row is inert, including an empty
 * one; focus in a row becoming inert moves to the input first. A row's authored
 * inert value is returned when it becomes current or leaves the target scope.
 * Hidden state and ARIA on later rows are left with the page.
 *
 * The tags are form values, so a Turbo morph shows the server's, and focus in a chip
 * the server left out goes to the input. The text being typed is a draft. Keeping it requires an
 * authored `id` or `data-value` on the input, with every present key matching.
 */
export class TagsInputController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  /** Identifies the latest published state transition. */
  readonly #moves = new MoveCounter();

  static override targets = ["input", "tags", "tag", "tagTemplate", "label", "remove", "fields"];
  static override values = {
    delimiter: { type: String, default: "," },
    max: { type: Number, default: 0 },
    allowDuplicates: { type: Boolean, default: false },
    name: { type: String, default: "tags[]" },
    form: { type: String, default: "" },
    announceText: { type: String, default: "" },
    announceRemovedText: { type: String, default: "" },
  };

  static valueConstraints = {
    max: NUMBER_BOUNDS.nonNegative,
  } satisfies NumberValueConstraints<typeof TagsInputController.values>;
  static actions = ["onKeydown"] as const;
  static events = ["change", "reconcile", "reject"] as const;

  declare readonly inputTargets: HTMLInputElement[];
  declare readonly tagsTargets: HTMLElement[];
  declare readonly tagTargets: HTMLElement[];
  declare readonly tagTemplateTargets: HTMLTemplateElement[];
  declare readonly labelTargets: HTMLElement[];
  declare readonly removeTargets: HTMLButtonElement[];
  declare readonly fieldsTargets: HTMLElement[];

  declare delimiterValue: string;
  declare maxValue: number;
  declare allowDuplicatesValue: boolean;
  declare nameValue: string;
  declare formValue: string;
  declare announceTextValue: string;
  declare announceRemovedTextValue: string;

  /** Last reconciled tag order, separating user edits from DOM/Turbo repair. */
  #tagValues: string[] = [];
  /** Builds one chip from the authored template and owns its diagnostic. */
  readonly #rows = new TemplateRow({
    identifier: this.identifier,
    root: "tag",
    required: ["label"],
    button: "remove",
    outcome: "added no tag",
    noun: "chip template",
  });
  /** Collapses one target/Value mutation batch into one final-DOM repair pass. */
  readonly #reconcile = new MorphRenderWatcher(() => this.#reconcileTags(), { acrossMoves: true });
  /** Keeps each tags container behind the current one out of use. */
  readonly #rowCover = new ExitCover(this.identifier);
  /** The row the chips are in. */
  readonly #tagsRows = new HeldTarget(
    this,
    "tags",
    () => this.tagsTargets,
    (row) => this.#rowCover.release(row),
  );
  readonly #tags = new HeldTargets(this, "tag", () => this.tagTargets);
  /** The input a tag is typed into and the template a chip is made from. */
  readonly #inputs = new HeldTarget(this, "input", () => this.inputTargets);
  readonly #templates = new HeldTarget(this, "tagTemplate", () => this.tagTemplateTargets);
  /** The text of the tag being typed. */
  readonly #draft = new TextDraft(() => this.inputTargets);
  /** The container that submits the tags, and the earlier ones still held. */
  readonly #fieldSets = new HeldTarget(this, "fields", () => this.fieldsTargets);
  readonly #chipRow = new ChipRow({
    getDirectionElement: () => this.#chipDirectionElement,
    getItems: () => this.#chips,
    getButton: (tag) =>
      matchingPart<HTMLButtonElement>(tag, `button${this.#rows.selector("remove")}`),
    onRemove: (index) => this.#removeAt(index),
    focusAfterEnd: () => this.#focusInput(),
  });
  /** Owns IME lifecycle state for commit-key guarding. */
  readonly #composition = new CompositionTracker();
  /** Whether the controller is between `connect()` and `disconnect()`. */
  #connected = false;

  /** Sends the focus of a chip a morph took to the input. */
  readonly #focusedChip = new FocusedPart(
    () => this.#chips,
    () => this.#focusInput(true),
  );

  /** Wires tag-list keyboard navigation and removal, and seeds the single Tab stop. */
  override connect(): void {
    this.#connected = true;
    this.#rows.connect();
    for (const held of [
      this.#tagsRows,
      this.#tags,
      this.#inputs,
      this.#templates,
      this.#fieldSets,
    ]) {
      held.connect();
    }
    dismissWithin(this.#rowsBehind);
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    const input = this.#inputs.current;
    if (input) this.#composition.observe(input);
    this.#settleTagsRows();
    const tags = this.#values;
    this.#syncState(tags);
    // As a morph moves the input, the pass it resumes compares with the tags before.
    if (!this.#reconcile.isResuming(this.element)) this.#tagValues = tags;
    this.#reconcile.observe(this.element);
    this.#draft.observe(this.element);
    this.#focusedChip.observe(this.element);
    this.#coverRowsBehind();
  }

  /** Releases the delegated listeners so no handler outlives the element. */
  override disconnect(): void {
    this.#connected = false;
    this.#reconcile.disconnect();
    this.#draft.disconnect();
    this.#focusedChip.disconnect();
    this.#composition.disconnect();
    this.#chipRow.disconnect();
    this.#rowCover.handOver();
  }

  /** Tracks an input added initially or after connect. */
  inputTargetConnected(input: HTMLInputElement): void {
    this.#inputs.resolve();
    this.#composition.observe(input);
  }

  /** Removes composition listeners when the active input is replaced or removed. */
  inputTargetDisconnected(input: HTMLInputElement): void {
    this.#composition.unobserve(input);
    this.#inputs.depart(input);
  }

  /** Takes hold of the template a chip is made from when it arrives. */
  tagTemplateTargetConnected(): void {
    this.#templates.resolve();
  }

  /** Lets go of a template that no longer resolves as the target. */
  tagTemplateTargetDisconnected(template: HTMLTemplateElement): void {
    this.#templates.depart(template);
  }

  /** Rebinds delegation and derived state when the tags container is replaced. */
  tagsTargetConnected(_tags: HTMLElement): void {
    this.#reconcile.schedule();
  }

  /** Releases only the row that disconnected, leaving a newer target intact. */
  tagsTargetDisconnected(tags: HTMLElement): void {
    this.#tagsRows.depart(tags);
    this.#chipRow.disconnect(tags);
    this.#reconcile.schedule();
  }

  /** Reconciles a tag inserted by Turbo, a server render, or another controller. */
  tagTargetConnected(_tag: HTMLElement): void {
    this.#reconcile.schedule();
  }

  /** Reconciles a tag removed by Turbo, a server render, or another controller. */
  tagTargetDisconnected(tag: HTMLElement): void {
    this.#tags.depart(tag);
    this.#reconcile.schedule();
  }

  /** Seeds a fields target inserted after connect. */
  fieldsTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Brings the fields target that stays to the current tags when an earlier one leaves. */
  fieldsTargetDisconnected(fields: HTMLElement): void {
    this.#fieldSets.depart(fields);
    this.#reconcile.schedule();
  }

  /** Rebuilds submitted fields when the public name changes at runtime. */
  nameValueChanged(): void {
    this.#reconcile.schedule();
  }

  /** Repoints submitted fields when the owning form changes at runtime. */
  formValueChanged(): void {
    this.#reconcile.schedule();
  }

  /** Recomputes the full hook when the cap changes at runtime. */
  maxValueChanged(): void {
    this.#reconcile.schedule();
  }

  /** Commits on `Enter`/delimiter and deletes the last tag on empty `Backspace`. */
  onKeydown(event: KeyboardEvent): void {
    // A descendant widget that already claimed the key must not ALSO commit a tag
    // or reach into the chips — composition depends on this yield.
    if (event.defaultPrevented) return;
    if (isReservedArrowChord(event)) return;
    const input = this.#input;
    if (!input) return;
    // Ignore keys fired during IME composition: the `Enter` that confirms a
    // candidate (and arrows that move within it) must not commit/navigate the
    // chip list. Controller-owned lifecycle state covers confirming events that
    // omit the standard per-event signal.
    if (this.#composition.isComposing(event)) return;
    if (event.key === "Enter" || event.key === this.delimiterValue) {
      event.preventDefault();
      this.#commitInput(input);
      return;
    }
    if (event.key === "Backspace" && input.value === "") {
      const last = this.#chipRow.lastIndex;
      if (last >= 0) {
        event.preventDefault();
        this.#removeAt(last, "input");
      }
      return;
    }
    // The tags container defines the same logical boundary as its chip buttons.
    if (
      logicalArrowKey(event.key, this.#chipDirectionElement) === "ArrowLeft" &&
      input.value === ""
    ) {
      if (this.#chipRow.length > 0) {
        event.preventDefault();
        this.#chipRow.focusLast();
      }
    }
  }

  /**
   * Validates and adds the current input value as a tag, then clears the input.
   *
   * @stimeoRuntimeOnly `max` and `allowDuplicates` decide whether this one entry is taken.
   */
  #commitInput(input: HTMLInputElement): void {
    const value = input.value.trim();
    if (value === "") {
      this.#reject(value, "empty");
      return;
    }
    if (this.#safeMax > 0 && this.#chips.length >= this.#safeMax) {
      this.#reject(value, "max");
      return;
    }
    if (!this.allowDuplicatesValue && this.#values.includes(value)) {
      this.#reject(value, "duplicate");
      return;
    }
    if (!this.#appendTag(value)) return;
    input.value = "";
    this.#draft.settle();
    const tags = this.#values;
    this.#publishTags(tags, true, value);
  }

  /**
   * Builds one chip from the template and appends it to the tag list.
   *
   * A refused row leaves the commit a no-op — nothing about the input, the tag
   * set, the hidden fields, the announcement, or the events changes — and the
   * row reports why on the console once per connection.
   */
  #appendTag(value: string): boolean {
    const chips = this.#tagsRow;
    if (!chips) return false;
    const template = this.#templates.resolve();
    if (!template) {
      this.#rows.report('a "tagTemplate" target');
      return false;
    }
    const row = this.#rows.instantiate(template, { label: value, value });
    if (!row) return false;
    row.root.dataset.value = value;
    writeLabel(row.slots.label, value);
    // Chip buttons are a single Tab stop the roving helper hands out.
    row.button.tabIndex = -1;
    chips.appendChild(row.root);
    return true;
  }

  /**
   * Closes the modals open inside the tag at `index`, moves focus where the interaction asks,
   * and removes the tag.
   */
  #removeAt(index: number, focus: "neighbor" | "input" = "neighbor"): void {
    const tag = this.#chips[index];
    if (!tag) return;
    dismissWithin([tag]);
    // A listener of a modal closed there can remove tags, this one included.
    const at = this.#chips.indexOf(tag);
    if (at === -1) return;
    if (focus === "neighbor" && !this.#chipRow.focusBeside(at)) this.#focusInput();
    const value = tag.dataset.value ?? "";
    tag.remove();
    const tags = this.#values;
    const afterFocus = focus === "neighbor" && tags.length === 0 && this.#input !== null;
    if (!this.#publishTags(tags, false, value, afterFocus)) return;
    if (focus === "input") this.#focusInput();
  }

  /** The chips in the first container, or the declared chips while no row exists. */
  get #chips(): HTMLElement[] {
    const row = this.#tagsRow;
    return this.#tags.all.filter((tag) => !row || row.contains(tag));
  }

  /** Settles one interactive row, releasing it before binding chip interaction. */
  #settleTagsRows(): void {
    const current = this.#tagsRow;
    if (!current) return;
    this.#rowCover.release(current);
    this.#chipRow.connect(current);
  }

  /**
   * Covers every row behind the current one once focus has left it for the input. It is the last
   * step of `connect()`: a listener of that focus move can turn the controller off.
   */
  #coverRowsBehind(): void {
    for (const row of this.#rowsBehind) {
      if (row.contains(document.activeElement)) this.#focusInput();
      if (!this.#connected) return;
      this.#rowCover.cover(row);
    }
  }

  /** Current tags container, or the root while the target is absent. */
  get #chipDirectionElement(): HTMLElement {
    return this.#tagsRow ?? this.element;
  }

  /** The row that is first, or the current one while none resolves. */
  get #tagsRow(): HTMLElement | null {
    return this.#tagsRows.resolve();
  }

  /** The rows behind the current one. */
  get #rowsBehind(): HTMLElement[] {
    const current = this.#tagsRow;
    return this.tagsTargets.filter((row) => row !== current);
  }

  /** The input that is first, or the current one while none resolves. */
  get #input(): HTMLInputElement | null {
    return this.#inputs.resolve();
  }

  /** Moves focus to the current input when one exists. */
  #focusInput(preventScroll = false): void {
    this.#input?.focus({ preventScroll });
  }

  /**
   * Rebuilds the hidden form fields, the `full` flag, and the roving Tab stop. An earlier
   * container that is still held is emptied, so the tags are submitted once.
   *
   * @returns The container whose fields moved, or `null`.
   * @stimeoRenderRoot
   */
  #syncState(values: readonly string[]): HTMLElement | null {
    const options = { name: this.nameValue, form: this.formValue };
    const moved = mirrorValues(this.#fieldSets, values, options);
    const full = this.#safeMax > 0 && values.length >= this.#safeMax;
    this.element.toggleAttribute(`data-${this.identifier}-full`, full);
    // Keep exactly one remove button tabbable so the chip list is a single stop.
    this.#chipRow.ensureTabStop();
    return moved;
  }

  /** Writes the whole tag state before notifying observers of a real transition. */
  #publishTags(tags: string[], added: boolean, value: string, afterFocus = false): boolean {
    const changed = !this.#sameTags(this.#tagValues, tags);
    const fields = this.#syncState(tags);
    this.#tagValues = tags;
    if (!changed) return true;
    const token = this.#moves.record();
    if (fields) commitField(fields);
    if (!this.#moves.isLatest(token)) return false;
    this.#announceTransition(added, value, tags.length, afterFocus);
    if (!this.#moves.isLatest(token)) return false;
    this.dispatch("change", { detail: { tags } });
    return this.#moves.isLatest(token);
  }

  /** Repairs derived state after DOM/Turbo changes and reports a changed tag order. */
  #reconcileTags(): void {
    dismissWithin(this.#rowsBehind);
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    this.#settleTagsRows();
    const tags = this.#values;
    this.#syncState(tags);
    const changed = !this.#sameTags(this.#tagValues, tags);
    this.#tagValues = tags;
    const token = this.#moves.record();
    this.#coverRowsBehind();
    // A listener of that focus move can turn the controller off, or report other tags itself.
    if (!changed || !this.#connected || !this.#moves.isLatest(token)) return;
    this.dispatch("reconcile", { detail: { tags } });
  }

  /**
   * Sends one localized tag transition through the page's shared announcer.
   *
   * @stimeoRuntimeOnly The texts word the one announcement of this change.
   */
  #announceTransition(added: boolean, value: string, count: number, afterFocus: boolean): void {
    const template = added ? this.announceTextValue : this.announceRemovedTextValue;
    announce(fillTemplate(template, { label: value, value, count }), { afterFocus });
  }

  /** Reports rejection with `{ value, reason: "duplicate" | "empty" | "max" }`. */
  #reject(value: string, reason: "duplicate" | "empty" | "max"): void {
    this.dispatch("reject", { detail: { value, reason } });
  }

  /** Current tag values in order. */
  get #values(): string[] {
    return this.#chips.map((tag) => tag.dataset.value ?? "");
  }

  /** Whether two arrays carry the same values in the same submitted order. */
  #sameTags(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }
  /** Current `max` declaration resolved against its numeric contract. */
  get #safeMax(): number {
    return this.#numbers.read(
      this,
      "max",
      this.maxValue,
      TagsInputController.values.max.default,
      TagsInputController.valueConstraints.max,
    );
  }
}
