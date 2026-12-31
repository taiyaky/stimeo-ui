import { Application, type Controller } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerStimeo } from "../src/index";
import { byId, query } from "./helpers/dom";
import { expectModal, expectPageOperable, gone, OUTSIDE } from "./helpers/modal_places";
import { separateCopy } from "./helpers/separate_copy";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/*
 * What each modal does when the place that holds it goes: it closes on its own terms, names
 * the place as the reason, and leaves no trace of having been asked for once the place has
 * gone. The place here is the content of a Collapsible; every other place is covered by the
 * table of `modal_places.test.ts`.
 */

let application: Application;

const control = (id: string, identifier: string): Controller & Record<string, () => unknown> => {
  const found = application.getControllerForElementAndIdentifier(byId(id), `stimeo--${identifier}`);
  if (!found) throw new Error(`No ${identifier} on #${id}`);
  return found as Controller & Record<string, () => unknown>;
};

const at = (identifier: string, target: string): string =>
  `data-stimeo--${identifier}-target="${target}"`;

const place = (inside: string): string => `
  <div id="root" data-controller="stimeo--collapsible">
    <button type="button" id="toggle" aria-expanded="true"
            ${at("collapsible", "trigger")}>Toggle</button>
    <div id="place" data-state="open" ${at("collapsible", "content")}>${inside}</div>
  </div>`;

const togglePlace = (): unknown => control("root", "collapsible").toggle?.();

const dialog = (name: string, inside = "", attributes = ""): string => `
  <div id="${name}" data-controller="stimeo--dialog" ${attributes}>
    <button type="button" id="${name}-opener">Open ${name}</button>
    <div id="${name}-modal" role="dialog" aria-modal="true" aria-label="${name}"
         ${at("dialog", "dialog")} hidden>
      <button type="button" id="${name}-ok">OK</button>${inside}
    </div>
  </div>`;

const openDialog = (name: string): void => {
  byId(`${name}-opener`).focus();
  control(name, "dialog").open?.();
};

interface Content {
  html: string;
  open: () => unknown;
  /** The report of the close, with its detail; none for a modal that reports none. */
  reports: [type: string, detail: unknown][];
}

const CONTENTS: Record<string, Content> = {
  "alert-dialog": {
    html: `
      <div id="inner" data-controller="stimeo--alert-dialog">
        <div id="modal" role="alertdialog" aria-modal="true" aria-label="Sure?"
             ${at("alert-dialog", "dialog")} hidden><button type="button">OK</button></div>
      </div>`,
    open: () => control("inner", "alert-dialog").open?.(),
    reports: [["inner:cancel", { reason: "container" }]],
  },
  "command-palette": {
    html: `
      <div id="inner" data-controller="stimeo--command-palette">
        <div id="modal" role="dialog" aria-modal="true" aria-label="Commands"
             ${at("command-palette", "dialog")} hidden>
          <input aria-label="Command" ${at("command-palette", "input")}></div>
      </div>`,
    open: () => control("inner", "command-palette").open?.(),
    reports: [],
  },
  confirm: {
    html: `
      <div id="inner" data-controller="stimeo--confirm">
        <button type="button" id="ask" data-stimeo--confirm-message-param="Delete it?"
                data-action="ask->stimeo--confirm#request">Delete</button>
        <div id="modal" role="alertdialog" aria-modal="true" aria-label="Sure?"
             ${at("confirm", "dialog")} hidden><button type="button">OK</button></div>
      </div>`,
    open: () => byId("ask").dispatchEvent(new CustomEvent("ask", { cancelable: true })),
    reports: [["inner:resolve", { confirmed: false }]],
  },
  dialog: {
    html: `
      <div id="inner" data-controller="stimeo--dialog">
        <div id="modal" role="dialog" aria-modal="true" aria-label="Inner"
             ${at("dialog", "dialog")} hidden><button type="button">OK</button></div>
      </div>`,
    open: () => control("inner", "dialog").open?.(),
    reports: [["inner:close", { reason: "container" }]],
  },
  drawer: {
    html: `
      <div id="inner" data-controller="stimeo--drawer">
        <div id="modal" role="dialog" aria-modal="true" aria-label="Inner"
             ${at("drawer", "panel")} hidden><button type="button">OK</button></div>
      </div>`,
    open: () => control("inner", "drawer").open?.(),
    reports: [["inner:close", { reason: "container" }]],
  },
  sidebar: {
    html: `
      <div id="inner" data-controller="stimeo--sidebar">
        <div id="modal" ${at("sidebar", "panel")}><button type="button">OK</button></div>
      </div>`,
    open: () => control("inner", "sidebar").open?.(),
    reports: [["inner:close", { reason: "container", mode: "overlay" }]],
  },
};

/** The focus scope isolates the page and locks no scroll, so it has assertions of its own. */
const SCOPE = `
  <div id="inner" data-controller="stimeo--focus" data-stimeo--focus-inert-value="true">
    <button type="button">Inside</button>
  </div>`;

const mount = async (html: string): Promise<void> => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  document.body.innerHTML = `${html}${OUTSIDE}`;
  application = Application.start();
  registerStimeo(application);
  await tick();
};

