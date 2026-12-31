import { holdsFocus } from "./composition_tracker";
import { FormResetWatcher } from "./form_reset_watcher";
import { ListenerSet } from "./listener_set";
import { followMorphs, unlessByMorph } from "./morph_in_progress";
import { isSameItem } from "./same_item";

/** A control whose text the user types. */
type TextControl = HTMLInputElement | HTMLTextAreaElement;

/** What a morph has rendered of the inputs so far. */
interface InputMorph {
  readonly inputs: readonly TextControl[];
  /** What the server rendered each input from, for those that stand for the same item. */
  readonly rendered: Map<TextControl, TextControl>;
  /** The inputs that have their text and not the server's. */
  readonly kept: Set<TextControl>;
}

/**
 * The text a user is still typing into a component's inputs, which a Turbo morph leaves alone.
 *
 * What a form submits is the server's after a morph, for a component as for a plain control. A
 * text nobody has confirmed yet is not a value of the form's so far: the query of a list, a tag
 * before its delimiter, the first digits of a code. Turbo would put the text the server rendered in
 * the middle of the word.
 *
 * The draft begins as the user types in one of the inputs, or as the component puts in what the
 * user gave it otherwise ({@link begin}). It ends as the focus leaves the component, as Turbo
 * submits their form, as that form is reset, and as the component takes the text in
 * ({@link settle}). While it goes on, a morph keeps the text of every one of the inputs, also where
 * the server renders another value than before: an answer to what was typed a moment ago comes back
 * late.
 *
 * A component that moves is connected again, and the draft goes on, whether a morph or the page
 * moved it: the user has not left the input, even where the move dropped the focus. The end is
 * therefore put off until a connection that follows would have come. A focus that was dropped does
 * not leave the component again, so the draft ends as well once anything else on the page has it.
 *
 * The inputs hold one text between them, so a morph keeps it in all of them or in none. One that
 * comes to stand for another item (`isSameItem`), that is gone or that is added ends the draft, and
 * the server's values are then in every input. Each input needs an authored `id` or `data-value`,
 * with all present keys unchanged, to keep the draft. This is judged once the morph is over, ahead
 * of the pass of the component: Turbo renders the inputs one by one, and takes one out with what is
 * around it, or without a word.
 *
 * The helper holds the text only. What the component shows for it, such as a filtered list, the
 * component derives again from the input in its own pass after the morph.
 *
 * @example
 * ```ts
 * readonly #draft = new TextDraft(() => this.inputTargets);
 *
 * connect() {
 *   this.#draft.observe(this.element);
 * }
 * disconnect() {
 *   this.#draft.disconnect();
 * }
 * #select(option: HTMLElement) {
 *   this.#draft.settle();
 * }
 * ```
 */
export class TextDraft {
  readonly #inputs: () => readonly TextControl[];
  readonly #listeners = new ListenerSet();
  /** The input the user typed in last, while its text is a draft. */
  #typed: TextControl | null = null;

