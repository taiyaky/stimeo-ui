import { sharedRegistry } from "../../src/utils/shared_registry";

/**
 * How many items dismissed from `place` the page still remembers.
 *
 * Every rendering of `place` is compared with each of them, so one that can match none costs a
 * page that stays open, and shows nowhere else.
 */
export const rememberedAt = (place: Element): number => {
  const { places } = sharedRegistry("stimeo-ui.dismissed-items.registry.v1", () => ({
    places: new WeakMap<Element, Set<Element>>(),
  }));
  return places.get(place)?.size ?? 0;
};
