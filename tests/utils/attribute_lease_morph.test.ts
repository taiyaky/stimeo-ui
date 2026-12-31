import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AttributeLease,
  type AttributeLeaseOptions,
  leasedAuthorValue,
  readAttributeLease,
} from "../../src/utils/attribute_lease";
import { FocusTrap } from "../../src/utils/focus_trap";
import { StateRegions } from "../../src/utils/state_regions";
import { byId } from "../helpers/dom";
import { formerHost, leaseHost } from "../helpers/lease_host";
import { tick } from "../helpers/timing";
import { morphAttributes, morphElement } from "../helpers/turbo_morph";

/** Every value of a boolean, for the tables below. */
const EITHER = [false, true] as const;

interface InertCase {
  /** Whether the author's markup makes the element `inert` before the morph, and after it. */
  authored: boolean;
  sent: boolean;
  /** Whether a trap also holds the element, and which of the two held it first. */
  trap: "no trap" | "a trap first" | "a trap second";
  /** Which of the two makes the element `inert` again first, and which lets go of it first. */
  repairsFirst: "the lease" | "the trap";
  returnsFirst: "the lease" | "the trap";
}

const inertCases = EITHER.flatMap((authored) =>
  EITHER.flatMap((sent) =>
    (["no trap", "a trap first", "a trap second"] as const).flatMap((trap) =>
      (["the lease", "the trap"] as const).flatMap((repairsFirst) =>
        (["the lease", "the trap"] as const).flatMap((returnsFirst): InertCase[] =>
          trap === "no trap" && (repairsFirst === "the trap" || returnsFirst === "the trap")
            ? []
            : [{ authored, sent, trap, repairsFirst, returnsFirst }],
        ),
      ),
    ),
  ),
);

/**
 * Leases on an element Turbo's own `morphElements` keeps: the value the server sent becomes the
 * one the last return gives back, whichever owners hold the attribute, whichever writes first
 * after the morph and whichever lets go first.
 */
describe("a lease and a focus trap holding inert through a Turbo morph", () => {
  const page = (inert: boolean) =>
    `<div id="background"${inert ? " inert" : ""}><button>b</button></div>` +
    '<div id="box"><button>k</button></div>';
  const inert = () => byId("background").hasAttribute("inert");
  let trap: FocusTrap;
  let lease: AttributeLease;

  beforeEach(() => {
    trap = new FocusTrap(() => byId("box"));
    lease = new AttributeLease("inert", leaseHost("stimeo--probe"), { afterMorph: "server" });
  });

  afterEach(() => {
    trap.deactivate({ restoreFocus: false });
    document.body.innerHTML = "";
  });

  it("covers every combination", () => {
    expect(inertCases).toHaveLength(36);
  });

  it.each(inertCases)(
    "author $authored, server $sent, $trap; $repairsFirst writes first, $returnsFirst lets go first",
    async ({ authored, sent, trap: order, repairsFirst, returnsFirst }) => {
      document.body.innerHTML = `<div id="root">${page(authored)}</div>`;
      if (order === "a trap first") trap.activate();
      lease.write(byId("background"), "");
      if (order === "a trap second") trap.activate();
      const repair = () => queueMicrotask(() => lease.write(byId("background"), ""));
      // Each owner's pass runs in the order its listener asked for it.
      const listensOn = repairsFirst === "the lease" ? byId("background") : document;
      listensOn.addEventListener("turbo:morph-element", repair, { once: true });

      const rendered = document.createElement("div");
      rendered.id = "root";
      rendered.innerHTML = page(sent);
      morphElement(byId("root"), rendered);
      expect(inert()).toBe(sent);
      await tick();
      expect(inert()).toBe(true);

      const returns = [() => lease.returnAll(), () => trap.deactivate({ restoreFocus: false })];
      if (returnsFirst === "the trap") returns.reverse();
      returns[0]?.();
      if (order !== "no trap") expect(inert()).toBe(true);
      returns[1]?.();

      expect(byId("background").getAttributeNames().sort()).toEqual(
        sent ? ["id", "inert"] : ["id"],
      );
    },
  );
});

