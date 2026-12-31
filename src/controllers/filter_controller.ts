import { Controller } from "@hotwired/stimulus";
import { DetachGate } from "../utils/detach_gate";
import { HeldTargets } from "../utils/held_targets";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { leavePlaces, retreatFocus } from "../utils/retreat_focus";
import { SurfaceLease } from "../utils/surface_lease";

/** A control whose "on" state contributes its token to the active filter set. */
type FilterControl = HTMLElement;

/** What an evaluation settles on and `change` reports. */
interface FilterOutcome {
  readonly active: readonly string[];
  readonly visibleCount: number;
  readonly total: number;
}

/**
 * Headless faceted-filter behavior: shows or hides a collection of items based on the
 * set of currently-active facet tokens, decoupled from how those tokens are toggled
 * (native checkboxes/radios, or button toggles such as `stimeo--toggle-group`).
 *
 * Markup contract (identifier: `stimeo--filter`):
 *   <div data-controller="stimeo--filter" data-stimeo--filter-match-value="all">
 *     <!-- controls: each contributes its token while "on" (aria-pressed / checked) -->
 *     <button type="button" aria-pressed="false" data-value="apg:dialog"
 *             data-stimeo--filter-target="control">Dialog</button>
 *     <!-- items: filtered in/out by their space-separated tokens -->
 *     <li data-stimeo--filter-target="item"
 *         data-stimeo--filter-tokens="apg:dialog overlay">…</li>
 *     <!-- optional: a container hidden once it holds no visible item -->
 *     <section data-stimeo--filter-target="group">…</section>
 *     <!-- optional: an element revealed when nothing matches -->
 *     <p data-stimeo--filter-target="empty" hidden>No matches</p>
 *   </div>
 *
 * `match` decides how multiple active tokens combine: `all` (default — an item must
 * carry every active token) or `any` (at least one). Filtering adds `hidden` only
 * to nonmatching items; matching items retain authored hidden state. Groups with
 * zero visible items and the `empty` element are kept in sync, and
 * `stimeo--filter:change` reports the outcome when it moves.
 *
 * `change` dispatches `{ active, visibleCount, total }` — the active tokens, how
 * many items they leave visible, and how many items there are — whenever an
 * evaluation lands on an outcome other than the one it last reported. The first
 * evaluation after `connect()` always reports.
 *
 * @remarks
 * Behavior only — the consumer owns all styling and the controls' own accessible
 * state (e.g. `aria-pressed`); the one exception is `clear`, which writes those
 * controls one way, to off. Visibility is re-derived from the live DOM on
 * `connect()`, on every native `change` that bubbles to the root, on the `apply`
 * and `clear` actions, when a target arrives or leaves, after a Turbo morph, and
 * when `match` changes at runtime — the declaration decides what is shown, so an
 * element kept across a morph still follows it, and the controls the morph left it.
 * Button toggles that emit no native `change` wire their events to the `apply`
 * action: `stimeo--toggle-group:change->stimeo--filter#apply` for a press, and
 * `stimeo--toggle-group:reconcile->stimeo--filter#apply` for a pressed set the
 * page moves.
 */
export class FilterController extends Controller<HTMLElement> {
  static override targets = ["item", "control", "group", "empty"];
  static override values = { match: { type: String, default: "all" } };
  static actions = ["apply", "clear"] as const;
  static events = ["change"] as const;

  declare readonly itemTargets: HTMLElement[];
  declare readonly controlTargets: FilterControl[];
  declare readonly groupTargets: HTMLElement[];
  declare readonly emptyTargets: HTMLElement[];

  declare matchValue: string;

