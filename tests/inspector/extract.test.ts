import { describe, expect, it } from "vitest";
import {
  actionDescriptors,
  actionIdentifiers,
  controllerIdentifiers,
  dasherize,
  decodeCharacterReferences,
  isStimeoDataAttr,
  parseTargetAttr,
  parseValueAttr,
} from "../../src/inspector/extract";

/** Tests for the namespace-scoped attribute decoders. */
describe("extract helpers", () => {
  it("dasherizes camelCase value names like Stimulus", () => {
    expect(dasherize("rootMargin")).toBe("root-margin");
    expect(dasherize("selectionFollowsFocus")).toBe("selection-follows-focus");
    expect(dasherize("length")).toBe("length");
  });

  it("extracts only stimeo-- controller identifiers", () => {
    expect(controllerIdentifiers("stimeo--menu other--thing stimeo--otp")).toEqual([
      "stimeo--menu",
      "stimeo--otp",
    ]);
    expect(controllerIdentifiers("my-own-controller")).toEqual([]);
  });

  it("collapses duplicate identifiers, preserving first-seen order", () => {
    expect(controllerIdentifiers("stimeo--tabs stimeo--tabs stimeo--menu")).toEqual([
      "stimeo--tabs",
      "stimeo--menu",
    ]);
  });

  it("parses target attribute identifiers, including hyphenated ones", () => {
    expect(parseTargetAttr("data-stimeo--menu-target")).toBe("stimeo--menu");
    expect(parseTargetAttr("data-stimeo--command-palette-target")).toBe("stimeo--command-palette");
    expect(parseTargetAttr("data-other-target")).toBeNull();
    expect(parseTargetAttr("data-stimeo--menu-length-value")).toBeNull();
  });

  it("resolves value attributes against known identifiers (longest match)", () => {
    const known = ["stimeo--otp", "stimeo--command-palette", "stimeo--scrollspy"];
    expect(parseValueAttr("data-stimeo--otp-length-value", known)).toEqual({
      identifier: "stimeo--otp",
      valueToken: "length",
    });
    expect(parseValueAttr("data-stimeo--scrollspy-root-margin-value", known)).toEqual({
      identifier: "stimeo--scrollspy",
      valueToken: "root-margin",
    });
    expect(parseValueAttr("data-stimeo--command-palette-hotkey-value", known)).toEqual({
      identifier: "stimeo--command-palette",
      valueToken: "hotkey",
    });
  });

  it("returns a null identifier for unknown value-attribute controllers", () => {
    const parsed = parseValueAttr("data-stimeo--menoo-length-value", ["stimeo--menu"]);
    expect(parsed?.identifier).toBeNull();
  });

  it("splits an unknown identifier at the first segment after the prefix", () => {
    const known = ["stimeo--menu"];
    expect(parseValueAttr("data-stimeo--menoo-open-now-value", known)).toEqual({
      identifier: null,
      valueToken: "open-now",
    });
    // With no segment left for a value name, the guessed identifier stands in.
    expect(parseValueAttr("data-stimeo--menoo-value", known)?.valueToken).toBe("stimeo--menoo");
    expect(parseValueAttr("data-stimeo--menoo--value", known)?.valueToken).toBe("stimeo--menoo");
  });

  it("returns null for non-value attributes", () => {
    expect(parseValueAttr("data-stimeo--menu-target", ["stimeo--menu"])).toBeNull();
  });

  it("extracts stimeo identifiers from data-action descriptors", () => {
    expect(
      actionIdentifiers("click->stimeo--menu#toggle keydown->stimeo--menu#onItemKeydown"),
    ).toEqual(["stimeo--menu", "stimeo--menu"]);
    // Default-event form and non-stimeo controllers.
    expect(actionIdentifiers("stimeo--otp#onInput resize@window->other#x")).toEqual([
      "stimeo--otp",
    ]);
  });

  it("decodes stimeo data-action descriptors into identifier + method + event", () => {
    // The offsets locate each name inside the attribute value, which is what a fix
    // range needs: searching the value for the name alone can land inside another
    // descriptor that contains it. `eventStart` is the descriptor's own start,
    // which is where the event is spelled when one is written.
    expect(
      actionDescriptors("click->stimeo--menu#toggle keydown->stimeo--menu#onItemKeydown"),
    ).toEqual([
      {
        identifier: "stimeo--menu",
        identifierStart: 7,
        method: "toggle",
        methodStart: 20,
        eventType: "click",
        eventStart: 0,
        global: false,
        self: false,
      },
      {
        identifier: "stimeo--menu",
        identifierStart: 36,
        method: "onItemKeydown",
        methodStart: 49,
        eventType: "keydown",
        eventStart: 27,
        global: false,
        self: false,
      },
    ]);
    // Default-event form, non-stimeo controllers skipped, options stripped.
    expect(actionDescriptors("stimeo--otp#onInput resize@window->other#x")).toEqual([
      {
        identifier: "stimeo--otp",
        identifierStart: 0,
        method: "onInput",
        methodStart: 12,
        eventType: "",
        eventStart: 0,
        global: false,
        self: false,
      },
    ]);
    expect(actionDescriptors("click->stimeo--dialog#close:prevent")).toEqual([
      {
        identifier: "stimeo--dialog",
        identifierStart: 7,
        method: "close",
        methodStart: 22,
        eventType: "click",
        eventStart: 0,
        global: false,
        self: false,
      },
    ]);
    // A global scope names the same event type as its element-bound spelling.
    expect(actionDescriptors("keydown@window->stimeo--dialog#close")).toEqual([
      {
        identifier: "stimeo--dialog",
        identifierStart: 16,
        method: "close",
        methodStart: 31,
        eventType: "keydown",
        eventStart: 0,
        global: true,
        self: false,
      },
    ]);
  });

  it("reads the arrow as a Rails helper writes it into the page", () => {
    const value = "keydown@window-&gt;stimeo--dialog#close";
    const [descriptor] = actionDescriptors(value);
    expect(descriptor).toMatchObject({
      identifier: "stimeo--dialog",
      method: "close",
      eventType: "keydown",
      global: true,
    });
    expect(value.slice(descriptor?.identifierStart)).toBe("stimeo--dialog#close");
  });

  it("tells where a descriptor listens and whether it takes its own events alone", () => {
    const on = (descriptor: string) => {
      const [found] = actionDescriptors(descriptor);
      return [found?.eventType, found?.global, found?.self];
    };

    expect(on("click->stimeo--dialog#close")).toEqual(["click", false, false]);
    expect(on("click@window->stimeo--dialog#close")).toEqual(["click", true, false]);
    expect(on("click@document->stimeo--dialog#close:self")).toEqual(["click", true, true]);
    expect(on("click->stimeo--dialog#close:prevent:self:stop")).toEqual(["click", false, true]);
    // `:!self` turns the option off, and a longer name is another option.
    expect(on("click->stimeo--dialog#close:!self")).toEqual(["click", false, false]);
    expect(on("click->stimeo--dialog#close:selfish")).toEqual(["click", false, false]);
    expect(on("click->stimeo--dialog#self")).toEqual(["click", false, false]);
  });

  it("resolves an omitted event from the host element, as Stimulus does", () => {
    // Stimulus fills the event in from the element when the descriptor leaves it
    // out, so a reader that skips that step sees a different binding than the
    // browser does.
    const on = (tag: string, inputType?: string) =>
      actionDescriptors("stimeo--otp#onInput", { tag, inputType })[0]?.eventType;

    expect(on("a")).toBe("click");
    expect(on("button")).toBe("click");
    expect(on("form")).toBe("submit");
    expect(on("details")).toBe("toggle");
    expect(on("select")).toBe("change");
    expect(on("textarea")).toBe("input");
    expect(on("input")).toBe("input");
    expect(on("input", "submit")).toBe("click");
    // A `type` that is not `submit` keeps the ordinary input default.
    expect(on("input", "checkbox")).toBe("input");
  });

  it("leaves the event empty for an element with no default of its own", () => {
    // Stimulus refuses to bind these, so the reader must not invent an event.
    for (const tag of ["li", "div", "span", "td"]) {
      expect(actionDescriptors("stimeo--menu#activate", { tag })[0]?.eventType).toBe("");
    }
  });

  it("keeps an explicit event whatever the host element is", () => {
    expect(actionDescriptors("keydown->stimeo--menu#activate", { tag: "form" })[0]?.eventType).toBe(
      "keydown",
    );
  });

  it("skips a token that names no method", () => {
    // Without `#` a token is no descriptor, so no part of it names a controller.
    expect(actionDescriptors("click->stimeo--menu stimeo--menu")).toEqual([]);
    expect(actionIdentifiers("click->stimeo--menu click->stimeo--otp#onInput")).toEqual([
      "stimeo--otp",
    ]);
  });

  it("leaves the event empty when no host element is given", () => {
    // The identifier-only reader has no element to ask.
    expect(actionDescriptors("stimeo--otp#onInput")[0]?.eventType).toBe("");
  });

  it.each([
    ["&quot;&apos;&lt;&gt;&amp;", "\"'<>&"],
    ["&#34;&#x22;&#X1f600;&#1114111;", '""\u{1F600}\u{10FFFF}'],
    // Text escaped twice is escaped once after a single reading.
    ["&amp;quot;", "&quot;"],
    // No character has these numbers.
    ["&#0;&#x110000;", "\uFFFD\uFFFD"],
    ["&nbsp;&constructor;&quot &; a&b", "&nbsp;&constructor;&quot &; a&b"],
  ])("reads the attribute text %s as %s", (written, read) => {
    expect(decodeCharacterReferences(written)).toBe(read);
  });

  it("recognizes stimeo data attributes", () => {
    expect(isStimeoDataAttr("data-stimeo--menu-target")).toBe(true);
    expect(isStimeoDataAttr("data-controller")).toBe(false);
  });
});
