import { Controller } from "@hotwired/stimulus";
import { hasModifierChord, isReservedArrowChord, logicalArrowKey } from "../utils/arrow_step";
import { setAttributeIfChanged } from "../utils/attribute_write";
import { toFiniteNumber } from "../utils/coerce";
import { holdsFocus } from "../utils/composition_tracker";
import { commitField, writeField } from "../utils/field_mirror";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { ListenerSet } from "../utils/listener_set";
import { isRtl } from "../utils/logical_scroll";
import { unlessByMorph } from "../utils/morph_in_progress";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { MoveCounter } from "../utils/move_counter";
import { OwnedPointerSession } from "../utils/owned_pointer_session";
import { fillTemplate } from "../utils/template";
import { TextDraft } from "../utils/text_draft";

/** CSS custom property exposing the current color to consumer CSS. */
const COLOR_PROPERTY = "--stimeo--color";

/** A slider's `aria-valuetext` template, where `{value}` is the channel value. */
const VALUE_TEXT_ATTRIBUTE = "data-value-text";

/** A color channel slider, identified by its `data-channel` attribute. */
type Channel = "hue" | "saturation" | "lightness" | "alpha";

/** Default `[min, max]` per channel when the slider omits aria-valuemin/max. */
const CHANNEL_RANGE: Record<Channel, [number, number]> = {
  hue: [0, 360],
  saturation: [0, 100],
  lightness: [0, 100],
  alpha: [0, 100],
};

/** Internal color model: HSL plus an alpha percentage (0–100). */
interface Hsla {
  hue: number;
  saturation: number;
  lightness: number;
  alpha: number;
}

