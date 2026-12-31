import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it } from "vitest";
import { DialogController } from "../src/controllers/dialog_controller";
import { ResetOnRestoreController } from "../src/controllers/reset_on_restore_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { recordListeners } from "./helpers/listeners";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import { flushMicrotasks, tick } from "./helpers/timing";

/**
 * Behavioral tests for {@link ResetOnRestoreController}: the sweep (attribute removal,
 * class removal, form reset, restoring a field to its authored state, re-hiding, node
 * removal) run on a copy of the page Turbo restores and by the manual reset action, the
 * mark that tells such a copy from server markup, the reset event, scope narrowing and
 * idempotency, and a live page that a reconnect, turbo:before-cache or a morph leaves alone.
 */
describe("ResetOnRestoreController", () => {
  let application: Application;

  const start = async (markup: string, attrs = "") => {
    document.body.innerHTML = `<div data-controller="stimeo--reset-on-restore" ${attrs}>${markup}</div>`;
    application = Application.start();
    application.register("stimeo--reset-on-restore", ResetOnRestoreController);
    await tick();
  };

  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () => query("[data-controller='stimeo--reset-on-restore']");
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--reset-on-restore",
    ) as ResetOnRestoreController;
  const sweep = () => controller().reset();
  const restore = async (): Promise<void> => {
    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--reset-on-restore", ResetOnRestoreController),
    );
  };
  const countResets = (): { count: number } => {
    const seen = { count: 0 };
    document.addEventListener("stimeo--reset-on-restore:reset", () => {
      seen.count += 1;
    });
    return seen;
  };

  describe("a copy of the page Turbo restores", () => {
    it("is reset once, with the reset reported where document listeners hear it", async () => {
      await start(`
        <details id="d" data-reset-attr="open"><summary>More</summary></details>
        <div id="overlay" data-reset-hidden hidden>Overlay</div>
        <div id="flash" data-reset-remove>Flash</div>`);
      query("details").setAttribute("open", "");
      query("#overlay").hidden = false;
      const seen = countResets();

      await restore();

      expect(query("#d").hasAttribute("open")).toBe(false);
      expect(query("#overlay").hidden).toBe(true);
      expect(document.getElementById("flash")).toBeNull();
      expect(seen.count).toBe(1);
    });

    it("is reset when the copy was taken after the controller disconnected", async () => {
      await start(`<details id="d" data-reset-attr="open"><summary>More</summary></details>`);
      query("details").setAttribute("open", "");
      disconnectAndStopApplication(application);

      await restore();

      expect(query("#d").hasAttribute("open")).toBe(false);
    });

    it("is reset again once the morph that refreshed the live page dropped the mark", async () => {
      await start(`<details id="d" data-reset-attr="open"><summary>More</summary></details>`);
      const mark = root()
        .getAttributeNames()
        .filter((name) => name.endsWith("-lived"));
      expect(mark).toEqual(["data-stimeo--reset-on-restore-lived"]);
      // Model a morph that retains the element and removes its lived mark.
      root().removeAttribute("data-stimeo--reset-on-restore-lived");
      root().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await flushMicrotasks();
      query("details").setAttribute("open", "");

      await restore();

      expect(query("#d").hasAttribute("open")).toBe(false);
    });
  });

  describe("a live page", () => {
    it("is not reset on a fresh render, an authored open state included", async () => {
      const seen = countResets();
      await start(`<details id="d" data-reset-attr="open" open><summary>More</summary></details>`);
      expect(query("#d").hasAttribute("open")).toBe(true);
      expect(seen.count).toBe(0);
    });

    it("is not reset by turbo:before-cache, which Turbo also dispatches on pages that stay", async () => {
      await start(`<input id="i" data-reset-value value="seed">`);
      const input = query<HTMLInputElement>("#i");
      input.value = "typed";
      const seen = countResets();

      document.dispatchEvent(new Event("turbo:before-cache"));

      expect(input.value).toBe("typed");
      expect(seen.count).toBe(0);
    });

    it("is not reset when its element moves within the page or is carried to the next one", async () => {
      await start(`<input id="i" data-reset-value value="seed">`);
      const input = query<HTMLInputElement>("#i");
      input.value = "typed";
      const seen = countResets();
      const instance = controller();

      instance.disconnect();
      instance.connect();

      expect(input.value).toBe("typed");
      expect(seen.count).toBe(0);
    });

    it("stops writing the mark back after a morph once disconnected", async () => {
      await start(`<div></div>`);
      controller().disconnect();
      root().removeAttribute("data-stimeo--reset-on-restore-lived");
      root().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await flushMicrotasks();
      expect(root().hasAttribute("data-stimeo--reset-on-restore-lived")).toBe(false);
    });

    it("keeps the mark after the controller disconnects", async () => {
      await start(`<div></div>`);
      controller().disconnect();
      expect(root().hasAttribute("data-stimeo--reset-on-restore-lived")).toBe(true);
    });
  });

  it("removes the listed attributes", async () => {
    await start(`
      <details data-reset-attr="open"><summary>More</summary></details>
      <button data-reset-attr="aria-expanded" aria-expanded="true">Menu</button>`);
    query("details").setAttribute("open", "");
    sweep();
    expect(query("details").hasAttribute("open")).toBe(false);
    expect(query("button").hasAttribute("aria-expanded")).toBe(false);
  });

  it("removes the listed classes, keeping the others", async () => {
    await start(`
      <div data-reset-class="is-open is-loading" class="card is-open is-loading"></div>`);
    sweep();
    const el = query("div[data-reset-class]");
    expect(el.classList.contains("is-open")).toBe(false);
    expect(el.classList.contains("is-loading")).toBe(false);
    // Author classes outside the reset list are preserved.
    expect(el.classList.contains("card")).toBe(true);
  });

  it("is a no-op for a reset class that is not present", async () => {
    await start(`<div data-reset-class="is-open" class="card"></div>`);
    sweep();
    expect(query("div[data-reset-class]").getAttribute("class")).toBe("card");
  });

  it("resets forms back to their initial values", async () => {
    await start(`<form data-reset-form><input id="i" name="q" value=""></form>`);
    const input = query<HTMLInputElement>("#i");
    input.value = "typed";
    sweep();
    expect(input.value).toBe("");
  });

  it("returns a standalone field to the value the author wrote", async () => {
    // A reset restores the initial state, and for a text field that state is the
    // authored value — discarding it would destroy markup the page shipped with.
    await start(`<input id="i" data-reset-value value="seed">`);
    const input = query<HTMLInputElement>("#i");
    input.value = "changed";
    sweep();
    expect(input.value).toBe("seed");
  });

  it("returns a checkbox to its authored checkedness without touching its value", async () => {
    // The value of a checkbox is what it submits, not what the user changed; the
    // transient part is the checkedness.
    await start(`<input id="c" type="checkbox" data-reset-value value="agree" checked>`);
    const box = query<HTMLInputElement>("#c");
    box.checked = false;
    sweep();
    expect(box.checked).toBe(true);
    expect(box.getAttribute("value")).toBe("agree");
  });

  it("returns a radio to its authored checkedness", async () => {
    await start(`
      <input id="r1" type="radio" name="g" data-reset-value value="a" checked>
      <input id="r2" type="radio" name="g" data-reset-value value="b">`);
    query<HTMLInputElement>("#r2").checked = true;
    sweep();
    expect(query<HTMLInputElement>("#r1").checked).toBe(true);
    expect(query<HTMLInputElement>("#r2").checked).toBe(false);
  });

  it("returns a select to the option the author marked selected", async () => {
    // Without an option to fall back to, clearing a select leaves nothing
    // selected at all — a state the page never had.
    await start(`
      <select id="s" data-reset-value>
        <option value="a">A</option><option value="b" selected>B</option>
      </select>`);
    const select = query<HTMLSelectElement>("#s");
    select.value = "a";
    sweep();
    expect(select.value).toBe("b");
  });

  it("returns a multi-select to every option the author marked selected", async () => {
    await start(`
      <select id="m" multiple data-reset-value>
        <option value="a" selected>A</option><option value="b" selected>B</option>
        <option value="c">C</option>
      </select>`);
    const select = query<HTMLSelectElement>("#m");
    for (const option of Array.from(select.options)) option.selected = option.value === "c";
    sweep();
    expect(Array.from(select.selectedOptions).map((option) => option.value)).toEqual(["a", "b"]);
  });

  it("clears a file selection and finishes the reset sweep", async () => {
    await start(`
      <input id="upload" type="file" value="authored.txt" data-reset-value>
      <input id="next" value="initial" data-reset-value>`);
    const upload = query<HTMLInputElement>("#upload");
    const next = query<HTMLInputElement>("#next");
    const transfer = new DataTransfer();
    transfer.items.add(new File(["contents"], "chosen.txt"));
    upload.files = transfer.files;
    next.value = "edited";
    expect(upload.files?.[0]?.name).toBe("chosen.txt");

    const seen: unknown[] = [];
    root().addEventListener("stimeo--reset-on-restore:reset", () => {
      seen.push([upload.files?.length, next.value]);
    });

    sweep();

    expect(upload.value).toBe("");
    expect(upload.getAttribute("value")).toBe("authored.txt");
    expect(seen).toEqual([[0, "initial"]]);
  });

  it("leaves a field that carries no user state alone", async () => {
    // A hidden field holds a value the page shipped, never one the user typed;
    // writing to it would rewrite the markup instead of restoring it. The second
    // field has no value at all, and writing its default back would give it one.
    await start(`
      <input id="h" type="hidden" data-reset-value value="token-1">
      <input id="n" type="hidden" data-reset-value>`);
    sweep();
    expect(query<HTMLInputElement>("#h").getAttribute("value")).toBe("token-1");
    expect(query<HTMLInputElement>("#n").hasAttribute("value")).toBe(false);
  });

  it("restores textarea and select fields too", async () => {
    await start(`
      <textarea id="ta" data-reset-value></textarea>
      <select id="sel" data-reset-value>
        <option value="">—</option><option value="a">A</option>
      </select>`);
    const textarea = query<HTMLTextAreaElement>("#ta");
    const select = query<HTMLSelectElement>("#sel");
    textarea.value = "typed";
    select.value = "a";
    sweep();
    expect(textarea.value).toBe("");
    expect(select.value).toBe("");
  });

  it("re-hides elements marked data-reset-hidden", async () => {
    await start(`<div id="overlay" data-reset-hidden>overlay</div>`);
    const overlay = query("#overlay");
    overlay.hidden = false;
    sweep();
    expect(overlay.hidden).toBe(true);
  });

  it("removes elements marked data-reset-remove", async () => {
    await start(`<div id="flash" data-reset-remove>flash</div>`);
    sweep();
    expect(document.getElementById("flash")).toBeNull();
  });

  it("reports reset once the sweep is done", async () => {
    await start(`<button id="a" data-reset-attr="aria-expanded" aria-expanded="true"></button>`);
    const seen: (string | null)[] = [];
    root().addEventListener("stimeo--reset-on-restore:reset", () => {
      seen.push(query("#a").getAttribute("aria-expanded"));
    });
    sweep();
    expect(seen).toEqual([null]);
  });

  it("carries an empty detail on the reset event", async () => {
    await start(`<div data-reset-attr="open"></div>`);
    const details: unknown[] = [];
    root().addEventListener("stimeo--reset-on-restore:reset", (event) => {
      details.push((event as CustomEvent).detail);
    });

    sweep();

    expect(details).toEqual([{}]);
  });

  it("only resets within the configured scope", async () => {
    await start(
      `
      <div class="inside"><button id="a" data-reset-attr="aria-expanded" aria-expanded="true"></button></div>
      <div class="outside"><button id="b" data-reset-attr="aria-expanded" aria-expanded="true"></button></div>`,
      `data-stimeo--reset-on-restore-scope-value=".inside"`,
    );
    sweep();
    expect(query("#a").hasAttribute("aria-expanded")).toBe(false);
    // Outside the scope, the attribute is left untouched.
    expect(query("#b").getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps sweeping when the scope declaration matches nothing", async () => {
    // A readable selector that finds no element is not an instruction to sweep
    // nothing: the root falls back to the controller element, exactly as an
    // unreadable declaration does.
    await start(
      `<button id="a" data-reset-attr="aria-expanded" aria-expanded="true"></button>`,
      `data-stimeo--reset-on-restore-scope-value=".does-not-exist"`,
    );
    sweep();
    expect(query("#a").hasAttribute("aria-expanded")).toBe(false);
  });

  it("keeps sweeping when the scope declaration cannot be parsed", async () => {
    // A declaration the engine cannot read must not take the sweep down with it:
    // this controller exists to keep a restored page from showing a stale interaction, and
    // a typo in one attribute would otherwise disable that for the whole document.
    await start(
      `<button id="a" data-reset-attr="aria-expanded" aria-expanded="true"></button>`,
      `data-stimeo--reset-on-restore-scope-value="#panel["`,
    );
    sweep();
    expect(query("#a").hasAttribute("aria-expanded")).toBe(false);
  });

  it("is idempotent across repeated runs", async () => {
    await start(`<details data-reset-attr="open" open><summary>x</summary></details>`);
    sweep();
    sweep();
    expect(query("details").hasAttribute("open")).toBe(false);
  });

  it("can be triggered manually via the reset action", async () => {
    await start(`<button id="m" data-reset-attr="aria-expanded" aria-expanded="true"></button>`);
    controller().reset();
    expect(query("#m").hasAttribute("aria-expanded")).toBe(false);
  });

  describe("the focus of a control the sweep takes off the screen", () => {
    /** happy-dom renders nothing, so a closed disclosure is read as a browser reports it. */
    const isShown = (element: HTMLElement) => {
      const place = element.localName === "summary" ? element.closest("details") : element;
      return !place?.parentElement?.closest("details:not([open]), [hidden]");
    };
    const visited = () => {
      const ids: string[] = [];
      root().addEventListener("focusin", (event) => ids.push((event.target as HTMLElement).id));
      return ids;
    };
    const startWithFocus = async (markup: string) => {
      await start(`${markup}<button id="later">Later</button>`);
      for (const element of document.querySelectorAll<HTMLElement>("summary, button")) {
        element.checkVisibility = () => isShown(element);
      }
      query("#held").focus();
      expect(document.activeElement).toBe(query("#held"));
    };

    it.each([
      [
        "the summary of its disclosure",
        `<details open data-reset-attr="open"><summary id="next">More</summary>
          <button id="held">Held</button></details>`,
      ],
      [
        "the nearest summary that shows",
        `<details open data-reset-attr="open"><summary>Most</summary>
          <button id="before">Before</button></details>
        <details open><summary>Outer</summary>
          <details open data-reset-attr="open"><summary id="next">More</summary>
            <details open data-reset-attr="open"><summary>Even more</summary>
              <button id="held">Held</button></details></details></details>`,
      ],
      [
        "the next control where the disclosure has no summary",
        `<details open data-reset-attr="open"><button id="held">Held</button></details>
          <button id="next">Next</button>`,
      ],
    ])("goes to %s", async (_, markup) => {
      await startWithFocus(markup);
      const seen: (string | undefined)[] = [];
      document.addEventListener(
        "stimeo--reset-on-restore:reset",
        () => seen.push(document.activeElement?.id),
        { once: true },
      );

      sweep();

      expect(document.activeElement).toBe(query("#next"));
      expect(seen).toEqual(["next"]);
    });

    it("goes to the summary around the shadow tree that the control is in", async () => {
      await startWithFocus(`<button id="held">Held</button><details open data-reset-attr="open">
        <summary id="next">More</summary><div id="host"></div></details>`);
      const host = query("#host");
      const inside = document.createElement("button");
      inside.checkVisibility = () => isShown(host);
      host.attachShadow({ mode: "open" }).append(inside);
      inside.focus();
      expect(host.shadowRoot?.activeElement).toBe(inside);

      sweep();

      expect(document.activeElement).toBe(query("#next"));
    });

    it("stays on a control that still shows", async () => {
      await startWithFocus(`<details open data-reset-class="is-new" class="is-new">
        <summary>More</summary><button id="held">Held</button></details>`);

      sweep();

      expect(document.activeElement).toBe(query("#held"));
    });

    it("stays where it is outside the scope", async () => {
      await startWithFocus(`<div id="part"><p class="is-new" data-reset-class="is-new"></p></div>
        <button id="held">Held</button>`);
      query("#held").checkVisibility = () => query("p").classList.contains("is-new");
      root().setAttribute("data-stimeo--reset-on-restore-scope-value", "#part");
      await tick();

      sweep();

      expect(query("p").className).toBe("");
      expect(document.activeElement).toBe(query("#held"));
    });

    it.each(["data-reset-hidden", ""])(
      "stays on a control that was off the screen before, in a part with %j",
      async (attribute) => {
        await startWithFocus(`<div id="part" ${attribute}><button id="held">Held</button></div>`);
        query("#part").hidden = true;
        const ids = visited();

        sweep();

        expect(document.activeElement).toBe(query("#held"));
        expect(ids).toEqual([]);
      },
    );

    it("passes over a part that closes in the same sweep", async () => {
      await startWithFocus(`<div data-reset-hidden><button id="held">Held</button></div>
        <details open data-reset-attr="open"><button id="inside">Inside</button></details>`);
      const ids = visited();

      sweep();

      expect(ids).toEqual(["later"]);
    });

    it.each(["data-reset-hidden", "data-reset-remove"])(
      "leaves a field only once it has its own value back, in a part with %s",
      async (attribute) => {
        await startWithFocus(`<form data-reset-form ${attribute}>
          <input id="held" value="saved"></form>`);
        const field = query<HTMLInputElement>("#held");
        field.value = "saved draft";
        const left: string[] = [];
        field.addEventListener("blur", () => left.push(field.value));

        sweep();

        expect(left).toEqual(["saved"]);
        expect(document.activeElement).toBe(query("#later"));
      },
    );

    describe("with a dialog open in a part it hides", () => {
      const startInDialog = async (more = "") => {
        await startWithFocus(`<div id="part" data-reset-hidden data-controller="stimeo--dialog">
          <button id="held" data-action="stimeo--dialog#open">Open</button>
          <div role="dialog" aria-modal="true" aria-label="Details" hidden
            data-stimeo--dialog-target="dialog"><button id="close">Close</button></div></div>${more}`);
        application.register("stimeo--dialog", DialogController);
        await tick();
        query("#held").click();
        expect(document.activeElement).toBe(query("#close"));
      };
      const onClose = (listener: () => void) =>
        query("#part").addEventListener("stimeo--dialog:close", listener);

      it("goes to the next control where the dialog has none to return it to", async () => {
        await startInDialog();
        query<HTMLButtonElement>("#held").disabled = true;

        sweep();

        expect(document.activeElement).toBe(query("#later"));
      });

      it("goes on from the control the dialog returns it to, where that closes too", async () => {
        await startInDialog(`<details open data-reset-attr="open"><summary id="next">More</summary>
          <button id="opener">Edit</button></details>`);
        const dialog = application.getControllerForElementAndIdentifier(
          query("#part"),
          "stimeo--dialog",
        ) as DialogController;
        dialog.close();
        query("#opener").focus();
        dialog.open();

        sweep();

        expect(document.activeElement).toBe(query("#next"));
      });

      it("stays in the part that a listener of the dialog keeps", async () => {
        await startInDialog();
        onClose(() => query("#part").removeAttribute("data-reset-hidden"));

        sweep();

        expect(query("#part").hidden).toBe(false);
        expect(document.activeElement).toBe(query("#held"));
      });

      it("changes nothing once a listener of the dialog turns the controller off", async () => {
        await startInDialog(`<details open data-reset-attr="open"><summary>More</summary></details>
          <p class="is-new" data-reset-class="is-new"></p>`);
        onClose(() => application.unload("stimeo--reset-on-restore"));

        sweep();

        expect(query("#part").hidden).toBe(false);
        expect(query("details").hasAttribute("open")).toBe(true);
        expect(query("p").className).toBe("is-new");
      });
    });

    it("hides and removes nothing once a listener of the move turns the controller off", async () => {
      await startWithFocus(`<div data-reset-hidden><button id="held">Held</button></div>
        <p data-reset-remove>Gone</p>`);
      query("#later").addEventListener("focus", () => {
        application.unload("stimeo--reset-on-restore");
      });
      const seen = countResets();
      const notice = query("[data-reset-hidden]");

      sweep();

      expect([notice.hidden, document.querySelectorAll("p").length]).toEqual([false, 1]);
      expect(seen.count).toBe(0);
    });
  });

  describe("a change the browser reports for a field it puts back", () => {
    const FORM = `<form data-reset-form><input id="i" value="saved"><input id="other"></form>`;
    const field = () => query<HTMLInputElement>("#i");
    /** Has `target` report a change, as the browser does once the focus leaves an edited field. */
    const report = (target: Element, trusted = true): void => {
      const event = new Event("change", { bubbles: true });
      Object.defineProperty(event, "isTrusted", { value: trusted });
      target.dispatchEvent(event);
    };
    const focus = (target: Element = field()) =>
      target.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    /** Types as a browser has it: the field gets its text between the two events. */
    const type = (text: string, target: HTMLInputElement | HTMLTextAreaElement = field()) => {
      target.dispatchEvent(new InputEvent("beforeinput", { bubbles: true }));
      target.value = text;
      target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    };
    /** Clears the field as the button of a search field does. */
    const clear = (): void => {
      field().value = "";
      field().dispatchEvent(new Event("input", { bubbles: true }));
    };
    /** A sweep that leaves the field as it is: its form is not one to reset at the time. */
    const sweepPast = (): void => {
      const text = field().value;
      query("form").removeAttribute("data-reset-form");
      sweep();
      query("form").setAttribute("data-reset-form", "");
      expect(field().value).toBe(text);
    };
    /** The texts that the page has been told of, from now on. */
    const heard = (): string[] => {
      const texts: string[] = [];
      root().addEventListener("change", (event) => {
        texts.push((event.target as HTMLInputElement).value);
      });
      return texts;
    };

    const HELD: Readonly<Record<string, () => void>> = {
      "its edit is undone": () => {
        type("saved 1");
        type("saved 12");
        sweep();
      },
      "its edit is undone twice over": () => {
        type("saved 1");
        sweep();
        sweep();
      },
      "a sweep that leaves the edit alone comes before": () => {
        type("saved 1");
        sweepPast();
        sweep();
      },
      "a sweep that leaves a later edit alone comes before the user takes that back": () => {
        type("saved 1");
        sweep();
        type("saved 2");
        sweepPast();
        type("saved");
      },
      "it is typed in and typed back before": () => {
        type("saved 1");
        type("saved");
        sweep();
      },
      "it is typed in and typed back afterwards": () => {
        type("saved 1");
        sweep();
        type("saved 2");
        type("saved");
      },
      "a script had it report the same text": () => {
        type("saved 1");
        sweep();
        report(field(), false);
      },
      "another field has reported since": () => {
        type("saved 1");
        report(query("#other"));
        type("saved 12");
        sweep();
      },
      "a component formats the text as it is typed": () => {
        field().addEventListener("input", () => {
          field().value = field().value.toUpperCase();
        });
        type("saved 1");
        type("SAVED 12");
        sweep();
      },
    };

    for (const [name, act] of Object.entries(HELD)) {
      it(`does not reach the page where ${name}`, async () => {
        await start(FORM);
        focus();
        act();
        const texts = heard();
        report(field());

        expect(texts).toEqual([]);
      });
    }

    it("does not reach the page where the field is put back on its own", async () => {
      await start(`<input id="i" data-reset-value value="saved">`);
      focus();
      type("saved 1");
      sweep();
      const texts = heard();
      report(field());

      expect(texts).toEqual([]);
    });

    it("does not reach the page for a field that `form` ties to the form from outside", async () => {
      await start(`<form id="far" data-reset-form></form>`);
      root().insertAdjacentHTML("afterend", `<input id="i" form="far" value="saved">`);
      focus();
      type("saved 1");
      sweep();
      const texts: string[] = [];
      field().addEventListener("change", () => texts.push(field().value));
      report(field());

      expect(texts).toEqual([]);
    });

    for (const [name, page] of Object.entries({ document, window })) {
      it(`does not reach a listener that the page has on the ${name}`, async () => {
        await start(FORM);
        const texts: string[] = [];
        const listener = (event: Event) => texts.push((event.target as HTMLInputElement).value);
        page.addEventListener("change", listener, { capture: true });
        focus();
        type("saved 1");
        sweep();
        report(field());
        page.removeEventListener("change", listener, { capture: true });

        expect(texts).toEqual([]);
      });
    }

    const TOLD: Readonly<Record<string, readonly [() => void, string]>> = {
      "the page last heard of another text": [
        () => {
          type("saved 1");
          report(field());
          type("saved 12");
          sweep();
        },
        "saved",
      ],
      "the page last heard of another text from a script": [
        () => {
          type("saved 1");
          field().value = "drafted";
          report(field(), false);
          sweep();
        },
        "saved",
      ],
      "a script has set another text before the user typed": [
        () => {
          field().value = "drafted";
          type("drafted 1");
          sweep();
        },
        "saved",
      ],
      "the field was cleared with no text typed, and then typed in": [
        () => {
          type("drafted");
          report(field());
          field().value = "saved";
          type("saved 1");
          sweep();
        },
        "saved",
      ],
      "no sweep has put it back, but the user has": [
        () => {
          type("saved 1");
          sweepPast();
          type("saved");
        },
        "saved",
      ],
      "the user types again what a sweep has taken back": [
        () => {
          type("found");
          report(field());
          sweep();
          type("found");
        },
        "found",
      ],
      "a later sweep leaves what the user typed again": [
        () => {
          type("found");
          report(field());
          sweep();
          type("found");
          field().defaultValue = "found";
          sweep();
        },
        "found",
      ],
      "a later sweep has put back another text": [
        () => {
          type("saved 1");
          sweep();
          type("saved 2");
          field().defaultValue = "served";
          sweep();
          type("saved");
        },
        "saved",
      ],
      "a script has set another text since the sweep, and the user typed it back": [
        () => {
          type("saved 1");
          sweep();
          field().value = "drafted";
          type("saved");
        },
        "saved",
      ],
      "a script has set another text, and another field was typed in by a script": [
        () => {
          type("saved 1");
          sweep();
          field().value = "drafted";
          query("#other").dispatchEvent(
            new InputEvent("input", { bubbles: true, inputType: "insertText" }),
          );
          type("saved");
        },
        "saved",
      ],
      "the button of a search field cleared what a script had set": [
        () => {
          field().value = "";
          focus();
          type("s");
          field().defaultValue = "";
          sweep();
          field().value = "drafted";
          clear();
        },
        "",
      ],
      "a script has reported what the user typed": [
        () => {
          type("saved 1");
          report(field(), false);
          sweep();
        },
        "saved",
      ],
      "a script has set another text after the user typed": [
        () => {
          type("saved 1");
          field().value = "drafted";
          sweep();
        },
        "saved",
      ],
      "nothing was typed": [
        () => {
          field().value = "drafted";
          sweep();
        },
        "saved",
      ],
      "it is typed in again": [
        () => {
          type("saved 1");
          sweep();
          type("saved 2");
        },
        "saved 2",
      ],
      "it was typed in since a report that was held back": [
        () => {
          type("saved 1");
          sweep();
          report(field());
          field().value = "drafted";
          type("drafted 1");
          field().value = "saved";
        },
        "saved",
      ],
      "no sweep has run since": [
        () => {
          type("saved 1");
          type("saved");
        },
        "saved",
      ],
      "the focus came to it again": [
        () => {
          type("saved 1");
          sweep();
          focus();
        },
        "saved",
      ],
      "the controller is off by then": [
        () => {
          type("saved 1");
          sweep();
          controller().disconnect();
        },
        "saved",
      ],
      "the controller has connected again": [
        () => {
          type("saved 1");
          sweep();
          controller().disconnect();
          controller().connect();
        },
        "saved",
      ],
    };

    for (const [name, [act, text]] of Object.entries(TOLD)) {
      it(`reaches the page where ${name}`, async () => {
        await start(FORM);
        focus();
        act();
        const texts = heard();
        report(field());

        expect(texts).toEqual([text]);
      });
    }

    for (const type of ["checkbox", "range"]) {
      it(`reaches the page for a ${type} set back by hand, which keeps its input to itself`, async () => {
        await start(`${FORM}<form data-reset-form><input id="b" type="${type}" value="5"></form>`);
        const control = query<HTMLInputElement>("#b");
        control.addEventListener("input", (event) => event.stopPropagation());
        focus(control);
        query("#other").dispatchEvent(new InputEvent("beforeinput", { bubbles: true }));
        sweep();
        control.dispatchEvent(new Event("input", { bubbles: true }));
        const texts = heard();
        report(control);

        expect(texts).toEqual(["5"]);
      });
    }

    it("is no longer listened for once the controller is off", async () => {
      const listeners = recordListeners();
      await start(FORM);
      const before = listeners.live(window).length;
      controller().disconnect();

      expect([before, listeners.live(window)]).toEqual([4, []]);
    });

    it("reaches the page for a text of several lines", async () => {
      await start(`<form data-reset-form><textarea id="t">saved</textarea></form>`);
      const area = query<HTMLTextAreaElement>("#t");
      focus(area);
      type("saved 1", area);
      sweep();
      const texts = heard();
      report(area);

      expect(texts).toEqual(["saved"]);
    });

    it("reaches the page for the field the focus went to", async () => {
      await start(FORM);
      focus();
      type("saved 1");
      sweep();
      focus(query("#other"));
      const texts = heard();
      report(query("#other"));

      expect(texts).toEqual([""]);
    });
  });

  it("has no machine-detectable a11y violations", async () => {
    await start(`<details data-reset-attr="open"><summary>More</summary><p>Body</p></details>`);
    await expectNoA11yViolations(document.body);
  });
});
