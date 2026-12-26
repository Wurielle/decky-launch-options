import { readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import deckyPlugin from "@decky/rollup"
import replace from "@rollup/plugin-replace"

const root = resolve(import.meta.dirname, "../..")
const dist = join(root, "dist")
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))

const config = deckyPlugin(
  {
    plugins: [
      {
        name: "clean-plugin-dist",
        buildStart() {
          rmSync(dist, { recursive: true, force: true })
        },
      },
      replace({
        preventAssignment: false,
        "process.env.HOMEPAGE": JSON.stringify(pkg.homepage),
      }),
    ],
  },
  root,
)

// Decky's preset hardcodes both cleanup and output to the working directory.
config.plugins = config.plugins.filter((plugin) => plugin.name !== "delete")
config.output.dir = dist

export default config
