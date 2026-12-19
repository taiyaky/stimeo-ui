import { beforeEach, describe, expect, it } from "vitest";
import {
  canTakeFocus,
  closestInFlatTree,
  deepActiveElement,
  elementHoldingPosition,
  firstTabStop,
  flatTreeChildren,
  flatTreeContains,
  flatTreeParent,
  hasTabStop,
  inheritsFieldsetDisabled,
  isTabStop,
  isUncheckedRadioInCheckedGroup,
  sequentialTabStops,
  tabStopsWithin,
} from "../../src/utils/focus_candidate";
import { withinTimeLimit } from "../helpers/time_limit";

/**
 * Tests for {@link canTakeFocus}.
 *
 * The `fieldset` cases carry the most detail because HTML's rule is not
 * "anything inside a disabled fieldset": the contents of the **first direct-child
 * `<legend>`** stay enabled, and the exemption is per fieldset, so a control
 * legal in one legend can still be disabled by an outer one.
 *
 * `aria-disabled` gets its own case for the opposite reason — it must **not**
 * disqualify, because the roving contract keeps such items reachable and
 * the platform still focuses them.
 */
describe("canTakeFocus", () => {
  const el = (selector: string) => document.querySelector<HTMLElement>(selector) as HTMLElement;

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("accepts a plain focusable control", () => {
    document.body.innerHTML = '<button id="a">A</button>';
    expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(true);
  });

  it("accepts a non-form element, which has no disabled property", () => {
    // Landmarks and rows are legitimate rescue destinations once they carry a
    // borrowed tabindex; nothing about them refuses focus.
    document.body.innerHTML = '<div id="a" tabindex="-1"></div>';
    expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(true);
  });

  describe("hidden", () => {
    it("rejects a hidden element", () => {
      document.body.innerHTML = '<button id="a" hidden>A</button>';
      expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(false);
    });

    it("rejects an element inside a hidden ancestor", () => {
      // The common shape: the rescue destination is fine, the wrapper is what
      // just got hidden.
      document.body.innerHTML = '<div hidden><button id="a">A</button></div>';
      expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(false);
    });

    it("rejects a type=hidden input without the hidden attribute", () => {
      document.body.innerHTML = '<input id="a" type="hidden">';
      expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(false);
    });
  });

  describe("disabled", () => {
    it("rejects a natively disabled control", () => {
      document.body.innerHTML = '<button id="a" disabled>A</button>';
      expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(false);
    });

    it("accepts an aria-disabled control", () => {
      // `aria-disabled` does not remove this button from the focus candidates.
      document.body.innerHTML = '<button id="a" aria-disabled="true">A</button>';
      expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(true);
    });
  });

  describe("fieldset inheritance", () => {
    it("rejects a control inside a disabled fieldset", () => {
      document.body.innerHTML = '<fieldset disabled><button id="a">A</button></fieldset>';
      expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(false);
    });

    it("accepts a control in the first direct-child legend", () => {
      // HTML exempts exactly that legend — the control really is operable.
      document.body.innerHTML =
        '<fieldset disabled><legend><button id="a">A</button></legend></fieldset>';
      expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(true);
    });

    it("rejects a control in a second legend", () => {
      document.body.innerHTML =
        "<fieldset disabled><legend>First</legend>" +
        '<legend><button id="a">A</button></legend></fieldset>';
      expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(false);
    });

    it("rejects a legend-exempt control that an outer fieldset still disables", () => {
      // The exemption is per fieldset: being legal in the inner legend says
      // nothing about the outer one.
      document.body.innerHTML =
        '<fieldset disabled><fieldset disabled><legend><button id="a">A</button></legend>' +
        "</fieldset></fieldset>";
      expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(false);
    });

    it("accepts a control whose fieldset is not disabled", () => {
      document.body.innerHTML = '<fieldset><button id="a">A</button></fieldset>';
      expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(true);
    });

    it.each([
      ["SVG", "http://www.w3.org/2000/svg", "fieldset"],
      ["SVG with an uppercase local name", "http://www.w3.org/2000/svg", "FIELDSET"],
      ["HTML with an uppercase local name", "http://www.w3.org/1999/xhtml", "FIELDSET"],
    ])("does not inherit disabled from a %s fieldset lookalike", (_name, namespace, localName) => {
      const lookalike = document.createElementNS(namespace, localName);
      lookalike.setAttribute("disabled", "");
      const control = document.createElement("button");
      lookalike.append(control);
      document.body.append(lookalike);

      expect(withinTimeLimit(() => inheritsFieldsetDisabled(control))).toBe(false);
      expect(withinTimeLimit(() => canTakeFocus(control))).toBe(true);
    });

    it.each([
      ["SVG", "http://www.w3.org/2000/svg", "fieldset"],
      ["SVG with an uppercase local name", "http://www.w3.org/2000/svg", "FIELDSET"],
      ["HTML with an uppercase local name", "http://www.w3.org/1999/xhtml", "FIELDSET"],
    ])(
      "checks the native fieldset outside a %s lookalike and follows its legend",
      (_name, namespace, localName) => {
        const fieldset = document.createElement("fieldset");
        fieldset.disabled = true;
        const lookalike = document.createElementNS(namespace, localName);
        lookalike.setAttribute("disabled", "");
        const control = document.createElement("button");
        lookalike.append(control);
        fieldset.append(lookalike);
        document.body.append(fieldset);

        expect(withinTimeLimit(() => inheritsFieldsetDisabled(control))).toBe(true);
        expect(withinTimeLimit(() => canTakeFocus(control))).toBe(false);
        const legend = document.createElement("legend");
        fieldset.prepend(legend);
        legend.append(lookalike);
        expect(withinTimeLimit(() => inheritsFieldsetDisabled(control))).toBe(false);
        expect(withinTimeLimit(() => canTakeFocus(control))).toBe(true);
      },
    );

    it.each([
      ["SVG", "http://www.w3.org/2000/svg", "LEGEND"],
      ["SVG with a lowercase local name", "http://www.w3.org/2000/svg", "legend"],
      ["HTML with an uppercase local name", "http://www.w3.org/1999/xhtml", "LEGEND"],
    ])(
      "keeps the first HTML legend exemption after a %s lookalike is inserted",
      (_name, namespace, localName) => {
        document.body.innerHTML =
          '<fieldset id="fieldset" disabled><legend><button id="a">A</button></legend></fieldset>';
        const lookalike = document.createElementNS(namespace, localName);
        document.getElementById("fieldset")?.prepend(lookalike);

        expect(withinTimeLimit(() => canTakeFocus(el("#a")))).toBe(true);
      },
    );

    it.each([
      ["SVG", "http://www.w3.org/2000/svg", "LEGEND"],
      ["SVG with a lowercase local name", "http://www.w3.org/2000/svg", "legend"],
      ["HTML with an uppercase local name", "http://www.w3.org/1999/xhtml", "LEGEND"],
    ])("does not exempt a control inside a %s legend lookalike", (_name, namespace, localName) => {
      document.body.innerHTML =
        '<fieldset id="fieldset" disabled><legend id="legend">Legend</legend></fieldset>';
      const lookalike = document.createElementNS(namespace, localName);
      const control = document.createElement("button");
      lookalike.append(control);
      document.getElementById("fieldset")?.prepend(lookalike);

      expect(withinTimeLimit(() => canTakeFocus(control))).toBe(false);
      document.getElementById("legend")?.append(control);
      expect(withinTimeLimit(() => canTakeFocus(control))).toBe(true);
    });
  });

  /**
   * `hidden` and `inert` reach an element along the flat tree: through the shadow host of
   * the root it sits in, and through the slot it is assigned to.
   */
  describe("open shadow roots", () => {
    /** Gives the element matching `selector` an open shadow root holding `html`. */
    const shadowOf = (selector: string, html: string): ShadowRoot => {
      const shadow = el(selector).attachShadow({ mode: "open" });
      shadow.innerHTML = html;
      return shadow;
    };

    it("accepts an element whose shadow host and the host's ancestors are shown", () => {
      document.body.innerHTML = '<div id="host"></div>';
      const shadow = shadowOf("#host", '<button id="inner">Inner</button>');
      expect(
        withinTimeLimit(() => canTakeFocus(shadow.querySelector("#inner") as HTMLElement)),
      ).toBe(true);
    });

    it("rejects an element whose shadow host is hidden", () => {
      document.body.innerHTML = '<div id="host" hidden></div>';
      const shadow = shadowOf("#host", '<button id="inner">Inner</button>');
      expect(
        withinTimeLimit(() => canTakeFocus(shadow.querySelector("#inner") as HTMLElement)),
      ).toBe(false);
    });

    it("rejects an element whose shadow host sits inside an inert element", () => {
      document.body.innerHTML = '<div inert><div id="host"></div></div>';
      const shadow = shadowOf("#host", '<button id="inner">Inner</button>');
      expect(
        withinTimeLimit(() => canTakeFocus(shadow.querySelector("#inner") as HTMLElement)),
      ).toBe(false);
    });

    it("rejects an element the engine assigns to no slot, and what it holds, and takes one assigned to a slot", () => {
      document.body.innerHTML =
        '<div id="host"><button id="unslotted">Unslotted</button>' +
        '<span id="wrap"><button id="deep">Deep</button></span>' +
        '<button id="slotted" slot="named">Slotted</button></div>';
      const shadow = shadowOf("#host", '<slot name="named"></slot>');
      // happy-dom does not implement `assignedSlot`; these are what the engine reports.
      for (const id of ["#unslotted", "#wrap"]) {
        Object.defineProperty(el(id), "assignedSlot", { value: null, configurable: true });
      }
      Object.defineProperty(el("#slotted"), "assignedSlot", {
        value: shadow.querySelector("slot"),
        configurable: true,
      });
      expect(withinTimeLimit(() => canTakeFocus(el("#unslotted")))).toBe(false);
      expect(withinTimeLimit(() => canTakeFocus(el("#deep")))).toBe(false);
      expect(withinTimeLimit(() => canTakeFocus(el("#slotted")))).toBe(true);
    });

    it("rejects a slotted element whose slot sits in a hidden part of the shadow tree", () => {
      document.body.innerHTML = '<div id="host"><button id="slotted">Slotted</button></div>';
      const shadow = shadowOf("#host", "<div hidden><slot></slot></div>");
      const slotted = el("#slotted");
      // happy-dom does not implement `assignedSlot`; this is the slot the engine reports.
      Object.defineProperty(slotted, "assignedSlot", {
        value: shadow.querySelector("slot"),
        configurable: true,
      });
      expect(withinTimeLimit(() => canTakeFocus(slotted))).toBe(false);
    });
  });
});

