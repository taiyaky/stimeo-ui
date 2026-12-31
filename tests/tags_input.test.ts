import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TagsInputController } from "../src/controllers/tags_input_controller";
import { announcesAfterFocus } from "../src/utils/announce";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { captureFieldCommits } from "./helpers/field_commits";
import { press as keyboardPress, keyEvent } from "./helpers/keyboard";
import { captureSpeech } from "./helpers/speech";
import { captureStateEvents } from "./helpers/state_events";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { flushMicrotasks, tick } from "./helpers/timing";

const tagTemplate = `
    <template data-stimeo--tags-input-target="tagTemplate">
      <li role="listitem" data-stimeo--tags-input-target="tag">
        <span data-stimeo--tags-input-target="label"></span>
        <button type="button" tabindex="-1" aria-label="Remove {label}"
                data-stimeo--tags-input-target="remove">×</button>
      </li>
    </template>`;

const markup = (attrs = "", template = tagTemplate, initialTags = "") => `
  <div data-controller="stimeo--tags-input" ${attrs}>
    <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags">${initialTags}</ul>
    <input type="text" aria-label="Add tag" aria-describedby="tags-help"
           data-stimeo--tags-input-target="input"
           data-action="keydown->stimeo--tags-input#onKeydown" />
    <span id="tags-help" hidden>Add a tag with Enter or comma</span>
    <div data-stimeo--tags-input-target="fields"></div>
${template}
  </div>`;

/**
 * Behavioral tests for {@link TagsInputController}: commit on Enter/delimiter,
 * empty/duplicate/max rejection, Backspace deletion, chip roving navigation,
 * hidden-field mirroring, focus hand-off, and the `change`/`reject` events.
 */
