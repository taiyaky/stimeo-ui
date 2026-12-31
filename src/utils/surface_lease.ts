import { AttributeLease } from "./attribute_lease";
import type { LeaseHost } from "./element_morphs";

/**
 * Borrows `hidden` on the elements whose content a component shows and hides.
 *
 * A page writes `hidden` on what starts closed, so giving an element on screen that value back
 * takes its content away: the component lets go of it as its target attribute leaves, or the
 * identifier does. A modal open inside would keep the page locked and `inert` around content
 * nobody sees, and focus would be left in there. So the lease calls `vacate` first, to close
 * that modal and move focus out. A return that shows the element or changes nothing calls
 * nothing, and neither does one on an element that has left the page, whose modals end with
 * their own controllers.
 */
export class SurfaceLease extends AttributeLease<HTMLElement> {
  readonly #vacate: (surface: HTMLElement) => void;

  /**
   * @param host - The controller it writes for, whose identifier names the record on the element.
   * @param vacate - Closes the modals open inside an element about to be hidden and moves focus
   *   out of it, as the component does when it hides the element itself.
   */
  constructor(host: LeaseHost, vacate: (surface: HTMLElement) => void) {
    super("hidden", host);
    this.#vacate = vacate;
  }

  override return(surface: HTMLElement): boolean {
    const shown = surface.isConnected && !surface.hidden;
    const outcome = this.release(surface, shown ? () => this.#vacate(surface) : undefined);
    // A listener `vacate` runs can make the component write on the surface: that goes back too.
    if (outcome === "superseded") this.release(surface);
    return outcome !== "absent";
  }
}
