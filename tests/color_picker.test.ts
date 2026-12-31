import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ColorPickerController } from "../src/controllers/color_picker_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { captureFieldCommits } from "./helpers/field_commits";
import { keyEvent, press } from "./helpers/keyboard";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { flushMicrotasks, tick } from "./helpers/timing";

const markup = (attrs = "", { alpha = false } = {}) => `
  <div data-controller="stimeo--color-picker" ${attrs}>
    <div role="slider" aria-label="Hue" data-channel="hue" tabindex="0"
         aria-valuemin="0" aria-valuemax="360"
         data-stimeo--color-picker-target="slider"
         data-action="keydown->stimeo--color-picker#onKeydown
                      pointerdown->stimeo--color-picker#onPointerDown"></div>
    <div role="slider" aria-label="Saturation" data-channel="saturation" tabindex="0"
         aria-valuemin="0" aria-valuemax="100"
         data-stimeo--color-picker-target="slider"
         data-action="keydown->stimeo--color-picker#onKeydown
                      pointerdown->stimeo--color-picker#onPointerDown"></div>
    <div role="slider" aria-label="Lightness" data-channel="lightness" tabindex="0"
         aria-valuemin="0" aria-valuemax="100"
         data-stimeo--color-picker-target="slider"
         data-action="keydown->stimeo--color-picker#onKeydown
                      pointerdown->stimeo--color-picker#onPointerDown"></div>
    ${
      alpha
        ? `<div role="slider" aria-label="Alpha" data-channel="alpha" tabindex="0"
         aria-valuemin="0" aria-valuemax="100"
         data-stimeo--color-picker-target="slider"
         data-action="keydown->stimeo--color-picker#onKeydown
                      pointerdown->stimeo--color-picker#onPointerDown"></div>`
        : ""
    }
    <input type="text" aria-label="Hex color" data-stimeo--color-picker-target="hex"
           data-action="change->stimeo--color-picker#onHexInput" />
    <div data-stimeo--color-picker-target="preview" aria-hidden="true"></div>
    <input type="hidden" data-stimeo--color-picker-target="field" />
  </div>`;

/**
 * Behavioral tests for {@link ColorPickerController}: per-channel APG Slider
 * values, HSL↔hex two-way sync, the `--stimeo--color` custom property, the hidden
 * field mirror, `aria-valuetext`, and the `change` event.
 */
describe("ColorPickerController", () => {
  let application: Application;

  const start = async (attrs = "", options = {}) => {
    document.body.innerHTML = markup(attrs, options);
    application = Application.start();
    application.register("stimeo--color-picker", ColorPickerController);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--color-picker']") as HTMLElement;
  const slider = (channel: string) =>
    document.querySelector<HTMLElement>(`[data-channel='${channel}']`) as HTMLElement;
  const hex = () =>
    document.querySelector<HTMLInputElement>(
      "[data-stimeo--color-picker-target='hex']",
    ) as HTMLInputElement;
  const field = () =>
    document.querySelector<HTMLInputElement>(
      "[data-stimeo--color-picker-target='field']",
    ) as HTMLInputElement;
  const preview = () =>
    document.querySelector<HTMLElement>(
      "[data-stimeo--color-picker-target='preview']",
    ) as HTMLElement;
  const color = (element: HTMLElement = root()) =>
    element.style.getPropertyValue("--stimeo--color");
  const declaredValue = () => root().getAttribute("data-stimeo--color-picker-value-value");

  it("repaints retained sliders without rewriting equal ARIA values", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(root(), {
      attributes: true,
      subtree: true,
      attributeFilter: ["aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext"],
    });
    try {
      root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
      await tick();
      records.push(...observer.takeRecords());
      expect(records).toHaveLength(0);

      root().setAttribute("data-stimeo--color-picker-value-value", "#00ff00");
      await tick();
      records.push(...observer.takeRecords());
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("120");
      expect(records.some((record) => record.attributeName === "aria-valuenow")).toBe(true);
    } finally {
      observer.disconnect();
    }
  });
  /** Gives a channel slider a 360px track so a client X maps to a round fraction. */
  const track = (channel: string, width = 360) => {
    const element = slider(channel);
    element.getBoundingClientRect = () => new DOMRect(0, 0, width, 10);
    return element;
  };
  const pointerDown = (el: HTMLElement, init: PointerEventInit) => {
    const event = new PointerEvent("pointerdown", { bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(event);
    return event;
  };
  const pointerMove = (init: PointerEventInit) =>
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, ...init }));
  const pointerUp = (init: PointerEventInit = {}) =>
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, ...init }));

  /** A hue-only picker whose range attributes are supplied verbatim by the case. */
  const startWithHueRange = async (range: string) => {
    document.body.innerHTML = `
      <div data-controller="stimeo--color-picker" data-stimeo--color-picker-value-value="#ff0000">
        <div role="slider" aria-label="Hue" data-channel="hue" tabindex="0" ${range}
             data-stimeo--color-picker-target="slider"
             data-action="keydown->stimeo--color-picker#onKeydown"></div>
        <input type="text" aria-label="Hex color" data-stimeo--color-picker-target="hex"
               data-action="change->stimeo--color-picker#onHexInput" />
      </div>`;
    application = Application.start();
    application.register("stimeo--color-picker", ColorPickerController);
    await tick();
  };

  it.each(["#123456", "#12345678", "#abcdef01"])(
    "preserves every declared hex byte through a boundary key: %s",
    async (value) => {
      await start(
        'data-stimeo--color-picker-value-value="' +
          value +
          '" data-stimeo--color-picker-alpha-value="true"',
        { alpha: true },
      );
      const expected = value.length === 7 ? `${value}ff` : value;
      expect(hex().value).toBe(expected);
      const current = slider("hue").getAttribute("aria-valuenow") as string;
      slider("hue").setAttribute("aria-valuemax", current);
      const seen: unknown[] = [];
      root().addEventListener("stimeo--color-picker:change", (event) =>
        seen.push((event as CustomEvent).detail),
      );
      press(slider("hue"), "ArrowUp");
      expect(hex().value).toBe(expected);
      expect(declaredValue()).toBe(value);
      expect(seen).toEqual([]);
    },
  );

  it.each(["a", "b"])(
    "incorporates a pending color declaration into the user confirmation: %s",
    async (mode) => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const seen: string[] = [];
      root().addEventListener("stimeo--color-picker:change", (event) =>
        seen.push((event as CustomEvent).detail.value),
      );
      root().setAttribute(
        "data-stimeo--color-picker-value-value",
        mode === "a" ? "#00ff00" : "#ff0400",
      );
      press(slider("hue"), mode === "a" ? "ArrowUp" : "ArrowDown");
      expect(field().value).toBe(mode === "a" ? "#00ff04" : "#ff0000");
      expect(seen).toEqual(mode === "a" ? ["#00ff04"] : []);
    },
  );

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
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      slider("lightness").focus();
      const seen: string[] = [];
      for (const name of [
        "stimeo--color-picker:change",
        "stimeo--color-picker:reconcile",
        "input",
        "change",
      ]) {
        root().addEventListener(name, () => seen.push(name));
      }
      const before = root().innerHTML;
      const event = press(slider("lightness"), key, { [modifier]: true });
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(slider("lightness"));
      expect(root().innerHTML).toBe(before);
      expect(declaredValue()).toBe("#ff0000");
      expect(field().value).toBe("#ff0000");
      expect(hex().value).toBe("#ff0000");
      expect(color()).toBe("#ff0000");
      expect(seen).toEqual([]);
    },
  );

  it.each(
    ["Home", "End"].flatMap((key) =>
      (["altKey", "ctrlKey", "metaKey", "shiftKey"] as const).map((modifier) => ({
        key,
        modifier,
      })),
    ),
  )(
    "yields modified boundary key $modifier+$key before adopting a pending color",
    async ({ key, modifier }) => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      slider("lightness").focus();
      const seen: string[] = [];
      for (const name of [
        "stimeo--color-picker:change",
        "stimeo--color-picker:reconcile",
        "input",
        "change",
      ]) {
        root().addEventListener(name, () => seen.push(name));
      }
      root().setAttribute("data-stimeo--color-picker-value-value", "#00ff00");
      const before = root().innerHTML;
      const event = press(slider("lightness"), key, { [modifier]: true });
      expect(event.defaultPrevented).toBe(false);
      expect(root().innerHTML).toBe(before);
      expect(declaredValue()).toBe("#00ff00");
      const instance = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--color-picker",
      ) as ColorPickerController;
      // A target callback publishes the settled model without adopting a pending declaration.
      instance.fieldTargetConnected(field());
      expect(field().value).toBe("#ff0000");
      expect(hex().value).toBe("#ff0000");
      expect(color()).toBe("#ff0000");
      expect(seen).toEqual([]);
    },
  );

  it.each(["replace", "read", "repeat"])(
    "writes every color surface before reporting and suppresses replaced reports: %s",
    async (mode) => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const second = field().cloneNode() as HTMLInputElement;
      root().append(second);
      await tick();
      const seen: string[] = [];
      root().addEventListener("stimeo--color-picker:change", (event) =>
        seen.push((event as CustomEvent).detail.value),
      );
      const snapshots: string[][] = [];
      let handled = false;
      field().addEventListener(
        "change",
        () => {
          if (handled) return;
          handled = true;
          snapshots.push([second.value, color(preview()), color()]);
          if (mode === "replace") press(slider("lightness"), "Home");
          if (mode === "repeat") press(slider("lightness"), "End");
        },
        { once: true },
      );
      press(slider("lightness"), "End");
      expect(snapshots).toEqual([["#ffffff", "#ffffff", "#ffffff"]]);
      const expected = mode === "replace" ? "#000000" : "#ffffff";
      expect(seen).toEqual([expected]);
      expect(second.value).toBe(expected);
      expect(color()).toBe(expected);
    },
  );

  it("does not repeat a second field report after nested colors return to its value", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const second = field().cloneNode() as HTMLInputElement;
    root().append(second);
    await tick();
    const native: string[] = [];
    second.addEventListener("change", () => native.push(second.value));
    let handled = false;
    field().addEventListener("change", () => {
      if (handled) return;
      handled = true;
      press(slider("lightness"), "Home");
      press(slider("lightness"), "End");
    });
    press(slider("lightness"), "End");
    expect(native).toEqual(["#000000", "#ffffff"]);
  });

  it("incorporates a pending declaration before a pointer changes a channel", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const seen: string[] = [];
    root().addEventListener("stimeo--color-picker:change", (event) =>
      seen.push((event as CustomEvent<{ value: string }>).detail.value),
    );
    root().setAttribute("data-stimeo--color-picker-value-value", "#00ff00");
    pointerDown(track("lightness", 100), { clientX: 50, pointerId: 1 });
    pointerUp({ pointerId: 1 });
    expect(field().value).toBe("#00ff00");
    expect(seen).toEqual(["#00ff00"]);
    await tick();
    expect(seen).toEqual(["#00ff00"]);
  });

  it("reports exact typed bytes in both hex and RGBA including alpha", async () => {
    await start('data-stimeo--color-picker-alpha-value="true"', { alpha: true });
    const seen: unknown[] = [];
    root().addEventListener("stimeo--color-picker:change", (event) =>
      seen.push((event as CustomEvent).detail),
    );
    hex().value = "#12345678";
    hex().dispatchEvent(new Event("change", { bubbles: true }));
    expect(seen).toEqual([{ value: "#12345678", rgba: { r: 18, g: 52, b: 86, a: 120 / 255 } }]);
    slider("alpha").setAttribute(
      "aria-valuemin",
      slider("alpha").getAttribute("aria-valuenow") as string,
    );
    press(slider("alpha"), "ArrowDown");
    expect(field().value).toBe("#12345678");
    expect(seen).toHaveLength(1);
  });

  it("seeds every channel and surface from the initial hex value", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("0");
    expect(slider("saturation").getAttribute("aria-valuenow")).toBe("100");
    expect(slider("lightness").getAttribute("aria-valuenow")).toBe("50");
    expect(hex().value).toBe("#ff0000");
    expect(field().value).toBe("#ff0000");
    expect(color()).toBe("#ff0000");
    expect(color(preview())).toBe("#ff0000");
  });

  it("starts from the default value when the markup names no color", async () => {
    // Black is the achromatic edge of the HSL conversion: a division by the zero
    // chroma would surface here as NaN in the hex.
    await start();
    expect(hex().value).toBe("#000000");
    expect(field().value).toBe("#000000");
    expect(color()).toBe("#000000");
    expect(color(preview())).toBe("#000000");
    expect(slider("saturation").getAttribute("aria-valuenow")).toBe("0");
  });

  it("exposes a human-readable aria-valuetext per channel", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    expect(slider("hue").getAttribute("aria-valuetext")).toBe("Hue 0 degrees");
    expect(slider("saturation").getAttribute("aria-valuetext")).toBe("Saturation 100 percent");
    expect(slider("lightness").getAttribute("aria-valuetext")).toBe("Lightness 50 percent");
  });

  it("steps a channel with the arrow keys and recomputes the hex", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    press(slider("hue"), "ArrowRight");
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("1");
    // Hue 1°, full saturation/half lightness is still essentially red.
    expect(hex().value).toBe("#ff0400");
  });

  it("keeps the page from scrolling on a key that steps a channel", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const event = keyEvent("PageDown");
    press(slider("lightness"), event);

    expect(slider("lightness").getAttribute("aria-valuenow")).toBe("40");
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ["#ffff00", "61", "#fbff00"],
    ["#0000ff", "241", "#0400ff"],
    ["#ff00ff", "301", "#ff00fb"],
  ])("reflects a hue step from %s", async (initial, hue, expected) => {
    await start(`data-stimeo--color-picker-value-value="${initial}"`);
    press(slider("hue"), "ArrowRight");
    expect(slider("hue").getAttribute("aria-valuenow")).toBe(hue);
    expect(hex().value).toBe(expected);
    expect(field().value).toBe(expected);
  });

  it("leaves a modified arrow to the browser", async () => {
    // Alt+Arrow is a browser binding: the slider neither steps its channel nor
    // calls preventDefault().
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const event = keyEvent("ArrowRight", { altKey: true });
    press(slider("hue"), event);

    expect(event.defaultPrevented).toBe(false);
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("0");
    expect(hex().value).toBe("#ff0000");
  });

  it("jumps to channel bounds with Home and End", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    press(slider("hue"), "End");
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("360");
    press(slider("hue"), "Home");
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("0");
  });

  it("falls back to the channel range when a slider omits aria-valuemin/max", async () => {
    await startWithHueRange("");
    // The resolved pair is announced, so a reader never hears the slider role's
    // 0–100 default over a hue that reaches 360.
    expect(slider("hue").getAttribute("aria-valuemin")).toBe("0");
    expect(slider("hue").getAttribute("aria-valuemax")).toBe("360");
    press(slider("hue"), "End");
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("360");
    // Clamping still applies against the fallback maximum.
    press(slider("hue"), "ArrowRight");
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("360");
    press(slider("hue"), "Home");
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("0");
  });

  it("falls back to the channel range when aria-valuemax is blank", async () => {
    // A blank attribute coerces to 0 just like an absent one, so presence alone
    // cannot decide whether the author supplied a bound.
    await startWithHueRange('aria-valuemin="" aria-valuemax=""');
    expect(slider("hue").getAttribute("aria-valuemax")).toBe("360");
    press(slider("hue"), "End");
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("360");
  });

  it("keeps an authored range as the operable one", async () => {
    await startWithHueRange('aria-valuemin="0" aria-valuemax="180"');
    press(slider("hue"), "End");
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("180");
    expect(slider("hue").getAttribute("aria-valuemax")).toBe("180");
  });

  it.each(
    (["PageUp", "PageDown"] as const).flatMap((key) =>
      (
        [
          ["Alt", { altKey: true }],
          ["Ctrl", { ctrlKey: true }],
          ["Meta", { metaKey: true }],
          ["Shift", { shiftKey: true }],
          ["Alt+Shift", { altKey: true, shiftKey: true }],
          ["Ctrl+Shift", { ctrlKey: true, shiftKey: true }],
          ["Meta+Shift", { metaKey: true, shiftKey: true }],
        ] as const
      ).map(([modifier, init]) => [key, modifier, init] as const),
    ),
  )("yields an unassigned Page chord (%s, %s)", async (key, _modifier, init) => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const current = slider("lightness");
    current.focus();
    const seen: string[] = [];
    for (const name of [
      "stimeo--color-picker:change",
      "stimeo--color-picker:reconcile",
      "input",
      "change",
    ]) {
      root().addEventListener(name, () => seen.push(name));
    }
    const before = root().outerHTML;
    const rejected = press(current, key, init);
    expect(rejected.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(current);
    expect(root().outerHTML).toBe(before);
    expect(current.getAttribute("aria-valuenow")).toBe("50");
    expect(declaredValue()).toBe("#ff0000");
    expect(field().value).toBe("#ff0000");
    expect(hex().value).toBe("#ff0000");
    expect(color()).toBe("#ff0000");
    expect(seen).toEqual([]);

    expect(press(current, key).defaultPrevented).toBe(true);
    const expected = key === "PageUp" ? "#ff3333" : "#cc0000";
    expect(current.getAttribute("aria-valuenow")).toBe(key === "PageUp" ? "60" : "40");
    expect(field().value).toBe(expected);
    expect(hex().value).toBe(expected);
    expect(color()).toBe(expected);
    expect(document.activeElement).toBe(current);
    expect(seen).toEqual(["change", "stimeo--color-picker:change"]);
  });

  it("moves by a larger step on PageUp/PageDown", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    press(slider("saturation"), "PageDown");
    expect(slider("saturation").getAttribute("aria-valuenow")).toBe("90");
    press(slider("lightness"), "PageUp");
    expect(slider("lightness").getAttribute("aria-valuenow")).toBe("60");
  });

  it("steps down with the descending arrows", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    press(slider("saturation"), "ArrowDown");
    expect(slider("saturation").getAttribute("aria-valuenow")).toBe("99");
    press(slider("lightness"), "ArrowLeft");
    expect(slider("lightness").getAttribute("aria-valuenow")).toBe("49");
  });

  it("steps even when an ancestor already prevented the key", async () => {
    // Modified arrows are left to the browser, but a consumer that blanket-prevents
    // keydown does not disable the picker's own stepping.
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    root().addEventListener("keydown", (event) => event.preventDefault(), { capture: true });

    press(slider("hue"), "ArrowRight");

    expect(slider("hue").getAttribute("aria-valuenow")).toBe("1");
  });

  it("fills aria-valuetext from a slider's own template", async () => {
    // The announced wording belongs to the consumer, so a localized page is not
    // stuck with the built-in English.
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    slider("hue").setAttribute("data-value-text", "色相 {value} 度");

    press(slider("hue"), "ArrowRight");

    expect(slider("hue").getAttribute("aria-valuetext")).toBe("色相 1 度");
    expect(slider("saturation").getAttribute("aria-valuetext")).toBe("Saturation 100 percent");
  });

  it("fills every {value} in a template and leaves an unknown placeholder as written", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    slider("hue").setAttribute("data-value-text", "{value} of {value} {unit}");

    press(slider("hue"), "ArrowRight");

    expect(slider("hue").getAttribute("aria-valuetext")).toBe("1 of 1 {unit}");
  });

  it("syncs sliders from a valid hex input", async () => {
    await start();
    hex().value = "#00ff00";
    hex().dispatchEvent(new Event("change", { bubbles: true }));
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("120");
    expect(slider("saturation").getAttribute("aria-valuenow")).toBe("100");
    expect(color()).toBe("#00ff00");
  });

  it("expands shorthand hex (#RGB) on input", async () => {
    await start();
    hex().value = "#0f0";
    hex().dispatchEvent(new Event("change", { bubbles: true }));
    expect(color()).toBe("#00ff00");
  });

  it("rejects an invalid hex by restoring the last valid value", async () => {
    await start('data-stimeo--color-picker-value-value="#3366cc"');
    hex().value = "nonsense";
    hex().dispatchEvent(new Event("change", { bubbles: true }));
    expect(hex().value).toBe("#3366cc");
  });

  it("emits change with the hex value and rgba", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const detail: Array<{ value: string; rgba: { r: number; g: number; b: number; a: number } }> =
      [];
    root().addEventListener("stimeo--color-picker:change", (event) => {
      detail.push(
        (
          event as CustomEvent<{
            value: string;
            rgba: { r: number; g: number; b: number; a: number };
          }>
        ).detail,
      );
    });
    press(slider("lightness"), "Home"); // lightness 50 -> 0 turns the color black
    expect(detail.at(-1)?.value).toBe("#000000");
    expect(detail.at(-1)?.rgba).toEqual({ r: 0, g: 0, b: 0, a: 1 });
  });

  it("stays quiet when a key leaves the committed color where it is", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const details: Array<{ value: string }> = [];
    root().addEventListener("stimeo--color-picker:change", (event) => {
      details.push((event as CustomEvent<{ value: string }>).detail);
    });

    // End and Home move the hue between 0 and 360, which render the same red.
    press(slider("hue"), "End");
    press(slider("hue"), "Home");
    expect(details).toEqual([]);

    press(slider("lightness"), "End"); // lightness 50 -> 100 is white: a real move
    expect(details.map((detail) => detail.value)).toEqual(["#ffffff"]);
  });

  it("stays quiet when the same hex is confirmed again", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const details: Array<{ value: string }> = [];
    root().addEventListener("stimeo--color-picker:change", (event) => {
      details.push((event as CustomEvent<{ value: string }>).detail);
    });

    hex().value = "#ff0000";
    hex().dispatchEvent(new Event("change", { bubbles: true }));
    expect(details).toEqual([]);

    hex().value = "#00ff00";
    hex().dispatchEvent(new Event("change", { bubbles: true }));
    expect(details.map((detail) => detail.value)).toEqual(["#00ff00"]);
  });

  it("includes the alpha byte in the hex when alpha is enabled", async () => {
    await start(
      'data-stimeo--color-picker-value-value="#ff0000" data-stimeo--color-picker-alpha-value="true"',
      {
        alpha: true,
      },
    );
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("100");
    expect(hex().value).toBe("#ff0000ff");
    press(slider("alpha"), "Home");
    expect(hex().value).toBe("#ff000000");
  });

  it("reflects an opaque alpha slider for a translucent declaration while alpha is disabled", async () => {
    await start('data-stimeo--color-picker-value-value="#12345678"', { alpha: true });
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("100");
    hex().value = "#abcdef01";
    hex().dispatchEvent(new Event("change", { bubbles: true }));
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("100");
  });

  it("drops retained model alpha when an invalid declaration and alpha disable arrive together", async () => {
    await start(
      'data-stimeo--color-picker-value-value="#12345678" data-stimeo--color-picker-alpha-value="true"',
      { alpha: true },
    );
    root().setAttribute("data-stimeo--color-picker-value-value", "invalid");
    root().setAttribute("data-stimeo--color-picker-alpha-value", "false");
    await tick();
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("100");
    expect(field().value).toBe("#123456");
  });

  it("drops the alpha of an #RRGGBBAA initial value when alpha is disabled", async () => {
    // alpha defaults to false: a translucent initial value must be normalized to
    // opaque so the hex and the change event's rgba.a do not disagree.
    await start('data-stimeo--color-picker-value-value="#ff000080"');
    expect(hex().value).toBe("#ff0000");
    const detail: Array<{ rgba: { a: number } }> = [];
    root().addEventListener("stimeo--color-picker:change", (event) => {
      detail.push((event as CustomEvent<{ rgba: { a: number } }>).detail);
    });
    press(slider("lightness"), "Home"); // any move of the color; rgba.a must be 1 (opaque)
    expect(detail.at(-1)?.rgba.a).toBe(1);
  });

  it("keeps the alpha of an #RRGGBBAA value while the channel is enabled", async () => {
    await start(
      'data-stimeo--color-picker-value-value="#ff000080" data-stimeo--color-picker-alpha-value="true"',
      { alpha: true },
    );
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("50");
    expect(hex().value).toBe("#ff000080");
  });

  it("refuses slider edits on alpha while the channel is disabled", async () => {
    // The markup authors an alpha slider without enabling the channel: moving it
    // would leave the model translucent behind an opaque #RRGGBB.
    await start('data-stimeo--color-picker-value-value="#ffffff"', { alpha: true });
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("100");

    press(slider("alpha"), "ArrowDown");
    press(slider("alpha"), "PageDown");
    const press2 = pointerDown(track("alpha"), { clientX: 90, pointerId: 21 });

    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("100");
    expect(press2.defaultPrevented).toBe(false);

    const detail: Array<{ value: string; rgba: { a: number } }> = [];
    root().addEventListener("stimeo--color-picker:change", (event) => {
      detail.push((event as CustomEvent<{ value: string; rgba: { a: number } }>).detail);
    });
    press(slider("lightness"), "Home");
    expect(detail.at(-1)?.value).toBe("#000000");
    expect(detail.at(-1)?.rgba.a).toBe(1);
  });

  it("reads alpha at each press on the alpha slider", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"', { alpha: true });
    const alpha = track("alpha", 100);
    const refused = pointerDown(alpha, { clientX: 40, pointerId: 31 });
    pointerUp({ pointerId: 31 });
    expect(refused.defaultPrevented).toBe(false);
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("100");

    // The next press reads the channel switched on since the last one.
    root().setAttribute("data-stimeo--color-picker-alpha-value", "true");
    await tick();
    const taken = pointerDown(alpha, { clientX: 40, pointerId: 32 });
    pointerUp({ pointerId: 32 });
    expect(taken.defaultPrevented).toBe(true);
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("40");
    expect(hex().value).toBe("#ff000066");
  });

  it("ends a drag on the alpha slider when alpha is switched off, leaving the slider opaque", async () => {
    await start(
      'data-stimeo--color-picker-value-value="#ff0000" data-stimeo--color-picker-alpha-value="true"',
      { alpha: true },
    );
    const alpha = track("alpha", 100);
    const changes: string[] = [];
    const repairs: string[] = [];
    root().addEventListener("stimeo--color-picker:change", (event) => {
      changes.push((event as CustomEvent<{ value: string }>).detail.value);
    });
    root().addEventListener("stimeo--color-picker:reconcile", (event) => {
      repairs.push((event as CustomEvent<{ value: string }>).detail.value);
    });
    pointerDown(alpha, { clientX: 80, pointerId: 41 });
    // The drag reaches the model under this harness before the switch.
    pointerMove({ clientX: 60, pointerId: 41 });
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("60");
    expect(hex().value).toBe("#ff000099");

    root().setAttribute("data-stimeo--color-picker-alpha-value", "false");
    await tick();
    expect(hex().value).toBe("#ff0000");
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("100");

    // The slider edits nothing now, so the drag on it has ended.
    pointerMove({ clientX: 20, pointerId: 41 });
    pointerUp({ pointerId: 41 });
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("100");
    expect(hex().value).toBe("#ff0000");
    expect(declaredValue()).toBe("#ff000099");
    expect(changes).toEqual(["#ff0000cc", "#ff000099"]);
    expect(repairs).toEqual(["#ff0000"]);

    // The picker is free for the next press, on a channel it still edits.
    pointerDown(track("hue"), { clientX: 180, pointerId: 42 });
    pointerUp({ pointerId: 42 });
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("180");
  });

  it("keeps a drag on another channel when alpha is switched off", async () => {
    await start(
      'data-stimeo--color-picker-value-value="#ff0000" data-stimeo--color-picker-alpha-value="true"',
      { alpha: true },
    );
    pointerDown(track("hue"), { clientX: 90, pointerId: 43 });
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("90");

    root().setAttribute("data-stimeo--color-picker-alpha-value", "false");
    await tick();
    pointerMove({ clientX: 180, pointerId: 43 });
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("180");
    pointerUp({ pointerId: 43 });
  });

  it("drops the alpha the model carried when the channel is disabled at runtime", async () => {
    await start(
      'data-stimeo--color-picker-value-value="#ff0000" data-stimeo--color-picker-alpha-value="true"',
      { alpha: true },
    );
    press(slider("alpha"), "PageDown");
    expect(hex().value).toBe("#ff0000e6");

    const repairs: Array<{ value: string; rgba: { a: number } }> = [];
    root().addEventListener("stimeo--color-picker:reconcile", (event) => {
      repairs.push((event as CustomEvent<{ value: string; rgba: { a: number } }>).detail);
    });
    root().setAttribute("data-stimeo--color-picker-alpha-value", "false");
    await tick();

    expect(hex().value).toBe("#ff0000");
    expect(repairs.at(-1)?.rgba.a).toBe(1);
    expect(slider("alpha").getAttribute("aria-valuenow")).toBe("100");
  });

  it("sets a channel from a pointer press on the slider", async () => {
    await start('data-stimeo--color-picker-value-value="#000000"');
    const hue = slider("hue");
    hue.getBoundingClientRect = () => new DOMRect(0, 0, 360, 10);
    hue.dispatchEvent(new PointerEvent("pointerdown", { clientX: 180, bubbles: true }));
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("180");
  });

  it("moves focus to the slider a primary press starts a drag on", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const hue = track("hue");

    const event = pointerDown(hue, { clientX: 180, pointerId: 20 });

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(hue);
    pointerUp({ pointerId: 20 });
  });

  it("owns the initiating pointer through movement and termination", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const hue = track("hue");
    pointerDown(hue, { clientX: 180, pointerId: 7 });
    expect(hue.getAttribute("aria-valuenow")).toBe("180");

    // A second finger neither steers the drag nor cuts it short.
    pointerMove({ clientX: 0, pointerId: 8 });
    pointerUp({ pointerId: 8 });
    expect(hue.getAttribute("aria-valuenow")).toBe("180");

    // An off-centre coordinate also pins the direction of the mapping.
    pointerMove({ clientX: 90, pointerId: 7 });
    expect(hue.getAttribute("aria-valuenow")).toBe("90");

    pointerUp({ pointerId: 7 });
    pointerMove({ clientX: 0, pointerId: 7 });
    expect(hue.getAttribute("aria-valuenow")).toBe("90");
  });

  it("keeps the drag alive when the slider loses pointer capture", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const hue = track("hue");
    pointerDown(hue, { clientX: 180, pointerId: 13 });
    expect(hue.getAttribute("aria-valuenow")).toBe("180");

    // Pointer capture is delivery, not lifetime: a consumer re-inserting the
    // owner mid-gesture releases it, and the document listeners keep the pointer.
    hue.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 13, bubbles: true }));
    pointerMove({ clientX: 90, pointerId: 13 });
    expect(hue.getAttribute("aria-valuenow")).toBe("90");

    pointerUp({ pointerId: 13 });
  });

  it("ends the drag when its own pointer is cancelled", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const hue = track("hue");
    pointerDown(hue, { clientX: 180, pointerId: 9 });

    document.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 9, bubbles: true }));
    pointerMove({ clientX: 0, pointerId: 9 });

    expect(hue.getAttribute("aria-valuenow")).toBe("180");
  });

  it("ignores a secondary pointer button without moving or focusing", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const hue = track("hue");

    const event = pointerDown(hue, { button: 2, clientX: 180, pointerId: 10 });

    expect(event.defaultPrevented).toBe(false);
    expect(hue.getAttribute("aria-valuenow")).toBe("0");
    expect(document.activeElement).not.toBe(hue);
  });

  it("keeps a live drag on its own slider when another slider is pressed", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const hue = track("hue");
    const saturation = track("saturation");
    pointerDown(hue, { clientX: 180, pointerId: 11 });

    pointerDown(saturation, { clientX: 90, pointerId: 12 });
    expect(saturation.getAttribute("aria-valuenow")).toBe("100");

    pointerMove({ clientX: 90, pointerId: 11 });
    expect(hue.getAttribute("aria-valuenow")).toBe("90");
  });

  it("ends a drag whose slider stops being a target", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const hue = track("hue");
    pointerDown(hue, { clientX: 180, pointerId: 13 });
    expect(hex().value).toBe("#00ffff");

    hue.remove();
    await tick();
    pointerMove({ clientX: 0, pointerId: 13 });

    expect(hex().value).toBe("#00ffff");
  });

  it("frees the picker for the next drag as soon as its slider leaves", async () => {
    // Waiting for a move to notice the removal would keep the gesture nominally
    // live, and the next press on another channel would be refused.
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    pointerDown(track("hue"), { clientX: 180, pointerId: 18 });
    slider("hue").remove();
    await tick();

    const saturation = track("saturation");
    pointerDown(saturation, { clientX: 90, pointerId: 19 });

    expect(saturation.getAttribute("aria-valuenow")).toBe("25");
  });

  it("ends the drag at a move that finds its slider detached before the removal is observed", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const hue = track("hue");
    pointerDown(hue, { clientX: 180, pointerId: 21 });
    // Stimulus observes the removal a microtask later; this move reaches the drag first.
    hue.remove();
    pointerMove({ clientX: 0, pointerId: 21 });

    const saturation = track("saturation");
    pointerDown(saturation, { clientX: 90, pointerId: 22 });

    expect(saturation.getAttribute("aria-valuenow")).toBe("25");
  });

  it("keeps a drag alive when a different slider leaves", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const hue = track("hue");
    pointerDown(hue, { clientX: 180, pointerId: 17 });

    slider("lightness").remove();
    await tick();
    pointerMove({ clientX: 90, pointerId: 17 });

    expect(hue.getAttribute("aria-valuenow")).toBe("90");
  });

  it("leaves a press on a zero-width track to the page", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const hue = track("hue", 0);

    const event = pointerDown(hue, { clientX: 40, pointerId: 14 });
    expect(event.defaultPrevented).toBe(false);
    expect(hue.getAttribute("aria-valuenow")).toBe("0");

    // No drag opened, so a later move does not reach the model either.
    hue.getBoundingClientRect = () => new DOMRect(0, 0, 360, 10);
    pointerMove({ clientX: 90, pointerId: 14 });
    expect(hue.getAttribute("aria-valuenow")).toBe("0");
  });

  it("ignores a slider whose data-channel is not a channel", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const stray = track("saturation");
    stray.setAttribute("data-channel", "chroma");

    press(stray, "ArrowRight");
    pointerDown(stray, { clientX: 90, pointerId: 15 });
    press(slider("hue"), "ArrowRight"); // a repaint that must skip the stray slider

    expect(stray.getAttribute("aria-valuenow")).toBe("100");
  });

  it("ignores a slider whose data-channel names an inherited object key", async () => {
    // `toString` lives on Object.prototype: a prototype-aware lookup would index
    // the model with a function and announce its source.
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const stray = track("saturation");
    stray.setAttribute("data-channel", "toString");

    press(stray, "ArrowRight");
    pointerDown(stray, { clientX: 90, pointerId: 16 });
    press(slider("hue"), "ArrowRight");

    expect(stray.getAttribute("aria-valuenow")).toBe("100");
    expect(stray.getAttribute("aria-valuetext")).toBe("Saturation 100 percent");
  });

  it("ignores a hex confirmation from an input without the hex target declaration", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--color-picker" data-stimeo--color-picker-value-value="#ff0000">
        <div role="slider" aria-label="Hue" data-channel="hue" tabindex="0"
             data-stimeo--color-picker-target="slider"
             data-action="keydown->stimeo--color-picker#onKeydown"></div>
        <input type="text" aria-label="Hex color"
               data-action="change->stimeo--color-picker#onHexInput" />
      </div>`;
    application = Application.start();
    application.register("stimeo--color-picker", ColorPickerController);
    await tick();

    const input = document.querySelector("input") as HTMLInputElement;
    input.value = "#00ff00";
    input.dispatchEvent(new Event("change", { bubbles: true }));

    expect(slider("hue").getAttribute("aria-valuenow")).toBe("0");
  });

  it("removes drag listeners on disconnect so a later pointermove is ignored", async () => {
    await start('data-stimeo--color-picker-value-value="#000000"');
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--color-picker",
    ) as ColorPickerController;
    const hue = slider("hue");
    hue.getBoundingClientRect = () => new DOMRect(0, 0, 360, 10);
    hue.dispatchEvent(new PointerEvent("pointerdown", { clientX: 180, bubbles: true }));
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("180");

    controller.disconnect();
    document.dispatchEvent(new PointerEvent("pointermove", { clientX: 0, bubbles: true }));
    expect(slider("hue").getAttribute("aria-valuenow")).toBe("180");
  });

  it("has no machine-detectable a11y violations", async () => {
    await start('data-stimeo--color-picker-value-value="#3366cc"');
    await expectNoA11yViolations(root());
  });

  // A gradient written `to right` does not mirror, so nothing may follow the
  // writing direction unless the consumer says their tracks do. `dir="rtl"` is
  // the authoring contract, but happy-dom does not resolve it into the computed
  // style, so the direction is set as an inline style instead.
  describe("writing direction", () => {
    /** One complete press: a drag stays owned until its own pointer ends it. */
    const pressHue = (clientX: number) => {
      pointerDown(track("hue"), { clientX, pointerId: 1 });
      pointerUp({ pointerId: 1 });
    };

    it("ignores RTL when the tracks were not declared logical", async () => {
      await start('data-stimeo--color-picker-value-value="#000000"');
      slider("hue").style.direction = "rtl";

      pressHue(180);
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("180");

      press(slider("hue"), "ArrowLeft");
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("179");
    });

    it("reads the pointer from the right edge on logical tracks under RTL", async () => {
      await start(
        'data-stimeo--color-picker-value-value="#000000" data-stimeo--color-picker-logical-track-value="true"',
      );
      slider("hue").style.direction = "rtl";

      pressHue(180);
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("180");

      pressHue(0);
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("360");
    });

    it("keeps the direction a drag started with when logicalTrack changes, and reads it anew at the next press", async () => {
      await start('data-stimeo--color-picker-value-value="#000000"');
      slider("hue").style.direction = "rtl";
      pointerDown(track("hue"), { clientX: 90, pointerId: 2 });
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("90");

      root().setAttribute("data-stimeo--color-picker-logical-track-value", "true");
      await tick();
      // The live drag keeps the physical mapping it resolved at its press.
      pointerMove({ clientX: 0, pointerId: 2 });
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("0");
      pointerUp({ pointerId: 2 });

      pressHue(0);
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("360");
    });

    it("trades the horizontal arrows on logical tracks under RTL", async () => {
      await start(
        'data-stimeo--color-picker-value-value="#000000" data-stimeo--color-picker-logical-track-value="true"',
      );
      slider("hue").style.direction = "rtl";

      press(slider("hue"), "ArrowLeft");
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("1");

      press(slider("hue"), "ArrowRight");
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("0");

      // The vertical pair names an axis the writing direction does not mirror.
      press(slider("hue"), "ArrowUp");
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("1");
    });

    it("resolves each channel's direction independently and reads changes at the next key", async () => {
      await start(
        'data-stimeo--color-picker-value-value="#000000" data-stimeo--color-picker-logical-track-value="true"',
      );
      root().style.direction = "ltr";
      slider("hue").style.direction = "rtl";
      slider("saturation").style.direction = "ltr";
      press(slider("hue"), "ArrowLeft");
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("1");
      press(slider("saturation"), "ArrowRight");
      expect(slider("saturation").getAttribute("aria-valuenow")).toBe("1");
      slider("hue").style.direction = "ltr";
      press(slider("hue"), "ArrowRight");
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("2");
    });

    it("keeps a channel drag's direction until that pointer ends", async () => {
      await start(
        'data-stimeo--color-picker-value-value="#000000" data-stimeo--color-picker-logical-track-value="true"',
      );
      slider("hue").style.direction = "rtl";
      pointerDown(track("hue"), { clientX: 270, pointerId: 5 });
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("90");
      slider("hue").style.direction = "ltr";
      pointerMove({ clientX: 90, pointerId: 5 });
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("270");
      pointerUp({ pointerId: 5 });
      pressHue(90);
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("90");
    });
  });

  // Speech-order check: the hue slider announces its role, name, orientation, bounds,
  // and value text, so a dropped role or name surfaces as a diff.
  it("announces the hue slider role, name, and value text", async () => {
    await start('data-stimeo--color-picker-value-value="#ff0000"');
    const phrases = await captureSpeech({ container: slider("hue"), steps: 0 });
    expect(phrases).toEqual([
      "slider, Hue, orientated horizontally, max value 360, min value 0, current value Hue 0 degrees",
    ]);
  });

  it("follows alpha swapped in place by a morph", async () => {
    // Turning alpha off drops it from the emitted hex. A morph, like the attribute write
    // here, changes the Value on a connected element, so `connect()` does not run again.
    await start(
      'data-stimeo--color-picker-value-value="#3366ccff" data-stimeo--color-picker-alpha-value="true"',
    );
    expect(hex().value.length).toBe(9);
    root().setAttribute("data-stimeo--color-picker-alpha-value", "false");
    await tick();
    expect(hex().value.length).toBe(7);
  });

  it("reports a color dropped by a runtime alpha switch as reconcile, not change", async () => {
    await start(
      'data-stimeo--color-picker-value-value="#3366ccff" data-stimeo--color-picker-alpha-value="true"',
    );
    const changes: unknown[] = [];
    const repairs: Array<{ value: string }> = [];
    root().addEventListener("stimeo--color-picker:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    root().addEventListener("stimeo--color-picker:reconcile", (event) => {
      repairs.push((event as CustomEvent).detail);
    });

    root().setAttribute("data-stimeo--color-picker-alpha-value", "false");
    await tick();

    // The alpha channel left the model by configuration, not by a drag or a type.
    expect(repairs.map((detail) => detail.value)).toEqual(["#3366cc"]);
    expect(changes).toEqual([]);
  });

  it("emits nothing at connect, so a mount is never read as an edit", async () => {
    const events: string[] = [];
    document.addEventListener("stimeo--color-picker:change", () => events.push("change"));
    document.addEventListener("stimeo--color-picker:reconcile", () => events.push("reconcile"));

    await start('data-stimeo--color-picker-value-value="#3366cc"');

    expect(events).toEqual([]);
  });

  it("normalizes the declared value for display at connect, leaving the Value as written", async () => {
    const events: string[] = [];
    document.addEventListener("stimeo--color-picker:change", () => events.push("change"));
    document.addEventListener("stimeo--color-picker:reconcile", () => events.push("reconcile"));

    await start('data-stimeo--color-picker-value-value="#0F0"');

    expect(hex().value).toBe("#00ff00");
    expect(field().value).toBe("#00ff00");
    expect(declaredValue()).toBe("#0F0");
    expect(events).toEqual([]);
  });

  it("announces the channel range even when the markup omits the bounds", async () => {
    await startWithHueRange("");
    const phrases = await captureSpeech({ container: slider("hue"), steps: 0 });
    expect(phrases).toEqual([
      "slider, Hue, orientated horizontally, max value 360, min value 0, current value Hue 0 degrees",
    ]);
  });

  describe("declarative color", () => {
    it("writes the settled color back into the value Value", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');

      press(slider("lightness"), "End"); // white

      expect(declaredValue()).toBe("#ffffff");
      expect(field().value).toBe("#ffffff");
    });

    it("keeps the color the user picked across a Turbo cache restore", async () => {
      await start('data-stimeo--color-picker-value-value="#3366cc"');
      hex().value = "#ff0000";
      hex().dispatchEvent(new Event("change", { bubbles: true }));

      // Turbo snapshots the live DOM and replays that markup on the way back.
      const snapshot = root().outerHTML;
      disconnectAndStopApplication(application);
      document.body.innerHTML = snapshot;
      application = Application.start();
      application.register("stimeo--color-picker", ColorPickerController);
      await tick();

      expect(hex().value).toBe("#ff0000");
      expect(field().value).toBe("#ff0000");
      expect(slider("hue").getAttribute("aria-valuenow")).toBe("0");
      expect(slider("saturation").getAttribute("aria-valuenow")).toBe("100");
      expect(color()).toBe("#ff0000");
    });

    it("adopts a color a morph put in the value Value and reports reconcile", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const changes: unknown[] = [];
      const repairs: Array<{
        value: string;
        rgba: { r: number; g: number; b: number; a: number };
      }> = [];
      root().addEventListener("stimeo--color-picker:change", (event) => {
        changes.push((event as CustomEvent).detail);
      });
      root().addEventListener("stimeo--color-picker:reconcile", (event) => {
        repairs.push((event as CustomEvent).detail);
      });

      root().setAttribute("data-stimeo--color-picker-value-value", "#00ff00");
      await tick();

      expect(slider("hue").getAttribute("aria-valuenow")).toBe("120");
      expect(hex().value).toBe("#00ff00");
      expect(color()).toBe("#00ff00");
      expect(repairs.map((detail) => detail.value)).toEqual(["#00ff00"]);
      // The repair detail carries the same shape a user edit reports.
      expect(repairs.at(-1)?.rgba).toEqual({ r: 0, g: 255, b: 0, a: 1 });
      expect(changes).toEqual([]);
    });

    it("stays quiet when a morph restates the color already shown", async () => {
      await start('data-stimeo--color-picker-value-value="#00ff00"');
      const events: string[] = [];
      root().addEventListener("stimeo--color-picker:change", () => events.push("change"));
      root().addEventListener("stimeo--color-picker:reconcile", () => events.push("reconcile"));

      root().setAttribute("data-stimeo--color-picker-value-value", "#0f0");
      await tick();

      expect(hex().value).toBe("#00ff00");
      expect(declaredValue()).toBe("#0f0");
      expect(events).toEqual([]);
    });

    it("keeps the color on screen and the Value as written when the page writes no color", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const events: string[] = [];
      root().addEventListener("stimeo--color-picker:change", () => events.push("change"));
      root().addEventListener("stimeo--color-picker:reconcile", () => events.push("reconcile"));

      root().setAttribute("data-stimeo--color-picker-value-value", "not-a-color");
      await tick();

      expect(hex().value).toBe("#ff0000");
      expect(declaredValue()).toBe("not-a-color");
      expect(events).toEqual([]);
    });

    it("draws the color it drew last when the same instance connects again under a value naming no color", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const element = root();
      const controllerOf = () =>
        application.getControllerForElementAndIdentifier(element, "stimeo--color-picker");
      const instance = controllerOf();
      const events: string[] = [];
      element.addEventListener("stimeo--color-picker:change", () => events.push("change"));
      element.addEventListener("stimeo--color-picker:reconcile", () => events.push("reconcile"));
      element.setAttribute("data-stimeo--color-picker-value-value", "not-a-color");
      await tick();

      element.removeAttribute("data-controller");
      await tick();
      expect(controllerOf()).toBeNull();
      element.setAttribute("data-controller", "stimeo--color-picker");
      await tick();

      expect(controllerOf()).toBe(instance);
      expect(hex().value).toBe("#ff0000");
      expect(field().value).toBe("#ff0000");
      expect(color()).toBe("#ff0000");
      expect(slider("saturation").getAttribute("aria-valuenow")).toBe("100");
      expect(slider("lightness").getAttribute("aria-valuenow")).toBe("50");
      expect(declaredValue()).toBe("not-a-color");
      expect(events).toEqual([]);
    });

    it("draws the default color when a Turbo cache restore connects a new instance under a value naming no color", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      root().setAttribute("data-stimeo--color-picker-value-value", "not-a-color");
      await tick();
      expect(color()).toBe("#ff0000");

      // Turbo snapshots the live DOM and replays that markup on the way back.
      const snapshot = root().outerHTML;
      disconnectAndStopApplication(application);
      document.body.innerHTML = snapshot;
      application = Application.start();
      application.register("stimeo--color-picker", ColorPickerController);
      await tick();

      expect(hex().value).toBe("#000000");
      expect(field().value).toBe("#000000");
      expect(color()).toBe("#000000");
      expect(slider("saturation").getAttribute("aria-valuenow")).toBe("0");
      expect(slider("lightness").getAttribute("aria-valuenow")).toBe("0");
      expect(declaredValue()).toBe("not-a-color");
    });

    it("leaves the Value as the page wrote it when alpha is switched off", async () => {
      await start(
        'data-stimeo--color-picker-value-value="#ff000080" data-stimeo--color-picker-alpha-value="true"',
        { alpha: true },
      );
      const repairs: string[] = [];
      root().addEventListener("stimeo--color-picker:reconcile", (event) => {
        repairs.push((event as CustomEvent<{ value: string }>).detail.value);
      });

      root().setAttribute("data-stimeo--color-picker-alpha-value", "false");
      await tick();

      expect(hex().value).toBe("#ff0000");
      expect(declaredValue()).toBe("#ff000080");
      expect(repairs).toEqual(["#ff0000"]);
    });

    it("gives the declared translucency back once alpha is switched on again", async () => {
      await start(
        'data-stimeo--color-picker-value-value="#ff000080" data-stimeo--color-picker-alpha-value="true"',
        { alpha: true },
      );
      const repairs: string[] = [];
      root().addEventListener("stimeo--color-picker:reconcile", (event) => {
        repairs.push((event as CustomEvent<{ value: string }>).detail.value);
      });

      root().setAttribute("data-stimeo--color-picker-alpha-value", "false");
      await tick();
      root().setAttribute("data-stimeo--color-picker-alpha-value", "true");
      await tick();

      expect(hex().value).toBe("#ff000080");
      expect(slider("alpha").getAttribute("aria-valuenow")).toBe("50");
      expect(repairs).toEqual(["#ff0000", "#ff000080"]);
    });

    it("writes the user's color into the Value before the field reports it", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const seenByField: Array<string | null> = [];
      field().addEventListener("change", () => seenByField.push(declaredValue()));

      press(slider("lightness"), "End"); // white

      expect(seenByField).toEqual(["#ffffff"]);
    });

    it("keeps a gray's hue and saturation while the user edits it", async () => {
      // Black serializes to `#000000` whatever its hue is, so re-seeding from the
      // controller's own write-back would silently reset the other channels.
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      press(slider("lightness"), "Home"); // black, hue and saturation still 0/100
      await tick();

      expect(slider("hue").getAttribute("aria-valuenow")).toBe("0");
      expect(slider("saturation").getAttribute("aria-valuenow")).toBe("100");

      press(slider("lightness"), "End"); // back up to white through the same hue
      expect(hex().value).toBe("#ffffff");
      expect(slider("saturation").getAttribute("aria-valuenow")).toBe("100");
    });
  });

  describe("runtime targets", () => {
    /** A channel slider built at runtime, as a lazily rendered form would insert it. */
    const buildSlider = (channel: string, label: string) => {
      const element = document.createElement("div");
      element.setAttribute("role", "slider");
      element.setAttribute("aria-label", label);
      element.setAttribute("data-channel", channel);
      element.setAttribute("tabindex", "0");
      element.setAttribute("aria-valuenow", "7");
      element.setAttribute("data-stimeo--color-picker-target", "slider");
      return element;
    };

    it("hydrates a channel slider added at runtime", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const added = buildSlider("hue", "Hue");

      root().append(added);
      await tick();

      expect(added.getAttribute("aria-valuenow")).toBe("0");
      expect(added.getAttribute("aria-valuetext")).toBe("Hue 0 degrees");
      expect(added.getAttribute("aria-valuemin")).toBe("0");
      expect(added.getAttribute("aria-valuemax")).toBe("360");
    });

    it("hydrates an arriving slider in the repaint pass its callback schedules", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const picker = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--color-picker",
      ) as ColorPickerController;
      const added = buildSlider("lightness", "Lightness");

      root().append(added);
      // The callback Stimulus makes for the inserted slider is called here directly,
      // so the repaint pass it schedules runs within the microtask flush below.
      picker.sliderTargetConnected();
      await flushMicrotasks();

      expect(added.getAttribute("aria-valuenow")).toBe("50");
      expect(added.getAttribute("aria-valuetext")).toBe("Lightness 50 percent");
      expect(added.getAttribute("aria-valuemin")).toBe("0");
      expect(added.getAttribute("aria-valuemax")).toBe("100");
    });

    it("reports nothing for a slider that arrives with the color already shown", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const events: string[] = [];
      root().addEventListener("stimeo--color-picker:change", () => events.push("change"));
      root().addEventListener("stimeo--color-picker:reconcile", () => events.push("reconcile"));
      const added = buildSlider("lightness", "Lightness");

      root().append(added);
      await tick();
      slider("saturation").replaceWith(buildSlider("saturation", "Saturation"));
      await tick();

      expect(added.getAttribute("aria-valuenow")).toBe("50");
      expect(slider("saturation").getAttribute("aria-valuenow")).toBe("100");
      expect(events).toEqual([]);
    });

    it("hydrates a channel slider swapped in place", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const replacement = buildSlider("saturation", "Saturation");

      slider("saturation").replaceWith(replacement);
      await tick();

      expect(replacement.getAttribute("aria-valuenow")).toBe("100");
      expect(replacement.getAttribute("aria-valuetext")).toBe("Saturation 100 percent");
    });

    it("fills a hex input, form field, and preview added at runtime", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      hex().remove();
      const input = document.createElement("input");
      input.type = "text";
      input.setAttribute("data-stimeo--color-picker-target", "hex");
      const submitted = document.createElement("input");
      submitted.type = "hidden";
      submitted.setAttribute("data-stimeo--color-picker-target", "field");
      const swatch = document.createElement("div");
      swatch.setAttribute("data-stimeo--color-picker-target", "preview");

      root().append(input, submitted, swatch);
      await tick();

      expect(input.value).toBe("#ff0000");
      expect(submitted.value).toBe("#ff0000");
      expect(color(swatch)).toBe("#ff0000");
    });

    it("fills a form field and preview added at runtime beside the hex input in use", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const submitted = document.createElement("input");
      submitted.type = "hidden";
      submitted.setAttribute("data-stimeo--color-picker-target", "field");
      const swatch = document.createElement("div");
      swatch.setAttribute("data-stimeo--color-picker-target", "preview");

      root().append(submitted, swatch);
      await tick();

      expect(submitted.value).toBe("#ff0000");
      expect(color(swatch)).toBe("#ff0000");
    });

    /** Inserts an empty copy of the hex input after it and lets Stimulus connect the copy. */
    const addHexSuccessor = async () => {
      const original = hex();
      const successor = original.cloneNode() as HTMLInputElement;
      successor.value = "";
      original.after(successor);
      await tick();
      return { original, successor };
    };

    it("fills a hex input that stays after an earlier one leaves with the color moved meanwhile", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const { original, successor } = await addHexSuccessor();
      expect(successor.value).toBe("");
      press(slider("hue"), "ArrowRight");
      expect(original.value).toBe("#ff0400");
      original.remove();
      await tick();

      expect(hex()).toBe(successor);
      expect(successor.value).toBe("#ff0400");
    });

    it("fills a hex input that stays after an earlier one leaves with a color the page moved to", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const { original, successor } = await addHexSuccessor();
      root().setAttribute("data-stimeo--color-picker-value-value", "#00ff00");
      await tick();
      expect(original.value).toBe("#00ff00");
      original.remove();
      await tick();

      expect(hex()).toBe(successor);
      expect(successor.value).toBe("#00ff00");
    });

    it("fills the staying hex input without a report or a native change", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const { original, successor } = await addHexSuccessor();
      press(slider("hue"), "ArrowRight");
      await tick();
      const events: string[] = [];
      for (const type of ["change", "reconcile"]) {
        root().addEventListener(`stimeo--color-picker:${type}`, () => events.push(type));
      }
      const commits = captureFieldCommits();

      original.remove();
      await tick();
      commits.stop();

      expect(successor.value).toBe("#ff0400");
      expect(events).toEqual([]);
      expect(commits.seen).toEqual([]);
    });

    it("keeps working when its only hex input leaves", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      hex().remove();
      await tick();
      press(slider("hue"), "ArrowRight");

      expect(field().value).toBe("#ff0400");
    });

    /**
     * Commits `text` in `input` the way its bound `change` does: it dispatches the
     * event and also makes the `onHexInput` call with it directly, so the commit does
     * not rest on the action binding of an appended input.
     */
    const commitIn = (input: HTMLInputElement, text: string) => {
      const picker = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--color-picker",
      ) as ColorPickerController;
      input.value = text;
      const event = new Event("change", { bubbles: true });
      input.dispatchEvent(event);
      picker.onHexInput(event);
    };

    it("reads a color committed in a hex input that waits behind the one in use", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const { original, successor } = await addHexSuccessor();
      const changes: string[] = [];
      root().addEventListener("stimeo--color-picker:change", (event) => {
        changes.push((event as CustomEvent<{ value: string }>).detail.value);
      });

      commitIn(successor, "#0F0");

      expect(changes).toEqual(["#00ff00"]);
      expect(field().value).toBe("#00ff00");
      expect(declaredValue()).toBe("#00ff00");
      expect(successor.value).toBe("#00ff00");
      expect(original.value).toBe("#00ff00");
    });

    it("reads a color committed while the attribute is away and another hex input is first", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const { original, successor } = await addHexSuccessor();

      gap.withoutAttribute(original, "data-stimeo--color-picker-target", () =>
        commitIn(original, "#0F0"),
      );
      await tick();

      expect(field().value).toBe("#00ff00");
      expect(original.value).toBe("#00ff00");
      expect(successor.value).toBe("#00ff00");
    });

    it("restores the last valid color into the hex input an invalid entry was committed in", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const { original, successor } = await addHexSuccessor();

      commitIn(successor, "not a color");

      expect(successor.value).toBe("#ff0000");
      expect(original.value).toBe("#ff0000");
      expect(field().value).toBe("#ff0000");
    });

    it("commits nothing for a change that no hex input dispatched", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const picker = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--color-picker",
      ) as ColorPickerController;
      const changes: string[] = [];
      root().addEventListener("stimeo--color-picker:change", () => changes.push("change"));
      hex().value = "#00ff00";
      const event = new Event("change", { bubbles: true });
      field().dispatchEvent(event);

      picker.onHexInput(event);

      expect(changes).toEqual([]);
      expect(field().value).toBe("#ff0000");
      expect(hex().value).toBe("#00ff00");
    });

    it("does nothing when the action is called without an event and there is no hex input", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const picker = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--color-picker",
      ) as ColorPickerController;
      hex().remove();
      await tick();

      expect(() => picker.onHexInput()).not.toThrow();
      expect(field().value).toBe("#ff0000");
    });

    it("reads the hex input in use when the action is called without an event", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const picker = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--color-picker",
      ) as ColorPickerController;
      hex().value = "#00ff00";

      picker.onHexInput();

      expect(field().value).toBe("#00ff00");
      expect(hex().value).toBe("#00ff00");
    });
  });

  /**
   * The hex input is where the reader types a color, and the text they typed is
   * theirs until they commit it. A repaint the page drives writes the input only
   * when the color it shows moves; a repaint that leaves the color where it is
   * leaves the typing alone.
   */
  describe("text typed into the hex input", () => {
    /** Types `text` into the focused hex input without committing it. */
    const typeUncommitted = (text: string) => {
      hex().focus();
      hex().value = text;
      hex().dispatchEvent(new InputEvent("input", { bubbles: true }));
    };

    /** Every `change` and `reconcile` the root dispatches, as `type value`. */
    const reports = () => {
      const seen: string[] = [];
      for (const type of ["change", "reconcile"]) {
        root().addEventListener(`stimeo--color-picker:${type}`, (event) => {
          seen.push(`${type} ${(event as CustomEvent<{ value: string }>).detail.value}`);
        });
      }
      return seen;
    };

    it("stays when a slider arrives", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const picker = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--color-picker",
      ) as ColorPickerController;
      const seen = reports();
      typeUncommitted("#12");
      const added = document.createElement("div");
      added.setAttribute("role", "slider");
      added.setAttribute("aria-label", "Lightness");
      added.setAttribute("data-channel", "lightness");
      added.setAttribute("data-stimeo--color-picker-target", "slider");

      root().append(added);
      // The callback Stimulus makes for the inserted slider is also called here
      // directly, so the repaint it schedules is queued before the tick below.
      picker.sliderTargetConnected();
      await tick();

      expect(added.getAttribute("aria-valuenow")).toBe("50");
      expect(hex().value).toBe("#12");
      expect(document.activeElement).toBe(hex());
      expect(seen).toEqual([]);
    });

    it("stays in a hex input that arrived after the color moved without one, when a slider arrives", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const picker = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--color-picker",
      ) as ColorPickerController;
      const seen = reports();
      hex().remove();
      await tick();
      // The reader moves the color while the picker has no hex input.
      press(slider("hue"), "ArrowRight");

      const input = document.createElement("input");
      input.type = "text";
      input.setAttribute("aria-label", "Hex color");
      input.setAttribute("data-stimeo--color-picker-target", "hex");
      root().append(input);
      await tick();
      expect(input.value).toBe("#ff0400");

      typeUncommitted("#12");
      const added = document.createElement("div");
      added.setAttribute("role", "slider");
      added.setAttribute("aria-label", "Lightness");
      added.setAttribute("data-channel", "lightness");
      added.setAttribute("data-stimeo--color-picker-target", "slider");
      root().append(added);
      picker.sliderTargetConnected();
      await tick();

      expect(input.value).toBe("#12");
      expect(document.activeElement).toBe(input);
      expect(seen).toEqual(["change #ff0400"]);
    });

    /** Appends a lightness slider and runs the repaint its arrival schedules. */
    const addSliderAndRepaint = async () => {
      const picker = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--color-picker",
      ) as ColorPickerController;
      const added = document.createElement("div");
      added.setAttribute("role", "slider");
      added.setAttribute("aria-label", "Lightness");
      added.setAttribute("data-channel", "lightness");
      added.setAttribute("data-stimeo--color-picker-target", "slider");
      root().append(added);
      // The callback Stimulus makes for the inserted slider is also called here
      // directly, so the repaint it schedules is queued before the tick below.
      picker.sliderTargetConnected();
      await tick();
      return added;
    };

    it("stays in the first hex input while a later one waits beside it, when a slider arrives", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const seen = reports();
      const first = hex();
      const later = first.cloneNode() as HTMLInputElement;
      later.value = "";
      first.after(later);
      await tick();
      expect(later.value).toBe("");
      typeUncommitted("#12");

      const added = await addSliderAndRepaint();

      expect(added.getAttribute("aria-valuenow")).toBe("50");
      expect(first.value).toBe("#12");
      expect(document.activeElement).toBe(first);
      expect(seen).toEqual([]);
    });

    it("stays in a hex input that took over from an earlier one, when a slider arrives", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const earlier = hex();
      const later = earlier.cloneNode() as HTMLInputElement;
      later.value = "";
      earlier.after(later);
      await tick();
      press(slider("hue"), "ArrowRight");
      earlier.remove();
      await tick();
      expect(later.value).toBe("#ff0400");
      const seen = reports();
      typeUncommitted("#12");

      const added = await addSliderAndRepaint();

      expect(added.getAttribute("aria-valuenow")).toBe("50");
      expect(later.value).toBe("#12");
      expect(seen).toEqual([]);
    });

    it("stays when alpha is declared again in the state it already has", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const seen = reports();
      typeUncommitted("#12");

      root().setAttribute("data-stimeo--color-picker-alpha-value", "false");
      await tick();

      expect(hex().value).toBe("#12");
      expect(seen).toEqual([]);
    });

    it("stays when the page writes the color on screen in another spelling", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const seen = reports();
      typeUncommitted("#12");

      root().setAttribute("data-stimeo--color-picker-value-value", "#f00");
      await tick();

      expect(hex().value).toBe("#12");
      expect(seen).toEqual([]);
    });

    it("gives way to a color the page moves to", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const seen = reports();
      typeUncommitted("#12");

      root().setAttribute("data-stimeo--color-picker-value-value", "#00ff00");
      await tick();

      expect(hex().value).toBe("#00ff00");
      expect(seen).toEqual(["reconcile #00ff00"]);
    });

    it("gives way to a hex that enabling alpha moves", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const seen = reports();
      typeUncommitted("#12");

      root().setAttribute("data-stimeo--color-picker-alpha-value", "true");
      await tick();

      expect(hex().value).toBe("#ff0000ff");
      expect(seen).toEqual(["reconcile #ff0000ff"]);
    });

    it("is normalized when the reader commits the color on screen in another spelling", async () => {
      await start('data-stimeo--color-picker-value-value="#ff0000"');
      const seen = reports();

      hex().value = "#F00";
      hex().dispatchEvent(new Event("change", { bubbles: true }));

      expect(hex().value).toBe("#ff0000");
      expect(seen).toEqual([]);
    });
  });

  // --- Hidden form field ---

  describe("hidden form field", () => {
    let commits: ReturnType<typeof captureFieldCommits>;

    beforeEach(() => {
      commits = captureFieldCommits();
    });

    afterEach(() => {
      commits.stop();
    });

    it("seeds the field without reporting a commit", async () => {
      await start();

      expect(field().value).toMatch(/^#[0-9a-f]{6}$/);
      expect(commits.seen).toEqual([]);
    });

    it("writes and reports once per channel step the user made", async () => {
      await start('data-stimeo--color-picker-value-value="#3366cc"');
      const before = field().value;
      commits.clear();

      press(slider("hue"), "ArrowRight");

      expect(field().value).not.toBe(before);
      expect(commits.seen).toEqual([field()]);
    });

    it("stays silent at a bound where the color cannot move", async () => {
      await start('data-stimeo--color-picker-value-value="#3366cc"');
      press(slider("hue"), "End");
      commits.clear();

      press(slider("hue"), "End");

      expect(commits.seen).toEqual([]);
    });
  });
});

/** What ColorPickerController writes, or reads, while the token of one of its targets is briefly away. */
describe("ColorPickerController with a target that is briefly not one", () => {
  gap.describeTargetGap([
    ...gap.gapCases(
      "color-picker",
      ColorPickerController,
      (part) => `
    <div ${part("slider", "hue")} role="slider" tabindex="0" aria-label="Hue" data-channel="hue"
         data-action="keydown->stimeo--color-picker#onKeydown"></div>
    <input ${part("hex")} aria-label="Hex">
    <input ${part("field")} type="hidden">`,
      'data-stimeo--color-picker-value-value="#ff0000"',
      { hex: gap.mirrored(".value", gap.keys("PageUp", "hue"), gap.keys("PageDown", "hue")) },
    ),
  ]);
});
