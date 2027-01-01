import { randomBytes } from "node:crypto"

// Keep a distinct private URL for each image while its app remains installed.
export function grantArtwork(games, previous) {
  const existing = new Map()
  for (const [url, { appId, logo }] of previous)
    existing.set(logo ? "logo-" + appId : String(appId), url)
  const grants = new Map()
  for (const game of games) {
    const { appId } = game
    game.cover =
      existing.get(String(appId)) ?? "/cover/" + randomBytes(24).toString("hex")
    game.logo =
      existing.get("logo-" + appId) ??
      "/logo/" + randomBytes(24).toString("hex")
    grants.set(game.cover, { appId, logo: false })
    grants.set(game.logo, { appId, logo: true })
  }
  return grants
}
