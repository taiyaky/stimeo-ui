import { ExitCover } from "./exit_cover";
import { TransitionCompletion } from "./transition_completion";

/**
 * The visual tail of a part that has closed: its elements stay rendered while the exit
 * transition runs, as presentation only. For the length of the tail each element is under an
 * {@link ExitCover}: `inert`, so it takes no focus and no pointer input and is left out of the
 * accessibility tree, and known as leaving. When the transition settles the owner hides the
 * elements and their `inert` is given back. The owner moves focus out before it begins.
 *
 * One tail runs at a time. A tail that ends early — the part opens again, its panel is
 * replaced, the controller disconnects — gives the `inert` back without completing;
 * {@link finish} completes one ahead of its transition instead. An idle instance holds no
 * element and no callback.
 */
export class ExitTail {
  readonly #transition = new TransitionCompletion();
  readonly #cover: ExitCover;
  /** Completes the running tail; `null` while none runs. */
  #settle: (() => void) | null = null;

  /**
   * @param owner - Names the `inert` lease record on each element; the controller's identifier.
   */
  constructor(owner: string) {
    this.#cover = new ExitCover(owner);
  }

  /** Whether a tail is running. */
  get pending(): boolean {
    return this.#settle !== null;
  }

  /**
   * Makes `elements` known as leaving before their tail begins, from the moment the closed state
   * is written: the listeners told of the close already find them leaving. {@link begin} or
   * {@link stop} follows on every path.
   */
  announce(elements: readonly HTMLElement[]): void {
    for (const element of elements) this.#cover.announce(element);
  }

  /**
   * Starts the tail in place of one that is running: makes each of `elements` `inert`, waits
   * for the transitions of `waitOn` to settle, then runs `complete` and gives the `inert`
   * back. With no transition to wait for it completes before returning.
   *
   * @param waitOn - The element whose exit transition times the tail.
   * @param elements - Every element that stays rendered through the tail.
   * @param complete - Hides the elements; runs once, and not at all for a tail ended early.
   */
  begin(waitOn: HTMLElement, elements: readonly HTMLElement[], complete: () => void): void {
    this.stop();
    const settle = (): void => {
      this.#settle = null;
      try {
        complete();
      } finally {
        this.#cover.releaseAll();
      }
    };
    this.#settle = settle;
    for (const element of elements) this.#cover.cover(element);
    this.#transition.wait(waitOn, settle);
  }

  /** Makes `element` `inert` for the rest of a running tail; does nothing while none runs. */
  cover(element: HTMLElement): void {
    if (this.pending) this.#cover.cover(element);
  }

  /**
   * Gives one element's `inert` back: an element that stopped being part of the tail, or one
   * on a copy of the page that carries the record of a tail another instance was running.
   */
  release(element: HTMLElement): void {
    this.#cover.release(element);
  }

  /** Completes a running tail at once, without waiting for the rest of its transition. */
  finish(): void {
    this.#transition.cancel();
    this.#settle?.();
  }

  /** Ends a running tail without completing it and gives every `inert` back. */
  stop(): void {
    this.#transition.cancel();
    this.#settle = null;
    this.#cover.releaseAll();
  }
}
