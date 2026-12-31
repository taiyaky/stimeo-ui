import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it } from "vitest";
import { registerStimeo } from "../src/index";
import { byId, query } from "./helpers/dom";
import { HANDED_ON_FOCUS, type HandedOnFocus, pageOf } from "./helpers/handed_on_focus";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/*
 * A component that hides, disables or removes the control that has focus moves the focus on
 * first, to what takes its place or to the control nearest to it.
 */

let application: Application;
let watching: AbortController;

/** Takes the control of a case away. */
const leave = async (shown: HandedOnFocus, held: HTMLElement): Promise<void> => {
  (shown.leave ?? (() => held.click()))();
  await tick();
};

/** Shows a case, puts focus on the control that goes, and notes where focus is sent from it. */
const start = async (shown: HandedOnFocus): Promise<{ held: HTMLElement; moves: string[] }> => {
  document.body.innerHTML = pageOf(shown);
  application = Application.start();
  registerStimeo(application);
  await tick();
  shown.show?.();
  await tick();
  const held = query(shown.held ?? "#held");
  held.focus();
  expect(document.activeElement).toBe(held);

  const moves: string[] = [];
  watching = new AbortController();
  const isGone = () => !held.isConnected || held.closest("[hidden]") !== null;
  const note = () => moves.push(isGone() ? "after" : "before");
  document.addEventListener("focusin", note, { signal: watching.signal });
  return { held, moves };
};

afterEach(() => {
  watching.abort();
  disconnectAndStopApplication(application);
  document.body.innerHTML = "";
});

describe("the focus of a control that goes", () => {
  it.each(Object.entries(HANDED_ON_FOCUS))("is handed on first: %s", async (_, shown) => {
    const { held, moves } = await start(shown);

    await leave(shown, held);

    expect(document.activeElement).toBe(query(shown.next));
    // The add button of a full list takes focus only once the row is gone.
    expect(moves).toEqual([shown.next === "#add" ? "after" : "before"]);
  });

  it.each(Object.entries(HANDED_ON_FOCUS).filter(([, shown]) => shown.leave))(
    "stays where the user has it: %s",
    async (_, shown) => {
      const { held, moves } = await start(shown);
      byId("before").focus();
      moves.length = 0;

      await leave(shown, held);

      expect(held.isConnected).toBe(true);
      expect(document.activeElement).toBe(byId("before"));
      expect(moves).toEqual([]);
    },
  );
});

/** A nested form of two rows, the first with a dialog in it. */
const rows = (more: string) => `
  <div id="root" data-controller="stimeo--nested-form" ${more}>
    <div data-stimeo--nested-form-target="list">
      <fieldset data-controller="stimeo--dialog">
        <button type="button" id="open" data-action="stimeo--dialog#open">Open</button>
        <div role="dialog" aria-modal="true" aria-label="Row" hidden
          data-stimeo--dialog-target="dialog"><button type="button" id="close">Close</button></div>
        <button type="button" id="remove" data-stimeo--nested-form-target="remove">Remove</button>
      </fieldset>
      <fieldset><button type="button" id="second">Second</button></fieldset>
    </div>
    <button type="button" id="add" data-stimeo--nested-form-target="add">Add</button>
    <template data-stimeo--nested-form-target="template"><fieldset></fieldset></template>
  </div>`;
const inDialog = { show: () => byId("open").click(), held: "#close", next: "#close" };

describe("the focus of a control that stays", () => {
  it("is kept on the add button that the page disabled and a nested form enables again", async () => {
    const html = rows('data-stimeo--nested-form-max-value="3"');
    const { held, moves } = await start({ html, held: "#add", next: "#add" });
    (held as HTMLButtonElement).disabled = true;

    byId("root").setAttribute("data-stimeo--nested-form-max-value", "4");
    await tick();

    expect((held as HTMLButtonElement).disabled).toBe(false);
    expect(moves).toEqual([]);
    expect(document.activeElement).toBe(held);
  });

  it("is left in the overlay of a frame that does not restore focus", async () => {
    const shown = HANDED_ON_FOCUS[
      "frame-loading, the overlay with a button that gives the load up"
    ] as HandedOnFocus;
    const html = shown.html.replace(
      'id="frame"',
      '$& data-stimeo--frame-loading-restore-focus-value="false"',
    );
    const { held, moves } = await start({ ...shown, html });

    await leave(shown, held);

    expect(held.closest("[hidden]")).not.toBeNull();
    expect(moves).toEqual([]);
  });

  it("is kept in the dialog of a row that a nested form has to keep", async () => {
    const { held, moves } = await start({
      ...inDialog,
      html: rows('data-stimeo--nested-form-min-value="2"'),
    });

    byId("remove").click();

    expect(query("[role='dialog']").hidden).toBe(false);
    expect(moves).toEqual([]);
    expect(document.activeElement).toBe(held);
  });
});

