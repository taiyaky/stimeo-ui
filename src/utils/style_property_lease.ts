import { setAttributeIfChanged } from "./attribute_write";
import {
  type ElementMorph,
  followElementMorphs,
  isConnected,
  isHandedOver,
  type LeaseHost,
} from "./element_morphs";
import { isSameItem } from "./same_item";
import { sharedRegistry } from "./shared_registry";

/** An inline declaration; its value is empty where there is none and `null` where a lease removed it. */
interface Declaration {
  readonly value: string | null;
  readonly priority: string;
}

/** What a lease's record says: the authored declaration, the last write and the leases beneath. */
interface StylePropertyLeaseRecord {
  readonly original: Declaration;
  /** The declaration the server rendered last. */
  readonly served: Declaration;
  readonly written: Declaration;
  /** Whether it hands back what the lease right beneath it wrote last. */
  readonly linked: boolean;
  /** Whether a morph took that write off the element, and the lease has not written since. */
  readonly displaced: boolean;
  /** The records of the other owners' leases beneath it, nearest first. */
  readonly beneath: readonly string[];
}

/** One lease's hold on one element's property, in the stack every lease of it shares. */
interface StyleHold {
  /** The lease holding it; `null` for a hold read from a copy's record until its lease takes it. */
  lease: object | null;
  readonly record: string;
  written: Declaration;
  /** What it hands back with nothing beneath it: the author's declaration. */
  original: Declaration;
  /**
   * The declaration the server rendered last, which a morph compares its own with. The author's
   * parts from it once the page writes one of its own; it is the same for the whole stack.
   */
  served: Declaration;
  /** Whether it hands back what the hold beneath it, if any, wrote last instead. */
  linked: boolean;
  /**
   * The controller whose connection lets `written` last through a morph that renders `served`;
   * none on a hold read from a copy's record until its lease takes it.
   */
  host?: LeaseHost | undefined;
  /**
   * Whether a morph took `written` off the element and the owner has not written since. The hold
   * then keeps its place in the stack alone: it covers no write, gives nothing back when it
   * leaves, and a return passes it over.
   */
  displaced?: boolean;
  /**
   * The declaration of a lease that a morph to a copy of the page left on the element, for the
   * top hold to give back like its own; `undefined` once a lease has written over it.
   */
  leftover?: Declaration | undefined;
}

/** The holds on each element by property, and every lease's record name by property. */
interface StylePropertyLeaseRegistry {
  readonly stacks: WeakMap<Element, Map<string, StyleHold[]>>;
  readonly names: Map<string, Set<string>>;
}

/** Names the registry, and its answers to the document's morphs, by the version of its shape. */
const REGISTRY = "stimeo-ui.style-property-lease.registry.v3";

/** The holds on each element, bottom first, and the record names; one per page. */
const registry = sharedRegistry(
  REGISTRY,
  (): StylePropertyLeaseRegistry => ({ stacks: new WeakMap(), names: new Map() }),
);

/** The inline declaration of `property` in `style`. */
function readDeclaration(style: CSSStyleDeclaration, property: string): Declaration {
  return { value: style.getPropertyValue(property), priority: style.getPropertyPriority(property) };
}

/** Whether both leave the same inline declaration; a removal leaves what none does. */
function isSame(one: Declaration, other: Declaration): boolean {
  return (one.value ?? "") === (other.value ?? "") && one.priority === other.priority;
}

/** Shows `declaration` for `property` where `element` does not already. */
function declare(element: HTMLElement, property: string, declaration: Declaration): void {
  if (isSame(declaration, readDeclaration(element.style, property))) return;
  if (declaration.value === null) element.style.removeProperty(property);
  else element.style.setProperty(property, declaration.value, declaration.priority);
}

/** The record `name` on `element`, or `null` when it is none a lease could write. */
function readLeaseRecord(element: Element, name: string): StylePropertyLeaseRecord | null {
  try {
    const parsed: unknown = JSON.parse(element.getAttribute(name) ?? "null");
    if (!Array.isArray(parsed)) return null;
    const [originalValue, originalPriority, writtenValue, writtenPriority, ...rest] =
      parsed as unknown[];
    if (typeof originalValue !== "string" || typeof originalPriority !== "string") return null;
    if (typeof writtenValue !== "string" && writtenValue !== null) return null;
    if (typeof writtenPriority !== "string") return null;
    const original = { value: originalValue, priority: originalPriority };
    let served: Declaration = original;
    if (Array.isArray(rest[0])) {
      const [value, priority] = rest.shift() as unknown[];
      if (typeof value !== "string" || typeof priority !== "string") return null;
      served = { value, priority };
    }
    const linked = rest[0] !== false;
    if (!linked) rest.shift();
    const displaced = rest[0] === true;
    if (displaced) rest.shift();
    if (!rest.every((under): under is string => typeof under === "string")) return null;
    return {
      original,
      served,
      written: { value: writtenValue, priority: writtenPriority },
      linked,
      displaced,
      beneath: rest,
    };
  } catch {
    return null;
  }
}

