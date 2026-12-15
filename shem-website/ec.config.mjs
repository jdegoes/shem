// @ts-check
// Expressive Code for the docs, in its own file because the options hold
// functions, which astro.config.mjs cannot pass to every renderer.
// Code blocks in the home page's code window: Vesper on the site's ink
// (light: GitHub's light theme on cream), a 16px frame, a mono tab bar
// with the window dots. Expressive Code lifts every token, comments
// included, to 5.5:1 against the background set here.
import { defineEcConfig } from "@astrojs/starlight/expressive-code"

export default defineEcConfig({
  themes: ["vesper", "github-light-default"],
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
