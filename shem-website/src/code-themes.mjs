// @ts-check
// The site's two code themes, shared by the home page's code windows
// (src/components/landing/CodeTabs.astro) and the docs' Expressive Code
// (ec.config.mjs). Vesper, with its mint strings made the site's sage, so
// every hue in code is warm; the light theme maps each of Vesper's roles
// (plain, muted, accent, string, error, comment) to cream.
import vesper from "shiki/themes/vesper.mjs"

/** @param {any} theme @param {Record<string, string>} map */
const recolour = (theme, map) =>
  theme.tokenColors.map((/** @type {any} */ t) => {
    const f = t.settings?.foreground?.toUpperCase()
    return f && map[f] ? { ...t, settings: { ...t.settings, foreground: map[f] } } : t
  })

// strings: 9.9:1 on the dark code background (#12100d)
export const vesperShem = {
  ...vesper,
  name: "vesper-shem",
  displayName: "Vesper (Shem)",
  tokenColors: recolour(vesper, { "#99FFE4": "#9FC4A4" })
}

// strings: 6.1:1 on the light code background (#fdfbf7)
export const vesperLight = {
  ...vesper,
  name: "vesper-light",
  displayName: "Vesper Light",
  type: "light",
  colors: { ...vesper.colors, "editor.background": "#FDFBF7", "editor.foreground": "#2B241D" },
  tokenColors: recolour(vesper, {
    "#FFF": "#2B241D", "#FFFF": "#2B241D", "#FFFFFF": "#2B241D",
    "#A0A0A0": "#5E554B", "#FFC799": "#A4471F", "#99FFE4": "#376B43",
    "#FF8080": "#B3261E", "#8B8B8B94": "#6E655B", "#65737E": "#5B6670"
  })
}
