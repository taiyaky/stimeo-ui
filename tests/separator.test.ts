import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SeparatorController } from "../src/controllers/separator_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { press as keyboardPress, keyEvent, typeKey } from "./helpers/keyboard";
import { captureSpeech } from "./helpers/speech";
import { captureStateEvents, type StateEventCapture } from "./helpers/state_events";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import { flushMicrotasks, tick } from "./helpers/timing";
import { morphElement } from "./helpers/turbo_morph";

/**
 * Behavioral tests for {@link SeparatorController}: the `separator` role
 * semantics for a decorative divider, plus the Window Splitter side of the
 * optional focusable/value-bearing variant — `aria-valuenow` sync and
 * arrow-key adjustment on the axis the orientation selects.
 */
describe("SeparatorController", () => {
  let application: Application;

  const start = async (markup: string) => {
    document.body.innerHTML = markup;
    application = Application.start();
    application.register("stimeo--separator", SeparatorController);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const separator = () => query("[data-controller='stimeo--separator']");
  const key = (k: string) => keyboardPress(separator(), k);

  describe("decorative", () => {
    beforeEach(async () => {
      await start(`
        <div data-controller="stimeo--separator"
             data-stimeo--separator-orientation-value="horizontal"
             data-action="keydown->stimeo--separator#onKeydown"></div>`);
    });

    it("adds role and aria-orientation", () => {
      expect(separator().getAttribute("role")).toBe("separator");
      expect(separator().getAttribute("aria-orientation")).toBe("horizontal");
    });

    it("is not focusable and ignores arrow keys", () => {
      expect(separator().hasAttribute("tabindex")).toBe(false);
      // A decorative separator cannot take focus; probe its inert handler without moving focus.
      typeKey(separator(), "ArrowUp");
      expect(separator().hasAttribute("aria-valuenow")).toBe(false);
    });

    it("has no machine-detectable a11y violations", async () => {
      await expectNoA11yViolations(document.body, { rules: { region: { enabled: false } } });
    });
  });

  describe("focusable / value-bearing", () => {
    beforeEach(async () => {
      await start(`
        <div data-controller="stimeo--separator" role="separator" tabindex="0"
             aria-label="Resize sidebar" aria-orientation="vertical"
             aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"
             data-stimeo--separator-focusable-value="true"
             data-action="keydown->stimeo--separator#onKeydown"></div>`);
    });

    it.each(
      ["Home", "End"].flatMap((key) =>
        (["altKey", "ctrlKey", "metaKey", "shiftKey"] as const).map((modifier) => ({
          key,
          modifier,
        })),
      ),
    )(
      "yields modified boundary key $modifier+$key without changing widget state",
      async ({ key, modifier }) => {
        separator().focus();
        const seen: string[] = [];
        for (const name of ["stimeo--separator:change", "stimeo--separator:reconcile"]) {
          separator().addEventListener(name, () => seen.push(name));
        }
        const before = separator().outerHTML;
        const event = keyboardPress(separator(), key, { [modifier]: true });
        expect(event.defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(separator());
        expect(separator().outerHTML).toBe(before);
        expect(separator().getAttribute("aria-valuenow")).toBe("50");
        expect(seen).toEqual([]);
      },
    );

    it("increases the value on ArrowRight (vertical orientation)", () => {
      key("ArrowRight");
      expect(separator().getAttribute("aria-valuenow")).toBe("51");
    });

    it("decreases the value on ArrowLeft", () => {
      key("ArrowLeft");
      expect(separator().getAttribute("aria-valuenow")).toBe("49");
    });

    it("ignores the cross-axis arrows for a vertical separator", () => {
      key("ArrowUp");
      expect(separator().getAttribute("aria-valuenow")).toBe("50");
    });

    it("jumps to min/max on Home/End", () => {
      key("Home");
      expect(separator().getAttribute("aria-valuenow")).toBe("0");
      key("End");
      expect(separator().getAttribute("aria-valuenow")).toBe("100");
    });

    it("clamps at the bounds", () => {
      const changes = vi.fn();
      separator().addEventListener("stimeo--separator:change", changes);
      key("Home");
      changes.mockClear();
      key("ArrowLeft");
      expect(separator().getAttribute("aria-valuenow")).toBe("0");
      expect(changes).not.toHaveBeenCalled();
    });

    it("reports nothing for a key at the upper edge", () => {
      const changes = vi.fn();
      separator().addEventListener("stimeo--separator:change", changes);
      key("End");
      expect(changes).toHaveBeenCalledOnce();
      changes.mockClear();

      key("End");
      key("ArrowRight");

      expect(separator().getAttribute("aria-valuenow")).toBe("100");
      expect(changes).not.toHaveBeenCalled();
    });

    it("dispatches a change event with the new value", () => {
      let value: number | null = null;
      separator().addEventListener("stimeo--separator:change", (event) => {
        value = (event as CustomEvent<{ value: number }>).detail.value;
      });
      key("ArrowRight");
      expect(value).toBe(51);
    });

    it("leaves a modified arrow to the browser", () => {
      // A chorded arrow is the browser's (history back/forward and the like), so
      // the separator neither consumes the key nor moves its value.
      const chord = keyEvent("ArrowRight", { altKey: true });
      keyboardPress(separator(), chord);

      expect(chord.defaultPrevented).toBe(false);
      expect(separator().getAttribute("aria-valuenow")).toBe("50");
    });

    it("prevents default on a handled key", () => {
      const event = keyEvent("ArrowRight");
      keyboardPress(separator(), event);
      expect(event.defaultPrevented).toBe(true);
    });

    it("respects a custom step", async () => {
      disconnectAndStopApplication(application);
      await start(`
        <div data-controller="stimeo--separator" role="separator" tabindex="0"
             aria-label="Resize" aria-orientation="vertical"
             aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"
             data-stimeo--separator-focusable-value="true"
             data-stimeo--separator-step-value="10"
             data-action="keydown->stimeo--separator#onKeydown"></div>`);
      key("ArrowRight");
      expect(separator().getAttribute("aria-valuenow")).toBe("60");
    });

    it("has no machine-detectable a11y violations", async () => {
      await expectNoA11yViolations(document.body, { rules: { region: { enabled: false } } });
    });

    it("announces the separator role, name, and value", async () => {
      const spoken = await captureSpeech({ container: separator(), steps: 0 });
      expect(spoken).toEqual([
        "separator, Resize sidebar, orientated vertically, max value 100, min value 0, 50",
      ]);
    });
  });

  describe("focusable / horizontal orientation", () => {
    beforeEach(async () => {
      await start(`
        <div data-controller="stimeo--separator" role="separator" tabindex="0"
             aria-label="Resize panel" aria-orientation="horizontal"
             aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"
             data-stimeo--separator-focusable-value="true"
             data-action="keydown->stimeo--separator#onKeydown"></div>`);
    });

    it("increases on ArrowUp and decreases on ArrowDown (vertical axis)", () => {
      key("ArrowUp");
      expect(separator().getAttribute("aria-valuenow")).toBe("51");
      key("ArrowDown");
      expect(separator().getAttribute("aria-valuenow")).toBe("50");
    });

    it("ignores the cross-axis arrows for a horizontal separator", () => {
      key("ArrowRight");
      expect(separator().getAttribute("aria-valuenow")).toBe("50");
    });
  });

  it("seeds default value bounds when the consumer omits them", async () => {
    await start(`
      <div data-controller="stimeo--separator" role="separator"
           aria-label="Resize" aria-orientation="vertical"
           data-stimeo--separator-focusable-value="true"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);
    // connect() fills in min/max/now so arrow keys have a bounded range to clamp to.
    expect(separator().getAttribute("tabindex")).toBe("0");
    expect(separator().getAttribute("aria-valuemin")).toBe("0");
    expect(separator().getAttribute("aria-valuemax")).toBe("100");
    expect(separator().getAttribute("aria-valuenow")).toBe("0");

    key("ArrowRight");
    expect(separator().getAttribute("aria-valuenow")).toBe("1");
  });

  it("hydrates authored range state and restores every attribute on disconnect", async () => {
    await start(`
      <div data-controller="stimeo--separator" role="presentation" tabindex="-1"
           aria-label="Resize" aria-orientation="vertical"
           aria-valuemin="20" aria-valuemax="80" aria-valuenow="50"
           data-stimeo--separator-focusable-value="true"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);

    expect(separator().getAttribute("role")).toBe("separator");
    expect(separator().getAttribute("tabindex")).toBe("0");
    expect(separator().getAttribute("aria-orientation")).toBe("vertical");
    expect(separator().getAttribute("aria-valuemin")).toBe("20");
    expect(separator().getAttribute("aria-valuemax")).toBe("80");
    expect(separator().getAttribute("aria-valuenow")).toBe("50");
    expect(separator().getAttribute("data-stimeo--separator-min-value")).toBe("20");
    expect(separator().getAttribute("data-stimeo--separator-max-value")).toBe("80");
    expect(separator().getAttribute("data-stimeo--separator-value-value")).toBe("50");

    application.unload("stimeo--separator");
    await flushMicrotasks();

    expect(separator().getAttribute("role")).toBe("presentation");
    expect(separator().getAttribute("tabindex")).toBe("-1");
    expect(separator().getAttribute("aria-orientation")).toBe("vertical");
    expect(separator().getAttribute("aria-valuemin")).toBe("20");
    expect(separator().getAttribute("aria-valuemax")).toBe("80");
    expect(separator().getAttribute("aria-valuenow")).toBe("50");
    for (const name of ["orientation", "min", "max", "value"]) {
      expect(separator().hasAttribute(`data-stimeo--separator-${name}-value`)).toBe(false);
    }
  });

  describe("range ARIA the server renders without a Value", () => {
    const page = (aria: string) => `
      <div id="size" data-controller="stimeo--separator" aria-label="Resize" ${aria}
           data-stimeo--separator-focusable-value="true"
           data-action="keydown->stimeo--separator#onKeydown"></div>`;
    const range = 'aria-orientation="vertical" aria-valuemin="20" aria-valuemax="80"';
    const morph = async (html: string) => {
      const rendered = document.createElement("div");
      rendered.innerHTML = html;
      morphElement(separator(), query("div", rendered));
      await flushMicrotasks();
    };
    const shown = () =>
      ["orientation", "valuemin", "valuemax", "valuenow"].map((name) =>
        separator().getAttribute(`aria-${name}`),
      );

    it("is taken in again, one attribute at a time, where a morph brings another", async () => {
      await start(page(`${range} aria-valuenow="50"`));
      key("ArrowRight");

      await morph(
        page(
          'aria-orientation="vertical" aria-valuemin="20" aria-valuemax="60" aria-valuenow="50"',
        ),
      );
      expect(shown()).toEqual(["vertical", "20", "60", "51"]);
      await morph(
        page(
          'aria-orientation="horizontal" aria-valuemin="30" aria-valuemax="60" aria-valuenow="40"',
        ),
      );

      expect(shown()).toEqual(["horizontal", "30", "60", "40"]);
    });

    it("gives way to the default where a morph takes it away, until one brings it back", async () => {
      await start(page(`${range} aria-valuenow="50"`));

      await morph(page(""));
      expect(shown()).toEqual(["horizontal", "0", "100", "0"]);
      await morph(page(`${range} aria-valuenow="70"`));

      expect(shown()).toEqual(["vertical", "20", "80", "70"]);
    });

    it.each([
      ["a position", 'aria-valuenow="50"', ["horizontal", "0", "100", "50"]],
      ["an orientation", 'aria-orientation="vertical"', ["vertical", "0", "100", "0"]],
      ["a whole range", `${range} aria-valuenow="50"`, ["vertical", "20", "80", "50"]],
    ])("is taken in where a morph brings %s for the first time", async (_, aria, expected) => {
      await start(page(""));
      expect(shown()).toEqual(["horizontal", "0", "100", "0"]);

      await morph(page(aria));

      expect(shown()).toEqual(expected);
    });

    it("is taken in beside a position the user moved", async () => {
      await start(page('aria-valuenow="50"'));
      key("ArrowUp");

      await morph(page('aria-valuemax="200" aria-valuenow="50"'));

      expect(shown()).toEqual(["horizontal", "0", "200", "51"]);
    });

    it("is taken in again where nothing tells a morph that the item is the same", async () => {
      const unnamed = (aria: string) => page(aria).replace('id="size"', "");
      await start(unnamed(`${range} aria-valuenow="50"`));
      const reported = vi.fn();
      separator().addEventListener("stimeo--separator:reconcile", reported);

      await morph(unnamed(`${range} aria-valuenow="50"`));
      expect(shown()).toEqual(["vertical", "20", "80", "50"]);
      expect(reported).not.toHaveBeenCalled();
      key("ArrowRight");
      expect(shown()).toEqual(["vertical", "20", "80", "51"]);
      await morph(unnamed(`${range} aria-valuenow="50"`));

      expect(shown()).toEqual(["vertical", "20", "80", "50"]);
      expect(reported).toHaveBeenCalledOnce();
    });

    it("gives way to a Value a morph declares", async () => {
      await start(page(`${range} aria-valuenow="50"`));

      await morph(page(`${range} aria-valuenow="40" data-stimeo--separator-value-value="70"`));
      expect(shown()).toEqual(["vertical", "20", "80", "70"]);
      await morph(page(`${range} aria-valuenow="30" data-stimeo--separator-value-value="70"`));

      expect(shown()).toEqual(["vertical", "20", "80", "70"]);
    });

    it("stays out of a Value the page declares itself", async () => {
      const declared = 'data-stimeo--separator-value-value="50"';
      await start(page(declared));

      await morph(page(`${declared} aria-valuenow="70"`));

      expect(shown()).toEqual(["horizontal", "0", "100", "50"]);
    });

    const declared = (value: number) => page(`data-stimeo--separator-value-value="${value}"`);
    it.each([
      ["at once", [], 1],
      ["after it declared the same again", [declared(50)], 1],
      ["after it declared another", [declared(50), declared(60)], 2],
      ["and goes on declaring none", [page("")], 1],
    ])(
      "is not read from what the separator published once the server stops declaring a Value, %s",
      async (_, before, reports) => {
        await start(declared(50));
        key("ArrowUp");
        expect(shown()).toEqual(["horizontal", "0", "100", "51"]);
        const reported = vi.fn();
        separator().addEventListener("stimeo--separator:reconcile", reported);

        for (const html of [...before, page("")]) await morph(html);

        expect(shown()).toEqual(["horizontal", "0", "100", "0"]);
        expect(separator().hasAttribute("data-stimeo--separator-value-value")).toBe(false);
        expect(reported).toHaveBeenCalledTimes(reports);
      },
    );

    const both = (value: number, aria: number) =>
      page(`data-stimeo--separator-value-value="${value}" aria-valuenow="${aria}"`);
    const rendered = (aria: number) => page(`aria-valuenow="${aria}"`);
    describe.each([
      ["with an id", (html: string) => html],
      ["without an id", (html: string) => html.replace('id="size"', "")],
    ])("once the server stops declaring a Value, on an element %s", (_, named) => {
      it.each([
        ["renders the ARIA it rendered before", [both(50, 50), rendered(50)], 50],
        ["renders the ARIA it rendered before, which is not the Value", [both(50, 60)], 60],
        ["renders ARIA for the first time", [declared(50), rendered(50)], 50],
        ["renders ARIA as before a Value it declared meanwhile", [rendered(50), both(50, 60)], 60],
      ])("is read from the server where it %s", async (_, before, expected) => {
        for (const isMoved of [false, true]) {
          await start(named(before[0] ?? ""));
          if (isMoved) key("ArrowUp");

          for (const html of [...before.slice(1), rendered(expected)]) await morph(named(html));

          expect(shown(), `moved: ${isMoved}`).toEqual(["horizontal", "0", "100", `${expected}`]);
          disconnectAndStopApplication(application);
        }
      });
    });

    it("is not read from what the separator published once a script removes a Value", async () => {
      await start(page(`${range} aria-valuenow="50"`));

      separator().removeAttribute("data-stimeo--separator-value-value");
      await tick();

      expect(shown()).toEqual(["vertical", "20", "80", "20"]);
    });
  });

  it("keeps the value the user set on a page restored from the cache through a morph", async () => {
    const html = `
      <div id="size" data-controller="stimeo--separator" aria-label="Resize"
           data-stimeo--separator-focusable-value="true" data-stimeo--separator-value-value="50"
           data-action="keydown->stimeo--separator#onKeydown"></div>`;
    await start(html);
    key("ArrowUp");
    application = await restoreFromCache(application, (restored) => {
      restored.register("stimeo--separator", SeparatorController);
    });
    expect(separator().getAttribute("aria-valuenow")).toBe("51");
    const rendered = document.createElement("div");
    rendered.innerHTML = html;

    morphElement(separator(), query("div", rendered));
    await flushMicrotasks();
    expect(separator().getAttribute("aria-valuenow")).toBe("51");

    const element = separator();
    element.remove();
    await tick();
    expect(element.hasAttribute("role")).toBe(false);
    document.body.append(element);
    await tick();
    expect(element.getAttribute("aria-valuenow")).toBe("51");
  });

  it("defaults the orientation when neither input spelling is authored", async () => {
    await start('<div data-controller="stimeo--separator"></div>');

    expect(separator().getAttribute("aria-orientation")).toBe("horizontal");
  });

  it("uses explicit Values as the canonical source for every rendered output", async () => {
    await start(`
      <div data-controller="stimeo--separator" role="presentation" tabindex="-1"
           aria-label="Resize" aria-orientation="vertical"
           aria-valuemin="20" aria-valuemax="80" aria-valuenow="50"
           data-stimeo--separator-orientation-value="horizontal"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-min-value="10"
           data-stimeo--separator-max-value="90"
           data-stimeo--separator-value-value="30"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);

    expect(separator().getAttribute("role")).toBe("separator");
    expect(separator().getAttribute("tabindex")).toBe("0");
    expect(separator().getAttribute("aria-orientation")).toBe("horizontal");
    expect(separator().getAttribute("aria-valuemin")).toBe("10");
    expect(separator().getAttribute("aria-valuemax")).toBe("90");
    expect(separator().getAttribute("aria-valuenow")).toBe("30");
  });

  it("writes keyboard changes back to the value Value", async () => {
    await start(`
      <div data-controller="stimeo--separator" aria-label="Resize"
           data-stimeo--separator-orientation-value="vertical"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-min-value="20"
           data-stimeo--separator-max-value="80"
           data-stimeo--separator-step-value="5"
           data-stimeo--separator-value-value="50"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);

    key("ArrowRight");

    expect(separator().getAttribute("aria-valuenow")).toBe("55");
    expect(separator().getAttribute("data-stimeo--separator-value-value")).toBe("55");
  });

  it("reports batched runtime Value changes that move the value as one reconcile", async () => {
    await start(`
      <div data-controller="stimeo--separator" aria-label="Resize"
           data-stimeo--separator-orientation-value="vertical"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-min-value="0"
           data-stimeo--separator-max-value="100"
           data-stimeo--separator-value-value="50"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);
    const events = captureStateEvents("stimeo--separator", ["change", "reconcile"]);

    separator().setAttribute("data-stimeo--separator-orientation-value", "horizontal");
    separator().setAttribute("data-stimeo--separator-min-value", "10");
    separator().setAttribute("data-stimeo--separator-max-value", "40");
    separator().setAttribute("data-stimeo--separator-value-value", "90");
    await tick();

    expect(separator().getAttribute("aria-orientation")).toBe("horizontal");
    expect(separator().getAttribute("aria-valuemin")).toBe("10");
    expect(separator().getAttribute("aria-valuemax")).toBe("40");
    expect(separator().getAttribute("aria-valuenow")).toBe("40");
    expect(separator().getAttribute("data-stimeo--separator-value-value")).toBe("90");
    expect(events.seen.map(({ name, detail }) => ({ name, detail }))).toEqual([
      { name: "reconcile", detail: { value: 40 } },
    ]);
    events.stop();
  });

  it("removes and restores focusable semantics when focusable changes", async () => {
    await start(`
      <div data-controller="stimeo--separator" aria-label="Resize"
           data-stimeo--separator-orientation-value="vertical"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-min-value="20"
           data-stimeo--separator-max-value="80"
           data-stimeo--separator-value-value="50"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);

    const events = captureStateEvents("stimeo--separator", ["change", "reconcile"]);
    separator().setAttribute("data-stimeo--separator-focusable-value", "false");
    await tick();

    expect(separator().hasAttribute("tabindex")).toBe(false);
    expect(separator().hasAttribute("aria-valuemin")).toBe(false);
    expect(separator().hasAttribute("aria-valuemax")).toBe(false);
    expect(separator().hasAttribute("aria-valuenow")).toBe(false);
    key("ArrowRight");
    expect(separator().getAttribute("data-stimeo--separator-value-value")).toBe("50");

    separator().setAttribute("data-stimeo--separator-focusable-value", "true");
    await tick();

    expect(separator().getAttribute("tabindex")).toBe("0");
    expect(separator().getAttribute("aria-valuemin")).toBe("20");
    expect(separator().getAttribute("aria-valuemax")).toBe("80");
    expect(separator().getAttribute("aria-valuenow")).toBe("50");
    // Withdrawing and restoring the semantics leaves the value where it was.
    expect(events.seen).toEqual([]);
    events.stop();
  });

  it("normalizes invalid and inverted ranges for publishing, leaving the declaration as written", async () => {
    await start(`
      <div data-controller="stimeo--separator" aria-label="Resize"
           data-stimeo--separator-orientation-value="sideways"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-min-value="80"
           data-stimeo--separator-max-value="20"
           data-stimeo--separator-step-value="0"
           data-stimeo--separator-value-value="150"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);

    expect(separator().getAttribute("aria-orientation")).toBe("horizontal");
    expect(separator().getAttribute("aria-valuemin")).toBe("80");
    expect(separator().getAttribute("aria-valuemax")).toBe("80");
    expect(separator().getAttribute("aria-valuenow")).toBe("80");
    expect(separator().getAttribute("data-stimeo--separator-value-value")).toBe("150");

    separator().setAttribute("data-stimeo--separator-min-value", "0");
    separator().setAttribute("data-stimeo--separator-max-value", "100");
    separator().setAttribute("data-stimeo--separator-value-value", "10");
    await tick();
    key("ArrowUp");
    expect(separator().getAttribute("aria-valuenow")).toBe("11");
  });

  it.each([false, true])(
    "canonicalizes an invalid splitter Value before reports (published: %s)",
    async (published) => {
      await start(`
        <div data-controller="stimeo--separator" aria-label="Resize"
             data-stimeo--separator-focusable-value="true"
             data-stimeo--separator-min-value="-100.25"
             data-stimeo--separator-step-value="0.25"
             data-stimeo--separator-value-value="${published ? "NaN" : "-50"}"
             data-action="keydown->stimeo--separator#onKeydown"></div>`);
      const instance = application.getControllerForElementAndIdentifier(
        separator(),
        "stimeo--separator",
      ) as SeparatorController;
      separator().setAttribute("data-stimeo--separator-value-value", "NaN");
      const readings: number[] = [];
      separator().addEventListener("stimeo--separator:change", () =>
        readings.push(instance.valueValue),
      );
      expect(separator().getAttribute("data-stimeo--separator-value-value")).toBe("NaN");

      key("Home");

      expect(separator().getAttribute("data-stimeo--separator-value-value")).toBe("-100.25");
      expect(separator().getAttribute("aria-valuenow")).toBe("-100.25");
      expect(readings).toEqual(published ? [] : [-100.25]);
    },
  );

  it("uses finite defaults for non-finite Value inputs", async () => {
    await start(`
      <div data-controller="stimeo--separator" aria-label="Resize"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-min-value="NaN"
           data-stimeo--separator-max-value="Infinity"
           data-stimeo--separator-value-value="NaN"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);

    expect(separator().getAttribute("aria-valuemin")).toBe("0");
    expect(separator().getAttribute("aria-valuemax")).toBe("100");
    expect(separator().getAttribute("aria-valuenow")).toBe("0");
    expect(separator().getAttribute("data-stimeo--separator-value-value")).toBe("NaN");
  });

  it("does not hydrate an orientation ARIA does not define", async () => {
    await start(`
      <div data-controller="stimeo--separator" aria-orientation="diagonal"></div>`);

    expect(separator().getAttribute("aria-orientation")).toBe("horizontal");
    expect(separator().hasAttribute("data-stimeo--separator-orientation-value")).toBe(false);
  });

  it.each([
    ["non-finite", ["Infinity", "-Infinity", "Infinity"]],
    ["blank", ["", " ", ""]],
  ])("does not hydrate %s authored ARIA into Values", async (_, [min, max, now]) => {
    await start(`
      <div data-controller="stimeo--separator" aria-label="Resize"
           aria-valuemin="${min}" aria-valuemax="${max}" aria-valuenow="${now}"
           data-stimeo--separator-focusable-value="true"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);

    expect(separator().getAttribute("aria-valuemin")).toBe("0");
    expect(separator().getAttribute("aria-valuemax")).toBe("100");
    expect(separator().getAttribute("aria-valuenow")).toBe("0");
    expect(separator().hasAttribute("data-stimeo--separator-min-value")).toBe(false);
    expect(separator().hasAttribute("data-stimeo--separator-max-value")).toBe(false);
    expect(separator().hasAttribute("data-stimeo--separator-value-value")).toBe(false);
  });

  it("keeps off-grid finite endpoints reachable", async () => {
    await start(`
      <div data-controller="stimeo--separator" aria-label="Resize"
           data-stimeo--separator-orientation-value="vertical"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-min-value="0"
           data-stimeo--separator-max-value="94"
           data-stimeo--separator-step-value="10"
           data-stimeo--separator-value-value="94"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);

    key("ArrowLeft");
    expect(separator().getAttribute("aria-valuenow")).toBe("90");
    key("ArrowRight");
    expect(separator().getAttribute("aria-valuenow")).toBe("94");
  });

  it("keeps its attributes and its morph repaint through turbo:before-cache, which also fires on a page that stays", async () => {
    await start(`
      <div data-controller="stimeo--separator" role="presentation" tabindex="-1"
           aria-label="Resize" aria-orientation="vertical"
           aria-valuemin="1" aria-valuemax="9" aria-valuenow="4"
           data-stimeo--separator-orientation-value="horizontal"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-min-value="10"
           data-stimeo--separator-max-value="90"
           data-stimeo--separator-value-value="30"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);
    const events = captureStateEvents("stimeo--separator", ["change", "reconcile"]);

    separator().setAttribute("data-stimeo--separator-value-value", "40");
    document.dispatchEvent(new CustomEvent("turbo:before-cache"));
    await tick();

    expect(separator().getAttribute("role")).toBe("separator");
    expect(separator().getAttribute("tabindex")).toBe("0");
    expect(separator().getAttribute("aria-orientation")).toBe("horizontal");
    expect(separator().getAttribute("aria-valuemin")).toBe("10");
    expect(separator().getAttribute("aria-valuemax")).toBe("90");
    expect(separator().getAttribute("aria-valuenow")).toBe("40");
    expect(events.seen.map(({ name }) => name)).toEqual(["reconcile"]);
    events.stop();
  });

  it("gives the author's attributes back on a page restored from the cache", async () => {
    await start(`
      <div data-controller="stimeo--separator" role="presentation" tabindex="-1"
           aria-label="Resize" aria-orientation="vertical"
           aria-valuemin="1" aria-valuemax="9" aria-valuenow="4"
           data-stimeo--separator-orientation-value="horizontal"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-min-value="10"
           data-stimeo--separator-max-value="90"
           data-stimeo--separator-value-value="30"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);
    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--separator", SeparatorController),
    );
    expect(separator().getAttribute("role")).toBe("separator");

    application.unload("stimeo--separator");
    await flushMicrotasks();

    expect(separator().getAttribute("role")).toBe("presentation");
    expect(separator().getAttribute("tabindex")).toBe("-1");
    expect(separator().getAttribute("aria-orientation")).toBe("vertical");
    expect(separator().getAttribute("aria-valuemin")).toBe("1");
    expect(separator().getAttribute("aria-valuemax")).toBe("9");
    expect(separator().getAttribute("aria-valuenow")).toBe("4");
    expect(
      separator()
        .getAttributeNames()
        .filter((name) => name.endsWith("-lease")),
    ).toEqual([]);
  });

  it("keeps multiple separator instances independent", async () => {
    await start(`
      <div data-controller="stimeo--separator" aria-label="First"
           data-stimeo--separator-orientation-value="vertical"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-value-value="20"
           data-action="keydown->stimeo--separator#onKeydown"></div>
      <div data-controller="stimeo--separator" aria-label="Second"
           data-stimeo--separator-orientation-value="vertical"
           data-stimeo--separator-focusable-value="true"
           data-stimeo--separator-value-value="70"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);
    const separators = Array.from(
      document.querySelectorAll<HTMLElement>("[data-controller='stimeo--separator']"),
    );

    keyboardPress(separators[1] as HTMLElement, "ArrowRight");

    expect(separators[0]?.getAttribute("aria-valuenow")).toBe("20");
    expect(separators[1]?.getAttribute("aria-valuenow")).toBe("71");
  });

  it("becomes inert after disconnect", async () => {
    await start(`
      <div data-controller="stimeo--separator" role="separator" tabindex="0"
           aria-label="Resize" aria-orientation="vertical"
           aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"
           data-stimeo--separator-focusable-value="true"
           data-action="keydown->stimeo--separator#onKeydown"></div>`);
    application.unload("stimeo--separator");
    key("ArrowRight");
    expect(separator().getAttribute("aria-valuenow")).toBe("50");
  });

  // --- Page-driven reconciliation ---

  describe("page-driven reconciliation", () => {
    let events: StateEventCapture;

    const controller = () =>
      application.getControllerForElementAndIdentifier(
        separator(),
        "stimeo--separator",
      ) as SeparatorController;
    const declared = () => separator().getAttribute("data-stimeo--separator-value-value");
    const reports = () => events.seen.map(({ name, detail }) => ({ name, detail }));
    /** Writes `value` the way a morph does and delivers its callback directly. */
    const declare = async (value: string) => {
      separator().setAttribute("data-stimeo--separator-value-value", value);
      controller().valueValueChanged();
      await flushMicrotasks();
    };
    /** Flips `focusable` the way a morph does and delivers its callback directly. */
    const setFocusable = async (focusable: boolean) => {
      separator().setAttribute("data-stimeo--separator-focusable-value", String(focusable));
      controller().focusableValueChanged();
      await flushMicrotasks();
    };
    const splitter = (value: string, focusable = "true") => `
      <div data-controller="stimeo--separator" aria-label="Resize"
           data-stimeo--separator-orientation-value="vertical"
           data-stimeo--separator-focusable-value="${focusable}"
           data-stimeo--separator-min-value="0"
           data-stimeo--separator-max-value="100"
           data-stimeo--separator-step-value="10"
           data-stimeo--separator-value-value="${value}"
           data-action="keydown->stimeo--separator#onKeydown"></div>`;

    beforeEach(() => {
      events = captureStateEvents("stimeo--separator", ["change", "reconcile"]);
    });

    afterEach(() => {
      events.stop();
    });

    it.each([
      ["orientation", "horizontal", "aria-orientation", "horizontal"],
      ["min", "20", "aria-valuemin", "20"],
      ["step", "1", "aria-valuenow", "47"],
    ] as const)(
      "repaints when only the %s Value changes",
      async (name, value, attribute, expected) => {
        await start(splitter("47"));
        separator().setAttribute(`data-stimeo--separator-${name}-value`, value);
        controller()[`${name}ValueChanged`]();
        await flushMicrotasks();

        expect(separator().getAttribute(attribute)).toBe(expected);
      },
    );

    it("keeps an off-grid declaration on connect and publishes the snapped value silently", async () => {
      await start(splitter("47"));
      await tick();

      expect(declared()).toBe("47");
      expect(separator().getAttribute("aria-valuenow")).toBe("50");
      expect(reports()).toEqual([]);
    });

    it("hydrates an undeclared value from authored ARIA without reporting", async () => {
      await start(`
        <div data-controller="stimeo--separator" aria-label="Resize"
             aria-valuemin="0" aria-valuemax="100" aria-valuenow="30"
             data-stimeo--separator-focusable-value="true"
             data-stimeo--separator-step-value="10"
             data-action="keydown->stimeo--separator#onKeydown"></div>`);
      await tick();

      expect(declared()).toBe("30");
      expect(separator().getAttribute("aria-valuenow")).toBe("30");
      expect(reports()).toEqual([]);
    });

    it("reports a declaration that snaps to a new published value once as reconcile", async () => {
      await start(splitter("50"));

      await declare("67");

      expect(declared()).toBe("67");
      expect(separator().getAttribute("aria-valuenow")).toBe("70");
      expect(reports()).toEqual([{ name: "reconcile", detail: { value: 70 } }]);
    });

    it("reports a move once, so a later pass that finds the same value stays silent", async () => {
      await start(splitter("50"));

      await declare("70");
      controller().valueValueChanged();
      await flushMicrotasks();

      expect(reports()).toEqual([{ name: "reconcile", detail: { value: 70 } }]);
    });

    it("takes a new baseline silently when it connects again after the declaration moved", async () => {
      await start(splitter("50"));

      controller().disconnect();
      separator().setAttribute("data-stimeo--separator-value-value", "70");
      controller().connect();
      controller().valueValueChanged();
      await flushMicrotasks();

      expect(separator().getAttribute("aria-valuenow")).toBe("70");
      expect(reports()).toEqual([]);
    });

    it("stays silent when a page change leaves the published value where it was", async () => {
      await start(splitter("50"));

      // 52 snaps back onto 50, and a lower maximum still contains it.
      await declare("52");
      separator().setAttribute("data-stimeo--separator-max-value", "90");
      controller().maxValueChanged();
      await flushMicrotasks();

      expect(separator().getAttribute("aria-valuenow")).toBe("50");
      expect(separator().getAttribute("aria-valuemax")).toBe("90");
      expect(reports()).toEqual([]);
    });

    it("reports a key the user pressed as change only, and the pass its Value write starts stays silent", async () => {
      await start(splitter("50"));

      key("ArrowRight");
      controller().valueValueChanged();
      await flushMicrotasks();

      expect(declared()).toBe("60");
      expect(reports()).toEqual([{ name: "change", detail: { value: 60 } }]);
    });

    it("steps from the published value when the declaration is off the grid", async () => {
      await start(splitter("47"));

      key("ArrowRight");

      expect(separator().getAttribute("aria-valuenow")).toBe("60");
      expect(declared()).toBe("60");
      expect(reports()).toEqual([{ name: "change", detail: { value: 60 } }]);
    });

    it("publishes no value, and so reports none, while it is decorative", async () => {
      await start(splitter("50", "false"));

      await declare("80");

      expect(separator().hasAttribute("aria-valuenow")).toBe(false);
      expect(reports()).toEqual([]);
    });

    it("reports a value that moved while decorative once it publishes again", async () => {
      await start(splitter("50"));

      await setFocusable(false);
      await declare("80");
      expect(reports()).toEqual([]);
      await setFocusable(true);

      expect(separator().getAttribute("aria-valuenow")).toBe("80");
      expect(reports()).toEqual([{ name: "reconcile", detail: { value: 80 } }]);
    });

    it("publishes its first value silently when it becomes focusable after connecting decorative", async () => {
      await start(splitter("50", "false"));

      await declare("80");
      await setFocusable(true);

      expect(separator().getAttribute("aria-valuenow")).toBe("80");
      expect(reports()).toEqual([]);
    });

    it("reports a move a reconcile subscriber makes on the next pass, from the new baseline", async () => {
      await start(splitter("50"));
      let redirected = false;
      separator().addEventListener("stimeo--separator:reconcile", () => {
        if (redirected) return;
        redirected = true;
        separator().setAttribute("data-stimeo--separator-value-value", "20");
        controller().valueValueChanged();
      });

      await declare("70");
      await tick();

      expect(separator().getAttribute("aria-valuenow")).toBe("20");
      expect(reports()).toEqual([
        { name: "reconcile", detail: { value: 70 } },
        { name: "reconcile", detail: { value: 20 } },
      ]);
    });

    it("keeps the baseline in step when a change subscriber moves again synchronously", async () => {
      await start(splitter("50"));
      let again = true;
      // Registered after the capture, so the capture records each report before
      // this subscriber answers it.
      const moveAgain = (): void => {
        if (!again) return;
        again = false;
        key("ArrowRight");
      };
      document.addEventListener("stimeo--separator:change", moveAgain);

      key("ArrowRight");
      controller().valueValueChanged();
      await flushMicrotasks();
      document.removeEventListener("stimeo--separator:change", moveAgain);

      expect(separator().getAttribute("aria-valuenow")).toBe("70");
      expect(reports()).toEqual([
        { name: "change", detail: { value: 60 } },
        { name: "change", detail: { value: 70 } },
      ]);
    });

    it("drops a pass queued before disconnect", async () => {
      await start(splitter("50"));

      separator().setAttribute("data-stimeo--separator-value-value", "70");
      controller().valueValueChanged();
      controller().disconnect();
      await flushMicrotasks();

      expect(reports()).toEqual([]);
    });

    it.each([
      ["a script writes the value just before the key", false],
      ["a keydown listener ahead of the separator writes the value", true],
    ] as const)(
      "reports a page write folded into a key once, as that key's change, when %s",
      async (_case, ahead) => {
        await start(splitter("50"));
        const write = (): void => {
          separator().setAttribute("data-stimeo--separator-value-value", "100");
        };
        const writeAhead = (event: Event): void => {
          if ((event as KeyboardEvent).key === "End") write();
        };
        if (ahead) document.addEventListener("keydown", writeAhead, true);
        else write();

        key("End");
        document.removeEventListener("keydown", writeAhead, true);
        controller().valueValueChanged();
        await flushMicrotasks();

        expect(separator().getAttribute("aria-valuenow")).toBe("100");
        expect(reports()).toEqual([{ name: "change", detail: { value: 100 } }]);
      },
    );

    it("reports nothing when a page write and a key in one task end on the value last published", async () => {
      await start(splitter("50"));

      separator().setAttribute("data-stimeo--separator-value-value", "60");
      key("ArrowLeft");
      controller().valueValueChanged();
      await flushMicrotasks();

      expect(separator().getAttribute("aria-valuenow")).toBe("50");
      expect(reports()).toEqual([]);
    });

    it.each([
      ["an out-of-range declaration at the upper edge", "150", ["ArrowRight", "End"], "100"],
      ["an unreadable declaration at the lower edge", "abc", ["ArrowLeft", "Home"], "0"],
    ] as const)("reports nothing for a key on %s", async (_case, declaration, keys, published) => {
      await start(splitter(declaration));

      for (const name of keys) key(name);
      controller().valueValueChanged();
      await flushMicrotasks();

      expect(separator().getAttribute("aria-valuenow")).toBe(published);
      expect(reports()).toEqual([]);
    });

    it("keeps a key pressed inside a reconcile listener a change, and reports nothing after it", async () => {
      await start(splitter("50"));
      let spent = false;
      // Registered after the capture, so the recording keeps dispatch order.
      const pressOnce = (): void => {
        if (spent) return;
        spent = true;
        key("ArrowRight");
      };
      document.addEventListener("stimeo--separator:reconcile", pressOnce);

      await declare("70");
      controller().valueValueChanged();
      await flushMicrotasks();
      document.removeEventListener("stimeo--separator:reconcile", pressOnce);

      expect(separator().getAttribute("aria-valuenow")).toBe("80");
      expect(reports()).toEqual([
        { name: "reconcile", detail: { value: 70 } },
        { name: "change", detail: { value: 80 } },
      ]);
    });
  });
});
