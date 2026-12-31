import { describe, expect, it } from "vitest";
import { checkSource, didYouMean } from "../../src/inspector/check";
import { buildManifest } from "../../src/inspector/manifest";
import type { Diagnostic, DiagnosticCode, Manifest } from "../../src/inspector/types";

const manifest = buildManifest("0.0.0");

/** Runs the engine and returns the diagnostic codes it produced. */
function codes(source: string): DiagnosticCode[] {
  return checkSource(source, manifest).map((d) => d.code);
}

/**
 * End-to-end tests for the complete Inspector pipeline: ERB neutralization,
 * parsing, extraction, stage 1–3 diagnostics, and stage 4 suggestions/fixes.
 */
describe("checkSource", () => {
  const validMenu = `
    <div data-controller="stimeo--menu">
      <button id="menu-trigger" aria-haspopup="menu" data-stimeo--menu-target="trigger"
              data-action="click->stimeo--menu#toggle">Actions</button>
      <ul role="menu" aria-labelledby="menu-trigger" data-stimeo--menu-target="menu" hidden>
        <li role="none"><button role="menuitem" data-stimeo--menu-target="item"
                    data-action="click->stimeo--menu#activate">Edit</button></li>
      </ul>
    </div>`;

  const validTabs = `
    <div data-controller="stimeo--tabs">
      <h2 id="tabs-title">Sections</h2>
      <div role="tablist" aria-labelledby="tabs-title" data-stimeo--tabs-target="list">
        <button id="tabs-tab-a" role="tab" data-stimeo--tabs-target="tab">A</button>
      </div>
      <div role="tabpanel" aria-labelledby="tabs-tab-a" data-stimeo--tabs-target="panel">A</div>
    </div>`;

  const validTagsInput = `
    <div data-controller="stimeo--tags-input">
      <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
      <input aria-label="Add tag" data-stimeo--tags-input-target="input"
             data-action="keydown->stimeo--tags-input#onKeydown">
      <template data-stimeo--tags-input-target="tagTemplate">
        <li role="listitem" data-stimeo--tags-input-target="tag">
          <span data-stimeo--tags-input-target="label"></span>
          <button type="button" aria-label="Remove {label}"
                  data-stimeo--tags-input-target="remove">×</button>
        </li>
      </template>
    </div>`;

  it("reports no problems for well-formed markup", () => {
    expect(checkSource(validMenu, manifest)).toEqual([]);
  });

  describe("stage 1 — names & spelling", () => {
    it("flags an unknown controller identifier", () => {
      expect(codes(`<div data-controller="stimeo--menoo"></div>`)).toContain("unknown-controller");
    });

    it("ignores non-stimeo controllers (namespace scope)", () => {
      expect(codes(`<div data-controller="hello clipboard--copy"></div>`)).toEqual([]);
    });

    it("flags a misspelled target name", () => {
      const codeList = codes(`
        <div data-controller="stimeo--menu">
          <button data-stimeo--menu-target="triger"></button>
          <ul data-stimeo--menu-target="menu"></ul>
        </div>`);
      expect(codeList).toContain("unknown-target");
    });

    it("flags an unknown value attribute", () => {
      const codeList = codes(
        `<div data-controller="stimeo--otp" data-stimeo--otp-bogus-value="1"><input data-stimeo--otp-target="field"></div>`,
      );
      expect(codeList).toContain("unknown-value");
    });

    it("flags a value attribute whose controller is unknown", () => {
      expect(checkSource(`<div data-stimeo--menoo-open-value="true"></div>`, manifest)).toEqual([
        expect.objectContaining({
          code: "unknown-controller",
          severity: "error",
          message:
            'Value attribute "data-stimeo--menoo-open-value" references unknown Stimeo controller.',
        }),
      ]);
    });

    it("accepts dasherized multi-word value names", () => {
      const codeList = codes(
        `<nav data-controller="stimeo--scrollspy" data-stimeo--scrollspy-root-margin-value="0px"><a data-stimeo--scrollspy-target="link"></a></nav>`,
      );
      expect(codeList).not.toContain("unknown-value");
    });

    describe("omitted action events", () => {
      it("resolves the host's default so an event-conditioned rule still fires", () => {
        // Stimulus binds this to `submit` because the host is a form; a reader
        // that left the event empty would not match the rule's event types and
        // would pass the markup in silence.
        expect(
          codes(
            `<form data-controller="stimeo--submit-once"
                   data-action="stimeo--submit-once#start"></form>`,
          ),
        ).toContain("missing-action-completion");
      });

      it("reports an omitted event on an element that has no default", () => {
        const diagnostic = checkSource(
          `<div data-controller="stimeo--menu">
             <button id="t" aria-haspopup="menu" data-stimeo--menu-target="trigger"
                     data-action="click->stimeo--menu#toggle">M</button>
             <ul role="menu" aria-labelledby="t" data-stimeo--menu-target="menu" hidden>
               <li role="none" data-action="stimeo--menu#activate">
                 <button role="menuitem" data-stimeo--menu-target="item">E</button>
               </li>
             </ul>
           </div>`,
          manifest,
        ).find((candidate) => candidate.code === "missing-action-event");

        expect(diagnostic).toMatchObject({ severity: "error" });
        expect(diagnostic?.message).toContain("li");
      });

      it("stays silent when the host carries a default", () => {
        expect(
          codes(`<div data-controller="stimeo--dialog">
                   <button data-stimeo--dialog-target="trigger"
                           data-action="stimeo--dialog#open">Open</button>
                   <div data-stimeo--dialog-target="dialog" role="dialog" aria-modal="true"
                        aria-label="D" hidden></div>
                 </div>`),
        ).not.toContain("missing-action-event");
      });

      it("stays silent on a helper-rendered host, whose tag it cannot read", () => {
        // The tag comes from the helper, not the template, so which default
        // applies is unknowable — and the same effective markup written as HTML
        // is accepted, so reporting here would make the two spellings disagree.
        expect(
          codes(`<div data-controller="stimeo--dialog">
                   <%= button_tag "Open", type: "button",
                         data: { stimeo__dialog_target: "trigger",
                                 action: "stimeo--dialog#open" } %>
                   <div data-stimeo--dialog-target="dialog" role="dialog" aria-modal="true"
                        aria-label="D" hidden></div>
                 </div>`),
        ).not.toContain("missing-action-event");
      });

      it("stays silent on a generated descriptor rather than guessing", () => {
        // The event half is generated, so the descriptor still parses and the
        // controller and method read as known — only the guard on the attribute
        // keeps the reader from calling a binding it cannot see inert.
        expect(
          codes(`<div data-controller="stimeo--menu">
                   <li data-action="<%= evt %>->stimeo--menu#activate"></li>
                 </div>`),
        ).not.toContain("missing-action-event");
      });
    });

    describe("literal Value constraints", () => {
      it("honors greaterThan and infinity from a schema-14 manifest", () => {
        const slider = manifest.controllers["stimeo--slider"];
        if (!slider) throw new Error("Missing slider manifest");
        const older: Manifest = {
          ...manifest,
          schemaVersion: 14,
          controllers: {
            ...manifest.controllers,
            "stimeo--slider": {
              ...slider,
              valueConstraints: [
                {
                  value: "step",
                  type: "number",
                  greaterThan: 0,
                  suggestion: "Use a positive number.",
                },
              ],
            },
          },
        };
        for (const [raw, invalid] of [
          ["0", true],
          ["1", false],
          ["Infinity", false],
          ["NaN", true],
        ] as const) {
          expect(
            checkSource(`<div data-stimeo--slider-step-value="${raw}"></div>`, older).some(
              (diagnostic) => diagnostic.code === "invalid-value",
            ),
          ).toBe(invalid);
        }
      });

      it.each([true, false])(
        "keeps numeric infinity contracts intact through JSON with finite=%s",
        (finite) => {
          const slider = manifest.controllers["stimeo--slider"];
          if (!slider) throw new Error("Missing slider manifest");
          const current: Manifest = {
            ...manifest,
            controllers: {
              ...manifest.controllers,
              "stimeo--slider": {
                ...slider,
                valueConstraints: [
                  {
                    value: "step",
                    type: "number",
                    finite,
                    allowInfinity: "positive",
                    min: 0,
                    suggestion: "Use a nonnegative number.",
                  },
                ],
              },
            },
          };
          const roundtrip: Manifest = JSON.parse(JSON.stringify(current));
          for (const [raw, invalid] of [
            ["Infinity", false],
            ["-Infinity", true],
            ["NaN", true],
            ["1_000", false],
            ["-1", true],
          ] as const) {
            expect(
              checkSource(`<div data-stimeo--slider-step-value="${raw}"></div>`, roundtrip).some(
                (diagnostic) => diagnostic.code === "invalid-value",
              ),
            ).toBe(invalid);
          }
        },
      );

      it.each([
        ["max", "max"],
        ["warn-at", "warnAt"],
      ])("rejects invalid stimeo--character-counter %s counts", (token, value) => {
        for (const authored of ["-1", "Infinity", "NaN"]) {
          const diagnostic = checkSource(
            `<div data-stimeo--character-counter-${token}-value="${authored}"></div>`,
            manifest,
          ).find((candidate) => candidate.code === "invalid-value");

          expect(diagnostic).toMatchObject({
            severity: "error",
            suggestion: `Set ${value} to a finite number at least 0.`,
          });
        }
      });

      it("rejects an OTP pattern that does not compile", () => {
        const diagnostic = checkSource(
          '<div data-stimeo--otp-pattern-value="[0-9"></div>',
          manifest,
        ).find((candidate) => candidate.code === "invalid-value");

        expect(diagnostic).toMatchObject({ severity: "error" });
        expect(diagnostic?.message).toContain("a valid regular expression");
      });

      it("accepts an OTP pattern that compiles", () => {
        expect(codes('<div data-stimeo--otp-pattern-value="[0-9a-f]"></div>')).not.toContain(
          "invalid-value",
        );
      });

      it.each([
        ['{"9":"[0-9"}', "a source that does not compile"],
        ["{broken", "text that is not JSON"],
        ["null", "JSON that is not an object"],
        ['{"9":1}', "a value that is not a string"],
      ])("rejects a stimeo--input-mask tokens declaration holding %s", (authored) => {
        const diagnostic = checkSource(
          `<div data-stimeo--input-mask-tokens-value='${authored}'></div>`,
          manifest,
        ).find((candidate) => candidate.code === "invalid-value");

        expect(diagnostic).toMatchObject({ severity: "error" });
        expect(diagnostic?.message).toContain("valid regular expressions");
      });

      it.each([
        ['{"high":"High"', "text that is not JSON"],
        ["[]", "JSON that is not an object"],
        ["null", "JSON that is not an object"],
        ['{"high":true}', "a value that is not a string"],
      ])("rejects a stimeo--meter stateLabels declaration of %s (%s)", (authored) => {
        const diagnostic = checkSource(
          `<div data-stimeo--meter-state-labels-value='${authored}'></div>`,
          manifest,
        ).find((candidate) => candidate.code === "invalid-value");

        expect(diagnostic).toMatchObject({ severity: "error" });
        expect(diagnostic?.message).toContain("a JSON object of strings");
      });

      it.each(['{"high":"High"}', "{}", "", "<%= labels.to_json %>"])(
        "accepts a stimeo--meter stateLabels declaration of '%s'",
        (authored) => {
          expect(
            codes(`<div data-stimeo--meter-state-labels-value='${authored}'></div>`),
          ).not.toContain("invalid-value");
        },
      );

      it.each([
        ["stimeo--meter-state-labels", "{&quot;high&quot;:&quot;High&quot;}"],
        ["stimeo--meter-state-labels", "{&#34;high&#34;:&#x22;It&#39;s &#x1F600; high&#x22;}"],
        ["stimeo--input-mask-tokens", "{&quot;9&quot;:&quot;(?&lt;digit&gt;[0-9])&quot;}"],
      ])("reads the escaped JSON of %s as the browser does: %s", (name, authored) => {
        expect(codes(`<div data-${name}-value="${authored}"></div>`)).not.toContain(
          "invalid-value",
        );
      });

      it.each([
        ["stimeo--meter-state-labels", "{&quot;high&quot;:true}"],
        ["stimeo--meter-state-labels", "{&amp;quot;high&amp;quot;:&amp;quot;High&amp;quot;}"],
        ["stimeo--meter-state-labels", "{&#0;&#x110000;}"],
        ["stimeo--input-mask-tokens", "{&quot;9&quot;:&quot;[0-9&quot;}"],
      ])("still rejects escaped JSON of %s that is broken once read: %s", (name, authored) => {
        expect(codes(`<div data-${name}-value="${authored}"></div>`)).toContain("invalid-value");
      });

      it("reads a data hash string as written, since the helper escapes it on output", () => {
        const hash = (json: string): string =>
          `<%= tag.div data: { "stimeo--meter-state-labels-value": '${json}' } %>`;
        expect(codes(hash('{"high":"High"}'))).not.toContain("invalid-value");
        expect(codes(hash("{&quot;high&quot;:&quot;High&quot;}"))).toContain("invalid-value");
      });

      it("checks a manifest that predates the syntax field instead of failing on it", () => {
        // An engine ships ahead of the library it checks, so it has to read a
        // manifest whose controllers carry no `valueSyntaxConstraints` at all.
        const controllers = Object.fromEntries(
          Object.entries(manifest.controllers).map(([id, controller]) => {
            const { valueSyntaxConstraints: _omitted, ...rest } = controller;
            return [id, rest];
          }),
        );
        const older: Manifest = { ...manifest, controllers };

        expect(() =>
          checkSource('<div data-stimeo--otp-pattern-value="[0-9"></div>', older),
        ).not.toThrow();
        expect(
          checkSource('<div data-stimeo--otp-pattern-value="[0-9"></div>', older).map(
            (candidate) => candidate.code,
          ),
        ).not.toContain("invalid-value");
      });

      it("accepts an empty tokens declaration, which is the Value's documented default", () => {
        // An empty literal declares nothing, and the runtime reads it as the
        // default token map — reporting it would flag the default itself.
        expect(codes('<div data-stimeo--input-mask-tokens-value=""></div>')).not.toContain(
          "invalid-value",
        );
      });

      it("accepts a stimeo--input-mask tokens declaration whose sources all compile", () => {
        expect(
          codes(`<div data-stimeo--input-mask-tokens-value='{"H":"[0-9A-Fa-f]"}'></div>`),
        ).not.toContain("invalid-value");
      });

      it("stays silent on a generated tokens declaration rather than guessing", () => {
        // The literal is not knowable until the template renders, and the runtime
        // carries its own fallback for whatever arrives.
        expect(
          codes('<div data-stimeo--input-mask-tokens-value="<%= mask_tokens %>"></div>'),
        ).not.toContain("invalid-value");
      });

      it("words a plain JSON-object contract without the regex refinement", () => {
        // The same Value is read with and without the refinement, so only the
        // refinement can account for the difference between the two verdicts.
        const host = manifest.controllers["stimeo--input-mask"] as NonNullable<
          (typeof manifest.controllers)[string]
        >;
        const plain: Manifest = {
          ...manifest,
          controllers: {
            ...manifest.controllers,
            "stimeo--input-mask": {
              ...host,
              valueSyntaxConstraints: [
                {
                  value: "tokens",
                  type: "string",
                  syntax: "json-object",
                  suggestion: "Declare tokens as a JSON object of strings.",
                },
              ],
            },
          },
        };

        const diagnostic = checkSource(
          `<div data-stimeo--input-mask-tokens-value='{"9":1}'></div>`,
          plain,
        ).find((candidate) => candidate.code === "invalid-value");
        expect(diagnostic?.message).toContain("a JSON object of strings");

        // The refinement is what rejects a source that does not compile, so
        // without it the same declaration passes.
        expect(
          checkSource(`<div data-stimeo--input-mask-tokens-value='{"9":"[0-9"}'></div>`, plain).map(
            (candidate) => candidate.code,
          ),
        ).not.toContain("invalid-value");
      });

      it("accepts zero and positive stimeo--character-counter counts", () => {
        expect(
          codes(
            '<div data-stimeo--character-counter-max-value="0" data-stimeo--character-counter-warn-at-value="20"></div>',
          ),
        ).not.toContain("invalid-value");
      });

      it.each(["stimeo--slider", "stimeo--range-slider", "stimeo--number-input"])(
        "rejects a non-positive step for %s",
        (identifier) => {
          const diagnostic = checkSource(
            `<div data-${identifier}-step-value="0"></div>`,
            manifest,
          ).find((candidate) => candidate.code === "invalid-value");

          expect(diagnostic).toMatchObject({
            severity: "error",
            suggestion: "Set step to a finite number greater than 0.",
          });
          expect(diagnostic?.message).toContain(`"${identifier}.step"`);
        },
      );

      it.each(["0", "-1", "Infinity", "NaN"])(
        "rejects the invalid stimeo--time-picker step %s",
        (step) => {
          const diagnostic = checkSource(
            `<div data-stimeo--time-picker-step-value="${step}"></div>`,
            manifest,
          ).find((candidate) => candidate.code === "invalid-value");

          expect(diagnostic).toMatchObject({
            severity: "error",
            suggestion: "Set step to a finite number greater than 0.",
          });
        },
      );

      it("names the positive requirement in the stimeo--time-picker step message", () => {
        const diagnostic = checkSource(
          `<div data-stimeo--time-picker-step-value="0"></div>`,
          manifest,
        ).find((candidate) => candidate.code === "invalid-value");
        expect(diagnostic?.message).toContain("a finite number greater than 0");
      });

      it.each([
        [{ finite: false }, "a number"],
        [{ min: 2 }, "a finite number at least 2"],
        [{ max: 4 }, "a finite number at most 4"],
        [{ allowedValues: [2, 4] }, "a finite number among 2, 4"],
        [{ allowInfinity: "positive" }, "a finite number or positive infinity"],
      ] as const)("describes the numeric Value contract as %s", (bounds, expected) => {
        const slider = manifest.controllers["stimeo--slider"];
        if (!slider) throw new Error("Missing slider manifest");
        const custom: Manifest = {
          ...manifest,
          controllers: {
            ...manifest.controllers,
            "stimeo--slider": {
              ...slider,
              valueConstraints: [
                {
                  value: "step",
                  type: "number",
                  finite: true,
                  ...bounds,
                  suggestion: "Set step to an accepted number.",
                },
              ],
            },
          },
        };
        const diagnostic = checkSource(
          '<div data-stimeo--slider-step-value="NaN"></div>',
          custom,
        ).find((candidate) => candidate.code === "invalid-value");

        expect(diagnostic?.message).toBe(
          `Invalid value "NaN" for "stimeo--slider.step". Expected ${expected}.`,
        );
      });

      it.each([
        ["character-counter", "max"],
        ["character-counter", "warn-at"],
        ["time-picker", "step"],
      ])("accepts positive fractional declarations for %s.%s", (identifier, value) => {
        expect(codes(`<div data-stimeo--${identifier}-${value}-value="1.5"></div>`)).not.toContain(
          "invalid-value",
        );
      });

      it.each(["-1", "Infinity", "NaN", "not-a-number"])(
        "rejects the invalid Slider step %s",
        (step) => {
          expect(codes(`<div data-stimeo--slider-step-value="${step}"></div>`)).toContain(
            "invalid-value",
          );
        },
      );

      it.each(["min", "max", "start", "end"])(
        "rejects a non-finite stimeo--range-slider %s",
        (value) => {
          const diagnostic = checkSource(
            `<div data-stimeo--range-slider-${value}-value="NaN"></div>`,
            manifest,
          ).find((candidate) => candidate.code === "invalid-value");

          expect(diagnostic).toMatchObject({
            severity: "error",
            suggestion: `Set ${value} to a finite number.`,
          });
        },
      );

      it("rejects a stimeo--range-slider minimum greater than its maximum", () => {
        const diagnostics = checkSource(
          `<div data-stimeo--range-slider-min-value="80" data-stimeo--range-slider-max-value="20"></div>`,
          manifest,
        ).filter((candidate) => candidate.code === "invalid-value");

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]).toMatchObject({
          severity: "error",
          suggestion: "Set min to a finite number less than or equal to max.",
        });
        expect(diagnostics[0]?.message).toContain('"min" (80)');
        expect(diagnostics[0]?.message).toContain('"max" (20)');
      });

      it("checks a stimeo--range-slider bound against the missing peer's public default", () => {
        expect(codes(`<div data-stimeo--range-slider-min-value="101"></div>`)).toContain(
          "invalid-value",
        );
        expect(codes(`<div data-stimeo--range-slider-max-value="-1"></div>`)).toContain(
          "invalid-value",
        );
      });

      it("accepts equal stimeo--range-slider bounds and skips a dynamic peer", () => {
        expect(
          codes(
            `<div data-stimeo--range-slider-min-value="20" data-stimeo--range-slider-max-value="20"></div>`,
          ),
        ).not.toContain("invalid-value");
        expect(
          codes(
            `<div data-stimeo--range-slider-min-value="80" data-stimeo--range-slider-max-value="<%= max %>"></div>`,
          ),
        ).not.toContain("invalid-value");
      });

      it.each(["min", "max", "value"])("rejects a non-finite Separator %s", (value) => {
        const diagnostic = checkSource(
          `<div data-stimeo--separator-${value}-value="NaN"></div>`,
          manifest,
        ).find((candidate) => candidate.code === "invalid-value");

        expect(diagnostic).toMatchObject({
          severity: "error",
          suggestion: `Set ${value} to a finite number.`,
        });
      });

      it("rejects invalid Separator orientation and step", () => {
        expect(codes(`<div data-stimeo--separator-orientation-value="sideways"></div>`)).toContain(
          "invalid-value",
        );
        expect(
          codes(`<div data-stimeo--separator-orientation-value=" vertical "></div>`),
        ).toContain("invalid-value");
        // A String contract compares the attribute verbatim, so the padding is the
        // whole reason it failed and has to survive into the message — together
        // with the accepted spellings, which are a set rather than a numeric range.
        expect(
          checkSource(
            `<div data-stimeo--separator-orientation-value=" vertical "></div>`,
            manifest,
          ).find((d) => d.code === "invalid-value")?.message,
        ).toBe(
          'Invalid value " vertical " for "stimeo--separator.orientation". Expected one of "horizontal", "vertical".',
        );
        // A numeric contract decodes through Number(), which ignores the padding,
        // so the message shows the literal the runtime actually reads.
        expect(
          checkSource(`<div data-stimeo--separator-step-value=" 0 "></div>`, manifest).find(
            (d) => d.code === "invalid-value",
          )?.message,
        ).toContain('Invalid value "0"');
      });

      // Every shipped rule names the scope element, so the target-scoped branch of
      // the same rule needs a manifest of its own to be reachable at all.
      it("reports a required action missing from a named target", () => {
        const separator = manifest.controllers["stimeo--separator"];
        if (!separator) throw new Error("expected the separator manifest entry");
        const scoped: Manifest = {
          ...manifest,
          controllers: {
            ...manifest.controllers,
            "stimeo--separator": {
              ...separator,
              targets: [...separator.targets, "handle"],
              requiredActions: [
                {
                  target: "handle",
                  action: "onKeydown",
                  eventTypes: ["keydown"],
                  suggestion: 'Add data-action="keydown->stimeo--separator#onKeydown".',
                },
              ],
            },
          },
        };
        const diagnostic = checkSource(
          `<div data-controller="stimeo--separator">
             <span data-stimeo--separator-target="handle"></span>
           </div>`,
          scoped,
        ).find((d) => d.code === "missing-required-action");

        expect(diagnostic?.message).toContain('The "handle" target of "stimeo--separator"');
        // The diagnostic has to land on the target, not the scope that declares it.
        expect(diagnostic?.line).toBe(2);
        expect(codes(`<div data-stimeo--separator-step-value="0"></div>`)).toContain(
          "invalid-value",
        );
        expect(
          codes(`
            <div data-stimeo--separator-min-value="80"
                 data-stimeo--separator-max-value="20"></div>`),
        ).toContain("invalid-value");
      });

      it("accepts valid Separator Values and skips dynamic ones", () => {
        expect(
          codes(`
            <div data-stimeo--separator-orientation-value="vertical"
                 data-stimeo--separator-min-value="20"
                 data-stimeo--separator-max-value="80"
                 data-stimeo--separator-step-value="5"
                 data-stimeo--separator-value-value="50"></div>`),
        ).not.toContain("invalid-value");
        expect(
          codes(`<div data-stimeo--separator-orientation-value="<%= axis %>"></div>`),
        ).not.toContain("invalid-value");
      });

      it("accepts positive decimal and Stimulus underscore spellings", () => {
        expect(codes(`<div data-stimeo--slider-step-value="0.25"></div>`)).not.toContain(
          "invalid-value",
        );
        expect(codes(`<div data-stimeo--slider-step-value="1_000"></div>`)).not.toContain(
          "invalid-value",
        );
      });

      it("skips an ERB-generated value whose numeric result is undecidable", () => {
        expect(codes(`<div data-stimeo--slider-step-value="<%= step %>"></div>`)).not.toContain(
          "invalid-value",
        );
      });

      it("checks numeric literals in a Rails helper data hash", () => {
        const source = `<%= tag.div data: {
          controller: "stimeo--slider",
          stimeo__slider_step_value: 0
        } %>`;
        expect(codes(source)).toContain("invalid-value");
      });

      it("is suppressible by its stable diagnostic code", () => {
        expect(
          codes(
            `<div data-stimeo-ignore="invalid-value" data-stimeo--slider-step-value="0"></div>`,
          ),
        ).not.toContain("invalid-value");
      });
    });

    it("flags an unknown controller referenced from data-action", () => {
      const codeList = codes(
        `<div data-controller="stimeo--menu"><button data-stimeo--menu-target="trigger" data-action="click->stimeo--menoo#toggle"></button><ul data-stimeo--menu-target="menu"></ul></div>`,
      );
      expect(codeList).toContain("unknown-action-controller");
    });

    it("flags an unknown action method on a known controller", () => {
      const codeList = codes(
        `<div data-controller="stimeo--menu"><button data-stimeo--menu-target="trigger" data-action="click->stimeo--menu#frobnicate"></button><ul data-stimeo--menu-target="menu"></ul></div>`,
      );
      expect(codeList).toContain("unknown-action-method");
    });

    it.each([
      ["tree-view", "onClick"],
      ["calendar", "selectByClick"],
      ["combobox", "selectByClick"],
      ["command-palette", "selectByClick"],
    ])("recognizes the target-selection action for %s", (identifier, eventAction) => {
      const markup = (method: string): string =>
        `<div data-controller="stimeo--${identifier}" data-action="click->stimeo--${identifier}#${method}"></div>`;
      expect(codes(markup(eventAction))).toContain("unknown-action-method");
      expect(codes(markup("select"))).not.toContain("unknown-action-method");
    });

    it("accepts a declared action method", () => {
      const codeList = codes(
        `<div data-controller="stimeo--menu"><button data-stimeo--menu-target="trigger" data-action="click->stimeo--menu#toggle"></button><ul data-stimeo--menu-target="menu"></ul></div>`,
      );
      expect(codeList).not.toContain("unknown-action-method");
    });

    // The receiving half of a declarative wire is already checked; the emitting
    // half is as easy to misspell, and a listener for a name nothing dispatches
    // binds cleanly and simply never fires.
    it("accepts an event a controller declares", () => {
      const codeList = codes(
        `<ol data-controller="stimeo--step-indicator" data-action="stimeo--stepper:change->stimeo--step-indicator#setIndex"><li data-stimeo--step-indicator-target="step"></li></ol>`,
      );
      expect(codeList).not.toContain("unknown-action-event");
    });

    it("flags an event the emitting controller does not declare", () => {
      const diagnostic = checkSource(
        `<ol data-controller="stimeo--step-indicator" data-action="stimeo--stepper:changed->stimeo--step-indicator#setIndex"><li data-stimeo--step-indicator-target="step"></li></ol>`,
        manifest,
      ).find((d) => d.code === "unknown-action-event");

      expect(diagnostic?.message).toContain('"changed"');
      expect(diagnostic?.message).toContain("stimeo--stepper");
      expect(diagnostic?.suggestion).toContain("change");
    });

    // A machine-applicable fix has to name the exact range it replaces. In a
    // descriptor the emitting identifier comes before the event name, so a
    // misspelling that is also a substring of that identifier would be located
    // there first — and applying the fix would corrupt working markup while
    // leaving the typo in place.
    it("never rewrites the emitting identifier when offering a fix", () => {
      const source = `<div data-controller="stimeo--toast" data-action="stimeo--dismissible:dismis->stimeo--toast#show"><ol data-stimeo--toast-target="list"></ol></div>`;
      const diagnostic = checkSource(source, manifest).find(
        (d) => d.code === "unknown-action-event",
      );
      const applied = diagnostic?.fix
        ? source.slice(0, diagnostic.fix.start) +
          diagnostic.fix.text +
          source.slice(diagnostic.fix.end)
        : source;

      expect(diagnostic?.suggestion).toContain("dismiss");
      expect(applied).toContain("stimeo--dismissible:");
    });

    it("offers a machine fix that replaces the event name alone", () => {
      const source = `<div data-controller="stimeo--toast" data-action="stimeo--dismissible:dismis->stimeo--toast#show"><ol data-stimeo--toast-target="list"></ol></div>`;
      const diagnostic = checkSource(source, manifest).find(
        (d) => d.code === "unknown-action-event",
      );

      expect(diagnostic?.fix?.text).toBe("dismiss");
      expect(source.slice(diagnostic?.fix?.start ?? 0, diagnostic?.fix?.end ?? 0)).toBe("dismis");
    });

    it("points the fix at the descriptor that carries the misspelling", () => {
      // The emitting identifier is spelled ahead of the event, and a correct
      // descriptor may stand before the broken one: locating the name by its text
      // would land inside the identifier, or inside the descriptor beside it.
      const source = `<div data-controller="stimeo--toast" data-action="stimeo--dismissible:dismiss->stimeo--toast#show stimeo--dismissible:dismis->stimeo--toast#show"><ol data-stimeo--toast-target="list"></ol></div>`;
      const found = checkSource(source, manifest).filter((d) => d.code === "unknown-action-event");
      const fix = found[0]?.fix;
      const applied = fix ? source.slice(0, fix.start) + fix.text + source.slice(fix.end) : source;

      expect(found).toHaveLength(1);
      expect(source.slice(fix?.start ?? 0, fix?.end ?? 0)).toBe("dismis");
      expect(applied).not.toContain("dismisssible");
      expect(checkSource(applied, manifest).map((d) => d.code)).not.toContain(
        "unknown-action-event",
      );
    });

    it("has no unknown-action-event fix for an action whose event is omitted", () => {
      // Check that an action using the element's default event exposes no unknown-action-event fix.
      const source = `<button data-controller="stimeo--toast" data-action="stimeo--toast#show"></button>`;

      expect(
        checkSource(source, manifest).find((d) => d.code === "unknown-action-event")?.fix,
      ).toBeUndefined();
    });

    it("reads the event name through an @window suffix", () => {
      const codeList = codes(
        `<ol data-controller="stimeo--step-indicator" data-action="stimeo--stepper:changed@window->stimeo--step-indicator#setIndex"><li data-stimeo--step-indicator-target="step"></li></ol>`,
      );
      expect(codeList).toContain("unknown-action-event");
    });

    it("leaves an event named on an unknown controller to the controller check", () => {
      const codeList = codes(
        `<ol data-controller="stimeo--step-indicator" data-action="stimeo--stepperr:change->stimeo--step-indicator#setIndex"><li data-stimeo--step-indicator-target="step"></li></ol>`,
      );
      expect(codeList).not.toContain("unknown-action-event");
    });

    it("stays silent on a generated data-action value", () => {
      const codeList = codes(
        `<ol data-controller="stimeo--step-indicator" data-action="<%= wiring %>"><li data-stimeo--step-indicator-target="step"></li></ol>`,
      );
      expect(codeList).not.toContain("unknown-action-event");
    });
  });

  describe("stage 2 — structure", () => {
    it("flags a missing required target", () => {
      const codeList = codes(`
        <div data-controller="stimeo--menu">
          <button data-stimeo--menu-target="trigger"></button>
        </div>`);
      expect(codeList).toContain("missing-required-target");
    });

    it("accepts an Avatar with only its optional fallback target", () => {
      const codeList = codes(`
        <span data-controller="stimeo--avatar" role="img" aria-label="Jane Doe">
          <span aria-hidden="true" data-stimeo--avatar-target="fallback">JD</span>
        </span>`);

      expect(codeList).not.toContain("missing-required-target");
    });

    it("accepts the complete tags-input template contract", () => {
      expect(codes(validTagsInput)).toEqual([]);
    });

    it("flags every missing transactional tags-input template target", () => {
      const incomplete = validTagsInput
        .replace(' data-stimeo--tags-input-target="label"', "")
        .replace(' data-stimeo--tags-input-target="remove"', "");
      const missing = checkSource(incomplete, manifest).filter(
        (diagnostic) => diagnostic.code === "missing-conditional-target",
      );

      expect(missing).toHaveLength(1);
      expect(missing[0]?.message).toContain('"label"');
      expect(missing[0]?.message).toContain('"remove"');
    });

    it("flags tags-input template parts declared outside the template", () => {
      // Every part exists, so a presence check passes — but a clone carries only
      // what the template contains, so this markup builds no chip at runtime.
      const outside = `
        <div data-controller="stimeo--tags-input">
          <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
          <input aria-label="Add tag" data-stimeo--tags-input-target="input"
                 data-action="keydown->stimeo--tags-input#onKeydown">
          <template data-stimeo--tags-input-target="tagTemplate"></template>
          <div hidden data-stimeo--tags-input-target="tag">
            <span data-stimeo--tags-input-target="label"></span>
            <button type="button" aria-label="Remove {label}"
                    data-stimeo--tags-input-target="remove">×</button>
          </div>
        </div>`;
      const missing = checkSource(outside, manifest).filter(
        (diagnostic) => diagnostic.code === "missing-conditional-target",
      );

      expect(missing).toHaveLength(1);
      expect(missing[0]?.message).toContain('inside its "tagTemplate"');
      expect(missing[0]?.message).toContain('"tag"');
    });

    it("flags multi-select template parts declared outside the template", () => {
      const outside = `
        <div data-controller="stimeo--multi-select">
          <ul role="list" aria-label="Selected" data-stimeo--multi-select-target="tags"></ul>
          <input type="text" role="combobox" aria-expanded="false" aria-label="Fruit"
                 data-stimeo--multi-select-target="input">
          <ul role="listbox" aria-multiselectable="true" aria-label="Fruit" hidden
              data-stimeo--multi-select-target="list"></ul>
          <template data-stimeo--multi-select-target="tagTemplate"></template>
          <div hidden data-stimeo--multi-select-target="tag">
            <span data-stimeo--multi-select-target="label"></span>
            <button type="button" aria-label="Remove {label}"
                    data-stimeo--multi-select-target="remove">×</button>
          </div>
        </div>`;
      const missing = checkSource(outside, manifest).filter(
        (diagnostic) => diagnostic.code === "missing-conditional-target",
      );

      expect(missing).toHaveLength(1);
      expect(missing[0]?.message).toContain('inside its "tagTemplate"');
    });

    it("accepts a stimeo--time-picker without its optional field target", () => {
      const codeList = codes(`
        <div data-controller="stimeo--time-picker" role="group" aria-label="Time">
          <span role="spinbutton" aria-label="Hours" tabindex="0"
                data-segment="hour" data-stimeo--time-picker-target="segment"
                data-action="keydown->stimeo--time-picker#onKeydown"></span>
        </div>`);

      expect(codeList).not.toContain("missing-required-target");
    });

    it("still requires a stimeo--time-picker segment when its optional field is present", () => {
      const codeList = codes(`
        <div data-controller="stimeo--time-picker" role="group" aria-label="Time">
          <input type="hidden" data-stimeo--time-picker-target="field">
        </div>`);

      expect(codeList).toContain("missing-required-target");
    });

    /** Reports incomplete opt-in target sets before the page runs. */
    describe("conditional targets", () => {
      const trail = (extra: string) => `
        <nav data-controller="stimeo--breadcrumb">
          <ol data-stimeo--breadcrumb-target="list">
            <li><a href="/">Home</a></li>
            ${extra}
            <li id="bc-a" data-stimeo--breadcrumb-target="collapsible"><a href="/a">A</a></li>
            <li><a href="/a/b" aria-current="page">B</a></li>
          </ol>
        </nav>`;

      // multi-select keeps the selection on the options, so a field that renders
      // no chips is a configuration rather than a mistake. Declaring the
      // template is the signal that the parts are now mandatory.
      const multiSelect = (template: string) => `
        <div data-controller="stimeo--multi-select">
          <input role="combobox" aria-autocomplete="list" autocomplete="off"
                 data-stimeo--multi-select-target="input">
          <ul role="listbox" aria-label="Options" aria-multiselectable="true"
              data-stimeo--multi-select-target="list"></ul>
          <ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
          ${template}
        </div>`;

      it("accepts a multi-select that renders no chips at all", () => {
        expect(codes(multiSelect(""))).toEqual([]);
      });

      it("requires the chip parts once a tagTemplate is declared", () => {
        const found = checkSource(
          multiSelect(`<template data-stimeo--multi-select-target="tagTemplate">
            <li data-stimeo--multi-select-target="tag"></li>
          </template>`),
          manifest,
        ).filter((d) => d.code === "missing-conditional-target");

        expect(found).toHaveLength(1);
        expect(found[0]?.message).toContain('"label"');
        expect(found[0]?.message).toContain('"remove"');
        expect(found[0]?.message).not.toContain('"tag"');
      });

      it("requires the disclosure once an item is marked collapsible", () => {
        const found = checkSource(trail(""), manifest).filter(
          (d) => d.code === "missing-conditional-target",
        );
        expect(found).toHaveLength(1);
        expect(found[0]?.message).toContain('"ellipsis"');
        expect(found[0]?.message).toContain('"trigger"');
        // Literal markup can be acted on, so the rule's own fix is the suggestion.
        expect(found[0]?.severity).toBe("error");
        expect(found[0]?.suggestion).toContain('an "ellipsis" item and a "trigger" button');
      });

      it("hands an unresolved scope the runtime hint instead of the rule's fix", () => {
        // A non-literal data: hash can carry the missing halves, so naming the
        // exact markup to add would be a guess. The severity drops with it.
        const source = `
          <nav data-controller="stimeo--breadcrumb">
            <ol data-stimeo--breadcrumb-target="list">
              <li id="bc-a" data-stimeo--breadcrumb-target="collapsible"><a href="/a">A</a></li>
              <%= tag.li data: crumb_attrs %>
            </ol>
          </nav>`;
        const found = checkSource(source, manifest).find(
          (d) => d.code === "missing-conditional-target",
        );

        expect(found?.severity).toBe("warning");
        expect(found?.suggestion).toContain("may exist at runtime");
        expect(found?.suggestion).not.toContain('an "ellipsis" item');
      });

      it("names only the half that is missing", () => {
        const found = checkSource(
          trail('<li data-stimeo--breadcrumb-target="ellipsis"></li>'),
          manifest,
        ).filter((d) => d.code === "missing-conditional-target");
        expect(found).toHaveLength(1);
        expect(found[0]?.message).toContain('"trigger"');
        expect(found[0]?.message).not.toContain('"ellipsis"');
      });

      it("says nothing once the set is complete", () => {
        const complete = trail(
          '<li data-stimeo--breadcrumb-target="ellipsis"><button data-stimeo--breadcrumb-target="trigger">…</button></li>',
        );
        expect(codes(complete)).not.toContain("missing-conditional-target");
      });

      it("says nothing about a plain trail that opts out entirely", () => {
        // The whole point: `collapsible` is optional, and a trail without it is
        // the common spelling. Making the disclosure unconditionally required
        // would reject this.
        const plain = `
          <nav data-controller="stimeo--breadcrumb">
            <ol data-stimeo--breadcrumb-target="list">
              <li><a href="/">Home</a></li>
              <li><a href="/a" aria-current="page">A</a></li>
            </ol>
          </nav>`;
        expect(codes(plain)).toEqual([]);
      });

      it("holds in both directions when the rule is declared both ways", () => {
        // file-dropzone needs the template *and* the list: either one alone
        // renders nothing.
        const dropzone = (target: string) => `
          <div data-controller="stimeo--file-dropzone">
            <input type="file" data-stimeo--file-dropzone-target="input">
            <button data-stimeo--file-dropzone-target="trigger">Choose</button>
            <div data-stimeo--file-dropzone-target="${target}"></div>
          </div>`;
        const messages = (target: string) =>
          checkSource(dropzone(target), manifest)
            .filter((d) => d.code === "missing-conditional-target")
            .map((d) => d.message);
        expect(messages("itemTemplate").some((m) => m.includes('"list"'))).toBe(true);
        expect(messages("list").some((m) => m.includes('"itemTemplate"'))).toBe(true);
      });

      it("requires the file-dropzone item parts to live inside the template", () => {
        const dropzone = (template: string) => `
          <div data-controller="stimeo--file-dropzone">
            <input type="file" data-stimeo--file-dropzone-target="input">
            <button data-stimeo--file-dropzone-target="trigger">Choose</button>
            <ul data-stimeo--file-dropzone-target="list"></ul>
            ${template}
          </div>`;
        const complete = `
            <template data-stimeo--file-dropzone-target="itemTemplate">
              <li data-stimeo--file-dropzone-target="item">
                <span data-stimeo--file-dropzone-target="name"></span>
                <button data-stimeo--file-dropzone-target="remove" aria-label="Remove {name}">x</button>
              </li>
            </template>`;
        const outside = `
            <template data-stimeo--file-dropzone-target="itemTemplate">
              <li data-stimeo--file-dropzone-target="item"></li>
            </template>
            <span data-stimeo--file-dropzone-target="name"></span>
            <button data-stimeo--file-dropzone-target="remove" aria-label="Remove {name}">x</button>`;

        expect(codes(dropzone(complete))).toEqual([]);
        const stranded = checkSource(dropzone(outside), manifest).filter(
          (d) => d.code === "missing-conditional-target",
        );
        expect(stranded[0]?.message).toContain('"name"');
      });

      it("requires both halves of a submit-once structured label", () => {
        const submitOnce = (part: string) => `
          <form data-controller="stimeo--submit-once">
            <button type="submit">
              <span data-stimeo--submit-once-target="${part}">Label</span>
            </button>
          </form>`;
        const withIdle = checkSource(submitOnce("idle"), manifest).filter(
          (d) => d.code === "missing-conditional-target",
        );
        const withBusy = checkSource(submitOnce("busy"), manifest).filter(
          (d) => d.code === "missing-conditional-target",
        );

        expect(withIdle[0]?.message).toContain('"busy"');
        expect(withBusy[0]?.message).toContain('"idle"');
        expect(
          codes(`
            <form data-controller="stimeo--submit-once">
              <button type="submit">
                <span data-stimeo--submit-once-target="idle">Send</span>
                <span data-stimeo--submit-once-target="busy" hidden>Sending</span>
              </button>
            </form>`),
        ).not.toContain("missing-conditional-target");
      });

      it("still judges a submit control beside one whose pair is complete", () => {
        // The swap is resolved per button, so a complete pair in one says nothing
        // about the button next to it.
        const diagnostics = checkSource(
          `
            <form data-controller="stimeo--submit-once">
              <button type="submit">
                <span data-stimeo--submit-once-target="idle">Send</span>
                <span data-stimeo--submit-once-target="busy" hidden>Sending</span>
              </button>
              <button type="submit">
                <span data-stimeo--submit-once-target="idle">Save</span>
              </button>
            </form>`,
          manifest,
        );

        expect(diagnostics.map((d) => d.code)).toContain("missing-conditional-target");
      });

      it("still judges a readable submit control when another one is generated", () => {
        // One half sits under a helper, so its own control cannot be read. That says
        // nothing about the control beside it, whose pair is plainly incomplete.
        const source = `
            <form data-controller="stimeo--submit-once">
              <button type="submit">
                <%= tag.span data: { wrapper: true } do %>
                  <span data-stimeo--submit-once-target="idle">Send</span>
                <% end %>
              </button>
              <button type="submit">
                <span data-stimeo--submit-once-target="idle">Save</span>
              </button>
            </form>`;
        const diagnostics = checkSource(source, manifest).filter(
          (d) => d.code === "missing-conditional-target",
        );

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]).toMatchObject({
          severity: "error",
          message:
            '"stimeo--submit-once" requires "busy" in the same submit control as its "idle".',
          line: 2,
          column: 13,
        });
        const repaired = source.replace(
          ">Save</span>",
          `>Save</span><span data-stimeo--submit-once-target="busy" hidden>Saving</span>`,
        );
        expect(codes(repaired)).not.toContain("missing-conditional-target");
      });

      it("rejects a submit-once label pair split across two submit buttons", () => {
        const diagnostics = checkSource(
          `
            <form data-controller="stimeo--submit-once">
              <button type="submit">
                <span data-stimeo--submit-once-target="idle">Send</span>
              </button>
              <button type="submit">
                <span data-stimeo--submit-once-target="busy" hidden>Sending</span>
              </button>
            </form>`,
          manifest,
        ).filter((d) => d.code === "missing-conditional-target");

        expect(diagnostics).toHaveLength(2);
        expect(diagnostics[0]?.message).toContain("in the same submit control");
      });

      it("accepts one pair per submit button when a form has several", () => {
        expect(
          codes(`
            <form data-controller="stimeo--submit-once">
              <button type="submit">
                <span data-stimeo--submit-once-target="idle">Send</span>
                <span data-stimeo--submit-once-target="busy" hidden>Sending</span>
              </button>
              <button type="submit">
                <span data-stimeo--submit-once-target="idle">Draft</span>
                <span data-stimeo--submit-once-target="busy" hidden>Saving</span>
              </button>
            </form>`),
        ).not.toContain("missing-conditional-target");
      });

      it("leaves a pair alone when a helper generates the host it would sit in", () => {
        expect(
          codes(`
            <form data-controller="stimeo--submit-once">
              <%= button_tag do %>
                <span data-stimeo--submit-once-target="idle">Send</span>
                <span data-stimeo--submit-once-target="busy" hidden>Sending</span>
              <% end %>
            </form>`),
        ).not.toContain("missing-conditional-target");
      });

      it("leaves a pair alone when a helper block sits between a half and its button", () => {
        // The walk up to the submit control stops at a helper-generated ancestor:
        // what that helper emits is not in the template, so whether the half ends
        // up inside the button above it cannot be read here. Pairing the two
        // halves by the buttons that happen to be literal would report a split
        // that may not exist.
        expect(
          codes(`
            <form data-controller="stimeo--submit-once">
              <button type="submit">
                <%= tag.span data: { wrapper: true } do %>
                  <span data-stimeo--submit-once-target="idle">Send</span>
                <% end %>
              </button>
              <button type="submit">
                <span data-stimeo--submit-once-target="busy" hidden>Sending</span>
              </button>
            </form>`),
        ).not.toContain("missing-conditional-target");
      });

      it("reports a missing pair when busy is outside the submit control containing idle", () => {
        // The busy target outside the button cannot complete the idle/busy pair
        // inside that submit control.
        expect(
          codes(`
            <form data-controller="stimeo--submit-once">
              <button type="submit">
                <span data-stimeo--submit-once-target="idle">Send</span>
              </button>
              <span data-stimeo--submit-once-target="busy" hidden>Sending</span>
            </form>`),
        ).toContain("missing-conditional-target");
      });
    });

    describe("action completion", () => {
      it("warns when a submit-driven start has nothing that closes it", () => {
        const diagnostics = checkSource(
          `
            <form data-controller="stimeo--submit-once"
                  data-action="submit->stimeo--submit-once#start">
              <button type="submit">Send</button>
            </form>`,
          manifest,
        ).filter((d) => d.code === "missing-action-completion");

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.severity).toBe("warning");
      });

      it("accepts finish, cancel, or a non-zero timeout as the exit", () => {
        const wired = (extra: string) => `
          <form data-controller="stimeo--submit-once" ${extra}>
            <button type="submit">Send</button>
          </form>`;
        const withFinish = wired(
          'data-action="submit->stimeo--submit-once#start done->stimeo--submit-once#finish"',
        );
        const withCancel = wired(
          'data-action="submit->stimeo--submit-once#start stop->stimeo--submit-once#cancel"',
        );
        const withTimeout = wired(
          'data-action="submit->stimeo--submit-once#start" data-stimeo--submit-once-timeout-value="5000"',
        );

        for (const source of [withFinish, withCancel, withTimeout]) {
          expect(codes(source)).not.toContain("missing-action-completion");
        }
      });

      it("still warns when the timeout escape is explicitly zero", () => {
        expect(
          codes(`
            <form data-controller="stimeo--submit-once"
                  data-action="submit->stimeo--submit-once#start"
                  data-stimeo--submit-once-timeout-value="0">
              <button type="submit">Send</button>
            </form>`),
        ).toContain("missing-action-completion");
      });

      it("stays silent for a Turbo form that wires no start action", () => {
        expect(
          codes(`
            <form data-controller="stimeo--submit-once">
              <button type="submit">Send</button>
            </form>`),
        ).not.toContain("missing-action-completion");
      });
    });

    // A dialog has no Value that opens it, so markup in which nothing runs `open`
    // shows a button that does nothing.
    describe("an action nothing wires", () => {
      const DIALOGS = [
        ["stimeo--dialog", "dialog", "close"],
        ["stimeo--alert-dialog", "alertdialog", "cancel"],
      ] as const;

      /** A complete dialog scope; `outside` stands beside the dialog and `inside` in it. */
      const dialog = (
        [identifier, role]: readonly [string, string, string],
        { scope = "", outside = "", inside = "", own = "" } = {},
      ) => `<div data-controller="${identifier}" ${scope}>
          ${outside}
          <div role="${role}" aria-modal="true" aria-label="Terms" hidden
               data-${identifier}-target="dialog" ${own}>${inside}</div>
        </div>`;
      const unwired = (source: string, against: Manifest = manifest) =>
        checkSource(source, against).filter((d) => d.code === "unwired-action");

      it.each(DIALOGS)("warns when no element of %s runs open", (...kind) => {
        const [identifier, , closes] = kind;
        const expected = [
          expect.objectContaining({
            code: "unwired-action",
            severity: "warning",
            line: 1,
            column: 1,
            message: `Nothing in this scope wires "open" of "${identifier}".`,
            suggestion: `Wire it to a button (data-action="click->${identifier}#open") or to an event on the scope element (data-action="cart:added@window->${identifier}#open"). When only a script opens the dialog, add data-stimeo-ignore="unwired-action" to the scope element.`,
          }),
        ];

        expect(checkSource(dialog(kind), manifest)).toEqual(expected);
        // Declaring the trigger names where focus returns; it opens nothing.
        expect(
          checkSource(
            dialog(kind, {
              outside: `<button type="button" data-${identifier}-target="trigger">Open</button>`,
              inside: `<button type="button" data-action="click->${identifier}#${closes}">Close</button>`,
            }),
            manifest,
          ),
        ).toEqual(expected);
      });

      it.each(DIALOGS)("asks for no trigger where something else opens %s", (...kind) => {
        const [identifier] = kind;
        for (const source of [
          dialog(kind, { scope: `data-action="cart:added@window->${identifier}#open"` }),
          dialog(kind, { own: `data-action="cart:added@window->${identifier}#open"` }),
          dialog(kind, {
            outside: `<button type="button" data-action="click->${identifier}#open">Open</button>`,
          }),
          dialog(kind, {
            outside: `<%= button_tag "Open", data: { action: "click->${identifier}#open" } %>`,
          }),
          dialog(kind, {
            outside: `<button type="button" data-action="<%= track %> click->${identifier}#open">Open</button>`,
          }),
          // The way a Rails helper writes the arrow into the page.
          dialog(kind, {
            outside: `<button type="button" data-action="click-&gt;${identifier}#open">Open</button>`,
          }),
        ]) {
          expect(checkSource(source, manifest), source).toEqual([]);
        }
      });

      it("judges each scope on the wiring it owns", () => {
        const kind = DIALOGS[0];
        const opener = `<button type="button" data-action="click->stimeo--dialog#open">Open</button>`;
        const nested = `${opener}\n${dialog(kind)}`;

        // The nested scope is on the third line, and the button belongs to the outer one.
        expect(unwired(dialog(kind, { outside: nested })).map((d) => d.line)).toEqual([3]);
        // The other way round, the inner button opens the inner dialog alone.
        expect(
          unwired(dialog(kind, { outside: dialog(kind, { outside: opener }) })).map((d) => d.line),
        ).toEqual([1]);
        // Outside every scope the button opens nothing.
        expect(unwired(`${opener}${dialog(kind)}`)).toHaveLength(1);
      });

      it.each([
        ["a generated action", `<button type="button" data-action="<%= opener %>">Open</button>`],
        ["a helper with a computed data option", `<%= button_tag "Open", data: opener %>`],
        [
          "attributes a tag is given at runtime",
          `<button type="button" <%= opener %>>Open</button>`,
        ],
        [
          "attributes a helper writes into a tag",
          `<button <%= tag.attributes(data: { action: "click->stimeo--dialog#open" }) %>>Open</button>`,
        ],
        ["a partial", `<%= render "opener" %>`],
        ["a yield", `<p><%= yield %></p>`],
        ["a helper that names no data option", `<%= button_tag "Open", opener %>`],
        ["a variable", `<%= opener %>`],
        ["a raw output", `<%== opener %>`],
        ["a block helper", `<%= opener do %>Open<% end %>`],
        [
          "a partial inside a rendered container",
          `<%= tag.div data: { x: 1 } do %><%= render "a" %><% end %>`,
        ],
        [
          "a string of attributes",
          `<button type="button" <%= 'data-action="click->stimeo--dialog#open"'.html_safe %>>Open</button>`,
        ],
        [
          "a string of attributes with a modifier",
          `<button type="button" <%= "data-action=click->stimeo--dialog#open" if admin? %>>Open</button>`,
        ],
        ["a partial given a data option", `<%= render "opener", data: { testid: "x" } %>`],
        [
          "a component given a data option",
          `<%= render ButtonComponent.new(label: "Open", data: { testid: "x" }) %>`,
        ],
        ["a yield given a data option", `<%= yield :opener, data: { testid: "x" } %>`],
        ["a partial a helper wraps", `<%= tag.p render("opener"), data: { testid: "x" } %>`],
        ["a translation that holds markup", `<p><%= t(".intro_html") %></p>`],
        ["a string written unescaped", `<%== "<button>Open</button>" %>`],
        ["a frame that fetches its content", `<turbo-frame id="a" src="/opener"></turbo-frame>`],
        [
          "a frame with a generated address",
          `<p><turbo-frame id="a" src="<%= opener_path %>"></turbo-frame></p>`,
        ],
        [
          "a rendered frame that fetches its content",
          `<%= turbo_frame_tag "a", src: opener_path, data: { testid: "x" } %>`,
        ],
        [
          "a frame that fetches its content on sight",
          `<turbo-frame id="a" data-controller="stimeo--lazy-frame"
                        data-stimeo--lazy-frame-url-value="/opener"></turbo-frame>`,
        ],
        [
          "a rendered frame that fetches its content on sight",
          `<%= turbo_frame_tag "a", data: { controller: "stimeo--lazy-frame",
                                             "stimeo--lazy-frame-url-value": opener_path } %>`,
        ],
      ])("stays silent when %s may hold the wiring", (_, outside) => {
        expect(unwired(dialog(DIALOGS[0], { outside }))).toEqual([]);
      });

      it("stays silent when the scope or dialog element's own attributes are unread", () => {
        const [identifier] = DIALOGS[0];
        for (const source of [
          dialog(DIALOGS[0], { scope: "<%= attrs %>" }),
          dialog(DIALOGS[0], { scope: 'data-action="<%= wiring %>"' }),
          dialog(DIALOGS[0], { own: "<%= attrs %>" }),
          dialog(DIALOGS[0], { own: 'data-action="<%= wiring %>"' }),
          `<%= tag.div data: { controller: "${identifier}", **wiring } do %>
             <div role="dialog" aria-modal="true" aria-label="Terms" hidden
                  data-${identifier}-target="dialog"></div>
           <% end %>`,
        ]) {
          expect(unwired(source), source).toEqual([]);
        }
      });

      it.each([
        ["text the page translates", `<p><%= t(".intro") %></p>`],
        ["text with a modifier", `<p><%= t ".intro" if intro %></p>`],
        ["a string", `<p><%= "Total: #{total}" %></p>`],
        [
          "a formatted value",
          `<p><%= l(due, format: :short) %> <%= number_to_currency(total) %></p>`,
        ],
        [
          "a counted or relative phrase",
          `<p><%= pluralize(n, "day") %> <%= time_ago_in_words(at) %></p>`,
        ],
        ["a tag that renders nothing", `<% if open %><p>Hi</p><% end %><%# render "opener" %>`],
        ["a generated value of another attribute", `<p class="<%= tone %>" id=<%= id %>>Hi</p>`],
        ["a string among the attributes", `<p <%= "hidden" if closed %>>Hi</p>`],
        ["a helper with a data option", `<%= link_to "Render", path, data: { turbo: false } %>`],
        ["a frame that holds what the file shows", `<turbo-frame id="a"><p>Hi</p></turbo-frame>`],
        [
          "a rendered frame that holds what the file shows",
          `<%= turbo_frame_tag "a", data: { testid: "x" } %>`,
        ],
        ["an image", `<img src="/a.png" alt="">`],
        ["a partial in a comment", `<!-- <%= render "opener" %> -->`],
        ["output in a script", `<script>var a = <%= render "opener" %></script>`],
      ])("still warns beside %s", (_, outside) => {
        expect(unwired(dialog(DIALOGS[0], { outside }))).toHaveLength(1);
      });

      it.each([
        ["a form", `<%= form_with model: @card do |f| %><%= f.text_field :name %><% end %>`],
        ["a partial", `<div><%= render "body" %></div>`],
        ["a partial given a data option", `<%= render "body", data: { testid: "x" } %>`],
        ["a frame that fetches its content", `<turbo-frame id="a" src="/body"></turbo-frame>`],
        ["a helper with a computed data option", `<%= f.text_field :name, data: field %>`],
        ["a generated action", `<button type="button" data-action="<%= close %>">Close</button>`],
        ["attributes given at runtime", `<button type="button" <%= attrs %>>Close</button>`],
      ])(
        "still warns when %s stands inside the dialog, which nobody can reach yet",
        (_, inside) => {
          expect(unwired(dialog(DIALOGS[0], { inside }))).toHaveLength(1);
        },
      );

      it("is not hidden by unread markup that another scope or no scope owns", () => {
        expect(unwired(`<%= render "header" %>${dialog(DIALOGS[0])}`)).toHaveLength(1);
        const wiredNested = dialog(DIALOGS[0], {
          outside: `<button type="button" data-action="click->stimeo--dialog#open">Open</button>
                    <%= render "more" %>`,
        });
        expect(unwired(dialog(DIALOGS[0], { outside: wiredNested }))).toHaveLength(1);
      });

      it("can be ignored where a script opens the dialog", () => {
        expect(
          unwired(dialog(DIALOGS[0], { scope: 'data-stimeo-ignore="unwired-action"' })),
        ).toEqual([]);
      });

      it("skips a manifest that carries no such rules", () => {
        const { expectedActions: _omitted, ...entry } = manifest.controllers[
          "stimeo--dialog"
        ] as Manifest["controllers"][string];
        const older = {
          ...manifest,
          controllers: { ...manifest.controllers, "stimeo--dialog": entry },
        };
        expect(unwired(dialog(DIALOGS[0]))).toHaveLength(1);
        expect(unwired(dialog(DIALOGS[0]), older)).toEqual([]);
      });
    });

    // A press inside a notice is not activity, so a button there leaves the notice
    // standing unless something in the scope answers it.
    describe("a notice whose button answers nothing", () => {
      /** An idle scope whose `target` notice holds `held`; `outside` stands beside it. */
      const idle = (held: string, { target = "prompt", scope = "", outside = "", own = "" } = {}) =>
        `<div data-controller="stimeo--idle" ${scope}>
          <div data-stimeo--idle-target="${target}" hidden ${own}>${held}</div>
          ${outside}
        </div>`;
      const STAY = `<button type="button" data-action="click->session#keep">Stay</button>`;
      const unwired = (source: string) =>
        checkSource(source, manifest).filter((d) => d.code === "unwired-action");

      it.each(["prompt", "idle"])("warns at the first button of the %s notice", (target) => {
        const source = idle(`\n<p>Soon.</p>\n  ${STAY}\n${STAY}`, { target });

        expect(checkSource(source, manifest)).toEqual([
          expect.objectContaining({
            code: "unwired-action",
            severity: "warning",
            line: 4,
            column: 3,
            message: `The "${target}" target of "stimeo--idle" holds a button, and nothing in this scope wires "resume".`,
            suggestion:
              'A press inside the notice is not activity, so it leaves the notice standing. Wire the button that answers it (data-action="click->stimeo--idle#resume"). When the button does something else, add data-stimeo-ignore="unwired-action" to it.',
          }),
        ]);
      });

      it.each([
        ["a button", `<button type="button">Stay</button>`],
        ["a button whose type is in capitals", `<form><button type="BUTTON">Stay</button></form>`],
        ["a reset button in a form", `<form><button type="reset">Stay</button></form>`],
        ["a button without a type outside a form", `<button>Stay</button>`],
        ["a button of an unknown type outside a form", `<button type="x">Stay</button>`],
        ["an input button", `<input type="button" value="Stay">`],
        ["a reset input", `<input type="reset" value="Stay">`],
        ["a submit input outside a form", `<input type="submit" value="Stay">`],
        ["an image input outside a form", `<input type="image" alt="Stay" src="a.png">`],
        ["an element with the button role", `<div role="button" tabindex="0">Stay</div>`],
        ["a link without a destination", `<a role="button" tabindex="0">Stay</a>`],
        ["a button deeper in the notice", `<p><span>${STAY}</span></p>`],
        [
          "a button the page fills in",
          `<button type="button" id="<%= id %>"><%= t(".stay") %></button>`,
        ],
      ])("counts %s", (_, held) => {
        expect(unwired(idle(held))).toHaveLength(1);
      });

      it.each([
        ["no control", `<p>Soon.</p>`],
        ["a link", `<a href="/session">Sign in</a>`],
        ["a link with the button role", `<a href="/session" role="button">Sign in</a>`],
        ["a text field", `<input type="text" aria-label="Name"><input aria-label="Name">`],
        ["a checkbox", `<input type="checkbox" aria-label="Later">`],
        ["a submit button in a form", `<form action="/s"><p><button>Sign in</button></p></form>`],
        ["a submit input in a form", `<form action="/s"><input type="submit"></form>`],
        ["a submit button that names its form", `<button form="sign-in">Sign in</button>`],
        ["an element whose role is generated", `<div role="<%= role %>">Stay</div>`],
        ["a button whose type is generated", `<button type="<%= type %>">Stay</button>`],
        ["another role", `<div role="status">Stay</div>`],
      ])("does not count %s", (_, held) => {
        expect(unwired(idle(held))).toEqual([]);
      });

      it("counts a notice that is a button itself", () => {
        expect(
          unwired(
            `<div data-controller="stimeo--idle"><button type="button" data-stimeo--idle-target="prompt" hidden>Tap to go on</button></div>`,
          ),
        ).toHaveLength(1);
      });

      it("does not tell a submit button from another where the form may be out of sight", () => {
        const button = `<button>Sign in</button>`;
        for (const around of [
          `<%= form_with url: "/s" do %>${idle(button)}<% end %>`,
          `<%= form_with url: "/s", data: { turbo: false } do %>${idle(button)}<% end %>`,
        ]) {
          expect(unwired(around), around).toEqual([]);
          // A button that never submits is one wherever it stands.
          expect(unwired(around.replace("<button>", `<button type="button">`))).toHaveLength(1);
        }
      });

      it("looks only at the notices of its own scope", () => {
        // Outside the notices a button is the page's own.
        expect(unwired(idle(`<p>Soon.</p>`, { outside: STAY }))).toEqual([]);
        expect(unwired(idle(`<p>Soon.</p>`, { target: "fallback", outside: STAY }))).toEqual([]);
        // A button in a nested scope answers to that scope.
        const inner = `<div data-controller="stimeo--idle">${STAY}</div>`;
        expect(unwired(idle(inner))).toEqual([]);
      });

      it("accepts resume wherever the scope wires it", () => {
        const resume = "stimeo--idle#resume";
        for (const source of [
          idle(`<button type="button" data-action="click->${resume}">Stay</button>`),
          idle(STAY, { scope: `data-action="stimeo--alert-dialog:cancel->${resume}"` }),
          idle(STAY, { own: `data-action="click->${resume}"` }),
          idle(STAY, {
            outside: `<button type="button" data-action="click->${resume}">x</button>`,
          }),
        ]) {
          expect(checkSource(source, manifest), source).toEqual([]);
        }
        // An outer scope's own wiring answers the outer notice alone.
        const nested = idle(STAY);
        expect(
          unwired(
            `<div data-controller="stimeo--idle"><button type="button" data-action="click->${resume}">x</button>\n${nested}</div>`,
          ),
        ).toHaveLength(1);
      });

      it.each([
        ["a generated action", `<button type="button" data-action="<%= stay %>">Stay</button>`],
        ["attributes given at runtime", `<button type="button" <%= stay %>>Stay</button>`],
        ["a helper with a computed data option", `${STAY}<%= button_tag "x", data: stay %>`],
        ["a partial", `${STAY}<%= render "answer" %>`],
        ["a partial deeper in the notice", `${STAY}<p><%= render "answer" %></p>`],
        ["a partial given a data option", `${STAY}<%= render "answer", data: { testid: "x" } %>`],
        ["a frame that fetches its content", `${STAY}<turbo-frame id="a" src="/a"></turbo-frame>`],
      ])("stays silent when %s in the notice may hold the wiring", (_, held) => {
        expect(unwired(idle(held))).toEqual([]);
      });

      it("stays silent when attributes elsewhere in the scope may hold the wiring", () => {
        for (const source of [
          idle(STAY, { scope: "<%= attrs %>" }),
          idle(STAY, { scope: 'data-action="<%= wiring %>"' }),
          idle(STAY, { outside: `<p data-action="<%= wiring %>">x</p>` }),
          idle(STAY, { outside: `<%= tag.p data: wiring %>` }),
        ]) {
          expect(unwired(source), source).toEqual([]);
        }
      });

      it("still warns beside a page the layout yields", () => {
        // On `<body>` the scope holds every view, and none of them is the notice.
        expect(
          unwired(idle(STAY, { outside: `<%= render "header" %><main><%= yield %></main>` })),
        ).toHaveLength(1);
        expect(
          unwired(idle(STAY, { outside: `<turbo-frame id="a" src="/a"></turbo-frame>` })),
        ).toHaveLength(1);
      });

      it("moves on to the next button when the first is ignored", () => {
        const signOut = `<button type="button" data-stimeo-ignore="unwired-action">Sign out</button>`;
        expect(unwired(idle(signOut))).toEqual([]);
        expect(unwired(idle(`${signOut}\n${STAY}`)).map((d) => d.line)).toEqual([3]);
      });
    });

    describe("required actions", () => {
      const separator = (attributes: string, content = "") => `
        <div data-controller="stimeo--separator" ${attributes}>${content}</div>`;

      it("requires the root keydown action for a literal focusable Separator", () => {
        const diagnostic = checkSource(
          separator('data-stimeo--separator-focusable-value="true" aria-controls="pane"'),
          manifest,
        ).find((candidate) => candidate.code === "missing-required-action");

        expect(diagnostic).toMatchObject({
          severity: "error",
          suggestion:
            'Add data-action="keydown->stimeo--separator#onKeydown" to the separator element.',
        });
        // A rule that names no target speaks about the scope element itself.
        expect(diagnostic?.message).toContain('The scope element of "stimeo--separator"');
      });

      it("accepts the required action only on the configured element and event", () => {
        const valid = separator(
          'data-stimeo--separator-focusable-value="true" aria-controls="pane" ' +
            'data-action="keydown->stimeo--separator#onKeydown"',
        );
        const alsoWiredOnChild = separator(
          'data-stimeo--separator-focusable-value="true" aria-controls="pane" ' +
            'data-action="keydown->stimeo--separator#onKeydown"',
          '<span data-action="keydown->stimeo--separator#onKeydown"></span>',
        );
        const wrongEvent = separator(
          'data-stimeo--separator-focusable-value="true" aria-controls="pane" ' +
            'data-action="click->stimeo--separator#onKeydown"',
        );
        const wrongElement = separator(
          'data-stimeo--separator-focusable-value="true" aria-controls="pane"',
          '<span data-action="keydown->stimeo--separator#onKeydown"></span>',
        );

        expect(codes(valid)).not.toContain("missing-required-action");
        expect(codes(alsoWiredOnChild)).not.toContain("missing-required-action");
        expect(codes(wrongEvent)).toContain("missing-required-action");
        expect(codes(wrongElement)).toContain("missing-required-action");
      });

      it("does not guess when focusability or action wiring is generated", () => {
        expect(
          codes(
            separator(
              'data-stimeo--separator-focusable-value="<%= focusable %>" aria-controls="pane"',
            ),
          ),
        ).not.toContain("missing-required-action");
        expect(
          codes(
            separator(
              'data-stimeo--separator-focusable-value="true" aria-controls="pane" ' +
                'data-action="<%= action %>"',
            ),
          ),
        ).not.toContain("missing-required-action");
      });

      it("leaves an action undecided on a tag whose attributes are generated", () => {
        const focusable = (attributes: string) =>
          codes(
            separator(
              `data-stimeo--separator-focusable-value="true" aria-controls="pane" ${attributes}`,
            ),
          );
        expect(focusable("<%= attrs %>")).not.toContain("missing-required-action");
        expect(focusable('<%= "hidden" if closed %>')).toContain("missing-required-action");
        // A helper that splats a hash may be handed the action in it.
        const helper = (options: string) =>
          codes(
            `<%= tag.div data: { controller: "stimeo--separator", ` +
              `"stimeo--separator-focusable-value": "true"${options} } %>`,
          );
        expect(helper("")).toContain("missing-required-action");
        expect(helper(", **attrs")).not.toContain("missing-required-action");
        // An action list that is written down is judged whatever stands beside it.
        expect(focusable('data-action="click->x#y" <%= attrs %>')).toContain(
          "missing-required-action",
        );
      });

      it("decodes the focusable condition exactly as Stimulus does", () => {
        expect(codes(separator('data-stimeo--separator-focusable-value="FALSE"'))).not.toContain(
          "missing-required-action",
        );
        expect(codes(separator('data-stimeo--separator-focusable-value=" false "'))).toContain(
          "missing-required-action",
        );
      });

      it("does not require key wiring from decorative Separators", () => {
        expect(codes(separator(""))).not.toContain("missing-required-action");
        expect(codes(separator('data-stimeo--separator-focusable-value="false"'))).not.toContain(
          "missing-required-action",
        );
      });
    });

    it("flags a target with no enclosing controller", () => {
      expect(codes(`<button data-stimeo--menu-target="trigger"></button>`)).toContain(
        "orphan-target",
      );
    });

    describe("fragment declarations (data-stimeo-fragment)", () => {
      it("suppresses orphan-target inside a declared fragment of that controller", () => {
        // A server-rendered fragment (a Turbo Stream, or the next page of a
        // paginated list) is appended inside its controller at runtime, so its
        // own file has no data-controller.
        expect(
          codes(`
            <li data-stimeo-fragment="stimeo--menu">
              <button data-stimeo--menu-target="item"></button>
            </li>`),
        ).toEqual([]);
      });

      it("keeps orphan-target for targets of a controller the fragment does not declare", () => {
        expect(
          codes(`
            <li data-stimeo-fragment="stimeo--menu">
              <button data-stimeo--tabs-target="tab"></button>
            </li>`),
        ).toContain("orphan-target");
      });

      it("still spell-checks target names inside a declared fragment", () => {
        expect(
          codes(`
            <li data-stimeo-fragment="stimeo--menu">
              <button data-stimeo--menu-target="itemm"></button>
            </li>`),
        ).toContain("unknown-target");
      });

      it("flags an unknown controller in the declaration itself", () => {
        expect(codes(`<li data-stimeo-fragment="stimeo--menoo"></li>`)).toContain(
          "unknown-controller",
        );
      });

      it("flags an empty declaration", () => {
        expect(codes(`<li data-stimeo-fragment=""></li>`)).toContain("unknown-controller");
      });
    });

    it("resolves targets to the nearest ancestor controller scope", () => {
      // Inner menu is complete; outer menu lacks its own trigger/menu.
      const codeList = codes(`
        <div data-controller="stimeo--menu">
          <div data-controller="stimeo--menu">
            <button data-stimeo--menu-target="trigger"></button>
            <ul data-stimeo--menu-target="menu"></ul>
          </div>
        </div>`);
      // The outer scope is missing both required targets (they belong to the inner scope).
      expect(codeList.filter((c) => c === "missing-required-target")).toHaveLength(2);
    });

    it("does not double-report when an identifier is repeated in data-controller", () => {
      // A duplicated identifier still connects one Stimulus scope, so the missing
      // required targets must be reported once, not once per repetition.
      const codeList = codes(`<div data-controller="stimeo--menu stimeo--menu"></div>`);
      expect(codeList.filter((c) => c === "missing-required-target")).toHaveLength(2);
    });
  });

  describe("the severity, wording and reach each diagnostic settles on", () => {
    /** The bundled manifest with one controller's entry overridden by `patch`. */
    const patched = (
      identifier: string,
      patch: Partial<Manifest["controllers"][string]>,
    ): Manifest => {
      const entry = manifest.controllers[identifier];
      if (!entry) throw new Error(`Missing ${identifier} manifest`);
      return {
        ...manifest,
        controllers: { ...manifest.controllers, [identifier]: { ...entry, ...patch } },
      };
    };

    /** The single diagnostic of `code` the source produces; fails on none or several. */
    const only = (
      source: string,
      code: DiagnosticCode,
      against: Manifest = manifest,
    ): Diagnostic | undefined => {
      const found = checkSource(source, against).filter((d) => d.code === code);
      expect(found).toHaveLength(1);
      return found[0];
    };

    it("fails an orphan target with no possible host", () => {
      const orphan = only(`<div data-stimeo--menu-target="menu"></div>`, "orphan-target");
      expect(orphan).toMatchObject({
        severity: "error",
        message: 'Target "data-stimeo--menu-target" has no enclosing controller "stimeo--menu".',
      });
      expect(orphan?.suggestion).toBeUndefined();
    });

    it.each([
      {
        host: "an HTML ancestor with a computed data-controller",
        source: `<div data-controller="<%= kind %>">
  <span data-stimeo--menu-target="menu"></span>
</div>`,
      },
      {
        host: "a helper ancestor with a computed data option",
        source: `<%= tag.div data: host_attrs do %>
  <span data-stimeo--menu-target="menu"></span>
<% end %>`,
      },
      {
        host: "the target element with a computed data-controller",
        source: `<span
        data-stimeo--menu-target="menu" data-controller="<%= kind %>"></span>`,
      },
      {
        host: "an HTML ancestor with generated attributes",
        source: `<div class="field" <%= attrs %>>
  <span data-stimeo--menu-target="menu"></span>
</div>`,
      },
    ])("warns when a generated host may own a target ($host)", ({ source }) => {
      const unplaced = only(source, "orphan-target");
      expect(unplaced).toMatchObject({
        severity: "warning",
        line: 2,
        column: 9,
        message: 'Target "data-stimeo--menu-target" has no enclosing controller "stimeo--menu".',
        suggestion:
          "Generated attributes on the target element or an ancestor may declare the controller at runtime.",
      });
    });

    it.each([
      ["words that set no value", '<%= "hidden" if closed %>'],
      ["a written controller list", 'data-controller="x" <%= attrs %>'],
    ])("fails an orphan target below a tag with %s", (_label, attributes) => {
      const orphan = only(
        `<div ${attributes}><span data-stimeo--menu-target="menu"></span></div>`,
        "orphan-target",
      );
      expect(orphan?.severity).toBe("error");
    });

    it("lets generated attributes hide a target of the scope around them, not of their own", () => {
      const missing = (source: string) => only(source, "missing-required-target")?.severity;
      const field = 'data-controller="stimeo--form-field"';
      expect(missing(`<div ${field}><input <%= attrs %>></div>`)).toBe("warning");
      expect(missing(`<div ${field} <%= attrs %>><input></div>`)).toBe("error");
    });

    it.each([
      ["attributes", '<p data-stimeo--form-field-target="error" <%= attrs %>></p>', "error"],
      [
        "a data: hash",
        '<%= tag.p data: { "stimeo--form-field-target": "error" }, **attrs %>',
        "error",
      ],
      [
        "a data: hash that a later value may replace",
        '<%= tag.p data: { "stimeo--form-field-target": "error", **defaults } %>',
        "warning",
      ],
      [
        "attributes of another controller",
        '<p data-stimeo--menu-target="menu" <%= attrs %>></p>',
        "warning",
      ],
    ])("reads the one target an element declares, written as %s", (_label, element, severity) => {
      const missing = checkSource(
        `<div data-controller="stimeo--menu stimeo--form-field">${element}</div>`,
        manifest,
      ).find((d) => d.code === "missing-required-target" && d.message.includes("form-field"));
      expect(missing?.severity).toBe(severity);
    });

    it("hints at a missing required target only when part of the scope is unreadable", () => {
      const missing = only(
        `<div data-controller="stimeo--form-field"></div>`,
        "missing-required-target",
      );
      expect(missing).toMatchObject({
        severity: "error",
        message: '"stimeo--form-field" is missing required target "control".',
      });
      expect(missing?.suggestion).toBeUndefined();

      const hidden = only(
        `<div data-controller="stimeo--form-field">
          <%= f.text_area :body, data: field_attrs %>
        </div>`,
        "missing-required-target",
      );
      expect(hidden).toMatchObject({
        severity: "warning",
        suggestion:
          "Part of this scope is rendered by a helper, a non-literal data: hash or generated attributes, so the target may exist at runtime.",
      });
    });

    it("lets a generated target name hide targets of its own controller only", () => {
      // The generated name is declared for the inner tabs scope, so it may stand
      // for any tabs target and for none of the outer form field's.
      const missing = checkSource(
        `
          <div data-controller="stimeo--form-field">
            <div data-controller="stimeo--tabs">
              <div data-stimeo--tabs-target="<%= part %>"></div>
            </div>
          </div>`,
        manifest,
      ).filter((d) => d.code === "missing-required-target");
      const severities = (identifier: string) =>
        missing.filter((d) => d.message.startsWith(`"${identifier}"`)).map((d) => d.severity);

      expect(severities("stimeo--form-field")).toEqual(["error"]);
      expect(severities("stimeo--tabs")).toEqual(["warning", "warning", "warning"]);
    });

    it("leaves a non-finite bound to its own diagnostic rather than ordering it", () => {
      // The scalar contract already reports the bound; comparing a value that is
      // not a finite number against its peer would say nothing further.
      for (const [min, max] of [
        ["NaN", "20"],
        ["80", "NaN"],
        ["Infinity", "20"],
      ]) {
        const invalid = checkSource(
          `<div data-stimeo--range-slider-min-value="${min}" data-stimeo--range-slider-max-value="${max}"></div>`,
          manifest,
        ).filter((d) => d.code === "invalid-value");

        expect(invalid).toHaveLength(1);
        expect(invalid[0]?.message).toMatch(
          /^Invalid value "(NaN|Infinity)" for "stimeo--range-slider\.(min|max)"\. /,
        );
      }
    });

    it("warns about missing completion for start wired to submit", () => {
      const form = (action: string) => `
        <form data-controller="stimeo--submit-once" data-action="${action}">
          <button type="submit">Send</button>
        </form>`;

      expect(codes(form("click->stimeo--submit-once#start"))).not.toContain(
        "missing-action-completion",
      );
      expect(codes(form("submit->stimeo--submit-once#start"))).toContain(
        "missing-action-completion",
      );
    });

    it("pairs structured-label halves by their submit control, not by their parent", () => {
      const together = `
        <form data-controller="stimeo--submit-once">
          <button type="submit">
            <span class="label"><span data-stimeo--submit-once-target="idle">Send</span></span>
            <span data-stimeo--submit-once-target="busy" hidden>Sending</span>
          </button>
        </form>`;
      const split = `
        <form data-controller="stimeo--submit-once">
          <button type="submit">
            <span class="label"><span data-stimeo--submit-once-target="idle">Send</span></span>
          </button>
          <button type="submit">
            <span class="label"><span data-stimeo--submit-once-target="busy" hidden>Sending</span></span>
          </button>
        </form>`;

      expect(codes(together)).not.toContain("missing-conditional-target");
      expect(codes(split)).toContain("missing-conditional-target");
    });

    it("words an invalid host by what makes it unsupported", () => {
      const message = (source: string) => only(source, "invalid-host")?.message;

      expect(message('<button data-controller="stimeo--switch"></button>')).toBe(
        'The scope element of "stimeo--switch" uses the unsupported implicit type="submit" host.',
      );
      expect(message('<button type="reset" data-controller="stimeo--switch"></button>')).toBe(
        'The scope element of "stimeo--switch" uses the unsupported type="reset" host.',
      );
      expect(
        message(`<div role="radiogroup" aria-label="Plan" data-controller="stimeo--radio-group">
          <input type="radio" data-stimeo--radio-group-target="radio">
        </div>`),
      ).toBe(
        'The "radio" target of "stimeo--radio-group" uses an unsupported interactive <input> host.',
      );
    });

    it("admits the input types a host rule lists and still rejects every other input", () => {
      const group = manifest.controllers["stimeo--radio-group"];
      if (!group) throw new Error("Missing radio-group manifest");
      const admitting: Manifest = {
        ...manifest,
        controllers: {
          ...manifest.controllers,
          "stimeo--radio-group": {
            ...group,
            hosts: [
              {
                target: "radio",
                mode: "non-interactive-or-button",
                buttonTypes: ["button"],
                inputTypes: ["radio"],
                suggestion: "Use a radio input or a span.",
              },
            ],
          },
        },
      };
      const host = (input: string) =>
        checkSource(
          `<div role="radiogroup" aria-label="Plan" data-controller="stimeo--radio-group">
            ${input}
          </div>`,
          admitting,
        ).filter((diagnostic) => diagnostic.code === "invalid-host");

      expect(host('<input type="radio" data-stimeo--radio-group-target="radio">')).toEqual([]);
      expect(host('<input type="RADIO" data-stimeo--radio-group-target="radio">')).toEqual([]);
      expect(
        host('<input type="checkbox" data-stimeo--radio-group-target="radio">')[0]?.message,
      ).toBe(
        'The "radio" target of "stimeo--radio-group" uses an unsupported interactive <input> host.',
      );
      // An input without a type is a text field.
      expect(host('<input data-stimeo--radio-group-target="radio">')).toHaveLength(1);
      // So is one whose type is not a keyword: HTML does not trim the value.
      expect(host('<input type=" radio " data-stimeo--radio-group-target="radio">')).toHaveLength(
        1,
      );
      expect(host('<input type="" data-stimeo--radio-group-target="radio">')).toHaveLength(1);
      // A generated type leaves the answer to the runtime.
      expect(host('<input type="<%= kind %>" data-stimeo--radio-group-target="radio">')).toEqual(
        [],
      );
      /** The bundled radio-group host rule rejects this radio input because it declares no inputTypes. */
      expect(
        checkSource(
          `<div role="radiogroup" aria-label="Plan" data-controller="stimeo--radio-group">
            <input type="radio" data-stimeo--radio-group-target="radio">
          </div>`,
          manifest,
        ).filter((diagnostic) => diagnostic.code === "invalid-host"),
      ).toHaveLength(1);
    });

    it("rejects every button as a non-interactive host, whatever type it renders", () => {
      // A generated type leaves a rule that admits some buttons undecided; a rule
      // that admits no button at all is decided by the tag alone.
      const tree = `<ul role="tree" aria-label="Files" data-controller="stimeo--tree-view">
        <button type="<%= kind %>" role="treeitem" data-stimeo--tree-view-target="item">src</button>
      </ul>`;
      const group = `<div role="group" aria-label="View" data-controller="stimeo--toggle-group">
        <button type="<%= kind %>" data-stimeo--toggle-group-target="item"></button>
      </div>`;

      expect(codes(tree)).toContain("invalid-host");
      expect(codes(group)).not.toContain("invalid-host");
    });

    it("words a button on a non-interactive host by its tag, whatever type it renders", () => {
      // No button type is admitted, so the type is not what makes it unsupported,
      // and a generated one has no readable value to quote.
      const item = (type: string) => `
        <ul role="tree" aria-label="Files" data-controller="stimeo--tree-view">
          <button ${type} role="treeitem" data-stimeo--tree-view-target="item">src</button>
        </ul>`;

      for (const type of ['type="button"', 'type="<%= kind %>"', ""]) {
        const source = item(type);
        const diagnostic = only(source, "invalid-host");
        expect(diagnostic?.message).toBe(
          'The "item" target of "stimeo--tree-view" uses an unsupported interactive <button> host.',
        );
        // Anchored on the element itself, not on its type attribute.
        expect([diagnostic?.line, diagnostic?.column]).toEqual([
          3,
          (source.split("\n")[2]?.indexOf("<button") ?? -1) + 1,
        ]);
      }
    });

    it("words the focus floor of a roving target apart from the Tab-order floor", () => {
      const menu = `
        <div data-controller="stimeo--menu">
          <button id="menu-trigger" aria-haspopup="menu" data-stimeo--menu-target="trigger">Actions</button>
          <ul role="menu" aria-labelledby="menu-trigger" data-stimeo--menu-target="menu" hidden>
            <li role="none"><div role="menuitem" data-stimeo--menu-target="item">Edit</div></li>
          </ul>
        </div>`;
      const slider = `
        <div data-controller="stimeo--slider">
          <div data-stimeo--slider-target="track">
            <div role="slider" aria-label="Volume" data-stimeo--slider-target="thumb"></div>
          </div>
        </div>`;

      expect(only(menu, "keyboard-inaccessible")?.message).toBe(
        'The "item" target of "stimeo--menu" is not focusable (needs a native control or tabindex).',
      );
      expect(only(slider, "keyboard-inaccessible")?.message).toBe(
        'The "thumb" target of "stimeo--slider" is not in the Tab order (needs a native control or tabindex="0").',
      );
    });

    it("leaves a helper-rendered keyboard target to the runtime", () => {
      // The helper emits the tag and any tabindex, so neither is in the template.
      const slider = (thumb: string) => `
        <div data-controller="stimeo--slider">
          <div data-stimeo--slider-target="track">${thumb}</div>
        </div>`;

      expect(
        codes(slider(`<%= tag.div data: { "stimeo--slider-target": "thumb" } %>`)),
      ).not.toContain("keyboard-inaccessible");
      expect(codes(slider(`<div data-stimeo--slider-target="thumb"></div>`))).toContain(
        "keyboard-inaccessible",
      );
    });

    it("leaves a helper-rendered host to the runtime, even inside an editable region", () => {
      // Whether the host is supported turns on the tag the helper emits, which the
      // template does not hold.
      expect(
        codes(
          `<div contenteditable="true"><%= tag.div data: { controller: "stimeo--switch" } %></div>`,
        ),
      ).not.toContain("invalid-host");
      expect(
        codes(`<div contenteditable="true"><div data-controller="stimeo--switch"></div></div>`),
      ).toContain("invalid-host");
    });

    it("names the scope element or the target a managed attribute sits on", () => {
      const combobox = `
        <div data-controller="stimeo--combobox">
          <input role="combobox" aria-autocomplete="list" aria-activedescendant="opt-1"
                 data-stimeo--combobox-target="input">
          <ul role="listbox" data-stimeo--combobox-target="list" hidden>
            <li role="option" id="opt-1" data-stimeo--combobox-target="option">A</li>
          </ul>
        </div>`;
      const onScope = patched("stimeo--switch", {
        managedAria: [{ target: "", attrs: ["aria-checked"], suggestion: "Remove aria-checked." }],
      });

      expect(only(combobox, "managed-aria")?.message).toBe(
        'aria-activedescendant on the "input" target of "stimeo--combobox" is managed by the controller at runtime.',
      );
      expect(
        only(
          '<div role="switch" aria-checked="false" data-controller="stimeo--switch"></div>',
          "managed-aria",
          onScope,
        )?.message,
      ).toBe(
        'aria-checked on the scope element of "stimeo--switch" is managed by the controller at runtime.',
      );
    });

    it("keeps the managed-attribute pass off a helper-rendered element", () => {
      // A data: hash carries only data-* attributes, so the rule names one to
      // reach a helper-rendered element at all.
      const rules = patched("stimeo--switch", {
        managedAria: [{ target: "", attrs: ["data-state"], suggestion: "Remove data-state." }],
      });
      const found = (source: string) => checkSource(source, rules).map((d) => d.code);

      expect(
        found(`<%= tag.div data: { controller: "stimeo--switch", state: "on" } %>`),
      ).not.toContain("managed-aria");
      expect(found(`<div data-controller="stimeo--switch" data-state="on"></div>`)).toContain(
        "managed-aria",
      );
    });

    it("names the scope element or the target a forbidden attribute sits on", () => {
      const menubar = `
        <div data-controller="stimeo--menubar" role="menubar" aria-label="Main">
          <button id="t-file" role="menuitem" aria-controls="m-file" data-stimeo--menubar-target="top">File</button>
          <ul id="m-file" role="menu" aria-labelledby="t-file" data-stimeo--menubar-target="menu" aria-busy="true" hidden>
            <li role="none"><button role="menuitem" tabindex="-1"
                    data-stimeo--menubar-target="item">New</button></li>
          </ul>
        </div>`;
      const onScope = patched("stimeo--switch", {
        forbiddenAria: [{ target: "", attrs: ["aria-pressed"], suggestion: "Drop aria-pressed." }],
      });

      expect(only(menubar, "forbidden-aria")?.message).toBe(
        'aria-busy on the "menu" target of "stimeo--menubar" may conflict with the surrounding markup.',
      );
      expect(
        only(
          '<div role="switch" aria-checked="false" aria-pressed="true" data-controller="stimeo--switch"></div>',
          "forbidden-aria",
          onScope,
        )?.message,
      ).toBe(
        'aria-pressed on the scope element of "stimeo--switch" may conflict with the surrounding markup.',
      );
    });

    it("keeps the forbidden-attribute pass off a helper-rendered element", () => {
      // A data: hash carries only data-* attributes, so the rule names one to
      // reach a helper-rendered element at all.
      const rules = patched("stimeo--switch", {
        forbiddenAria: [{ target: "", attrs: ["data-state"], suggestion: "Drop data-state." }],
      });
      const found = (source: string) => checkSource(source, rules).map((d) => d.code);

      expect(
        found(`<%= tag.div data: { controller: "stimeo--switch", state: "on" } %>`),
      ).not.toContain("forbidden-aria");
      expect(found(`<div data-controller="stimeo--switch" data-state="on"></div>`)).toContain(
        "forbidden-aria",
      );
    });
  });

  describe("stage 3 — accessibility (ARIA)", () => {
    const validDialog = `
      <div data-controller="stimeo--dialog">
        <button data-stimeo--dialog-target="trigger"
                data-action="stimeo--dialog#open">Open</button>
        <div data-stimeo--dialog-target="dialog" role="dialog"
             aria-modal="true" aria-labelledby="t" hidden>
          <h2 id="t">Title</h2>
        </div>
      </div>`;

    it("accepts a dialog that authors its required ARIA", () => {
      expect(codes(validDialog)).toEqual([]);
    });

    it("accepts a form-field error target without live-region attributes", () => {
      const source = `
        <div data-controller="stimeo--form-field">
          <input aria-label="Email" data-stimeo--form-field-target="control">
          <p hidden data-stimeo--form-field-target="error"></p>
        </div>`;

      expect(codes(source)).toEqual([]);
    });

    it("requires an author-localized name on tags-input and multi-select remove targets", () => {
      const unnamedTags = validTagsInput.replace(' aria-label="Remove {label}"', "");
      expect(codes(unnamedTags)).toContain("missing-aria");

      const multiSelect = `
        <div data-controller="stimeo--multi-select">
          <input role="combobox" aria-autocomplete="list" autocomplete="off"
                 data-stimeo--multi-select-target="input">
          <ul role="listbox" aria-label="Options" aria-multiselectable="true"
              data-stimeo--multi-select-target="list"></ul>
          <ul data-stimeo--multi-select-target="tags"></ul>
          <template data-stimeo--multi-select-target="tagTemplate">
            <li data-stimeo--multi-select-target="tag">
              <span data-stimeo--multi-select-target="label"></span>
              <button type="button" data-stimeo--multi-select-target="remove">×</button>
            </li>
          </template>
        </div>`;
      const diagnostics = checkSource(multiSelect, manifest).filter(
        (diagnostic) => diagnostic.code === "missing-aria",
      );
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]?.message).toContain("aria-label");
    });

    it("rejects an empty accessible name the same way as an absent one", () => {
      const blankTags = validTagsInput.replace('aria-label="Remove {label}"', 'aria-label=""');
      const diagnostics = checkSource(blankTags, manifest).filter(
        (diagnostic) => diagnostic.code === "missing-aria",
      );

      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]?.message).toContain("aria-label is empty");
      expect(diagnostics[0]?.severity).toBe("error");
      // Whitespace is no more a name than the empty string is.
      expect(codes(validTagsInput.replace("Remove {label}", "   "))).toContain("missing-aria");
    });

    it("leaves a templating expression to the runtime rather than calling it empty", () => {
      const dynamic = validTagsInput.replace("Remove {label}", "<%= t('remove') %>");
      expect(codes(dynamic)).not.toContain("missing-aria");
    });

    it("accepts aria-label as an alternative accessible name", () => {
      const source = validDialog.replace('aria-labelledby="t"', 'aria-label="Confirm"');
      expect(codes(source)).not.toContain("missing-aria");
    });

    it("requires a menu name and accepts aria-label as an alternative", () => {
      const unnamed = validMenu.replace(' aria-labelledby="menu-trigger"', "");
      const missing = checkSource(unnamed, manifest).filter((d) => d.code === "missing-aria");
      expect(missing).toHaveLength(1);
      expect(missing[0]?.suggestion).toBe(
        "Name the menu via aria-labelledby (the trigger's id) or aria-label.",
      );

      const labelled = validMenu.replace('aria-labelledby="menu-trigger"', 'aria-label="Actions"');
      expect(codes(labelled)).not.toContain("missing-aria");
    });

    it("flags a dialog target missing role/aria-modal/name", () => {
      const codeList = codes(`
        <div data-controller="stimeo--dialog">
          <button data-stimeo--dialog-target="trigger"
                  data-action="stimeo--dialog#open">Open</button>
          <div data-stimeo--dialog-target="dialog" hidden></div>
        </div>`);
      expect(codeList.filter((c) => c === "missing-aria")).toHaveLength(3);
    });

    it("flags an incorrect role value on the dialog target", () => {
      const source = validDialog.replace('role="dialog"', 'role="banner"');
      const list = checkSource(source, manifest);
      const invalid = list.find((d) => d.code === "invalid-aria-value");
      expect(invalid?.message).toContain('Expected "dialog"');
      // The attribute exists, so the fix points at the value, not "Add …".
      expect(invalid?.suggestion).toBe('Set role to "dialog".');
    });

    it.each([
      '"<%= dialog_role %>"',
      "'alert<%= suffix %>'",
      "<%= dialog_role %>",
      "alert<%= suffix %>",
      "<%= prefix %>panel",
    ])("preserves the ERB in role=%s and fixes the static aria-modal", (role) => {
      const source = validDialog
        .replace('role="dialog"', `role=${role}`)
        .replace('aria-modal="true"', 'aria-modal="wrong"');
      const start = source.indexOf("wrong");
      expect(checkSource(source, manifest)).toEqual([
        expect.objectContaining({
          code: "invalid-aria-value",
          fix: expect.objectContaining({ start, end: start + "wrong".length, text: "true" }),
        }),
      ]);
    });

    it("flags each tab target missing its role", () => {
      const codeList = codes(`
        <div data-controller="stimeo--tabs">
          <div role="tablist" aria-label="Sections" data-stimeo--tabs-target="list">
            <button data-stimeo--tabs-target="tab">A</button>
            <button data-stimeo--tabs-target="tab">B</button>
          </div>
          <div data-stimeo--tabs-target="panel" role="tabpanel" aria-label="A">A</div>
        </div>`);
      expect(codeList.filter((c) => c === "missing-aria")).toHaveLength(2);
    });

    it("warns when a tablist has no authored name and accepts aria-label", () => {
      const unnamed = validTabs.replace(' aria-labelledby="tabs-title"', "");
      const missing = checkSource(unnamed, manifest).filter((d) => d.code === "missing-aria");
      expect(missing).toHaveLength(1);
      expect(missing[0]?.suggestion).toBe("Name the tablist via aria-labelledby or aria-label.");
      // ARIA recommends this name rather than requiring it, so it is a warning:
      // an unnamed tablist is still a working tab set.
      expect(missing[0]?.severity).toBe("warning");

      const labelled = validTabs.replace('aria-labelledby="tabs-title"', 'aria-label="Sections"');
      expect(codes(labelled)).not.toContain("missing-aria");
    });

    it("checks the authored stimeo--toggle-group roles and contextual name", () => {
      const complete = `
        <div data-controller="stimeo--toggle-group" role="group" aria-label="View">
          <button type="button" data-stimeo--toggle-group-target="item">Grid</button>
          <div role="button" data-stimeo--toggle-group-target="item">List</div>
        </div>`;
      expect(codes(complete)).toEqual([]);

      const diagnostics = checkSource(
        `<div data-controller="stimeo--toggle-group">
          <div data-stimeo--toggle-group-target="item">Grid</div>
        </div>`,
        manifest,
      ).filter((diagnostic) => diagnostic.code === "missing-aria");
      expect(diagnostics).toHaveLength(3);
      expect(diagnostics.map(({ severity }) => severity)).toEqual(["error", "warning", "error"]);
      expect(diagnostics.map(({ suggestion }) => suggestion)).toEqual([
        'Add role="group" to the controller element.',
        "Name the toggle group via aria-labelledby or aria-label.",
        'Add role="button" to each non-button item target.',
      ]);
    });

    it("does not require ARIA the controller sets itself (no aria-selected)", () => {
      expect(codes(validTabs)).toEqual([]);
    });

    it("requires an id on every command palette option target", () => {
      const diagnostics = checkSource(
        `
          <div data-controller="stimeo--command-palette">
            <div role="dialog" aria-modal="true" aria-label="Commands"
                 data-stimeo--command-palette-target="dialog">
              <input role="combobox" aria-autocomplete="list"
                     data-stimeo--command-palette-target="input">
              <ul role="listbox" data-stimeo--command-palette-target="list">
                <li id="command-one" role="option"
                    data-stimeo--command-palette-target="option">One</li>
                <li role="option" data-stimeo--command-palette-target="option">Two</li>
              </ul>
            </div>
          </div>`,
        manifest,
      );
      const missingId = diagnostics.filter(
        (diagnostic) =>
          diagnostic.code === "missing-aria" && diagnostic.suggestion?.includes("unique id"),
      );

      expect(missingId).toHaveLength(1);
    });

    it('checks scope-element rules (target: "") on the data-controller element', () => {
      const bare = `
        <div data-controller="stimeo--toolbar" aria-label="Format">
          <button data-stimeo--toolbar-target="control">Bold</button>
        </div>`;
      expect(codes(bare).filter((c) => c === "missing-aria")).toHaveLength(1);
      expect(
        codes(
          bare.replace(
            'data-controller="stimeo--toolbar"',
            'role="toolbar" data-controller="stimeo--toolbar"',
          ),
        ),
      ).toEqual([]);
    });

    it("requires aria-controls only for a focusable Separator", () => {
      const bare = `
        <div data-controller="stimeo--separator"
             data-stimeo--separator-focusable-value="true"
             data-action="keydown->stimeo--separator#onKeydown"></div>`;
      const diagnostic = checkSource(bare, manifest).find(
        (candidate) => candidate.code === "missing-aria",
      );
      expect(diagnostic?.suggestion).toBe(
        "Point the separator at its primary pane via aria-controls.",
      );

      expect(
        codes(`
          <div data-controller="stimeo--separator"
               data-stimeo--separator-focusable-value="false"></div>`),
      ).not.toContain("missing-aria");
      expect(
        codes(`
          <div id="pane"></div>
          <div data-controller="stimeo--separator" aria-controls="pane" aria-labelledby="pane"
               data-stimeo--separator-focusable-value="true"
               data-action="keydown->stimeo--separator#onKeydown"></div>`),
      ).not.toContain("missing-aria");
    });

    it("requires the focusable Separator's APG name and accepts either spelling", () => {
      const base = `
        <div id="pane">Sidebar</div>
        <div data-controller="stimeo--separator" aria-controls="pane"
             data-stimeo--separator-focusable-value="true"
             data-action="keydown->stimeo--separator#onKeydown"></div>`;
      const diagnostic = checkSource(base, manifest).find(
        (candidate) => candidate.code === "missing-aria",
      );
      expect(diagnostic?.suggestion).toContain("Name the focusable separator");

      expect(
        codes(base.replace('aria-controls="pane"', 'aria-controls="pane" aria-label="Sidebar"')),
      ).not.toContain("missing-aria");
      expect(
        codes(base.replace('aria-controls="pane"', 'aria-controls="pane" aria-labelledby="pane"')),
      ).not.toContain("missing-aria");
    });

    it("checks presence-only requirements (tooltip trigger's aria-describedby)", () => {
      const bare = `
        <span data-controller="stimeo--tooltip">
          <button data-stimeo--tooltip-target="trigger">?</button>
          <span id="tip" role="tooltip" data-stimeo--tooltip-target="content" hidden>Help</span>
        </span>`;
      const diagnostics = checkSource(bare, manifest);
      const missing = diagnostics.filter((d) => d.code === "missing-aria");
      expect(missing).toHaveLength(1);
      expect(missing[0]?.suggestion).toBe(
        "Point the trigger at the tooltip via aria-describedby (the content target's id).",
      );
      expect(
        codes(
          bare.replace(
            'data-stimeo--tooltip-target="trigger"',
            'aria-describedby="tip" data-stimeo--tooltip-target="trigger"',
          ),
        ),
      ).toEqual([]);
    });

    it("flags a wrong aria-roledescription value on the carousel scope", () => {
      const source = `
        <section data-controller="stimeo--carousel" aria-roledescription="gallery" aria-label="Tours">
          <div data-stimeo--carousel-target="slide" role="tabpanel" aria-roledescription="slide">A</div>
          <button data-stimeo--carousel-target="picker" role="tab">1</button>
        </section>`;
      const invalid = checkSource(source, manifest).find((d) => d.code === "invalid-aria-value");
      expect(invalid?.message).toContain('Expected "carousel"');
    });

    it("accepts a select-only listbox without its controller-managed ARIA", () => {
      // No aria-expanded / aria-activedescendant / aria-selected authored: the
      // controller owns those, so fully-authored roles + name must be enough.
      const source = `
        <div data-controller="stimeo--listbox">
          <span id="l">Fruit</span>
          <button role="combobox" aria-labelledby="l v" data-stimeo--listbox-target="trigger">
            <span id="v" data-stimeo--listbox-target="value">Apple</span>
          </button>
          <ul role="listbox" aria-labelledby="l" data-stimeo--listbox-target="list" hidden>
            <li role="option" data-stimeo--listbox-target="option">Apple</li>
          </ul>
        </div>`;
      expect(codes(source)).toEqual([]);
    });

    describe("alternative groups (or)", () => {
      // No shipped rule uses an `or` group: sortable and typing-indicator reach
      // assistive tech through the page's shared announcer, so a status slot
      // beside them is plain visible markup. The engine's group handling is
      // pinned by the synthetic manifest below; these two only hold the ruleset
      // to that.
      const sortable = (status: string) => `
        <div data-controller="stimeo--sortable">
          <ul>
            <li data-stimeo--sortable-target="item">A</li>
          </ul>
          ${status}
        </div>`;

      it("asks nothing of a status region beside a sortable", () => {
        expect(codes(sortable(""))).toEqual([]);
        expect(codes(sortable(`<span>Grabbed A</span>`))).toEqual([]);
        expect(codes(sortable(`<span role="status">Grabbed A</span>`))).toEqual([]);
      });

      const typing = (status: string) => `
        <div data-controller="stimeo--typing-indicator">
          <textarea aria-label="Message"></textarea>
          ${status}
        </div>`;

      it("asks nothing of typing-indicator's status target", () => {
        expect(codes(typing(`<p data-stimeo--typing-indicator-target="status"></p>`))).toEqual([]);
        expect(
          codes(typing(`<p role="status" data-stimeo--typing-indicator-target="status"></p>`)),
        ).toEqual([]);
        expect(codes(typing(""))).toEqual([]);
      });

      describe("same attribute across groups (value union)", () => {
        // A synthetic manifest whose rule lists `role` in BOTH the base group
        // (values a/b) and an `or` group (value c). No shipped rule needs this,
        // but the engine must union the allowed values so a value valid in one
        // group is never flagged just because another group omits it.
        const overlapManifest: Manifest = {
          schemaVersion: 5,
          packageVersion: "0.0.0",
          controllers: {
            "stimeo--demo": {
              targets: ["box"],
              values: [],
              valueConstraints: [],
              valueRelations: [],
              actionParams: [],
              actions: [],
              events: [],
              requiredTargets: [],
              conditionalTargets: [],
              templateRoots: [],
              requiredActions: [],
              actionCompletion: [],
              a11y: [
                {
                  target: "box",
                  attrs: ["role"],
                  values: ["a", "b"],
                  or: [{ attrs: ["role"], values: ["c"] }],
                  suggestion: "Set role.",
                },
              ],
              keyboard: [],
              hosts: [],
              managedAria: [],
              compositions: [],
              companions: [],
              targetDeclarations: [],
              cardinality: [],
              forbiddenAria: [],
            },
          },
        };
        const box = (role: string) =>
          `<div data-controller="stimeo--demo"><div role="${role}" data-stimeo--demo-target="box"></div></div>`;

        it("accepts a value valid in the second group", () => {
          expect(checkSource(box("c"), overlapManifest)).toEqual([]);
        });

        it("flags a value valid in no group, expecting the unioned set", () => {
          const d = checkSource(box("d"), overlapManifest).find(
            (x) => x.code === "invalid-aria-value",
          );
          expect(d?.message).toContain('Expected "a", "b", "c"');
        });
      });
    });

    describe("keyboard prerequisites", () => {
      const slider = (thumb: string) => `
        <div data-controller="stimeo--slider">
          <div data-stimeo--slider-target="track">${thumb}</div>
        </div>`;

      it("flags a div thumb without tabindex and accepts one with it", () => {
        const bare = slider(
          `<div role="slider" aria-label="Volume" data-stimeo--slider-target="thumb"></div>`,
        );
        const d = checkSource(bare, manifest).find((x) => x.code === "keyboard-inaccessible");
        expect(d?.severity).toBe("error");
        expect(d?.suggestion).toContain('tabindex="0"');
        expect(
          codes(
            slider(
              `<div role="slider" aria-label="Volume" tabindex="0" data-stimeo--slider-target="thumb"></div>`,
            ),
          ),
        ).toEqual([]);
      });

      it("leaves reach undecided on a tag whose attributes are generated", () => {
        const thumb = (attributes: string) =>
          codes(
            slider(
              `<div role="slider" aria-label="Volume" data-stimeo--slider-target="thumb" ${attributes}></div>`,
            ),
          );
        expect(thumb("<%= attrs %>")).not.toContain("keyboard-inaccessible");
        expect(thumb('<%= "hidden" if closed %>')).toContain("keyboard-inaccessible");
        expect(thumb('tabindex="<%= index %>"')).not.toContain("keyboard-inaccessible");
        // A tabindex that is written down is judged whatever stands beside it.
        expect(thumb('tabindex="-1" <%= attrs %>')).toContain("keyboard-inaccessible");
      });

      it("flags a Tab-stop target that is removed from the Tab order (tabindex=-1)", () => {
        // reach:"tab" — the slider thumb is a steady Tab stop, so tabindex="-1"
        // strands it out of the Tab order and must be caught (a presence-only
        // check would miss this).
        const d = checkSource(
          slider(
            `<div role="slider" aria-label="Volume" tabindex="-1" data-stimeo--slider-target="thumb"></div>`,
          ),
          manifest,
        ).find((x) => x.code === "keyboard-inaccessible");
        expect(d?.severity).toBe("error");
        expect(d?.message).toContain("not in the Tab order");
      });

      it("accepts natively focusable elements without any tabindex", () => {
        // Menu items are roved via element.focus(); a <div> item needs authored
        // tabindex while a native <button> passes as-is (cf. validMenu above).
        const menu = (item: string) => `
          <div data-controller="stimeo--menu">
            <button id="menu-trigger" aria-haspopup="menu" data-stimeo--menu-target="trigger">Actions</button>
            <ul role="menu" aria-labelledby="menu-trigger" data-stimeo--menu-target="menu" hidden>
              <li role="none">${item}</li>
            </ul>
          </div>`;
        expect(
          codes(menu(`<div role="menuitem" data-stimeo--menu-target="item">Edit</div>`)),
        ).toContain("keyboard-inaccessible");
        expect(
          codes(menu(`<button role="menuitem" data-stimeo--menu-target="item">Edit</button>`)),
        ).toEqual([]);
      });

      it("accepts tabindex=-1 on a roving (reach:focus) menu item", () => {
        // The APG menu contract authors tabindex="-1" on non-native items; that
        // is correct for programmatic focus and must NOT be flagged.
        const source = `
          <div data-controller="stimeo--menu">
            <button id="menu-trigger" aria-haspopup="menu" data-stimeo--menu-target="trigger">Actions</button>
            <ul role="menu" aria-labelledby="menu-trigger" data-stimeo--menu-target="menu" hidden>
              <li role="none">
                <div role="menuitem" tabindex="-1" data-stimeo--menu-target="item">Edit</div>
              </li>
            </ul>
          </div>`;
        expect(codes(source)).toEqual([]);
      });

      it("rejects a hidden input and accepts an enabled range input for keyboard reach", () => {
        expect(codes(slider(`<input type="hidden" data-stimeo--slider-target="thumb">`))).toContain(
          "keyboard-inaccessible",
        );
        expect(
          codes(
            slider(
              `<input type="range" role="slider" aria-label="V" data-stimeo--slider-target="thumb">`,
            ),
          ),
        ).toEqual([]);
      });

      it("counts contenteditable=true as focusable and rejects contenteditable=false", () => {
        expect(
          codes(
            slider(
              `<div role="slider" aria-label="V" contenteditable="false" data-stimeo--slider-target="thumb"></div>`,
            ),
          ),
        ).toContain("keyboard-inaccessible");
        expect(
          codes(
            slider(
              `<div role="slider" aria-label="V" contenteditable="true" data-stimeo--slider-target="thumb"></div>`,
            ),
          ),
        ).toEqual([]);
      });
    });

    describe("host-element contracts", () => {
      it.each([
        '<button type="button" data-controller="stimeo--switch"></button>',
        '<button type="BUTTON" data-controller="stimeo--switch"></button>',
        '<div data-controller="stimeo--switch"></div>',
        '<a data-controller="stimeo--switch"></a>',
        '<div contenteditable="false" data-controller="stimeo--switch"></div>',
        '<div contenteditable="FALSE" data-controller="stimeo--switch"></div>',
        '<div contenteditable="not-a-keyword" data-controller="stimeo--switch"></div>',
        '<div contenteditable="true"><div contenteditable="false" data-controller="stimeo--switch"></div></div>',
      ])("accepts a supported switch host: %s", (source) => {
        expect(codes(source)).not.toContain("invalid-host");
      });

      it.each([
        '<button data-controller="stimeo--switch"></button>',
        '<button type="submit" data-controller="stimeo--switch"></button>',
        '<button type="reset" data-controller="stimeo--switch"></button>',
        '<button type="not-a-type" data-controller="stimeo--switch"></button>',
        '<input type="checkbox" data-controller="stimeo--switch">',
        '<label for="field" data-controller="stimeo--switch">Notifications</label>',
        '<a href="/settings" data-controller="stimeo--switch"></a>',
        '<area href="/settings" data-controller="stimeo--switch">',
        '<audio controls data-controller="stimeo--switch"></audio>',
        '<div contenteditable data-controller="stimeo--switch"></div>',
        '<div contenteditable="plaintext-only" data-controller="stimeo--switch"></div>',
        '<div contenteditable="true"><div data-controller="stimeo--switch"></div></div>',
        '<div contenteditable="true"><div contenteditable="invalid" data-controller="stimeo--switch"></div></div>',
      ])("rejects an interactive or submitting switch host: %s", (source) => {
        const diagnostic = checkSource(source, manifest).find(
          (candidate) => candidate.code === "invalid-host",
        );
        expect(diagnostic?.severity).toBe("error");
        expect(diagnostic?.suggestion).toContain('<button type="button">');
      });

      it("skips a switch host whose decisive attribute is ERB-generated", () => {
        expect(
          codes('<button type="<%= button_type %>" data-controller="stimeo--switch"></button>'),
        ).not.toContain("invalid-host");
        expect(
          codes('<div contenteditable="<%= editable %>" data-controller="stimeo--switch"></div>'),
        ).not.toContain("invalid-host");
        expect(
          codes(
            '<div contenteditable="<%= editable %>">' +
              '<div data-controller="stimeo--switch"></div></div>',
          ),
        ).not.toContain("invalid-host");
      });

      it.each([
        '<button type="button" data-stimeo--toggle-group-target="item"></button>',
        '<div role="button" data-stimeo--toggle-group-target="item"></div>',
        '<a role="button" data-stimeo--toggle-group-target="item"></a>',
        '<div contenteditable="false" role="button" data-stimeo--toggle-group-target="item"></div>',
      ])("accepts a supported stimeo--toggle-group item host: %s", (candidate) => {
        const source = `<div role="group" aria-label="View" data-controller="stimeo--toggle-group">
          ${candidate}
        </div>`;
        expect(codes(source)).not.toContain("invalid-host");
      });

      it.each([
        '<button data-stimeo--toggle-group-target="item"></button>',
        '<button type="submit" data-stimeo--toggle-group-target="item"></button>',
        '<button type="reset" data-stimeo--toggle-group-target="item"></button>',
        '<a href="/view" data-stimeo--toggle-group-target="item"></a>',
        '<input type="checkbox" data-stimeo--toggle-group-target="item">',
        '<div contenteditable role="button" data-stimeo--toggle-group-target="item"></div>',
      ])("rejects a conflicting stimeo--toggle-group item host: %s", (candidate) => {
        const source = `<div role="group" aria-label="View" data-controller="stimeo--toggle-group">
          ${candidate}
        </div>`;
        const diagnostic = checkSource(source, manifest).find(
          (entry) => entry.code === "invalid-host",
        );
        expect(diagnostic?.severity).toBe("error");
        expect(diagnostic?.suggestion).toContain('<button type="button">');
      });

      it("skips an undecidable stimeo--toggle-group item host", () => {
        const source = `<div role="group" aria-label="View" data-controller="stimeo--toggle-group">
          <button type="<%= button_type %>" data-stimeo--toggle-group-target="item"></button>
        </div>`;
        expect(codes(source)).not.toContain("invalid-host");
      });

      it.each([
        '<button type="button" role="radio" data-stimeo--radio-group-target="radio"></button>',
        '<div role="radio" data-stimeo--radio-group-target="radio"></div>',
        '<a role="radio" data-stimeo--radio-group-target="radio"></a>',
        '<div contenteditable="false" role="radio" data-stimeo--radio-group-target="radio"></div>',
      ])("accepts a supported stimeo--radio-group item host: %s", (candidate) => {
        const source = `<div role="radiogroup" aria-label="Plan" data-controller="stimeo--radio-group">
          ${candidate}
        </div>`;
        expect(codes(source)).not.toContain("invalid-host");
      });

      it.each([
        '<button role="radio" data-stimeo--radio-group-target="radio"></button>',
        '<button type="submit" role="radio" data-stimeo--radio-group-target="radio"></button>',
        '<button type="reset" role="radio" data-stimeo--radio-group-target="radio"></button>',
        '<a href="/plan" role="radio" data-stimeo--radio-group-target="radio"></a>',
        '<input type="radio" data-stimeo--radio-group-target="radio">',
        '<div contenteditable role="radio" data-stimeo--radio-group-target="radio"></div>',
      ])("rejects a conflicting stimeo--radio-group item host: %s", (candidate) => {
        const source = `<div role="radiogroup" aria-label="Plan" data-controller="stimeo--radio-group">
          ${candidate}
        </div>`;
        const diagnostic = checkSource(source, manifest).find(
          (entry) => entry.code === "invalid-host",
        );
        expect(diagnostic?.severity).toBe("error");
        expect(diagnostic?.suggestion).toContain('<button type="button">');
      });

      it("skips an undecidable stimeo--radio-group item host", () => {
        const source = `<div role="radiogroup" aria-label="Plan" data-controller="stimeo--radio-group">
          <button type="<%= button_type %>" role="radio" data-stimeo--radio-group-target="radio"></button>
        </div>`;
        expect(codes(source)).not.toContain("invalid-host");
      });

      it("requires treeitem targets to use non-interactive hosts", () => {
        const tree = (item: string) =>
          '<ul role="tree" aria-label="Files" data-controller="stimeo--tree-view">' +
          item +
          "</ul>";
        const target = 'data-stimeo--tree-view-target="item" role="treeitem"';

        expect(codes(tree(`<li ${target}>src</li>`))).not.toContain("invalid-host");
        expect(
          codes(tree(`<li ${target}>src <button type="button">Rename</button></li>`)),
        ).not.toContain("invalid-host");
        for (const item of [
          `<button type="button" ${target}>src</button>`,
          `<a href="/src" ${target}>src</a>`,
          `<div contenteditable ${target}>src</div>`,
        ]) {
          expect(codes(tree(item))).toContain("invalid-host");
        }
      });
    });

    describe("managed (author-futile) attributes", () => {
      it("warns when aria-activedescendant is authored on a combobox input", () => {
        const source = `
          <div data-controller="stimeo--combobox">
            <input role="combobox" aria-autocomplete="list" aria-activedescendant="opt-1"
                   data-stimeo--combobox-target="input">
            <ul role="listbox" data-stimeo--combobox-target="list" hidden>
              <li role="option" id="opt-1" data-stimeo--combobox-target="option">A</li>
            </ul>
          </div>`;
        const d = checkSource(source, manifest).find((x) => x.code === "managed-aria");
        expect(d?.severity).toBe("warning");
        expect(d?.message).toContain("aria-activedescendant");
        expect(d?.suggestion).toContain("Remove aria-activedescendant");
      });
    });

    // `active` reports activity, and a press inside a dialog is activity from its first
    // event on: closing the dialog on `active` takes it away in the middle of the press.
    describe("an event that closes the dialog its own press comes from", () => {
      const ACTIVE = "stimeo--idle:active";
      /** An idle scope with `values`, holding a dialog-like scope that carries `action`. */
      const page = (action: string, values = "", receiver = "stimeo--dialog") =>
        `<div data-controller="stimeo--idle ${receiver}" ${values}\n data-action="${action}"></div>`;
      const conflicts = (source: string, against: Manifest = manifest) =>
        checkSource(source, against).filter((d) => d.code === "composition-mismatch");
      const OFF = 'data-stimeo--idle-resume-on-activity-value="false"';

      it.each([
        ["stimeo--dialog", "close"],
        ["stimeo--alert-dialog", "cancel"],
        ["stimeo--alert-dialog", "confirm"],
        ["stimeo--confirm", "cancel"],
        ["stimeo--confirm", "confirm"],
        ["stimeo--drawer", "close"],
        ["stimeo--sidebar", "close"],
        ["stimeo--command-palette", "close"],
      ])("warns when active runs %s#%s", (receiver, method) => {
        const source = page(`${ACTIVE}->${receiver}#${method}`, "", receiver);

        expect(conflicts(source)).toEqual([
          expect.objectContaining({
            severity: "warning",
            line: 2,
            column: 2,
            message: `"${ACTIVE}" runs "${method}" of "${receiver}" while "resumeOnActivity" of "stimeo--idle" is "true".`,
            suggestion:
              'A press inside the dialog is activity from its first event on, so the dialog closes before the press completes. Set data-stimeo--idle-resume-on-activity-value="false" and wire what the dialog dispatches when it is answered to resume (for example, stimeo--alert-dialog:cancel->stimeo--idle#resume:self).',
          }),
        ]);
        // No machine fix: turning the value off alone leaves a notice nothing ends.
        expect(conflicts(source)[0]?.fix).toBeUndefined();
        expect(conflicts(page(`${ACTIVE}->${receiver}#${method}`, OFF, receiver))).toEqual([]);
      });

      it("reads the value as Stimulus does", () => {
        const on = (value: string) =>
          conflicts(
            page(
              `${ACTIVE}->stimeo--dialog#close`,
              `data-stimeo--idle-resume-on-activity-value="${value}"`,
            ),
          );

        for (const value of ["true", "", "no"]) expect(on(value), value).toHaveLength(1);
        for (const value of ["false", "&#102;alse", "0", "<%= resume %>"])
          expect(on(value), value).toEqual([]);
      });

      it("concerns no other event, action or component", () => {
        for (const [action, receiver] of [
          ["stimeo--idle:prompt->stimeo--dialog#close", "stimeo--dialog"],
          ["stimeo--idle:idle->stimeo--dialog#close", "stimeo--dialog"],
          ["click->stimeo--dialog#close", "stimeo--dialog"],
          [`${ACTIVE}->stimeo--dialog#open`, "stimeo--dialog"],
          [`${ACTIVE}->stimeo--menu#close`, "stimeo--menu"],
        ] as const) {
          expect(conflicts(page(action, "", receiver)), action).toEqual([]);
        }
      });

      it.each([
        ["no list", "", 1],
        ["an empty attribute", `data-stimeo--idle-events-value=""`, 1],
        ["a list that is not JSON", `data-stimeo--idle-events-value="keydown"`, 1],
        ["a list that is no array", `data-stimeo--idle-events-value="{}"`, 1],
        ["a key press", `data-stimeo--idle-events-value='["scroll","keydown"]'`, 1],
        ["a mouse press", `data-stimeo--idle-events-value='["mousedown"]'`, 1],
        ["a touch", `data-stimeo--idle-events-value='["touchstart"]'`, 1],
        ["a pointer press", `data-stimeo--idle-events-value='["pointerdown"]'`, 1],
        ["nothing", `data-stimeo--idle-events-value="[]"`, 0],
        ["only what starts no press", `data-stimeo--idle-events-value='["scroll","click"]'`, 0],
        ["a generated list", `data-stimeo--idle-events-value="<%= events %>"`, 0],
        // The way a Rails helper writes a list into the page.
        [
          "a key press, escaped",
          `data-stimeo--idle-events-value="[&quot;scroll&quot;,&quot;keydown&quot;]"`,
          1,
        ],
        [
          "only what starts no press, escaped",
          `data-stimeo--idle-events-value="[&quot;scroll&quot;]"`,
          0,
        ],
      ])("judges the watched events when they declare %s", (_, values, count) => {
        expect(conflicts(page(`${ACTIVE}->stimeo--dialog#close`, values))).toHaveLength(count);
      });

      describe("reach", () => {
        const idle = (inner = "", values = "") =>
          `<div data-controller="stimeo--idle" ${values}>${inner}</div>`;
        const dialog = (event: string, inner = "", options = "") =>
          `<div data-controller="stimeo--dialog" data-action="${event}->stimeo--dialog#close${options}">${inner}</div>`;

        it("follows the event up from the detector", () => {
          expect(conflicts(dialog(ACTIVE, idle()))).toHaveLength(1);
          expect(conflicts(dialog(ACTIVE, `<p>${idle()}</p>`))).toHaveLength(1);
          // An event travels up, not down or across.
          expect(conflicts(idle(dialog(ACTIVE)))).toEqual([]);
          expect(conflicts(idle() + dialog(ACTIVE))).toEqual([]);
        });

        it("covers the whole file for a listener on the window or the document", () => {
          for (const target of ["window", "document"]) {
            expect(conflicts(idle(dialog(`${ACTIVE}@${target}`))), target).toHaveLength(1);
            expect(conflicts(idle() + dialog(`${ACTIVE}@${target}`)), target).toHaveLength(1);
          }
          // Without a detector in the file nothing says how it is set up.
          expect(conflicts(dialog(`${ACTIVE}@window`))).toEqual([]);
        });

        it("keeps a listener with :self to the detector on its own element", () => {
          expect(conflicts(page(`${ACTIVE}->stimeo--dialog#close:self`))).toHaveLength(1);
          expect(conflicts(dialog(ACTIVE, idle(), ":self"))).toEqual([]);
          expect(conflicts(idle() + dialog(`${ACTIVE}@window`, "", ":self"))).toEqual([]);
        });

        it("reports one wiring once, when any detector it hears is a conflict", () => {
          const action = `${ACTIVE}@window`;
          expect(conflicts(idle() + idle() + dialog(action))).toHaveLength(1);
          expect(conflicts(idle("", OFF) + idle() + dialog(action))).toHaveLength(1);
          expect(conflicts(idle("", OFF) + idle("", OFF) + dialog(action))).toEqual([]);
          expect(conflicts(idle() + dialog(action) + dialog(action))).toHaveLength(2);
        });

        it("leaves out a dialog that stands inside the notice", () => {
          // A press there comes from inside a notice, which is not activity.
          for (const target of ["prompt", "idle"]) {
            const notice = `<div data-stimeo--idle-target="${target}">${dialog(`${ACTIVE}@window`)}</div>`;
            expect(conflicts(idle(notice)), target).toEqual([]);
          }
          const beside = `<div data-stimeo--idle-target="prompt"></div>${dialog(`${ACTIVE}@window`)}`;
          expect(conflicts(idle(beside))).toHaveLength(1);
          const fallback = `<div data-stimeo--idle-target="fallback">${dialog(`${ACTIVE}@window`)}</div>`;
          expect(conflicts(idle(fallback))).toHaveLength(1);
        });
      });

      it("stays silent where the detector or the wiring cannot be read", () => {
        const action = `${ACTIVE}->stimeo--dialog#close`;
        for (const source of [
          page(action, "<%= attrs %>"),
          page(action, `<%= 'data-stimeo--idle-resume-on-activity-value="false"'.html_safe %>`),
          page(`${action}<%= options %>`),
          `<%= tag.div data: { controller: "stimeo--idle stimeo--dialog", action: "${action}", **more } %>`,
        ]) {
          expect(conflicts(source), source).toEqual([]);
        }
        expect(
          conflicts(
            `<%= tag.div data: { controller: "stimeo--idle stimeo--dialog", action: "${action}" } %>`,
          ),
        ).toHaveLength(1);
      });

      it("can be ignored on the element that carries the wiring", () => {
        expect(
          conflicts(
            page(`${ACTIVE}->stimeo--dialog#close`, 'data-stimeo-ignore="composition-mismatch"'),
          ),
        ).toEqual([]);
      });

      it("skips a manifest that carries no such rules", () => {
        const { eventConflicts: _omitted, ...entry } = manifest.controllers[
          "stimeo--idle"
        ] as Manifest["controllers"][string];
        const older = {
          ...manifest,
          controllers: { ...manifest.controllers, "stimeo--idle": entry },
        };
        expect(conflicts(page(`${ACTIVE}->stimeo--dialog#close`), older)).toEqual([]);
      });
    });

    describe("cross-controller composition values", () => {
      // Sortable's documented composition:
      // roving on the list keeps the handles one Tab stop, pointer-drag on
      // each item supplies the drag/keyboard signal — and both carry an
      // axis-alignment contract with sortable's `orientation`.
      const sortable = ({ scope = "", list = "", item = "" } = {}) => `
        <div data-controller="stimeo--sortable" ${scope}>
          <ul data-stimeo--sortable-target="list" data-controller="stimeo--roving" ${list}
              aria-label="Cards">
            <li data-stimeo--sortable-target="item" data-controller="stimeo--pointer-drag" ${item}>
              <button type="button" aria-label="Reorder A"
                      data-stimeo--pointer-drag-target="handle"
                      data-stimeo--roving-target="item">A</button>
            </li>
          </ul>
        </div>`;

      it("flags a vertical list whose roving leaves orientation on its horizontal default", () => {
        /** The default horizontal roving leaves focus in place on ArrowUp and ArrowDown. */
        const all = checkSource(sortable(), manifest);
        const mismatches = all.filter((x) => x.code === "composition-mismatch");
        expect(mismatches).toHaveLength(1);
        expect(mismatches[0]?.severity).toBe("error");
        expect(mismatches[0]?.message).toContain("data-stimeo--roving-orientation-value");
        expect(mismatches[0]?.message).toContain('"vertical", "both"');
        expect(mismatches[0]?.suggestion).toContain(
          'data-stimeo--roving-orientation-value="vertical"',
        );
      });

      it("accepts an aligned or both-axis roving orientation", () => {
        expect(
          codes(sortable({ list: 'data-stimeo--roving-orientation-value="vertical"' })),
        ).toEqual([]);
        expect(codes(sortable({ list: 'data-stimeo--roving-orientation-value="both"' }))).toEqual(
          [],
        );
      });

      it("flags an authored misalignment with a machine fix to the canonical value", () => {
        const d = checkSource(
          sortable({ list: 'data-stimeo--roving-orientation-value="horizontal"' }),
          manifest,
        ).find((x) => x.code === "composition-mismatch");
        expect(d?.message).toContain('data-stimeo--roving-orientation-value="horizontal"');
        expect(d?.fix?.text).toBe("vertical");
        expect(d?.fix?.title).toContain('"vertical"');
      });

      it("follows the host's authored orientation (horizontal list)", () => {
        // On a horizontal list the roving default aligns, so a bare roving is
        // fine — and an authored vertical is now the mismatch.
        const horizontal = ' data-stimeo--sortable-orientation-value="horizontal"';
        expect(codes(sortable({ scope: horizontal }))).toEqual([]);
        const d = checkSource(
          sortable({ scope: horizontal, list: 'data-stimeo--roving-orientation-value="vertical"' }),
          manifest,
        ).find((x) => x.code === "composition-mismatch");
        expect(d?.message).toContain('"horizontal", "both"');
      });

      it("checks the scope element when the optional list target is absent", () => {
        // Without a `list` target the controller element is the list, so the
        // co-located roving sits on the scope element itself.
        const merged = (rovingAttrs: string) => `
          <ul data-controller="stimeo--sortable stimeo--roving" ${rovingAttrs} aria-label="Cards">
            <li data-stimeo--sortable-target="item">
              <button type="button" aria-label="Reorder A" data-stimeo--roving-target="item">A</button>
            </li>
          </ul>`;
        const d = checkSource(merged(""), manifest).find((x) => x.code === "composition-mismatch");
        expect(d?.message).toContain("scope element");
        expect(codes(merged('data-stimeo--roving-orientation-value="vertical"'))).toEqual([]);
      });

      it("flags an off-axis pointer-drag lock and accepts the aligned or default axis", () => {
        // pointer-drag defaults to `both`, which drags on any axis — only an
        // authored cross-axis lock breaks grabbed arrow moves.
        const aligned = { list: 'data-stimeo--roving-orientation-value="vertical"' };
        expect(codes(sortable(aligned))).toEqual([]);
        expect(
          codes(sortable({ ...aligned, item: 'data-stimeo--pointer-drag-axis-value="y"' })),
        ).toEqual([]);
        const d = checkSource(
          sortable({ ...aligned, item: 'data-stimeo--pointer-drag-axis-value="x"' }),
          manifest,
        ).find((x) => x.code === "composition-mismatch");
        expect(d?.message).toContain('data-stimeo--pointer-drag-axis-value="x"');
        expect(d?.fix?.text).toBe("y");
      });

      it("skips ERB-generated values on either side (undecidable)", () => {
        expect(
          codes(sortable({ list: 'data-stimeo--roving-orientation-value="<%= o %>"' })),
        ).not.toContain("composition-mismatch");
        expect(
          codes(sortable({ scope: 'data-stimeo--sortable-orientation-value="<%= o %>"' })),
        ).not.toContain("composition-mismatch");
      });

      it("only constrains the companion on the composition element", () => {
        // A roving elsewhere inside the sortable scope is its own composite,
        // not the handles' Tab stop — the contract must not leak onto it.
        const aside = `
          <div data-controller="stimeo--sortable">
            <ul data-stimeo--sortable-target="list" aria-label="Cards">
              <li data-stimeo--sortable-target="item">A</li>
            </ul>
            <div data-controller="stimeo--roving">
              <button type="button" data-stimeo--roving-target="item">B</button>
            </div>
          </div>`;
        expect(codes(aside)).not.toContain("composition-mismatch");
      });

      it("is suppressible via data-stimeo-ignore on the element", () => {
        expect(codes(sortable({ list: 'data-stimeo-ignore="composition-mismatch"' }))).toEqual([]);
      });
    });

    describe("requirements conditioned on the controller's own value", () => {
      // A toolbar's `aria-orientation` is the author's job, but only in the
      // vertical configuration: `horizontal` is the implicit ARIA default, so an
      // unconditional rule would reject every correct horizontal toolbar.
      const toolbar = ({ orientation = "", aria = "" } = {}) => `
        <div data-controller="stimeo--toolbar" role="toolbar" aria-label="Format"
             ${orientation} ${aria}>
          <button type="button" data-stimeo--toolbar-target="control">B</button>
        </div>`;

      it("stays silent in the default configuration", () => {
        expect(codes(toolbar())).toEqual([]);
      });

      it("stays silent when the value is authored as the default", () => {
        expect(
          codes(toolbar({ orientation: 'data-stimeo--toolbar-orientation-value="horizontal"' })),
        ).toEqual([]);
      });

      it("requires the attribute once the value arms the rule", () => {
        const d = checkSource(
          toolbar({ orientation: 'data-stimeo--toolbar-orientation-value="vertical"' }),
          manifest,
        ).find((x) => x.code === "missing-aria");
        expect(d?.severity).toBe("error");
        expect(d?.message).toContain("aria-orientation");
        expect(d?.suggestion).toContain('aria-orientation="vertical"');
      });

      it("accepts the armed configuration once the attribute is there", () => {
        expect(
          codes(
            toolbar({
              orientation: 'data-stimeo--toolbar-orientation-value="vertical"',
              aria: 'aria-orientation="vertical"',
            }),
          ),
        ).toEqual([]);
      });

      it("still checks the value of an attribute the condition armed", () => {
        const d = checkSource(
          toolbar({
            orientation: 'data-stimeo--toolbar-orientation-value="vertical"',
            aria: 'aria-orientation="horizontal"',
          }),
          manifest,
        ).find((x) => x.code === "invalid-aria-value");
        expect(d?.message).toContain('aria-orientation="horizontal"');
      });

      it("skips the requirement when the deciding value is ERB-generated", () => {
        // Undecidable, not absent: the page may render either configuration, so
        // reporting would invent a violation half the time.
        expect(
          codes(toolbar({ orientation: 'data-stimeo--toolbar-orientation-value="<%= axis %>"' })),
        ).toEqual([]);
      });

      it("treats a partly interpolated value as undecidable, not as its literal remnant", () => {
        // Neutralization blanks the ERB tag in place, so the leftover text reads
        // as a whole value and would arm the rule against markup whose rendered
        // value nobody has seen. Only "the value is ERB-touched at all" is a
        // sound reading here.
        expect(
          codes(
            toolbar({
              orientation: 'data-stimeo--toolbar-orientation-value="<%= prefix %>vertical"',
            }),
          ),
        ).toEqual([]);
      });
    });

    describe("required companion controllers", () => {
      // The More wrapper is a menu the overflow controller only fills; without
      // the menu controller the banked items are unreachable, and nothing else
      // in the schema notices because there is no companion to check.
      const overflow = (more: string, menu = "") => `
        <nav data-controller="stimeo--overflow-menu" aria-label="Actions">
          <div data-stimeo--overflow-menu-target="items"><button type="button">Save</button></div>
          <div data-stimeo--overflow-menu-target="more" ${more} hidden>
            <button type="button" id="more" aria-haspopup="menu" aria-expanded="false"
                    data-action="click->stimeo--menu#toggle" ${menu ? 'data-stimeo--menu-target="trigger"' : ""}>More</button>
            ${menu}
          </div>
        </nav>`;
      /** The wired form: Menu present, with the targets its own contract requires. */
      const wired =
        '<div role="menu" aria-labelledby="more" data-stimeo--menu-target="menu" hidden></div>';

      it("accepts the documented composition", () => {
        expect(codes(overflow('data-controller="stimeo--menu"', wired))).toEqual([]);
      });

      it("flags a More wrapper that never declares the menu controller", () => {
        const all = checkSource(overflow(""), manifest);
        expect(all.filter((x) => x.code === "missing-companion")).toHaveLength(1);
        const [d] = all;
        expect(d?.severity).toBe("error");
        expect(d?.message).toContain('"stimeo--menu"');
        expect(d?.suggestion).toContain('data-controller="stimeo--menu"');
      });

      it("skips an ERB-generated data-controller", () => {
        expect(codes(overflow('data-controller="<%= controllers %>"'))).not.toContain(
          "missing-companion",
        );
      });

      it("leaves the companion undecided on a tag whose attributes are generated", () => {
        expect(codes(overflow("<%= attrs %>"))).not.toContain("missing-companion");
        expect(codes(overflow('<%= "inert" if closed %>'))).toContain("missing-companion");
        // A controller list that is written down is judged whatever stands beside it.
        expect(codes(overflow('data-controller="x" <%= attrs %>'))).toContain("missing-companion");
      });

      it("is suppressible via data-stimeo-ignore on the element", () => {
        expect(codes(overflow('data-stimeo-ignore="missing-companion"'))).toEqual([]);
      });
    });

    describe("reverse-direction target declarations", () => {
      // The failure no forward rule can see: markup that a screen reader
      // announces as part of the tree, but which the controller never manages
      // because it is absent from the target set every forward rule reads.
      const tree = (extra = "") => `
        <ul data-controller="stimeo--tree-view" role="tree" aria-label="Files">
          <li role="treeitem" aria-selected="false" tabindex="0"
              data-stimeo--tree-view-target="item">a</li>
          ${extra}
        </ul>`;

      it("accepts treeitems that are declared items", () => {
        expect(codes(tree())).toEqual([]);
      });

      it("flags a treeitem that was never declared as an item target", () => {
        const all = checkSource(
          tree(`<li role="treeitem" aria-selected="false" tabindex="-1">b</li>`),
          manifest,
        );
        expect(all.filter((x) => x.code === "undeclared-target")).toHaveLength(1);
        const [d] = all;
        expect(d?.severity).toBe("error");
        expect(d?.message).toContain('role="treeitem"');
        expect(d?.suggestion).toContain('data-stimeo--tree-view-target="item"');
      });

      it("flags a treeitem declared as the wrong target", () => {
        expect(
          codes(
            tree(
              `<li role="treeitem" aria-selected="false" data-stimeo--tree-view-target="group">b</li>`,
            ),
          ),
        ).toContain("undeclared-target");
      });

      it("credits the nearest enclosing tree, so a nested item is judged once", () => {
        // Both scopes enclose the inner element, so without nearest-owner
        // resolution the same treeitem is reported twice — once per tree.
        const nested = `
          <ul data-controller="stimeo--tree-view" role="tree" aria-label="Outer">
            <li role="treeitem" aria-selected="false" tabindex="0"
                data-stimeo--tree-view-target="item">a
              <ul data-controller="stimeo--tree-view" role="tree" aria-label="Inner">
                <li role="treeitem" aria-selected="false" tabindex="-1">b</li>
              </ul>
            </li>
          </ul>`;
        expect(
          checkSource(nested, manifest).filter((x) => x.code === "undeclared-target"),
        ).toHaveLength(1);
      });

      it("skips an ERB-generated role", () => {
        expect(codes(tree(`<li role="<%= role %>" aria-selected="false">b</li>`))).not.toContain(
          "undeclared-target",
        );
      });

      it("is suppressible via data-stimeo-ignore on the element", () => {
        expect(
          codes(
            tree(
              `<li role="treeitem" aria-selected="false" data-stimeo-ignore="undeclared-target">b</li>`,
            ),
          ),
        ).toEqual([]);
      });
    });

    describe("requirements conditioned on the element's own contents", () => {
      // A menu the consumer fills asynchronously is supported markup, but
      // `role="menu"` requires owned menuitems — so the author declares the
      // temporary absence, and only while the menu is structurally empty.
      const menubar = ({ empty = "", filled = 'aria-busy="true"' } = {}) => `
        <div data-controller="stimeo--menubar" role="menubar" aria-label="Main">
          <button id="t-file" role="menuitem" aria-controls="m-file" data-stimeo--menubar-target="top">File</button>
          <ul id="m-file" role="menu" aria-labelledby="t-file" data-stimeo--menubar-target="menu" ${filled} hidden>
            <li role="none"><button role="menuitem" tabindex="-1"
                    data-stimeo--menubar-target="item">New</button></li>
          </ul>
          <button id="t-recent" role="menuitem" aria-controls="m-recent" data-stimeo--menubar-target="top">Recent</button>
          <ul id="m-recent" role="menu" aria-labelledby="t-recent" data-stimeo--menubar-target="menu" ${empty} hidden></ul>
        </div>`;

      it("accepts an empty menu that declares the absence, next to a filled one", () => {
        expect(codes(menubar({ empty: 'aria-busy="true"', filled: "" }))).toEqual([]);
      });

      it("requires the attribute on a menu that holds no items", () => {
        const all = checkSource(menubar({ empty: "", filled: "" }), manifest);
        const missing = all.filter((x) => x.code === "missing-aria");
        expect(missing).toHaveLength(1);
        expect(missing[0]?.severity).toBe("error");
        expect(missing[0]?.message).toContain("aria-busy");
        expect(missing[0]?.suggestion).toContain('aria-busy="true"');
      });

      it("judges each element separately, not the scope as a whole", () => {
        // The filled menu must stay silent while its empty sibling is reported —
        // a scope-level condition could not tell the two apart.
        const source = menubar({ empty: "", filled: "" });
        const line = checkSource(source, manifest).find((x) => x.code === "missing-aria")?.line;
        expect(source.split("\n")[line ? line - 1 : 0]).toContain("m-recent");
      });

      it("still checks the value on a menu the condition armed", () => {
        const d = checkSource(menubar({ empty: 'aria-busy="false"', filled: "" }), manifest).find(
          (x) => x.code === "invalid-aria-value",
        );
        expect(d?.message).toContain('aria-busy="false"');
      });

      it("does not count disabled menu items as absent", () => {
        // A menu whose items exist but are all disabled is structurally
        // satisfied — the requirement is about the items being *there*.
        const disabled = `
          <div data-controller="stimeo--menubar" role="menubar" aria-label="Main">
            <button id="t-file" role="menuitem" aria-controls="m-file" data-stimeo--menubar-target="top">File</button>
            <ul id="m-file" role="menu" aria-labelledby="t-file" data-stimeo--menubar-target="menu" hidden>
              <li role="none"><button role="menuitem" tabindex="-1" disabled
                      data-stimeo--menubar-target="item">New</button></li>
            </ul>
          </div>`;
        expect(codes(disabled)).toEqual([]);
      });

      it("accepts a menubar whose only menu is empty and declares itself busy", () => {
        // The wholly-async case the requirement exists for. Requiring `item`
        // scope-wide would reject it before this rule ever ran, so the two
        // contracts have to agree: emptiness is judged per menu, not per scope.
        const async = `
          <div data-controller="stimeo--menubar" role="menubar" aria-label="Main">
            <button id="t-file" role="menuitem" aria-controls="m-file" data-stimeo--menubar-target="top">File</button>
            <ul id="m-file" role="menu" aria-busy="true" aria-labelledby="t-file"
                data-stimeo--menubar-target="menu" hidden></ul>
          </div>`;
        expect(codes(async)).toEqual([]);
      });

      it("still reports the only menu when it is empty without declaring it", () => {
        // The scope asks for no `item` target, so an empty menu with no
        // `aria-busy` is reported by the per-menu rule instead.
        const silent = `
          <div data-controller="stimeo--menubar" role="menubar" aria-label="Main">
            <button id="t-file" role="menuitem" aria-controls="m-file" data-stimeo--menubar-target="top">File</button>
            <ul id="m-file" role="menu" aria-labelledby="t-file" data-stimeo--menubar-target="menu" hidden></ul>
          </div>`;
        expect(codes(silent)).toEqual(["missing-aria"]);
      });

      it("is suppressible via data-stimeo-ignore on the element", () => {
        expect(codes(menubar({ empty: 'data-stimeo-ignore="missing-aria"', filled: "" }))).toEqual(
          [],
        );
      });
    });

    // A text field whose controller draws its own suggestion list also gets the
    // browser's list of earlier entries, unless `autocomplete` says otherwise.
    describe("the browser's own suggestion list", () => {
      /** Each input target with everything but the attribute under test. */
      const FIELDS = [
        ["stimeo--combobox", ""],
        ["stimeo--multi-select", ""],
        ["stimeo--command-palette", 'aria-label="Search"'],
      ] as const;
      const field = (identifier: string, attributes: string) =>
        `<input role="combobox" aria-autocomplete="list" ${attributes}
                data-${identifier}-target="input">`;
      const about = (identifier: string, input: string) =>
        checkSource(`<div data-controller="${identifier}">${input}</div>`, manifest).filter(
          (d) => d.code === "missing-aria",
        );

      it.each(FIELDS)("warns when the input of %s has no autocomplete", (identifier, name) => {
        expect(about(identifier, field(identifier, name))).toEqual([
          expect.objectContaining({
            severity: "warning",
            message: `"${identifier}" recommends autocomplete on its "input" target.`,
            suggestion:
              'Add autocomplete="off" to the input target, or its purpose value where the field collects information about the user (for example, autocomplete="country-name").',
          }),
        ]);
      });

      it.each(FIELDS)("accepts any written autocomplete on %s", (identifier, name) => {
        // A field for the user's own data keeps its purpose value, so the rule
        // asks for a decision and not for one particular answer.
        for (const value of ["off", "on", "email", "section-a shipping country-name"]) {
          expect(
            about(identifier, field(identifier, `${name} autocomplete="${value}"`)),
            value,
          ).toEqual([]);
        }
      });

      it.each(FIELDS)("reports an empty autocomplete on %s as unanswered", (identifier, name) => {
        // An empty attribute is the same as none: the browser decides.
        const [diagnostic, ...rest] = about(
          identifier,
          field(identifier, `${name} autocomplete=""`),
        );
        expect(rest).toEqual([]);
        expect(diagnostic).toMatchObject({ severity: "warning" });
        expect(diagnostic?.message).toContain("autocomplete is empty");
      });

      it.each(FIELDS)("stays silent where %s renders the input at runtime", (identifier, name) => {
        expect(
          about(identifier, field(identifier, `${name} autocomplete="<%= purpose %>"`)),
        ).toEqual([]);
        expect(
          about(
            identifier,
            `<%= text_field_tag :q, nil, data: { "${identifier}-target": "input" } %>`,
          ),
        ).toEqual([]);
        for (const attributes of [
          "<%= attrs %>",
          "<%= tag.attributes(autocomplete: purpose) %>",
          `<%= 'autocomplete="off"'.html_safe %>`,
          `autocomplete="" <%= attrs %>`,
        ]) {
          expect(about(identifier, field(identifier, `${name} ${attributes}`)), attributes).toEqual(
            [],
          );
        }
      });

      it.each(FIELDS)("still warns on %s beside a word that sets no value", (identifier, name) => {
        expect(
          about(identifier, field(identifier, `${name} <%= "disabled" if closed %>`)),
        ).toHaveLength(1);
      });
    });

    // ARIA levels its accessible-name requirements — required, recommended, and
    // conditional on the rest of the page. The rules mirror those levels rather
    // than collapsing them into one severity, so the check says "broken" only
    // where ARIA does.
    describe("accessible-name requirement levels", () => {
      const missingAria = (source: string): Diagnostic[] =>
        checkSource(source, manifest).filter((d) => d.code === "missing-aria");

      it("reports a required name as an error", () => {
        const missing = missingAria(`
          <ul data-controller="stimeo--tree-view" role="tree">
            <li role="treeitem" data-stimeo--tree-view-target="item">A</li>
          </ul>`);
        expect(missing).toHaveLength(1);
        expect(missing[0]?.severity).toBe("error");
        expect(missing[0]?.message).toContain("requires");
      });

      it("leaves a name undecided on a tag whose attributes are generated", () => {
        const tree = (attributes: string) => `
          <ul data-controller="stimeo--tree-view" role="tree" ${attributes}>
            <li role="treeitem" data-stimeo--tree-view-target="item">A</li>
          </ul>`;
        expect(missingAria(tree("<%= label %>"))).toEqual([]);
        expect(missingAria(tree('<%= "hidden" unless ready %>'))).toHaveLength(1);
        // A value that is written down is judged whatever stands beside it.
        const list = `<ul data-controller="stimeo--tree-view" role="list" <%= label %>></ul>`;
        expect(codes(list)).toContain("invalid-aria-value");
      });

      it("reports a recommended name as a warning, and words it as a recommendation", () => {
        const missing = missingAria(`
          <div data-controller="stimeo--toolbar" role="toolbar">
            <button data-stimeo--toolbar-target="control">Bold</button>
          </div>`);
        expect(missing).toHaveLength(1);
        expect(missing[0]?.severity).toBe("warning");
        // The verb is the part a reader acts on: "requires" here would misstate
        // the contract as firmly as the wrong severity would.
        expect(missing[0]?.message).toContain("recommends");
        expect(missing[0]?.message).not.toContain("requires");
      });

      describe("elements with native naming paths", () => {
        const grid = (tag: string) =>
          `<${tag} data-controller="stimeo--data-grid" role="grid"></${tag}>`;

        it("exempts a table from the explicit grid name check", () => {
          /** A caption can supply the name. */
          expect(missingAria(grid("table"))).toHaveLength(0);
        });

        it("stays armed on the spelling with no native naming path", () => {
          const missing = missingAria(grid("div"));
          expect(missing).toHaveLength(1);
          expect(missing[0]?.severity).toBe("error");
        });

        it("exempts a fieldset radiogroup but not a div one", () => {
          const radios = (tag: string) => `
            <${tag} data-controller="stimeo--radio-group" role="radiogroup">
              <div role="radio" data-stimeo--radio-group-target="radio">A</div>
            </${tag}>`;
          expect(missingAria(radios("fieldset"))).toHaveLength(0);
          expect(missingAria(radios("div"))).toHaveLength(1);
        });

        it("exempts a native input combobox while still requiring the popup's name", () => {
          const missing = missingAria(`
            <div data-controller="stimeo--combobox">
              <input role="combobox" aria-autocomplete="list" autocomplete="off"
                     data-stimeo--combobox-target="input">
              <ul role="listbox" data-stimeo--combobox-target="list"></ul>
            </div>`);
          // The input is exempt (a <label for> may sit in another partial); the
          // listbox is a plain <ul> with no such path and stays required.
          expect(missing).toHaveLength(1);
          expect(missing[0]?.message).toContain('"list" target');
        });

        it("still requires the name when the combobox is not a native control", () => {
          // The exemption is the tag's, not the role's: a div spelling of the
          // same combobox has no <label for> to reach and stays checked.
          const missing = missingAria(`
            <div data-controller="stimeo--combobox">
              <div role="combobox" aria-autocomplete="list" autocomplete="off"
                   data-stimeo--combobox-target="input"></div>
              <ul role="listbox" aria-label="Fruit" data-stimeo--combobox-target="list"></ul>
            </div>`);
          expect(missing).toHaveLength(1);
          expect(missing[0]?.message).toContain('"input" target');
          expect(missing[0]?.severity).toBe("error");
        });
      });

      it("requires a name on the listbox a trigger opens", () => {
        const missing = missingAria(`
          <div data-controller="stimeo--listbox">
            <span id="l">Fruit</span>
            <button role="combobox" aria-labelledby="l v" data-stimeo--listbox-target="trigger">
              <span id="v" data-stimeo--listbox-target="value">Apple</span>
            </button>
            <ul role="listbox" data-stimeo--listbox-target="list" hidden>
              <li role="option" data-stimeo--listbox-target="option">Apple</li>
            </ul>
          </div>`);
        expect(missing).toHaveLength(1);
        expect(missing[0]?.message).toContain('"list" target');
        expect(missing[0]?.severity).toBe("error");
      });

      it("recommends a name on the menubar itself, not only on its menus", () => {
        const missing = missingAria(`
          <div data-controller="stimeo--menubar" role="menubar">
            <button id="t" role="menuitem" aria-controls="m" data-stimeo--menubar-target="top">File</button>
            <ul id="m" role="menu" aria-labelledby="t" data-stimeo--menubar-target="menu" hidden>
              <li role="none"><button role="menuitem" tabindex="-1"
                      data-stimeo--menubar-target="item">New</button></li>
            </ul>
          </div>`);
        expect(missing).toHaveLength(1);
        expect(missing[0]?.message).toContain("scope element");
        expect(missing[0]?.severity).toBe("warning");
      });

      it("requires a name on every carousel slide", () => {
        const missing = missingAria(`
          <div data-controller="stimeo--carousel" aria-roledescription="carousel" aria-label="Photos">
            <div role="tabpanel" aria-roledescription="slide"
                 data-stimeo--carousel-target="slide">One</div>
          </div>`);
        expect(missing).toHaveLength(1);
        expect(missing[0]?.message).toContain('"slide" target');
        expect(missing[0]?.severity).toBe("error");
      });

      describe("levels that depend on the rest of the file", () => {
        const toolbar = `<div data-controller="stimeo--toolbar" role="toolbar"></div>`;

        it("leaves a lone toolbar at the recommended level", () => {
          const missing = missingAria(toolbar);
          expect(missing).toHaveLength(1);
          expect(missing[0]?.severity).toBe("warning");
        });

        it("escalates to an error once the file holds a second toolbar", () => {
          const missing = missingAria(`${toolbar}\n${toolbar}`);
          expect(missing).toHaveLength(2);
          expect(missing.every((d) => d.severity === "error")).toBe(true);
        });

        it("counts the role, not the controller, when deciding to escalate", () => {
          // A second toolbar that is not a Stimeo scope still makes the pair
          // indistinguishable, which is the condition ARIA actually states.
          const missing = missingAria(`${toolbar}\n<div role="toolbar"></div>`);
          expect(missing).toHaveLength(1);
          expect(missing[0]?.severity).toBe("error");
        });

        it("does not escalate on a partly ERB-generated role", () => {
          // Neutralization blanks the tag but preserves offsets, so
          // `role="<%= p %>toolbar"` trims back to a literal-looking "toolbar".
          // Reading that remnant would escalate the level on a guess — the same
          // trap the cardinality counts and target names already avoid.
          const missing = missingAria(`${toolbar}\n<div role="<%= p %>toolbar"></div>`);
          expect(missing).toHaveLength(1);
          expect(missing[0]?.severity).toBe("warning");
        });

        it("leaves a lone separator unchecked and arms on the second", () => {
          // tabindex is not decoration here: the contract makes the splitter a
          // Tab stop, and the condition counts only what a user can reach.
          const separators = (count: number) => `
            <div data-controller="stimeo--resizable">
              ${'<div role="separator" tabindex="0" data-stimeo--resizable-target="separator"></div>'.repeat(count)}
            </div>`;
          // Discretionary alone: a single splitter is unambiguous, so demanding
          // a name would add an announcement the user gains nothing from.
          expect(missingAria(separators(1))).toHaveLength(0);
          const armed = missingAria(separators(2));
          expect(armed).toHaveLength(2);
          expect(armed.every((d) => d.severity === "warning")).toBe(true);
        });

        it("does not arm on a separator the user cannot reach", () => {
          // ARIA qualifies this condition by focusability: a decorative
          // `hr role="separator"` is not somewhere focus can land, so it never
          // creates the ambiguity a name would resolve. Counting every carrier
          // of the role would warn about a page with one reachable splitter.
          const withDecorative = `
            <div data-controller="stimeo--resizable">
              <div role="separator" tabindex="0" data-stimeo--resizable-target="separator"></div>
            </div>
            <hr role="separator">`;
          expect(missingAria(withDecorative)).toHaveLength(0);
        });
      });
    });

    describe("authored attributes that may be stale", () => {
      const menu = (busy: string) => `
        <div data-controller="stimeo--menubar" role="menubar" aria-label="Main">
          <button id="t-file" role="menuitem" aria-controls="m-file" data-stimeo--menubar-target="top">File</button>
          <ul id="m-file" role="menu" aria-labelledby="t-file" data-stimeo--menubar-target="menu" ${busy} hidden>
            <li role="none"><button role="menuitem" tabindex="-1"
                    data-stimeo--menubar-target="item">New</button></li>
          </ul>
        </div>`;

      it("warns when a filled menu still declares itself busy", () => {
        const all = checkSource(menu('aria-busy="true"'), manifest);
        const forbidden = all.filter((x) => x.code === "forbidden-aria");
        expect(forbidden).toHaveLength(1);
        // Warning, not error: one file at one instant cannot separate a stale
        // declaration from a menu still streaming its items in.
        expect(forbidden[0]?.severity).toBe("warning");
        expect(forbidden[0]?.message).toContain("aria-busy");
        expect(forbidden[0]?.suggestion).toBe(
          "If the menu has finished loading, remove aria-busy. Keep it while more items are being added.",
        );
      });

      it("stays silent for the value that is not forbidden", () => {
        expect(codes(menu('aria-busy="false"'))).not.toContain("forbidden-aria");
      });

      it("stays silent when the attribute is absent", () => {
        expect(codes(menu(""))).toEqual([]);
      });

      it("skips an ERB-generated value when the rule names specific ones", () => {
        expect(codes(menu('aria-busy="<%= loading %>"'))).not.toContain("forbidden-aria");
      });

      it("is suppressible via data-stimeo-ignore on the element", () => {
        expect(codes(menu('aria-busy="true" data-stimeo-ignore="forbidden-aria"'))).toEqual([]);
      });
    });

    describe("set-level cardinality", () => {
      it("flags the second authored checked radio that connect discards", () => {
        const source = `
          <div data-controller="stimeo--radio-group" role="radiogroup" aria-label="Plan">
            <div role="radio" aria-checked="true"
                 data-stimeo--radio-group-target="radio">Basic</div>
            <div role="radio" aria-checked="true"
                 data-stimeo--radio-group-target="radio">Pro</div>
          </div>`;
        const violations = checkSource(source, manifest).filter(
          (entry) => entry.code === "cardinality-violation",
        );

        expect(violations).toHaveLength(1);
        expect(violations[0]?.message).toContain("at most 1");
        expect(violations[0]?.message).toContain("but found 2");
        expect(violations[0]?.suggestion).toContain("first checked radio in DOM order");
      });

      describe("optional checkbox parent", () => {
        const checkbox = (parents: string) => `
          <div data-controller="stimeo--checkbox">
            ${parents}
            <input type="checkbox" data-stimeo--checkbox-target="child">
          </div>`;
        const parent = (label: string) => `
          <label><input type="checkbox" data-stimeo--checkbox-target="parent">${label}</label>`;

        it("accepts child-only and one-parent groups", () => {
          expect(codes(checkbox(""))).toEqual([]);
          expect(codes(checkbox(parent("All")))).toEqual([]);
        });

        it("flags a second parent target", () => {
          const all = checkSource(checkbox(`${parent("All")}${parent("Secondary")}`), manifest);
          const violations = all.filter((x) => x.code === "cardinality-violation");
          expect(violations).toHaveLength(1);
          expect(violations[0]?.message).toContain("at most 1");
          expect(violations[0]?.message).toContain("but found 2");
          expect(violations[0]?.suggestion).toContain("at most one");
        });
      });

      it("flags a second form-field control target", () => {
        const source = `
          <div data-controller="stimeo--form-field">
            <input aria-label="Email" data-stimeo--form-field-target="control">
            <input aria-label="Confirmation" data-stimeo--form-field-target="control">
          </div>`;
        const violations = checkSource(source, manifest).filter(
          (entry) => entry.code === "cardinality-violation",
        );

        expect(violations).toHaveLength(1);
        expect(violations[0]?.message).toContain("at most 1");
        expect(violations[0]?.suggestion).toContain("exactly one");
      });

      // A second authored selection is normalized away on connect (first in DOM
      // order wins), so the source is the last place the mistake is visible.
      const tabs = (second: string, third = "") => `
        <div data-controller="stimeo--tabs">
          <div role="tablist" aria-label="Sections" data-stimeo--tabs-target="list">
            <button role="tab" aria-selected="true" data-stimeo--tabs-target="tab">A</button>
            <button role="tab" aria-selected="${second}" data-stimeo--tabs-target="tab">B</button>
            ${third}
          </div>
          <div role="tabpanel" aria-label="A" data-stimeo--tabs-target="panel">A</div>
          <div role="tabpanel" aria-label="B" data-stimeo--tabs-target="panel" hidden>B</div>
        </div>`;

      it("accepts a single selected element", () => {
        expect(codes(tabs("false"))).toEqual([]);
      });

      it("flags a second selected element and anchors on the one that is dropped", () => {
        const source = tabs("true");
        const all = checkSource(source, manifest);
        const violations = all.filter((x) => x.code === "cardinality-violation");
        expect(violations).toHaveLength(1);
        const [d] = violations;
        expect(d?.severity).toBe("error");
        expect(d?.message).toContain("at most 1");
        expect(d?.message).toContain("but found 2");
        // The *second* tab is the one connect deselects, so it is what the
        // author has to change — anchoring on the first would name the keeper.
        expect(source.split("\n")[d ? d.line - 1 : 0]).toContain(">B<");
      });

      it("does not count an ERB-generated value as a match", () => {
        // Under-counting is the safe direction: it can hide a violation but
        // never invent one, whereas a rendered "true" is a guess either way.
        expect(codes(tabs("<%= selected %>"))).not.toContain("cardinality-violation");
      });

      it("does not read a partly interpolated value as its literal remnant", () => {
        // Neutralization blanks the ERB tag in place, so `<%= prefix %>true`
        // trims to a bare "true" and would be counted as a second definite
        // selection — fabricating a violation the rendering may never produce.
        // The deciding-value condition already refuses to read such a remnant;
        // the count has to refuse it too.
        expect(codes(tabs("<%= prefix %>true"))).not.toContain("cardinality-violation");
      });

      it("still flags a definite over-count beside an ERB-generated value", () => {
        // The two literal `true`s are selected in every rendering, so waving the
        // whole count off as undecidable would forfeit a certain violation —
        // and `aria-selected="<%= … %>"` is ordinary Rails, so that stance would
        // switch the rule off across most real markup.
        const source = tabs(
          "true",
          `<button role="tab" aria-selected="<%= c %>" data-stimeo--tabs-target="tab">C</button>`,
        );
        expect(
          checkSource(source, manifest).filter((x) => x.code === "cardinality-violation"),
        ).toHaveLength(1);
      });

      it("is suppressible via data-stimeo-ignore", () => {
        const source = tabs("true").replace(
          'aria-selected="true" data-stimeo--tabs-target="tab">B',
          'aria-selected="true" data-stimeo-ignore="cardinality-violation" data-stimeo--tabs-target="tab">B',
        );
        expect(codes(source)).toEqual([]);
      });

      describe("conditioned on the controller's own value", () => {
        const grid = (selection: string) => `
          <table data-controller="stimeo--data-grid" role="grid" aria-label="Rows" ${selection}>
            <thead><tr><th role="columnheader" data-stimeo--data-grid-target="columnHeader"
                          tabindex="0">Name</th></tr></thead>
            <tbody>
              <tr role="row" aria-selected="true" data-stimeo--data-grid-target="row">
                <td role="gridcell" data-stimeo--data-grid-target="cell" tabindex="-1">a</td>
              </tr>
              <tr role="row" aria-selected="true" data-stimeo--data-grid-target="row">
                <td role="gridcell" data-stimeo--data-grid-target="cell" tabindex="-1">b</td>
              </tr>
            </tbody>
          </table>`;

        it("bounds the count only in the single-selection configuration", () => {
          expect(codes(grid('data-stimeo--data-grid-selection-value="single"'))).toContain(
            "cardinality-violation",
          );
        });

        it("allows several when the configuration is multiple", () => {
          expect(codes(grid('data-stimeo--data-grid-selection-value="multiple"'))).not.toContain(
            "cardinality-violation",
          );
        });

        it("stays disarmed on the declared default", () => {
          expect(codes(grid(""))).not.toContain("cardinality-violation");
        });

        it("skips an ERB-generated deciding value", () => {
          expect(codes(grid('data-stimeo--data-grid-selection-value="<%= mode %>"'))).not.toContain(
            "cardinality-violation",
          );
        });
      });

      describe("counted per container target", () => {
        // A hoverArea stands in for the one trigger it wraps: hovering an area
        // holding several always resolves to the first, silently.
        const item = (id: string) => `
          <button data-stimeo--navigation-menu-target="trigger" aria-expanded="false"
                  aria-controls="${id}">P</button>
          <div id="${id}" data-stimeo--navigation-menu-target="panel" hidden>
            <a href="/a">A</a>
          </div>`;
        const nav = (inner: string) => `
          <nav data-controller="stimeo--navigation-menu" aria-label="Main"
               data-stimeo--navigation-menu-open-on-hover-value="true">
            <ul>${inner}</ul>
          </nav>`;

        it("accepts a wrapper holding exactly one trigger", () => {
          expect(
            codes(nav(`<li data-stimeo--navigation-menu-target="hoverArea">${item("p1")}</li>`)),
          ).toEqual([]);
        });

        it("flags a wrapper holding several triggers", () => {
          const all = checkSource(
            nav(
              `<li data-stimeo--navigation-menu-target="hoverArea">${item("p1")}${item("p2")}</li>`,
            ),
            manifest,
          );
          const violations = all.filter((x) => x.code === "cardinality-violation");
          expect(violations).toHaveLength(1);
          expect(violations[0]?.message).toContain("at most 1");
          expect(violations[0]?.message).toContain('per "hoverArea" target');
          expect(violations[0]?.suggestion).toContain("exactly one trigger");
        });

        it("flags a wrapper holding no trigger at all", () => {
          const all = checkSource(
            nav(
              `<li data-stimeo--navigation-menu-target="hoverArea"><span>Nothing</span></li>
               <li>${item("p1")}</li>`,
            ),
            manifest,
          );
          const violations = all.filter((x) => x.code === "cardinality-violation");
          expect(violations).toHaveLength(1);
          expect(violations[0]?.message).toContain("at least 1");
          expect(violations[0]?.message).toContain("but found 0");
        });

        it("counts each wrapper separately", () => {
          // Two correct wrappers must not be summed into one over-count.
          expect(
            codes(
              nav(
                `<li data-stimeo--navigation-menu-target="hoverArea">${item("p1")}</li>
                 <li data-stimeo--navigation-menu-target="hoverArea">${item("p2")}</li>`,
              ),
            ),
          ).toEqual([]);
        });

        it("ignores triggers outside the wrapper", () => {
          expect(
            codes(
              nav(
                `<li data-stimeo--navigation-menu-target="hoverArea">${item("p1")}</li>
                 <li>${item("p2")}</li>`,
              ),
            ),
          ).toEqual([]);
        });
      });
    });

    describe("ARIA idref resolution", () => {
      it("warns on a dangling reference with a nearest-id suggestion", () => {
        const source = validDialog.replace('aria-labelledby="t"', 'aria-labelledby="tt"');
        const d = checkSource(source, manifest).find((x) => x.code === "unresolved-idref");
        expect(d?.severity).toBe("warning");
        expect(d?.message).toContain('references id "tt"');
        expect(d?.suggestion).toBe('Did you mean "t"?');
      });

      it("skips an ERB-generated reference beside a static id", () => {
        const source = `
          <div data-controller="stimeo--tabs">
            <div role="tablist" aria-label="Generated tabs"
                 data-stimeo--tabs-target="list">
              <button role="tab" aria-controls="panel-<%= i %>"
                      data-stimeo--tabs-target="tab">A</button>
            </div>
            <div role="tabpanel" id="static-panel" data-stimeo--tabs-target="panel">A</div>
          </div>`;
        expect(codes(source)).not.toContain("unresolved-idref");
      });

      it("does not resolve a static reference through an ERB-generated id", () => {
        const source = `
          <div data-controller="stimeo--tabs">
            <div role="tablist" aria-label="Generated tabs"
                 data-stimeo--tabs-target="list">
              <button role="tab" aria-controls="panel-"
                      data-stimeo--tabs-target="tab">A</button>
            </div>
            <div role="tabpanel" id="panel-<%= i %>" data-stimeo--tabs-target="panel">A</div>
          </div>`;
        const diagnostics = checkSource(source, manifest).filter(
          (d) => d.code === "unresolved-idref",
        );

        expect(diagnostics).toMatchObject([
          {
            severity: "warning",
            message:
              'aria-controls references id "panel-", but no element in this file declares it.',
          },
        ]);
      });
    });

    describe("suppression (data-stimeo-ignore)", () => {
      it("suppresses a listed code for the subtree and keeps others", () => {
        const bare = `
          <div data-controller="stimeo--tabs">
            <div role="tablist" aria-label="Sections" data-stimeo--tabs-target="list">
              <button aria-controls="missing-panel" data-stimeo--tabs-target="tab">A</button>
            </div>
            <div aria-label="A" data-stimeo--tabs-target="panel">A</div>
          </div>`;
        const diagnostics = checkSource(bare, manifest);
        expect(diagnostics.filter((d) => d.code === "missing-aria")).toHaveLength(2);
        const otherDiagnostics = diagnostics.filter((d) => d.code !== "missing-aria");
        expect(otherDiagnostics).toMatchObject([
          {
            code: "unresolved-idref",
            severity: "warning",
            message:
              'aria-controls references id "missing-panel", but no element in this file declares it.',
          },
        ]);
        expect(
          checkSource(
            bare.replace(
              'data-controller="stimeo--tabs"',
              'data-controller="stimeo--tabs" data-stimeo-ignore="missing-aria"',
            ),
            manifest,
          ),
        ).toEqual(otherDiagnostics);
        expect(
          checkSource(
            bare.replace(
              'data-controller="stimeo--tabs"',
              'data-controller="stimeo--tabs" data-stimeo-ignore="unresolved-idref"',
            ),
            manifest,
          ),
        ).toEqual(diagnostics.filter((d) => d.code !== "unresolved-idref"));
      });

      it("suppresses everything under an empty-valued ignore", () => {
        expect(
          codes(`<div data-stimeo-ignore=""><div data-controller="stimeo--tabs"></div></div>`),
        ).toEqual([]);
      });

      it("spell-checks the ignore list itself, unsuppressibly", () => {
        const d = checkSource(`<div data-stimeo-ignore="missin-aria"></div>`, manifest).find(
          (x) => x.code === "unknown-ignore-code",
        );
        expect(d?.severity).toBe("warning");
        expect(d?.message).toBe('Unknown diagnostic code "missin-aria" in data-stimeo-ignore.');
        expect(d?.suggestion).toBe('Did you mean "missing-aria"?');
      });
    });
  });

  describe("stage 2 — a label pair inside one host", () => {
    const readMore = (trigger: string) => `
    <div data-controller="stimeo--read-more">
      <div data-stimeo--read-more-target="content">…</div>
      ${trigger}
    </div>`;
    const halves = `<span data-stimeo--read-more-target="collapsedLabel">More</span>
            <span data-stimeo--read-more-target="expandedLabel" hidden>Less</span>`;

    it("accepts both halves inside the trigger", () => {
      const source = readMore(`<button type="button" aria-expanded="false"
              data-stimeo--read-more-target="trigger"
              data-action="click->stimeo--read-more#toggle">${halves}</button>`);

      expect(codes(source)).not.toContain("missing-conditional-target");
    });

    it("accepts a trigger with no labels at all", () => {
      const source = readMore(`<button type="button" aria-expanded="false"
              data-stimeo--read-more-target="trigger"
              data-action="click->stimeo--read-more#toggle">More</button>`);

      expect(codes(source)).not.toContain("missing-conditional-target");
    });

    // A rule without a host condition keeps its own wording, which the host branches
    // must not take over.
    it("names a plain conditional requirement without mentioning a host", () => {
      const source = `
      <div data-controller="stimeo--breadcrumb">
        <nav aria-label="Breadcrumb"><ol>
          <li data-stimeo--breadcrumb-target="collapsible">…</li>
        </ol></nav>
      </div>`;
      const found = checkSource(source, manifest).find(
        (d) => d.code === "missing-conditional-target",
      );

      expect(found?.message).toContain('has a "collapsible" target, which also requires');
      expect(found?.message).not.toContain("in the same");
      expect(found?.message).not.toContain("inside its");
    });

    it("rejects a lone half and names the host it belongs in", () => {
      const source = readMore(`<button type="button" aria-expanded="false"
              data-stimeo--read-more-target="trigger"
              data-action="click->stimeo--read-more#toggle">
          <span data-stimeo--read-more-target="collapsedLabel">More</span>
        </button>`);
      const found = checkSource(source, manifest).find(
        (d) => d.code === "missing-conditional-target",
      );

      expect(found?.message).toContain('"expandedLabel"');
      expect(found?.message).toContain('in the same "trigger"');
      expect(found?.severity).toBe("error");
      expect(found?.suggestion).toContain("swaps a pair");
    });

    it("rejects halves split across two headers", () => {
      const source = `
      <div data-controller="stimeo--accordion">
        <h3><button type="button" aria-expanded="false" aria-controls="p1"
                data-stimeo--accordion-target="trigger"
                data-action="click->stimeo--accordion#toggle keydown->stimeo--accordion#onKeydown">
          <span data-stimeo--accordion-target="collapsedLabel">Open</span>
        </button></h3>
        <div id="p1" data-stimeo--accordion-target="panel" hidden>one</div>
        <h3><button type="button" aria-expanded="false" aria-controls="p2"
                data-stimeo--accordion-target="trigger"
                data-action="click->stimeo--accordion#toggle keydown->stimeo--accordion#onKeydown">
          <span data-stimeo--accordion-target="expandedLabel">Close</span>
        </button></h3>
        <div id="p2" data-stimeo--accordion-target="panel" hidden>two</div>
      </div>`;

      expect(codes(source)).toContain("missing-conditional-target");
    });

    it("accepts a pair per header when each header carries both halves", () => {
      const header = (id: string) => `
        <h3><button type="button" aria-expanded="false" aria-controls="${id}"
                data-stimeo--accordion-target="trigger"
                data-action="click->stimeo--accordion#toggle keydown->stimeo--accordion#onKeydown">
          <span data-stimeo--accordion-target="collapsedLabel">Open</span>
          <span data-stimeo--accordion-target="expandedLabel" hidden>Close</span>
        </button></h3>
        <div id="${id}" data-stimeo--accordion-target="panel" hidden>body</div>`;
      const source = `<div data-controller="stimeo--accordion">${header("p1")}${header("p2")}</div>`;

      expect(codes(source)).not.toContain("missing-conditional-target");
    });

    it("rejects an incomplete header even when another header carries a whole pair", () => {
      const header = (id: string, halves: string) => `
        <h3><button type="button" aria-expanded="false" aria-controls="${id}"
                data-stimeo--accordion-target="trigger"
                data-action="click->stimeo--accordion#toggle keydown->stimeo--accordion#onKeydown">
          ${halves}
        </button></h3>
        <div id="${id}" data-stimeo--accordion-target="panel" hidden>body</div>`;
      const whole = `<span data-stimeo--accordion-target="collapsedLabel">Open</span>
          <span data-stimeo--accordion-target="expandedLabel" hidden>Close</span>`;
      const half = `<span data-stimeo--accordion-target="collapsedLabel">Open</span>`;
      const source = `<div data-controller="stimeo--accordion">${header("p1", half)}${header("p2", whole)}</div>`;

      expect(codes(source)).toContain("missing-conditional-target");
    });

    // A half outside every host reaches no trigger at runtime, so the header that holds
    // the other one is still short of its pair.
    it("rejects a header whose counterpart sits outside every host", () => {
      const source = `
      <div data-controller="stimeo--accordion">
        <h3><button type="button" aria-expanded="false" aria-controls="p1"
                data-stimeo--accordion-target="trigger"
                data-action="click->stimeo--accordion#toggle keydown->stimeo--accordion#onKeydown">
          <span data-stimeo--accordion-target="collapsedLabel">Open</span>
        </button></h3>
        <div id="p1" data-stimeo--accordion-target="panel" hidden>body</div>
        <span data-stimeo--accordion-target="expandedLabel">Close</span>
      </div>`;

      expect(codes(source)).toContain("missing-conditional-target");
    });

    // One header rendered by a helper cannot silence the header beside it, whose own
    // pair is fully readable.
    it("still judges a readable header when another one is generated", () => {
      const source = `
      <div data-controller="stimeo--accordion">
        <%= tag.button data: { "stimeo--accordion-target": "trigger" } %>
        <span data-stimeo--accordion-target="collapsedLabel">Generated open</span>
        <h3><button type="button" aria-expanded="false" aria-controls="p2"
                data-stimeo--accordion-target="trigger"
                data-action="click->stimeo--accordion#toggle keydown->stimeo--accordion#onKeydown">
          <span data-stimeo--accordion-target="collapsedLabel">Open</span>
        </button></h3>
        <div id="p2" data-stimeo--accordion-target="panel" hidden>body</div>
      </div>`;

      const diagnostics = checkSource(source, manifest).filter(
        (d) => d.code === "missing-conditional-target",
      );

      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({
        severity: "error",
        message:
          '"stimeo--accordion" requires "expandedLabel" in the same "trigger" as its "collapsedLabel".',
        line: 2,
        column: 7,
      });
      const repaired = source.replace(
        ">Open</span>",
        `>Open</span><span data-stimeo--accordion-target="expandedLabel" hidden>Close</span>`,
      );
      expect(codes(repaired)).not.toContain("missing-conditional-target");
    });

    /** The helper declares the trigger target while leaving its relationship to the label unknown. */
    it("skips pairing a lone label when its host relationship is unreadable", () => {
      const source = `
      <div data-controller="stimeo--accordion">
        <%= tag.button data: { "stimeo--accordion-target": "trigger" } %>
        <div data-stimeo--accordion-target="panel" hidden>one</div>
        <span data-stimeo--accordion-target="collapsedLabel">Open</span>
      </div>`;

      expect(codes(source)).not.toContain("missing-conditional-target");
    });
  });

  describe("stage 2a — the one row a <template> holds", () => {
    const tagsInput = (template: string) => `
    <div data-controller="stimeo--tags-input">
      <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
      <input aria-label="Add tag" data-stimeo--tags-input-target="input"
             data-action="keydown->stimeo--tags-input#onKeydown">
      <template data-stimeo--tags-input-target="tagTemplate">${template}</template>
    </div>`;

    const chip = `
        <li role="listitem" data-stimeo--tags-input-target="tag">
          <span data-stimeo--tags-input-target="label"></span>
          <button type="button" aria-label="Remove {label}"
                  data-stimeo--tags-input-target="remove">×</button>
        </li>`;

    it("accepts a template whose one element is the row", () => {
      expect(codes(tagsInput(chip))).not.toContain("invalid-template-root");
    });

    it("rejects a target that is not a <template> at all", () => {
      const source = `
        <div data-controller="stimeo--tags-input">
          <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
          <input aria-label="Add tag" data-stimeo--tags-input-target="input"
                 data-action="keydown->stimeo--tags-input#onKeydown">
          <div data-stimeo--tags-input-target="tagTemplate">${chip}</div>
        </div>`;
      const found = checkSource(source, manifest).find((d) => d.code === "invalid-template-root");

      expect(found?.message).toContain("to be a <template>");
      expect(found?.message).toContain("<div>");
      // Literal markup can be acted on, so the rule's own fix is the suggestion.
      expect(found?.severity).toBe("error");
      expect(found?.suggestion).toContain("Make the chip itself");
    });

    it("softens the wrong-element report the same way for an unresolved scope", () => {
      const source = `
        <div data-controller="stimeo--tags-input">
          <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
          <input aria-label="Add tag" data-stimeo--tags-input-target="input"
                 data-action="keydown->stimeo--tags-input#onKeydown">
          <%= tag.div data: chip_attrs %>
          <div data-stimeo--tags-input-target="tagTemplate">${chip}</div>
        </div>`;
      const found = checkSource(source, manifest).find((d) => d.code === "invalid-template-root");

      expect(found?.message).toContain("to be a <template>");
      expect(found?.severity).toBe("warning");
      expect(found?.suggestion).toContain("may exist at runtime");
    });

    it("rejects a row wrapped in another element", () => {
      expect(codes(tagsInput(`<div>${chip}</div>`))).toContain("invalid-template-root");
    });

    it("rejects a second element beside the row", () => {
      expect(codes(tagsInput(`${chip}<hr>`))).toContain("invalid-template-root");
    });

    // Neutralized ERB leaves the same empty template behind as an author who wrote
    // one, so content that parses to no element is left to the runtime diagnostic.
    it("leaves a template that parses to no element alone", () => {
      expect(codes(tagsInput("just text"))).not.toContain("invalid-template-root");
    });

    it("says how many elements the template holds, and how to write it", () => {
      const reported = checkSource(tagsInput(`${chip}<hr>`), manifest).find(
        (d) => d.code === "invalid-template-root",
      );
      expect(reported?.message).toContain("exactly one element");
      expect(reported?.message).toContain("holds 2");
      // Literal markup can be acted on, so the rule's own fix is the suggestion.
      expect(reported?.severity).toBe("error");
      expect(reported?.suggestion).toContain("Make the chip itself");
    });

    it("says which target the one element has to be, and how to write it", () => {
      const reported = checkSource(tagsInput(`<div>${chip}</div>`), manifest).find(
        (d) => d.code === "invalid-template-root",
      );
      expect(reported?.message).toContain('"tag" itself');
      expect(reported?.severity).toBe("error");
      expect(reported?.suggestion).toContain("Make the chip itself");
    });

    it("leaves a template alone when ERB generates what it holds", () => {
      expect(codes(tagsInput('<%= render "chip" %>'))).not.toContain("invalid-template-root");
    });

    it("leaves a template alone when a helper renders one of the elements it holds", () => {
      // A helper's data: hash puts a real element in the tree, but how many
      // elements it renders — and which targets they carry — cannot be read.
      const source = `
        <div data-controller="stimeo--tags-input">
          <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
          <input aria-label="Add tag" data-stimeo--tags-input-target="input"
                 data-action="keydown->stimeo--tags-input#onKeydown">
          <template data-stimeo--tags-input-target="tagTemplate">
            <%= tag.li data: { "stimeo--tags-input-target": "tag" } %>
            <span data-stimeo--tags-input-target="label"></span>
          </template>
        </div>`;

      expect(codes(source)).not.toContain("invalid-template-root");
    });

    it("leaves the template row alone when its target name is interpolated", () => {
      const source = `
        <div data-controller="stimeo--tags-input">
          <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
          <input aria-label="Add tag" data-stimeo--tags-input-target="input"
                 data-action="keydown->stimeo--tags-input#onKeydown">
          <template data-stimeo--tags-input-target="tagTemplate">
            <li data-stimeo--tags-input-target="<%= part %>">
              <span data-stimeo--tags-input-target="label"></span>
              <button type="button" aria-label="Remove {label}"
                      data-stimeo--tags-input-target="remove">×</button>
            </li>
          </template>
        </div>`;

      expect(codes(source)).not.toContain("invalid-template-root");
    });

    it("hands an unresolved scope the runtime hint instead of the rule's fix", () => {
      // A non-literal data: hash elsewhere in the scope can carry the parts the
      // rule names, so naming the exact markup to write would be a guess.
      const source = `
        <div data-controller="stimeo--tags-input">
          <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
          <input aria-label="Add tag" data-stimeo--tags-input-target="input"
                 data-action="keydown->stimeo--tags-input#onKeydown">
          <%= tag.div data: chip_attrs %>
          <template data-stimeo--tags-input-target="tagTemplate">
            <div>${chip}</div>
          </template>
        </div>`;
      const found = checkSource(source, manifest).find((d) => d.code === "invalid-template-root");

      expect(found?.severity).toBe("warning");
      expect(found?.suggestion).toContain("may exist at runtime");
      expect(found?.suggestion).not.toContain("Make the chip itself");
    });

    it("softens the element count the same way for an unresolved scope", () => {
      const source = `
        <div data-controller="stimeo--tags-input">
          <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
          <input aria-label="Add tag" data-stimeo--tags-input-target="input"
                 data-action="keydown->stimeo--tags-input#onKeydown">
          <%= tag.div data: chip_attrs %>
          <template data-stimeo--tags-input-target="tagTemplate">${chip}<hr></template>
        </div>`;
      const found = checkSource(source, manifest).find((d) => d.code === "invalid-template-root");

      expect(found?.message).toContain("holds 2");
      expect(found?.severity).toBe("warning");
      expect(found?.suggestion).toContain("may exist at runtime");
    });

    it("checks the number of top-level elements in a nested-form template", () => {
      const nestedForm = (rows: string) => `
    <div data-controller="stimeo--nested-form">
      <div data-stimeo--nested-form-target="list"></div>
      <template data-stimeo--nested-form-target="template">${rows}</template>
      <button type="button" data-stimeo--nested-form-target="add"
              data-action="click->stimeo--nested-form#add">Add</button>
    </div>`;

      expect(codes(nestedForm('<fieldset><input name="a"></fieldset>'))).not.toContain(
        "invalid-template-root",
      );
      expect(codes(nestedForm("<fieldset></fieldset><fieldset></fieldset>"))).toContain(
        "invalid-template-root",
      );
    });
  });

  describe("stage 4 — fix suggestions", () => {
    it("suggests the nearest target name for a likely typo", () => {
      const diagnostics = checkSource(
        `<div data-controller="stimeo--menu">
           <button data-stimeo--menu-target="triger"></button>
           <ul data-stimeo--menu-target="menu"></ul>
         </div>`,
        manifest,
      );
      const d = diagnostics.find((x) => x.code === "unknown-target");
      expect(d?.suggestion).toBe('Did you mean "trigger"?');
    });

    it("suggests the nearest action method for a likely typo", () => {
      const diagnostics = checkSource(
        `<div data-controller="stimeo--menu"><button data-stimeo--menu-target="trigger" data-action="click->stimeo--menu#tggle"></button><ul data-stimeo--menu-target="menu"></ul></div>`,
        manifest,
      );
      const d = diagnostics.find((x) => x.code === "unknown-action-method");
      expect(d?.suggestion).toBe('Did you mean "toggle"?');
    });

    it("omits a suggestion when nothing is close enough", () => {
      const diagnostics = checkSource(
        `<div data-controller="stimeo--menu">
           <button data-stimeo--menu-target="xyzzyplughxyzzy"></button>
           <ul data-stimeo--menu-target="menu"></ul>
         </div>`,
        manifest,
      );
      const d = diagnostics.find((x) => x.code === "unknown-target");
      expect(d).toMatchObject({ code: "unknown-target", severity: "error" });
      expect(d?.message).toContain('"xyzzyplughxyzzy"');
      expect(d?.suggestion).toBeUndefined();
    });

    it("suggests the nearest controller for a target attribute typo", () => {
      const diagnostics = checkSource(`<div data-stimeo--menoo-target="trigger"></div>`, manifest);
      const d = diagnostics.find((x) => x.code === "unknown-controller");
      expect(d?.suggestion).toBe('Did you mean "stimeo--menu"?');
    });

    it("suggests the nearest controller for a data-action typo", () => {
      const diagnostics = checkSource(
        `<div data-controller="stimeo--menu"><button data-stimeo--menu-target="trigger" data-action="click->stimeo--menoo#toggle"></button><ul data-stimeo--menu-target="menu"></ul></div>`,
        manifest,
      );
      const d = diagnostics.find((x) => x.code === "unknown-action-controller");
      expect(d?.suggestion).toBe('Did you mean "stimeo--menu"?');
    });

    it("attaches the concrete ARIA fix to a missing-aria diagnostic", () => {
      const diagnostics = checkSource(
        `<div data-controller="stimeo--dialog">
           <button data-stimeo--dialog-target="trigger" data-action="stimeo--dialog#open"></button>
           <div data-stimeo--dialog-target="dialog" hidden></div>
         </div>`,
        manifest,
      );
      const d = diagnostics.find((x) => x.code === "missing-aria");
      expect(d?.suggestion).toBe('Add role="dialog" to the dialog target.');
    });
  });

  describe("ERB resilience", () => {
    it("skips dynamically-generated controller identifiers", () => {
      expect(codes(`<div data-controller="<%= controller_id %>"></div>`)).toEqual([]);
    });

    it("skips dynamically-named attributes", () => {
      expect(codes(`<div data-<%= id %>-target="trigger"></div>`)).toEqual([]);
    });

    it("does not read a partly interpolated target name as its literal remnant", () => {
      /**
       * Neutralization leaves "tab", but the rendered name depends on `prefix`.
       * Counting the remnant as a known target could suppress the required-target
       * check. Partly and fully generated names are equally undecidable here.
       */
      const tabs = (name: string) => `
        <div data-controller="stimeo--tabs">
          <div role="tablist" aria-label="Sections" data-stimeo--tabs-target="list">
            <button role="tab" id="t1" aria-controls="p1" data-stimeo--tabs-target="${name}">A</button>
          </div>
          <div role="tabpanel" id="p1" aria-labelledby="t1" data-stimeo--tabs-target="panel"></div>
        </div>`;
      expect(codes(tabs("<%= prefix %>tab"))).toEqual(["missing-required-target"]);
      expect(codes(tabs("<%= prefix %>tab"))).toEqual(codes(tabs("<%= prefix %>")));
    });

    it("does not count a partly interpolated target name toward a cardinality bound", () => {
      /** Counting a remnant could over-count targets whose rendered names are unknown. */
      const source = `
        <ul data-controller="stimeo--tree-view" role="tree" aria-label="Files">
          <li role="treeitem" aria-selected="true" tabindex="0"
              data-stimeo--tree-view-target="item">a</li>
          <li role="treeitem" aria-selected="true" tabindex="-1"
              data-stimeo--tree-view-target="<%= prefix %>item">b</li>
        </ul>`;
      expect(codes(source)).toEqual([]);
    });

    it("does not treat event names inside <script> as attributes", () => {
      const source = `
        <div data-controller="stimeo--otp" id="x" role="group" aria-label="Passcode">
          <input data-stimeo--otp-target="field" aria-label="Digit 1">
        </div>
        <script>document.getElementById('x').addEventListener('stimeo--otp:complete', () => {});</script>`;
      expect(checkSource(source, manifest)).toEqual([]);
    });
  });

  /**
   * Rails renders the same wiring two ways, and a checker that reads only the
   * HTML spelling is worse than silent about the other: it reports the targets
   * it cannot see as missing while the mistakes inside them go unmentioned.
   * These cover both directions — the wiring is checked, and what the template
   * genuinely does not say is a warning rather than a failed build.
   */
  describe("Rails data: hashes", () => {
    it("checks a target name written as a helper's data: hash", () => {
      const source = `<div data-controller="stimeo--form-field">
        <%= f.text_area :body, data: { "stimeo--form-field-target": "controlTYPO" } %>
      </div>`;
      const [d] = checkSource(source, manifest).filter((x) => x.code === "unknown-target");
      expect(d?.message).toContain('Unknown target "controlTYPO"');
      expect(d?.line).toBe(2);
      // The misspelling and the requirement it leaves unmet are separate facts,
      // and the same effective markup spelled in HTML reports both — so this
      // spelling has to as well, or the two disagree about one page.
      expect(codes(source)).toEqual(["missing-required-target", "unknown-target"]);
    });

    it("anchors a diagnostic on the Ruby key, the only spelling the file holds", () => {
      const source = `<%= form_with url: "/x", data: { controller: "stimeo--menuu" } do |f| %>
        <span>hi</span>
      <% end %>`;
      const [d] = checkSource(source, manifest);
      const start = (d?.column ?? 1) - 1; // the diagnostic sits on line 1
      expect(source.slice(start, start + (d?.length ?? 0))).toBe("controller");
    });

    it("checks a controller identifier written as a helper's data: hash", () => {
      const source = `<%= form_with url: "/x", data: { controller: "stimeo--menuu" } do |f| %>
        <span>hi</span>
      <% end %>`;
      const [d] = checkSource(source, manifest);
      expect(d?.code).toBe("unknown-controller");
      expect(d?.suggestion).toBe('Did you mean "stimeo--menu"?');
    });

    it("checks action descriptors written as a helper's data: hash", () => {
      const source = `<div data-controller="stimeo--dialog">
        <%= button_tag "Open", data: { action: "click->stimeo--dialog#opne" } %>
      </div>`;
      expect(codes(source)).toContain("unknown-action-method");
    });

    it("resolves a block helper's scope over the targets written under it", () => {
      // The whole point of the container: `data-controller` on the helper owns
      // the markup up to its `<% end %>`, so neither side is reported.
      const source = `<%= form_with url: "/x", data: { controller: "stimeo--form-field" } do |f| %>
        <%= f.label :body %>
        <%= f.text_area :body, data: { "stimeo--form-field-target": "control" } %>
      <% end %>`;
      expect(checkSource(source, manifest)).toEqual([]);
    });

    it("accepts the bare-symbol spelling of a hyphenated target attribute", () => {
      const source = `<div data-controller="stimeo--form-field">
        <%= f.text_area :body, data: { stimeo__form_field_target: "control" } %>
      </div>`;
      expect(checkSource(source, manifest)).toEqual([]);
    });

    it("offers a machine fix that rewrites the Ruby string literal in place", () => {
      const source = `<div data-controller="stimeo--menu">
        <%= button_tag "x", data: { "stimeo--menu-target": "trigge" } %>
      </div>`;
      const d = checkSource(source, manifest).find((x) => x.code === "unknown-target");
      const fix = d?.fix;
      expect(fix?.text).toBe("trigger");
      expect(source.slice(fix?.start, fix?.end)).toBe("trigge");
    });

    it("honors data-stimeo-ignore written as a hash entry", () => {
      const source = `<div data-controller="stimeo--form-field">
        <%= f.text_area :body, data: { "stimeo-ignore": "unknown-target",
                                       "stimeo--form-field-target": "control" } %>
        <%= f.text_field :other, data: { "stimeo-ignore": "unknown-target",
                                         "stimeo--form-field-target": "typo" } %>
      </div>`;
      expect(codes(source)).toEqual([]);
    });

    it("does not let a generated ignore value silence the subtree", () => {
      // Blanket suppression is the reading of an *empty* list, and a value
      // nobody can read is not empty — it is unknown.
      const hash = `<div data-controller="stimeo--form-field">
        <%= f.text_area :body, data: { "stimeo-ignore": ignored,
                                       "stimeo--form-field-target": "controlTYPO" } %>
      </div>`;
      expect(codes(hash)).toContain("unknown-target");
      const markup = `<div data-controller="stimeo--form-field" data-stimeo-ignore="<%= ignored %>">
        <textarea data-stimeo--form-field-target="controlTYPO"></textarea>
      </div>`;
      expect(codes(markup)).toContain("unknown-target");
    });

    describe("what the template does not say", () => {
      it("warns instead of failing when the data: option is not a literal", () => {
        const source = `<div data-controller="stimeo--form-field">
          <%= f.text_area :body, data: field_attrs %>
        </div>`;
        const [d] = checkSource(source, manifest);
        expect(d?.code).toBe("missing-required-target");
        expect(d?.severity).toBe("warning");
        expect(d?.suggestion).toContain("may exist at runtime");
      });

      it("warns instead of failing when the host controller is computed", () => {
        const source = `<%= tag.div data: { controller: kind } do %>
          <textarea data-stimeo--form-field-target="control"></textarea>
        <% end %>`;
        const [d] = checkSource(source, manifest);
        expect(d?.code).toBe("orphan-target");
        expect(d?.severity).toBe("warning");
      });

      it("warns about missing targets on a helper-rendered listbox host", () => {
        const source = `<%= f.select :x, [], {}, data: { controller: "stimeo--listbox" } %>`;
        const diagnostics = checkSource(source, manifest);
        expect(diagnostics).not.toHaveLength(0);
        expect(diagnostics.every((d) => d.severity === "warning")).toBe(true);
      });

      it("warns instead of failing when a target's name is generated", () => {
        // The declaration is there and the runtime may well resolve it as the
        // required target; only its spelling is out of reach. Both ways of
        // writing it read the same, or the two spellings disagree about a page.
        for (const source of [
          `<div data-controller="stimeo--form-field">
            <%= f.text_area :body, data: { "stimeo--form-field-target": name } %>
          </div>`,
          `<div data-controller="stimeo--form-field">
            <textarea data-stimeo--form-field-target="<%= name %>"></textarea>
          </div>`,
        ]) {
          const [d] = checkSource(source, manifest);
          expect(d?.code).toBe("missing-required-target");
          expect(d?.severity).toBe("warning");
        }
      });

      it("keeps an outer scope failing over what its own markup plainly says", () => {
        // Whatever the helper renders belongs to the inner controller, which is
        // the nearest owner of anything written under it — so it hides nothing
        // from the outer one, whose required target is definitely absent.
        const source = `<div data-controller="stimeo--form-field">
          <div data-controller="stimeo--form-field">
            <%= f.text_area :body, data: field_attrs %>
            <textarea data-stimeo--form-field-target="control"></textarea>
          </div>
        </div>`;
        const [d] = checkSource(source, manifest);
        expect(d?.code).toBe("missing-required-target");
        expect(d?.severity).toBe("error");
      });

      it("keeps ARIA and keyboard rules silent about a helper's rendered tag", () => {
        // role / aria-* / tabindex are the helper's to emit and never appear in
        // the template, so their absence here is not evidence of anything.
        const source = `<div data-controller="stimeo--tabs">
          <div role="tablist" aria-label="Sections" data-stimeo--tabs-target="list">
            <%= button_tag "A", data: { "stimeo--tabs-target": "tab" } %>
          </div>
          <%= tag.div "A", data: { "stimeo--tabs-target": "panel" } %>
        </div>`;
        expect(codes(source)).toEqual([]);
      });
    });

    describe("literal HTML spelling", () => {
      it("reports a typo'd target as both a missing requirement and an unknown target", () => {
        const source = `<div data-controller="stimeo--form-field">
          <textarea data-stimeo--form-field-target="controlTYPO"></textarea>
        </div>`;
        expect(codes(source)).toEqual(["missing-required-target", "unknown-target"]);
      });

      it("ignores a data: hash in a tag that renders nothing", () => {
        expect(codes(`<% attrs = { data: { controller: "stimeo--menuu" } } %>`)).toEqual([]);
      });

      it("ignores a data: hash inside an ERB comment", () => {
        expect(codes(`<%# data: { controller: "stimeo--menuu" } %>`)).toEqual([]);
      });

      it("clears an idiomatic Rails form that mixes both spellings", () => {
        /**
         * A block helper declares the scope, a field helper declares its target and action,
         * and literal markup declares the description and error targets.
         */
        const source = `<%= form_with url: "/messages", data: { controller: "stimeo--form-field" } do |f| %>
          <%= f.label :body, "Message" %>
          <%= f.text_area :body, rows: 3,
                data: { "stimeo--form-field-target": "control",
                        action: "input->stimeo--form-field#clearError" } %>
          <p id="body-help" data-stimeo--form-field-target="description">Markdown supported.</p>
          <p data-stimeo--form-field-target="error"></p>
        <% end %>`;
        expect(checkSource(source, manifest)).toEqual([]);
      });

      it("ends a block helper's scope where the template ends it", () => {
        // The `<p>` is never closed, but the `<% end %>` is still the last
        // thing inside the form: the textarea below it is a sibling.
        const source = `<%= form_with url: "/x", data: { controller: "stimeo--form-field" } do |f| %>
          <p>Hint
        <% end %>
        <textarea data-stimeo--form-field-target="control"></textarea>`;
        expect(codes(source)).toEqual(["missing-required-target", "orphan-target"]);
      });

      it("keeps reading a hash that a percent literal or a regexp is written near", () => {
        const source = `<%= tag.div "x", title: /#/, class: %w[a b], data: { controller: "stimeo--form-field" } do %>
          <textarea data-stimeo--form-field-target="control"></textarea>
        <% end %>`;
        expect(checkSource(source, manifest)).toEqual([]);
      });

      it("does not read a data: hash written inside a percent literal", () => {
        expect(codes(`<%= tag.pre %q[data: { controller: "stimeo--menuu" }] %>`)).toEqual([]);
      });

      it("does not read a helper called inside a start tag as its own element", () => {
        // Those attributes belong to the surrounding tag; treating the call as
        // a sibling element would put the controller on the wrong scope.
        const source = `<div <%= tag.attributes(data: { controller: "stimeo--menu" }) %>>
          <button data-stimeo--menu-target="trigger"></button>
        </div>`;
        expect(codes(source)).toEqual(["orphan-target"]);
      });
    });
  });

  describe("machine-applicable fixes (stage 4)", () => {
    /** Applies a diagnostic's fix to the source it was computed from. */
    function applyFix(source: string, diagnostic: Diagnostic | undefined): string {
      const fix = diagnostic?.fix;
      if (!fix) throw new Error("expected the diagnostic to carry a fix");
      return source.slice(0, fix.start) + fix.text + source.slice(fix.end);
    }

    it("fixes a typo'd controller identifier in place", () => {
      const source = `<div data-controller="stimeo--menoo"></div>`;
      const [d] = checkSource(source, manifest);
      expect(d?.code).toBe("unknown-controller");
      expect(d?.fix?.text).toBe("stimeo--menu");
      expect(d?.fix?.title).toBe('Replace with "stimeo--menu"');
      // The fix range covers exactly the broken token.
      expect(source.slice(d?.fix?.start, d?.fix?.end)).toBe("stimeo--menoo");
      const fixed = applyFix(source, d);
      expect(checkSource(fixed, manifest).map((x) => x.code)).not.toContain("unknown-controller");
    });

    it("fixes a typo'd target name", () => {
      const source = `
        <div data-controller="stimeo--menu">
          <button data-stimeo--menu-target="triger"></button>
          <ul data-stimeo--menu-target="menu"></ul>
          <li data-stimeo--menu-target="item"></li>
        </div>`;
      const d = checkSource(source, manifest).find((x) => x.code === "unknown-target");
      expect(source.slice(d?.fix?.start, d?.fix?.end)).toBe("triger");
      const fixed = applyFix(source, d);
      expect(checkSource(fixed, manifest).map((x) => x.code)).not.toContain("unknown-target");
    });

    it("fixes a typo'd action method inside a compound descriptor", () => {
      const source = `
        <div data-controller="stimeo--menu">
          <button data-stimeo--menu-target="trigger" aria-haspopup="menu"
                  data-action="keydown.esc->stimeo--menu#close click->stimeo--menu#togle"></button>
          <ul role="menu" data-stimeo--menu-target="menu" hidden>
            <li role="none"><button role="menuitem" data-stimeo--menu-target="item"></button></li>
          </ul>
        </div>`;
      const d = checkSource(source, manifest).find((x) => x.code === "unknown-action-method");
      expect(source.slice(d?.fix?.start, d?.fix?.end)).toBe("togle");
      const fixed = applyFix(source, d);
      expect(checkSource(fixed, manifest).map((x) => x.code)).not.toContain(
        "unknown-action-method",
      );
    });

    it("fixes an invalid ARIA value when exactly one value is allowed", () => {
      const source = `
        <div data-controller="stimeo--dialog">
          <button data-stimeo--dialog-target="trigger" data-action="stimeo--dialog#open">Open</button>
          <div data-stimeo--dialog-target="dialog" role="dialog"
               aria-modal="yes" aria-label="Confirm" hidden></div>
        </div>`;
      const d = checkSource(source, manifest).find((x) => x.code === "invalid-aria-value");
      expect(d?.fix?.text).toBe("true");
      expect(d?.fix?.title).toBe('Set aria-modal to "true"');
      const fixed = applyFix(source, d);
      expect(checkSource(fixed, manifest).map((x) => x.code)).not.toContain("invalid-aria-value");
    });

    it("fixes an unresolved ARIA idref to the nearest declared id", () => {
      const source = `
        <div data-controller="stimeo--dialog">
          <button data-stimeo--dialog-target="trigger" data-action="stimeo--dialog#open">Open</button>
          <div data-stimeo--dialog-target="dialog" role="dialog"
               aria-modal="true" aria-labelledby="tt" hidden><h2 id="t">Title</h2></div>
        </div>`;
      const d = checkSource(source, manifest).find((x) => x.code === "unresolved-idref");
      expect(d?.fix?.text).toBe("t");
      const fixed = applyFix(source, d);
      expect(checkSource(fixed, manifest).map((x) => x.code)).not.toContain("unresolved-idref");
    });

    it("appends a required companion to an existing data-controller", () => {
      // Appending to a list is unambiguous; creating the attribute from nothing
      // would be an insertion the diagnostic's anchor cannot express, so that
      // case deliberately ships the suggestion alone.
      const source = `
        <nav data-controller="stimeo--overflow-menu" aria-label="Actions">
          <div data-stimeo--overflow-menu-target="items"><button type="button">Save</button></div>
          <div data-stimeo--overflow-menu-target="more" data-controller="stimeo--portal" hidden>
            <button type="button">More</button>
          </div>
        </nav>`;
      const d = checkSource(source, manifest).find((x) => x.code === "missing-companion");
      expect(d?.fix?.text).toBe("stimeo--portal stimeo--menu");
      expect(d?.fix?.title).toBe('Add "stimeo--menu" to data-controller');
      expect(checkSource(applyFix(source, d), manifest).map((x) => x.code)).not.toContain(
        "missing-companion",
      );
    });

    it("emits no fix when nothing is plausibly close", () => {
      const [d] = checkSource(`<div data-controller="stimeo--zzzzzzzzzz"></div>`, manifest);
      expect(d?.code).toBe("unknown-controller");
      expect(d?.fix).toBeUndefined();
    });
  });

  describe("anchored token length (editor ranges)", () => {
    it("spans the attribute name for attribute-anchored diagnostics", () => {
      const [d] = checkSource(`<div data-controller="stimeo--menoo"></div>`, manifest);
      expect(d?.code).toBe("unknown-controller");
      expect(d?.length).toBe("data-controller".length);
    });

    it("spans the opening <tag for element-anchored diagnostics", () => {
      const diagnostics = checkSource(
        `<section data-controller="stimeo--menu"></section>`,
        manifest,
      );
      const missing = diagnostics.find((d) => d.code === "missing-required-target");
      expect(missing?.length).toBe("<section".length);
    });
  });

  it("sorts diagnostics by line then column", () => {
    const source = `<div data-controller="stimeo--menu">
  <button data-stimeo--menu-target="triger"></button>
  <ul data-stimeo--menu-target="menu"></ul>
  <button data-stimeo--menu-target="nope2"></button>
</div>`;
    const diagnostics = checkSource(source, manifest);
    for (let i = 1; i < diagnostics.length; i++) {
      const prev = diagnostics[i - 1];
      const curr = diagnostics[i];
      if (!prev || !curr) continue;
      const ordered =
        prev.line < curr.line || (prev.line === curr.line && prev.column <= curr.column);
      expect(ordered).toBe(true);
    }
  });

  describe("a target attribute is a token list", () => {
    // Stimulus reads `data-<identifier>-target` as space-separated tokens, so one
    // element can name several targets at once. Reading the value as a single name
    // rejects correct markup and leaves the element out of every name-keyed lookup,
    // which makes the rules that read those lookups report in turn.
    const rowNaming = (declaration: string) => `
    <div data-controller="stimeo--tags-input">
      <ul role="list" aria-label="Tags" data-stimeo--tags-input-target="tags"></ul>
      <input aria-label="Add tag" data-stimeo--tags-input-target="input"
             data-action="keydown->stimeo--tags-input#onKeydown">
      <template data-stimeo--tags-input-target="tagTemplate">
        <button type="button" aria-label="Remove {label}"
                data-stimeo--tags-input-target="${declaration}"></button>
      </template>
    </div>`;

    it("accepts a row that names every part it plays", () => {
      expect(checkSource(rowNaming("tag label remove"), manifest)).toEqual([]);
    });

    it("accepts a declaration padded by whitespace", () => {
      expect(checkSource(rowNaming("  tag   label remove  "), manifest)).toEqual([]);
    });

    it("names only the token it does not know", () => {
      const diagnostics = checkSource(rowNaming("tag labell remove"), manifest);
      const unknown = diagnostics.filter((d) => d.code === "unknown-target");

      expect(unknown).toHaveLength(1);
      expect(unknown[0]?.message).toContain('"labell"');
    });

    it("keeps the known tokens registered when one is unknown", () => {
      // The row still is the row, so the rules that ask where the parts sit are
      // answered rather than reporting a second time on the same element.
      expect(codes(rowNaming("tag labell remove"))).not.toContain("invalid-template-root");
    });

    it("counts a repeated token once", () => {
      expect(checkSource(rowNaming("tag tag label remove"), manifest)).toEqual([]);
    });

    it("reports a pair whose host stands in for one half of it", () => {
      // The widget hides the side the state does not show, and `contains` answers
      // for the host itself: a trigger that carries a half hides itself when that
      // half is the one out of view, and nothing can open it again.
      const source = `
      <div data-controller="stimeo--accordion">
        <h3><button type="button" aria-expanded="false" aria-controls="p1"
                data-stimeo--accordion-target="trigger expandedLabel"
                data-action="click->stimeo--accordion#toggle keydown->stimeo--accordion#onKeydown">
          <span data-stimeo--accordion-target="collapsedLabel">Open</span>
        </button></h3>
        <div id="p1" data-stimeo--accordion-target="panel" hidden>one</div>
      </div>`;

      expect(codes(source)).toContain("missing-conditional-target");
    });

    it("reports a repeated unknown token once", () => {
      // One attribute naming the same thing twice names it once, so a second
      // diagnostic would describe an element the page does not have.
      const unknown = checkSource(rowNaming("tag labell labell remove"), manifest).filter(
        (d) => d.code === "unknown-target",
      );

      expect(unknown).toHaveLength(1);
    });

    it("puts the fix on the token it names, not on one that contains it", () => {
      // Locating a token by searching the value for its text lands inside an
      // earlier token that contains it, which would rewrite the wrong span.
      const source = rowNaming("tag ag remove");
      const unknown = checkSource(source, manifest).find((d) => d.code === "unknown-target");
      const standalone = source.indexOf("tag ag remove") + "tag ".length;

      expect(unknown?.fix?.start).toBe(standalone);
      expect(unknown?.fix?.end).toBe(standalone + "ag".length);
    });

    it("leaves a generated declaration undecided", () => {
      expect(codes(rowNaming("<%= part %> label"))).not.toContain("unknown-target");
    });
  });

  describe("action params", () => {
    // Stimulus assembles `event.params` from `data-<identifier>-<param>-param` on the
    // element carrying the `data-action`. Nothing reflects that spelling, so a name
    // that never arrives reads like one the author never meant to send.
    const scroller = (buttonAttrs: string) => `
      <div data-controller="stimeo--overflow-indicator">
        <button type="button" aria-label="Next" ${buttonAttrs}
                data-action="click->stimeo--overflow-indicator#scrollByPage">›</button>
        <div data-stimeo--overflow-indicator-target="viewport" tabindex="0"
             role="region" aria-label="Items">items</div>
      </div>`;

    it.each([
      ["stimeo--stepper", "goto", "index", true],
      ["stimeo--progress", "setValue", "amount", false],
      ["stimeo--meter", "setValue", "amount", false],
      ["stimeo--password-strength", "setScore", "score", false],
    ])("checks the numeric grammar for %s#%s", (identifier, action, param, required) => {
      const markup = (literal?: string) =>
        `<div data-controller="${identifier}" ${literal === undefined ? "" : `data-${identifier}-${param}-param='${literal}'`} data-action="click->${identifier}#${action}"></div>`;
      if (required) expect(codes(markup())).toContain("missing-action-param");
      else expect(codes(markup())).not.toContain("missing-action-param");
      for (const literal of ["2", '"2"', " 2 "]) {
        expect(codes(markup(literal))).not.toContain("invalid-action-param");
      }
      for (const literal of [" ", '"  "', "true", "[2]", "null", "2_0", "NaN", "Infinity", "{}"]) {
        expect(codes(markup(literal))).toContain("invalid-action-param");
      }
      expect(codes(markup(""))).toContain(
        required ? "missing-action-param" : "invalid-action-param",
      );
      expect(codes(markup("<%= amount %>"))).not.toContain("invalid-action-param");
    });

    it("reports a required param nothing on the element supplies", () => {
      expect(codes(scroller(""))).toContain("missing-action-param");
    });

    it("names a bare attribute the author reached for instead", () => {
      const diagnostic = checkSource(scroller('data-direction="end"'), manifest).find(
        (d) => d.code === "missing-action-param",
      );

      expect(diagnostic?.message).toContain('"data-direction"');
    });

    it("names a namespaced attribute that dropped the param suffix", () => {
      const written = 'data-stimeo--overflow-indicator-direction="end"';
      const diagnostic = checkSource(scroller(written), manifest).find(
        (d) => d.code === "missing-action-param",
      );

      expect(diagnostic?.message).toContain("-direction");
    });

    it("accepts the param the action actually reads", () => {
      expect(
        codes(scroller('data-stimeo--overflow-indicator-direction-param="end"')),
      ).not.toContain("missing-action-param");
    });

    it("rejects a value outside the set the reader accepts", () => {
      const diagnostic = checkSource(
        scroller('data-stimeo--overflow-indicator-direction-param="middle"'),
        manifest,
      ).find((d) => d.code === "invalid-action-param");

      expect(diagnostic?.message).toContain('"middle"');
    });

    it("reports a required param written with nothing between the quotes", () => {
      // Stimulus builds the key from the attribute either way, so an empty one
      // reaches the reader as the empty string and the control is as dead as it
      // is with no attribute at all.
      const empty = 'data-stimeo--overflow-indicator-direction-param=""';

      expect(codes(scroller(empty))).toContain("missing-action-param");
    });

    it("reports an empty param the reader accepts no fixed set for", () => {
      const source = `
        <div data-controller="stimeo--stepper" data-stimeo--stepper-count-value="3">
          <button type="button" data-stimeo--stepper-index-param=""
                  data-action="click->stimeo--stepper#goto">Two</button>
        </div>`;

      expect(codes(source)).toContain("missing-action-param");
    });

    it("leaves an empty param the reader can reach another way alone", () => {
      // The reader takes the key only where it holds something, so an empty
      // attribute settles on the event's detail exactly as no attribute would.
      const source = `
        <div data-controller="stimeo--toast">
          <ol data-stimeo--toast-target="list"></ol>
          <button type="button" data-stimeo--toast-type-param=""
                  data-action="click->stimeo--toast#show">Notify</button>
        </div>`;

      expect(codes(source)).not.toContain("missing-action-param");
      expect(codes(source)).not.toContain("invalid-action-param");
    });

    it("leaves an empty required param undecided when the descriptor list is generated", () => {
      // Which params the element wants cannot be read, so an empty attribute beside
      // a generated descriptor is not evidence the control is dead.
      const source = `
        <div data-controller="stimeo--overflow-indicator">
          <button type="button" aria-label="Next"
                  data-stimeo--overflow-indicator-direction-param=""
                  data-action="<%= wiring %>">›</button>
          <div data-stimeo--overflow-indicator-target="viewport" tabindex="0"
               role="region" aria-label="Items">items</div>
        </div>`;

      expect(codes(source)).not.toContain("missing-action-param");
    });

    it("judges the value with the space the reader sees", () => {
      // Stimulus hands a literal it cannot parse to the reader untouched, so the
      // space is part of the value and the comparison it fails is the same one the
      // widget makes.
      const padded = 'data-stimeo--overflow-indicator-direction-param=" end"';

      expect(codes(scroller(padded))).toContain("invalid-action-param");
    });

    it("rejects a step the jump cannot land on", () => {
      // The reader takes a whole number and returns on anything else, so a
      // fraction binds cleanly and does nothing.
      const source = `
        <div data-controller="stimeo--stepper" data-stimeo--stepper-count-value="3">
          <button type="button" data-stimeo--stepper-index-param="1.5"
                  data-action="click->stimeo--stepper#goto">Two</button>
        </div>`;

      expect(codes(source)).toContain("invalid-action-param");
    });

    it.each([
      ["stimeo--stepper", "goto", "index", "a whole number"],
      ["stimeo--progress", "setValue", "amount", "a finite number"],
    ])("describes the rejected %s#%s numeric param", (identifier, action, param, expected) => {
      const source = `<div data-controller="${identifier}" data-${identifier}-${param}-param="abc"
                           data-action="click->${identifier}#${action}"></div>`;
      const diagnostic = checkSource(source, manifest).find(
        (candidate) => candidate.code === "invalid-action-param",
      );

      expect(diagnostic?.message).toContain(`It accepts ${expected}.`);
    });

    it("leaves an empty optional numeric param undecided with a generated descriptor", () => {
      const source = `<div data-controller="stimeo--progress"
                           data-stimeo--progress-amount-param=""
                           data-action="<%= event %>->stimeo--progress#setValue"></div>`;

      expect(codes(source)).not.toContain("invalid-action-param");
      expect(codes(source.replace("<%= event %>", "click"))).toContain("invalid-action-param");
    });

    it("leaves a generated param value undecided", () => {
      const generated = 'data-stimeo--overflow-indicator-direction-param="<%= d %>"';

      expect(codes(scroller(generated))).not.toContain("invalid-action-param");
    });

    it("reports a missing param once for an element bound twice", () => {
      // Both descriptors read the same params off the same element, so the missing
      // attribute is one defect and a second diagnostic would name the same spot.
      const twice = scroller("").replace(
        'data-action="click->stimeo--overflow-indicator#scrollByPage"',
        'data-action="click->stimeo--overflow-indicator#scrollByPage keydown.enter->stimeo--overflow-indicator#scrollByPage"',
      );

      expect(
        checkSource(twice, manifest).filter((d) => d.code === "missing-action-param"),
      ).toHaveLength(1);
    });

    it("suppresses the report through the ignore attribute", () => {
      const ignored = 'data-stimeo-ignore="missing-action-param"';

      expect(codes(scroller(ignored))).not.toContain("missing-action-param");
    });

    it("says nothing about a param the action can reach another way", () => {
      // The reader falls back to the event's detail, so a page dispatching a
      // CustomEvent with no attribute at all is driving it correctly.
      const source = `
        <div data-controller="stimeo--meter" role="meter" aria-valuenow="0"
             aria-valuemin="0" aria-valuemax="100" aria-label="Disk"
             data-action="meter:set->stimeo--meter#setValue"></div>`;

      expect(codes(source)).not.toContain("missing-action-param");
    });

    it("leaves a value the author only half wrote undecided", () => {
      /**
       * Neutralization leaves a literal remnant, but the rendered value depends
       * on the ERB expression. The remnant alone cannot decide its validity.
       */
      const partly = 'data-stimeo--overflow-indicator-direction-param="sta<%= rt %>"';

      expect(codes(scroller(partly))).not.toContain("invalid-action-param");
    });

    it("says nothing about a param whose reader accepts no fixed set", () => {
      const source = `
        <div data-controller="stimeo--stepper" data-stimeo--stepper-count-value="3">
          <button type="button" data-stimeo--stepper-index-param="2"
                  data-action="click->stimeo--stepper#goto">Two</button>
        </div>`;

      expect(codes(source)).not.toContain("invalid-action-param");
    });

    it("offers the nearest accepted value as a machine fix", () => {
      const source = scroller('data-stimeo--overflow-indicator-direction-param="stat"');
      const diagnostic = checkSource(source, manifest).find(
        (d) => d.code === "invalid-action-param",
      );

      expect(diagnostic?.fix?.text).toBe("start");
      expect(source.slice(diagnostic?.fix?.start ?? 0, diagnostic?.fix?.end ?? 0)).toBe("stat");
    });

    it("offers no fix when nothing accepted is close", () => {
      const diagnostic = checkSource(
        scroller('data-stimeo--overflow-indicator-direction-param="middle"'),
        manifest,
      ).find((d) => d.code === "invalid-action-param");

      expect(diagnostic?.fix).toBeUndefined();
    });

    it("stays quiet about a near miss when the descriptor list is generated", () => {
      // The action the element binds cannot be read, so which params it wants is
      // unknown and a near miss is not evidence of anything. The list is only
      // partly generated, so a descriptor still parses and the rules still load:
      // what holds the report back is the generated remnant beside it.
      const source = `
        <div data-controller="stimeo--overflow-indicator">
          <button type="button" aria-label="Next"
                  data-stimeo--overflow-indicator-direction="end"
                  data-action="click->stimeo--overflow-indicator#scrollByPage <%= extra %>">›</button>
          <div data-stimeo--overflow-indicator-target="viewport" tabindex="0"
               role="region" aria-label="Items">items</div>
        </div>`;

      expect(codes(source)).not.toContain("confusable-action-param");
      expect(codes(source)).not.toContain("missing-action-param");
    });

    it("stays quiet about an attribute outside this controller's namespace", () => {
      // A misspelled identifier puts the attribute outside the namespace the library
      // guarantees it never hand-writes, so the name is the consumer's to use.
      const foreign = 'data-stimeo--overflow-indicatr-direction-param="end"';
      const written = 'data-stimeo--overflow-indicator-direction-param="end"';

      expect(codes(scroller(`${written} ${foreign}`))).not.toContain("confusable-action-param");
    });

    it("stays quiet about the param attribute the action actually reads", () => {
      const written = 'data-stimeo--overflow-indicator-direction-param="end"';

      expect(codes(scroller(written))).not.toContain("confusable-action-param");
    });

    it("stays quiet about an attribute in the namespace that names nothing close", () => {
      const unrelated = 'data-stimeo--overflow-indicator-zzz="1"';
      const written = 'data-stimeo--overflow-indicator-direction-param="end"';

      expect(codes(scroller(`${written} ${unrelated}`))).not.toContain("confusable-action-param");
    });

    it("stays quiet about a target attribute a param name collides with", () => {
      // A param named after a target makes the target attribute look like the param
      // attribute with its suffix dropped. The target is a real declaration, so it
      // is not the author reaching for a param.
      const collidingManifest: Manifest = {
        schemaVersion: 14,
        packageVersion: "0.0.0",
        controllers: {
          "stimeo--demo": {
            targets: ["target"],
            values: [],
            valueConstraints: [],
            valueRelations: [],
            actionParams: [
              { action: "go", param: "target", required: false, suggestion: "Name the target." },
            ],
            actions: ["go"],
            events: [],
            requiredTargets: [],
            conditionalTargets: [],
            templateRoots: [],
            requiredActions: [],
            actionCompletion: [],
            a11y: [],
            keyboard: [],
            hosts: [],
            managedAria: [],
            compositions: [],
            companions: [],
            targetDeclarations: [],
            cardinality: [],
            forbiddenAria: [],
          },
        },
      };
      const source = `
        <div data-controller="stimeo--demo">
          <button type="button" data-stimeo--demo-target="target"
                  data-action="click->stimeo--demo#go">Go</button>
        </div>`;

      expect(checkSource(source, collidingManifest).map((d) => d.code)).not.toContain(
        "confusable-action-param",
      );
    });

    it("stays quiet about a near miss on an element a helper renders", () => {
      // The helper decides the element's final attributes, so what is written in the
      // hash is not the whole set: a name missing here may well be added there.
      const source = `
        <div data-controller="stimeo--overflow-indicator">
          <%= tag.button data: {
                action: "click->stimeo--overflow-indicator#scrollByPage",
                "stimeo--overflow-indicator-direction": "end"
              } %>
          <div data-stimeo--overflow-indicator-target="viewport" tabindex="0"
               role="region" aria-label="Items">items</div>
        </div>`;

      expect(codes(source)).not.toContain("confusable-action-param");
    });

    it("stays quiet about one param attribute that reads like a sibling", () => {
      // Two params of the same action can be a single edit apart. Each is a real
      // attribute the reader wants, not an attempt at the other.
      const siblingManifest: Manifest = {
        schemaVersion: 14,
        packageVersion: "0.0.0",
        controllers: {
          "stimeo--demo": {
            targets: [],
            values: [],
            valueConstraints: [],
            valueRelations: [],
            actionParams: [
              { action: "go", param: "from", suggestion: "Name the origin." },
              { action: "go", param: "form", suggestion: "Name the form." },
            ],
            actions: ["go"],
            events: [],
            requiredTargets: [],
            conditionalTargets: [],
            templateRoots: [],
            requiredActions: [],
            actionCompletion: [],
            a11y: [],
            keyboard: [],
            hosts: [],
            managedAria: [],
            compositions: [],
            companions: [],
            targetDeclarations: [],
            cardinality: [],
            forbiddenAria: [],
          },
        },
      };
      const source = `
        <div data-controller="stimeo--demo">
          <button type="button" data-stimeo--demo-from-param="a"
                  data-stimeo--demo-form-param="b"
                  data-action="click->stimeo--demo#go">Go</button>
        </div>`;

      expect(checkSource(source, siblingManifest).map((d) => d.code)).not.toContain(
        "confusable-action-param",
      );
    });

    it("warns about a namespaced attribute that names no param it has", () => {
      const source = `
        <div data-controller="stimeo--announcer">
          <div data-stimeo--announcer-target="polite" aria-live="polite" aria-atomic="true"></div>
          <div data-stimeo--announcer-target="assertive" aria-live="assertive"
               aria-atomic="true"></div>
          <button type="button" data-stimeo--announcer-assertive="true"
                  data-action="click->stimeo--announcer#announce">Say</button>
        </div>`;

      expect(codes(source)).toContain("confusable-action-param");
    });
  });

  describe("wording and reach of the later stage-3 passes", () => {
    type ControllerEntry = NonNullable<Manifest["controllers"][string]>;
    type NumericConstraint = Extract<
      ControllerEntry["valueConstraints"][number],
      { type: "number" }
    >;

    /** The shipped manifest plus a `stimeo--demo` controller carrying only the given rules. */
    function withDemo(rules: Partial<ControllerEntry>): Manifest {
      return {
        ...manifest,
        controllers: {
          ...manifest.controllers,
          "stimeo--demo": {
            targets: [],
            values: [],
            valueConstraints: [],
            valueRelations: [],
            actionParams: [],
            actions: [],
            events: [],
            requiredTargets: [],
            conditionalTargets: [],
            templateRoots: [],
            requiredActions: [],
            actionCompletion: [],
            a11y: [],
            keyboard: [],
            hosts: [],
            managedAria: [],
            compositions: [],
            companions: [],
            targetDeclarations: [],
            cardinality: [],
            forbiddenAria: [],
            ...rules,
          },
        },
      };
    }

    /** The shipped manifest with the slider's `step` constraint replaced. */
    function withSliderStep(
      bounds: Omit<NumericConstraint, "value" | "type" | "suggestion">,
    ): Manifest {
      const slider = manifest.controllers["stimeo--slider"];
      if (!slider) throw new Error("Missing slider manifest");
      return {
        ...manifest,
        controllers: {
          ...manifest.controllers,
          "stimeo--slider": {
            ...slider,
            valueConstraints: [
              {
                value: "step",
                type: "number",
                suggestion: "Set step to an accepted number.",
                ...bounds,
              },
            ],
          },
        },
      };
    }

    /** Every diagnostic of one code. */
    function only(source: string, code: DiagnosticCode, against: Manifest = manifest) {
      return checkSource(source, against).filter((d) => d.code === code);
    }

    describe("composition values", () => {
      it("names the host configuration and the target it judges", () => {
        const source = `
          <div data-controller="stimeo--sortable">
            <ul data-controller="stimeo--roving" data-stimeo--sortable-target="list">
              <li data-stimeo--sortable-target="item">A</li>
            </ul>
          </div>`;
        const found = only(source, "composition-mismatch");

        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({
          severity: "error",
          message:
            '"stimeo--sortable" (orientation "vertical") requires the co-located "stimeo--roving" on its "list" target to set data-stimeo--roving-orientation-value to "vertical", "both" (its default is "horizontal").',
        });
      });

      it("falls back to the scope element only for a rule that says so", () => {
        // The list rules fall back to the scope element when no list target is
        // written; the item rules do not, so a scope element carrying the
        // item's companion is not an item and is not judged as one.
        const rovingOnScope = `
          <ul data-controller="stimeo--sortable stimeo--roving">
            <li data-stimeo--sortable-target="item">A</li>
          </ul>`;
        expect(only(rovingOnScope, "composition-mismatch").map((d) => d.message)).toEqual([
          '"stimeo--sortable" (orientation "vertical") requires the co-located "stimeo--roving" on its scope element to set data-stimeo--roving-orientation-value to "vertical", "both" (its default is "horizontal").',
        ]);

        const dragOnScope = `
          <ul data-controller="stimeo--sortable stimeo--pointer-drag"
              data-stimeo--pointer-drag-axis-value="x"></ul>`;
        expect(only(dragOnScope, "composition-mismatch")).toEqual([]);

        const dragOnItem = `
          <ul data-controller="stimeo--sortable">
            <li data-controller="stimeo--pointer-drag" data-stimeo--pointer-drag-axis-value="x"
                data-stimeo--sortable-target="item">A</li>
          </ul>`;
        expect(only(dragOnItem, "composition-mismatch")).toHaveLength(1);
      });

      it("judges the scope element itself under an unconditional rule", () => {
        const scoped = withDemo({
          compositions: [
            {
              target: "",
              coController: "stimeo--roving",
              require: { value: "orientation", oneOf: ["vertical"], default: "horizontal" },
              suggestion: "Set the roving orientation to vertical.",
            },
          ],
        });

        expect(
          only(
            `<div data-controller="stimeo--demo stimeo--roving"></div>`,
            "composition-mismatch",
            scoped,
          ).map((d) => d.message),
        ).toEqual([
          '"stimeo--demo" requires the co-located "stimeo--roving" on its scope element to set data-stimeo--roving-orientation-value to "vertical" (its default is "horizontal").',
        ]);
      });

      it("offers the canonical value as a fix, and no fix when the rule names none", () => {
        const source = `
          <div data-controller="stimeo--sortable">
            <ul data-controller="stimeo--roving" data-stimeo--roving-orientation-value="horizontal"
                data-stimeo--sortable-target="list"></ul>
          </div>`;
        const [fixed] = only(source, "composition-mismatch");
        expect(fixed?.fix).toMatchObject({
          text: "vertical",
          title: 'Set data-stimeo--roving-orientation-value to "vertical"',
        });
        expect(source.slice(fixed?.fix?.start, fixed?.fix?.end)).toBe("horizontal");

        const unnamed = withDemo({
          compositions: [
            {
              target: "",
              coController: "stimeo--roving",
              require: { value: "orientation", oneOf: [], default: "horizontal" },
              suggestion: "Remove the roving orientation.",
            },
          ],
        });
        const found = only(
          `<div data-controller="stimeo--demo stimeo--roving"
                data-stimeo--roving-orientation-value="vertical"></div>`,
          "composition-mismatch",
          unnamed,
        );
        expect(found).toHaveLength(1);
        expect(found[0]?.message).toBe(
          'data-stimeo--roving-orientation-value="vertical" on the scope element of "stimeo--demo" must be (none).',
        );
        expect(found[0]?.fix).toBeUndefined();
      });

      it("stays silent on a helper whose data: hash cannot be enumerated", () => {
        // A splatted hash may carry the companion's value itself, so its absence
        // from the literal part proves nothing.
        const list = (rest: string) => `
          <div data-controller="stimeo--sortable">
            <%= tag.ul data: { controller: "stimeo--roving", stimeo__sortable_target: "list"${rest} } %>
          </div>`;

        expect(only(list(""), "composition-mismatch")).toHaveLength(1);
        expect(only(list(", **options"), "composition-mismatch")).toEqual([]);
      });
    });

    describe("required companions", () => {
      it("names the target that has to declare the companion", () => {
        const source = `
          <nav data-controller="stimeo--overflow-menu" aria-label="Actions">
            <div data-stimeo--overflow-menu-target="items"><button type="button">Save</button></div>
            <div data-stimeo--overflow-menu-target="more" hidden><button type="button">More</button></div>
          </nav>`;
        const found = only(source, "missing-companion");

        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({
          severity: "error",
          message:
            'The "more" target of "stimeo--overflow-menu" must also declare "stimeo--menu" in data-controller.',
        });
        expect(found[0]?.fix).toBeUndefined();
      });

      it("judges the scope element for a rule on the scope itself", () => {
        const scoped = withDemo({
          companions: [
            { target: "", controller: "stimeo--roving", suggestion: "Add stimeo--roving." },
          ],
        });
        const found = only(
          `<div data-controller="stimeo--demo"></div>`,
          "missing-companion",
          scoped,
        );

        expect(found).toHaveLength(1);
        expect(found[0]?.message).toBe(
          'The scope element of "stimeo--demo" must also declare "stimeo--roving" in data-controller.',
        );
        expect(found[0]?.fix?.text).toBe("stimeo--demo stimeo--roving");
        expect(
          only(
            `<div data-controller="stimeo--demo stimeo--roving"></div>`,
            "missing-companion",
            scoped,
          ),
        ).toEqual([]);
      });

      it("stays silent on a helper whose data: hash cannot be enumerated", () => {
        const more = (rest: string) => `
          <nav data-controller="stimeo--overflow-menu" aria-label="Actions">
            <div data-stimeo--overflow-menu-target="items"><button type="button">Save</button></div>
            <%= tag.div data: { stimeo__overflow_menu_target: "more"${rest} } %>
          </nav>`;

        expect(only(more(""), "missing-companion")).toHaveLength(1);
        expect(only(more(", **menu_data"), "missing-companion")).toEqual([]);
      });
    });

    describe("undeclared targets", () => {
      it("skips a marker whose value is partly generated", () => {
        // Neutralization blanks the ERB tag in place, so the remnant would read
        // as a literal "treeitem" the rendering may never produce.
        const tree = (role: string) => `
          <ul data-controller="stimeo--tree-view" role="tree" aria-label="Files">
            <li role="treeitem" data-stimeo--tree-view-target="item">A</li>
            <li role="${role}">B</li>
          </ul>`;

        expect(only(tree("treeitem"), "undeclared-target").map((d) => d.message)).toEqual([
          'role="treeitem" inside "stimeo--tree-view" is not declared as its "item" target, so the controller never manages it.',
        ]);
        expect(only(tree("<%= kind %>treeitem"), "undeclared-target")).toEqual([]);
      });

      it("reads a rule without values as any non-empty value of its own attribute", () => {
        const declared = withDemo({
          targets: ["item"],
          targetDeclarations: [
            { attr: "role", target: "item", suggestion: "Declare the item." },
            { attr: "aria-roledescription", target: "item", suggestion: "Declare the item." },
          ],
        });
        const scope = (role: string) =>
          `<div data-controller="stimeo--demo"><span role="${role}">A</span></div>`;

        expect(only(scope("row"), "undeclared-target", declared).map((d) => d.message)).toEqual([
          'role="row" inside "stimeo--demo" is not declared as its "item" target, so the controller never manages it.',
        ]);
        expect(only(scope(""), "undeclared-target", declared)).toEqual([]);
        expect(only(scope("   "), "undeclared-target", declared)).toEqual([]);
      });
    });

    describe("cardinality wording", () => {
      it("names an uncounted target and the controller scope", () => {
        const source = `
          <div data-controller="stimeo--form-field">
            <input aria-label="Email" data-stimeo--form-field-target="control">
            <input aria-label="Confirmation" data-stimeo--form-field-target="control">
          </div>`;

        expect(only(source, "cardinality-violation").map((d) => d.message)).toEqual([
          '"stimeo--form-field" allows at most 1 "control" targets per controller scope, but found 2.',
        ]);
      });

      it("names the attribute value that is counted", () => {
        const source = `
          <div data-controller="stimeo--tabs">
            <div role="tablist" aria-label="Sections" data-stimeo--tabs-target="list">
              <button role="tab" aria-selected="true" data-stimeo--tabs-target="tab">A</button>
              <button role="tab" aria-selected="true" data-stimeo--tabs-target="tab">B</button>
            </div>
            <div role="tabpanel" aria-label="A" data-stimeo--tabs-target="panel">A</div>
            <div role="tabpanel" aria-label="B" data-stimeo--tabs-target="panel" hidden>B</div>
          </div>`;

        expect(only(source, "cardinality-violation").map((d) => d.message)).toEqual([
          '"stimeo--tabs" allows at most 1 "tab" targets with aria-selected set to "true" per controller scope, but found 2.',
        ]);
      });

      it("names an attribute counted whatever its value", () => {
        const counted = withDemo({
          targets: ["item"],
          cardinality: [
            {
              within: "",
              target: "item",
              attr: "aria-current",
              max: 1,
              suggestion: "Mark one item current.",
            },
          ],
        });
        const source = `
          <div data-controller="stimeo--demo">
            <a href="/a" aria-current="page" data-stimeo--demo-target="item">A</a>
            <a href="/b" aria-current="step" data-stimeo--demo-target="item">B</a>
          </div>`;

        expect(only(source, "cardinality-violation", counted).map((d) => d.message)).toEqual([
          '"stimeo--demo" allows at most 1 "item" targets with aria-current per controller scope, but found 2.',
        ]);
      });

      describe("a short count", () => {
        const nav = (area: string) => `
          <nav data-controller="stimeo--navigation-menu" aria-label="Main"
               data-stimeo--navigation-menu-open-on-hover-value="true">
            <ul>
              <li data-stimeo--navigation-menu-target="hoverArea">${area}</li>
              <li>
                <button data-stimeo--navigation-menu-target="trigger" aria-expanded="false"
                        aria-controls="p1">P</button>
                <div id="p1" data-stimeo--navigation-menu-target="panel" hidden>
                  <a href="/a">A</a>
                </div>
              </li>
            </ul>
          </nav>`;
        const message =
          '"stimeo--navigation-menu" requires at least 1 "trigger" targets per "hoverArea" target, but found 0.';

        it("is an error carrying the rule's suggestion when every element is readable", () => {
          const rule = manifest.controllers["stimeo--navigation-menu"]?.cardinality[0];

          expect(only(nav("<span>Nothing</span>"), "cardinality-violation")).toEqual([
            expect.objectContaining({
              severity: "error",
              message,
              suggestion: rule?.suggestion,
            }),
          ]);
          expect(rule?.suggestion).toContain("Wrap exactly one trigger per hoverArea");
        });

        it("is a warning naming the unreadable helper when one may hold the target", () => {
          expect(
            only(nav("<%= render_trigger data: trigger_data %>"), "cardinality-violation"),
          ).toEqual([
            expect.objectContaining({
              severity: "warning",
              message,
              suggestion:
                "Part of this scope is rendered by a helper, a non-literal data: hash or generated attributes, so the target may exist at runtime.",
            }),
          ]);
        });
      });
    });

    describe("numeric contract wording", () => {
      it("words an exclusive lower endpoint read from an older manifest", () => {
        const diagnostic = only(
          '<div data-stimeo--slider-step-value="0"></div>',
          "invalid-value",
          withSliderStep({ greaterThan: 0 }),
        );

        expect(diagnostic.map((d) => d.message)).toEqual([
          'Invalid value "0" for "stimeo--slider.step". Expected a number greater than 0.',
        ]);
      });

      it("words a whole-number contract", () => {
        const integer = withSliderStep({ finite: true, integer: true });

        expect(
          only('<div data-stimeo--slider-step-value="1.5"></div>', "invalid-value", integer).map(
            (d) => d.message,
          ),
        ).toEqual([
          'Invalid value "1.5" for "stimeo--slider.step". Expected a finite number with no fractional part.',
        ]);
        expect(
          only('<div data-stimeo--slider-step-value="2"></div>', "invalid-value", integer),
        ).toEqual([]);
      });
    });

    describe("ARIA requirement wording and fixes", () => {
      const dialog = (attrs: string) => `
        <div data-controller="stimeo--dialog">
          <button data-stimeo--dialog-target="trigger" data-action="stimeo--dialog#open">Open</button>
          <div data-stimeo--dialog-target="dialog" role="dialog" ${attrs} hidden></div>
        </div>`;

      it("lists every attribute that would satisfy a missing requirement", () => {
        expect(only(dialog('aria-modal="true"'), "missing-aria").map((d) => d.message)).toEqual([
          '"stimeo--dialog" requires aria-labelledby or aria-label on its "dialog" target.',
        ]);
      });

      it("fixes a value only where exactly one value is allowed", () => {
        const [single] = only(
          dialog('aria-modal="yes" aria-label="Confirm"'),
          "invalid-aria-value",
        );
        expect(single?.fix?.text).toBe("true");

        const source = `
          <div data-controller="stimeo--menu">
            <button id="menu-trigger" aria-haspopup="listbox" data-stimeo--menu-target="trigger">Actions</button>
            <ul role="menu" aria-labelledby="menu-trigger" data-stimeo--menu-target="menu" hidden>
              <li role="none"><button role="menuitem" data-stimeo--menu-target="item">Edit</button></li>
            </ul>
          </div>`;
        const found = only(source, "invalid-aria-value");
        expect(found).toHaveLength(1);
        expect(found[0]?.suggestion).toBe('Set aria-haspopup to "menu", "true".');
        expect(found[0]?.fix).toBeUndefined();
      });

      it("offers no fix for an attribute written without a value", () => {
        // A bare attribute has no value range to replace, so the rewrite has
        // nowhere to go and only the suggestion is offered.
        const found = only(dialog('aria-modal aria-label="Confirm"'), "invalid-aria-value");

        expect(found).toHaveLength(1);
        expect(found[0]?.message).toBe(
          'aria-modal="" is not valid on the "dialog" target of "stimeo--dialog". Expected "true".',
        );
        expect(found[0]?.fix).toBeUndefined();
      });
    });

    describe("keyboard reach", () => {
      const menu = (item: string) => `
        <div data-controller="stimeo--menu">
          <button id="menu-trigger" aria-haspopup="menu" data-stimeo--menu-target="trigger">Actions</button>
          <ul role="menu" aria-labelledby="menu-trigger" data-stimeo--menu-target="menu" hidden>
            <li role="none">${item}</li>
          </ul>
        </div>`;
      const slider = (thumb: string) => `
        <div data-controller="stimeo--slider">
          <div data-stimeo--slider-target="track">${thumb}</div>
        </div>`;

      it("counts a link as focusable only with an href", () => {
        expect(
          only(
            menu('<a role="menuitem" href="/edit" data-stimeo--menu-target="item">Edit</a>'),
            "keyboard-inaccessible",
          ),
        ).toEqual([]);
        expect(
          only(
            menu('<a role="menuitem" data-stimeo--menu-target="item">Edit</a>'),
            "keyboard-inaccessible",
          ),
        ).toHaveLength(1);
      });

      it("does not count a tabindex that is not an integer toward programmatic focus", () => {
        expect(
          only(
            menu('<div role="menuitem" tabindex="-1" data-stimeo--menu-target="item">Edit</div>'),
            "keyboard-inaccessible",
          ),
        ).toEqual([]);
        expect(
          only(
            menu(
              '<div role="menuitem" tabindex="first" data-stimeo--menu-target="item">Edit</div>',
            ),
            "keyboard-inaccessible",
          ).map((d) => d.message),
        ).toEqual([
          'The "item" target of "stimeo--menu" is not focusable (needs a native control or tabindex).',
        ]);
      });

      it("does not count a tabindex that is not an integer toward the Tab order", () => {
        expect(
          only(
            slider(
              '<div role="slider" aria-label="V" tabindex="0" data-stimeo--slider-target="thumb"></div>',
            ),
            "keyboard-inaccessible",
          ),
        ).toEqual([]);
        expect(
          only(
            slider(
              '<div role="slider" aria-label="V" tabindex="first" data-stimeo--slider-target="thumb"></div>',
            ),
            "keyboard-inaccessible",
          ).map((d) => d.message),
        ).toEqual([
          'The "thumb" target of "stimeo--slider" is not in the Tab order (needs a native control or tabindex="0").',
        ]);
      });
    });

    describe("name lists and suggestions", () => {
      it("says a controller declares no targets instead of printing an empty list", () => {
        const empty = withDemo({});

        expect(
          only(
            `<div data-controller="stimeo--demo"><span data-stimeo--demo-target="box"></span></div>`,
            "unknown-target",
            empty,
          ).map((d) => d.message),
        ).toEqual(['Unknown target "box" for "stimeo--demo". Known targets: (none).']);
      });

      it("suggests nothing for an empty name, even beside a one-letter candidate", () => {
        expect(didYouMean("", ["a", "ab"])).toBeUndefined();
        expect(didYouMean("b", ["a"])).toBe('Did you mean "a"?');
      });
    });
  });
});