describe("AttributeLease through a Turbo morph", () => {
  let element: HTMLElement;
  const mount = (attributes: Record<string, string>) => {
    element = document.createElement("div");
    element.id = "held";
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    document.body.append(element);
  };
  const lease = (owner: string, options?: AttributeLeaseOptions) =>
    new AttributeLease("aria-label", leaseHost(`stimeo--${owner}`), {
      afterMorph: "server",
      ...options,
    });
  const label = () => element.getAttribute("aria-label");
  /** What `owner`'s derived writer learns of its lease, had the author written "Author". */
  const readLease = (held: AttributeLease, owner: string) =>
    readAttributeLease(element, "aria-label", `stimeo--${owner}`, held, "Author");

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it.each([
    ["hidden", "", null, null],
    ["hidden", null, "", ""],
    ["aria-expanded", "false", "true", "true"],
    ["aria-label", "Author", "Held", "Server"],
    ["tabindex", null, "-1", "0"],
  ])(
    "returns %s from an authored %j held at %j to the server's %j",
    (attribute, authored, held, sent) => {
      mount(authored === null ? {} : { [attribute]: authored });
      const owner = new AttributeLease(attribute, leaseHost("stimeo--probe"), {
        afterMorph: "server",
      });
      owner.write(element, held);

      morphAttributes(element, { [attribute]: sent });
      owner.write(element, held);
      expect(element.getAttribute(attribute)).toBe(held);
      owner.return(element);

      expect(element.getAttribute(attribute)).toBe(sent);
      expect(element.hasAttribute(`data-stimeo--probe-${attribute}-lease`)).toBe(false);
    },
  );

  it("shows the server's value until an owner writes again", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");

    morphAttributes(element, { "aria-label": "Server" });

    expect(element.getAttributeNames().sort()).toEqual(["aria-label", "id"]);
    expect(label()).toBe("Server");
    expect(owner.written(element)).toBe("Held");
    owner.return(element);
    expect(label()).toBe("Server");
  });

  it("remembers the server's value before a listener on the element writes again", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    element.addEventListener("turbo:morph-element", () => {
      expect(leasedAuthorValue(element, "aria-label")).toBe("Server");
      owner.write(element, "Held");
    });

    morphAttributes(element, { "aria-label": "Server" });

    expect(label()).toBe("Held");
    owner.return(element);
    expect(label()).toBe("Server");
  });

  it("follows a morph of an element outside the document", () => {
    mount({ "aria-label": "Author" });
    element.remove();
    const owner = lease("probe");
    owner.write(element, "Held");
    const holder = document.createElement("div");
    holder.append(element);

    morphAttributes(element, { "aria-label": "Server" });
    owner.write(element, "Held");
    owner.return(element);

    expect(label()).toBe("Server");
  });

  it("reads the morphed element from the event's target when the detail names none", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    const newElement = document.createElement("div");
    newElement.setAttribute("aria-label", "Server");

    element.dispatchEvent(
      new CustomEvent("turbo:morph-element", { bubbles: true, detail: { newElement } }),
    );
    owner.return(element);

    expect(label()).toBe("Server");
  });

  it.each([
    ["no detail", undefined],
    ["a detail that names no new element", { currentElement: null }],
    ["a new element that is not one", { newElement: { getAttribute: () => "Server" } }],
  ])("keeps what it remembers through an event with %s", (_, detail) => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");

    element.dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true, detail }));
    owner.return(element);

    expect(label()).toBe("Author");
  });

  it("gives back the server's value of an attribute the page kept out of the morph", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    element.addEventListener("turbo:before-morph-attribute", (event) => event.preventDefault());

    morphAttributes(element, { "aria-label": "Server" });
    expect(label()).toBe("Held");
    owner.return(element);

    expect(label()).toBe("Server");
  });

  it("leads two owners of an attribute the page kept out of the morph back as before", () => {
    mount({ "aria-label": "Author" });
    const lower = lease("lower");
    const upper = lease("upper");
    lower.write(element, "Lower");
    upper.write(element, "Upper");
    element.addEventListener("turbo:before-morph-attribute", (event) => event.preventDefault());

    morphAttributes(element, { "aria-label": "Server" });
    upper.return(element);
    expect(label()).toBe("Lower");
    lower.return(element);

    expect(label()).toBe("Server");
  });

  it("gives back the value it remembers after a morph Turbo did not report", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");

    element.setAttribute("aria-label", "Rendered");
    owner.write(element, "Held");
    owner.return(element);

    expect(label()).toBe("Author");
  });

  it("leaves the leases of other elements alone", () => {
    mount({ "aria-label": "Author" });
    const other = document.createElement("div");
    other.setAttribute("aria-label", "Other");
    document.body.append(other);
    const owner = lease("probe");
    owner.write(element, "Held");
    owner.write(other, "Held");

    morphAttributes(element, { "aria-label": "Server" });
    owner.returnAll();

    expect(label()).toBe("Server");
    expect(other.getAttribute("aria-label")).toBe("Other");
  });

  describe("a copy as the new element", () => {
    it("takes the author's value from the records a copy carries", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Upper");
      const copy = element.cloneNode(true) as HTMLElement;
      morphAttributes(element, { "aria-label": "Server" });
      lower.write(element, "Lower");
      upper.write(element, "Upper");

      morphElement(element, copy);
      expect(label()).toBe("Upper");
      lower.write(element, "Lower");
      upper.write(element, "Upper");
      upper.return(element);
      expect(label()).toBe("Lower");
      lower.return(element);

      expect(element.getAttributeNames().sort()).toEqual(["aria-label", "id"]);
      expect(label()).toBe("Author");
    });

    it("takes the author's value the topmost record of a copy carries", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      element.setAttribute("aria-label", "Page");
      upper.write(element, "Upper");
      const copy = element.cloneNode(true) as HTMLElement;
      morphAttributes(element, { "aria-label": "Server" });

      morphElement(element, copy);
      expect(leasedAuthorValue(element, "aria-label")).toBe("Page");
      lower.write(element, "Lower");
      lower.return(element);
      upper.return(element);

      expect(label()).toBe("Page");
    });

    it("takes the author's value of a region from the record a copy carries", () => {
      mount({ hidden: "until-found" });
      const regions = new StateRegions({ whenTrue: () => [element] }, formerHost("stimeo--probe"));
      regions.reflect(element, true);
      const copy = element.cloneNode(true) as HTMLElement;
      morphAttributes(element, { hidden: "" });
      regions.reflect(element, true);

      morphElement(element, copy);
      regions.reflect(element, false);
      regions.release(element);

      expect(element.getAttribute("hidden")).toBe("until-found");
    });

    it("stacks a lease that starts right after it over the owner whose value the copy shows", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      lower.write(element, "Earlier");
      const copy = element.cloneNode(true) as HTMLElement;
      lower.write(element, "Lower");

      morphElement(element, copy);
      expect(label()).toBe("Earlier");
      const upper = lease("upper");
      upper.write(element, "Upper");
      upper.return(element);
      expect(label()).toBe("Lower");
      lower.return(element);

      expect(label()).toBe("Author");
    });
  });

  it("takes the page's value a base lease started over from a copy taken meanwhile", () => {
    mount({ "aria-label": "Author" });
    const upper = lease("upper");
    const base = lease("base", { base: true, preserveAuthor: true });
    upper.write(element, "Text");
    element.setAttribute("aria-label", "Page");
    base.write(element, "Text");
    const copy = element.cloneNode(true) as HTMLElement;
    base.return(element);
    morphElement(element, copy);

    upper.return(element);

    expect(label()).toBe("Page");
  });

  describe("an owner that lets go while the element shows what an earlier copy carried", () => {
    /** Puts the element back to what it was when `copy` was taken. */
    const restore = (copy: Node) => morphElement(element, copy as HTMLElement);

    it("gives the author's value back from the earlier value it wrote itself", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      owner.write(element, "Earlier");
      const copy = element.cloneNode(true);
      owner.write(element, "Later");
      const retreat = vi.fn();

      restore(copy);
      expect(label()).toBe("Earlier");
      expect(owner.return(element, retreat)).toBe(true);

      expect(retreat).toHaveBeenCalledOnce();
      expect(element.getAttributeNames().sort()).toEqual(["aria-label", "id"]);
      expect(label()).toBe("Author");
    });

    it("gives the author's value back from the value of an owner that has left", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Upper");
      const copy = element.cloneNode(true);
      upper.return(element);

      restore(copy);
      expect(label()).toBe("Upper");
      lower.return(element);

      expect(label()).toBe("Author");
    });

    it("gives the author's value back when it had already left and returns again", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      owner.write(element, "Held");
      const copy = element.cloneNode(true);
      owner.return(element);

      restore(copy);
      expect(label()).toBe("Held");
      expect(owner.return(element)).toBe(true);

      expect(element.getAttributeNames().sort()).toEqual(["aria-label", "id"]);
      expect(label()).toBe("Author");
    });

    it("hands the element down to the last write of the owner beneath it", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Earlier");
      upper.write(element, "Upper");
      const copy = element.cloneNode(true);
      lower.write(element, "Lower");
      upper.write(element, "Later");

      restore(copy);
      upper.return(element);
      expect(label()).toBe("Lower");
      lower.return(element);

      expect(label()).toBe("Author");
    });

    it("leaves the value to the owner above it", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Earlier");
      const copy = element.cloneNode(true);
      upper.write(element, "Upper");

      restore(copy);
      lower.return(element);
      expect(label()).toBe("Earlier");
      upper.return(element);

      expect(label()).toBe("Author");
    });

    it("shows what an owner writes beneath the one whose value the copy shows", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Earlier");
      const copy = element.cloneNode(true);
      upper.write(element, "Upper");

      restore(copy);
      lower.write(element, "Lower again");
      expect(label()).toBe("Lower again");
      upper.return(element);
      expect(label()).toBe("Lower again");
      lower.return(element);

      expect(label()).toBe("Author");
    });

    it("gives the author's value back from an owner beneath the one that wrote last", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Upper");
      element.setAttribute("aria-label", "Page");
      lower.write(element, "Earlier");
      const copy = element.cloneNode(true);
      lower.write(element, "Later");

      restore(copy);
      expect(label()).toBe("Earlier");
      upper.return(element);
      expect(label()).toBe("Later");
      lower.return(element);

      expect(label()).toBe("Author");
    });

    it("reports the change it makes though it had last written the author's own value", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      owner.write(element, "Earlier");
      const copy = element.cloneNode(true);
      owner.write(element, "Author");
      const retreat = vi.fn();

      restore(copy);
      owner.return(element, retreat);

      expect(retreat).toHaveBeenCalledOnce();
      expect(label()).toBe("Author");
    });

    it("retreats from an element it shows on the copy and hands down hidden", () => {
      mount({});
      const retreat = vi.fn();
      const lower = new AttributeLease("hidden", leaseHost("stimeo--lower"), {
        restoredHide: retreat,
        afterMorph: "server",
      });
      const upper = new AttributeLease("hidden", leaseHost("stimeo--upper"), {
        afterMorph: "server",
      });
      lower.write(element, "");
      upper.write(element, null);
      const copy = element.cloneNode(true);
      upper.write(element, "until-found");

      restore(copy);
      expect(element.hasAttribute("hidden")).toBe(false);
      upper.return(element);

      expect(retreat.mock.calls).toEqual([[element]]);
      expect(element.getAttribute("hidden")).toBe("");
    });

    it("adopts none of it as the author's, and what the page writes over it", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      owner.write(element, "Earlier");
      const copy = element.cloneNode(true);
      owner.write(element, "Later");

      restore(copy);
      expect(owner.adopt(element)).toBe(false);
      expect(owner.adopt(element, { ifChanged: true })).toBe(false);
      expect(leasedAuthorValue(element, "aria-label")).toBe("Author");
      element.setAttribute("aria-label", "Page");
      expect(owner.adopt(element, { ifChanged: true })).toBe(true);
      owner.return(element);

      expect(label()).toBe("Page");
    });

    it("leaves a value the page wrote, before the copy was taken or after the morph", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      owner.write(element, "Held");
      element.setAttribute("aria-label", "Page");
      const copy = element.cloneNode(true);
      owner.write(element, "Later");

      restore(copy);
      owner.return(element);
      expect(label()).toBe("Page");

      owner.write(element, "Earlier");
      const second = element.cloneNode(true);
      owner.write(element, "Later");
      restore(second);
      element.setAttribute("aria-label", "Page again");
      owner.return(element);

      expect(label()).toBe("Page again");
    });

    it("starts a lease over what an owner beneath the one whose value the copy shows wrote", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Earlier");
      const copy = element.cloneNode(true);
      upper.write(element, "Upper");

      restore(copy);
      lower.write(element, "Lower again");
      const later = lease("later");
      later.write(element, "Later");
      lower.write(element, "Lower at last");
      later.return(element);
      expect(label()).toBe("Lower at last");
      lower.return(element);

      expect(label()).toBe("Author");
    });

    it("leaves a value the page wrote over it, also after another lease came and went", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      owner.write(element, "Earlier");
      const copy = element.cloneNode(true);
      owner.write(element, "Later");

      restore(copy);
      element.setAttribute("aria-label", "Page");
      const upper = lease("upper");
      for (const _ of [1, 2]) {
        upper.write(element, "Upper");
        upper.return(element);
        expect(label()).toBe("Page");
      }
      owner.return(element);

      expect(label()).toBe("Page");
    });

    it("does not bring back what an owner wrote before an earlier morph took it off", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      upper.write(element, "Earlier");
      const copy = element.cloneNode(true);
      upper.return(element);
      lower.write(element, "Lower");
      morphAttributes(element, { "aria-label": "Server" });

      restore(copy);
      expect(label()).toBe("Earlier");
      upper.write(element, "Upper");
      upper.return(element);
      expect(label()).toBe("Author");
      restore(copy);
      lower.return(element);

      expect(label()).toBe("Author");
    });

    it("takes a value the page wrote on a copy, though an owner had written it before a morph", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      morphAttributes(element, { "aria-label": "Server" });
      upper.write(element, "Upper");
      element.setAttribute("aria-label", "Lower");
      const copy = element.cloneNode(true);
      upper.write(element, "Upper");

      restore(copy);
      upper.return(element);

      expect(label()).toBe("Lower");
    });

    it("keeps a covered write beneath the owner that had written the value the copy shows", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Upper");

      restore(element.cloneNode(true));
      lower.write(element, "Lower again");
      expect(label()).toBe("Upper");
      expect(lower.written(element)).toBe("Lower again");
      upper.return(element);
      expect(label()).toBe("Lower again");
      lower.return(element);

      expect(label()).toBe("Author");
    });

    it.each(["writes over it", "lets go of it", "adopts the page's", "gets the server's"])(
      "leaves the page a value like the copy's once an owner %s",
      (end) => {
        mount({ "aria-label": "Author" });
        const lower = lease("lower");
        const upper = lease("upper");
        lower.write(element, "Lower");
        upper.write(element, "Earlier");
        const copy = element.cloneNode(true);
        upper.write(element, "Upper");
        restore(copy);

        if (end === "writes over it") lease("later").write(element, "Later");
        else if (end === "lets go of it") upper.return(element);
        else if (end === "gets the server's") morphAttributes(element, { "aria-label": "Server" });
        else {
          element.setAttribute("aria-label", "Page");
          expect(upper.adopt(element, { ifChanged: true })).toBe(true);
        }
        element.setAttribute("aria-label", "Earlier");
        if (end === "adopts the page's") {
          expect(upper.adopt(element, { ifChanged: true })).toBe(true);
        }
        if (end !== "lets go of it") upper.return(element);
        expect(label()).toBe("Earlier");
        if (end !== "adopts the page's") lower.return(element);

        expect(label()).toBe("Earlier");
      },
    );

    it("leaves the server's value once a later morph brought one", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Earlier");
      const copy = element.cloneNode(true);
      upper.write(element, "Upper");
      restore(copy);

      morphAttributes(element, { "aria-label": "Server" });
      upper.return(element);
      expect(label()).toBe("Server");
      lower.return(element);

      expect(label()).toBe("Server");
    });

    it("gives a region back that it shows and the copy hides", () => {
      mount({});
      const regions = new StateRegions(
        { whenTrue: () => [element], whenFalse: () => sides },
        formerHost("stimeo--probe"),
      );
      const sides = [document.createElement("i")];
      element.append(...sides);
      regions.reflect(element, false);
      const copy = element.cloneNode(true);
      regions.reflect(element, true);

      restore(copy);
      expect(element.hidden).toBe(true);
      sides.length = 0;
      regions.reflect(element, true);

      expect(element.hidden).toBe(false);
    });
  });

  describe("a lease that starts before the earlier owners wrote again", () => {
    it("returns to what the owner beneath it wrote last", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      lower.write(element, "Lower");
      morphAttributes(element, { "aria-label": "Server" });

      const upper = lease("upper");
      upper.write(element, "Upper");
      lower.write(element, "Lower again");
      expect(label()).toBe("Upper");
      upper.return(element);
      expect(label()).toBe("Lower again");
      lower.return(element);

      expect(label()).toBe("Server");
    });

    /** The one owner of two that has not written since the morph is no owner to return to. */
    it.each([
      { writesAgain: [], back: "Server", withoutMiddle: "Server" },
      { writesAgain: ["Lower"], back: "Lower", withoutMiddle: "Lower" },
      { writesAgain: ["Middle"], back: "Middle", withoutMiddle: "Server" },
      { writesAgain: ["Lower", "Middle"], back: "Middle", withoutMiddle: "Lower" },
      { writesAgain: ["Middle", "Lower"], back: "Middle", withoutMiddle: "Lower" },
    ])(
      "returns past the owners that have not written since the morph to $back: $writesAgain wrote again",
      ({ writesAgain, back, withoutMiddle }) => {
        mount({ "aria-label": "Author" });
        const owners = { Lower: lease("lower"), Middle: lease("middle") };
        owners.Lower.write(element, "Lower");
        owners.Middle.write(element, "Middle");
        morphAttributes(element, { "aria-label": "Server" });
        for (const name of writesAgain) owners[name as keyof typeof owners].write(element, name);
        expect(label()).toBe(back);

        const upper = lease("upper");
        for (const _ of [1, 2]) {
          upper.write(element, "Upper");
          upper.return(element);
          expect(label()).toBe(back);
        }
        owners.Middle.return(element);
        expect(label()).toBe(withoutMiddle);
        owners.Lower.return(element);

        expect(element.getAttributeNames().sort()).toEqual(["aria-label", "id"]);
        expect(label()).toBe("Server");
      },
    );

    it("returns past two owners in a row that have not written since, to the one beneath them", () => {
      mount({ "aria-label": "Author" });
      const [lowest, lower, middle] = [lease("lowest"), lease("lower"), lease("middle")];
      lowest.write(element, "Lowest");
      lower.write(element, "Lower");
      middle.write(element, "Middle");
      morphAttributes(element, { "aria-label": "Server" });
      lowest.write(element, "Lowest again");

      const upper = lease("upper");
      upper.write(element, "Upper");
      upper.return(element);
      expect(label()).toBe("Lowest again");
      lowest.return(element);

      expect(label()).toBe("Server");
    });

    it("keeps the place of an owner it returned past, which writes again only later", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const middle = lease("middle");
      const upper = lease("upper");
      lower.write(element, "Lower");
      middle.write(element, "Middle");
      morphAttributes(element, { "aria-label": "Server" });

      upper.write(element, "Upper");
      lower.write(element, "Lower again");
      expect(label()).toBe("Upper");
      upper.return(element);
      expect(label()).toBe("Lower again");
      middle.write(element, "Middle again");
      lower.write(element, "Lower at last");
      expect(label()).toBe("Middle again");
      middle.return(element);
      expect(label()).toBe("Lower at last");
      lower.return(element);

      expect(label()).toBe("Server");
    });

    it("is beneath nothing an owner wrote before the morph, though it writes the same again", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Held");
      upper.write(element, "Held");
      morphAttributes(element, { "aria-label": "Server" });

      lower.write(element, "Held");
      expect(readLease(lower, "lower")).toEqual({ original: "Server", allowed: true });
      lower.write(element, "Lower");
      expect(label()).toBe("Lower");
      element.setAttribute("aria-label", "Held");
      expect(readLease(upper, "upper")).toEqual({ original: "Server", allowed: false });
      upper.return(element);
      expect(label()).toBe("Held");
      expect(lower.adopt(element, { ifChanged: true })).toBe(true);
      lower.return(element);

      expect(label()).toBe("Held");
    });

    it("leaves an owner in place whose value the server sent", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const middle = lease("middle");
      const upper = lease("upper");
      lower.write(element, "Lower");
      middle.write(element, "Middle");
      morphAttributes(element, { "aria-label": "Middle" });

      lower.write(element, "Lower again");
      expect(label()).toBe("Middle");
      upper.write(element, "Upper");
      upper.return(element);
      expect(label()).toBe("Middle");
      middle.return(element);
      expect(label()).toBe("Lower again");
      lower.return(element);

      expect(label()).toBe("Middle");
    });

    it("returns to a base owner once that has written again, and past it until then", () => {
      mount({ "aria-label": "Author" });
      const base = lease("base", { base: true });
      const middle = lease("middle");
      const upper = lease("upper");
      middle.write(element, "Middle");
      base.write(element, "Base");
      morphAttributes(element, { "aria-label": "Server" });

      upper.write(element, "Upper");
      upper.return(element);
      expect(label()).toBe("Server");
      base.write(element, "Base again");
      expect(label()).toBe("Base again");
      upper.write(element, "Upper");
      upper.return(element);
      expect(label()).toBe("Base again");
      middle.write(element, "Middle again");
      expect(label()).toBe("Middle again");
      middle.return(element);
      expect(label()).toBe("Base again");
      base.return(element);

      expect(label()).toBe("Server");
    });

    it("puts a first write of a base owner beneath the owners that have not written since", () => {
      mount({ "aria-label": "Author" });
      const middle = lease("middle");
      middle.write(element, "Middle");
      morphAttributes(element, { "aria-label": "Server" });

      const base = lease("base", { base: true, preserveAuthor: true });
      base.write(element, "Base");
      expect(label()).toBe("Base");
      middle.write(element, "Middle again");
      middle.return(element);
      expect(label()).toBe("Base");
      base.return(element);

      expect(label()).toBe("Server");
    });

    it("hands an element down without the retreat of an owner it returns past", () => {
      mount({});
      const past = vi.fn();
      const own = vi.fn();
      const lower = new AttributeLease("hidden", leaseHost("stimeo--lower"), {
        restoredHide: past,
        afterMorph: "server",
      });
      const upper = new AttributeLease("hidden", leaseHost("stimeo--upper"), {
        afterMorph: "server",
      });
      lower.write(element, "", past);
      past.mockClear();
      morphAttributes(element, { hidden: "until-found" });

      upper.write(element, null);
      upper.return(element, own);

      expect(element.getAttribute("hidden")).toBe("until-found");
      expect(past).not.toHaveBeenCalled();
      expect(own).toHaveBeenCalledOnce();
    });

    it("tells a copy which owners have not written since the morph", () => {
      mount({ "aria-label": "Author" });
      const owners = () => ({
        lower: lease("lower"),
        middle: lease("middle"),
        upper: lease("upper"),
      });
      const copy = () => element.cloneNode(true) as HTMLElement;
      const live = owners();
      live.lower.write(element, "Lower");
      live.middle.write(element, "Middle");
      morphAttributes(element, { "aria-label": "Server" });
      live.upper.write(element, "Upper");

      expect(
        Object.keys(live).map((name) =>
          element.getAttribute(`data-stimeo--${name}-aria-label-lease`),
        ),
      ).toEqual([
        '["Server","Lower",true]',
        '["Server","Middle",true,"data-stimeo--lower-aria-label-lease"]',
        '["Server","Upper","data-stimeo--middle-aria-label-lease","data-stimeo--lower-aria-label-lease"]',
      ]);
      const untouched = copy();
      owners().upper.return(untouched);
      expect(untouched.getAttribute("aria-label")).toBe("Server");

      const written = copy();
      const later = owners();
      later.middle.write(written, "Middle again");
      expect(written.getAttribute("aria-label")).toBe("Upper");
      later.upper.return(written);
      expect(written.getAttribute("aria-label")).toBe("Middle again");
      later.middle.return(written);
      expect(written.getAttribute("aria-label")).toBe("Server");
      later.lower.return(written);

      expect(written.getAttributeNames().sort()).toEqual(["aria-label", "id"]);
    });

    it("tells a copy of an owner left over the page's own value", () => {
      mount({ "aria-label": "Author" });
      const [lower, adopting, middle, upper] = ["lower", "adopting", "middle", "upper"].map(
        (name) => lease(name),
      );
      lower?.write(element, "Lower");
      adopting?.write(element, "Adopting");
      middle?.write(element, "Middle");
      morphAttributes(element, { "aria-label": "Server" });
      lower?.write(element, "Lower");
      element.setAttribute("aria-label", "Page");
      adopting?.adopt(element);
      adopting?.return(element);
      upper?.write(element, "Upper");

      expect(element.getAttribute("data-stimeo--middle-aria-label-lease")).toBe(
        '[["Page","Server"],"Middle",false,true,"data-stimeo--lower-aria-label-lease"]',
      );
      const copy = element.cloneNode(true) as HTMLElement;
      lease("upper").return(copy);
      expect(copy.getAttribute("aria-label")).toBe("Page");
      upper?.return(element);

      expect(label()).toBe("Page");
    });

    it("tells a copy of a region that its owner has not shown or hidden it since", () => {
      mount({});
      const regions = new StateRegions({ whenTrue: () => [element] }, formerHost("stimeo--probe"));
      const upper = new AttributeLease("hidden", leaseHost("stimeo--upper"), {
        afterMorph: "server",
      });
      regions.reflect(element, false);
      morphAttributes(element, {});
      upper.write(element, "");

      expect(element.getAttribute("data-stimeo--probe-hidden-region")).toBe("[null,true,true]");
      const copy = element.cloneNode(true) as HTMLElement;
      new AttributeLease("hidden", leaseHost("stimeo--upper"), { afterMorph: "server" }).return(
        copy,
      );
      expect(copy.hidden).toBe(false);
      upper.return(element);

      expect(element.getAttributeNames()).toEqual(["id"]);
    });

    it("takes no record for one that marks an owner out of its place", () => {
      mount({ "aria-label": "Held" });
      element.setAttribute("data-stimeo--probe-aria-label-lease", '["Author","Held",true,false]');

      expect(lease("probe").return(element)).toBe(false);
      expect(label()).toBe("Held");
    });

    it.each(["Page", "Lower"])(
      "takes %j the page wrote after the morph as the author's, however often it starts",
      (written) => {
        mount({ "aria-label": "Author" });
        const lower = lease("lower");
        lower.write(element, "Lower");
        morphAttributes(element, { "aria-label": "Server" });
        element.setAttribute("aria-label", written);

        const upper = lease("upper");
        for (const _ of [1, 2]) {
          upper.write(element, "Upper");
          upper.return(element);
          expect(label()).toBe(written);
          expect(element.getAttributeNames().sort()).toEqual(["aria-label", "id"]);
        }
        lower.return(element);

        expect(label()).toBe(written);
      },
    );

    it("takes a value the page wrote as the author's though an owner that left had shown the same", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Upper");
      morphAttributes(element, { "aria-label": "Server" });
      upper.write(element, "Upper");
      lower.write(element, "Lower");
      element.setAttribute("aria-label", "Page");
      upper.return(element);
      element.setAttribute("aria-label", "Upper");

      const later = lease("later");
      later.write(element, "Later");
      later.return(element);

      expect(label()).toBe("Upper");
    });

    it("takes the server's value from an owner that adopted it, until that writes again", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      lower.write(element, "Lower");
      morphAttributes(element, { "aria-label": "Server" });
      expect(lower.adopt(element, { ifChanged: true })).toBe(true);

      const upper = lease("upper");
      upper.write(element, "Upper");
      upper.return(element);
      expect(label()).toBe("Server");
      upper.write(element, "Upper");
      lower.write(element, "Lower again");
      upper.return(element);
      expect(label()).toBe("Lower again");
      lower.return(element);

      expect(label()).toBe("Server");
    });

    it("lets an owner adopt what the page wrote though it had written the same before", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      owner.write(element, "Held");
      morphAttributes(element, { "aria-label": "Server" });

      element.setAttribute("aria-label", "Held");
      expect(owner.adopt(element, { ifChanged: true })).toBe(true);
      owner.write(element, "Later");
      owner.return(element);

      expect(label()).toBe("Held");
    });

    it("takes the server's value though the owner it lies over has written and the page put it back", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      lower.write(element, "Lower");
      morphAttributes(element, { "aria-label": "Server" });
      lower.write(element, "Lower");
      element.setAttribute("aria-label", "Server");

      const upper = lease("upper");
      upper.write(element, "Upper");
      upper.return(element);

      expect(label()).toBe("Server");
    });

    it("gives a base lease the author's value of a copy the element shows", () => {
      mount({ "aria-label": "Author" });
      const upper = lease("upper");
      upper.write(element, "Earlier");
      const copy = element.cloneNode(true) as HTMLElement;
      upper.write(element, "Upper");
      morphElement(element, copy);

      const base = lease("base", { base: true, preserveAuthor: true });
      base.write(element, "Base");
      upper.write(element, "Upper");
      upper.return(element);
      expect(label()).toBe("Base");
      base.return(element);

      expect(label()).toBe("Author");
    });
  });

  it("keeps the owner above a value the page wrote, which another writes beneath", () => {
    mount({ "aria-label": "Author" });
    const lower = lease("lower");
    const upper = lease("upper");
    lower.write(element, "Lower");
    upper.write(element, "Upper");
    element.setAttribute("aria-label", "Page");
    lower.write(element, "Lower again");
    expect(label()).toBe("Lower again");

    element.setAttribute("aria-label", "Upper");
    upper.return(element);

    expect(label()).toBe("Lower again");
  });

  it("puts a lease written over the page's value back over the one beneath it", () => {
    mount({ "aria-label": "Author" });
    const lower = lease("lower");
    const upper = lease("upper");
    lower.write(element, "Lower");
    element.setAttribute("aria-label", "Page");
    upper.write(element, "Upper");

    morphAttributes(element, { "aria-label": "Server" });
    lower.write(element, "Lower");
    upper.write(element, "Upper");
    upper.return(element);
    expect(label()).toBe("Lower");
    lower.return(element);

    expect(label()).toBe("Server");
  });

  it("answers the author's value from the live hold over a record left on the element", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    const record = element.getAttribute("data-stimeo--probe-aria-label-lease") ?? "";

    morphAttributes(element, {
      "aria-label": "Server",
      "data-stimeo--other-aria-label-lease": '["Other","Held"]',
    });

    expect(record).toBe('["Author","Held"]');
    expect(leasedAuthorValue(element, "aria-label")).toBe("Server");
    owner.return(element);
    expect(leasedAuthorValue(element, "aria-label")).toBe("Other");
  });
});