  readonly #onChange = (): void => {
    this.apply();
  };

  /**
   * The outcome the last `change` reported, which the next evaluation is compared
   * with; `null` until the first evaluation of a filter that comes onto a page, which
   * reports whatever it finds.
   */
  #reported: FilterOutcome | null = null;

  /**
   * Counts the evaluations started and the disconnections, so one that another replaced, or
   * whose controller was turned off, midway stands down.
   */
  #passes = 0;

  /**
   * Gates the declaration callback to the connected window.
   *
   * Stimulus delivers a Value callback ahead of `connect()` and again for every
   * runtime change; without the gate, merely connecting would emit an evaluation
   * — and its `change` — before `connect()` runs its own.
   */
  #connected = false;

  readonly #morphRender = new MorphRenderWatcher(() => this.#evaluate());

  /** Borrows item filtering and derived group/empty visibility until their target roles end. */
  readonly #hidden = new SurfaceLease(this, (part) => retreatFocus(part, null));

  readonly #controls = new HeldTargets(this, "control", () => this.controlTargets);
  readonly #items = new HeldTargets(this, "item", () => this.itemTargets);
  readonly #groups = new HeldTargets(this, "group", () => this.groupTargets);

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();
  /** Tells a move within the page, which is no news to a listener, from a detach. */
  readonly #gate = new DetachGate();

  override connect(): void {
    this.#gate.cancel();
    for (const held of [this.#controls, this.#items, this.#groups]) held.connect();
    this.#morphRender.observe(this.element);
    this.#connected = true;
    this.#evaluate();
    // A listener of its report, or of a modal closed there, can turn the controller off.
    if (!this.#connected) return;
    this.#listeners.add(this.element, "change", this.#onChange);
  }

  override disconnect(): void {
    this.#morphRender.disconnect();
    this.#connected = false;
    this.#passes += 1;
    this.#listeners.dispose();
    const letGo = () => {
      this.#reported = null;
    };
    if (this.element.isConnected) this.#gate.disconnected(this, letGo);
    else letGo();
  }

  /** Counts a control that arrives. */
  controlTargetConnected(): void {
    this.#morphRender.schedule();
  }

  /** Stops counting a control that left. */
  controlTargetDisconnected(control: HTMLElement): void {
    this.#controls.depart(control);
    this.#morphRender.schedule();
  }

  /** Filters an item that arrives. */
  itemTargetConnected(): void {
    this.#morphRender.schedule();
  }

  /** Gives a former item its hidden state back after its final visibility role ends. */
  itemTargetDisconnected(item: HTMLElement): void {
    this.#items.depart(item);
    this.#morphRender.schedule();
    this.#releaseHidden(item);
  }

  /** Hides a group that arrives with no item to show. */
  groupTargetConnected(): void {
    this.#morphRender.schedule();
  }

  /** Gives a former group its hidden state back after its final visibility role ends. */
  groupTargetDisconnected(group: HTMLElement): void {
    this.#groups.depart(group);
    this.#releaseHidden(group);
  }

  /** Shows or hides an empty region that arrives. */
  emptyTargetConnected(): void {
    this.#morphRender.schedule();
  }

  /** Gives a former empty region its hidden state back after its final visibility role ends. */
  emptyTargetDisconnected(empty: HTMLElement): void {
    this.#releaseHidden(empty);
  }

  /** Keeps one shared hold while any current target role still controls the element. */
  #releaseHidden(element: HTMLElement): void {
    if (
      this.itemTargets.includes(element) ||
      this.groupTargets.includes(element) ||
      this.emptyTargets.includes(element)
    )
      return;
    this.#hidden.return(element);
  }

  /**
   * Re-evaluates when the match declaration changes at runtime.
   *
   * The declaration decides which items are shown, so an element kept across a
   * morph — where `connect()` does not run again — still has to follow it instead
   * of waiting for the next control interaction. The evaluation is the ordinary
   * one, `change` included: a declaration swap is an evaluation like any other.
   */
  matchValueChanged(): void {
    if (!this.#connected) return;
    this.#evaluate();
  }

  /** Re-derives every item's visibility from the active tokens and syncs groups/empty. */
  apply(): void {
    this.#evaluate();
  }

  /**
   * The evaluation itself: every item's visibility from the active tokens, then
   * the groups and the empty element, then `change` when the outcome moved from
   * the one last reported. Several triggers can land on the same outcome — a
   * `clear` evaluates, and a toggle group wired to `apply` reports the presses it
   * turned off — so an evaluation that changes nothing reports nothing.
   *
   * @stimeoRenderRoot
   */
  #evaluate(): void {
    const pass = ++this.#passes;
    const active = this.#activeTokens();
    let visibleCount = 0;
    const going = new Set<HTMLElement>();
    for (const item of this.#items.all) {
      if (this.#matches(item, active)) {
        this.#hidden.return(item);
        if (!item.hidden) visibleCount += 1;
      } else if (!item.hidden) going.add(item);
    }
    const kept = this.#items.all.filter((item) => !item.hidden && !going.has(item));
    // An element with two roles goes by the later one here.
    const reflect = (part: HTMLElement, isShown: boolean) => {
      if (!isShown) going.add(part);
      else if (this.#hidden.write(part, null)) going.delete(part);
    };
    for (const group of this.#groups.all) {
      reflect(
        group,
        kept.some((item) => group.contains(item)),
      );
    }
    for (const empty of this.emptyTargets) reflect(empty, visibleCount === 0);
    // What stays is on screen by now, for focus to go to.
    leavePlaces([...going]);
    if (pass !== this.#passes) return;
    for (const part of going) this.#hidden.write(part, "");

    const total = this.#items.all.length;
    const reported = this.#reported;
    if (
      reported !== null &&
      reported.visibleCount === visibleCount &&
      reported.total === total &&
      reported.active.length === active.length &&
      reported.active.every((token, index) => token === active[index])
    ) {
      return;
    }
    this.#reported = { active, visibleCount, total };
    this.dispatch("change", { detail: { active: [...active], visibleCount, total } });
  }

  /** Turns every control off (uncheck / aria-pressed="false") and re-applies. */
  clear(): void {
    for (const control of this.#controls.all) {
      if (control instanceof HTMLInputElement) {
        control.checked = false;
      } else if (control.hasAttribute("aria-pressed")) {
        control.setAttribute("aria-pressed", "false");
      }
    }
    this.apply();
  }

  /** The tokens of every control currently "on" (checked or aria-pressed="true"). */
  #activeTokens(): string[] {
    const tokens: string[] = [];
    for (const control of this.#controls.all) {
      if (this.#isOn(control)) tokens.push(this.#tokenOf(control));
    }
    return tokens.filter(Boolean);
  }

  /** Whether a control is in its "on" state. */
  #isOn(control: FilterControl): boolean {
    if (control instanceof HTMLInputElement) return control.checked;
    return control.getAttribute("aria-pressed") === "true";
  }

  /** A control's token: explicit `data-stimeo--filter-token`, else `data-value` / value. */
  #tokenOf(control: FilterControl): string {
    const explicit = control.getAttribute(`data-${this.identifier}-token`) ?? control.dataset.value;
    if (explicit) return explicit;
    return control instanceof HTMLInputElement ? control.value : "";
  }

  /** Whether an item satisfies `match`; with no active tokens, every item matches. */
  #matches(item: HTMLElement, active: string[]): boolean {
    if (active.length === 0) return true;
    const tokens = this.#tokensOf(item);
    return this.matchValue === "any"
      ? active.some((token) => tokens.includes(token))
      : active.every((token) => tokens.includes(token));
  }

  /** An item's declared tokens (`data-stimeo--filter-tokens`, space-separated). */
  #tokensOf(item: HTMLElement): string[] {
    return (item.getAttribute(`data-${this.identifier}-tokens`) ?? "").split(/\s+/).filter(Boolean);
  }
}
