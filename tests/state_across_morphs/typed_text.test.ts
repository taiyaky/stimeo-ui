import { ColorPickerController } from "../../src/controllers/color_picker_controller";
import { ComboboxController } from "../../src/controllers/combobox_controller";
import { MultiSelectController } from "../../src/controllers/multi_select_controller";
import { OtpController } from "../../src/controllers/otp_controller";
import { TagsInputController } from "../../src/controllers/tags_input_controller";
import { cleanUpMorphPage } from "../helpers/component_morphs";
import { describeTypedText } from "../helpers/typed_text";

/** A text nobody has confirmed, as its component moves with a Turbo morph or without one. */

cleanUpMorphPage();

const target = (name: string, part: string) => `data-stimeo--${name}-target="${part}"`;

describeTypedText(
  "otp",
  OtpController,
  (value) => `<input id="typed" maxlength="1" value="${value}" ${target("otp", "field")}>
    <input id="second" maxlength="1" ${target("otp", "field")}>
    <input type="hidden" name="code" ${target("otp", "value")}>`,
);

describeTypedText(
  "tags-input",
  TagsInputController,
  (value) => `<ul ${target("tags-input", "tags")}></ul>
    <input id="typed" value="${value}" ${target("tags-input", "input")}>`,
);

describeTypedText(
  "combobox",
  ComboboxController,
  (value) => `<input id="typed" role="combobox" value="${value}" ${target("combobox", "input")}>
    <ul role="listbox" hidden ${target("combobox", "list")}></ul>`,
);

describeTypedText(
  "multi-select",
  MultiSelectController,
  (value) => `<ul ${target("multi-select", "tags")}></ul>
    <input id="typed" role="combobox" value="${value}" ${target("multi-select", "input")}>
    <ul role="listbox" hidden ${target("multi-select", "list")}></ul>`,
);

describeTypedText(
  "color-picker",
  ColorPickerController,
  (value) => `<input id="typed" value="${value}" ${target("color-picker", "hex")}>`,
  ["#000000", "#000000", "#000000"],
);
