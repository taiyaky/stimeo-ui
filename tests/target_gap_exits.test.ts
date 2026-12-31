import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollapsibleController } from "../src/controllers/collapsible_controller";
import { DialogController } from "../src/controllers/dialog_controller";
import { FlashController } from "../src/controllers/flash_controller";
import { FrameLoadingController } from "../src/controllers/frame_loading_controller";
import { ToastController } from "../src/controllers/toast_controller";
import { isLeaving } from "../src/utils/retreat_focus";
import { byId } from "./helpers/dom";
import { host } from "./helpers/former_first";
import {
  askToOpen,
  expectModal,
  expectPageOperable,
  INNER_DIALOG,
  OUTSIDE,
  recordDialog,
} from "./helpers/modal_places";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { type Actions, describeTargetGap, withoutAttribute } from "./helpers/target_gap";
import { flushMicrotasks } from "./helpers/timing";

/*
 * A target attribute that is away for part of one task, in the components that take content
 * away by degrees: what leaves the page stays rendered while its exit transition runs, and a
 * frame that loads keeps its old content under a cover until the new one is there.
 */

const LEAVES_SLOWLY = 'style="transition-property: opacity; transition-duration: 200ms"';

/** Whether the collapsible of the running case is open; its one action toggles. */
let shown = false;
const turn = (state: boolean) => (controller: Actions) => {
  if (shown === state) return;
  shown = state;
  controller.toggle?.();
};
const closedFirst = () => {
  shown = false;
};

const collapsible = (trigger: string, content: string) =>
  host(
    "collapsible",
    `<button id="${trigger}" data-stimeo--collapsible-target="trigger">
       <span data-stimeo--collapsible-target="collapsedLabel">Show</span>
       <span data-stimeo--collapsible-target="expandedLabel" hidden>Hide</span>
     </button>
     <div id="${content}" data-stimeo--collapsible-target="content"><button id="inside">In</button></div>`,
  );

const frame = (skeleton: string, overlay: string, content: string) =>
  host(
    "frame-loading",
    `<div id="${skeleton}" data-stimeo--frame-loading-target="skeleton" hidden></div>
     <div id="${overlay}" data-stimeo--frame-loading-target="overlay" hidden></div>
     <div id="${content}" data-stimeo--frame-loading-target="content"><button id="inside">In</button></div>`,
  );
const turbo = (type: string) => () =>
  void document
    .querySelector("[data-controller]")
    ?.dispatchEvent(new CustomEvent(`turbo:${type}`, { bubbles: true }));

const collapsibleCase = {
  identifier: "stimeo--collapsible",
  controller: CollapsibleController,
  setup: closedFirst,
  open: turn(true),
  close: turn(false),
};
const frameCase = {
  identifier: "stimeo--frame-loading",
  controller: FrameLoadingController,
  open: turbo("before-fetch-request"),
  close: turbo("frame-load"),
};

describeTargetGap([
  [
    "collapsible: content",
    {
      ...collapsibleCase,
      markup: collapsible("trigger", "held"),
      target: "content",
      attributes: ["data-state", "hidden", "inert"],
    },
  ],
  [
    "collapsible: content, with no trigger",
    {
      ...collapsibleCase,
      markup: host(
        "collapsible",
        `<div id="held" data-stimeo--collapsible-target="content">More</div>`,
      ),
      target: "content",
      attributes: ["data-state", "hidden", "inert"],
    },
  ],
  [
    "collapsible: trigger",
    {
      ...collapsibleCase,
      markup: collapsible("held", "content"),
      target: "trigger",
      attributes: ["aria-expanded"],
      former: "same",
    },
  ],
  [
    "frame-loading: skeleton",
    {
      ...frameCase,
      markup: frame("held", "overlay", "content"),
      target: "skeleton",
      attributes: ["hidden"],
    },
  ],
  [
    "frame-loading: overlay",
    {
      ...frameCase,
      markup: frame("skeleton", "held", "content"),
      target: "overlay",
      attributes: ["hidden"],
    },
  ],
  [
    "frame-loading: content",
    {
      ...frameCase,
      markup: frame("skeleton", "overlay", "held"),
      target: "content",
      attributes: ["inert"],
    },
  ],
]);

