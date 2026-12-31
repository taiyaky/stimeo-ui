import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { HeldTarget } from "../utils/held_target";
import { LayoutObserver } from "../utils/layout_observer";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { retreatFocus } from "../utils/retreat_focus";
import { stateReasonFor } from "../utils/state_reason";
import { StateRegions } from "../utils/state_regions";

/**
 * Rounding tolerance (px) applied to the overflow comparison.
 *
 * `scrollHeight` can exceed `clientHeight` by a pixel on text that shows every line:
 * Firefox reports it for a line height close to the font's own glyph height.
 */
const OVERFLOW_EPSILON = 1;

/**
 * Headless "read more / truncate" behavior for visually clamped text.
 *
 * Markup contract (identifier: `stimeo--read-more`):
 *   <div data-controller="stimeo--read-more">
 *     <p id="bio" data-stimeo--read-more-target="content" data-state="collapsed">…</p>
 *     <button data-stimeo--read-more-target="trigger"
 *             data-action="click->stimeo--read-more#toggle"
 *             aria-expanded="false" aria-controls="bio" hidden>
 *       <span data-stimeo--read-more-target="collapsedLabel">Read more</span>
 *       <span data-stimeo--read-more-target="expandedLabel" hidden>Read less</span>
 *     </button>
 *   </div>
 *
 * There is no dedicated APG widget; the toggle borrows the **Disclosure**
 * convention (`aria-expanded`). The visual clamp itself (`line-clamp`,
 * `-webkit-line-clamp`, a `max-height`) is the consumer's CSS, keyed off `data-state`.
 *
 * @remarks
 * Behavior only. The full text always stays in the DOM — the clamp is purely
 * visual, so assistive technology reads everything regardless of state; here
 * `aria-expanded` therefore signals the *visual* expansion, not content hidden
 * from AT. The controller's extra job is **overflow detection**: when the
 * content is not actually clamped (it fits), the toggle is `hidden` so no
 * pointless "read more" is offered. Resizes, content changes, and target
 * replacement re-evaluate it; a toggle that is hidden hands its focus to the nearest control.
 * Where the engine applies the standard `line-clamp`, the content's inline style is
 * written and put back within one task to measure the lines it hides. A clamped box
 * taller than the lines it shows (a `min-height`, or a row that stretches it to a taller
 * neighbour) has room for hidden lines, so those go unnoticed.
 *
 * The trigger takes an optional **label pair**: where both `collapsedLabel` and
 * `expandedLabel` sit inside it, `hidden` follows the expanded state — the half that
 * belongs to the state is shown and the other hidden, over whatever visibility the
 * markup declares. A half whose counterpart is missing is left as authored, since
 * hiding it would take the trigger's only label with it. The accessible name is the
 * consumer's to write.
 *
 * Each move of the expanded state is reported: `stimeo--read-more:open` and
 * `stimeo--read-more:close` dispatch `{ reason: StateReason }`, after
 * `data-state` and `aria-expanded` are written. Both are informational, so
 * neither is cancelable. {@link toggle} is the only thing that moves the state,
 * so the baseline {@link connect} establishes, the re-evaluation that follows
 * a resize, target churn or a morph, and {@link disconnect} say nothing.
 *
 * A Turbo morph leaves the text as the user left it while the server declares the state it declared
 * before: the content's `data-state`, or the `collapsed` Value where it has none. Another server
 * state is taken over. The content or trigger can retain the user's state through an authored `id`
 * or `data-value`, with every key present on that element matching. If neither target is identified
 * as the same item, the server declaration decides the state.
 */
export class ReadMoreController extends Controller<HTMLElement> {
  static override targets = ["content", "trigger", "expandedLabel", "collapsedLabel"];
  static override values = {
    collapsed: { type: Boolean, default: true },
  };
  static actions = ["toggle"] as const;
  static events = ["close", "open"] as const;

  declare readonly contentTargets: HTMLElement[];
  declare readonly triggerTargets: HTMLElement[];
  declare readonly expandedLabelTargets: HTMLElement[];
  declare readonly collapsedLabelTargets: HTMLElement[];

  declare collapsedValue: boolean;

  #connected = false;
  #collapsed = true;
  /** The state the server declared last; `null` before the first connection. */
  #declared: boolean | null = null;
  #observedContent: HTMLElement | null = null;
  #contentMutationObserver: MutationObserver | null = null;

