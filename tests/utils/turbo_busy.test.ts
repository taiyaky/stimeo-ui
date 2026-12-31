import { describe, expect, it } from "vitest";
import { dropCopiedBusy } from "../../src/utils/turbo_busy";

/** What Turbo marks is given up on a copy; any other `aria-busy` is somebody's own. */
describe("dropCopiedBusy", () => {
  const dropped = (tag: string, value: string) => {
    const element = document.createElement(tag);
    element.setAttribute("aria-busy", value);
    dropCopiedBusy(element);
    return element.getAttribute("aria-busy");
  };

  it.each(["form", "turbo-frame"])("takes Turbo's mark off a %s", (tag) => {
    expect(dropped(tag, "true")).toBeNull();
  });

  it.each(["form", "turbo-frame"])("keeps another value on a %s", (tag) => {
    expect(dropped(tag, "false")).toBe("false");
  });

  it("keeps the mark on an element Turbo never marks", () => {
    expect(dropped("div", "true")).toBe("true");
  });
});
