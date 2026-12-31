import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { tabStopsWithin } from "../utils/focus_candidate";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { leavePlaces, retreatFocus } from "../utils/retreat_focus";
import { SubmissionOwner } from "../utils/submission_owner";
import { SurfaceLease } from "../utils/surface_lease";
import { dropCopiedBusy } from "../utils/turbo_busy";

/** What focus can go to in `faces`: a face that is a control itself, and the controls inside. */
const controlsIn = (faces: readonly HTMLElement[]): HTMLElement[] =>
  faces.flatMap((face) => [face, ...tabStopsWithin(face)]);

/**
 * Headless **optimistic UI** for Turbo form submissions — a server-bound
 * behavior that needs no Action Cable: it wraps a Turbo form
 * and applies a *declared* optimistic state the moment the submission starts,
 * keeps it when the server confirms, and **rolls it back** when the submission
 * fails. The pattern: flip the like button instantly; the success response (a
 * Turbo Stream) replaces the fragment with the server truth anyway, so the
 * client only needs the instant flip and the failure rollback. The controller
 * listens to Turbo's own `turbo:submit-*` events.
 *
 * Markup contract (identifier: `stimeo--optimistic`):
 *   <form id="like-form" data-controller="stimeo--optimistic" method="post" action="/likes">
 *     <button type="submit" aria-label="Like">
 *       <span data-stimeo--optimistic-target="hide">♡</span>
 *       <span hidden data-stimeo--optimistic-target="show">♥</span>
 *     </button>
 *   </form>
 *
 * On `turbo:submit-start`, every `show` target is unhidden and every `hide`
 * target hidden, the element gains `data-optimistic="true"` + `aria-busy="true"`,
 * and the event's source and submission token take ownership of that state. On
 * `turbo:submit-end`: only the same source and token can resolve it once. A missing
 * or null token pairs synthetic events from the same source, separately from
 * explicit tokens. The owner's terminal clears the pending hook and, with
 * `success === true`, dispatches `commit`
 * (the toggled state stays — the server response owns the final DOM), or on
 * failure rolls back the attributes it owns and dispatches `rollback`. Ownership is
 * released before either event is dispatched.
 *
 * What the controller writes is leased: the `hidden` of each face it moved, with the authored
 * value recorded in `data-<identifier>-hidden-lease`, and the element's own two attributes.
 * The records travel with a Turbo cache snapshot, so `connect()` can roll back the attributes
 * the controller still owns. On a form root Turbo writes `aria-busy` as well: its mark stays
 * while the request runs, and a snapshot taken then gives it up.
 *
 * @remarks
 * Behavior only — what "optimistic" looks like is the author's markup (the
 * show/hide pair) and CSS (`[data-optimistic="true"]`). Pairs with
 * `stimeo--submit-once` (double-submit guard) and `stimeo--live-counter`
 * (optimistic numbers). The listeners are delegated on the element, so a form
 * nested under it (or swapped for a new one) keeps working, and the submission
 * ownership is what keeps a sibling form's terminal from resolving this state.
 * Each new start replaces the previous submission's ownership, so only its
 * matching terminal can commit or roll back the optimistic state.
 * `connect()` rolls back the pending state in a restored Turbo cache snapshot.
 * An in-page move keeps a submission in flight and preserves its ownership.
 * On a real detach the listeners go with the element.
 *
 * **A Turbo morph leaves the optimistic state on** while the submission runs, where the element
 * retains an authored `id` or `data-value` and all its present keys match. The faces need none. A
 * failure then restores the faces the server rendered last. With neither identity key the element
 * shows the server state after a morph, and its submission still ends with `commit` or `rollback`.
 */
export class OptimisticController extends Controller<HTMLElement> {
  static override targets = ["show", "hide"];
  static events = ["commit", "rollback"] as const;

  declare readonly showTargets: HTMLElement[];
  declare readonly hideTargets: HTMLElement[];