/** The holds a copy's records describe, each above every hold its record lists beneath. */
function recordedHolds(element: Element, property: string): StyleHold[] {
  const found: (StylePropertyLeaseRecord & { readonly record: string })[] = [];
  for (const record of registry.names.get(property) ?? []) {
    const read = readLeaseRecord(element, record);
    if (read) found.push({ ...read, record });
  }
  const depth = ({ beneath }: (typeof found)[number]) =>
    beneath.filter((name) => found.some((other) => other.record === name)).length;
  return found
    .sort((one, other) => depth(one) - depth(other))
    .map(({ record, written, original, served, linked, displaced }, index) => ({
      lease: null,
      record,
      written,
      original,
      served,
      linked: linked && index > 0,
      displaced,
    }));
}

/** Whether a lease of the owner's may take `hold` over: no lease has it, or its controller left. */
function isUnclaimed({ lease, host }: StyleHold): boolean {
  return lease === null || (host !== undefined && !isConnected(host));
}

/** The hold the element's declaration is: the highest one that carries it. */
function holdShown(stack: readonly StyleHold[], current: Declaration): StyleHold | undefined {
  return [...stack].reverse().find((hold) => carries(hold, current));
}

/** Whether a morph of the same item can leave what `hold` wrote on `element`. */
function lasts(hold: StyleHold, element: Element): boolean {
  const { host, displaced, leftover } = hold;
  if (host === undefined || displaced || leftover !== undefined) return false;
  return isConnected(host) && !isHandedOver(host, element);
}

/** The highest hold from `top` down that lasts: what the element shows through the morph. */
function lastingHold(
  stack: readonly StyleHold[],
  top: StyleHold,
  element: Element,
): StyleHold | undefined {
  return stack
    .slice(0, stack.indexOf(top) + 1)
    .reverse()
    .find((hold) => lasts(hold, element));
}

/**
 * What the server has for a property declared as `sent` on the element a morph renders: the
 * author's declaration, and the one it rendered. `copied` holds what the records there describe:
 * such an element is from a copy of a page its owners wrote on, so they know the author's, and
 * the one they left on it is not what the server rendered.
 */
function serverDeclaration(
  sent: Declaration,
  copied: readonly StyleHold[],
): Pick<StyleHold, "original" | "served"> {
  return {
    original: copied.at(-1)?.original ?? sent,
    served: holdShown(copied, sent)?.served ?? sent,
  };
}

/**
 * Decides, before a morph renders `element`, which declarations it shows afterwards: those an
 * owner wrote while the server renders what it rendered last. Where the highest owner's does not
 * last, the next one beneath it that does is shown instead. Turbo writes the `style` attribute as
 * a whole, so only their records are kept from it. The answer holds nothing of `rendered`: a morph
 * the page cancels is never settled, and the answer outlives it.
 */
function beginMorph(element: Element, rendered: Element): ElementMorph | undefined {
  const stacks = registry.stacks.get(element);
  const { style } = rendered as Partial<HTMLElement>;
  if (!stacks || !style) return undefined;
  const kept = new Set<StyleHold>();
  const keeps: string[] = [];
  for (const [property, stack] of isSameItem(element, rendered) ? stacks : []) {
    const top = holdShown(stack, readDeclaration((element as HTMLElement).style, property));
    const sent = readDeclaration(style, property);
    const { served } = serverDeclaration(sent, recordedHolds(rendered, property));
    if (!top || !isSame(top.served, served)) continue;
    const hold = lastingHold(stack, top, element);
    if (!hold) continue;
    kept.add(hold);
    keeps.push(...stack.map(({ record }) => record));
  }
  return {
    keeps,
    settle: (from) =>
      takeServerDeclarations(element as HTMLElement, from as HTMLElement, stacks, kept),
  };
}

/** Brings the document's Turbo morphs to the stacks, once per page. */
function followMorphs(): void {
  followElementMorphs(REGISTRY, beginMorph);
}