/**
 * Headless, accessible **Color Picker** behavior.
 *
 * Markup contract (identifier: `stimeo--color-picker`):
 *   <div data-controller="stimeo--color-picker"
 *        data-stimeo--color-picker-value-value="#3366cc">
 *     <div role="slider" aria-label="Hue" data-channel="hue" tabindex="0"
 *          aria-valuemin="0" aria-valuemax="360" aria-valuenow="210"
 *          data-value-text="Hue {value} degrees"
 *          data-stimeo--color-picker-target="slider"
 *          data-action="keydown->stimeo--color-picker#onKeydown
 *                       pointerdown->stimeo--color-picker#onPointerDown"></div>
 *     <!-- saturation / lightness / alpha sliders share the same contract -->
 *     <input type="text" aria-label="Hex color"
 *            data-stimeo--color-picker-target="hex"
 *            data-action="change->stimeo--color-picker#onHexInput" />
 *     <div data-stimeo--color-picker-target="preview" aria-hidden="true"></div>
 *     <input type="hidden" data-stimeo--color-picker-target="field" />
 *   </div>
 *
 * Decomposes color selection into independent APG **Slider** channels (hue,
 * saturation, lightness, optional alpha) instead of a 2-D palette, so every
 * adjustment is keyboard- and screen-reader-operable. Each slider exposes
 * `aria-valuenow` and a human-readable `aria-valuetext` (e.g. "Hue 210 degrees");
 * the hex input stays two-way synced; the current color is published on the
 * preview and root as the `--stimeo--color` custom property and mirrored into a
 * hidden form field.
 *
 * Text typed into the hex input is the reader's until they commit it (`change`).
 * A repaint the page drives replaces it only when the color it shows moves, so
 * a slider arriving or a Value rewritten without moving the color leaves the
 * typing alone. The reader's own commit, and a hex input that arrives, are
 * written with the color in its canonical form. Across a Turbo morph, a draft requires the same
 * hex input. It must keep an authored `id` or `data-value`, and every present key must match. A
 * different input shows the color.
 *
 * A color the user committed also emits a native bubbling `change` from every
 * hidden `field`, the way a form control does, so `stimeo--auto-submit` and
 * form-level validation hear it; a repaint driven by the `value` Value, by a
 * replacement field, or by the controller's own repair refreshes the mirrors
 * silently.
 *
 * `change` and `reconcile` dispatch
 * `{ value: string, rgba: { r: number, g: number, b: number, a: number } }`.
 *
 * All published state is settled before its reports. A synchronous listener
 * that confirms another value leaves that newer confirmation to report itself;
 * reports still pending for the replaced value are not sent. A read-only listener
 * or a confirmation that moves no published value leaves pending reports intact.
 * An event already being dispatched still reaches its remaining listeners.
 *
 * @remarks
 * Behavior only — the swatch/gradient visuals are the consumer's CSS/canvas, fed
 * by `--stimeo--color`. Only the consumer knows whether a channel track mirrors
 * under RTL: set `logicalTrack` to declare that it does, and the pointer mapping
 * and horizontal arrow pair follow the writing direction. Left unset, nothing
 * here reads `direction`. A gradient has no logical `to` keyword, so mirroring
 * one means swapping `to right`/`to left` under a `:dir(rtl)` selector.
 *
 * A channel slider announces its bounds from its own `aria-valuemin`/`aria-valuemax`,
 * falling back per channel when they are absent or blank; the resolved pair is
 * written back, so assistive tech never hears the `slider` role's 0–100 default
 * over a hue that reaches 360. `aria-valuetext` is filled from the slider's
 * `data-value-text` template — `{value}` is the channel value — which
 * keeps the announced wording i18n-neutral; without a template the text is English.
 *
 * A drag belongs to the pointer that started it: only a primary button opens one,
 * and `OwnedPointerSession` filters movement and termination by that
 * `pointerId`, so a second finger neither steers nor cuts the gesture. Its
 * listeners are released on drag end, when the slider leaves, and on `disconnect()`
 * (Turbo navigation included).
 *
 * The `value` Value is the page's input, and it carries the user's color back: a
 * color the user commits is written into it before anything reports it, so a Turbo
 * cache restore carries the color the user picked. A repaint the page drives —
 * connecting, an `alpha` change, a `value` spelled another way or naming no color —
 * never rewrites it, so a declared translucency comes back once `alpha` is enabled
 * again. An outside write that names another color — application code or a
 * morph — re-seeds the model and reports `reconcile`. The ARIA attributes,
 * `--stimeo--color`, and the mirrored input values are this controller's own output
 * and stay in the DOM as written, which is what makes the restored snapshot show the
 * current color.
 *
 * Parsed hex bytes are kept exactly until a channel of the integer HSL(A)
 * editing model moves. A boundary key that leaves that model unchanged keeps
 * those bytes, and event RGBA channels describe the bytes published as hex.
 *
 * While `alpha` is disabled the model stays opaque and an alpha slider authored
 * anyway edits nothing, so the hex and `change`'s `rgba.a` never disagree.
 *
 * A color the user set through a slider or the hex input is reported as
 * `stimeo--color-picker:change`. Changing `alpha` or `value` at runtime can move the
 * committed color without a user edit, and that arrives as
 * `stimeo--color-picker:reconcile` with the same detail. Neither fires on connect,
 * except `reconcile` for a color that a morph changed as it moved the picker.
 */
export class ColorPickerController extends Controller<HTMLElement> {
  readonly #fieldWrites = new WeakMap<HTMLInputElement, number>();

  readonly #moves = new MoveCounter();
  #move = 0;
  #adoptedValue: string | null = null;
  #adoptedAlpha = false;
  /** Exact parsed bytes, kept until an editing channel actually moves. */
  #exactHex: string | null = null;

  static override targets = ["slider", "hex", "preview", "field"];
  static override values = {
    value: { type: String, default: "#000000" },
    alpha: { type: Boolean, default: false },
    logicalTrack: { type: Boolean, default: false },
  };
  static actions = ["onHexInput", "onKeydown", "onPointerDown"] as const;
  static events = ["change", "reconcile"] as const;

  declare readonly sliderTargets: HTMLElement[];
  declare readonly hexTargets: HTMLInputElement[];
  declare readonly previewTargets: HTMLElement[];
  declare readonly fieldTargets: HTMLInputElement[];
  declare valueValue: string;
  declare alphaValue: boolean;
  declare logicalTrackValue: boolean;

  /** The current color in the editing model; its alpha is 100 while `alpha` is off. */
  #color: Hsla = { hue: 0, saturation: 0, lightness: 0, alpha: 100 };
  /** The pointer that owns the live drag, with the slider whose geometry maps it. */
  #drag: ColorDrag | null = null;
  /** Color the last repaint settled on, so a configuration-driven move is reported once. */
  #committedHex: string | null = null;

