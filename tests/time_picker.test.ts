import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePickerController } from "../src/controllers/time_picker_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { press as keyboardPress, keyEvent, typeKey } from "./helpers/keyboard";
import { recordListeners } from "./helpers/listeners";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { flushMicrotasks, tick } from "./helpers/timing";

/**
 * Behavioral tests for {@link TimePickerController}: per-segment spinbutton
 * stepping with wrap/carry, inter-segment focus, Home/End jumps, direct digit
 * entry, 12-hour meridiem handling, the composed `HH:MM[:SS]` field, and the
 * `change` event.
 */
describe("TimePickerController", () => {
  let application: Application;

  /** A 24-hour hour:minute picker (optionally with seconds). */
  const mount24 = async ({
    hour = 9,
    minute = 30,
    second = 0,
    step = 1,
    seconds = false,
    hourCycle = 24,
  } = {}) => {
    document.body.innerHTML = `
      <div data-controller="stimeo--time-picker"
           data-stimeo--time-picker-hour-cycle-value="${hourCycle}"
           data-stimeo--time-picker-step-value="${step}"
           data-stimeo--time-picker-seconds-value="${seconds}"
           role="group" aria-label="Time">
        ${segment("Hours", "hour", hour, 0, 23)}
        <span aria-hidden="true">:</span>
        ${segment("Minutes", "minute", minute, 0, 59)}
        ${seconds ? `<span aria-hidden="true">:</span>${segment("Seconds", "second", second, 0, 59)}` : ""}
        <input type="hidden" data-stimeo--time-picker-target="field" />
      </div>`;
    application = Application.start();
    application.register("stimeo--time-picker", TimePickerController);
    await tick();
  };

  /** A 12-hour picker with an AM/PM meridiem spinbutton. */
  const mount12 = async ({
    hour = 9,
    minute = 30,
    meridiem = 0,
    wrap = true,
    labels = "",
    zeroBased = false,
  } = {}) => {
    document.body.innerHTML = `
      <div data-controller="stimeo--time-picker"
           data-stimeo--time-picker-hour-cycle-value="12"
           data-stimeo--time-picker-wrap-value="${wrap}"
           data-stimeo--time-picker-hour12-zero-based-value="${zeroBased}"
           ${labels}
           role="group" aria-label="Time">
        ${segment("Hours", "hour", hour, zeroBased ? 0 : 1, zeroBased ? 11 : 12)}
        <span aria-hidden="true">:</span>
        ${segment("Minutes", "minute", minute, 0, 59)}
        ${segment("AM/PM", "meridiem", meridiem, 0, 1)}
        <input type="hidden" data-stimeo--time-picker-target="field" />
      </div>`;
    application = Application.start();
    application.register("stimeo--time-picker", TimePickerController);
    await tick();
  };

  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("uses authored meridiem labels for visible and accessible text while preserving the field", async () => {
    await mount12({
      labels:
        'data-stimeo--time-picker-am-label-value="午前" data-stimeo--time-picker-pm-label-value="午後"',
    });
    expect(seg("meridiem").textContent).toBe("午前");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("午前");
    expect(field().value).toBe("09:30");
    key(seg("meridiem"), "End");
    expect(seg("meridiem").textContent).toBe("午後");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("午後");
    expect(field().value).toBe("21:30");
  });

  it.each([
    { meridiem: 0, attribute: "am", label: "午前", value: "09:30", fallback: "AM" },
    { meridiem: 1, attribute: "pm", label: "午後", value: "21:30", fallback: "PM" },
  ])(
    "updates the $attribute label at runtime without reporting a value change",
    async ({ meridiem, attribute, label, value, fallback }) => {
      await mount12({ meridiem });
      const change = vi.fn();
      const reconcile = vi.fn();
      const native = vi.fn();
      root().addEventListener("stimeo--time-picker:change", change);
      root().addEventListener("stimeo--time-picker:reconcile", reconcile);
      field().addEventListener("change", native);
      root().setAttribute(`data-stimeo--time-picker-${attribute}-label-value`, label);
      await tick();
      expect(seg("meridiem").textContent).toBe(label);
      expect(seg("meridiem").getAttribute("aria-valuetext")).toBe(label);
      root().removeAttribute(`data-stimeo--time-picker-${attribute}-label-value`);
      await tick();
      expect(seg("meridiem").textContent).toBe(fallback);
      expect(seg("meridiem").getAttribute("aria-valuetext")).toBe(fallback);
      expect(field().value).toBe(value);
      expect(change).not.toHaveBeenCalled();
      expect(reconcile).not.toHaveBeenCalled();
      expect(native).not.toHaveBeenCalled();
    },
  );

  const seg = (kind: string) =>
    document.querySelector<HTMLElement>(`[data-segment='${kind}']`) as HTMLElement;
  const field = () =>
    document.querySelector<HTMLInputElement>(
      "[data-stimeo--time-picker-target='field']",
    ) as HTMLInputElement;
  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--time-picker']") as HTMLElement;
  const controller = () =>
    application.controllers.find(
      (instance) => instance.identifier === "stimeo--time-picker",
    ) as TimePickerController;
  const key = (el: HTMLElement, k: string, init: KeyboardEventInit = {}) =>
    keyboardPress(el, k, { ...init });

  describe("zero-based 12-hour presentation", () => {
    it.each([false, true])(
      "retains an authored reaction during a synchronous presentation change, react=%s",
      async (react) => {
        let armed = false;
        const tag = `time-mode-reaction-${react ? "enabled" : "control"}`;
        customElements.define(
          tag,
          class extends HTMLElement {
            static observedAttributes = ["aria-valuenow"];
            attributeChangedCallback(): void {
              if (!armed || !react) return;
              armed = false;
              this.setAttribute("aria-valuenow", "6");
            }
          },
        );
        await mount12({ hour: 12, meridiem: 1 });
        const original = seg("hour");
        const replacement = document.createElement(tag);
        for (const attribute of original.attributes) {
          replacement.setAttribute(attribute.name, attribute.value);
        }
        original.replaceWith(replacement);
        await tick();
        armed = true;
        root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
        key(replacement, "ArrowUp");
        await tick();
        expect(field().value).toBe(react ? "18:30" : "13:30");
      },
    );

    it.each([false, true])(
      "keeps new digits after the presentation changes, deferred=%s",
      async (deferred) => {
        await mount12();
        root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
        if (deferred) await tick();
        key(seg("hour"), "1");
        key(seg("hour"), "1");
        expect(field().value).toBe("11:30");
        expect(document.activeElement).toBe(seg("minute"));
      },
    );

    it.each([
      { meridiem: 0, value: "00:30", label: "午前" },
      { meridiem: 1, value: "12:30", label: "午後" },
    ])("renders $value as zero while retaining its period", async ({ meridiem, value, label }) => {
      await mount12({
        hour: 0,
        meridiem,
        zeroBased: true,
        labels:
          'data-stimeo--time-picker-am-label-value="午前" data-stimeo--time-picker-pm-label-value="午後"',
      });
      expect(seg("hour").textContent).toBe("00");
      expect(seg("hour").getAttribute("aria-valuenow")).toBe("0");
      expect(seg("hour").getAttribute("aria-valuetext")).toBe("00");
      expect(seg("hour").getAttribute("aria-valuemin")).toBe("0");
      expect(seg("hour").getAttribute("aria-valuemax")).toBe("11");
      expect(seg("meridiem").textContent).toBe(label);
      expect(field().value).toBe(value);
    });

    it.each(["hour", "minute", "second"])(
      "carries the %s across noon and midnight with one report per action",
      async (kind) => {
        await mount12({ hour: 11, minute: 59, zeroBased: true });
        if (kind === "second") {
          root().setAttribute("data-stimeo--time-picker-seconds-value", "true");
          seg("minute").insertAdjacentHTML("afterend", segment("Seconds", "second", 59, 0, 59));
          await tick();
        }
        const reports: string[] = [];
        const native = vi.fn();
        const repairs = vi.fn();
        root().addEventListener("stimeo--time-picker:change", (event) => {
          reports.push((event as CustomEvent<{ value: string }>).detail.value);
        });
        root().addEventListener("stimeo--time-picker:reconcile", repairs);
        field().addEventListener("change", native);
        key(seg(kind), "ArrowUp");
        const noon = kind === "hour" ? "12:59" : kind === "minute" ? "12:00" : "12:00:00";
        expect(field().value).toBe(noon);
        expect(seg("hour").textContent).toBe("00");
        expect(seg("meridiem").textContent).toBe("PM");
        expect(document.activeElement).toBe(seg(kind));
        expect(reports).toEqual([noon]);
        expect(native).toHaveBeenCalledTimes(1);
        key(seg(kind), "ArrowDown");
        expect(field().value).toBe(kind === "second" ? "11:59:59" : "11:59");
        expect(seg("meridiem").textContent).toBe("AM");
        key(seg("meridiem"), "End");
        key(seg(kind), "ArrowUp");
        expect(field().value).toBe(
          kind === "hour" ? "00:59" : kind === "minute" ? "00:00" : "00:00:00",
        );
        expect(seg("hour").textContent).toBe("00");
        expect(seg("meridiem").textContent).toBe("AM");
        key(seg(kind), "ArrowDown");
        expect(field().value).toBe(kind === "second" ? "23:59:59" : "23:59");
        expect(seg("meridiem").textContent).toBe("PM");
        expect(native).toHaveBeenCalledTimes(5);
        expect(reports).toHaveLength(5);
        expect(repairs).not.toHaveBeenCalled();
      },
    );

    it("keeps the period when changing a zero-based hour with Home, End, or direct digits", async () => {
      await mount12({ meridiem: 1, zeroBased: true });
      key(seg("hour"), "Home");
      expect(field().value).toBe("12:30");
      key(seg("hour"), "End");
      expect(field().value).toBe("23:30");
      for (const [digits, value] of [
        ["00", "12:30"],
        ["01", "13:30"],
        ["11", "23:30"],
        ["12", "14:30"],
      ]) {
        for (const digit of digits ?? "") key(seg("hour"), digit);
        expect(field().value).toBe(value);
        expect(document.activeElement).toBe(seg("minute"));
        expect(seg("meridiem").textContent).toBe("PM");
      }
    });

    it("crosses noon but clamps the day edges when wrap is disabled", async () => {
      await mount12({ hour: 11, zeroBased: true, wrap: false });
      key(seg("hour"), "ArrowUp");
      expect(field().value).toBe("12:30");
      expect(seg("hour").textContent).toBe("00");
      key(seg("hour"), "ArrowDown");
      expect(field().value).toBe("11:30");
      key(seg("hour"), "Home");
      key(seg("hour"), "ArrowDown");
      expect(field().value).toBe("00:30");
      key(seg("meridiem"), "End");
      key(seg("hour"), "End");
      key(seg("hour"), "ArrowUp");
      expect(field().value).toBe("23:30");
    });

    it("changes and removes the presentation setting without moving time or notifying", async () => {
      await mount12({ hour: 12, meridiem: 1 });
      const events = vi.fn();
      root().addEventListener("stimeo--time-picker:change", events);
      root().addEventListener("stimeo--time-picker:reconcile", events);
      field().addEventListener("change", events);
      root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
      await tick();
      expect(seg("hour").textContent).toBe("00");
      expect(seg("hour").getAttribute("aria-valuemax")).toBe("11");
      expect(seg("hour").getAttribute("aria-valuemin")).toBe("0");
      expect(field().value).toBe("12:30");
      root().removeAttribute("data-stimeo--time-picker-hour12-zero-based-value");
      await tick();
      expect(seg("hour").textContent).toBe("12");
      expect(seg("hour").getAttribute("aria-valuemin")).toBe("1");
      expect(field().value).toBe("12:30");
      expect(events).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      "discards old digits when the setting changes, deferred=%s",
      async (deferred) => {
        await mount12();
        key(seg("hour"), "1");
        root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
        if (deferred) await tick();
        key(seg("hour"), "1");
        expect(field().value).toBe("01:30");
        expect(document.activeElement).toBe(seg("hour"));
      },
    );

    it.each([false, true])(
      "preserves an untouched hour during a partial morph, sync key=%s",
      async (sync) => {
        await mount12({ hour: 12, meridiem: 1 });
        const reports: unknown[] = [];
        root().addEventListener("stimeo--time-picker:reconcile", (event) =>
          reports.push((event as CustomEvent).detail),
        );
        root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
        seg("minute").setAttribute("aria-valuenow", "45");
        if (sync) key(seg("minute"), "x");
        await tick();
        expect(field().value).toBe("12:45");
        expect(seg("hour").textContent).toBe("00");
        expect(reports).toEqual([{ value: "12:45" }]);
      },
    );

    it("adopts an explicit same-value hour write in the new range", async () => {
      await mount12({ hour: 12, meridiem: 1 });
      root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
      seg("hour").setAttribute("aria-valuenow", "12");
      await tick();
      expect(field().value).toBe("23:30");
      expect(seg("hour").textContent).toBe("11");
    });

    it("preserves the afternoon hour when a partial update changes to 24-hour display", async () => {
      await mount12({ hour: 3, meridiem: 1, zeroBased: true });
      root().setAttribute("data-stimeo--time-picker-hour-cycle-value", "24");
      seg("minute").setAttribute("aria-valuenow", "45");
      await tick();
      expect(field().value).toBe("15:45");
      expect(seg("hour").textContent).toBe("15");
    });

    it("consumes an authored hour before a later partial presentation update", async () => {
      await mount12({ hour: 12, meridiem: 1 });
      seg("hour").setAttribute("aria-valuenow", "12");
      await tick();
      expect(field().value).toBe("12:30");
      root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
      seg("minute").setAttribute("aria-valuenow", "45");
      await tick();
      expect(field().value).toBe("12:45");
      expect(seg("hour").textContent).toBe("00");
    });

    it("retains the time when the same hour moves inside a presentation update", async () => {
      await mount12({ hour: 12, meridiem: 1 });
      root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
      root().append(seg("hour"));
      await tick();
      expect(field().value).toBe("12:30");
      expect(seg("hour").textContent).toBe("00");
    });

    it.each([false, true])(
      "adopts an authored hour inserted after removal, reused=%s",
      async (reused) => {
        await mount24({ hour: 18 });
        const removed = seg("hour");
        removed.remove();
        await tick();
        expect(field().value).toBe("00:30");
        const added = reused ? removed : (removed.cloneNode(true) as HTMLElement);
        added.setAttribute("aria-valuenow", "6");
        root().setAttribute("data-stimeo--time-picker-hour-cycle-value", "12");
        seg("minute").before(added);
        await tick();
        expect(field().value).toBe("06:30");
        expect(added.textContent).toBe("06");
      },
    );

    it("adopts a replacement zero hour and reconnects its rendered state", async () => {
      await mount12({ hour: 12, meridiem: 1 });
      root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
      const replacement = seg("hour").cloneNode(true) as HTMLElement;
      replacement.setAttribute("aria-valuenow", "0");
      seg("hour").replaceWith(replacement);
      await tick();
      expect(field().value).toBe("12:30");
      controller().disconnect();
      controller().connect();
      key(seg("hour"), "ArrowUp");
      expect(field().value).toBe("13:30");
      expect(seg("hour").getAttribute("aria-valuemin")).toBe("0");
    });

    it("leaves the 24-hour range unchanged and preserves PM during a partial format switch", async () => {
      await mount24({ hour: 21 });
      seg("minute").insertAdjacentHTML("afterend", segment("AM/PM", "meridiem", 1, 0, 1));
      await tick();
      root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
      await tick();
      expect(field().value).toBe("21:30");
      expect(seg("hour").getAttribute("aria-valuemax")).toBe("23");
      root().setAttribute("data-stimeo--time-picker-hour-cycle-value", "12");
      seg("minute").setAttribute("aria-valuenow", "45");
      await tick();
      expect(field().value).toBe("21:45");
      expect(seg("hour").textContent).toBe("09");
    });

    it("preserves midnight during the reverse presentation change with a partial update", async () => {
      await mount12({ hour: 0, zeroBased: true });
      root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "false");
      seg("minute").setAttribute("aria-valuenow", "45");
      await tick();
      expect(field().value).toBe("00:45");
      expect(seg("hour").textContent).toBe("12");
    });

    it("reads an explicitly changed period during a partial presentation change", async () => {
      await mount12({ hour: 12 });
      root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
      seg("meridiem").setAttribute("aria-valuenow", "1");
      await tick();
      expect(field().value).toBe("12:30");
      expect(seg("hour").textContent).toBe("00");
      expect(seg("meridiem").textContent).toBe("PM");
    });

    it("resets a removed period instead of carrying it through a presentation change", async () => {
      await mount12({ hour: 12, meridiem: 1 });
      root().setAttribute("data-stimeo--time-picker-hour12-zero-based-value", "true");
      seg("meridiem").remove();
      controller().segmentTargetDisconnected();
      await tick();
      expect(field().value).toBe("00:30");
    });

    it("repairs a morph and restores a cache copy with zero-based hours", async () => {
      await mount12({ hour: 0, meridiem: 1, zeroBased: true });
      const events = vi.fn();
      root().addEventListener("stimeo--time-picker:change", events);
      root().addEventListener("stimeo--time-picker:reconcile", events);
      field().addEventListener("change", events);
      seg("hour").textContent = "stale";
      seg("hour").setAttribute("aria-valuemin", "1");
      field().value = "stale";
      root().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await flushMicrotasks();
      expect(seg("hour").textContent).toBe("00");
      expect(seg("hour").getAttribute("aria-valuemin")).toBe("0");
      expect(field().value).toBe("12:30");
      expect(events).not.toHaveBeenCalled();
      const copy = root().cloneNode(true);
      disconnectAndStopApplication(application);
      document.body.replaceChildren(copy);
      application = Application.start();
      application.register("stimeo--time-picker", TimePickerController);
      await tick();
      expect(field().value).toBe("12:30");
      expect(seg("hour").textContent).toBe("00");
    });

    it("exposes the zero-hour range to machine audit and virtual speech", async () => {
      await mount12({ hour: 0, zeroBased: true });
      await expectNoA11yViolations(root());
      expect(await captureSpeech({ container: seg("hour"), steps: 0 })).toEqual([
        "spinbutton, Hours, max value 11, min value 0, current value 00",
      ]);
    });
  });

  it.each([false, true])(
    "retains a segment edit made by a custom-element reaction during rendering: %s",
    async (react) => {
      let armed = false;
      let reacted = false;
      const tag = `time-segment-reaction-${react ? "enabled" : "control"}`;
      customElements.define(
        tag,
        class extends HTMLElement {
          static observedAttributes = ["aria-valuenow"];

          attributeChangedCallback(): void {
            if (!armed || !react || this.getAttribute("aria-valuenow") !== "31") return;
            armed = false;
            reacted = true;
            this.setAttribute("aria-valuenow", "45");
          }
        },
      );
      await mount24();
      const original = seg("minute");
      const replacement = document.createElement(tag);
      for (const attribute of original.attributes)
        replacement.setAttribute(attribute.name, attribute.value);
      replacement.textContent = original.textContent;
      original.replaceWith(replacement);
      await tick();
      const changes: string[] = [];
      const reconciles: string[] = [];
      root().addEventListener("stimeo--time-picker:change", (event) =>
        changes.push((event as CustomEvent<{ value: string }>).detail.value),
      );
      root().addEventListener("stimeo--time-picker:reconcile", (event) =>
        reconciles.push((event as CustomEvent<{ value: string }>).detail.value),
      );
      armed = true;

      key(replacement, "ArrowUp");

      expect(reacted).toBe(react);
      expect(replacement.getAttribute("aria-valuenow")).toBe(react ? "45" : "31");
      expect(changes).toEqual(["09:31"]);
      await tick();
      expect(field().value).toBe(react ? "09:45" : "09:31");
      expect(reconciles).toEqual(react ? ["09:45"] : []);
      expect(changes).toEqual(["09:31"]);
    },
  );

  it.each(["a", "b"])(
    "measures a user step from retained DOM against the last publication: %s",
    async (mode) => {
      await mount24();
      const seen: string[] = [];
      root().addEventListener("stimeo--time-picker:change", (event) =>
        seen.push((event as CustomEvent).detail.value),
      );
      seg("minute").setAttribute("aria-valuenow", mode === "a" ? "40" : "29");
      key(seg("minute"), "ArrowUp");
      expect(field().value).toBe(mode === "a" ? "09:41" : "09:30");
      expect(seen).toEqual(mode === "a" ? ["09:41"] : []);
      await tick();
      expect(field().value).toBe(mode === "a" ? "09:41" : "09:30");
    },
  );

  it.each(["replace", "read", "repeat"])(
    "reports the final time once when a native listener replaces, leaves, or repeats the edit: %s",
    async (mode) => {
      await mount24();
      const seen: string[] = [];
      root().addEventListener("stimeo--time-picker:change", (event) =>
        seen.push((event as CustomEvent).detail.value),
      );
      let handled = false;
      field().addEventListener(
        "change",
        () => {
          if (handled) return;
          handled = true;
          if (mode === "replace") key(seg("minute"), "Home");
          if (mode === "repeat") key(seg("minute"), "End");
        },
        { once: true },
      );
      key(seg("minute"), "End");
      expect(seen).toEqual([mode === "replace" ? "09:00" : "09:59"]);
      await tick();
      key(seg("minute"), mode === "replace" ? "Home" : "End");
      expect(seen).toHaveLength(1);
    },
  );

  it("reverses horizontal focus navigation under RTL and still changes the value on ArrowUp", async () => {
    // Logical direction. `dir="rtl"` is the authoring contract, but happy-dom
    // does not resolve it into the computed style, so the direction is set as an
    // inline style instead.
    // The horizontal arrows move between segments under RTL; ArrowUp still changes
    // the hour value.
    await mount24();
    root().style.direction = "rtl";
    const before = field().value;

    key(seg("hour"), "ArrowLeft"); // "next segment" under RTL
    expect(document.activeElement).toBe(seg("minute"));

    key(seg("minute"), "ArrowRight"); // "previous segment"
    expect(document.activeElement).toBe(seg("hour"));

    key(seg("hour"), "ArrowUp"); // changes the hour value
    expect(field().value).not.toBe(before);
  });

  it.each([13, Number.NaN, Infinity])(
    "preserves 24-hour fallback rendering and reports for hourCycle %s",
    async (hourCycle) => {
      await mount24({ hour: 22, minute: 30, hourCycle });
      expect(seg("hour").getAttribute("aria-valuemin")).toBe("0");
      expect(seg("hour").getAttribute("aria-valuemax")).toBe("23");
      expect(field().value).toBe("22:30");
      const seen: Array<[string, string, string | null]> = [];
      const read = (type: string) =>
        seen.push([type, field().value, seg("hour").getAttribute("aria-valuenow")]);
      field().addEventListener("change", () => read("native"));
      root().addEventListener("stimeo--time-picker:change", () => read("change"));

      key(seg("hour"), "End");
      key(seg("hour"), "ArrowUp");

      expect(seen).toEqual([
        ["native", "23:30", "23"],
        ["change", "23:30", "23"],
        ["native", "00:30", "0"],
        ["change", "00:30", "0"],
      ]);
      expect(root().getAttribute("data-stimeo--time-picker-hour-cycle-value")).toBe(
        String(hourCycle),
      );
    },
  );

  it("seeds segments and composes the initial field on connect", async () => {
    await mount24();
    expect(seg("hour").getAttribute("aria-valuetext")).toBe("09");
    expect(seg("minute").getAttribute("aria-valuetext")).toBe("30");
    expect(field().value).toBe("09:30");
  });

  it("steps the focused segment with ArrowUp/ArrowDown", async () => {
    await mount24();
    key(seg("minute"), "ArrowUp");
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("31");
    expect(field().value).toBe("09:31");
    key(seg("minute"), "ArrowDown");
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("30");
  });

  it("uses the minute step for the minute segment", async () => {
    await mount24({ minute: 30, step: 15 });
    key(seg("minute"), "ArrowUp");
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("45");
    key(seg("hour"), "ArrowUp");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("10");
  });

  it("wraps the minute and carries into the hour", async () => {
    await mount24({ hour: 9, minute: 59 });
    seg("minute").focus();
    key(seg("minute"), "ArrowUp");
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("0");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("10");
    expect(field().value).toBe("10:00");
    expect(document.activeElement).toBe(seg("minute"));
  });

  it("dispatches only the final value once when a minute carry crosses an hour", async () => {
    await mount24({ hour: 9, minute: 59 });
    const widgetValues: string[] = [];
    const nativeValues: string[] = [];
    root().addEventListener("stimeo--time-picker:change", (event) => {
      widgetValues.push((event as CustomEvent<{ value: string }>).detail.value);
    });
    field().addEventListener("change", () => nativeValues.push(field().value));

    key(seg("minute"), "ArrowUp");

    expect(widgetValues).toEqual(["10:00"]);
    expect(nativeValues).toEqual(["10:00"]);
  });

  it("dispatches only the final value once when seconds carry through two units", async () => {
    await mount24({ hour: 9, minute: 59, second: 59, seconds: true });
    const widgetValues: string[] = [];
    const nativeValues: string[] = [];
    root().addEventListener("stimeo--time-picker:change", (event) => {
      widgetValues.push((event as CustomEvent<{ value: string }>).detail.value);
    });
    field().addEventListener("change", () => nativeValues.push(field().value));

    key(seg("second"), "ArrowUp");

    expect(widgetValues).toEqual(["10:00:00"]);
    expect(nativeValues).toEqual(["10:00:00"]);
  });

  it("wraps the hour at 23→00 without a day rollover", async () => {
    await mount24({ hour: 23, minute: 0 });
    key(seg("hour"), "ArrowUp");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("0");
    expect(field().value).toBe("00:00");
  });

  it("clamps instead of wrapping when wrap is disabled", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--time-picker"
           data-stimeo--time-picker-hour-cycle-value="24"
           data-stimeo--time-picker-wrap-value="false"
           role="group" aria-label="Time">
        ${segment("Hours", "hour", 9, 0, 23)}
        ${segment("Minutes", "minute", 59, 0, 59)}
        <input type="hidden" data-stimeo--time-picker-target="field" />
      </div>`;
    application = Application.start();
    application.register("stimeo--time-picker", TimePickerController);
    await tick();
    key(seg("minute"), "ArrowUp");
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("59");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("9");
  });

  it("moves focus between segments with ArrowLeft/ArrowRight", async () => {
    await mount24();
    seg("hour").focus();
    key(seg("hour"), "ArrowRight");
    expect(document.activeElement).toBe(seg("minute"));
    key(seg("minute"), "ArrowLeft");
    expect(document.activeElement).toBe(seg("hour"));
  });

  it("leaves a modified arrow to the browser", async () => {
    // A modified arrow belongs to the browser, not the widget: the segment is
    // neither stepped nor is the composed field touched.
    await mount24();
    seg("minute").focus();

    const event = keyEvent("ArrowUp", { altKey: true });
    keyboardPress(seg("minute"), event);

    expect(event.defaultPrevented).toBe(false);
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("30");
    expect(field().value).toBe("09:30");
  });

  it.each(
    (["Home", "End", "7"] as const).flatMap((key) =>
      (
        [
          ["Alt", { altKey: true }],
          ["Ctrl", { ctrlKey: true }],
          ["Meta", { metaKey: true }],
          ["Shift", { shiftKey: true }],
          ["Ctrl+Shift", { ctrlKey: true, shiftKey: true }],
        ] as const
      )
        .filter(([modifier]) => key !== "7" || modifier !== "Shift")
        .map(([modifier, init]) => [key, modifier, init] as const),
    ),
  )("preserves a modified non-arrow key (%s, %s)", async (key, _modifier, init) => {
    await mount24();
    const current = seg("minute");
    current.focus();
    const element = root();
    const events: Event[] = [];
    for (const name of [
      "stimeo--time-picker:change",
      "stimeo--time-picker:reconcile",
      "input",
      "change",
    ]) {
      element.addEventListener(name, (event) => events.push(event));
    }
    const before = element.outerHTML;
    const rejected = keyboardPress(current, key, init);
    expect(rejected.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(current);
    expect(element.outerHTML).toBe(before);
    expect(events).toEqual([]);
    expect(current.getAttribute("aria-valuenow")).toBe("30");
    expect(field().value).toBe("09:30");
    expect(keyboardPress(current, key).defaultPrevented).toBe(true);
    expect(current.getAttribute("aria-valuenow")).toBe(
      key === "Home" ? "0" : key === "End" ? "59" : "7",
    );
    expect(field().value).toBe(key === "Home" ? "09:00" : key === "End" ? "09:59" : "09:07");
  });

  it("accepts a digit produced with Shift while yielding a shifted symbol", async () => {
    await mount24();
    const current = seg("minute");
    current.focus();
    const events: string[] = [];
    for (const name of [
      "stimeo--time-picker:change",
      "stimeo--time-picker:reconcile",
      "input",
      "change",
    ]) {
      root().addEventListener(name, () => events.push(name));
    }
    const before = root().outerHTML;
    const symbol = keyboardPress(current, "&", { shiftKey: true });
    expect(symbol.defaultPrevented).toBe(false);
    expect(root().outerHTML).toBe(before);
    expect(field().value).toBe("09:30");
    expect(document.activeElement).toBe(current);
    expect(events).toEqual([]);

    const digit = keyboardPress(current, "7", { shiftKey: true });
    expect(digit.defaultPrevented).toBe(true);
    expect(current.getAttribute("aria-valuenow")).toBe("7");
    expect(field().value).toBe("09:07");
    expect(document.activeElement).toBe(current);
    expect(events).toEqual(["change", "stimeo--time-picker:change"]);
  });

  it("leaves modified digits and Home/End shortcuts to the browser", async () => {
    await mount24();
    for (const event of [keyEvent("7", { ctrlKey: true }), keyEvent("End", { metaKey: true })]) {
      keyboardPress(seg("hour"), event);
      expect(event.defaultPrevented).toBe(false);
    }

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("9");
    expect(field().value).toBe("09:30");
  });

  it.each(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "4"])(
    "cancels the browser default for %s on a segment",
    async (name) => {
      await mount24();
      const event = keyEvent(name);

      keyboardPress(seg("minute"), event);

      expect(event.defaultPrevented).toBe(true);
    },
  );

  it("jumps to the segment bounds on Home/End", async () => {
    await mount24();
    key(seg("hour"), "End");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("23");
    key(seg("hour"), "Home");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("0");
  });

  it("starts a new digit buffer after a pending retained segment write", async () => {
    await mount24();
    key(seg("hour"), "1");
    seg("hour").setAttribute("aria-valuenow", "12");
    key(seg("hour"), "2");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("2");
    expect(field().value).toBe("02:30");
  });

  it("accepts direct two-digit entry and advances to the next segment", async () => {
    await mount24();
    seg("hour").focus();
    key(seg("hour"), "1");
    key(seg("hour"), "4");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("14");
    expect(document.activeElement).toBe(seg("minute"));
  });

  it("starts a fresh entry after a completed two-digit entry on the last segment", async () => {
    await mount24();
    seg("minute").focus();
    key(seg("minute"), "0");
    key(seg("minute"), "5");
    expect(document.activeElement).toBe(seg("minute"));

    key(seg("minute"), "3");

    expect(seg("minute").getAttribute("aria-valuenow")).toBe("3");
    expect(field().value).toBe("09:03");
  });

  it("restarts direct entry from a digit that would overflow the segment", async () => {
    await mount24();

    key(seg("hour"), "2");
    key(seg("hour"), "9");

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("9");
    expect(field().value).toBe("09:30");
  });

  it("discards a partial direct-entry buffer when focus leaves and returns", async () => {
    await mount24();
    seg("hour").focus();
    key(seg("hour"), "1");
    seg("minute").focus();
    seg("hour").focus();

    key(seg("hour"), "2");

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("2");
    expect(field().value).toBe("02:30");
  });

  it("keeps direct-entry state when an unrelated focusout bubbles through the root", async () => {
    await mount24();
    key(seg("hour"), "1");

    root().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    key(seg("hour"), "4");

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("14");
    expect(field().value).toBe("14:30");
  });

  it("discards a partial direct-entry buffer after a non-digit action", async () => {
    await mount24();
    key(seg("hour"), "1");
    key(seg("hour"), "ArrowUp");

    key(seg("hour"), "3");

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("3");
    expect(field().value).toBe("03:30");
  });

  it("composes a 24-hour field from a 12-hour picker via the meridiem", async () => {
    await mount12({ hour: 9, minute: 30, meridiem: 0 });
    expect(field().value).toBe("09:30");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("AM");
    key(seg("meridiem"), "ArrowUp"); // AM → PM
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("PM");
    expect(field().value).toBe("21:30");
    key(seg("meridiem"), "ArrowUp"); // PM → AM
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("AM");
    expect(field().value).toBe("09:30");
  });

  it("carries across noon in both directions and forward across midnight on a 12-hour clock", async () => {
    await mount12({ hour: 11, minute: 59, meridiem: 0 });

    key(seg("minute"), "ArrowUp");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("12");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("PM");
    expect(field().value).toBe("12:00");

    key(seg("minute"), "ArrowDown");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("11");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("AM");
    expect(field().value).toBe("11:59");

    key(seg("meridiem"), "ArrowUp");
    key(seg("minute"), "ArrowUp");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("12");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("AM");
    expect(field().value).toBe("00:00");
  });

  it("toggles meridiem when direct hour stepping crosses 11 and 12", async () => {
    await mount12({ hour: 11, minute: 30, meridiem: 0 });

    key(seg("hour"), "ArrowUp");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("12");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("PM");
    expect(field().value).toBe("12:30");

    key(seg("hour"), "ArrowDown");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("11");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("AM");
  });

  it("reports a value the reconciliation moved as reconcile, not change", async () => {
    // A missing second segment contributes zero, moving the committed value
    // without anyone editing it.
    await mount24({ hour: 9, minute: 30, second: 45, seconds: true });
    expect(field().value).toBe("09:30:45");

    const changes: unknown[] = [];
    const repairs: unknown[] = [];
    const natives: string[] = [];
    root().addEventListener("stimeo--time-picker:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    root().addEventListener("stimeo--time-picker:reconcile", (event) => {
      repairs.push((event as CustomEvent).detail);
    });
    field().addEventListener("change", () => natives.push(field().value));

    seg("second").remove();
    await tick();

    expect(field().value).toBe("09:30:00");
    expect(repairs).toEqual([{ value: "09:30:00" }]);
    expect(changes).toEqual([]);
    expect(natives).toEqual([]);
  });

  it("stays quiet when a reconciliation leaves the value where it was", async () => {
    await mount24({ hour: 9, minute: 30 });
    const events: string[] = [];
    root().addEventListener("stimeo--time-picker:change", () => events.push("change"));
    root().addEventListener("stimeo--time-picker:reconcile", () => events.push("reconcile"));

    // A morph that rewrites the same values is still a reconciliation pass.
    seg("hour").setAttribute("aria-valuenow", "9");
    await tick();

    expect(field().value).toBe("09:30");
    expect(events).toEqual([]);
  });

  it("reports nothing on the initial connection", async () => {
    const events: string[] = [];
    document.addEventListener("stimeo--time-picker:change", () => events.push("change"));
    document.addEventListener("stimeo--time-picker:reconcile", () => events.push("reconcile"));

    await mount24({ hour: 9, minute: 30 });

    expect(events).toEqual([]);
  });

  it("crosses 11 and 12 even with wrapping disabled", async () => {
    // Disabling wrap keeps a step inside the segment's own bounds; 11 → 12 is
    // inside them. The displayed hour is a projection of the instant, so the
    // step still moves from morning to afternoon.
    await mount12({ hour: 11, minute: 30, meridiem: 0, wrap: false });

    key(seg("hour"), "ArrowUp");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("12");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("PM");
    expect(field().value).toBe("12:30");

    key(seg("hour"), "ArrowDown");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("11");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("AM");
    expect(field().value).toBe("11:30");
  });

  it("clamps at the last hour of the day when wrapping is disabled", async () => {
    await mount12({ hour: 11, minute: 30, meridiem: 1, wrap: false });
    expect(field().value).toBe("23:30");

    key(seg("hour"), "ArrowUp");
    expect(field().value).toBe("23:30");
  });

  it("clamps at the first hour of the day when wrapping is disabled", async () => {
    await mount12({ hour: 12, minute: 30, meridiem: 0, wrap: false });
    expect(field().value).toBe("00:30");

    key(seg("hour"), "ArrowDown");
    expect(field().value).toBe("00:30");
  });

  it("preserves PM while Home and End change the displayed 12-hour value", async () => {
    await mount12({ hour: 9, minute: 30, meridiem: 1 });

    key(seg("hour"), "Home");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("1");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("PM");
    expect(field().value).toBe("13:30");

    key(seg("hour"), "End");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("12");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("PM");
    expect(field().value).toBe("12:30");
  });

  it("uses Home and End to select AM and PM on the meridiem segment", async () => {
    await mount12({ hour: 9, minute: 30, meridiem: 1 });

    key(seg("meridiem"), "Home");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("AM");
    expect(field().value).toBe("09:30");

    key(seg("meridiem"), "End");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("PM");
    expect(field().value).toBe("21:30");
  });

  it("clamps the meridiem segment when wrapping is disabled", async () => {
    await mount12({ hour: 9, minute: 30, meridiem: 0, wrap: false });

    key(seg("meridiem"), "ArrowDown");
    expect(field().value).toBe("09:30");
    key(seg("meridiem"), "ArrowUp");
    expect(field().value).toBe("21:30");
    key(seg("meridiem"), "ArrowUp");
    expect(field().value).toBe("21:30");
    key(seg("meridiem"), "ArrowDown");
    expect(field().value).toBe("09:30");
  });

  it("does not treat a digit on the meridiem segment as a value", async () => {
    await mount12({ hour: 9, minute: 30, meridiem: 0 });

    key(seg("meridiem"), "9");

    expect(seg("meridiem").getAttribute("aria-valuenow")).toBe("0");
    expect(field().value).toBe("09:30");
  });

  it("starts a fresh digit buffer when direct entry moves to another segment", async () => {
    await mount24({ hour: 9, minute: 30 });

    key(seg("hour"), "1");
    // Skips the focusout that also clears the buffer, so the segment check alone resets it.
    typeKey(seg("minute"), "4");

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("1");
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("4");
    expect(field().value).toBe("01:04");
  });

  it("clamps a typed hour below the one-based 12-hour minimum (no out-of-range 0)", async () => {
    // With the default one-based 12-hour hours the minimum is 1; typing 0 must not commit
    // an out-of-range aria-valuenow="0" (which would also alias 12 via hour % 12).
    await mount12({ hour: 9, minute: 30, meridiem: 0 });
    seg("hour").focus();
    key(seg("hour"), "0");
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("1");
    expect(field().value).toBe("01:30");
  });

  it("includes seconds when enabled", async () => {
    await mount24({ hour: 9, minute: 30, seconds: true });
    expect(field().value).toBe("09:30:00");
    key(seg("second"), "ArrowUp");
    expect(field().value).toBe("09:30:01");
  });

  it("normalizes a non-positive or fractional minute step to a positive integer", async () => {
    await mount24({ step: 0 });
    key(seg("minute"), "ArrowUp");
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("31");

    disconnectAndStopApplication(application);
    await mount24({ step: 0.5 });
    key(seg("minute"), "ArrowUp");
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("31");

    disconnectAndStopApplication(application);
    await mount24({ step: 1.9 });
    key(seg("minute"), "ArrowUp");
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("31");
  });

  it("dispatches change on every committed step", async () => {
    await mount24();
    const values: string[] = [];
    root().addEventListener("stimeo--time-picker:change", (e) => {
      values.push((e as CustomEvent).detail.value);
    });
    key(seg("minute"), "ArrowUp");
    expect(values).toEqual(["09:31"]);
  });

  it("dispatches a bubbling native change from the mirrored field", async () => {
    await mount24();
    const targets: EventTarget[] = [];
    root().addEventListener("change", (event) => targets.push(event.target as EventTarget));

    key(seg("minute"), "ArrowUp");

    expect(targets).toEqual([field()]);
  });

  it("keeps the widget change event when no mirrored field is present", async () => {
    await mount24();
    field().remove();
    await tick();
    const values: string[] = [];
    root().addEventListener("stimeo--time-picker:change", (event) => {
      values.push((event as CustomEvent<{ value: string }>).detail.value);
    });

    key(seg("minute"), "ArrowUp");

    expect(values).toEqual(["09:31"]);
  });

  it("keeps multiple picker instances isolated", async () => {
    const picker = (label: string, hour: number, minute: number) => `
      <div data-controller="stimeo--time-picker" role="group" aria-label="${label}">
        ${segment("Hours", "hour", hour, 0, 23)}
        ${segment("Minutes", "minute", minute, 0, 59)}
        <input type="hidden" data-stimeo--time-picker-target="field" />
      </div>`;
    document.body.innerHTML = `${picker("Start", 9, 30)}${picker("End", 17, 45)}`;
    application = Application.start();
    application.register("stimeo--time-picker", TimePickerController);
    await tick();
    const pickers = [...document.querySelectorAll<HTMLElement>("[data-controller]")];
    const firstMinute = pickers[0]?.querySelector<HTMLElement>("[data-segment='minute']");
    const fields = pickers.map(
      (picker) =>
        picker.querySelector<HTMLInputElement>("[data-stimeo--time-picker-target='field']")?.value,
    );

    if (!firstMinute) throw new Error("Expected the first picker to have a minute segment");
    key(firstMinute, "ArrowUp");

    expect(fields).toEqual(["09:30", "17:45"]);
    expect(
      pickers.map(
        (picker) =>
          picker.querySelector<HTMLInputElement>("[data-stimeo--time-picker-target='field']")
            ?.value,
      ),
    ).toEqual(["09:31", "17:45"]);
  });

  it("does not dispatch native change while composing the initial field", async () => {
    const changes: Event[] = [];
    const onChange = (event: Event) => changes.push(event);
    document.addEventListener("change", onChange);

    await mount24();

    expect(changes).toEqual([]);
    document.removeEventListener("change", onChange);
  });

  it("does not dispatch change when the composed value is unchanged", async () => {
    await mount24({ hour: 0, minute: 0 });
    const values: string[] = [];
    const nativeChanges: Event[] = [];
    root().addEventListener("stimeo--time-picker:change", (e) => {
      values.push((e as CustomEvent).detail.value);
    });
    field().addEventListener("change", (event) => nativeChanges.push(event));
    key(seg("hour"), "Home"); // already at 0 → no value change
    expect(values).toEqual([]);
    expect(nativeChanges).toEqual([]);
  });

  it("clamps an out-of-range seeded value on connect", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--time-picker"
           data-stimeo--time-picker-hour-cycle-value="24"
           role="group" aria-label="Time">
        ${segment("Hours", "hour", 99, 0, 23)}
        ${segment("Minutes", "minute", 30, 0, 59)}
        <input type="hidden" data-stimeo--time-picker-target="field" />
      </div>`;
    application = Application.start();
    application.register("stimeo--time-picker", TimePickerController);
    await tick();
    expect(seg("hour").getAttribute("aria-valuenow")).toBe("23");
    expect(field().value).toBe("23:30");
  });

  it("overwrites incorrect authored ARIA bounds with controller-owned bounds", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--time-picker" role="group" aria-label="Time">
        ${segment("Hours", "hour", 9, -10, 99)}
        ${segment("Minutes", "minute", 30, 10, 30)}
        <input type="hidden" data-stimeo--time-picker-target="field" />
      </div>`;
    application = Application.start();
    application.register("stimeo--time-picker", TimePickerController);
    await tick();

    expect(seg("hour").getAttribute("aria-valuemin")).toBe("0");
    expect(seg("hour").getAttribute("aria-valuemax")).toBe("23");
    expect(seg("minute").getAttribute("aria-valuemin")).toBe("0");
    expect(seg("minute").getAttribute("aria-valuemax")).toBe("59");
  });

  it("uses the 24-hour and one-minute public defaults when Values are omitted", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--time-picker" role="group" aria-label="Time">
        ${segment("Hours", "hour", 9, 1, 12)}
        ${segment("Minutes", "minute", 30, 0, 59)}
        <input type="hidden" data-stimeo--time-picker-target="field" />
      </div>`;
    application = Application.start();
    application.register("stimeo--time-picker", TimePickerController);
    await tick();

    expect(seg("hour").getAttribute("aria-valuemax")).toBe("23");
    key(seg("minute"), "ArrowUp");
    expect(seg("minute").getAttribute("aria-valuenow")).toBe("31");
  });

  it("adopts a runtime-added segment and resets the value of a removed unit", async () => {
    await mount24();
    root().setAttribute("data-stimeo--time-picker-seconds-value", "true");
    controller().secondsValueChanged();
    await flushMicrotasks();
    const second = document.createElement("span");
    second.setAttribute("role", "spinbutton");
    second.setAttribute("aria-label", "Seconds");
    second.setAttribute("aria-valuenow", "45");
    second.setAttribute("data-segment", "second");
    second.setAttribute("data-stimeo--time-picker-target", "segment");
    second.setAttribute("data-action", "keydown->stimeo--time-picker#onKeydown");
    root().insertBefore(second, field());
    controller().segmentTargetConnected();
    await tick();

    expect(second.getAttribute("aria-valuemin")).toBe("0");
    expect(second.getAttribute("aria-valuemax")).toBe("59");
    expect(field().value).toBe("09:30:45");
    key(second, "ArrowUp");
    expect(field().value).toBe("09:30:46");

    second.remove();
    controller().segmentTargetDisconnected();
    await flushMicrotasks();
    expect(field().value).toBe("09:30:00");
  });

  it("adopts a replacement segment as the DOM source of truth", async () => {
    await mount24();
    const previous = seg("minute");
    const replacement = previous.cloneNode(true) as HTMLElement;
    replacement.setAttribute("aria-valuenow", "44");
    replacement.textContent = "44";
    previous.replaceWith(replacement);
    controller().segmentTargetDisconnected();
    controller().segmentTargetConnected();
    await flushMicrotasks();

    expect(replacement.getAttribute("aria-valuenow")).toBe("44");
    expect(field().value).toBe("09:44");
  });

  it("hydrates a runtime replacement field without reporting a user change", async () => {
    await mount24();
    const changes = vi.fn();
    root().addEventListener("stimeo--time-picker:change", changes);
    const previous = field();
    const replacement = document.createElement("input");
    replacement.type = "hidden";
    replacement.value = "stale";
    replacement.setAttribute("data-stimeo--time-picker-target", "field");
    previous.replaceWith(replacement);
    controller().fieldTargetDisconnected(previous);
    controller().fieldTargetConnected();
    await flushMicrotasks();

    expect(replacement.value).toBe("09:30");
    expect(changes).not.toHaveBeenCalled();
  });

  it("fills a field added at runtime without reporting an event", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--time-picker" role="group" aria-label="Time">
        ${segment("Hours", "hour", 9, 0, 23)}
        ${segment("Minutes", "minute", 30, 0, 59)}
      </div>`;
    application = Application.start();
    application.register("stimeo--time-picker", TimePickerController);
    await tick();
    const events = vi.fn();
    root().addEventListener("stimeo--time-picker:change", events);
    root().addEventListener("stimeo--time-picker:reconcile", events);
    const added = document.createElement("input");
    added.type = "hidden";
    added.setAttribute("data-stimeo--time-picker-target", "field");
    root().append(added);
    controller().fieldTargetConnected();
    await flushMicrotasks();

    expect(added.value).toBe("09:30");
    expect(events).not.toHaveBeenCalled();
  });

  it("fills the next field target when the current one leaves at runtime", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--time-picker" role="group" aria-label="Time">
        ${segment("Hours", "hour", 9, 0, 23)}
        ${segment("Minutes", "minute", 30, 0, 59)}
        <input type="hidden" data-stimeo--time-picker-target="field" />
        <input type="hidden" value="stale" data-stimeo--time-picker-target="field" />
      </div>`;
    application = Application.start();
    application.register("stimeo--time-picker", TimePickerController);
    await tick();
    const [current, next] = document.querySelectorAll<HTMLInputElement>(
      "[data-stimeo--time-picker-target='field']",
    );
    if (!current || !next) throw new Error("Expected two field targets");
    expect(current.value).toBe("09:30");
    expect(next.value).toBe("stale");

    current.remove();
    controller().fieldTargetDisconnected(current);
    await flushMicrotasks();

    expect(next.value).toBe("09:30");
  });

  it("adopts retained aria-valuenow morphs before the next user action", async () => {
    await mount24();
    const changes = vi.fn();
    root().addEventListener("stimeo--time-picker:change", changes);
    seg("hour").setAttribute("aria-valuenow", "15");
    await tick();

    expect(seg("hour").textContent).toBe("15");
    expect(field().value).toBe("15:30");
    expect(changes).not.toHaveBeenCalled();

    key(seg("hour"), "ArrowUp");
    expect(field().value).toBe("16:30");
  });

  it.each([
    ["Tab", "hour", {}],
    ["5", "hour", { ctrlKey: true }],
    ["x", "hour", {}],
    ["ArrowRight", "hour", {}],
    ["ArrowLeft", "minute", {}],
  ] as const)(
    "renders a pending page write it took in before %s on the %s, a key that moves no value",
    async (name, on, init) => {
      await mount24();
      const repairs: unknown[] = [];
      const changes = vi.fn();
      root().addEventListener("stimeo--time-picker:reconcile", (event) => {
        repairs.push((event as CustomEvent).detail);
      });
      root().addEventListener("stimeo--time-picker:change", changes);

      seg("hour").setAttribute("aria-valuenow", "15");
      key(seg(on), name, init);
      await tick();

      expect(seg("hour").textContent).toBe("15");
      expect(seg("hour").getAttribute("aria-valuetext")).toBe("15");
      expect(field().value).toBe("15:30");
      expect(repairs).toEqual([{ value: "15:30" }]);
      expect(changes).not.toHaveBeenCalled();
    },
  );

  it("renders a write taken in by a focus move before a key it leaves alone", async () => {
    await mount24();
    const repairs: unknown[] = [];
    root().addEventListener("stimeo--time-picker:reconcile", (event) => {
      repairs.push((event as CustomEvent).detail);
    });

    seg("hour").setAttribute("aria-valuenow", "15");
    key(seg("hour"), "ArrowRight");
    key(seg("minute"), "Tab");
    await tick();

    expect(field().value).toBe("15:30");
    expect(repairs).toEqual([{ value: "15:30" }]);
  });

  it("uses the adopted period when presentation changes before a render", async () => {
    await mount24({ hour: 21 });
    seg("minute").insertAdjacentHTML("afterend", segment("AM/PM", "meridiem", 1, 0, 1));
    await tick();
    const reconcile = vi.fn();
    const change = vi.fn();
    const nativeChange = vi.fn();
    root().addEventListener("stimeo--time-picker:reconcile", reconcile);
    root().addEventListener("stimeo--time-picker:change", change);
    field().addEventListener("change", nativeChange);

    seg("hour").setAttribute("aria-valuenow", "6");
    // A focus-only key takes in the morning hour without refreshing the period.
    key(seg("hour"), "ArrowRight");
    expect(document.activeElement).toBe(seg("minute"));
    expect(field().value).toBe("21:30");
    expect(seg("meridiem").getAttribute("aria-valuenow")).toBe("1");

    root().setAttribute("data-stimeo--time-picker-hour-cycle-value", "12");
    seg("minute").setAttribute("aria-valuenow", "45");
    await tick();

    expect(field().value).toBe("06:45");
    expect(seg("hour").getAttribute("aria-valuemax")).toBe("12");
    expect(seg("meridiem").getAttribute("aria-valuetext")).toBe("AM");
    expect(reconcile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ detail: { value: "06:45" } }),
    );
    expect(change).not.toHaveBeenCalled();
    expect(nativeChange).not.toHaveBeenCalled();
  });

  it("keeps a partial direct entry when only the field target is swapped", async () => {
    await mount24();
    seg("hour").focus();
    key(seg("hour"), "1");
    const replacement = field().cloneNode() as HTMLInputElement;
    field().replaceWith(replacement);
    await tick();

    key(seg("hour"), "4");

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("14");
    expect(replacement.value).toBe("14:30");
  });

  it("ignores retained attributes outside segment targets without clearing direct entry", async () => {
    await mount24();
    key(seg("hour"), "1");
    root().querySelector<HTMLElement>("[aria-hidden='true']")?.setAttribute("aria-valuenow", "45");
    await tick();

    key(seg("hour"), "4");

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("14");
    expect(field().value).toBe("14:30");
  });

  it("reconciles render Value and data-segment changes without a user change event", async () => {
    await mount12({ hour: 9, minute: 30, meridiem: 1 });
    const changes = vi.fn();
    root().addEventListener("stimeo--time-picker:change", changes);
    root().setAttribute("data-stimeo--time-picker-hour-cycle-value", "24");
    root().setAttribute("data-stimeo--time-picker-seconds-value", "true");
    controller().hourCycleValueChanged();
    controller().secondsValueChanged();
    await flushMicrotasks();

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("21");
    expect(seg("hour").getAttribute("aria-valuemin")).toBe("0");
    expect(seg("hour").getAttribute("aria-valuemax")).toBe("23");
    expect(field().value).toBe("21:30:00");
    expect(changes).not.toHaveBeenCalled();

    seg("minute").setAttribute("data-segment", "second");
    seg("second").setAttribute("aria-valuenow", "12");
    await tick();
    expect(field().value).toBe("21:00:12");
    expect(changes).not.toHaveBeenCalled();
  });

  it("keeps the instant when only hourCycle changes at runtime", async () => {
    await mount12({ hour: 9, minute: 30, meridiem: 1 });
    const events = vi.fn();
    root().addEventListener("stimeo--time-picker:change", events);
    root().addEventListener("stimeo--time-picker:reconcile", events);

    root().setAttribute("data-stimeo--time-picker-hour-cycle-value", "24");
    controller().hourCycleValueChanged();
    await flushMicrotasks();

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("21");
    expect(seg("hour").getAttribute("aria-valuemin")).toBe("0");
    expect(seg("hour").getAttribute("aria-valuemax")).toBe("23");
    expect(field().value).toBe("21:30");
    expect(events).not.toHaveBeenCalled();
  });

  it("recomposes the field and reports reconcile when only seconds changes at runtime", async () => {
    await mount24({ hour: 9, minute: 30 });
    const repairs: unknown[] = [];
    root().addEventListener("stimeo--time-picker:reconcile", (event) => {
      repairs.push((event as CustomEvent).detail);
    });

    root().setAttribute("data-stimeo--time-picker-seconds-value", "true");
    controller().secondsValueChanged();
    await flushMicrotasks();

    expect(field().value).toBe("09:30:00");
    expect(repairs).toEqual([{ value: "09:30:00" }]);
  });

  it("stops retained-attribute observation after disconnect", async () => {
    await mount24();
    controller().disconnect();

    seg("hour").setAttribute("aria-valuenow", "15");
    await tick();

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("15");
    expect(field().value).toBe("09:30");
  });

  it("removes its focusout listener on disconnect", async () => {
    await mount24();
    controller().disconnect();
    const ledger = recordListeners();
    try {
      controller().connect();
      expect(ledger.live(root(), "focusout")).toHaveLength(1);

      controller().disconnect();

      expect(ledger.live(root(), "focusout")).toEqual([]);
    } finally {
      ledger.restore();
    }
  });

  it("does not take its own reflections for page writes after a reconnect", async () => {
    // Each key press is its own task, so observer deliveries run between them.
    await mount24();
    controller().disconnect();
    controller().connect();

    key(seg("hour"), "1");
    await tick();
    key(seg("hour"), "4");

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("14");
    expect(field().value).toBe("14:30");
  });

  it("discards a partial direct-entry buffer on disconnect", async () => {
    await mount24();
    key(seg("hour"), "1");
    controller().disconnect();
    controller().connect();

    key(seg("hour"), "4");

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("4");
    expect(field().value).toBe("04:30");
  });

  it("falls back to the segment minimum for a non-numeric seeded value", async () => {
    await mount24({ hour: Number.NaN, minute: 30 });

    expect(seg("hour").getAttribute("aria-valuenow")).toBe("0");
    expect(field().value).toBe("00:30");
  });

  it("ignores malformed segment targets and key events outside a segment", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    document.body.innerHTML =
      '<div data-controller="stimeo--time-picker" role="group" aria-label="Time" ' +
      'data-action="keydown->stimeo--time-picker#onKeydown">' +
      '<span data-segment="zone" data-stimeo--time-picker-target="segment" aria-valuenow="5">' +
      "Zone</span>" +
      '<input type="hidden" data-stimeo--time-picker-target="field"></div>';
    application = Application.start();
    application.register("stimeo--time-picker", TimePickerController);
    await tick();
    const outsideEvent = keyEvent("ArrowUp");
    const malformedEvent = keyEvent("ArrowUp");

    // Neither malformed fixture target is focusable; preserve focus while probing rejection.
    typeKey(root(), outsideEvent);
    typeKey(seg("zone"), malformedEvent);

    expect(outsideEvent.defaultPrevented).toBe(false);
    expect(malformedEvent.defaultPrevented).toBe(false);
    expect(field().value).toBe("00:00");
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("skips malformed targets during auxiliary focus movement", async () => {
    await mount24();
    const malformed = document.createElement("span");
    malformed.setAttribute("data-segment", "zone");
    malformed.setAttribute("data-stimeo--time-picker-target", "segment");
    seg("hour").after(malformed);
    await tick();
    seg("hour").focus();

    key(seg("hour"), "ArrowRight");

    expect(document.activeElement).toBe(seg("minute"));
  });

  it("has no machine-detectable a11y violations", async () => {
    await mount24();
    await expectNoA11yViolations(root());
  });

  // Speech-order check for a single segment: pins the spinbutton role, the
  // accessible name, and the zero-padded value text.
  it("announces the spinbutton role, name, and value text for a segment", async () => {
    await mount24();
    const spoken = await captureSpeech({ container: seg("hour"), steps: 0 });
    expect(spoken).toEqual(["spinbutton, Hours, max value 23, min value 0, current value 09"]);
  });
});

