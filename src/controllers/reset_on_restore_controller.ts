import { Controller } from "@hotwired/stimulus";
import { validSelector } from "../utils/declared_value";
import {
  closestInFlatTree,
  deepActiveElement,
  flatTreeContains,
  flatTreeParent,
  isRenderedForFocus,
  type TabStopElement,
} from "../utils/focus_candidate";
import { ListenerSet } from "../utils/listener_set";
import { LivedMark } from "../utils/lived_mark";
import { dismissWithin, leavePlaces, retreatFocus } from "../utils/retreat_focus";

/** Field types whose state is authored markup rather than something a user changed. */
const STATELESS_INPUT_TYPES = new Set(["hidden", "submit", "reset", "button", "image"]);

/**
 * Returns one field to the state its markup declared, discarding what the user
 * changed — the single-field form of a form reset.
 *
 * Assigning `""` would not do this. For a text field it throws away the authored
 * value; for a checkbox, a radio, or a hidden field the `value` IDL attribute
 * writes straight through to the content attribute, so the markup itself is
 * rewritten while the checkedness (the part the user actually moved) is left
 * alone; and for a select it can leave nothing selected at all — a state the page
 * never had.
 */
function restoreField(element: Element): void {
  if (element instanceof HTMLTextAreaElement) {
    element.value = element.defaultValue;
    return;
  }
  if (element instanceof HTMLSelectElement) {
    // An option's declared selectedness is its `selected` content attribute.
    for (const option of element.options) option.selected = option.hasAttribute("selected");
    return;
  }
  if (element instanceof HTMLInputElement) {
    if (element.type === "checkbox" || element.type === "radio") {
      element.checked = element.defaultChecked;
    } else if (element.type === "file") {
      // A file field takes no value but the empty one, so assigning its default
      // back would throw on markup that declared one.
      element.value = "";
    } else if (!STATELESS_INPUT_TYPES.has(element.type)) {
      element.value = element.defaultValue;
    }
  }
}

/** What the page knows of the one-line field in use, and what became of its text since. */
interface FieldInUse {
  readonly field: HTMLInputElement;
  /**
   * What the field held as the focus came to it, or as it last reported a `change`; null once
   * anything but typing, a sweep included, has given it another value, or a script has reported one.
   */
  reported: string | null;
  /** What typing, or a sweep, last left in the field. */
  text: string;
  /** True once the user has typed in it since: a box or a slider is never typed in. */
  typed: boolean;
  /** True once a sweep has left the field with what it reported. */
  putBack: boolean;
}

/** The record of `target` as the page has just heard of it; null for anything but such a field. */
function inUse(target: EventTarget | null): FieldInUse | null {
  if (!(target instanceof HTMLInputElement)) return null;
  return {
    field: target,
    reported: target.value,
    text: target.value,
    typed: false,
    putBack: false,
  };
}