/** What was reported, as `<id of the element>:<event>` and its detail. */
type Report = [type: string, detail: unknown];

/**
 * Records every report made on `root` or inside it, in the order of the dispatches; `shown` gets
 * whether the place was on screen for each report of a modal inside it.
 */
const record = (root: HTMLElement, shown: boolean[] = []): Report[] => {
  const heard: Report[] = [];
  const names = ["activate", "cancel", "close", "confirm", "deactivate", "open", "resolve"];
  const element = byId("place");
  for (const identifier of [
    "alert-dialog",
    "collapsible",
    "confirm",
    "dialog",
    "drawer",
    "focus",
    "sidebar",
  ]) {
    for (const name of names) {
      root.addEventListener(
        `stimeo--${identifier}:${name}`,
        (event) => {
          const { target, detail } = event as CustomEvent;
          const { id } = target as Element;
          heard.push([`${id}:${name}`, detail]);
          if (id !== "root") shown.push(!gone(element));
        },
        { capture: true },
      );
    }
  }
  return heard;
};

afterEach(() => {
  disconnectAndStopApplication(application);
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a modal whose place goes", () => {
  it.each(Object.entries(CONTENTS))(
    "closes on its own terms and names the place: %s",
    async (_, content) => {
      await mount(place(content.html));
      content.open();
      expectModal();
      const shown: boolean[] = [];
      const heard = record(byId("inner"), shown);

      togglePlace();

      expect(heard).toEqual(content.reports);
      expect(shown).toEqual(content.reports.map(() => true));
      expect(byId("modal").hidden).toBe(true);
      expectPageOperable();
    },
  );

  it.each<[string, string, string]>([
    ["alert-dialog", "cancel", "inner:cancel"],
    ["alert-dialog", "confirm", "inner:confirm"],
    ["confirm", "cancel", "inner:resolve"],
    ["confirm", "confirm", "inner:resolve"],
    ["dialog", "close", "inner:close"],
    ["drawer", "close", "inner:close"],
    ["sidebar", "close", "inner:close"],
    ["focus", "deactivate", "inner:deactivate"],
  ])(
    "reports once, and hands focus on, when its own report takes the place away: %s#%s",
    async (identifier, action, report) => {
      await mount(place(CONTENTS[identifier]?.html ?? SCOPE));
      if (identifier === "focus") control("inner", "focus").activate?.();
      else CONTENTS[identifier]?.open();
      byId("inner").querySelector("button")?.focus();
      const heard = record(byId("inner"));
      const type = `stimeo--${identifier}:${report.split(":")[1]}`;
      byId("inner").addEventListener(type, togglePlace, { once: true });

      control("inner", identifier)[action]?.();

      expect(heard.map(([name]) => name)).toEqual([report]);
      expect(gone(byId("place"))).toBe(true);
      if (identifier !== "focus") expect(byId("modal").hidden).toBe(true);
      expectPageOperable();
      expect(document.activeElement).toBe(byId("toggle"));
    },
  );

  it("releases a focus scope the way its own action does", async () => {
    await mount(place(SCOPE));
    control("inner", "focus").activate?.();
    expect(byId("outside").closest("[inert]")).not.toBeNull();
    const heard = record(byId("inner"));

    togglePlace();

    expect(heard).toEqual([["inner:deactivate", {}]]);
    expect(byId("inner").getAttribute("data-stimeo--focus-trap-value")).toBe("false");
    expect(byId("inner").hasAttribute("data-focus-trapped")).toBe(false);
    expectPageOperable();
  });

  it("settles the confirmation it was asked for as cancelled", async () => {
    await mount(place(CONTENTS.confirm?.html ?? ""));
    const turbo = { config: { forms: {} as { confirm?: (message: string) => Promise<boolean> } } };
    vi.stubGlobal("Turbo", turbo);
    disconnectAndStopApplication(application);
    application = Application.start();
    registerStimeo(application);
    await tick();
    const answer = turbo.config.forms.confirm?.("Sure?");
    expectModal();

    togglePlace();

    await expect(answer).resolves.toBe(false);
  });
});