/** Builds one spinbutton segment with its initial ARIA state. */
function segment(label: string, kind: string, now: number, min: number, max: number): string {
  const text = kind === "meridiem" ? (now === 1 ? "PM" : "AM") : String(now).padStart(2, "0");
  return `<span role="spinbutton" aria-label="${label}" tabindex="0"
    aria-valuenow="${now}" aria-valuemin="${min}" aria-valuemax="${max}" aria-valuetext="${text}"
    data-segment="${kind}" data-stimeo--time-picker-target="segment"
    data-action="keydown->stimeo--time-picker#onKeydown">${text}</span>`;
}

/** What TimePickerController writes, or reads, while the token of one of its targets is briefly away. */
describe("TimePickerController with a target that is briefly not one", () => {
  gap.describeTargetGap([
    ...gap.gapCases(
      "time-picker",
      TimePickerController,
      (part) => `
    <span ${part("segment", "hour")} role="spinbutton" tabindex="0" aria-label="Hour"
          aria-valuenow="1" data-segment="hour"
          data-action="keydown->stimeo--time-picker#onKeydown"></span>
    <span ${part("segment", "minute")} role="spinbutton" tabindex="0" aria-label="Minute"
          aria-valuenow="1" data-segment="minute"></span>
    <input ${part("field")} type="hidden">`,
      "",
      { field: gap.mirrored(".value", gap.keys("ArrowUp", "hour"), gap.keys("ArrowDown", "hour")) },
    ),
  ]);
});
