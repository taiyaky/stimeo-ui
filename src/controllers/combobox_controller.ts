import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { syncActiveOption } from "../utils/active_option";
import { hasModifierChord, isReservedArrowChord } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { CompositionTracker } from "../utils/composition_tracker";
import { commitField, writeField } from "../utils/field_mirror";
import { FormResetWatcher } from "../utils/form_reset_watcher";
import { ListenerSet } from "../utils/listener_set";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { MoveCounter } from "../utils/move_counter";
import { scrollOptionIntoView } from "../utils/option_scroll";
import { SafeTimeout } from "../utils/safe_timeout";
import type { StateReason } from "../utils/state_reason";
import { StateRegions } from "../utils/state_regions";
import { targetSelector } from "../utils/target_selector";

/** Quiet period before a new remote query starts. */
const SEARCH_DEBOUNCE_MS = 150;

/** A result belongs to one query, source address and set of live targets. */
interface RemoteSearch {
  readonly address: string;
  readonly input: HTMLInputElement;
  readonly field: HTMLInputElement;
  readonly list: HTMLElement;
  readonly query: string;
  readonly abort: AbortController;
  state: "loading" | "ready" | "error";
}

/**
 * Headless, accessible combobox behavior (list autocomplete).
 *
 * Selection reflects the input and popup before notifying listeners. A synchronous
 * replacement selection suppresses the older confirmation that has not yet been sent.
 *
 * Markup contract (identifier: `stimeo--combobox`):
 *   <div data-controller="stimeo--combobox">
 *     <input type="text" role="combobox" aria-expanded="false"
 *            aria-autocomplete="list" aria-controls="listbox"
 *            data-stimeo--combobox-target="input"
 *            data-action="input->stimeo--combobox#filter
 *                         keydown->stimeo--combobox#onKeydown
 *                         focus->stimeo--combobox#open
 *                         click->stimeo--combobox#open" />
 *     <ul id="listbox" role="listbox" data-stimeo--combobox-target="list" hidden>
 *       <li role="option" id="opt-apple" data-value="apple"
 *           data-stimeo--combobox-target="option"
 *           data-action="click->stimeo--combobox#select">Apple</li>
 *       <!-- more options -->
 *     </ul>
 *     <p data-stimeo--combobox-target="empty" hidden>No fruit matches.</p>
 *   </div>
 *
 * Implements the WAI-ARIA APG **Combobox** pattern with a listbox popup and
 * list-autocomplete. Focus stays in the input; the active option is tracked with
 * `aria-activedescendant` rather than by moving DOM focus.
 *
 * `selected` dispatches `{ value: string, reason: StateReason }`.
 *
 * @remarks
 * By default, opening the list filters authored options by a case-insensitive
 * substring of their text and preserves authored `hidden` values. Selecting an
 * option writes its `data-value` (or its text) to the input.
 *
 * With `sourceUrl`, the same-origin endpoint filters the options. Selecting a
 * result writes its label (`data-label` or text) to the input and its record ID
 * (`data-value`) to the named `field` target. Opening with a selected ID uses an
 * empty query. Editing the label clears the ID, including during IME composition.
 * The new search waits for confirmed text.
 *
 * An open list with zero visible options sets `data-stimeo--combobox-empty` on
 * the root and reveals optional `empty` targets outside the list. In remote mode
 * this requires a successful result. A pending or failed search keeps the empty
 * regions hidden and reports its state through the `status` target.
 *
 * Focus, click or confirmed input opens the popup. ArrowDown and ArrowUp move
 * the active option with wrapping. Home and End reach the first and last visible options.
 * Enter commits the active option. Selection, Escape, Tab and outside clicks
 * close the popup.
 */
export class ComboboxController extends Controller<HTMLElement> {
  /** Identifies the latest published state transition. */
  readonly #moves = new MoveCounter();
  #moveToken = 0;

