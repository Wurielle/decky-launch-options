import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export function seed(home) {
  const games = [
    [4101, "Aurora Circuit", "-windowed -novid", 1],
    [4276, "Beacon Valley", "", 4],
    [4412, "Cloud Harbor", "MANGOHUD=1 %command%", 24],
    [4553, "Drift Rally", "-fullscreen", 49],
    [4708, "Echo Station", "", 110],
    [4821, "Frostline", "gamescope -f -- %command%", 180],
    [4969, "Garden Tactics", "", 0],
    [5105, "Lunar Courier", "-skipintro", 0],
    [228980, "Steamworks Common Redistributables", "", 0],
  ]
  const config = join(home, "Steam/userdata/42/config")
  const apps = join(home, "Steam/steamapps")
  mkdirSync(config, { recursive: true })
  mkdirSync(apps)
  writeFileSync(join(home, ".browser-fixture"), "")
  const fields = []
  for (const [id, name, options, hours] of games) {
    const played = hours ? Math.floor(Date.now() / 1000) - hours * 3600 : 0
    writeFileSync(
      join(apps, "appmanifest_" + id + ".acf"),
      `AppState { appid ${id} name "${name}" installdir "${name}" LastPlayed ${played} }`,
    )
    if (options) fields.push(`${id} { LaunchOptions "${options}" }`)
  }
  writeFileSync(
    join(config, "localconfig.vdf"),
    `UserLocalConfigStore { Software { Valve { Steam { Apps {
${fields.join("\n")}
} } } } }`,
  )
}
