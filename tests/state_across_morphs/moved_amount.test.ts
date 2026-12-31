import { describe, expect, it } from "vitest";
import { CurrencyInputController } from "../../src/controllers/currency_input_controller";
import { cleanUpMorphPage, events, listen, refresh, start } from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { tick } from "../helpers/timing";

/**
 * The amount of a currency input the user is in, as the component moves on the page. What the user
 * types is taken in with every key, so a morph shows the server's amount again, as in place.
 */

cleanUpMorphPage();

const target = (name: string) => `data-stimeo--currency-input-target="${name}"`;
const page = (place: string, value: string) => `<${place} lang="en">
  <div id="host" data-controller="stimeo--currency-input">
    <input id="typed" value="${value}" ${target("display")}
      data-action="input->stimeo--currency-input#onInput blur->stimeo--currency-input#format">
    <input id="field" type="hidden" name="price" ${target("field")}>
    <span id="spoken" ${target("srValue")}></span></div></${place}>
  <button id="after">After</button>`;
const input = () => query<HTMLInputElement>("#typed");
const shown = () => [input().value, query<HTMLInputElement>("#field").value];
const begin = async () => {
  await start(page("section", "2.00"), { "currency-input": CurrencyInputController });
  listen("stimeo--currency-input:change", "stimeo--currency-input:reconcile");
  input().focus();
  input().value = "12.345";
  input().dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  expect(events.splice(0)).toEqual(['change {"value":12.345,"formatted":"12.345"}']);
};

describe("an amount being typed into a currency input", () => {
  it.each([
    ["in place", "section"],
    ["as it moves", "article"],
  ])("goes back to the server's with a morph %s", async (_, place) => {
    await begin();
    await refresh(page(place, "3.00"));
    expect(document.activeElement).toBe(input());
    expect(shown()).toEqual(["3.00", "3"]);
    expect(byId("spoken").textContent).toBe("3.00");
    expect(events.splice(0)).toEqual(['reconcile {"value":3,"formatted":"3.00"}']);
    byId("after").focus();
    await tick();
    expect(shown()).toEqual(["3.00", "3"]);
    expect(events).toEqual([]);
  });

  it("goes on as a script moves the component, and is rounded as the user leaves", async () => {
    await begin();
    const host = byId("host");
    query("main").append(host);
    input().focus();
    await tick();
    expect(shown()).toEqual(["12.345", "12.345"]);
    expect(events).toEqual([]);
    byId("after").focus();
    await tick();
    expect(shown()).toEqual(["12.35", "12.35"]);
    expect(events).toEqual(['change {"value":12.35,"formatted":"12.35"}']);
  });

  it("goes on in the language of the place that a script moves the component to", async () => {
    await begin();
    const host = byId("host");
    query("main").insertAdjacentHTML("beforeend", '<article lang="de"></article>');
    query("article").append(host);
    input().focus();
    await tick();
    expect(shown()).toEqual(["12,345", "12.345"]);
    input().value = "12,3456";
    input().dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    expect(shown()).toEqual(["12,3456", "12.3456"]);
  });
});
