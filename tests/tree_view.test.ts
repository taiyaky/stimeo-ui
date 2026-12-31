import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TreeViewController } from "../src/controllers/tree_view_controller";
import { AttributeLease } from "../src/utils/attribute_lease";
import { expectNoA11yViolations } from "./helpers/a11y";
import { byId } from "./helpers/dom";
import { captureFieldCommits } from "./helpers/field_commits";
import { press as pressKey, typeKey } from "./helpers/keyboard";
import { recordListeners } from "./helpers/listeners";
import { changedAttributes } from "./helpers/mutations";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { flushMicrotasks, tick } from "./helpers/timing";

/*
 * Behavioral tests for `TreeViewController`: visible-item navigation,
 * expand/collapse and parent/child movement, Home/End, typeahead, single
 * selection, roving tabindex, the `select`/`toggle` events, plus the lifecycle
 * (disconnect teardown / reconnect) and edge contracts — boundaries, nested
 * interactive controls, disabled items, and items added or removed at runtime.
 */

const item = (label: string, attrs: string, children = "") => `
  <li role="treeitem" ${attrs}
      data-stimeo--tree-view-target="item"
      data-action="keydown->stimeo--tree-view#onKeydown click->stimeo--tree-view#select">
    <span>${label}</span>
    ${children}
  </li>`;

const tree = (children: string, attrs = "") => `
  <ul data-controller="stimeo--tree-view" role="tree" aria-label="Files" ${attrs}>
    ${children}
  </ul>`;

const markup = tree(`
    ${item(
      "src",
      'aria-expanded="false" aria-selected="false" tabindex="0"',
      `<ul role="group" data-stimeo--tree-view-target="group" hidden>
        ${item("index.ts", 'aria-selected="false" tabindex="-1"')}
        ${item("utils.ts", 'aria-selected="false" tabindex="-1"')}
      </ul>`,
    )}
    ${item("readme.md", 'aria-selected="false" tabindex="-1"')}
    ${item("package.json", 'aria-selected="false" tabindex="-1"')}`);

