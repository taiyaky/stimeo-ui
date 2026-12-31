import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnouncerController } from "../src/controllers/announcer_controller";
import { AutoSubmitController } from "../src/controllers/auto_submit_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { reportLeaving, reportRemovals } from "./helpers/removal_reports";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import { flushMicrotasks, tick } from "./helpers/timing";
import { writeValueAttribute } from "./helpers/value_delivery";

/**
 * Behavioral tests for {@link AutoSubmitController}: debounced submission (and the
 * 300ms default), rapid coalescing, the `on` allowlist, the pending/busy state
 * hooks across Turbo's cache, the submit/done events and the
 * `done` detail shape, the optional `stimeo--announcer` bridge (and its opt-in default),
 * the `form` target across runtime replacement/addition/removal, and teardown.
 */
describe("AutoSubmitController", () => {
  let application: Application;

  /** Starts the app with fake timers already active (debounce is timer-driven). */
  const start = async (markup: string) => {
    document.body.innerHTML = markup;
    application = Application.start();
    application.register("stimeo--auto-submit", AutoSubmitController);
    await vi.advanceTimersByTimeAsync(0);
  };

  const form = () => query<HTMLFormElement>("form");
  const input = () => query<HTMLInputElement>("input");

  /**
   * Stubs requestSubmit so the test observes the call without real navigation. What the browser
   * does first stays: a valid form gets its `submit` event, and an invalid one none.
   */
  const stubSubmit = () => {
    const spy = vi.fn(() => {
      if (!form().noValidate && !form().checkValidity()) return;
      form().dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    });
    form().requestSubmit = spy;
    return spy;
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  const SEARCH = `
    <form data-controller="stimeo--auto-submit"
          data-stimeo--auto-submit-debounce-value="300"
          data-action="input->stimeo--auto-submit#submit
                       change->stimeo--auto-submit#submit">
      <input type="search" name="q">
    </form>`;

  it("submits the form after the debounce delay", async () => {
    await start(SEARCH);
    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    expect(submit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("does not submit for a field that a morph moves, which the user has not left", async () => {
    await start(SEARCH);
    const submit = stubSubmit();
    const leave = async () => {
      input().focus();
      reportLeaving(input(), null);
      await vi.advanceTimersByTimeAsync(300);
    };
    form().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    await leave();
    expect(submit).not.toHaveBeenCalled();
    await leave();
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["field", 'name="q"', () => input()],
    ["form", 'data-controller="stimeo--auto-submit"', () => form()],
  ])("submits once for the text in a permanent %s that Turbo carries", async (_, at, carried) => {
    await start(SEARCH.replace(at, `data-turbo-permanent ${at}`));
    const submit = stubSubmit();
    const element = carried();
    const { parentElement } = element;
    // What the user types counts at once, as in any field.
    input().dispatchEvent(new Event("input", { bubbles: true }));
    expect(form().getAttribute("data-auto-submit-pending")).toBe("true");
    await vi.advanceTimersByTimeAsync(1000);
    submit.mockClear();
    input().focus();
    input().value = "typed";
    // Chromium reports the field as Turbo takes it out, and Turbo puts it back in the same task.
    reportLeaving(input(), null);
    element.remove();
    for (const _ of [1, 2, 3]) await Promise.resolve();
    expect(submit).not.toHaveBeenCalled();
    parentElement?.append(element);
    await vi.advanceTimersByTimeAsync(299);
    expect(submit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(new FormData(form()).get("q")).toBe("typed");
  });

  it("submits nothing for a field the page takes out of a permanent form", async () => {
    const at = 'data-controller="stimeo--auto-submit"';
    await start(SEARCH.replace(at, `data-turbo-permanent ${at}`));
    const submit = stubSubmit();
    input().focus();
    input().value = "typed";
    reportLeaving(input(), null);
    input().remove();
    await vi.advanceTimersByTimeAsync(1000);
    expect(submit).not.toHaveBeenCalled();
  });

  describe("a permanent part of the form", () => {
    const PART = 'id="part" data-turbo-permanent';
    /** The form of `at`, whose field is in the part, and the text typed into it. */
    const open = async (at = PART, page = (html: string) => html) => {
      const field = `<div id="around"><p ${at}><input type="search" name="q"></p></div>`;
      await start(page(SEARCH.replace('<input type="search" name="q">', field)));
      input().focus();
      input().value = "typed";
      return stubSubmit();
    };
    /** The same, on a page whose engine reports the field as it is taken out. */
    const type = async (...page: Parameters<typeof open>) => {
      reportRemovals();
      return open(...page);
    };
    /** How often the form is submitted once `act` is over. */
    const submissions = async (submit: ReturnType<typeof stubSubmit>, act: () => void) => {
      act();
      await vi.advanceTimersByTimeAsync(1000);
      return submit.mock.calls.length;
    };

    it.each([
      ["the part", () => query("#part").remove()],
      ["what is around the part", () => query("#around").remove()],
      ["the part, for another of its id", () => query("#part").replaceWith(another())],
    ])("submits nothing for a field that the page takes out with %s", async (_, act) => {
      expect(await submissions(await type(), act)).toBe(0);
    });
    /** A part the server renders in place of the permanent one, which Turbo does not carry. */
    const another = () => {
      const part = document.createElement("p");
      part.id = "part";
      return part;
    };

    it("submits once where Turbo leaves a copy of the part in its place", async () => {
      const submit = await type();
      const carry = () => query("#part").replaceWith(query("#part").cloneNode(true));
      expect(await submissions(submit, carry)).toBe(1);
      expect(new FormData(form()).get("q")).toBe("typed");
    });

    it.each([
      ["a choice", "change", () => input().dispatchEvent(new Event("change", { bubbles: true }))],
      ["the user leaving", "focusout", () => reportLeaving(input(), query("button"))],
    ])(
      "submits once for %s that the page answers by drawing the part again",
      async (_, at, act) => {
        const submit = await open(PART, (html) => `${html}<button type="button">Out</button>`);
        const draw = () => {
          query("#part").innerHTML = "<b>typed</b>";
        };
        document.addEventListener(at, draw, { once: true });
        expect(await submissions(submit, act)).toBe(1);
        expect(query("#part").textContent).toBe("typed");
      },
    );

    it.each([[["change"]], [["input", "change"]]])(
      "submits once, without a delay, for a choice that reports %j",
      async (names) => {
        const submit = await open(PART, (html) => html.replace('value="300"', 'value="0"'));
        const choose = () => {
          for (const name of names) input().dispatchEvent(new Event(name, { bubbles: true }));
        };
        expect(await submissions(submit, choose)).toBe(1);
      },
    );

    it("submits once as the user leaves a part without an id", async () => {
      const submit = await type("data-turbo-permanent");
      expect(await submissions(submit, () => reportLeaving(input(), null))).toBe(1);
    });

    it.each([
      ["the form is another by then", () => form().replaceWith(form().cloneNode(true))],
      ["the component is gone by then", () => query("section").removeAttribute("data-controller")],
    ])("submits nothing where %s", async (_, act) => {
      const own = 'data-controller="stimeo--auto-submit"';
      const page = (html: string) =>
        `<section ${own}>${html.replace(own, 'data-stimeo--auto-submit-target="form"')}</section>`;
      const old = await type(PART, page);
      const { requestSubmit } = HTMLFormElement.prototype;
      const submit = vi.fn();
      HTMLFormElement.prototype.requestSubmit = submit;
      const leave = () => {
        reportLeaving(input(), null);
        act();
      };
      expect(await submissions(old, leave)).toBe(0);
      expect(submit).not.toHaveBeenCalled();
      HTMLFormElement.prototype.requestSubmit = requestSubmit;
    });

    it("reads `on` at each event, and not again as it waits for a permanent part", async () => {
      const submit = await type();
      const leave = () => reportLeaving(input(), null);
      const change = () => {
        leave();
        form().setAttribute("data-stimeo--auto-submit-on-value", "input");
      };
      expect(await submissions(submit, change)).toBe(1);
      submit.mockClear();
      expect(await submissions(submit, leave)).toBe(0);
    });

    it("looks for the part where the form is, in a shadow root", async () => {
      await start(`<p ${PART}></p><div id="host"></div>`);
      const root = document.createElement("div");
      root.innerHTML = SEARCH.replace("<input", `<p ${PART}><input`);
      query("#host").attachShadow({ mode: "open" }).append(root);
      const inside = Application.start(root);
      inside.register("stimeo--auto-submit", AutoSubmitController);
      await vi.advanceTimersByTimeAsync(0);
      const submit = vi.fn();
      query<HTMLFormElement>("form", root).requestSubmit = submit;
      for (const [act, times] of [
        [() => {}, 1],
        [() => query("p", root).remove(), 0],
      ] as const) {
        submit.mockClear();
        reportLeaving(query("input", root), null);
        act();
        await vi.advanceTimersByTimeAsync(1000);
        expect(submit).toHaveBeenCalledTimes(times);
      }
      disconnectAndStopApplication(inside);
    });
  });

  it("submits after the default 300ms debounce when the value is unset", async () => {
    await start(`
      <form data-controller="stimeo--auto-submit"
            data-action="input->stimeo--auto-submit#submit">
        <input type="search" name="q">
      </form>`);
    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(299);
    expect(submit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it.each(["NaN", "Infinity", "-1", "2147483648"])(
    "uses the default debounce for an invalid declaration %s without rewriting it",
    async (raw) => {
      await start(SEARCH.replace('debounce-value="300"', `debounce-value="${raw}"`));
      const submit = stubSubmit();
      input().dispatchEvent(new Event("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(299);
      expect(submit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(submit).toHaveBeenCalledTimes(1);
      expect(form().getAttribute("data-stimeo--auto-submit-debounce-value")).toBe(raw);
    },
  );

  it("coalesces rapid inputs into a single submit", async () => {
    await start(SEARCH);
    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(100);
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(100);
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("toggles data-auto-submit-pending across the debounce window", async () => {
    await start(SEARCH);
    stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    expect(form().getAttribute("data-auto-submit-pending")).toBe("true");
    await vi.advanceTimersByTimeAsync(300);
    expect(form().hasAttribute("data-auto-submit-pending")).toBe(false);
  });

  it("sets aria-busy on submit and clears it on turbo:submit-end", async () => {
    await start(SEARCH);
    stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(form().getAttribute("aria-busy")).toBe("true");
    form().dispatchEvent(new Event("turbo:submit-end"));
    expect(form().hasAttribute("aria-busy")).toBe(false);
  });

  it("does not set aria-busy when the form is invalid (no submit ⇒ no turbo:submit-end)", async () => {
    // An invalid form blocks the actual submit, so turbo:submit-end never fires and would
    // leave a mark set here stuck.
    await start(`
      <form data-controller="stimeo--auto-submit"
            data-stimeo--auto-submit-debounce-value="300"
            data-action="input->stimeo--auto-submit#submit">
        <input type="text" name="title" required>
      </form>`);
    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);

    // requestSubmit is still called so the validation surfaces to the user…
    expect(submit).toHaveBeenCalledTimes(1);
    // …but the form is never marked busy, so nothing is left to clear.
    expect(form().hasAttribute("aria-busy")).toBe(false);
  });

  it("sets aria-busy once the invalid field is filled in", async () => {
    await start(`
      <form data-controller="stimeo--auto-submit"
            data-stimeo--auto-submit-debounce-value="300"
            data-action="input->stimeo--auto-submit#submit">
        <input type="text" name="title" required>
      </form>`);
    stubSubmit();
    input().value = "Ada";
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(form().getAttribute("aria-busy")).toBe("true");
  });

  it("dispatches submit (with trigger) before submitting", async () => {
    await start(SEARCH);
    const order: string[] = [];
    const submit = vi.fn(() => order.push("requestSubmit"));
    form().requestSubmit = submit;
    const triggers: Array<EventTarget | null> = [];
    form().addEventListener("stimeo--auto-submit:submit", (event) => {
      order.push("submit");
      triggers.push((event as CustomEvent<{ trigger: EventTarget | null }>).detail.trigger);
    });
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(triggers).toEqual([input()]);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["submit", "requestSubmit"]);
  });

  // Dispatch turbo:submit-end directly to exercise the completion handler without
  // a preceding submit.
  it("dispatches done on turbo:submit-end", async () => {
    await start(SEARCH);
    let done = 0;
    form().addEventListener("stimeo--auto-submit:done", () => {
      done += 1;
    });
    form().dispatchEvent(new Event("turbo:submit-end"));
    expect(done).toBe(1);
  });

  it("dispatches done with detail { message: undefined } when message is unset", async () => {
    await start(SEARCH);
    const details: Array<{ message?: string }> = [];
    form().addEventListener("stimeo--auto-submit:done", (event) => {
      details.push((event as CustomEvent<{ message?: string }>).detail);
    });
    form().dispatchEvent(new Event("turbo:submit-end"));
    expect(details).toStrictEqual([{ message: undefined }]);
  });

  it("dispatches done with the configured message in detail", async () => {
    await start(`
      <form data-controller="stimeo--auto-submit"
            data-stimeo--auto-submit-message-value="Results updated">
        <input type="search" name="q">
      </form>`);
    const details: Array<{ message?: string }> = [];
    form().addEventListener("stimeo--auto-submit:done", (event) => {
      details.push((event as CustomEvent<{ message?: string }>).detail);
    });
    form().dispatchEvent(new Event("turbo:submit-end"));
    expect(details).toStrictEqual([{ message: "Results updated" }]);
  });

  it("does not bridge to stimeo--announcer when announce is left at its default", async () => {
    // A message alone must not announce: the bridge is opt-in via `announce`.
    await start(`
      <form data-controller="stimeo--auto-submit"
            data-stimeo--auto-submit-message-value="Results updated">
        <input type="search" name="q">
      </form>`);
    const messages: string[] = [];
    const onAnnounce = (event: Event) => {
      messages.push((event as CustomEvent<{ message: string }>).detail.message);
    };
    window.addEventListener("stimeo--announcer:announce", onAnnounce);
    form().dispatchEvent(new Event("turbo:submit-end"));
    window.removeEventListener("stimeo--announcer:announce", onAnnounce);
    expect(messages).toEqual([]);
  });

  it("bridges to stimeo--announcer on done when announce + message are set", async () => {
    await start(`
      <form data-controller="stimeo--auto-submit"
            data-stimeo--auto-submit-announce-value="true"
            data-stimeo--auto-submit-message-value="Results updated">
        <input type="search" name="q">
      </form>`);
    const messages: string[] = [];
    const onAnnounce = (event: Event) => {
      messages.push((event as CustomEvent<{ message: string }>).detail.message);
    };
    window.addEventListener("stimeo--announcer:announce", onAnnounce);
    form().dispatchEvent(new Event("turbo:submit-end"));
    window.removeEventListener("stimeo--announcer:announce", onAnnounce);
    expect(messages).toEqual(["Results updated"]);
  });

  it("honors the on allowlist (change-only ignores input)", async () => {
    await start(`
      <form data-controller="stimeo--auto-submit"
            data-stimeo--auto-submit-debounce-value="300"
            data-stimeo--auto-submit-on-value="change"
            data-action="input->stimeo--auto-submit#submit
                         change->stimeo--auto-submit#submit">
        <input type="search" name="q">
      </form>`);
    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).not.toHaveBeenCalled();
    input().dispatchEvent(new Event("change", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("skips input during IME composition and submits on compositionend", async () => {
    await start(SEARCH);
    const submit = stubSubmit();
    const field = input();
    // Typing kana before confirming the conversion: intermediate input must not submit.
    field.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).not.toHaveBeenCalled();
    // Confirming the conversion fires compositionend, which schedules one submit.
    field.dispatchEvent(new Event("compositionend", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("resets the composing flag on disconnect so a reconnect is not stuck", async () => {
    await start(SEARCH);
    const controller = application.getControllerForElementAndIdentifier(
      query("[data-controller='stimeo--auto-submit']"),
      "stimeo--auto-submit",
    ) as AutoSubmitController;
    const submit = stubSubmit();
    // Disconnect mid-composition and reconnect the same controller. The next edit
    // must be able to submit.
    input().dispatchEvent(new Event("compositionstart", { bubbles: true }));
    controller.disconnect();
    controller.connect();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("submits the form target when nested under the controller element", async () => {
    await start(`
      <div data-controller="stimeo--auto-submit"
           data-stimeo--auto-submit-debounce-value="300">
        <form data-stimeo--auto-submit-target="form"
              data-action="input->stimeo--auto-submit#submit">
          <input type="search" name="q">
        </form>
      </div>`);
    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  const NESTED_FORM = `
    <form data-stimeo--auto-submit-target="form"
          data-action="input->stimeo--auto-submit#submit">
      <input type="search" name="q">
    </form>`;

  it("follows a form target replaced at runtime", async () => {
    await start(`
      <div data-controller="stimeo--auto-submit"
           data-stimeo--auto-submit-debounce-value="300">${NESTED_FORM}
      </div>`);
    const host = query<HTMLElement>("[data-controller='stimeo--auto-submit']");
    // A Turbo Stream replacing the form must move the subscriptions with it.
    form().remove();
    host.insertAdjacentHTML("beforeend", NESTED_FORM);
    await vi.advanceTimersByTimeAsync(0);

    const submit = stubSubmit();
    let done = 0;
    host.addEventListener("stimeo--auto-submit:done", () => {
      done += 1;
    });
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(form().getAttribute("aria-busy")).toBe("true");
    form().dispatchEvent(new Event("turbo:submit-end"));
    expect(form().hasAttribute("aria-busy")).toBe(false);
    expect(done).toBe(1);
  });

  it("binds a form target added after connect and releases it on disconnect", async () => {
    await start(`
      <div data-controller="stimeo--auto-submit"
           data-stimeo--auto-submit-debounce-value="300"></div>`);
    const host = query<HTMLElement>("[data-controller='stimeo--auto-submit']");
    host.insertAdjacentHTML("beforeend", NESTED_FORM);
    await vi.advanceTimersByTimeAsync(0);

    const submit = stubSubmit();
    let done = 0;
    host.addEventListener("stimeo--auto-submit:done", () => {
      done += 1;
    });
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).toHaveBeenCalledTimes(1);
    form().dispatchEvent(new Event("turbo:submit-end"));
    expect(done).toBe(1);

    // After disconnect the released form must not produce completion events.
    const controller = application.getControllerForElementAndIdentifier(
      host,
      "stimeo--auto-submit",
    ) as AutoSubmitController;
    controller.disconnect();
    // No reconnection follows within the probe window: a real detach.
    await flushMicrotasks();
    form().dispatchEvent(new Event("turbo:submit-end"));
    expect(done).toBe(1);
  });

  it("lets a replacement form submit when the old one left mid-composition", async () => {
    // The composition in the removed form never ends, so it must not keep holding
    // the input of the form that took its place.
    await start(`
      <div data-controller="stimeo--auto-submit"
           data-stimeo--auto-submit-debounce-value="300"
           data-action="input->stimeo--auto-submit#submit">
        <form data-stimeo--auto-submit-target="form"><input type="search" name="q"></form>
      </div>`);
    const host = query<HTMLElement>("[data-controller='stimeo--auto-submit']");
    input().dispatchEvent(new Event("compositionstart", { bubbles: true }));
    form().remove();
    host.insertAdjacentHTML(
      "beforeend",
      `<form data-stimeo--auto-submit-target="form"><input type="search" name="q"></form>`,
    );
    await vi.advanceTimersByTimeAsync(0);

    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);

    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("drops the pending submit when the form target is removed mid-debounce", async () => {
    await start(`
      <div data-controller="stimeo--auto-submit"
           data-stimeo--auto-submit-debounce-value="300">${NESTED_FORM}
      </div>`);
    const submit = stubSubmit();
    const removed = form();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    expect(removed.getAttribute("data-auto-submit-pending")).toBe("true");
    removed.remove();
    await vi.advanceTimersByTimeAsync(0);
    // The pending submit described the removed form: dropped, hook returned.
    expect(removed.hasAttribute("data-auto-submit-pending")).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).not.toHaveBeenCalled();
  });

  it("stays inert without a resolvable form (non-form root, no target)", async () => {
    await start(`
      <div data-controller="stimeo--auto-submit"
           data-stimeo--auto-submit-debounce-value="300">
        <input type="search" name="q">
      </div>`);
    const host = query<HTMLElement>("[data-controller='stimeo--auto-submit']");
    const controller = application.getControllerForElementAndIdentifier(
      host,
      "stimeo--auto-submit",
    ) as AutoSubmitController;
    // The public action must be a safe no-op: nothing to submit, nothing thrown.
    expect(() => controller.submit(new Event("input"))).not.toThrow();
    expect(host.hasAttribute("data-auto-submit-pending")).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(host.hasAttribute("aria-busy")).toBe(false);
  });

  it("keeps the pending submit through turbo:before-cache and submits after the delay", async () => {
    await start(SEARCH);
    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    expect(form().getAttribute("data-auto-submit-pending")).toBe("true");

    // Turbo dispatches it on pages that stay as well, where the query just typed must
    // still be submitted.
    document.dispatchEvent(new Event("turbo:before-cache"));
    expect(form().getAttribute("data-auto-submit-pending")).toBe("true");

    await vi.advanceTimersByTimeAsync(300);
    expect(submit).toHaveBeenCalledOnce();
    expect(form().hasAttribute("data-auto-submit-pending")).toBe(false);
  });

  it("keeps aria-busy through turbo:before-cache until turbo:submit-end", async () => {
    await start(SEARCH);
    stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(form().getAttribute("aria-busy")).toBe("true");

    document.dispatchEvent(new Event("turbo:before-cache"));
    expect(form().getAttribute("aria-busy")).toBe("true");

    form().dispatchEvent(new Event("turbo:submit-end"));
    expect(form().hasAttribute("aria-busy")).toBe(false);
  });

  describe("aria-busy while Turbo sends the form", () => {
    /** Stubs requestSubmit with a submit event alone, which `take` may cancel. */
    const stubEvent = (take: (event: Event) => void) => {
      form().requestSubmit = () => {
        const event = new SubmitEvent("submit", { bubbles: true, cancelable: true });
        form().addEventListener("submit", take, { once: true });
        form().dispatchEvent(event);
      };
    };
    const type = async () => {
      input().dispatchEvent(new Event("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(300);
    };
    /** A submission of the form, which Turbo's events name by the options of its request. */
    const submission = () => {
      const fetchOptions = { headers: {} };
      const formSubmission = { fetchRequest: { fetchOptions } };
      const fire = (type: string, detail: object, target: Element = form()) =>
        target.dispatchEvent(
          new CustomEvent(`turbo:${type}`, { bubbles: true, cancelable: true, detail }),
        );
      return {
        /** Turbo is about to send the request, or that of another `target` in the form. */
        request: (target?: Element) => fire("before-fetch-request", { fetchOptions }, target),
        /** Turbo sends it, and has marked the form itself by then. */
        send: () => {
          form().setAttribute("aria-busy", "true");
          fire("submit-start", { formSubmission });
        },
        /** Turbo clears the form's own mark before it reports the end, and after for a frame. */
        end: (inFrame = false) => {
          form().removeAttribute("aria-busy");
          fire("submit-end", { formSubmission });
          if (inFrame) form().removeAttribute("aria-busy");
        },
      };
    };
    /** Has a listener that hears it after the controller hold the next request back. */
    const holdBack = () =>
      document.addEventListener("turbo:before-fetch-request", (event) => event.preventDefault(), {
        once: true,
      });
    const record = () => form().getAttribute("data-stimeo--auto-submit-aria-busy-lease");
    const busy = () => form().getAttribute("aria-busy");

    it("waits for the request, which a declined confirmation never sends", async () => {
      await start(SEARCH);
      stubEvent((event) => event.preventDefault());
      await type();
      expect(busy()).toBeNull();
      const sent = submission();
      sent.request();
      expect(busy()).toBe("true");
      expect(record()).toBe('[null,"true"]');
      sent.send();
      expect(record()).toBe('[null,"true"]');
      sent.end();

      expect(busy()).toBeNull();
      expect(record()).toBeNull();
    });

    it("marks a submit the browser itself sends", async () => {
      await start(SEARCH);
      let atSubmit: string | null = "unset";
      stubEvent(() => {
        atSubmit = busy();
      });
      await type();

      expect(atSubmit).toBeNull();
      expect(busy()).toBe("true");
    });

    it("listens to the form's submit event no longer than the submit it requests", async () => {
      await start(SEARCH);
      const spies = [vi.spyOn(form(), "addEventListener"), vi.spyOn(form(), "removeEventListener")];
      stubSubmit();
      await type();

      const heard = spies.map((spy) => spy.mock.calls.filter(([name]) => name === "submit").length);
      expect(heard).toEqual([1, 1]);
    });

    it("ignores a request that something in the form sends", async () => {
      await start(SEARCH);
      submission().request(input());

      expect(busy()).toBeNull();
    });

    it.each<[string, (listen: (event: Event) => void) => void]>([
      [
        "a listener that hears it before the form",
        (listen) => document.addEventListener("submit", listen, { capture: true, once: true }),
      ],
      ["one on the form", (listen) => form().addEventListener("submit", listen, { once: true })],
    ])("marks no submit %s cancels and stops", async (_, listen) => {
      await start(SEARCH);
      const submit = stubSubmit();
      listen((event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
      });
      await type();
      expect(submit).toHaveBeenCalledTimes(1);
      expect(busy()).toBeNull();
    });

    it("marks a form the browser sends unvalidated", async () => {
      await start(
        SEARCH.replace("<form ", "<form novalidate ").replace("<input ", "<input required "),
      );
      stubSubmit();
      await type();
      expect(form().checkValidity()).toBe(false);
      expect(busy()).toBe("true");
    });

    it("marks a submit that a listener of the form keeps from Turbo", async () => {
      await start(SEARCH);
      stubSubmit();
      form().addEventListener("submit", (event) => event.stopImmediatePropagation());
      await type();
      expect(busy()).toBe("true");
    });

    it("writes nothing more as Turbo sends what it marked for the request", async () => {
      await start(SEARCH);
      const sent = submission();
      sent.request();
      const observer = new MutationObserver(() => {});
      observer.observe(form(), { attributes: true });
      sent.send();
      // Turbo's own mark, which comes first.
      expect(observer.takeRecords()).toHaveLength(1);
      observer.disconnect();
    });

    // Turbo stops a submission as the next one starts. Its end comes before that one is sent, or
    // after; the mark is the next one's by then.
    it.each(["before", "after"])(
      "stays when the submission it replaced ends %s it is sent",
      async (order) => {
        await start(SEARCH.replace("<form ", '<form aria-busy="false" '));
        const [first, second] = [submission(), submission()];
        first.request();
        first.send();
        second.request();
        if (order === "before") first.end();
        second.send();
        if (order === "after") first.end();
        expect(busy()).toBe("true");
        expect(record()).toBe('["false","true"]');
        second.end();

        expect(busy()).toBeNull();
        expect(record()).toBeNull();
      },
    );

    it.each(["on its way", "held back"])(
      "stays when the frame the form loads clears it after the end of an older one %s",
      async (older) => {
        await start(SEARCH);
        const [first, second] = [submission(), submission()];
        if (older === "held back") holdBack();
        first.request();
        await flushMicrotasks();
        if (older === "on its way") first.send();
        second.request();
        second.send();
        if (older === "held back") first.send();
        first.end(true);
        await flushMicrotasks();
        expect(busy()).toBe("true");
        second.end(true);
        await flushMicrotasks();
        expect(busy()).toBeNull();
        expect(record()).toBeNull();
      },
    );

    it("leaves a submission its mark after an end of no request", async () => {
      await start(SEARCH);
      const [first, second] = [submission(), submission()];
      first.end();
      second.request();
      expect(busy()).toBe("true");
      second.end();
      expect(busy()).toBeNull();
    });

    describe("that a listener holds back", () => {
      it("is on the form no longer than the event, also while another one is on its way", async () => {
        await start(SEARCH.replace("<form ", '<form aria-busy="false" '));
        holdBack();
        submission().request();
        await flushMicrotasks();
        expect(busy()).toBe("false");
        expect(record()).toBeNull();

        const [first, second] = [submission(), submission()];
        first.request();
        first.send();
        holdBack();
        second.request();
        await flushMicrotasks();
        first.end();
        expect(busy()).toBeNull();
        expect(record()).toBeNull();
      });

      it("goes with the end of the next one that is sent", async () => {
        await start(SEARCH);
        holdBack();
        submission().request();
        const sent = submission();
        sent.request();
        await flushMicrotasks();
        expect(busy()).toBe("true");
        sent.send();
        sent.end();
        expect(busy()).toBeNull();
      });

      it("stays for the next one when the older request is let go on after it", async () => {
        await start(SEARCH);
        const [older, newer] = [submission(), submission()];
        holdBack();
        older.request();
        await flushMicrotasks();
        newer.request();
        newer.send();
        older.send();
        older.end();
        expect(busy()).toBe("true");
        newer.end();
        expect(busy()).toBeNull();
      });

      it.each([
        ["in turn", ["send", "end"], []],
        ["one inside the other", ["send"], ["end"]],
      ] as const)(
        "follows the last of two held back, let go on %s",
        async (_name, before, during) => {
          await start(SEARCH);
          const [older, newer] = [submission(), submission()];
          for (const { request } of [older, newer]) {
            holdBack();
            request();
            await flushMicrotasks();
          }
          for (const step of before) older[step]();
          newer.send();
          for (const step of during) older[step]();
          expect(busy()).toBe("true");
          newer.end();
          expect(busy()).toBeNull();
          expect(record()).toBeNull();
        },
      );

      it("comes back when the form left the page and returned before the request is let go on", async () => {
        await start(SEARCH);
        holdBack();
        const sent = submission();
        sent.request();
        await flushMicrotasks();
        const element = form();
        element.remove();
        await vi.advanceTimersByTimeAsync(0);
        document.body.append(element);
        await vi.advanceTimersByTimeAsync(0);
        sent.send();
        expect(record()).toBe('[null,"true"]');
        sent.end();
        expect(busy()).toBeNull();
        expect(record()).toBeNull();
      });

      it("comes back when the request is let go on, until its end", async () => {
        await start(SEARCH);
        holdBack();
        const sent = submission();
        sent.request();
        await flushMicrotasks();
        sent.send();
        expect(busy()).toBe("true");
        // Turbo's mark is not the author's, which a copy of the page would go back to.
        expect(record()).toBe('[null,"true"]');
        sent.end();
        expect(busy()).toBeNull();
        expect(record()).toBeNull();
      });
    });
  });

  it("records the author's aria-busy while a submit is in flight and gives it back after", async () => {
    await start(SEARCH.replace("<form ", '<form aria-busy="false" '));
    stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(form().getAttribute("aria-busy")).toBe("true");
    expect(form().getAttribute("data-stimeo--auto-submit-aria-busy-lease")).toBe(
      '["false","true"]',
    );

    form().dispatchEvent(new Event("turbo:submit-end"));
    expect(form().getAttribute("aria-busy")).toBe("false");
    expect(form().hasAttribute("data-stimeo--auto-submit-aria-busy-lease")).toBe(false);
  });

  it("drops the pending hook a restored page carries, reports it, and submits nothing", async () => {
    await start(SEARCH);
    input().dispatchEvent(new Event("input", { bubbles: true }));
    const reports: unknown[] = [];
    document.addEventListener("stimeo--auto-submit:reconcile", (e) =>
      reports.push((e as CustomEvent).detail),
    );

    application = await restoreFromCache(
      application,
      (restored) => restored.register("stimeo--auto-submit", AutoSubmitController),
      () => vi.advanceTimersByTimeAsync(0),
    );
    const submit = stubSubmit();
    await vi.advanceTimersByTimeAsync(300);

    // `done` would claim a response arrived; the submit died with the page it was on.
    expect(form().hasAttribute("data-auto-submit-pending")).toBe(false);
    expect(reports).toEqual([{}]);
    expect(submit).not.toHaveBeenCalled();
  });

  it("stays silent on a restored page with no submit pending", async () => {
    await start(SEARCH);
    const reports: unknown[] = [];
    document.addEventListener("stimeo--auto-submit:reconcile", (e) =>
      reports.push((e as CustomEvent).detail),
    );

    application = await restoreFromCache(
      application,
      (restored) => restored.register("stimeo--auto-submit", AutoSubmitController),
      () => vi.advanceTimersByTimeAsync(0),
    );

    expect(reports).toEqual([]);
  });

  it("gives a page restored with a submit in flight the author's aria-busy back and reports it", async () => {
    await start(`
      <form aria-busy="false" data-controller="stimeo--auto-submit"
            data-stimeo--auto-submit-debounce-value="300"
            data-action="input->stimeo--auto-submit#submit"><input name="q"></form>`);
    stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(form().getAttribute("aria-busy")).toBe("true");
    const seen: Array<string | null> = [];
    document.addEventListener("stimeo--auto-submit:reconcile", () =>
      seen.push(form().getAttribute("aria-busy")),
    );

    application = await restoreFromCache(
      application,
      (restored) => restored.register("stimeo--auto-submit", AutoSubmitController),
      () => vi.advanceTimersByTimeAsync(0),
    );

    // `done` would claim a response arrived; the request died with the page it ran on.
    expect(form().getAttribute("aria-busy")).toBe("false");
    expect(form().hasAttribute("data-stimeo--auto-submit-aria-busy-lease")).toBe(false);
    expect(seen).toEqual(["false"]);
  });

  it("clears the debounce timer on disconnect", async () => {
    await start(SEARCH);
    const submit = stubSubmit();
    const controller = application.getControllerForElementAndIdentifier(
      query("[data-controller='stimeo--auto-submit']"),
      "stimeo--auto-submit",
    ) as AutoSubmitController;
    input().dispatchEvent(new Event("input", { bubbles: true }));
    controller.disconnect();
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).not.toHaveBeenCalled();
  });

  it("keeps a pending submit across an in-page move, and submits once on time", async () => {
    await start(SEARCH);
    const submit = stubSubmit();
    const controller = application.getControllerForElementAndIdentifier(
      query("[data-controller='stimeo--auto-submit']"),
      "stimeo--auto-submit",
    ) as AutoSubmitController;
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(100);
    controller.disconnect();
    controller.connect();
    expect(form().getAttribute("data-auto-submit-pending")).toBe("true");
    await vi.advanceTimersByTimeAsync(199);
    expect(submit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(form().hasAttribute("data-auto-submit-pending")).toBe(false);
  });

  it("holds the submit through a composition that starts after an in-page move", async () => {
    await start(`
      <div data-controller="stimeo--auto-submit" data-stimeo--auto-submit-debounce-value="300">
        <form data-stimeo--auto-submit-target="form"
              data-action="input->stimeo--auto-submit#submit"><input name="q"></form>
      </div>`);
    const submit = stubSubmit();
    const controller = application.getControllerForElementAndIdentifier(
      query("[data-controller='stimeo--auto-submit']"),
      "stimeo--auto-submit",
    ) as AutoSubmitController;
    controller.disconnect();
    controller.connect();

    input().dispatchEvent(new Event("compositionstart", { bubbles: true }));
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);

    expect(submit).not.toHaveBeenCalled();
    expect(form().hasAttribute("data-auto-submit-pending")).toBe(false);
  });

  it("leaves the morphs of a contenteditable field composing in the form to the page, and submits once one rewrote the conversion", async () => {
    await start(`
      <form data-controller="stimeo--auto-submit"
            data-stimeo--auto-submit-debounce-value="300"
            data-action="input->stimeo--auto-submit#submit">
        <div contenteditable="true" role="textbox" aria-label="Note"><em>か</em></div>
      </form>`);
    const submit = stubSubmit();
    const editor = query<HTMLElement>("[contenteditable]");
    const holder = editor.querySelector("em") as HTMLElement;
    const text = holder.firstChild as Text;
    editor.focus();
    const caret = document.createRange();
    caret.setStart(text, text.data.length);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(caret);
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    text.appendData("に");
    caret.setStart(text, text.data.length);
    editor.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertCompositionText",
        isComposing: true,
        data: "に",
      }),
    );
    await vi.advanceTimersByTimeAsync(300);
    expect(submit).not.toHaveBeenCalled();

    // Turbo asks before it morphs or removes an element; none of these is cancelled, so its
    // morph goes on to rewrite the conversion's text.
    const notice = (element: HTMLElement, removal: boolean): boolean => {
      const event = new CustomEvent("turbo:before-morph-element", {
        bubbles: true,
        cancelable: true,
        detail: {
          currentElement: element,
          newElement: removal ? undefined : element.cloneNode(true),
        },
      });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect([
      notice(editor, false),
      notice(editor, true),
      notice(holder, false),
      notice(holder, true),
    ]).toEqual([false, false, false, false]);
    text.replaceWith(document.createTextNode("server"));
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    await vi.advanceTimersByTimeAsync(300);

    expect(submit).toHaveBeenCalledTimes(1);
    document.getSelection()?.removeAllRanges();
  });

  it("stops listening for turbo:submit-end after disconnect", async () => {
    await start(SEARCH);
    const controller = application.getControllerForElementAndIdentifier(
      query("[data-controller='stimeo--auto-submit']"),
      "stimeo--auto-submit",
    ) as AutoSubmitController;
    let done = 0;
    form().addEventListener("stimeo--auto-submit:done", () => {
      done += 1;
    });
    controller.disconnect();
    await flushMicrotasks();
    form().dispatchEvent(new Event("turbo:submit-end"));
    expect(done).toBe(0);
  });

  // --- `debounce` belongs to one scheduled submit ----------------------------

  /**
   * Rewrites the `debounce` declaration and waits for Stimulus to deliver it, so the
   * assertions that follow see whatever the controller does with the change.
   */
  const declareDebounce = (value: number) =>
    writeValueAttribute(
      query("[data-controller='stimeo--auto-submit']"),
      "data-stimeo--auto-submit-debounce-value",
      String(value),
    );

  it("keeps a pending submit's deadline when debounce shrinks, and times the next input anew", async () => {
    await start(SEARCH);
    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(100);

    await declareDebounce(50);
    await vi.advanceTimersByTimeAsync(199);
    expect(submit).not.toHaveBeenCalled();
    expect(form().getAttribute("data-auto-submit-pending")).toBe("true");
    await vi.advanceTimersByTimeAsync(1);
    expect(submit).toHaveBeenCalledTimes(1);

    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(49);
    expect(submit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("does not stretch a pending submit when debounce grows", async () => {
    await start(SEARCH);
    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(100);

    await declareDebounce(5000);
    await vi.advanceTimersByTimeAsync(199);
    expect(submit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("schedules and reports nothing from a debounce change alone", async () => {
    await start(SEARCH);
    const submit = stubSubmit();
    const seen: string[] = [];
    for (const type of ["submit", "done", "reconcile"]) {
      form().addEventListener(`stimeo--auto-submit:${type}`, () => seen.push(type));
    }

    await declareDebounce(10);
    await vi.advanceTimersByTimeAsync(1000);
    expect(submit).not.toHaveBeenCalled();
    expect(form().hasAttribute("data-auto-submit-pending")).toBe(false);
    expect(form().hasAttribute("aria-busy")).toBe(false);
    expect(seen).toEqual([]);
  });

  it("has no machine-detectable a11y violations", async () => {
    vi.useRealTimers();
    document.body.innerHTML = `
      <main>
        <form data-controller="stimeo--auto-submit"
              data-action="input->stimeo--auto-submit#submit">
          <label for="q">Search</label>
          <input id="q" type="search" name="q">
        </form>
      </main>`;
    application = Application.start();
    application.register("stimeo--auto-submit", AutoSubmitController);
    await tick();
    await expectNoA11yViolations(document.body);
  });

  it("reads the configured completion output separately from the busy state", async () => {
    await start(`<div data-controller="stimeo--auto-submit" data-stimeo--auto-submit-debounce-value="10"
      data-stimeo--auto-submit-announce-value="true" data-stimeo--auto-submit-message-value="Search updated"
      data-action="input->stimeo--auto-submit#submit"><form data-stimeo--auto-submit-target="form">
      <label>Search <input type="search" name="q"></label></form></div><div data-controller="stimeo--announcer" data-stimeo--announcer-clear-after-value="0"><div id="speech-output" data-stimeo--announcer-target="polite" aria-live="polite" aria-atomic="true"></div></div>`);
    application.register("stimeo--announcer", AnnouncerController);
    await vi.advanceTimersByTimeAsync(0);
    const submit = stubSubmit();
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(10);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(form().getAttribute("aria-busy")).toBe("true");
    form().dispatchEvent(new Event("turbo:submit-end", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(form().hasAttribute("aria-busy")).toBe(false);
    expect(await captureSpeech({ container: query("#speech-output"), steps: 0 })).toEqual([
      "Search updated",
    ]);
  });
});
