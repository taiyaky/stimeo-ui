import { ownerOf } from "./event_owner";
import type { TargetHost } from "./held_target";
import { targetSelector } from "./target_selector";

/** The controller whose plural target {@link HeldTargets} counts. */
interface PluralTargetHost extends TargetHost {
  readonly identifier: string;
}

/** Whether `later` comes after `element` in the document. */
const isFollowedBy = (element: Element, later: Element): boolean =>
  (element.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/**
 * The elements of a plural target: each one that resolves, and each one listed before whose
 * departure has not been delivered.
 *
 * **An element whose target attribute is away for a moment still counts.** Stimulus reads the
 * attribute when the mutation is delivered, so one that leaves and comes back within one task
 * reports neither a departure nor an arrival. An action in between that read `<name>Targets`
 * would leave the element out, and nothing would make up for it: a field would go on submitting
 * the value from before the action, and every element behind it would count one place less. So
 * {@link HeldTargets.all | all} lists an element from the first time it was listed until its
 * `<name>TargetDisconnected`, in its place in the document, and only
 * {@link HeldTargets.depart | depart} lets go of it. One that is not in the controller any more is
 * left out at once.
 *
 * {@link HeldTarget} is for a singular target, whose elements hand one state on to each other.
 * Here every element shows a state of its own, so none is the current one and nothing is handed
 * on: the component writes to each it lists and `giveBack` returns what it wrote on one element.
 *
 * An element that came and went within the task gets no callback from Stimulus. When it was
 * listed in between, the component's own `<name>TargetDisconnected` runs once the task is over.
 *
 * @example
 * ```ts
 * readonly #items = new HeldTargets(
 *   this,
 *   "item",
 *   () => this.itemTargets,
 *   (item) => this.#checked.return(item),
 * );
 *
 * connect() {
 *   this.#items.connect();
 *   this.#reflect();
 * }
 * itemTargetConnected() {
 *   if (this.#connected) this.#reflect();
 * }
 * itemTargetDisconnected(item: HTMLElement) {
 *   this.#items.depart(item);
 * }
 * #reflect() {
 *   for (const item of this.#items.all) this.#checked.write(item, String(this.#isOn(item)));
 * }
 * ```
 */
export class HeldTargets<T extends HTMLElement = HTMLElement> {
  readonly #host: PluralTargetHost;
  readonly #name: string;
  readonly #targets: () => readonly T[];
  readonly #giveBack: (element: T) => void;
  readonly #held = new Set<T>();

  /**
   * @param host - The controller, whose scope and target callbacks count.
   * @param name - The target's name, which its callbacks begin with.
   * @param targets - Reads the controller's resolved targets, in document order.
   * @param giveBack - Returns every lease the component holds on one element. Left out for a
   *   form value, which the element keeps.
   */
  constructor(
    host: PluralTargetHost,
    name: string,
    targets: () => readonly T[],
    giveBack: (element: T) => void = () => {},
  ) {
    this.#host = host;
    this.#name = name;
    this.#targets = targets;
    this.#giveBack = giveBack;
  }

  /** The elements that count as targets now, in document order. */
  get all(): readonly T[] {
    const isOwn = (element: T) => this.#host.scope.containsElement(element);
    const listed = this.#targets().filter(isOwn);
    const arrivals = listed.filter((element) => !this.#held.has(element));
    if (arrivals.length > 0) {
      for (const element of arrivals) this.#held.add(element);
      queueMicrotask(() => this.#lookAgain(arrivals));
    }
    const resolved = new Set(listed);
    for (const element of this.#held) {
      if (resolved.has(element) || !isOwn(element)) continue;
      const next = listed.findIndex((each) => isFollowedBy(element, each));
      listed.splice(next < 0 ? listed.length : next, 0, element);
    }
    return listed;
  }

  /** Whether `node` is one of the elements {@link HeldTargets.all | all} lists. */
  includes(node: EventTarget | null | undefined): boolean {
    const element = node as T;
    // One that is held is told without reading the list.
    if (this.#held.has(element)) return this.#host.scope.containsElement(element);
    return this.all.includes(element);
  }

  /** The first element of {@link HeldTargets.all | all} that is or contains `node`, else `null`. */
  ownerOf(node: EventTarget | null | undefined): T | null {
    return ownerOf(this.all, node);
  }

  /**
   * Gives `element` back and forgets it, unless it still resolves as a target, as one that moved
   * within the controller does. For `<name>TargetDisconnected`, after `disconnect()` too, since
   * dropping the identifier leaves the element on the page. An element that was never listed is
   * given back all the same: on a page restored from the cache it can carry the values of an
   * earlier instance. Says whether it was given back.
   */
  depart(element: T): boolean {
    if (this.#resolves(element)) return false;
    this.#giveBack(element);
    this.#held.delete(element);
    return true;
  }

  /**
   * Starts a connection: gives back what stopped being a target while the controller was away,
   * and holds the targets of now.
   */
  connect(): void {
    for (const element of [...this.#held]) this.depart(element);
    void this.all;
  }

  /** Reports those of `arrivals` to the component that were targets only for a while. */
  #lookAgain(arrivals: readonly T[]): void {
    for (const element of arrivals) {
      if (!this.#held.has(element) || this.#resolves(element)) continue;
      const callback: unknown = Reflect.get(this.#host, `${this.#name}TargetDisconnected`);
      if (typeof callback === "function") callback.call(this.#host, element);
    }
  }

  /**
   * Whether `element` is a target now. Stimulus reports the elements of a list one by one, so
   * this asks the element and leaves the list unread.
   */
  #resolves(element: T): boolean {
    const { identifier, scope } = this.#host;
    return (
      scope.containsElement(element) && element.matches(targetSelector(identifier, this.#name))
    );
  }
}
