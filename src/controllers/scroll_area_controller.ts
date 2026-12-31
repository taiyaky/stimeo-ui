import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import {
  closestInFlatTree,
  hasNativeTabStop,
  isUncheckedRadioInCheckedGroup,
  tabStopsWithin,
} from "../utils/focus_candidate";
import { FontLoadWatcher } from "../utils/font_load_watcher";
import { FrameCoalescer } from "../utils/frame_coalescer";
import { LayoutObserver } from "../utils/layout_observer";
import { ListenerSet } from "../utils/listener_set";
import { logicalScrollMetrics } from "../utils/logical_scroll";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { StylePropertyLease } from "../utils/style_property_lease";
import { TabindexLoan } from "../utils/tabindex_loan";

/** Distance from an edge (px) treated as fully reached; absorbs sub-pixel scroll. */
const EDGE_EPSILON = 1;

type Edge = "start" | "end";

/**
 * Headless **Scroll Area** behavior: keyboard reachability and scroll-state hooks
 * for a natively scrolling region. No custom scrollbar is introduced.
 *
 * Markup contract (identifier: `stimeo--scroll-area`):
 *   <div data-controller="stimeo--scroll-area"
 *        data-stimeo--scroll-area-orientation-value="vertical">
 *     <div data-stimeo--scroll-area-target="viewport" aria-label="Log output">
 *       <!-- long content -->
 *     </div>
 *   </div>
 *
 * While the content overflows, a viewport with an accessible name and no authored role
 * receives a borrowed `role="region"`, whatever it contains. Its Tab stop does depend on
 * the content. With no usable sequential Tab stop inside, the viewport receives a borrowed
 * `tabindex="0"`. Where a descendant supplies the stop, a viewport without its own authored
 * or native focus semantics receives `tabindex="-1"` instead: Tab skips it, including the
 * implicit stop some engines give a scroll container. That loan is away while a press settles,
 * so a click on plain content focuses no region and the next Tab continues from the clicked
 * spot. Unchecked radios whose group has a usable checked radio outside the viewport do not
 * supply a descendant Tab stop. Under an `inert` ancestor Tab reaches nothing, so the viewport
 * keeps the stop it had and settles it once the ancestor is released.
 * Position is exposed through `data-scroll`, overflow
 * through `data-overflow`, and normalized progress through
 * `--stimeo--scroll-progress` so consumer CSS can render state without prescribing
 * appearance.
 *
 * The `reach` event is emitted once when an overflowing edge state is established,
 * including initial connection and a fit-to-overflow transition. Moving away from
 * that edge rearms the next arrival.
 *
 * `reach` dispatches `{ edge: "start" | "end" }`.
 *
 * @remarks
 * Behavior only. Scroll work is coalesced to one animation frame and never scans
 * descendants. Resize, content, accessible-name source, descendant-load, and font
 * completion changes, native radio selection changes, and an `inert` ancestor or a `fieldset`
 * around the viewport that changes state run the full measurement pass. An ancestor's CSS
 * `visibility` notifies no observer, so focus on the viewport runs it as well: a stop kept from
 * while the content was invisible is met once and given up.
 * Every listener, observer,
 * animation frame, borrowed attribute, and state hook is released on disconnect.
 * Nothing is released on `turbo:before-cache`, which Turbo also dispatches on pages
 * that stay (a promoted frame navigation, a state-less `popstate`, a refresh of a cached
 * URL): the viewport keeps its Tab stop and its state there. A copy of the page Turbo
 * restores from its cache is measured afresh by the connection that adopts it, which
 * gives back what the copy carries from an earlier instance. Runtime viewport
 * replacement rebinds the whole resource set as one lifecycle unit.
 */
export class ScrollAreaController extends Controller<HTMLElement> {
  static override targets = ["viewport"];
  static override values = {
    orientation: { type: String, default: "vertical" },
  };
  static events = ["reach"] as const;

  declare readonly viewportTarget: HTMLElement;
  declare readonly hasViewportTarget: boolean;

  declare orientationValue: string;

  readonly #layout = new LayoutObserver(() => this.#refresh());
  readonly #rebind = new MorphRenderWatcher(() => this.#syncViewport());
  readonly #tabindex = new TabindexLoan("0", this.identifier);
  readonly #skipImplicitStop = new TabindexLoan("-1", this.identifier);
  readonly #role = new AttributeLease<HTMLElement>("role", this);
  readonly #overflowState = new AttributeLease<HTMLElement>("data-overflow", this);
  readonly #scrollState = new AttributeLease<HTMLElement>("data-scroll", this);
  readonly #progress = new StylePropertyLease<HTMLElement>("--stimeo--scroll-progress", this);

