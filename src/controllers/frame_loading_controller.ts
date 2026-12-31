import { Controller } from "@hotwired/stimulus";
import { announce, fillTemplate } from "../utils/announce";
import { AttributeLease, leasedAuthorValue } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { tabStopsWithin } from "../utils/focus_candidate";
import { holdFocus, releaseFocus } from "../utils/focus_deposit";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MinDurationFloor } from "../utils/min_duration_floor";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { retreatFocus } from "../utils/retreat_focus";
import { TaskTimeout } from "../utils/safe_timeout";

/** What this controller reads from the detail of Turbo's fetch events. */
interface FetchDetail {
  fetchOptions?: { headers?: Record<string, string>; signal?: AbortSignal | null };
  fetchResponse?: { isHTML?: unknown; responseHTML?: Promise<string | undefined> };
  formSubmission?: { fetchRequest?: { fetchOptions?: object } };
}

/** A request that loads the frame. */
interface LoadRequest {
  /** What sent it: the frame, or a form. */
  readonly source: EventTarget | null;
  /** Turbo's options of it, which tell the end of its submission from that of another one. */
  readonly options?: object | undefined;
  /** Whether it ended in a way that puts no content in the frame. */
  over: boolean;
}

/** The detail of one of Turbo's fetch events, empty when it carries none. */
function fetchDetail(event: Event): FetchDetail {
  return (event as CustomEvent<FetchDetail | null>).detail ?? {};
}

/** The body Turbo reads from a response, empty when it cannot be read. */
async function readBody(response: FetchDetail["fetchResponse"]): Promise<string | undefined> {
  try {
    return await response?.responseHTML;
  } catch {
    return "";
  }
}

/**
 * Headless `<turbo-frame>` loading-state behavior: while the frame is fetching it
 * sets `aria-busy` + `data-frame-loading`, reveals an optional skeleton / overlay,
 * suppresses interaction with the stale content, and can preserve focus across
 * the load. Configured start and completion messages go through the announcer
 * (WCAG 2.2 **4.1.3 Status Messages**). Focus retreat and restoration support
 * **2.4.3 Focus Order**.
 *
 * Markup contract (identifier: `stimeo--frame-loading`):
 *   <turbo-frame id="panel" data-controller="stimeo--frame-loading">
 *     <div data-stimeo--frame-loading-target="skeleton" hidden>…</div>
 *     <div data-stimeo--frame-loading-target="content">…</div>
 *   </turbo-frame>
 *
 * It subscribes on the frame to Turbo's own fetch lifecycle: `turbo:before-fetch-request`
 * (which bubbles from the frame's links/forms or the frame itself) starts the loading
 * state, unless it only prefetches a link or loads another frame or the page, and `turbo:frame-load`
 * ends it. A load that puts no content in the frame ends too: on `turbo:fetch-request-error`,
 * on `turbo:frame-missing`, when its request is aborted with no other taking its place, and
 * when its response is one the frame does not render (a Turbo Stream, no HTML, or an empty body).
 * For a form these end it on `turbo:submit-end`, once Turbo has enabled the button again. That one
 * is heard on the document, since a form can leave the frame, or the page, while it is sent.
 * `minDuration` keeps the skeleton up long enough to avoid a flicker.
 *
 * `start`, `end`, and `reconcile` dispatch `{}`. The last of those reports that a
 * connection found the frame marked `data-frame-loading` with no load of its own behind
 * it — a page restored from the Turbo cache in the middle of a load, which can no
 * longer arrive. `end` would claim a load of this instance ended.
 *
 * @remarks
 * Behavior only — it ships no skeleton markup or styling (pair with `stimeo--skeleton`
 * or the consumer's CSS); loading is held purely in `aria-busy` / `data-frame-loading`
 * and the optional targets' `hidden`. The `content` target is marked `inert` while
 * loading to block double-submits. With `restoreFocus` enabled, the frame holds focus back
 * from its content for the length of a load: focus inside it is taken out at the start, and a
 * modal opened from inside it that closes meanwhile cannot hand focus back yet. On
 * completion, if still enabled, focus goes to that element or its replacement with the same
 * id inside the frame, without scrolling the page, unless it is somewhere else by then or
 * the user pressed the page. The loading attributes are leased, so
 * finishing a load gives back what the author wrote and leaves newer page
 * writes alone. A Turbo morph of the page during the load leaves them on the elements with an
 * `id`, and gets them written again on the others, also in a frame the morph moved. `aria-busy` is
 * written again as well when Turbo takes it off before the load has ended. When a
 * connection finds a cached loading state with no active load of its own, it restores the
 * recorded authored values before reporting `reconcile`. Listeners are
 * torn down on `disconnect()` (Turbo navigation included) along with the
 * `MinDurationFloor` holding the finish back. `DetachGate` keeps both across an in-page move
 * and for a `data-turbo-permanent` frame Turbo carries to the next page. Turbo sends the
 * request of such a frame again before this controller reconnects, and the load ends with
 * that one. A detach that keeps the element returns the frame to its idle form; a frame render
 * that swaps the targets mid-load re-arms them. A load is never abandoned on
 * `turbo:before-cache`, which Turbo also dispatches on pages that stay — among them
 * the promotion of this very frame's navigation to a page visit, dispatched after
 * `turbo:frame-load` — so a finish held back by `minDuration` still ends the load,
 * can announce completion and restore focus.
 */
