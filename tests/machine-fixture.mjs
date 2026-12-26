import { setImmediate } from "node:timers/promises"
import { VanillaMachine } from "@zag-js/vanilla"

// Zag queues sends in microtasks, including events sent by other actions.
export const settle = () => setImmediate()

export function startMachine(t, machine, connect, props) {
  const actor = new VanillaMachine(machine, props)
  actor.start()
  t.after(() => actor.stop())
  return {
    actor,
    api: () => connect(actor.service),
    async send(event) {
      actor.send(event)
      await settle()
    },
  }
}