  static override targets = ["input", "list", "option", "empty", "field", "status", "retry"];
  static override values = {
    sourceUrl: String,
    loadingMessage: { type: String, default: "Searching…" },
    resultsMessage: { type: String, default: "{count} found." },
    emptyMessage: { type: String, default: "No results." },
    errorMessage: { type: String, default: "Search failed. Try again." },
  };
  static actions = ["close", "filter", "onKeydown", "open", "retry", "select"] as const;
  static events = ["selected"] as const;

  declare readonly emptyTargets: HTMLElement[];
  declare readonly inputTarget: HTMLInputElement;
  declare readonly inputTargets: HTMLInputElement[];
  declare readonly listTarget: HTMLElement;
  declare readonly listTargets: HTMLElement[];
  declare readonly optionTargets: HTMLElement[];
  declare readonly hasInputTarget: boolean;
  declare readonly hasListTarget: boolean;
  declare readonly hasFieldTarget: boolean;
  declare readonly fieldTarget: HTMLInputElement;
  declare readonly statusTargets: HTMLElement[];
  declare readonly retryTargets: HTMLButtonElement[];
  declare readonly sourceUrlValue: string;
  declare readonly loadingMessageValue: string;
  declare readonly resultsMessageValue: string;
  declare readonly emptyMessageValue: string;
  declare readonly errorMessageValue: string;

  #search: RemoteSearch | null = null;
  readonly #searchTimer = new SafeTimeout();
  #confirmedLabel: string | undefined;
  #renderedSource = "";

