import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { hasModifierChord, isReservedArrowChord } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { ItemFocus } from "../utils/item_focus";
import { isRtl } from "../utils/logical_scroll";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { RovingTabindex } from "../utils/roving_tabindex";
import { isSameItem } from "../utils/same_item";
import type { StateReason } from "../utils/state_reason";
import { SurfaceLease } from "../utils/surface_lease";

/** The ids that `element` lists in the attribute `name`. */
const idsIn = (element: Element, name: string): readonly string[] =>
  element.getAttribute(name)?.match(/\S+/g) ?? [];

/**
 * Headless, accessible tabs behavior.
 *
 * Markup contract (identifier: `stimeo--tabs`):
 *   <div data-controller="stimeo--tabs">
 *     <div role="tablist" aria-label="…" data-stimeo--tabs-target="list">
 *       <button role="tab" id="tab-1" aria-controls="panel-1"
 *               data-stimeo--tabs-target="tab"
 *               data-action="click->stimeo--tabs#select
 *                            keydown->stimeo--tabs#onKeydown">Tab 1</button>
 *       <!-- more tabs -->
 *     </div>
 *     <div role="tabpanel" id="panel-1" aria-labelledby="tab-1"
 *          data-stimeo--tabs-target="panel">…</div>
 *     <!-- more panels -->
 *   </div>
 *
 * Implements the WAI-ARIA APG **Tabs** pattern with **automatic activation**:
 * moving focus with the arrow keys immediately selects the focused tab.
 *
 * The panel in view is the one assistive technology is told of: the first of the
 * controller's own panels that the tab's `aria-controls` names, else the one whose
 * `aria-labelledby` names the tab. A tab without either shows the panel in its place (the Nth
 * tab, the Nth panel), and none while that is another tab's by those attributes.
 *
 * @remarks
 * Behavior only. State is exposed through `aria-selected`, roving `tabindex`
 * (`0` for the active tab, `-1` for the rest; for the tab the user is on where the
 * component connects around it), and the panel `hidden` attribute;
 * the consumer owns all styling. The required `list` target marks the tablist
 * container as part of the semantic contract — that container carries
 * `role="tablist"` and an accessible name. The controller writes nothing to it;
 * it reads the container's writing direction for the arrow keys, falling back to
 * the controller element when the target is absent.
 *
 * The tabs' `aria-selected` and `tabindex` and the panels' `hidden` are borrowed.
 * A target role or controller identifier leaving returns authored values, keeping
 * subsequent page writes. In-scope moves and whole-root detach keep the current
 * selection, and ownership records retain originals across cache copies.
 *
 * Behavior provided:
 * - Click a tab to select it.
 * - The forward horizontal arrow (`ArrowRight`, or `ArrowLeft` when the tablist is
 *   right-to-left) moves to and selects the next tab, and the backward one the
 *   previous (wrapping); `Home`/`End` select the first/last tab.
 * - Every selection move is reported: `stimeo--tabs:change` dispatches
 *   `{ index: number, total: number, previous: number, reason: StateReason }`, after
 *   `aria-selected`, the roving `tabindex` and the panels' `hidden` are written
 *   and before focus moves. It is informational, so it is not cancelable.
 *   Reselecting the tab that is already selected, the normalization in
 *   {@link connect}, a selection a morph or a departed tab brings, and
 *   {@link disconnect} are all silent.
 *
 * A Turbo morph leaves the user's tab selected while the server selects the tab it selected before,
 * and another choice of the server's is taken over. The first tab, which the component selects
 * where nobody chose one, yields to any choice of the server's. A tab keeps selection through an
 * authored `id` or `data-value` only when every present key matches. A tab with neither key starts
 * from the server's choice. Tabs and panels that come or go show the selection before the page is
 * drawn. Where the selected tab goes, the server's choice takes its place, or the first tab. A pair
 * that names each other stays one through any such change. With their places alone to tell, the
 * selected tab keeps the panel it shows while there is not one panel for each tab: its place names
 * another one until the rest of the change has come.
 */
