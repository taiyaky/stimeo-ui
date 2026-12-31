import { isDeepStrictEqual } from "node:util";
import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { byId } from "./dom";
import { host } from "./former_first";
import { press } from "./keyboard";
import { disconnectAndStopApplication } from "./stimulus";
import { tick } from "./timing";

/** A controller seen as the actions a case runs on it. */
export type Actions = Record<string, (event?: unknown) => unknown>;

/**
 * A component whose state moves while one of its targets is briefly not one.
 *
 * Stimulus reads a target attribute when the mutation is delivered, so an attribute that left
 * and came back within one task reports neither a departure nor an arrival. Whatever the
 * component does in between has to reach the element all the same: no later callback makes up
 * for it.
 */
export interface TargetGapCase {
  readonly identifier: string;
  readonly controller: ControllerConstructor;
  /** The markup; the element that loses its target token carries `id="held"`. */
  readonly markup: string;
  readonly target: string;
  /** Moves the component to its open state. */
  readonly open: (controller: Actions) => void;
  /** Moves the component to its closed state. */
  readonly close: (controller: Actions) => void;
  /** Prepares what the component needs before it connects. */
  readonly setup?: () => void;
  /** The controllers the component works with, by identifier. */
  readonly companions?: Readonly<Record<string, ControllerConstructor>>;
  /** What the component writes on the target: attributes, and properties as `.files.length`. */
  readonly attributes: readonly string[];
  /**
   * What the target shows once another element has taken its place: `closed`, the default, the
   * `same` state as the one in front, as each trigger of one panel does, what it showed
   * `before`, as a field that describes its own value does, what its `authored` markup says, or
   * something of its `own`, as an element whose text is the state does.
   */
  readonly former?: "closed" | "same" | "before" | "authored" | "own";
  /**
   * Whether the target keeps the last thing written on it once it has left, as a text or a
   * form value does. One that does not gets what its author wrote back.
   */
  readonly kept?: boolean;
  /**
   * Whether the target carries the state itself, as an input carries its number: an action
   * that found another target first moved that one, and left this one as it was.
   */
  readonly carries?: boolean;
  /**
   * Whether the component goes on without the target once it has left, as it does on a page
   * that never had it.
   */
  readonly optional?: boolean;
  /**
   * Whether the component writes on its own element while it has no target, which takes the
   * place of everything in it.
   */
  readonly ownElement?: boolean;
  /** The action that writes none of `attributes`, when only the other one does. */
  readonly idle?: "open" | "close";
  /**
   * The ones of `attributes` that go with the focus the action gives, which stays with the
   * element the action found and does not follow the state onto another one.
   */
  readonly focused?: readonly string[];
}

/** The attributes of the target `name`, which carries `id="held"` when it is the one followed. */
export type Part = (name: string, id?: string) => string;
/** What a case follows on one target of a component. */
export type GapStates = Omit<TargetGapCase, "identifier" | "controller" | "markup" | "target">;

/** Cases of one component: the markup of its targets, and what each of them follows. */
export const gapCases = (
  id: string,
  controller: ControllerConstructor,
  markup: (part: Part) => string,
  attrs: string,
  targets: Readonly<Record<string, GapStates>>,
): [string, TargetGapCase][] =>
  Object.entries(targets).map(([label, item]) => {
    const target = label.split(",")[0] as string;
    const part: Part = (name, own = name) =>
      `id="${name === target ? "held" : own}" data-stimeo--${id}-target="${name}"`;
    return [
      `${id}: ${label}`,
      {
        identifier: `stimeo--${id}`,
        controller,
        markup: host(id, markup(part), attrs),
        target,
        ...item,
      },
    ];
  });

/** A form value or a text that every element held shows, and that stays on one that leaves. */
export const mirrored = (
  property: string,
  open: GapStates["open"],
  close: GapStates["close"],
): GapStates => ({
  open,
  close,
  attributes: [property],
  former: "same",
  kept: true,
});
/** A target the component only reads, and works without once it has left. */
export const read = (open: GapStates["open"], close: GapStates["close"]): GapStates => ({
  open,
  close,
  attributes: [],
  optional: true,
});

/** The hidden fields of a set, which only the container in use submits. */
export const submitted = (open: GapStates["open"], close: GapStates["close"]): GapStates => ({
  open,
  close,
  attributes: [".childElementCount"],
  kept: true,
});