  readonly #update = (): void => {
    if (this.#connected) this.#evaluateOverflow();
  };
  readonly #layout = new LayoutObserver(this.#update);
  readonly #contentState = new AttributeLease<HTMLElement>("data-state", this);
  readonly #triggerState = new AttributeLease<HTMLElement>("aria-expanded", this);
  readonly #triggerVisibility = new AttributeLease<HTMLElement>("hidden", this);
  /** Settles once on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#follow(true));

  /** The content that shows the state, and the earlier ones not given back yet. */
  readonly #contents = new HeldTarget(
    this,
    "content",
    () => this.contentTargets,
    (content) => this.#contentState.return(content),
  );
  /** The trigger that shows the state, and the earlier ones not given back yet. */
  readonly #triggers = new HeldTarget(
    this,
    "trigger",
    () => this.triggerTargets,
    (trigger) => {
      this.#labels.release(trigger);
      this.#triggerState.return(trigger);
      this.#triggerVisibility.return(trigger);
    },
  );

  /** Owns `hidden` on the trigger's two labels. */
  readonly #labels = new StateRegions(
    { whenTrue: () => this.expandedLabelTargets, whenFalse: () => this.collapsedLabelTargets },
    this,
  );

  override connect(): void {
    this.#connected = true;
    this.#contents.connect();
    this.#triggers.connect();
    this.#syncTargets();
    this.#morphs.observe(this.element);
  }

  override disconnect(): void {
    this.#connected = false;
    this.#morphs.disconnect();
    this.#stopObservingContent();
  }

  contentTargetConnected(): void {
    this.#follow();
  }

  contentTargetDisconnected(content: HTMLElement): void {
    this.#contents.depart(content);
    this.#follow();
  }

  triggerTargetConnected(): void {
    this.#follow();
  }

  /** Restores disclosure and label attributes when a button leaves the trigger scope. */
  triggerTargetDisconnected(trigger: HTMLElement): void {
    this.#triggers.depart(trigger);
    this.#follow();
  }

  expandedLabelTargetConnected(): void {
    this.#follow();
  }

  collapsedLabelTargetConnected(): void {
    this.#follow();
  }

  /** Toggles between the collapsed (clamped) and expanded states. */
  toggle(event?: Event): void {
    if (!this.#connected) return;
    this.#adopt(this.#morphs.pending);
    this.#collapsed = !this.#collapsed;
    this.#syncTargets();
    const detail = { reason: stateReasonFor(event) };
    if (this.#collapsed) this.dispatch("close", { detail, cancelable: false });
    else this.dispatch("open", { detail, cancelable: false });
  }

  /**
   * Resolves the targets and the state they show: the one the server declares where a morph
   * brings another than before, or where neither the content nor the trigger is known to be the
   * same item's, and the state so far otherwise.
   *
   * On the first connection the DOM is the source of truth: an explicit
   * `data-state="expanded"`/`"collapsed"` is honored verbatim so a block the user expanded *or*
   * collapsed survives a back-navigation, even when the declarative `collapsed` Value
   * disagrees. The Value seeds only a genuinely fresh render (no `data-state` yet), and a
   * declaration rewritten after connect moves nothing.
   */
  #adopt(isMorph: boolean): void {
    this.#contents.take();
    this.#triggers.take();
    const content = this.#contents.current;
    if (!content && this.#declared !== null) return;

    const shown = content?.getAttribute("data-state");
    const served = content ? this.#contentState.served(content) : undefined;
    const declared = this.#readState(served === undefined ? shown : served);
    const isOther = this.#isOther;
    // A morph that moves the widget shows only in the attribute it displaced.
    const hasMorphed = isMorph || (content && this.#contentState.displaced(content));
    if (this.#declared === null) this.#collapsed = this.#readState(shown);
    else if (isOther || (hasMorphed && declared !== this.#declared)) this.#collapsed = declared;
    for (const held of [this.#contents, this.#triggers]) if (held.isOther) held.renew();
    this.#declared = declared;
  }

  /** Whether nothing says that the state so far is that of the elements of now. */
  get #isOther(): boolean {
    const content = this.#contents.current;
    const trigger = this.#triggers.current;
    return (
      (!content || this.#contents.isOther || this.#contentState.isOther(content)) &&
      (!trigger || this.#triggers.isOther || this.#triggerState.isOther(trigger))
    );
  }

  /**
   * The state a `data-state` says, or the `collapsed` Value where it says none.
   *
   * @stimeoRuntimeOnly `collapsed` is what the server declares, which seeds a first render and
   *   counts again where a morph changes it; the state shown in between is the user's.
   */
  #readState(state: string | null | undefined): boolean {
    if (state === "expanded") return false;
    if (state === "collapsed") return true;
    return this.collapsedValue;
  }

  /**
   * Follows a morph, or a change of the targets that Stimulus reported. What has left the page
   * by then shows no state any more, reported or not, so a content and a trigger that are
   * replaced together start from what they were rendered with.
   */
  #follow(isMorph = this.#morphs.pending): void {
    for (const held of [this.#contents, this.#triggers]) {
      for (const element of [...held.earlier, held.current]) if (element) held.depart(element);
    }
    this.#syncTargets(isMorph);
  }

  /** Writes the state onto the current content and the triggers; an earlier content is collapsed. */
  #reflect(): void {
    this.#contents.each((content, isCurrent) =>
      this.#contentState.write(content, isCurrent && !this.#collapsed ? "expanded" : "collapsed"),
    );
    this.#triggers.each((trigger) => {
      this.#triggerState.write(trigger, String(!this.#collapsed));
      this.#labels.reflect(trigger, !this.#collapsed);
    });
  }

  #syncTargets(isMorph = this.#morphs.pending): void {
    if (!this.#connected) return;
    this.#adopt(isMorph);
    this.#syncContentObservation();
    this.#reflect();
    this.#evaluateOverflow();
  }

  #syncContentObservation(): void {
    const next = this.#contents.current;
    if (next === this.#observedContent) return;

    this.#stopObservingContent();
    if (!next) return;

    this.#observedContent = next;
    this.#layout.observe(next);
    this.#layout.observeViewport();
    this.#layout.observeDescendantLoads(next);

    if (typeof MutationObserver !== "undefined") {
      this.#contentMutationObserver = new MutationObserver(this.#update);
      this.#contentMutationObserver.observe(next, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
  }

  #stopObservingContent(): void {
    this.#layout.disconnect();
    this.#observedContent = null;
    this.#contentMutationObserver?.disconnect();
    this.#contentMutationObserver = null;
  }

  /**
   * Hides the triggers while the collapsed content shows all it holds; the one that has focus
   * hands it on first.
   */
  #evaluateOverflow(): void {
    const content = this.#contents.current;
    if (!content) return;

    const needless = this.#collapsed && !this.#hidesContent(content);
    this.#triggers.each((trigger) => {
      if (needless) retreatFocus(trigger, null);
      // A listener of that focus move can have expanded the content.
      this.#triggerVisibility.write(trigger, needless && this.#collapsed ? "" : null);
    });
  }

  /**
   * Whether the collapsed content holds more than its box shows. Content cut by a height or by
   * the prefixed clamp overflows the box. The lines the standard `line-clamp` hides are laid
   * out nowhere and no scroll metric counts them, so there the content is measured without it.
   */
  #hidesContent(content: HTMLElement): boolean {
    if (this.#overflows(content.scrollHeight, content)) return true;
    const computed = getComputedStyle(content);
    // "" where the engine has no such property, "-webkit-legacy" for the prefixed clamp.
    const clamp = computed.getPropertyValue("continue");
    if (clamp !== "collapse" && clamp !== "discard") return false;

    const { style } = content;
    const bare = !content.hasAttribute("style");
    const authored = style.cssText;
    // Zero durations rather than no transition, which would end those already running.
    const still = "transition-duration:0s!important;transition-delay:0s!important";
    // The box holds its size across the lines, by the two limits a flex container keeps to as
    // well: one that grew would move the page's scroll position in WebKit. It holds its display
    // too, which the clamp turns from `-webkit-box` into `flow-root`: without the clamp the
    // margins of its paragraphs would stop collapsing and add height.
    const { blockSize, inlineSize, display, overflowY } = computed;
    const held = `min-block-size:${blockSize}!important;max-block-size:${blockSize}!important;display:${display}!important`;
    // Only a scroll container counts its padding after the lines. Becoming one takes from a flex
    // or grid item the minimum that a long word gives it, so that box holds its line length too.
    // One that is a scroll container already does not: a held length changes what the item asks
    // of its grid tracks, which would move its neighbours.
    const scrolls = overflowY !== "visible" && overflowY !== "clip";
    const cut = scrolls
      ? ""
      : `overflow:hidden!important;min-inline-size:${inlineSize}!important;max-inline-size:${inlineSize}!important;`;
    style.cssText = `${authored};${still};${held};${cut}line-clamp:none!important`;
    const unclamped = content.scrollHeight;
    style.cssText = `${authored};${still}`;
    // This reading applies the clamp again before the authored transitions return.
    const hides = this.#overflows(unclamped, content);
    style.cssText = authored;
    // Asked for before it is removed: engines write a changed `style` to its attribute only when
    // the attribute is read, and removing one that is not written yet does nothing.
    if (bare && content.hasAttribute("style")) content.removeAttribute("style");
    return hides;
  }

  #overflows(height: number, box: HTMLElement): boolean {
    return height > box.clientHeight + OVERFLOW_EPSILON;
  }
}