  /**
   * The hex this picker last wrote into its hex input, or `null` before it wrote
   * one. A repaint the page drives compares with it rather than with the input's
   * text, so a color that did not move leaves what the reader is typing alone.
   */
  #writtenHex: string | null = null;

  /**
   * The hex input a repaint last wrote as the one in use, or `null` before one was.
   * A repaint writes the hex input it resolves whenever that is another element, so
   * an input that takes over from an earlier one shows the current color.
   */
  #writtenHexInput: HTMLInputElement | null = null;

  /** The hex input in use, and the earlier ones still held. */
  readonly #hexes = new HeldTarget(this, "hex", () => this.hexTargets);
  readonly #sliders = new HeldTargets(this, "slider", () => this.sliderTargets);
  readonly #previews = new HeldTargets(this, "preview", () => this.previewTargets);
  readonly #fields = new HeldTargets(this, "field", () => this.fieldTargets);

  /** The text the reader is typing into a hex input, until they commit it. */
  readonly #draft = new TextDraft(() => this.hexTargets);

  /** The listeners on the hex inputs that moved with the text being typed into them. */
  readonly #moved = new ListenerSet();

  /**
   * Confirms the text of a hex input that moved with it, as the reader leaves the input. An engine
   * can forget by the move that the text is new, and reports no `change` of it then.
   */
  readonly #onMovedBlur = (event: Event): void => {
    const input = event.currentTarget as HTMLInputElement;
    // The window's own focus leaves the input the active element.
    if (holdsFocus(input)) return;
    unlessByMorph(event, () => {
      if (this.#draft.active) this.#confirmHex(input);
    });
  };

  /**
   * Collapses a morph that swaps render inputs into one repaint, and refuses the
   * pass Stimulus delivers before `connect()`.
   */
  readonly #repaint = new MorphRenderWatcher(() => this.#reconcileColor(), { acrossMoves: true });

  /**
   * Seeds the model from the initial hex value and renders every surface. As a morph moves the
   * picker, both are left to the pass it resumes.
   */
  override connect(): void {
    this.#hexes.connect();
    this.#sliders.connect();
    this.#previews.connect();
    this.#fields.connect();
    this.#draft.observe(this.element);
    const isResuming = this.#repaint.isResuming(this.element);
    this.#repaint.observe(this.element);
    if (isResuming) return;
    this.#adoptValue();
    this.#render();
  }

  /** Cancels any active pointer drag so document listeners never leak. */
  override disconnect(): void {
    this.#repaint.disconnect();
    this.#draft.disconnect();
    this.#moved.dispose();
    this.#endDrag();
  }

