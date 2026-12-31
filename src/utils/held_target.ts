import { ownerOf } from "./event_owner";
import { isSameItem } from "./same_item";

/** The part of a Stimulus controller that says which elements are its own. */
export interface TargetHost {
  readonly scope: { containsElement(element: Element): boolean };
}

/**
 * Whether `element` is still one of the `targets` of `host`, for a `<name>TargetDisconnected`: one
 * that moved within the controller is, and so is one that left the page with it. Stimulus goes on
 * listing the controller's element as a target of itself once the identifier has left it; that
 * one is not.
 */
export function isOwnTarget(
  host: TargetHost,
  targets: readonly Element[],
  element: Element,
): boolean {
  return host.scope.containsElement(element) && targets.includes(element);
}

/**
 * The element of a singular target that carries a component's state, and every earlier one
 * the component wrote and has not given back.
 *
 * **What the component wrote and has not given back always shows its state.** Stimulus reads a
 * target attribute when the mutation is delivered: one that leaves and comes back within one
 * task — a morph, a script that swaps attributes — reports neither a departure nor an arrival.
 * An action in between that asked `has<Name>Target` would find nothing to write to, and no
 * callback would make up for it. So an element is held from its arrival until its
 * `<name>TargetDisconnected`, and only {@link HeldTarget.depart | depart} lets go of it, which
 * remembers the target that stays in the same call:
 *
 * - {@link HeldTarget.take | take} moves onto the target that is first now, and keeps the
 *   element held when none resolves;
 * - {@link HeldTarget.resolve | resolve} does the same for an action that only reads the
 *   element, and leaves the move for `take` to report;
 * - {@link HeldTarget.each | each} reaches every element held, the earlier ones first, and
 *   says which is current. A component writes the closed state on an earlier panel and the
 *   shared state on an earlier trigger, so an element that turns out to be a target still
 *   reads right, and one that has left gets the author's values back when its departure is
 *   delivered;
 * - {@link HeldTarget.show | show} does both, for a component that writes the same way
 *   whether the element moved or not.
 *
 * **An element that is first only until the task ends hands the state back.** One that came
 * and went within the task gets neither callback, and neither does the first target when its
 * attribute is away while a second one stands first. No callback would return the component
 * to the target that is first afterwards. `take` therefore looks again once the task is over,
 * and runs the component's own `<name>TargetDisconnected` for an element that is not the first
 * any more, and `<name>TargetConnected` after it when the element is still a target, as
 * Stimulus does for one that moved. An element of another item, as below, is the exception: put
 * ahead of a target that still resolves, it has started the component over once an event within
 * the task had the component call `take`, so the state of the one behind it has ended.
 *
 * **An element of another item does not take the state over.** Turbo renders the next item into
 * a component that stays, and a stream puts another item's element in place of one, so a state
 * carried over there answers for an item the user never touched. {@link HeldTarget.isOther |
 * isOther} tells it as a morph does for one element ({@link isSameItem}), so one that nothing
 * identifies is another item's, and the component then starts over on the element.
 *
 * It keeps no listener and no copy of the state. The component writes through its own leases;
 * `giveBack` returns them for one element.
 *
 * @example
 * ```ts
 * readonly #dialogs = new HeldTarget(
 *   this,
 *   "dialog",
 *   () => this.dialogTargets,
 *   (dialog) => this.#hidden.return(dialog),
 * );
 *
 * connect() {
 *   this.#dialogs.connect();
 *   this.#reflect();
 * }
 * dialogTargetConnected() {
 *   this.#dialogs.resolve();
 *   if (this.#connected) this.#adopt();
 * }
 * dialogTargetDisconnected(dialog: HTMLElement) {
 *   this.#dialogs.depart(dialog);
 *   if (this.#connected) this.#adopt();
 * }
 * #adopt() {
 *   if (this.#dialogs.take()) this.#reflect();
 * }
 * #reflect() {
 *   this.#dialogs.each((dialog, isCurrent) =>
 *     this.#hidden.write(dialog, isCurrent && this.#open ? null : ""),
 *   );
 * }
 * ```
 */
export class HeldTarget<T extends HTMLElement = HTMLElement> {
  readonly #host: TargetHost;
  readonly #name: string;
  readonly #targets: () => readonly T[];
  readonly #giveBack: (element: T) => void;
  readonly #held = new Set<T>();
  #current: T | null = null;
  /** The current element as {@link take} last reported it. */
  #taken: T | null = null;
  /** The first target at the last departure, for a controller that has not moved onto it yet. */
  #staying: T | null = null;
  /**
   * The element whose item the state is. None while it is the next one's to come, and two while
   * it was given to one that stands in for another: the one that stays keeps it, and the last,
   * which it was given to, where neither does.
   */
  #owners: readonly T[] = [];

  /**
   * @param host - The controller, whose scope and target callbacks count.
   * @param name - The target's name, which its callbacks begin with.
   * @param targets - Reads the controller's resolved targets, in document order.
   * @param giveBack - Returns every lease the component holds on one element. Left out for a
   *   text or a form value, which the element keeps.
   */
  constructor(
    host: TargetHost,
    name: string,
    targets: () => readonly T[],
    giveBack: (element: T) => void = () => {},
  ) {
    this.#host = host;
    this.#name = name;
    this.#targets = targets;
    this.#giveBack = giveBack;
  }

  /** The element that shows the state: `null` before a target resolved and once it departed. */
  get current(): T | null {
    return this.#current;
  }

