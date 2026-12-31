import { AttributeLease } from "./attribute_lease";
import { exitChecks } from "./retreat_focus";
import { sharedRegistry } from "./shared_registry";

/**
 * By owner, the check that stands on an element whose cover was handed over. It is one per owner,
 * so whichever instance takes the cover next finds it.
 */
const handedOver = sharedRegistry(
  "stimeo-ui.exit-cover.registry.v1",
  () => new Map<string, () => boolean>(),
);

/**
 * Covers the elements a controller leaves rendered but out of use: a part while it goes, or a
 * container that stands behind the one in use. Each is `inert`, so it takes no focus and no
 * pointer input and is left out of the accessibility tree, and each is known as leaving, so
 * nothing hands focus to a control inside it (`isLeaving` in `retreat_focus.ts`) and no modal
 * opens there (`isConcealed`).
 *
 * Several elements can go at once, each covered and released on its own. The owner moves focus
 * out of an element before covering it: a browser drops the focus an `inert` element holds to
 * the page. An `inert` of the page or of another owner is beneath the cover and stays when it
 * is released. An idle instance holds no element.
 *
 * An owner that keeps its covers when it disconnects — the page can put it back, or keep a copy
 * — hands them over ({@link handOver}): the element stays covered, and the next instance of the
 * owner to cover or release it takes the cover as its own.
 */
export class ExitCover {
  readonly #inert: AttributeLease<HTMLElement>;
  readonly #covered = new Set<HTMLElement>();
  /** Registered on each covered element; one per instance, so a release takes only its own. */
  readonly #leaving = (): boolean => true;
  /** Registered in its place on an element whose cover an instance of this owner handed over. */
  readonly #handedOver: () => boolean;

  /**
   * @param owner - Names the `inert` lease record on each element; the controller's identifier.
   */
  constructor(owner: string) {
    // @stimeoFollowsServer An element can outlast the controller that had it leave, and stays
    // covered until its exit is over. Its owner covers it again once a morph rendered it.
    this.#inert = new AttributeLease<HTMLElement>("inert", null, { owner });
    this.#handedOver = handedOver.get(owner) ?? (() => true);
    handedOver.set(owner, this.#handedOver);
  }

  /** The covered elements, in the order they were covered. */
  get elements(): readonly HTMLElement[] {
    return [...this.#covered];
  }

  /** Whether `element` itself is covered. */
  has(element: HTMLElement): boolean {
    return this.#covered.has(element);
  }

  /**
   * Makes `element` known as leaving ahead of {@link cover}, from the moment its owner has
   * written the closed state: what the owner's own listeners do then already finds it leaving.
   */
  announce(element: HTMLElement): void {
    this.#covered.add(element);
    const checks = exitChecks(element);
    checks.add(this.#leaving);
    checks.delete(this.#handedOver);
  }

  /** Covers `element`; on one already covered it writes `inert` again where a morph took it. */
  cover(element: HTMLElement): void {
    this.announce(element);
    this.#inert.write(element, "");
  }

  /** Writes the `inert` of every covered element again where a morph took it. */
  repair(): void {
    for (const element of this.#covered) this.#inert.write(element, "");
  }

  /**
   * Gives the `inert` of `element` back. Says whether there was one to give: the element was
   * covered, an instance of this owner handed its cover over, or it is a copy that carries the
   * record of a cover another instance held.
   */
  release(element: HTMLElement): boolean {
    this.#covered.delete(element);
    const checks = exitChecks(element);
    checks.delete(this.#leaving);
    checks.delete(this.#handedOver);
    return this.#inert.return(element);
  }

  /** Leaves every covered element covered, for the instance of this owner that connects next. */
  handOver(): void {
    for (const element of this.#covered) {
      const checks = exitChecks(element);
      checks.delete(this.#leaving);
      checks.add(this.#handedOver);
    }
    this.#covered.clear();
    this.#inert.handOver();
  }

  /** Releases every covered element. */
  releaseAll(): void {
    for (const element of this.elements) this.release(element);
  }
}
