import { useEffect, useMemo, useState, type AnchorHTMLAttributes, type HTMLAttributes, type ImgHTMLAttributes, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Eye, Pencil, type LucideIcon } from "lucide-react";

import { openOutsideFile } from "@/components/agentic/editor/editorApi";
import { renderKindOf } from "@/components/agentic/editor/fileKinds";
import { getDraft } from "@/components/agentic/sidePanel/file/fileDrafts";
import { useT } from "@/i18n";
import { workspaceFileUrl } from "@/lib/agenticIdeApi";
import { cn } from "@/lib/utils";
import { absoluteFilePath, useSideFileStore } from "@/store/sideFile";

type Mode = "preview" | "edit";

/** A link or picture that leaves the disk (`https:`, `mailto:`, `//host`). */
const isRemote = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//");

/** `href` read from the folder of `file`, without its anchor or query; null when nothing is left. */
function besideFile(file: string, href: string): string | null {
  let target = href.split("#", 1)[0].split("?", 1)[0];
  try {
    target = decodeURIComponent(target);
  } catch {
    return null; // A malformed escape names no file: the link or picture stays inert.
  }
  if (!target) return null;
  const cut = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));
  return absoluteFilePath(target, cut < 0 ? "" : file.slice(0, cut));
}

/** A picture beside the Markdown file, granted the same way the tab grants the file itself. */
function PanelImage({ workspaceId, file, src, alt, ...props }: ImgHTMLAttributes<HTMLImageElement> & { workspaceId: string; file: string }) {
  const target = src && !isRemote(src) ? besideFile(file, src) : null;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!target) return;
    let cancelled = false;
    openOutsideFile(workspaceId, target)
      .then((granted) => { if (!cancelled) setUrl(workspaceFileUrl(workspaceId, granted.path)); })
      .catch(() => { /* A missing or refused picture reads as its name below. */ });
    return () => { cancelled = true; };
  }, [workspaceId, target]);
  // Remote pictures stay off, as in the editor's preview: a document must not call out to the web.
  if (!url) return <span className="text-xs text-muted-foreground">[{alt || src}]</span>;
  return <img src={url} alt={alt ?? ""} loading="lazy" {...props} />;
}

/**
 * Side panel File tab (hook in FileTab.tsx): a Markdown file opens rendered,
 * with "Edit" bringing the shipped editor (`children`) back. Any other file
 * is drawn as shipped. The preview reads the unsaved text when there is one.
 */
export function MarkdownSidePreview({ workspaceId, path, absolute, text, children }: {
  workspaceId: string;
  /** The path the tab read the file from (its drafts are kept under it). */
  path: string;
  /** The file's full path, which relative links and pictures are read from. */
  absolute: string;
  /** The text as the disk holds it. */
  text: string;
  children: ReactNode;
}) {
  const t = useT();
  const [mode, setMode] = useState<Mode>("preview");
  const components = useMemo(() => ({
    a: ({ href, children: label, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) => {
      if (!href || isRemote(href)) return <a href={href} target="_blank" rel="noreferrer noopener" {...props}>{label}</a>;
      if (href.startsWith("#")) return <a href={href} {...props}>{label}</a>;
      return <a href={href} {...props} onClick={(event) => {
        event.preventDefault();
        const target = besideFile(absolute, href);
        const current = useSideFileStore.getState().file;
        if (target) useSideFileStore.getState().show({ path: target, folder: "", diff: null, fromChat: true, parent: current ?? undefined });
      }}>{label}</a>;
    },
    img: (props: ImgHTMLAttributes<HTMLImageElement>) => <PanelImage workspaceId={workspaceId} file={absolute} {...props} />,
    // A wide table scrolls inside the panel instead of widening it.
    table: (props: HTMLAttributes<HTMLTableElement>) => <div className="overflow-x-auto"><table {...props} /></div>,
  }), [workspaceId, absolute]);

  if (renderKindOf(absolute.replace(/\\/g, "/")) !== "markdown") return <>{children}</>;

  const tab = (id: Mode, label: string, Icon: LucideIcon) => <button type="button" role="tab" aria-selected={mode === id}
    onClick={() => setMode(id)}
    className={cn("flex items-center gap-1 rounded-md px-2 py-0.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      mode === id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground")}>
    <Icon aria-hidden className="h-3 w-3" />{label}
  </button>;

  return <div className="flex h-full min-h-0 flex-col" data-testid="kael-md-side-preview" data-mode={mode}>
    <div role="tablist" className="flex shrink-0 items-center gap-0.5 border-b border-border px-3 py-1">
      {tab("preview", t("code_editor.preview"), Eye)}
      {tab("edit", t("common.edit"), Pencil)}
    </div>
    <div className="min-h-0 flex-1">
      {mode === "edit" ? children : <div className="scrollbar-jarvis h-full overflow-auto">
        <article className="prose prose-neutral max-w-none select-text px-5 py-4 text-sm dark:prose-invert prose-code:text-foreground prose-pre:border prose-pre:border-border prose-pre:bg-card prose-th:border prose-th:border-border prose-th:px-2 prose-td:border prose-td:border-border prose-td:px-2">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{getDraft(workspaceId, path)?.text ?? text}</ReactMarkdown>
        </article>
      </div>}
    </div>
  </div>;
}
