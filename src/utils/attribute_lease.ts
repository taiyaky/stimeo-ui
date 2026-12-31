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

/** What a lease's record says: the author's value, its last write, the leases beneath. */
interface AttributeLeaseRecord {
  readonly original: string | null;
  /** The value the server rendered last. */
  readonly served: string | null;
  readonly written: string | null;
  /** Whether it hands back what the lease right beneath it wrote last. */
  readonly linked: boolean;
  /** Whether a morph took that write off the element, and the lease has not written since. */
  readonly displaced: boolean;
  /** The records of the other owners' leases beneath it, nearest first. */
  readonly beneath: readonly string[];
}

/** One lease's hold on one element's attribute, in the stack every lease of it shares. */
interface AttributeHold {
  /**
   * The lease holding it; `null` for a hold read from a copy's record, or one its owner handed
   * over, until a lease of that owner takes it.
   */
  lease: object | null;
  readonly record: string;
  written: string | null;
  /** What it hands back with nothing beneath it: the author's value. */
  original: string | null;
  /**
   * The value the server rendered last, which a morph compares its own with. The author's value
   * parts from it once the page writes one of its own; it is the same for the whole stack.
   */
  served: string | null;
  /** Whether it hands back what the hold beneath it, if any, wrote last instead. */
  linked: boolean;
  /**
   * The controller whose connection lets `written` last through a morph that renders `served`;
   * none where the lease follows the server, and on a hold read from a copy's record until its
   * lease takes it.
   */
  host?: LeaseHost | undefined;
  /**
   * Whether a morph took `written` off the element and the owner has not written since. The hold
   * then keeps its place in the stack alone: it covers no write, gives nothing back when it
   * leaves, and a return passes it over.
   */
  displaced?: boolean;
  /** Whether a morph rendered the element for another item and the owner has not written since. */
  isOther?: boolean;
  /**
   * The value of a lease that a morph to a copy of the page left on the element, for the top
   * hold to give back like its own; `undefined` once a lease has written over it.
   */
  leftover?: string | null | undefined;
  /** The live callback for a covered request to hide an element. */
  beforeHide?: ((fallback?: () => void) => void) | undefined;
  /**
   * The callback of a hold that left from beneath this one, for when the author's value this one
   * then returns to hides the element.
   */
  retreat?: ((fallback?: () => void) => void) | undefined;
  /** Cleared by a newer operation on this hold during a synchronous callback. */
  notifying?: boolean;
}

/** How an {@link AttributeLease} sits among the other owners' leases, and what a morph leaves of it. */
export interface AttributeLeaseOptions {
  /** Writes beneath the other owners' leases. */
  readonly base?: boolean;
  /** Has a new base hold keep a current value that no hold carries as authored. */
  readonly preserveAuthor?: boolean;
  /** Has the record say `hidden` as a boolean, for StateRegions, which finds its holds by scan. */
  readonly region?: boolean;
  /**
   * A stateless fallback that copies of a `hidden` record share. It must never capture a
   * controller or an element.
   */
  readonly restoredHide?: ((element: HTMLElement) => void) | undefined;
  /**
   * `"server"` has every Turbo morph show the server's value, also the one it rendered before. A
   * choice that is a form value follows the server so. The construction says why, in a comment
   * tagged `@stimeoFollowsServer`, and so does one that names no controller.
   */
  readonly afterMorph?: "server";
}

/** The holds on each element by attribute, and every lease's record name by attribute. */
interface AttributeLeaseRegistry {
  readonly stacks: WeakMap<Element, Map<string, AttributeHold[]>>;
  readonly names: Map<string, Set<string>>;
  /** Stateless retreats for copied hidden records whose owner has not connected. */
  readonly retreats: Map<string, (element: HTMLElement) => void>;
}

/** Names the registry, and its answers to the document's morphs, by the version of its shape. */
const REGISTRY = "stimeo-ui.attribute-lease.registry.v4";

/** Holds and record names coordinate across separately built package entries. */
const registry = sharedRegistry(
  REGISTRY,
  (): AttributeLeaseRegistry => ({
    stacks: new WeakMap(),
    names: new Map(),
    retreats: new Map(),
  }),
);

