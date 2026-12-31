import { afterEach, describe, expect, it } from "vitest";
import type { LeaseHost } from "../../src/utils/element_morphs";
import { StylePropertyLease } from "../../src/utils/style_property_lease";
import { formerHost, leaseHost } from "../helpers/lease_host";
import { changedAttributes } from "../helpers/mutations";
import { morphAttributes, morphElement } from "../helpers/turbo_morph";

/**
 * Leases of an inline declaration that last across Turbo's own `morphElements`. The `style`
 * attribute holds every declaration of the element, so the morph writes it and the kept one is
 * back once the element is reported.
 */
describe("StylePropertyLease that lasts across Turbo morphs", () => {
  let element: HTMLElement;
  const mount = (style: string | null, attributes: Record<string, string> = { id: "held" }) => {
    element = document.createElement("div");
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    if (style !== null) element.setAttribute("style", style);
    document.body.append(element);
  };
  /** A lease of `owner`'s, for a controller of its own unless a test gives one. */
  const lease = (owner: string, host: LeaseHost = leaseHost(`stimeo--${owner}`)) =>
    new StylePropertyLease("--progress", host);
  /** One of `owner`'s, whose controller has left the page: every morph shows the server's. */
  const follower = (owner: string) => lease(owner, formerHost(`stimeo--${owner}`));
  const shown = () => {
    const priority = element.style.getPropertyPriority("--progress");
    return element.style.getPropertyValue("--progress") + (priority && ` !${priority}`);
  };
  const record = (owner: string) =>
    element.getAttribute(`data-stimeo--${owner}-style---progress-lease`);

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it.each([
    ["a declaration", "--progress: 1", "3", "3"],
    ["none", null, "3", "3"],
    ["a declaration it removes", "--progress: 1", null, ""],
  ])("keeps what it wrote over %s, and its record in place", async (_, style, written, kept) => {
    mount(style);
    const owner = lease("probe");
    owner.write(element, written);
    const recorded = record("probe");
    expect(recorded).not.toBeNull();

    const changed = await changedAttributes(element, () => {
      for (const _ of [1, 2]) morphAttributes(element, { style });
    });

    expect(changed.filter((name) => name !== "style")).toEqual([]);
    expect(shown()).toBe(kept);
    expect(record("probe")).toBe(recorded);
    expect(owner.displaced(element)).toBe(false);
    owner.return(element);
    expect(shown()).toBe(style === null ? "" : "1");
  });

  it("takes the other declarations the morph brings", () => {
    mount("--progress: 1; color: red");
    lease("probe").write(element, "3");

    morphAttributes(element, { style: "--progress: 1; color: blue" });

    expect(shown()).toBe("3");
    expect(element.style.color).toBe("blue");
  });

  it.each([
    ["value", "--progress: 2", "2"],
    ["priority", "--progress: 1 !important", "1 !important"],
    ["removal", null, ""],
  ])("shows the server's declaration once its %s changed", (_, style, sent) => {
    mount("--progress: 1");
    const owner = lease("probe");
    owner.write(element, "3");
    morphAttributes(element, { style: "--progress: 1" });

    morphAttributes(element, { style });

    expect(shown()).toBe(sent);
    expect(owner.displaced(element)).toBe(true);
    owner.write(element, "4");
    expect(owner.displaced(element)).toBe(false);
    morphAttributes(element, { style });
    expect(shown()).toBe("4");
    owner.return(element);
    expect(shown()).toBe(sent);
  });

  it("follows the server over a declaration the page wrote", () => {
    mount("--progress: 1");
    const owner = lease("probe");
    owner.write(element, "3");
    element.style.setProperty("--progress", "9");

    morphAttributes(element, { style: "--progress: 1" });

    expect(shown()).toBe("1");
    expect(owner.displaced(element)).toBe(true);
  });

  it("follows the server without the option", () => {
    mount("--progress: 1");
    const owner = follower("probe");
    owner.write(element, "3");

    morphAttributes(element, { style: "--progress: 1" });

    expect(shown()).toBe("1");
    expect(record("probe")).toBeNull();
    expect(owner.displaced(element)).toBe(true);
  });

  it("answers no displacement for an element it does not hold", () => {
    mount("--progress: 1");

    expect(lease("probe").displaced(element)).toBe(false);
  });

  it("lets go of what a restored copy records while no lease has taken it", () => {
    mount("--progress: 1");
    lease("probe").write(element, "3");
    const copy = element.cloneNode(true) as HTMLElement;
    element.replaceWith(copy);
    element = copy;
    const other = follower("other");
    other.write(element, "5");
    other.return(element);
    expect(shown()).toBe("3");

    morphAttributes(element, { style: "--progress: 1" });

    expect(shown()).toBe("1");
  });

  it("compares with what the server rendered, not with the page's declaration beneath it", () => {
    mount("--progress: 1");
    follower("lower").write(element, "2");
    element.style.setProperty("--progress", "9");
    lease("upper").write(element, "3");
    expect(record("upper")).toBe(
      '["9","","3","",["1",""],false,"data-stimeo--lower-style---progress-lease"]',
    );
    const copy = element.cloneNode(true) as HTMLElement;
    element.replaceWith(copy);
    element = copy;
    const upper = lease("upper");
    upper.write(element, "3");

    morphAttributes(element, { style: "--progress: 1" });

    expect(shown()).toBe("3");
    upper.return(element);
    expect(shown()).toBe("1");
  });

  it("shows its own declaration where a lease above it does not last", () => {
    mount("--progress: 1");
    const lower = lease("lower");
    const upper = follower("upper");
    lower.write(element, "3", "important");
    upper.write(element, "5");

    morphAttributes(element, { style: "--progress: 1" });

    expect(shown()).toBe("3 !important");
    expect(upper.displaced(element)).toBe(true);
    upper.return(element);
    expect(shown()).toBe("3 !important");
    lower.return(element);
    expect(shown()).toBe("1");
  });

  it("follows the server where the lease that lasts was displaced before", () => {
    mount("--progress: 1");
    lease("lower").write(element, "3");
    morphAttributes(element, { style: "--progress: 7" });
    follower("upper").write(element, "5");

    morphAttributes(element, { style: "--progress: 7" });

    expect(shown()).toBe("7");
  });

  it("keeps two that last, and the order they give the element back in", () => {
    mount("--progress: 1");
    const lower = lease("lower");
    const upper = lease("upper");
    lower.write(element, "3");
    upper.write(element, "5");

    morphAttributes(element, { style: "--progress: 1" });

    expect(shown()).toBe("5");
    upper.return(element);
    expect(shown()).toBe("3");
  });

  it("leaves everything as it was where the page skips the element", () => {
    mount("--progress: 1");
    const lower = lease("lower");
    const upper = follower("upper");
    lower.write(element, "3");
    upper.write(element, "5");
    element.addEventListener("turbo:before-morph-element", (event) => event.preventDefault());

    morphAttributes(element, { style: "--progress: 1" });

    expect(shown()).toBe("5");
    expect(upper.displaced(element)).toBe(false);
  });

  it.each([
    ["the same data-value", { "data-value": "a" }, { "data-value": "a" }, "3"],
    ["another data-value", { "data-value": "a" }, { "data-value": "b" }, "1"],
    ["nothing to tell it by", {}, {}, "1"],
  ])("answers for the item rendered into the element with %s", (_, before, after, expected) => {
    mount("--progress: 1", before as Record<string, string>);
    lease("probe").write(element, "3");

    morphAttributes(element, { ...after, style: "--progress: 1" });

    expect(shown()).toBe(expected);
  });

  describe("a copy as the new element", () => {
    it("keeps the declaration where the copy's server rendered the same", () => {
      mount("--progress: 1");
      const owner = lease("probe");
      const former = follower("former");
      former.write(element, "2");
      const copy = element.cloneNode(true) as HTMLElement;
      former.return(element);
      owner.write(element, "3");

      morphElement(element, copy);

      expect(shown()).toBe("3");
      expect(record("former")).toBeNull();
      expect(record("probe")).toBe('["1","","3",""]');
    });

    it("keeps its record in place of the one it had left on the copy", () => {
      mount("--progress: 1");
      const owner = lease("probe");
      owner.write(element, "2");
      const copy = element.cloneNode(true) as HTMLElement;
      owner.write(element, "3");

      morphElement(element, copy);

      expect(shown()).toBe("3");
      expect(record("probe")).toBe('["1","","3",""]');
    });

    it("shows what an owner had written on the copy where its server rendered another", () => {
      mount("--progress: 1");
      const owner = lease("probe");
      owner.write(element, "2");
      const copy = element.cloneNode(true) as HTMLElement;
      morphAttributes(element, { style: "--progress: 7" });
      owner.write(element, "3");

      morphElement(element, copy);

      expect(shown()).toBe("2");
      expect(owner.displaced(element)).toBe(true);
      owner.return(element);
      expect(shown()).toBe("1");
    });

    it("follows the server from what a copy left that no owner has answered", () => {
      mount("--progress: 1");
      const owner = lease("probe");
      owner.write(element, "2");
      const copy = element.cloneNode(true) as HTMLElement;
      morphAttributes(element, { style: "--progress: 7" });
      owner.write(element, "3");
      morphElement(element, copy);
      expect(shown()).toBe("2");

      morphAttributes(element, { style: "--progress: 1" });

      expect(shown()).toBe("1");
      expect(owner.displaced(element)).toBe(true);
    });
  });

  describe("whose controller has disconnected", () => {
    it("leaves the element to the server's next morph, without a return", () => {
      mount("--progress: 1");
      const host = leaseHost("stimeo--probe");
      const owner = lease("probe", host);
      owner.write(element, "3");

      host.leave();
      expect(shown()).toBe("3");
      morphAttributes(element, { style: "--progress: 1" });

      expect(shown()).toBe("1");
      expect(record("probe")).toBeNull();
      owner.return(element);
      expect(shown()).toBe("1");
    });

    it("leaves nothing of its own beneath the owner's next lease", () => {
      mount("--progress: 1");
      const host = leaseHost("stimeo--probe");
      lease("probe", host).write(element, "3");
      host.leave();
      const second = lease("probe");
      second.write(element, "4");

      second.return(element);

      expect(shown()).toBe("1");
      expect(record("probe")).toBeNull();
    });

    it("gives its place to the owner's next lease, which returns the author's declaration", () => {
      mount("--progress: 1");
      const host = leaseHost("stimeo--probe");
      const first = lease("probe", host);
      first.write(element, "3");
      lease("other").return(element);
      host.leave();
      const second = lease("probe");
      second.write(element, "4");

      first.return(element);
      expect(shown()).toBe("4");
      second.return(element);

      expect(shown()).toBe("1");
      expect(record("probe")).toBeNull();
    });
  });
});