/** The first `name` target of `stimeo--<id>`, or the followed one while its token is away. */
export const firstTarget = <T extends HTMLElement = HTMLInputElement>(id: string, name: string) =>
  document.querySelector<T>(`[data-stimeo--${id}-target="${name}"]`) ?? (byId("held") as T);
/** Clicks the element with `id`. */
export const clicks = (id: string) => () => void byId(id).click();
/** Presses `key` on the element with `id`. */
export const keys = (key: string, id: string) => () => void press(byId(id), key);
/** Types `value` into the `name` input a component works with. */
export const types = (id: string, name: string, value: string) => () => {
  const input = firstTarget(id, name);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
/** Presses the pointer at `x` on the element with `id`, and lets it go. */
export const points = (id: string, x: number) => () => {
  const at = { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: x, clientY: x };
  byId(id).dispatchEvent(new PointerEvent("pointerdown", at));
  document.dispatchEvent(new PointerEvent("pointerup", at));
};
/** Lays every element out as a box of 100 by 100. */
export const laysOut = () =>
  void vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 100, 100));

/** The markup of a modal whose box is the target `box` and whose focus goes to `focus`. */
export const modal =
  (box: string, role: string, focus = "") =>
  (part: Part) =>
    `
  <button ${part("trigger")} type="button">Open</button>
  <div ${part(box, "box")} role="${role}" aria-label="Edit" hidden>
    <button id="first" type="button">Delete</button>
    ${focus && `<button ${part(focus)} type="button">Keep</button>`}
  </div>`;
/** The markup of a slider's thumb. */
export const thumb = (part: Part, name: string, label: string) =>
  `<div ${part(name)} role="slider" tabindex="0" aria-label="${label}"></div>`;
/** The markup of a month: six weeks of days, each a `target` that runs `action`. */
export const days = (id: string, target: string, action: string) =>
  Array.from(
    { length: 6 },
    (_, row) =>
      `<div role="row">${Array.from(
        { length: 7 },
        (_, column) =>
          `<button type="button" role="gridcell" id="d${row * 7 + column}"
                   data-stimeo--${id}-target="${target}"
                   data-action="click->stimeo--${id}#${action}"></button>`,
      ).join("")}</div>`,
  ).join("");

/** The state of the page that a component's action moves, one line per element. */
const facts = () => {
  // The ids the library makes count on from one page to the next, so each goes by its place here.
  const made: string[] = [];
  const placed = (id: string) => {
    if (!made.includes(id)) made.push(id);
    return `made-${made.indexOf(id)}`;
  };
  const lines = Array.from(document.body.querySelectorAll("*"), (element) => {
    const attributes = element
      .getAttributeNames()
      .sort()
      .map((name) => `${name}=${JSON.stringify(element.getAttribute(name))}`);
    const content =
      element instanceof HTMLInputElement
        ? [element.value, element.checked, element.indeterminate, element.files?.length]
        : element.textContent;
    const line = `${element.localName} ${attributes.join(" ")} ${JSON.stringify(content)}`;
    return line.replace(/\bstimeo--[a-z-]+-\d+\b/g, placed);
  });
  return {
    lines,
    overflow: document.body.style.overflow,
    focus: document.activeElement?.id ?? "",
  };
};

/**
 * What `element` shows by itself. A modal and a list in use make what is outside them `inert`,
 * and what is in it can be targets of their own, neither of which says anything about it.
 */
export const shownAlone = (element: HTMLElement) => ({
  attributes: Object.fromEntries(
    element
      .getAttributeNames()
      .filter((name) => !/(^|-)inert(-|$)/.test(name))
      .map((name) => [name, element.getAttribute(name)]),
  ),
  value: Reflect.get(element, "value"),
  content: element.childElementCount > 0 ? "elements" : element.textContent,
});

/** The page as {@link facts} reads it, without `held` and what is in it. */
const factsBeside = (held: HTMLElement) => {
  const inside = [held, ...held.querySelectorAll("*")];
  const all = Array.from(document.body.querySelectorAll("*"));
  const { lines, ...rest } = facts();
  return { ...rest, lines: lines.filter((_, index) => !inside.includes(all[index] as Element)) };
};

/** Records every event dispatched on an element of the page while `act` runs, by type and id. */
const heardDuring = async (act: () => Promise<void>): Promise<string[]> => {
  const heard: string[] = [];
  const { dispatchEvent } = EventTarget.prototype;
  const spy = vi.spyOn(EventTarget.prototype, "dispatchEvent").mockImplementation(function (
    this: EventTarget,
    event,
  ) {
    if (this instanceof Element) heard.push(`${event.type}@${this.id}`);
    return dispatchEvent.call(this, event);
  });
  await act();
  spy.mockRestore();
  return heard;
};

