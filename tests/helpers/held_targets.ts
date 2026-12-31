import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HeldTarget } from "../../src/utils/held_target";
import { disconnectAndStopApplication } from "./stimulus";
import { shownAlone } from "./target_gap";
import { tick } from "./timing";

/** One {@link HeldTarget} a controller built, with the target it follows. */
export interface BuiltHeldTarget {
  readonly host: object;
  readonly name: string;
  readonly held: HeldTarget;
}

/**
 * Checks, for every target a controller holds, that its callbacks keep it held.
 *
 * A callback that is missing, or that does nothing with the target, leaves the component without
 * the element until an action looks for it, and that action finds nothing when the target
 * attribute is away just then. The component shows no sign of it until then, so each target is
 * asked here rather than through what the component does with it.
 *
 * @param built - Every instance the controllers built, which the suite records by standing in
 *   for the constructor.
 * @param surrounding - The identifier of an element the controllers look for around their own.
 */
export function describeHeldTargets(
  controllers: Readonly<Record<string, ControllerConstructor>>,
  built: BuiltHeldTarget[],
  surrounding = "",
): void {
  let application: Application | null = null;

  const teardown = () => {
    if (application) disconnectAndStopApplication(application);
    application = null;
    document.body.innerHTML = "";
    built.length = 0;
    vi.restoreAllMocks();
  };
  afterEach(teardown);

  /** An element for the target `name`: an input takes a value, a text and children alike. */
  const element = (identifier: string, name: string) => {
    const created = document.createElement(/template$/i.test(name) ? "template" : "input");
    created.setAttribute(`data-${identifier}-target`, name);
    return created;
  };
  /** Whether `name` counts only inside the controller's dialog, when it has one. */
  const isDialogPart = (identifier: string, name: string) =>
    name !== "dialog" &&
    (Reflect.get(controllers[identifier] as object, "targets") ?? []).includes("dialog");
  /** The controller's own element, and the place in it for the targets. */
  const page = (identifier: string, name: string) => {
    const root = document.createElement("div");
    const place = document.createElement("div");
    if (isDialogPart(identifier, name)) place.setAttribute(`data-${identifier}-target`, "dialog");
    root.append(place);
    return { root, place };
  };
  /** Connects the controller on `root` and returns what it holds for `name`. */
  const connect = async (identifier: string, name: string, root: HTMLElement) => {
    root.setAttribute("data-controller", identifier);
    const around = document.createElement("div");
    if (surrounding) around.setAttribute("data-controller", surrounding);
    around.append(root);
    document.body.append(around);
    application = Application.start();
    application.register(identifier, controllers[identifier] as ControllerConstructor);
    await tick();
    const host = application.getControllerForElementAndIdentifier(root, identifier);
    return built.find((one) => one.host === host && one.name === name)?.held as HeldTarget;
  };

  /** What an action finds for the target while `present` has lost its attribute. */
  const found = (identifier: string, held: HeldTarget, present: HTMLElement) => {
    const token = `data-${identifier}-target`;
    const value = present.getAttribute(token) as string;
    const { host, name } = built.find((one) => one.held === held) as BuiltHeldTarget;
    present.removeAttribute(token);
    expect(Reflect.get(host, `${name}Targets`)).not.toContain(present);
    const resolved = held.resolve();
    present.setAttribute(token, value);
    return resolved;
  };

  /** Every target the controllers hold, read off one instance of each. */
  const cases = Object.entries(controllers).flatMap(([identifier, controller]) => {
    built.length = 0;
    const root = document.createElement("div");
    const scope = { element: root, identifier, containsElement: () => true };
    Reflect.construct(controller, [{ scope, identifier, element: root }]);
    return built.map(({ name }) => [identifier, name] as const);
  });
  built.length = 0;

  it("finds the targets the controllers hold", () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  describe.each(cases)("%s: %s", (identifier, name) => {
    it("holds one that arrives after connect", async () => {
      const { root, place } = page(identifier, name);
      const held = await connect(identifier, name, root);
      const late = element(identifier, name);

      place.append(late);
      await tick();

      expect(found(identifier, held, late)).toBe(late);
    });

    it("holds the one that stays once the one ahead of it left", async () => {
      const { root, place } = page(identifier, name);
      const [first, ahead] = [element(identifier, name), element(identifier, name)];
      place.append(first);
      const held = await connect(identifier, name, root);
      place.prepend(ahead);
      await tick();

      ahead.removeAttribute(`data-${identifier}-target`);
      await tick();

      expect(found(identifier, held, first)).toBe(first);
    });

    it("writes nothing on one that arrives behind another one", async () => {
      const { root, place } = page(identifier, name);
      place.append(element(identifier, name));
      await connect(identifier, name, root);
      const behind = element(identifier, name);
      const authored = shownAlone(behind);

      place.append(behind);
      await tick();

      expect(shownAlone(behind)).toEqual(authored);
    });

    it("lets go of the controller's own element once the identifier is gone", async () => {
      const root = element(identifier, name);
      if (isDialogPart(identifier, name)) {
        root.setAttribute(`data-${identifier}-target`, `dialog ${name}`);
      }
      const held = await connect(identifier, name, root);
      expect(held.current).toBe(root);
      // A pass that schedules itself for ever would hang the page, and the suite with it.
      let passes = 0;
      const schedule = globalThis.queueMicrotask;
      vi.spyOn(globalThis, "queueMicrotask").mockImplementation((pass) => {
        passes += 1;
        if (passes <= 100) schedule(pass);
      });

      root.removeAttribute("data-controller");
      await tick();

      expect(passes).toBeLessThan(100);
      expect(held.resolve()).toBeNull();
    });
  });
}
