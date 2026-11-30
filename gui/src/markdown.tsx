/**
 * Markdown, code and diagrams from files and reports. Everything here is untrusted text from an agent:
 * it becomes React elements, never HTML. The one exception is the SVG Mermaid draws in strict mode.
 */
import { isValidElement, useEffect, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { RootContent } from "hast";
import { createLowlight } from "lowlight";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scss from "highlight.js/lib/languages/scss";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { contentUrl, externalLink, resolveLink, viewerFor } from "./files.ts";
import { CodeFrame } from "./prose-view.tsx";
import type { WorkerFile } from "../../src/core/types.ts";

const lowlight = createLowlight({ bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json, kotlin, markdown, php, powershell, python, ruby, rust, scss, sql, swift, typescript, xml, yaml });

/** Highlighting is skipped for very large text: it costs more than it is worth. */
const HIGHLIGHT_LIMIT = 300_000;

function toReact(node: RootContent, key: number): ReactNode {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return null;
  const names = node.properties?.["className"];
  return (
    <span key={key} className={Array.isArray(names) ? names.join(" ") : undefined}>
      {node.children.map(toReact)}
    </span>
  );
}

/** Highlighted text as elements. The language is a file extension or a fence name; one this page does not know gives plain text. */
export function highlight(text: string, language: string | undefined): ReactNode {
  const name = language?.toLowerCase();
  if (!name || text.length > HIGHLIGHT_LIMIT || !lowlight.registered(name)) return text;
  try {
    return lowlight.highlight(name, text).children.map(toReact);
  } catch {
    return text;
  }
}

/** With `copy`, a fenced block in Markdown or chat: it gets a copy button. Without, a whole file's text. */
export function CodeBlock({ text, language, copy = false }: { text: string; language?: string; copy?: boolean }) {
  const body = useMemo(() => highlight(text, language), [text, language]);
  if (copy) return <CodeFrame text={text}>{body}</CodeFrame>;
  return (
    // Focusable so the keyboard can scroll a long line.
    <pre className="code" tabIndex={0}>
      <code>{body}</code>
    </pre>
  );
}

/** The colours Mermaid is given: read from the page's variables, so a diagram follows the theme and the accent. */
const DIAGRAM_VARIABLES: Array<[string, string]> = [
  ["background", "--bg"],
  ["primaryColor", "--card"],
  ["primaryTextColor", "--text"],
  ["primaryBorderColor", "--border-strong"],
  ["secondaryColor", "--field"],
  ["tertiaryColor", "--hover"],
  ["lineColor", "--text-2"],
  ["textColor", "--text"],
  ["nodeBorder", "--border-strong"],
  ["clusterBkg", "--field"],
  ["clusterBorder", "--border"],
  ["edgeLabelBackground", "--bg"],
  ["noteBkgColor", "--card"],
  ["noteTextColor", "--text"],
];

function readDiagramTheme(): Record<string, string | boolean> {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const out: Record<string, string | boolean> = { darkMode: root.dataset["theme"] !== "light" };
  for (const [name, variable] of DIAGRAM_VARIABLES) {
    const value = style.getPropertyValue(variable).trim();
    if (value && !value.includes("(")) out[name] = value;
  }
  const font = style.getPropertyValue("--sans").trim();
  if (font) out["fontFamily"] = font;
  return out;
}

/** Changes whenever the page's colours do, so a drawn diagram is drawn again. */
function useThemeKey(): string {
  const [key, setKey] = useState(() => JSON.stringify(readDiagramTheme()));
  useEffect(() => {
    const update = () => setKey(JSON.stringify(readDiagramTheme()));
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-theme"] });
    return () => {
      observer.disconnect();
    };
  }, []);
  return key;
}

let drawing: Promise<unknown> = Promise.resolve();
let drawn = 0;

/** Mermaid is fetched the first time a diagram is shown. Draws one at a time: it shares the page while it measures. */
function draw(source: string, themeKey: string): Promise<string> {
  const run = async () => {
    const { default: mermaid } = await import("mermaid");
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: JSON.parse(themeKey) as Record<string, string | boolean> });
    const id = `tacet-diagram-${++drawn}`;
    try {
      await mermaid.parse(source);
      return (await mermaid.render(id, source)).svg;
    } finally {
      // A failed draw leaves its working element in the page.
      document.getElementById(`d${id}`)?.remove();
      document.getElementById(id)?.remove();
    }
  };
  const result = drawing.then(run, run);
  drawing = result.catch(() => {});
  return result;
}

/** A diagram that failed to parse shows its source and the reason. */
export function Mermaid({ source, label = "Diagram" }: { source: string; label?: string }) {
  const themeKey = useThemeKey();
  const [result, setResult] = useState<{ svg?: string; error?: string }>({});
  useEffect(() => {
    let current = true;
    draw(source, themeKey).then(
      (svg) => current && setResult({ svg }),
      (error: unknown) => current && setResult({ error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      current = false;
    };
  }, [source, themeKey]);
  if (result.error !== undefined) {
    return (
      <div className="diagram-failed">
        <p className="error">This diagram could not be drawn.</p>
        <pre className="code" tabIndex={0}>
          <code>{result.error}</code>
        </pre>
        <CodeBlock text={source} />
      </div>
    );
  }
  if (result.svg === undefined) return <p className="quiet">Drawing the diagram…</p>;
  // Mermaid ran in strict mode, which sanitises its own output. This is the one place generated markup enters the page.
  return <div className="diagram" role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: result.svg }} />;
}

export interface LinkContext {
  from: WorkerFile;
  files: WorkerFile[];
}

/**
 * Markdown from an agent. Raw HTML is shown as text (no raw-HTML plugin). Only http(s) links are clickable;
 * a relative image loads only when it is a file in the same worker's list; every other link or image is plain text.
 */
export function Markdown({ text, links, workerId }: { text: string; links?: LinkContext; workerId?: string }) {
  const components = useMemo<Components>(() => {
    // Without a file to read relative links against (a report), only http(s) is ever resolved.
    const resolve = (href: string | undefined): ReturnType<typeof resolveLink> => (!href ? { type: "none" } : links ? resolveLink(href, links.from, links.files) : externalLink(href));
    return {
      a({ href, children }) {
        const target = resolve(href);
        if (target.type === "external")
          return (
            <a href={target.url} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          );
        return <span>{children}</span>;
      },
      img({ src, alt }) {
        const target = resolve(typeof src === "string" ? src : undefined);
        // Only a picture from the same worker's own list is loaded; an image anywhere else is shown as its description.
        if (target.type === "file" && workerId && viewerFor(target.file) === "image") return <img className="md-img" src={contentUrl(workerId, target.file.id)} alt={alt ?? ""} loading="lazy" />;
        return alt ? <span className="md-img-missing">{alt}</span> : null;
      },
      table({ children }) {
        return (
          <div className="md-scroll">
            <table>{children}</table>
          </div>
        );
      },
      pre({ children }) {
        const child = Array.isArray(children) ? children[0] : children;
        const props = isValidElement(child) ? (child.props as { className?: string; children?: ReactNode }) : {};
        const body = (typeof props.children === "string" ? props.children : "").replace(/\n$/, "");
        const language = /language-([\w+-]+)/.exec(props.className ?? "")?.[1];
        return language?.toLowerCase() === "mermaid" ? <Mermaid source={body} /> : <CodeBlock text={body} language={language} copy />;
      },
    };
  }, [links, workerId]);

  return (
    <div className="prose markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} urlTransform={(url) => url}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
