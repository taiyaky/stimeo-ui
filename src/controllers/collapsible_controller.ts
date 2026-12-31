import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { ExitTail } from "../utils/exit_tail";
import { HeldTarget } from "../utils/held_target";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { type StateReason, stateReasonFor } from "../utils/state_reason";
import { StateRegions } from "../utils/state_regions";
import { StylePropertyLease } from "../utils/style_property_lease";
import { SurfaceLease } from "../utils/surface_lease";

/**
 * Headless, accessible single-disclosure (collapsible) behavior.
 *
 * Markup contract (identifier: `stimeo--collapsible`):
 *   <div data-controller="stimeo--collapsible">
 *     <button data-stimeo--collapsible-target="trigger"
 *             data-action="click->stimeo--collapsible#toggle"
 *             aria-expanded="false" aria-controls="more">Show details</button>
 *     <div id="more" data-stimeo--collapsible-target="content"
 *          data-state="closed" hidden>…</div>
 *   </div>
 *
 * The trigger optionally carries a **label pair** — an `expandedLabel` and a
 * `collapsedLabel` target — and the controller shows the one that belongs to the
 * current state:
 *
 *   <button data-stimeo--collapsible-target="trigger" aria-expanded="false" …>
 *     <span data-stimeo--collapsible-target="collapsedLabel">Show details</span>
 *     <span data-stimeo--collapsible-target="expandedLabel" hidden>Hide details</span>
 *   </button>
 *
 * Implements the WAI-ARIA APG **Disclosure** pattern for a single inline region.
 * Unlike `stimeo--accordion` it manages exactly one trigger/content pair
 * with no sibling coordination, and unlike a dropdown the content expands in
 * flow and never closes on an outside click.
 *
 * @remarks
 * Behavior only — the consumer owns the height transition and all decoration.
 * The controller keeps the open lifecycle ordered so `hidden` (effectively
 * `display:none`) never blocks measurement or the transition:
 * - **Open**: drop `hidden` → measure the natural height into
 *   `--stimeo--collapsible-content-height` → set `data-state="open"`.
 * - **Close**: set `data-state="closed"` (CSS shrinks the height) → move focus
 *   out → make the content `inert` → re-apply `hidden` once the transition
 *   settles, and give the `inert` back. With no transition (or reduced motion,
 *   which the consumer's CSS expresses as a zero duration) `hidden` is applied
 *   immediately; an owned fallback covers missing terminal events.
 *
 * Content that is closing is on screen as presentation only: `Tab`, a press and
 * assistive technology pass over it. Focus inside it moves to the trigger, or to a
 * neighboring Tab stop when the trigger cannot take it, whether or not a transition
 * delays the hide. Opening again before the end gives the content back as it was.
 *
 * Each move of the open state is reported: `stimeo--collapsible:open` and
 * `stimeo--collapsible:close` dispatch `{ reason: StateReason }`, as soon as
 * `aria-expanded` and `data-state` are written — a close reports ahead of the focus
 * move, the `inert` and the `hidden`, so a listener that opens the region again keeps
 * both the content and the focus where they are. Both are informational, so neither is
 * cancelable. A call that leaves the state where it already was, the baseline
 * {@link connect} establishes, the reconciliation that follows target churn or a
 * morph, and {@link disconnect} are all silent.
 *
 * A Turbo morph leaves the region as the user left it, and a close transition running, while the
 * server declares the state it declared before: the trigger's `aria-expanded`, the content's
 * `data-state` without a trigger, or the `open` Value where neither says it. Another state of the
 * server's is taken over at once. State remains when the content or trigger keeps its authored `id`
 * or `data-value` and all keys present on that element still match. If neither element has a
 * matching identity, the disclosure starts from the server declaration.
 */
export class CollapsibleController extends Controller<HTMLElement> {
  static override targets = ["trigger", "content", "expandedLabel", "collapsedLabel"];
  static override values = {
    open: { type: Boolean, default: false },
  };
  static actions = ["toggle"] as const;
  static events = ["close", "open"] as const;

  declare readonly triggerTargets: HTMLElement[];
  declare readonly contentTargets: HTMLElement[];
  declare readonly expandedLabelTargets: HTMLElement[];
  declare readonly collapsedLabelTargets: HTMLElement[];

  declare openValue: boolean;

