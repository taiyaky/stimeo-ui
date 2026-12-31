import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertDialogController } from "../src/controllers/alert_dialog_controller";
import { DialogController } from "../src/controllers/dialog_controller";
import { FilterController } from "../src/controllers/filter_controller";
import { IdleController } from "../src/controllers/idle_controller";
import { MAX_TIMER_DELAY_MS, SafeTimeout } from "../src/utils/safe_timeout";
import { StateRegions } from "../src/utils/state_regions";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { press } from "./helpers/keyboard";
import { leaseHost } from "./helpers/lease_host";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { withoutAttribute } from "./helpers/target_gap";
import { flushMicrotasks, tick } from "./helpers/timing";
import { morphContent } from "./helpers/turbo_morph";

/**
 * Behavioral tests for {@link IdleController}, driven by a mocked clock: the idle
 * timeout, activity resetting the clock, the two-stage prompt warning, the
 * `active` recovery event, visibility handling, and listener/timer teardown.
 */
describe("IdleController", () => {
  let application: Application | undefined;

  const mount = async (attrs = "", inner = "") => {
    document.body.innerHTML = `<div data-controller="stimeo--idle" ${attrs}>${inner}</div>`;
    application = Application.start();
    application.register("stimeo--idle", IdleController);
    await vi.advanceTimersByTimeAsync(0);
  };

  /** The declared regions of a session-timeout widget, authored for a fresh cycle. */
  const HIDDEN_REGIONS = `
    <p data-stimeo--idle-target="prompt" hidden>Your session expires in a minute.</p>
    <p data-stimeo--idle-target="idle" hidden>You have been signed out.</p>
  `;

  /** The same regions authored visible, which contradicts the phase a connection starts in. */
  const VISIBLE_REGIONS = `
    <p data-stimeo--idle-target="prompt">Your session expires in a minute.</p>
    <p data-stimeo--idle-target="idle">You have been signed out.</p>
  `;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    // A case that only reads a static declaration never mounts, so the teardown is
    // conditional; clearing the reference afterwards keeps each case from inheriting
    // an Application an earlier one started.
    if (application) disconnectAndStopApplication(application);
    application = undefined;
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  const root = () => query("[data-controller='stimeo--idle']");

  /** Simulates a user activity event on the document (capture listener catches it). */
  const activity = (type = "mousemove") => document.dispatchEvent(new Event(type));

  const collect = (type: "prompt" | "idle" | "active") => {
    const events: CustomEvent[] = [];
    root().addEventListener(`stimeo--idle:${type}`, (e) => events.push(e as CustomEvent));
    return events;
  };

  const promptRegion = () => query("[data-stimeo--idle-target='prompt']");
  const idleRegion = () => query("[data-stimeo--idle-target='idle']");

  describe("focus before a notification hides", () => {
    const phases =
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"';
    const controls = `
      <button id="origin">Edit</button><button id="previous">Previous</button>
      <section data-stimeo--idle-target="prompt"><button id="warning">Extend</button></section>
      <section data-stimeo--idle-target="prompt"><button id="sibling">Other warning</button></section>
      <section data-stimeo--idle-target="idle"><button id="expired">Sign in</button></section>
      <section data-stimeo--idle-target="idle"><button id="other-expired">Account</button></section>
      <button id="next">Next</button><h2 id="fallback" data-stimeo--idle-target="fallback" tabindex="-1">Settings</h2>`;

    it.each([
      ["prompt", 700, "#warning"],
      ["idle", 1000, "#expired"],
    ] as const)(
      "focuses the live fallback before hiding %s on activity",
      async (_, time, child) => {
        await mount(phases, controls);
        query("#origin").focus();
        vi.advanceTimersByTime(time);
        expect(document.activeElement).toBe(query("#origin"));
        const region = query(child).parentElement;
        query(child).focus();
        query("#fallback").outerHTML =
          '<h2 id="replacement" tabindex="-1" data-stimeo--idle-target="fallback">New destination</h2>';
        const onFocus = vi.fn(() => region?.hidden);
        query("#replacement").addEventListener("focus", onFocus);
        activity();
        expect(document.activeElement).toBe(query("#replacement"));
        expect(onFocus.mock.results.map((result) => result.value)).toEqual([false]);
        expect(region?.hidden).toBe(true);
      },
    );

    it("returns to the SVG link used before entering a warning", async () => {
      await mount(phases, `<svg><a href="#edit"><text>Edit</text></a></svg>${controls}`);
      const link = document.querySelector("svg a");
      if (!(link instanceof SVGElement)) throw new Error("Missing SVG link");
      query("#fallback").hidden = true;
      query("#previous").focus();
      vi.advanceTimersByTime(700);
      link.focus();
      expect(document.activeElement).toBe(link);
      query("#warning").focus();
      vi.advanceTimersByTime(300);
      expect(document.activeElement).toBe(link);
      expect(link.hasAttribute("tabindex")).toBe(false);
    });

    it("returns to the last control when something that takes no focus reports its loss", async () => {
      await mount(phases, controls);
      const formula = document.createElementNS("http://www.w3.org/1998/Math/MathML", "mi");
      root().append(formula);
      query("#fallback").hidden = true;
      query("#previous").focus();
      vi.advanceTimersByTime(700);
      query("#warning").focus();

      formula.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      vi.advanceTimersByTime(300);

      expect(document.activeElement).toBe(query("#previous"));
    });

    it("remembers the last external control when the warning expires", async () => {
      await mount(phases, controls);
      query("#previous").focus();
      vi.advanceTimersByTime(700);
      query("#origin").focus();
      query("#warning").focus();
      query("#sibling").focus();
      query("#fallback").hidden = true;
      const active = collect("active");
      await declare("events", '["focus","focusin","focusout","blur","keydown"]');
      vi.advanceTimersByTime(300);
      expect(document.activeElement).toBe(query("#origin"));
      expect(root().getAttribute("data-idle")).toBe("true");
      expect(active).toHaveLength(0);
      activity("keydown");
      expect(active).toHaveLength(1);
    });

    it.each([
      [false, "#next"],
      [true, "#previous"],
    ] as const)(
      "skips controls in other closing warnings with next disabled %s",
      async (disabled, id) => {
        await mount(phases, controls);
        vi.advanceTimersByTime(700);
        query("#warning").focus();
        query("#sibling").setAttribute("data-stimeo--idle-target", "fallback");
        query("#fallback").remove();
        query<HTMLButtonElement>("#next").disabled = disabled;
        activity();
        expect(document.activeElement).toBe(query(id));
      },
    );

    it("leaves external focus alone when all warning regions hide", async () => {
      await mount(phases, controls);
      vi.advanceTimersByTime(700);
      query("#warning").focus();
      query("#next").focus();
      vi.advanceTimersByTime(300);
      expect(document.activeElement).toBe(query("#next"));
      expect(promptRegion().hidden).toBe(true);
      expect(idleRegion().hidden).toBe(false);
    });

    it("keeps a dismissed prompt hidden after a filter applied during focus transfer clears", async () => {
      await mount(
        phases,
        `<div data-controller="stimeo--filter">
          <label><input type="checkbox" value="news" data-stimeo--filter-target="control">News</label>
          <button data-stimeo--idle-target="fallback">Settings</button>
          <section data-stimeo--idle-target="prompt" data-stimeo--filter-target="item"
                   data-stimeo--filter-tokens="alerts" hidden><button id="warning">Extend</button></section>
          <p id="other" data-stimeo--filter-target="item" data-stimeo--filter-tokens="alerts">Other alert</p>
        </div>`,
      );
      application?.register("stimeo--filter", FilterController);
      await vi.advanceTimersByTimeAsync(0);
      const prompt = promptRegion();
      const other = query("#other");
      const fallback = query("[data-stimeo--idle-target='fallback']");
      const box = query<HTMLInputElement>("input");
      const filter = (checked: boolean) => {
        box.checked = checked;
        box.dispatchEvent(new Event("change", { bubbles: true }));
      };
      const active = collect("active");
      vi.advanceTimersByTime(700);
      expect(prompt.hidden).toBe(false);
      expect(other.hidden).toBe(false);
      query("#warning").focus();
      const onFocus = vi.fn(() => {
        const visible = !prompt.hidden;
        filter(true);
        return visible;
      });
      fallback.addEventListener("focus", onFocus);
      activity();
      expect(onFocus.mock.results.map((result) => result.value)).toEqual([true]);
      expect(prompt.hidden).toBe(true);
      expect(other.hidden).toBe(true);
      filter(false);
      expect(other.hidden).toBe(false);
      expect(root().hasAttribute("data-prompt")).toBe(false);
      expect(active).toHaveLength(1);
      expect(document.activeElement).toBe(fallback);
      expect(prompt.hidden).toBe(true);
    });

    it.each([
      ["connected", "#fallback"],
      ["unloaded", "#next"],
      ["target removed", "#previous"],
    ])(
      "moves focus before another owner stops showing the prompt (%s)",
      async (state, selector) => {
        await mount(phases, controls.replace('"prompt"', '"prompt" hidden'));
        const prompt = promptRegion();
        const cover = new StateRegions({ whenTrue: () => [prompt] }, leaseHost("other-owner"));
        expect(prompt.hidden).toBe(true);
        cover.reflect(prompt, true);
        query("#origin").focus();
        query("#warning").focus();
        if (state === "unloaded") application?.unload("stimeo--idle");
        if (state === "target removed") {
          prompt.removeAttribute("data-stimeo--idle-target");
          query<HTMLButtonElement>("#next").disabled = true;
        }
        await vi.advanceTimersByTimeAsync(0);
        expect(prompt.hidden).toBe(false);
        expect(document.activeElement).toBe(query("#warning"));

        const destination = query(selector);
        const onFocus = vi.fn(() => prompt.hidden);
        destination.addEventListener("focus", onFocus);
        cover.release(prompt);
        expect(onFocus).toHaveReturnedWith(false);
        expect(prompt.hidden).toBe(true);
        expect(document.activeElement).toBe(destination);
      },
    );

    it("gives the element back what its author wrote once the identifier leaves it", async () => {
      await mount(`${phases} data-prompt="off" data-idle="off"`);
      const element = root();

      for (const elapsed of [700, 300]) {
        vi.advanceTimersByTime(elapsed);
        element.removeAttribute("data-controller");
        await vi.advanceTimersByTimeAsync(0);
        expect([element.dataset.prompt, element.dataset.idle]).toEqual(["off", "off"]);
        element.setAttribute("data-controller", "stimeo--idle");
        await vi.advanceTimersByTimeAsync(0);
        vi.advanceTimersByTime(700);
      }
    });

    it("gives a region that is no target any more the visibility its author wrote", async () => {
      await mount(phases, controls.replace('"prompt"', '"prompt" hidden'));
      const [hidden, shown] = ["#warning", "#sibling"].map((id) => query(id).parentElement);
      vi.advanceTimersByTime(700);
      query("#warning").focus();

      hidden?.removeAttribute("data-stimeo--idle-target");
      await vi.advanceTimersByTimeAsync(0);
      expect(hidden?.outerHTML).toContain('<section hidden="">');
      expect(document.activeElement).toBe(query("#sibling"));
      activity("mousemove");
      expect(shown?.hidden).toBe(true);
      shown?.removeAttribute("data-stimeo--idle-target");
      await vi.advanceTimersByTimeAsync(0);

      expect(shown?.outerHTML).toMatch(/^<section><button/);
    });

    it.each([
      [700, "#warning", "#sibling", "idle"],
      [1000, "#expired", "#other-expired", "prompt"],
    ] as const)(
      "skips a closing sibling but accepts its control once its phase is visible again at %i ms",
      async (time, firstId, siblingId, inactivePhase) => {
        await mount(phases, controls);
        const first = query(firstId);
        const sibling = query(siblingId);
        query("#fallback").removeAttribute("data-stimeo--idle-target");
        sibling.setAttribute("data-stimeo--idle-target", "fallback");
        vi.advanceTimersByTime(time);
        first.focus();
        const arrivals = vi.fn();
        sibling.addEventListener("focus", arrivals);
        activity();
        expect(arrivals).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(query("#next"));

        vi.advanceTimersByTime(time);
        const newNotice = query("#previous");
        newNotice.focus();
        newNotice.setAttribute("data-stimeo--idle-target", inactivePhase);
        await vi.advanceTimersByTimeAsync(0);
        expect(newNotice.hidden).toBe(true);
        expect(document.activeElement).toBe(sibling);
        expect(arrivals).toHaveBeenCalledOnce();
      },
    );

    it("resolves the same number of target lists when many unfocused notices close", async () => {
      await mount(phases, controls);
      const detector = root();
      query("#origin").focus();
      const scansOnWake = () => {
        const scans = vi.spyOn(detector, "querySelectorAll");
        try {
          activity();
          return scans.mock.calls.length;
        } finally {
          scans.mockRestore();
        }
      };
      vi.advanceTimersByTime(700);
      expect(promptRegion().hidden).toBe(false);
      const baseline = scansOnWake();
      expect(promptRegion().hidden).toBe(true);
      detector.insertAdjacentHTML(
        "beforeend",
        '<section data-stimeo--idle-target="prompt"></section>'.repeat(20),
      );
      await vi.advanceTimersByTimeAsync(700);
      expect(instance().promptTargets).toHaveLength(22);
      expect(instance().promptTargets.every((notice) => !notice.hidden)).toBe(true);
      expect(scansOnWake()).toBe(baseline);
      expect(instance().promptTargets.every((notice) => notice.hidden)).toBe(true);
      expect(document.activeElement).toBe(query("#origin"));
    });

    /** Focuses a control, then the warning that has come up, so closing it moves focus. */
    const entersWarning = () => {
      query("#origin").focus();
      vi.advanceTimersByTime(700);
      query("#warning").focus();
    };

    it("focuses the fallback whose target attribute is away for the length of the activity", async () => {
      await mount(phases, controls);
      entersWarning();
      withoutAttribute(query("#fallback"), "data-stimeo--idle-target", () => void activity());
      expect(document.activeElement).toBe(query("#fallback"));
    });

    it("focuses a fallback that has only arrived and whose attribute is away the same way", async () => {
      await mount(phases, controls.replace(' data-stimeo--idle-target="fallback"', ""));
      query("#fallback").setAttribute("data-stimeo--idle-target", "fallback");
      await vi.advanceTimersByTimeAsync(0);
      entersWarning();
      withoutAttribute(query("#fallback"), "data-stimeo--idle-target", () => void activity());
      expect(document.activeElement).toBe(query("#fallback"));
    });

    it.each(["here", "away"] as const)(
      "leaves alone a fallback that stopped being one while the controller was %s",
      async (place) => {
        await mount(phases, controls);
        const detector = root();
        const fallback = query("#fallback");
        if (place === "away") {
          detector.remove();
          await vi.advanceTimersByTimeAsync(0);
        }
        fallback.removeAttribute("data-stimeo--idle-target");
        if (place === "away") document.body.append(detector);
        await vi.advanceTimersByTimeAsync(0);
        entersWarning();
        activity();
        expect(document.activeElement).toBe(query("#origin"));
      },
    );

    it("retreats when an already focused control becomes a hidden-phase target", async () => {
      await mount(phases, controls);
      query("#fallback").remove();
      query("#origin").focus();
      const replacement = query("#previous");
      replacement.focus();
      replacement.setAttribute("data-stimeo--idle-target", "idle");
      await vi.advanceTimersByTimeAsync(0);
      expect(replacement.hidden).toBe(true);
      expect(document.activeElement).toBe(query("#origin"));
    });
  });

  const instance = () =>
    application?.getControllerForElementAndIdentifier(root(), "stimeo--idle") as IdleController;

  /** The Value callback each declaration change reaches. */
  const CALLBACKS = {
    timeout: "timeoutValueChanged",
    "prompt-before": "promptBeforeValueChanged",
    events: "eventsValueChanged",
  } as const;

  /**
   * Rewrites a Value in place, the way a Turbo morph or a script does, then calls its
   * callback directly, so the case asserts what the callback does without depending on
   * when the value observer delivers its own call.
   */
  const declare = async (name: keyof typeof CALLBACKS, raw: string) => {
    root().setAttribute(`data-stimeo--idle-${name}-value`, raw);
    await vi.advanceTimersByTimeAsync(0);
    instance()[CALLBACKS[name]]();
  };

  /**
   * Records the public events as they bubble to `document`, which outlives the element
   * a case mounts — the only vantage point that covers the connection itself.
   */
  const collectOnDocument = () => {
    const types: string[] = [];
    const bound = (["prompt", "idle", "active"] as const).map((type) => {
      const name = `stimeo--idle:${type}`;
      const listener = () => types.push(type);
      document.addEventListener(name, listener);
      return { name, listener };
    });
    return {
      types,
      stop: () => {
        for (const { name, listener } of bound) document.removeEventListener(name, listener);
      },
    };
  };

  /**
   * Counts the timer scheduling the controller does, by wrapping the platform
   * `setTimeout` its timer registry calls (install after `mount()` so the arming
   * `connect()` does is not counted).
   *
   * The invariants below — "an activity event schedules nothing" and "a lapsed check
   * reschedules exactly once for the time remaining" — are statements about timer
   * operations, and both have the same observable outcome as the code that breaks
   * them: re-arming per event and rescheduling with 0 instead of the remaining time
   * still put `idle` / `prompt` at the same instant. The count is the only reading
   * that separates them.
   */
  const countScheduling = () => {
    const original = window.setTimeout;
    const counter = {
      calls: 0,
      restore: () => {
        window.setTimeout = original;
      },
    };
    window.setTimeout = ((...args: unknown[]) => {
      counter.calls += 1;
      return (original as (...a: unknown[]) => number)(...args);
    }) as unknown as typeof window.setTimeout;
    return counter;
  };

  it("still arms when the activity-events declaration is malformed", async () => {
    // Stimulus's own Array reader throws out of the value observer before any
    // callback runs, which would stop the controller connecting at all.
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-events-value="[not json"',
    );

    vi.advanceTimersByTime(1000);
    expect(root().hasAttribute("data-idle")).toBe(true);

    // The default activity signals are still bound, so a real event recovers.
    document.dispatchEvent(new Event("keydown"));
    expect(root().hasAttribute("data-idle")).toBe(false);
  });

  it("fires idle and marks the element after the timeout elapses", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const idle = collect("idle");

    vi.advanceTimersByTime(999);
    expect(idle).toHaveLength(0);
    expect(root().hasAttribute("data-idle")).toBe(false);

    vi.advanceTimersByTime(1);
    expect(idle).toHaveLength(1);
    expect(idle.map((e) => e.detail)).toEqual([{}]);
    expect(root().getAttribute("data-idle")).toBe("true");
  });

  it.each(["-1", "0", "NaN", "Infinity", "2147483648"])(
    "uses the default deadline for invalid timeout %s",
    async (raw) => {
      await mount(`data-stimeo--idle-timeout-value="${raw}"`, HIDDEN_REGIONS);
      const idle = collect("idle");
      const active = collect("active");

      vi.advanceTimersByTime(899_999);
      expect(idle).toEqual([]);
      expect(idleRegion().hidden).toBe(true);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(1);
      expect(root().getAttribute("data-idle")).toBe("true");
      expect(idleRegion().hidden).toBe(false);

      activity();
      expect(active).toHaveLength(1);
      expect(idleRegion().hidden).toBe(true);
      expect(root().hasAttribute("data-idle")).toBe(false);
      expect(root().getAttribute("data-stimeo--idle-timeout-value")).toBe(raw);
    },
  );

  it.each(["-1", "NaN", "Infinity"])(
    "disables the prompt for invalid promptBefore %s while preserving the idle deadline",
    async (raw) => {
      await mount(
        `data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="${raw}"`,
        HIDDEN_REGIONS,
      );
      const prompt = collect("prompt");
      const idle = collect("idle");
      vi.advanceTimersByTime(999);
      expect(prompt).toEqual([]);
      expect(idle).toEqual([]);
      expect(promptRegion().hidden).toBe(true);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(1);
      expect(prompt).toEqual([]);
      expect(idleRegion().hidden).toBe(false);
      expect(root().getAttribute("data-stimeo--idle-prompt-before-value")).toBe(raw);
    },
  );

  it("withdraws a pending prompt when promptBefore becomes NaN", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
      HIDDEN_REGIONS,
    );
    const prompt = collect("prompt");
    const idle = collect("idle");
    vi.advanceTimersByTime(600);
    root().setAttribute("data-stimeo--idle-prompt-before-value", "NaN");
    vi.advanceTimersByTime(100);
    expect(prompt).toEqual([]);
    expect(promptRegion().hidden).toBe(true);
    vi.advanceTimersByTime(300);
    expect(prompt).toEqual([]);
    expect(idle).toHaveLength(1);
    expect(idleRegion().hidden).toBe(false);
  });

  it("falls back to the documented default timeout", async () => {
    await mount();
    const idle = collect("idle");

    vi.advanceTimersByTime(899_999);
    expect(idle).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(idle).toHaveLength(1);
  });

  it.each(["mousemove", "mousedown", "keydown", "wheel", "touchstart", "scroll"])(
    "treats the default-list %s event as activity",
    async (type) => {
      await mount('data-stimeo--idle-timeout-value="1000"');
      const idle = collect("idle");

      vi.advanceTimersByTime(900);
      activity(type);
      vi.advanceTimersByTime(900); // 1800 total, 900 since the activity
      expect(idle).toHaveLength(0);
      vi.advanceTimersByTime(100);
      expect(idle).toHaveLength(1);
    },
  );

  it("sees a non-bubbling activity event raised on a descendant", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    root().innerHTML = "<div id='inner'></div>";
    const idle = collect("idle");

    vi.advanceTimersByTime(900);
    // `scroll` does not bubble, so only the capture-phase document listener sees it.
    query("#inner").dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(900);
    expect(idle).toHaveLength(0);
    vi.advanceTimersByTime(100);
    expect(idle).toHaveLength(1);
  });

  it("schedules no timer per activity event and reschedules the idle check once", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const idle = collect("idle");
    const timers = countScheduling();
    try {
      // Ten activity events across 900ms: the hot path is a timestamp write, so the
      // armed timers are left alone rather than torn down and re-created each time.
      for (let i = 0; i < 10; i += 1) {
        vi.advanceTimersByTime(90);
        activity();
      }
      expect(timers.calls).toBe(0);

      // The idle check lapses at t = 1000 with 900ms left since the last activity and
      // reschedules itself for exactly that, so it fires once, at t = 1900.
      vi.advanceTimersByTime(1000);
      expect(idle).toHaveLength(1);
      expect(timers.calls).toBe(1);
    } finally {
      timers.restore();
    }
  });

  it.each([
    ["idle", false],
    ["idle", true],
    ["prompt", false],
    ["prompt", true],
  ] as const)(
    "bounds the derived %s delay and preserves its deadline (clock rewind: %s)",
    async (phase, rewind) => {
      await mount(
        `data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="${phase === "prompt" ? 300 : 0}"`,
        HIDDEN_REGIONS,
      );
      const idle = collect("idle");
      const prompt = collect("prompt");
      vi.advanceTimersByTime(600);
      const before = Date.now();
      if (rewind) vi.setSystemTime(before - 2 * MAX_TIMER_DELAY_MS);
      else activity();
      expect(Date.now()).toBe(rewind ? before - 2 * MAX_TIMER_DELAY_MS : before);
      const schedule = vi.spyOn(SafeTimeout.prototype, "set");
      try {
        vi.advanceTimersByTime(phase === "prompt" ? 100 : 400);
        expect(schedule).toHaveBeenCalledTimes(1);
        expect(schedule.mock.calls[0]?.[1]).toBe(rewind ? MAX_TIMER_DELAY_MS : 600);
        expect(prompt).toEqual([]);
        expect(idle).toEqual([]);

        if (rewind) {
          vi.advanceTimersByTime(MAX_TIMER_DELAY_MS);
          expect(prompt).toEqual([]);
          expect(idle).toEqual([]);
          vi.advanceTimersByTime(MAX_TIMER_DELAY_MS);
        } else {
          vi.advanceTimersByTime(600);
        }
        expect(phase === "prompt" ? prompt : idle).toHaveLength(1);
        if (phase === "prompt") {
          expect(prompt[0]?.detail).toEqual({ remaining: 300 });
          expect(promptRegion().hidden).toBe(false);
          expect(idle).toEqual([]);
          vi.advanceTimersByTime(300);
          expect(idle).toHaveLength(1);
        }
        expect(idleRegion().hidden).toBe(false);
        expect(promptRegion().hidden).toBe(true);
        for (const [, delay] of schedule.mock.calls) {
          expect(delay).toBeGreaterThan(0);
          expect(delay).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
        }
      } finally {
        schedule.mockRestore();
      }
    },
  );

  it("cancels a chunked deadline after a clock rewind on disconnect", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const idle = collect("idle");
    vi.setSystemTime(Date.now() - 2 * MAX_TIMER_DELAY_MS);
    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(1);
    const instance = application?.getControllerForElementAndIdentifier(root(), "stimeo--idle");
    expect(instance).toBeInstanceOf(IdleController);
    instance?.disconnect();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(2 * MAX_TIMER_DELAY_MS);
    expect(idle).toEqual([]);
  });

  it("reschedules the prompt check once for its remaining time", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
    );
    const prompt = collect("prompt");
    const idle = collect("idle");
    const timers = countScheduling();
    try {
      vi.advanceTimersByTime(600);
      activity();
      expect(timers.calls).toBe(0);

      // Both checks lapse against a newer baseline and each reschedules once: the
      // prompt at t = 700 for 600ms, the idle check at t = 1000 for 600ms.
      vi.advanceTimersByTime(1000);
      expect(prompt).toHaveLength(1);
      expect(idle).toHaveLength(1);
      expect(timers.calls).toBe(2);
    } finally {
      timers.restore();
    }
  });

  it("fires idle exactly one timeout after the last of many activity events", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const idle = collect("idle");
    // Hammer activity past the original deadline; the self-rescheduling timer must
    // keep tracking the last activity rather than firing at the initial arm time.
    for (let t = 0; t < 1500; t += 100) {
      vi.advanceTimersByTime(100);
      activity(); // last activity lands at t = 1500
    }
    expect(idle).toHaveLength(0);
    vi.advanceTimersByTime(999);
    expect(idle).toHaveLength(0);
    vi.advanceTimersByTime(1); // 1000 after the final activity
    expect(idle).toHaveLength(1);
  });

  it("re-arms after waking so a later idle period fires again", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const idle = collect("idle");

    vi.advanceTimersByTime(1000);
    expect(idle).toHaveLength(1);

    activity();
    expect(root().hasAttribute("data-idle")).toBe(false);

    vi.advanceTimersByTime(1000);
    expect(idle).toHaveLength(2);
    expect(root().getAttribute("data-idle")).toBe("true");
  });

  it("emits no prompt while promptBefore keeps its default of 0", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const prompt = collect("prompt");
    const idle = collect("idle");

    vi.advanceTimersByTime(1000);
    expect(prompt).toHaveLength(0);
    expect(idle).toHaveLength(1);
  });

  it("fires prompt before idle when promptBefore is set", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
    );
    const prompt = collect("prompt");
    const idle = collect("idle");

    vi.advanceTimersByTime(700); // timeout - promptBefore
    expect(prompt).toHaveLength(1);
    expect(prompt[0]?.detail).toEqual({ remaining: 300 });
    expect(idle).toHaveLength(0);

    vi.advanceTimersByTime(300); // full timeout
    expect(idle).toHaveLength(1);
  });

  it("does not warn once the timeout has already lapsed", async () => {
    // Narrowing the warning window while the cycle runs moves the warning onto the
    // idle deadline itself. Idle is the later phase, so the window the warning
    // belongs to is over by the time it arrives.
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
      HIDDEN_REGIONS,
    );
    const prompt = collect("prompt");
    const idle = collect("idle");

    vi.advanceTimersByTime(600);
    root().setAttribute("data-stimeo--idle-prompt-before-value", "0");
    vi.advanceTimersByTime(400); // 1000 overall: the idle deadline

    expect(idle).toHaveLength(1);
    expect(prompt).toHaveLength(0);
    expect(root().hasAttribute("data-prompt")).toBe(false);
    expect(promptRegion().hidden).toBe(true);
    expect(idleRegion().hidden).toBe(false);
  });

  it("pushes the prompt back when activity resets the clock", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
    );
    const prompt = collect("prompt");

    vi.advanceTimersByTime(500);
    activity();
    vi.advanceTimersByTime(200); // t = 700 overall, but only 200 since the activity
    expect(prompt).toHaveLength(0);

    vi.advanceTimersByTime(500); // 700 since the activity
    expect(prompt).toHaveLength(1);
  });

  it("emits idle once when activity interrupts the prompt window", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
    );
    const prompt = collect("prompt");
    const idle = collect("idle");

    vi.advanceTimersByTime(700);
    expect(prompt).toHaveLength(1);

    // Waking mid-prompt leaves the idle check still pending; re-arming must replace it
    // rather than run a second chain alongside the fresh one.
    activity();
    vi.advanceTimersByTime(1000);
    expect(prompt).toHaveLength(2);
    expect(idle).toHaveLength(1);
  });

  it("fires active and clears the marker when the user returns after idle", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const active = collect("active");

    vi.advanceTimersByTime(1000);
    expect(root().getAttribute("data-idle")).toBe("true");

    activity();
    expect(active).toHaveLength(1);
    expect(active.map((e) => e.detail)).toEqual([{}]);
    expect(root().hasAttribute("data-idle")).toBe(false);
  });

  it("clears a stale idle marker carried in by a restored snapshot", async () => {
    // A page cached mid-idle is restored with the marker already set, while the
    // controller starts a brand-new cycle.
    await mount('data-stimeo--idle-timeout-value="1000" data-idle="true"');
    const active = collect("active");

    expect(root().hasAttribute("data-idle")).toBe(false);
    activity();
    expect(active).toHaveLength(0);

    vi.advanceTimersByTime(1000);
    expect(root().getAttribute("data-idle")).toBe("true");
  });

  it("emits active once per return, not once per activity event", async () => {
    // Waking clears both flags, so a burst of activity is one return: the hot path stays
    // a timestamp write and the timers are not re-armed on every event.
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
    );
    const active = collect("active");

    vi.advanceTimersByTime(700); // prompt fired, not idle yet
    activity();
    activity();
    activity();
    expect(active).toHaveLength(1);

    vi.advanceTimersByTime(1000); // prompt then idle, measured from the last activity
    expect(root().getAttribute("data-idle")).toBe("true");
    activity();
    activity();
    activity();
    expect(active).toHaveLength(2);
    expect(root().hasAttribute("data-idle")).toBe(false);
  });

  it("fires active when the user responds during the prompt window (before idle)", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
    );
    const active = collect("active");
    const idle = collect("idle");

    vi.advanceTimersByTime(700); // prompt fired, not idle yet
    activity();
    expect(active).toHaveLength(1);

    // Re-arming starts a fresh full cycle, so idle has not fired yet.
    vi.advanceTimersByTime(999);
    expect(idle).toHaveLength(0);
  });

  it("does not fire active without a preceding prompt or idle", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const active = collect("active");
    vi.advanceTimersByTime(500);
    activity();
    expect(active).toHaveLength(0);
  });

  it("treats returning to a visible tab as activity", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const active = collect("active");
    vi.advanceTimersByTime(1000); // idle
    expect(root().getAttribute("data-idle")).toBe("true");

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(active).toHaveLength(1);
    expect(root().hasAttribute("data-idle")).toBe(false);
  });

  it("keeps the clock running while the tab is hidden", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const idle = collect("idle");
    const active = collect("active");

    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    try {
      vi.advanceTimersByTime(900);
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(100);

      expect(active).toHaveLength(0);
      expect(idle).toHaveLength(1);
    } finally {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    }
  });

  it("ignores a custom activity event list outside it", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-events-value=\'["keydown"]\'',
    );
    const idle = collect("idle");
    vi.advanceTimersByTime(900);
    activity("mousemove"); // not in the list → does not reset
    vi.advanceTimersByTime(100);
    expect(idle).toHaveLength(1);
  });

  it("removes the activity listeners it registered even after the events Value changed", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-events-value=\'["mousemove"]\'',
    );
    const element = root();
    const active = collect("active");

    vi.advanceTimersByTime(1000);
    expect(element.getAttribute("data-idle")).toBe("true");

    element.setAttribute("data-stimeo--idle-events-value", '["keydown"]');
    element.remove();
    await vi.advanceTimersByTimeAsync(0);

    activity("mousemove");
    expect(active).toHaveLength(0);
    expect(element.getAttribute("data-idle")).toBe("true");
  });

  it("stops watching visibility after disconnect", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const element = root();
    const active = collect("active");

    vi.advanceTimersByTime(1000);
    expect(element.getAttribute("data-idle")).toBe("true");

    element.remove();
    await vi.advanceTimersByTimeAsync(0);

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));

    expect(active).toHaveLength(0);
    expect(element.getAttribute("data-idle")).toBe("true");
  });

  it("stops timers and listeners after disconnect", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    const idle = collect("idle");
    root().remove();
    await vi.advanceTimersByTimeAsync(0);

    vi.advanceTimersByTime(2000);
    expect(idle).toHaveLength(0);
  });

  /** Puts the detector into another container in one go, and lets Stimulus answer. */
  const move = async (onTheWay: () => void = () => {}) => {
    const element = root();
    const box = document.createElement("section");
    element.replaceWith(box);
    onTheWay();
    box.append(element);
    await flushMicrotasks();
    await flushMicrotasks();
    expect(root().parentElement).toBe(box);
  };

  describe("when the element moves within the page", () => {
    const WINDOW =
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"';
    const NOTICES = `
      <button id="outside">Outside</button>
      <div data-stimeo--idle-target="prompt" hidden>
        <button id="stay" data-action="stimeo--idle#resume">Stay</button>
      </div>
      <div data-stimeo--idle-target="idle" hidden><button id="login">Sign in</button></div>`;
    const record = () => {
      const log: string[] = [];
      for (const type of ["prompt", "idle", "active"]) {
        root().addEventListener(`stimeo--idle:${type}`, (event) => {
          const { remaining } = (event as CustomEvent<{ remaining?: number }>).detail;
          log.push(remaining === undefined ? type : `${type} ${remaining}`);
        });
      }
      return log;
    };

    it("keeps the deadlines of the last activity", async () => {
      await mount(WINDOW, NOTICES);
      const log = record();
      vi.advanceTimersByTime(400);
      activity();
      vi.advanceTimersByTime(600);

      await move();

      vi.advanceTimersByTime(99);
      expect(log).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(log).toEqual(["prompt 300"]);
      vi.advanceTimersByTime(299);
      expect(log).toEqual(["prompt 300"]);
      vi.advanceTimersByTime(1);
      expect(log).toEqual(["prompt 300", "idle"]);
    });

    it("keeps the warning up, without a second one, until the deadline it had", async () => {
      await mount(WINDOW, NOTICES);
      const log = record();
      vi.advanceTimersByTime(800);

      await move();

      expect(promptRegion().hidden).toBe(false);
      expect(root().getAttribute("data-prompt")).toBe("true");
      vi.advanceTimersByTime(199);
      expect(log).toEqual(["prompt 300"]);
      vi.advanceTimersByTime(1);
      expect(log).toEqual(["prompt 300", "idle"]);
    });

    it("answers the warning it kept", async () => {
      await mount(WINDOW, NOTICES);
      const log = record();
      vi.advanceTimersByTime(800);

      await move();
      query("#stay").click();

      expect(log).toEqual(["prompt 300", "active"]);
      expect(promptRegion().hidden).toBe(true);
      vi.advanceTimersByTime(699);
      expect(log).toEqual(["prompt 300", "active"]);
      vi.advanceTimersByTime(1);
      expect(log).toEqual(["prompt 300", "active", "prompt 300"]);
    });

    it("stays idle, and reports the return of the user once", async () => {
      await mount(WINDOW, NOTICES);
      const log = record();
      vi.advanceTimersByTime(1000);

      await move();

      expect(idleRegion().hidden).toBe(false);
      expect(root().getAttribute("data-idle")).toBe("true");
      vi.advanceTimersByTime(5000);
      expect(log).toEqual(["prompt 300", "idle"]);
      activity();
      activity();
      expect(log).toEqual(["prompt 300", "idle", "active"]);
      expect(idleRegion().hidden).toBe(true);
    });

    it.each([
      ["the warning", 600, 200, ["prompt 200"]],
      ["the timeout", 800, 200, ["prompt 300", "idle"]],
      ["both", 600, 5000, ["idle"]],
    ])(
      "reports %s once where the time for it passes on the way",
      async (_, before, away, expected) => {
        await mount(WINDOW, NOTICES);
        const log = record();
        vi.advanceTimersByTime(before);

        // The page is busy while the element is out: the clock goes on, and no timer runs.
        await move(() => vi.setSystemTime(Date.now() + away));
        vi.advanceTimersByTime(0);

        expect(log).toEqual(expected);
        vi.advanceTimersByTime(1);
        expect(log).toEqual(expected);
      },
    );

    it("follows the declarations that came with the move", async () => {
      await mount(`${WINDOW} data-stimeo--idle-events-value='["mousemove"]'`, NOTICES);
      const log = record();
      vi.advanceTimersByTime(600);

      const element = root();
      await move(() => {
        element.setAttribute("data-stimeo--idle-timeout-value", "2000");
        element.setAttribute("data-stimeo--idle-events-value", '["keydown"]');
      });

      vi.advanceTimersByTime(1099);
      expect(log).toEqual([]);
      activity("mousemove");
      vi.advanceTimersByTime(1);
      expect(log).toEqual(["prompt 300"]);
      activity("keydown");
      expect(log).toEqual(["prompt 300", "active"]);
    });

    /** Has a morph put the detector into another container, with `onTheWay` as it begins. */
    const morphMove = async (onTheWay: () => void = () => {}) => {
      const element = root();
      const rendered = document.createElement("body");
      const box = document.createElement(element.parentElement?.localName === "b" ? "i" : "b");
      box.append(element.cloneNode(true));
      rendered.append(box);
      document.addEventListener("turbo:before-morph-element", onTheWay, { once: true });
      morphContent(document.body, rendered);
      await flushMicrotasks();
      await flushMicrotasks();
      expect(root()).toBe(element);
      expect(element.parentElement?.localName).toBe(box.localName);
    };

    it("leaves the control in the notice its focus as a morph moves it, without a word", async () => {
      await mount(`id="host" ${WINDOW}`, NOTICES);
      query("#outside").focus();
      vi.advanceTimersByTime(800);
      query("#stay").focus();
      const heard = vi.fn();
      document.addEventListener("focusin", heard);

      for (let round = 0; round < 2; round += 1) {
        await morphMove();
        expect(document.activeElement).toBe(query("#stay"));
        expect(promptRegion().hidden).toBe(false);
      }

      expect(heard).not.toHaveBeenCalled();
      document.removeEventListener("focusin", heard);
    });

    it("still sends the focus back to where the user was before the warning", async () => {
      await mount(
        `id="host" ${WINDOW}`,
        `<button id="before">Before</button>${NOTICES}<button id="after">After</button>`,
      );
      query("#before").focus();
      vi.advanceTimersByTime(800);
      query("#stay").focus();

      await morphMove();
      query("#stay").click();

      expect(promptRegion().hidden).toBe(true);
      expect(document.activeElement).toBe(query("#before"));
    });

    it("leaves a focus lost that a script's move dropped", async () => {
      await mount(`id="host" ${WINDOW}`, NOTICES);
      vi.advanceTimersByTime(800);
      query("#stay").focus();

      await move();
      expect(document.activeElement).toBe(document.body);
      await morphMove();
      expect(document.activeElement).toBe(document.body);
    });

    it.each<[string, () => void]>([
      ["put focus down before", () => query("#stay").blur()],
      ["went to another control before", () => query("#outside").focus()],
    ])("moves no focus for a user who %s", async (_, leave) => {
      await mount(`id="host" ${WINDOW}`, NOTICES);
      vi.advanceTimersByTime(800);
      query("#stay").focus();
      leave();
      vi.advanceTimersByTime(1);
      const left = document.activeElement;
      const heard = vi.fn();
      document.addEventListener("focusin", heard);

      await morphMove();

      expect(heard).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(left);
      document.removeEventListener("focusin", heard);
    });

    it("leaves focus where the page put it on the way", async () => {
      await mount(`id="host" ${WINDOW}`, NOTICES);
      vi.advanceTimersByTime(800);
      query("#stay").focus();

      await morphMove(() => query("#outside").focus());

      expect(document.activeElement).toBe(query("#outside"));
      expect(promptRegion().hidden).toBe(false);
    });

    it("leaves the control in the notice its focus while the window has none", async () => {
      await mount(`id="host" ${WINDOW}`, NOTICES);
      vi.advanceTimersByTime(800);
      query("#stay").focus();
      // A window that loses focus reports it on the control, which stays the active element.
      query("#stay").dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
      vi.advanceTimersByTime(10);

      await morphMove();

      expect(document.activeElement).toBe(query("#stay"));
    });
  });

  describe.each([
    ["comes back after it left the page", "", () => vi.advanceTimersByTimeAsync(0)],
    ["is carried to the next page", "data-turbo-permanent", flushMicrotasks],
  ])("when the element %s", (_, attribute, away) => {
    const bringBack = async () => {
      const element = root();
      const parent = element.parentElement as HTMLElement;
      element.remove();
      await away();
      parent.appendChild(element);
      await flushMicrotasks();
      await flushMicrotasks();
    };

    it("starts a fresh cycle while idle", async () => {
      // Stimulus reuses the controller instance, so the internal idle flags outlive the
      // disconnect and must be re-synced with the marker.
      await mount(`data-stimeo--idle-timeout-value="1000" ${attribute}`);
      const element = root();
      const active = collect("active");
      vi.advanceTimersByTime(1000);
      expect(element.getAttribute("data-idle")).toBe("true");

      await bringBack();

      expect(element.hasAttribute("data-idle")).toBe(false);
      activity();
      expect(active).toHaveLength(0);
    });

    it("starts a fresh cycle during the prompt window", async () => {
      // The instance comes back with the prompt already raised, and the fresh cycle owes no
      // recovery for it: the next activity is the start of a new window, not a return from the
      // previous one.
      await mount(
        `data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300" ${attribute}`,
      );
      const prompt = collect("prompt");
      const active = collect("active");
      vi.advanceTimersByTime(700); // prompt fired, not idle yet
      expect(prompt).toHaveLength(1);

      await bringBack();
      activity();
      expect(active).toHaveLength(0);

      // The re-armed cycle still warns on its own schedule, measured from its return.
      vi.advanceTimersByTime(700);
      expect(prompt).toHaveLength(2);
    });

    it("gives no focus back to a notice of the cycle that is over", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
        '<div data-stimeo--idle-target="prompt" hidden><button id="stay">Stay</button></div>',
      );
      if (attribute) root().setAttribute(attribute, "");
      vi.advanceTimersByTime(700);
      query("#stay").focus();

      await bringBack();
      vi.advanceTimersByTime(700);
      expect(promptRegion().hidden).toBe(false);
      await move();

      expect(document.activeElement).toBe(document.body);
    });

    it("sends no focus back to where the user was in the cycle that is over", async () => {
      await mount(
        `data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300" ${attribute}`,
        `<button id="before">Before</button>
         <div data-stimeo--idle-target="prompt" hidden>
           <button id="stay" data-action="stimeo--idle#resume">Stay</button></div>
         <button id="after">After</button>`,
      );
      query("#before").focus();
      vi.advanceTimersByTime(700);
      query("#stay").focus();

      await bringBack();
      vi.advanceTimersByTime(700);
      expect(document.activeElement).toBe(document.body);
      query("#stay").focus();
      query("#stay").click();

      expect(promptRegion().hidden).toBe(true);
      expect(document.activeElement).toBe(query("#after"));
    });
  });

  it("leaves no timer behind when a notice goes with the focus it held", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
      '<div data-stimeo--idle-target="prompt" hidden><button id="stay">Stay</button></div>',
    );
    vi.advanceTimersByTime(700);
    query("#stay").focus();

    query("#stay").blur();
    root().remove();
    await flushMicrotasks();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("reveals the idle region while idle and takes it away on return", async () => {
    // The region belongs to the idle phase, so it moves with `data-idle` in both
    // directions rather than being toggled by the application.
    await mount('data-stimeo--idle-timeout-value="1000"', HIDDEN_REGIONS);
    expect(idleRegion().hidden).toBe(true);

    vi.advanceTimersByTime(1000);
    expect(root().getAttribute("data-idle")).toBe("true");
    expect(idleRegion().hidden).toBe(false);

    activity();
    expect(root().hasAttribute("data-idle")).toBe(false);
    expect(idleRegion().hidden).toBe(true);
  });

  it("settles the authored visibility of both regions on connection, silently", async () => {
    // A restored snapshot carries a phase this instance is not in, regions included.
    // The connection normalizes them from the fresh cycle, and normalizing is not a
    // transition: nothing is announced.
    const events = collectOnDocument();
    try {
      await mount('data-stimeo--idle-timeout-value="1000" data-idle="true"', VISIBLE_REGIONS);

      expect(root().hasAttribute("data-idle")).toBe(false);
      expect(root().hasAttribute("data-prompt")).toBe(false);
      expect(promptRegion().hidden).toBe(true);
      expect(idleRegion().hidden).toBe(true);
      expect(events.types).toEqual([]);
    } finally {
      events.stop();
    }
  });

  it("syncs a region inserted after the connection", async () => {
    await mount('data-stimeo--idle-timeout-value="1000"');
    vi.advanceTimersByTime(1000);
    expect(root().getAttribute("data-idle")).toBe("true");

    // The application renders its notice mid-phase, each region authored for the cycle
    // start; both are corrected to the phase that holds when they arrive.
    root().insertAdjacentHTML(
      "beforeend",
      `<p data-stimeo--idle-target="prompt">Your session expires in a minute.</p>
       <p data-stimeo--idle-target="idle" hidden>You have been signed out.</p>`,
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(promptRegion().hidden).toBe(true);
    expect(idleRegion().hidden).toBe(false);
  });

  it("keeps the warning, the timeout and the return exclusive", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
      HIDDEN_REGIONS,
    );

    vi.advanceTimersByTime(700); // warning window: prompted, not idle
    expect(root().getAttribute("data-prompt")).toBe("true");
    expect(root().hasAttribute("data-idle")).toBe(false);
    expect(promptRegion().hidden).toBe(false);
    expect(idleRegion().hidden).toBe(true);

    vi.advanceTimersByTime(300); // the timeout itself supersedes the warning
    expect(root().hasAttribute("data-prompt")).toBe(false);
    expect(root().getAttribute("data-idle")).toBe("true");
    expect(promptRegion().hidden).toBe(true);
    expect(idleRegion().hidden).toBe(false);

    activity(); // the return leaves neither phase standing
    expect(root().hasAttribute("data-prompt")).toBe(false);
    expect(root().hasAttribute("data-idle")).toBe(false);
    expect(promptRegion().hidden).toBe(true);
    expect(idleRegion().hidden).toBe(true);
  });

  describe("activity events changed at runtime", () => {
    it("listens to the events a runtime change declares and stops listening to the old ones", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-events-value=\'["mousemove"]\'',
      );
      const idle = collect("idle");
      const active = collect("active");
      await declare("events", '["keydown"]');

      vi.advanceTimersByTime(900);
      activity("mousemove"); // outside the declared list
      vi.advanceTimersByTime(100);
      expect(idle).toHaveLength(1);

      activity("mousemove");
      expect(active).toHaveLength(0);
      activity("keydown"); // the declared signal wakes the detector
      expect(active).toHaveLength(1);
      expect(root().hasAttribute("data-idle")).toBe(false);
    });

    it("registers the new list on document in the capture phase and passively", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-events-value=\'["mousemove"]\'',
      );
      root().innerHTML = "<div id='inner'></div>";
      const idle = collect("idle");
      const add = vi.spyOn(document, "addEventListener");
      try {
        await declare("events", '["scroll"]');
        expect(add.mock.calls.map(([type, , options]) => [type, options])).toEqual([
          ["scroll", expect.objectContaining({ capture: true, passive: true })],
        ]);
      } finally {
        add.mockRestore();
      }

      // `scroll` does not bubble, so only a capture-phase listener on document sees it.
      vi.advanceTimersByTime(900);
      query("#inner").dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(900);
      expect(idle).toHaveLength(0);
      vi.advanceTimersByTime(100);
      expect(idle).toHaveLength(1);
    });

    it("registers nothing again when a runtime change declares the same list", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-events-value=\'["mousemove"]\'',
      );
      const add = vi.spyOn(document, "addEventListener");
      const remove = vi.spyOn(document, "removeEventListener");
      try {
        await declare("events", '[ "mousemove" ]');
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
      } finally {
        add.mockRestore();
        remove.mockRestore();
      }
    });

    it("falls back to the default signals for a malformed runtime list", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-events-value=\'["keydown"]\'',
      );
      const idle = collect("idle");
      await declare("events", "[not json");

      vi.advanceTimersByTime(900);
      activity("wheel"); // one of the default signals
      vi.advanceTimersByTime(100);
      expect(idle).toHaveLength(0);
    });

    it("releases the listeners of a runtime list on disconnect", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-events-value=\'["mousemove"]\'',
      );
      const active = collect("active");
      vi.advanceTimersByTime(1000);
      await declare("events", '["keydown"]');

      instance().disconnect();
      activity("keydown");
      activity("mousemove");
      expect(active).toHaveLength(0);
      expect(root().getAttribute("data-idle")).toBe("true");
    });

    it("registers nothing for a change delivered outside the connection", async () => {
      await mount('data-stimeo--idle-timeout-value="1000"');
      const active = collect("active");
      vi.advanceTimersByTime(1000);

      instance().disconnect();
      await declare("events", '["keydown"]');
      activity("keydown");
      activity("mousemove");
      expect(active).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("timeout and promptBefore changed at runtime", () => {
    it("brings the idle deadline forward from the same last activity when timeout shortens", async () => {
      await mount('data-stimeo--idle-timeout-value="10000"');
      const idle = collect("idle");
      vi.advanceTimersByTime(3000);
      await declare("timeout", "5000");

      vi.advanceTimersByTime(1999);
      expect(idle).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(1);
      expect(root().getAttribute("data-idle")).toBe("true");
    });

    it("pushes the idle deadline back from the same last activity when timeout lengthens", async () => {
      await mount('data-stimeo--idle-timeout-value="1000"');
      const idle = collect("idle");
      vi.advanceTimersByTime(600);
      await declare("timeout", "3000");

      vi.advanceTimersByTime(2399);
      expect(idle).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(1);
    });

    it("goes idle at once when a shortened timeout has already lapsed", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="10000" data-stimeo--idle-prompt-before-value="3000"',
        HIDDEN_REGIONS,
      );
      const prompt = collect("prompt");
      const idle = collect("idle");
      vi.advanceTimersByTime(6000);
      await declare("timeout", "5000");
      vi.advanceTimersByTime(0);

      // Both deadlines are behind the elapsed time, so the cycle is over: no warning for a
      // window that has already closed.
      expect(idle).toHaveLength(1);
      expect(prompt).toEqual([]);
      expect(root().hasAttribute("data-prompt")).toBe(false);
      expect(idleRegion().hidden).toBe(false);
      vi.advanceTimersByTime(10_000);
      expect(idle).toHaveLength(1);
      expect(prompt).toEqual([]);
    });

    it("warns on the new schedule when promptBefore is declared mid-cycle", async () => {
      await mount('data-stimeo--idle-timeout-value="10000"');
      const prompt = collect("prompt");
      const idle = collect("idle");
      vi.advanceTimersByTime(2000);
      await declare("prompt-before", "3000");

      vi.advanceTimersByTime(4999);
      expect(prompt).toEqual([]);
      vi.advanceTimersByTime(1); // 7000: three seconds before the idle deadline
      expect(prompt.map((e) => e.detail)).toEqual([{ remaining: 3000 }]);
      vi.advanceTimersByTime(3000);
      expect(idle).toHaveLength(1);
    });

    it("warns at once, with the time actually left, when promptBefore widens past its deadline", async () => {
      await mount('data-stimeo--idle-timeout-value="10000"', HIDDEN_REGIONS);
      const prompt = collect("prompt");
      const idle = collect("idle");
      vi.advanceTimersByTime(6000);
      await declare("prompt-before", "5000");
      vi.advanceTimersByTime(0);

      expect(prompt.map((e) => e.detail)).toEqual([{ remaining: 4000 }]);
      expect(root().getAttribute("data-prompt")).toBe("true");
      expect(promptRegion().hidden).toBe(false);
      vi.advanceTimersByTime(3999);
      expect(idle).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(1);
      expect(prompt).toHaveLength(1);
    });

    it("moves the warning and the idle deadline earlier when timeout shortens", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="10000" data-stimeo--idle-prompt-before-value="2000"',
      );
      const prompt = collect("prompt");
      const idle = collect("idle");
      vi.advanceTimersByTime(1000);
      await declare("timeout", "5000");

      vi.advanceTimersByTime(1999);
      expect(prompt).toEqual([]);
      vi.advanceTimersByTime(1); // 3000
      expect(prompt.map((e) => e.detail)).toEqual([{ remaining: 2000 }]);
      vi.advanceTimersByTime(1999);
      expect(idle).toHaveLength(0);
      vi.advanceTimersByTime(1); // 5000
      expect(idle).toHaveLength(1);
    });

    it("enters the warning window at once when a shortened timeout puts the cycle inside it", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="10000" data-stimeo--idle-prompt-before-value="3000"',
      );
      const prompt = collect("prompt");
      const idle = collect("idle");
      vi.advanceTimersByTime(6000);
      await declare("timeout", "8000");
      vi.advanceTimersByTime(0);

      expect(prompt.map((e) => e.detail)).toEqual([{ remaining: 2000 }]);
      vi.advanceTimersByTime(1999);
      expect(idle).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(1);
    });

    it.each(["1000", "2000"])(
      "emits no prompt when promptBefore %s is not shorter than timeout, declared or changed",
      async (raw) => {
        await mount(
          `data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="${raw}"`,
        );
        const prompt = collect("prompt");
        const idle = collect("idle");
        vi.advanceTimersByTime(1000);
        expect(idle).toHaveLength(1);

        activity(); // a fresh cycle, then the same declaration arrives at runtime
        await declare("prompt-before", "300");
        vi.advanceTimersByTime(100);
        await declare("prompt-before", raw);
        vi.advanceTimersByTime(900);
        expect(prompt).toEqual([]);
        expect(idle).toHaveLength(2);
      },
    );

    it("keeps a raised warning when timeout lengthens and moves only the idle deadline", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
        HIDDEN_REGIONS,
      );
      const prompt = collect("prompt");
      const idle = collect("idle");
      const active = collect("active");
      vi.advanceTimersByTime(800);
      expect(prompt).toHaveLength(1);
      await declare("timeout", "3000");

      // The warning is withdrawn only by a return or by the timeout itself.
      expect(root().getAttribute("data-prompt")).toBe("true");
      expect(promptRegion().hidden).toBe(false);
      vi.advanceTimersByTime(2199);
      expect(idle).toHaveLength(0);
      expect(prompt).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(1);
      expect(active).toEqual([]);
      expect(prompt).toHaveLength(1);
    });

    it("schedules nothing while idle; the next activity arms with the new declaration", async () => {
      await mount('data-stimeo--idle-timeout-value="1000"');
      const idle = collect("idle");
      vi.advanceTimersByTime(1000);
      expect(idle).toHaveLength(1);

      await declare("timeout", "5000");
      vi.advanceTimersByTime(10_000);
      expect(idle).toHaveLength(1);
      expect(root().getAttribute("data-idle")).toBe("true");

      activity();
      vi.advanceTimersByTime(4999);
      expect(idle).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(2);
    });

    it.each([
      ["timeout first", ["timeout", "prompt-before"]],
      ["promptBefore first", ["prompt-before", "timeout"]],
    ] as const)(
      "settles on one schedule when both change in one batch (%s)",
      async (_order, names) => {
        await mount('data-stimeo--idle-timeout-value="10000"');
        const prompt = collect("prompt");
        const idle = collect("idle");
        vi.advanceTimersByTime(1000);
        root().setAttribute("data-stimeo--idle-timeout-value", "4000");
        root().setAttribute("data-stimeo--idle-prompt-before-value", "2000");
        await vi.advanceTimersByTimeAsync(0);
        for (const name of names) instance()[CALLBACKS[name]]();

        vi.advanceTimersByTime(999);
        expect(prompt).toEqual([]);
        vi.advanceTimersByTime(1); // 2000
        expect(prompt.map((e) => e.detail)).toEqual([{ remaining: 2000 }]);
        vi.advanceTimersByTime(2000); // 4000
        expect(idle).toHaveLength(1);
        expect(prompt).toHaveLength(1);
      },
    );

    it("moves the idle deadline for a change made from inside the prompt listener", async () => {
      await mount(
        'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
      );
      const idle = collect("idle");
      const prompt = collect("prompt");
      root().addEventListener("stimeo--idle:prompt", () => {
        root().setAttribute("data-stimeo--idle-timeout-value", "5000");
        instance().timeoutValueChanged();
      });

      vi.advanceTimersByTime(700);
      expect(prompt).toHaveLength(1);
      vi.advanceTimersByTime(4299);
      expect(idle).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(1);
      expect(prompt).toHaveLength(1);
    });

    it.each(["timeout", "prompt-before"] as const)(
      "schedules nothing for a %s change delivered outside the connection",
      async (name) => {
        await mount(
          'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
        );
        const events = collectOnDocument();
        try {
          instance().disconnect();
          await declare(name, "500");
          expect(vi.getTimerCount()).toBe(0);
          vi.advanceTimersByTime(5000);
          expect(events.types).toEqual([]);
        } finally {
          events.stop();
        }
      },
    );
  });

  describe("a notice answered from inside", () => {
    const phases =
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"';
    const notices = `
      <button id="outside">Edit</button>
      <section data-stimeo--idle-target="prompt">
        <button id="stay" data-action="stimeo--idle#resume">Stay signed in</button>
        <button id="leave">Sign out</button>
      </section>
      <section data-stimeo--idle-target="idle">
        <button id="again" data-action="stimeo--idle#resume">Sign in again</button>
      </section>`;

    /** Raises an activity event on an element, the way a key press or a tap on it does. */
    const activityOn = (selector: string, type = "keydown") =>
      query(selector).dispatchEvent(new Event(type, { bubbles: true }));

    it.each(["mousemove", "mousedown", "keydown", "wheel", "touchstart", "scroll"])(
      "does not count %s raised inside the standing warning, and expires on the same deadline",
      async (type) => {
        await mount(phases, notices);
        const active = collect("active");
        const idle = collect("idle");
        vi.advanceTimersByTime(700);
        activityOn("#leave", type);
        expect(active).toHaveLength(0);
        expect(promptRegion().hidden).toBe(false);
        expect(root().getAttribute("data-prompt")).toBe("true");
        vi.advanceTimersByTime(299);
        expect(idle).toHaveLength(0);
        vi.advanceTimersByTime(1);
        expect(idle).toHaveLength(1);
      },
    );

    it("does not count activity raised inside the idle notice", async () => {
      await mount(phases, notices);
      const active = collect("active");
      vi.advanceTimersByTime(1000);
      activityOn("#again");
      expect(active).toHaveLength(0);
      expect(idleRegion().hidden).toBe(false);
      expect(root().getAttribute("data-idle")).toBe("true");
    });

    it("counts the same event raised outside the notice", async () => {
      await mount(phases, notices);
      const active = collect("active");
      vi.advanceTimersByTime(700);
      activityOn("#outside");
      expect(active).toHaveLength(1);
      expect(promptRegion().hidden).toBe(true);
    });

    it("looks at no notice region for activity while no notice stands", async () => {
      await mount(phases, notices);
      const scans = vi.spyOn(root(), "querySelectorAll");
      activityOn("#outside", "mousemove");
      expect(scans).not.toHaveBeenCalled();
      scans.mockRestore();
    });

    it.each([
      ["warning", 700, "#stay"],
      ["idle notice", 1000, "#again"],
    ] as const)(
      "resume from a control inside the %s reports active once and returns focus before hiding",
      async (_, time, control) => {
        await mount(phases, notices);
        const active = collect("active");
        const idle = collect("idle");
        query("#outside").focus();
        vi.advanceTimersByTime(time);
        const region = query(control).parentElement;
        query(control).focus();
        const onFocus = vi.fn(() => region?.hidden);
        query("#outside").addEventListener("focus", onFocus);
        query(control).click();
        expect(active).toHaveLength(1);
        expect(onFocus.mock.results.map((result) => result.value)).toEqual([false]);
        expect(region?.hidden).toBe(true);
        expect(document.activeElement).toBe(query("#outside"));
        expect(root().hasAttribute("data-prompt")).toBe(false);
        expect(root().hasAttribute("data-idle")).toBe(false);
        const before = idle.length;
        vi.advanceTimersByTime(999);
        expect(idle).toHaveLength(before);
        vi.advanceTimersByTime(1);
        expect(idle).toHaveLength(before + 1);
      },
    );

    it("resume with no notice standing restarts the cycle without reporting active", async () => {
      await mount(phases, notices);
      const active = collect("active");
      const idle = collect("idle");
      vi.advanceTimersByTime(500);
      instance().resume();
      expect(active).toHaveLength(0);
      vi.advanceTimersByTime(999);
      expect(idle).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(1);
    });

    it("reports active once when an active listener answers again", async () => {
      await mount(phases, notices);
      const active = collect("active");
      root().addEventListener("stimeo--idle:active", () => instance().resume());
      vi.advanceTimersByTime(700);
      query("#stay").click();
      expect(active).toHaveLength(1);
    });

    it("resume does nothing once the controller is disconnected with a warning standing", async () => {
      await mount(phases, notices);
      const detector = instance();
      const element = root();
      const active: Event[] = [];
      element.addEventListener("stimeo--idle:active", (event) => active.push(event));
      vi.advanceTimersByTime(700);
      element.removeAttribute("data-controller");
      await vi.advanceTimersByTimeAsync(0);
      detector.resume();
      expect(active).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("activity that does not resume on its own", () => {
    const explicit =
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300" data-stimeo--idle-resume-on-activity-value="false"';
    const answer = '<button id="answer" data-action="stimeo--idle#resume">Stay signed in</button>';

    const returnToTab = () => {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    };

    it("keeps the warning through every signal and goes idle on the original deadline", async () => {
      await mount(explicit, `${HIDDEN_REGIONS}${answer}`);
      const active = collect("active");
      const idle = collect("idle");
      vi.advanceTimersByTime(700);
      for (const type of ["mousemove", "mousedown", "keydown", "wheel", "touchstart", "scroll"]) {
        activity(type);
      }
      returnToTab();
      expect(active).toHaveLength(0);
      expect(promptRegion().hidden).toBe(false);
      vi.advanceTimersByTime(299);
      expect(idle).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(idle).toHaveLength(1);
    });

    it("keeps the idle state until it is answered, then starts a new cycle", async () => {
      await mount(explicit, `${HIDDEN_REGIONS}${answer}`);
      const active = collect("active");
      const idle = collect("idle");
      vi.advanceTimersByTime(1000);
      activity();
      returnToTab();
      expect(active).toHaveLength(0);
      expect(root().getAttribute("data-idle")).toBe("true");
      query("#answer").click();
      expect(active).toHaveLength(1);
      expect(root().hasAttribute("data-idle")).toBe(false);
      expect(idleRegion().hidden).toBe(true);
      vi.advanceTimersByTime(1000);
      expect(idle).toHaveLength(2);
    });

    it("still counts activity while no notice stands", async () => {
      await mount(explicit, `${HIDDEN_REGIONS}${answer}`);
      const prompt = collect("prompt");
      vi.advanceTimersByTime(500);
      activity();
      vi.advanceTimersByTime(699);
      expect(prompt).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(prompt).toHaveLength(1);
    });

    it.each([
      ["false", "true", 1],
      ["true", "false", 0],
    ] as const)(
      "follows a declaration changed from %s to %s while the warning stands",
      async (from, to, expected) => {
        await mount(
          `data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300" data-stimeo--idle-resume-on-activity-value="${from}"`,
          HIDDEN_REGIONS,
        );
        const active = collect("active");
        vi.advanceTimersByTime(700);
        root().setAttribute("data-stimeo--idle-resume-on-activity-value", to);
        await vi.advanceTimersByTimeAsync(0);
        expect(active).toHaveLength(0);
        expect(promptRegion().hidden).toBe(false);
        activity();
        expect(active).toHaveLength(expected);
      },
    );

    describe("with a modal warning the page opens on prompt", () => {
      const session = () => query("#session");
      const collectOn = (type: "idle" | "active") => {
        const events: Event[] = [];
        session().addEventListener(`stimeo--idle:${type}`, (event) => events.push(event));
        return events;
      };

      /**
       * An alert dialog whose cancellation answers the warning, on the detector's element.
       * `inner` adds markup inside the detector; `beforeWarning` runs before the warning opens.
       */
      const mountAlertDialog = async (inner = "", beforeWarning?: () => void) => {
        document.body.innerHTML = `
          <button id="work">Work</button>
          <div id="session" data-controller="stimeo--idle stimeo--alert-dialog" ${explicit}
            data-action="stimeo--idle:prompt->stimeo--alert-dialog#open
                         stimeo--alert-dialog:cancel->stimeo--idle#resume:self">
            <div id="warning" data-stimeo--alert-dialog-target="dialog" role="alertdialog"
              aria-modal="true" aria-label="Session" hidden>
              <button id="stay" data-action="stimeo--alert-dialog#cancel">Stay signed in</button>
              <button id="leave" data-action="stimeo--alert-dialog#confirm">Sign out</button>
            </div>
            ${inner}
          </div>`;
        application = Application.start();
        application.register("stimeo--idle", IdleController);
        application.register("stimeo--alert-dialog", AlertDialogController);
        await vi.advanceTimersByTimeAsync(0);
        query("#work").focus();
        beforeWarning?.();
        vi.advanceTimersByTime(700);
        expect(query("#warning").hidden).toBe(false);
      };

      it.each([
        ["Escape", () => press(document.activeElement as HTMLElement, "Escape")],
        ["its cancel button", () => query("#stay").click()],
      ] as const)(
        "answers the warning when the alert dialog is cancelled by %s",
        async (_how, cancel) => {
          await mountAlertDialog();
          const active = collectOn("active");
          const idle = collectOn("idle");
          cancel();

          expect(query("#warning").hidden).toBe(true);
          expect(active).toHaveLength(1);
          expect(session().hasAttribute("data-prompt")).toBe(false);
          expect(document.activeElement).toBe(query("#work"));

          vi.advanceTimersByTime(699);
          expect(idle).toHaveLength(0);
          expect(query("#warning").hidden).toBe(true);
        },
      );

      it("leaves the warning standing when the alert dialog is confirmed", async () => {
        await mountAlertDialog();
        const active = collectOn("active");
        const idle = collectOn("idle");
        query("#leave").click();

        expect(query("#warning").hidden).toBe(true);
        expect(active).toHaveLength(0);
        expect(session().getAttribute("data-prompt")).toBe("true");

        vi.advanceTimersByTime(300);
        expect(idle).toHaveLength(1);
      });

      it("is not answered by another alert dialog cancelled inside the detector", async () => {
        await mountAlertDialog(
          `<section data-controller="stimeo--alert-dialog">
             <button id="ask" data-action="stimeo--alert-dialog#open">Delete</button>
             <div id="question" data-stimeo--alert-dialog-target="dialog" role="alertdialog"
               aria-modal="true" aria-label="Delete" hidden>
               <button id="keep" data-action="stimeo--alert-dialog#cancel">Keep</button>
             </div>
           </section>`,
          () => query("#ask").click(),
        );
        const active = collectOn("active");
        const cancelled: Event[] = [];
        session().addEventListener("stimeo--alert-dialog:cancel", (event) => cancelled.push(event));
        query("#keep").click();

        expect(query("#question").hidden).toBe(true);
        expect(cancelled).toHaveLength(1);
        expect(active).toHaveLength(0);
        expect(session().getAttribute("data-prompt")).toBe("true");
        expect(query("#warning").hidden).toBe(false);
      });

      it("answers the warning when a dialog whose close is wired to resume is dismissed", async () => {
        document.body.innerHTML = `
          <button id="work">Work</button>
          <div id="session" data-controller="stimeo--idle stimeo--dialog" ${explicit}
            data-action="stimeo--idle:prompt->stimeo--dialog#open
                         stimeo--dialog:close->stimeo--idle#resume:self">
            <div id="warning" data-stimeo--dialog-target="dialog" role="dialog"
              aria-modal="true" aria-label="Session" hidden>
              <button id="stay" data-action="stimeo--dialog#close">Stay signed in</button>
            </div>
          </div>`;
        application = Application.start();
        application.register("stimeo--idle", IdleController);
        application.register("stimeo--dialog", DialogController);
        await vi.advanceTimersByTimeAsync(0);
        query("#work").focus();
        vi.advanceTimersByTime(700);
        expect(query("#warning").hidden).toBe(false);
        const active = collectOn("active");
        const idle = collectOn("idle");
        press(document.activeElement as HTMLElement, "Escape");

        expect(query("#warning").hidden).toBe(true);
        expect(active).toHaveLength(1);
        expect(session().hasAttribute("data-prompt")).toBe(false);

        vi.advanceTimersByTime(699);
        expect(idle).toHaveLength(0);
      });
    });
  });

  it("declares the resume action the Inspector manifest reflects", () => {
    expect(IdleController.actions).toEqual(["resume"]);
  });

  it("declares the three public events the Inspector manifest reflects", () => {
    // `static events` is a pure declaration, so no behavioral test can reach it: the
    // manifest reads it verbatim, and losing an entry silently drops that event from
    // the published contract.
    expect(IdleController.events).toEqual(["prompt", "idle", "active"]);
  });

  it("has no a11y violations", async () => {
    // axe schedules real microtasks/timers, so run this case on the real clock.
    vi.useRealTimers();
    document.body.innerHTML = `<div data-controller="stimeo--idle"
      data-stimeo--idle-timeout-value="1000"></div>`;
    application = Application.start();
    application.register("stimeo--idle", IdleController);
    await tick();
    await expectNoA11yViolations(root());
  });

  it("reads only the dedicated warning and timeout output for each phase", async () => {
    await mount(
      'data-stimeo--idle-timeout-value="1000" data-stimeo--idle-prompt-before-value="300"',
      HIDDEN_REGIONS,
    );
    await vi.advanceTimersByTimeAsync(700);
    expect(promptRegion().hidden).toBe(false);
    expect(idleRegion().hidden).toBe(true);
    expect(await captureSpeech({ container: promptRegion(), steps: 2 })).toEqual([
      "paragraph",
      "Your session expires in a minute.",
      "end of paragraph",
    ]);
    await vi.advanceTimersByTimeAsync(300);
    expect(promptRegion().hidden).toBe(true);
    expect(idleRegion().hidden).toBe(false);
    expect(await captureSpeech({ container: idleRegion(), steps: 2 })).toEqual([
      "paragraph",
      "You have been signed out.",
      "end of paragraph",
    ]);
  });
});
