interface Window {
  dloRestorationAccount?: number
  dloLaunchOptionsRestored?: Promise<
    Record<string, import("./adapters/decky/steam").RestoredAppLaunchOptions>
  >
  /** Set while DLO is loaded; see the README's third-party integration section. */
  deckyLaunchOptionsApiVersion?: number
}

declare module "*.svg" {
  const content: string
  export default content
}

declare module "*.png" {
  const content: string
  export default content
}

declare module "*.jpg" {
  const content: string
  export default content
}
