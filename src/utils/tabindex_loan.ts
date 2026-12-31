import { setAttributeIfChanged } from "./attribute_write";
import {
  type ElementMorph,
  followElementMorphs,
  isConnected,
  type LeaseHost,
} from "./element_morphs";
import { deepActiveElement, type TabStopElement } from "./focus_candidate";
import { queryOpenDescendants } from "./query_open_descendants";
import { sharedRegistry } from "./shared_registry";

/** One loan's hold on one element's `tabindex`, in the stack every loan of it shares. */
interface LoanHold {
  /** The loan holding it; `null` for a loan read from a copy's record until a loan takes it. */
  loan: object | null;
  readonly record: string;
  readonly value: string;
  /** Whether it hands back the value of the hold beneath it; otherwise no `tabindex`. */
  linked: boolean;
  /** The controller whose connection the loan is in use for, where it named one. */
  host?: LeaseHost | undefined;
}

/** The loans on each element, bottom first, and every loan's record name. */
interface TabindexLoanRegistry {
  readonly stacks: WeakMap<TabStopElement, LoanHold[]>;
  readonly names: Set<string>;
}

/** Names the registry, and its answers to the document's morphs, by the version of its shape. */
const REGISTRY = "stimeo-ui.tabindex-loan.registry.v1";

/** The loans on each element and the record names, one per page. */
const registry = sharedRegistry(
  REGISTRY,
  (): TabindexLoanRegistry => ({ stacks: new WeakMap(), names: new Set() }),
);

/** Whether a loan of the owner's may take `hold` over: no loan has it, or its controller left. */
function isUnclaimed({ loan, host }: LoanHold): boolean {
  return loan === null || (host !== undefined && !isConnected(host));
}

/**
 * Keeps a loan in use on an element a morph renders without a `tabindex` of the author's: taking
 * it off would drop the focus it carries. A `tabindex` the server renders is the author's from
 * then on, so it ends the loans.
 */
function beginMorph(element: Element, rendered: Element): ElementMorph | undefined {
  const stack = registry.stacks.get(element as TabStopElement);
  if (!stack?.length) return undefined;
  const isLent = (from: Element) => [...registry.names].some((record) => from.hasAttribute(record));
  const current = element.getAttribute("tabindex");
  const isKept =
    stack.some((hold) => hold.value === current && !isUnclaimed(hold)) &&
    (!rendered.hasAttribute("tabindex") || isLent(rendered));
  return {
    keeps: isKept ? ["tabindex", ...stack.map(({ record }) => record)] : [],
    settle: (from) => {
      if (from.hasAttribute("tabindex") && !isLent(from)) stack.length = 0;
    },
  };
}

/** Brings the document's Turbo morphs to the stacks, once per page. */
function followMorphs(): void {
  followElementMorphs(REGISTRY, beginMorph);
}

/** Focus can be retargeted to a shadow host rather than exposed on the document. */
function holdsFocus(element: TabStopElement): boolean {
  return element.matches(":focus") || deepActiveElement(element.ownerDocument) === element;
}

