import { createRequire } from "node:module";
import { Resvg } from "@resvg/resvg-js";

// X, Telegram and Discord only unfurl raster images, so the card is also
// rendered to PNG, with the app's typeface bundled so it looks the same everywhere.

const require = createRequire(import.meta.url);
const WEIGHTS = ["400Regular", "600SemiBold", "700Bold", "800ExtraBold"];
const fontFiles = WEIGHTS.map((w) => require.resolve(`@expo-google-fonts/manrope/${w}/Manrope_${w}.ttf`));

export function svgToPng(svg: string, width = 800): Buffer {
  const r = new Resvg(svg, {
    fitTo: { mode: "width", value: width },
    font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "Manrope" },
  });
  return r.render().asPng();
}
