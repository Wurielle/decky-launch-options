import { createMachine, type Service } from "@zag-js/core"
import type { SettingsService } from "../settings-service.ts"
import type { Settings } from "../shared.ts"
import { visibleLaunchOptions } from "../utils/settings.ts"

type Collection = "launchOptions" | "environmentVariableMerges"

function collectionItems(settings: Settings, collection: Collection) {
  return collection === "launchOptions"
    ? visibleLaunchOptions(settings)
    : settings[collection]
}

interface MasterDetailSchema {
  props: { settings: SettingsService; collection: Collection }
  state: "ready"
  context: {
    selectedId: string | null
    items: Settings[Collection]
  }
  event: { type: "SELECT"; id: string | null }
  action: "select"
  effect: "subscribe"
}

export const masterDetailMachine = createMachine<MasterDetailSchema>({
  initialState: () => "ready",
  context: ({ prop, bindable }) => ({
    // A rollback can remove the selection before React commits the next list.
    selectedId: bindable<string | null>(() => ({
      defaultValue: null,
      sync: true,
    })),
    items: bindable(() => ({
      defaultValue: collectionItems(
        prop("settings").store.state,
        prop("collection"),
      ),
    })),
  }),
  effects: ["subscribe"],
  states: {
    ready: {
      on: { SELECT: { actions: ["select"] } },
    },
  },
  implementations: {
    actions: {
      select({ context, event, prop }) {
        const exists = collectionItems(
          prop("settings").store.state,
          prop("collection"),
        ).some(({ id }) => id === event.id)
        context.set("selectedId", exists ? event.id : null)
      },
    },
    effects: {
      subscribe({ prop, context }) {
        const settings = prop("settings")
        const collection = prop("collection")
        // Settings may have loaded between creating this machine and starting it.
        context.set("items", collectionItems(settings.store.state, collection))
        return settings.store.subscribe(({ currentVal, prevVal }) => {
          if (
            currentVal[collection] === prevVal[collection] &&
            currentVal.hiddenLaunchOptions === prevVal.hiddenLaunchOptions
          )
            return
          const items = collectionItems(currentVal, collection)
          context.set("items", items)
          const selected = context.get("selectedId")
          if (selected !== null && !items.some(({ id }) => id === selected)) {
            context.set("selectedId", null)
          }
        })
      },
    },
  },
})

export function connect({ state, context, send }: Service<MasterDetailSchema>) {
  // Normally repaired on load. A host-supplied cache can bypass normalization.
  const items = context
    .get("items")
    .filter(({ id }) => typeof id === "string" && id.length > 0)
    .map(({ id, name }) => ({
      id,
      title: name || "Unnamed",
    }))
  const selected = context.get("selectedId")
  const selectedId = items.some(({ id }) => id === selected) ? selected : null
  return {
    state: state.get(),
    pendingConfirmation: null,
    selectedId: selectedId ?? "new",
    isNew: selectedId === null,
    items,
    navKey: items
      .map(({ id }) => id.replace(/[%|]/g, encodeURIComponent))
      .join("|"),
    select: (id: string | null) => send({ type: "SELECT", id }),
  }
}