describe("sequential Tab stops", () => {
  const candidate = (html: string): HTMLElement => {
    document.body.innerHTML = html;
    const element = document.querySelector<HTMLElement>("#candidate");
    if (!element) throw new Error("Expected #candidate");
    return element;
  };

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it.each([
    ["link", '<a id="candidate" href="#target">Link</a>'],
    ["image-map area", '<map><area id="candidate" href="#target"></map>'],
    ["button", '<button id="candidate">Save</button>'],
    ["text input", '<input id="candidate">'],
    ["select", '<select id="candidate"><option>One</option></select>'],
    ["textarea", '<textarea id="candidate"></textarea>'],
    ["first summary", '<details><summary id="candidate">Details</summary></details>'],
    ["iframe", '<iframe id="candidate" title="Preview"></iframe>'],
    ["audio controls", '<audio id="candidate" controls style="display:block"></audio>'],
    ["video controls", '<video id="candidate" controls></video>'],
    ["authored tabindex", '<div id="candidate" tabindex="0"></div>'],
    ["bare contenteditable", '<div id="candidate" contenteditable></div>'],
    ["editable true", '<div id="candidate" contenteditable="TRUE"></div>'],
    ["plaintext editor", '<div id="candidate" contenteditable="plaintext-only"></div>'],
    ["aria-disabled button", '<button id="candidate" aria-disabled="true">Save</button>'],
  ])("accepts a %s", (_name, html) => {
    expect(withinTimeLimit(() => isTabStop(candidate(html)))).toBe(true);
  });

  it.each([
    ["hidden input", '<input id="candidate" type="hidden">'],
    ["disabled button", '<button id="candidate" disabled>Save</button>'],
    [
      "fieldset-disabled button",
      '<fieldset disabled><button id="candidate">Save</button></fieldset>',
    ],
    [
      "second summary",
      '<details><summary>First</summary><summary id="candidate">Second</summary></details>',
    ],
    ["orphan summary", '<summary id="candidate">Orphan</summary>'],
    ["negative tabindex", '<button id="candidate" tabindex="-1">Save</button>'],
    ["explicitly non-editable element", '<div id="candidate" contenteditable="false"></div>'],
    ["invalid editable value", '<div id="candidate" contenteditable="invalid"></div>'],
    ["hidden subtree", '<div hidden><button id="candidate">Save</button></div>'],
    ["inert subtree", '<div inert><button id="candidate">Save</button></div>'],
    ["CSS-hidden button", '<button id="candidate" style="display:none">Save</button>'],
  ])("rejects a %s", (_name, html) => {
    expect(withinTimeLimit(() => isTabStop(candidate(html)))).toBe(false);
  });

  it("keeps the disabled-fieldset first-legend exception", () => {
    expect(
      withinTimeLimit(() =>
        isTabStop(
          candidate(
            '<fieldset disabled><legend><button id="candidate">Save</button></legend></fieldset>',
          ),
        ),
      ),
    ).toBe(true);
  });

  it("falls back safely when checkVisibility is unavailable", () => {
    const element = candidate('<button id="candidate">Save</button>');
    Object.defineProperty(element, "checkVisibility", { configurable: true, value: undefined });

    expect(withinTimeLimit(() => isTabStop(element))).toBe(true);
  });

  it("collects only usable descendants in DOM order", () => {
    document.body.innerHTML = `
      <div id="root">
        <button id="first">First</button>
        <input type="hidden">
        <a id="second" href="#target">Second</a>
      </div>
    `;
    const root = document.getElementById("root");
    if (!root) throw new Error("Expected #root");

    expect(tabStopsWithin(root).map((element) => element.id)).toEqual(["first", "second"]);
    expect(firstTabStop(root)?.id).toBe("first");
    expect(hasTabStop(root)).toBe(true);
  });

  it("reports an empty subtree", () => {
    const root = document.createElement("div");

    expect(tabStopsWithin(root)).toEqual([]);
    expect(firstTabStop(root)).toBeNull();
    expect(hasTabStop(root)).toBe(false);
  });

  it.each([
    ["SVG", "http://www.w3.org/2000/svg", "SUMMARY"],
    ["SVG with a lowercase local name", "http://www.w3.org/2000/svg", "summary"],
    ["HTML with an uppercase local name", "http://www.w3.org/1999/xhtml", "SUMMARY"],
  ])("does not promote a %s summary lookalike to a native stop", (_name, namespace, localName) => {
    document.body.innerHTML =
      '<div id="root"><details id="details" open></details><button id="after">After</button></div>';
    const root = document.getElementById("root") as HTMLElement;
    const lookalike = document.createElementNS(namespace, localName);
    lookalike.id = "lookalike";
    lookalike.setAttribute("contenteditable", "false");
    document.getElementById("details")?.append(lookalike);

    expect(tabStopsWithin(root).map((element) => element.id)).toEqual(["after"]);
    expect(firstTabStop(root)?.id).toBe("after");
    expect(sequentialTabStops(root).map((element) => element.id)).toEqual(["after"]);
  });

  it.each([
    ["SVG", "http://www.w3.org/2000/svg", "SUMMARY"],
    ["SVG with a lowercase local name", "http://www.w3.org/2000/svg", "summary"],
    ["HTML with an uppercase local name", "http://www.w3.org/1999/xhtml", "SUMMARY"],
  ])(
    "follows the first HTML summary after a %s lookalike and a DOM reorder",
    (_name, namespace, localName) => {
      document.body.innerHTML =
        '<div id="root"><details id="details" open><summary id="first">First</summary>' +
        '<summary id="second">Second</summary></details><button id="after">After</button></div>';
      const root = document.getElementById("root") as HTMLElement;
      const details = document.getElementById("details") as HTMLElement;
      const first = document.getElementById("first") as HTMLElement;
      const second = document.getElementById("second") as HTMLElement;
      expect(withinTimeLimit(() => isTabStop(first))).toBe(true);
      expect(withinTimeLimit(() => isTabStop(second))).toBe(false);

      const lookalike = document.createElementNS(namespace, localName);
      lookalike.setAttribute("contenteditable", "false");
      details.prepend(lookalike);
      expect(withinTimeLimit(() => isTabStop(first))).toBe(true);
      expect(withinTimeLimit(() => isTabStop(second))).toBe(false);

      details.append(first);
      expect(withinTimeLimit(() => isTabStop(first))).toBe(false);
      expect(withinTimeLimit(() => isTabStop(second))).toBe(true);
      expect(tabStopsWithin(root).map((element) => element.id)).toEqual(["second", "after"]);
      expect(firstTabStop(root)).toBe(second);
      expect(sequentialTabStops(root).map((element) => element.id)).toEqual(["second", "after"]);
    },
  );
});