  /** Owns `hidden` on the regions declared for the empty state. */
  readonly #emptyRegion = new StateRegions({ whenTrue: () => this.emptyTargets }, this.identifier);
  /** Stable ID of the active option; the live element is resolved before every use. */
  #activeId: string | null = null;
  #connected = false;
  /** The list the open state was last applied to. */
  #list: HTMLElement | null = null;
  /** The popup state retained while there is no list to render it. */
  #open = false;
  /** The option entry requested by an arrow while the list was unavailable. */
  #pendingEntry: -1 | 1 | null = null;
  /** Borrows `hidden` on the list, to give back when an element stops being the list. */
  readonly #listHidden = new AttributeLease<HTMLElement>("hidden", this.identifier);
  /** Borrows `hidden` on options excluded by the query. */
  readonly #optionHidden = new AttributeLease<HTMLElement>("hidden", this.identifier);
  /** Borrows `aria-expanded` on the input, to give back when an element stops being the input. */
  readonly #expanded = new AttributeLease<HTMLElement>("aria-expanded", this.identifier);
  /** Borrows `aria-activedescendant` on the input, for the same return. */
  readonly #activeDescendant = new AttributeLease<HTMLElement>(
    "aria-activedescendant",
    this.identifier,
  );
  readonly #optionSelected = new AttributeLease<HTMLElement>("aria-selected", this.identifier);
  readonly #knownOptions = new Set<HTMLElement>();
  /** Collapses one mutation batch of target callbacks into a single pass. */
  readonly #reconcile = new MicrotaskCoalescer(() => this.#reconcileOptions());
  /**
   * Suppresses {@link ComboboxController.open | open} for the duration of the
   * programmatic re-focus in `#select`, so committing a value (which returns focus
   * to the input) does not immediately re-open the listbox via a `focus`-bound
   * action.
   */
  #suppressOpen = false;
  /** Applies the input text to the local filter or remote query when composition ends. */
  readonly #composition = new CompositionTracker({ onEnd: () => this.filter() });

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();
  readonly #formReset = new FormResetWatcher(
    (form) => Boolean(this.sourceUrlValue) && this.inputTargets[0]?.form === form,
    () => {
      this.#readRemoteLabel();
      this.#cancelSearch();
      this.close();
    },
  );
  readonly #remoteMorph = new MorphRenderWatcher(() => {
    if (!this.sourceUrlValue) return;
    this.#readRemoteLabel();
    this.#cancelSearch();
    this.#reconcileOptions();
  });

  /** Starts closed with no active option and registers the outside-click listener. */
  override connect(): void {
    const options = new Set(this.optionTargets);
    for (const option of this.#knownOptions) {
      if (!options.has(option)) this.#returnOption(option);
    }
    if (this.hasInputTarget) this.#composition.observe(this.inputTarget);
    this.close();
    this.#list = this.hasListTarget ? this.listTarget : null;
    this.#listeners.add(document, "click", this.#onOutsideClick, { capture: true });
    this.#connected = true;
    this.#renderedSource = this.sourceUrlValue;
    this.#reconcile.activate();
    this.#formReset.observe();
    this.#remoteMorph.observe(this.element);
  }

  /** Removes the document-level listener registered in {@link connect}. */
  override disconnect(): void {
    this.#connected = false;
    this.#reconcile.cancel();
    this.#cancelSearch();
    this.#composition.disconnect();
    this.#listeners.dispose();
    this.#formReset.disconnect();
    this.#remoteMorph.disconnect();
  }

  /** Tracks an input added initially or after connect. */
  inputTargetConnected(input: HTMLInputElement): void {
    this.#composition.observe(input);
    if (input === this.inputTarget) this.#readRemoteLabel();
    if (this.#connected) this.#queueOptionReconciliation();
  }

  /** Reads the label paired by the page with a newly rendered form field. */
  fieldTargetConnected(): void {
    this.#readRemoteLabel();
    this.#queueOptionReconciliation();
  }

  /** Stops a request addressed to a form field that has left the widget. */
  fieldTargetDisconnected(): void {
    this.#queueOptionReconciliation();
  }

  /** A new source supersedes any response and options from the previous address. */
  sourceUrlValueChanged(): void {
    this.#queueOptionReconciliation();
  }

  /** Applies new status copy to the current search state. */
  loadingMessageValueChanged(): void {
    if (this.sourceUrlValue) this.#reflectRemoteSearch();
  }

  /** Applies new status copy to the current search state. */
  resultsMessageValueChanged(): void {
    if (this.sourceUrlValue) this.#reflectRemoteSearch();
  }

  /** Applies new status copy to the current search state. */
  emptyMessageValueChanged(): void {
    if (this.sourceUrlValue) this.#reflectRemoteSearch();
  }

  /** Applies new status copy to the current search state. */
  errorMessageValueChanged(): void {
    if (this.sourceUrlValue) this.#reflectRemoteSearch();
  }

  /**
   * Removes composition listeners, gives an input that no longer resolves as one back its
   * `aria-expanded` and `aria-activedescendant` — after `disconnect()` too, since dropping
   * the identifier leaves the element on the page — and reconciles the input that stays.
   */
  inputTargetDisconnected(input: HTMLInputElement): void {
    this.#composition.unobserve(input);
    if (!this.inputTargets.includes(input)) {
      this.#expanded.return(input);
      this.#activeDescendant.return(input);
    }
    this.#queueOptionReconciliation();
  }

  /** Applies the open state to a list that arrives after connect in front of the others. */
  listTargetConnected(): void {
    this.#adoptList();
  }

  /**
   * Applies the open state to the list left, then gives a list that no longer resolves as
   * the target its own `hidden` back — after `disconnect()` too, since dropping the
   * identifier leaves the element on the page. The open state is read off the departing
   * list first, while it still carries it.
   */
  listTargetDisconnected(list: HTMLElement): void {
    this.#adoptList();
    if (!this.listTargets.includes(list)) this.#listHidden.return(list);
  }

  /** Settles a connecting region on the side the empty state is on. */
  emptyTargetConnected(): void {
    this.#reflectEmptyState();
  }

  /** Establishes the active-state baseline, then reconciles a runtime addition. */
  optionTargetConnected(option: HTMLElement): void {
    if (!this.#knownOptions.has(option)) {
      this.#knownOptions.add(option);
      syncActiveOption([option], null, this.#optionSelected);
    }
    if (this.#connected) this.#queueOptionReconciliation();
  }

  /** Returns attributes when an option leaves this scope, then reconciles the survivors. */
  optionTargetDisconnected(option: HTMLElement): void {
    if (!this.scope.containsElement(option) || !this.optionTargets.includes(option)) {
      this.#returnOption(option);
    }
    if (this.#connected) this.#queueOptionReconciliation();
  }

  /** Releases the attributes lent to an option while it belonged to this combobox. */
  #returnOption(option: HTMLElement): void {
    this.#knownOptions.delete(option);
    this.#optionSelected.return(option);
    this.#optionHidden.return(option);
  }

  /**
   * Opens the listbox for confirmed input, filtering local options or queuing a remote
   * search. Editing a confirmed remote label clears the ID even during composition.
   */
  filter(event?: InputEvent): void {
    const composing = this.#composition.isComposing(event);
    if (this.sourceUrlValue && this.hasFieldTarget && this.hasInputTarget) {
      if (this.inputTarget.value !== this.#confirmedLabel && writeField(this.fieldTarget, ""))
        this.#moveToken = this.#moves.record();
      if (composing && this.#search && !this.#isCurrentSearch(this.#search)) {
        this.#cancelSearch();
        this.#setActive(-1);
        this.#reflectEmptyState();
      }
    }
    if (composing) return;
    this.open();
  }

  /**
   * Opens the listbox and filters local options against the current input.
   * Remote mode uses an empty query for a selected ID and the input text otherwise.
   * Reopening reuses the current search. A new query waits for the debounce interval.
   * A disabled, read-only or composing remote input leaves the popup as it is.
   */
  open(): void {
    if (!this.hasInputTarget || this.#suppressOpen) return;
    if (
      this.sourceUrlValue &&
      (this.inputTarget.matches(":disabled, [readonly]") || this.#composition.isComposing())
    )
      return;
    this.#adoptList();
    if (!this.sourceUrlValue) this.#applyFilter();
    this.#open = true;
    this.#pendingEntry = null;
    if (this.hasListTarget) this.#listHidden.write(this.listTarget, null);
    this.#expanded.write(this.inputTarget, "true");
    this.#setActive(-1);
    this.#loadRemote();
    this.#reflectEmptyState();
  }

  /**
   * Hides options excluded by the query and returns the visibility of matches.
   * An empty query returns every option's borrowed `hidden`.
   */
  #applyFilter(): void {
    const query = this.inputTarget.value.trim().toLowerCase();
    for (const option of this.optionTargets) {
      const text = (option.textContent ?? "").trim().toLowerCase();
      if (text.includes(query)) this.#optionHidden.return(option);
      else if (!option.hidden) this.#optionHidden.write(option, "");
    }
  }

  /** Repeats a failed search and returns focus to the visible combobox. */
  retry(): void {
    if (this.#search?.state !== "error" || !this.#isCurrentSearch(this.#search)) return;
    this.inputTarget.focus();
    this.open();
    this.#loadRemote(true);
    this.#reflectEmptyState();
  }

  #readRemoteLabel(): void {
    if (this.sourceUrlValue && this.hasInputTarget && this.hasFieldTarget)
      this.#confirmedLabel = this.inputTarget.value;
  }

  /** Opening an already confirmed field searches from an empty query. */
  #remoteQuery(): string {
    return this.fieldTarget.value === "" ? this.inputTarget.value.trim() : "";
  }

  #cancelSearch(): void {
    this.#searchTimer.clearAll();
    this.#search?.abort.abort();
    this.#search = null;
  }

  #isCurrentSearch(search: RemoteSearch): boolean {
    return (
      this.#connected &&
      this.element.isConnected &&
      this.#search === search &&
      search.address === this.sourceUrlValue &&
      this.hasInputTarget &&
      this.inputTarget === search.input &&
      this.hasFieldTarget &&
      this.fieldTarget === search.field &&
      this.hasListTarget &&
      this.listTarget === search.list &&
      this.#remoteQuery() === search.query
    );
  }

  /**
   * Invalidates the previous results immediately, then queues the latest query.
   * Opening, clicking and confirming IME text can all reach the same request.
   *
   * @stimeoRuntimeOnly `sourceUrl` supplies the address of this request; the Value's
   * callback cancels a request already running when the address changes.
   */
  #loadRemote(retry = false): void {
    if (
      !this.sourceUrlValue ||
      !this.#connected ||
      !this.hasInputTarget ||
      !this.hasFieldTarget ||
      !this.hasListTarget ||
      this.inputTarget.matches(":disabled, [readonly]") ||
      this.#composition.isComposing()
    )
      return;
    if (!retry && this.#search && this.#isCurrentSearch(this.#search)) return;
    this.#cancelSearch();
    const search: RemoteSearch = {
      address: this.sourceUrlValue,
      input: this.inputTarget,
      field: this.fieldTarget,
      list: this.listTarget,
      query: this.#remoteQuery(),
      abort: new AbortController(),
      state: "loading",
    };
    this.#search = search;
    search.list.replaceChildren();
    if (retry) {
      void this.#fetchRemote(search);
    } else {
      this.#searchTimer.set(() => {
        if (this.#isCurrentSearch(search)) void this.#fetchRemote(search);
      }, SEARCH_DEBOUNCE_MS);
    }
  }

  /** Publishes results or a failure only while the same search still owns the list. */
  async #fetchRemote(search: RemoteSearch): Promise<void> {
    let options: DocumentFragment | null = null;
    try {
      const document = this.element.ownerDocument;
      const url = new URL(search.address, document.baseURI);
      url.searchParams.set("q", search.query);
      const response = await fetch(url, {
        mode: "same-origin",
        headers: { Accept: "text/html" },
        signal: search.abort.signal,
      });
      if (response.ok) options = this.#readRemoteOptions(document, await response.text());
    } catch {}
    if (!this.#isCurrentSearch(search)) return;
    search.state = options ? "ready" : "error";
    if (options) search.list.replaceChildren(options);
    this.#queueOptionReconciliation();
  }

  /** Accepts only option elements, comments and whitespace, with unique document IDs. */
  #readRemoteOptions(document: Document, html: string): DocumentFragment | null {
    const template = document.createElement("template");
    template.innerHTML = html;
    const ids = new Set<string>();
    for (const option of template.content.children) {
      if (
        !(option instanceof HTMLElement) ||
        !option.matches("li[role=option]") ||
        !option.id ||
        ids.has(option.id) ||
        document.getElementById(option.id) ||
        !option.dataset.value?.trim() ||
        !(option.dataset.label ?? option.textContent)?.trim()
      )
        return null;
      ids.add(option.id);
      option.setAttribute(`data-${this.identifier}-target`, "option");
    }
    const hasText = [...template.content.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    );
    return hasText ? null : template.content;
  }

  /**
   * Keeps the live region mounted and the retry control reachable after Tab.
   *
   * @stimeoRenderRoot
   */
  #reflectRemoteSearch(): void {
    const state = this.#search && this.#isCurrentSearch(this.#search) ? this.#search.state : null;
    const count = this.#visibleOptions().length;
    let message = "";
    if (state === "error") message = this.errorMessageValue;
    else if (!this.#isClosed) {
      if (state === "loading") message = this.loadingMessageValue;
      if (state === "ready")
        message =
          count === 0
            ? this.emptyMessageValue
            : this.resultsMessageValue.replace("{count}", String(count));
    }
    for (const status of this.statusTargets) {
      if (status.textContent !== message) status.textContent = message;
    }
    for (const retry of this.retryTargets) {
      if (retry.hidden !== (state !== "error")) retry.hidden = state !== "error";
    }
  }

  /**
   * Closes the listbox, clears the active option, and updates ARIA state.
   *
   * Survives a missing input in both directions. {@link inputTargetConnected}
   * accepts an input added after connect, so dereferencing it here would abort
   * `connect()` before it registers the outside-click listener, and nothing
   * re-registers it later. Symmetrically, an input removed while the popup is
   * open must still let the popup come down — so hiding the list is
   * unconditional and only the ARIA half is guarded.
   */
  close(): void {
    this.#adoptList();
    this.#open = false;
    this.#pendingEntry = null;
    if (this.hasListTarget) this.#listHidden.write(this.listTarget, "");
    this.#reflectEmptyState();
    if (this.hasInputTarget) this.#expanded.write(this.inputTarget, "false");
    this.#setActive(-1);
  }

  /** Routes keyboard interaction per the APG combobox model. */
  onKeydown(event: KeyboardEvent): void {
    // Ignore keys fired during IME composition: the `Enter` that confirms a
    // candidate (and arrows that move within it) must not select an option or
    // close the popup. Controller-owned lifecycle state covers confirming events
    // that omit the standard per-event signal.
    if (this.#composition.isComposing(event)) return;
    // A widget that already claimed the key (an enclosing composite consuming
    // arrows, a descendant editor) must not ALSO move the active option, commit
    // one, or drop the popup — composition depends on this yield.
    if (event.defaultPrevented) return;
    // A chorded arrow is the browser's, except the Alt+Down/Up this pattern
    // claims below. "Someone already consumed it" outranks it, so it is checked
    // after the yield above.
    if (isReservedArrowChord(event, ["alt"])) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;
    this.#adoptList();
    // The two chords the pattern claims. `Alt+Down` shows the popup *without*
    // moving focus into it, and `Alt+Up` returns focus and closes — which is
    // what separates them from the bare arrows below, where the point is to
    // move the active option.
    if (event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      // Each chord is bound in one popup state only. In the other state the
      // pattern defines nothing, so the press stays the browser's rather than
      // being swallowed on a no-op.
      if (event.key === "ArrowDown" ? !this.#isClosed : this.#isClosed) return;
      event.preventDefault();
      if (event.key === "ArrowDown") {
        this.open();
      } else {
        // The popup never holds DOM focus here (the active option is virtual, via
        // aria-activedescendant), so "return focus to the combobox" is already
        // true and closing is the whole action. Calling focus() would re-trigger
        // the focus-bound open().
        this.close();
      }
      return;
    }
    if (!this.#isClosed) this.#reconcileActive();
    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        // open() re-filters, so read the visible set afterwards.
        if (this.#isClosed) this.open();
        const visible = this.#visibleOptions();
        if (visible.length > 0) {
          const activeIndex = this.#findActiveIndex(visible);
          const next = activeIndex === -1 ? 0 : (activeIndex + 1) % visible.length;
          this.#setActive(next);
        } else if (!this.hasListTarget || this.#search?.state === "loading") {
          this.#pendingEntry = 1;
        }
        break;
      }
      case "ArrowUp": {
        event.preventDefault();
        if (this.#isClosed) this.open();
        const visible = this.#visibleOptions();
        if (visible.length > 0) {
          const activeIndex = this.#findActiveIndex(visible);
          // From the input (no active option) ArrowUp jumps to the last option,
          // per the APG; otherwise it wraps backwards.
          const next =
            activeIndex === -1
              ? visible.length - 1
              : (activeIndex - 1 + visible.length) % visible.length;
          this.#setActive(next);
        } else if (!this.hasListTarget || this.#search?.state === "loading") {
          this.#pendingEntry = -1;
        }
        break;
      }
      case "Home":
        if (!this.#isClosed && this.#visibleOptions().length > 0) {
          event.preventDefault();
          this.#setActive(0);
        }
        break;
      case "End": {
        const visible = this.#visibleOptions();
        if (!this.#isClosed && visible.length > 0) {
          event.preventDefault();
          this.#setActive(visible.length - 1);
        }
        break;
      }
      case "Enter": {
        const visible = this.#visibleOptions();
        const activeIndex = this.#findActiveIndex(visible);
        const active = activeIndex === -1 ? undefined : visible[activeIndex];
        if (active) {
          event.preventDefault();
          this.#select(active);
        }
        break;
      }
      case "Escape":
        // A press an inner handler already owned is yielded at the top of this
        // handler. Escape is consumed only while the list is open: with it closed
        // the press stays free for the shared resolver, so an enclosing dialog
        // still closes from a focused input.
        if (this.#isClosed) break;
        event.preventDefault();
        this.close();
        break;
      case "Tab":
        // Let focus leave naturally, but don't keep a stale popup open.
        this.close();
        break;
      default:
        break;
    }
  }

  /**
   * Closes the listbox when a click lands outside the combobox. Mirrors
   * `stimeo--menu`'s outside-click behavior; clicks on an option are inside the
   * element, so `#select` (not this handler) closes the popup after committing.
   */
  readonly #onOutsideClick = (event: MouseEvent): void => {
    if (!this.#isClosed && !this.element.contains(event.target as Node)) this.close();
  };

  /**
   * Selects an owned option addressed by an event or element and preserves external
   * focus for element calls. Local selection still closes and dispatches `selected`
   * if the input has left. Remote selection requires the input, the ID field and a
   * visible option from the current result.
   */
  select(source: Event | HTMLElement): void {
    const { event, host, origin, reason } = actionSource(source);
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    const option = (this.sourceUrlValue ? origin : host)?.closest<HTMLElement>(
      targetSelector(this.identifier, "option"),
    );
    if (!option || !this.optionTargets.includes(option)) return;
    const focus = event !== null || this.element.contains(document.activeElement);
    this.#select(option, reason, focus);
  }

  /**
   * Commits the local value to the input, or the remote label to the input and ID
   * to the field. A changed value dispatches native `change` from the target that
   * holds it. A local selection without an input only closes and reports the choice.
   */
  #select(option: HTMLElement, reason: StateReason = "user", focus = true): void {
    const value = option.dataset.value ?? (option.textContent ?? "").trim();
    const remote = this.sourceUrlValue !== "";
    if (
      remote &&
      (!this.hasInputTarget || !this.hasFieldTarget || !this.#visibleOptions().includes(option))
    )
      return;
    if (!this.hasInputTarget) {
      this.close();
      this.dispatch("selected", { detail: { value, reason } });
      return;
    }
    const field = remote ? this.fieldTarget : this.inputTarget;
    const label = remote ? (option.dataset.label ?? option.textContent ?? "").trim() : value;
    const changed = field.value !== value;
    if (changed) this.#moveToken = this.#moves.record();
    const token = this.#moveToken;
    this.inputTarget.value = label;
    if (remote) {
      this.#confirmedLabel = label;
      writeField(field, value);
    }
    this.close();
    // Returning focus to the input would re-trigger a `focus`-bound open(); guard
    // it so the listbox stays closed after a selection.
    this.#suppressOpen = true;
    if (focus && (reason !== "api" || this.element.contains(document.activeElement)))
      this.inputTarget.focus();
    this.#suppressOpen = false;
    if (!this.#moves.isLatest(token)) return;
    if (changed) {
      // A native bubbling `change` (matching <select>/listbox semantics: only on
      // an actual value change) so form-level behaviors — validation re-checks,
      // auto-submit — hear the commit without knowing this widget. Deliberately
      // NOT `input`: that is this combobox's own filter trigger and would reopen
      // the popup on every selection.
      commitField(field);
    }
    if (!this.#moves.isLatest(token)) return;
    this.dispatch("selected", { detail: { value, reason } });
  }

  /**
   * Reflects zero visible options in an open list through the root empty hook
   * and the `empty` targets. Remote mode exposes this state only after a
   * successful search. Its status and retry targets also reflect pending and
   * failed searches.
   *
   * @stimeoRenderRoot
   */
  #reflectEmptyState(): void {
    const empty =
      this.hasListTarget &&
      !this.#isClosed &&
      this.#visibleOptions().length === 0 &&
      (!this.sourceUrlValue || this.#search?.state === "ready");
    if (empty) {
      this.element.setAttribute(`data-${this.identifier}-empty`, "");
    } else {
      this.element.removeAttribute(`data-${this.identifier}-empty`);
    }
    this.#emptyRegion.reflect(this.element, empty);
    if (this.sourceUrlValue) this.#reflectRemoteSearch();
  }

  /**
   * Marks the visible option at `index` active via `aria-selected` and the
   * input's `aria-activedescendant`. Pass `-1` to clear the active option.
   */
  #setActive(index: number): void {
    const visible = this.#visibleOptions();
    const active = index === -1 ? null : (visible[index] ?? null);
    // The full target set, not just the visible ones: an option hidden by
    // filtering while active would otherwise keep a stale selected state.
    syncActiveOption(this.optionTargets, active, this.#optionSelected);
    this.#activeId = active?.id || null;
    if (this.hasInputTarget) this.#activeDescendant.write(this.inputTarget, active?.id || null);
    // Virtual focus never triggers the browser's native focus-scrolling, so a
    // scrollable list must follow the active option itself (list-only scroll).
    if (active && this.hasListTarget) scrollOptionIntoView(this.listTarget, active);
  }

  /**
   * Moves the retained open state onto the first list before an action or target callback.
   */
  #adoptList(): void {
    if (!this.#connected) return;
    const list = this.hasListTarget ? this.listTarget : null;
    const previous = this.#list;
    if (list === previous) return;
    if (previous) this.#open = !previous.hidden;
    this.#list = list;
    if (list) this.#listHidden.write(list, this.#open ? null : "");
    this.#queueOptionReconciliation();
  }

  /**
   * Re-applies `aria-expanded`, filtering and active state after a target collection change.
   *
   * @stimeoRuntimeOnly `sourceUrl` chooses the candidate source for the current
   * collection; the Value's callback starts a new search while the popup is open.
   */
  #reconcileOptions(): void {
    if (this.#search && !this.#isCurrentSearch(this.#search)) this.#cancelSearch();
    const source = this.sourceUrlValue;
    if (source !== this.#renderedSource) {
      if (this.#renderedSource) this.listTargets[0]?.replaceChildren();
      else this.#readRemoteLabel();
      this.#renderedSource = source;
      if (!source) this.#reflectRemoteSearch();
    }
    if (this.hasInputTarget) {
      this.#expanded.write(this.inputTarget, String(!this.#isClosed));
      if (!this.#isClosed) {
        if (this.sourceUrlValue) this.#loadRemote();
        else this.#applyFilter();
      }
    }
    if (
      this.#pendingEntry !== null &&
      this.hasListTarget &&
      this.hasInputTarget &&
      this.#search?.state !== "loading" &&
      !this.#isClosed
    ) {
      const index = this.#pendingEntry === 1 ? 0 : this.#visibleOptions().length - 1;
      this.#pendingEntry = null;
      this.#setActive(index);
    } else {
      this.#reconcileActive();
    }
    this.#reflectEmptyState();
  }

  /** Preserves a surviving active ID; disappearance deliberately clears active state. */
  #reconcileActive(): void {
    if (!this.hasInputTarget || this.#isClosed) {
      this.#setActive(-1);
      return;
    }
    const visible = this.#visibleOptions();
    const index = this.#findActiveIndex(visible);
    const active = index === -1 ? null : (visible[index] ?? null);
    const selected = this.optionTargets.filter(
      (option) => option.getAttribute("aria-selected") === "true",
    );
    const idref = this.inputTarget.getAttribute("aria-activedescendant");
    const stateMatches = active
      ? this.#activeId === (active.id || null) &&
        selected.length === 1 &&
        selected[0] === active &&
        idref === (active.id || null)
      : this.#activeId === null && selected.length === 0 && idref === null;
    if (!stateMatches) this.#setActive(index);
  }

  /** Resolves the stable ID, with `aria-selected` as the ID-less compatibility marker. */
  #findActiveIndex(options: readonly HTMLElement[]): number {
    const activeId =
      (this.hasInputTarget ? this.inputTarget.getAttribute("aria-activedescendant") : null) ??
      this.#activeId;
    if (activeId) return options.findIndex((option) => option.id === activeId);
    return options.findIndex((option) => option.getAttribute("aria-selected") === "true");
  }

  /** Coalesces all target callbacks from one MutationObserver batch. */
  #queueOptionReconciliation(): void {
    this.#reconcile.schedule();
  }

  /** The options currently shown (not filtered out). */
  #visibleOptions(): HTMLElement[] {
    if (this.sourceUrlValue) {
      const search = this.#search;
      if (search?.state !== "ready" || !this.#isCurrentSearch(search)) return [];
      return this.optionTargets.filter(
        (option) => option.parentElement === search.list && !option.hidden,
      );
    }
    return this.hasListTarget ? this.optionTargets.filter((option) => !option.hidden) : [];
  }

  /** Whether the listbox is currently hidden. */
  get #isClosed(): boolean {
    return this.#list ? this.#list.hidden !== false : !this.#open;
  }
}
