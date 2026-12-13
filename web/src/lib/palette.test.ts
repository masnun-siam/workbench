import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Contrast of the theme remap in index.css (G-19, G-20, FR-4), computed rather
 * than judged by eye. Palette values are read from Tailwind's theme.css and the
 * overrides from index.css, so a change to either is re-checked here.
 */
type Oklch = [number, number, number];

function parsePalette(css: string): Record<string, Oklch> {
  const out: Record<string, Oklch> = {};
  for (const m of css.matchAll(/--color-([a-z]+-\d+):\s*oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+|none)\)/g)) {
    out[m[1]] = [Number(m[2]), Number(m[3]), m[4] === "none" ? 0 : Number(m[4])];
  }
  return out;
}

function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block in index.css`);
  return css.slice(start, css.indexOf("}", start));
}

const tailwind = parsePalette(
  readFileSync(resolve(__dirname, "../../node_modules/tailwindcss/theme.css"), "utf8"),
);
const indexCss = readFileSync(resolve(__dirname, "../index.css"), "utf8");
const shared = parsePalette(block(indexCss, ":root"));
const dark = { ...tailwind, ...shared, ...parsePalette(block(indexCss, ':root[data-theme="dark"]')) };
const light = { ...tailwind, ...shared, ...parsePalette(block(indexCss, ':root[data-theme="light"]')) };
const WHITE: Oklch = [100, 0, 0];

/** OKLCH → linear sRGB (Björn Ottosson's matrices), clamped to the gamut. */
function linear([l, c, h]: Oklch): number[] {
  const L = l / 100;
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l3 = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m3 = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s3 = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ].map((x) => Math.min(1, Math.max(0, x)));
}

function luminance(color: Oklch): number {
  const [r, g, b] = linear(color);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg: Oklch, bg: Oklch): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = ["zinc-950", "zinc-900", "zinc-800"];

describe.each([
  ["dark", dark],
  ["light", light],
])("%s theme", (_name, palette) => {
  it.each(["zinc-400", "zinc-500", "zinc-600"])("%s text passes 4.5:1 on zinc-950, 900 and 800", (step) => {
    for (const bg of SURFACES) {
      expect(contrast(palette[step], palette[bg]), `${step} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("body text (zinc-100, 200, 300) passes 4.5:1 on every surface", () => {
    for (const step of ["zinc-100", "zinc-200", "zinc-300"]) {
      for (const bg of SURFACES) {
        expect(contrast(palette[step], palette[bg]), `${step} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("accent text steps (300, 400) pass 4.5:1 on zinc-950 and 900", () => {
    for (const hue of ["indigo", "rose", "amber", "emerald", "sky", "violet", "fuchsia", "cyan", "orange"]) {
      for (const step of [300, 400]) {
        for (const bg of ["zinc-950", "zinc-900"]) {
          expect(contrast(palette[`${hue}-${step}`], palette[bg]), `${hue}-${step} on ${bg}`).toBeGreaterThanOrEqual(
            4.5,
          );
        }
      }
    }
  });

  it("borders on zinc-500 and zinc-600 stay visible (3:1) on the page surface", () => {
    expect(contrast(palette["zinc-500"], palette["zinc-950"])).toBeGreaterThanOrEqual(3);
    expect(contrast(palette["zinc-600"], palette["zinc-950"])).toBeGreaterThanOrEqual(3);
  });

  it("white text passes 4.5:1 on the solid button steps (indigo, violet, emerald, rose, amber 600)", () => {
    for (const hue of ["indigo", "violet", "emerald", "rose", "amber"]) {
      expect(contrast(WHITE, palette[`${hue}-600`]), `white on ${hue}-600`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("the focus ring (accent = indigo-400) has 3:1 on the surface", () => {
    expect(contrast(palette["indigo-400"], palette["zinc-950"])).toBeGreaterThanOrEqual(3);
  });
});

it("the light page surface matches the theme-color and boot background #fcfcfc", () => {
  const [r, g, b] = linear(light["zinc-950"]).map((x) =>
    Math.round((x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055) * 255),
  );
  expect([r, g, b]).toEqual([0xfc, 0xfc, 0xfc]);
});
