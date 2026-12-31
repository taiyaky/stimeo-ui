/** Where a morph puts an element that lies between two neighbours, as {@link betweenNeighbours}. */
export type MorphPlace = "stays" | "goes into its neighbour" | "goes past its neighbour";

/**
 * The places a morph can put an element of {@link betweenNeighbours}, each with how often Turbo
 * takes the element out and puts it in: it parks one that a later sibling overtakes first.
 */
export const MORPH_PLACES: ReadonlyArray<readonly [MorphPlace, readonly [number, number]]> = [
  ["stays", [0, 0]],
  ["goes into its neighbour", [1, 1]],
  ["goes past its neighbour", [2, 2]],
];

/**
 * `html` between two neighbours, or where a morph into this markup puts its element, which needs
 * an id for Turbo to find it by.
 */
export function betweenNeighbours(html: string, place: MorphPlace = "stays"): string {
  const inside = place === "goes into its neighbour" ? html : "";
  const [before, after] = place === "goes past its neighbour" ? ["", html] : [html, ""];
  return `<section id="aside"><p id="inner">i</p>${inside}</section>${inside ? "" : before}<p id="neighbour">n</p>${after}`;
}