export class TabsController extends Controller<HTMLElement> {
  static override targets = ["tab", "panel", "list"];
  static actions = ["onKeydown", "select"] as const;
  static events = ["change"] as const;

  declare readonly listTargets: HTMLElement[];
  declare readonly tabTargets: HTMLButtonElement[];
  declare readonly panelTargets: HTMLElement[];

  readonly #selected = new AttributeLease<HTMLElement>("aria-selected", this);
  readonly #tabindex = new AttributeLease<HTMLElement>("tabindex", this);
  readonly #hidden = new SurfaceLease(this, (panel) => retreatFocus(panel, null));

  readonly #tabs = new HeldTargets<HTMLElement>(
    this,
    "tab",
    () => this.tabTargets,
    (tab) => {
      this.#selected.return(tab);
      this.#tabindex.return(tab);
    },
  );
  readonly #roving = new RovingTabindex(
    () => [...this.#tabs.all],
    (tab, value) => this.#tabindex.write(tab, String(value)),
  );
  readonly #panels = new HeldTargets(
    this,
    "panel",
    () => this.panelTargets,
    (panel) => this.#hidden.return(panel),
  );
  /** The row of tabs, whose writing direction the arrow keys follow. */
  readonly #lists = new HeldTarget(this, "list", () => this.listTargets);

  /** The tab selected last. */
  #active: HTMLElement | null = null;
  /** The tab shown last, with the panel it had last, if any: that panel can have gone since. */
  #shown: { readonly tab: HTMLElement; readonly panel: HTMLElement | null } | null = null;
  /** The tab the server selected last, of all the times it selected one. */
  #declared: HTMLElement | null = null;
  /**
   * The first tab as of the last time the one selected had gone, which is selected then where the
   * server selects none: nobody has chosen it, until the user does.
   */
  #standIn: HTMLElement | null = null;

  #connected = false;
  /** Settles once on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle(true));
  /** Where the focus goes from a tab that a morph takes: it is on the tab selected. */
  readonly #tabFocus = new ItemFocus(() => this.tabTargets, { isAtStop: true });
  /** Shows the selection once for all the tabs and panels that came or went together. */
  readonly #changes = new MicrotaskCoalescer(() => this.#settle(this.#morphs.pending));

  /**
   * Selects the initially active tab: the pre-selected one, else the first.
   *
   * `find` makes this first-wins when the author marked several — the first
   * in DOM order is the only deterministic reading of "which one did they mean" —
   * and `#selectIndex` then writes an explicit value onto every tab, so a
   * forgotten `aria-selected` cannot leave a tab looking unselectable. A morph that moved
   * the tabs shows only in the attributes it displaced.
   */
  override connect(): void {
    this.#connected = true;
    this.#lists.connect();
    this.#tabs.connect();
    this.#panels.connect();
    this.#morphs.observe(this.element);
    this.#tabFocus.observe(this.element);
    this.#changes.activate();
    const tabs = this.#tabs.all;
    const hasMorphed = tabs.some(
      (tab) => this.#selected.displaced(tab) || this.#selected.isOther(tab),
    );
    if (!hasMorphed) {
      this.#active = tabs.find((tab) => tab.getAttribute("aria-selected") === "true") ?? null;
    }
    this.#settle(hasMorphed);
  }

  /** Stops following morphs, tabs and panels, and reporting. */
  override disconnect(): void {
    this.#connected = false;
    this.#morphs.disconnect();
    this.#tabFocus.disconnect();
    this.#changes.cancel();
  }

  /** Takes hold of the list when it arrives. */
  listTargetConnected(): void {
    this.#lists.resolve();
  }

  /** Lets go of a list that no longer resolves as the target. */
  listTargetDisconnected(list: HTMLElement): void {
    this.#lists.depart(list);
  }

  /** Shows the selection on a tab that arrives after connect. */
  tabTargetConnected(): void {
    this.#changes.schedule();
  }

  /**
   * Returns a tab's authored state when its target role or controller identifier leaves, and
   * shows the selection on the tabs that stay.
   */
  tabTargetDisconnected(tab: HTMLButtonElement): void {
    this.#tabs.depart(tab);
    this.#changes.schedule();
  }

  /** Shows the selection on a panel that arrives after connect. */
  panelTargetConnected(): void {
    this.#changes.schedule();
  }

  /**
   * Returns a panel's visibility while retaining whole-root detach and in-scope moves, and shows
   * the selection on the panels that stay.
   */
  panelTargetDisconnected(panel: HTMLElement): void {
    this.#panels.depart(panel);
    this.#changes.schedule();
  }

  /** Selects the clicked tab. Bound via `data-action` (click). */
  select(source: Event | HTMLElement): void {
    const { host, origin, reason } = actionSource(source);
    const tab = this.#tabs.ownerOf(host);
    if (!tab) return;
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    if (this.#morphs.pending) this.#settle(true);
    this.#selectIndex(this.#tabs.all.indexOf(tab), { focus: false, reason });
  }

  /** Implements arrow/Home/End navigation with automatic activation. */
  onKeydown(event: KeyboardEvent): void {
    // A descendant widget that already claimed the key (a grabbed drag handle, a
    // nested menu) must not ALSO act on it — composition depends on this yield.
    if (event.defaultPrevented) return;
    if (isReservedArrowChord(event)) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;
    const tabs = this.#tabs.all;
    const currentIndex = tabs.indexOf(event.currentTarget as HTMLButtonElement);
    if (currentIndex === -1) return;

    let nextIndex: number | null = null;
    /**
     * Horizontal navigation follows the current tablist's computed direction.
     * A missing list uses the controller element, while a tab's own direction
     * never changes the sequence.
     */
    const step = isRtl(this.#lists.resolve() ?? this.element) ? -1 : 1;
    switch (event.key) {
      case "ArrowRight":
        nextIndex = (currentIndex + step + tabs.length) % tabs.length;
        break;
      case "ArrowLeft":
        nextIndex = (currentIndex - step + tabs.length) % tabs.length;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = tabs.length - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    if (this.#morphs.pending) this.#settle(true);
    this.#selectIndex(nextIndex, { focus: true, reason: "user" });
  }

  /**
   * Shows the selection again, silently: the tab the server selects where a morph brings another
   * than before, and the one selected so far otherwise, as long as it is still the same tab. A
   * server that selects none leaves it to the component, whose own choice yields to the next one of
   * the server's, also to the same as before.
   */
  #settle(isMorph: boolean): void {
    const tabs = this.#tabs.all;
    const before = this.#declared;
    const declared = tabs.find((tab) => this.#readServed(tab) === "true") ?? null;
    this.#declared = declared ?? before;
    const isStoodIn = TabsController.#isSame(this.#standIn, this.#active);
    const isMoved = isMorph && declared && (isStoodIn || !TabsController.#isSame(before, declared));
    const active = isMoved ? null : this.#findActive(tabs);
    const next = active ?? declared;
    if (!active) this.#standIn = tabs[0] ?? null;
    this.#show(next ? tabs.indexOf(next) : 0);
  }

  /** What the server rendered last as a tab's `aria-selected`. */
  #readServed(tab: HTMLElement): string | null {
    const served = this.#selected.served(tab);
    return served === undefined ? tab.getAttribute("aria-selected") : served;
  }

  /** The tab selected last, or the one that took its place, where it is still the same tab. */
  #findActive(tabs: readonly HTMLElement[]): HTMLElement | null {
    const active = this.#active;
    if (!active) return null;
    if (tabs.includes(active)) return this.#selected.isOther(active) ? null : active;
    return tabs.find((tab) => isSameItem(active, tab)) ?? null;
  }

  /**
   * The panel to show for `tab`, if it has one: what the attributes that name a pair say, and
   * the places where they say nothing.
   */
  #panelFor(tab: HTMLElement | null, index: number): HTMLElement | null {
    const panels = this.#panels.all;
    if (tab) {
      for (const id of idsIn(tab, "aria-controls")) {
        const controlled = panels.find((panel) => panel.id === id);
        if (controlled) return controlled;
      }
      const labelled = panels.find((panel) => idsIn(panel, "aria-labelledby").includes(tab.id));
      if (labelled) return labelled;
    }
    return this.#placedPanel(tab, index, panels);
  }

  /**
   * The panel in the place of `tab`, which nothing names a panel of: the one it had last while
   * there is not one panel for each tab. A panel that another tab is named for is not in question.
   */
  #placedPanel(
    tab: HTMLElement | null,
    index: number,
    panels: readonly HTMLElement[],
  ): HTMLElement | null {
    const tabs = this.#tabs.all;
    const last = panels.length === tabs.length ? null : this.#lastPanelOf(tab);
    const placed = last
      ? panels.find((panel) => TabsController.#isSame(last, panel))
      : panels[index];
    if (!placed) return null;
    const labels = idsIn(placed, "aria-labelledby");
    const isAnothers = tabs.some(
      (other) => labels.includes(other.id) || idsIn(other, "aria-controls").includes(placed.id),
    );
    return isAnothers ? null : placed;
  }

  /** The panel `tab` had last, on the page or not, where it is the tab shown last. */
  #lastPanelOf(tab: HTMLElement | null): HTMLElement | null {
    const shown = this.#shown;
    return shown && TabsController.#isSame(shown.tab, tab) ? shown.panel : null;
  }

  /** Whether `next` is `element`, or the same item in its place; not where either is missing. */
  static #isSame(element: HTMLElement | null, next: HTMLElement | null): boolean {
    return !!element && !!next && (element === next || isSameItem(element, next));
  }

  /** Selects the tab/panel pair at `index` and reports a move, with focus on the tab if asked. */
  #selectIndex(index: number, { focus, reason }: { focus: boolean; reason: StateReason }): void {
    const previous = this.#show(index);
    this.#standIn = null;
    const tabs = this.#tabs.all;
    if (previous !== index && this.#connected) {
      this.dispatch("change", {
        detail: { index, total: tabs.length, previous, reason },
        cancelable: false,
      });
    }
    // A subscriber may select a different tab from the handler above; focusing
    // then leaves the caret on a tab that is no longer the selected one.
    const tab = tabs[index];
    if (focus && tab?.getAttribute("aria-selected") === "true") {
      this.#roving.setActive(this.#tabs.all.indexOf(tab), { focus: true });
    }
  }

  /**
   * Shows the tab at `index` with its panel, silently, and returns the place of the one shown
   * until then: updates `aria-selected`, the roving `tabindex`, and panel visibility. Focus
   * inside a panel that goes moves to the tab before the panel is hidden.
   */
  #show(index: number): number {
    const shown = this.#panelFor(this.#tabs.all[index] ?? null, index);
    dismissWithin(this.#panels.all.filter((panel) => panel !== shown));
    const tabs = this.#tabs.all;
    const tab = tabs[index] ?? null;
    this.#active = tab;
    this.#shown = tab && { tab, panel: shown ?? this.#lastPanelOf(tab) };
    const previous = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
    tabs.forEach((tab, i) => {
      this.#selected.write(tab, i === index ? "true" : "false");
    });
    this.#roving.setActive(index);
    for (const panel of this.#panels.all) {
      if (panel !== shown) retreatFocus(panel, this.#active);
      this.#hidden.write(panel, panel === shown ? null : "");
    }
    return previous;
  }
}
