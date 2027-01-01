import assert from "node:assert/strict"
import test from "node:test"
import { toHierarchicalLaunchOptions } from "launch-options-core/utils"

test("prefixes retain depth-first ownership across duplicate names and active sorting", () => {
  const options = [
    { id: "leaf", name: "GPU Clock  Limit" },
    { id: "other", name: "GPUClock" },
    { id: "first", name: "GPU", valueId: "gpu", valueName: "A" },
    { id: "sibling", name: "GPU Boost" },
    { id: "second", name: "GPU", valueId: "gpu", valueName: "B" },
    { id: "parent", name: "GPU Clock" },
    { id: "alpha", name: "Alpha" },
  ]
  const rows = toHierarchicalLaunchOptions(
    options,
    true,
    "local-active",
    (item) => item.id === "leaf",
  )
  assert.deepEqual(
    rows.map(({ launchOption, displayName, indentLevel }) => [
      launchOption.id,
      displayName,
      indentLevel,
    ]),
    [
      ["first", "GPU", 0],
      ["parent", "Clock", 1],
      ["leaf", "Limit", 2],
      ["sibling", "Boost", 1],
      ["alpha", "Alpha", 0],
      ["second", "GPU", 0],
      ["other", "GPUClock", 0],
    ],
  )
})
