export type ConfirmationEvent = {
  type: "CONFIRM" | "CANCEL"
  confirmationId: number
}

// Capture the request when the dialog is rendered. Reading the current ID
// inside the callback would let an old dialog act on a newer request.
export function connectConfirmation(
  confirmationId: number,
  send: (event: ConfirmationEvent) => void,
) {
  return {
    confirmationId,
    confirm: () => send({ type: "CONFIRM", confirmationId }),
    cancel: () => send({ type: "CANCEL", confirmationId }),
  }
}

export function matchesConfirmation({
  context,
  event,
}: {
  context: { get(key: "confirmationId"): number }
  event: { type: string; confirmationId?: number }
}) {
  return event.confirmationId === context.get("confirmationId")
}