/** Takes the attribute `name` off `element` for the length of `act`, within one task. */
export const withoutAttribute = (element: Element, name: string, act: () => void): void => {
  const value = element.getAttribute(name) as string;
  element.removeAttribute(name);
  act();
  element.setAttribute(name, value);
};

/**
 * Runs every case with its target's token away for the length of one action, and expects the
 * page to read as it does when the token never left.
 */
export function describeTargetGap(cases: readonly (readonly [string, TargetGapCase])[]): void {
  describe("a target that is briefly not one", () => {
    let application: Application | null = null;

    const teardown = () => {
      if (application) disconnectAndStopApplication(application);
      application = null;
      document.body.innerHTML = "";
      document.body.removeAttribute("style");
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      vi.useRealTimers();
    };
    afterEach(teardown);

    const mount = async (item: TargetGapCase): Promise<Actions> => {
      teardown();
      document.body.innerHTML = item.markup;
      item.setup?.();
      application = Application.start();
      for (const [identifier, companion] of Object.entries(item.companions ?? {})) {
        application.register(identifier, companion);
      }
      application.register(item.identifier, item.controller);
      await tick();
      return application.getControllerForElementAndIdentifier(
        document.querySelector(`[data-controller~="${item.identifier}"]`) as HTMLElement,
        item.identifier,
      ) as unknown as Actions;
    };
    /** Takes the target token off `element` for the length of `act`. */
    const without = (item: TargetGapCase, element: HTMLElement, act: () => void) =>
      withoutAttribute(element, `data-${item.identifier}-target`, act);
    /** A copy of `element` with ids of its own. */
    const successor = (element: HTMLElement) => {
      const next = element.cloneNode(true) as HTMLElement;
      for (const node of [next, ...next.querySelectorAll<HTMLElement>("[id]")]) {
        node.id = `next-${node.id}`;
      }
      return next;
    };
    const written = (item: TargetGapCase, element: HTMLElement) =>
      Object.fromEntries(
        item.attributes.map((name) => [
          name,
          name.startsWith(".")
            ? name
                .slice(1)
                .split(".")
                .reduce<unknown>((owner, key) => Reflect.get(owner as object, key), element)
            : element.getAttribute(name),
        ]),
      );
    const authoredOf = (item: TargetGapCase) => {
      document.body.innerHTML = item.markup;
      return written(item, byId("held"));
    };
    /** What the target shows on a page whose component opened and closed once. */
    const closing = async (item: TargetGapCase) => {
      const controller = await mount(item);
      item.open(controller);
      await tick();
      item.close(controller);
      await tick();
      return written(item, byId("held"));
    };
    /** What the target reads as once it has left: the author's, or the last thing written. */
    const leftWith = (item: TargetGapCase, element: HTMLElement, authored: object) =>
      item.kept ? written(item, element) : authored;

    describe.each(cases)("%s", (_name, item) => {
      it.each(["open", "close"] as const)("shows the state after %s", async (action) => {
        /** Runs the action, in a gap or not, and reads the page before and after it. */
        const run = async (gap: boolean) => {
          const controller = await mount(item);
          item[action === "open" ? "close" : "open"](controller);
          await tick();
          const before = facts();
          const unmoved = written(item, byId("held"));
          const act = () => item[action](controller);
          let during = {};
          const heard = await heardDuring(async () => {
            if (gap) without(item, byId("held"), act);
            else act();
            during = written(item, byId("held"));
            await tick();
          });
          const moved = [during, written(item, byId("held"))];
          return { before, unmoved, during, moved, heard, after: facts() };
        };

        const plain = await run(false);
        const gap = await run(true);

        // The action moves something here, so an equal page is not one nothing happened to.
        expect(plain.after).not.toEqual(plain.before);
        if (item.attributes.length > 0) {
          const moves = plain.moved.some((now) => !isDeepStrictEqual(now, plain.unmoved));
          expect(moves).toBe(item.idle !== action);
        }
        expect(gap.before).toEqual(plain.before);
        expect(gap.after).toEqual(plain.after);
        expect(gap.heard).toEqual(plain.heard);
        // No callback follows the action, so the write has to be in place when it returns.
        expect(gap.during).toEqual(plain.during);
      });

      it.each(item.ownElement ? (["open"] as const) : (["open", "close"] as const))(
        "reaches a target that has only arrived with %s",
        async (action) => {
          const token = `data-${item.identifier}-target`;
          const run = async (gap: boolean) => {
            const bare = document.createElement("template");
            bare.innerHTML = item.markup;
            bare.content.querySelector("#held")?.removeAttribute(token);
            const controller = await mount({ ...item, markup: bare.innerHTML });
            if (action === "close") item.open(controller);
            await tick();
            byId("held").setAttribute(token, item.target);
            await tick();
            const act = () => item[action](controller);
            const heard = await heardDuring(async () => {
              if (gap) without(item, byId("held"), act);
              else act();
              await tick();
            });
            return { heard, ...facts() };
          };

          expect(await run(true)).toEqual(await run(false));
        },
      );

      it.each(["open", "close"] as const)(
        "leaves the target behind another one that arrives in the gap after %s",
        async (action) => {
          const closed = await closing(item);

          const controller = await mount(item);
          item[action === "open" ? "close" : "open"](controller);
          await tick();
          const held = byId("held");
          const next = successor(held);
          const before = written(item, held);

          without(item, held, () => {
            held.before(next);
            item[action](controller);
          });
          await tick();

          const own = written(item, held);
          const same = written(item, next);
          const former = { closed, before, authored: authoredOf(item), same, own };
          expect(own).toEqual(former[item.former ?? "closed"]);
        },
      );

      it.each([
        ["open", "since connect"],
        ["close", "since connect"],
        ["open", "since later"],
        ["close", "since later"],
      ] as const)(
        "leaves another one behind it as its author wrote it after %s, there %s",
        async (action, since) => {
          const template = document.createElement("template");
          template.innerHTML = item.markup;
          const held = template.content.querySelector("#held") as HTMLElement;
          held.after(successor(held));
          const other = action === "open" ? "close" : "open";
          const controller = await mount(
            since === "since connect" ? { ...item, markup: template.innerHTML } : item,
          );
          const authored = shownAlone(template.content.querySelector("#next-held") as HTMLElement);
          item[other](controller);
          await tick();
          if (since === "since later") {
            byId("held").after(
              document.importNode(template.content.querySelector("#next-held") as Node, true),
            );
            await tick();
          }
          const before = shownAlone(byId("next-held"));

          item[action](controller);
          await tick();

          expect([before, shownAlone(byId("next-held"))]).toEqual([authored, authored]);
        },
      );

      it.each(["open", "close"] as const)(
        "shows the state on another one that has taken its place by the time of %s",
        async (action) => {
          const run = async (replaced: boolean) => {
            const controller = await mount(item);
            item[action === "open" ? "close" : "open"](controller);
            await tick();
            const held = byId("held");
            if (!replaced) {
              item[action](controller);
              return written(item, held);
            }
            const next = successor(held);
            without(item, held, () => {
              held.before(next);
              item[action](controller);
            });
            return written(item, next);
          };

          // The arrival has not been reported yet, so the action finds the new one itself.
          expect(await run(true)).toEqual(await run(false));
        },
      );

      it.each(["open", "close"] as const)(
        "reaches the target with %s once another one ahead of it came, showed the state and left",
        async (action) => {
          const run = async (gap: boolean) => {
            const controller = await mount(item);
            const held = byId("held");
            const next = successor(held);
            held.before(next);
            await tick();
            item[action === "open" ? "close" : "open"](controller);
            await tick();
            next.remove();
            await tick();
            const act = () => item[action](controller);
            let during = {};
            const heard = await heardDuring(async () => {
              if (gap) without(item, held, act);
              else act();
              during = written(item, held);
              await tick();
            });
            return { during, heard, ...facts() };
          };

          expect(await run(true)).toEqual(await run(false));
        },
      );

      it.each(["open", "close"] as const)(
        "gives the target what its author wrote once it leaves for good after %s",
        async (action) => {
          const authored = authoredOf(item);
          const controller = await mount(item);
          item[action === "open" ? "close" : "open"](controller);
          await tick();
          const held = byId("held");

          held.removeAttribute(`data-${item.identifier}-target`);
          item[action](controller);
          await tick();
          const expected = leftWith(item, held, authored);

          expect(written(item, held)).toEqual(expected);
          // Nothing reaches it any more.
          item[action === "open" ? "close" : "open"](controller);
          await tick();
          expect(written(item, held)).toEqual(expected);
        },
      );

      it.each(["open", "close"] as const)(
        "gives the target what its author wrote when it left while the controller was away after %s",
        async (action) => {
          const authored = authoredOf(item);
          const controller = await mount(item);
          item[action === "open" ? "close" : "open"](controller);
          item[action](controller);
          await tick();
          const held = byId("held");
          const root = held.closest(`[data-controller~="${item.identifier}"]`) as HTMLElement;

          root.remove();
          await tick();
          held.removeAttribute(`data-${item.identifier}-target`);
          const expected = leftWith(item, held, authored);
          document.body.append(root);
          await tick();

          expect(written(item, held)).toEqual(expected);
          item[action === "open" ? "close" : "open"](controller);
          await tick();
          expect(written(item, held)).toEqual(expected);
        },
      );

      if (item.optional) {
        it.each(["here", "away"] as const)(
          "works without the target once it has left while the controller was %s",
          async (place) => {
            const run = async (left: boolean) => {
              const token = `data-${item.identifier}-target`;
              const bare = document.createElement("template");
              bare.innerHTML = item.markup;
              bare.content.querySelector("#held")?.removeAttribute(token);
              const controller = await mount(left ? item : { ...item, markup: bare.innerHTML });
              const held = byId("held");
              const root = document.querySelector(
                `[data-controller~="${item.identifier}"]`,
              ) as HTMLElement;
              if (place === "away") root.remove();
              await tick();
              held.removeAttribute(token);
              if (place === "away") document.body.append(root);
              await tick();
              const pages = [];
              for (const act of [item.open, item.close]) {
                const heard = await heardDuring(async () => {
                  act(controller);
                  await tick();
                });
                pages.push({ heard, ...factsBeside(held) });
              }
              return pages;
            };

            expect(await run(true)).toEqual(await run(false));
          },
        );
      }

      it("gives the target what its author wrote when the controller leaves with it", async () => {
        const authored = authoredOf(item);
        const controller = await mount(item);
        const held = byId("held");

        held.removeAttribute(`data-${item.identifier}-target`);
        item.open(controller);
        const expected = leftWith(item, held, authored);
        document
          .querySelector(`[data-controller~="${item.identifier}"]`)
          ?.removeAttribute("data-controller");
        await tick();

        expect(written(item, held)).toEqual(expected);
      });

      it.each(["open", "close"] as const)(
        "keeps the state on the target when the one behind it stood first in the gap during %s",
        async (action) => {
          const closed = await closing(item);
          const run = async (gap: boolean) => {
            const controller = await mount(item);
            const held = byId("held");
            const next = successor(held);
            held.after(next);
            await tick();
            item[action === "open" ? "close" : "open"](controller);
            await tick();
            const before = { held: written(item, held), next: written(item, next) };
            const act = () => item[action](controller);
            if (gap) without(item, held, act);
            else act();
            await tick();
            return { held: written(item, held), next: written(item, next), before };
          };

          const plain = await run(false);
          const passed = await run(true);

          // Neither of the two came or went for Stimulus.
          if (item.carries) {
            expect(passed.held).toEqual(passed.before.held);
            return;
          }
          for (const name of item.focused ?? []) delete plain.held[name];
          expect(passed.held).toMatchObject(plain.held);
          const former = {
            closed,
            before: passed.before.next,
            authored: authoredOf(item),
            same: plain.held,
            own: passed.next,
          };
          expect(passed.next).toEqual(former[item.former ?? "closed"]);
        },
      );

      it.each(["open", "close"] as const)(
        "takes another one that came and went within the task of %s as one that came and went over several",
        async (action) => {
          const run = async (between: () => Promise<void> | undefined) => {
            const controller = await mount(item);
            item[action === "open" ? "close" : "open"](controller);
            await tick();
            const held = byId("held");
            const next = successor(held);
            held.before(next);
            await between();
            item[action](controller);
            const shown = written(item, next);
            await between();
            next.remove();
            await tick();
            // A text or a form value is not given back, so it says nothing about an element that left.
            const left = item.kept ? {} : written(item, next);
            return { shown, held: written(item, held), left };
          };

          // Stimulus reports the arrival and the departure in the first and neither in the second.
          const reported = await run(tick);
          expect(await run(() => undefined)).toEqual(reported);
        },
      );
    });
  });
}