/**
 * Tests for {@link sequentialTabStops}: the stops a sequential move visits, in turn,
 * from a starting element — HTML's sequential navigation order within the root, with
 * the engine's radio-group rule and open shadow roots in flat-tree order. Links in
 * editable content are skipped unless they have a `tabindex` of their own.
 */
describe("sequentialTabStops", () => {
  const root = (html: string): HTMLElement => {
    document.body.innerHTML = `<button id="outside">Outside</button><div id="root">${html}</div>`;
    return document.getElementById("root") as HTMLElement;
  };
  const ids = (elements: Element[]): string[] => elements.map((element) => element.id);
  const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
  const radio = (name: string, id: string, extra = "") =>
    `<input type="radio" name="${name}" id="${id}" ${extra}>`;

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("lists the stops from the first when no start is given", () => {
    const r = root(
      '<button id="z1">Z1</button><button id="p2" tabindex="2">P2</button>' +
        '<button id="z2">Z2</button><button id="p1" tabindex="+1">P1</button>',
    );

    expect(ids(sequentialTabStops(r))).toEqual(["p1", "p2", "z1", "z2"]);
    expect(ids(sequentialTabStops(r, null, true))).toEqual(["z2", "z1", "p2", "p1"]);
  });

  it("starts after the start and wraps, leaving the start out", () => {
    const r = root('<button id="a">A</button><button id="b">B</button><button id="c">C</button>');

    expect(ids(sequentialTabStops(r, el("b")))).toEqual(["c", "a"]);
    expect(ids(sequentialTabStops(r, el("b"), true))).toEqual(["a", "c"]);
    expect(ids(sequentialTabStops(r, el("a"), true))).toEqual(["c", "b"]);
    expect(ids(sequentialTabStops(r, el("c")))).toEqual(["a", "b"]);
  });

  it("follows the sequential order, not the tree order, from a stop", () => {
    const r = root('<button id="z1">Z1</button><button id="p1" tabindex="1">P1</button>');

    expect(ids(sequentialTabStops(r, el("z1"), true))).toEqual(["p1"]);
    expect(ids(sequentialTabStops(r, el("p1")))).toEqual(["z1"]);
  });

  it("treats a start outside the root as nothing, and the root itself as the start of its tree", () => {
    const r = root('<button id="z1">Z1</button><button id="p1" tabindex="1">P1</button>');

    expect(ids(sequentialTabStops(r, el("outside")))).toEqual(["p1", "z1"]);
    expect(ids(sequentialTabStops(r, el("outside"), true))).toEqual(["z1", "p1"]);
    expect(ids(sequentialTabStops(r, r))).toEqual(["z1", "p1"]);
    expect(ids(sequentialTabStops(r, r, true))).toEqual(["z1", "p1"]);
  });

  it("starts from an element outside the order at its neighbours in tree order", () => {
    const r = root(
      '<button id="a">A</button><div id="h" tabindex="-1">H</div>' +
        '<button id="b">B</button><button id="p" tabindex="1">P</button>',
    );

    expect(ids(sequentialTabStops(r, el("h")))).toEqual(["b", "p", "a"]);
    expect(ids(sequentialTabStops(r, el("h"), true))).toEqual(["a", "p", "b"]);
  });

  it("stops on a checked radio even from inside its group, and on an unchecked group's first radio from outside it", () => {
    const r = root(
      `<button id="a">A</button>${radio("g", "g1")}${radio("g", "g2", "checked")}` +
        `${radio("g", "g3")}<button id="b">B</button>` +
        `${radio("u", "u1")}${radio("u", "u2")}<button id="c">C</button>`,
    );

    expect(ids(sequentialTabStops(r))).toEqual(["a", "g2", "b", "u1", "c"]);
    expect(ids(sequentialTabStops(r, el("g1")))).toEqual(["g2", "b", "u1", "c", "a"]);
    expect(ids(sequentialTabStops(r, el("u2"), true))).toEqual(["b", "g2", "a", "c"]);
  });

  it("counts only the radios inside the root as a group", () => {
    document.body.innerHTML = `${radio("g", "out", "checked")}<div id="root">${radio("g", "in-1")}${radio("g", "in-2")}</div>`;

    expect(ids(sequentialTabStops(el("root")))).toEqual(["in-1"]);
    expect(ids(sequentialTabStops(el("root"), el("out")))).toEqual(["in-1"]);
  });

  it.each([
    ["plain", "", ""],
    ["disabled ends", "disabled", "disabled"],
    ["negative ends", 'tabindex="-1"', 'tabindex="-1"'],
    ["unavailable checked end", "checked disabled", "disabled"],
  ])("enters an unchecked group by direction with %s", (_name, first, last) => {
    const r = root(
      `<button id="a">A</button>${radio("g", "g1", first)}${radio("g", "g2")}` +
        `${radio("g", "g3")}${radio("g", "g4", last)}<button id="b">B</button>`,
    );
    const head = first === "" ? "g1" : "g2";
    const tail = last === "" ? "g4" : "g3";

    expect(ids(sequentialTabStops(r, el("a")))).toEqual([head, "b"]);
    expect(ids(sequentialTabStops(r, el("b"), true))).toEqual([tail, "a"]);
    expect(ids(sequentialTabStops(r, null, true))).toEqual(["b", tail, "a"]);
  });

  it.each([false, true])(
    "leaves a focused unchecked group without re-entering it, backward=%s",
    (backward) => {
      const r = root(
        `<button id="a">A</button>${radio("g", "g1")}${radio("g", "g2")}` +
          `${radio("g", "g3")}<button id="b">B</button>`,
      );

      expect(ids(sequentialTabStops(r, el("g2"), backward))).toEqual(
        backward ? ["a", "b"] : ["b", "a"],
      );
      el("g2").focus();
      el(backward ? "b" : "a").focus();
      expect(ids(sequentialTabStops(r, el(backward ? "b" : "a"), backward))[0]).toBe(
        backward ? "g3" : "g1",
      );
    },
  );

  it("bounds reverse entry by the root despite a checked radio outside it", () => {
    document.body.innerHTML = `${radio("g", "out", "checked")}<div id="root">${radio("g", "in-1")}${radio("g", "in-2")}</div>`;

    expect(ids(sequentialTabStops(el("root"), null, true))).toEqual(["in-2"]);
    expect(ids(sequentialTabStops(el("root"), el("out"), true))).toEqual(["in-2"]);
  });

  it("keeps reverse entry separate by name and form owner, including nameless radios", () => {
    const r = root(
      `${radio("g", "g1")}${radio("g", "g2")}` +
        `${radio("h", "h1")}${radio("h", "h2")}` +
        `${radio("g", "f1", 'form="form"')}${radio("g", "f2", 'form="form"')}` +
        `${radio("", "bare1")}${radio("", "bare2")}<form id="form"></form>`,
    );

    expect(ids(sequentialTabStops(r, null, true))).toEqual(["bare2", "bare1", "f2", "h2", "g2"]);
  });

  it("keeps radios in different trees separate while reversing through an open shadow root", () => {
    const r = root(`${radio("g", "light1")}${radio("g", "light2")}<div id="host"></div>`);
    const shadow = el("host").attachShadow({ mode: "open" });
    shadow.innerHTML = `${radio("g", "shadow1")}${radio("g", "shadow2")}`;

    expect(ids(sequentialTabStops(r, null, true))).toEqual(["shadow2", "light2"]);
  });

  it("enters radios around a range by direction without retaining a former focused member", () => {
    const r = root(
      `<p id="before">Before</p>${radio("g", "g1")}${radio("g", "g2")}` +
        `${radio("g", "g3")}<p id="after">After</p>`,
    );
    const before = document.createRange();
    before.selectNodeContents(el("before"));
    before.collapse(false);
    const after = document.createRange();
    after.selectNodeContents(el("after"));
    after.collapse(true);

    expect(ids(sequentialTabStops(r, before))[0]).toBe("g1");
    expect(ids(sequentialTabStops(r, after, true))[0]).toBe("g3");
  });

  it("leaves out links in editable content that have no tabindex", () => {
    const r = root(
      '<div id="host" contenteditable><a id="link" href="#x">x</a>' +
        '<span contenteditable="false"><a id="island" href="#y">y</a></span></div>' +
        '<a id="plain" href="#z">z</a>',
    );

    expect(ids(sequentialTabStops(r))).toEqual(["host", "island", "plain"]);
  });

  it("orders an open shadow root after its host, with slotted content where the slot is", () => {
    const r = root('<div id="host"><button id="slotted">L</button></div><button id="z">Z</button>');
    el("host").attachShadow({ mode: "open" }).innerHTML =
      '<button id="s1">S1</button><slot></slot><button id="s2">S2</button>';

    expect(ids(sequentialTabStops(r))).toEqual(["s1", "slotted", "s2", "z"]);
  });

  it("omits a slot's fallback stops when its only assigned node is text", () => {
    const r = root('<div id="host"></div><button id="after">After</button>');
    const host = el("host");
    const shadow = host.attachShadow({ mode: "open" });
    const slot = document.createElement("slot");
    slot.innerHTML = '<button id="fallback">Fallback</button>';
    shadow.append(slot);

    expect(ids(flatTreeChildren(slot))).toEqual(["fallback"]);
    expect(ids(sequentialTabStops(r))).toEqual(["fallback", "after"]);

    const text = document.createTextNode("Slotted text");
    host.append(text);

    expect(slot.assignedNodes()).toEqual([text]);
    expect(flatTreeChildren(slot)).toEqual([]);
    expect(ids(sequentialTabStops(r))).toEqual(["after"]);
  });

  it("walks the root's own open shadow root", () => {
    const r = root('<button id="light">Light</button>');
    r.attachShadow({ mode: "open" }).innerHTML = '<button id="shadow">Shadow</button>';

    expect(ids(sequentialTabStops(r))).toEqual(["shadow"]);
  });

  for (const tabindex of [-1, 0]) {
    it(`continues from within a shadow host with tabindex=${tabindex}`, () => {
      const r = root(
        `<button id="before">Before</button><div id="host" tabindex="${tabindex}"></div>` +
          '<button id="after">After</button>',
      );
      const shadow = el("host").attachShadow({ mode: "open" });
      shadow.innerHTML = '<button id="inner1">One</button><button id="inner2">Two</button>';
      const one = shadow.getElementById("inner1");
      const two = shadow.getElementById("inner2");
      expect(ids(sequentialTabStops(r))).toEqual(
        tabindex < 0 ? ["before", "after"] : ["before", "host", "inner1", "inner2", "after"],
      );
      expect(ids(sequentialTabStops(r, one))).toEqual(
        tabindex < 0 ? ["inner2", "after", "before"] : ["inner2", "after", "before", "host"],
      );
      expect(ids(sequentialTabStops(r, two))).toEqual(
        tabindex < 0 ? ["after", "before"] : ["after", "before", "host", "inner1"],
      );
      expect(ids(sequentialTabStops(r, one, true))).toEqual(
        tabindex < 0 ? ["before", "after"] : ["host", "before", "after", "inner2"],
      );
      expect(ids(sequentialTabStops(r, two, true))).toEqual(
        tabindex < 0 ? ["inner1", "before", "after"] : ["inner1", "host", "before", "after"],
      );
      expect(ids(sequentialTabStops(r, el("host")))).toEqual([
        "inner1",
        "inner2",
        "after",
        "before",
      ]);
      expect(ids(sequentialTabStops(r, el("host"), true))).toEqual(
        tabindex < 0 ? ["before", "after"] : ["before", "after", "inner2", "inner1"],
      );
    });
  }

  it("finishes nested excluded scopes without re-entering them on wrap", () => {
    const r = root(
      '<button id="before">Before</button><div id="host" tabindex="-1"></div>' +
        '<button id="after">After</button>',
    );
    const shadow = el("host").attachShadow({ mode: "open" });
    shadow.innerHTML =
      '<button id="local-before">Before</button><div id="nested" tabindex="-1"></div>' +
      '<button id="local-after">After</button>';
    const nested = shadow.getElementById("nested") as HTMLElement;
    const inner = nested.attachShadow({ mode: "open" });
    inner.innerHTML = '<button id="one">One</button><button id="two">Two</button>';

    expect(ids(sequentialTabStops(r, inner.getElementById("one")))).toEqual([
      "two",
      "local-after",
      "after",
      "before",
    ]);
    expect(ids(sequentialTabStops(r, inner.getElementById("two"), true))).toEqual([
      "one",
      "local-before",
      "before",
      "after",
    ]);
    expect(ids(sequentialTabStops(r, el("host")))).toEqual([
      "local-before",
      "local-after",
      "after",
      "before",
    ]);
  });

  it("keeps local remaining stops when the enclosing root has no ordinary stops", () => {
    const r = root('<div id="host" tabindex="-1"></div>');
    const shadow = el("host").attachShadow({ mode: "open" });
    shadow.innerHTML = '<button id="one">One</button><button id="two">Two</button>';

    expect(ids(sequentialTabStops(r, shadow.getElementById("one")))).toEqual(["two"]);
    expect(ids(sequentialTabStops(r, shadow.getElementById("two")))).toEqual([]);
    expect(ids(sequentialTabStops(r, shadow.getElementById("two"), true))).toEqual(["one"]);
    expect(ids(sequentialTabStops(r, shadow.getElementById("one"), true))).toEqual([]);
  });

  for (const tabindex of [-1, 0]) {
    it(`moves from the non-stops at both ends of a shadow root under a host with tabindex=${tabindex}`, () => {
      const r = root(
        `<button id="before">Before</button><div id="host" tabindex="${tabindex}"></div>` +
          '<button id="after">After</button>',
      );
      const shadow = el("host").attachShadow({ mode: "open" });
      shadow.innerHTML =
        '<h2 tabindex="-1" id="start">Start</h2><button id="one">One</button>' +
        '<button id="two">Two</button><h2 tabindex="-1" id="end">End</h2>';
      const start = shadow.getElementById("start");
      const end = shadow.getElementById("end");

      expect(ids(sequentialTabStops(r, end))).toEqual(
        tabindex < 0 ? ["after", "before"] : ["after", "before", "host", "one", "two"],
      );
      expect(ids(sequentialTabStops(r, end, true))).toEqual(
        tabindex < 0
          ? ["two", "one", "before", "after"]
          : ["two", "one", "host", "before", "after"],
      );
      expect(ids(sequentialTabStops(r, start))).toEqual(
        tabindex < 0
          ? ["one", "two", "after", "before"]
          : ["one", "two", "after", "before", "host"],
      );
      expect(ids(sequentialTabStops(r, start, true))).toEqual(
        tabindex < 0 ? ["before", "after"] : ["host", "before", "after", "two", "one"],
      );
    });
  }

  describe("from a position", () => {
    const at = (node: Node, offset: number): Range => {
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      return range;
    };
    const around = (node: Node): Range => {
      const range = document.createRange();
      range.selectNode(node);
      return range;
    };

    it("moves to the nearest stops around a position in text, whatever the tabindex", () => {
      const r = root(
        '<button id="a">A</button><p id="p">lead <a href="#" id="l1">one</a> middle ' +
          '<a href="#" id="l2">two</a></p><button id="b" tabindex="1">B</button>',
      );
      const middle = el("p").childNodes[2] as Text;

      expect(ids(sequentialTabStops(r, at(middle, 3)))).toEqual(["l2", "b", "a", "l1"]);
      expect(ids(sequentialTabStops(r, at(middle, 3), true))).toEqual(["l1", "a", "b", "l2"]);
    });

    it("moves backward past text immediately before a button", () => {
      const r = root('<button id="a">A</button>text<button id="b">B</button>');

      expect(ids(sequentialTabStops(r, at(r, 2), true))).toEqual(["a", "b"]);
    });

    it("identifies the element that holds a position in plain text", () => {
      root('<p id="p">Some text</p>');
      const paragraph = el("p");
      const text = paragraph.firstChild as Text;

      expect(elementHoldingPosition(text, 2)).toBe(paragraph);
    });

    it("moves past the element a range around it marks, both ways", () => {
      const r = root('<button id="a">A</button><button id="b">B</button><button id="c">C</button>');

      expect(ids(sequentialTabStops(r, around(el("b"))))).toEqual(["c", "a", "b"]);
      expect(ids(sequentialTabStops(r, around(el("b")), true))).toEqual(["a", "c", "b"]);
    });

    it("counts the stop that holds a position as neither before nor after it", () => {
      const r = root(
        '<button id="a">A</button><button id="b"><span id="label">Label</span></button>' +
          '<button id="c">C</button>',
      );
      const inside = at(el("label").firstChild as Text, 2);

      expect(ids(sequentialTabStops(r, inside))).toEqual(["c", "a", "b"]);
      expect(ids(sequentialTabStops(r, inside, true))).toEqual(["a", "c", "b"]);
      expect(ids(sequentialTabStops(r, at(el("b"), 1), true))).toEqual(["a", "c", "b"]);
    });

    it("moves from a position in an open shadow root in flat-tree order, slots expanded", () => {
      const r = root(
        '<button id="before">Before</button><div id="host"><button id="light">Light</button></div>' +
          '<button id="after">After</button>',
      );
      const shadow = el("host").attachShadow({ mode: "open" });
      shadow.innerHTML =
        '<button id="s1">S1</button><slot></slot><p id="text">Text</p><button id="s2">S2</button>';
      const text = (shadow.getElementById("text") as HTMLElement).firstChild as Text;

      expect(ids(sequentialTabStops(r, at(text, 1)))[0]).toBe("s2");
      expect(ids(sequentialTabStops(r, at(text, 1), true))[0]).toBe("light");
    });

    it("finishes an excluded scope from a position in it, then leaves without re-entering", () => {
      const r = root(
        '<button id="before">Before</button><div id="host" tabindex="-1"></div>' +
          '<button id="after">After</button>',
      );
      const shadow = el("host").attachShadow({ mode: "open" });
      shadow.innerHTML = '<button id="one">One</button><p id="end">End</p>';
      const end = (shadow.getElementById("end") as HTMLElement).firstChild as Text;

      expect(ids(sequentialTabStops(r, at(end, 1)))).toEqual(["after", "before"]);
      expect(ids(sequentialTabStops(r, at(end, 1), true))).toEqual(["one", "before", "after"]);
    });

    it("moves forward from the range's end and backward from its start", () => {
      const r = root(
        '<button id="a">A</button><p id="p1">One</p><button id="b">B</button>' +
          '<p id="p2">Two</p><button id="c">C</button>',
      );
      const range = document.createRange();
      range.setStart(el("p1").firstChild as Text, 1);
      range.setEnd(el("p2").firstChild as Text, 1);

      expect(ids(sequentialTabStops(r, range))[0]).toBe("c");
      expect(ids(sequentialTabStops(r, range, true))[0]).toBe("a");
    });

    it("walks slotted content in the order its slot assigns it", () => {
      const r = root(
        '<button id="before">Before</button><div id="host"><p id="lp">Light</p>' +
          '<button id="lb">Light button</button></div><button id="after">After</button>',
      );
      el("host").attachShadow({ mode: "open" }).innerHTML =
        '<slot></slot><button id="s2">S2</button>';
      const light = el("lp").firstChild as Text;

      expect(ids(sequentialTabStops(r, at(light, 1)))[0]).toBe("lb");
      expect(ids(sequentialTabStops(r, at(light, 1), true))[0]).toBe("before");
    });

    it("walks a slot's own content when nothing is assigned to it", () => {
      const r = root('<div id="host"></div><button id="after">After</button>');
      const shadow = el("host").attachShadow({ mode: "open" });
      shadow.innerHTML =
        '<slot><span id="fallback">Fallback</span><button id="fb">FB</button></slot>';
      const fallback = (shadow.getElementById("fallback") as HTMLElement).firstChild as Text;

      expect(ids(sequentialTabStops(r, at(fallback, 1)))[0]).toBe("fb");
    });

    it("goes on after the host from light content no slot shows", () => {
      const r = root(
        '<div id="host"><p id="unshown">Unshown</p></div><button id="after">After</button>',
      );
      el("host").attachShadow({ mode: "open" }).innerHTML =
        '<button id="s1">S1</button><button id="s2">S2</button>';

      expect(ids(sequentialTabStops(r, at(el("unshown").firstChild as Text, 1)))[0]).toBe("after");
    });

    it("moves from the end of an element to the stops around it", () => {
      const r = root(
        '<button id="a">A</button><p id="p">Text <a href="#" id="l1">one</a></p>' +
          '<button id="b">B</button>',
      );
      const end = at(el("p"), el("p").childNodes.length);

      expect(ids(sequentialTabStops(r, end))[0]).toBe("b");
      expect(ids(sequentialTabStops(r, end, true))[0]).toBe("l1");
    });

    it("moves from the end of an open shadow root past its host", () => {
      const r = root(
        '<button id="before">Before</button><div id="host"></div><div id="plain"></div>' +
          '<button id="after">After</button>',
      );
      const shadow = el("host").attachShadow({ mode: "open" });
      shadow.innerHTML = '<button id="s1">S1</button>Text';
      const plain = el("plain").attachShadow({ mode: "open" });
      plain.innerHTML = "Text only";

      expect(ids(sequentialTabStops(r, at(shadow, shadow.childNodes.length)))[0]).toBe("after");
      expect(ids(sequentialTabStops(r, at(shadow, shadow.childNodes.length), true))[0]).toBe("s1");
      expect(ids(sequentialTabStops(r, at(plain, plain.childNodes.length), true))[0]).toBe("s1");
    });

    it("moves around a position in the open shadow root of a host that is a stop", () => {
      const r = root(
        '<button id="before">Before</button><div id="host" tabindex="0"></div>' +
          '<button id="after">After</button>',
      );
      const shadow = el("host").attachShadow({ mode: "open" });
      shadow.innerHTML = '<button id="s1">S1</button>Bare text<button id="s2">S2</button>';
      const bare = shadow.childNodes[1] as Text;

      expect(ids(sequentialTabStops(r, at(bare, 2)))[0]).toBe("s2");
      expect(ids(sequentialTabStops(r, at(bare, 2), true))[0]).toBe("s1");
      expect(ids(sequentialTabStops(r, at(shadow, 1)))[0]).toBe("s2");
    });

    it("moves around a position inside a region that is a stop to the region's own stops", () => {
      const r = root(
        '<button id="a">A</button><div id="region" tabindex="0"><button id="r1">R1</button>' +
          '<button id="r2">R2</button><button id="r3">R3</button></div><button id="c">C</button>',
      );

      expect(ids(sequentialTabStops(r, around(el("r2"))))[0]).toBe("r3");
      expect(ids(sequentialTabStops(r, around(el("r2")), true))[0]).toBe("r1");
      expect(ids(sequentialTabStops(r, at(el("region"), 1)))[0]).toBe("r2");
      expect(ids(sequentialTabStops(r, at(el("region"), 1), true))[0]).toBe("r1");
      expect(ids(sequentialTabStops(r, around(el("r1")), true))[0]).toBe("a");
    });

    it("reads a position among a host's own children where their slot puts them", () => {
      const r = root(
        '<button id="before">Before</button><div id="host"><button id="l1">L1</button></div>' +
          '<div id="bare"></div><button id="after">After</button>',
      );
      el("host").attachShadow({ mode: "open" }).innerHTML =
        '<slot></slot><button id="s2">S2</button>';
      el("bare").attachShadow({ mode: "open" }).innerHTML =
        '<button id="b1">B1</button><button id="b2">B2</button>';

      expect(ids(sequentialTabStops(r, around(el("l1"))))[0]).toBe("s2");
      expect(ids(sequentialTabStops(r, around(el("l1")), true))[0]).toBe("before");
      expect(ids(sequentialTabStops(r, at(el("host"), 1)))[0]).toBe("s2");
      expect(ids(sequentialTabStops(r, at(el("host"), 1), true))[0]).toBe("l1");
      expect(ids(sequentialTabStops(r, at(el("bare"), 0)))[0]).toBe("b1");
      expect(ids(sequentialTabStops(r, at(el("bare"), 0), true))[0]).toBe("s2");
    });

    it("moves from the edges of an empty open shadow root to the stops around its host", () => {
      const r = root(
        '<button id="before">Before</button><div id="host"></div><button id="after">After</button>',
      );
      const shadow = el("host").attachShadow({ mode: "open" });

      expect(ids(sequentialTabStops(r, at(shadow, 0)))[0]).toBe("after");
      expect(ids(sequentialTabStops(r, at(shadow, 0), true))[0]).toBe("before");
    });

    it("goes back from before a host's first slotted child to the shadow stops before its slot", () => {
      const r = root(
        '<button id="before">Before</button><div id="host"><button id="l1">L1</button></div>' +
          '<button id="after">After</button>',
      );
      el("host").attachShadow({ mode: "open" }).innerHTML =
        '<button id="s1">S1</button><slot></slot>';

      expect(ids(sequentialTabStops(r, at(el("host"), 0), true))[0]).toBe("s1");
    });

    it("leaves out a host that is a stop when only content that is not a stop precedes the position", () => {
      const r = root(
        '<button id="before">Before</button><div id="host" tabindex="0"></div>' +
          '<button id="after">After</button>',
      );
      const shadow = el("host").attachShadow({ mode: "open" });
      shadow.innerHTML = '<span id="note">Note</span><button id="s2">S2</button>';

      expect(ids(sequentialTabStops(r, at(shadow, 1), true))[0]).toBe("before");
    });

    it("leaves out the button that holds text after an element inside it", () => {
      const r = root(
        '<button id="a">A</button><button id="b"><span id="icon">*</span> tail</button>' +
          '<button id="c">C</button>',
      );
      const tail = el("b").childNodes[1] as Text;

      expect(ids(sequentialTabStops(r, at(tail, 2), true))[0]).toBe("a");
    });

    it("leaves out a stop in the shadow tree that holds a slotted position", () => {
      const r = root(
        '<button id="a">A</button><div id="host"><span id="lead">Lead</span></div>' +
          '<button id="c">C</button>',
      );
      el("host").attachShadow({ mode: "open" }).innerHTML =
        '<div id="wrap" tabindex="0"><slot></slot></div>';

      expect(ids(sequentialTabStops(r, at(el("host"), 1), true))[0]).toBe("a");
      expect(ids(sequentialTabStops(r, at(el("lead").firstChild as Text, 2), true))[0]).toBe("a");
      expect(ids(sequentialTabStops(r, at(el("host"), 1)))[0]).toBe("c");
    });

    it("enters at the first or last stop from a position outside the root", () => {
      const r = root('<button id="a">A</button><button id="b">B</button>');
      const trailer = document.createElement("p");
      document.body.append(trailer);
      expect(ids(sequentialTabStops(r, at(trailer, 0)))).toEqual(["a", "b"]);

      expect(
        ids(sequentialTabStops(r, at(document.body, document.body.childNodes.length))),
      ).toEqual(["a", "b"]);
      expect(ids(sequentialTabStops(r, at(document.documentElement, 0), true))).toEqual(["b", "a"]);
    });

    it("enters at the first or last stop from a position at an end of the root", () => {
      const r = root('<button id="a">A</button><button id="b">B</button>');

      expect(ids(sequentialTabStops(r, at(r, 0)))).toEqual(["a", "b"]);
      expect(ids(sequentialTabStops(r, at(r, 0), true))).toEqual(["b", "a"]);
      expect(ids(sequentialTabStops(r, at(r, 2)))).toEqual(["a", "b"]);
      expect(ids(sequentialTabStops(r, at(r, 2), true))).toEqual(["b", "a"]);
    });
  });

  it("leaves an excluded scope backward from a non-stop before its first stop", () => {
    const r = root(
      '<button id="before">Before</button><div id="host" tabindex="-1"></div><button id="after">After</button>',
    );
    const shadow = el("host").attachShadow({ mode: "open" });
    shadow.innerHTML = '<h2 tabindex="-1" id="start">Start</h2><button id="inner">Inner</button>';

    expect(ids(sequentialTabStops(r, shadow.getElementById("start"), true))).toEqual([
      "before",
      "after",
    ]);
  });

  it("enters an excluded host's local tabindex order and keeps its radio-group stop", () => {
    const r = root(
      '<button id="before">Before</button><div id="host" tabindex="-1"></div>' +
        '<button id="after">After</button>',
    );
    const shadow = el("host").attachShadow({ mode: "open" });
    shadow.innerHTML =
      '<button id="zero">Zero</button><button id="positive" tabindex="1">Positive</button>' +
      '<input type="radio" name="g" id="radio1"><input type="radio" name="g" id="radio2">';

    expect(ids(sequentialTabStops(r, el("host")))).toEqual([
      "positive",
      "zero",
      "radio1",
      "after",
      "before",
    ]);
    expect(ids(sequentialTabStops(r, shadow.getElementById("zero")))).toEqual([
      "radio1",
      "after",
      "before",
    ]);
    expect(ids(sequentialTabStops(r, shadow.getElementById("radio2"), true))).toEqual([
      "zero",
      "positive",
      "before",
      "after",
    ]);
  });

  for (const owner of ["host", "slot", "fallback"]) {
    it(`keeps the original root's radio group while exiting an excluded ${owner}`, () => {
      const r = root(
        '<button id="before">Before</button><div id="host"></div><button id="after">After</button>',
      );
      const host = el("host");
      const shadow = host.attachShadow({ mode: "open" });
      const children =
        '<button id="inside-button">Inside</button><input type="radio" name="g" id="inside-radio">';
      const outside = '<input type="radio" name="g" id="outside-radio" checked>';
      if (owner === "fallback") {
        shadow.innerHTML = `<slot tabindex="-1">${children}</slot>${outside}`;
      } else {
        host.innerHTML = children;
        host.insertAdjacentHTML("afterend", outside);
        shadow.innerHTML = owner === "slot" ? '<slot tabindex="-1"></slot>' : "<slot></slot>";
        if (owner === "host") host.tabIndex = -1;
        // happy-dom does not report assignedSlot; these children are assigned to this slot.
        for (const child of host.children) {
          Object.defineProperty(child, "assignedSlot", { value: shadow.querySelector("slot") });
        }
      }
      const start =
        owner === "fallback" ? shadow.getElementById("inside-button") : el("inside-button");

      expect(ids(sequentialTabStops(r, start))).toEqual(["outside-radio", "after", "before"]);
      expect(ids(sequentialTabStops(r, start, true))).toEqual(["before", "after", "outside-radio"]);
    });
  }

  it("moves backward from an element outside the order to the nearest stop before it", () => {
    const r = root(
      '<button id="a">A</button><button id="b">B</button>' +
        '<div id="h" tabindex="-1">H</div><button id="c">C</button>',
    );

    expect(ids(sequentialTabStops(r, el("h"), true))).toEqual(["b", "a", "c"]);
  });

  it("counts radios of the same name in another tree as another group", () => {
    const r = root(`${radio("grp", "light1")}${radio("grp", "light2")}<div id="host"></div>`);
    el("host").attachShadow({ mode: "open" }).innerHTML =
      '<input type="radio" name="grp" id="inner1" checked>' +
      '<input type="radio" name="grp" id="inner2">';

    expect(ids(sequentialTabStops(r))).toEqual(["light1", "inner1"]);
  });

  describe("stops the order adds to the shared Tab stops", () => {
    const XLINK = "http://www.w3.org/1999/xlink";

    it("stops on an SVG link with href or xlink:href, and not on one without", () => {
      const r = root(`
        <svg><a id="svg-href" href="#x"><text>href</text></a></svg>
        <svg><a id="svg-xlink"><text>xlink</text></a></svg>
        <svg><a id="svg-none"><text>none</text></a></svg>
        <svg><a id="svg-negative" href="#x" tabindex="-1"><text>negative</text></a></svg>`);
      el("svg-xlink").setAttributeNS(XLINK, "xlink:href", "#x");

      expect(ids(sequentialTabStops(r))).toEqual(["svg-href", "svg-xlink"]);
      expect(withinTimeLimit(() => isTabStop(el("svg-href")))).toBe(false);
      expect(tabStopsWithin(r).map((element) => element.id)).toEqual([]);
    });

    it("leaves out an SVG link that is part of editable content", () => {
      const r = root(`
        <div id="editor" contenteditable="true">
          <svg><a id="svg-editable" href="#x"><text>editable</text></a></svg>
          <span contenteditable="false"><svg><a id="svg-island" href="#x"><text>island</text></a></svg></span>
        </div>`);

      expect(ids(sequentialTabStops(r))).toEqual(["editor", "svg-island"]);
    });

    it("leaves out an SVG link that cannot take focus or is not rendered", () => {
      const r = root(`
        <div inert><svg><a id="svg-inert" href="#x"><text>inert</text></a></svg></div>
        <svg style="display:none"><a id="svg-hidden" href="#x"><text>hidden</text></a></svg>
        <button id="after">After</button>`);

      expect(ids(sequentialTabStops(r))).toEqual(["after"]);
    });

    it("stops on an image-map area only while an image that uses its map is rendered", () => {
      const r = root(`
        <map name="shown"><area id="area-shown" href="#a" alt="shown"><area id="area-bare" alt="bare"><area id="area-tabbable" tabindex="0" alt="tabbable"></map>
        <img usemap="#shown" alt="shown">
        <map name="hidden"><area id="area-hidden" href="#b" alt="hidden"></map>
        <img usemap="#hidden" alt="hidden" style="display:none">
        <map name="unused"><area id="area-unused" href="#c" alt="unused"></map>
        <map id="by-id"><area id="area-by-id" href="#d" alt="by id"></map>
        <img usemap="#by-id" alt="by id">
        <map><area id="area-nameless" href="#e" alt="nameless"></map>
        <map name="negative"><area id="area-negative" href="#f" tabindex="-1" alt="negative"></map>
        <img usemap="#negative" alt="negative">
        <area id="area-mapless" href="#g" alt="mapless">`);

      expect(ids(sequentialTabStops(r))).toEqual(["area-shown", "area-tabbable", "area-by-id"]);
    });

    it("leaves out the added stops that are out of the order, cannot take focus, or are editing content", () => {
      const r = root(`
        <svg>
          <a id="svg-negative" href="#s" tabindex="-1"><text>negative</text></a>
          <use id="svg-use" href="#s"></use>
          <image id="svg-image" href="image.png"></image>
        </svg>
        <div inert><svg><a id="svg-inert" href="#s"><text>inert</text></a></svg></div>
        <div inert><map name="inert-map"><area id="area-inert" href="#x" alt="inert"></map></div>
        <img usemap="#inert-map" alt="inert">
        <div inert><object id="object-inert" data="doc.html" aria-label="inert"></object></div>
        <div id="host" contenteditable="true">
          <map name="edit-map"><area id="area-editable" href="#y" alt="editable"></map>
        </div>
        <img usemap="#edit-map" alt="editable">`);
      Object.defineProperty(el("object-inert"), "contentWindow", { value: { closed: false } });

      expect(ids(sequentialTabStops(r))).toEqual(["host"]);
    });

    it("moves from a non-stop element past an added stop that a negative tabindex takes out", () => {
      const r = root(`
        <button id="a">a</button>
        <h2 id="heading" tabindex="-1">heading</h2>
        <svg><a id="svg-negative" href="#s" tabindex="-1"><text>negative</text></a></svg>
        <button id="b">b</button>
        <button id="c">c</button>`);

      expect(ids(sequentialTabStops(r, el("heading")))).toEqual(["b", "c", "a"]);
    });

    it("stops on an object that holds a nested document, like an iframe", () => {
      const r = root(`
        <object id="object-document" data="doc.html" aria-label="document"></object>
        <object id="object-image" data="image.gif" aria-label="image"></object>
        <object id="object-negative" data="doc.html" tabindex="-1" aria-label="negative"></object>`);
      const nested = { closed: false };
      Object.defineProperty(el("object-document"), "contentWindow", { value: nested });
      Object.defineProperty(el("object-image"), "contentWindow", { value: null });
      Object.defineProperty(el("object-negative"), "contentWindow", { value: nested });

      expect(ids(sequentialTabStops(r))).toEqual(["object-document"]);
    });

    it("leaves out a details element without a summary, whose generated summary script cannot focus", () => {
      const r = root('<details id="bare"><p>Body</p></details><button id="after">After</button>');

      expect(ids(sequentialTabStops(r))).toEqual(["after"]);
    });
  });
});

