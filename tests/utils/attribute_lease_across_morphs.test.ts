import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AttributeLease,
  leasedAuthorValue,
  readAttributeLease,
} from "../../src/utils/attribute_lease";
import { StateRegions } from "../../src/utils/state_regions";
import { SurfaceLease } from "../../src/utils/surface_lease";
import { leaseHost } from "../helpers/lease_host";
import { changedAttributes } from "../helpers/mutations";
import { morphAttributes, morphElement } from "../helpers/turbo_morph";

/**
 * Leases that last across Turbo's own `morphElements`: the element keeps what its owner wrote
 * while the server renders what it rendered before, and shows the server's value once that
 * differs.
 */
describe("AttributeLease that lasts across Turbo morphs", () => {
  let element: HTMLElement;
  const mount = (attributes: Record<string, string>, id = "held") => {
    element = document.createElement("div");
    if (id) element.id = id;
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    document.body.append(element);
  };
  /** A lease of `owner`'s, for a controller of its own unless a test gives one. */
  const lease = (owner: string, host = leaseHost(`stimeo--${owner}`)) =>
    new AttributeLease("aria-label", host);
  /** One of `owner`'s that shows the server's value after every morph. */
  const follower = (owner: string) =>
    new AttributeLease("aria-label", leaseHost(`stimeo--${owner}`), { afterMorph: "server" });
  const label = () => element.getAttribute("aria-label");
  const record = (owner: string) => element.getAttribute(`data-stimeo--${owner}-aria-label-lease`);

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it.each([
    ["hidden", "", null],
    ["hidden", null, ""],
    ["aria-expanded", "false", "true"],
    ["aria-expanded", null, "true"],
    ["tabindex", null, "0"],
    ["data-state", "idle", null],
  ])(
    "keeps %s authored %j and written %j without touching the element",
    async (attribute, authored, written) => {
      mount(authored === null ? {} : { [attribute]: authored });
      const owner = new AttributeLease(attribute, leaseHost("stimeo--probe"));
      owner.write(element, written);
      const recorded = element.getAttribute(`data-stimeo--probe-${attribute}-lease`);
      expect(recorded).not.toBeNull();

      const changed = await changedAttributes(element, () => {
        for (const _ of [1, 2]) morphAttributes(element, { [attribute]: authored });
      });

      expect(changed).toEqual([]);
      expect(element.getAttribute(attribute)).toBe(written);
      expect(owner.displaced(element)).toBe(false);
      owner.return(element);
      expect(element.getAttribute(attribute)).toBe(authored);
    },
  );

  it("takes what else the morph brings", () => {
    mount({ "aria-label": "Author", title: "Before" });
    lease("probe").write(element, "Held");

    morphAttributes(element, { "aria-label": "Author", title: "After", lang: "en" });

    expect(element.title).toBe("After");
    expect(element.lang).toBe("en");
    expect(label()).toBe("Held");
  });

  it.each([
    ["changes it", "Author", "Server"],
    ["removes it", "Author", null],
    ["adds one", null, "Server"],
  ])("shows the server's value once the server %s", (_, authored, sent) => {
    mount(authored === null ? {} : { "aria-label": authored });
    const owner = lease("probe");
    owner.write(element, "Held");
    morphAttributes(element, { "aria-label": authored });

    morphAttributes(element, { "aria-label": sent });

    expect(label()).toBe(sent);
    expect(record("probe")).toBeNull();
    expect(owner.displaced(element)).toBe(true);
    owner.return(element);
    expect(label()).toBe(sent);
  });

  it("keeps what the owner writes after the server's change, until the next one", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    morphAttributes(element, { "aria-label": "Server" });
    owner.write(element, "Held again");
    expect(owner.displaced(element)).toBe(false);

    morphAttributes(element, { "aria-label": "Server" });
    expect(label()).toBe("Held again");
    morphAttributes(element, { "aria-label": "Author" });
    expect(label()).toBe("Author");
  });

  it("follows the server though it goes on sending the changed value unanswered", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");

    for (const _ of [1, 2]) morphAttributes(element, { "aria-label": "Server" });

    expect(label()).toBe("Server");
    expect(owner.displaced(element)).toBe(true);
  });

  it("is not displaced by a server that comes to send what the owner wrote", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");

    morphAttributes(element, { "aria-label": "Held" });

    expect(label()).toBe("Held");
    expect(owner.displaced(element)).toBe(false);
    owner.return(element);
    expect(label()).toBe("Held");
  });

  it("answers no displacement for an element it does not hold", () => {
    mount({ "aria-label": "Author" });

    expect(lease("probe").displaced(element)).toBe(false);
  });

  it("follows the server over a value the page wrote", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    element.setAttribute("aria-label", "Page");

    morphAttributes(element, { "aria-label": "Author" });

    expect(label()).toBe("Author");
    expect(owner.displaced(element)).toBe(true);
  });

  it("compares with what the server rendered, not with the page's value the owner adopted", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    element.setAttribute("aria-label", "Page");
    owner.adopt(element);
    owner.write(element, "Held");
    expect(record("probe")).toBe('[["Page","Author"],"Held"]');

    morphAttributes(element, { "aria-label": "Author" });

    expect(label()).toBe("Held");
    expect(record("probe")).toBe('["Author","Held"]');
    owner.return(element);
    expect(label()).toBe("Author");
  });

  it("records the server's value also while the element shows the page's the owner adopted", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    element.setAttribute("aria-label", "Page");
    owner.adopt(element);
    owner.write(element, "Page");

    expect(record("probe")).toBe('[["Page","Author"],"Page"]');
  });

  it("keeps the value through a morph whose attribute events the page answers itself", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    const keep = (event: Event) => event.preventDefault();
    element.addEventListener("turbo:before-morph-attribute", keep);
    morphAttributes(element, { "aria-label": "Server" });
    element.removeEventListener("turbo:before-morph-attribute", keep);
    expect(label()).toBe("Held");

    morphAttributes(element, { "aria-label": "Server" });
    expect(label()).toBe("Held");
    owner.return(element);

    expect(label()).toBe("Server");
  });

  it("leaves everything as it was where the page skips the element", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    const upper = follower("upper");
    owner.write(element, "Held");
    upper.write(element, "Upper");
    element.addEventListener("turbo:before-morph-element", (event) => event.preventDefault());

    morphAttributes(element, { "aria-label": "Author" });

    expect(label()).toBe("Upper");
    expect(upper.displaced(element)).toBe(false);
    upper.return(element);
    expect(label()).toBe("Held");
  });

  it("keeps the value of an element outside the document", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    const holder = document.createElement("div");
    holder.append(element);

    morphAttributes(element, { "aria-label": "Author" });

    expect(label()).toBe("Held");
    expect(record("probe")).toBe('["Author","Held"]');
  });

  it("follows the server where only the end of the morph is reported", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    const newElement = document.createElement("div");
    newElement.setAttribute("aria-label", "Author");
    element.setAttribute("aria-label", "Author");

    element.dispatchEvent(
      new CustomEvent("turbo:morph-element", { bubbles: true, detail: { newElement } }),
    );

    expect(label()).toBe("Author");
    expect(owner.displaced(element)).toBe(true);
  });

  it("lets go of a value its owner handed over that nobody has taken", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    owner.handOver();

    morphAttributes(element, { "aria-label": "Author" });

    expect(label()).toBe("Author");
  });

  it("hands over nothing the next instance took from a controller that has disconnected", () => {
    mount({ "aria-label": "Author" });
    const host = leaseHost("stimeo--probe");
    const owner = lease("probe", host);
    owner.write(element, "Held");
    host.leave();
    lease("probe").write(element, "Next");

    owner.handOver();
    morphAttributes(element, { "aria-label": "Author" });

    expect(label()).toBe("Next");
  });

  it("keeps the value the next instance took over", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    owner.handOver();
    const next = lease("probe");
    next.write(element, "Next");

    morphAttributes(element, { "aria-label": "Author" });

    expect(label()).toBe("Next");
  });

  it("goes on keeping what it wrote on a restored copy of the page", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");
    element.setAttribute("aria-label", "Page");
    owner.adopt(element);
    owner.write(element, "Held");
    const copy = element.cloneNode(true) as HTMLElement;
    element.replaceWith(copy);
    element = copy;
    lease("probe").write(element, "Held");

    morphAttributes(element, { "aria-label": "Author" });

    expect(label()).toBe("Held");
  });

  describe("beside the lease of another owner", () => {
    it("shows its own value where a lease above it does not last", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = follower("upper");
      lower.write(element, "Lower");
      upper.write(element, "Upper");

      morphAttributes(element, { "aria-label": "Author" });

      expect(label()).toBe("Lower");
      expect(lower.displaced(element)).toBe(false);
      expect(upper.displaced(element)).toBe(true);
      upper.return(element);
      expect(label()).toBe("Lower");
      lower.return(element);
      expect(label()).toBe("Author");
      expect(element.getAttributeNames().sort()).toEqual(["aria-label", "id"]);
    });

    it("keeps its value over a lease that does not last, whose value it no longer gives back", () => {
      mount({ "aria-label": "Author" });
      const lower = follower("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Upper");

      morphAttributes(element, { "aria-label": "Author" });

      expect(label()).toBe("Upper");
      expect(lower.displaced(element)).toBe(true);
      expect(record("lower")).toBe('["Author","Lower",true]');
      upper.return(element);
      expect(label()).toBe("Author");
    });

    it("keeps both, and the order they give the element back in", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Upper");

      morphAttributes(element, { "aria-label": "Author" });

      expect(label()).toBe("Upper");
      upper.return(element);
      expect(label()).toBe("Lower");
      lower.return(element);
      expect(label()).toBe("Author");
    });

    it("drops the claim of a lease above whose value the page had replaced", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "Lower");
      upper.write(element, "Upper");
      element.setAttribute("aria-label", "Page");
      lower.write(element, "Lower again");

      morphAttributes(element, { "aria-label": "Author" });

      expect(label()).toBe("Lower again");
      expect(upper.displaced(element)).toBe(true);
    });

    it("follows the server where the lease that lasts was displaced before", () => {
      mount({ "aria-label": "Author" });
      const lower = lease("lower");
      const upper = follower("upper");
      lower.write(element, "Lower");
      morphAttributes(element, { "aria-label": "Server" });
      upper.write(element, "Upper");

      morphAttributes(element, { "aria-label": "Server" });

      expect(label()).toBe("Server");
    });
  });

  describe("where Turbo renders another item into the element", () => {
    /** Morphs into an element carrying `keys`; Turbo itself matches by `id`. */
    const morphInto = (keys: Record<string, string>) => {
      const rendered = document.createElement("div");
      for (const [name, value] of Object.entries(keys)) rendered.setAttribute(name, value);
      rendered.setAttribute("aria-label", "Author");
      morphElement(element, rendered);
    };

    it.each([
      ["one id", { id: "row-1" }, { id: "row-1" }],
      ["one data-value", { "data-value": "a" }, { "data-value": "a" }],
      ["both", { id: "row-1", "data-value": "a" }, { id: "row-1", "data-value": "a" }],
    ])("keeps the value of an element that carries %s before and after", (_, before, after) => {
      mount({ ...before, "aria-label": "Author" } as Record<string, string>, "");
      const owner = lease("probe");
      owner.write(element, "Held");

      morphInto(after as Record<string, string>);

      expect(label()).toBe("Held");
      expect(owner.isOther(element)).toBe(false);
    });

    describe.each([
      ["nothing to tell it by", {}, {}],
      ["another data-value", { "data-value": "a" }, { "data-value": "b" }],
      ["an empty data-value", { "data-value": "" }, { "data-value": "" }],
      ["a data-value the other lacks", { "data-value": "a" }, {}],
      ["a data-value it gets beside its id", { id: "row-1" }, { id: "row-1", "data-value": "b" }],
      [
        "one id for another data-value",
        { id: "row-1", "data-value": "a" },
        { id: "row-1", "data-value": "b" },
      ],
    ])("that carries %s", (_, before, after) => {
      beforeEach(() => mount({ ...before, "aria-label": "Author" } as Record<string, string>, ""));

      it("follows the server", () => {
        const owner = lease("probe");
        owner.write(element, "Held");

        morphInto(after as Record<string, string>);

        expect(label()).toBe("Author");
        expect(owner.displaced(element)).toBe(true);
        expect(owner.isOther(element)).toBe(true);
      });

      it("tells the owner until it writes, though the server renders what it wrote", () => {
        const owner = lease("probe");
        owner.write(element, "Author");
        expect(owner.isOther(element)).toBe(false);

        morphInto(after as Record<string, string>);
        expect(owner.displaced(element)).toBe(false);
        expect(owner.isOther(element)).toBe(true);
        morphAttributes(element, { ...after, "aria-label": "Server" });
        expect(owner.isOther(element)).toBe(true);
        owner.write(element, "Author");

        expect(owner.isOther(element)).toBe(false);
      });
    });

    it("tells the owner of a value that a copy of the page left on the element", () => {
      mount({ "aria-label": "Author" }, "");
      const owner = lease("probe");
      owner.write(element, "Held");

      morphElement(element, element.cloneNode(true) as HTMLElement);

      expect(label()).toBe("Held");
      expect(owner.isOther(element)).toBe(true);
    });

    it("says nothing of an attribute the page keeps out of the morph", () => {
      mount({ "aria-label": "Server" }, "");
      const owner = lease("probe");
      owner.write(element, "Held");
      element.addEventListener("turbo:before-morph-attribute", (event) => event.preventDefault());

      morphInto({});

      expect(label()).toBe("Held");
      expect(owner.isOther(element)).toBe(false);
    });
  });

  describe("a copy as the new element", () => {
    it("keeps the value where the copy's server rendered the same", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      const former = follower("former");
      former.write(element, "Former");
      const copy = element.cloneNode(true) as HTMLElement;
      former.return(element);
      owner.write(element, "Held");

      morphElement(element, copy);

      expect(label()).toBe("Held");
      expect(record("former")).toBeNull();
      expect(record("probe")).toBe('["Author","Held"]');
    });

    it("follows it where the copy's server rendered another value", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      owner.write(element, "Earlier");
      const copy = element.cloneNode(true) as HTMLElement;
      morphAttributes(element, { "aria-label": "Server" });
      owner.write(element, "Held");

      morphElement(element, copy);
      expect(label()).toBe("Earlier");
      expect(owner.displaced(element)).toBe(true);
      owner.write(element, "Earlier");
      expect(owner.displaced(element)).toBe(false);
      morphAttributes(element, { "aria-label": "Author" });
      expect(label()).toBe("Earlier");
      owner.return(element);

      expect(label()).toBe("Author");
    });

    it("says what the server rendered last, also once the page or a copy has replaced it", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      expect(owner.served(element)).toBeUndefined();
      owner.write(element, "Held");
      expect(owner.served(element)).toBe("Author");
      element.setAttribute("aria-label", "Page");
      owner.adopt(element);
      expect(owner.served(element)).toBe("Author");

      morphAttributes(element, { "aria-label": "Server" });
      expect(owner.served(element)).toBe("Server");
      morphAttributes(element);

      expect(owner.served(element)).toBeNull();
      owner.return(element);
      expect(owner.served(element)).toBeUndefined();
    });

    it("follows the server from what a copy left that no owner has answered", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      owner.write(element, "Earlier");
      const copy = element.cloneNode(true) as HTMLElement;
      morphAttributes(element, { "aria-label": "Server" });
      owner.write(element, "Held");
      morphElement(element, copy);
      expect(label()).toBe("Earlier");

      morphAttributes(element, { "aria-label": "Author" });

      expect(label()).toBe("Author");
      expect(owner.displaced(element)).toBe(true);
    });

    it("shows a value the page wrote on the copy", () => {
      mount({ "aria-label": "Author" });
      const owner = lease("probe");
      owner.write(element, "Held");
      element.setAttribute("aria-label", "Page");
      const copy = element.cloneNode(true) as HTMLElement;
      owner.write(element, "Held");

      morphElement(element, copy);

      expect(label()).toBe("Page");
      expect(owner.displaced(element)).toBe(true);
    });
  });

  it("answers a derived writer from the value it kept", () => {
    mount({ "aria-label": "Author" });
    const owner = lease("probe");
    owner.write(element, "Held");

    morphAttributes(element, { "aria-label": "Author" });

    expect(
      readAttributeLease(element, "aria-label", "stimeo--probe", owner, "Author").allowed,
    ).toBe(true);
    expect(leasedAuthorValue(element, "aria-label")).toBe("Author");
  });

  describe("whose controller has disconnected", () => {
    it("leaves the element to the server's next morph, without a return", () => {
      mount({ "aria-label": "Author" });
      const host = leaseHost("stimeo--probe");
      const owner = lease("probe", host);
      owner.write(element, "Held");

      host.leave();
      expect(label()).toBe("Held");
      morphAttributes(element, { "aria-label": "Author" });

      expect(label()).toBe("Author");
      expect(record("probe")).toBeNull();
      owner.return(element);
      expect(label()).toBe("Author");
    });

    it("shows the lease beneath it that still lasts", () => {
      mount({});
      const host = leaseHost("stimeo--upper");
      lease("lower").write(element, "Lower");
      lease("upper", host).write(element, "Upper");
      host.leave();

      morphAttributes(element);

      expect(label()).toBe("Lower");
    });

    it("gives its place to the owner's next lease, which returns the author's value", () => {
      mount({ "aria-label": "Author" });
      const host = leaseHost("stimeo--probe");
      const first = lease("probe", host);
      first.write(element, "First");
      host.leave();
      const second = lease("probe");
      expect(second.written(element)).toBe("First");
      second.write(element, "Second");

      first.return(element);
      expect(label()).toBe("Second");
      morphAttributes(element, { "aria-label": "Author" });
      expect(label()).toBe("Second");
      second.return(element);

      expect(label()).toBe("Author");
      expect(record("probe")).toBeNull();
    });

    it("keeps its place from another owner's lease, and from its own owner's while it is there", () => {
      mount({ "aria-label": "Author" });
      const host = leaseHost("stimeo--probe");
      lease("probe", host).write(element, "Held");
      expect(lease("probe").written(element)).toBeUndefined();
      host.leave();

      expect(lease("other").written(element)).toBeUndefined();
      expect(lease("probe").written(element)).toBe("Held");
    });
  });

  describe("through the leases of hidden", () => {
    it("SurfaceLease keeps a surface shown, without vacating it", () => {
      mount({ hidden: "" });
      let vacated = 0;
      const surface = new SurfaceLease(leaseHost("stimeo--probe"), () => {
        vacated += 1;
      });
      surface.write(element, null);

      morphAttributes(element, { hidden: "" });
      expect(element.hidden).toBe(false);
      expect(surface.displaced(element)).toBe(false);
      expect(vacated).toBe(0);
      surface.return(element);

      expect(element.hidden).toBe(true);
      expect(vacated).toBe(1);
    });

    it.each([true, false])("StateRegions keeps a region that shows %s", (shown) => {
      mount(shown ? { hidden: "" } : {});
      const regions = new StateRegions({ whenTrue: () => [element] }, leaseHost("stimeo--probe"));
      regions.reflect(element, shown);
      const recorded = element.getAttribute("data-stimeo--probe-hidden-region");

      morphAttributes(element, { hidden: shown ? "" : null });

      expect(element.hidden).toBe(!shown);
      expect(element.getAttribute("data-stimeo--probe-hidden-region")).toBe(recorded);
      regions.release(element);
      expect(element.hidden).toBe(shown);
    });

    it("StateRegions records the server's hidden beside the page's", () => {
      mount({ hidden: "until-found" });
      const upper = new StateRegions({ whenTrue: () => [element] }, leaseHost("stimeo--upper"));
      const lower = new AttributeLease("hidden", leaseHost("stimeo--lower"));
      lower.write(element, null);
      element.setAttribute("hidden", "");
      upper.reflect(element, true);
      expect(element.getAttribute("data-stimeo--upper-hidden-region")).toBe(
        '[["","until-found"],false,false,"data-stimeo--lower-hidden-lease"]',
      );
      const copy = element.cloneNode(true) as HTMLElement;
      element.replaceWith(copy);
      element = copy;
      upper.reflect(element, true);

      morphAttributes(element, { hidden: "until-found" });

      expect(element.hasAttribute("hidden")).toBe(false);
    });
  });
});