/** A target that is read when something happens, and the element it was read from. */
interface ReadCase {
  identifier: string;
  controller: ControllerConstructor;
  target: string;
  /** The component around `targets`, which stand in the place the target has. */
  page: (targets: string) => string;
  /** One element of the target, known by `id`. */
  one: (id: string) => string;
  /** Brings the component to where the target is read next. */
  prepare?: (controller: Actions) => unknown;
  /** Has the target read, and names the element that was, or anything else for none. */
  use: (controller: Actions) => string | undefined;
}

const targetOf = (identifier: string, name: string) =>
  `data-stimeo--${identifier}-target="${name}"`;

const flashFallback: ReadCase = {
  identifier: "stimeo--flash",
  controller: FlashController,
  target: "fallback",
  page: (targets) =>
    host(
      "flash",
      `${targets}<div ${targetOf("flash", "region")}>
         <div id="message" ${targetOf("flash", "message")}><button id="close">x</button></div>
       </div>`,
      'data-stimeo--flash-duration-value="0"',
    ),
  one: (id) => `<button id="${id}" ${targetOf("flash", "fallback")}>Back</button>`,
  use: (controller) => {
    byId("close").focus();
    controller.dismiss?.(byId("message"));
    return document.activeElement?.id;
  },
};

const toastPage = (before: string, template: string) =>
  host(
    "toast",
    `${before}<div role="region" aria-label="Notifications">
       <ol id="list" ${targetOf("toast", "list")}></ol></div>${template}`,
    'data-stimeo--toast-duration-value="0"',
  );
const toastTemplate = (id: string) => `
  <template id="${id}" ${targetOf("toast", "template")}>
    <li data-from="${id}" ${targetOf("toast", "item")}>
      <span role="status" data-toast-slot="message"></span><button id="close">x</button></li>
  </template>`;
const showToast = (controller: Actions) =>
  controller.show?.(new CustomEvent("show", { detail: { message: "Saved" } }));

const frameTarget = (name: string, used: (element: HTMLElement) => boolean): ReadCase => ({
  identifier: "stimeo--frame-loading",
  controller: FrameLoadingController,
  target: name,
  page: (targets) => host("frame-loading", targets),
  one: (id) =>
    `<div id="${id}" ${targetOf("frame-loading", name)} ${name === "content" ? "" : "hidden"}></div>`,
  use: () => {
    turbo("before-fetch-request")();
    return Array.from(document.querySelectorAll<HTMLElement>("[data-controller] > div"))
      .filter(used)
      .map((element) => element.id)
      .join(" ");
  },
});

const READS: Record<string, ReadCase> = {
  "flash: fallback": flashFallback,
  "toast: fallback": {
    ...flashFallback,
    identifier: "stimeo--toast",
    controller: ToastController,
    page: (targets) => toastPage(targets, toastTemplate("template")),
    one: (id) => `<button id="${id}" ${targetOf("toast", "fallback")}>Back</button>`,
    prepare: showToast,
    use: (controller) => {
      byId("close").focus();
      controller.dismiss?.(byId("list").firstElementChild);
      return document.activeElement?.id;
    },
  },
  "toast: template": {
    ...flashFallback,
    identifier: "stimeo--toast",
    controller: ToastController,
    target: "template",
    page: (targets) => toastPage("", targets),
    one: toastTemplate,
    use: (controller) => {
      showToast(controller);
      return byId("list").querySelector<HTMLElement>("li")?.dataset.from;
    },
  },
  "frame-loading: skeleton": frameTarget("skeleton", (element) => !element.hidden),
  "frame-loading: overlay": frameTarget("overlay", (element) => !element.hidden),
  "frame-loading: content": frameTarget("content", (element) => element.hasAttribute("inert")),
};

/** One page with one component, on a mocked clock. */
let application: Application;

const mount = async (
  html: string,
  controllers: Record<string, ControllerConstructor>,
): Promise<Actions> => {
  document.body.innerHTML = `${html}${OUTSIDE}`;
  application = Application.start();
  for (const [identifier, controller] of Object.entries(controllers)) {
    application.register(identifier, controller);
  }
  await vi.advanceTimersByTimeAsync(0);
  const [identifier] = Object.keys(controllers) as [string];
  const element = document.querySelector<HTMLElement>(`[data-controller="${identifier}"]`);
  return application.getControllerForElementAndIdentifier(
    element as HTMLElement,
    identifier,
  ) as unknown as Actions;
};