export class FrameLoadingController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["content", "skeleton", "overlay"];
  static override values = {
    announceText: { type: String, default: "" },
    announceReadyText: { type: String, default: "" },
    minDuration: { type: Number, default: 0 },
    restoreFocus: { type: Boolean, default: true },
  };

  static valueConstraints = {
    minDuration: NUMBER_BOUNDS.timer,
  } satisfies NumberValueConstraints<typeof FrameLoadingController.values>;
  static events = ["start", "end", "reconcile"] as const;

  declare readonly contentTargets: HTMLElement[];
  declare readonly skeletonTargets: HTMLElement[];
  declare readonly overlayTargets: HTMLElement[];

  declare minDurationValue: number;
  declare restoreFocusValue: boolean;
  declare announceTextValue: string;
  declare announceReadyTextValue: string;

  readonly #timeouts = new TaskTimeout();
  readonly #floor = new MinDurationFloor(this.#timeouts);
  readonly #gate = new DetachGate();
  readonly #listeners = new ListenerSet();
  /** Held for the newest request until its load ends, across a disconnect that keeps the load. */
  readonly #requestListeners = new ListenerSet();
  /** Owns the frame's `aria-busy` for the length of a load. */
  readonly #busy = new AttributeLease<HTMLElement>("aria-busy", this);
  /** Owns the frame's `data-frame-loading` for the length of a load. */
  readonly #loadingHook = new AttributeLease<HTMLElement>("data-frame-loading", this);
  /** Owns the `hidden` of the skeleton and overlay a load reveals. */
  readonly #hidden = new AttributeLease<HTMLElement>("hidden", this);
  /** Owns the `inert` a load puts on the content. */
  readonly #inert = new AttributeLease<HTMLElement>("inert", this);
  #loading = false;
  /** The newest request of the load; an earlier one it replaced no longer ends the load. */
  #request: LoadRequest = { source: null, over: false };
  /**
   * The optional targets a load reveals and the content it makes `inert`, held rather than
   * resolved on the way out: a detach that keeps the element takes the identifier off
   * `data-controller` first, and a scope without its identifier resolves no target.
   */
  readonly #skeletons = this.#revealedOf("skeleton", () => this.skeletonTargets);
  readonly #overlays = this.#revealedOf("overlay", () => this.overlayTargets);
  readonly #contents = new HeldTarget(
    this,
    "content",
    () => this.contentTargets,
    (content) => this.#inert.return(content),
  );
  readonly #morphRender = new MorphRenderWatcher(
    () => {
      if (this.#loading) this.#applyHooks();
    },
    { acrossMoves: true },
  );
  /** Follows the frame's `aria-busy` while a load runs and the controller is connected. */
  readonly #busyObserver = new MutationObserver(() => this.#keepBusy());

  readonly #onStart = (event: Event): void => {
    const options = fetchDetail(event).fetchOptions;
    const { headers, signal } = options ?? {};
    // Neither the page behind a link the pointer rests on, which Turbo fetches ahead, nor the
    // response to a form that loads the page or another frame changes anything here.
    if (headers?.["X-Sec-Purpose"] === "prefetch") return;
    const frame = headers?.["Turbo-Frame"];
    if (!frame && event.target instanceof HTMLFormElement) return;
    const destination = document.getElementById(frame ?? "");
    if (destination && !this.element.contains(destination)) return;
    const request: LoadRequest = { source: event.target, options, over: false };
    this.#request = request;
    this.#requestListeners.dispose();
    if (signal) {
      this.#requestListeners.add(signal, "abort", () => {
        request.over = true;
        // Turbo sends the request that replaces this one right after it aborts it.
        queueMicrotask(() => this.#settleSent(request));
      });
    }
    if (request.source instanceof HTMLFormElement) this.#followForm(request);
    // A (possibly new) fetch began: drop a finish the floor is still holding so the
    // loading state is not torn down mid-load, then begin if not already loading.
    this.#floor.cancel();
    if (!this.#loading) this.#begin();
  };

  /**
   * @stimeoRuntimeOnly `minDuration` holds the loading state at least this long for the one load
   *   that ended.
   */
  readonly #onEnd = (): void => {
    if (!this.#loading) return;
    // The newest end signal owns the finish: the floor replaces whatever it was
    // holding rather than letting a second wait stack behind the first.
    this.#floor.schedule(this.#safeMinDuration, () => this.#finish());
  };

  /** A stream response is taken over by Turbo's own listener, which hears the event later. */
  readonly #onResponse = (event: Event): void => {
    const request = this.#request;
    if (event.target !== request.source) return;
    queueMicrotask(() => {
      const { fetchResponse } = fetchDetail(event);
      request.over ||= event.defaultPrevented || (!!fetchResponse && !fetchResponse.isHTML);
      if (request.source instanceof HTMLFormElement) return;
      void this.#settleAnswered(request, readBody(fetchResponse));
    });
  };

  readonly #onError = (event: Event): void => {
    const request = this.#request;
    if (event.target !== request.source) return;
    request.over = true;
    this.#settleSent(request);
  };

  /**
   * Ends the load with the submission of a form, unless the frame renders its response. Turbo
   * reports a form that left the page on the document element, among the requests of the page.
   */
  #followForm(request: LoadRequest): void {
    const answers = new WeakMap<object, { event: Event; body: Promise<string | undefined> }>();
    const capture = { capture: true };
    this.#requestListeners.add(
      document,
      "turbo:before-fetch-response",
      (event) => {
        const { fetchResponse } = fetchDetail(event);
        // Turbo reads its own copy right after this event, before the page can take the body.
        const body = Promise.resolve().then(() => readBody(fetchResponse));
        if (fetchResponse) answers.set(fetchResponse, { event, body });
      },
      capture,
    );
    this.#requestListeners.add(
      document,
      "turbo:submit-end",
      (event) => {
        const { fetchResponse, formSubmission } = fetchDetail(event);
        if (formSubmission?.fetchRequest?.fetchOptions !== request.options) return;
        const answer = fetchResponse && answers.get(fetchResponse);
        request.over ||= !fetchResponse?.isHTML || answer?.event.defaultPrevented === true;
        void this.#settleAnswered(request, answer?.body);
      },
      capture,
    );
  }

  /** Settles a request, leaving one a form sent to `turbo:submit-end`: its button is disabled. */
  #settleSent(request: LoadRequest): void {
    if (!(request.source instanceof HTMLFormElement)) this.#settle(request);
  }

  /**
   * Settles a request that was answered. Turbo reports what becomes of an HTML response, except
   * of one with an empty body: it renders nothing then, and says nothing.
   */
  async #settleAnswered(
    request: LoadRequest,
    body: Promise<string | undefined> | undefined,
  ): Promise<void> {
    if (!request.over && (await body) === "") request.over = true;
    this.#settle(request);
  }

  /**
   * Ends the load once its newest request is over. A frame that is off the page is left to its
   * detach, or to the load Turbo starts again where it carries the frame to.
   */
  #settle(request: LoadRequest): void {
    if (request === this.#request && request.over && this.element.isConnected) this.#onEnd();
  }

  override connect(): void {
    this.#gate.cancel();
    this.#morphRender.observe(this.element);
    this.#listeners.add(this.element, "turbo:before-fetch-request", this.#onStart);
    this.#listeners.add(this.element, "turbo:before-fetch-response", this.#onResponse);
    this.#listeners.add(this.element, "turbo:frame-load", this.#onEnd);
    this.#listeners.add(this.element, "turbo:frame-missing", this.#onEnd);
    this.#listeners.add(this.element, "turbo:fetch-request-error", this.#onError);
    this.#skeletons.connect();
    this.#overlays.connect();
    this.#contents.connect();
    if (this.#loading) {
      this.#watchBusy();
      return;
    }
    // The hook says a load is running, and no load of this instance is: the markup
    // outlived the load that wrote it.
    const stale = this.element.hasAttribute("data-frame-loading");
    this.#returnCopied();
    if (stale) this.dispatch("reconcile", { detail: {} });
  }

  /** Gives back the hooks a copy of the page carries from a load of an earlier instance. */
  #returnCopied(): void {
    this.#busy.return(this.element);
    this.#loadingHook.return(this.element);
    for (const region of [...this.skeletonTargets, ...this.overlayTargets]) {
      this.#hidden.return(region);
    }
    for (const content of this.contentTargets) this.#inert.return(content);
  }

  override disconnect(): void {
    this.#morphRender.disconnect();
    this.#busyObserver.disconnect();
    this.#gate.disconnected(this, () => this.#teardown());
  }

  /**
   * Drops the listeners, the held finish and the loading bookkeeping on a real detach,
   * returning the frame to its idle form. No reconnect is coming, so nothing is left that
   * could finish the load and clear the hooks — a detach that keeps the element
   * (a morph dropping the identifier, an exit from a scoped observed root) would
   * otherwise strand it busy and inert. Focus is left where it is: the element is
   * leaving this controller's care, and moving it now would be an unexplained jump.
   */
  #teardown(): void {
    this.#listeners.dispose();
    this.#timeouts.clearAll();
    this.#requestListeners.dispose();
    this.#loading = false;
    this.#rewindHooks();
    releaseFocus(this.element, false);
  }

  /** Follows the frame's `aria-busy` from now on, and makes up for a removal meanwhile. */
  #watchBusy(): void {
    this.#busyObserver.observe(this.element, { attributeFilter: ["aria-busy"] });
    this.#keepBusy();
  }

  /**
   * Marks the frame busy again when its `aria-busy` is gone while the load goes on. The end of
   * any Turbo request takes the attribute off: that of the one a frame that moved left behind
   * comes after the next has marked the frame, and a form's before its answer has arrived.
   * Another value is the page's and stays.
   */
  #keepBusy(): void {
    if (!this.element.hasAttribute("aria-busy")) this.#busy.write(this.element, "true");
  }

  /** Writes every hook of the loading state onto the frame and its current targets. */
  #applyHooks(): void {
    this.#busy.write(this.element, "true");
    this.#loadingHook.write(this.element, "true");
    this.#reveal(this.#skeletons);
    this.#reveal(this.#overlays);
    this.#applyInert();
  }

  /**
   * Gives back every hook the loading state writes. Shared by the two ways a load can
   * stop — completion and detach — so neither can drift into tidying only part of it.
   * `leave` readies a skeleton or an overlay that is about to be hidden, with the content open
   * again.
   */
  #rewindHooks(leave: (cover: HTMLElement) => void = () => {}): void {
    this.#busy.return(this.element);
    this.#loadingHook.return(this.element);
    this.#contents.show((content) => this.#inert.return(content));
    const uncover = (cover: HTMLElement) => this.#hidden.return(cover, () => leave(cover));
    this.#skeletons.show(uncover);
    this.#overlays.show(uncover);
  }

  /**
   * Re-shows a `skeleton` that arrived mid-load. Turbo's frame renderer empties the
   * frame and re-inserts the response's children, so a response's authored (hidden)
   * skeleton can land while a later fetch is still running, and only the controller
   * knows the frame is still busy.
   */
  skeletonTargetConnected(): void {
    this.#skeletons.resolve();
    if (this.#loading) this.#reveal(this.#skeletons);
  }

  /**
   * Gives a `skeleton` that is one no more its own `hidden` back, and shows the one that
   * stays when that happens mid-load. A departure that still resolves as a target is an
   * in-page move and changes nothing.
   */
  skeletonTargetDisconnected(skeleton: HTMLElement): void {
    this.#skeletons.depart(skeleton);
    if (this.#loading) this.#reveal(this.#skeletons);
  }

  /** Re-shows an `overlay` that arrived mid-load — the same swap as the skeleton. */
  overlayTargetConnected(): void {
    this.#overlays.resolve();
    if (this.#loading) this.#reveal(this.#overlays);
  }

  /** Gives a departing `overlay` back and shows the one that stays, as the skeleton does. */
  overlayTargetDisconnected(overlay: HTMLElement): void {
    this.#overlays.depart(overlay);
    if (this.#loading) this.#reveal(this.#overlays);
  }

  /**
   * Re-blocks a `content` that arrived mid-load, so the stale copy stays unusable. An
   * `inert` the arrival was authored with stays the consumer's.
   */
  contentTargetConnected(): void {
    this.#contents.resolve();
    if (this.#loading) this.#applyInert();
  }

  /**
   * Gives a departing `content` its own `inert` back, and blocks the one that stays when that
   * happens mid-load. A departure that still resolves as a target is an in-page move and
   * changes nothing.
   */
  contentTargetDisconnected(content: HTMLElement): void {
    this.#contents.depart(content);
    if (this.#loading) this.#applyInert();
  }

  /** Holds the first of `targets`, whose `hidden` a load takes off. */
  #revealedOf(name: string, targets: () => HTMLElement[]): HeldTarget {
    return new HeldTarget(this, name, targets, (region) => this.#hidden.return(region));
  }

  /**
   * Shows the first of `regions`, and gives back an earlier one still held: one that an arrival
   * ahead of it displaced is not left shown.
   */
  #reveal(regions: HeldTarget): void {
    regions.show((region, isCurrent) => {
      if (isCurrent) this.#hidden.write(region, null);
      else this.#hidden.return(region);
    });
  }

  /**
   * Enters the loading state: hooks, skeleton/overlay, inert content, focus held back.
   *
   * @stimeoRuntimeOnly `announceText` words the one announcement of this load and `restoreFocus`
   *   decides whether focus leaves the frame it covers.
   */
  #begin(): void {
    this.#loading = true;
    this.#floor.begin();
    this.#applyHooks();
    this.#watchBusy();
    if (this.restoreFocusValue) holdFocus(this.element);
    this.dispatch("start", { detail: {} });
    announce(fillTemplate(this.announceTextValue, {}));
  }

  /**
   * Leaves the loading state: restore hooks, hide skeleton/overlay, let focus back in.
   *
   * @stimeoRuntimeOnly `announceReadyText` words the one announcement of this finished load and
   *   `restoreFocus` decides whether focus goes back.
   */
  #finish(): void {
    const request = this.#request;
    const leave = (cover: HTMLElement) => this.#leaveCover(cover);
    this.#rewindHooks(this.restoreFocusValue ? leave : undefined);
    // A listener of that focus move can end the load itself, or start the next request, which the
    // load goes on for.
    if (!this.#loading) return;
    if (request !== this.#request) {
      this.#applyHooks();
      return;
    }
    this.#loading = false;
    this.#requestListeners.dispose();
    this.#busyObserver.disconnect();
    releaseFocus(this.element, this.restoreFocusValue);
    this.dispatch("end", { detail: {} });
    announce(fillTemplate(this.announceReadyTextValue, {}));
  }

  /**
   * Moves focus out of a skeleton or an overlay, which can hold a control that cancels the load,
   * to the content it stood in for.
   */
  #leaveCover(cover: HTMLElement): void {
    const content = this.#contents.current;
    retreatFocus(cover, content ? tabStopsWithin(content) : [], { preventScroll: true });
  }

  /**
   * Makes the stale content `inert` to block double-submits, unless its author keeps it
   * `inert`. Content that is `inert` only through another owner's lease, such as the
   * background of an open modal, is held as well, so it stays `inert` until both let go.
   * An earlier content still held is given back.
   */
  #applyInert(): void {
    this.#contents.show((content, isCurrent) => {
      const authored =
        content.hasAttribute("inert") && leasedAuthorValue(content, "inert") !== null;
      if (!isCurrent) this.#inert.return(content);
      else if (!authored) this.#inert.write(content, "");
    });
  }

  /** Current `minDuration` declaration resolved against its numeric contract. */
  get #safeMinDuration(): number {
    return this.#numbers.read(
      this,
      "minDuration",
      this.minDurationValue,
      FrameLoadingController.values.minDuration.default,
      FrameLoadingController.valueConstraints.minDuration,
    );
  }
}
