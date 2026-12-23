import { createMachine, type Service } from "@zag-js/core"
import type { SettingsService } from "../settings-service.ts"
import type { Settings } from "../shared.ts"

type Collection = "launchOptions" | "environmentVariableMerges"

interface MasterDetailSchema {
  props: { settings: SettingsService; collection: Collection }
  state: "ready"
  context: {
    selectedId: string
    items: Settings[Collection]
  }
  event: { type: "SELECT"; id: string }
  action: "select"
  effect: "subscribe"
}

export const masterDetailMachine = createMachine<MasterDetailSchema>({
  initialState: () => "ready",
  context: ({ prop, bindable }) => ({
    // A rollback can remove the selection before React commits the next list.
    selectedId: bindable(() => ({ defaultValue: "new", sync: true })),
    items: bindable(() => ({
      defaultValue: prop("settings").store.state[prop("collection")],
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
        const exists = prop("settings").store.state[prop("collection")].some(
          ({ id }) => id === event.id,
        )
        context.set("selectedId", exists ? event.id : "new")
      },
    },
    effects: {
      subscribe({ prop, context }) {
        const settings = prop("settings")
        const collection = prop("collection")
        // Settings may have loaded between creating this machine and starting it.
        context.set("items", settings.store.state[collection])
        return settings.store.subscribe(({ currentVal, prevVal }) => {
          if (currentVal[collection] === prevVal[collection]) return
          const items = currentVal[collection]
          context.set("items", items)
          const selected = context.get("selectedId")
          if (selected !== "new" && !items.some(({ id }) => id === selected)) {
            context.set("selectedId", "new")
          }
        })
      },
    },
  },
})

export function connect({ state, context, send }: Service<MasterDetailSchema>) {
  const items = context.get("items").map(({ id, name }) => ({
    id,
    title: name || "Unnamed",
  }))
  const selected = context.get("selectedId")
  const selectedId = items.some(({ id }) => id === selected) ? selected : "new"
  return {
    state: state.get(),
    pendingConfirmation: null,
    selectedId,
    isNew: selectedId === "new",
    items,
    navKey: items.map(({ id }) => id).join("|"),
    select: (id: string) => send({ type: "SELECT", id }),
  }
}
