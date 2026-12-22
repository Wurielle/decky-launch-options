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
    selectedId: bindable(() => ({ defaultValue: "new" })),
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
      select({ context, event }) {
        const exists = context.get("items").some(({ id }) => id === event.id)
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
          if (!items.some(({ id }) => id === context.get("selectedId"))) {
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
  const selectedId = context.get("selectedId")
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