/**
 * Makes the declarations a morph rendered the author's on the element it kept. Every hold stays
 * in place, over the one beneath it. A property with a hold in `kept` shows that hold's
 * declaration again. Of any other the element shows what the server sent until an owner writes
 * again. A hold whose declaration is not on the element any more is displaced until then. A
 * `rendered` that carries lease records is a copy of a page its owners wrote, so its author's
 * declaration is the one in the records, and the declaration one of them wrote is no page's. A
 * style the page kept out of the morph leaves every hold what it had. An element no lease holds
 * is read again, records and all, by the next one.
 */
function takeServerDeclarations(
  element: HTMLElement,
  rendered: HTMLElement,
  stacks: Map<string, StyleHold[]>,
  kept: ReadonlySet<StyleHold>,
): void {
  for (const [property, stack] of stacks) {
    if (stack.length === 0) {
      stacks.delete(property);
      continue;
    }
    const copied = recordedHolds(rendered, property);
    const sent = readDeclaration(rendered.style, property);
    const { original, served } = serverDeclaration(sent, copied);
    const shown = readDeclaration(element.style, property);
    const place = stack.findIndex((held) => kept.has(held));
    const hold = stack[place];
    const isLeftover = !hold && copied.some((other) => carries(other, shown));
    const isReplaced = hold !== undefined || (!isLeftover && isSame(shown, sent));
    stack.forEach((other, index) => {
      other.original = original;
      other.served = served;
      other.linked = true;
      other.leftover = isLeftover ? shown : undefined;
      if (index <= place && lasts(other, element)) return;
      if (isReplaced && !isSame(other.written, sent)) other.displaced = true;
    });
    if (!hold) continue;
    for (const { record } of copied) element.removeAttribute(record);
    markStack(element, stack);
    declare(element, property, hold.written);
  }
}

/** Whether `current` is `hold`'s to give back: the one it wrote, or a leftover in its place. */
function carries(hold: StyleHold, current: Declaration): boolean {
  const { displaced, leftover, written } = hold;
  return (leftover && isSame(leftover, current)) || (!displaced && isSame(written, current));
}

/** What a return of `hold` gives back: past the displaced holds, the next one's or the author's. */
function declarationBeneath(stack: readonly StyleHold[], hold: StyleHold): Declaration {
  const under = hold.linked ? stack[stack.indexOf(hold) - 1] : undefined;
  if (!under) return hold.original;
  return under.displaced ? declarationBeneath(stack, under) : under.written;
}

/**
 * Ends the leftover a declaration `writer` shows replaces. A hold beneath it is covered by it
 * from then on; one above it, which has not written over it, is displaced.
 */
function endLeftover(stack: readonly StyleHold[], writer: StyleHold): void {
  const place = stack.indexOf(writer);
  stack.forEach((hold, index) => {
    if (!hold.leftover) return;
    hold.leftover = undefined;
    if (index > place) hold.displaced = true;
  });
}

/**
 * Leaves each owner's record of its topmost hold, or none where nothing needs one; `former` names
 * the records of owners that may have left the stack.
 */
function markStack(element: Element, stack: readonly StyleHold[], ...former: string[]): void {
  const records = new Map<string, string | null>(former.map((name) => [name, null]));
  stack.forEach((hold, index) => {
    const names = stack.slice(0, index).map((under) => under.record);
    const beneath = [...new Set(names.reverse())].filter((name) => name !== hold.record);
    const { original, served, written } = hold;
    const isServed = isSame(original, served);
    const marker = [
      ...(isServed ? [] : [[served.value, served.priority]]),
      ...(hold.linked || beneath.length === 0 ? [] : [false]),
      ...(hold.displaced ? [true] : []),
    ];
    records.set(
      hold.record,
      (hold.displaced || isSame(original, written)) &&
        isServed &&
        beneath.length === 0 &&
        index === stack.length - 1
        ? null
        : JSON.stringify([
            original.value,
            original.priority,
            written.value,
            written.priority,
            ...marker,
            ...beneath,
          ]),
    );
  });
  for (const [name, recorded] of records) setAttributeIfChanged(element, name, recorded);
}