  /** Repaints when application code (or a Turbo morph) changes `alpha` at runtime. */
  alphaValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Adopts a color application code (or a Turbo morph) put in `value` at runtime. */
  valueValueChanged(): void {
    // The write of a color the user committed lands here too, and it already
    // matches the DOM.
    if (this.valueValue === this.#committedHex) return;
    this.#repaint.schedule();
  }

  /**
   * Hydrates a channel slider inserted or replaced at runtime through the repaint
   * pass, which renders every slider after the batch and reports a committed
   * color that moved. A slider arriving moves no color, so that pass reports
   * nothing.
   */
  sliderTargetConnected(): void {
    this.#repaint.schedule();
  }

  /** Ends a gesture whose geometry target disappeared or ceased being a target. */
  sliderTargetDisconnected(slider: HTMLElement): void {
    this.#sliders.depart(slider);
    if (this.#drag?.slider === slider) this.#endDrag();
  }

  /**
   * Fills a hex input inserted or replaced at runtime through the repaint pass. One that waits
   * behind another keeps its own text, and one that only moved the text being typed into it.
   */
  hexTargetConnected(hex: HTMLInputElement): void {
    if (this.#draft.active) this.#moved.add(hex, "blur", this.#onMovedBlur);
    this.#repaint.schedule();
  }

  /** Repaints so the hex input that stays when an earlier one leaves shows the current color. */
  hexTargetDisconnected(hex: HTMLInputElement): void {
    this.#hexes.depart(hex);
    this.#repaint.schedule();
  }

  /** Fills a form field inserted or replaced at runtime with the current color. */
  fieldTargetConnected(field: HTMLInputElement): void {
    this.#mirrorColor(field, this.#hexString());
  }

  /** Stops writing the color to a form field that left. */
  fieldTargetDisconnected(field: HTMLInputElement): void {
    this.#fields.depart(field);
  }

  /** Publishes the current color on a preview inserted or replaced at runtime. */
  previewTargetConnected(preview: HTMLElement): void {
    this.#publishColor(preview, this.#hexString());
  }

  /** Stops publishing the color on a preview that left. */
  previewTargetDisconnected(preview: HTMLElement): void {
    this.#previews.depart(preview);
  }

  /** Keyboard stepping on the focused channel slider (APG Slider model). */
  onKeydown(event: KeyboardEvent): void {
    if (isReservedArrowChord(event)) return;
    if (
      (event.key === "Home" ||
        event.key === "End" ||
        event.key === "PageUp" ||
        event.key === "PageDown") &&
      hasModifierChord(event)
    )
      return;
    const slider = event.currentTarget as HTMLElement;
    const channel = this.#editableChannel(slider);
    if (!channel) return;

    this.#adoptPendingValue();
    const [min, max] = this.#rangeOf(slider, channel);
    const value = this.#color[channel];
    let next: number | null = null;
    // On a mirrored track the greater value sits at the visual left, so the
    // horizontal pair trades places; the vertical pair passes through.
    switch (this.logicalTrackValue ? logicalArrowKey(event.key, slider) : event.key) {
      case "ArrowRight":
      case "ArrowUp":
        next = value + 1;
        break;
      case "ArrowLeft":
      case "ArrowDown":
        next = value - 1;
        break;
      case "PageUp":
        next = value + 10;
        break;
      case "PageDown":
        next = value - 10;
        break;
      case "Home":
        next = min;
        break;
      case "End":
        next = max;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.#setChannel(channel, next, min, max);
  }

  /** Begins a primary-button drag on a channel slider, owned by its own pointer. */
  onPointerDown(event: PointerEvent): void {
    // A secondary button opens the context menu instead, and a live drag keeps its
    // slider: another press must not silently take the gesture over.
    if (event.button !== 0 || this.#drag) return;
    const slider = event.currentTarget as HTMLElement;
    const channel = this.#editableChannel(slider);
    if (!channel) return;

    const [min, max] = this.#rangeOf(slider, channel);
    // Resolve the direction once for the whole gesture: reading it per move
    // would query computed style on every frame, and a drag that flipped
    // mid-gesture would be incoherent anyway.
    const mirrored = this.logicalTrackValue && isRtl(slider);
    const update = (clientX: number): boolean => {
      const rect = slider.getBoundingClientRect();
      if (rect.width === 0) return false;
      const offset = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const fraction = mirrored ? 1 - offset : offset;
      this.#setChannel(channel, min + fraction * (max - min), min, max);
      return true;
    };
    // A track with no width maps no coordinate, so the press is left to the page.
    if (!update(event.clientX)) return;
    event.preventDefault();
    slider.focus();

    const drag: ColorDrag = { pointer: null, slider };
    drag.pointer = new OwnedPointerSession(event, slider, {
      move: (move) => {
        // A slider detached mid-drag would map against a stale rectangle.
        if (slider.isConnected) update(move.clientX);
        else this.#endDrag();
      },
      end: () => {
        if (this.#drag === drag) this.#drag = null;
      },
    });
    this.#drag = drag;
  }

  /**
   * Parses the hex input the confirming event came from and syncs every channel +
   * surface. Called without an event, it reads the hex input in use; an event that
   * no hex input dispatched commits nothing, nor does one an engine reports of an
   * input that a morph takes out.
   */
  onHexInput(event?: Event): void {
    const input = this.#confirmingHexInput(event);
    if (input) unlessByMorph(event, () => this.#confirmHex(input));
  }

  /** Takes in the color `input` names, or shows the last valid one there again. */
  #confirmHex(input: HTMLInputElement): void {
    this.#draft.settle();
    const parsed = hexToHsla(input.value);
    if (!parsed) {
      // Reject invalid input by restoring the last valid hex.
      this.#writeHex(input, this.#hexString());
      return;
    }
    this.#color = this.#opaqueUnlessEnabled(parsed.color);
    this.#exactHex = parsed.hex;
    this.#commitColor(input);
  }

  /** The hex input a confirming event came from, or the one in use for a call with no event. */
  #confirmingHexInput(event?: Event): HTMLInputElement | null {
    const current = this.#hexes.resolve();
    if (!event || event.target === current) return current;
    return this.#hexes.ownerOf(event.target);
  }

  /** Replaces the model with the color `value` names, leaving an unparsable one alone. */
  #adoptValue(): void {
    this.#adoptedValue = this.valueValue;
    this.#adoptedAlpha = this.alphaValue;
    const parsed = hexToHsla(this.valueValue);
    if (parsed) {
      this.#color = this.#opaqueUnlessEnabled(parsed.color);
      this.#exactHex = parsed.hex;
    }
  }

  /** Reads a page declaration that has not reached its repaint before an action. */
  #adoptPendingValue(): void {
    if (this.valueValue !== this.#adoptedValue || this.alphaValue !== this.#adoptedAlpha) {
      this.#adoptValue();
    }
  }

  /**
   * Keeps the alpha slider at full opacity while its channel is disabled.
   */
  #opaqueUnlessEnabled(parsed: Hsla): Hsla {
    return this.alphaValue ? parsed : { ...parsed, alpha: 100 };
  }

  /** Clamps and snaps one channel to an integer, then re-renders + emits change. */
  #setChannel(channel: Channel, raw: number, min: number, max: number): void {
    this.#adoptPendingValue();
    const next = Math.round(Math.min(max, Math.max(min, raw)));
    if (next !== this.#color[channel]) this.#exactHex = null;
    this.#color[channel] = next;
    this.#commitColor();
  }

  /**
   * Renders the model and reports a color the user actually moved. A key pressed
   * at a bound, a pointer that lands on the step already showing, and a re-confirmed
   * hex all leave the committed color where it was, so no `change` describes them.
   *
   * The color is written into `value` first — the one path that writes it — so a
   * Turbo snapshot and a morph read the color the user picked, and a listener of
   * the field's native `change` already finds it there.
   *
   * @param source - The hex input the reader committed in, which then shows the
   *   color in its canonical form even while it waits behind the one in use.
   */
  #commitColor(source: HTMLInputElement | null = null): void {
    const previous = this.#committedHex;
    const hex = this.#hexString();
    const changed = hex !== previous;
    if (changed) {
      if (this.valueValue !== hex) this.valueValue = hex;
      this.#adoptedValue = hex;
      this.#adoptedAlpha = this.alphaValue;
      this.#move = this.#moves.record();
    }
    const move = this.#move;
    const fields = this.#render(true);
    if (source) this.#writeHex(source, hex);
    const detail = this.#settledDetail();
    for (const [field, write] of fields) {
      if (field.value === hex && this.#fieldWrites.get(field) === write) commitField(field);
    }
    if (!this.#moves.isLatest(move)) return;
    if (changed) this.dispatch("change", { detail });
  }

  /**
   * Reflects the model onto sliders, the hex input, preview, and form field. The
   * `value` Value is left as it is.
   *
   * Only text the reader has typed into the hex input and not committed is left
   * alone, and only by a repaint the page drives that leaves the color and the
   * input where they are.
   *
   * @stimeoRenderRoot
   */
  #render(byUser = false): [HTMLInputElement, number][] {
    const fields: [HTMLInputElement, number][] = [];
    for (const slider of this.#sliders.all) this.#renderSlider(slider);

    const hex = this.#hexString();
    this.#committedHex = hex;
    const isDue = byUser || hex !== this.#writtenHex || !this.#draft.active;
    this.#hexes.show((input, isCurrent) => {
      const arrived = isCurrent && input !== this.#writtenHexInput;
      if (arrived) this.#writtenHexInput = input;
      if (isDue || arrived) this.#writeHex(input, hex);
    });
    for (const field of this.#fields.all) {
      if (this.#mirrorColor(field, hex)) fields.push([field, this.#fieldWrites.get(field) ?? 0]);
    }
    for (const preview of this.#previews.all) this.#publishColor(preview, hex);
    this.#publishColor(this.element, hex);
    return fields;
  }

  /** Writes one slider's announced range, value, and value text, skipping equal ones. */
  #renderSlider(slider: HTMLElement): void {
    const channel = this.#channelOf(slider);
    if (!channel) return;
    const [min, max] = this.#rangeOf(slider, channel);
    const value = this.#color[channel];
    const attributes = {
      "aria-valuemin": String(min),
      "aria-valuemax": String(max),
      "aria-valuenow": String(value),
      "aria-valuetext": this.#valueText(slider, channel, value),
    };
    for (const [name, next] of Object.entries(attributes)) {
      setAttributeIfChanged(slider, name, next);
    }
  }

  /** Writes `hex` into a hex input and keeps it as the hex last written there. */
  #writeHex(input: HTMLInputElement, hex: string): void {
    this.#writtenHex = hex;
    this.#mirrorColor(input, hex);
  }

  /**
   * Mirrors the color into an input, leaving an already-equal value untouched.
   *
   * @returns Whether the input's value moved.
   */
  #mirrorColor(input: HTMLInputElement, hex: string): boolean {
    if (!writeField(input, hex)) return false;
    this.#fieldWrites.set(input, (this.#fieldWrites.get(input) ?? 0) + 1);
    return true;
  }

