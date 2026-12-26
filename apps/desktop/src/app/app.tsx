import { getVersion } from "@tauri-apps/api/app"
import { isTauri } from "@tauri-apps/api/core"
import { useEffect, useState } from "react"

export default function App() {
  const [version, setVersion] = useState<string>()

  useEffect(() => {
    if (isTauri()) {
      void getVersion().then(setVersion)
    }
  }, [])

  return (
    <main>
      <img src="/icon.svg" width="72" height="72" alt="" />
      <h1>Launch Options</h1>
      <p>Desktop{version && ` · v${version}`}</p>
    </main>
  )
}
