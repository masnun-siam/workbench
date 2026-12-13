// @ui-tokens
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
      <div className="min-w-0 break-words text-fg">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            h1: ({ children }) => (
              <h2
                className={`mt-4 mb-2 font-bold tracking-tight text-fg first:mt-0 ${
                  compact ? "text-body" : "text-lg"
                }`}
              >
                {children}
              </h2>
            ),
            h2: ({ children }) => (
              <h3
                className={`mt-4 mb-2 border-b border-line pb-1 font-semibold text-fg first:mt-0 ${
                  compact ? "text-caption" : "text-base"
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
            // Rendered headings are demoted one level, capped at h6 (D14): the page keeps the only h1.
            h4: ({ children }) => <h5 className="mt-3 mb-1 text-caption font-semibold text-fg">{children}</h5>,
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
            ul: ({ children, className }) => {
              const isTaskList = className?.includes("contains-task-list");
              return (
                <ul
                  className={`my-2 space-y-1 text-fg ${
                    isTaskList ? "list-none pl-1" : "list-disc pl-5"
                  } ${compact ? "text-caption" : "text-body"}`}
                >
                  {children}
                </ul>
              );
            },
            ol: ({ children }) => (
              <ol
                className={`my-2 list-decimal space-y-1 pl-5 text-fg ${
                  compact ? "text-caption" : "text-body"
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
                  className={`mt-1 h-3.5 w-3.5 shrink-0 rounded border-fg-muted bg-raised accent-accent ${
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
                className="break-words text-accent underline decoration-accent/40 hover:text-accent"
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
                  className={`my-2 max-w-full cursor-zoom-in rounded-lg border border-line bg-surface object-contain transition hover:border-accent/50 ${
                    compact ? "max-h-40" : "max-h-96"
                  }`}
                />
              );
            },
            blockquote: ({ children }) => (
              <blockquote className="my-2 border-l-2 border-accent/60 pl-3 text-fg-muted italic">
                {children}
              </blockquote>
            ),
            hr: () => <hr className="my-4 border-line" />,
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
                <pre className="my-2 max-w-full overflow-x-auto rounded-lg border border-line bg-surface p-3 font-mono text-caption text-fg">
                  {children}
                </pre>
              );
            },
            code: ({ className, children }) => {
              const isBlock = Boolean(className);
              if (isBlock) {
                return <code className="font-mono text-caption text-fg">{children}</code>;
              }
              return (
                <code className="rounded bg-line/90 px-1.5 py-0.5 font-mono text-[0.85em] text-accent">
                  {children}
                </code>
              );
            },
            table: ({ children }) => (
              <div className="my-2 overflow-x-auto rounded-lg border border-line">
                <table className="w-full border-collapse text-left text-caption">{children}</table>
              </div>
            ),
            th: ({ children }) => (
              <th className="border-b border-line bg-raised px-2.5 py-1.5 font-semibold text-fg">
                {children}
              </th>
            ),
            td: ({ children }) => (
              <td className="border-b border-line/60 px-2.5 py-1.5 text-fg">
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
            className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center rounded-full bg-raised/90 text-fg hover:bg-line"
            aria-label="Close image preview"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxSrc}
            alt="Full preview"
            className="max-h-[90vh] max-w-[92vw] rounded-lg border border-line object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  );
}
