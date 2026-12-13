import { isValidElement, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import { FileText } from "lucide-react";
import { MermaidBlock } from "./MermaidBlock";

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

export function MarkdownContent({
  content,
  compact = false,
  onLinkClick,
  onMarkdownPathClick,
}: MarkdownContentProps) {
  return (
    <div className="min-w-0 break-words text-zinc-200">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // PR / issue bodies (e.g. Dependabot) embed raw HTML: parse it, then sanitize with GitHub's schema.
        rehypePlugins={[rehypeRaw, rehypeSanitize]}
        components={{
          h1: ({ children }) => (
            <h2
              className={`mt-4 mb-2 font-bold tracking-tight text-zinc-100 first:mt-0 ${
                compact ? "text-base" : "text-xl"
              }`}
            >
              {children}
            </h2>
          ),
          h2: ({ children }) => (
            <h3
              className={`mt-4 mb-2 border-b border-zinc-800 pb-1 font-semibold text-zinc-100 first:mt-0 ${
                compact ? "text-sm" : "text-base"
              }`}
            >
              {children}
            </h3>
          ),
          h3: ({ children }) => (
            <h4 className="mt-3 mb-1.5 text-sm font-semibold text-indigo-300 first:mt-0">
              {children}
            </h4>
          ),
          h4: ({ children }) => (
            <h5 className="mt-3 mb-1 text-xs font-semibold uppercase tracking-wider text-zinc-300">
              {children}
            </h5>
          ),
          // Rendered headings are demoted one level, capped at h6 (D14): the page keeps the only h1.
          h5: ({ children }) => <h6 className="mt-3 mb-1 text-xs font-semibold text-zinc-300">{children}</h6>,
          h6: ({ children }) => <h6 className="mt-3 mb-1 text-xs font-semibold text-zinc-300">{children}</h6>,
          p: ({ children }) => (
            <p
              className={`my-2 leading-relaxed text-zinc-300 first:mt-0 last:mb-0 ${
                compact ? "text-xs" : "text-sm leading-6"
              }`}
            >
              {children}
            </p>
          ),
          ul: ({ children }) => (
            <ul
              className={`my-2 list-disc space-y-1 pl-5 text-zinc-300 ${
                compact ? "text-xs" : "text-sm"
              }`}
            >
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol
              className={`my-2 list-decimal space-y-1 pl-5 text-zinc-300 ${
                compact ? "text-xs" : "text-sm"
              }`}
            >
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                if (href && onLinkClick?.(href)) e.preventDefault();
              }}
              target="_blank"
              rel="noreferrer"
              className="break-words text-indigo-400 underline decoration-indigo-500/40 hover:text-indigo-300"
            >
              {children}
            </a>
          ),
          blockquote: ({ children }) => (
            <blockquote className="my-2 border-l-2 border-indigo-500/60 pl-3 text-zinc-400 italic">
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
              return <MermaidBlock chart={chart} />;
            }
            return (
              <pre className="my-2 max-w-full overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-200">
                {children}
              </pre>
            );
          },
          code: ({ className, children }) => {
            const isBlock = Boolean(className);
            if (isBlock) {
              return <code className="font-mono text-xs text-zinc-200 whitespace-pre">{children}</code>;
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
                    className="inline-flex items-center gap-1 rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[0.85em] text-indigo-300 underline decoration-indigo-400/50 hover:bg-indigo-500/25 hover:text-indigo-200 break-words align-baseline cursor-pointer"
                  >
                    <FileText className="inline h-3 w-3 shrink-0" />
                    <span>{children}</span>
                  </button>
                );
              }
            }
            return (
              <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[0.85em] text-indigo-300 break-words">
                {children}
              </code>
            );
          },
          table: ({ children }) => (
            <div className="my-2 overflow-x-auto rounded-lg border border-zinc-800">
              <table className="w-full border-collapse text-left text-xs">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-zinc-900 text-zinc-300">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="border-b border-zinc-800 px-3 py-2 font-semibold whitespace-nowrap">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border-b border-zinc-800/60 px-3 py-1.5 text-zinc-300">
              {children}
            </td>
          ),
          img: ({ src, alt }) => (
            <img src={src} alt={alt ?? ""} className="my-2 h-auto max-w-full rounded-lg" />
          ),
          hr: () => <hr className="my-4 border-zinc-800" />,
          details: ({ children }) => (
            <details className="my-2 rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2 [&[open]>summary]:mb-2">
              {children}
            </details>
          ),
          summary: ({ children }) => (
            <summary className={`cursor-pointer font-medium text-zinc-200 ${compact ? "text-xs" : "text-sm"}`}>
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