/**
 * Temporarily controls one inline CSS property across a changing set of elements.
 *
 * Authored value and priority are restored only while the declaration still matches
 * the last leased write. A later consumer write therefore wins.
 *
 * **Every lease of a property shares one stack of holds per element**, whatever its owner
 * and whichever file of the package constructed it (the stacks are one per page): the holds
 * sit in the order their leases first wrote the element, each with the declaration it wrote
 * last. The element's declaration is the highest hold's that carries it, and the page's when
 * none does. A write reaches the element unless a hold above the writer carries the element's
 * declaration, so the top hold always shows its writes and the page's declaration gives way to
 * the next write of any hold. A return gives a declaration back only from the hold the
 * element's declaration is: the one the hold beneath it wrote last, or the author's once
 * nothing is beneath it; any other return only leaves the stack. Holds that wrote the same
 * declaration are told apart by the stack: the higher one keeps it. A first write over a top
 * hold whose declaration the page has replaced takes the element's declaration as the
 * author's. Two instances of one controller that write the same property on
 * `document.documentElement` stack the same way.
 *
 * **The stack travels with the element.** While a hold carries a declaration other than the
 * author's, lies on another hold or is covered by one, the element carries its owner's record
 * `data-<owner>-style-<property>-lease`: JSON of the author's value and priority, the value and
 * priority the hold wrote last (`null` for a removal), the declaration the server rendered last as
 * a pair of its own where the author's is not that one, `false` where the hold hands back the
 * author's declaration rather than the latest one of the hold beneath it, `true` where a morph
 * displaced the hold, and the records of every hold beneath it, nearest first. Returning the last
 * lease of an owner removes its record. A copy of the element — a page Turbo restores from its
 * cache — therefore carries the stack, read back under the record names of the leases constructed
 * so far and ordered by the records each hold lists beneath it, and each lease takes the hold its
 * owner's record describes over in place. Complete records for distinct owners preserve their
 * order across a copy. Records describe owners, not instances: one owner holding the element more
 * than once leaves only its topmost hold's record, which the first of its leases to write or
 * return on the copy takes. Its lower holds and positions are absent; mutually listed owners
 * cannot express their full live order. A hold with no other beside it that showed the author's
 * declaration or was displaced carries no record and is taken by its first write on the copy.
 * Missing or unreadable records also leave their holds unknown, so copying the DOM does not
 * promise identical decisions for every live stack. A new stack with no readable record takes the
 * current declaration as the author's.
 *
 * **A Turbo morph brings the author's declaration up to date.** What the `newElement` of a
 * `turbo:morph-element` declares for the property, value and priority, becomes the author's
 * declaration of every hold on the element; a `newElement` that is itself a copy with records
 * gives the author's declaration they carry. The holds keep their places, each over the one
 * beneath it, so whichever owner writes first afterwards, the returns lead back to the server's
 * declaration. Turbo writes the whole `style` attribute, so the morph takes the leased declaration
 * and the records off the element; a declaration no lease shows again, as below, is back with the
 * next write.
 *
 * **A lease shows its declaration again** as soon as the morph has rendered the element, while its
 * controller is connected and the element stands for the same item, until the server's differs
 * from the one it rendered last or the element goes over to another controller of its kind
 * ({@link isHandedOver}); {@link displaced} tells its owner whether the server's took its place.
 * The rest of the `style` attribute is the server's. A hold whose controller has disconnected
 * without returning it is there for the owner's next lease.
 *
 * **A morph displaces every other hold whose declaration it replaced, until the owner writes
 * again.** The owner may leave the server's declaration in place, or have left the page without
 * a return, so what it wrote before the morph is no declaration of the element's. A displaced
 * hold keeps its place and nothing else: it covers no write, its return leaves the element
 * alone, and a return from above passes it over, to the next hold beneath whose owner has
 * written or to the author's declaration. So a lease that comes and goes leaves the element as
 * it found it, and what the owner writes while that lease lies over it is what the lease gives
 * back.
 *
 * A declaration a lease wrote on the page a copy was taken of is no page's and displaces no
 * hold: the return of the top hold replaces it like one of its own, and so does the first write;
 * the holds above that writer are displaced then. After a morph made by anything but Turbo, the
 * holds keep the author's declaration they had. Where a page cancels
 * `turbo:before-morph-attribute`, the element and the holds keep theirs and the server's is the
 * author's all the same.
 *
 * The lease has no lifecycle of its own. One set of document listeners, added with the page's first
 * stack, serves the leases of every package file; they find the holds through the element of
 * each event and keep no lease and no element alive. Nothing rewinds a live page before Turbo
 * caches it.
 */
export class StylePropertyLease<T extends HTMLElement = HTMLElement> {
  readonly #property: string;
  readonly #record: string;
  readonly #host: LeaseHost;
  readonly #held = new Set<T>();