  /** Owns the `aria-expanded` written on each trigger, so one that departs gets its own back. */
  readonly #expanded = new AttributeLease<HTMLElement>("aria-expanded", this);
  /** Owns the `hidden` written on each content, so one that departs gets its own back. */
  readonly #contentHidden = new SurfaceLease(this, (content) =>
    retreatFocus(content, this.#triggers.current),
  );
  /** Owns the `data-state` written on each content, so one that departs gets its own back. */
  readonly #contentState = new AttributeLease<HTMLElement>("data-state", this);
  /** Owns the measured height on each content, so one that departs gets its own back. */
  readonly #height = new StylePropertyLease("--stimeo--collapsible-content-height", this);
  /** The content while its close transition runs: `inert`, then hidden when it settles. */
  readonly #exit = new ExitTail(this.identifier);
  /** Owns `hidden` on the trigger's label pair, which follows `aria-expanded`. */
  readonly #labels = new StateRegions(
    { whenTrue: () => this.expandedLabelTargets, whenFalse: () => this.collapsedLabelTargets },
    this,
  );
  /** The trigger and the content that show the state, and the earlier ones still held. */
  readonly #triggers = new HeldTarget(
    this,
    "trigger",
    () => this.triggerTargets,
    (trigger) => {
      this.#expanded.return(trigger);
      this.#labels.release(trigger);
    },
  );
  readonly #contents = new HeldTarget(
    this,
    "content",
    () => this.contentTargets,
    (content) => {
      if (content === this.#contents.current) this.#exit.stop();
      this.#contentHidden.return(content);
      this.#contentState.return(content);
      this.#height.return(content);
    },
  );
  /** Settles once on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#follow(this.#shown, true));
  /** The state shown last, which counts where a morph has just rendered the server's. */
  #open = false;
  /** The state the server declared last; `null` before the first connection. */
  #declared: boolean | null = null;
  /** Distinguishes dynamic target churn from the callbacks that precede `connect()`. */
  #connected = false;
  /** Whether state moves are reported: set once `connect()` settled the baseline. */
  #reporting = false;

  /**
   * Establishes the initial open/closed state without waiting for a close transition. A copy
   * of content that was closing — a page Turbo restores from its cache holds one — is hidden
   * and gives back the `inert` it was copied with.
   *
   * The DOM is the source of truth on reconnect (a Turbo cache restore, a move): an
   * **explicit** state attribute — `aria-expanded="true"`/`"false"` (or, with no
   * trigger, `data-state="open"`/`"closed"`) — is honored verbatim so a region the
   * user opened *or* closed survives a back-navigation, even when the declarative
   * `open` Value disagrees. An already-open region remains open without a
   * close/reopen cycle. The Value only seeds a genuinely fresh render where no
   * state attribute is present yet, and a declaration rewritten after connect moves
   * nothing; any opening animation in the seeded case belongs to the consumer's CSS.
   */
  override connect(): void {
    this.#connected = true;
    this.#triggers.connect();
    this.#contents.connect();
    this.#apply(this.#resolveOpen(false), false, "api");
    this.#concealEarlier();
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    this.#reporting = true;
    this.#morphs.observe(this.element);
  }

  /**
   * The state to show: the explicit one of the page on the first connection, then the one the
   * server declares where a morph brings another than before, or where neither the trigger nor
   * the content is known to be the same item's, and `shown` otherwise. A morph that moves the
   * widget shows only in the attributes it displaced.
   */
  #resolveOpen(isMorph: boolean, shown: boolean | null = this.#shown): boolean {
    const before = this.#declared;
    const { element, lease } = this.#source;
    const hasMorphed = isMorph || (element !== null && lease.displaced(element));
    const declared = this.#readState("served");
    this.#declared = declared;
    const isOther = this.#isOther;
    for (const held of [this.#triggers, this.#contents]) if (held.isOther) held.renew();
    if (before === null) return this.#readState("shown");
    return isOther || (hasMorphed && declared !== before) ? declared : (shown ?? this.#isOpen);
  }

  /**
   * Reads the explicit state attribute, as it stands or as the server rendered it last, or the
   * `open` Value where it says neither.
   *
   * @stimeoRuntimeOnly `open` is what the server declares, which seeds a first render and counts
   *   again where a morph changes it; the state shown in between is the user's.
   */
  #readState(kind: "served" | "shown"): boolean {
    const { element, lease, value } = this.#source;
    const served = kind === "served" && element ? lease.served(element) : undefined;
    const state = served === undefined ? value : served;
    if (state === "true" || state === "open") return true;
    if (state === "false" || state === "closed") return false;
    return this.openValue;
  }

  /** The element whose attribute says the state: the trigger, or the content without one. */
  get #source() {
    const trigger = this.#triggers.current;
    const element = trigger ?? this.#contents.current;
    const lease = trigger ? this.#expanded : this.#contentState;
    return {
      element,
      lease,
      value: element?.getAttribute(trigger ? "aria-expanded" : "data-state"),
    };
  }

  /** Whether nothing says that the state shown so far is that of the elements of now. */
  get #isOther(): boolean {
    const trigger = this.#triggers.current;
    const content = this.#contents.current;
    return (
      (!trigger || this.#triggers.isOther || this.#expanded.isOther(trigger)) &&
      (!content || this.#contents.isOther || this.#contentState.isOther(content))
    );
  }

  override disconnect(): void {
    this.#connected = false;
    this.#reporting = false;
    this.#morphs.disconnect();
    this.#exit.stop();
  }

  /** Shows the state on a trigger that arrives as the first one. */
  triggerTargetConnected(): void {
    this.#follow();
  }

  /**
   * Gives a trigger that no longer resolves as one its own values back, even after
   * `disconnect()` (a dropped identifier leaves it on the page), and while connected shows
   * the state on the trigger that stays. One that still resolves keeps its state.
   */
  triggerTargetDisconnected(trigger: HTMLElement): void {
    const shown = this.#shown;
    this.#triggers.depart(trigger);
    this.#follow(shown);
  }

  /** Settles a label that arrived after the state it belongs to was written. */
  expandedLabelTargetConnected(): void {
    this.#reflectLabels();
  }

  /** Settles a label that arrived after the state it belongs to was written. */
  collapsedLabelTargetConnected(): void {
    this.#reflectLabels();
  }

  /** Shows the label pair's side that belongs to the state, inside each trigger held. */
  #reflectLabels(): void {
    this.#triggers.each((trigger) => this.#labels.reflect(trigger, this.#isOpen));
  }

  /** Shows the state on content that arrives as the first one. */
  contentTargetConnected(): void {
    this.#follow();
  }

  /**
   * Gives content that no longer resolves as one its own values back, even after
   * `disconnect()`, and while connected shows the state on the content that stays. Content that
   * was closing as it moved is hidden at once: its transition does not go on in the new place.
   */
  contentTargetDisconnected(content: HTMLElement): void {
    const shown = this.#shown;
    this.#contents.depart(content);
    if (content === this.#contents.current) this.#exit.finish();
    this.#follow(shown);
  }

  /**
   * Follows a morph, or a change of the targets that Stimulus reported. What has left the page
   * by then is let go of, reported or not, so that a trigger and a content that are replaced
   * together are told from those before: they go on with the state `shown` until then where
   * either is the same item's, and start from what they were rendered with otherwise.
   */
  #follow(shown = this.#shown, isMorph = this.#morphs.pending): void {
    if (!this.#connected) return;
    for (const held of [this.#triggers, this.#contents]) {
      for (const element of [...held.earlier, held.current]) if (element) held.depart(element);
    }
    this.#adopt(shown, isMorph);
  }

  /**
   * Moves onto the first trigger and the first content, silently: each takes the state over from
   * the ones held until then, or keeps its own when there are none. The content left behind is
   * hidden at once, so none stays on screen beside the one that took its place. A close
   * transition that was running goes on where the same content stays closed.
   */
  #adopt(shown = this.#shown, isMorph = this.#morphs.pending): void {
    const triggerMoved = this.#triggers.take();
    const contentMoved = this.#contents.take();
    const open = this.#resolveOpen(isMorph, shown);
    this.#open = open;
    if (triggerMoved || isMorph) this.#reflectTriggers(open);
    if (!contentMoved && !isMorph) return;
    if (contentMoved) this.#exit.finish();
    const content = this.#contents.current;
    if (content && open) this.#reveal(content);
    else if (content && this.#exit.pending) {
      this.#contentState.write(content, "closed");
      this.#exit.cover(content);
    } else if (content) this.#hideNow(content);
    this.#concealEarlier();
  }

  /** Hides each earlier content still held at once, after the modals open inside it. */
  #concealEarlier(): void {
    for (const content of this.#contents.earlier) this.#hideNow(content);
  }

  /** Closes one content without waiting for a transition. */
  #hideNow(content: HTMLElement): void {
    this.#contentState.write(content, "closed");
    this.#conceal(content, false);
  }

  /** Writes the state on every trigger held, with the label pair inside it. */
  #reflectTriggers(open: boolean): void {
    this.#triggers.each((trigger) => {
      this.#expanded.write(trigger, open ? "true" : "false");
      this.#labels.reflect(trigger, open);
    });
  }

  /**
   * Toggles the region open/closed. Bound via `data-action` (click). A call that arrives
   * after the controller disconnected leaves the region as it is.
   */
  toggle(event?: Event): void {
    if (!this.#connected) return;
    this.#adopt();
    this.#apply(!this.#isOpen, true, stateReasonFor(event));
  }

  /**
   * The state the elements held show: the trigger's `aria-expanded`, or the content's
   * `data-state` with no trigger. One a morph has just rendered shows the server's, so the state
   * from before counts there. `null` while neither is held.
   */
  get #shown(): boolean | null {
    const { element, lease, value } = this.#source;
    if (!element) return null;
    if (lease.displaced(element) || lease.isOther(element)) return this.#open;
    return value === "true" || value === "open";
  }

  /** Whether the region is open. Both state attributes settle before the deferred hide. */
  get #isOpen(): boolean {
    return this.#shown === true;
  }

  /**
   * Drives the disclosure to `open`: the state attributes, then the label pair, then the
   * event, and only then what closing takes from the content — its focus, its operability
   * and, once the transition settles, its place on the page. The modals open inside the
   * content close before any of it.
   *
   * @param open - Target state.
   * @param waitForCloseTransition - When `false` (initial `connect`) the close
   *   path applies `hidden` immediately. This flag does not suppress consumer CSS
   *   on the open path.
   * @param reason - What drove the move, reported when the state actually moved.
   */
  #apply(open: boolean, waitForCloseTransition: boolean, reason: StateReason): void {
    if (!open) dismissWithin([this.#contents.current]);
    if (!this.#connected) return;
    const was = this.#isOpen;
    const content = this.#contents.current;
    this.#open = open;
    this.#triggers.each((trigger) => this.#expanded.write(trigger, open ? "true" : "false"));
    if (content) {
      if (open) {
        this.#reveal(content);
      } else {
        this.#contentState.write(content, "closed");
        this.#exit.announce([content]);
      }
    }
    // The label belongs to `aria-expanded`, so it moves with it rather than with
    // the content's `hidden`, which a close transition defers.
    this.#triggers.each((trigger) => this.#labels.reflect(trigger, open));
    if (was !== open && this.#reporting) {
      if (open) this.dispatch("open", { detail: { reason }, cancelable: false });
      else this.dispatch("close", { detail: { reason }, cancelable: false });
    }
    if (content && !open) this.#conceal(content, waitForCloseTransition);
  }

  /** Shows one content in an order where `hidden` never blocks the measurement. */
  #reveal(content: HTMLElement): void {
    this.#exit.stop();
    this.#contentHidden.write(content, null);
    // Measure the natural height only once it is laid out (hidden removed) so
    // the consumer's `height` transition has a concrete target to animate to.
    this.#height.write(content, `${content.scrollHeight}px`);
    this.#contentState.write(content, "open");
  }

  /**
   * Takes one closed content off the page: focus moves out of it, then it is hidden at once
   * or, with `wait`, stays rendered and `inert` until its transition settles. A `close`
   * listener and the focus move can both open the region again or take the controller away, so
   * each is followed by a check that the content still closes.
   */
  #conceal(content: HTMLElement, wait: boolean): void {
    if (this.#isClosing(content)) retreatFocus(content, this.#triggers.current);
    if (!this.#isClosing(content)) {
      this.#exit.release(content);
      return;
    }
    const hide = (): void => {
      // Content the page shows again on its own meanwhile stays on screen.
      if (content.getAttribute("data-state") === "closed") this.#contentHidden.write(content, "");
    };
    if (wait) {
      this.#exit.begin(content, [content], hide);
      return;
    }
    hide();
    this.#exit.release(content);
  }

  /** Whether `content` is still closed, with the controller there to hide it. */
  #isClosing(content: HTMLElement): boolean {
    return this.#connected && content.getAttribute("data-state") === "closed";
  }
}