  /** The elements still held from before the current one, which a component hides or closes. */
  get earlier(): readonly T[] {
    return [...this.#held].filter((element) => element !== this.#current);
  }

  /**
   * The element held, or the target behind it, that is or contains `node`; `null` when none
   * does. For an event of one certain element: the user acts on the one in front of them, which
   * can be another than the first and can have lost its attribute just then.
   */
  ownerOf(node: EventTarget | null | undefined): T | null {
    return ownerOf([...this.#held, ...this.#targets()], node);
  }

  /**
   * Moves onto the first target, or stays on the current element when none resolves now, and
   * says which it is. With neither, it is the target that stayed when the last one departed.
   * The next {@link take} still reports the move.
   */
  resolve(): T | null {
    const first = this.#first ?? (this.#current ? null : this.#staying);
    if (first && first !== this.#current) {
      // The attribute that was away as the state was given can be back by now.
      if (this.#owners.length === 0) this.#own();
      this.#held.add(first);
      this.#current = first;
      queueMicrotask(() => this.#lookAgain(first));
    }
    return this.#current;
  }

  /**
   * Resolves the target. Says whether it is another element than after the last call, `null`
   * included, so the component writes its state there: the one it has, or the one it starts with
   * where the element {@link isOther}.
   */
  take(): boolean {
    const current = this.resolve();
    const isMoved = current !== this.#taken;
    this.#taken = current;
    const [owner, second] = this.#owners;
    // The usual case, told without another look at the targets.
    const isSettled = current === null || (current === owner && !second);
    // One that has left keeps the state for the next of its item, and takes none over.
    if (!isSettled && this.#resolves(current) && !this.#standsIn(current) && !this.isOther) {
      this.renew();
    }
    return isMoved;
  }

  /**
   * Whether the state is another element's than the current one, which may have left some time
   * before, and nothing says that both stand for the same item. One that only stands in for an
   * element whose attribute is away has that one's state until the attribute is back or the
   * departure is delivered, which `take` does not report as a move: a component asks for both,
   * and {@link renew | renews} the state once it has started over.
   */
  get isOther(): boolean {
    const current = this.#current;
    const last = this.#owners.at(-1);
    if (!current || !last || this.#standsIn(current)) return false;
    return !this.#owners.includes(current) && !isSameItem(last, current);
  }

  /**
   * Says that the state is the current element's from now on, or while none resolves the one's
   * that comes next. One that stands in for an element whose attribute is away shares it with
   * that one, until it is known which of them stays. For a state the user gives the component,
   * and for the one it starts over with on an element that {@link isOther}.
   */
  renew(): void {
    const current = this.#current;
    if (current && this.#resolves(current) && this.#standsIn(current)) {
      this.#owners = [...this.#owners, current];
      return;
    }
    this.#own();
    // No callback reports an attribute that is away for part of a task and back at its end.
    queueMicrotask(() => {
      if (this.#owners.length === 0) this.#own();
    });
  }

  /** Makes the state the current element's, or the next one's while the current one resolves not. */
  #own(): void {
    const current = this.#current;
    this.#owners = current && this.#resolves(current) ? [current] : [];
  }

  /** Runs `write` for every element held: the earlier ones first, then the current one. */
  each(write: (element: T, isCurrent: boolean) => void): void {
    for (const element of this.earlier) write(element, false);
    if (this.#current) write(this.#current, true);
  }

  /** Moves onto the first target, then runs `write` for every element held, as `each` does. */
  show(write: (element: T, isCurrent: boolean) => void): void {
    this.take();
    this.each(write);
  }

  /**
   * Gives `element` back and forgets it, unless it still resolves as a target, as one that
   * moved within the controller does. The target that is first then is remembered, so the next
   * action finds it even while its attribute is away. For `<name>TargetDisconnected`, before
   * {@link take}, and after `disconnect()` too, since dropping the identifier leaves the element
   * on the page. An element that was never held is given back all the same: on a page restored
   * from the cache it can carry the values of an earlier instance.
   */
  depart(element: T): void {
    if (!this.#resolves(element)) {
      this.#giveBack(element);
      this.#held.delete(element);
      if (this.#current === element) this.#current = null;
      const staying = this.#owners.filter((owner) => owner !== element);
      if (staying.some((owner) => this.#resolves(owner))) this.#owners = staying;
    }
    this.#staying = this.#first;
  }

  /**
   * Starts a connection: gives back what stopped being a target while the controller was away,
   * and takes the first target.
   */
  connect(): void {
    for (const element of [...this.#held]) this.depart(element);
    this.take();
  }

  /** Reports `element` to the component when it was the first target only for a while. */
  #lookAgain(element: T): void {
    if (!this.#held.has(element)) return;
    const resolves = this.#resolves(element);
    const settled = this.#current !== element || this.#first === element;
    if (resolves && settled) return;
    this.#report("Disconnected", element);
    if (resolves) this.#report("Connected", element);
  }

  /** Calls the component's own callback for its target, when it declares one. */
  #report(change: "Connected" | "Disconnected", element: T): void {
    const callback: unknown = Reflect.get(this.#host, `${this.#name}Target${change}`);
    if (typeof callback === "function") callback.call(this.#host, element);
  }

  /**
   * The first target that is the controller's own. Stimulus goes on listing the controller's
   * element as a target of itself once the identifier has left it, and nothing reports that one
   * any more.
   */
  get #first(): T | null {
    const own = (element: T) => this.#host.scope.containsElement(element);
    return this.#targets().find(own) ?? null;
  }

  /** Whether the state is another element's, which lost its attribute and has not departed yet. */
  #standsIn(element: T): boolean {
    return this.#owners.some(
      (owner) => owner !== element && this.#held.has(owner) && !this.#resolves(owner),
    );
  }

  #resolves(element: T): boolean {
    return isOwnTarget(this.#host, this.#targets(), element);
  }
}
