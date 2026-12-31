import type { ControllerConstructor } from "@hotwired/stimulus";
import { expect, it } from "vitest";
import { refresh, start } from "./component_morphs";
import { byId, query } from "./dom";
import { tick } from "./timing";
import { morphElement } from "./turbo_morph";

/**
 * What a component wrote on its elements, each key an `id` and an attribute, or a property of the
 * `style`, with a space between.
 */
type Written = Readonly<Record<string, string | null>>;

/** A component that has written on its elements what the server does not render. */
export interface LeasedAttributes {
  readonly name: string;
  /** The controllers of the page, named without `stimeo--`. */
  readonly controllers: Readonly<Record<string, ControllerConstructor>>;
  readonly page: string;
  /** Has the component write; what it writes as it connects needs none. */
  readonly act?: () => void | Promise<void>;
  readonly wrote: Written;
  /** The `id` of the one element a morph renders, where it is not the page. */
  readonly morphs?: string;
  /** Whether the morph puts the component into another parent, which connects it again. */
  readonly moves?: boolean;
}

/** One whose element shows the server's value after a morph. */
export interface FollowedAttributes extends LeasedAttributes {
  readonly shows: Written;
}

/** One that has nothing to write any more on the page the server renders next. */
export interface ReturnedAttributes extends FollowedAttributes {
  /**
   * A page the server renders before that one, where the component has all of it to write yet: one
   * that puts another element ahead of the one it wrote on, for a component that has one in use.
   */
  readonly between?: string;
  readonly next: string;
}

const isDeclared = (name: string) => name.startsWith("--") || name === "visibility";
const read = (key: string) => {
  const [id = "", name = ""] = key.split(" ");
  const element = byId(id);
  return isDeclared(name) ? element.style.getPropertyValue(name) : element.getAttribute(name);
};
/** What the page has for each key of `written`. */
const shown = (written: Written): Written =>
  Object.fromEntries(Object.keys(written).map((key) => [key, read(key)]));

/** Renders the page as it was, but for its parent, or the one element of it that a stream morphs. */
const renderAgain = ({ page, morphs, moves }: LeasedAttributes) => {
  if (!morphs) return refresh(moves ? `<article>${page}</article>` : page);
  const rendered = document.createElement("main");
  rendered.innerHTML = page;
  morphElement(byId(morphs), query(`#${morphs}`, rendered));
  return tick();
};

/** Opens the page and has the component write. */
const open = async ({ controllers, page, act, wrote }: LeasedAttributes) => {
  await start(page, controllers);
  await act?.();
  await tick();
  expect(shown(wrote)).toEqual(wrote);
};

/**
 * Has what each component wrote stay in place all through a morph that renders the page as it was:
 * nobody takes it off and writes it again.
 */
export const itLeavesInPlace = (cases: readonly LeasedAttributes[]): void => {
  it.each(cases)("leaves what $name wrote in place", async (component) => {
    const { wrote } = component;
    await open(component);
    const changed: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const { target, attributeName } of records) {
        changed.push(`${(target as Element).id} ${attributeName}`);
      }
    });
    observer.observe(byId("page"), { attributes: true, subtree: true });

    const settled = renderAgain(component);
    // A component that writes again does so later. A declaration is told only here: Turbo writes
    // the whole `style`, and the observer hears of it either way.
    expect(shown(wrote)).toEqual(wrote);
    await settled;
    observer.disconnect();

    expect(shown(wrote)).toEqual(wrote);
    expect(changed.filter((key) => key in wrote)).toEqual([]);
  });
};

/** Has each component show the server's value again, which is the one it rendered before. */
export const itShowsTheServers = (cases: readonly FollowedAttributes[]): void => {
  it.each(cases)("shows the server's value again in $name", async (component) => {
    await open(component);
    await renderAgain(component);
    expect(shown(component.shows)).toEqual(component.shows);
  });
};

/**
 * Has each component give back what it wrote as a morph takes away what it says, and leave it so
 * through the next one.
 */
export const itGivesBack = (cases: readonly ReturnedAttributes[]): void => {
  it.each(cases)("gives back what $name", async (component) => {
    await open(component);
    if (component.between !== undefined) {
      await renderAgain({ ...component, page: component.between });
      await tick();
      expect(shown(component.wrote)).toEqual(component.wrote);
    }
    for (const _ of ["a morph", "the next"]) {
      await renderAgain({ ...component, page: component.next });
      await tick();
      expect(shown(component.shows)).toEqual(component.shows);
    }
  });
};
