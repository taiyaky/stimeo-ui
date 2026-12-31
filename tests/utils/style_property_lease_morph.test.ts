import { afterEach, describe, expect, it, vi } from "vitest";
import { StylePropertyLease } from "../../src/utils/style_property_lease";
import { formerHost } from "../helpers/lease_host";
import { morphAttributes, morphElement } from "../helpers/turbo_morph";

/**
 * Style leases on an element Turbo's own `morphElements` keeps: the declaration the server sent
 * becomes the one the last return gives back, whichever owners hold the property, whichever
 * writes first after the morph and whichever lets go first.
 */
describe("StylePropertyLease through a Turbo morph", () => {
  const EITHER = [false, true] as const;
  let element: HTMLElement;

  const mount = (style: string | null) => {
    element = document.createElement("div");
    element.id = "held";
    if (style !== null) element.setAttribute("style", style);
    document.body.append(element);
  };
  const lease = (owner: string, property = "--progress") =>
    new StylePropertyLease(property, formerHost(`stimeo--${owner}`));
  /** The declaration as `value` or `value !important`; empty when there is none. */
  const shown = (property = "--progress") => {
    const priority = element.style.getPropertyPriority(property);
    return element.style.getPropertyValue(property) + (priority && ` !${priority}`);
  };
  const records = () => element.getAttributeNames().filter((name) => name.endsWith("-lease"));

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it.each([
    ["1", "2"],
    ["1", "1 !important"],
    ["1 !important", "2"],
    ["1", ""],
    ["", "2 !important"],
    ["1", "5"],
  ])("returns from an authored %j to the server's %j", (authored, sent) => {
    mount(authored && `--progress: ${authored}`);
    const owner = lease("probe");
    owner.write(element, "5");

    morphAttributes(element, { style: sent && `--progress: ${sent}` });
    expect(shown()).toBe(sent);
    owner.write(element, "5");
    expect(shown()).toBe("5");
    owner.return(element);

    expect(shown()).toBe(sent);
    expect(records()).toEqual([]);
  });

  it.each(
    EITHER.flatMap((upperRepairsFirst) =>
      EITHER.map((upperReturnsFirst) => ({ upperRepairsFirst, upperReturnsFirst })),
    ),
  )(
    "leads two owners back to the server's declaration: upper writes first $upperRepairsFirst, returns first $upperReturnsFirst",
    ({ upperRepairsFirst, upperReturnsFirst }) => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4", "important");

      morphAttributes(element, { style: "--progress: 2 !important" });
      const repairs = [() => lower.write(element, "3"), () => upper.write(element, "4")];
      if (upperRepairsFirst) repairs.reverse();
      for (const repair of repairs) repair();
      expect(shown()).toBe("4");
      const returns = [() => lower.return(element), () => upper.return(element)];
      if (upperReturnsFirst) returns.reverse();
      returns[0]?.();
      expect(shown()).toBe(upperReturnsFirst ? "3" : "4");
      returns[1]?.();

      expect(shown()).toBe("2 !important");
      expect(records()).toEqual([]);
    },
  );

  it("shows the server's declaration until an owner writes again, and leaves it on return", () => {
    mount("--progress: 1");
    const owner = lease("probe");
    owner.write(element, "5");
    const setProperty = vi.spyOn(element.style, "setProperty");

    morphAttributes(element, { style: "--progress: 2" });

    expect(element.getAttributeNames().sort()).toEqual(["id", "style"]);
    expect(shown()).toBe("2");
    owner.return(element);
    expect(shown()).toBe("2");
    expect(setProperty).not.toHaveBeenCalled();
  });

  it("remembers the server's declaration before a listener on the element writes again", () => {
    mount("--progress: 1");
    const owner = lease("probe");
    owner.write(element, "5");
    element.addEventListener("turbo:morph-element", () => owner.write(element, "5"));

    morphAttributes(element, { style: "--progress: 2" });

    expect(shown()).toBe("5");
    owner.return(element);
    expect(shown()).toBe("2");
  });

  it("follows each leased property of the one style attribute", () => {
    mount("--progress: 1; visibility: visible");
    const progress = lease("probe");
    const visibility = lease("probe", "visibility");
    progress.write(element, "5");
    visibility.write(element, "hidden");

    morphAttributes(element, { style: "visibility: collapse !important; --progress: 2" });
    progress.write(element, "5");
    visibility.write(element, "hidden");
    progress.return(element);
    visibility.return(element);

    expect(shown()).toBe("2");
    expect(shown("visibility")).toBe("collapse !important");
  });

  it("leaves the leases of other elements alone", () => {
    mount("--progress: 1");
    const other = document.createElement("div");
    other.style.setProperty("--progress", "7");
    document.body.append(other);
    const owner = lease("probe");
    owner.write(element, "5");
    owner.write(other, "5");

    morphAttributes(element, { style: "--progress: 2" });
    owner.write(element, "5");
    owner.returnAll();

    expect(shown()).toBe("2");
    expect(other.style.getPropertyValue("--progress")).toBe("7");
  });

  it("gives back the server's declaration of a style the page kept out of the morph", () => {
    mount("--progress: 1");
    const owner = lease("probe");
    owner.write(element, "5");
    element.addEventListener("turbo:before-morph-attribute", (event) => event.preventDefault());

    morphAttributes(element, { style: "--progress: 2" });
    expect(shown()).toBe("5");
    owner.return(element);

    expect(shown()).toBe("2");
  });

  it("leads two owners of a style the page kept out of the morph back as before", () => {
    mount("--progress: 1");
    const lower = lease("lower");
    const upper = lease("upper");
    lower.write(element, "3");
    upper.write(element, "4");
    element.addEventListener("turbo:before-morph-attribute", (event) => event.preventDefault());

    morphAttributes(element, { style: "--progress: 2" });
    upper.return(element);
    expect(shown()).toBe("3");
    lower.return(element);

    expect(shown()).toBe("2");
  });

  it("reads the morphed element from the event's target when the detail names none", () => {
    mount("--progress: 1");
    const owner = lease("probe");
    owner.write(element, "5");
    const newElement = document.createElement("div");
    newElement.setAttribute("style", "--progress: 2");

    element.dispatchEvent(
      new CustomEvent("turbo:morph-element", { bubbles: true, detail: { newElement } }),
    );
    owner.return(element);

    expect(shown()).toBe("2");
  });

  it.each([
    ["no detail", () => undefined],
    ["a detail that names no new element", () => ({ currentElement: null })],
    ["a new element that is not one", () => ({ newElement: new Document() })],
    [
      "a new element without inline styles",
      () => ({ newElement: document.createElementNS("urn:probe", "div") }),
    ],
  ])("keeps what it remembers through an event with %s", (_, detail) => {
    mount("--progress: 1");
    const owner = lease("probe");
    owner.write(element, "5");

    element.dispatchEvent(
      new CustomEvent("turbo:morph-element", { bubbles: true, detail: detail() }),
    );
    owner.return(element);

    expect(shown()).toBe("1");
  });

  describe("a lease that starts before the earlier owner wrote again", () => {
    it("returns to what the owner beneath it wrote last", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      lower.write(element, "3");
      morphAttributes(element, { style: "--progress: 2" });

      const upper = lease("upper");
      upper.write(element, "4");
      lower.write(element, "3", "important");
      expect(shown()).toBe("4");
      upper.return(element);
      expect(shown()).toBe("3 !important");
      lower.return(element);

      expect(shown()).toBe("2");
    });

    /** The one owner of two that has not written since the morph is no owner to return to. */
    it.each([
      { writesAgain: [], back: "2 !important", withoutMiddle: "2 !important" },
      { writesAgain: ["3"], back: "3", withoutMiddle: "3" },
      { writesAgain: ["4"], back: "4", withoutMiddle: "2 !important" },
      { writesAgain: ["3", "4"], back: "4", withoutMiddle: "3" },
      { writesAgain: ["4", "3"], back: "4", withoutMiddle: "3" },
    ])(
      "returns past the owners that have not written since the morph to $back: $writesAgain wrote again",
      ({ writesAgain, back, withoutMiddle }) => {
        mount("--progress: 1");
        const owners = { "3": lease("lower"), "4": lease("middle") };
        owners["3"].write(element, "3");
        owners["4"].write(element, "4");
        morphAttributes(element, { style: "--progress: 2 !important" });
        for (const value of writesAgain) owners[value as keyof typeof owners].write(element, value);
        expect(shown()).toBe(back);

        const upper = lease("upper");
        for (const _ of [1, 2]) {
          upper.write(element, "5");
          upper.return(element);
          expect(shown()).toBe(back);
        }
        owners["4"].return(element);
        expect(shown()).toBe(withoutMiddle);
        owners["3"].return(element);

        expect(shown()).toBe("2 !important");
        expect(records()).toEqual([]);
      },
    );

    it("returns past two owners in a row that have not written since, to the one beneath them", () => {
      mount("--progress: 1");
      const [lowest, lower, middle] = [lease("lowest"), lease("lower"), lease("middle")];
      lowest.write(element, "3");
      lower.write(element, "4");
      middle.write(element, "5");
      morphAttributes(element, { style: "--progress: 2" });
      lowest.write(element, "6");

      const upper = lease("upper");
      upper.write(element, "7");
      upper.return(element);
      expect(shown()).toBe("6");
      lowest.return(element);

      expect(shown()).toBe("2");
    });

    it("keeps the place of an owner it returned past, which writes again only later", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const middle = lease("middle");
      const upper = lease("upper");
      lower.write(element, "3");
      middle.write(element, "4");
      morphAttributes(element, { style: "--progress: 2" });

      upper.write(element, "5");
      lower.write(element, "6");
      expect(shown()).toBe("5");
      upper.return(element);
      expect(shown()).toBe("6");
      middle.write(element, "7");
      lower.write(element, "8");
      expect(shown()).toBe("7");
      middle.return(element);
      expect(shown()).toBe("8");
      lower.return(element);

      expect(shown()).toBe("2");
    });

    it("is beneath nothing an owner wrote before the morph, though it writes the same again", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "3");
      morphAttributes(element, { style: "--progress: 2" });

      lower.write(element, "3");
      lower.write(element, "4");
      expect(shown()).toBe("4");
      element.style.setProperty("--progress", "3");
      upper.return(element);

      expect(shown()).toBe("3");
    });

    it("leaves an owner in place whose declaration the server sent", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const middle = lease("middle");
      const upper = lease("upper");
      lower.write(element, "3");
      middle.write(element, "4");
      morphAttributes(element, { style: "--progress: 4" });

      lower.write(element, "6");
      expect(shown()).toBe("4");
      upper.write(element, "5");
      upper.return(element);
      expect(shown()).toBe("4");
      middle.return(element);
      expect(shown()).toBe("6");
      lower.return(element);

      expect(shown()).toBe("4");
    });

    it("tells a copy which owners have not written since the morph", () => {
      mount("--progress: 1");
      const owners = () => ({
        lower: lease("lower"),
        middle: lease("middle"),
        upper: lease("upper"),
      });
      const copy = () => element.cloneNode(true) as HTMLElement;
      const live = owners();
      live.lower.write(element, "3");
      live.middle.write(element, "4");
      morphAttributes(element, { style: "--progress: 2" });
      live.upper.write(element, "5");

      const record = (name: string) => `data-stimeo--${name}-style---progress-lease`;
      expect(Object.keys(live).map((name) => element.getAttribute(record(name)))).toEqual([
        '["2","","3","",true]',
        `["2","","4","",true,"${record("lower")}"]`,
        `["2","","5","","${record("middle")}","${record("lower")}"]`,
      ]);
      const untouched = copy();
      owners().upper.return(untouched);
      expect(untouched.style.getPropertyValue("--progress")).toBe("2");

      const written = copy();
      const later = owners();
      later.middle.write(written, "7");
      later.upper.return(written);
      expect(written.style.getPropertyValue("--progress")).toBe("7");
      later.middle.return(written);
      later.lower.return(written);

      expect(written.style.getPropertyValue("--progress")).toBe("2");
      expect(written.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
    });

    it("takes no record for one that marks an owner out of its place", () => {
      mount("--progress: 3");
      element.setAttribute(
        "data-stimeo--probe-style---progress-lease",
        '["1","","3","",true,false]',
      );

      const owner = lease("probe");
      owner.write(element, "5");
      owner.return(element);

      expect(shown()).toBe("3");
    });

    it.each([
      ["a value", "9"],
      ["a priority", "2 !important"],
      ["the value an owner had written before", "3"],
    ])(
      "takes %s the page wrote after the morph as the author's, however often it starts",
      (_, page) => {
        mount("--progress: 1");
        const lower = lease("lower");
        lower.write(element, "3");
        morphAttributes(element, { style: "--progress: 2" });
        element.setAttribute("style", `--progress: ${page}`);

        const upper = lease("upper");
        for (const _ of [1, 2]) {
          upper.write(element, "4");
          upper.return(element);
          expect(shown()).toBe(page);
          expect(records()).toEqual([]);
        }
        lower.return(element);

        expect(shown()).toBe(page);
      },
    );

    it("takes a declaration the page wrote as the author's though an owner that left had shown the same", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4");
      morphAttributes(element, { style: "--progress: 2" });
      upper.write(element, "4");
      lower.write(element, "3");
      element.setAttribute("style", "--progress: 9");
      upper.return(element);
      element.setAttribute("style", "--progress: 4");

      const later = lease("later");
      later.write(element, "5");
      later.return(element);

      expect(shown()).toBe("4");
    });

    it("takes the server's declaration though the owner it lies over has written and the page put it back", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      lower.write(element, "3");
      morphAttributes(element, { style: "--progress: 2" });
      lower.write(element, "3");
      element.setAttribute("style", "--progress: 2");

      const upper = lease("upper");
      upper.write(element, "4");
      upper.return(element);

      expect(shown()).toBe("2");
    });
  });

  it("keeps the owner above a declaration the page wrote, which another writes beneath", () => {
    mount("--progress: 1");
    const lower = lease("lower");
    const upper = lease("upper");
    lower.write(element, "3");
    upper.write(element, "4");
    element.style.setProperty("--progress", "9");
    lower.write(element, "6");
    expect(shown()).toBe("6");

    element.style.setProperty("--progress", "4");
    upper.return(element);

    expect(shown()).toBe("6");
  });

  it("puts a lease written over the page's declaration back over the one beneath it", () => {
    mount("--progress: 1");
    const lower = lease("lower");
    const upper = lease("upper");
    lower.write(element, "3");
    element.style.setProperty("--progress", "9");
    upper.write(element, "4");

    morphAttributes(element, { style: "--progress: 2" });
    lower.write(element, "3");
    upper.write(element, "4");
    upper.return(element);
    expect(shown()).toBe("3");
    lower.return(element);

    expect(shown()).toBe("2");
  });

  describe("a copy as the new element", () => {
    /** Puts the element back to what it was when `copy` was taken. */
    const restore = (copy: Node) => morphElement(element, copy as HTMLElement);

    it("takes the author's declaration the topmost record of a copy carries", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      element.style.setProperty("--progress", "9", "important");
      upper.write(element, "4");
      const copy = element.cloneNode(true);
      morphAttributes(element, { style: "--progress: 2" });
      upper.write(element, "5");

      restore(copy);
      expect(shown()).toBe("4");
      lower.write(element, "3");
      upper.write(element, "5");
      upper.return(element);
      expect(shown()).toBe("3");
      lower.return(element);

      expect(shown()).toBe("9 !important");
      expect(records()).toEqual([]);
    });

    it.each([
      ["4", "5"],
      ["4", "4 !important"],
      ["4 !important", "4"],
    ])(
      "gives the author's declaration back when its owner lets go of an earlier %j, after %j",
      (earlier, later) => {
        const write = (declaration: string) => {
          const [value = "", important] = declaration.split(" !");
          owner.write(element, value, important);
        };
        mount("--progress: 1 !important");
        const owner = lease("probe");
        write(earlier);
        const copy = element.cloneNode(true);
        write(later);

        restore(copy);
        expect(shown()).toBe(earlier);
        owner.return(element);

        expect(shown()).toBe("1 !important");
        expect(records()).toEqual([]);
      },
    );

    it("gives the author's declaration back where the earlier write had removed it", () => {
      mount("--progress: 1");
      const owner = lease("probe");
      owner.write(element, null);
      const copy = element.cloneNode(true);
      owner.write(element, "5");

      restore(copy);
      expect(shown()).toBe("");
      owner.return(element);

      expect(shown()).toBe("1");
    });

    it("gives the author's declaration back from the one of an owner that has left", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4");
      const copy = element.cloneNode(true);
      upper.return(element);

      restore(copy);
      expect(shown()).toBe("4");
      lower.return(element);

      expect(shown()).toBe("1");
    });

    it("gives the author's declaration back when it had already left and returns again", () => {
      mount("--progress: 1");
      const owner = lease("probe");
      owner.write(element, "5");
      const copy = element.cloneNode(true);
      owner.return(element);

      restore(copy);
      expect(shown()).toBe("5");
      owner.return(element);

      expect(shown()).toBe("1");
      expect(records()).toEqual([]);
    });

    it("hands the element down to the last write of the owner beneath it", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4");
      const copy = element.cloneNode(true);
      lower.write(element, "3", "important");
      upper.write(element, "5");

      restore(copy);
      upper.return(element);
      expect(shown()).toBe("3 !important");
      lower.return(element);

      expect(shown()).toBe("1");
    });

    it("gives the author's declaration back from an owner beneath the one that wrote last", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4");
      element.style.setProperty("--progress", "9");
      lower.write(element, "6");
      const copy = element.cloneNode(true);
      lower.write(element, "7");

      restore(copy);
      expect(shown()).toBe("6");
      upper.return(element);
      expect(shown()).toBe("7");
      lower.return(element);

      expect(shown()).toBe("1");
    });

    it("leaves the declaration to the owner above it", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4");
      const copy = element.cloneNode(true);
      upper.write(element, "5");

      restore(copy);
      lower.return(element);
      expect(shown()).toBe("4");
      upper.return(element);

      expect(shown()).toBe("1");
    });

    it("shows what an owner writes beneath the one whose declaration the copy shows", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4");
      const copy = element.cloneNode(true);
      upper.write(element, "5");

      restore(copy);
      lower.write(element, "6");
      expect(shown()).toBe("6");
      upper.return(element);
      expect(shown()).toBe("6");
      lower.return(element);

      expect(shown()).toBe("1");
    });

    it("stacks a lease that starts right after it over the owner whose declaration it shows", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      lower.write(element, "3");
      const copy = element.cloneNode(true);
      lower.write(element, "4");

      restore(copy);
      const upper = lease("upper");
      upper.write(element, "5");
      upper.return(element);
      expect(shown()).toBe("4");
      lower.return(element);

      expect(shown()).toBe("1");
    });

    it("starts a lease over what an owner beneath the one whose declaration it shows wrote", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4");
      const copy = element.cloneNode(true);
      upper.write(element, "5");

      restore(copy);
      lower.write(element, "6");
      const later = lease("later");
      later.write(element, "7");
      lower.write(element, "8");
      later.return(element);
      expect(shown()).toBe("8");
      lower.return(element);

      expect(shown()).toBe("1");
    });

    it("leaves a declaration the page wrote over it, also after another lease came and went", () => {
      mount("--progress: 1");
      const owner = lease("probe");
      owner.write(element, "3");
      const copy = element.cloneNode(true);
      owner.write(element, "4");

      restore(copy);
      element.style.setProperty("--progress", "9");
      const upper = lease("upper");
      for (const _ of [1, 2]) {
        upper.write(element, "5");
        upper.return(element);
        expect(shown()).toBe("9");
      }
      owner.return(element);

      expect(shown()).toBe("9");
    });

    it("does not bring back what an owner wrote before an earlier morph took it off", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      upper.write(element, "4");
      const copy = element.cloneNode(true);
      upper.return(element);
      lower.write(element, "3");
      morphAttributes(element, { style: "--progress: 2" });

      restore(copy);
      expect(shown()).toBe("4");
      upper.write(element, "5");
      upper.return(element);
      expect(shown()).toBe("1");
      restore(copy);
      lower.return(element);

      expect(shown()).toBe("1");
    });

    it("takes a declaration the page wrote on a copy, though an owner had written it before a morph", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      morphAttributes(element, { style: "--progress: 2" });
      upper.write(element, "5");
      element.style.setProperty("--progress", "3");
      const copy = element.cloneNode(true);
      upper.write(element, "5");

      restore(copy);
      upper.return(element);

      expect(shown()).toBe("3");
    });

    it("keeps a covered write beneath the owner that had written the declaration it shows", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4");

      restore(element.cloneNode(true));
      lower.write(element, "6");
      expect(shown()).toBe("4");
      upper.return(element);
      expect(shown()).toBe("6");
      lower.return(element);

      expect(shown()).toBe("1");
    });

    it("leaves the page a declaration like the copy's after a write it covered", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4");

      restore(element.cloneNode(true));
      lower.write(element, "6");
      element.style.setProperty("--progress", "9");
      upper.return(element);
      element.style.setProperty("--progress", "4");
      lower.return(element);

      expect(shown()).toBe("4");
    });

    it.each(["writes over it", "lets go of it", "gets the server's"])(
      "leaves the page a declaration like the copy's once an owner %s",
      (end) => {
        mount("--progress: 1");
        const lower = lease("lower");
        const upper = lease("upper");
        lower.write(element, "3");
        upper.write(element, "4");
        const copy = element.cloneNode(true);
        upper.write(element, "5");
        restore(copy);

        if (end === "writes over it") lease("later").write(element, "6");
        else if (end === "lets go of it") upper.return(element);
        else morphAttributes(element, { style: "--progress: 2" });
        element.style.setProperty("--progress", "4");
        if (end !== "lets go of it") upper.return(element);
        lower.return(element);

        expect(shown()).toBe("4");
      },
    );

    it("leaves a declaration the page wrote before the copy was taken", () => {
      mount("--progress: 1");
      const owner = lease("probe");
      owner.write(element, "5");
      element.style.setProperty("--progress", "9");
      const copy = element.cloneNode(true);
      owner.write(element, "6");

      restore(copy);
      owner.return(element);

      expect(shown()).toBe("9");
    });

    it("leaves a declaration the page wrote after the morph", () => {
      mount("--progress: 1");
      const owner = lease("probe");
      owner.write(element, "4");
      const copy = element.cloneNode(true);
      owner.write(element, "5");

      restore(copy);
      element.style.setProperty("--progress", "4", "important");
      owner.return(element);

      expect(shown()).toBe("4 !important");
    });

    it("leaves the server's declaration once a later morph brought one", () => {
      mount("--progress: 1");
      const lower = lease("lower");
      const upper = lease("upper");
      lower.write(element, "3");
      upper.write(element, "4");
      const copy = element.cloneNode(true);
      upper.write(element, "5");
      restore(copy);

      morphAttributes(element, { style: "--progress: 2" });
      upper.return(element);
      expect(shown()).toBe("2");
      lower.return(element);

      expect(shown()).toBe("2");
    });
  });
});
