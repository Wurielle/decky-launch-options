export interface DloCommandInfo {
  COMMAND: string
  SHORT_SH_COMMAND_PATH: string
  FULL_SH_COMMAND_PATH: string
}

export function appLaunchOptionsIsDloCommand(
  appLaunchOptions: string,
  info?: { COMMAND: string },
): boolean {
  if (!info) return false

  const command = appLaunchOptions.trim()
  return command === info.COMMAND
}

// Keep quotes and escapes together while splitting shell operators, including
// "setup&&launcher" with no spaces. Keep a simple Bash array assignment
// together so its elements cannot be mistaken for an invocation.
function shellClauses(command: string): string[][] {
  const tokens = command.match(
    /#[^\n]*|[;&|\n]|[A-Za-z_]\w*=\((?:[^()"'\\;&|]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')*\)|(?:[^\s"'\\;&|]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g,
  )
  const clauses: string[][] = []
  let words: string[] = []
  for (const token of tokens ?? []) {
    // Only an unquoted # at the start of a word opens a comment. Keep
    // the newline as a separator so a following command is still visible.
    if (token.startsWith("#")) continue
    if (/^[;&|\n]$/.test(token)) {
      if (words.length) clauses.push(words)
      words = []
    } else {
      words.push(token.replace(/^(["'])(.*)\1$/s, "$2"))
    }
  }
  if (words.length) clauses.push(words)
  return clauses
}

// Follow known launch wrappers, but stop at data-only commands such as echo.
function inlineCommand(words: string[]) {
  let index = 0
  while (index < words.length) {
    const word = words[index]
    if (/^(?:exec|command|--)$|^[A-Za-z_]\w*=/.test(word)) {
      index++
      continue
    }
    if (/(?:^|\/)(?:gamemoderun|mangohud)$/.test(word)) {
      index++
      if (words[index] === "--dlsym") index++
      continue
    }
    if (/(?:^|\/)gamescope$/.test(word)) {
      const separator = words.indexOf("--", index + 1)
      if (separator < 0) break
      index = separator + 1
      continue
    }
    if (/(?:^|\/)nice$/.test(word)) {
      index++
      const flag = words[index]
      if (flag === "-n" || flag === "--adjustment") {
        if (!/^[+-]?\d+$/.test(words[index + 1])) break
        index += 2
      } else if (/^(?:-n|--adjustment=|-)[+-]?\d+$/.test(flag)) index++
      continue
    }
    if (/(?:^|\/)taskset$/.test(word)) {
      index++
      const list = words[index] === "-c" || words[index] === "--cpu-list"
      if (list) index++
      if (words[index] === "--") index++
      // Only the invocation form has a mask/list followed by a command.
      // Never skip -p/--pid, which operates on a running process.
      const operand = words[index]
      const valid = list
        ? operand
            ?.split(",")
            .every((cpu) => /^\d+(?:-\d+(?::\d+)?)?$/.test(cpu))
        : /^(?:0x)?[\da-f]+$/i.test(operand)
      if (!valid) break
      index++
      continue
    }
    if (/(?:^|\/)ionice$/.test(word)) {
      index++
      while (words[index]?.startsWith("-")) {
        const flag = words[index]
        if (flag === "-t" || flag === "--ignore") index++
        else if (/^(?:-[cn]|--class|--classdata)$/.test(flag)) {
          if (
            !/^(?:\d+|none|realtime|best-effort|idle)$/.test(words[index + 1])
          )
            break
          index += 2
        } else if (
          /^(?:-[cn]|--(?:class|classdata)=)(?:\d+|none|realtime|best-effort|idle)$/.test(
            flag,
          )
        )
          index++
        else break
      }
      continue
    }
    if (/(?:^|\/)time$/.test(word)) {
      index++
      while (words[index]?.startsWith("-")) {
        const flag = words[index]
        if (
          /^(?:-[apvq]+|--append|--portability|--quiet|--verbose)$/.test(flag)
        )
          index++
        else if (/^(?:-[fo]|--format|--output)$/.test(flag)) index += 2
        else if (/^(?:-[fo].+|--(?:format|output)=)/.test(flag)) index++
        else break
      }
      continue
    }
    if (!/(?:^|\/)env$/.test(word)) break
    index++
    while (words[index]?.startsWith("-")) {
      const flag = words[index++]
      if (flag === "--") break
      // env -S inserts words at this point, including the executable.
      // Treat the text as arguments only. Never execute it as a shell script.
      if (
        flag.startsWith("-S") ||
        flag === "--split-string" ||
        flag.startsWith("--split-string=")
      ) {
        const operand =
          flag === "-S" || flag === "--split-string"
            ? words[index++]
            : flag.replace(/^(?:-S|--split-string=)/, "")
        if (!operand) return []
        // GNU env splits arguments on whitespace. A semicolon in e.g.
        // WINEDLLOVERRIDES is literal, not the end of the launch clause.
        const args = operand
          .replace(/^(["'])(.*)\1$/s, "$2")
          .match(/(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g)
          ?.map((arg) => arg.replace(/^(["'])(.*)\1$/s, "$2"))
        words = [...(args ?? []), ...words.slice(index)]
        index = 0
        continue
      }
      if (/^(?:-[uCa]|--unset|--chdir|--argv0)$/.test(flag)) index++
    }
  }
  return words.slice(index)
}

// Only inspect the command string of a shell invocation. In particular,
// --noprofile and -e may precede -c, and -o/-O consume a separate operand.
function shellScript(words: string[]) {
  if (!/(?:^|\/)(?:ba|da|z|k)?sh$/.test(words[0])) return
  for (let i = 1; i < words.length; i++) {
    const option = words[i]
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(option) && words[i + 1])
      // The first argument after the script is $0 and is excluded from "$@".
      return {
        script: words[i + 1],
        argv0: words[i + 2],
        args: words.slice(i + 3),
      }
    if (/^(?:[-+][oO]|--rcfile|--init-file)$/.test(option)) i++
    else if (!/^(?:--[\w-]+|[-+][a-zA-Z]+)$/.test(option)) break
  }
  return undefined
}

export function classifyCommand(
  appLaunchOptions: string,
  info: DloCommandInfo,
): "managed" | "unmanaged" | "unknown" {
  const isLauncher = (word: string) =>
    !!word &&
    (word === info.SHORT_SH_COMMAND_PATH || word === info.FULL_SH_COMMAND_PATH)
  const launcherVariables = new Set<string>()
  // A shell may expand HOME or an assigned variable differently. This is
  // enough to veto capture, never sufficient to authorize a restoration.
  const mentionsLauncher = (word: string) => {
    // Shell groups can touch the executable and adjacent quoted segments
    // form one word, e.g. ("$HOME"/.dlo/run ...). Only veto capture here.
    const matches = (part: string) => {
      // Both the assigned value and a guard's fallback can supply the
      // executable. Never resolve a subscript or evaluate a shell expansion.
      while (part.startsWith("${")) {
        const parameter =
          /^\$\{([A-Za-z_]\w*)(?:\[[^\]]+\])?(\}$|:?[?=+-])/.exec(part)
        if (!parameter) break
        if (launcherVariables.has(parameter[1])) return true
        if (parameter[2] === "}" || !part.endsWith("}")) break
        part = part.slice(parameter[0].length, -1)
      }
      if (part.startsWith("$") && launcherVariables.has(part.slice(1)))
        return true
      const path = part
        .replace(/^\$(?:HOME|\{HOME\})(?=\/)/, "~")
        .replace(/\/(?:\.?\/)+/g, "/")
      // A script may have changed directory to HOME.
      return isLauncher(path) || isLauncher("~/" + path.replace(/^\.\//, ""))
    }
    return (
      word.split(/[\s"'();&|<>]+/).some(matches) ||
      word
        .replace(/["']/g, "")
        .split(/[\s();&|<>]+/)
        .some(matches)
    )
  }
  const printsOrTests = (word: string) =>
    /(?:^|\/)(?:echo|printf|test)$/.test(word)
  // A command substitution can run the launcher inside an echo or printf.
  function hasLauncherSubstitution(word: string) {
    for (const [, body] of word.matchAll(/\$\(([^()]*)\)/g)) {
      for (const clause of shellClauses(body)) {
        const command = inlineCommand(clause)
        if (!printsOrTests(command[0]) && command.some(mentionsLauncher))
          return true
      }
    }
    return false
  }
  const isDataCommand = (words: string[]) =>
    printsOrTests(words[0]) && !words.some(hasLauncherSubstitution)
  // An assignment alone is data. If a later clause invokes the variable,
  // we cannot safely capture it or assume what its expansion will be.
  function rememberAssignments(words: string[]) {
    for (const word of words) {
      const assignment = /^([A-Za-z_]\w*)=(.*)$/s.exec(word)
      if (assignment && mentionsLauncher(assignment[2]))
        launcherVariables.add(assignment[1])
    }
  }

  let uncertain = false
  // Prefix assignments run substitutions before the command, even for
  // data-only commands such as echo. Check them before stripping wrappers.
  function inspectCommand(words: string[]) {
    if (
      words.some((word, index) => {
        if (!/^[A-Za-z_]\w*=/.test(word) || !word.includes("$(")) return false
        if (/^[^=]+='[^']*'$/.test(word)) return false
        // Unquoted substitutions can span tokens in the outer clause.
        return hasLauncherSubstitution(
          word.includes(")") ? word : words.slice(index).join(" "),
        )
      })
    )
      uncertain = true
    return inlineCommand(words)
  }
  const managed = shellClauses(appLaunchOptions).some((words) => {
    const game = words.indexOf("%command%")
    const beforeGame = game < 0 ? words : words.slice(0, game)
    let prefix = inspectCommand(beforeGame)
    if (!isDataCommand(prefix)) rememberAssignments(beforeGame)
    // Each forwarding shell consumes its script and $0. Follow only an
    // executable "$@" with unchanged arguments, never a printed argument.
    while (prefix.length) {
      if (isDataCommand(prefix)) return false
      if (game >= 0 && isLauncher(prefix[0])) return true
      const shell = shellScript(prefix)
      if (!shell) {
        if (prefix.some(mentionsLauncher)) uncertain = true
        return false
      }

      let forward = false
      let changedArgs = false
      let dataOnly = true
      for (const parts of shellClauses(shell.script)) {
        const command = inspectCommand(parts)
        if (isDataCommand(command)) continue
        rememberAssignments(parts)
        dataOnly = false
        if (command[0] === "shift" || command[0] === "set") changedArgs = true
        if (!changedArgs && /^(?:\$@|\$\{@\})$/.test(command[0])) {
          // "$@" can supply only the wrapper prefix. Never discard an
          // appended launcher and then save the script as its own original.
          const tail = command.slice(1)
          if (tail.some(mentionsLauncher)) {
            const placeholder = tail.indexOf("%command%")
            if (game < 0 && placeholder >= 0) {
              const expanded = inlineCommand([
                ...shell.args,
                ...tail.slice(0, placeholder),
              ])
              if (isLauncher(expanded[0])) return true
              if (isDataCommand(expanded)) continue
            }
            uncertain = true
            continue
          }
          forward = true
          continue
        }
        const launcher = command.findIndex(isLauncher)
        if (launcher < 0) {
          if (command.some(mentionsLauncher)) uncertain = true
          continue
        }
        const forwardsGame = command
          .slice(launcher + 1)
          .some(
            (arg) =>
              arg === "%command%" ||
              (game >= 0 && /^\$(?:[@*0-9]|\{(?:[@*]|\d+)\})$/.test(arg)),
          )
        if (launcher === 0 && forwardsGame) return true
        // A redirect may touch the placeholder, or a previous clause may
        // supply the game via positional arguments. The launcher is still
        // executable even if we cannot establish how the game is forwarded.
        if (launcher === 0 || game >= 0 || forwardsGame) uncertain = true
      }
      if (dataOnly) return false
      if (shell.argv0 && mentionsLauncher(shell.argv0)) uncertain = true
      if (!forward) {
        if (shell.args.some(mentionsLauncher)) uncertain = true
        return false
      }
      prefix = inspectCommand(shell.args)
    }
    return false
  })
  return managed ? "managed" : uncertain ? "unknown" : "unmanaged"
}

export function appLaunchOptionsIncludesSupportedDloCommand(
  appLaunchOptions: string,
  info: DloCommandInfo,
): boolean {
  return classifyCommand(appLaunchOptions, info) === "managed"
}