/**
 * Headless **restore reset** — Hotwire-specific, with no APG pattern. When Turbo restores a
 * page from its cache (Back and Forward, or a promoted frame navigation followed by Back),
 * it returns transient UI declared in the markup (open disclosures, typed-in values, shown
 * overlays, flash messages) to the state the page was written in, so the restored page is
 * not frozen mid-interaction. A page that stays on screen is never reset. Place one on
 * `<body>` or around the region it covers.
 *
 * Markup contract (identifier: `stimeo--reset-on-restore`):
 *   <body data-controller="stimeo--reset-on-restore">
 *     <details data-reset-attr="open">…</details>     <!-- remove these attributes -->
 *     <div data-reset-class="is-open is-loading">…</div> <!-- remove these classes -->
 *     <form data-reset-form>…</form>                   <!-- form.reset() -->
 *     <input data-reset-value>                          <!-- back to its authored state -->
 *     <div data-reset-hidden>transient overlay</div>    <!-- re-hide -->
 *     <div data-reset-remove>flash toast</div>          <!-- drop from the DOM -->
 *   </body>
 *
 * `scope` narrows the sweep to the first descendant matching that CSS selector;
 * left empty (the default) it covers the whole element. A selector the engine
 * cannot read falls back to that default rather than taking the sweep down with
 * it, and so does one that matches nothing.
 *
 * `reset` dispatches `{}`.
 *
 * @remarks
 * Behavior only and **idempotent** — every run converges on the same initial state,
 * holding no module-scope state. The sweep removes attributes and classes, resets
 * forms, returns fields to their authored state, re-hides and removes nodes, and then
 * dispatches `stimeo--reset-on-restore:reset`.
 *
 * **Which page is a restored one.** Every connection marks the element with
 * `data-stimeo--reset-on-restore-lived`, and nothing removes the mark: Turbo copies the
 * page into its cache at different moments of a navigation, before the controller
 * disconnects or after, and the copy carries the mark either way. A new instance that
 * finds the mark is on such a copy and runs the sweep once. Server markup never carries
 * the mark, so a fresh render keeps an authored `open` or value. A reconnect of the same
 * instance — an in-page move, a `data-turbo-permanent` element carried to the next page —
 * runs nothing, and neither does `turbo:before-cache`, which Turbo also dispatches on
 * pages that stay (a promoted frame navigation, a `popstate` without Turbo state, a
 * refresh of a cached URL). A Turbo morph keeps only the attributes the server sent, so
 * the mark is written again after one. A cached page Turbo shows as a preview is a copy
 * as well and is reset, before the fresh response replaces it.
 *
 * The `reset` a restored copy runs is dispatched while that copy connects, before the
 * controllers inside it: a document or window listener hears it, an action on a
 * controller inside does not. Stimeo controllers are written to normalize their own
 * transient state when they connect to a restored copy. {@link reset} is also a public
 * action that runs the sweep on the live page. Focus on a control that the sweep takes off the
 * screen moves on to one that stays; on a control that was off the screen before, it is left to
 * whatever hid that control. Where the sweep gives a field the user typed in back the text the page
 * knows, the `change` that WebKit reports for it all the same is kept from the page. That covers a
 * one-line text field of the document itself, not a date, that took the focus while this controller
 * was connected.
 */
export class ResetOnRestoreController extends Controller<HTMLElement> {
  static override values = {
    scope: { type: String, default: "" },
  };
  static actions = ["reset"] as const;
  static events = ["reset"] as const;

  declare scopeValue: string;

  /** The `scope` declaration after validation; empty when it cannot be parsed. */
  #scopeSelector = "";

  #connected = false;

  readonly #listeners = new ListenerSet();

  #inUse: FieldInUse | null = null;

  /** Writes the mark a restored copy carries, and tells such a copy from a fresh render. */
  readonly #lived = new LivedMark(this.identifier);

  /**
   * Validates the scope declaration once, keeping only a selector the engine can
   * read.
   *
   * A selector reads back as an ordinary string, so a malformed one survives
   * until it is handed to the DOM. Falling back to the default keeps the sweep
   * running with a visible, findable result instead of silently taking it down.
   */
  scopeValueChanged(): void {
    this.#scopeSelector = validSelector(this.element, this.scopeValue, "");
  }