  /** Publishes the color as the consumer's CSS hook, skipping an equal value. */
  #publishColor(element: HTMLElement, hex: string): void {
    if (element.style.getPropertyValue(COLOR_PROPERTY) !== hex) {
      element.style.setProperty(COLOR_PROPERTY, hex);
    }
  }

  /**
   * Repaints after a declarative input changed at runtime and reports a color this
   * controller settled on. Disabling alpha drops it from the model and an outside
   * `value` names another color, so the committed color can move without a user
   * edit; `change` stays reserved for the picker's own actions. A drag on a slider
   * the picker no longer edits ends here.
   */
  #reconcileColor(): void {
    if (this.#drag && !this.#editableChannel(this.#drag.slider)) this.#endDrag();
    // Compared against the last rendered color, not against the model: the Value
    // callback that scheduled this pass has already moved the Values, so
    // re-deriving the "before" state here would always match the "after" one.
    const previous = this.#committedHex;
    // A consumed declaration leaves hue and saturation retained in achromatic colors.
    this.#adoptPendingValue();
    if (!this.alphaValue) this.#color.alpha = 100;
    this.#render();
    if (previous !== null && this.#committedHex !== previous) {
      this.#move = this.#moves.record();
      this.dispatch("reconcile", { detail: this.#settledDetail() });
    }
  }

  /** The settled color as event detail, shared by both report paths. */
  #settledDetail(): { value: string; rgba: { r: number; g: number; b: number; a: number } } {
    const value = this.#hexString();
    return {
      value,
      rgba: {
        r: Number.parseInt(value.slice(1, 3), 16),
        g: Number.parseInt(value.slice(3, 5), 16),
        b: Number.parseInt(value.slice(5, 7), 16),
        a: this.alphaValue ? Number.parseInt(value.slice(7, 9), 16) / 255 : 1,
      },
    };
  }

  /** The current color as `#RRGGBB`, or `#RRGGBBAA` when alpha is enabled. */
  #hexString(): string {
    if (this.#exactHex !== null) {
      return this.alphaValue ? this.#exactHex : this.#exactHex.slice(0, 7);
    }
    const rgb = hslToRgb(this.#color.hue, this.#color.saturation, this.#color.lightness);
    const base = `#${hex2(rgb.r)}${hex2(rgb.g)}${hex2(rgb.b)}`;
    if (!this.alphaValue) return base;
    return `${base}${hex2(Math.round((this.#color.alpha / 100) * 255))}`;
  }

  /** Reads a slider's `data-channel`, if it is a known channel. */
  #channelOf(slider: HTMLElement): Channel | null {
    const channel = slider.getAttribute("data-channel");
    // Own keys only: an inherited name such as `toString` would otherwise index the
    // model with a function and be announced as one.
    return channel && Object.hasOwn(CHANNEL_RANGE, channel) ? (channel as Channel) : null;
  }

  /**
   * The channel a slider edits, or null when this picker edits none through it. An
   * alpha slider authored while `alpha` is off edits nothing: moving it would leave
   * the model translucent behind an opaque `#RRGGBB`.
   */
  #editableChannel(slider: HTMLElement): Channel | null {
    const channel = this.#channelOf(slider);
    return channel === "alpha" && !this.alphaValue ? null : channel;
  }

  /** The channel's announced text: the slider's template, or the built-in English. */
  #valueText(slider: HTMLElement, channel: Channel, value: number): string {
    const template = slider.getAttribute(VALUE_TEXT_ATTRIBUTE);
    // A placeholder with no substitution stays as authored, so a typo is visible
    // instead of being read as a blank.
    return template ? fillTemplate(template, { value }) : defaultValueText(channel, value);
  }

  /** Ends the live drag so no further movement of that pointer reaches the model. */
  #endDrag(): void {
    const drag = this.#drag;
    this.#drag = null;
    drag?.pointer?.end();
  }

  /**
   * A slider's `[min, max]` from aria-valuemin/max, falling back per channel.
   * An absent or blank attribute means "not authored", not zero — coercing it to
   * a number would pin the channel at `0` and make the per-channel default
   * unreachable.
   */
  #rangeOf(slider: HTMLElement, channel: Channel): [number, number] {
    const [defMin, defMax] = CHANNEL_RANGE[channel];
    return [
      toFiniteNumber(slider.getAttribute("aria-valuemin")) ?? defMin,
      toFiniteNumber(slider.getAttribute("aria-valuemax")) ?? defMax,
    ];
  }
}