/**
 * Shared bookkeeping for a `tabindex` a controller lends an element temporarily.
 *
 * A controller that must move focus somewhere the author never made focusable
 * (a landmark root, a scroll destination) reaches for the same trick: add a
 * `tabindex` just-in-time and hand it back once it is no longer needed. The
 * borrow is the easy half; the return is what the two conditions below are for.
 *
 * **Returning needs two conditions, not one.** Owning the borrow is not enough:
 * the attribute must also still hold the value this instance wrote. A consumer
 * that changed it afterwards — `tabindex="0"` to make the root its own Tab stop
 * — owns it now, and removing it there silently discards authored markup. The
 * bookkeeping is dropped when returned. With `preserveFocus`, a focused element
 * still showing this loan keeps its hold and record until a later return can finish.
 * Returning to the same `tabindex` value performs no write to that attribute; ownership
 * records are likewise reflected only when their serialized values change.
 *
 * **Never borrow over a value no loan holds.** An element whose `tabindex` no loan
 * holds — the author's, or one the page wrote over the loans — is the author's to
 * control, so there is nothing to lend and nothing to return.
 *
 * **Every loan of an element shares one stack of loans**, whatever its owner and
 * whichever file of the package constructed it (the stacks are one per page). A loan
 * lends over the loans that hold the element while its `tabindex` is theirs — sharing
 * their value, or covering it with its own — and lends again where the page removed
 * the `tabindex`. The `tabindex` is the highest loan's that lends its value: returning
 * that loan gives the element the value of the loan beneath it, or no `tabindex`, and
 * any other return only leaves the stack. So two loans of one value — every focus trap
 * lends its container under one owner — keep it until the last of them returns, and a
 * loan lent after the page removed an earlier one's `tabindex` keeps it when the
 * earlier one returns.
 *
 * **A loan is recorded on the element.** Lending writes
 * `data-<owner>-tabindex-loan` holding the value the owner's topmost loan lends next
 * to the `tabindex`, and the owner's last loan to end removes it. A copy of the
 * element — a page Turbo restores from its cache is one — so tells its owners' loans
 * from an authored `tabindex`: `lend()` takes over a loan its owner recorded, and
 * `reclaim()` gives back one no loan has taken over; the `tabindex` goes with the last
 * of them. A copy keeps no order of its loans beyond putting those of the value it
 * carries on top. Without a record a `tabindex` is the author's. Nothing returns a
 * live loan before Turbo caches the page: `turbo:before-cache` also fires on pages
 * that stay, and the loan is still in use there.
 *
 * **A Turbo morph leaves a loan in use alone**, `tabindex` and record, while the server renders
 * no `tabindex`: the element may hold focus, which goes with the attribute. One the server comes
 * to render is the author's, and ends every loan of the element. A loan is in use until it is
 * returned, or, where it names its controller (`acrossMorphs`), until that controller disconnects:
 * the next morph then takes the `tabindex` off, and the owner's next loan may take its place.
 *
 * The registry is keyed by element, so a controller borrowing on a single
 * element (`this.element`) and one borrowing across a changing set of targets
 * use the same API — the single-element case is a set of one. It holds no
 * opinion about *when* to borrow or where focus goes next; that stays in the
 * controller.
 *
 * **The API is deliberately small.** Each consumer entry includes its own copy
 * of the class, so unused methods still increase its runtime output.
 *
 * @example
 * ```ts
 * readonly #tabindex = new TabindexLoan("-1", this.identifier);
 *
 * connect() {
 *   this.#tabindex.reclaim(this.element);
 * }
 *
 * #rescueFocus() {
 *   this.#tabindex.lend(this.element);
 *   this.element.focus();
 * }
 *
 * disconnect() {
 *   this.#tabindex.returnAll();
 * }
 * ```
 */
export class TabindexLoan<T extends TabStopElement = HTMLElement> {
  readonly #value: string;
  readonly #record: string;
  readonly #preserveFocus: boolean;
  readonly #host: LeaseHost | undefined;
  readonly #lent = new Set<T>();

