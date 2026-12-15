// @ts-check
// Expressive Code for the docs, in its own file because the options hold
// functions, which astro.config.mjs cannot pass to every renderer.
// Code blocks in the home page's code window: Vesper on the site's ink
// (light: Vesper's own palette mapped to ink and clay on cream), a 16px frame, a mono tab bar
// with the window dots. Expressive Code lifts every token, comments
// included, to 5.5:1 against the background set here.
import { defineEcConfig } from "@astrojs/starlight/expressive-code"
import vesper from "shiki/themes/vesper.mjs"

// Vesper's light counterpart: the same roles (plain, muted, accent, string,
// error, comment), recoloured for cream so light code reads like dark code.
const toLight = {
  "#FFF": "#2B241D", "#FFFF": "#2B241D", "#FFFFFF": "#2B241D",
  "#A0A0A0": "#5E554B", "#FFC799": "#A4471F", "#99FFE4": "#1D6B5C",
  "#FF8080": "#B3261E", "#8B8B8B94": "#6E655B", "#65737E": "#5B6670"
}
const vesperLight = {
  ...vesper,
  name: "vesper-light",
  displayName: "Vesper Light",
  type: "light",
  colors: { ...vesper.colors, "editor.background": "#FDFBF7", "editor.foreground": "#2B241D" },
  tokenColors: vesper.tokenColors.map((t) => {
    const f = t.settings?.foreground?.toUpperCase()
    return f && toLight[f] ? { ...t, settings: { ...t.settings, foreground: toLight[f] } } : t
  })
}

export default defineEcConfig({
  themes: ["vesper", vesperLight],
  customizeTheme: (theme) => {
    const bg = theme.type === "dark" ? "#12100d" : "#fdfbf7"
    theme.bg = bg
    theme.colors["editor.background"] = bg
    return theme
  },
  styleOverrides: {
    borderRadius: "16px",
    borderColor: ({ theme }) => (theme.type === "dark" ? "rgba(255, 236, 214, 0.14)" : "rgba(40, 28, 16, 0.14)"),
    codeFontFamily: "'JetBrains Mono Variable', ui-monospace, monospace",
    codeFontSize: "0.8125rem",
    codeLineHeight: "1.75",
    codePaddingBlock: "1.25rem",
    codePaddingInline: "1.5rem",
    uiFontFamily: "'JetBrains Mono Variable', ui-monospace, monospace",
    uiFontSize: "0.75rem",
    frames: {
      shadowColor: "transparent",
      editorTabBarBackground: ({ theme }) => (theme.type === "dark" ? "#16130f" : "#f6f1e9"),
      editorTabBarBorderBottomColor: ({ theme }) => (theme.type === "dark" ? "rgba(255, 236, 214, 0.08)" : "rgba(40, 28, 16, 0.1)"),
      editorActiveTabBackground: "transparent",
      editorActiveTabBorderColor: "transparent",
      editorActiveTabIndicatorTopColor: "transparent",
      editorActiveTabIndicatorBottomColor: "transparent",
      editorActiveTabForeground: ({ theme }) => (theme.type === "dark" ? "#c9c0b4" : "#463f37"),
      terminalTitlebarBackground: ({ theme }) => (theme.type === "dark" ? "#16130f" : "#f6f1e9"),
      terminalTitlebarBorderBottomColor: ({ theme }) => (theme.type === "dark" ? "rgba(255, 236, 214, 0.08)" : "rgba(40, 28, 16, 0.1)"),
      terminalTitlebarForeground: ({ theme }) => (theme.type === "dark" ? "#c9c0b4" : "#463f37"),
      terminalTitlebarDotsForeground: ({ theme }) => (theme.type === "dark" ? "#3a332c" : "#d6cdc0"),
      terminalTitlebarDotsOpacity: "1"
    }
  }
})
