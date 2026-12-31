import { afterEach, describe, expect, it } from "vitest";
import { SurfaceLease } from "../../src/utils/surface_lease";
import { byId } from "../helpers/dom";
import { leaseHost } from "../helpers/lease_host";

const OWNER = "stimeo--test";

/** A surface with `hidden` as the page wrote it, and what its component borrowed since. */
const borrow = (
  authored: string | null,
  written: string | null,
  vacate: (surface: HTMLElement) => void,
): { surface: HTMLElement; lease: SurfaceLease } => {
  document.body.innerHTML = '<div id="surface"></div>';
  const surface = byId("surface");
  if (authored !== null) surface.setAttribute("hidden", authored);
  const lease = new SurfaceLease(leaseHost(OWNER), vacate);
  lease.write(surface, written);
  return { surface, lease };
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("SurfaceLease", () => {
  it("vacates an element on screen before its own hidden comes back", () => {
    const seen: [string, boolean][] = [];
    const { surface, lease } = borrow("", null, (going) =>
      seen.push([going.id, going.hasAttribute("hidden")]),
    );

    expect(lease.return(surface)).toBe(true);

    expect(seen).toEqual([["surface", false]]);
    expect(surface.hidden).toBe(true);
    expect(lease.return(surface)).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it.each([
    ["is shown by the return", null, "", false],
    ["stays on screen", null, null, false],
    ["stays hidden", "", "", true],
    ["is hidden another way", "until-found", "", true],
  ])("does not vacate an element that %s", (_, authored, written, hidden) => {
    let calls = 0;
    const { surface, lease } = borrow(authored, written, () => {
      calls += 1;
    });

    lease.return(surface);

    expect(calls).toBe(0);
    expect(surface.getAttribute("hidden")).toBe(authored);
    expect(surface.hasAttribute("hidden")).toBe(hidden);
  });

  it("does not vacate an element that has left the page", () => {
    let calls = 0;
    const { surface, lease } = borrow("", null, () => {
      calls += 1;
    });

    surface.remove();
    lease.return(surface);

    expect(calls).toBe(0);
    expect(surface.hidden).toBe(true);
  });

  it("gives the page's value back over what the component writes while vacating", () => {
    const { surface, lease } = borrow("until-found", null, (going) => lease.write(going, ""));

    expect(lease.return(surface)).toBe(true);

    expect(surface.getAttribute("hidden")).toBe("until-found");
    expect(lease.return(surface)).toBe(false);
  });
});
