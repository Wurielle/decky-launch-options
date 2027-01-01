// Third-party imports and host metadata may omit a name or supply a non-string.
export function notificationName(value: unknown) {
  return typeof value === "string" ? value.trim() || undefined : undefined
}