  /** The morph under way, until it is judged. */
  #morph: InputMorph | null = null;
  /** The component, while it is connected. */
  #root: HTMLElement | null = null;
  /** Set as the draft is about to end, until the component is connected again. */
  #isEnding = false;
  /** Ends the draft with a reset that goes through, which leaves none of the text. */
  readonly #resets = new FormResetWatcher(
    (form) => this.#isIn(form),
    () => this.settle(),
  );

  /**
   * @param inputs - Reads the resolved targets that hold one text between them, as the digits of a
   *   code do. An element the component goes on holding without its target attribute is none: a
   *   morph takes the attribute off for good, or the identifier off the component.
   */
  constructor(inputs: () => readonly TextControl[]) {
    this.#inputs = inputs;
  }

  /** Whether the inputs hold a text nobody has confirmed. */
  get active(): boolean {
    return this.#typed !== null && this.#owns(this.#typed);
  }

  /** Starts to follow the inputs inside `root`; call from `connect()`. */
  observe(root: HTMLElement): void {
    followMorphs();
    this.#root = root;
    // The script that moved the component can have sent the focus on, and nothing reports it again.
    const { activeElement, body } = root.ownerDocument;
    if (activeElement === body) this.#isEnding = false;
    // The capture phase comes before an action of the component's, which can settle the text.
    this.#listeners.add(root, "input", this.#onInput, { capture: true });
    this.#listeners.add(root, "focusout", (event) => {
      const { relatedTarget } = event;
      // On the way to another element the focus is nowhere, also in the microtasks of this event.
      const isInside = relatedTarget instanceof Node && root.contains(relatedTarget);
      if (!isInside) unlessByMorph(event, () => this.#end());
    });
    const onFocusIn = (event: Event) => {
      if (!event.composedPath().includes(root)) this.#end();
    };
    // A dialog can keep the event from bubbling here.
    this.#listeners.add(document, "focusin", onFocusIn, { capture: true });
    this.#resets.observe();
    this.#listeners.add(root, "turbo:before-morph-element", this.#onBeforeMorph);
    this.#listeners.add(root, "turbo:before-morph-attribute", this.#onBeforeMorphAttribute);
    this.#listeners.add(document, "turbo:submit-start", this.#onSubmit);
  }

  /** Begins the draft in `input`, for a text that the component puts in itself, as one pasted. */
  begin(input: TextControl): void {
    this.#typed = input;
  }

  /** Ends the draft: the component took the text in, or dropped it. */
  settle(): void {
    this.#typed = null;
  }

  /**
   * Releases the listeners; call from `disconnect()`. The draft ends unless `observe()` follows as
   * the component is connected again.
   */
  disconnect(): void {
    this.#root = null;
    this.#listeners.dispose();
    this.#resets.disconnect();
    this.#end();
  }

  /** Ends the draft, unless the component is connected again or has the focus by then. */
  #end(): void {
    this.#isEnding = true;
    // Chromium reports the focus ahead of the move, and Stimulus hears of the move a turn later.
    queueMicrotask(() =>
      queueMicrotask(() => {
        const { activeElement } = (this.#root ?? document).getRootNode() as Document | ShadowRoot;
        if (this.#isEnding && !this.#root?.contains(activeElement)) this.settle();
      }),
    );
  }

  readonly #onInput = ({ target }: Event): void => {
    // An input event begins a draft only on an owned field that holds focus.
    if (this.#owns(target) && holdsFocus(target)) this.#typed = target;
  };

  readonly #onSubmit = ({ target }: Event): void => {
    if (this.#isIn(target)) this.settle();
  };

  readonly #onBeforeMorph = (event: Event): void => {
    if (!this.#typed) return;
    this.#morph ??= this.#beginMorph();
    const input = this.#morph.inputs.find((each) => each === event.target);
    const { newElement } = (event as CustomEvent<{ newElement?: TextControl }>).detail;
    if (!input || !newElement) return;
    if (isSameItem(input, newElement)) this.#morph.rendered.set(input, newElement);
    else this.settle();
  };

  readonly #onBeforeMorphAttribute = (event: Event): void => {
    const { attributeName } = (event as CustomEvent<{ attributeName: string }>).detail;
    const input = event.target as TextControl;
    // An element that the morph makes an input of has no text to keep.
    if (attributeName !== "value" || !this.#morph?.rendered.has(input)) return;
    event.preventDefault();
    this.#morph.kept.add(input);
  };

  /** Notes the inputs ahead of the morph, and has it judged as soon as it is over. */
  #beginMorph(): InputMorph {
    queueMicrotask(() => this.#judge());
    return { inputs: this.#inputs(), rendered: new Map(), kept: new Set() };
  }

  /**
   * Keeps the text where the morph left every input, or shows the server's in all of them. What
   * the server rendered is what a reset of the form brings back either way.
   */
  #judge(): void {
    const { inputs, rendered, kept } = this.#morph as InputMorph;
    this.#morph = null;
    const now = this.#inputs();
    if (now.length !== inputs.length || now.some((input, at) => input !== inputs[at]))
      this.settle();
    for (const input of kept) {
      const { defaultValue, value } = rendered.get(input) as TextControl;
      const text = this.#typed ? input.value : value;
      if (input.defaultValue !== defaultValue) input.defaultValue = defaultValue;
      // A write of the text it has can move the caret.
      if (input.value !== text) input.value = text;
    }
  }

  /** Whether one of the inputs is in the form `target`. */
  #isIn(target: EventTarget | null): boolean {
    return this.#inputs().some(({ form }) => form === target);
  }

  #owns(target: EventTarget | null): target is TextControl {
    return this.#inputs().some((input) => input === target);
  }
}