  readonly #submission = new SubmissionOwner();
  readonly #gate = new DetachGate();
  readonly #listeners = new ListenerSet();
  /** Owns the `data-optimistic` that says a submission is under way. */
  readonly #pending = new AttributeLease<HTMLElement>("data-optimistic", this);
  /** Owns the element's `aria-busy` for the length of a submission. */
  readonly #busy = new AttributeLease<HTMLElement>("aria-busy", this);
  /** Owns the `hidden` of the faces it moved; one that goes hidden again hands focus on first. */
  readonly #hidden = new SurfaceLease(this, (face) =>
    retreatFocus(face, controlsIn(this.hideTargets)),
  );
  /** Shows the state on what a morph brought, or takes it off with the element's own hook. */
  readonly #morphs = new MorphRenderWatcher(
    () => {
      if (this.#isPending) this.#apply();
      else this.#revert();
    },
    { acrossMoves: true },
  );

  /** True between `connect()` and `disconnect()`, so a repeat connect rewinds nothing. */
  #connected = false;

  override connect(): void {
    // Only a page this instance did not apply the state to can be holding a stale
    // one: a restored snapshot. An in-page move and a repeat connect both leave a
    // live submission behind, so neither may rewind — the gate names the first and
    // the connected flag the second.
    const restored = !this.#connected && !this.#gate.pending;
    this.#gate.cancel();
    this.#connected = true;
    if (restored && this.element.hasAttribute("data-optimistic")) {
      this.#revert();
      dropCopiedBusy(this.element);
      // A listener of a modal closed there can turn the controller off.
      if (!this.#connected) return;
    }
    this.#listeners.add(this.element, "turbo:submit-start", this.#onSubmitStart);
    this.#listeners.add(this.element, "turbo:submit-end", this.#onSubmitEnd);
    this.#morphs.observe(this.element);
  }

  override disconnect(): void {
    this.#connected = false;
    this.#listeners.dispose();
    this.#morphs.disconnect();
    // Ownership outlives an in-page move or a `data-turbo-permanent` carry; a real detach
    // forgets it, and with it the end that would give everything back. A page that leaves keeps
    // the state: Turbo copies it only then, and the copy is rolled back as it connects.
    this.#gate.disconnected(this, () => {
      this.#submission.clear();
      if (this.element.isConnected) this.#revert();
    });
  }

  /** Gives a face that is no longer one its own `hidden` back, even after `disconnect()`. */
  showTargetDisconnected(face: HTMLElement): void {
    if (!this.#faces.has(face)) this.#hidden.return(face);
  }

  /** Does the same for a face of the other side. */
  hideTargetDisconnected(face: HTMLElement): void {
    this.showTargetDisconnected(face);
  }

  readonly #onSubmitStart = (event: Event): void => {
    this.#submission.begin(event);
    this.#apply();
  };

  readonly #onSubmitEnd = (event: Event): void => {
    const success = this.#submission.resolve(event);
    if (success === null) return;
    // The faces a success leaves are no longer this controller's: the server response owns the
    // final DOM, and a later failure cannot revert a confirmed state.
    if (success) for (const face of this.#faces) this.#hidden.adopt(face);
    this.#revert();
    if (success) this.dispatch("commit");
    else this.dispatch("rollback");
  };

  /**
   * Shows the optimistic state. The faces that go hand focus on to the ones that are shown then,
   * once the modals open inside them are closed.
   */
  #apply(): void {
    this.#busy.write(this.element, "true");
    this.#pending.write(this.element, "true");
    for (const target of this.showTargets) this.#setHidden(target, null);
    leavePlaces(this.hideTargets, controlsIn(this.showTargets));
    for (const target of this.hideTargets) this.#setHidden(target, "");
  }

  /** Hides or reveals a face, and leaves one alone that already is. */
  #setHidden(face: HTMLElement, hidden: "" | null): void {
    if (face.hasAttribute("hidden") !== (hidden !== null)) this.#hidden.write(face, hidden);
  }

  /** Puts back everything this controller wrote and nothing has written since. */
  #revert(): void {
    for (const face of this.#faces) this.#hidden.return(face);
    this.#pending.return(this.element);
    this.#busy.return(this.element);
  }

  /** The faces, one registered on both sides once; the ones a failure shows again come first. */
  get #faces(): ReadonlySet<HTMLElement> {
    return new Set([...this.hideTargets, ...this.showTargets]);
  }

  /** Whether the element still shows the hook this controller wrote. */
  get #isPending(): boolean {
    return this.#pending.written(this.element) === this.element.getAttribute("data-optimistic");
  }
}