/** Whether a parsed record entry is an attribute value: a string, or `null` for absence. */
function isAttributeValue(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/**
 * Reads the record a lease left on `element`: the author's value (paired with the one the server
 * rendered last where the two differ), the value the lease wrote last, whether it hands back the
 * value beneath it (`false` before the names when it does not), whether a morph displaced it
 * (`true` before the names) and the records beneath it. `undefined` when the record is missing or
 * holds anything else.
 */
function readLeaseRecord(element: Element, record: string): AttributeLeaseRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(element.getAttribute(record) ?? "null");
    if (!Array.isArray(parsed)) return undefined;
    const [author, encoded, ...rest] = parsed as unknown[];
    const [original, served] = Array.isArray(author) ? (author as unknown[]) : [author, author];
    if (!isAttributeValue(original) || !isAttributeValue(served)) return undefined;
    let written: string | null;
    if (record.endsWith("-hidden-region")) {
      if (typeof encoded !== "boolean") return undefined;
      written = encoded ? "" : null;
      // A single-item array distinguishes a nonempty hidden value from the record names.
      const token = rest[0];
      if (encoded && Array.isArray(token)) {
        if (token.length !== 1 || typeof token[0] !== "string" || token[0] === "") return undefined;
        written = token[0];
        rest.shift();
      }
    } else {
      if (!isAttributeValue(encoded)) return undefined;
      written = encoded;
    }
    const linked = rest[0] !== false;
    if (!linked) rest.shift();
    const displaced = rest[0] === true;
    if (displaced) rest.shift();
    if (!rest.every((under): under is string => typeof under === "string")) return undefined;
    return { original, served, written, linked, displaced, beneath: rest };
  } catch {
    return undefined;
  }
}

