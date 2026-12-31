import { PropertySymbol } from "happy-dom";

/**
 * Gives a `<form>` and a `<select>` one identity, as they have in a browser.
 *
 * happy-dom wraps both elements in a `Proxy` that answers for their named and indexed
 * controls. The tree, the queries and the events hand a page the proxy, but the methods
 * run on the element behind it, and two answers a controller relies on let that element
 * out: the record of an attribute change names it as its `target`, and `closest()` returns
 * it when the element itself matches. The two objects are not `===` and share no `WeakMap` key, so Stimulus,
 * which looks an element's scope up by the record's target, connects a second controller
 * to the `<form>` whose attribute changed, and a comparison of `closest("form")` with
 * the form fails.
 *
 * Both answers are turned back into the proxy where they leave happy-dom: the record
 * before any observer receives it, so `takeRecords()` and every observer class built on
 * happy-dom's see the same target, and the return value of `closest()`. The records of
 * inserted and removed nodes name the proxies already. `Attr.ownerElement`, `this` inside
 * a listener that is a plain function, and `getRootNode()` of a detached element still give
 * the element behind the proxy, and `isSameNode()` and `compareDocumentPosition()` do not
 * know the proxy as that element.
 */
interface Wrapped {
  readonly [PropertySymbol.proxy]?: object | null;
}

interface ReportedRecord {
  target: Node;
}

/** The object a query returns for `node`: its proxy when happy-dom wraps it, else itself. */
const asQueried = <T extends Node>(node: T): T =>
  ((node as T & Wrapped)[PropertySymbol.proxy] as T | null | undefined) ?? node;

const nodeProto = Node.prototype as unknown as {
  [PropertySymbol.reportMutation](record: ReportedRecord): void;
};
const nativeReportMutation = nodeProto[PropertySymbol.reportMutation];
nodeProto[PropertySymbol.reportMutation] = function reportMutation(record): void {
  record.target = asQueried(record.target);
  nativeReportMutation.call(this, record);
};

const nativeClosest = Element.prototype.closest;
Element.prototype.closest = function closest(this: Element, selector: string): Element | null {
  const found = nativeClosest.call(this, selector);
  return found && asQueried(found);
};
