import { isValidElement, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { X } from "lucide-react";
import { withAuthQuery } from "../../api";
import { MermaidBlock } from "../MermaidBlock";

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children);
  return "";
}

interface QuickNoteMarkdownProps {
  content: string;
  compact?: boolean;
  onToggleCheckbox?: (index: number) => void;
  onLinkClick?: (href: string) => boolean;
}

export function QuickNoteMarkdown({
  content,
  compact = false,
  onToggleCheckbox,
  onLinkClick,
}: QuickNoteMarkdownProps) {
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  let checkboxIdx = 0;

  return (
    <>
      <div className="min-w-0 break-words text-zinc-200">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            h1: ({ children }) => (
              <h2
                className={`mt-4 mb-2 font-bold tracking-tight text-zinc-100 first:mt-0 ${
                  compact ? "text-sm" : "text-lg"
                }`}
              >
                {children}
              </h2>
            ),
            h2: ({ children }) => (
              <h3
                className={`mt-4 mb-2 border-b border-zinc-800 pb-1 font-semibold text-zinc-100 first:mt-0 ${
                  compact ? "text-xs" : "text-base"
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
            // Rendered headings are demoted one level, capped at h6 (D14): the page keeps the only h1.
            h4: ({ children }) => <h5 className="mt-3 mb-1 text-xs font-semibold text-zinc-300">{children}</h5>,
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
            ul: ({ children, className }) => {
              const isTaskList = className?.includes("contains-task-list");
              return (
                <ul
                  className={`my-2 space-y-1 text-zinc-300 ${
                    isTaskList ? "list-none pl-1" : "list-disc pl-5"
                  } ${compact ? "text-xs" : "text-sm"}`}
                >
                  {children}
                </ul>
              );
            },
            ol: ({ children }) => (
              <ol
                className={`my-2 list-decimal space-y-1 pl-5 text-zinc-300 ${
                  compact ? "text-xs" : "text-sm"
                }`}
              >
                {children}
              </ol>
            ),
            li: ({ children, className }) => {
              const isTask = className?.includes("task-list-item");
              return (
                <li
                  className={`leading-relaxed ${
                    isTask ? "flex items-start gap-2" : ""
                  }`}
                >
                  {children}
                </li>
              );
            },
            input: ({ type, checked }) => {
              if (type !== "checkbox") return null;
              const idx = checkboxIdx++;
              const interactive = Boolean(onToggleCheckbox);
              return (
                <input
                  type="checkbox"
                  checked={Boolean(checked)}
                  disabled={!interactive}
                  onChange={() => onToggleCheckbox?.(idx)}
                  onClick={(e) => e.stopPropagation()}
                  className={`mt-1 h-3.5 w-3.5 shrink-0 rounded border-zinc-600 bg-zinc-900 accent-indigo-500 ${
                    interactive ? "cursor-pointer" : "cursor-default"
                  }`}
                />
              );
            },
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
            img: ({ src, alt }) => {
              const resolved = src?.startsWith("/api/") ? withAuthQuery(src) : src;
              return (
                <img
                  src={resolved}
                  alt={alt || "attachment"}
                  loading="lazy"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (resolved) setLightboxSrc(resolved);
                  }}
                  className={`my-2 max-w-full cursor-zoom-in rounded-lg border border-zinc-800 bg-zinc-950 object-contain transition hover:border-indigo-500/50 ${
                    compact ? "max-h-40" : "max-h-96"
                  }`}
                />
              );
            },
            blockquote: ({ children }) => (
              <blockquote className="my-2 border-l-2 border-indigo-500/60 pl-3 text-zinc-400 italic">
                {children}
              </blockquote>
            ),
            hr: () => <hr className="my-4 border-zinc-800" />,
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
                return <code className="font-mono text-xs text-zinc-200">{children}</code>;
              }
              return (
                <code className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[0.85em] text-indigo-200">
                  {children}
                </code>
              );
            },
            table: ({ children }) => (
              <div className="my-2 overflow-x-auto rounded-lg border border-zinc-800">
                <table className="w-full border-collapse text-left text-xs">{children}</table>
              </div>
            ),
            th: ({ children }) => (
              <th className="border-b border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-semibold text-zinc-200">
                {children}
              </th>
            ),
            td: ({ children }) => (
              <td className="border-b border-zinc-800/60 px-2.5 py-1.5 text-zinc-300">
                {children}
              </td>
            ),
          }}
        >
          {content || "*Empty note*"}
        </ReactMarkdown>
      </div>

      {lightboxSrc && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          onClick={() => setLightboxSrc(null)}
        >
          <button
            onClick={() => setLightboxSrc(null)}
            className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center rounded-full bg-zinc-900/90 text-zinc-200 hover:bg-zinc-800"
            aria-label="Close image preview"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxSrc}
            alt="Full preview"
            className="max-h-[90vh] max-w-[92vw] rounded-lg border border-zinc-800 object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  );
}