describe("a modal asked for in a place that has gone", () => {
  it.each(Object.entries<Content | null>({ ...CONTENTS, focus: null }))(
    "changes nothing and says nothing: %s",
    async (_, content) => {
      const confirm = vi.fn(() => false);
      vi.stubGlobal("confirm", confirm);
      await mount(place(content?.html ?? SCOPE));
      togglePlace();
      const heard = record(byId("inner"));
      const writes = new MutationObserver(() => {});
      writes.observe(byId("inner"), { subtree: true, attributes: true, childList: true });

      if (content) content.open();
      else control("inner", "focus").activate?.();

      expect(writes.takeRecords()).toEqual([]);
      expect(heard).toEqual([]);
      expectPageOperable();
    },
  );

  it("asks with the browser's own prompt instead of a confirm dialog", async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    const turbo = { config: { forms: {} as { confirm?: (message: string) => Promise<boolean> } } };
    vi.stubGlobal("Turbo", turbo);
    await mount(place(CONTENTS.confirm?.html ?? ""));
    togglePlace();

    await expect(turbo.config.forms.confirm?.("Delete it?")).resolves.toBe(true);
    expect(confirm).toHaveBeenCalledExactlyOnceWith("Delete it?");
  });

  it.each([
    [
      "command-palette",
      "open",
      CONTENTS["command-palette"]?.html.replace(
        'data-controller="stimeo--command-palette"',
        '$& data-stimeo--command-palette-open-value="true"',
      ),
    ],
    [
      "drawer",
      "open",
      CONTENTS.drawer?.html.replace(
        'data-controller="stimeo--drawer"',
        '$& data-stimeo--drawer-open-value="true"',
      ),
    ],
    [
      "focus",
      "trap",
      SCOPE.replace('data-controller="stimeo--focus"', '$& data-stimeo--focus-trap-value="true"'),
    ],
  ])("starts closed when its Value asks for it there: %s", async (identifier, value, html) => {
    await mount(`<div id="place" hidden>${html}</div>`);

    expect(byId("inner").getAttribute(`data-stimeo--${identifier}-${value}-value`)).toBe("false");
    expect(byId("inner").hasAttribute("data-focus-trapped")).toBe(false);
    if (identifier !== "focus") expect(byId("modal").hidden).toBe(true);
    expectPageOperable();
  });

  it.each(["command-palette", "drawer", "sidebar"])(
    "comes back closed when it is moved there while open: %s",
    async (name) => {
      const content = CONTENTS[name] as Content;
      await mount(`<div id="place">${content.html}</div><div id="away" hidden></div>`);
      content.open();
      expectModal();
      const heard = record(byId("inner"));

      byId("away").append(byId("inner"));
      await tick();

      expect(heard).toEqual([]);
      expect(byId("modal").hidden).toBe(true);
      expectPageOperable();
    },
  );
});

describe("several modals and one place", () => {
  it("closes from the innermost out, and the place last", async () => {
    await mount(place(dialog("first", dialog("second"))));
    openDialog("first");
    openDialog("second");
    const heard = record(byId("root"));

    togglePlace();

    expect(heard.map(([type]) => type)).toEqual(["second:close", "first:close", "root:close"]);
    expectPageOperable();
    expect(document.activeElement).toBe(byId("toggle"));
  });

  it("leaves a modal opened over it from elsewhere on the page alone", async () => {
    await mount(place(dialog("inner")) + dialog("other"));
    openDialog("inner");
    openDialog("other");

    togglePlace();

    expect(byId("inner-modal").hidden).toBe(true);
    expectModal(byId("other-modal"));
    expect(document.activeElement).toBe(byId("other-ok"));
  });

  it("closes only what was open when the place started to go", async () => {
    await mount(place(dialog("inner")) + dialog("other"));
    openDialog("inner");
    const heard = record(byId("root"));
    byId("inner").addEventListener("stimeo--dialog:close", () => {
      control("inner", "dialog").open?.();
      openDialog("other");
    });

    togglePlace();

    expect(heard.map(([type]) => type)).toEqual(["inner:close", "root:close"]);
    expect(byId("inner-modal").hidden).toBe(true);
    expectModal(byId("other-modal"));
  });

  it("skips a modal that closed while an inner one was closing", async () => {
    await mount(place(dialog("first", dialog("second"))));
    openDialog("first");
    openDialog("second");
    const reasons: unknown[] = [];
    byId("first").addEventListener("stimeo--dialog:close", (event) => {
      reasons.push((event as CustomEvent).detail.reason);
      if (event.target === byId("second")) control("first", "dialog").close?.();
    });

    togglePlace();

    expect(reasons).toEqual(["container", "api"]);
    expectPageOperable();
  });

  it("closes a modal that a listener of its own opening hid the place of", async () => {
    await mount(place(dialog("inner")));
    const heard = record(byId("root"));
    byId("inner").addEventListener("stimeo--dialog:open", () => togglePlace(), { once: true });

    openDialog("inner");

    expect(heard).toEqual([
      ["inner:open", { reason: "api" }],
      ["root:close", { reason: "api" }],
      ["inner:close", { reason: "container" }],
    ]);
    expect(byId("inner-modal").hidden).toBe(true);
    expectPageOperable();
  });

  it("reaches a modal another file of the library opened, inside a shadow root", async () => {
    const { DialogController } = await separateCopy(
      () => import("../src/controllers/dialog_controller"),
    );
    await mount(place('<div id="host"></div>'));
    const shadow = byId("host").attachShadow({ mode: "open" });
    shadow.innerHTML = dialog("inner");
    const root = query("#inner", shadow);
    const other = Application.start(root);
    other.register("stimeo--dialog", DialogController);
    await tick();
    const inner = other.getControllerForElementAndIdentifier(
      root,
      "stimeo--dialog",
    ) as InstanceType<typeof DialogController>;
    const modal = query("#inner-modal", shadow);
    inner.open();
    expectModal(modal);

    togglePlace();
    expect(modal.hidden).toBe(true);
    expectPageOperable();

    inner.open();
    expect(modal.hidden).toBe(true);
    expectPageOperable();
    disconnectAndStopApplication(other);
  });
});
