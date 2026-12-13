/**
 * The single Shiki entry (G-35, epic #1 D20). Only the grammars the app renders
 * (the languages `langFromPath` returns) and the two GitHub themes are bundled,
 * each fetched on first use, so no grammar or wasm loads with the app shell.
 * PR diffs (`pr/highlight.ts`) and markdown code blocks call `highlightCode`.
 */
import type { HighlighterCore, LanguageInput } from "shiki/core";

export type CodeTheme = "light" | "dark";

export interface CodeToken {
  content: string;
  color?: string;
}

const THEME_NAMES: Record<CodeTheme, string> = { dark: "github-dark-default", light: "github-light-default" };

/** Grammar loaders, keyed by the names `langFromPath` (pr/prUtils.ts) returns. */
export const LANGUAGES: Record<string, () => Promise<{ default: LanguageInput }>> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  hcl: () => import("shiki/langs/hcl.mjs"),
  blade: () => import("shiki/langs/blade.mjs"),
  dart: () => import("shiki/langs/dart.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  elixir: () => import("shiki/langs/elixir.mjs"),
  docker: () => import("shiki/langs/docker.mjs"),
  make: () => import("shiki/langs/make.mjs"),
};

let highlighter: Promise<HighlighterCore> | null = null;
const loading = new Map<string, Promise<void>>();

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= (async () => {
    const [{ createHighlighterCore }, { createOnigurumaEngine }] = await Promise.all([
      import("shiki/core"),
      import("shiki/engine/oniguruma"),
    ]);
    return createHighlighterCore({
      themes: [import("shiki/themes/github-dark-default.mjs"), import("shiki/themes/github-light-default.mjs")],
      langs: [],
      engine: createOnigurumaEngine(import("shiki/wasm")),
    });
  })().catch((err: unknown) => {
    highlighter = null; // a failed chunk load can be retried on the next call
    throw err;
  });
  return highlighter;
}

async function ensureLanguage(h: HighlighterCore, lang: string): Promise<void> {
  if (h.getLoadedLanguages().includes(lang)) return;
  let p = loading.get(lang);
  if (!p) {
    p = LANGUAGES[lang]()
      .then((m) => h.loadLanguage(m.default))
      .finally(() => loading.delete(lang));
    loading.set(lang, p);
  }
  await p;
}

function plain(code: string): CodeToken[][] {
  return code.split("\n").map((line) => [{ content: line }]);
}

/**
 * Tokens per line for `code` in `lang` and the given theme. An unknown language
 * comes back as plain text (one uncoloured token per line), never an error.
 */
export async function highlightCode(code: string, lang: string | null, theme: CodeTheme): Promise<CodeToken[][]> {
  if (!lang || !(lang in LANGUAGES)) return plain(code);
  const h = await getHighlighter();
  await ensureLanguage(h, lang);
  const { tokens } = h.codeToTokens(code, { lang, theme: THEME_NAMES[theme] });
  return tokens.map((line) => line.map((t) => ({ content: t.content, color: t.color })));
}