describe("TagsInputController", () => {
  let application: Application;
  let announcements: Array<{ message: string; assertive: boolean }>;

  const onAnnouncement = (event: Event) => {
    announcements.push((event as CustomEvent).detail);
  };

  beforeEach(() => {
    announcements = [];
    window.addEventListener("stimeo--announcer:announce", onAnnouncement);
  });

  const mount = async (attrs = "", template = tagTemplate) => {
    document.body.innerHTML = markup(attrs, template);
    application = Application.start();
    application.register("stimeo--tags-input", TagsInputController);
    await tick();
  };

  afterEach(() => {
    window.removeEventListener("stimeo--announcer:announce", onAnnouncement);
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--tags-input']") as HTMLElement;
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--tags-input",
    ) as TagsInputController;
  const input = () =>
    document.querySelector<HTMLInputElement>(
      "[data-stimeo--tags-input-target='input']",
    ) as HTMLInputElement;
  const tags = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-stimeo--tags-input-target='tag']"));
  const fields = () =>
    Array.from(
      document.querySelectorAll<HTMLInputElement>(
        "[data-stimeo--tags-input-target='fields'] input",
      ),
    );
  const buttons = () =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        "[data-stimeo--tags-input-target='tags'] button",
      ),
    );
  const type = (value: string, key: string) => {
    input().value = value;
    keyboardPress(input(), key);
  };

  it.each([false, true])(
    "keeps the outer tag change when a field listener only reads or repeats (%s)",
    async (repeat) => {
      await mount('data-stimeo--tags-input-name-value="tags[]"');
      const seen: string[][] = [];
      root().addEventListener("stimeo--tags-input:change", (event) =>
        seen.push((event as CustomEvent).detail.tags),
      );
      root()
        .querySelector('[data-stimeo--tags-input-target="fields"]')
        ?.addEventListener(
          "change",
          () => {
            expect(fields().map((field) => field.value)).toEqual(["Rails"]);
            if (repeat) type("Rails", "Enter");
          },
          { once: true },
        );
      type("Rails", "Enter");
      expect(seen).toEqual([["Rails"]]);
    },
  );

  it("stops pending reports after a replacement from a field listener", async () => {
    await mount('data-stimeo--tags-input-announce-text-value="{value} added"');
    const seen: string[][] = [];
    root().addEventListener("stimeo--tags-input:change", (event) =>
      seen.push((event as CustomEvent).detail.tags),
    );
    let replaced = false;
    const replace = () => {
      if (replaced) return;
      replaced = true;
      type("second", "Enter");
    };
    root()
      .querySelector(`[data-stimeo--tags-input-target="fields"]`)
      ?.addEventListener("change", replace);
    try {
      type("first", "Enter");
      expect(seen).toEqual([["first", "second"]]);
      expect(announcements.map((item) => item.message)).toEqual(["second added"]);
    } finally {
      root()
        .querySelector(`[data-stimeo--tags-input-target="fields"]`)
        ?.removeEventListener("change", replace);
    }
  });

  it("stops pending reports after a replacement from an announcement listener", async () => {
    await mount('data-stimeo--tags-input-announce-text-value="{value} added"');
    const seen: string[][] = [];
    root().addEventListener("stimeo--tags-input:change", (event) =>
      seen.push((event as CustomEvent).detail.tags),
    );
    let replaced = false;
    const replace = () => {
      if (replaced) return;
      replaced = true;
      type("second", "Enter");
    };
    window?.addEventListener("stimeo--announcer:announce", replace);
    try {
      type("first", "Enter");
      expect(seen).toEqual([["first", "second"]]);
      expect(announcements.map((item) => item.message)).toEqual(["first added", "second added"]);
    } finally {
      window?.removeEventListener("stimeo--announcer:announce", replace);
    }
  });

  it("reports only the replacement tags and publishes the full flag before listeners", async () => {
    await mount(
      'data-stimeo--tags-input-name-value="tags[]" data-stimeo--tags-input-max-value="1"',
    );
    const seen: string[][] = [];
    const reconciles: Event[] = [];
    const full: boolean[] = [];
    let replaced = false;
    root().addEventListener("stimeo--tags-input:change", (event) =>
      seen.push((event as CustomEvent).detail.tags),
    );
    root().addEventListener("stimeo--tags-input:reconcile", (event) => reconciles.push(event));
    const container = root().querySelector(
      '[data-stimeo--tags-input-target="fields"]',
    ) as HTMLElement;
    container.addEventListener(
      "change",
      () => {
        if (replaced) return;
        replaced = true;
        full.push(root().hasAttribute("data-stimeo--tags-input-full"));
        buttons()[0]?.click();
      },
      { once: true },
    );
    type("Rails", "Enter");
    expect(seen).toEqual([[]]);
    expect(full).toEqual([true]);
    expect(root().hasAttribute("data-stimeo--tags-input-full")).toBe(false);
    await tick();
    expect(reconciles).toEqual([]);
  });

  it("includes page-added tags in the next user commit", async () => {
    await mount();
    const seen: string[][] = [];
    root().addEventListener("stimeo--tags-input:change", (event) =>
      seen.push((event as CustomEvent).detail.tags),
    );
    const tag = document.createElement("li");
    tag.dataset.value = "Page";
    tag.setAttribute("data-stimeo--tags-input-target", "tag");
    tag.innerHTML =
      '<button data-stimeo--tags-input-target="remove" aria-label="Remove Page"></button>';
    root().querySelector('[data-stimeo--tags-input-target="tags"]')?.append(tag);
    type("User", "Enter");
    expect(seen).toEqual([["Page", "User"]]);
  });

  it("does not report removal of a page-added tag that restores the published tags", async () => {
    await mount();
    const seen: Event[] = [];
    root().addEventListener("stimeo--tags-input:change", (event) => seen.push(event));
    const tag = document.createElement("li");
    tag.dataset.value = "Page";
    tag.setAttribute("data-stimeo--tags-input-target", "tag");
    tag.innerHTML =
      '<button data-stimeo--tags-input-target="remove" aria-label="Remove Page"></button>';
    root().querySelector('[data-stimeo--tags-input-target="tags"]')?.append(tag);
    type("", "Backspace");
    expect(seen).toEqual([]);
  });

  it.each([
    ["rtl", "ltr", "ArrowRight", "ArrowLeft"],
    ["ltr", "rtl", "ArrowLeft", "ArrowRight"],
  ])(
    "uses the %s tags row when the root and focused controls are %s",
    async (direction, opposite, previous, next) => {
      await mount();
      type("React", "Enter");
      type("Rails", "Enter");
      const row = root().querySelector<HTMLElement>(
        "[data-stimeo--tags-input-target='tags']",
      ) as HTMLElement;
      row.style.direction = direction;
      root().style.direction = opposite;
      input().style.direction = opposite;
      for (const button of buttons()) button.style.direction = opposite;
      expect(buttons()).toHaveLength(2);

      input().value = "editing";
      expect(keyboardPress(input(), previous).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input());
      input().value = "";
      expect(keyboardPress(input(), next).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input());
      expect(keyboardPress(input(), previous).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(buttons()[1]);
      expect(buttons().map((button) => button.tabIndex)).toEqual([-1, 0]);

      expect(keyboardPress(buttons()[1] as HTMLElement, previous).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(buttons()[0]);
      expect(keyboardPress(buttons()[0] as HTMLElement, previous).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(buttons()[0]);
      expect(keyboardPress(buttons()[0] as HTMLElement, next).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(buttons()[1]);
      expect(keyboardPress(buttons()[1] as HTMLElement, next).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(input());
    },
  );

  it("reads live tags direction for both chip keys and the empty-input boundary", async () => {
    await mount();
    type("React", "Enter");
    type("Rails", "Enter");
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;
    row.style.direction = "ltr";
    root().style.direction = "ltr";
    input().value = "";

    keyboardPress(input(), "ArrowLeft");
    expect(document.activeElement).toBe(buttons()[1]);
    row.style.direction = "rtl";
    keyboardPress(buttons()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(buttons()[0]);
    keyboardPress(buttons()[1] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(input());
    keyboardPress(input(), "ArrowRight");
    expect(document.activeElement).toBe(buttons()[1]);
  });

  it("reads the replacement tags target's direction at the next input or chip operation", async () => {
    await mount();
    type("React", "Enter");
    type("Rails", "Enter");
    const old = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;
    old.style.direction = "ltr";
    const replacement = old.cloneNode(true) as HTMLElement;
    replacement.style.direction = "rtl";
    old.replaceWith(replacement);
    input().value = "";

    keyboardPress(input(), "ArrowRight");
    expect(document.activeElement).toBe(buttons()[1]);
    const instance = controller();
    instance.tagsTargetConnected(replacement);
    instance.tagsTargetDisconnected(old);
    await tick();

    keyboardPress(buttons()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(buttons()[0]);
    keyboardPress(buttons()[1] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(input());
  });

  it("uses the root direction for the empty-input boundary while the tags target is absent", async () => {
    await mount();
    type("React", "Enter");
    type("Rails", "Enter");
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;
    row.style.direction = "ltr";
    root().style.direction = "rtl";
    input().style.direction = "ltr";
    row.removeAttribute("data-stimeo--tags-input-target");
    await tick();
    input().value = "";

    expect(keyboardPress(input(), "ArrowRight").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(row.querySelectorAll("button")[1]);
  });

  it("commits a tag on Enter and clears the input", async () => {
    await mount();
    type("React", "Enter");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["React"]);
    expect(input().value).toBe("");
    expect(buttons()[0]?.getAttribute("aria-label")).toBe("Remove React");
  });

  it("fills the authored localized remove-button name", async () => {
    await mount("", tagTemplate.replace("Remove {label}", "{label}を削除"));
    type("技術", "Enter");

    expect(buttons()[0]?.getAttribute("aria-label")).toBe("技術を削除");
  });

  // The chip row is where a committed tag lives, so a field without one commits
  // nothing at all — quietly, since there is no chip to report a problem on.
  it("commits nothing when the tag row target is absent", async () => {
    document.body.innerHTML = markup().replace('data-stimeo--tags-input-target="tags"', "");
    application = Application.start();
    application.register("stimeo--tags-input", TagsInputController);
    await tick();
    const changes: string[][] = [];
    root().addEventListener("stimeo--tags-input:change", (event) => {
      changes.push((event as CustomEvent).detail.tags);
    });

    type("React", "Enter");

    expect(tags()).toEqual([]);
    expect(changes).toEqual([]);
    // The entry survives, so the author can still see what was typed.
    expect(input().value).toBe("React");
  });

  it.each([
    ["tag template", "", '"tagTemplate" target'],
    [
      "tag root",
      `<template data-stimeo--tags-input-target="tagTemplate">
        <span data-stimeo--tags-input-target="label"></span>
        <button type="button" aria-label="Remove {label}"
                data-stimeo--tags-input-target="remove">×</button>
      </template>`,
      '"tag" root',
    ],
    [
      "label slot",
      `<template data-stimeo--tags-input-target="tagTemplate">
        <li data-stimeo--tags-input-target="tag">
          <button type="button" aria-label="Remove {label}"
                  data-stimeo--tags-input-target="remove">×</button>
        </li>
      </template>`,
      '"label" target',
    ],
    [
      "remove button",
      `<template data-stimeo--tags-input-target="tagTemplate">
        <li data-stimeo--tags-input-target="tag">
          <span data-stimeo--tags-input-target="label"></span>
        </li>
      </template>`,
      '"remove" target <button>',
    ],
    [
      "remove-button name",
      `<template data-stimeo--tags-input-target="tagTemplate">
        <li data-stimeo--tags-input-target="tag">
          <span data-stimeo--tags-input-target="label"></span>
          <button type="button" data-stimeo--tags-input-target="remove">×</button>
        </li>
      </template>`,
      'non-empty aria-label on its "remove" target',
    ],
    [
      "non-empty remove-button name",
      `<template data-stimeo--tags-input-target="tagTemplate">
        <li data-stimeo--tags-input-target="tag">
          <span data-stimeo--tags-input-target="label"></span>
          <button type="button" aria-label="  "
                  data-stimeo--tags-input-target="remove">×</button>
        </li>
      </template>`,
      'non-empty aria-label on its "remove" target',
    ],
  ])(
    "preserves the input and warns the author without a valid %s",
    async (_part, template, missing) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await mount(
        'data-stimeo--tags-input-announce-text-value="Added {label}; {count} total"',
        template,
      );
      const changes: string[][] = [];
      root().addEventListener("stimeo--tags-input:change", (event) => {
        changes.push((event as CustomEvent<{ tags: string[] }>).detail.tags);
      });

      type("React", "Enter");
      // A second commit must not turn one authoring mistake into a console flood.
      type("Vue", "Enter");

      expect(tags()).toHaveLength(0);
      expect(input().value).toBe("Vue");
      expect(fields()).toHaveLength(0);
      expect(changes).toEqual([]);
      expect(announcements).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain(missing);
      expect(warn.mock.calls[0]?.[0]).toContain("stimeo--tags-input");
      warn.mockRestore();
    },
  );

  it("re-arms the template warning for the next connection", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await mount("", "");

    type("React", "Enter");
    controller().disconnect();
    controller().connect();
    type("Vue", "Enter");

    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  // The chip row holds exactly the chips: a template is authored across lines, so
  // anything cloned beyond its first element would settle in the row as the author
  // adds and removes chips, and only the chip itself is taken back.
  it("leaves nothing behind in the tag row across repeated add/remove cycles", async () => {
    await mount();

    for (let round = 0; round < 100; round++) {
      type(`Tag ${round}`, "Enter");
      buttons()[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }

    const row = document.querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;
    expect(row.children).toHaveLength(0);
    expect(row.childNodes).toHaveLength(0);
  });

  it("commits a tag on the default comma delimiter", async () => {
    await mount();
    type("Vue", ",");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["Vue"]);
  });

  // An unconsumed Enter would submit the enclosing form, and an unconsumed
  // delimiter would be typed into the input that was just cleared.
  it.each(["Enter", ","])("consumes the %j that commits a tag", async (key) => {
    await mount();
    input().value = "Vue";
    const event = keyEvent(key);

    keyboardPress(input(), event);

    expect(event.defaultPrevented).toBe(true);
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["Vue"]);
  });

  it("does not commit on the Enter that confirms an IME composition", async () => {
    await mount();
    input().value = "ぎじゅつ";
    // Enter with isComposing=true leaves the candidate in the input.
    keyboardPress(input(), "Enter", { isComposing: true });
    expect(tags()).toHaveLength(0);
    expect(input().value).toBe("ぎじゅつ");
    // A subsequent real Enter (composition finished) commits it.
    type("ぎじゅつ", "Enter");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["ぎじゅつ"]);
  });

  it("ignores an unflagged Enter until the composition lifecycle ends", async () => {
    await mount();
    input().value = "やまだ";
    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    keyboardPress(input(), "Enter");
    expect(tags()).toHaveLength(0);

    input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    type("やまだ", "Enter");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["やまだ"]);
  });

  it("clears composition state across disconnect and reconnect", async () => {
    await mount();
    input().value = "日本語";
    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    controller().disconnect();
    controller().connect();
    keyboardPress(input(), "Enter");

    expect(tags().map((tag) => tag.dataset.value)).toEqual(["日本語"]);
  });

  it("re-arms composition observation after reconnect", async () => {
    await mount();
    controller().disconnect();
    controller().connect();
    input().value = "日本語";
    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    keyboardPress(input(), "Enter");
    expect(tags()).toHaveLength(0);

    input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    keyboardPress(input(), "Enter");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["日本語"]);
  });

  it("tracks the composition on an input that replaces the original", async () => {
    await mount();
    const original = input();
    const replacement = original.cloneNode() as HTMLInputElement;
    original.replaceWith(replacement);
    controller().inputTargetDisconnected(original);
    controller().inputTargetConnected(replacement);
    replacement.value = "日本語";
    replacement.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    controller().onKeydown(keyEvent("Enter"));
    expect(tags()).toHaveLength(0);

    replacement.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    controller().onKeydown(keyEvent("Enter"));
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["日本語"]);
  });

  it("forgets a composition left open on an input that was replaced", async () => {
    await mount();
    const original = input();
    original.value = "にほ";
    original.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    const replacement = original.cloneNode() as HTMLInputElement;
    original.replaceWith(replacement);
    controller().inputTargetDisconnected(original);
    controller().inputTargetConnected(replacement);
    replacement.value = "React";

    controller().onKeydown(keyEvent("Enter"));

    expect(tags().map((tag) => tag.dataset.value)).toEqual(["React"]);
  });

  it("mirrors tags into hidden fields with the configured name", async () => {
    await mount('data-stimeo--tags-input-name-value="frameworks[]"');
    type("React", "Enter");
    type("Svelte", "Enter");
    expect(fields().map((field) => field.value)).toEqual(["React", "Svelte"]);
    expect(fields().every((field) => field.name === "frameworks[]")).toBe(true);
  });

  it("uses tags[] as the default hidden-field name", async () => {
    await mount();
    type("React", "Enter");

    expect(fields().map((field) => [field.name, field.value])).toEqual([["tags[]", "React"]]);
  });

  it("rebuilds hidden fields when name changes and when fields arrive at runtime", async () => {
    await mount();
    type("React", "Enter");
    const oldFields = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='fields']",
    ) as HTMLElement;
    oldFields.remove();

    root().setAttribute("data-stimeo--tags-input-name-value", "frameworks[]");
    const replacement = document.createElement("div");
    replacement.setAttribute("data-stimeo--tags-input-target", "fields");
    root().append(replacement);
    await tick();

    expect(fields().map((field) => [field.name, field.value])).toEqual([["frameworks[]", "React"]]);
  });

  it("fills a fields container that arrives after connect", async () => {
    await mount();
    type("React", "Enter");
    root().querySelector("[data-stimeo--tags-input-target='fields']")?.remove();
    const replacement = document.createElement("div");
    replacement.setAttribute("data-stimeo--tags-input-target", "fields");
    root().append(replacement);

    controller().fieldsTargetConnected();
    await flushMicrotasks();

    expect(fields().map((field) => [field.name, field.value])).toEqual([["tags[]", "React"]]);
  });

  it("mirrors the tags into a fields container that stays after an earlier one leaves", async () => {
    await mount();
    type("React", "Enter");
    await tick();
    const heard: string[] = [];
    for (const name of ["stimeo--tags-input:change", "stimeo--tags-input:reconcile", "change"]) {
      root().addEventListener(name, () => heard.push(name));
    }
    const original = root().querySelector(
      "[data-stimeo--tags-input-target='fields']",
    ) as HTMLElement;
    const successor = original.cloneNode() as HTMLElement;
    original.after(successor);
    await tick();
    original.remove();
    await tick();

    expect(fields().map((field) => [field.name, field.value])).toEqual([["tags[]", "React"]]);
    expect(successor.querySelector("input")?.value).toBe("React");
    // The container that stays is brought to the tags silently.
    expect(heard).toEqual([]);
  });

  it("keeps adding tags when the sole fields container leaves", async () => {
    await mount();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const container = query("[data-stimeo--tags-input-target='fields']", root());
      container.remove();
      await tick();
      expect(() => controller().fieldsTargetDisconnected(container)).not.toThrow();
      await tick();
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }

    type("Vue", "Enter");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["Vue"]);
  });

  it("renames the submitted fields when the name Value changes", async () => {
    await mount();
    type("React", "Enter");

    root().setAttribute("data-stimeo--tags-input-name-value", "frameworks[]");
    controller().nameValueChanged();
    await flushMicrotasks();

    expect(fields().map((field) => [field.name, field.value])).toEqual([["frameworks[]", "React"]]);
  });

  it("rejects empty, duplicate, and over-limit additions", async () => {
    await mount('data-stimeo--tags-input-max-value="2"');
    const rejects: Array<{ value: string; reason: string }> = [];
    root().addEventListener("stimeo--tags-input:reject", (event) => {
      rejects.push((event as CustomEvent).detail);
    });
    type("   ", "Enter"); // empty
    type("React", "Enter");
    type("React", "Enter"); // duplicate
    type("Vue", "Enter");
    type("Svelte", "Enter"); // exceeds max 2
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["React", "Vue"]);
    expect(rejects).toEqual([
      { value: "", reason: "empty" },
      { value: "React", reason: "duplicate" },
      { value: "Svelte", reason: "max" },
    ]);
    expect(root().hasAttribute("data-stimeo--tags-input-full")).toBe(true);
  });

  it("allows duplicates when configured", async () => {
    await mount('data-stimeo--tags-input-allow-duplicates-value="true"');
    type("React", "Enter");
    type("React", "Enter");
    expect(tags()).toHaveLength(2);
  });

  it("removes the last tag on empty-input Backspace and keeps focus in the input", async () => {
    await mount();
    type("React", "Enter");
    type("Vue", "Enter");
    input().value = "";
    input().focus();
    keyboardPress(input(), "Backspace");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["React"]);
    expect(document.activeElement).toBe(input());

    type("Svelte", "Enter");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["React", "Svelte"]);
  });

  it("ends an empty-input Backspace removal in the input after its change listeners", async () => {
    await mount();
    type("React", "Enter");
    type("Vue", "Enter");
    root().addEventListener("stimeo--tags-input:change", () => input().blur());
    input().value = "";
    input().focus();

    keyboardPress(input(), "Backspace");

    expect(tags().map((tag) => tag.dataset.value)).toEqual(["React"]);
    expect(document.activeElement).toBe(input());
  });

  it("consumes the empty-input Backspace that removes the last tag", async () => {
    await mount();
    type("React", "Enter");
    input().value = "";
    const event = keyEvent("Backspace");

    keyboardPress(input(), event);

    expect(event.defaultPrevented).toBe(true);
    expect(tags()).toEqual([]);
  });

  it("removes the full hook when the tag count drops below max", async () => {
    await mount('data-stimeo--tags-input-max-value="2"');
    type("React", "Enter");
    type("Vue", "Enter");
    expect(root().hasAttribute("data-stimeo--tags-input-full")).toBe(true);

    input().focus();
    keyboardPress(input(), "Backspace");

    expect(root().hasAttribute("data-stimeo--tags-input-full")).toBe(false);
  });

  it("recomputes the full hook when the max Value changes", async () => {
    await mount('data-stimeo--tags-input-max-value="1"');
    type("React", "Enter");
    expect(root().hasAttribute("data-stimeo--tags-input-full")).toBe(true);

    root().setAttribute("data-stimeo--tags-input-max-value", "2");
    controller().maxValueChanged();
    await flushMicrotasks();

    expect(root().hasAttribute("data-stimeo--tags-input-full")).toBe(false);
  });

  it("removes a tag by its button and moves focus to the neighbor", async () => {
    await mount();
    type("React", "Enter");
    type("Vue", "Enter");
    type("Svelte", "Enter");
    buttons()[0]?.click(); // remove React -> focus the new first button (Vue)
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["Vue", "Svelte"]);
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it("navigates chips with arrows and returns to the input past the end", async () => {
    await mount();
    type("React", "Enter");
    type("Vue", "Enter");
    input().value = "";
    keyboardPress(input(), "ArrowLeft");
    expect(document.activeElement).toBe(buttons()[1]); // last chip (Vue)
    keyboardPress(buttons()[1] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(buttons()[0]);
    keyboardPress(buttons()[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(buttons()[1]);
    keyboardPress(buttons()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(input()); // past the end -> input
  });

  it("consumes the empty-input ArrowLeft that reaches into the chips", async () => {
    await mount();
    type("React", "Enter");
    input().value = "";
    const event = keyEvent("ArrowLeft");

    keyboardPress(input(), event);

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it("leaves a modified arrow to the browser (Alt+Left/Right is history navigation)", async () => {
    // A modified arrow belongs to the browser, not the widget: the empty input
    // does not reach back into the chips.
    await mount();
    type("React", "Enter");
    type("Vue", "Enter");
    input().value = "";
    input().focus();

    const event = keyEvent("ArrowLeft", { altKey: true });
    keyboardPress(input(), event);

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input());
    expect(buttons()[1]?.tabIndex).toBe(-1); // the roving stop stayed on the first chip
  });

  it("yields an input key an enclosing widget already consumed", async () => {
    // The claim comes from a capture-phase handler because the binding is on the
    // INPUT, which has no children. The chip strip is guarded separately; this
    // is the input side.
    await mount();
    const root = document.querySelector("[data-controller='stimeo--tags-input']") as HTMLElement;
    root.addEventListener("keydown", (event) => event.preventDefault(), { capture: true });
    input().value = "React";

    const claimed = keyEvent("Enter");
    const notCanceled = !keyboardPress(input(), claimed).defaultPrevented;

    expect(notCanceled).toBe(false); // the claim really took (a non-cancelable event would not)
    expect(tags()).toHaveLength(0); // no tag committed
  });

  it("leaves a modified chip arrow to the browser (Alt+Left/Right is history navigation)", async () => {
    // A modified arrow belongs to the browser, not the widget: the chip strip
    // neither consumes it nor moves its single Tab stop.
    await mount();
    type("React", "Enter");
    type("Vue", "Enter");
    const first = buttons()[0] as HTMLButtonElement;
    first.focus();

    const event = keyEvent("ArrowRight", { altKey: true });
    keyboardPress(first, event);

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(first);
    expect(first.tabIndex).toBe(0); // the roving stop did not move
  });

  it("yields a chip key a descendant widget already consumed", async () => {
    // Chips render from the consumer's template, so an arbitrary widget can live
    // inside one. A key it claimed must not ALSO move the chip focus.
    await mount();
    type("React", "Enter");
    type("Vue", "Enter");
    const inner = document.createElement("span");
    inner.tabIndex = 0;
    buttons()[0]?.append(inner);
    inner.addEventListener("keydown", (event) => event.preventDefault());
    buttons()[0]?.focus();

    const event = keyEvent("ArrowRight");
    const notCanceled = !keyboardPress(inner, event).defaultPrevented;

    expect(notCanceled).toBe(false); // the claim really took (a non-cancelable event would not)
    expect(document.activeElement).toBe(inner);
  });

  it("deletes the focused chip with Delete", async () => {
    await mount();
    type("React", "Enter");
    type("Vue", "Enter");
    keyboardPress(buttons()[0] as HTMLElement, "Delete");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["Vue"]);
  });

  it("dispatches change with the current tag set", async () => {
    await mount();
    const detents: string[][] = [];
    root().addEventListener("stimeo--tags-input:change", (event) => {
      detents.push((event as CustomEvent).detail.tags);
    });
    type("React", "Enter");
    type("Vue", "Enter");
    expect(detents).toEqual([["React"], ["React", "Vue"]]);
  });

  it("announces localized tag additions and removals through the shared announcer", async () => {
    await mount(
      'data-stimeo--tags-input-announce-text-value="Added {label}; {count} total" ' +
        'data-stimeo--tags-input-announce-removed-text-value="Removed {value}; {count} total"',
    );
    type("React", "Enter");
    buttons()[0]?.click();

    expect(announcements).toEqual([
      { message: "Added React; 1 total", assertive: false },
      { message: "Removed React; 0 total", assertive: false },
    ]);
  });

  it.each(["chip", "input", "neighbor"])(
    "requests an after-focus announcement only when removing the focused last chip transfers focus to the input (%s)",
    async (origin) => {
      await mount(
        'data-stimeo--tags-input-announce-removed-text-value="Removed {value}; {count} total"',
      );
      type("Rails", "Enter");
      if (origin === "neighbor") type("Vue", "Enter");
      const [first, neighbor] = buttons();
      const timing: boolean[] = [];
      window.addEventListener(
        "stimeo--announcer:announce",
        (event) => timing.push(announcesAfterFocus(event)),
        { once: true },
      );
      if (origin === "input") {
        keyboardPress(input(), "Backspace");
      } else {
        expect(first).toBeDefined();
        first?.focus();
        expect(document.activeElement).toBe(first);
        first?.click();
      }

      expect(document.activeElement).toBe(origin === "neighbor" ? neighbor : input());
      expect(announcements).toEqual([
        { message: `Removed Rails; ${origin === "neighbor" ? 1 : 0} total`, assertive: false },
      ]);
      expect(timing).toEqual([origin === "chip"]);
    },
  );

  it("stays silent when announcement templates are not authored", async () => {
    await mount();
    type("React", "Enter");
    buttons()[0]?.click();

    expect(announcements).toEqual([]);
  });

  it("rebinds chip interaction when the tags target is replaced", async () => {
    await mount();
    type("React", "Enter");
    const previous = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;
    const replacement = document.createElement("ul");
    replacement.setAttribute("role", "list");
    replacement.setAttribute("aria-label", "Tags");
    replacement.setAttribute("data-stimeo--tags-input-target", "tags");
    replacement.innerHTML = `
      <li role="listitem" data-value="React" data-stimeo--tags-input-target="tag">
        <span data-stimeo--tags-input-target="label">React</span>
        <button type="button" tabindex="0" aria-label="Remove React"
                data-stimeo--tags-input-target="remove">×</button>
      </li>`;

    previous.replaceWith(replacement);
    await tick();
    replacement.querySelector<HTMLButtonElement>("button")?.click();

    expect(tags()).toEqual([]);
    expect(fields()).toEqual([]);
  });

  it("stops delegating safely when the tags target token is removed", async () => {
    await mount();
    type("React", "Enter");
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;
    const remove = row.querySelector<HTMLButtonElement>("button") as HTMLButtonElement;

    row.removeAttribute("data-stimeo--tags-input-target");
    await tick();

    expect(() => remove.click()).not.toThrow();
    expect(remove.isConnected).toBe(true);
  });

  it("does not rebind a tags target after disconnect", async () => {
    await mount();
    type("React", "Enter");
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;

    controller().disconnect();
    controller().tagsTargetConnected(row);
    buttons()[0]?.click();

    expect(tags().map((tag) => tag.dataset.value)).toEqual(["React"]);
  });

  it("binds chip removal to a tags row that becomes the target after connect", async () => {
    document.body.innerHTML = markup().replace('data-stimeo--tags-input-target="tags"', "");
    application = Application.start();
    application.register("stimeo--tags-input", TagsInputController);
    await tick();
    const row = root().querySelector<HTMLElement>("ul") as HTMLElement;

    row.setAttribute("data-stimeo--tags-input-target", "tags");
    controller().tagsTargetConnected(row);
    await flushMicrotasks();
    type("React", "Enter");
    buttons()[0]?.click();

    expect(tags()).toEqual([]);
  });

  it("releases a tags row as soon as it stops being the target", async () => {
    await mount();
    type("React", "Enter");
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;
    const remove = row.querySelector<HTMLButtonElement>("button") as HTMLButtonElement;

    row.removeAttribute("data-stimeo--tags-input-target");
    controller().tagsTargetDisconnected(row);
    remove.click();
    keyboardPress(remove, "Delete");

    expect(tags().map((tag) => tag.dataset.value)).toEqual(["React"]);
  });

  it("binds the remaining tags row when the row in use leaves", async () => {
    await mount();
    const first = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;
    const second = document.createElement("ul");
    second.setAttribute("role", "list");
    second.setAttribute("aria-label", "Tags");
    second.setAttribute("data-stimeo--tags-input-target", "tags");
    second.innerHTML = `
      <li role="listitem" data-value="React" data-stimeo--tags-input-target="tag">
        <span data-stimeo--tags-input-target="label">React</span>
        <button type="button" tabindex="0" aria-label="Remove React"
                data-stimeo--tags-input-target="remove">×</button>
      </li>`;
    first.after(second);
    controller().tagsTargetConnected(second);
    controller().tagTargetConnected(second.querySelector("li") as HTMLElement);
    await tick();

    first.remove();
    controller().tagsTargetDisconnected(first);
    await flushMicrotasks();
    second.querySelector<HTMLButtonElement>("button")?.click();

    expect(tags()).toEqual([]);
  });

  it("reconciles externally-added and removed tags without emitting change", async () => {
    await mount('data-stimeo--tags-input-max-value="2"');
    type("React", "Enter");
    const changes: string[][] = [];
    const reconciles: string[][] = [];
    root().addEventListener("stimeo--tags-input:change", (event) => {
      changes.push((event as CustomEvent<{ tags: string[] }>).detail.tags);
    });
    root().addEventListener("stimeo--tags-input:reconcile", (event) => {
      reconciles.push((event as CustomEvent<{ tags: string[] }>).detail.tags);
    });
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;
    const external = document.createElement("li");
    external.dataset.value = "Vue";
    external.setAttribute("data-stimeo--tags-input-target", "tag");
    external.innerHTML = `<span>Vue</span><button type="button" tabindex="-1">×</button>`;

    row.append(external);
    controller().tagTargetConnected(external);
    await flushMicrotasks();

    expect(fields().map((field) => [field.name, field.value])).toEqual([
      ["tags[]", "React"],
      ["tags[]", "Vue"],
    ]);
    expect(root().hasAttribute("data-stimeo--tags-input-full")).toBe(true);
    expect(changes).toEqual([]);
    expect(reconciles).toEqual([["React", "Vue"]]);

    external.remove();
    controller().tagTargetDisconnected(external);
    await flushMicrotasks();

    expect(fields().map((field) => field.value)).toEqual(["React"]);
    expect(root().hasAttribute("data-stimeo--tags-input-full")).toBe(false);
    expect(changes).toEqual([]);
    expect(reconciles).toEqual([["React", "Vue"], ["React"]]);
  });

  it("coalesces derived-state repair and stays silent when the tag set is unchanged", async () => {
    await mount();
    type("React", "Enter");
    const reconciles: string[][] = [];
    root().addEventListener("stimeo--tags-input:reconcile", (event) => {
      reconciles.push((event as CustomEvent<{ tags: string[] }>).detail.tags);
    });
    fields()[0]?.remove();

    controller().fieldsTargetConnected();
    controller().nameValueChanged();
    controller().maxValueChanged();
    await flushMicrotasks();

    expect(fields().map((field) => [field.name, field.value])).toEqual([["tags[]", "React"]]);
    expect(reconciles).toEqual([]);
  });

  describe("a listener of the focus move out of a row that goes behind", () => {
    const chip = (value: string) =>
      `<li role="listitem" data-value="${value}" data-stimeo--tags-input-target="tag">
        <span data-stimeo--tags-input-target="label">${value}</span>
        <button type="button" aria-label="Remove ${value}"
                data-stimeo--tags-input-target="remove">×</button></li>`;
    const pressRemove = (value: string) =>
      query<HTMLButtonElement>(`[data-value="${value}"] button`).click();

    it.each<[string, () => unknown, [string, string[]]]>([
      ["does nothing", () => {}, ["reconcile", ["x", "y"]]],
      ["presses a remove button", () => pressRemove("x"), ["change", ["y"]]],
      ["presses Backspace", () => keyboardPress(input(), "Backspace"), ["change", ["x"]]],
      ["adds a tag with Enter", () => type("z", "Enter"), ["change", ["x", "y", "z"]]],
      [
        "adds back a tag the page took out",
        () => {
          query('[data-value="y"]').remove();
          type("y", "Enter");
        },
        ["reconcile", ["x", "y"]],
      ],
    ])("%s: the tags are reported once, as they are", async (_, act, report) => {
      await mount();
      type("first", "Enter");
      query<HTMLButtonElement>('[data-value="first"] button').focus();
      const listener = vi.fn(() => void act());
      input().addEventListener("focus", listener, { once: true });
      const reports = captureStateEvents("stimeo--tags-input", ["change", "reconcile"]);

      query('[data-stimeo--tags-input-target="tags"]').insertAdjacentHTML(
        "beforebegin",
        `<ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags">
          ${chip("x")}${chip("y")}</ul>`,
      );
      await tick();
      reports.stop();

      expect(listener).toHaveBeenCalledOnce();
      expect(reports.seen.map(({ name, detail }) => [name, detail.tags])).toEqual([report]);
      expect(fields().map((field) => field.value)).toEqual(report[1]);
    });
  });

  it("ignores key handling while the input target is absent", async () => {
    await mount();
    const detached = input();
    detached.remove();
    await tick();

    expect(() => controller().onKeydown(keyEvent("Enter"))).not.toThrow();
    expect(tags()).toEqual([]);
  });

  it("ignores sibling buttons that are not declared tags", async () => {
    await mount();
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--tags-input-target='tags']",
    ) as HTMLElement;
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = "Clear all";
    row.append(clear);
    type("React", "Enter");

    clear.click();
    keyboardPress(clear, "Delete");

    expect(tags().map((tag) => tag.dataset.value)).toEqual(["React"]);
  });

  it("delegates only to the declared remove target when a chip has another button", async () => {
    await mount(
      "",
      `<template data-stimeo--tags-input-target="tagTemplate">
        <li role="listitem" data-stimeo--tags-input-target="tag">
          <span data-stimeo--tags-input-target="label"></span>
          <button type="button" data-info>Info</button>
          <button type="button" aria-label="Remove {label}"
                  data-stimeo--tags-input-target="remove">×</button>
        </li>
      </template>`,
    );
    type("React", "Enter");
    const tag = tags()[0] as HTMLElement;
    const info = tag.querySelector<HTMLButtonElement>("button[data-info]") as HTMLButtonElement;
    const remove = tag.querySelector<HTMLButtonElement>(
      'button[data-stimeo--tags-input-target~="remove"]',
    ) as HTMLButtonElement;

    info.click();
    keyboardPress(info, "Delete");
    expect(tags().map((item) => item.dataset.value)).toEqual(["React"]);

    remove.click();
    expect(tags()).toEqual([]);
  });

  it("has no machine-detectable a11y violations with tags present", async () => {
    await mount();
    type("React", "Enter");
    await expectNoA11yViolations(root());
  });

  it("announces the labeled input", async () => {
    await mount();
    const phrases = await captureSpeech({ container: root(), steps: 1 });
    expect(phrases).toEqual(["list, Tags", "textbox, Add tag, Add a tag with Enter or comma"]);
  });

  // --- Hidden form fields ---

  describe("hidden form fields", () => {
    let commits: ReturnType<typeof captureFieldCommits>;

    const container = () =>
      document.querySelector<HTMLElement>(
        "[data-stimeo--tags-input-target='fields']",
      ) as HTMLElement;

    beforeEach(() => {
      commits = captureFieldCommits();
    });

    afterEach(() => {
      commits.stop();
    });

    it("seeds the authored tags without reporting a commit", async () => {
      document.body.innerHTML = markup(
        'data-stimeo--tags-input-name-value="tags[]"',
        tagTemplate,
        `<li role="listitem" data-stimeo--tags-input-target="tag" data-value="Rails">
          <span data-stimeo--tags-input-target="label">Rails</span>
          <button type="button" data-stimeo--tags-input-target="remove"
                  aria-label="Remove Rails">×</button>
        </li>
        <li role="listitem" data-stimeo--tags-input-target="tag" data-value="Hotwire">
          <span data-stimeo--tags-input-target="label">Hotwire</span>
          <button type="button" data-stimeo--tags-input-target="remove"
                  aria-label="Remove Hotwire">×</button>
        </li>`,
      );
      const changes: Event[] = [];
      const reconciles: Event[] = [];
      root().addEventListener("stimeo--tags-input:change", (event) => changes.push(event));
      root().addEventListener("stimeo--tags-input:reconcile", (event) => reconciles.push(event));
      expect(fields()).toEqual([]);
      application = Application.start();
      application.register("stimeo--tags-input", TagsInputController);
      await tick();

      expect(fields().map((input) => [input.type, input.name, input.value])).toEqual([
        ["hidden", "tags[]", "Rails"],
        ["hidden", "tags[]", "Hotwire"],
      ]);
      expect(changes).toEqual([]);
      expect(reconciles).toEqual([]);
      expect(commits.seen).toEqual([]);
    });

    it("reports once per tag the user added and removed", async () => {
      await mount();
      commits.clear();

      type("alpha", "Enter");

      expect(fields().map((input) => input.value)).toContain("alpha");
      expect(commits.seen).toEqual([container()]);

      commits.clear();
      buttons()[0]?.click();

      expect(commits.seen).toEqual([container()]);
    });

    it("points the generated inputs at the form named by the form Value", async () => {
      await mount('data-stimeo--tags-input-form-value="filters"');
      commits.clear();

      type("alpha", "Enter");

      expect(fields().map((input) => input.getAttribute("form"))).toEqual(
        fields().map(() => "filters"),
      );
      expect(commits.seen).toEqual([container()]);
    });

    it("repoints the generated inputs silently when the form Value changes", async () => {
      await mount();
      type("alpha", "Enter");
      commits.clear();

      root().setAttribute("data-stimeo--tags-input-form-value", "filters");
      controller().formValueChanged();
      await flushMicrotasks();

      expect(fields().map((input) => [input.value, input.getAttribute("form")])).toEqual([
        ["alpha", "filters"],
      ]);
      expect(commits.seen).toEqual([]);
    });
  });

  describe("a row that is its own part", () => {
    // The chip is one element: it carries the row target, holds the text, and is the
    // button that removes it. The template helper resolves parts on the row itself,
    // so the widget has to drive the same shape it agrees to build.
    const selfRemove = `
    <template data-stimeo--tags-input-target="tagTemplate">
      <button type="button" aria-label="Remove {label}"
              data-stimeo--tags-input-target="tag label remove"></button>
    </template>`;

    const mountSelfRemove = async () => {
      document.body.innerHTML = `
  <div data-controller="stimeo--tags-input">
    <div data-stimeo--tags-input-target="tags"></div>
    <input type="text" aria-label="Add tag"
           data-stimeo--tags-input-target="input"
           data-action="keydown->stimeo--tags-input#onKeydown" />
    <div data-stimeo--tags-input-target="fields"></div>
${selfRemove}
  </div>`;
      application = Application.start();
      application.register("stimeo--tags-input", TagsInputController);
      await tick();
    };

    const chips = () =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[data-stimeo--tags-input-target="tags"] button',
        ),
      );

    it("builds the chip and names it", async () => {
      await mountSelfRemove();

      type("Rails", "Enter");

      expect(chips()).toHaveLength(1);
      expect(chips()[0]?.textContent).toBe("Rails");
      expect(chips()[0]?.getAttribute("aria-label")).toBe("Remove Rails");
    });

    it("gives the row the single tab stop", async () => {
      await mountSelfRemove();

      type("Rails", "Enter");

      expect(chips()[0]?.tabIndex).toBe(0);
    });

    it("removes the tag when the row is clicked", async () => {
      await mountSelfRemove();
      type("Rails", "Enter");
      expect(chips()).toHaveLength(1);

      chips()[0]?.click();

      expect(chips()).toHaveLength(0);
      expect(fields()).toHaveLength(0);
    });

    it("removes the tag on Delete from the row", async () => {
      await mountSelfRemove();
      type("Rails", "Enter");
      expect(chips()).toHaveLength(1);

      keyboardPress(chips()[0] as HTMLElement, "Delete");

      expect(chips()).toHaveLength(0);
    });
  });

  describe("a row that is its own label", () => {
    // The row carries the text itself and keeps the remove button inside it. The
    // label is written on every commit, so a write that took the row's children
    // with it would leave a chip with nothing to press.
    const nestedRemove = `
    <template data-stimeo--tags-input-target="tagTemplate">
      <li role="listitem" data-stimeo--tags-input-target="tag label">
        <button type="button" tabindex="-1" aria-label="Remove {label}"
                data-stimeo--tags-input-target="remove">×</button>
      </li>
    </template>`;

    const mountNested = async () => {
      document.body.innerHTML = markup("", nestedRemove);
      application = Application.start();
      application.register("stimeo--tags-input", TagsInputController);
      await tick();
    };

    const row = () =>
      document.querySelector<HTMLElement>('[data-stimeo--tags-input-target~="tag"]');

    it("writes the label beside the button it holds", async () => {
      await mountNested();

      type("Rails", "Enter");

      expect(row()?.textContent).toContain("Rails");
      expect(row()?.querySelector("button")).not.toBeNull();
    });

    it("gives the nested button the single tab stop", async () => {
      await mountNested();

      type("Rails", "Enter");

      expect(row()?.querySelector("button")?.tabIndex).toBe(0);
    });

    it("removes the tag when the nested button is clicked", async () => {
      await mountNested();
      type("Rails", "Enter");

      row()?.querySelector("button")?.click();

      expect(document.querySelectorAll('[data-stimeo--tags-input-target~="tag"]')).toHaveLength(0);
      expect(fields()).toHaveLength(0);
    });

    it("writes a distinct label for each newly created tag", async () => {
      await mountNested();

      type("Rails", "Enter");
      type("Hotwire", "Enter");

      const rows = document.querySelectorAll<HTMLElement>(
        '[data-stimeo--tags-input-target~="tag"]',
      );
      expect(Array.from(rows, (el) => el.textContent?.replace("×", "").trim())).toEqual([
        "Rails",
        "Hotwire",
      ]);
    });
  });
});