describe("TreeViewController", () => {
  let application: Application | undefined;

  /** Renders `html`, starts Stimulus, and waits for the controller to connect. */
  const mount = async (html: string) => {
    document.body.innerHTML = html;
    application = Application.start();
    application.register("stimeo--tree-view", TreeViewController);
    await tick();
  };

  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    application = undefined;
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  const roots = () => Array.from(document.querySelectorAll<HTMLElement>("[role='tree']"));
  const root = () => roots()[0] as HTMLElement;
  const controller = () =>
    application?.getControllerForElementAndIdentifier(
      root(),
      "stimeo--tree-view",
    ) as TreeViewController;
  const items = (scope: HTMLElement = document.body) =>
    Array.from(scope.querySelectorAll<HTMLElement>("[role='treeitem']"));
  const byLabel = (label: string, scope: HTMLElement = document.body) =>
    items(scope).find((it) => it.querySelector("span")?.textContent === label) as HTMLElement;
  const click = (el: HTMLElement) => el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const tabbable = (scope: HTMLElement = document.body) =>
    items(scope).filter((it) => it.tabIndex === 0);
  /** Collects the `detail` of every `stimeo--tree-view:<name>` event on the tree. */
  const listen = <T>(name: string, scope: HTMLElement = root()): T[] => {
    const seen: T[] = [];
    scope.addEventListener(`stimeo--tree-view:${name}`, (event) => {
      seen.push((event as CustomEvent).detail as T);
    });
    return seen;
  };
  /**
   * Removes each element (with any nested items) and drives the Stimulus target
   * callbacks synchronously, in the DOM order Stimulus reports them, so a test can
   * assert the outcome without waiting for the MutationObserver delivery.
   */
  const removeItem = (...elements: HTMLElement[]) => {
    const owner = elements[0]?.closest<HTMLElement>("[role='tree']") as HTMLElement;
    const instance = application?.getControllerForElementAndIdentifier(
      owner,
      "stimeo--tree-view",
    ) as TreeViewController;
    const removed = elements.flatMap((element) => [element, ...items(element)]);
    // Every element leaves before any callback runs — the shape a Turbo Stream
    // response or a morph produces when it drops several rows at once.
    for (const element of elements) element.remove();
    for (const gone of removed) instance.itemTargetDisconnected(gone);
  };

  it.each(
    (["Home", "End"] as const).flatMap((key) =>
      (
        [
          ["Alt", { altKey: true }],
          ["Ctrl", { ctrlKey: true }],
          ["Meta", { metaKey: true }],
          ["Shift", { shiftKey: true }],
          ["Ctrl+Shift", { ctrlKey: true, shiftKey: true }],
        ] as const
      ).map(([modifier, init]) => [key, modifier, init] as const),
    ),
  )("yields an unassigned Home/End chord (%s, %s)", async (key, _modifier, init) => {
    await mount(
      markup.replace(
        /<\/ul>\s*$/,
        '<input type="hidden" data-stimeo--tree-view-target="field" /></ul>',
      ),
    );
    const current = byLabel("readme.md");
    current.setAttribute("data-value", "readme.md");
    click(current);
    current.focus();
    const element = root();
    const field = element.querySelector<HTMLInputElement>(
      "[data-stimeo--tree-view-target='field']",
    );
    if (!field) throw new Error("Expected tree form field");
    const events: Event[] = [];
    for (const name of [
      "stimeo--tree-view:select",
      "stimeo--tree-view:toggle",
      "stimeo--tree-view:reconcile",
      "input",
      "change",
    ]) {
      element.addEventListener(name, (event) => events.push(event));
    }
    const before = element.outerHTML;
    const rejected = pressKey(current, key, init);
    expect(rejected.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(current);
    expect(element.outerHTML).toBe(before);
    expect(events).toEqual([]);
    expect(field.value).toBe("readme.md");
    expect(current.getAttribute("aria-selected")).toBe("true");
    expect(tabbable()).toEqual([current]);
    expect(byLabel("src").getAttribute("aria-expanded")).toBe("false");
    expect(pressKey(current, key).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(byLabel(key === "Home" ? "src" : "package.json"));
    expect(current.getAttribute("aria-selected")).toBe("true");
    expect(field.value).toBe("readme.md");
  });

  it.each(["root", "descendant"])(
    "restores group visibility from authored expansion after a %s morph",
    async (origin) => {
      await mount(markup);
      const parent = byLabel("src");
      const group = parent.querySelector<HTMLElement>("[role='group']");
      if (!group) throw new Error("Expected child group");
      const toggles = listen("toggle");
      const reports = listen("reconcile");
      expect(parent.getAttribute("aria-expanded")).toBe("false");
      expect(group.hidden).toBe(true);
      parent.focus();
      group.hidden = false;
      const source = origin === "root" ? root() : group;
      source.dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
      await tick();
      expect(group.hidden).toBe(true);
      expect(parent.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(parent);
      expect(toggles).toEqual([]);
      expect(reports).toEqual([]);
      parent.setAttribute("aria-expanded", "true");
      source.dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
      await tick();
      expect(group.hidden).toBe(false);
      expect(parent.getAttribute("aria-expanded")).toBe("true");
      expect(toggles).toEqual([]);
      expect(reports).toEqual([]);
    },
  );

  describe("navigation and selection", () => {
    beforeEach(async () => {
      await mount(markup);
    });

    it("starts as a single tab stop on the first item", () => {
      expect(byLabel("src").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("moves between visible items with ArrowDown/ArrowUp (skipping collapsed children)", () => {
      const src = byLabel("src");
      pressKey(src, "ArrowDown"); // src -> readme (index.ts is hidden)
      expect(document.activeElement).toBe(byLabel("readme.md"));
      pressKey(byLabel("readme.md"), "ArrowUp");
      expect(document.activeElement).toBe(src);
    });

    it("stays put at the first and last visible item", () => {
      const src = byLabel("src");
      src.focus();
      pressKey(src, "ArrowUp");
      expect(document.activeElement).toBe(src);
      pressKey(src, "End");
      expect(document.activeElement).toBe(byLabel("package.json"));
      pressKey(byLabel("package.json"), "ArrowDown");
      expect(document.activeElement).toBe(byLabel("package.json"));
    });

    it("expands a collapsed parent with ArrowRight and dispatches toggle", () => {
      const toggles = listen<{ item: HTMLElement; expanded: boolean }>("toggle");
      const src = byLabel("src");
      pressKey(src, "ArrowRight"); // expand
      expect(src.getAttribute("aria-expanded")).toBe("true");
      expect(byLabel("index.ts").closest<HTMLElement>("[role='group']")?.hidden).toBe(false);
      expect(toggles).toEqual([{ item: src, expanded: true, reason: "user" }]);
    });

    it("steps into the first child with ArrowRight when already expanded", () => {
      const src = byLabel("src");
      pressKey(src, "ArrowRight"); // expand
      pressKey(src, "ArrowRight"); // into first child
      expect(document.activeElement).toBe(byLabel("index.ts"));
    });

    it("collapses with ArrowLeft, then steps to the parent", () => {
      const toggles = listen<{ item: HTMLElement; expanded: boolean }>("toggle");
      const src = byLabel("src");
      const group = src.querySelector<HTMLElement>("[role='group']") as HTMLElement;
      pressKey(src, "ArrowRight"); // expand
      pressKey(src, "ArrowRight"); // focus index.ts
      pressKey(byLabel("index.ts"), "ArrowLeft"); // leaf -> parent
      expect(document.activeElement).toBe(src);
      pressKey(src, "ArrowLeft"); // collapse
      expect(src.getAttribute("aria-expanded")).toBe("false");
      expect(group.hidden).toBe(true);
      expect(toggles).toEqual([
        { item: src, expanded: true, reason: "user" },
        { item: src, expanded: false, reason: "user" },
      ]);
    });

    it("does nothing on ArrowRight at a leaf or ArrowLeft at the root", () => {
      const readme = byLabel("readme.md");
      pressKey(byLabel("src"), "ArrowDown");
      pressKey(readme, "ArrowRight");
      expect(readme.hasAttribute("aria-expanded")).toBe(false);
      expect(document.activeElement).toBe(readme);
      pressKey(readme, "ArrowLeft");
      expect(document.activeElement).toBe(readme);
    });

    it("jumps to the first/last visible item with Home/End", () => {
      const src = byLabel("src");
      pressKey(src, "End");
      expect(document.activeElement).toBe(byLabel("package.json"));
      pressKey(byLabel("package.json"), "Home");
      expect(document.activeElement).toBe(src);
    });

    it("keeps End on the last visible item once a subtree is expanded", () => {
      const src = byLabel("src");
      pressKey(src, "ArrowRight"); // expand src: index.ts / utils.ts become visible
      pressKey(src, "End");
      // package.json is still the last visible item; the expanded children are
      // in the middle of the visible set, which is what #visibleItems must model.
      expect(document.activeElement).toBe(byLabel("package.json"));
      pressKey(byLabel("package.json"), "Home");
      expect(document.activeElement).toBe(src);
      pressKey(src, "ArrowDown");
      expect(document.activeElement).toBe(byLabel("index.ts"));
    });

    it("selects an item with Enter (single selection)", () => {
      const selects = listen<{ item: HTMLElement }>("select");
      pressKey(byLabel("src"), "Enter");
      expect(byLabel("src").getAttribute("aria-selected")).toBe("true");
      pressKey(byLabel("src"), "ArrowDown");
      pressKey(byLabel("readme.md"), "Enter");
      expect(byLabel("src").getAttribute("aria-selected")).toBe("false");
      expect(byLabel("readme.md").getAttribute("aria-selected")).toBe("true");
      expect(selects).toEqual([
        { item: byLabel("src"), reason: "user" },
        { item: byLabel("readme.md"), reason: "user" },
      ]);
    });

    it("selects an item with Space", () => {
      const selects = listen<{ item: HTMLElement }>("select");
      pressKey(byLabel("src"), "ArrowDown");
      pressKey(byLabel("readme.md"), " ");
      expect(byLabel("readme.md").getAttribute("aria-selected")).toBe("true");
      expect(selects).toEqual([{ item: byLabel("readme.md"), reason: "user" }]);
    });

    it("selects on click, focuses the item, and makes it the tab stop", () => {
      const selects = listen<{ item: HTMLElement }>("select");
      click(byLabel("readme.md"));
      expect(byLabel("readme.md").getAttribute("aria-selected")).toBe("true");
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
      expect(document.activeElement).toBe(byLabel("readme.md"));
      expect(selects).toEqual([{ item: byLabel("readme.md"), reason: "user" }]);
    });

    it("selects nothing when the click lands on a child group's own box", () => {
      const selects = listen<{ item: HTMLElement }>("select");
      const src = byLabel("src");
      pressKey(src, "ArrowRight"); // expand so the group is visible
      const group = src.querySelector<HTMLElement>("[role='group']") as HTMLElement;
      click(group); // the indentation band belongs to the group, not to src
      expect(items().some((it) => it.getAttribute("aria-selected") === "true")).toBe(false);
      expect(selects).toEqual([]);
    });

    it("ignores keydown bubbling from a nested item to an ancestor handler", () => {
      const src = byLabel("src");
      pressKey(src, "ArrowRight"); // expand so children are visible
      pressKey(src, "ArrowRight"); // focus index.ts
      // A keydown dispatched on index.ts also bubbles to src's handler; only the
      // nearest item (index.ts) should act, moving to utils.ts (not double-moving).
      pressKey(byLabel("index.ts"), "ArrowDown");
      expect(document.activeElement).toBe(byLabel("utils.ts"));
    });

    it("ignores a non-cancelable keydown from a nested item at the ancestor's handler", () => {
      const src = byLabel("src");
      pressKey(src, "ArrowRight"); // expand so children are visible
      pressKey(src, "ArrowRight"); // focus index.ts
      // A non-cancelable event cannot carry the nested item's claim to src's handler, so
      // only the nearest-item check keeps src from moving focus a second time.
      pressKey(byLabel("index.ts"), "ArrowDown", { cancelable: false });
      expect(document.activeElement).toBe(byLabel("utils.ts"));
    });

    it("does not move focus from an item a consumer hid directly", () => {
      const src = byLabel("src");
      pressKey(src, "ArrowRight"); // expand
      pressKey(src, "ArrowRight"); // focus index.ts
      const group = src.querySelector<HTMLElement>("[role='group']") as HTMLElement;
      group.hidden = true; // consumer collapses the group behind the controller's back
      // typeKey dispatches without moving focus, so the hidden item keeps it while the
      // defensive key path runs.
      typeKey(byLabel("index.ts"), "ArrowDown");
      // Without the "not in the visible set" guard this warps to the tree's top.
      expect(document.activeElement).toBe(byLabel("index.ts"));
    });

    it("yields a key a descendant widget already consumed", () => {
      const src = byLabel("src");
      src.focus();
      const label = src.querySelector("span") as HTMLElement;
      label.tabIndex = -1;
      // The generic descendant claims the key before the row receives it;
      // yielding preserves focus without native-control semantics.
      label.addEventListener("keydown", (event) => event.preventDefault());
      const handled = pressKey(label, "ArrowDown");
      expect(handled.defaultPrevented).toBe(true); // the descendant really did claim the key
      expect(document.activeElement).toBe(label);
    });

    it("leaves a modified arrow to the browser (Alt+Left/Right is history navigation)", () => {
      const src = byLabel("src");
      src.focus();
      const event = pressKey(src, "ArrowRight", { altKey: true });
      expect(event.defaultPrevented).toBe(false);
      expect(src.getAttribute("aria-expanded")).toBe("false"); // still collapsed
      expect(document.activeElement).toBe(src);
    });

    // Every key the tree acts on is consumed: left alone, an arrow, Home, End or
    // Space scrolls the page under the tree, and a typeahead character starts the
    // browser's find-as-you-type.
    it.each(["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End", "Enter", " ", "r"])(
      "consumes the %j key it acts on",
      (k) => {
        const src = byLabel("src");
        src.focus();
        expect(pressKey(src, k).defaultPrevented).toBe(true);
      },
    );

    it("announces the tree and its items", async () => {
      const phrases = await captureSpeech({ container: root(), steps: 2 });
      expect(phrases).toEqual([
        "tree, Files, orientated vertically",
        "treeitem, src, not expanded, level 1, position 1, not selected, set size 3",
        "src",
      ]);
    });

    it("announces the expanded and selected state after they change", async () => {
      const src = byLabel("src");
      pressKey(src, "ArrowRight"); // expand
      pressKey(src, "Enter"); // select
      const phrases = await captureSpeech({ container: root(), steps: 3 });
      // The expanded children are now part of src's computed name, which is what
      // an AT reads from the revealed subtree; the states are the assertion here.
      expect(phrases).toEqual([
        "tree, Files, orientated vertically",
        "treeitem, src index.ts utils.ts, expanded, level 1, position 1, selected, set size 3",
        "src",
        "group",
      ]);
    });

    it("has no machine-detectable a11y violations (collapsed and expanded)", async () => {
      await expectNoA11yViolations(root());
      pressKey(byLabel("src"), "ArrowRight");
      await expectNoA11yViolations(root());
    });
  });

  describe("typeahead", () => {
    const typeaheadMarkup = tree(`
      ${item(
        "alpha",
        'aria-expanded="false" aria-selected="false" tabindex="0"',
        `<ul role="group" data-stimeo--tree-view-target="group" hidden>
          ${item("album", 'aria-selected="false" tabindex="-1"')}
        </ul>`,
      )}
      ${item("alpine", 'aria-selected="false" tabindex="-1"')}
      ${item("beta", 'aria-selected="false" tabindex="-1"')}
      ${item("bravo", 'aria-selected="false" tabindex="-1"')}
      ${item("misc", 'aria-label="zeta" aria-selected="false" tabindex="-1"')}`);

    beforeEach(async () => {
      await mount(typeaheadMarkup);
      vi.useFakeTimers();
    });

    it("moves to the next item whose label starts with the typed character", () => {
      pressKey(byLabel("alpha"), "b");
      expect(document.activeElement).toBe(byLabel("beta"));
    });

    it("accumulates characters typed within the timeout into one prefix", () => {
      const alpha = byLabel("alpha");
      pressKey(alpha, "a");
      expect(document.activeElement).toBe(byLabel("alpine"));
      pressKey(byLabel("alpine"), "l");
      pressKey(byLabel("alpine"), "p");
      pressKey(byLabel("alpine"), "i");
      // "alpi" matches only alpine, so focus stays there rather than cycling.
      expect(document.activeElement).toBe(byLabel("alpine"));
      pressKey(byLabel("alpine"), "n");
      expect(document.activeElement).toBe(byLabel("alpine"));
    });

    it("keeps concatenating just under the timeout and starts over past it", () => {
      pressKey(byLabel("alpha"), "a"); // -> alpine
      vi.advanceTimersByTime(499);
      pressKey(byLabel("alpine"), "l"); // buffer "al" -> wraps back to alpha
      expect(document.activeElement).toBe(byLabel("alpha"));
      vi.advanceTimersByTime(500); // buffer resets
      pressKey(byLabel("alpha"), "b"); // a stale "alb" buffer would match nothing
      expect(document.activeElement).toBe(byLabel("beta"));
    });

    it("cycles through the matches when the same character repeats", () => {
      pressKey(byLabel("alpha"), "b");
      expect(document.activeElement).toBe(byLabel("beta"));
      pressKey(byLabel("beta"), "b");
      expect(document.activeElement).toBe(byLabel("bravo"));
      pressKey(byLabel("bravo"), "b");
      expect(document.activeElement).toBe(byLabel("beta"));
    });

    it("resumes narrowing after a repeated key instead of stalling on a dead query", () => {
      // A repeated key collapses instead of growing the query, so the character
      // after a repeat narrows from a single character rather than matching nothing.
      pressKey(byLabel("alpha"), "b");
      expect(document.activeElement).toBe(byLabel("beta"));
      pressKey(byLabel("beta"), "b");
      expect(document.activeElement).toBe(byLabel("bravo"));
      pressKey(byLabel("bravo"), "e");
      expect(document.activeElement).toBe(byLabel("beta")); // "be", not "bbe"
    });

    it("ignores printable keys pressed with a command modifier", () => {
      const alpha = byLabel("alpha");
      pressKey(alpha, "b", { ctrlKey: true });
      pressKey(alpha, "b", { metaKey: true });
      pressKey(alpha, "b", { altKey: true });
      expect(document.activeElement).not.toBe(byLabel("beta"));
    });

    it("never matches an item inside a collapsed group", () => {
      const alpha = byLabel("alpha");
      pressKey(alpha, "a"); // -> alpine
      pressKey(byLabel("alpine"), "l"); // "al" -> wraps back to alpha
      pressKey(byLabel("alpha"), "b"); // "alb" only matches the collapsed album
      expect(document.activeElement).toBe(byLabel("alpha"));
      expect(byLabel("album").tabIndex).toBe(-1);
    });

    it("matches aria-label before the item's own text", () => {
      pressKey(byLabel("alpha"), "z"); // the item reads "misc" but is named "zeta"
      expect(document.activeElement).toBe(byLabel("misc"));
    });
  });

  describe("initial tab stop and expansion state", () => {
    it("keeps an existing tab stop that is not the first item", async () => {
      await mount(
        tree(`
          ${item("src", 'aria-selected="false" tabindex="-1"')}
          ${item("readme.md", 'aria-selected="false" tabindex="-1"')}
          ${item("package.json", 'aria-selected="false" tabindex="0"')}`),
      );
      expect(byLabel("package.json").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("gives the tab stop to the first item when the markup has none", async () => {
      await mount(
        tree(`
          ${item("src", 'aria-selected="false"')}
          ${item("readme.md", 'aria-selected="false"')}`),
      );
      expect(byLabel("src").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("gives the tab stop to the selected item when the markup has none", async () => {
      await mount(
        tree(`
          ${item("src", 'aria-selected="false"')}
          ${item("readme.md", 'aria-selected="true"')}
          ${item("package.json", 'aria-selected="false"')}`),
      );
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("reveals a group whose parent is authored as expanded", async () => {
      await mount(
        tree(
          item(
            "src",
            'aria-expanded="true" aria-selected="false" tabindex="0"',
            `<ul role="group" data-stimeo--tree-view-target="group" hidden>
              ${item("index.ts", 'aria-selected="false" tabindex="-1"')}
            </ul>`,
          ),
        ),
      );
      const group = root().querySelector<HTMLElement>("[role='group']") as HTMLElement;
      expect(group.hidden).toBe(false);
      pressKey(byLabel("src"), "ArrowRight"); // already expanded -> step into the child
      expect(document.activeElement).toBe(byLabel("index.ts"));
    });

    it("derives aria-expanded from the group when the parent has none", async () => {
      await mount(
        tree(
          item(
            "src",
            'aria-selected="false" tabindex="0"',
            `<ul role="group" data-stimeo--tree-view-target="group">
              ${item("index.ts", 'aria-selected="false" tabindex="-1"')}
            </ul>`,
          ),
        ),
      );
      expect(byLabel("src").getAttribute("aria-expanded")).toBe("true");
    });

    it("keeps a hidden item out of the move set and off the tab stop", async () => {
      await mount(
        tree(`
          ${item("src", 'aria-selected="false" tabindex="-1" hidden')}
          ${item("readme.md", 'aria-selected="false" tabindex="-1"')}
          ${item("package.json", 'aria-selected="false" tabindex="-1"')}`),
      );
      // A `hidden` row is out of the move set, so the only Tab stop can never
      // land on an invisible row.
      expect(byLabel("src").tabIndex).toBe(-1);
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
      const readme = byLabel("readme.md");
      readme.focus();
      pressKey(readme, "Home");
      expect(document.activeElement).toBe(readme);
      pressKey(readme, "ArrowUp");
      expect(document.activeElement).toBe(readme);
    });

    it("keeps the tab stop out of a subtree whose parent row is hidden", async () => {
      await mount(
        tree(`
          ${item(
            "src",
            'aria-expanded="true" aria-selected="false" tabindex="-1" hidden',
            `<ul role="group" data-stimeo--tree-view-target="group">
              ${item("index.ts", 'aria-selected="false" tabindex="-1"')}
            </ul>`,
          )}
          ${item("readme.md", 'aria-selected="false" tabindex="-1"')}`),
      );
      // The child is not `hidden` itself, but nothing under a hidden row is
      // reachable, so the only Tab stop must not land there.
      expect(byLabel("index.ts").tabIndex).toBe(-1);
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("skips a hidden first child when stepping in with ArrowRight", async () => {
      await mount(
        tree(
          item(
            "src",
            'aria-expanded="true" aria-selected="false" tabindex="0"',
            `<ul role="group" data-stimeo--tree-view-target="group">
              ${item("hidden.ts", 'aria-selected="false" tabindex="-1" hidden')}
              ${item("index.ts", 'aria-selected="false" tabindex="-1"')}
            </ul>`,
          ),
        ),
      );
      const src = byLabel("src");
      src.focus();
      pressKey(src, "ArrowRight"); // already expanded -> step into the first child
      expect(document.activeElement).toBe(byLabel("index.ts"));
      expect(byLabel("hidden.ts").tabIndex).toBe(-1);
      expect(tabbable()).toHaveLength(1);
    });

    it("never leaves the only tab stop on an item inside a collapsed group", async () => {
      await mount(
        tree(
          item(
            "src",
            'aria-expanded="false" aria-selected="false" tabindex="-1"',
            `<ul role="group" data-stimeo--tree-view-target="group" hidden>
              ${item("index.ts", 'aria-selected="false" tabindex="0"')}
            </ul>`,
          ),
        ),
      );
      expect(byLabel("src").tabIndex).toBe(0);
      expect(byLabel("index.ts").tabIndex).toBe(-1);
    });
  });

  describe("nested interactive controls", () => {
    const nestedMarkup = tree(`
      ${item(
        "src",
        'aria-expanded="false" aria-selected="false" tabindex="0"',
        `<input aria-label="rename" />
         <a href="#src">details</a>
         <ul role="group" data-stimeo--tree-view-target="group" hidden>
           ${item("index.ts", 'aria-selected="false" tabindex="-1"')}
         </ul>`,
      )}
      ${item("readme.md", 'aria-selected="false" tabindex="-1"')}`);

    beforeEach(async () => {
      await mount(nestedMarkup);
    });

    const input = () => root().querySelector("input") as HTMLInputElement;

    it("leaves printable keys typed in a nested input to the input", () => {
      const src = byLabel("src");
      src.focus();
      const handled = pressKey(input(), "r"); // "r" would typeahead to readme.md
      expect(handled.defaultPrevented).toBe(false); // not preventDefault()ed
      expect(document.activeElement).toBe(input());
    });

    it("does not select or expand from keys raised inside a nested input", () => {
      const selects = listen<{ item: HTMLElement }>("select");
      pressKey(input(), " ");
      pressKey(input(), "ArrowRight");
      pressKey(input(), "ArrowDown");
      expect(selects).toEqual([]);
      expect(byLabel("src").getAttribute("aria-expanded")).toBe("false");
      expect(byLabel("src").getAttribute("aria-selected")).toBe("false");
    });

    it("does not select when a nested link is clicked", () => {
      const selects = listen<{ item: HTMLElement }>("select");
      click(root().querySelector("a") as HTMLElement);
      expect(selects).toEqual([]);
      expect(byLabel("src").getAttribute("aria-selected")).toBe("false");
    });

    it("ignores a keydown raised while an IME composition is active", () => {
      const src = byLabel("src");
      src.focus();
      pressKey(src, "r", { isComposing: true });
      expect(document.activeElement).toBe(src);
    });
  });

  describe("interactive item host (out of contract)", () => {
    // APG's Navigation Treeview puts `role="treeitem"` on the link itself. This
    // controller's contract excludes that host: `Enter` is already spoken for by
    // selection, so a link host would have to arbitrate selection against the
    // native activation. The consequence is that the tree yields *entirely*
    // rather than half-working — pinned here so a future change cannot make it
    // partially responsive by accident.
    const linkMarkup = `
      <ul data-controller="stimeo--tree-view" role="tree" aria-label="Links">
        <li role="none">
          <a href="#one" role="treeitem" aria-selected="false" tabindex="0"
             data-stimeo--tree-view-target="item"
             data-action="keydown->stimeo--tree-view#onKeydown click->stimeo--tree-view#select">
            <span>one</span>
          </a>
        </li>
        <li role="none">
          <a href="#two" role="treeitem" aria-selected="false" tabindex="-1"
             data-stimeo--tree-view-target="item"
             data-action="keydown->stimeo--tree-view#onKeydown click->stimeo--tree-view#select">
            <span>two</span>
          </a>
        </li>
      </ul>`;

    it("neither navigates nor selects from an interactive item host", async () => {
      await mount(linkMarkup);
      const selects = listen<{ item: HTMLElement }>("select");
      const one = byLabel("one");
      one.focus();
      pressKey(one, "ArrowDown");
      expect(document.activeElement).toBe(one);
      pressKey(one, "Enter");
      click(one);
      expect(one.getAttribute("aria-selected")).toBe("false");
      expect(byLabel("two").getAttribute("aria-selected")).toBe("false");
      expect(selects).toEqual([]);
    });

    it("still establishes a single tab stop on such a tree", async () => {
      await mount(linkMarkup);
      // connect() establishes the single tab stop without going through the key or
      // pointer paths, so the roving invariant holds even where those paths stand down.
      expect(byLabel("one").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });
  });

  describe("toggle action (pointer expand/collapse)", () => {
    const chevron = `<button type="button" class="chevron" tabindex="-1" aria-hidden="true"
        data-action="click->stimeo--tree-view#toggle"></button>`;
    const chevronMarkup = tree(`
      ${item(
        "src",
        'aria-expanded="false" aria-selected="false" tabindex="0"',
        `${chevron}
         <ul role="group" data-stimeo--tree-view-target="group" hidden>
           ${item("index.ts", 'aria-selected="false" tabindex="-1"')}
         </ul>`,
      )}
      ${item("readme.md", 'aria-selected="false" tabindex="-1"', chevron)}`);

    beforeEach(async () => {
      await mount(chevronMarkup);
    });

    const chevronOf = (label: string) =>
      byLabel(label).querySelector<HTMLElement>(":scope > .chevron") as HTMLElement;

    it("expands and collapses the nearest item, dispatching toggle", () => {
      const toggles = listen<{ item: HTMLElement; expanded: boolean }>("toggle");
      const src = byLabel("src");
      const group = src.querySelector<HTMLElement>("[role='group']") as HTMLElement;
      click(chevronOf("src"));
      expect(src.getAttribute("aria-expanded")).toBe("true");
      expect(group.hidden).toBe(false);
      click(chevronOf("src"));
      expect(src.getAttribute("aria-expanded")).toBe("false");
      expect(group.hidden).toBe(true);
      expect(toggles).toEqual([
        { item: src, expanded: true, reason: "user" },
        { item: src, expanded: false, reason: "user" },
      ]);
    });

    it("does not select the item the chevron belongs to", () => {
      const selects = listen<{ item: HTMLElement }>("select");
      click(chevronOf("src"));
      expect(byLabel("src").getAttribute("aria-selected")).toBe("false");
      expect(selects).toEqual([]);
    });

    it("gives the toggled row focus and the tab stop", () => {
      const src = byLabel("src");
      const chevron = chevronOf("src");
      // A real browser focuses a clicked button on mousedown, so the chevron would
      // hold focus (and it is aria-hidden) unless toggle hands the row focus back.
      chevron.focus();
      click(chevron);
      expect(document.activeElement).toBe(src);
      expect(src.tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("does nothing when the toggled item is a leaf", () => {
      const toggles = listen<{ item: HTMLElement; expanded: boolean }>("toggle");
      const leaf = byLabel("readme.md");
      byLabel("src").focus();
      click(chevronOf("readme.md"));
      expect(toggles).toEqual([]);
      expect(leaf.hasAttribute("aria-expanded")).toBe(false);
      // Focus must not travel to the leaf either: the action was a no-op.
      expect(document.activeElement).toBe(byLabel("src"));
    });

    it("moves focus out of a collapsed subtree before toggle", () => {
      const src = byLabel("src");
      const child = byLabel("index.ts");
      const chevron = chevronOf("src");
      click(chevron); // expand
      pressKey(src, "ArrowRight"); // the child owns focus and the tab stop
      expect(document.activeElement).toBe(child);

      let focusAtToggle: Element | null = null;
      let tabStopsAtToggle: HTMLElement[] = [];
      root().addEventListener(
        "stimeo--tree-view:toggle",
        () => {
          focusAtToggle = document.activeElement;
          tabStopsAtToggle = tabbable();
        },
        { once: true },
      );

      click(chevron); // programmatic activation leaves focus inside the group
      expect(focusAtToggle).toBe(src);
      expect(tabStopsAtToggle).toEqual([src]);
      expect(document.activeElement).toBe(src);
      expect(tabbable()).toEqual([src]);
    });

    it("repairs a stranded tab stop before toggle, then focuses the row", () => {
      const src = byLabel("src");
      const child = byLabel("index.ts");
      const chevron = chevronOf("src");
      const group = src.querySelector<HTMLElement>("[role='group']") as HTMLElement;
      click(chevron); // expand
      pressKey(src, "ArrowRight"); // the child owns focus and the tab stop
      expect(document.activeElement).toBe(child);
      chevron.focus(); // mirror the native mousedown before click

      let focusAtToggle: Element | null = null;
      let tabStopsAtToggle: HTMLElement[] = [];
      let hiddenAtToggle = false;
      root().addEventListener(
        "stimeo--tree-view:toggle",
        () => {
          focusAtToggle = document.activeElement;
          tabStopsAtToggle = tabbable();
          hiddenAtToggle = group.hasAttribute("hidden");
        },
        { once: true },
      );

      click(chevron);
      expect(hiddenAtToggle).toBe(true);
      expect(focusAtToggle).toBe(chevron);
      expect(tabStopsAtToggle).toEqual([src]);
      expect(document.activeElement).toBe(src);
      expect(tabbable()).toEqual([src]);
    });

    it("has no machine-detectable a11y violations with a chevron", async () => {
      await expectNoA11yViolations(root());
      click(chevronOf("src"));
      await expectNoA11yViolations(root());
    });
  });

  describe("lifecycle", () => {
    beforeEach(async () => {
      await mount(markup);
    });

    it("drops the typeahead buffer and its timer on disconnect", () => {
      vi.useFakeTimers();
      pressKey(byLabel("src"), "r"); // -> readme.md, arms the 500ms reset timer
      expect(document.activeElement).toBe(byLabel("readme.md"));
      expect(vi.getTimerCount()).toBe(1);

      const instance = controller();
      instance.disconnect();
      expect(vi.getTimerCount()).toBe(0); // the pending reset never outlives the element
      vi.advanceTimersByTime(600);
      expect(document.activeElement).toBe(byLabel("readme.md")); // nothing fired

      instance.connect();
      pressKey(byLabel("readme.md"), "p"); // a stale "rp" buffer would match nothing
      expect(document.activeElement).toBe(byLabel("package.json"));
    });

    it("keeps the roving position across a reconnect", () => {
      pressKey(byLabel("src"), "End");
      const instance = controller();
      instance.disconnect();
      instance.connect();
      expect(byLabel("package.json").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("unregisters the focus trackers it registered", () => {
      const instance = controller();
      instance.disconnect();
      const ledger = recordListeners();
      try {
        instance.connect();
        expect(ledger.live(root(), "focusin")).toHaveLength(1);
        expect(ledger.live(root(), "focusout")).toHaveLength(1);

        instance.disconnect();

        expect(ledger.live(root(), "focusin")).toEqual([]);
        expect(ledger.live(root(), "focusout")).toEqual([]);
      } finally {
        ledger.restore();
      }
    });
  });

  describe("dynamic removal", () => {
    it("keeps the tab stop and DOM focus when a non-active item is removed", async () => {
      await mount(markup);
      const src = byLabel("src");
      src.focus();
      removeItem(byLabel("package.json"));
      expect(document.activeElement).toBe(src);
      expect(src.tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("hands the tab stop and focus to the next item when the active one goes", async () => {
      await mount(markup);
      const src = byLabel("src");
      src.focus();
      pressKey(src, "ArrowDown"); // readme.md now holds focus and the tab stop
      expect(document.activeElement).toBe(byLabel("readme.md"));
      removeItem(byLabel("readme.md"));
      expect(document.activeElement).toBe(byLabel("package.json"));
      expect(byLabel("package.json").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("falls back to the previous item when the removed one was last", async () => {
      await mount(markup);
      const src = byLabel("src");
      src.focus();
      pressKey(src, "End");
      expect(document.activeElement).toBe(byLabel("package.json"));
      removeItem(byLabel("package.json"));
      expect(document.activeElement).toBe(byLabel("readme.md"));
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("recovers when the first item and its collapsed subtree are removed", async () => {
      await mount(markup);
      const src = byLabel("src");
      src.focus();
      removeItem(src); // src carries index.ts / utils.ts with it
      expect(items()).toHaveLength(2);
      expect(document.activeElement).toBe(byLabel("readme.md"));
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("moves focus out of an expanded subtree that held it", async () => {
      await mount(markup);
      const src = byLabel("src");
      src.focus();
      pressKey(src, "ArrowRight"); // expand
      pressKey(src, "ArrowRight"); // focus index.ts
      expect(document.activeElement).toBe(byLabel("index.ts"));
      removeItem(src); // the focused child is removed along with its parent
      expect(document.activeElement).toBe(byLabel("readme.md"));
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("restores the tab stop without stealing focus the tree never had", async () => {
      await mount(markup);
      expect(byLabel("src").tabIndex).toBe(0); // the tab stop, but nothing is focused
      removeItem(byLabel("src"));
      expect(document.activeElement).toBe(document.body);
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("leaves no tab stop once the last item is removed", async () => {
      await mount(tree(item("src", 'aria-selected="false" tabindex="0"')));
      const src = byLabel("src");
      src.focus();
      removeItem(src);
      expect(items()).toHaveLength(0);
      expect(tabbable()).toHaveLength(0);
    });

    it("ignores the removal of an item inside a collapsed group", async () => {
      await mount(markup);
      const src = byLabel("src");
      src.focus();
      removeItem(byLabel("index.ts")); // invisible: neither focused nor the tab stop
      expect(document.activeElement).toBe(src);
      expect(src.tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("keeps a removal in one tree out of another on the page", async () => {
      await mount(`${markup}${markup}`);
      const [first, second] = roots() as [HTMLElement, HTMLElement];
      byLabel("src", first).focus();
      removeItem(byLabel("src", first));
      expect(document.activeElement).toBe(byLabel("readme.md", first));
      expect(tabbable(first)).toHaveLength(1);
      expect(byLabel("src", second).tabIndex).toBe(0);
      expect(tabbable(second)).toHaveLength(1);
    });

    it("still normalizes a runtime addition after a removal", async () => {
      await mount(markup);
      byLabel("src").focus();
      removeItem(byLabel("src"));
      root().insertAdjacentHTML(
        "beforeend",
        item("added.txt", 'aria-selected="false" tabindex="0"'),
      );
      await tick();
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(byLabel("added.txt").tabIndex).toBe(-1);
      expect(tabbable()).toHaveLength(1);
    });

    it("finds the tab stop once for all the rows that come or go together", async () => {
      await mount(markup);
      const names = Array.from({ length: 40 }, (_, index) => `row${index}`);
      const write = vi.spyOn(AttributeLease.prototype, "write");

      root().insertAdjacentHTML("beforeend", names.map((name) => item(name, "")).join(""));
      await tick();
      expect(tabbable()).toEqual([byLabel("src")]);
      // A selection and a tab stop for each row, and what the group shows.
      expect(write.mock.calls.length).toBeLessThanOrEqual(2 * 45 + 2);
      write.mockClear();
      for (const name of names) byLabel(name).remove();
      await tick();

      expect(tabbable()).toEqual([byLabel("src")]);
      expect(write.mock.calls.length).toBeLessThanOrEqual(2 * 5 + 2);
      write.mockRestore();
    });

    it("gives the tab stop to the nearest row where others come ahead of its removal", async () => {
      await mount(markup);
      byLabel("src").focus();
      pressKey(byLabel("src"), "ArrowDown");
      byLabel("src").focus();
      (document.activeElement as HTMLElement).blur();
      await tick();

      root().insertAdjacentHTML("afterbegin", item("first.txt", ""));
      byLabel("src").remove();
      await tick();

      expect(tabbable()).toEqual([byLabel("readme.md")]);
    });

    it("keeps the recovered tab stop across a Turbo reconnect", async () => {
      await mount(markup);
      const src = byLabel("src");
      src.focus();
      pressKey(src, "ArrowDown"); // readme.md
      removeItem(byLabel("readme.md"));
      const instance = controller();
      instance.disconnect();
      instance.connect();
      expect(byLabel("package.json").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("keeps each removed item's position when several leave in one batch", async () => {
      await mount(
        tree(`
          ${item("alpha", 'aria-selected="false" tabindex="0"')}
          ${item("bravo", 'aria-selected="false" tabindex="-1"')}
          ${item("charlie", 'aria-selected="false" tabindex="-1"')}
          ${item("delta", 'aria-selected="false" tabindex="-1"')}
          ${item("echo", 'aria-selected="false" tabindex="-1"')}`),
      );
      const alpha = byLabel("alpha");
      alpha.focus();
      pressKey(alpha, "End");
      pressKey(byLabel("echo"), "ArrowUp"); // delta holds focus and the tab stop
      const delta = byLabel("delta");
      expect(document.activeElement).toBe(delta);

      removeItem(byLabel("bravo"), delta);

      // delta's neighbour is echo. bravo's callback must not erase delta's
      // recorded position before delta's own callback runs.
      expect(document.activeElement).toBe(byLabel("echo"));
      expect(byLabel("echo").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("keeps a pending removal's slot when the addition is reported first", async () => {
      // One morph batch arrives as several callbacks, and their order is not
      // guaranteed: the add can be reported while the removed row is still in the
      // recorded order. Folding the live list in wholesale there would forget the
      // gap's position, and the recovery would land on the first row instead of
      // the one that inherited the slot.
      await mount(
        tree(`
          ${item("alpha", 'aria-selected="false" tabindex="0"')}
          ${item("bravo", 'aria-selected="false" tabindex="-1"')}
          ${item("charlie", 'aria-selected="false" tabindex="-1"')}`),
      );
      const bravo = byLabel("bravo");
      bravo.focus();
      const instance = controller();

      bravo.remove();
      root().insertAdjacentHTML("beforeend", item("delta", 'aria-selected="false" tabindex="-1"'));
      instance.itemTargetConnected(); // the addition lands first
      instance.itemTargetDisconnected(bravo);

      expect(document.activeElement).toBe(byLabel("charlie"));
      expect(byLabel("charlie").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("recovers into the neighbour of a removed item that was added after connect", async () => {
      await mount(
        tree(`
          ${item("alpha", 'aria-selected="false" tabindex="0"')}
          ${item("bravo", 'aria-selected="false" tabindex="-1"')}`),
      );
      root().insertAdjacentHTML(
        "beforeend",
        item("charlie", 'aria-selected="false" tabindex="-1"'),
      );
      controller().itemTargetConnected();
      const alpha = byLabel("alpha");
      alpha.focus();
      pressKey(alpha, "End"); // charlie holds focus and the tab stop
      expect(document.activeElement).toBe(byLabel("charlie"));

      removeItem(byLabel("charlie"));

      expect(document.activeElement).toBe(byLabel("bravo"));
      expect(byLabel("bravo").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("does not restore focus the tree had already lost before the removal", async () => {
      await mount(markup);
      const src = byLabel("src");
      src.focus();
      src.blur(); // focus genuinely left the tree while everything still existed
      await flushMicrotasks(); // the tree settles "blurred, not removed" here
      expect(document.activeElement).toBe(document.body);
      removeItem(src);
      expect(document.activeElement).toBe(document.body);
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("restores focus for a row that was focused before the tree connected", async () => {
      await mount(markup);
      const instance = controller();
      instance.disconnect();
      const src = byLabel("src");
      src.focus(); // focused while no focusin listener is attached
      instance.connect();
      removeItem(src);
      expect(document.activeElement).toBe(byLabel("readme.md"));
      expect(byLabel("readme.md").tabIndex).toBe(0);
      expect(tabbable()).toHaveLength(1);
    });

    it("stands down while the whole tree is being torn down", async () => {
      await mount(markup);
      const treeRoot = root();
      const src = byLabel("src");
      const readme = byLabel("readme.md");
      const instance = controller();
      src.focus();
      treeRoot.remove();
      src.remove();
      instance.itemTargetDisconnected(src);
      // The detached tree can still resolve its surviving targets during teardown.
      // They keep their authored positions until the tree returns.
      expect(document.activeElement).toBe(document.body);
      expect(readme.tabIndex).toBe(-1);
    });
  });

  describe("edge cases", () => {
    it("connects to a tree with no items", async () => {
      await mount(tree(""));
      expect(tabbable()).toHaveLength(0);
      expect(root().querySelectorAll("[role='treeitem']")).toHaveLength(0);
    });

    it("keeps focus on the only item of a single-item tree", async () => {
      await mount(tree(item("src", 'aria-selected="false" tabindex="0"')));
      const src = byLabel("src");
      src.focus();
      for (const k of ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"]) {
        pressKey(src, k);
        expect(document.activeElement).toBe(src);
      }
      expect(tabbable()).toHaveLength(1);
    });

    it("keeps selection independent between two trees on the page", async () => {
      await mount(`${markup}${markup}`);
      const [first, second] = roots() as [HTMLElement, HTMLElement];
      pressKey(byLabel("src", first), "Enter");
      pressKey(byLabel("readme.md", second), "Enter");
      expect(byLabel("src", first).getAttribute("aria-selected")).toBe("true");
      expect(byLabel("readme.md", first).getAttribute("aria-selected")).toBe("false");
      expect(byLabel("src", second).getAttribute("aria-selected")).toBe("false");
      expect(byLabel("readme.md", second).getAttribute("aria-selected")).toBe("true");
      expect(tabbable(first)).toHaveLength(1);
      expect(tabbable(second)).toHaveLength(1);
    });

    it("normalizes the tab stop when an item is added at runtime", async () => {
      await mount(markup);
      root().insertAdjacentHTML(
        "beforeend",
        item("added.txt", 'aria-selected="false" tabindex="0"'),
      );
      await tick();
      expect(tabbable()).toHaveLength(1);
      expect(byLabel("src").tabIndex).toBe(0);
      expect(byLabel("added.txt").tabIndex).toBe(-1);
    });

    it("focuses but never selects an aria-disabled item", async () => {
      await mount(
        tree(`
          ${item("src", 'aria-selected="false" tabindex="0"')}
          ${item("readme.md", 'aria-disabled="true" aria-selected="false" tabindex="-1"')}`),
      );
      const selects = listen<{ item: HTMLElement }>("select");
      pressKey(byLabel("src"), "ArrowDown");
      expect(document.activeElement).toBe(byLabel("readme.md"));
      pressKey(byLabel("readme.md"), "Enter");
      click(byLabel("readme.md"));
      expect(byLabel("readme.md").getAttribute("aria-selected")).toBe("false");
      expect(selects).toEqual([]);
    });

    it("reverses ArrowRight / ArrowLeft under dir=rtl", async () => {
      // APG's Right Arrow opens a node or moves focus to its first child node, and
      // its Left Arrow closes a node or moves focus to its parent node. Those are
      // moves along the indentation, so they follow the writing direction, exactly
      // as horizontal roving does.
      await mount(
        tree(
          item(
            "src",
            'aria-expanded="false" aria-selected="false" tabindex="0"',
            `<ul role="group" data-stimeo--tree-view-target="group" hidden>
               ${item("child.ts", 'aria-selected="false" tabindex="-1"')}
             </ul>`,
          ),
        ),
      );
      // The authoring contract is `dir="rtl"` on an ancestor, but happy-dom does
      // not resolve that attribute into the computed style, so the direction is
      // set as an inline style instead. It goes on the tree, which is the element
      // the controller reads.
      root().style.direction = "rtl";

      // In RTL the *left* arrow is the one that moves toward the child level.
      pressKey(byLabel("src"), "ArrowLeft");
      expect(byLabel("src").getAttribute("aria-expanded")).toBe("true");

      pressKey(byLabel("src"), "ArrowRight");
      expect(byLabel("src").getAttribute("aria-expanded")).toBe("false");
    });

    it("reads the direction from the tree, not from the focused row", async () => {
      // The rule this pins: the tree lays the rows out, so a row carrying its own
      // `dir` must not change which arrow reaches the child level. An LTR path
      // inside an RTL browser is ordinary bidi authoring, and probing the focused
      // row instead would make one row's arrows mean the opposite of its
      // sibling's. It is also the only shape that tells `isRtl(this.element)`
      // apart from `isRtl(item)`: an inline `direction` on the tree otherwise
      // inherits to every row, so both answer the same and the decision goes
      // unpinned.
      await mount(
        tree(
          item(
            "src",
            'aria-expanded="false" aria-selected="false" tabindex="0"',
            `<ul role="group" data-stimeo--tree-view-target="group" hidden>
               ${item("child.ts", 'aria-selected="false" tabindex="-1"')}
             </ul>`,
          ),
        ),
      );
      root().style.direction = "rtl";
      byLabel("src").style.direction = "ltr"; // the row disagrees with its tree

      pressKey(byLabel("src"), "ArrowLeft"); // still "to the child level": the tree decides
      expect(byLabel("src").getAttribute("aria-expanded")).toBe("true");
    });

    it("disables the descendants of an aria-disabled branch", async () => {
      /** A disabled branch also disables its focusable descendants. */
      await mount(
        tree(
          item(
            "src",
            'aria-disabled="true" aria-expanded="true" aria-selected="false" tabindex="0"',
            `<ul role="group" data-stimeo--tree-view-target="group">
               ${item("child.ts", 'aria-selected="false" tabindex="-1"')}
             </ul>`,
          ),
        ),
      );
      const selects = listen<{ item: HTMLElement }>("select");

      click(byLabel("child.ts"));
      pressKey(byLabel("child.ts"), "Enter");

      expect(byLabel("child.ts").getAttribute("aria-selected")).toBe("false");
      expect(selects).toEqual([]);
    });

    it("still expands an aria-disabled branch", async () => {
      // The disabled state carries down, but *navigation* is a separate question:
      // ARIA leaves it to the application, and an `aria-disabled` item stays
      // reachable. Hiding a branch's contents would undo that discoverability.
      await mount(
        tree(
          item(
            "src",
            'aria-disabled="true" aria-expanded="false" aria-selected="false" tabindex="0"',
            `<ul role="group" data-stimeo--tree-view-target="group" hidden>
               ${item("child.ts", 'aria-selected="false" tabindex="-1"')}
             </ul>`,
          ),
        ),
      );

      pressKey(byLabel("src"), "ArrowRight");

      expect(byLabel("src").getAttribute("aria-expanded")).toBe("true");
    });

    it("still focuses a treeitem that carries no item target", async () => {
      await mount(
        tree(
          item(
            "src",
            'aria-expanded="true" aria-selected="false" tabindex="0"',
            `<ul role="group" data-stimeo--tree-view-target="group">
               <li role="treeitem" aria-selected="false" tabindex="-1"><span>ghost.ts</span></li>
             </ul>`,
          ),
        ),
      );
      const ghost = root().querySelector<HTMLElement>(
        "[role='group'] > [role='treeitem']",
      ) as HTMLElement;
      pressKey(byLabel("src"), "ArrowRight"); // expanded already -> step into the first child
      expect(document.activeElement).toBe(ghost);
      expect(ghost.tabIndex).toBe(-1); // the tree stays a single Tab stop
      expect(byLabel("src").tabIndex).toBe(0);
    });
  });

  describe("the authored initial selection", () => {
    const selectedLabels = () =>
      Array.from(document.querySelectorAll('[role="treeitem"][aria-selected="true"]')).map((el) =>
        (el.querySelector("span")?.textContent ?? "").trim(),
      );

    it("gives every item an explicit value", async () => {
      // An absent `aria-selected` means "not selectable" in ARIA, so a forgotten
      // attribute hides a selectable row from assistive technology. `connect()`
      // reconciles selection the same way it reconciles authored expansion.
      await mount(tree(`${item("a", 'tabindex="0"')}${item("b", "")}`));

      expect(
        Array.from(document.querySelectorAll('[role="treeitem"]')).map((el) =>
          el.getAttribute("aria-selected"),
        ),
      ).toEqual(["false", "false"]);
    });

    it("keeps the first of several selected items and drops the rest", async () => {
      await mount(
        tree(
          `${item("a", 'aria-selected="true" tabindex="0"')}${item("b", 'aria-selected="true"')}`,
        ),
      );

      expect(selectedLabels()).toEqual(["a"]);
    });

    it("re-establishes the baseline for an item added after connect", async () => {
      await mount(tree(`${item("a", 'aria-selected="true" tabindex="0"')}`));
      const root = document.querySelector('[role="tree"]') as HTMLElement;
      const late = document.createElement("li");
      late.setAttribute("role", "treeitem");
      late.setAttribute("aria-selected", "true");
      late.setAttribute("tabindex", "-1");
      late.setAttribute("data-stimeo--tree-view-target", "item");
      late.innerHTML = "<span>late</span>";
      root.appendChild(late);
      await tick();

      expect(selectedLabels()).toEqual(["a"]);
    });

    it("does not touch a role=treeitem without the item target", async () => {
      await mount(tree(`${item("a", 'aria-selected="true" tabindex="0"')}`));
      const root = document.querySelector('[role="tree"]') as HTMLElement;
      const stray = document.createElement("li");
      stray.setAttribute("role", "treeitem");
      stray.setAttribute("aria-selected", "true");
      stray.innerHTML = "<span>stray</span>";
      root.appendChild(stray);
      await tick();

      expect(stray.getAttribute("aria-selected")).toBe("true");
    });

    it("never lends a tab stop to an untargeted treeitem that refuses focus", async () => {
      // `#focusItem` has a fallback for a `role="treeitem"` outside roving
      // bookkeeping: it writes `tabindex="-1"` and focuses the element directly.
      // A destination that cannot take focus swallows the `focus()` silently, so
      // without the pre-check the tree is left advertising a tab stop on a row
      // the caret never reached.
      await mount(
        tree(
          item(
            "src",
            'aria-expanded="true" aria-selected="false" tabindex="0"',
            `<ul role="group" data-stimeo--tree-view-target="group">
               <button type="button" role="treeitem" id="ghost" disabled>ghost</button>
             </ul>`,
          ),
        ),
      );
      const parent = byLabel("src");
      parent.focus();

      pressKey(parent, "ArrowRight"); // steps into the first child, which is the ghost

      const ghost = document.querySelector("#ghost") as HTMLElement;
      expect(ghost.hasAttribute("tabindex")).toBe(false);
      expect(document.activeElement).toBe(parent);
    });
  });

  // --- Hidden form field ---

  describe("hidden form field", () => {
    let commits: ReturnType<typeof captureFieldCommits>;

    const withField = (selectedLabel: string | null = null) =>
      `<ul data-controller="stimeo--tree-view" role="tree" aria-label="Files">
        <input type="hidden" name="path" data-stimeo--tree-view-target="field" />
        ${item("src", `data-value="src" aria-selected="${selectedLabel === "src"}" tabindex="0"`)}
        ${item("readme.md", 'data-value="readme.md" aria-selected="false" tabindex="-1"')}
        ${item("no-value", 'aria-selected="false" tabindex="-1"')}
      </ul>`;

    const field = () =>
      document.querySelector<HTMLInputElement>(
        "[data-stimeo--tree-view-target='field']",
      ) as HTMLInputElement;

    beforeEach(() => {
      commits = captureFieldCommits();
    });

    afterEach(() => {
      commits.stop();
    });

    it("seeds the authored selection without reporting a commit", async () => {
      await mount(withField("src"));

      expect(field().value).toBe("src");
      expect(commits.seen).toEqual([]);
    });

    it("submits an empty value while nothing is selected", async () => {
      await mount(withField());

      expect(field().value).toBe("");
      expect(commits.seen).toEqual([]);
    });

    it("writes and reports once per selection the user made", async () => {
      await mount(withField());
      commits.clear();

      click(byLabel("readme.md"));

      expect(field().value).toBe("readme.md");
      expect(commits.seen).toEqual([field()]);
    });

    it("submits an empty value for a selected item that carries none", async () => {
      await mount(withField());
      commits.clear();

      click(byLabel("no-value"));

      expect(field().value).toBe("");
      expect(commits.seen).toEqual([]);
    });
  });

  // --- A selection the page moves ---

  describe("a selection the page moves", () => {
    /** A flat tree of `values`, each item carrying `data-value` and its label. */
    const flat = (values: readonly string[], selected: string | null) =>
      tree(`
        <input type="hidden" name="path" data-stimeo--tree-view-target="field" />
        ${values
          .map((value, index) =>
            item(
              value,
              `data-value="${value}" aria-selected="${value === selected}" tabindex="${
                index === 0 ? 0 : -1
              }"`,
            ),
          )
          .join("")}`);

    const field = () =>
      document.querySelector<HTMLInputElement>(
        "[data-stimeo--tree-view-target='field']",
      ) as HTMLInputElement;
    const selectedValues = () =>
      items()
        .filter((element) => element.getAttribute("aria-selected") === "true")
        .map((element) => element.dataset.value);

    /**
     * Records what the tree reports, in order: `select:<value>`,
     * `reconcile:<value>` (`none` for a `null` item) and `native` for the
     * field's bubbling `change`.
     */
    const record = (target: HTMLElement = root()) => {
      const seen: string[] = [];
      const value = (event: Event) =>
        (event as CustomEvent<{ item: HTMLElement | null }>).detail.item?.dataset.value ?? "none";
      target.addEventListener("stimeo--tree-view:select", (event) => {
        seen.push(`select:${value(event)}`);
      });
      target.addEventListener("stimeo--tree-view:reconcile", (event) => {
        seen.push(`reconcile:${value(event)}`);
      });
      target.addEventListener("change", () => seen.push("native"));
      return seen;
    };

    /** Collects, from here on, the values of the items whose `aria-selected` is written. */
    const itemWrites = () => {
      const writes: string[] = [];
      const probe = new MutationObserver((records) => {
        for (const entry of records) {
          const element = entry.target as HTMLElement;
          if (element.getAttribute("role") === "treeitem") writes.push(element.dataset.value ?? "");
        }
      });
      probe.observe(root(), {
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-selected"],
      });
      return writes;
    };

    /** What {@link witnessNoPass} writes into the field. */
    const UNTOUCHED = "untouched";

    /**
     * Writes over the field behind the tree's back. Only a pass or the user's
     * selection writes the field, so the value still being there after an await
     * shows that no pass ran in between.
     */
    const witnessNoPass = () => {
      field().value = UNTOUCHED;
    };

    it("writes only the items whose state a pass changes", async () => {
      await mount(flat(["a", "b", "c", "d", "e", "f"], "a"));
      const writes = itemWrites();

      byLabel("a").setAttribute("aria-selected", "false");
      byLabel("b").setAttribute("aria-selected", "true");
      await tick();

      // The two writes are the page's own; the pass settles on `b` without
      // rewriting the items it leaves as they are.
      expect(field().value).toBe("b");
      expect(writes).toEqual(["a", "b"]);
    });

    it("writes only the items a user selection changes", async () => {
      await mount(flat(["a", "b", "c", "d", "e", "f"], "a"));
      const writes = itemWrites();

      click(byLabel("d"));
      await tick();

      // The selection moves from `a` to `d`; the items that stay unselected are
      // not rewritten.
      expect(field().value).toBe("d");
      expect(writes).toEqual(["a", "d"]);
    });

    it("runs no second pass for the writes a pass makes", async () => {
      await mount(flat(["a", "b", "c"], "a"));
      root().addEventListener("stimeo--tree-view:reconcile", witnessNoPass, { once: true });

      byLabel("a").setAttribute("aria-selected", "false");
      byLabel("b").setAttribute("aria-selected", "true");
      byLabel("c").setAttribute("aria-selected", "true"); // the pass writes it back
      await tick();

      expect(selectedValues()).toEqual(["b"]);
      expect(field().value).toBe(UNTOUCHED);
    });

    /**
     * A tree of `a` (selected), `b` and `c`, where `c` holds a listbox: its options
     * `n1` and `n2` carry the attributes the tree watches, but they are not the
     * tree's items.
     */
    const treeWithNestedWidget = () =>
      tree(`
        <input type="hidden" name="path" data-stimeo--tree-view-target="field" />
        ${item("a", 'data-value="a" aria-selected="true" tabindex="0"')}
        ${item("b", 'data-value="b" aria-selected="false" tabindex="-1"')}
        ${item(
          "c",
          'data-value="c" aria-selected="false" tabindex="-1"',
          `<ul role="listbox" aria-label="Nested">
             <li id="n1" role="option" aria-selected="true">One</li>
             <li id="n2" role="option" aria-selected="false">Two</li>
           </ul>`,
        )}`);

    it("leaves a widget nested in an item to itself", async () => {
      await mount(treeWithNestedWidget());
      const seen = record();
      const writes = itemWrites();
      witnessNoPass();

      for (let turn = 0; turn < 10; turn += 1) {
        document.getElementById("n1")?.setAttribute("aria-selected", turn % 2 ? "true" : "false");
        document.getElementById("n2")?.setAttribute("aria-selected", turn % 2 ? "false" : "true");
        await tick();
      }

      // The nested options are not the tree's items: no pass runs, and no item is written.
      expect(field().value).toBe(UNTOUCHED);
      expect(writes).toEqual([]);

      // A move on one of the tree's own items is still reconciled.
      move("a", "b");
      await tick();
      expect(seen).toEqual(["reconcile:b"]);
      expect(field().value).toBe("b");
    });

    it("reconciles an item move that shares a batch with a nested widget's write", async () => {
      await mount(treeWithNestedWidget());
      const seen = record();

      document.getElementById("n1")?.setAttribute("aria-selected", "false");
      move("a", "b");
      document.getElementById("n2")?.setAttribute("aria-selected", "true");
      await tick();

      // The items' records sit between the nested options' in one batch, and they
      // still start the pass.
      expect(field().value).toBe("b");
      expect(seen).toEqual(["reconcile:b"]);
    });

    it("reports an in-place morph that moves the selection as reconcile", async () => {
      await mount(flat(["a", "b", "c"], "a"));
      const seen = record();

      byLabel("a").setAttribute("aria-selected", "false");
      byLabel("b").setAttribute("aria-selected", "true");
      await tick();

      expect(field().value).toBe("b");
      expect(seen).toEqual(["reconcile:b"]);
    });

    it("reports the removal of the selected item as a reconcile with no item", async () => {
      await mount(flat(["a", "b", "c"], "b"));
      const details: Array<{ item: HTMLElement | null }> = [];
      root().addEventListener("stimeo--tree-view:reconcile", (event) => {
        details.push((event as CustomEvent<{ item: HTMLElement | null }>).detail);
      });
      const seen = record();

      removeItem(byLabel("b"));
      await tick();

      expect(field().value).toBe("");
      expect(seen).toEqual(["reconcile:none"]);
      expect(details).toEqual([{ item: null }]);
    });

    it("hands the selection to a selected item that arrives ahead of it", async () => {
      await mount(flat(["a", "b", "c"], "b"));
      const seen = record();

      byLabel("a").insertAdjacentHTML(
        "afterend",
        item("z", 'data-value="z" aria-selected="true" tabindex="-1"'),
      );
      controller().itemTargetConnected();
      await tick();

      expect(selectedValues()).toEqual(["z"]);
      expect(field().value).toBe("z");
      expect(seen).toEqual(["reconcile:z"]);
    });

    it("follows a morph of the selected item's value", async () => {
      await mount(flat(["a", "b"], "a"));
      const seen = record();

      byLabel("a").setAttribute("data-value", "a2");
      await tick();

      expect(field().value).toBe("a2");
      expect(seen).toEqual(["reconcile:a2"]);
    });

    it("keeps one selected item after an in-place morph adds a second", async () => {
      await mount(flat(["a", "b"], "a"));
      const seen = record();

      byLabel("b").setAttribute("aria-selected", "true");
      await tick();

      expect(selectedValues()).toEqual(["a"]);
      expect(field().value).toBe("a");
      expect(seen).toEqual([]);
    });

    it("reports nothing when the page leaves the selection where it was", async () => {
      await mount(flat(["a", "b", "c"], "a"));
      const seen = record();

      removeItem(byLabel("c"));
      root().insertAdjacentHTML("beforeend", item("d", 'data-value="d" aria-selected="false"'));
      controller().itemTargetConnected();
      await tick();

      expect(field().value).toBe("a");
      expect(seen).toEqual([]);
    });

    it("seeds a replaced field without reporting", async () => {
      await mount(flat(["a", "b"], "b"));
      const seen = record();

      const replacement = document.createElement("input");
      replacement.type = "hidden";
      replacement.name = "path";
      replacement.setAttribute("data-stimeo--tree-view-target", "field");
      field().replaceWith(replacement);
      controller().fieldTargetConnected();
      await tick();

      expect(replacement.value).toBe("b");
      expect(seen).toEqual([]);
    });

    it("seeds a field added after connect without reporting", async () => {
      await mount(flat(["a", "b"], "b"));
      field().remove();
      await tick();
      const seen = record();

      // Only the field arrives, so its own callback alone brings the pass.
      const late = document.createElement("input");
      late.type = "hidden";
      late.name = "path";
      late.setAttribute("data-stimeo--tree-view-target", "field");
      root().prepend(late);
      controller().fieldTargetConnected();
      await tick();

      expect(late.value).toBe("b");
      expect(seen).toEqual([]);
    });

    it("reflects the selection into a field that stays after an earlier one leaves", async () => {
      await mount(flat(["a", "b"], "b"));
      const seen = record();
      const original = field();
      const successor = original.cloneNode() as HTMLInputElement;
      successor.value = "";
      original.after(successor);
      await tick();
      original.remove();
      await tick();

      expect(field()).toBe(successor);
      expect(successor.value).toBe("b");
      // The field that stays is brought to the selection silently.
      expect(seen).toEqual([]);
    });

    it("keeps selecting when the sole field leaves", async () => {
      await mount(flat(["a", "b"], "b"));
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const former = field();
        former.remove();
        await tick();
        expect(() => controller().fieldTargetDisconnected(former)).not.toThrow();
        await tick();
        expect(errors).not.toHaveBeenCalled();
      } finally {
        errors.mockRestore();
      }

      controller().select(items()[0] as HTMLElement);
      expect(selectedValues()).toEqual(["a"]);
    });

    it("reports nothing on connect, whatever the authored selection", async () => {
      document.body.innerHTML = flat(["a", "b"], null).replace(
        'data-value="b" aria-selected="false"',
        'data-value="b" aria-selected="true"',
      );
      const seen = record();
      application = Application.start();
      application.register("stimeo--tree-view", TreeViewController);
      await tick();

      expect(field().value).toBe("b");
      expect(seen).toEqual([]);
    });

    it("reports a user selection as select alone", async () => {
      await mount(flat(["a", "b"], "a"));
      const seen = record();

      click(byLabel("b"));
      await tick();

      expect(seen).toEqual(["native", "select:b"]);
    });

    it("reports one batch of page changes once, with the settled selection", async () => {
      await mount(flat(["a", "b", "c"], "a"));
      const seen = record();

      byLabel("a").setAttribute("aria-selected", "false");
      removeItem(byLabel("c"));
      byLabel("b").setAttribute("aria-selected", "true");
      await tick();

      expect(field().value).toBe("b");
      expect(seen).toEqual(["reconcile:b"]);
    });

    it("reports what a select subscriber moves right away as reconcile", async () => {
      await mount(flat(["a", "b", "c"], "a"));
      const seen = record();
      root().addEventListener(
        "stimeo--tree-view:select",
        () => {
          byLabel("b").setAttribute("aria-selected", "false");
          byLabel("c").setAttribute("aria-selected", "true");
        },
        { once: true },
      );

      click(byLabel("b"));
      await tick();

      expect(field().value).toBe("c");
      expect(seen).toEqual(["native", "select:b", "reconcile:c"]);
    });

    /** Moves the selection from `from` to `to` the way a morph does, in place. */
    const move = (from: string, to: string) => {
      byLabel(from).setAttribute("aria-selected", "false");
      byLabel(to).setAttribute("aria-selected", "true");
    };

    /** Rewrites an unselected item's state unchanged: a pass that moves nothing. */
    const unrelatedPass = (value: string) => {
      byLabel(value).setAttribute("aria-selected", "false");
    };

    it("measures page moves against the selection the user made", async () => {
      await mount(flat(["a", "b", "c"], "a"));
      const seen = record();

      click(byLabel("b"));
      await tick();
      unrelatedPass("c");
      await tick();
      move("b", "a"); // the page puts back the item the user left
      await tick();

      expect(field().value).toBe("a");
      expect(seen).toEqual(["native", "select:b", "reconcile:a"]);
    });

    it("measures page moves against the last reconcile", async () => {
      await mount(flat(["a", "b", "c"], "a"));
      const seen = record();

      move("a", "b");
      await tick();
      unrelatedPass("c");
      await tick();
      move("b", "a");
      await tick();

      expect(field().value).toBe("a");
      expect(seen).toEqual(["reconcile:b", "reconcile:a"]);
    });

    it("reports and mirrors what a reconcile subscriber moves right away", async () => {
      await mount(flat(["a", "b", "c"], "a"));
      const seen = record();
      root().addEventListener("stimeo--tree-view:reconcile", () => move("b", "c"), {
        once: true,
      });

      move("a", "b");
      await tick();

      // The subscriber's move comes after the report, so the next pass settles it.
      expect(field().value).toBe("c");
      expect(seen).toEqual(["reconcile:b", "reconcile:c"]);
    });

    it("measures later passes against a selection a reconcile subscriber makes", async () => {
      await mount(flat(["a", "b", "c", "d"], "a"));
      const seen = record();
      root().addEventListener("stimeo--tree-view:reconcile", () => click(byLabel("d")), {
        once: true,
      });

      move("a", "b");
      await tick();
      unrelatedPass("c");
      await tick();

      // The report settled `b` before the subscriber selected `d`, so `d` stays settled.
      expect(field().value).toBe("d");
      expect(seen).toEqual(["reconcile:b", "native", "select:d"]);
    });

    it("mirrors the field before a reconcile subscriber reads it", async () => {
      await mount(flat(["a", "b"], "a"));
      const read: string[] = [];
      root().addEventListener("stimeo--tree-view:reconcile", () => read.push(field().value));

      move("a", "b");
      await tick();

      expect(read).toEqual(["b"]);
    });

    it("never takes its own writes for the page's", async () => {
      await mount(flat(["a", "b"], "a"));
      const writes = itemWrites();

      click(byLabel("b"));
      witnessNoPass();
      await tick();

      // The selection writes the two items it changes, once each, and its own
      // writes start no pass.
      expect(writes).toEqual(["a", "b"]);
      expect(field().value).toBe(UNTOUCHED);
    });

    it("drops a queued pass when disconnected", async () => {
      await mount(flat(["a", "b"], "a"));
      const seen = record();

      byLabel("a").setAttribute("aria-selected", "false");
      byLabel("b").setAttribute("aria-selected", "true");
      controller().itemTargetConnected(); // queues the selection pass
      controller().disconnect();
      await tick();

      expect(field().value).toBe("a");
      expect(seen).toEqual([]);
    });

    it("lets go of the items when disconnected, so a reconnect starts quiet", async () => {
      await mount(flat(["a", "b"], "a"));
      const instance = controller();

      instance.disconnect();
      byLabel("a").setAttribute("aria-selected", "false");
      byLabel("b").setAttribute("aria-selected", "true");
      instance.connect();
      expect(field().value).toBe("b");
      witnessNoPass();
      const written = await changedAttributes(root(), async () => {
        for (let turn = 0; turn < 10; turn += 1) await flushMicrotasks();
      });

      // Nothing watched the items while disconnected, so no pass runs for those writes.
      expect(written).toEqual([]);
      expect(field().value).toBe(UNTOUCHED);
    });

    it("stops watching the items once disconnected", async () => {
      await mount(flat(["a", "b"], "a"));
      const seen = record();

      controller().disconnect();
      byLabel("a").setAttribute("aria-selected", "false");
      byLabel("b").setAttribute("aria-selected", "true");
      await tick();

      expect(field().value).toBe("a");
      expect(seen).toEqual([]);
    });
  });
});

/**
 * The label of a row is the row's own text, never the branch under it. Folding an
 * expanded subtree in would let a child's text answer for its parent — and the
 * parent sits earlier in the visible order, so it would win the match.
 */
describe("TreeViewController typeahead naming", () => {
  let application: Application;

  beforeEach(async () => {
    // Visible order: the blank-labelled parent, its child "zeta", then "beta".
    // Typing from "beta" wraps onto the parent *before* the child, so a parent
    // that borrowed its child's name would answer first.
    document.body.innerHTML = tree(`
      ${item(
        " ",
        'aria-expanded="true" aria-selected="false" tabindex="-1"',
        `<ul role="group" data-stimeo--tree-view-target="group">
          ${item("zeta", 'aria-selected="false" tabindex="-1"')}
        </ul>`,
      )}
      ${item("beta", 'aria-selected="false" tabindex="0"')}`);
    application = Application.start();
    application.register("stimeo--tree-view", TreeViewController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("does not let an expanded child's text name its parent", () => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    const [parent, child, sibling] = rows;
    if (!parent || !child || !sibling) throw new Error("fixture lost a row");

    pressKey(sibling, "z");

    expect(document.activeElement).toBe(child);
    expect(document.activeElement).not.toBe(parent);
  });
});

/** Verifies settled-state comparisons and synchronous nested commits. */
describe("TreeViewController settled reports", () => {
  let application: Application;
  const root = () =>
    document.querySelector<HTMLElement>('[data-controller="stimeo--tree-view"]') as HTMLElement;
  const items = () =>
    Array.from(root().querySelectorAll<HTMLElement>('[data-stimeo--tree-view-target="item"]'));
  const act = (index: number) => {
    items()[index]?.click();
  };
  const write = (index: number) => {
    items().forEach((item, position) => {
      item.setAttribute("aria-selected", String(position === index));
    });
  };
  const submitted = () =>
    Array.from(root().querySelectorAll<HTMLInputElement>("input"))
      .map((field) => field.value)
      .join(",");
  const record = () => {
    const seen: string[] = [];
    for (const name of ["select", "reconcile"])
      root().addEventListener(`stimeo--tree-view:${name}`, (event) => {
        const detail = (event as CustomEvent<{ item: HTMLElement | null }>).detail;
        seen.push(`${name}:${detail.item?.dataset.value ?? ""}`);
      });
    return seen;
  };
  beforeEach(async () => {
    document.body.innerHTML = `<div role="tree" data-controller="stimeo--tree-view"><li role="treeitem" aria-selected="true" tabindex="0" data-value="a" data-stimeo--tree-view-target="item" data-action="click->stimeo--tree-view#select">a</li><li role="treeitem" aria-selected="false" tabindex="-1" data-value="b" data-stimeo--tree-view-target="item" data-action="click->stimeo--tree-view#select">b</li><li role="treeitem" aria-selected="false" tabindex="-1" data-value="c" data-stimeo--tree-view-target="item" data-action="click->stimeo--tree-view#select">c</li><input type="hidden" data-stimeo--tree-view-target="field"></div>`;
    application = Application.start();
    application.register("stimeo--tree-view", TreeViewController);
    await tick();
  });
  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });
  it("leaves composing arrows and activation untouched", () => {
    const first = items()[0] as HTMLElement;
    first.focus();
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--tree-view",
    ) as TreeViewController;
    first.addEventListener("keydown", (event) => instance.onKeydown(event));
    const event = pressKey(first, "ArrowDown", { isComposing: true });
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(first);
  });
  it("leaves descendants of a native control to that control", () => {
    const seen = record();
    const second = items()[1] as HTMLElement;
    second.insertAdjacentHTML("beforeend", "<button><span>Nested action</span></button>");
    second.querySelector("span")?.click();
    expect(seen).toEqual([]);
    expect(submitted()).toBe("a");
  });
  it("leaves an inherited editing surface to the editor", () => {
    const seen = record();
    root().setAttribute("contenteditable", "true");
    act(1);
    expect(seen).toEqual([]);
    expect(submitted()).toBe("a");
  });
  it("ignores a toggle whose target is outside this tree", () => {
    const outside = document.createElement("div");
    outside.setAttribute("role", "treeitem");
    outside.setAttribute("aria-expanded", "false");
    outside.innerHTML = '<div role="group" hidden></div>';
    document.body.append(outside);
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--tree-view",
    ) as TreeViewController;
    outside.addEventListener("click", (event) => instance.toggle(event));
    outside.click();
    expect(outside.getAttribute("aria-expanded")).toBe("false");
  });
  it("ignores focus leaving the root outside any row", async () => {
    root().tabIndex = -1;
    root().focus();
    const external = document.createElement("button");
    document.body.append(external);
    external.focus();
    await tick();
    expect(document.activeElement).toBe(external);
  });
  it("preserves focus in an external row when an owned row disappears", async () => {
    const element = root();
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--tree-view",
    ) as TreeViewController;
    instance.disconnect();
    const outside = document.createElement("div");
    outside.setAttribute("role", "treeitem");
    outside.tabIndex = 0;
    document.body.append(outside);
    outside.focus();
    instance.connect();
    items()[0]?.remove();
    await tick();
    expect(document.activeElement).toBe(outside);
  });
  it("does not normalize a target callback after disconnect", () => {
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--tree-view",
    ) as TreeViewController;
    instance.disconnect();
    items().forEach((item) => {
      item.tabIndex = 0;
    });
    instance.itemTargetConnected();
    expect(items().map((item) => item.tabIndex)).toEqual([0, 0, 0]);
  });
  it("forgets focus lost with the final row before that node is reused", async () => {
    const first = items()[0] as HTMLElement;
    const second = items()[1] as HTMLElement;
    for (const item of items().slice(1)) item.remove();
    await tick();
    first.focus();
    first.remove();
    await tick();
    root().append(first, second);
    await tick();
    first.remove();
    await tick();
    expect(document.activeElement).toBe(document.body);
  });
  it("retains the focused row while focus moves into its nested control", async () => {
    const first = items()[0] as HTMLElement;
    const second = items()[1] as HTMLElement;
    first.insertAdjacentHTML("beforeend", "<button>Nested</button>");
    first.focus();
    first.querySelector("button")?.focus();
    await tick();
    first.remove();
    await tick();
    expect(document.activeElement).toBe(second);
  });
  it("does not relocate a tab stop outside a collapsed group before toggle delivery", () => {
    const first = items()[0] as HTMLElement;
    const second = items()[1] as HTMLElement;
    first.setAttribute("aria-expanded", "true");
    first.insertAdjacentHTML(
      "beforeend",
      '<div role="group"><div role="treeitem">Child</div></div>',
    );
    second.focus();
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--tree-view",
    ) as TreeViewController;
    second.addEventListener("keydown", (event) => instance.onKeydown(event));
    pressKey(second, "Home");
    pressKey(second, "End");
    const last = items()[2] as HTMLElement;
    const external = document.createElement("button");
    document.body.append(external);
    external.focus();
    const observed: number[] = [];
    root().addEventListener("stimeo--tree-view:toggle", () => observed.push(last.tabIndex));
    first.addEventListener("dblclick", (event) => instance.toggle(event));
    first.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(observed).toEqual([0]);
  });
  it("does not create expanded state when a leaf receives the child arrow", () => {
    const second = items()[1] as HTMLElement;
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--tree-view",
    ) as TreeViewController;
    second.addEventListener("keydown", (event) => instance.onKeydown(event));
    pressKey(second, "ArrowRight");
    expect(second.hasAttribute("aria-expanded")).toBe(false);
  });
  it("does not enter a child group the page explicitly hides", () => {
    const first = items()[0] as HTMLElement;
    first.setAttribute("aria-expanded", "true");
    first.insertAdjacentHTML(
      "beforeend",
      '<div role="group" hidden><div role="treeitem" data-stimeo--tree-view-target="item" tabindex="-1">Child</div></div>',
    );
    first.focus();
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--tree-view",
    ) as TreeViewController;
    first.addEventListener("keydown", (event) => instance.onKeydown(event));
    pressKey(first, "ArrowRight");
    expect(document.activeElement).toBe(first);
    expect(first.tabIndex).toBe(0);
  });
  it("includes an undelivered page write in the user's settled change", async () => {
    const seen = record();
    write(1);
    act(1);
    await tick();
    expect(seen).toEqual(["select:b"]);
    expect(submitted()).toBe("b");
  });
  it("publishes nothing when the action returns to the last settled selection", async () => {
    const seen = record();
    let native = 0;
    root().addEventListener("change", () => {
      native += 1;
    });
    write(1);
    act(0);
    await tick();
    expect(seen).toEqual([]);
    expect(native).toBe(0);
    expect(submitted()).toBe("a");
  });
  it("mirrors a replacement field before an unchanged selection returns", async () => {
    const seen = record();
    const field = root().querySelector('[data-stimeo--tree-view-target="field"]');
    const replacement = document.createElement("input");
    replacement.type = "hidden";
    replacement.setAttribute("data-stimeo--tree-view-target", "field");
    field?.replaceWith(replacement);
    let native = 0;
    replacement.addEventListener("change", () => {
      native += 1;
    });
    write(1);
    act(0);
    expect(replacement.value).toBe("a");
    expect(native).toBe(0);
    expect(seen).toEqual([]);
    await tick();
    expect(submitted()).toBe("a");
    expect(native).toBe(0);
    expect(seen).toEqual([]);
  });
  it("drops the outer report after a native subscriber commits a newer selection", async () => {
    const seen = record();
    let spent = false;
    root().addEventListener("change", () => {
      if (spent) return;
      spent = true;
      act(2);
    });
    act(1);
    await tick();
    expect(seen).toEqual(["select:c"]);
    expect(submitted()).toBe("c");
  });
  it("keeps the outer report when a native subscriber only reads the selection", async () => {
    const seen = record();
    const reads: string[] = [];
    root().addEventListener("change", () => reads.push(submitted()));
    act(1);
    await tick();
    expect(reads).toEqual(["b"]);
    expect(seen).toEqual(["select:b"]);
  });
  it("keeps the outer report when a native subscriber confirms the same selection", async () => {
    const seen = record();
    let spent = false;
    root().addEventListener("change", () => {
      if (spent) return;
      spent = true;
      act(1);
    });
    act(1);
    await tick();
    expect(seen).toEqual(["select:b"]);
    expect(submitted()).toBe("b");
  });
});

/** Explicit target calls share the DOM action while retaining their own provenance. */
describe("TreeViewController target API", () => {
  let application: Application;
  const element = (id: string): HTMLElement => {
    const found = document.getElementById(id);
    if (!found) throw new Error(`Missing API fixture ${id}`);
    return found;
  };
  const instance = (): TreeViewController =>
    application.getControllerForElementAndIdentifier(
      element("api-root"),
      "stimeo--tree-view",
    ) as TreeViewController;
  beforeEach(async () => {
    document.body.innerHTML = `<button id="api-outside">Outside</button><div id="api-root" data-controller="stimeo--tree-view" role="tree"><div id="api-a" data-stimeo--tree-view-target="item" role="treeitem" tabindex="-1" aria-selected="false" data-action="click->stimeo--tree-view#select"><span>a</span></div><div id="api-b" data-stimeo--tree-view-target="item" role="treeitem" tabindex="-1" aria-selected="false" data-action="click->stimeo--tree-view#select"><span>b</span></div><input type="hidden" data-stimeo--tree-view-target="field"></div>`;
    application = Application.start();
    application.register("stimeo--tree-view", TreeViewController);
    await tick();
  });
  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("selects an item from a DOM click as the positive control", () => {
    const reports: Array<{ reason?: string }> = [];
    element("api-root").addEventListener("stimeo--tree-view:select", (event) => {
      reports.push((event as CustomEvent<{ reason?: string }>).detail);
    });
    element("api-b").click();
    expect(element("api-b").getAttribute("aria-selected")).toBe("true");
    expect(reports).toHaveLength(1);
  });

  it.each([false, true])(
    "accepts an owned target or its descendant (%s) through the element API",
    (descendant) => {
      const reports: Array<{ reason?: string }> = [];
      element("api-root").addEventListener("stimeo--tree-view:select", (event) => {
        reports.push((event as CustomEvent<{ reason?: string }>).detail);
      });
      element("api-b").click();
      expect(element("api-b").getAttribute("aria-selected")).toBe("true");
      expect(reports).toHaveLength(1);
      element("api-outside").focus();
      const target = descendant ? element("api-a").querySelector("span") : element("api-a");
      if (!(target instanceof HTMLElement)) throw new Error("Missing API descendant");
      instance().select(target);
      expect(element("api-a").getAttribute("aria-selected")).toBe("true");
      expect(document.activeElement).toBe(element("api-outside"));
      expect(reports.at(-1)?.reason).toBe("api");
      expect(reports[0]?.reason).toBe("user");
    },
  );
  it.each(["foreign", "undeclared", "detached", "nested"])(
    "rejects %s targets through element and Event entry points before accepting an owned target",
    (kind) => {
      const reports: unknown[] = [];
      element("api-root").addEventListener("stimeo--tree-view:select", (event) => {
        reports.push((event as CustomEvent<unknown>).detail);
      });
      const invalid = element("api-b").cloneNode(true);
      if (!(invalid instanceof HTMLElement)) throw new Error("Missing cloned target");
      invalid.id = "api-invalid";
      invalid.removeAttribute("data-action");
      if (kind === "foreign") document.body.append(invalid);
      if (kind === "undeclared") {
        invalid.removeAttribute("data-stimeo--tree-view-target");
        element("api-root").append(invalid);
      }
      if (kind === "nested") {
        const nested = document.createElement("div");
        nested.setAttribute("data-controller", "stimeo--tree-view");
        nested.append(invalid);
        element("api-a").append(nested);
      }
      element("api-outside").focus();
      const before = element("api-root").innerHTML;
      instance().select(invalid);
      invalid.addEventListener("probe", (event) => instance().select(event));
      invalid.dispatchEvent(new Event("probe"));
      expect(element("api-root").innerHTML).toBe(before);
      expect(reports).toEqual([]);
      expect(document.activeElement).toBe(element("api-outside"));
      instance().select(element("api-b"));
      expect(element("api-b").getAttribute("aria-selected")).toBe("true");
      expect(reports).toHaveLength(1);
    },
  );

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
    ["click", "user"],
  ])("retains %s Event provenance for an action bound on a target descendant", (type, reason) => {
    const reports: Array<{ reason: string }> = [];
    element("api-root").addEventListener("stimeo--tree-view:select", (event) => {
      reports.push((event as CustomEvent<{ reason: string }>).detail);
    });
    const child = element("api-b").querySelector("span");
    if (!(child instanceof HTMLElement)) throw new Error("Missing action descendant");
    child.addEventListener(type, (event) => instance().select(event));
    child.dispatchEvent(new Event(type));
    expect(element("api-b").getAttribute("aria-selected")).toBe("true");
    expect(reports.map((detail) => detail.reason)).toEqual([reason]);
  });

  it.each([false, true])(
    "selects through API with conditional focus and an updated tab stop (%s)",
    (inside) => {
      (inside ? element("api-a") : element("api-outside")).focus();
      instance().select(element("api-b"));
      expect(document.activeElement).toBe(inside ? element("api-b") : element("api-outside"));
      expect(element("api-b").tabIndex).toBe(0);
      expect(element("api-a").tabIndex).toBe(-1);
    },
  );

  it.each(["control", "group"])(
    "leaves %s clicks to the nested gesture but accepts its explicit API descendant",
    (kind) => {
      const descendant = document.createElement(kind === "control" ? "button" : "div");
      if (kind === "group") descendant.setAttribute("role", "group");
      element("api-b").append(descendant);
      const reports: Array<{ reason: string }> = [];
      element("api-root").addEventListener("stimeo--tree-view:select", (event) => {
        reports.push((event as CustomEvent<{ reason: string }>).detail);
      });
      descendant.click();
      expect(element("api-b").getAttribute("aria-selected")).toBe("false");
      expect(reports).toEqual([]);
      instance().select(descendant);
      expect(element("api-b").getAttribute("aria-selected")).toBe("true");
      expect(reports.map((detail) => detail.reason)).toEqual(["api"]);
    },
  );

  it.each([false, true])(
    "toggles an owned parent descendant and preserves external focus (%s)",
    (inside) => {
      const group = document.createElement("div");
      group.setAttribute("role", "group");
      group.setAttribute("data-stimeo--tree-view-target", "group");
      group.hidden = true;
      element("api-b").append(group);
      element("api-b").setAttribute("aria-expanded", "false");
      const reports: Array<{ item: HTMLElement; expanded: boolean; reason: string }> = [];
      element("api-root").addEventListener("stimeo--tree-view:toggle", (event) => {
        reports.push(
          (event as CustomEvent<{ item: HTMLElement; expanded: boolean; reason: string }>).detail,
        );
      });
      (inside ? element("api-a") : element("api-outside")).focus();
      instance().toggle(group);
      expect(group.hidden).toBe(false);
      expect(reports).toEqual([{ item: element("api-b"), expanded: true, reason: "api" }]);
      expect(document.activeElement).toBe(inside ? element("api-b") : element("api-outside"));
      expect(element("api-b").tabIndex).toBe(0);
    },
  );

  it("rejects a nested origin even when the Event handler belongs to an owned outer target", () => {
    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--tree-view");
    const child = document.createElement("span");
    child.setAttribute("data-stimeo--tree-view-target", "item");
    nested.append(child);
    element("api-b").append(nested);
    const reports = vi.fn();
    element("api-root").addEventListener("stimeo--tree-view:select", reports);
    const before = element("api-root").innerHTML;
    element("api-b").addEventListener("probe", (event) => instance().select(event));
    child.dispatchEvent(new Event("probe", { bubbles: true }));
    expect(element("api-root").innerHTML).toBe(before);
    expect(reports).not.toHaveBeenCalled();
    instance().select(element("api-b"));
    expect(reports).toHaveBeenCalledOnce();
  });
  it("keeps native field publication ahead of a reentrant API report and discards the replaced outer report", async () => {
    element("api-a").setAttribute("data-value", "a");
    element("api-b").setAttribute("data-value", "b");
    const seen: string[] = [];
    const submitted = (): string =>
      element("api-root").querySelector<HTMLInputElement>("input")?.value ?? "";
    let reentered = false;
    element("api-root").addEventListener("change", () => {
      seen.push(`native:${submitted()}`);
      if (reentered) return;
      reentered = true;
      instance().select(element("api-a"));
    });
    element("api-root").addEventListener("stimeo--tree-view:select", (event) => {
      const detail = (event as CustomEvent<{ reason: string }>).detail;
      seen.push(`${detail.reason}:${submitted()}`);
    });
    element("api-b").click();
    await tick();
    expect(seen).toEqual(["native:b", "native:a", "api:a"]);
    expect(submitted()).toBe("a");
  });
  it.each([
    ["api", "inside", "unchanged"],
    ["api", "inside", "outside"],
    ["event", "inside", "outside"],
    ["api", "outside", "inside"],
  ] as const)(
    "rechecks synchronous toggle subscriber focus for %s from %s to %s",
    (source, initial, destination) => {
      const group = document.createElement("div");
      group.setAttribute("role", "group");
      group.setAttribute("data-stimeo--tree-view-target", "group");
      group.hidden = true;
      const parent = element("api-b");
      parent.append(group);
      parent.setAttribute("aria-expanded", "false");
      const first = element("api-a");
      const outside = element("api-outside");
      (initial === "inside" ? first : outside).focus();
      const reasons: string[] = [];
      element("api-root").addEventListener("stimeo--tree-view:toggle", (event) => {
        reasons.push((event as CustomEvent<{ reason: string }>).detail.reason);
        if (destination === "outside") outside.focus();
        if (destination === "inside") first.focus();
      });
      if (source === "api") instance().toggle(parent);
      else {
        parent.addEventListener("probe", (event) => instance().toggle(event));
        parent.dispatchEvent(new Event("probe"));
      }
      const expected =
        source === "event" || destination === "unchanged"
          ? parent
          : destination === "outside"
            ? outside
            : first;
      expect(document.activeElement).toBe(expected);
      expect(group.hidden).toBe(false);
      expect(parent.getAttribute("aria-expanded")).toBe("true");
      expect(parent.tabIndex).toBe(0);
      expect(first.tabIndex).toBe(-1);
      expect(reasons).toEqual([source === "api" ? "api" : "user"]);
    },
  );
  it("ignores toggling an undeclared host before accepting an owned parent", () => {
    const group = document.createElement("div");
    group.setAttribute("role", "group");
    group.setAttribute("data-stimeo--tree-view-target", "group");
    group.hidden = true;
    element("api-b").append(group);
    element("api-b").setAttribute("aria-expanded", "false");
    const reports = vi.fn();
    element("api-root").addEventListener("stimeo--tree-view:toggle", reports);
    expect(() => instance().toggle(element("api-root"))).not.toThrow();
    expect(group.hidden).toBe(true);
    expect(reports).not.toHaveBeenCalled();
    instance().toggle(element("api-b"));
    expect(group.hidden).toBe(false);
    expect(reports).toHaveBeenCalledOnce();
  });

  it("rejects an unmarked toggle inside a nested scope before accepting the owned parent", () => {
    const group = document.createElement("div");
    group.setAttribute("role", "group");
    group.setAttribute("data-stimeo--tree-view-target", "group");
    group.hidden = true;
    element("api-b").append(group);
    element("api-b").setAttribute("aria-expanded", "false");
    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--tree-view");
    const child = document.createElement("span");
    nested.append(child);
    element("api-b").append(nested);
    const reports = vi.fn();
    element("api-root").addEventListener("stimeo--tree-view:toggle", reports);
    instance().toggle(child);
    expect(group.hidden).toBe(true);
    expect(reports).not.toHaveBeenCalled();
    instance().toggle(element("api-b"));
    expect(group.hidden).toBe(false);
    expect(reports).toHaveBeenCalledOnce();
  });

  it("leaves a text-node keyboard origin untouched while an element origin navigates", () => {
    const owned = element("api-a");
    const text = document.createTextNode("Text action origin");
    owned.append(text);
    const errors: unknown[] = [];
    const targets: Array<EventTarget | null> = [];
    owned.addEventListener("keydown", (event) => {
      targets.push(event.target);
      try {
        instance().onKeydown(event);
      } catch (error) {
        errors.push(error);
      }
    });
    owned.focus();
    /** A text-node origin cannot hold focus and must reach the ownership guard unchanged. */
    const rejected = typeKey(text, "End");
    expect(targets).toEqual([text]);
    expect(errors).toEqual([]);
    expect(rejected.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(owned);
    const accepted = pressKey(owned, "End");
    expect(errors).toEqual([]);
    expect(accepted.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(element("api-b"));
  });
});

/** What TreeViewController writes, or reads, while the token of one of its targets is briefly away. */
describe("TreeViewController with a target that is briefly not one", () => {
  gap.describeTargetGap([
    ...gap.gapCases(
      "tree-view",
      TreeViewController,
      (part) => `
    <ul role="tree" aria-label="Files">
      <li ${part("item", "a")} role="treeitem" aria-selected="false" data-value="a">A</li>
      <li ${part("item", "b")} role="treeitem" aria-selected="false" data-value="b">B</li>
    </ul>
    <input ${part("field")} type="hidden">`,
      "",
      {
        field: gap.mirrored(
          ".value",
          (controller) => void controller.select?.(byId("a")),
          (controller) => void controller.select?.(byId("b")),
        ),
      },
    ),
  ]);
});
