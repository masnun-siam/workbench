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
    <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 text-xs text-zinc-200">
      {blocks.map((b, i) => {
        switch (b.type) {
          case "header":
            return (
              <div key={i} className="text-sm font-bold text-zinc-50">
                {txt(b.text)}
              </div>
            );
          case "divider":
            return <hr key={i} className="border-zinc-800" />;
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
              <div key={i} className="text-[11px] text-zinc-500">
                {els.map((e) => txt(e)).filter(Boolean).join(" · ")}
              </div>
            );
          }
          case "image":
            return (
              <div key={i} className="text-[11px] text-zinc-500">
                [image: {String(b.alt_text ?? b.image_url ?? "")}]
              </div>
            );
          case "actions": {
            const els = Array.isArray(b.elements) ? (b.elements as unknown[]) : [];
            return (
              <div key={i} className="flex flex-wrap gap-1.5">
                {els.map((e, j) => (
                  <span key={j} className="rounded border border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-300">
                    {txt((e as { text?: unknown }).text) || "button"}
                  </span>
                ))}
              </div>
            );
          }
          case "rich_text":
            return (
              <div key={i} className="italic text-zinc-400">
                [rich text block]
              </div>
            );
          default:
            return (
              <div key={i} className="font-mono text-[10px] text-zinc-500">
                [{b.type} block]
              </div>
            );
        }
      })}
    </div>
  );
}