describe("isUncheckedRadioInCheckedGroup", () => {
  const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
  const radio = (name: string, id: string, extra = "") =>
    `<input type="radio" name="${name}" id="${id}" ${extra}>`;

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("answers yes for an unchecked radio whose group has a checked radio before or after it", () => {
    document.body.innerHTML =
      `${radio("g", "g1", "checked")}${radio("g", "g2")}` +
      `${radio("h", "h1")}<div>${radio("h", "h2", "checked")}</div>`;

    expect(isUncheckedRadioInCheckedGroup(el("g2"))).toBe(true);
    expect(isUncheckedRadioInCheckedGroup(el("h1"))).toBe(true);
  });

  it("answers no for the checked radio itself and for a group with nothing checked", () => {
    document.body.innerHTML = `${radio("g", "g1", "checked")}${radio("u", "u1")}${radio("u", "u2")}`;

    expect(isUncheckedRadioInCheckedGroup(el("g1"))).toBe(false);
    expect(isUncheckedRadioInCheckedGroup(el("u1"))).toBe(false);
    expect(isUncheckedRadioInCheckedGroup(el("u2"))).toBe(false);
  });

  it.each([
    ["disabled", "disabled"],
    ["hidden", "hidden"],
    ["inert", "inert"],
    ["taken out of the order", 'tabindex="-1"'],
  ])("does not count a checked radio that is %s", (_name, extra) => {
    document.body.innerHTML = `${radio("g", "g1", `checked ${extra}`)}${radio("g", "g2")}`;

    expect(isUncheckedRadioInCheckedGroup(el("g2"))).toBe(false);
  });

  it("answers no for anything that is not a radio, even when it shares a checked radio's name", () => {
    document.body.innerHTML =
      `${radio("g", "g1", "checked")}<button id="button" name="g">B</button>` +
      '<input type="checkbox" name="g" id="box"><input name="g" id="text">';

    expect(isUncheckedRadioInCheckedGroup(el("button"))).toBe(false);
    expect(isUncheckedRadioInCheckedGroup(el("box"))).toBe(false);
    expect(isUncheckedRadioInCheckedGroup(el("text"))).toBe(false);
  });

  it("does not count a checked checkbox of the same name as the group's checked radio", () => {
    document.body.innerHTML = `<input type="checkbox" name="g" id="box" checked>${radio("g", "g1")}`;

    expect(isUncheckedRadioInCheckedGroup(el("g1"))).toBe(false);
  });

  it("reads the group by name, form owner and tree", () => {
    document.body.innerHTML =
      `${radio("other", "o1", "checked")}${radio("g", "g1")}` +
      `<input type="radio" id="nameless1" checked><input type="radio" id="nameless2">` +
      `<form id="f">${radio("g", "f1", "checked")}</form>` +
      `<input type="radio" name="g" id="owned" form="f">` +
      `<form>${radio("g", "f2")}</form><div id="host"></div>`;
    const shadow = el("host").attachShadow({ mode: "open" });
    shadow.innerHTML = radio("g", "inner1", "checked") + radio("g", "inner2");

    expect(isUncheckedRadioInCheckedGroup(el("g1"))).toBe(false);
    expect(isUncheckedRadioInCheckedGroup(el("nameless2"))).toBe(false);
    expect(isUncheckedRadioInCheckedGroup(el("owned"))).toBe(true);
    expect(isUncheckedRadioInCheckedGroup(el("f2"))).toBe(false);
    expect(isUncheckedRadioInCheckedGroup(shadow.getElementById("inner2") as HTMLElement)).toBe(
      true,
    );
  });
});