  /**
   * @param property - The CSS property whose temporary values this lease owns.
   * @param host - The controller it writes for, whose identifier names the record on the element.
   */
  constructor(property: string, host: LeaseHost) {
    this.#property = property;
    this.#host = host;
    this.#record = `data-${host.identifier}-style-${property}-lease`;
    const names = registry.names;
    names.set(property, (names.get(property) ?? new Set<string>()).add(this.#record));
  }

  /** Writes or removes the leased declaration while preserving its authored value. */
  write(element: T, value: string | null, priority = ""): void {
    const stack = this.#stack(element);
    const hold = this.#take(stack) ?? this.#acquire(element, stack);
    this.#held.add(element);
    const current = this.#read(element);
    const above = stack.slice(stack.indexOf(hold) + 1);
    const covered = above.some((other) => !other.displaced && isSame(other.written, current));
    hold.written = { value, priority: value === null ? "" : priority };
    hold.displaced = false;
    if (!covered) endLeftover(stack, hold);
    hold.leftover = undefined;
    this.#publish(element, stack, covered ? undefined : hold.written);
  }

  /**
   * Whether a Turbo morph put another declaration in place of the owner's last write, and the
   * owner has not written since.
   */
  displaced(element: T): boolean {
    const hold = this.#take(this.#existing(element));
    if (!hold) return false;
    const { displaced, leftover, written } = hold;
    return displaced === true || (leftover !== undefined && !isSame(leftover, written));
  }

  /**
   * Returns one lease, also on a restored copy, to the declaration the hold beneath it wrote
   * last — the next one whose owner has written since the last morph — or the author's, without
   * overwriting a declaration a consumer wrote since.
   */
  return(element: T): void {
    this.#held.delete(element);
    const stack = this.#existing(element);
    const hold = this.#take(stack);
    if (!hold) return;
    const current = this.#read(element);
    const owns = holdShown(stack, current) === hold;
    const beneath = declarationBeneath(stack, hold);
    if (owns) endLeftover(stack, hold);
    const index = stack.indexOf(hold);
    stack.splice(index, 1);
    const above = stack[index];
    if (above) above.linked &&= hold.linked;
    this.#publish(element, stack, owns ? beneath : undefined);
  }

  /** Returns every outstanding declaration lease. */
  returnAll(): void {
    for (const element of Array.from(this.#held)) this.return(element);
  }

  /** The element's stack, or none to read for an element no lease holds and its owner did not. */
  #existing(element: T): StyleHold[] {
    const known = registry.stacks.get(element)?.has(this.#property);
    return known || element.hasAttribute(this.#record) ? this.#stack(element) : [];
  }

  /** The element's stack, read from its records the first time. */
  #stack(element: T): StyleHold[] {
    followMorphs();
    const byProperty = registry.stacks.get(element) ?? new Map<string, StyleHold[]>();
    registry.stacks.set(element, byProperty);
    const stack = byProperty.get(this.#property) ?? recordedHolds(element, this.#property);
    byProperty.set(this.#property, stack);
    return stack;
  }

  /** Its hold in `stack`, taking over an unclaimed one of its owner. */
  #take(stack: StyleHold[]): StyleHold | undefined {
    const hold =
      stack.find((held) => held.lease === this) ??
      stack.find((held) => isUnclaimed(held) && held.record === this.#record);
    if (hold) {
      hold.lease = this;
      hold.host = this.#host;
    }
    return hold;
  }

  /** A new hold on top, over the top hold where the element shows what a return to that would. */
  #acquire(element: T, stack: StyleHold[]): StyleHold {
    const current = this.#read(element);
    const top = stack.at(-1);
    const [bottom] = stack;
    const shows =
      top &&
      (carries(top, current) || (top.displaced && isSame(declarationBeneath(stack, top), current)));
    const over = shows ? top : undefined;
    const hold: StyleHold = {
      lease: this,
      record: this.#record,
      written: current,
      original: over ? over.original : current,
      served: bottom ? bottom.served : current,
      linked: over !== undefined,
      host: this.#host,
    };
    stack.push(hold);
    return hold;
  }

  /** Leaves the records, then the declaration when there is one to show. */
  #publish(element: T, stack: readonly StyleHold[], shown: Declaration | undefined): void {
    markStack(element, stack, this.#record);
    if (shown) declare(element, this.#property, shown);
  }

  /** The element's inline declaration of the property. */
  #read(element: T): Declaration {
    return readDeclaration(element.style, this.#property);
  }
}
