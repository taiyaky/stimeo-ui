/** The name of the field that carries the page's CSRF token, which every rendering draws anew. */
const tokenName = (page: Document) =>
  page.querySelector<HTMLMetaElement>('meta[name="csrf-param"]')?.content;

/**
 * The options `select` starts with: the ones the server marks, or, in a select that always has a
 * choice, the first one there can be. A morph marks that one as it puts it back.
 */
function initialChoice(select: HTMLSelectElement): readonly HTMLOptionElement[] {
  const options = [...select.options];
  const marked = options.filter((option) => option.hasAttribute("selected"));
  if (marked.length > 0 || select.multiple || select.size > 1) return marked;
  return options.filter((option) => !option.matches(":disabled")).slice(0, 1);
}

/**
 * What `field` adds to a submission of its form; nothing for a button, which only a press adds.
 * `isRendered` asks for what it adds as the server rendered it.
 */
function valuesOf(field: Element, isRendered: boolean): readonly unknown[] {
  if (field instanceof HTMLSelectElement) {
    const chosen = [...field.options].filter((option) => option.selected);
    return (isRendered ? initialChoice(field) : chosen)
      .filter((option) => !option.matches(":disabled"))
      .map((option) => option.value);
  }
  if (field instanceof HTMLInputElement) {
    if (["submit", "image", "button", "reset"].includes(field.type)) return [];
    const isOn = isRendered ? field.defaultChecked : field.checked;
    if (["checkbox", "radio"].includes(field.type) && !isOn) return [];
  }
  const isText = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement;
  if (isText) return [isRendered ? field.defaultValue : field.value];
  // An element of the page's own that takes part in its form.
  return field.localName.includes("-") ? [Reflect.get(field, "value")] : [];
}

/** Where `address` leads on `page` as it is now; none, or an empty one, leads to the page. */
function resolve(address: string | null, page: Document): string | null {
  try {
    return new URL(address || page.URL.replace(/#.*/, ""), page.baseURI).href;
  } catch {
    return address;
  }
}

/** What a press sends, each part as text that compares with a later reading. */
export interface Sending {
  /** Where it goes, and how: the address, the method, the encoding, and whether it can be sent. */
  readonly to: string;
  /** Every value of the form, and the button's own. */
  readonly content: string;
}

/**
 * What a press of `trigger` sends now: the `href` of a link, or the `action`, the `method` and
 * every value of `form`, with what the button adds or replaces. What does not decide where the
 * press goes is left out, such as the `action` of a form whose button has a `formaction`.
 *
 * For a component that lets the user answer before it goes on: a Turbo morph can render another
 * item into the link or form that was asked about, and the server can render another value under
 * the same `id`. An `id` tells neither, so what is sent is compared itself. A text the user typed
 * counts as well: a morph that puts the server's back changes what is sent. In `answers`, where
 * the user goes on answering, the fields count as the server rendered them.
 *
 * The CSRF token does not count, since each rendering carries another. Its field is the one the
 * page names in `<meta name="csrf-param">`, which `csrf_meta_tags` of Rails renders beside the
 * token; in a page without one, every rendering of a form with a token reads as another.
 *
 * The form is not submitted for it, and no `formdata` event fires.
 *
 * @param trigger - The link, the button, or the form where no button started the submission.
 * @param form - The form that is submitted, if one is.
 * @param answers - The part of the page that takes the user's answer.
 */
export function sentBy(
  trigger: Element,
  form: HTMLFormElement | null,
  answers?: Element | null,
): Sending {
  const page = trigger.ownerDocument;
  const token = tokenName(page);
  const values = [...(form?.elements ?? [])].flatMap((field) => {
    const name = field.getAttribute("name");
    if (!name || name === token || field.matches(":disabled")) return [];
    const isRendered = answers?.contains(field) ?? false;
    return valuesOf(field, isRendered).map((value) => [name, value]);
  });
  const href = trigger.getAttribute("href");
  const own = ["name", "value"].map((name) => trigger.getAttribute(name));
  // What the button says takes the place of what the form does. Read as attributes: a field named
  // `action` takes the place of the form's own property.
  const says = (name: string) =>
    trigger.getAttribute(`form${name}`) ?? form?.getAttribute(name) ?? null;
  const submission = [resolve(says("action"), page), says("method"), says("enctype")];
  return {
    to: JSON.stringify([
      href !== null && resolve(href, page),
      form && [...submission, form.isConnected],
    ]),
    // A button that is disabled adds nothing.
    content: JSON.stringify([trigger.matches(":disabled") || own, values]),
  };
}

/** What an element inside a surface can say of the item: where it leads and what it sends. */
const ITEM_PARTS = "a, form, button, input, select, option, textarea";
const ITEM_ATTRIBUTES = [
  ...["href", "action", "method", "form", "formaction", "formmethod"],
  ...["name", "value", "checked"],
];
/** A frame that loads what it shows, after the page and again after each morph of the page. */
const LOADING_FRAME = "turbo-frame[src]";

/**
 * What tells the item `surface` shows from another one: its `id` and `data-value`, or, where it
 * has neither, what it says and what it can send, as text that compares with a later reading.
 *
 * For a component that stays open while a Turbo morph renders the page again: an `id` names the
 * item, whatever the server changes inside. Nothing names it without one, so any other words, any
 * other link and any other value of the server's make another item of it: "Delete A?" must not
 * become "Delete B?" under the user's hand. Fields count as the server rendered them, so what the
 * user typed is none of it, and the CSRF token is left out as {@link sentBy} leaves it out. A
 * `turbo-frame` with a `src` counts by that address: its contents go with the morph and load
 * again after it.
 *
 * A component inside that writes words or values of its own, as a counter does, makes the
 * readings differ once it has. The `id` is what tells the same item there.
 */
export function itemIn(surface: Element): string {
  const keys = ["id", "data-value"].map((name) => surface.getAttribute(name) || null);
  if (keys.some((key) => key !== null)) return JSON.stringify(keys);
  const token = tokenName(surface.ownerDocument);
  const frames = [...surface.querySelectorAll(LOADING_FRAME)];
  const isLoaded = (node: Node) => frames.some((frame) => frame !== node && frame.contains(node));
  const parts = [...surface.querySelectorAll(ITEM_PARTS)]
    .filter((part) => !isLoaded(part) && (!token || part.getAttribute("name") !== token))
    .map((part) => [
      ITEM_ATTRIBUTES.map((name) => part.getAttribute(name)),
      part instanceof HTMLSelectElement && initialChoice(part).map(({ index }) => index),
    ]);
  const texts = surface.ownerDocument.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
  const said: (string | null)[] = [];
  while (texts.nextNode()) {
    if (!isLoaded(texts.currentNode)) said.push(texts.currentNode.nodeValue);
  }
  const link = surface.ownerDocument.createElement("a");
  const loads = frames
    .filter((frame) => !isLoaded(frame))
    .map((frame) => {
      // Turbo writes the full address in place of the one the server rendered.
      link.setAttribute("href", frame.getAttribute("src") ?? "");
      return link.href;
    });
  return JSON.stringify([said.join("").replace(/\s+/g, " ").trim(), parts, loads]);
}