describe("deepActiveElement", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("returns the focused element", () => {
    document.body.innerHTML = '<button id="a">A</button>';
    (document.getElementById("a") as HTMLElement).focus();

    expect(withinTimeLimit(() => deepActiveElement(document))?.id).toBe("a");
  });

  it("looks through nested open shadow roots", () => {
    document.body.innerHTML = '<div id="outer"></div>';
    const outer = (document.getElementById("outer") as HTMLElement).attachShadow({ mode: "open" });
    outer.innerHTML = '<div id="inner"></div>';
    const inner = (outer.getElementById("inner") as HTMLElement).attachShadow({ mode: "open" });
    inner.innerHTML = '<button id="deep">Deep</button>';
    (inner.getElementById("deep") as HTMLElement).focus();

    expect(withinTimeLimit(() => deepActiveElement(document))?.id).toBe("deep");
  });

  it("stops at a closed shadow host", () => {
    document.body.innerHTML = '<div id="host"></div>';
    const host = document.getElementById("host") as HTMLElement;
    const closed = host.attachShadow({ mode: "closed" });
    closed.innerHTML = "<button>Inside</button>";
    (closed.querySelector("button") as HTMLElement).focus();

    expect(withinTimeLimit(() => deepActiveElement(document))).toBe(host);
  });
});