  /** Marks the element, and resets a restored copy of it once. */
  override connect(): void {
    this.#connected = true;
    this.#followFields();
    if (this.#lived.connect(this.element) === "restored") this.reset();
  }

  /** Stops following morphs and fields; the mark stays for the copy Turbo may take after this. */
  override disconnect(): void {
    this.#connected = false;
    this.#listeners.dispose();
    this.#inUse = null;
    this.#lived.disconnect();
  }

  /**
   * Resets transient UI within scope to its initial state: applies the declarative
   * `data-reset-*` cleanup, then emits `reset`. Safe to call any number of times
   * (idempotent).
   */
  reset(): void {
    const root = this.#scopeRoot();
    const shown = this.#shownFocus(root);
    dismissWithin(this.#places(root));
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;

    // A modal without a control to return focus to leaves it where it was, off the screen by now.
    const held = deepActiveElement(document) === shown ? shown : this.#shownFocus(root);
    for (const element of root.querySelectorAll("[data-reset-attr]")) {
      for (const name of (element.getAttribute("data-reset-attr") ?? "").split(/\s+/)) {
        if (name) element.removeAttribute(name);
      }
    }
    for (const element of root.querySelectorAll("[data-reset-class]")) {
      for (const token of (element.getAttribute("data-reset-class") ?? "").split(/\s+/)) {
        if (token) element.classList.remove(token);
      }
    }
    this.#noteOtherText();
    for (const element of root.querySelectorAll("[data-reset-form]")) {
      if (element instanceof HTMLFormElement) element.reset();
    }
    for (const element of root.querySelectorAll("[data-reset-value]")) {
      restoreField(element);
    }
    const known = this.#inUse;
    if (known) {
      if (known.field.value === known.reported) known.putBack = true;
      else this.#noteOtherText();
      known.text = known.field.value;
    }
    // Leaving a field has the browser report its text, so the field has its own back by now.
    if (held) leavePlaces(this.#places(root));
    // A listener of the focus that moves can turn the controller off too.
    if (!this.#connected) return;

    for (const element of root.querySelectorAll<HTMLElement>("[data-reset-hidden]")) {
      element.hidden = true;
    }
    // Removal runs last so it cannot drop a node another rule still needed to visit.
    for (const element of root.querySelectorAll("[data-reset-remove]")) {
      element.remove();
    }
    if (held && deepActiveElement(document) === held) this.#leaveClosed(held);

    this.dispatch("reset");
  }

  /**
   * Follows the one-line field in use, to keep from the page a `change` that tells it nothing.
   *
   * WebKit takes a field that `form.reset()` put back as one that has reported nothing yet, so the
   * field reports the text it was given back as the focus leaves it. The other engines report none
   * where the page knows that text and only typing has changed it since.
   */
  #followFields(): void {
    const capture = { capture: true };
    const onFocusin = ({ target }: Event) => {
      this.#inUse = inUse(target);
    };
    const onBeforeinput = ({ target }: Event) => {
      this.#noteOtherText();
      if (this.#inUse?.field === target) this.#inUse.typed = true;
    };
    const onInput = (event: Event) => {
      const known = this.#inUse;
      if (!known || event.target !== known.field) return;
      known.text = known.field.value;
      // Only typing has a type: the button that clears a search field and a toggled box have none.
      if (!(event as InputEvent).inputType) known.reported = null;
    };
    const onChange = (event: Event) => {
      const known = this.#inUse;
      if (!known || event.target !== known.field) return;
      const { value } = known.field;
      if (!event.isTrusted) {
        if (known.reported !== value) known.reported = null;
        return;
      }
      if (known.typed && known.putBack && known.reported === value)
        event.stopImmediatePropagation();
      this.#inUse = inUse(known.field);
    };
    this.#listeners.add(window, "focusin", onFocusin, capture);
    this.#listeners.add(window, "beforeinput", onBeforeinput, capture);
    // Not in the capture phase: a component that formats the text does so as it hears this.
    this.#listeners.add(window, "input", onInput);
    this.#listeners.add(window, "change", onChange, capture);
  }

  /** Has the next `change` reach the page where the field in use holds a text that nobody typed. */
  #noteOtherText(): void {
    const known = this.#inUse;
    if (known && known.field.value !== known.text) known.reported = null;
  }

  /** What the sweep hides or removes as a whole, read as the page stands now. */
  #places(root: Element): HTMLElement[] {
    return [...root.querySelectorAll<HTMLElement>("[data-reset-hidden], [data-reset-remove]")];
  }

  /** The control inside `root` that has focus, while it is on the screen. */
  #shownFocus(root: Element): TabStopElement | null {
    const active = deepActiveElement(document) as TabStopElement | null;
    return active && flatTreeContains(root, active) && isRenderedForFocus(active) ? active : null;
  }

  /**
   * Moves focus on from `held` where an attribute or a class took it off the screen as it went,
   * as `open` does: to the summary of the disclosure around it, or to the nearest control.
   */
  #leaveClosed(held: TabStopElement): void {
    if (isRenderedForFocus(held)) return;
    const summaries: (HTMLElement | null)[] = [];
    let details = closestInFlatTree(held, "details");
    while (details) {
      summaries.push(details.querySelector<HTMLElement>(":scope > summary"));
      const around = flatTreeParent(details);
      details = around && closestInFlatTree(around, "details");
    }
    retreatFocus(held, summaries);
  }

  /** The scan root: a `scope` descendant when set, else the controller element. */
  #scopeRoot(): Element {
    if (!this.#scopeSelector) return this.element;
    return this.element.querySelector(this.#scopeSelector) ?? this.element;
  }
}
