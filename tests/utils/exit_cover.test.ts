import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AttributeLease } from "../../src/utils/attribute_lease";
import { ExitCover } from "../../src/utils/exit_cover";
import { exitChecks, isLeaving, retreatFocus } from "../../src/utils/retreat_focus";
import { byId } from "../helpers/dom";
import { leaseHost } from "../helpers/lease_host";
import { morphAttributes } from "../helpers/turbo_morph";

/** Unit tests for the cover over elements that stay rendered while they go. */
describe("ExitCover", () => {
  let cover: ExitCover;

  beforeEach(() => {
    document.body.innerHTML = `
      <button id="before">Before</button>
      <div id="one"><button id="in-one">One</button></div>
      <div id="two"><button id="in-two">Two</button></div>
      <button id="after">After</button>`;
    cover = new ExitCover("stimeo--example");
  });

  afterEach(() => {
    cover.releaseAll();
    document.body.replaceChildren();
  });

  it("makes each element inert and known as leaving until it is released on its own", () => {
    cover.cover(byId("one"));
    cover.cover(byId("two"));

    expect(cover.elements).toEqual([byId("one"), byId("two")]);
    for (const id of ["one", "two"]) {
      expect(cover.has(byId(id))).toBe(true);
      expect(byId(id).getAttribute("inert")).toBe("");
      expect(isLeaving(byId(id))).toBe(true);
      expect(isLeaving(byId(`in-${id}`))).toBe(true);
    }
    expect(isLeaving(byId("after"))).toBe(false);

    expect(cover.release(byId("one"))).toBe(true);

    expect(cover.has(byId("one"))).toBe(false);
    expect(byId("one").hasAttribute("inert")).toBe(false);
    expect(isLeaving(byId("in-one"))).toBe(false);
    expect(byId("two").hasAttribute("inert")).toBe(true);
    expect(isLeaving(byId("in-two"))).toBe(true);
  });

  it("knows an announced element as leaving without inert, and releases it the same way", () => {
    cover.announce(byId("one"));

    expect(cover.has(byId("one"))).toBe(true);
    expect(isLeaving(byId("in-one"))).toBe(true);
    expect(byId("one").hasAttribute("inert")).toBe(false);

    expect(cover.release(byId("one"))).toBe(false);
    expect(isLeaving(byId("in-one"))).toBe(false);

    cover.announce(byId("one"));
    cover.cover(byId("one"));
    expect(cover.elements).toEqual([byId("one")]);
    expect(byId("one").getAttribute("inert")).toBe("");
  });

  it("releases every element at once and leaves no trace on any", () => {
    cover.cover(byId("one"));
    cover.cover(byId("two"));

    cover.releaseAll();

    expect(cover.elements).toEqual([]);
    for (const id of ["one", "two"]) {
      expect(byId(id).getAttributeNames()).toEqual(["id"]);
      expect(isLeaving(byId(`in-${id}`))).toBe(false);
    }
  });

  it("hands focus from another subtree past the elements it covers", () => {
    cover.cover(byId("two"));
    byId("in-one").focus();

    retreatFocus(byId("one"), byId("in-two"));

    expect(document.activeElement).toBe(byId("after"));
  });

  it("keeps an element known as leaving through a morph, and writes its inert back on repair", () => {
    cover.cover(byId("one"));
    cover.cover(byId("two"));
    morphAttributes(byId("one"));
    morphAttributes(byId("two"));

    // The control: the morph took the inert off both.
    expect(byId("one").hasAttribute("inert")).toBe(false);
    expect(byId("two").hasAttribute("inert")).toBe(false);
    expect(isLeaving(byId("in-one"))).toBe(true);

    cover.repair();

    expect(byId("one").getAttribute("inert")).toBe("");
    expect(byId("two").getAttribute("inert")).toBe("");

    cover.releaseAll();

    expect(byId("one").getAttributeNames()).toEqual(["id"]);
    expect(byId("two").getAttributeNames()).toEqual(["id"]);
  });

  it("releases one of two covers over an element and leaves the other in place", () => {
    const other = new ExitCover("stimeo--other");
    cover.cover(byId("one"));
    other.cover(byId("one"));

    cover.release(byId("one"));

    expect(byId("one").hasAttribute("inert")).toBe(true);
    expect(isLeaving(byId("in-one"))).toBe(true);

    other.release(byId("one"));

    expect(byId("one").hasAttribute("inert")).toBe(false);
    expect(isLeaving(byId("in-one"))).toBe(false);
  });

  it("leaves the exit checks of other owners on the element in place", () => {
    const checks = exitChecks(byId("one"));
    const other = () => false;
    checks.add(other);
    cover.cover(byId("one"));
    cover.release(byId("one"));

    expect([...checks]).toEqual([other]);
  });

  it("says whether an element had an inert to give back", () => {
    expect(cover.release(byId("one"))).toBe(false);

    cover.cover(byId("one"));
    const copy = byId("one").cloneNode(true) as HTMLElement;
    copy.id = "copy";
    document.body.append(copy);
    expect(copy.hasAttribute("inert")).toBe(true);

    expect(new ExitCover("stimeo--example").release(copy)).toBe(true);
    expect(copy.getAttributeNames()).toEqual(["id"]);
    expect(byId("one").hasAttribute("inert")).toBe(true);
  });

  it("gives an element back to the inert the page wrote on it, or another owner holds", () => {
    byId("one").setAttribute("inert", "");
    cover.cover(byId("one"));
    cover.release(byId("one"));
    expect(byId("one").getAttribute("inert")).toBe("");

    const owner = new AttributeLease<HTMLElement>("inert", leaseHost("stimeo--other"));
    owner.write(byId("two"), "");
    cover.cover(byId("two"));
    cover.release(byId("two"));
    expect(byId("two").hasAttribute("inert")).toBe(true);
    owner.returnAll();
    expect(byId("two").hasAttribute("inert")).toBe(false);
  });

  describe("a cover handed over", () => {
    const handOver = () => {
      cover.cover(byId("one"));
      cover.handOver();
      return new ExitCover("stimeo--example");
    };
    const expectFree = () => {
      expect(byId("one").getAttributeNames()).toEqual(["id"]);
      expect(isLeaving(byId("in-one"))).toBe(false);
      expect(exitChecks(byId("one")).size).toBe(0);
    };

    it("stays on the element, and the instance that left it holds nothing", () => {
      handOver();

      expect(cover.has(byId("one"))).toBe(false);
      expect(cover.elements).toEqual([]);
      cover.releaseAll();
      expect(byId("one").getAttribute("inert")).toBe("");
      expect(isLeaving(byId("in-one"))).toBe(true);
    });

    it("is released by the next instance of the owner", () => {
      const next = handOver();

      expect(next.release(byId("one"))).toBe(true);

      expectFree();
    });

    it("is one cover once the next instance covers the element too", () => {
      const next = handOver();
      next.cover(byId("one"));
      expect(next.elements).toEqual([byId("one")]);
      expect(exitChecks(byId("one")).size).toBe(1);

      expect(cover.release(byId("one"))).toBe(false);
      expect(byId("one").hasAttribute("inert")).toBe(true);
      expect(isLeaving(byId("in-one"))).toBe(true);

      next.release(byId("one"));
      expectFree();
    });

    it("is released by the instance that left it while no other took it", () => {
      handOver();

      expect(cover.release(byId("one"))).toBe(true);

      expectFree();
    });

    it("stays when another owner releases its own", () => {
      const next = handOver();
      const other = new ExitCover("stimeo--other");
      other.cover(byId("one"));

      other.release(byId("one"));

      expect(byId("one").hasAttribute("inert")).toBe(true);
      expect(isLeaving(byId("in-one"))).toBe(true);
      next.release(byId("one"));
      expectFree();
    });

    it("gives the element back to the inert the page wrote before it", () => {
      byId("one").setAttribute("inert", "");
      const next = handOver();

      next.release(byId("one"));

      expect(byId("one").getAttributeNames().sort()).toEqual(["id", "inert"]);
      expect(isLeaving(byId("in-one"))).toBe(false);
    });
  });
});
