import { createSystem, defaultConfig, defineConfig } from "@chakra-ui/react"
import { dialogAnatomy, switchAnatomy } from "@chakra-ui/react/anatomy"
import { useLayoutEffect, useState } from "react"

// OpenPencil Desktop themes. The artwork tints are separate from the 12 solid roles.
const palettes = {
  "Black & White": {
    canvas: "#0B0B0C",
    panel: "#151516",
    card: "#1B1B1D",
    control: "#101011",
    border: "#3B3B3E",
    text: "#F2F2F3",
    muted: "#B6B6BA",
    accent: "#F0F0F1",
    "on-accent": "#141415",
    active: "#28282A",
    selected: "#353538",
    indicator: "#303033",
    artwork: {
      top: "#161618",
      mid: "#0F0F11",
      base: "#141415",
      header: "#161617",
      reflection: "#101011",
    },
  },
  "Amber & Walnut": {
    canvas: "#191612",
    panel: "#241F1A",
    card: "#2D2721",
    control: "#181511",
    border: "#55493D",
    text: "#FFF7E9",
    muted: "#D0BFA9",
    accent: "#FFB94E",
    "on-accent": "#241707",
    active: "#44331F",
    selected: "#553A19",
    indicator: "#3D342B",
    artwork: {
      top: "#4F3416",
      mid: "#2E2214",
      base: "#1E1915",
      header: "#261F19",
      reflection: "#100D0A",
    },
  },
  "Mint & Forest": {
    canvas: "#091913",
    panel: "#11261F",
    card: "#1A3028",
    control: "#0B1915",
    border: "#38584A",
    text: "#EFFFF6",
    muted: "#ADCDBF",
    accent: "#58E5B3",
    "on-accent": "#052419",
    active: "#173E33",
    selected: "#174F40",
    indicator: "#284137",
    artwork: {
      top: "#0C3F30",
      mid: "#0A281E",
      base: "#0C201B",
      header: "#102820",
      reflection: "#06130E",
    },
  },
  "Orchid & Aubergine": {
    canvas: "#1C1026",
    panel: "#281C32",
    card: "#33263F",
    control: "#190F21",
    border: "#554360",
    text: "#FBF4FF",
    muted: "#CCBAD8",
    accent: "#DBA0FF",
    "on-accent": "#280C37",
    active: "#452956",
    selected: "#583270",
    indicator: "#44344E",
    artwork: {
      top: "#48265C",
      mid: "#2D193B",
      base: "#22142E",
      header: "#2D1A39",
      reflection: "#10091A",
    },
  },
  "Coral & Charcoal": {
    canvas: "#17161B",
    panel: "#232126",
    card: "#2D292F",
    control: "#151418",
    border: "#53464D",
    text: "#FFF7F4",
    muted: "#D4BEC2",
    accent: "#FF9180",
    "on-accent": "#2F1013",
    active: "#482B31",
    selected: "#5E3038",
    indicator: "#3E343B",
    artwork: {
      top: "#50292E",
      mid: "#2D1D22",
      base: "#1E1C23",
      header: "#26232A",
      reflection: "#100F13",
    },
  },
  "Black & Orange": {
    canvas: "#000000",
    panel: "#0D0D0D",
    card: "#171717",
    control: "#050505",
    border: "#3D3936",
    text: "#F8F6F4",
    muted: "#C8C3C0",
    accent: "#FF700C",
    "on-accent": "#090400",
    active: "#311A0C",
    selected: "#4D2307",
    indicator: "#2A2725",
    artwork: {
      top: "#291000",
      mid: "#100600",
      base: "#030303",
      header: "#080808",
      reflection: "#000000",
    },
  },
  jade: {
    canvas: "#101A27",
    panel: "#121F2F",
    card: "#1A293B",
    control: "#0D1928",
    border: "#405A76",
    text: "#F3F8FC",
    muted: "#B2C5D8",
    accent: "#219FFC",
    "on-accent": "#071E33",
    active: "#1C3B56",
    selected: "#1C4262",
    indicator: "#2A435C",
    artwork: {
      top: "#173654",
      mid: "#14263A",
      base: "#101B29",
      bottom: "#0F1C2A",
      backdrop: "#1B4972",
      glow: "#1B3D5A",
      header: "#121F2F",
      reflection: "#09111C",
    },
  },
}

type ThemeId = keyof typeof palettes
// The original six labels are also their persisted IDs.
const themeIds = Object.keys(palettes) as ThemeId[]
export const themeOptions = themeIds.map((value) => ({
  value,
  label: value === "jade" ? "Jade" : value,
}))
const defaultTheme: ThemeId = "Black & White"
const preference = "dlo.desktop.theme"
const valid = (name: string | null): name is ThemeId =>
  name !== null && Object.prototype.hasOwnProperty.call(palettes, name)

function initialTheme() {
  try {
    const saved = localStorage.getItem(preference)
    if (valid(saved)) return saved
  } catch {
    // A webview may disallow storage.
  }
  return defaultTheme
}

export function useDesktopTheme() {
  const [name, setName] = useState(initialTheme)
  useLayoutEffect(() => {
    // Portals are mounted outside the app root.
    document.documentElement.dataset.desktopTheme = name
    return () => {
      delete document.documentElement.dataset.desktopTheme
    }
  }, [name])

  function select(next: string) {
    if (!valid(next)) return
    setName(next)
    localStorage.setItem(preference, next)
  }
  return { name, select }
}