/** The holds the complete ownership records on `element` describe, lowest first. */
function recordedHolds(element: Element, attribute: string): AttributeHold[] {
  const found: (AttributeLeaseRecord & { readonly record: string })[] = [];
  for (const record of registry.names.get(attribute) ?? []) {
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

/** The element's stack, seeded from complete ownership records once. */
function attributeStack(element: Element, attribute: string): AttributeHold[] {
  followMorphs();
  const byAttribute = registry.stacks.get(element) ?? new Map<string, AttributeHold[]>();
  registry.stacks.set(element, byAttribute);
  const stack = byAttribute.get(attribute) ?? recordedHolds(element, attribute);
  byAttribute.set(attribute, stack);
  return stack;
}

/** The hold the element's value is: the highest one that carries it. */
function holdShown(
  stack: readonly AttributeHold[],
  current: string | null,
): AttributeHold | undefined {
  return [...stack].reverse().find((hold) => carries(hold, current));
}

/** Whether a morph of the same item can leave what `hold` wrote on `element`. */
function lasts(hold: AttributeHold, element: Element): boolean {
  const { host, displaced, leftover } = hold;
  if (host === undefined || displaced || leftover !== undefined) return false;
  return isConnected(host) && !isHandedOver(host, element);
}

/** The highest hold from `top` down that lasts: what the element shows through the morph. */
function lastingHold(
  stack: readonly AttributeHold[],
  top: AttributeHold,
  element: Element,
): AttributeHold | undefined {
  return stack
    .slice(0, stack.indexOf(top) + 1)
    .reverse()
    .find((hold) => lasts(hold, element));
}

/**
 * What the server has for an attribute that is `value` on the element a morph renders: the
 * author's value, and the one it rendered. `copied` holds what the records there describe: such
 * an element is from a copy of a page its owners wrote on, so they know the author's value, and
 * the value one of them left on it is not what the server rendered.
 */
function serverValue(
  value: string | null,
  copied: readonly AttributeHold[],
): Pick<AttributeHold, "original" | "served"> {
  const top = copied.at(-1);
  const shown = holdShown(copied, value);
  return { original: top ? top.original : value, served: shown ? shown.served : value };
}

/**
 * Decides, before a morph renders `element`, which attributes it keeps: those that show what an
 * owner wrote while the server renders what it rendered last. Where the highest owner's value does
 * not last, the next one beneath it that does is shown instead. The answer holds nothing of
 * `rendered`: a morph the page cancels is never settled, and the answer outlives it.
 */
function beginMorph(element: Element, rendered: Element): ElementMorph | undefined {
  const stacks = registry.stacks.get(element);
  if (!stacks) return undefined;
  const kept = new Set<AttributeHold>();
  const keeps: string[] = [];
  const isOther = !isSameItem(element, rendered);
  for (const [attribute, stack] of isOther ? [] : stacks) {
    const top = holdShown(stack, element.getAttribute(attribute));
    const copied = recordedHolds(rendered, attribute);
    const { served } = serverValue(rendered.getAttribute(attribute), copied);
    if (!top || top.served !== served) continue;
    const hold = lastingHold(stack, top, element);
    if (!hold) continue;
    kept.add(hold);
    keeps.push(attribute, ...stack.map(({ record }) => record));
  }
  return { keeps, settle: (from) => takeServerValues(element, from, stacks, kept, isOther) };
}

/** Brings the document's Turbo morphs to the stacks, once per page. */
function followMorphs(): void {
  followElementMorphs(REGISTRY, beginMorph);
}

/**
 * Makes the values a morph rendered the author's on the element it kept. Every hold stays in
 * place, over the one beneath it. An attribute with a hold in `kept` shows that hold's value. Of
 * any other the element shows what the server sent, and what it shows until an owner writes again
 * is that owner's decision. A hold whose value is not on the element any more is displaced until
 * then. A `rendered` that carries lease records is a copy of a page its owners wrote, so its
 * author's value is the one in the records, and the value one of them wrote is no page's. An
 * attribute the page kept out of the morph leaves every hold what it had. An element no lease
 * holds is read again, records and all, by the next one. `isOther` says that the element stands
 * for another item now, which every owner of an attribute the morph rendered is told.
 */
function takeServerValues(
  element: Element,
  rendered: Element,
  stacks: Map<string, AttributeHold[]>,
  kept: ReadonlySet<AttributeHold>,
  isOther: boolean,
): void {
  for (const [attribute, stack] of stacks) {
    if (stack.length === 0) {
      stacks.delete(attribute);
      continue;
    }
    const copied = recordedHolds(rendered, attribute);
    const sent = rendered.getAttribute(attribute);
    const { original, served } = serverValue(sent, copied);
    const shown = element.getAttribute(attribute);
    const place = stack.findIndex((held) => kept.has(held));
    const hold = stack[place];
    const isLeftover = !hold && copied.some((other) => carries(other, shown));
    const isReplaced = hold !== undefined || (!isLeftover && shown === sent);
    stack.forEach((other, index) => {
      other.original = original;
      other.served = served;
      other.linked = true;
      other.leftover = isLeftover ? shown : undefined;
      if (index <= place && lasts(other, element)) return;
      if (isReplaced && other.written !== sent) other.displaced = true;
      if (isOther && shown === sent) other.isOther = true;
    });
    if (!hold) continue;
    for (const { record } of copied) element.removeAttribute(record);
    setAttributeIfChanged(element, attribute, hold.written);
    for (const [name, record] of stackRecords(element, stack)) {
      setAttributeIfChanged(element, name, record);
    }
  }
}

/** Whether `current` is `hold`'s to give back: the value it wrote, or a leftover in its place. */
function carries(hold: AttributeHold, current: string | null): boolean {
  return hold.leftover === current || (!hold.displaced && hold.written === current);
}

/** Whether a hold above `hold` wrote the `current` value, which is then that hold's. */
function isCovered(
  stack: readonly AttributeHold[],
  hold: AttributeHold,
  current: string | null,
): boolean {
  const above = stack.slice(stack.indexOf(hold) + 1);
  return above.some((other) => !other.displaced && other.written === current);
}

/** The hold a return of `hold` leads to, past the displaced; none where the author's is due. */
function holdBeneath(
  stack: readonly AttributeHold[],
  hold: AttributeHold,
): AttributeHold | undefined {
  const under = hold.linked ? stack[stack.indexOf(hold) - 1] : undefined;
  return under?.displaced ? holdBeneath(stack, under) : under;
}

/** The value a return of `hold` gives back. */
function valueBeneath(stack: readonly AttributeHold[], hold: AttributeHold): string | null {
  const under = holdBeneath(stack, hold);
  return under ? under.written : hold.original;
}

/** Makes the author's value `hold` has that of every hold above it that leads back to it. */
function shareOriginal(stack: readonly AttributeHold[], hold: AttributeHold): void {
  for (const above of stack.slice(stack.indexOf(hold) + 1)) {
    if (!above.linked) break;
    above.original = hold.original;
  }
}

/**
 * Ends the leftover a value `writer` shows replaces. A hold beneath it is covered by it from then
 * on; one above it, which has not written over it, is displaced.
 */
function endLeftover(stack: readonly AttributeHold[], writer: AttributeHold): void {
  const place = stack.indexOf(writer);
  stack.forEach((hold, index) => {
    if (hold.leftover === undefined) return;
    hold.leftover = undefined;
    if (index > place) hold.displaced = true;
  });
}

/**
 * The record of each owner in `stack`, `null` where the element says as much by itself. A region
 * can omit its record only when the element itself carries the author's value; `pending` is the
 * value about to be written there.
 */
function stackRecords(
  element: Element,
  stack: readonly AttributeHold[],
  pending?: string | null,
): Map<string, string | null> {
  const records = new Map<string, string | null>();
  stack.forEach((hold, index) => {
    const { original, served, displaced } = hold;
    const names = stack.slice(0, index).map((under) => under.record);
    const beneath = [...new Set(names.reverse())].filter((name) => name !== hold.record);
    const marker = [
      ...(hold.linked || beneath.length === 0 ? [] : [false]),
      ...(displaced ? [true] : []),
    ];
    const region = hold.record.endsWith("-hidden-region");
    const value = region
      ? pending === undefined
        ? element.getAttribute("hidden")
        : pending
      : hold.written;
    const written = region ? hold.written !== null : hold.written;
    const token = region && hold.written ? [[hold.written]] : [];
    const author = original === served ? original : [original, served];
    records.set(
      hold.record,
      (displaced || value === original) &&
        original === served &&
        beneath.length === 0 &&
        index === stack.length - 1
        ? null
        : JSON.stringify([author, written, ...token, ...marker, ...beneath]),
    );
  });
  return records;
}

/** Whether a lease of the owner's may take `hold` over: no lease has it, or its controller left. */
function isUnclaimed({ lease, host }: AttributeHold): boolean {
  return lease === null || (host !== undefined && !isConnected(host));
}

/** The lease's own hold, or an unclaimed one of its owner. */
function findHold(
  stack: readonly AttributeHold[],
  lease: object,
  record: string,
): AttributeHold | undefined {
  return (
    stack.find((held) => held.lease === lease) ??
    stack.find((held) => isUnclaimed(held) && held.record === record)
  );
}

/**
 * Inspects a derived writer's continuation without acquiring or returning a hold.
 * A covered hold may update beneath its cover. Without a hold, the expected authored
 * value is compared with the original beneath any temporary cover. The original
 * distinguishes an absent attribute from an empty one.
 */
export function readAttributeLease(
  element: Element,
  attribute: string,
  owner: string,
  lease: object,
  expected: string | null,
): { readonly allowed: boolean; readonly original: string | null } {
  const stack = attributeStack(element, attribute);
  const hold = findHold(stack, lease, `data-${owner}-${attribute}-lease`);
  const current = element.getAttribute(attribute);
  const original = (hold ?? holdShown(stack, current))?.original;
  const authored = original === undefined ? current : original;
  return {
    original: authored,
    allowed: hold
      ? carries(hold, current) || isCovered(stack, hold, current)
      : authored === expected,
  };
}

/**
 * The value `element`'s author wrote for `attribute`: what the top hold remembers while a lease
 * holds it, or else, on a copy no lease has touched, what the record of any owner carries.
 * `undefined` with neither, as when nothing has moved the attribute off the author's value. A
 * field a reveal turned from `password` into `text` still reads `"password"` here.
 */
export function leasedAuthorValue(element: Element, attribute: string): string | null | undefined {
  const top = registry.stacks.get(element)?.get(attribute)?.at(-1);
  if (top) return top.original;
  const suffix = `-${attribute}-lease`;
  for (const name of element.getAttributeNames()) {
    if (!name.startsWith("data-") || !name.endsWith(suffix)) continue;
    const record = readLeaseRecord(element, name);
    if (record) return record.original;
  }
  return undefined;
}

/**
 * Temporarily controls one attribute across a changing set of elements.
 *
 * The first write remembers the authored value, including the distinction between
 * an absent attribute and an authored empty string. Returning a lease restores that
 * value only while the attribute still matches the controller's last write. If a
 * consumer changed it in the meantime, the consumer owns the new value and teardown
 * leaves it alone.
 *
 * A `null` write deliberately removes the attribute while retaining the lease. This
 * is useful for derived ARIA whose valid absence is itself controller state, such as
 * an unbounded `aria-valuemin` or a blank spinbutton's `aria-valuenow`.
 *
 * **Every lease of an attribute shares one stack of holds per element**, whatever its owner
 * and whichever file of the package constructed it (the stacks are one per page): the holds
 * sit in the order their leases first wrote the element, each with the value it wrote last.
 * The element's value is the highest hold's that carries it, and the page's when none does.
 * A write reaches the element unless a hold above the writer carries the element's value: the
 * top hold always shows its writes, a hold beneath it shows nothing while a hold above keeps
 * its value on the element, and once the page has put a value there that no hold carries, the
 * next write of any hold replaces it. A return gives a value back only from the hold the
 * element's value is: the value the hold beneath it wrote last, or the author's once nothing
 * is beneath it; any other return only leaves the stack, and the page's value stays. Holds
 * that wrote the same value are told apart by the stack, never by the value: the higher one
 * keeps it. A first write over a top hold whose value the page has replaced takes the
 * element's value as the author's. Two instances of one controller on one element — an
 * element outside their scope — stack the same way.
 *
 * A **base lease** (`{ base: true }`) holds the element's own state rather than a value over
 * it — a form field's ARIA on its control is one — so its first write goes to the bottom of
 * the stack, beneath the leases of other owners already there: a temporary value another
 * owner leased stays shown and returns to the base lease's latest value. It takes the author's
 * value from the hold it goes beneath. With `preserveAuthor`, a value of the page's own that it
 * writes over is the author's instead, for the holds above that lead back to it too: whichever
 * lease returns last gives it back, also where a hold above wrote the very value the base does.
 *
 * **The stack travels with the element.** While a hold shows a value other than the author's, lies
 * on another hold or is covered by one, the element carries its owner's record
 * `data-<owner>-<attribute>-lease`: JSON of the author's value and the value the hold wrote last
 * (each a string, or `null` for an absent attribute; the author's paired with the value the server
 * rendered last once the page has written one of its own), `false` where the hold hands back the
 * author's value rather than the latest value of the hold beneath it, `true` where a morph
 * displaced the hold, and the records of every hold beneath it, nearest first. Returning the last
 * lease of an owner removes its record. A copy of the element — a page Turbo restores from its
 * cache is one — therefore carries the stack, and the first lease to touch the copy reads it back
 * under the record names of the leases constructed so far, which include every lease that wrote a
 * record the cache holds, and orders the holds by the records each one lists beneath it. Each
 * lease takes the hold its owner's record describes over in place. Complete records for distinct
 * owners preserve their order across a copy. The records describe holds by owner, not by instance:
 * one owner holding the element more than once leaves only its topmost hold's record, which the
 * first of its leases to write or return on the copy takes. Lower holds of that owner and their
 * positions are absent; mutually listed owners cannot express their full live order. A hold with
 * no other beside it that showed the author's value or was displaced carries no record and is
 * taken by its first write on the copy. Missing or unreadable records also leave their holds
 * unknown, so copying the DOM does not promise identical decisions for every live stack. Without a
 * record it can read, a new stack takes the current value as the author's.
 *
 * **A Turbo morph brings the author's value up to date.** Turbo reports every element it
 * renders again with `turbo:morph-element`, and what the event's `newElement` has for the
 * attribute becomes the author's value of every hold on the element; a `newElement` that is
 * itself a copy with records gives the author's value they carry. The holds keep their places,
 * each over the one beneath it, so whichever owner writes first afterwards, the returns lead
 * back to the server's value. Where no lease of the attribute keeps its value, as below, the
 * morph takes the value and the records off the element, and the next write puts its own back.
 *
 * **A lease keeps its value on the element through a morph** while its controller is connected and
 * the element stands for the same item, until the server's value differs from the one it rendered
 * last or the element goes over to another controller of its kind ({@link isHandedOver}), which
 * starts from the server's value. The server's page knows nothing of what the user did since, so
 * rendering the same value again says nothing about it. The attribute and the records of its stack
 * are kept out of the morph altogether, so nothing flickers and a `tabindex` that holds focus stays.
 * An owner returns the lease of an element that stops being its own while its controller goes on:
 * nothing else takes the value off then. A lease that follows the server
 * ({@link AttributeLeaseOptions.afterMorph}), or that names no controller, keeps nothing. Where
 * the highest owner's value does not last, the element shows the next one beneath it that does. A
 * value of the page's own is not kept, and neither is one whose owner handed it over and nobody
 * has taken. {@link displaced} tells an owner after the morph whether the server's value took its
 * place. A hold whose controller has disconnected without returning it is there for the owner's
 * next lease, like one handed over.
 *
 * **A morph displaces every other hold whose value it replaced, until the owner writes again.** The
 * element shows what the server sent, and the owner may leave it so: it follows the server,
 * with {@link adopt} or without, or it has left the page and never returns its hold. What it
 * wrote before the morph is then no value of the element's. A displaced hold keeps its place
 * and nothing else: it covers no write, its return leaves the element alone, and a return from
 * above passes it over, to the next hold beneath whose owner has written or to the author's
 * value. So a lease that comes and goes leaves the element as it found it, and what the owner
 * writes while that lease lies over it is what the lease gives back.
 *
 * A value a lease wrote on the page a copy was taken of is no page's: no owner adopts it or
 * yields to it, and it displaces no hold. The return of the top hold replaces it like a value of
 * its own, and so does the first write; the holds above that writer are displaced then. Only
 * Turbo's event tells a server's value from a page's write. After a morph made by anything but
 * Turbo, the holds keep the author's value they had, and a return gives it back once its owner
 * has written again. Where a page cancels `turbo:before-morph-attribute`, the element and the
 * holds keep their values and the server's is the author's all the same.
 *
 * The lease has no lifecycle of its own. One set of document listeners, added with the page's first
 * stack, serves the leases of every package file; they find the holds through the element of
 * each event and keep no lease and no element alive. Nothing rewinds a live page before Turbo
 * caches it: `turbo:before-cache` also fires on pages that stay.
 */
export class AttributeLease<T extends Element = Element> {
  readonly #attribute: string;
  readonly #record: string;
  readonly #base: boolean;
  readonly #preserveAuthor: boolean;
  readonly #host: LeaseHost | undefined;
  readonly #held: Set<T> | undefined;

  /**
   * @param attribute - The attribute whose temporary values this lease owns.
   * @param host - The controller it writes for, whose identifier names the record on the element;
   *   `null` where none does, and `owner` names the record.
   * @param options - What it writes over and leaves behind ({@link AttributeLeaseOptions}).
   */
  constructor(attribute: string, host: LeaseHost, options?: AttributeLeaseOptions);
  constructor(
    attribute: string,
    host: null,
    options: AttributeLeaseOptions & { readonly owner: string },
  );
  constructor(
    attribute: string,
    host: LeaseHost | null,
    options: AttributeLeaseOptions & { readonly owner?: string } = {},
  ) {
    const owner = host?.identifier ?? options.owner;
    this.#attribute = attribute;
    this.#record = `data-${owner}-${attribute}-${options.region ? "region" : "lease"}`;
    this.#held = options.region ? undefined : new Set<T>();
    this.#base = options.base === true;
    this.#preserveAuthor = options.preserveAuthor === true;
    this.#host = options.afterMorph === "server" ? undefined : (host ?? undefined);
    const names = registry.names;
    names.set(attribute, (names.get(attribute) ?? new Set<string>()).add(this.#record));
    if (options.restoredHide) registry.retreats.set(this.#record, options.restoredHide);
  }

  /**
   * Writes or removes the leased attribute while preserving its authored value.
   * `beforeWrite` runs before a change to that attribute. A covered request to
   * set `hidden` keeps its retreat until the covering lease returns the element,
   * passing the returning lease's callback as a fallback for a departed owner.
   * `beforeHide` can recheck the target on that later release. A synchronous
   * replacement of this request returns false to stop the caller's pass.
   */
  write(
    element: T,
    value: string | null,
    beforeWrite?: (fallback?: () => void) => void,
    beforeHide = beforeWrite,
  ): boolean {
    const stack = attributeStack(element, this.#attribute);
    const hold = this.#take(stack) ?? this.#acquire(element, stack);
    this.#held?.add(element);
    const current = element.getAttribute(this.#attribute);
    const changing = current !== value && !this.#covered(element, stack, hold);
    if (!this.#prepare(hold, changing && beforeWrite)) return false;
    const shows = !this.#covered(element, stack, hold);
    if (shows && element.getAttribute(this.#attribute) !== current) return true;
    hold.beforeHide = this.#attribute === "hidden" && value !== null ? beforeHide : undefined;
    hold.written = value;
    hold.displaced = false;
    hold.isOther = false;
    if (shows) endLeftover(stack, hold);
    hold.leftover = undefined;
    this.#publish(element, stack, shows ? value : undefined);
    return true;
  }

  /**
   * The owner's latest request, including a covered request on a restored copy, or the value
   * of a lease a morph to a copy left in its place.
   */
  written(element: T): string | null | undefined {
    const hold = this.#take(this.#existing(element));
    const current = element.getAttribute(this.#attribute);
    return hold?.leftover === current ? current : hold?.written;
  }

  /**
   * Whether a Turbo morph put another value in place of the owner's latest request, and the owner
   * has not written since. An owner that reads its state from the attribute takes the value the
   * element shows for it then, and writes its own again at any other time.
   */
  displaced(element: T): boolean {
    const hold = this.#take(this.#existing(element));
    if (!hold) return false;
    const { displaced, leftover, written } = hold;
    return displaced === true || (leftover !== undefined && leftover !== written);
  }

  /**
   * Whether a Turbo morph rendered the element for another item, or for one that nothing tells to
   * be the same ({@link isSameItem}), and the owner has not written since. The server's value can
   * be the one the owner wrote for the item before, so {@link displaced} does not tell it.
   */
  isOther(element: T): boolean {
    return this.#take(this.#existing(element))?.isOther === true;
  }

  /** The value the server rendered last, while this lease holds the element. */
  served(element: T): string | null | undefined {
    return this.#take(this.#existing(element))?.served;
  }

  /**
   * Takes an observed page write as the author's value without rewriting the attribute.
   *
   * An observer may identify a page write even when it repeats this lease's value.
   * Linked holds above inherit the new authored value; this hold no longer returns
   * to a hold beneath it. Returns false when no hold exists, when a morph to a copy
   * left the value of a lease there, or when `ifChanged` finds the value still carried
   * by this hold or one above it.
   */
  adopt(element: T, options: { readonly ifChanged?: boolean } = {}): boolean {
    const stack = this.#existing(element);
    const hold = this.#take(stack);
    if (!hold) return false;
    const current = element.getAttribute(this.#attribute);
    if (hold.leftover === current) return false;
    if (options.ifChanged && (carries(hold, current) || isCovered(stack, hold, current))) {
      return false;
    }
    this.#held?.add(element);
    hold.notifying = false;
    hold.beforeHide = undefined;
    hold.original = current;
    hold.linked = false;
    hold.leftover = undefined;
    shareOriginal(stack, hold);
    this.#mark(element, stack);
    return true;
  }

  /**
   * Returns one lease, also on a restored copy, to the value the hold beneath it wrote last — the
   * next one whose owner has written since the last morph — or the author's, without overwriting
   * a value a consumer wrote since. Says whether there was a lease to return: a hold this lease
   * has, or the hold a copy's record describes while no live lease of the owner has taken it — a
   * copy of a page an earlier connection wrote carries one. As on write, `beforeWrite` runs only
   * before an actual change to the leased attribute.
   */
  return(element: T, beforeWrite?: () => void): boolean {
    return this.release(element, beforeWrite) !== "absent";
  }

  /** A superseded release leaves the newer request in control of the rest of the host. */
  release(element: T, beforeWrite?: () => void): "absent" | "superseded" | "released" {
    const stack = this.#existing(element);
    const hold = this.#take(stack);
    if (!hold) return "absent";
    const returning = holdBeneath(stack, hold);
    const current = element.getAttribute(this.#attribute);
    const change = valueBeneath(stack, hold) !== current && this.#owns(element, stack, hold);
    const restore = returning ? returning.beforeHide : hold.original === null ? null : hold.retreat;
    const retreat = returning && registry.retreats.get(returning.record);
    const fallback =
      beforeWrite ??
      (retreat && current === null && element instanceof HTMLElement
        ? () => retreat(element)
        : undefined);
    const notify = restore ? () => restore(beforeWrite) : fallback;
    if (!this.#prepare(hold, change && notify)) return "superseded";
    // A synchronous callback can change the stack as well as the element.
    this.#held?.delete(element);
    const owns = this.#owns(element, stack, hold);
    const value = valueBeneath(stack, hold);
    if (owns) endLeftover(stack, hold);
    const index = stack.indexOf(hold);
    stack.splice(index, 1);
    const above = stack[index];
    if (above?.linked) {
      above.linked = hold.linked;
      if (this.#attribute === "hidden") {
        above.retreat = beforeWrite ?? hold.beforeHide ?? hold.retreat;
      }
    }
    this.#publish(element, stack, owns ? value : undefined);
    return "released";
  }

  /** Returns every lease it holds, with the same ownership check as {@link return}. */
  returnAll(): void {
    for (const element of Array.from(this.#held ?? [])) this.return(element);
  }

  /**
   * Leaves every value where it is, for the next lease of the owner that writes or returns the
   * element: it takes the hold over in place, as it does one on a copy of the page. For an
   * instance that disconnects without returning what it wrote, which another instance can follow.
   */
  handOver(): void {
    for (const element of this.#held ?? []) {
      const hold = this.#existing(element).find(({ lease }) => lease === this);
      if (!hold) continue;
      hold.lease = null;
      hold.host = undefined;
    }
    this.#held?.clear();
  }

  /** A scan past a foreign record must not seed the stack before its owners arrive. */
  #existing(element: T): AttributeHold[] {
    return (
      registry.stacks.get(element)?.get(this.#attribute) ??
      (element.hasAttribute(this.#record) ? attributeStack(element, this.#attribute) : [])
    );
  }

  /** Its hold in `stack`, taking over an unclaimed one of its owner. */
  #take(stack: AttributeHold[]): AttributeHold | undefined {
    const hold = findHold(stack, this, this.#record);
    if (hold) {
      hold.lease = this;
      hold.host = this.#host;
    }
    return hold;
  }

  /**
   * A new hold: a base one at the bottom, any other on top, over the top hold where the element
   * shows what a return to that would.
   */
  #acquire(element: T, stack: AttributeHold[]): AttributeHold {
    const current = element.getAttribute(this.#attribute);
    const top = stack.at(-1);
    const bottom = stack[0];
    const shows =
      top && (carries(top, current) || (top.displaced && valueBeneath(stack, top) === current));
    const over = shows ? top : undefined;
    const from = this.#base
      ? this.#preserveAuthor && !stack.some((held) => carries(held, current))
        ? undefined
        : bottom
      : over;
    const hold: AttributeHold = {
      lease: this,
      record: this.#record,
      written: current,
      original: from ? from.original : current,
      served: bottom ? bottom.served : current,
      linked: !this.#base && over !== undefined,
      host: this.#host,
    };
    if (this.#base && bottom) {
      bottom.linked = true;
      stack.unshift(hold);
      shareOriginal(stack, hold);
    } else stack.push(hold);
    return hold;
  }

  /** Whether a hold above `hold` carries the element's value, which is then that hold's. */
  #covered(element: T, stack: readonly AttributeHold[], hold: AttributeHold): boolean {
    return isCovered(stack, hold, element.getAttribute(this.#attribute));
  }

  /** Whether the element's value is `hold`'s to give back, rather than a higher hold's. */
  #owns(element: T, stack: readonly AttributeHold[], hold: AttributeHold): boolean {
    return holdShown(stack, element.getAttribute(this.#attribute)) === hold;
  }

  /** Attribute records precede the value; host-scanned regions publish visibility first. */
  #publish(element: T, stack: readonly AttributeHold[], value: string | null | undefined): void {
    if (this.#held) this.#mark(element, stack, value);
    if (value !== undefined) setAttributeIfChanged(element, this.#attribute, value);
    if (!this.#held) this.#mark(element, stack);
  }

  /** Leaves each owner's record of its topmost hold, and none for an owner that has left. */
  #mark(element: T, stack: readonly AttributeHold[], pending?: string | null): void {
    const records = stackRecords(element, stack, pending);
    if (!records.has(this.#record)) records.set(this.#record, null);
    for (const [name, recorded] of records) {
      setAttributeIfChanged(element, name, recorded);
    }
  }

  /** Leaves the current hold intact while another lease may acquire the same attribute. */
  #prepare(hold: AttributeHold, notify: false | undefined | (() => void)): boolean {
    if (hold.notifying) {
      hold.notifying = false;
      return true;
    }
    if (!notify) return true;
    hold.notifying = true;
    try {
      notify();
      return hold.notifying;
    } finally {
      hold.notifying = false;
    }
  }
}