  #viewport: HTMLElement | null = null;
  /** Scroll and radio-group listeners released when the current viewport is unbound. */
  readonly #viewportListeners = new ListenerSet();
  #content: MutationObserver | null = null;
  #nameSources: MutationObserver | null = null;
  #nameGraph: MutationObserver | null = null;
  #observedNameIds = new Set<string>();
  #observedNameSources: Element[] = [];
  readonly #ancestors = new MutationObserver(() => {
    this.#refresh();
  });
  #observedAncestors: Element[] = [];
  /** Coalesces scroll bursts into one position sync per frame. */
  readonly #frames = new FrameCoalescer();
  #overflowing = false;
  /** Whether a press on the viewport has yet to settle what it focuses. */
  #pressed = false;
  /** Ends a press once the engine has moved focus for it. */
  readonly #pressEnd = new FrameCoalescer();
  #lastEdge: Edge | null = null;
  readonly #ownedViewportMutations = new Map<string, string | null>();

  readonly #onScroll = (event: Event): void => {
    // The listener only ever sits on the viewport, and letting that viewport go
    // cancels the pending frame first, so the frame has a target by construction.
    const viewport = event.currentTarget as HTMLElement;
    this.#frames.schedule(() => this.#syncPosition(viewport, this.#overflowing));
  };

  /** Radio selection changes properties without producing content mutation records. */
  readonly #onRadioChange = (event: Event): void => {
    if (event.target instanceof HTMLInputElement && event.target.type === "radio") {
      this.#refresh();
    }
  };

  /** Settles the Tab stop again where a change of CSS `visibility` left it outdated. */
  readonly #onFocus = (): void => {
    this.#refresh();
  };

  /**
   * Takes the region's `tabindex="-1"` away for as long as the engine picks what to focus.
   *
   * No single event covers every press. A disabled control keeps `mousedown` from its
   * ancestors, though the engine still focuses the nearest one that takes focus; and a touch
   * is focused only after the finger leaves, by when the frame that ended `pointerdown` is over.
   *
   * The listeners sit on the viewport's root: a mouse-button listener on the viewport itself
   * has engines expose it as clickable, which a screen reader announces.
   */
  readonly #onPress = (event: Event): void => {
    if (this.#pressed || !this.#viewport) return;
    if (!event.composedPath().includes(this.#viewport)) return;
    this.#pressed = true;
    this.#refresh();
    this.#pressEnd.schedule(() => {
      this.#pressed = false;
      this.#refresh();
    });
  };

  readonly #onFontsSettled = (): void => {
    this.#refresh();
  };
  readonly #fonts = new FontLoadWatcher(this.#onFontsSettled);

  override connect(): void {
    this.#rebind.observe(this.element);
    this.#layout.observeViewport();
    this.#fonts.observe(this.element);
    this.#syncViewport();
  }

  override disconnect(): void {
    this.#rebind.disconnect();
    if (this.#viewport) this.#unbindViewport(this.#viewport);
    this.#layout.disconnect();
    this.#fonts.disconnect();
    this.#clearHostState();
  }

  /** Re-measures when a retained viewport's orientation Value is morphed. */
  orientationValueChanged(): void {
    this.#refresh();
  }

  /** Schedules a complete resource rebind for a runtime viewport target. */
  viewportTargetConnected(): void {
    this.#rebind.schedule();
  }

  /** Schedules cleanup or replacement binding after a viewport leaves. */
  viewportTargetDisconnected(): void {
    this.#rebind.schedule();
  }

  /** Rebinds every viewport-owned resource against the final target in the mutation batch. */
  #syncViewport(): void {
    const next = this.hasViewportTarget ? this.viewportTarget : null;
    if (next === this.#viewport) {
      if (next) this.#refresh();
      return;
    }

    if (this.#viewport) this.#unbindViewport(this.#viewport);
    this.#viewport = next;
    if (!next) {
      this.#clearHostState();
      return;
    }

    this.#viewportListeners.add(next, "scroll", this.#onScroll, { passive: true });
    this.#viewportListeners.add(next, "focus", this.#onFocus);
    for (const type of ["pointerdown", "pointerup", "mousedown"]) {
      this.#viewportListeners.add(next.getRootNode(), type, this.#onPress, {
        capture: true,
        passive: true,
      });
    }
    this.#viewportListeners.add(next.ownerDocument, "change", this.#onRadioChange, {
      capture: true,
    });
    this.#layout.observeDescendantLoads(next);
    this.#layout.observe(next);
    this.#bindContentObserver(next);
    this.#refresh();
  }

  /** Observes structural and attribute changes that can alter overflow or Tab stops. */
  #bindContentObserver(viewport: HTMLElement): void {
    this.#content = new MutationObserver((records) => {
      if (this.#viewport !== viewport || !this.#hasRelevantContentMutation(records)) return;
      this.#refresh();
    });
    this.#content.observe(viewport, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  }

  /** Ignores only state-hook mutations whose exact value this controller just wrote. */
  #hasRelevantContentMutation(records: MutationRecord[]): boolean {
    let relevant = false;
    const consumed = new Set<string>();
    for (const record of records) {
      const attribute = record.attributeName;
      if (
        record.type === "attributes" &&
        record.target === this.#viewport &&
        attribute !== null &&
        this.#ownedViewportMutations.has(attribute) &&
        this.#viewport.getAttribute(attribute) === this.#ownedViewportMutations.get(attribute)
      ) {
        consumed.add(attribute);
      } else {
        relevant = true;
      }
    }
    for (const attribute of consumed) this.#ownedViewportMutations.delete(attribute);
    return relevant;
  }

  /** Releases every resource and borrowed attribute owned by one former viewport. */
  #unbindViewport(viewport: HTMLElement): void {
    this.#frames.cancel();
    this.#pressEnd.cancel();
    this.#pressed = false;
    this.#viewportListeners.dispose();
    this.#layout.unobserveDescendantLoads();
    this.#layout.unobserve(viewport);
    this.#content?.disconnect();
    this.#content = null;
    this.#disconnectNameSources();
    this.#followAncestors([]);
    this.#clearViewportAttributes(viewport);
    this.#ownedViewportMutations.clear();
    this.#viewport = null;
    this.#overflowing = false;
    this.#lastEdge = null;
  }

  /**
   * Runs the full structural and positional measurement pass.
   *
   * @stimeoRenderRoot
   */
  #refresh(): void {
    const viewport = this.#viewport;
    if (!viewport) return;
    this.#frames.cancel();
    this.#syncNameSources(viewport);
    this.#overflowing = this.#syncOverflow(viewport);
    const borrowed = [
      "role",
      `data-${this.identifier}-role-lease`,
      "tabindex",
      `data-${this.identifier}-tabindex-loan`,
    ].map((attribute) => [attribute, viewport.getAttribute(attribute)] as const);
    this.#syncKeyboardReach(viewport, this.#overflowing);
    for (const [attribute, before] of borrowed) this.#recordOwnWrite(viewport, attribute, before);
    this.#syncPosition(viewport, this.#overflowing);
  }

  /** Measures overflow and reflects the state hook without identical DOM writes. */
  #syncOverflow(viewport: HTMLElement): boolean {
    const overflowing = this.#measureOverflow(viewport);
    this.#writeHostAttribute(this.#overflowState, "data-overflow", overflowing ? "true" : "false");
    return overflowing;
  }

  /** Measures the primary-axis position and dispatches a newly established edge. */
  #syncPosition(viewport: HTMLElement, overflowing: boolean): void {
    const { position, progress } = this.#measurePosition(viewport);
    this.#writeHostAttribute(this.#scrollState, "data-scroll", position);
    this.#writeHostProgress(String(progress));

    const edge: Edge | null =
      overflowing && (position === "start" || position === "end") ? position : null;
    if (edge === this.#lastEdge) return;
    this.#lastEdge = edge;
    if (edge) this.dispatch("reach", { detail: { edge } });
  }

  /** Writes one leased host attribute and records self-generated observer input. */
  #writeHostAttribute(lease: AttributeLease<HTMLElement>, attribute: string, value: string): void {
    const record = `data-${this.identifier}-${attribute}-lease`;
    const before = this.element.getAttribute(attribute);
    const recordBefore = this.element.getAttribute(record);
    lease.write(this.element, value);
    this.#recordOwnWrite(this.element, attribute, before);
    this.#recordOwnWrite(this.element, record, recordBefore);
  }

  /** Writes the leased progress property and records its serialized style mutation. */
  #writeHostProgress(value: string): void {
    const record = `data-${this.identifier}-style---stimeo--scroll-progress-lease`;
    const before = this.element.getAttribute("style");
    const recordBefore = this.element.getAttribute(record);
    this.#progress.write(this.element, value);
    this.#recordOwnWrite(this.element, "style", before);
    this.#recordOwnWrite(this.element, record, recordBefore);
  }

  /** Records an attribute transition when its element is the observed viewport. */
  #recordOwnWrite(element: HTMLElement, attribute: string, before: string | null): void {
    if (this.#viewport !== element) return;
    const after = element.getAttribute(attribute);
    if (after !== before) this.#ownedViewportMutations.set(attribute, after);
  }

  /** Returns host hooks to authored values and clears edge bookkeeping. */
  #clearHostState(): void {
    this.#overflowState.returnAll();
    this.#scrollState.returnAll();
    this.#progress.returnAll();
    this.#overflowing = false;
    this.#lastEdge = null;
  }

  /** Whether the configured axis currently has a scroll range. */
  #measureOverflow(viewport: HTMLElement): boolean {
    const orientation = this.orientationValue;
    const vertical =
      orientation !== "horizontal" && viewport.scrollHeight > viewport.clientHeight + EDGE_EPSILON;
    const horizontal =
      orientation !== "vertical" && viewport.scrollWidth > viewport.clientWidth + EDGE_EPSILON;
    return vertical || horizontal;
  }

  /** Reports the primary-axis position bucket and normalized 0–1 progress. */
  #measurePosition(viewport: HTMLElement): {
    position: "start" | "middle" | "end";
    progress: number;
  } {
    const horizontalPrimary =
      this.orientationValue === "horizontal" ||
      (this.orientationValue === "both" &&
        viewport.scrollHeight <= viewport.clientHeight + EDGE_EPSILON);
    const { position: scrollPosition, max: maxScroll } = logicalScrollMetrics(
      viewport,
      horizontalPrimary,
    );

    if (maxScroll <= EDGE_EPSILON) return { position: "start", progress: 0 };
    const progress = Math.min(1, Math.max(0, scrollPosition / maxScroll));
    if (scrollPosition <= EDGE_EPSILON) return { position: "start", progress };
    if (scrollPosition >= maxScroll - EDGE_EPSILON) return { position: "end", progress };
    return { position: "middle", progress };
  }

  /** Exposes the overflowing viewport as a named region and settles who holds its Tab stop. */
  #syncKeyboardReach(viewport: HTMLElement, overflowing: boolean): void {
    if (!overflowing) {
      this.#followAncestors([]);
      this.#clearViewportAttributes(viewport);
      return;
    }

    if (!this.#hasAccessibleName(viewport)) this.#returnRole(viewport);
    else if (!viewport.hasAttribute("role")) this.#role.write(viewport, "region");

    const inert = closestInFlatTree(viewport, "[inert]");
    const ancestors: Element[] = inert ? [inert] : [];
    let fieldset = viewport.closest("fieldset");
    while (fieldset) {
      ancestors.push(fieldset);
      fieldset = fieldset.parentElement?.closest("fieldset") ?? null;
    }
    this.#followAncestors(ancestors);
    // Nothing in here is a Tab stop while an ancestor is inert, which says nothing about what
    // is one afterwards. No key reaches the viewport meanwhile, whatever stop it keeps.
    if (inert) return;

    if (tabStopsWithin(viewport).some((candidate) => !isUncheckedRadioInCheckedGroup(candidate))) {
      this.#returnLoan(this.#tabindex, viewport);
      // Scrollable containers can be native Tab stops even beside an editable child.
      if (this.#pressed || hasNativeTabStop(viewport)) {
        this.#returnLoan(this.#skipImplicitStop, viewport);
      } else {
        this.#skipImplicitStop.lend(viewport, { onlyIfUnfocusable: true });
      }
    } else {
      this.#returnLoan(this.#skipImplicitStop, viewport);
      this.#tabindex.lend(viewport);
    }
  }

  /**
   * Returns only the viewport attributes borrowed by this controller, including the ones
   * an earlier connection recorded on a restored copy of the viewport.
   */
  #clearViewportAttributes(viewport: HTMLElement): void {
    this.#returnLoan(this.#tabindex, viewport);
    this.#returnLoan(this.#skipImplicitStop, viewport);
    this.#returnRole(viewport);
  }

  /** Returns live loans and reclaims an unfocused restored viewport's recorded loan. */
  #returnLoan(loan: TabindexLoan<HTMLElement>, viewport: HTMLElement): void {
    loan.returnAll();
    loan.reclaim(viewport);
  }

  /** Gives the viewport its authored `role` back, also from a restored copy's record. */
  #returnRole(viewport: HTMLElement): void {
    this.#role.return(viewport);
  }

  /**
   * Runs the full pass when one of these ancestors changes what Tab reaches inside. Only the
   * two attributes that do so are observed: the controller writes to its own element, which
   * can be one of them.
   */
  #followAncestors(ancestors: Element[]): void {
    if (
      ancestors.length === this.#observedAncestors.length &&
      ancestors.every((ancestor, index) => ancestor === this.#observedAncestors[index])
    ) {
      return;
    }

    this.#ancestors.disconnect();
    this.#observedAncestors = ancestors;
    for (const ancestor of ancestors) {
      this.#ancestors.observe(ancestor, { attributeFilter: ["inert", "disabled"] });
    }
  }

  /** Whether the viewport already has a non-empty accessible name. */
  #hasAccessibleName(viewport: HTMLElement): boolean {
    const sources = this.#resolveNameSources(viewport);
    if (sources.length > 0) {
      return sources.some((source) => {
        const label = source.getAttribute("aria-label")?.trim();
        return Boolean(label || source.textContent?.trim());
      });
    }
    return Boolean(viewport.getAttribute("aria-label")?.trim());
  }

  /** Resolves unique, live `aria-labelledby` references in authored order. */
  #resolveNameSources(viewport: HTMLElement): Element[] {
    const ids = this.#nameReferenceIds(viewport);
    const sources: Element[] = [];
    for (const id of ids) {
      const source = viewport.ownerDocument.getElementById(id);
      if (source) sources.push(source);
    }
    return sources;
  }

  /** Observes external name sources so a retained region never becomes unnamed. */
  #syncNameSources(viewport: HTMLElement): void {
    const ids = this.#nameReferenceIds(viewport);
    const sources = this.#resolveNameSources(viewport).filter(
      (source) => !viewport.contains(source),
    );
    if (
      ids.length === this.#observedNameIds.size &&
      ids.every((id) => this.#observedNameIds.has(id)) &&
      sources.length === this.#observedNameSources.length &&
      sources.every((source, index) => source === this.#observedNameSources[index])
    ) {
      return;
    }

    this.#disconnectNameSources();
    this.#observedNameIds = new Set(ids);
    this.#observedNameSources = sources;
    if (ids.length > 0) {
      this.#nameGraph = new MutationObserver((records) => {
        if (this.#viewport === viewport && this.#hasRelevantNameGraphMutation(records)) {
          this.#refresh();
        }
      });
      const documentElement = viewport.ownerDocument.documentElement;
      if (documentElement) {
        this.#nameGraph.observe(documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["id"],
          attributeOldValue: true,
        });
      }
    }

    if (sources.length === 0) return;
    this.#nameSources = new MutationObserver(() => {
      this.#refresh();
    });
    for (const source of sources) {
      this.#nameSources.observe(source, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    }
  }

  /** Returns normalized unique label-reference ids in authored order. */
  #nameReferenceIds(viewport: HTMLElement): string[] {
    const tokens = viewport.getAttribute("aria-labelledby")?.trim().split(/\s+/).filter(Boolean);
    return Array.from(new Set(tokens));
  }

  /** Whether document-graph changes can resolve or invalidate a referenced id. */
  #hasRelevantNameGraphMutation(records: MutationRecord[]): boolean {
    for (const record of records) {
      if (record.type === "attributes") {
        const current = (record.target as Element).id;
        if (
          this.#observedNameIds.has(current) ||
          this.#observedNameIds.has(record.oldValue ?? "")
        ) {
          return true;
        }
        continue;
      }

      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (this.#nodeContainsObservedNameId(node)) return true;
      }
    }
    return false;
  }

  /** Whether a changed subtree contains one of the current label-reference ids. */
  #nodeContainsObservedNameId(node: Node): boolean {
    if (!(node instanceof Element)) return false;
    if (this.#observedNameIds.has(node.id)) return true;
    return Array.from(node.querySelectorAll<HTMLElement>("[id]")).some((element) =>
      this.#observedNameIds.has(element.id),
    );
  }

  /** Stops observing accessible-name sources. */
  #disconnectNameSources(): void {
    this.#nameSources?.disconnect();
    this.#nameSources = null;
    this.#nameGraph?.disconnect();
    this.#nameGraph = null;
    this.#observedNameIds.clear();
    this.#observedNameSources = [];
  }
}
