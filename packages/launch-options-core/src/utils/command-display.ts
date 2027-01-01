export type CommandDisplayRow = {
  kind: "env" | "command" | "argument" | "separator" | "operator" | "text"
  text: string
}

const operators = new Set(["&&", "||", ";", "|", "&"])
const wrappers = new Set([
  "env",
  "gamemoderun",
  "gamescope",
  "mangohud",
  "prime-run",
  "umu-run",
])

// Keep source slices. Escapes affect word boundaries only, including for
// Windows paths. A quoted shell script is a single opaque argument.
function scan(command: string) {
  const words: string[] = []
  let start = 0
  let quote = ""
  let escaped = false
  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (escaped) {
      escaped = false
    } else if (char === "\\" && quote !== "'") {
      escaped = true
    } else if (quote) {
      if (char === quote) quote = ""
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (/\s/.test(char) || operators.has(char)) {
      if (start < i) words.push(command.slice(start, i))
      if (operators.has(char)) {
        const operator = operators.has(command.slice(i, i + 2))
          ? command.slice(i, i + 2)
          : char
        words.push(operator)
        i += operator.length - 1
      }
      start = i + 1
    }
  }
  const tail = command.slice(start)
  if (quote || escaped) return { words, unfinished: tail }
  if (tail) words.push(tail)
  return { words }
}

// Classify one command at a time so a later %command% cannot turn a setup
// command's positional arguments into wrappers.
function classify(words: string[], rows: CommandDisplayRow[]) {
  const marker = words.indexOf("%command%")
  let executable = ""
  let argumentsOnly = false

  function kind(text: string, index: number): CommandDisplayRow["kind"] {
    if (text === "%command%") {
      argumentsOnly = true
      return "command"
    }
    if (text === "--") {
      if (index < marker) executable = ""
      else argumentsOnly = true
      return "separator"
    }
    if (argumentsOnly || words[index - 1] === "-c") return "argument"
    if (/^[-+]/.test(text)) {
      if (!executable) argumentsOnly = true
      return "argument"
    }

    // Recipes using env can include names such as OptiScaler_V-Sync_X.
    if (
      (!executable || executable === "env") &&
      /^[A-Za-z_][\w.-]*=/.test(text)
    )
      return "env"

    const name = text.split(/[/\\]/).pop() || text
    if (
      !executable ||
      executable === "env" ||
      (index < marker && wrappers.has(name))
    ) {
      executable = name
      return "command"
    }
    // A bare word here could be a custom wrapper or a positional argument.
    if (
      index < marker &&
      !/^[-+]/.test(words[index - 1]) &&
      /^[\w.-]+$/.test(text) &&
      !/^(ba|z|da)?sh$/.test(executable) &&
      !/^python(?:\.exe)?"?$/i.test(executable)
    )
      return "text"
    return "argument"
  }

  words.forEach((text, index) => rows.push({ kind: kind(text, index), text }))
}

/**
 * Display hints for a composed Steam launch string, in source order.
 * Hosts with different quoting rules can supply source tokens directly.
 * Each row retains the original token spelling. This is not a shell parser
 * and the rows must never be used to rebuild or execute a command.
 */
export function parseCommandDisplay(
  command: string | string[],
): CommandDisplayRow[] {
  const { words, unfinished } =
    typeof command === "string" ? scan(command) : { words: command }
  const rows: CommandDisplayRow[] = []
  let start = 0
  words.forEach((text, index) => {
    if (!operators.has(text)) return
    classify(words.slice(start, index), rows)
    rows.push({ kind: "operator", text })
    start = index + 1
  })
  classify(words.slice(start), rows)
  if (unfinished) rows.push({ kind: "text", text: unfinished })
  return rows
}
