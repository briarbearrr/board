import type { Root, RootContent } from "mdast";
import type { Extension } from "micromark-util-types";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified, type Processor } from "unified";
import { hasVisibleBoardText, smartQuotes, stripBidiControls } from "./input";

export const boardGfmOptions = { singleTilde: false };

const words = new Intl.Segmenter(undefined, { granularity: "word" });
const blockContainers = new Set(["root", "blockquote", "list", "listItem"]);

function isWordCharacter(code: number | null) {
  return code !== null && code >= 0 && /[\p{L}\p{M}\p{N}]/u.test(String.fromCharCode(code));
}

const literalAsterisks: Extension = {
  text: {
    42: {
      tokenize(effects, ok, nok) {
        const previous = this.previous;
        return (code) => {
          if (!isWordCharacter(previous)) return nok(code);
          // Consume a single in-word asterisk before Markdown can pair it as emphasis.
          effects.enter("data");
          effects.consume(code);
          effects.exit("data");
          return (next) => isWordCharacter(next) ? ok(next) : nok(next);
        };
      },
    },
  },
};

export function remarkBoardLiteralAsterisks(this: Processor) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(literalAsterisks);
}

const parser = unified().use(remarkParse).use(remarkGfm, boardGfmOptions)
  .use(remarkBoardLiteralAsterisks).use(remarkUnlinkBoard).freeze();

function plainText(node: Root | RootContent, format: (value: string, literal: boolean) => string = (value) => value): string {
  if (node.type === "table") return format("[table]", true);
  if (node.type === "code") return format("[code]", true);
  if (node.type === "text" || node.type === "inlineCode") return format(node.value, node.type === "inlineCode");
  if (node.type === "break") return format(" ", true);
  if ("children" in node && node.type !== "footnoteDefinition") {
    return node.children.map((child, index) =>
      (index > 0 && blockContainers.has(node.type) ? format(" ", true) : "") + plainText(child, format)
    ).join("");
  }
  return "";
}

export function isBoardHttpUrl(url: string) {
  return /^https?:\/\//iu.test(url);
}

export function remarkUnlinkBoard({ preserveLinkBoundary = false, keepHttpAutolinks = false } = {}) {
  return (root: Root, file: { toString(): string }) => {
    const source = file.toString();
    const definitions = new Map<string, string>();

    function collectDefinitions(node: Root | RootContent) {
      if (node.type === "definition" && !definitions.has(node.identifier)) {
        definitions.set(node.identifier, node.url);
      }
      if ("children" in node) node.children.forEach(collectDefinitions);
    }

    function unlink(node: Root | RootContent) {
      if (!("children" in node)) return;
      const children: RootContent[] = node.children;
      for (let index = children.length - 1; index >= 0; index--) {
        const child = children[index];
        if (child.type !== "link" && child.type !== "linkReference") {
          unlink(child);
          continue;
        }

        const url = child.type === "link" ? child.url : definitions.get(child.identifier);
        const label = plainText(child);
        const offset = child.position?.start.offset;
        const explicit = child.type === "linkReference" || (offset !== undefined && source[offset] === "[");
        // Check the label too because GFM adds a scheme to bare www hosts.
        if (keepHttpAutolinks && !explicit && url && isBoardHttpUrl(url) && isBoardHttpUrl(label)) continue;

        const suffix = url && explicit && label !== url ? ` (${url})` : "";
        const content = [...child.children, ...(suffix ? [{ type: "text" as const, value: suffix }] : [])];
        // The renderer unwraps this anchor after rehype has skipped its contents.
        if (preserveLinkBoundary) {
          children[index] = { type: "emphasis", data: { hName: "a" }, children: content };
        } else {
          children.splice(index, 1, ...content);
        }
      }
    }

    collectDefinitions(root);
    unlink(root);
    return root;
  };
}

export function boardReplyExcerpt(markdown: string) {
  const root = parser.runSync(parser.parse(markdown), markdown);
  const firstUnquoted = root.children.findIndex((node) =>
    node.type !== "blockquote" && stripBidiControls(plainText(node)).trim() !== "");
  if (firstUnquoted > 0) root.children = root.children.slice(firstUnquoted);

  let previous = "";
  const excerpt = plainText(root, (value, literal) => {
    const clean = stripBidiControls(value);
    const formatted = literal ? clean : smartQuotes(clean, previous);
    previous = clean.at(-1) ?? previous;
    return formatted;
  });
  const text = excerpt.replace(/\s+/gu, " ").trim();
  const limit = 160;
  if (text.length <= limit) return text;

  let end = 0;
  for (const { index, segment } of words.segment(text)) {
    if (index + segment.length >= limit) break;
    end = index + segment.length;
  }
  return `${text.slice(0, end).trimEnd()}…`;
}

export function boardQuotedExcerpt(excerpt: string) {
  return /^["“]/u.test(excerpt) ? excerpt : `“${excerpt}”`;
}

const htmlTags = new Set((
  "a abbr acronym address applet area article aside audio b base basefont bdi bdo bgsound big blink blockquote body br button " +
  "canvas caption center cite code col colgroup data datalist dd del details dfn dialog dir div dl dt em embed fencedframe fieldset " +
  "figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd " +
  "label legend li link main map mark marquee math menu menuitem meta meter nav nobr noembed noframes noscript object ol " +
  "optgroup option output p param picture plaintext portal pre progress q rb rp rt rtc ruby s samp script search section " +
  "select slot small source span strike strong style sub summary sup svg table tbody td template textarea tfoot th thead time " +
  "title tr track tt u ul var video wbr xmp"
).split(" "));

// Preserve bare placeholders such as <name>, as in rendered Board Markdown.
export function stripBoardHtml(value: string) {
  let strippedEnd = -1;
  return value.replace(/<!--[\s\S]*?-->|<([a-z][a-z0-9-]*)>|<\/?[a-z][a-z0-9-]*(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\s*\/?>/giu,
    (tag, bareName: string | undefined, offset: number) => {
      if (bareName && !htmlTags.has(bareName.toLowerCase())) return tag;
      const adjacent = offset === strippedEnd;
      strippedEnd = offset + tag.length;
      return adjacent ? "" : " ";
    });
}

export function remarkBoardHtmlParagraphs() {
  return (root: Root) => {
    function wrap(node: Root | RootContent) {
      if (!("children" in node)) return;
      const children: RootContent[] = node.children;
      const acceptsBlocks = node.type === "root" || node.type === "blockquote"
        || node.type === "listItem" || node.type === "footnoteDefinition";
      for (const [index, child] of children.entries()) {
        if (acceptsBlocks && child.type === "html") {
          const value = stripBoardHtml(child.value).trim();
          if (value) children[index] = { type: "paragraph", children: [{ type: "text", value }] };
        } else {
          wrap(child);
        }
      }
    }
    wrap(root);
  };
}

export function hasBoardBodyText(markdown: string) {
  function hasText(node: Root | RootContent): boolean {
    if ("children" in node) return node.type !== "footnoteDefinition" && node.children.some(hasText);
    if (node.type === "footnoteReference") return true;
    if (node.type !== "text" && node.type !== "html" && node.type !== "code" && node.type !== "inlineCode") return false;
    const text = node.type === "html" ? stripBoardHtml(node.value) : node.value;
    return hasVisibleBoardText(text);
  }
  return hasText(parser.runSync(parser.parse(markdown), markdown));
}
