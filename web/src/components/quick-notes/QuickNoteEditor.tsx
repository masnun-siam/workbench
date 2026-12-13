// @ui-tokens
import { useEffect, useRef, useState } from "react";
import { DictateButton, DictationBanner, useDictationInput } from "../DictationControls";
import {
  Bold,
  CheckSquare,
  Code,
  Columns2,
  Eye,
  FileCode2,
  ImagePlus,
  Italic,
  Link2,
  List,
  Loader2,
  Pencil,
} from "lucide-react";
import { api } from "../../api";
import { QuickNoteMarkdown } from "./QuickNoteMarkdown";

export type EditorMode = "edit" | "split" | "preview";

interface QuickNoteEditorProps {
  value: string;
  onChange: (next: string) => void;
  noteId?: string;
  mode: EditorMode;
  onModeChange?: (m: EditorMode) => void;
  showModeSwitcher?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  minHeightClass?: string;
  availableTags?: string[];
  onToggleCheckbox?: (index: number) => void;
  onLinkClick?: (href: string) => boolean;
  onKeyDownExtra?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
}

export function QuickNoteEditor({
  value,
  onChange,
  noteId,
  mode,
  onModeChange,
  showModeSwitcher = true,
  placeholder = "Jot a thought, paste a screenshot, #tag it, or start a - [ ] checklist…",
  autoFocus = false,
  minHeightClass = "min-h-[14rem]",
  availableTags = [],
  onToggleCheckbox,
  onLinkClick,
  onKeyDownExtra,
  textareaRef: externalRef,
}: QuickNoteEditorProps) {
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const taRef = externalRef ?? internalRef;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [tagQuery, setTagQuery] = useState<{ start: number; query: string } | null>(null);
  const [tagIndex, setTagIndex] = useState(0);
  const dictation = useDictationInput({
    value,
    onChange,
    inputRef: taRef,
  });

  useEffect(() => {
    if (autoFocus && mode !== "preview") {
      requestAnimationFrame(() => taRef.current?.focus());
    }
  }, [autoFocus, mode, taRef]);

  const matchingTags = tagQuery
    ? availableTags
        .filter((t) => t.toLowerCase().startsWith(tagQuery.query.toLowerCase()))
        .slice(0, 6)
    : [];

  const updateTagTrigger = (text: string, cursor: number) => {
    const before = text.slice(0, cursor);
    const match = before.match(/(?:^|[\s([,;])#([a-zA-Z0-9_/-]*)$/);
    if (match) {
      const hashPos = before.lastIndexOf("#");
      setTagQuery({ start: hashPos, query: match[1] });
      setTagIndex(0);
    } else {
      setTagQuery(null);
    }
  };

  const applyTagSuggestion = (tag: string) => {
    const ta = taRef.current;
    if (!ta || !tagQuery) return;
    const cursor = ta.selectionStart;
    const next = `${value.slice(0, tagQuery.start)}#${tag} ${value.slice(cursor)}`;
    onChange(next);
    setTagQuery(null);
    const nextPos = tagQuery.start + tag.length + 2;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(nextPos, nextPos);
    });
  };

  const wrapSelection = (before: string, after = before, fallback = "text") => {
    const ta = taRef.current;
    if (!ta) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = value.slice(start, end) || fallback;
    const next = `${value.slice(0, start)}${before}${selected}${after}${value.slice(end)}`;
    onChange(next);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };

  const insertLinePrefix = (prefix: string) => {
    const ta = taRef.current;
    if (!ta) return;
    const start = ta.selectionStart;
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const next = `${value.slice(0, lineStart)}${prefix}${value.slice(lineStart)}`;
    onChange(next);
    const nextPos = start + prefix.length;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(nextPos, nextPos);
    });
  };

  const insertAtCursor = (snippet: string) => {
    const ta = taRef.current;
    if (!ta) {
      onChange(value ? `${value}\n${snippet}` : snippet);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const next = `${value.slice(0, start)}${snippet}${value.slice(end)}`;
    onChange(next);
    const pos = start + snippet.length;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(pos, pos);
    });
  };

  const handleUploadFiles = async (files: FileList | File[]) => {
    const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return;
    setUploadError(null);
    setUploading(true);
    try {
      const mdChunks: string[] = [];
      for (const img of images) {
        const uploaded = await api.uploadQuickNoteAsset(img, noteId);
        const safeAlt = uploaded.filename.replace(/[\[\]]/g, "");
        mdChunks.push(`![${safeAlt}](${uploaded.url})`);
      }
      insertAtCursor((value && !value.endsWith("\n") ? "\n" : "") + mdChunks.join("\n") + "\n");
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Image upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (tagQuery && matchingTags.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setTagIndex((i) => (i + 1) % matchingTags.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setTagIndex((i) => (i - 1 + matchingTags.length) % matchingTags.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applyTagSuggestion(matchingTags[tagIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setTagQuery(null);
        return;
      }
    }

    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    if (mod && !e.shiftKey && !e.altKey && key === "b") {
      e.preventDefault();
      wrapSelection("**", "**", "bold");
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && key === "i") {
      e.preventDefault();
      wrapSelection("*", "*", "italic");
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && key === "e") {
      e.preventDefault();
      wrapSelection("`", "`", "code");
      return;
    }
    if (mod && e.shiftKey && !e.altKey && key === "k") {
      e.preventDefault();
      wrapSelection("```\n", "\n```", "code");
      return;
    }
    if (mod && e.shiftKey && !e.altKey && key === "l") {
      e.preventDefault();
      insertLinePrefix("- [ ] ");
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      if (e.shiftKey) {
        const lineStart = value.lastIndexOf("\n", start - 1) + 1;
        if (value.slice(lineStart, lineStart + 2) === "  ") {
          const next = value.slice(0, lineStart) + value.slice(lineStart + 2);
          onChange(next);
          requestAnimationFrame(() => ta.setSelectionRange(Math.max(lineStart, start - 2), Math.max(lineStart, end - 2)));
        }
      } else {
        const next = `${value.slice(0, start)}  ${value.slice(end)}`;
        onChange(next);
        requestAnimationFrame(() => ta.setSelectionRange(start + 2, start + 2));
      }
      return;
    }
    if (e.key === "Enter" && !mod && !e.shiftKey && !e.altKey) {
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const line = value.slice(lineStart, start);
      const listMatch = line.match(/^(\s*)([-*]\s+\[[ xX]\]\s+|[-*]\s+)/);
      if (listMatch) {
        e.preventDefault();
        const [, indent, marker] = listMatch;
        // If current item is empty, clear the list prefix instead of continuing
        if (line.trim() === marker.trim()) {
          const next = `${value.slice(0, lineStart)}${value.slice(start)}`;
          onChange(next);
          requestAnimationFrame(() => ta.setSelectionRange(lineStart, lineStart));
          return;
        }
        const nextMarker = marker.includes("[") ? "- [ ] " : marker;
        const insert = `\n${indent}${nextMarker}`;
        const next = `${value.slice(0, start)}${insert}${value.slice(ta.selectionEnd)}`;
        onChange(next);
        const pos = start + insert.length;
        requestAnimationFrame(() => ta.setSelectionRange(pos, pos));
        return;
      }
    }

    onKeyDownExtra?.(e);
  };

  return (
    <div
      className={`flex flex-col rounded-xl border transition-colors ${
        dragging ? "border-accent bg-accent/5" : "border-line bg-surface/60"
      }`}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files?.length) {
          void handleUploadFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Compact Formatting Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-line/80 px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-0.5">
          {mode !== "preview" && (
            <>
              <button
                type="button"
                onClick={() => wrapSelection("**", "**", "bold")}
                title="Bold (⌘B)"
                className="hit-target inline-flex items-center justify-center rounded text-fg-muted hover:bg-line hover:text-fg"
              >
                <Bold className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => wrapSelection("*", "*", "italic")}
                title="Italic (⌘I)"
                className="hit-target inline-flex items-center justify-center rounded text-fg-muted hover:bg-line hover:text-fg"
              >
                <Italic className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => wrapSelection("`", "`", "code")}
                title="Inline code (⌘E)"
                className="hit-target inline-flex items-center justify-center rounded text-fg-muted hover:bg-line hover:text-fg"
              >
                <Code className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => wrapSelection("```\n", "\n```", "code")}
                title="Code block (⇧⌘K)"
                className="hit-target inline-flex items-center justify-center rounded text-fg-muted hover:bg-line hover:text-fg"
              >
                <FileCode2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => insertLinePrefix("- [ ] ")}
                title="Checklist (⇧⌘L)"
                className="hit-target inline-flex items-center justify-center rounded text-fg-muted hover:bg-line hover:text-fg"
              >
                <CheckSquare className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => insertLinePrefix("- ")}
                title="Bullet list"
                className="hit-target inline-flex items-center justify-center rounded text-fg-muted hover:bg-line hover:text-fg"
              >
                <List className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => wrapSelection("[", "](https://)", "link")}
                title="Insert link"
                className="hit-target inline-flex items-center justify-center rounded text-fg-muted hover:bg-line hover:text-fg"
              >
                <Link2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                title="Attach image (or paste / drop)"
                className="hit-target inline-flex items-center justify-center rounded text-fg-muted hover:bg-line hover:text-fg disabled:opacity-50"
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                ) : (
                  <ImagePlus className="h-3.5 w-3.5" />
                )}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void handleUploadFiles(e.target.files);
                    e.target.value = "";
                  }
                }}
              />
            </>
          )}
        </div>

        {showModeSwitcher && onModeChange && (
          <div className="inline-flex items-center rounded-lg border border-line bg-raised p-0.5 text-caption">
            {(
              [
                { id: "edit", label: "Edit", icon: Pencil },
                { id: "split", label: "Split", icon: Columns2 },
                { id: "preview", label: "Preview", icon: Eye },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onModeChange(opt.id)}
                  className={`hit-target inline-flex items-center justify-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors ${
                    opt.id === "split" ? "hidden sm:inline-flex" : ""
                  } ${
                    active
                      ? "bg-line text-fg"
                      : "text-fg-muted hover:text-fg"
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {uploadError && (
        <div className="border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-xs text-danger">
          {uploadError}
        </div>
      )}

      {/* Editor / Split / Preview Body */}
      <div
        className={`relative grid flex-1 ${
          mode === "split" ? "grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-line" : "grid-cols-1"
        }`}
      >
        {mode !== "preview" && (
          <div className="relative flex flex-col">
            <DictationBanner dictation={dictation} className="mx-2 mt-2" />
            <div className="relative flex flex-1 flex-col">
              <textarea
                ref={taRef}
                value={value}
                onChange={(e) => {
                  onChange(e.target.value);
                  updateTagTrigger(e.target.value, e.target.selectionStart);
                }}
                onKeyDown={(e) => {
                  if (dictation.handleKeyDown(e)) return;
                  handleKeyDown(e);
                }}
                onPaste={(e) => {
                  const items = Array.from(e.clipboardData?.items ?? []);
                  const imgFiles = items
                    .filter((i) => i.type.startsWith("image/"))
                    .map((i) => i.getAsFile())
                    .filter((f): f is File => Boolean(f));
                  if (imgFiles.length > 0) {
                    e.preventDefault();
                    void handleUploadFiles(imgFiles);
                  }
                }}
                placeholder={placeholder}
                className={`block w-full flex-1 resize-none bg-transparent p-3 pr-11 font-mono text-xs leading-relaxed text-fg placeholder-fg-muted outline-none ${minHeightClass}`}
              />
              <div className="absolute right-2 top-2 z-10">
                <DictateButton dictation={dictation} />
              </div>
            </div>

            {tagQuery && matchingTags.length > 0 && (
              <div className="absolute bottom-2 left-3 z-20 w-48 overflow-hidden rounded-lg border border-line bg-raised shadow-xl">
                <div className="border-b border-line px-2 py-1 text-caption font-semibold uppercase tracking-wider text-fg-muted">
                  Tags
                </div>
                {matchingTags.map((t, idx) => (
                  <button
                    key={t}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyTagSuggestion(t);
                    }}
                    className={`flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs ${
                      idx === tagIndex
                        ? "bg-accent/30 text-accent"
                        : "text-fg hover:bg-line"
                    }`}
                  >
                    <span className="text-accent">#</span>
                    {t}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {mode !== "edit" && (
          <div className={`overflow-y-auto p-3.5 ${minHeightClass}`}>
            <QuickNoteMarkdown
              content={value}
              onToggleCheckbox={onToggleCheckbox}
              onLinkClick={onLinkClick}
            />
          </div>
        )}
      </div>
    </div>
  );
}
