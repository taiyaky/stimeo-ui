import { MultiSelectController } from "../src/controllers/multi_select_controller";
import { describeChipExits } from "./helpers/chip_exits";
import { byId } from "./helpers/dom";

/** The options carry the selection here, so what changes them takes chips away too. */
describeChipExits(
  "multi-select",
  (application) => application.register("stimeo--multi-select", MultiSelectController),
  {
    "its option, taken off the page": {
      selected: ["a", "b"],
      leave: () => byId("b").remove(),
    },
    "its option, which a page morph deselects": {
      selected: ["a", "b"],
      leave: () => {
        byId("b").setAttribute("aria-selected", "false");
        byId("root").dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      },
    },
    "another option, which a page morph selects": {
      selected: ["a", "b"],
      leave: () => {
        byId("other").setAttribute("aria-selected", "true");
        byId("root").dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      },
    },
  },
);
