// @ui-tokens
import type { KitBlock } from "../lib/blockKit";

type TextObj = { type?: string; text?: string } | undefined;

const txt = (t: unknown): string => {
  const o = t as TextObj;
  return typeof o?.text === "string" ? o.text : "";
};

/** Rough visual preview of Block Kit (header / section / fields / divider / context / image /
 * actions). Slack renders the real thing; this is for a sanity check before sending. */
export function BlockKitPreview({ blocks }: { blocks: KitBlock[] }) {
  return (
    <div className="space-y-2 rounded-lg border border-line bg-surface p-3 text-caption text-fg">
      {blocks.map((b, i) => {
        switch (b.type) {
          case "header":
            return (
              <div key={i} className="text-body font-bold text-fg">
                {txt(b.text)}
              </div>
            );
          case "divider":
            return <hr key={i} className="border-line" />;
          case "section": {
            const fields = Array.isArray(b.fields) ? (b.fields as unknown[]) : [];
            return (
              <div key={i} className="space-y-1">
                {txt(b.text) && <div className="whitespace-pre-wrap break-words">{txt(b.text)}</div>}
                {fields.length > 0 && (
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                    {fields.map((f, j) => (
                      <div key={j} className="whitespace-pre-wrap break-words">
                        {txt(f)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          }
          case "context": {
            const els = Array.isArray(b.elements) ? (b.elements as unknown[]) : [];
            return (
              <div key={i} className="text-caption text-fg-muted">
                {els.map((e) => txt(e)).filter(Boolean).join(" · ")}
              </div>
            );
          }
          case "image":
            return (
              <div key={i} className="text-caption text-fg-muted">
                [image: {String(b.alt_text ?? b.image_url ?? "")}]
              </div>
            );
          case "actions": {
            const els = Array.isArray(b.elements) ? (b.elements as unknown[]) : [];
            return (
              <div key={i} className="flex flex-wrap gap-1.5">
                {els.map((e, j) => (
                  <span key={j} className="rounded border border-line px-2 py-0.5 text-caption text-fg">
                    {txt((e as { text?: unknown }).text) || "button"}
                  </span>
                ))}
              </div>
            );
          }
          case "rich_text":
            return (
              <div key={i} className="italic text-fg-muted">
                [rich text block]
              </div>
            );
          default:
            return (
              <div key={i} className="font-mono text-caption text-fg-muted">
                [{b.type} block]
              </div>
            );
        }
      })}
    </div>
  );
}