/** Reports of `type`, in order. */
const record = (...types: string[]): string[] => {
  const heard: string[] = [];
  for (const type of types) document.addEventListener(type, () => heard.push(type), listening());
  return heard;
};
let lifetime = new AbortController();
const listening = () => ({ signal: lifetime.signal });

const settle = () => vi.advanceTimersByTimeAsync(300);

describe("a target that is briefly not one while something is on its way out", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    disconnectAndStopApplication(application);
    lifetime.abort();
    lifetime = new AbortController();
    document.body.innerHTML = "";
    document.body.removeAttribute("style");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe.each(Object.entries(READS))("read when it is needed: %s", (_, read) => {
    const attribute = `data-${read.identifier}-target`;
    const start = async (...ids: string[]) => {
      const controller = await mount(read.page(ids.map(read.one).join("")), {
        [read.identifier]: read.controller,
      });
      await read.prepare?.(controller);
      return controller;
    };
    const passed = () => vi.advanceTimersByTimeAsync(0);

    it("comes from the one that has only just taken its place", async () => {
      const controller = await start("first");
      byId("first").insertAdjacentHTML("afterend", read.one("second"));
      byId("first").remove();
      expect(read.use(controller)).toBe("second");
    });

    it("comes from one that arrived later, while that is away", async () => {
      const controller = await start("first");
      const place = document.createComment("place");
      byId("first").replaceWith(place);
      await passed();
      const holder = document.createElement("div");
      holder.innerHTML = read.one("second");
      place.replaceWith(...holder.children);
      await passed();
      let used: unknown;
      withoutAttribute(byId("second"), attribute, () => {
        used = read.use(controller);
      });
      expect(used).toBe("second");
    });

    it("comes from the one that stayed when the first left, while that is away", async () => {
      const controller = await start("first", "second");
      byId("first").remove();
      await passed();
      let used: unknown;
      withoutAttribute(byId("second"), attribute, () => {
        used = read.use(controller);
      });
      expect(used).toBe("second");
    });

    it("comes from none that stopped being one", async () => {
      const controller = await start("first");
      byId("first").removeAttribute(attribute);
      await passed();
      expect(read.use(controller)).not.toBe("first");
    });

    it("comes from none that stopped being one while the controller was away", async () => {
      const controller = await start("first");
      const element = document.querySelector("[data-controller]") as HTMLElement;
      const [first, next] = [byId("first"), element.nextSibling];
      element.remove();
      await passed();
      first.removeAttribute(attribute);
      document.body.insertBefore(element, next);
      await passed();
      expect(read.use(controller)).not.toBe("first");
    });
  });

  describe("collapsible", () => {
    const TARGET = "data-stimeo--collapsible-target";
    const OPEN = `
      <div data-controller="stimeo--collapsible">
        <button id="trigger" aria-expanded="true" ${TARGET}="trigger">Details</button>
        <div id="content" data-state="open" ${TARGET}="content" ${LEAVES_SLOWLY}>
          <button id="inside">Inside</button><div id="place">${INNER_DIALOG}</div>
        </div>
      </div>`;
    const mountOpen = () =>
      mount(OPEN, {
        "stimeo--collapsible": CollapsibleController,
        "stimeo--dialog": DialogController,
      });
    const looks = () => {
      const content = byId("content");
      return [
        content.getAttribute("data-state"),
        content.hasAttribute("inert") ? "inert" : "live",
        content.hidden ? "hidden" : "shown",
        isLeaving(byId("inside")) ? "leaving" : "staying",
      ].join(" ");
    };

    it.each(["content", "trigger"])(
      "runs the exit to its end when its %s is away for the close",
      async (target) => {
        const controller = await mountOpen();
        const heard = record("stimeo--collapsible:close");
        byId("inside").focus();

        withoutAttribute(byId(target), TARGET, () => controller.toggle?.());

        expect(looks()).toBe("closed inert shown leaving");
        expect(document.activeElement).toBe(byId("trigger"));
        await vi.advanceTimersByTimeAsync(0);
        expect(looks()).toBe("closed inert shown leaving");
        await settle();
        expect(looks()).toBe("closed live hidden staying");
        expect(heard).toEqual(["stimeo--collapsible:close"]);
      },
    );

    it.each(["content", "trigger"])(
      "keeps the exit running while its %s is away in the middle of it",
      async (target) => {
        const controller = await mountOpen();
        controller.toggle?.();
        await vi.advanceTimersByTimeAsync(100);

        withoutAttribute(byId(target), TARGET, () => {});
        await vi.advanceTimersByTimeAsync(0);

        expect(looks()).toBe("closed inert shown leaving");
        await settle();
        expect(looks()).toBe("closed live hidden staying");
      },
    );

    it.each(["content", "trigger"])(
      "gives the content back when its %s is away for a reopening",
      async (target) => {
        const controller = await mountOpen();
        controller.toggle?.();
        await vi.advanceTimersByTimeAsync(100);

        withoutAttribute(byId(target), TARGET, () => controller.toggle?.());

        expect(looks()).toBe("open live shown staying");
        await settle();
        expect(looks()).toBe("open live shown staying");
      },
    );

    it("closes the modal inside while its content is away, and opens none in the exit", async () => {
      const controller = await mountOpen();
      askToOpen();
      expectModal();
      const reports = recordDialog();

      withoutAttribute(byId("content"), TARGET, () => {
        controller.toggle?.();
        askToOpen();
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(reports.map(({ type, reason }) => [type, reason])).toEqual([["close", "container"]]);
      expect(byId("modal").hidden).toBe(true);
      expectPageOperable();
      expect(document.activeElement).toBe(byId("trigger"));
    });

    it("hides at once what was closing when it moves within the widget", async () => {
      const controller = await mountOpen();
      controller.toggle?.();
      await vi.advanceTimersByTimeAsync(100);
      expect(looks()).toBe("closed inert shown leaving");

      byId("trigger").before(byId("content"));
      await vi.advanceTimersByTimeAsync(0);

      expect(looks()).toBe("closed live hidden staying");
    });

    it("keeps the exit running when an earlier content behind it leaves", async () => {
      const controller = await mountOpen();
      const former = document.createElement("div");
      former.id = "former";
      former.setAttribute(TARGET, "content");
      // The first content of the two for a while, and behind the other one after that.
      byId("content").before(former);
      await vi.advanceTimersByTimeAsync(0);
      byId("content").after(former);
      await vi.advanceTimersByTimeAsync(0);
      controller.toggle?.();
      expect(looks()).toBe("closed inert shown leaving");

      former.remove();
      await vi.advanceTimersByTimeAsync(0);

      expect(looks()).toBe("closed inert shown leaving");
      await settle();
      expect(looks()).toBe("closed live hidden staying");
    });

    it("hides nothing that stopped being its content while it was closing", async () => {
      const controller = await mount(OPEN.replace('data-state="open"', 'data-state="closed"'), {
        "stimeo--collapsible": CollapsibleController,
      });
      controller.toggle?.();
      expect(looks()).toBe("closed inert shown leaving");

      byId("content").removeAttribute(TARGET);
      await vi.advanceTimersByTimeAsync(0);
      expect(looks()).toBe("closed live shown staying");
      await settle();
      expect(looks()).toBe("closed live shown staying");
    });

    it("hides at once what was closing when another content takes its place", async () => {
      const controller = await mountOpen();
      controller.toggle?.();
      const next = document.createElement("div");
      next.setAttribute(TARGET, "content");
      withoutAttribute(byId("content"), TARGET, () => {
        byId("content").before(next);
        controller.toggle?.();
      });

      expect(looks()).toBe("closed live hidden staying");
      expect(next.getAttribute("data-state")).toBe("open");
      await settle();
      expect(looks()).toBe("closed live hidden staying");
      expect(next.hidden).toBe(false);
    });
  });

  describe("flash", () => {
    const TARGET = "data-stimeo--flash-target";
    const STACK = `
      <div data-controller="stimeo--flash" data-stimeo--flash-duration-value="1000">
        <button id="fallback" ${TARGET}="fallback">Back</button>
        <div id="region" ${TARGET}="region">
          <div id="first" ${TARGET}="message" ${LEAVES_SLOWLY}><button id="close">x</button></div>
          <div id="second" ${TARGET}="message" ${LEAVES_SLOWLY}><button>x</button></div>
        </div>
      </div>
      <button id="after">After</button>`;
    const mountStack = () => mount(STACK, { "stimeo--flash": FlashController });

    it("dismisses a message while the region is away", async () => {
      const controller = await mountStack();
      const heard = record("stimeo--flash:dismiss");
      const first = byId("first");
      byId("close").focus();

      withoutAttribute(byId("region"), TARGET, () => controller.dismiss?.(first));

      expect(first.getAttribute("data-flash-state")).toBe("leaving");
      expect(first.hasAttribute("inert")).toBe(true);
      expect(document.activeElement).toBe(byId("fallback"));
      await settle();
      expect(first.isConnected).toBe(false);
      expect(byId("second").getAttribute("data-flash-state")).toBe("visible");
      expect(heard).toEqual(["stimeo--flash:dismiss"]);
    });

    it("keeps the exits and the timers of its messages while the region is away", async () => {
      const controller = await mountStack();
      const heard = record("stimeo--flash:dismiss", "stimeo--flash:show");
      const [first, second] = [byId("first"), byId("second")];
      controller.dismiss?.(first);
      await vi.advanceTimersByTimeAsync(100);

      withoutAttribute(byId("region"), TARGET, () => {});
      await vi.advanceTimersByTimeAsync(0);

      expect(first.hasAttribute("inert")).toBe(true);
      await settle();
      expect(first.isConnected).toBe(false);
      expect(heard).toEqual(["stimeo--flash:dismiss"]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(second.isConnected).toBe(false);
      expect(heard).toEqual(["stimeo--flash:dismiss", "stimeo--flash:dismiss"]);
    });

    it("moves focus to the fallback while that is away", async () => {
      const controller = await mountStack();
      byId("close").focus();
      withoutAttribute(byId("fallback"), TARGET, () => controller.dismiss?.(byId("first")));
      expect(document.activeElement).toBe(byId("fallback"));
    });

    it("leaves the messages of a region that is one no more alone", async () => {
      const controller = await mountStack();
      const region = byId("region");
      region.removeAttribute(TARGET);
      await vi.advanceTimersByTimeAsync(0);

      controller.dismiss?.(byId("first"));
      await vi.advanceTimersByTimeAsync(2000);

      expect(byId("first").hasAttribute("inert")).toBe(false);
      expect(region.children).toHaveLength(2);
    });

    it("leaves a region alone that stopped being one while the controller was away", async () => {
      const controller = await mountStack();
      const [element, region] = [byId("region").parentElement as HTMLElement, byId("region")];
      element.remove();
      await vi.advanceTimersByTimeAsync(0);
      region.removeAttribute(TARGET);
      document.body.prepend(element);
      await vi.advanceTimersByTimeAsync(0);

      controller.dismiss?.(byId("first"));
      await vi.advanceTimersByTimeAsync(2000);

      expect(region.children).toHaveLength(2);
    });

    it("follows the region that stands first once the task is over", async () => {
      const controller = await mountStack();
      const next = document.createElement("div");
      next.id = "next";
      next.setAttribute(TARGET, "region");
      next.innerHTML = `<div id="third" ${TARGET}="message">Third</div>`;

      withoutAttribute(byId("region"), TARGET, () => byId("region").before(next));
      controller.dismiss?.(byId("first"));
      await vi.advanceTimersByTimeAsync(0);

      expect(byId("third").getAttribute("data-flash-state")).toBe("visible");
      expect(byId("first").getAttribute("data-flash-state")).toBe("visible");
    });
  });

  describe("toast", () => {
    const TARGET = "data-stimeo--toast-target";
    const list = (id: string) =>
      `<div role="region" aria-label="${id}"><ol id="${id}" ${TARGET}="list"></ol></div>`;
    const page = (lists: string) => `
      <div data-controller="stimeo--toast" data-stimeo--toast-duration-value="1000"
           data-stimeo--toast-max-value="2">
        <button id="fallback" ${TARGET}="fallback">Back</button>
        ${lists}
        <template id="template" ${TARGET}="template">
          <li ${TARGET}="item" ${LEAVES_SLOWLY}>
            <span role="status" data-toast-slot="message"></span>
            <button type="button" data-toast-dismiss>Dismiss</button>
          </li>
        </template>
      </div>
      <button id="after">After</button>`;
    const mountToasts = (lists = list("list")) =>
      mount(page(lists), { "stimeo--toast": ToastController });
    const show = (controller: Actions, message: string) =>
      controller.show?.(new CustomEvent("show", { detail: { message, type: "alert" } }));
    const texts = (id = "list") =>
      Array.from(byId(id).children, (item) => item.querySelector("span")?.textContent);
    const toast = (id = "list") => byId(id).lastElementChild as HTMLElement;

    it("shows a toast while the list is away", async () => {
      const controller = await mountToasts();
      withoutAttribute(byId("list"), TARGET, () => show(controller, "Saved"));
      expect(texts()).toEqual(["Saved"]);
      await vi.advanceTimersByTimeAsync(20);
      expect(toast().dataset.state).toBe("visible");
      await vi.advanceTimersByTimeAsync(1300);
      expect(texts()).toEqual([]);
    });

    it("shows a toast while the template is away", async () => {
      const controller = await mountToasts();
      withoutAttribute(byId("template"), TARGET, () => show(controller, "Saved"));
      expect(texts()).toEqual(["Saved"]);
    });

    it("dismisses a toast while the list is away", async () => {
      const controller = await mountToasts();
      const heard = record("stimeo--toast:dismiss");
      show(controller, "Saved");
      await vi.advanceTimersByTimeAsync(20);
      const item = toast();
      item.querySelector("button")?.focus();

      withoutAttribute(byId("list"), TARGET, () => controller.dismiss?.(item));

      expect(item.dataset.state).toBe("leaving");
      expect(item.hasAttribute("inert")).toBe(true);
      expect(document.activeElement).toBe(byId("fallback"));
      await settle();
      expect(item.isConnected).toBe(false);
      expect(heard).toEqual(["stimeo--toast:dismiss"]);
    });

    it("dismisses the toast whose button is pressed while the list is away", async () => {
      const controller = await mountToasts();
      show(controller, "Saved");
      await vi.advanceTimersByTimeAsync(20);
      const item = toast();
      withoutAttribute(byId("list"), TARGET, () => item.querySelector("button")?.click());
      expect(item.dataset.state).toBe("leaving");
    });

    it("moves focus to the fallback while that is away", async () => {
      const controller = await mountToasts();
      show(controller, "Saved");
      await vi.advanceTimersByTimeAsync(20);
      toast().querySelector("button")?.focus();
      withoutAttribute(byId("fallback"), TARGET, () => controller.dismiss?.(toast()));
      expect(document.activeElement).toBe(byId("fallback"));
    });

    it("holds the timer of a toast the pointer enters while the list is away", async () => {
      const controller = await mountToasts();
      show(controller, "Saved");
      await vi.advanceTimersByTimeAsync(20);
      const item = toast();
      withoutAttribute(byId("list"), TARGET, () => controller.pause?.(item));
      expect(item.dataset.paused).toBe("true");
      await vi.advanceTimersByTimeAsync(3000);
      expect(item.isConnected).toBe(true);
    });

    it("applies the limit while the list is away", async () => {
      const controller = await mountToasts();
      for (const text of ["One", "Two"]) show(controller, text);
      await vi.advanceTimersByTimeAsync(20);
      const [first] = byId("list").children as unknown as [HTMLElement];
      (controller as unknown as { maxValue: number }).maxValue = 1;
      withoutAttribute(byId("list"), TARGET, () => controller.enforceMaxLimit?.());
      expect(first.dataset.state).toBe("leaving");
    });

    it("keeps the exits and the timers of its toasts while the list is away", async () => {
      const controller = await mountToasts();
      const heard = record("stimeo--toast:dismiss");
      for (const text of ["One", "Two"]) show(controller, text);
      await vi.advanceTimersByTimeAsync(20);
      const [first, second] = byId("list").children as unknown as [HTMLElement, HTMLElement];
      controller.dismiss?.(first);
      await vi.advanceTimersByTimeAsync(100);

      withoutAttribute(byId("list"), TARGET, () => {});
      await vi.advanceTimersByTimeAsync(0);

      expect(first.hasAttribute("inert")).toBe(true);
      await settle();
      expect(texts()).toEqual(["Two"]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(second.isConnected).toBe(false);
      expect(heard).toEqual(["stimeo--toast:dismiss", "stimeo--toast:dismiss"]);
    });

    it("adds to the list it follows, not to the one behind that stands first meanwhile", async () => {
      const controller = await mountToasts(list("list") + list("behind"));
      expect(byId("behind").hasAttribute("inert")).toBe(true);
      withoutAttribute(byId("list"), TARGET, () => show(controller, "Saved"));
      expect([texts("list"), texts("behind")]).toEqual([["Saved"], []]);
      await vi.advanceTimersByTimeAsync(20);
      expect(toast().dataset.state).toBe("visible");
      expect(byId("list").hasAttribute("inert")).toBe(false);
    });

    it("adds to a list put ahead of the one it follows, whether that one is away or not", async () => {
      for (const away of [false, true]) {
        const controller = await mountToasts();
        const next = document.createElement("ol");
        next.id = "next";
        next.setAttribute(TARGET, "list");
        const act = () => {
          byId("list").before(next);
          show(controller, "Saved");
        };
        if (away) withoutAttribute(byId("list"), TARGET, act);
        else act();
        expect([texts("next"), texts("list")]).toEqual([["Saved"], []]);
        await vi.advanceTimersByTimeAsync(20);
        expect(toast("next").dataset.state).toBe("visible");
        disconnectAndStopApplication(application);
      }
    });

    it("adds to the list that took the place of the one it followed", async () => {
      const controller = await mountToasts();
      const next = document.createElement("ol");
      next.id = "next";
      next.setAttribute(TARGET, "list");
      byId("list").replaceWith(next);
      show(controller, "Saved");
      expect(texts("next")).toEqual(["Saved"]);
    });

    it("shows nothing once the list is one no more", async () => {
      const controller = await mountToasts();
      byId("list").removeAttribute(TARGET);
      await vi.advanceTimersByTimeAsync(0);
      show(controller, "Saved");
      expect(texts()).toEqual([]);
    });
  });

  describe("frame-loading", () => {
    const TARGET = "data-stimeo--frame-loading-target";
    const FRAME = `
      <div id="frame" data-controller="stimeo--frame-loading">
        <div id="skeleton" ${TARGET}="skeleton" hidden></div>
        <div id="overlay" ${TARGET}="overlay" hidden></div>
        <div id="content" ${TARGET}="content"><button id="inside">Inside</button></div>
      </div>`;
    const looks = () =>
      [
        byId("skeleton").hidden ? "no skeleton" : "skeleton",
        byId("overlay").hidden ? "no overlay" : "overlay",
        byId("content").hasAttribute("inert") ? "inert" : "live",
      ].join(", ");
    const LOADING = "skeleton, overlay, inert";
    const IDLE = "no skeleton, no overlay, live";
    /** Takes the token off every target of the frame for the length of `act`. */
    const withoutTargets = (act: () => void) =>
      ["skeleton", "overlay", "content"].reduceRight(
        (inner, id) => () => withoutAttribute(byId(id), TARGET, inner),
        act,
      )();

    it("holds focus back, and gives it again, over a load that starts and ends in a gap", async () => {
      await mount(FRAME, { "stimeo--frame-loading": FrameLoadingController });
      byId("inside").focus();
      expect(looks()).toBe(IDLE);

      withoutTargets(turbo("before-fetch-request"));
      expect(looks()).toBe(LOADING);
      expect(document.activeElement).toBe(document.body);
      await flushMicrotasks();
      expect(looks()).toBe(LOADING);

      withoutTargets(turbo("frame-load"));
      expect(looks()).toBe(IDLE);
      expect(document.activeElement).toBe(byId("inside"));
    });

    it("keeps the load when its targets are away in the middle of it", async () => {
      await mount(FRAME, { "stimeo--frame-loading": FrameLoadingController });
      turbo("before-fetch-request")();
      withoutTargets(() => {});
      await flushMicrotasks();
      expect(looks()).toBe(LOADING);
    });
  });
});
