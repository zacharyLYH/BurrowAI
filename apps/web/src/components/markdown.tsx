import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { Button } from "@/components/ui/button";
import { useSettings } from "@/lib/settings";
import { createStore, useStore } from "@/lib/store";

function CopyButton({ text }: { text: string }) {
  const [isCopied, setIsCopied] = useState(false);

  useEffect(() => {
    if (!isCopied) return;
    const copiedTimer = window.setTimeout(() => setIsCopied(false), 1200);
    return () => window.clearTimeout(copiedTimer);
  }, [isCopied]);

  return (
    <Button
      size="xs"
      variant="ghost"
      className="db-code-copy"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setIsCopied(true);
      }}
    >
      {isCopied ? "Copied" : "Copy"}
    </Button>
  );
}

// highlight.js is imported on first fenced block, so first paint stays small.
function CodeBlock({ lang, source }: { lang?: string; source: string }) {
  const [highlightedHtml, setHighlightedHtml] = useState("");

  useEffect(() => {
    setHighlightedHtml("");
    if (!lang) return;
    let isCurrent = true;
    void import("highlight.js/lib/common").then((highlightModule) => {
      const highlightJs = highlightModule.default;
      if (!isCurrent || !highlightJs.getLanguage(lang)) return;
      setHighlightedHtml(highlightJs.highlight(source, { language: lang }).value);
    });
    return () => {
      isCurrent = false;
    };
  }, [lang, source]);

  return (
    <div data-testid="code-block" className="db-code">
      <div className="db-code-head">
        <span>{lang ?? "text"}</span>
        <CopyButton text={source} />
      </div>
      <pre>
        <code
          className={`hljs language-${lang ?? "text"}`}
          {...(highlightedHtml
            ? { dangerouslySetInnerHTML: { __html: highlightedHtml } }
            : { children: source })}
        />
      </pre>
    </div>
  );
}

// Mermaid renders after mount; a broken fence keeps its source and one error line.
function Mermaid({ source }: { source: string }) {
  const diagramIdSuffix = useId().replace(/[^a-zA-Z0-9]/g, "");
  const theme = useSettings().theme;
  const [diagramSvg, setDiagramSvg] = useState("");
  const [diagramError, setDiagramError] = useState("");

  useEffect(() => {
    let isCurrent = true;
    setDiagramSvg("");
    setDiagramError("");
    void (async () => {
      try {
        const { default: mermaid } = await import("mermaid");
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: theme === "dark" ? "dark" : "neutral",
        });
        const renderResult = await mermaid.render(`mmd${diagramIdSuffix}`, source);
        if (isCurrent) setDiagramSvg(renderResult.svg);
      } catch (renderError) {
        if (isCurrent)
          setDiagramError(
            renderError instanceof Error
              ? renderError.message.split("\n")[0]
              : "Diagram didn’t render",
          );
      }
    })();
    return () => {
      isCurrent = false;
    };
  }, [source, diagramIdSuffix, theme]);

  return (
    <div data-testid="mermaid">
      {diagramSvg ? (
        <div className="db-mermaid" dangerouslySetInnerHTML={{ __html: diagramSvg }} />
      ) : (
        <CodeBlock lang="mermaid" source={source} />
      )}
      {diagramError && (
        <p className="db-mermaid-error">Diagram failed: {diagramError}</p>
      )}
    </div>
  );
}

// The enlarged image lives outside the React tree: cards re-render constantly
// while streaming, so per-image state cannot hold the overlay.
const lightbox = createStore<{ src: string; alt: string } | null>(null);

const openLightbox = (src: string, alt: string) => lightbox.set({ src, alt });
const closeLightbox = () => lightbox.set(null);

function Picture({ src, alt }: { src?: string; alt?: string }) {
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  if (!src) return <span>{alt}</span>;
  return (
    // Click, not pointerdown: a scroll or drag that starts on an image must not
    // throw up the lightbox. Keyboard activation has no pointerdown and opens.
    <button
      type="button"
      className="db-image"
      onPointerDown={(pressEvent) => {
        pressStart.current = { x: pressEvent.clientX, y: pressEvent.clientY };
      }}
      onClick={(clickEvent) => {
        const pressOrigin = pressStart.current;
        pressStart.current = null;
        if (
          pressOrigin &&
          Math.hypot(clickEvent.clientX - pressOrigin.x, clickEvent.clientY - pressOrigin.y) > 8
        )
          return;
        openLightbox(src, alt ?? "");
      }}
    >
      {/* Not lazy: cards clip their body, so the browser never considers the
          image on screen and it would stay an unclickable stub. */}
      <img src={src} alt={alt ?? ""} />
    </button>
  );
}

export function Lightbox() {
  const enlargedImage = useStore(lightbox);

  useEffect(() => {
    if (!enlargedImage) return;
    const handleKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === "Escape") closeLightbox();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enlargedImage]);

  if (!enlargedImage) return null;
  return createPortal(
    <div
      data-testid="lightbox"
      role="dialog"
      aria-label={enlargedImage.alt || "Image"}
      className="db-lightbox"
      onPointerDown={closeLightbox}
    >
      <img src={enlargedImage.src} alt={enlargedImage.alt} />
      <button
        type="button"
        data-testid="close-lightbox"
        aria-label="Close image"
        className="db-lightbox-close"
        onPointerDown={(pressEvent) => pressEvent.stopPropagation()}
        onClick={closeLightbox}
      >
        ×
      </button>
    </div>,
    document.body,
  );
}

const markdownComponents: Components = {
  // Fenced blocks render their own <pre>, so drop the wrapper react-markdown adds.
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const codeLanguage = /language-(\w+)/.exec(className ?? "")?.[1];
    const fenceSource = String(children ?? "").replace(/\n$/, "");
    if (codeLanguage === "mermaid") return <Mermaid source={fenceSource} />;
    if (codeLanguage) return <CodeBlock lang={codeLanguage} source={fenceSource} />;
    return <code className="db-inline-code">{children}</code>;
  },
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer" className="db-link">
      {children}
    </a>
  ),
  img: ({ src, alt }) => <Picture src={typeof src === "string" ? src : undefined} alt={alt} />,
};

export function Markdown({ text }: { text: string }) {
  const containsMath = useMemo(() => /\$[^$\n]/.test(text), [text]);

  // KaTeX styling ships with the first math, not the first paint.
  useEffect(() => {
    if (containsMath) void import("katex/dist/katex.min.css");
  }, [containsMath]);

  return (
    <div className="db-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={markdownComponents}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export function Skeleton({ children }: { children?: ReactNode }) {
  return (
    <div data-testid="skeleton" className="db-skeleton">
      {children}
      <span className="db-skeleton-line w-11/12" />
      <span className="db-skeleton-line w-full" />
      <span className="db-skeleton-line w-9/12" />
    </div>
  );
}
