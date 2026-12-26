import "./focus.css"
import { ChakraProvider, defaultSystem } from "@chakra-ui/react"
import "@fontsource-variable/inter"
import { StrictMode } from "react"
import * as ReactDOM from "react-dom/client"
import App from "./app/app"

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement)

root.render(
  <StrictMode>
    <ChakraProvider value={defaultSystem}>
      <App />
    </ChakraProvider>
  </StrictMode>,
)
