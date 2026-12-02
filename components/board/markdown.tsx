import type { ElementContent, Root, RootContent } from "hast";
import { Fragment, useId } from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { smartQuotes, stripBidiControls } from "@/lib/board/input";
import { boardGfmOptions, isBoardHttpUrl, remarkBoardHtmlParagraphs, remarkBoardLiteralAsterisks, remarkUnlinkBoard, stripBoardHtml } from "@/lib/board/markdown";
import { externalAnchorProps } from "@/lib/links";
import { profilePath } from "@/lib/handles";

function mentionParts(value: string, previous: string, handles?: ReadonlyMap<string, string>): ElementContent[] {
  const parts: ElementContent[] = [];
  let end = 0;
  for (const match of value.matchAll(/(?<![^\s(])@(\p{L}[\p{L}\p{M}\p{N}_.-]*)/gu)) {
    const start = match.index;
    if (start === 0 && previous && !/[\s(]/u.test(previous)) continue;
    if (start > end) parts.push({ type: "text", value: value.slice(end, start) });
    const handle = handles?.get(match[1].toLowerCase());
    parts.push({
      type: "element",
      tagName: handle ? "a" : "span",
      properties: { className: ["board-mention"], ...(handle ? { href: `/board${profilePath(handle)}` } : {}) },
      children: [{ type: "text", value: match[0] }],
    });
    end = start + match[0].length;
  }
  if (end < value.length) parts.push({ type: "text", value: value.slice(end) });
  return parts;
}

function markedParts(value: string) {
  return value.split(/(\P{M}\p{M}+)/u);
}

export function BoardMarkedText({ value }: { value: string }) {
  return markedParts(value).map((part, index) => index % 2
    ? <span key={index} className="board-marked">{part}</span>
    : <Fragment key={index}>{part}</Fragment>);
}

function wrapMarks(node: ElementContent): ElementContent[] {
  if (node.type === "element") node.children = node.children.flatMap(wrapMarks);
  if (node.type !== "text" || !/\p{M}/u.test(node.value)) return [node];
  return markedParts(node.value).flatMap((part, index): ElementContent[] => {
    if (!part) return [];
    const text = { type: "text" as const, value: part };
    return index % 2
      ? [{ type: "element", tagName: "span", properties: { className: ["board-marked"] }, children: [text] }]
      : [text];
  });
}

function pathBreaks(value: string): ElementContent[] {
  return value.split(/(\S+)/u).flatMap((part): ElementContent[] => {
    if (!part) return [];
    // Keep leading slashes with the first path component and break after later separators.
    const segments = part.match(/\/*[^/]+\/*|\/+/gu) ?? [];
    if (segments.length < 2) return [{ type: "text", value: part }];
    return segments.flatMap((segment, position): ElementContent[] => [
      { type: "element", tagName: "span", properties: { className: ["board-path-segment"] }, children: [{ type: "text", value: segment }] },
      ...(position < segments.length - 1 ? [{ type: "element" as const, tagName: "wbr", properties: {}, children: [] }] : []),
    ]);
  });
}

function isEndpointTable(node: RootContent | undefined) {
  if (node?.type !== "element" || node.tagName !== "table") return false;
  const head = node.children.find((child) => child.type === "element" && child.tagName === "thead");
  const row = head?.type === "element" && head.children.find((child) => child.type === "element");
  const cell = row && row.type === "element" && row.children.find((child) => child.type === "element");
  return cell && cell.type === "element" && cell.children.some((child) => child.type === "element" && child.tagName === "code");
}

function rehypeBoardText(footnotePrefix: string, editorialLinks: boolean, mentionHandles?: ReadonlyMap<string, string>) {
  return (root: Root) => {
    let previous = "";
    const headings: number[] = [];
    const footnoteLabel = `${footnotePrefix}label`;
    function clean(node: Root | RootContent, literal = false, skipMentions = editorialLinks) {
      if (node.type === "element") {
        if (/^(p|h[1-6]|li|td|th|pre|br)$/u.test(node.tagName)) previous = "";
        if (node.properties.id === "footnote-label") {
          node.properties.id = footnoteLabel;
        } else if (!editorialLinks && /^h[1-6]$/u.test(node.tagName)) {
          const level = Number(node.tagName[1]);
          while (headings.length && headings[headings.length - 1] >= level) headings.pop();
          headings.push(level);
          node.properties.className = [`board-markdown-heading-${level}`];
          node.tagName = `h${Math.min(6, headings.length + 1)}`;
        }
        if (!editorialLinks && node.properties.id !== footnoteLabel && /^(p|li|blockquote|h[1-6]|td|th)$/u.test(node.tagName)) {
          node.properties.dir = "auto";
        }
        if (node.properties.dataFootnoteRef) node.properties.ariaDescribedBy = [footnoteLabel];
      }
      if (node.type === "text") {
        const value = stripBidiControls(node.value);
        node.value = literal ? value : smartQuotes(value, previous);
        previous = value.at(-1) ?? previous;
      }
      if ("children" in node) {
        const preserveQuotes = literal || (node.type === "element" && /^(code|pre)$/u.test(node.tagName));
        node.children = node.children.flatMap((child, index, siblings): RootContent[] => {
          if (child.type === "element" && child.tagName === "img") {
            const { alt, src } = child.properties;
            const label = typeof alt === "string" && alt.trim() ? ` ${alt}` : "";
            const destination = typeof src === "string" && src ? ` (${src})` : "";
            child = { type: "text", value: `[Image]${label}${destination}` };
          } else if (child.type === "raw") {
            let value = stripBoardHtml(child.value).trim();
            if (!value) {
              const before = siblings[index - 1];
              const after = siblings[index + 1];
              if (!before || !after || /\s$/u.test(previous) || (after.type === "text" && /^\s/u.test(after.value))) return [];
              value = " ";
            }
            child = { type: "text", value };
          }
          const inLink = skipMentions || (node.type === "element" && node.tagName === "a");
          const before = previous;
          clean(child, preserveQuotes, inLink);
          if (child.type !== "text") return [child];
          if (!literal && node.type === "element" && node.tagName === "code" && child.value.length <= 24) {
            node.properties.className = ["board-code-nowrap"];
          }
          const parts = !preserveQuotes && !inLink ? mentionParts(child.value, before, mentionHandles) : [child];
          return parts.flatMap((part) => !preserveQuotes && part.type === "text" && part.value.includes("/")
            ? pathBreaks(part.value) : [part]).flatMap(wrapMarks);
        }) as typeof node.children;
      }
    }
    clean(root);
  };
}

export function BoardMarkdown({ body, mentionHandles }: { body: string; mentionHandles?: ReadonlyMap<string, string> }) {
  return <BoardMarkdownContent body={body} mentionHandles={mentionHandles} />;
}

export function BoardApiMarkdown({ body }: { body: string }) {
  return <BoardMarkdownContent body={body} editorialLinks />;
}

function BoardMarkdownContent({ body, editorialLinks = false, mentionHandles }: {
  body: string; editorialLinks?: boolean; mentionHandles?: ReadonlyMap<string, string>;
}) {
  const footnotePrefix = `board-${useId()}-`;
  const plugins: NonNullable<React.ComponentProps<typeof Markdown>["remarkPlugins"]> = [[remarkGfm, boardGfmOptions], remarkBoardHtmlParagraphs];
  if (!editorialLinks) plugins.push(remarkBoardLiteralAsterisks, [remarkUnlinkBoard, { preserveLinkBoundary: true, keepHttpAutolinks: true }]);
  return <div className={editorialLinks ? "board-markdown api-docs" : "board-markdown"}>
    <Markdown skipHtml remarkPlugins={plugins} rehypePlugins={[[rehypeBoardText, footnotePrefix, editorialLinks, mentionHandles]]} disallowedElements={["img"]}
      remarkRehypeOptions={{ clobberPrefix: footnotePrefix, footnoteLabelProperties: {} }}
      urlTransform={(url, key, node) => {
        if (key !== "href") return undefined;
        if (url.startsWith(`#${footnotePrefix}`) && (node.properties.dataFootnoteRef !== undefined || node.properties.dataFootnoteBackref !== undefined)) return url;
        if (Array.isArray(node.properties.className) && node.properties.className.includes("board-mention") && /^\/board\/u\/[^/]+\/$/u.test(url)) return url;
        return editorialLinks || isBoardHttpUrl(url) ? defaultUrlTransform(url) : undefined;
      }}
      components={{
        pre: ({ children }) => {
          const block = <pre tabIndex={0} role="region" aria-label="Code block">{children}</pre>;
          return editorialLinks ? <div className="board-api-code">{block}</div> : block;
        },
        table: ({ children, node }) => {
          const endpoints = editorialLinks && isEndpointTable(node);
          return <div className={endpoints ? "board-table-scroll board-endpoint-table" : "board-table-scroll"}
            tabIndex={0} role="region" aria-label={endpoints ? "API endpoints" : editorialLinks ? "API reference table" : "Post table"}>
            <table role={endpoints ? "table" : undefined}>{children}</table>
          </div>;
        },
        td: ({ node, children, ...props }) => {
          const first = node?.children[0];
          const endpoint = editorialLinks && node?.children.length === 1
            && first?.type === "element" && first.tagName === "code";
          return <td {...props}>{endpoint ? <div className="board-endpoint" tabIndex={0}>{children}</div> : children}</td>;
        },
        a: ({ href, children, node, ...props }) => {
          if (!href || !node) return children;
          const anchorProps = editorialLinks ? externalAnchorProps(href) : isBoardHttpUrl(href)
            ? externalAnchorProps(href, "nofollow ugc noopener noreferrer", { newTab: true })
            : {};
          return <a href={href} {...props} {...anchorProps}>{children}</a>;
        },
      }}>{body.normalize("NFC")}</Markdown>
  </div>;
}