/** What TagsInputController writes, or reads, while the token of one of its targets is briefly away. */
describe("TagsInputController with a target that is briefly not one", () => {
  const adds = () => {
    gap.firstTarget("tags-input", "input").value = "a";
    keyboardPress(gap.firstTarget("tags-input", "input"), "Enter");
  };
  const removes = () => gap.firstTarget("tags-input", "remove").click();

  gap.describeTargetGap([
    ...gap.gapCases(
      "tags-input",
      TagsInputController,
      (part) => `
    <ul ${part("tags")} aria-label="Tags"></ul>
    <input ${part("input")} aria-label="Add" data-action="keydown->stimeo--tags-input#onKeydown">
    <div ${part("fields")}></div>
    <template ${part("tagTemplate")}>
      <li data-stimeo--tags-input-target="tag">
        <span data-stimeo--tags-input-target="label"></span>
        <button type="button" aria-label="Remove {label}"
                data-stimeo--tags-input-target="remove">×</button>
      </li>
    </template>`,
      'data-stimeo--tags-input-name-value="tags[]"',
      {
        tags: gap.read(adds, removes),
        input: gap.read(adds, removes),
        tagTemplate: gap.read(adds, removes),
        fields: gap.submitted(adds, removes),
      },
    ),
  ]);
});
