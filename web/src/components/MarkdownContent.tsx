// @ui-tokens
import { isValidElement, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import { Copy, FileText, Maximize2 } from "lucide-react";
import { MermaidBlock } from "./MermaidBlock";
import { CodeBlock } from "./notes/CodeBlock";
import { Dialog } from "./ui/Dialog";
import { useToast } from "../lib/toast";

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

/** True when a hast node has an `img` descendant (an image-only link still has a name). */
function hasImage(node: unknown): boolean {
  const n = node as { tagName?: string; children?: unknown[] } | undefined;
  if (!n) return false;
  if (n.tagName === "img") return true;
  return Array.isArray(n.children) && n.children.some(hasImage);
}

function MermaidFrame({ chart }: { chart: string }) {
  const [open, setOpen] = useState(false);
  let toast: ReturnType<typeof useToast> | null = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    toast = useToast();
  } catch {
    toast = null;
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(chart);
      toast?.info("Copied diagram source");
    } catch {
      toast?.error("Could not copy to the clipboard");
    }
  };
  const btn =
    "hit-target inline-flex items-center gap-1 rounded-md px-2 text-caption text-fg-muted hover:bg-line hover:text-fg";
  return (
    <div className="my-2">
      <div className="flex justify-end gap-1">
        <button type="button" onClick={copy} className={btn}>
          <Copy className="h-3.5 w-3.5" aria-hidden /> Copy source
        </button>
        <button type="button" onClick={() => setOpen(true)} className={btn}>
          <Maximize2 className="h-3.5 w-3.5" aria-hidden /> Expand
        </button>
      </div>
      <MermaidBlock chart={chart} />
      <Dialog open={open} onClose={() => setOpen(false)} label="Diagram" className="sm:max-w-5xl!">
        <div className="p-4">
          <MermaidBlock chart={chart} />
        </div>
      </Dialog>
    </div>
  );
}

interface MarkdownContentProps {
  content: string;
  compact?: boolean;
  /** Return true if the link was handled in-app (suppresses default navigation). */
  onLinkClick?: (href: string) => boolean;
  /** Optional handler for clickable inline-code `.md` paths (e.g. `docs/prds/foo.md`). */
  onMarkdownPathClick?: (path: string) => void;
}

