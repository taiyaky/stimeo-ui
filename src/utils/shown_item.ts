import type { HeldTarget } from "./held_target";
import { ListenerSet } from "./listener_set";
import { itemIn } from "./sent_content";

/**
 * Runs `action` once the page has settled after a change: behind the passes the change queues, and
 * the ones the callbacks of its mutations queue.
 */
export function afterPasses(action: () => void): void {
  queueMicrotask(() => queueMicrotask(() => queueMicrotask(action)));
}

/**
 * Tells a modal that the surface it shows stands for another item than the one the user opened.
 *
 * Turbo renders the next item into a surface in place, by a morph, and puts another surface in
 * its place, by a stream or a frame without one. Left open, "Delete A?" would become "Delete B?"
 * under the user's hand. The surface is read as {@link itemIn} reads it, ahead of the change and
 * again after it, and `onChange` runs where the two differ: a surface with an `id` or a
 * `data-value` stands for what that names, and any other one for what it says and sends.
 *
 * The second reading waits for the passes other components run after a change: a field one of
 * them fills, or a text it writes, is gone until then without being changed. All of it happens
 * before the page is drawn and before the next event, so the user never acts on the other item.
 *
 * A morph reports itself on the elements it renders and not on the ones it takes away, so
 * {@link observe} an element that holds the surface. A surface that is replaced is met by
 * {@link take}, which stands for the one of the {@link HeldTarget}.
 *
 * @example
 * ```ts
 * readonly #item = new ShownItem(this.#dialogs, () => this.#closeSilently());
 *
 * open(): void {
 *   this.#adoptDialog();
 *   this.#item.settle(); // what the page changed in this task is judged first
 *   this.#dialogs.renew();
 *   // …
 *   this.#item.observe(this.element);
 * }
 *
 * close(): void {
 *   this.#item.disconnect();
 * }
 *
 * #adoptDialog(): void {
 *   if (!this.#item.take()) return;
 *   this.#reflect();
 *   this.#item.whenSame(() => this.#trap.refreshContainer());
 * }
 * ```
 */
export class ShownItem {
  readonly #surfaces: HeldTarget;
  readonly #onChange: (isReplaced: boolean) => void;
  readonly #listeners = new ListenerSet();
  /** The surface whose item the state is: one that left, until the next one is compared to it. */
  #owner: HTMLElement | null = null;
  /**
   * What the surface may read as after the change that is not judged yet, for the state to stay:
   * as the item it is of, and as none still where the change does not tell whether one is to come.
   */
  #before: readonly string[] | null = null;
  /** Whether `onChange` was told that there is no surface any more, until the next one is there. */
  #isGone = false;
  #isReplaced = false;
  #postponed: (() => void) | null = null;

  /**
   * @param surfaces - The surfaces of the component, of which the current one is read.
   * @param onChange - Runs once the surface turned out to be another item's. `isReplaced` says
   *   that it is another element, put there by something else than a morph.
   */
  constructor(surfaces: HeldTarget, onChange: (isReplaced: boolean) => void) {
    this.#surfaces = surfaces;
    this.#onChange = onChange;
  }

  /** Follows the morphs that render `root` or anything in it, in place of what it followed. */
  observe(root: Element): void {
    this.disconnect();
    this.#listeners.add(root, "turbo:before-morph-element", ({ target }) => {
      if (this.#before !== null) return;
      // Where none is there, only a morph of all of `root` says, once, that none is to come.
      const isDecided = target === root && !this.#isGone;
      this.#judge(isDecided ? [this.#held] : [this.#held, this.#read()], false);
    });
  }

  /** Whether a morph has come that is not judged yet. */
  get pending(): boolean {
    return this.#before !== null && !this.#isReplaced;
  }

  /** Starts a connection of the surfaces, as {@link HeldTarget.connect} does. */
  connect(): void {
    this.#surfaces.connect();
    this.#compare();
  }

  /**
   * Moves onto the first surface, as {@link HeldTarget.take} does, and has one that took the
   * place of another judged. Says whether the component writes its state there.
   */
  take(): boolean {
    const isMoved = this.#surfaces.take();
    return this.#compare() || isMoved;
  }

  /** Judges what the page changed, now, for an action in the task of that change. */
  settle(): void {
    const isSame = this.#isSame;
    const postponed = this.#postponed;
    this.#before = null;
    this.#postponed = null;
    if (isSame) {
      postponed?.();
      return;
    }
    this.#isGone = !this.#surfaces.current;
    this.#onChange(this.#isReplaced);
  }

  /**
   * Runs `action`, which only suits the same item, at once — or, where the page has just brought
   * what reads as another, once that turned out to be the same.
   */
  whenSame(action: () => void): void {
    if (this.#isSame) action();
    else this.#postponed = action;
  }

  /** Stops following, and drops a judgement that is due. */
  disconnect(): void {
    this.#listeners.dispose();
    this.#before = null;
    this.#isGone = false;
    this.#postponed = null;
  }

  /** Whether the surface reads as the same item as ahead of the change, if there was any. */
  get #isSame(): boolean {
    return this.#before === null || this.#before.includes(this.#read());
  }

  /** The item the state is of. */
  get #held(): string {
    return this.#owner ? itemIn(this.#owner) : "";
  }

  /** The item the current surface stands for. */
  #read(): string {
    const { current } = this.#surfaces;
    return current ? itemIn(current) : "";
  }

  /** Whether the current surface has taken the place of another, which is judged then. */
  #compare(): boolean {
    const isOther = this.#surfaces.isOther;
    if (isOther) {
      if (this.#before === null && this.#owner) this.#judge([this.#held], true);
      this.#surfaces.renew();
      this.#owner = null;
    }
    // While none resolves, the next one is still to be compared to the one that left. One whose
    // attribute is only away for a moment stays the owner until it departs.
    const { current, earlier } = this.#surfaces;
    if (current) this.#isGone = false;
    if (current && !(this.#owner && earlier.includes(this.#owner))) this.#owner = current;
    return isOther;
  }

  #judge(before: readonly string[], isReplaced: boolean): void {
    this.#before = before;
    this.#isReplaced = isReplaced;
    afterPasses(() => this.settle());
  }
}
