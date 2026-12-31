import { ListenerSet } from "./listener_set";
import { MicrotaskCoalescer } from "./microtask_coalescer";
import { followMorphFocus } from "./morph_focus";

/** How a {@link MorphRenderWatcher} treats the reconnection that completes a move. */
export interface MorphRenderOptions {
  /**
   * Runs the pass a disconnection released once more when the same element is observed again.
   *
   * A morph that moves the element takes it out and puts it in again before the pass it asked
   * for can run, and Stimulus disconnects and connects the controller in between. For output
   * that a reconnection leaves alone because what it shows is still going on, such as a grab or
   * a load: what the morph took off is still missing then. For a controller that reports what the
   * page changed, too: {@link MorphRenderWatcher.isResuming} tells that connection from another.
   */
  readonly acrossMoves?: boolean;
}

/**
 * Coalesces retained-element morphs and explicit lifecycle requests into one pass.
 *
 * Observe the controller's element after its initial state is settled. Morphs on
 * that element and bubbling morphs on its descendants share the same microtask
 * as {@link schedule}. The callback repairs derived output; the controller owns
 * any logical transition reporting. The first observation of a page also has the page keep its
 * focus through its morphs ({@link followMorphFocus}). {@link disconnect} releases the listener and
 * cancels pending work, including work from an earlier connected lifetime, unless the
 * consumer asks for it across moves ({@link MorphRenderOptions}).
 */
export class MorphRenderWatcher {
  readonly #listeners = new ListenerSet();
  readonly #pass: MicrotaskCoalescer;
  readonly #acrossMoves: boolean;
  #element: Element | null = null;
  /** The element whose requested pass a {@link disconnect} released in this mutation batch. */
  #unanswered: Element | null = null;
  readonly #onMorph = (): void => this.#pass.schedule();

  /**
   * @param run - the single pass that repairs the settled controller's output.
   * @param options - whether a released pass runs after the reconnection of a move.
   */
  constructor(run: () => void, { acrossMoves = false }: MorphRenderOptions = {}) {
    this.#pass = new MicrotaskCoalescer(run);
    this.#acrossMoves = acrossMoves;
  }

  /**
   * Whether `element` connects again after a morph moved it, with the pass that the morph asked for
   * still to run. {@link observe} takes that pass over, so ask before it. What the controller last
   * reported is then what the pass compares with: a connection that took the element as it finds it
   * now would leave the change that came with the move unreported. A script's move asks for no pass,
   * and an element that connects in a later batch starts over.
   */
  isResuming(element: Element): boolean {
    return this.#unanswered === element;
  }

  /** Opens observation; observing the same element again preserves queued work. */
  observe(element: Element): void {
    if (this.#element === element) return;
    followMorphFocus();
    this.disconnect();
    this.#element = element;
    this.#pass.activate();
    this.#listeners.add(element, "turbo:morph-element", this.#onMorph);
    if (this.#unanswered === element) this.schedule();
    this.#unanswered = null;
  }

  /** Requests one pass; requests outside an observed lifetime are ignored. */
  schedule(): void {
    this.#pass.schedule();
  }

  /** Whether a pass requested by a morph or {@link schedule} has yet to run. */
  get pending(): boolean {
    return this.#pass.pending;
  }

  /** Releases observation and pending work synchronously; safe to repeat. */
  disconnect(): void {
    if (this.#acrossMoves && this.pending) {
      this.#unanswered = this.#element;
      // Stimulus connects an element that moved in the batch that disconnected it.
      queueMicrotask(() => {
        this.#unanswered = null;
      });
    }
    this.#listeners.dispose();
    this.#pass.cancel();
    this.#element = null;
  }
}