function variables(name: ThemeId) {
  const { artwork, ...roles } = palettes[name]
  const { top, mid, base, header, reflection } = artwork
  const { canvas } = roles
  // The original Steam-blue interface has a distinct main backdrop and sidebar.
  const { bottom, backdrop, glow } =
    "backdrop" in artwork
      ? artwork
      : { bottom: canvas, backdrop: top, glow: mid }
  // The neutral design has a denser scrim over its full-colour artwork.
  const neutral = name === "Black & White"
  const [a, b, c, d, e, f] = neutral
    ? ["92", "AC", "CE", "E0", "AA", "4D"]
    : ["33", "66", "A0", "C0", "80", "10"]
  return {
    ...Object.fromEntries(
      Object.entries(roles).map(([role, color]) => [`--dlo-${role}`, color]),
    ),
    // Jade's button blue has insufficient text contrast on highlighted surfaces.
    "--dlo-emphasis": name === "jade" ? roles.text : roles.accent,
    "--dlo-sidebar": `linear-gradient(${top}, ${mid} 17%, ${base} 47% 65%, ${bottom})`,
    "--dlo-sidebar-fade": `linear-gradient(${base} 6%, ${base}ED 23%, ${base}B0 44%, ${base}${neutral ? "72" : "2A"} 69%, ${base}${neutral ? "98" : "73"} 76%, ${base}FB 86%, ${base})`,
    "--dlo-backdrop": `radial-gradient(ellipse at 98% 105%, ${glow}, transparent 36%), linear-gradient(${backdrop}, ${canvas} 46%)`,
    "--dlo-backdrop-fade": `linear-gradient(${canvas}${a}, ${canvas}${b} 7%, ${canvas}${c} 18%, ${canvas}${d} 29%, ${canvas}${e} 48%, ${canvas}${f})`,
    "--dlo-header": `linear-gradient(90deg, ${header}, ${header}A6 35%, ${header}00), linear-gradient(${header}00 40%, ${header})`,
    "--dlo-reflection": `linear-gradient(${reflection}90, ${reflection}C7)`,
  }
}

const token = (
  role: keyof Omit<(typeof palettes)[ThemeId], "artwork"> | "emphasis",
) => ({
  value: `var(--dlo-${role})`,
})

// Portalled controls live outside the desktop shell's font inheritance.
export const desktopFont = "'Inter Variable', sans-serif"

export const detailsSectionTitle = {
  textStyle: "md",
  fontWeight: "semibold",
  fontFamily: "inherit",
} as const

// Leave 24px around standard dialogs, including expanded, scrollable forms.
const dialogLimit = "calc(100% - 3rem)"
const dialogSize = (maxW: string) => ({
  content: { width: dialogLimit, maxW },
})

export const desktopSystem = createSystem(
  defaultConfig,
  defineConfig({
    globalCss: {
      html: { ...variables(defaultTheme), colorPalette: "brand" },
      ...Object.fromEntries(
        themeIds
          .filter((name) => name !== defaultTheme)
          .map((name) => [
            `html[data-desktop-theme="${name}"]`,
            variables(name),
          ]),
      ),
    },
    theme: {
      layerStyles: {
        viewSelector: {
          value: {
            bg: "bg.control",
            borderWidth: "1px",
            borderColor: "border",
            rounded: "6px",
            shadow: "none",
            p: "3px",
            gap: "1",
            flexShrink: "0",
          },
        },
      },
      semanticTokens: {
        colors: {
          bg: {
            DEFAULT: token("canvas"),
            panel: token("panel"),
            muted: token("card"),
            emphasized: token("selected"),
            control: token("control"),
            active: token("active"),
            indicator: token("indicator"),
          },
          fg: {
            DEFAULT: token("text"),
            muted: token("muted"),
            subtle: token("muted"),
          },
          border: { DEFAULT: token("border"), emphasized: token("border") },
          brand: {
            solid: token("accent"),
            emphasis: token("emphasis"),
            contrast: token("on-accent"),
            fg: token("text"),
            border: token("border"),
            subtle: token("active"),
            muted: token("indicator"),
            emphasized: token("selected"),
            focusRing: token("accent"),
          },
        },
      },
      recipes: {
        input: { variants: { variant: { outline: { bg: "bg.control" } } } },
        button: {
          base: { fontFamily: desktopFont },
          variants: { variant: { outline: { bg: "bg.control" } } },
        },
      },
      slotRecipes: {
        dialog: {
          slots: dialogAnatomy.keys(),
          base: { content: { borderRadius: "xl" } },
          variants: {
            size: {
              xs: dialogSize("30rem"),
              sm: dialogSize("35rem"),
              md: dialogSize("40rem"),
              lg: dialogSize("52.5rem"),
              xl: dialogSize("70rem"),
            },
            scrollBehavior: {
              inside: { content: { maxH: dialogLimit } },
            },
          },
        },
        switch: {
          slots: switchAnatomy.keys(),
          // WebKit clips ink outside the disabled label's opacity layer.
          base: { label: { fontFamily: desktopFont, lineHeight: "20px" } },
          variants: {
            size: {
              md: {
                root: { "--switch-height": "24px" },
                control: { p: "3px" },
                thumb: { width: "4", height: "4", scale: "1" },
              },
            },
            variant: {
              solid: {
                control: {
                  bg: "bg.control",
                  borderWidth: "1px",
                  borderColor: "border",
                },
                thumb: { bg: "fg" },
              },
            },
          },
        },
      },
    },
  }),
)