/**
 * The flat tree the focus checks walk: a slotted element's parent is its slot, a shadow
 * root's child's parent is the host, and a host's children are its open shadow root's.
 * happy-dom does not implement `assignedSlot`, so the slotted cases set the slot the engine
 * reports on the element.
 */
describe("flat tree", () => {
  const el = (selector: string) => document.querySelector<HTMLElement>(selector) as HTMLElement;
  /** A host holding a slotted button, with an open shadow root around the slot. */
  const slotted = (): { host: HTMLElement; shadow: ShadowRoot; slot: HTMLSlotElement } => {
    document.body.innerHTML = '<div id="host"><button id="slotted">Slotted</button></div>';
    const host = el("#host");
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = '<section id="frame"><slot></slot></section><p id="aside">Aside</p>';
    const slot = shadow.querySelector("slot") as HTMLSlotElement;
    Object.defineProperty(el("#slotted"), "assignedSlot", { value: slot, configurable: true });
    return { host, shadow, slot };
  };

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("climbs from a slotted element to its slot, from a shadow root's child to the host, and stops at the top", () => {
    const { host, shadow, slot } = slotted();
    const frame = shadow.querySelector("#frame") as HTMLElement;

    expect(flatTreeParent(el("#slotted"))).toBe(slot);
    expect(flatTreeParent(slot)).toBe(frame);
    expect(flatTreeParent(frame)).toBe(host);
    expect(flatTreeParent(host)).toBe(document.body);
    expect(flatTreeParent(document.documentElement)).toBeNull();
    const detached = document.createDocumentFragment();
    detached.append(document.createElement("div"));
    expect(flatTreeParent(detached.firstElementChild as Element)).toBeNull();
  });

  it("identifies the actual slot when a child is assigned to the second slot", () => {
    document.body.innerHTML = '<div id="host"><button slot="second">Light</button></div>';
    const host = el("#host");
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = '<slot name="first"></slot><slot name="second"></slot>';

    expect(elementHoldingPosition(host, 0)).toBe(shadow.querySelector('slot[name="second"]'));
  });

  it("leaves an element the engine assigns to no slot of an open shadow root outside the flat tree", () => {
    document.body.innerHTML =
      '<div id="host"><span id="light"><b id="inner">Light</b></span></div>';
    el("#host").attachShadow({ mode: "open" }).innerHTML = "<p>Shadow</p>";
    // happy-dom does not implement `assignedSlot`; this is what the engine reports.
    Object.defineProperty(el("#light"), "assignedSlot", { value: null, configurable: true });
    expect(flatTreeParent(el("#light"))).toBeNull();
    expect(flatTreeParent(el("#inner"))).toBe(el("#light"));
    expect(flatTreeContains(el("#host"), el("#inner"))).toBe(false);
    expect(flatTreeContains(document.body, el("#light"))).toBe(false);
    expect(closestInFlatTree(el("#inner"), "body")).toBeNull();
  });

  it("climbs from a closed shadow host's child, whose slot the engine does not report, to the host", () => {
    document.body.innerHTML = '<div id="host"><span id="light">Light</span></div>';
    el("#host").attachShadow({ mode: "closed" }).innerHTML = "<slot></slot>";
    Object.defineProperty(el("#light"), "assignedSlot", { value: null, configurable: true });
    expect(flatTreeParent(el("#light"))).toBe(el("#host"));
  });

  it("holds an element inside itself, through a slot and through a host, and nothing else", () => {
    const { host, shadow } = slotted();
    const frame = shadow.querySelector("#frame") as HTMLElement;

    expect(flatTreeContains(frame, el("#slotted"))).toBe(true);
    expect(flatTreeContains(document.body, shadow.querySelector("#aside"))).toBe(true);
    expect(flatTreeContains(host, host)).toBe(true);
    expect(flatTreeContains(shadow.querySelector("#aside") as Element, el("#slotted"))).toBe(false);
    expect(flatTreeContains(host, null)).toBe(false);
  });

  it("finds the nearest match from the element itself up through its slot and host", () => {
    const { host, shadow } = slotted();
    host.setAttribute("data-mark", "host");
    (shadow.querySelector("#frame") as HTMLElement).setAttribute("data-mark", "frame");

    expect(closestInFlatTree(el("#slotted"), "[data-mark]")?.id).toBe("frame");
    expect(closestInFlatTree(shadow.querySelector("#aside") as Element, "[data-mark]")).toBe(host);
    expect(closestInFlatTree(el("#slotted"), "button")).toBe(el("#slotted"));
    expect(closestInFlatTree(el("#slotted"), "[inert]")).toBeNull();
  });

  it("lists a host's open shadow root children, a slot's assigned elements or its fallback, and an element's children", () => {
    const { host, shadow, slot } = slotted();

    expect(flatTreeChildren(host).map((child) => child.id)).toEqual(["frame", "aside"]);
    expect(flatTreeChildren(slot)).toEqual([el("#slotted")]);
    const empty = document.createElement("slot");
    empty.name = "none";
    empty.innerHTML = '<i id="fallback">Fallback</i>';
    shadow.append(empty);
    expect(flatTreeChildren(empty).map((child) => child.id)).toEqual(["fallback"]);
    expect(flatTreeChildren(shadow.querySelector("#frame") as Element)).toEqual([slot]);
  });

  it("lists a closed shadow host's own children", () => {
    document.body.innerHTML = '<div id="host"><span id="light">Light</span></div>';
    el("#host").attachShadow({ mode: "closed" }).innerHTML = "<p>Shadow</p>";
    expect(flatTreeChildren(el("#host"))).toEqual([el("#light")]);
  });
});