function isInlineMarkdownPath(text: string): boolean {
  const t = text.trim();
  if (!t || t.includes("\n") || t.length > 300) return false;
  if (/[;&|`$<>]/.test(t)) return false;
  const cleaned = t.split("#")[0].split("?")[0].replace(/:L?\d+(?:-L?\d+)?$/i, "");
  if (!cleaned.toLowerCase().endsWith(".md")) return false;
  if (/^https?:\/\//i.test(cleaned)) {
    return /^https?:\/\/github\.com\/[^/]+\/[^/]+\/(blob|raw)\/.+\.md$/i.test(cleaned);
  }
  // Avoid matching plain prose sentences that happen to end with ".md"
  const spaceCount = (cleaned.match(/\s/g) || []).length;
  return spaceCount <= 2;
}

/** Edge shadows that show only on the side with more to scroll to (local cover, fixed shadow). */
const TABLE_SCROLL_CUE = [
  "linear-gradient(to right, var(--color-surface), var(--color-surface)) left center / 1.5rem 100% no-repeat local",
  "linear-gradient(to left, var(--color-surface), var(--color-surface)) right center / 1.5rem 100% no-repeat local",
  "linear-gradient(to right, color-mix(in srgb, var(--color-fg) 22%, transparent), transparent) left center / 0.75rem 100% no-repeat scroll",
  "linear-gradient(to left, color-mix(in srgb, var(--color-fg) 22%, transparent), transparent) right center / 0.75rem 100% no-repeat scroll",
  "var(--color-surface)",
].join(", ");

export function MarkdownContent({
  content,
  compact = false,
  onLinkClick,
  onMarkdownPathClick,
}: MarkdownContentProps) {
  return (
    <div className="min-w-0 break-words text-fg">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // PR / issue bodies (e.g. Dependabot) embed raw HTML: parse it, then sanitize with GitHub's schema.
        rehypePlugins={[rehypeRaw, rehypeSanitize]}
        components={{
          h1: ({ children }) => (
            <h2
              className={`mt-4 mb-2 font-bold tracking-tight text-fg first:mt-0 ${
                compact ? "text-base" : "text-xl"
              }`}
            >
              {children}
            </h2>
          ),
          h2: ({ children }) => (
            <h3
              className={`mt-4 mb-2 border-b border-line pb-1 font-semibold text-fg first:mt-0 ${
                compact ? "text-body" : "text-base"
              }`}
            >
              {children}
            </h3>
          ),
          h3: ({ children }) => (
            <h4 className="mt-3 mb-1.5 text-body font-semibold text-accent first:mt-0">
              {children}
            </h4>
          ),
          h4: ({ children }) => (
            <h5 className="mt-3 mb-1 text-caption font-semibold text-fg">
              {children}
            </h5>
          ),
          // Rendered headings are demoted one level, capped at h6 (D14): the page keeps the only h1.
          h5: ({ children }) => <h6 className="mt-3 mb-1 text-caption font-semibold text-fg">{children}</h6>,
          h6: ({ children }) => <h6 className="mt-3 mb-1 text-caption font-semibold text-fg">{children}</h6>,
          p: ({ children }) => (
            <p
              className={`my-2 leading-relaxed text-fg first:mt-0 last:mb-0 ${
                compact ? "text-caption" : "text-body leading-6"
              }`}
            >
              {children}
            </p>
          ),
          ul: ({ children }) => (
            <ul
              className={`my-2 list-disc space-y-1 pl-5 text-fg ${
                compact ? "text-caption" : "text-body"
              }`}
            >
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol
              className={`my-2 list-decimal space-y-1 pl-5 text-fg ${
                compact ? "text-caption" : "text-body"
              }`}
            >
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          a: ({ href, children, node }) =>
            !extractText(children).trim() && !hasImage(node) ? (
              <>{children}</>
            ) : (
            <a
              href={href}
              onClick={(e) => {
                if (href && onLinkClick?.(href)) e.preventDefault();
              }}
              target="_blank"
              rel="noreferrer"
              className="break-words text-accent underline decoration-accent/40 hover:text-fg"
            >
              {children}
            </a>
            ),
          blockquote: ({ children }) => (
            <blockquote className="my-2 border-l-2 border-accent/60 pl-3 text-fg-muted italic">
              {children}
            </blockquote>
          ),
          pre: ({ children }) => {
            if (
              isValidElement<{ className?: string; children?: ReactNode }>(children) &&
              typeof children.props.className === "string" &&
              /\blanguage-mermaid\b/i.test(children.props.className)
            ) {
              const chart = extractText(children.props.children).replace(/\n$/, "");
              return <MermaidFrame chart={chart} />;
            }
            if (isValidElement<{ className?: string; children?: ReactNode }>(children) && typeof children.props.className === "string") {
              const lang = /\blanguage-([^\s]+)/.exec(children.props.className)?.[1] ?? null;
              return <CodeBlock code={extractText(children.props.children).replace(/\n$/, "")} lang={lang} />;
            }
            return (
              <pre className="my-2 max-w-full overflow-x-auto rounded-lg border border-line bg-surface p-3 font-mono text-caption text-fg">
                {children}
              </pre>
            );
          },
          code: ({ className, children }) => {
            const isBlock = Boolean(className);
            if (isBlock) {
              return <code className="font-mono text-caption text-fg whitespace-pre">{children}</code>;
            }
            if (onMarkdownPathClick) {
              const rawText = extractText(children).trim();
              if (isInlineMarkdownPath(rawText)) {
                return (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onMarkdownPathClick(rawText);
                    }}
                    title="Open in Markdown Preview"
                    className="inline-flex items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5 font-mono text-caption text-accent underline decoration-accent/50 hover:bg-accent/25 hover:text-fg break-words align-baseline cursor-pointer"
                  >
                    <FileText className="inline h-3 w-3 shrink-0" />
                    <span>{children}</span>
                  </button>
                );
              }
            }
            return (
              <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-caption text-accent break-words">
                {children}
              </code>
            );
          },
          table: ({ children }) => (
            <div
              tabIndex={0}
              role="region"
              aria-label="Table, scrolls sideways"
              className="my-2 max-w-full overflow-x-auto rounded-lg border border-line bg-surface"
              style={{ background: TABLE_SCROLL_CUE }}
            >
              <table className="w-full border-collapse text-left text-caption">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-raised text-fg">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="min-w-[8rem] border-b border-line px-3 py-2 align-top font-semibold whitespace-nowrap">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="min-w-[8rem] border-b border-line/60 px-3 py-1.5 align-top text-fg">
              {children}
            </td>
          ),
          img: ({ src, alt }) => (
            <img src={src} alt={alt ?? ""} className="my-2 h-auto max-w-full rounded-lg" />
          ),
          hr: () => <hr className="my-4 border-line" />,
          details: ({ children }) => (
            <details className="my-2 rounded-lg border border-line bg-surface/50 px-3 py-2 [&[open]>summary]:mb-2">
              {children}
            </details>
          ),
          summary: ({ children }) => (
            <summary className={`cursor-pointer font-medium text-fg ${compact ? "text-caption" : "text-body"}`}>
              {children}
            </summary>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