  /**
   * @param value - the `tabindex` to lend. `"-1"` is programmatically focusable but
   *   not a Tab stop; `"0"` is a real Tab stop, which a scroll region with no
   *   focusable content of its own needs.
   * @param owner - Names the record on the element; the controller's identifier.
   * @param options - `preserveFocus`: keep a shown loan while its element holds focus;
   *   `acrossMorphs`: the controller the loan is in use for, which a controller names when it can
   *   disconnect without returning the loan.
   */
  constructor(
    value: string,
    owner: string,
    options: {
      readonly preserveFocus?: boolean;
      readonly acrossMorphs?: LeaseHost | undefined;
    } = {},
  ) {
    this.#value = value;
    this.#record = `data-${owner}-tabindex-loan`;
    this.#preserveFocus = options.preserveFocus === true;
    this.#host = options.acrossMorphs;
    registry.names.add(this.#record);
  }

  /**
   * Lends `element` the value over the loans holding its `tabindex`, or where the page removed
   * it; a `tabindex` no loan holds is left alone, and a loan recorded on a copy taken over.
   * `onlyIfUnfocusable` starts no new loan on an element that carries any `tabindex` or is
   * natively focusable (a `tabIndex` of `0` or more).
   */
  lend(element: T, options: { readonly onlyIfUnfocusable?: boolean } = {}): void {
    const stack = this.#stack(element);
    const current = element.getAttribute("tabindex");
    const held = this.#take(stack);
    const linked = stack.at(-1)?.value === current;
    if (!held && options.onlyIfUnfocusable && (current !== null || element.tabIndex >= 0)) return;
    if (!held && current !== null && !linked) return;
    this.#lent.add(element);
    if (!held) {
      stack.push({
        loan: this,
        record: this.#record,
        value: this.#value,
        linked,
        host: this.#host,
      });
    }
    this.#mark(element, stack);
    if (current === null || (!held && current !== this.#value)) {
      element.setAttribute("tabindex", this.#value);
    }
  }

  /** Returns one live or restored loan, retaining a focus-protected hold for a later return. */
  return(element: T): boolean {
    const stack = this.#stack(element);
    const hold = this.#take(stack);
    if (!hold) return false;
    if (!this.#release(element, stack, hold, this.#preserveFocus)) {
      this.#lent.add(element);
      return false;
    }
    this.#lent.delete(element);
    return true;
  }

  /** Returns every loan, retaining focus-protected ones even outside the current target set. */
  returnAll(): void {
    for (const element of Array.from(this.#lent)) this.return(element);
  }

  /**
   * Gives back a loan its owner recorded on a restored copy that no loan has taken over, unless
   * the record holds another value or the element holds focus.
   */
  reclaim(element: TabStopElement): void {
    if (element.getAttribute(this.#record) !== this.#value) return;
    const stack = this.#stack(element);
    const hold = stack.find((held) => isUnclaimed(held) && held.record === this.#record);
    if (hold && !holdsFocus(element)) this.#release(element, stack, hold);
  }

  /** Gives back, as {@link reclaim} does, every loan of its owner recorded inside `root`. */
  reclaimWithin(root: ParentNode): void {
    for (const element of queryOpenDescendants<TabStopElement>(root, `[${this.#record}]`)) {
      this.reclaim(element);
    }
  }

  /** Its hold in `stack`, taking over an unclaimed one of its owner that lends the same value. */
  #take(stack: readonly LoanHold[]): LoanHold | undefined {
    const hold =
      stack.find((held) => held.loan === this) ??
      stack.find(
        (held) => isUnclaimed(held) && held.record === this.#record && held.value === this.#value,
      );
    if (hold) {
      hold.loan = this;
      hold.host = this.#host;
    }
    return hold;
  }

  /** The element's loans, read from its records the first time. */
  #stack(element: TabStopElement): LoanHold[] {
    followMorphs();
    const stack = registry.stacks.get(element) ?? this.#seed(element);
    registry.stacks.set(element, stack);
    return stack;
  }

  /** The loans a copy's records describe, those of the value it carries on top. */
  #seed(element: TabStopElement): LoanHold[] {
    const current = element.getAttribute("tabindex");
    const holds: LoanHold[] = [];
    for (const record of registry.names) {
      const value = element.getAttribute(record);
      if (value !== null) holds.push({ loan: null, record, value, linked: true });
    }
    holds.sort((one, other) => Number(one.value === current) - Number(other.value === current));
    for (const [index, hold] of holds.entries()) hold.linked = index > 0;
    return holds;
  }

  /** Takes `hold` off, handing the value it shows to the loan beneath. */
  #release(
    element: TabStopElement,
    stack: LoanHold[],
    hold: LoanHold,
    preserveFocus = false,
  ): boolean {
    const current = element.getAttribute("tabindex");
    const index = stack.indexOf(hold);
    const owns =
      current === hold.value && !stack.slice(index + 1).some((above) => above.value === current);
    if (owns && preserveFocus && holdsFocus(element)) return false;
    stack.splice(index, 1);
    const above = stack[index];
    if (above) above.linked &&= hold.linked;
    this.#mark(element, stack);
    if (!owns) return true;
    const below = hold.linked ? stack[index - 1] : undefined;
    if (!below) element.removeAttribute("tabindex");
    else if (below.value !== current) element.setAttribute("tabindex", below.value);
    return true;
  }

  /** Leaves each owner's record of the value its topmost loan lends. */
  #mark(element: TabStopElement, stack: readonly LoanHold[]): void {
    const records = new Map<string, string | null>([[this.#record, null]]);
    for (const hold of stack) records.set(hold.record, hold.value);
    for (const [name, recorded] of records) {
      setAttributeIfChanged(element, name, recorded);
    }
  }
}