describe("a listener of the focus that is handed on", () => {
  /** Runs `act` once as the focus leaves the control of a case, and reports `types`. */
  const during = async (name: string, act: (held: HTMLElement) => void, types: string[]) => {
    const shown = HANDED_ON_FOCUS[name] as HandedOnFocus;
    const { held } = await start(shown);
    const heard: string[] = [];
    const { signal } = watching;
    for (const type of types) document.addEventListener(type, () => heard.push(type), { signal });
    // happy-dom keeps a `once` listener until it has returned, so a move that `act` makes runs it again.
    let hasActed = false;
    const once = () => {
      if (hasActed) return;
      hasActed = true;
      act(held);
    };
    document.addEventListener("focusin", once, { signal });
    await leave(shown, held);
    return heard;
  };

  it.each([
    ["nested-form, a row", "fieldset", "stimeo--nested-form:remove"],
    ["file-dropzone, a file", "li", "stimeo--file-dropzone:change"],
    ["tags-input, a chip", "li", "stimeo--tags-input:change"],
    ["multi-select, a chip", "li", "stimeo--multi-select:change"],
  ])("can take the part away itself, which goes once: %s", async (name, part, type) => {
    const parts = () => document.querySelectorAll(part).length;
    let before = 0;
    const heard = await during(
      name,
      (held) => {
        before = parts();
        held.click();
      },
      [type],
    );

    expect(heard).toEqual([type]);
    expect(parts()).toBe(before - 1);
  });

  it("can take another row away, which leaves the last rows a form has to keep", async () => {
    const heard = await during("nested-form, a row", () => {
      byId("root").setAttribute("data-stimeo--nested-form-min-value", "2");
      byId("first").click();
    }, ["stimeo--nested-form:remove"]);

    expect(heard).toHaveLength(1);
    expect([...document.querySelectorAll("fieldset")].map((row) => row.textContent)).toEqual([
      "held",
      "third",
    ]);
  });

  it("can have taken the row away as its dialog closed, which leaves focus on the next row", async () => {
    await start({ ...inDialog, html: rows("") });
    const heard: string[] = [];
    const listen = (type: string, listener: () => void) =>
      document.addEventListener(type, listener, { signal: watching.signal });
    listen("stimeo--dialog:close", () => byId("remove").closest("fieldset")?.remove());
    listen("stimeo--nested-form:remove", () => heard.push("remove"));

    byId("remove").click();

    expect(document.activeElement).toBe(byId("second"));
    expect(heard).toEqual([]);
  });

  it("can take a chip away and select its option again, which stays selected", async () => {
    const option = () => query("[role='option'][data-value='held']");
    await during(
      "multi-select, a chip",
      (held) => {
        held.click();
        option().click();
      },
      [],
    );

    expect(option().getAttribute("aria-selected")).toBe("true");
  });

  it("can start the next load of a spinner, which goes on showing", async () => {
    const heard = await during(
      "spinner, the indicator with a button that stops the load",
      () => byId("root").dispatchEvent(new CustomEvent("load")),
      ["stimeo--spinner:hide"],
    );

    const indicator = query("[data-stimeo--spinner-target='indicator']");
    expect([indicator.hidden, byId("root").dataset.state]).toEqual([false, "loading"]);
    expect(heard).toEqual([]);

    byId("held").click();

    expect([indicator.hidden, byId("root").dataset.state]).toEqual([true, "idle"]);
    expect(heard).toEqual(["stimeo--spinner:hide"]);
  });

  const givenUp = "frame-loading, the overlay with a button that gives the load up";
  const overlay = () => query("[data-stimeo--frame-loading-target='overlay']");

  it("can start the next request of a frame, which goes on loading", async () => {
    const heard = await during(
      givenUp,
      () =>
        byId("frame").dispatchEvent(new CustomEvent("turbo:before-fetch-request", { detail: {} })),
      ["stimeo--frame-loading:start", "stimeo--frame-loading:end"],
    );

    expect(overlay().hidden).toBe(false);
    expect(byId("frame").getAttribute("aria-busy")).toBe("true");
    expect(byId("content").closest("[inert]")).not.toBeNull();
    expect(heard).toEqual([]);

    byId("frame").dispatchEvent(new CustomEvent("turbo:fetch-request-error", { bubbles: true }));

    expect(overlay().hidden).toBe(true);
    expect(heard).toEqual(["stimeo--frame-loading:end"]);
  });

  it("can end the load of a frame itself, which is told once", async () => {
    const heard = await during(
      givenUp,
      () =>
        byId("frame").dispatchEvent(
          new CustomEvent("turbo:fetch-request-error", { bubbles: true }),
        ),
      ["stimeo--frame-loading:end"],
    );

    expect(overlay().hidden).toBe(true);
    expect(byId("frame").hasAttribute("aria-busy")).toBe(false);
    expect(heard).toEqual(["stimeo--frame-loading:end"]);
  });

  it("can change the filter, whose last evaluation stands", async () => {
    const heard = await during("filter, an item before another that goes too", () => {
      const control = byId("control");
      control.setAttribute("aria-pressed", "false");
      control.parentElement?.dispatchEvent(new CustomEvent("apply"));
    }, ["stimeo--filter:change"]);

    expect([...document.querySelectorAll("p")].map((item) => item.hidden)).toEqual([
      false,
      false,
      false,
    ]);
    expect(heard).toEqual([]);
  });
});
