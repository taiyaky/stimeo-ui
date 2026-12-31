import type { ControllerConstructor } from "@hotwired/stimulus";
import { describe, expect, it } from "vitest";
import { ColorPickerController } from "../../src/controllers/color_picker_controller";
import { NumberInputController } from "../../src/controllers/number_input_controller";
import { cleanUpMorphPage, events, listen, refresh, start } from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { composeDraft } from "../helpers/ime";
import { recordListeners } from "../helpers/listeners";
import { asTrusted } from "../helpers/removal_reports";
import { tick } from "../helpers/timing";

/**
 * A text that a component takes in with a `change`, once the component has moved with it. WebKit
 * forgets by the move that the text is new, and reports no `change` as the user leaves the input.
 */

cleanUpMorphPage();

interface Case {
  readonly name: string;
  readonly controller: ControllerConstructor;
  readonly inside: string;
  readonly text: string;
  /** What the component reports of the text once it takes it in. */
  readonly change: string;
}
const cases: readonly Case[] = [
  {
    name: "color-picker",
    controller: ColorPickerController,
    inside: `<input id="typed" data-stimeo--color-picker-target="hex"
      data-action="change->stimeo--color-picker#onHexInput">
      <input id="field" type="hidden" name="color" data-stimeo--color-picker-target="field">`,
    text: "#00ff00",
    change: 'change {"value":"#00ff00","rgba":{"r":0,"g":255,"b":0,"a":1}}',
  },
  {
    name: "number-input",
    controller: NumberInputController,
    inside: `<input id="typed" type="number" value="1" data-stimeo--number-input-target="input"
      data-action="change->stimeo--number-input#onInput">`,
    text: "9",
    change: 'change {"value":9}',
  },
];

describe("a number that the user left unconfirmed", () => {
  const page = (place: string, value: string) => `<${place}>
    <div id="host" data-controller="stimeo--number-input"><input id="typed" type="number"
      value="${value}" data-stimeo--number-input-target="input"><button id="inside">Inside</button>
    </div></${place}><button id="after">After</button>`;
  const input = () => query<HTMLInputElement>("#typed");
  const type = () => {
    input().focus();
    input().value = "9";
    input().dispatchEvent(new InputEvent("input", { bubbles: true }));
  };

  it("is the server's as the component moves", async () => {
    const seen: string[] = [];
    for (const to of [null, "after", "inside"]) {
      await start(page("section", "1"), { "number-input": NumberInputController });
      type();
      if (to) byId(to).focus();
      else input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await refresh(page("article", "2"));
      seen.push(input().value);
    }
    expect(seen).toEqual(["9", "2", "2"]);
  });

  it("is being typed again once Turbo gives the focus back that the page took", async () => {
    await start(page("section", "1"), { "number-input": NumberInputController });
    input().focus();
    const leave = () => input().blur();
    document.addEventListener("turbo:morph-element", leave, { once: true });
    byId("host").dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    asTrusted(["focusin"], () => input().focus());
    await tick();
    type();
    await refresh(page("article", "2"));
    expect(input().value).toBe("9");
  });
});

it("a color picker that is gone listens no longer to the input that moved with its text", async () => {
  const page = (place: string) => `<${place}><div id="host" data-controller="stimeo--color-picker">
    <input id="typed" data-stimeo--color-picker-target="hex"></div></${place}>`;
  await start(page("section"), { "color-picker": ColorPickerController });
  const input = query<HTMLInputElement>("#typed");
  input.focus();
  input.value = "#0f0";
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  const ledger = recordListeners();
  await refresh(page("article"));
  expect(ledger.live(input)).toHaveLength(1);
  byId("host").setAttribute("data-controller", "");
  await tick();
  expect(ledger.live(input)).toEqual([]);
});

describe.each(cases)("a text that $name has not taken in", (each) => {
  const { name, controller, inside, text, change } = each;
  const host = `<div id="host" data-controller="stimeo--${name}">${inside}</div>`;
  const page = (place: string) => `<${place}>${host}</${place}><button id="after">After</button>`;
  const input = () => query<HTMLInputElement>("#typed");
  const type = (value: string) => {
    input().focus();
    input().value = value;
    input().dispatchEvent(new InputEvent("input", { bubbles: true }));
  };
  const begin = async () => {
    await start(page("section"), { [name]: controller });
    listen(`stimeo--${name}:change`, `stimeo--${name}:reconcile`);
    type(text);
  };
  const move = async () => {
    const focused = input();
    await refresh(page("article"));
    expect(input()).toBe(focused);
    expect(document.activeElement).toBe(focused);
    expect(input().value).toBe(text);
    expect(events).toEqual([]);
  };
  const leave = async () => {
    byId("after").focus();
    await tick();
  };

  it("is taken in once as the user leaves it, though no `change` is reported", async () => {
    await begin();
    await move();
    await leave();
    expect(events).toEqual([change]);
    input().focus();
    await leave();
    expect(events).toEqual([change]);
  });

  it("is taken in once where a `change` is reported", async () => {
    await begin();
    await move();
    input().dispatchEvent(new Event("change", { bubbles: true }));
    await leave();
    expect(events).toEqual([change]);
  });

  it("waits as the window loses the focus, which the input keeps", async () => {
    await begin();
    await move();
    input().dispatchEvent(new FocusEvent("blur"));
    input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(events).toEqual([]);
    await leave();
    expect(events).toEqual([change]);
  });

  it("is taken in once where the input alone moved, inside the component", async () => {
    await begin();
    await refresh(page("section").replace(inside, `<p>${inside}</p>`));
    expect(input().parentElement?.localName).toBe("p");
    expect(input().value).toBe(text);
    await leave();
    expect(events).toEqual([change]);
  });

  // The engine ends the conversion with the move, without a `compositionend`.
  it.each([
    ["the component", () => page("article")],
    ["the input alone", () => page("section").replace(inside, `<p>${inside}</p>`)],
  ])("is taken in once where %s moved in the middle of a conversion", async (_, next) => {
    await start(page("section"), { [name]: controller });
    listen(`stimeo--${name}:change`, `stimeo--${name}:reconcile`);
    const container = input().parentElement?.parentElement;
    input().focus();
    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    composeDraft(input(), text);
    await refresh(next());
    expect(input().parentElement?.parentElement).not.toBe(container);
    expect(input().value).toBe(text);
    expect(events).toEqual([]);
    await leave();
    expect(events).toEqual([change]);
  });

  it("is left to the `change` where nothing moved", async () => {
    await begin();
    await leave();
    expect(events).toEqual([]);
  });
});