/** Stable gesture state owned for the duration of one pointer drag. */
interface ColorDrag {
  pointer: OwnedPointerSession | null;
  readonly slider: HTMLElement;
}

/** Capitalizes a channel name for `aria-valuetext` (e.g. "Hue"). */
function defaultValueText(channel: Channel, value: number): string {
  const label = channel.charAt(0).toUpperCase() + channel.slice(1);
  const unit = channel === "hue" ? "degrees" : "percent";
  return `${label} ${value} ${unit}`;
}

/** Formats a 0–255 byte as a 2-digit lowercase hex pair. */
function hex2(value: number): string {
  return Math.round(Math.min(255, Math.max(0, value)))
    .toString(16)
    .padStart(2, "0");
}

/** Converts HSL (h:0–360, s/l:0–100) to RGB bytes (0–255). */
function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  const sat = s / 100;
  const light = l / 100;
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp >= 0 && hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = light - c / 2;
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  };
}

/** Converts RGB bytes (0–255) to HSL (h:0–360, s/l:0–100). */
function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  let h = 0;
  if (delta !== 0) {
    if (max === rn) h = ((gn - bn) / delta) % 6;
    else if (max === gn) h = (bn - rn) / delta + 2;
    else h = (rn - gn) / delta + 4;
    h = (h * 60 + 360) % 360;
  }
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

/**
 * Parses `#RGB`, `#RGBA`, `#RRGGBB`, or `#RRGGBBAA` into the HSLA model, or
 * returns null when the string is not a valid hex color.
 */
function hexToHsla(input: string): { color: Hsla; hex: string } | null {
  const hex = input.trim().replace(/^#/, "");
  if (!/^(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(hex)) return null;

  // Expand shorthand (#RGB / #RGBA) so every channel is a full byte pair.
  const full =
    hex.length <= 4
      ? hex
          .split("")
          .map((char) => char + char)
          .join("")
      : hex;

  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  const a = full.length === 8 ? Number.parseInt(full.slice(6, 8), 16) : 255;

  const { h, s, l } = rgbToHsl(r, g, b);
  return {
    color: { hue: h, saturation: s, lightness: l, alpha: Math.round((a / 255) * 100) },
    hex: `#${full.slice(0, 6).toLowerCase()}${hex2(a)}`,
  };
}
