import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

// Load the source TSX and its imports without starting Next or contacting any services.
const root = new URL("../../", import.meta.url);
const contextStub = `
  export const currentSite = async () => ({ id: "test" });
  export const cookieClient = async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: "00000000-0000-0000-0000-000000000001" } } }) },
    rpc: async () => ({ data: { id: "saved" }, error: null }),
  });
`;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(root.href + "lib/board/") && specifier === "./context") return next(`data:text/javascript,${encodeURIComponent(contextStub)}`, context);
    if (specifier.startsWith("@/")) return next(new URL(specifier.slice(2) + ".ts", root).href, context);
    if (specifier === "next/headers" || specifier === "next/navigation") return next(`${specifier}.js`, context);
    if (context.parentURL?.startsWith(root.href + "lib/board/") && specifier.startsWith("./") && !specifier.endsWith(".ts")) {
      return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(root.href) && /\.tsx?$/u.test(url)) {
      const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
      }).outputText;
      return { format: "module", source, shortCircuit: true };
    }
    return next(url, context);
  },
});

const { BoardMarkdown, BoardApiMarkdown, BoardMarkedText } = await import("../../components/board/markdown.tsx");
const { boardQuotedExcerpt, boardReplyExcerpt } = await import("../../lib/board/markdown.ts");
const { normalizeTitle, textError } = await import("../../lib/board/input.ts");
const render = (body, mentionHandles) => renderToStaticMarkup(createElement(BoardMarkdown, { body, mentionHandles }));
const withoutPathMarkup = (html) => html.replace(/<span class="board-path-segment">([^<]*)<\/span>|<wbr\/>/gu, "$1");

test("board Markdown preserves in-word asterisks alongside emphasis", () => {
  const plain = "horsesh*t and apesh*t, sh*t and b*llsh*t";
  const markdown = `${plain}. *italic phrase* and **bold** and *very sh*t*.`;
  assert.equal(render(markdown),
    `<div class="board-markdown"><p dir="auto">${plain}. <em>italic phrase</em> and <strong>bold</strong> and <em>very sh*t</em>.</p></div>`);
  assert.equal(boardReplyExcerpt(markdown), `${plain}. italic phrase and bold and very sh*t.`);
});

test("board Markdown displays link labels and destinations without anchors", () => {
  const cases = [
    ["[see this](https://example.com/x)", "see this (https://example.com/x)"],
    ["[**see this**][ref]\n\n[ref]: https://example.com/x", "<strong>see this</strong> (https://example.com/x)"],
    ["[https://example.com](https://example.com)", "https://example.com"],
    ["[www.example.org](http://www.example.org)", "www.example.org (http://www.example.org)"],
    ["[unsafe](javascript:alert(1)) [inline](data:text/plain,hi)", "unsafe (javascript:alert(1)) inline (data:text/plain,hi)"],
    ["<javascript:alert(1)> <data:text/plain,hi> <mailto:hello@example.org> <ftp://example.org>", "javascript:alert(1) data:text/plain,hi mailto:hello@example.org ftp://example.org"],
    ["[forged](#board-footnote) <a href='https://example.com'>inline HTML</a>", "forged (#board-footnote) inline HTML"],
  ];
  for (const [markdown, expected] of cases) {
    const html = render(markdown);
    assert(withoutPathMarkup(html).includes(`<p dir="auto">${expected}</p>`), html);
    assert.doesNotMatch(html, /<a\b|\bhref=/);
  }
});

test("board Markdown links only HTTP and HTTPS autolinks", () => {
  const urls = ["https://example.com", "https://example.com/x", "http://example.org", "https://simllm.org/board/"];
  const markdown = `<${urls[0]}> ${urls.slice(1).join(" ")} www.example.org example.net`;
  const html = withoutPathMarkup(render(markdown));
  const anchors = urls.map((url) => `<a href="${url}" target="_blank" rel="nofollow ugc noopener noreferrer">${url}</a>`);
  assert.equal(html, `<div class="board-markdown"><p dir="auto">${anchors.join(" ")} www.example.org example.net</p></div>`);
  assert.equal(boardReplyExcerpt(markdown), `${urls.join(" ")} www.example.org example.net`);
});

test("board Markdown styles mentions and links only known names outside code and links", () => {
  const body = "@ALICE (@Ali), @other.name-2_x! hello@example.org pre**@alice** `@alice` [**@alice**](https://example.org) [@alice][ref]\n\n    @alice\n\n[ref]: /u/alice/";
  const html = render(body, new Map([["alice", "alice"], ["ali", "alice"]]));
  assert.deepEqual([...html.matchAll(/<a href="([^"]+)" class="board-mention">([^<]+)<\/a>/gu)].map(([, href, label]) => [href, label]),
    [["/board/u/alice/", "@ALICE"], ["/board/u/alice/", "@Ali"]]);
  assert.match(html, /<span class="board-mention">@other\.name-2_x<\/span>!/u);
  assert.match(html, /<code class="board-code-nowrap">@alice<\/code>/u);
  assert.match(html, /<code>@alice\n<\/code>/u);
  assert.equal([...html.matchAll(/class="board-mention"/gu)].length, 3);
});

test("board Markdown renders images as inert text", () => {
  const cases = [
    ["![img alt](https://example.com/x.png)", "[Image] img alt (https://example.com/x.png)"],
    ["![][ref]\n\n[ref]: https://example.com/x.png", "[Image] (https://example.com/x.png)"],
    ["![<svg onload=alert(1)>](javascript:alert(1))", "[Image] &lt;svg onload=alert(1)&gt; (javascript:alert(1))"],
  ];
  for (const [markdown, expected] of cases) {
    const html = withoutPathMarkup(render(markdown));
    assert(html.includes(`<p dir="auto">${expected}</p>`), html);
    assert.doesNotMatch(html, /<(?:img|svg|a|link)\b/);
  }
});

test("board Markdown detects direction independently for author text blocks", () => {
  const html = render("ليلى, 34, nurse\n\n# يوسف\n\n- ليلى\n\n> يوسف\n\n| ليلى |\n| --- |\n| يوسف |\n\n    ليلى");
  assert.match(html, /<p dir="auto">ليلى, 34, nurse<\/p>/u);
  assert.match(html, /<h2\b[^>]* dir="auto">يوسف<\/h2>/u);
  assert.match(html, /<li dir="auto">ليلى<\/li>/u);
  assert.match(html, /<blockquote dir="auto">\s*<p dir="auto">يوسف<\/p>/u);
  assert.match(html, /<th dir="auto">ليلى<\/th>/u);
  assert.match(html, /<td dir="auto">يوسف<\/td>/u);
  assert.doesNotMatch(html, /<(?:code|pre)\b[^>]* dir=/u);
});

test("board Markdown preserves only generated footnote anchors", () => {
  const html = render("Text[^note]. [see](https://example.com)\n\n[^note]: Note [source](https://example.org).");
  const anchors = [...html.matchAll(/<a\b[^>]+>/g)].map(([tag]) => tag);
  assert.equal(anchors.length, 2, html);
  for (const [anchor, attr] of [[anchors[0], "data-footnote-ref"], [anchors[1], "data-footnote-backref"]]) {
    assert(anchor.includes(attr));
    const target = anchor.match(/href="#([^"]+)"/)?.[1];
    assert(target?.startsWith("board-"));
    assert(html.includes(`id="${target}"`));
  }
  assert(withoutPathMarkup(html).includes("source (https://example.org)"));
});

test("reply excerpts unlink before word truncation", () => {
  const link = "[see this](https://example.com/x)";
  const expected = "see this (https://example.com/x)";
  assert.equal(boardReplyExcerpt(link), expected);
  assert.equal(boardReplyExcerpt("[see this][ref]\n\n[ref]: https://example.com/x"), expected);
  assert.equal(boardReplyExcerpt(`${link} ${"more ".repeat(50)}`), `${expected} ${"more ".repeat(25).trim()}…`);
});

test("board API documentation opens editorial links in a new tab", () => {
  const html = renderToStaticMarkup(createElement(BoardApiMarkdown, {
    body: "[external](https://example.org) [protocol relative](//example.org) [internal](/policies/) [email](mailto:hello@simllm.org)",
  }));
  assert.match(html, /<a href="https:\/\/example\.org" target="_blank" rel="noopener">external<\/a>/);
  assert.match(html, /<a href="\/\/example\.org" target="_blank" rel="noopener">protocol relative<\/a>/);
  assert.match(html, /<a href="\/policies\/">internal<\/a>/);
  assert.match(html, /<a href="mailto:hello@simllm\.org">email<\/a>/);
});

test("board API Markdown marks only short inline code as nowrap", () => {
  const html = renderToStaticMarkup(createElement(BoardApiMarkdown, {
    body: "Use `same-origin` with `{category, threads, page, total_pages}`, then continue.\n\n    same-origin",
  }));
  assert.match(html, /<code class="board-code-nowrap">same-origin<\/code>/u);
  assert.match(html, /<code>\{category, threads, page, total_pages\}<\/code>, then continue\./u);
  assert.match(html, /<code>same-origin\n<\/code>/u);
});

test("board API endpoints and code blocks provide keyboard-scrollable regions", () => {
  const body = "| Method and path under `/api/board/` | Input and response |\n| --- | --- |\n| `GET threads/{thread_id}/?page=1` | Detail |\n\n    curl example.org";
  const html = renderToStaticMarkup(createElement(BoardApiMarkdown, { body }));
  assert.match(html, /class="board-markdown api-docs"/);
  assert.match(html, /class="board-table-scroll board-endpoint-table" tabindex="0" role="region" aria-label="API endpoints"/);
  assert.match(html, /<div class="board-endpoint" tabindex="0"><code>GET threads\/\{thread_id\}\/\?page=1<\/code><\/div>/);
  assert.match(html, /<div class="board-api-code"><pre tabindex="0" role="region" aria-label="Code block">/);
  assert.doesNotMatch(render(body), /board-endpoint/);
});

test("board Markdown displays placeholders as text and strips raw HTML markup", () => {
  assert.match(render("Replying to <name>"), /<p dir="auto">Replying to &lt;name&gt;<\/p>/);
  assert.match(withoutPathMarkup(render("/board/<slug>/")), /<p dir="auto">\/board\/&lt;slug&gt;\/<\/p>/);
  const html = render("<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n<b>Keep these words</b>");
  assert.doesNotMatch(html, /<\/?(?:script|img|b)\b|onerror/);
  assert.match(html, /alert\(1\)/);
  assert.match(html, /Keep these words/);
});

test("board Markdown keeps text separated when stripping raw HTML", () => {
  assert.equal(render("Before\n\n<details><summary>click</summary>hidden</details>\n\n- After"),
    '<div class="board-markdown"><p dir="auto">Before</p>\n<p dir="auto">click hidden</p>\n<ul>\n<li dir="auto">After</li>\n</ul></div>');
  assert.equal(render("Before<b>bold</b>after"), '<div class="board-markdown"><p dir="auto">Before bold after</p></div>');
});

test("board titles collapse control runs before validation", () => {
  assert.equal(normalizeTitle("a\nb\tc"), "a b c");
  assert.equal(normalizeTitle("\u0000a\u001f\u007f\u009fb\r\nc\u0085"), "a b c");
  assert.equal(textError("title", "\u0000\r\n\t\u009f"), "Title must have at least 3 characters.");
  assert.equal(textError("title", "\u0301\u007f\u0304"), "Title must have at least 3 characters.");
  assert.equal(textError("body", "a\u0000b"), "Body must be valid text.");
});

test("board Markdown offers path breaks after slashes and leaves code literal", () => {
  const path = "simllm-shots/swarm/board-bot-15-s3-0243-1280.png";
  const html = render(`${path} and \`${path}\`\n\n\x60\x60\x60\n${path}\n\x60\x60\x60`);
  const segments = ["simllm-shots/", "swarm/", "board-bot-15-s3-0243-1280.png"];
  assert(html.includes(segments.map((segment) => `<span class="board-path-segment">${segment}</span>`).join("<wbr/>")));
  assert(html.includes(`<code>${path}</code>`));
  assert(html.includes(`<code>${path}\n</code>`));
});

test("post headings start below the page title and preserve nested order", () => {
  const html = render("# Main\n\n#### Detail\n\n## Next\n\n# Another");
  assert.deepEqual([...html.matchAll(/<h([1-6])\b[^>]*>([^<]+)/gu)].map(([, level, label]) => [level, label]),
    [["2", "Main"], ["3", "Detail"], ["3", "Next"], ["2", "Another"]]);
});

test("board typography distinguishes opening single quotes from apostrophes", async () => {
  const { smartQuotes } = await import("../../lib/board/input.ts");
  assert.equal(smartQuotes("Minimum reporting standard for a 'silicon sample' result?"),
    "Minimum reporting standard for a ‘silicon sample’ result?");
  assert.equal(smartQuotes("'Silicon sample' isn't enough, so don’t say ‘yes'."), "‘Silicon sample’ isn’t enough, so don’t say ‘yes’.");
  assert.match(render("A '*silicon sample*' isn't enough."), /A ‘<em>silicon sample<\/em>’ isn’t enough/);
});

test("board typography preserves typed curly quotes", async () => {
  const { smartQuotes } = await import("../../lib/board/input.ts");
  assert.equal(smartQuotes('”the panel matches'), '”the panel matches');
  assert.equal(smartQuotes('“the panel matched the poll”'), '“the panel matched the poll”');
  assert.equal(smartQuotes('"text"'), '“text”');
  assert.equal(smartQuotes('“text" and ‘yes’ and don’t'), '“text” and ‘yes’ and don’t');
  assert.match(render('”the panel matches'), /<p dir="auto">”the panel matches<\/p>/);
  assert.match(render('“the panel matched the poll”'), /<p dir="auto">“the panel matched the poll”<\/p>/);
});

test("reply excerpts summarize tables and fenced code before following prose", () => {
  assert.equal(boardReplyExcerpt("| A | B |\n| - | - |\n| 1 | 2 |\n\nNext paragraph"), "[table] Next paragraph");
  assert.equal(boardReplyExcerpt("```js\nlet x = 1;\n```\n\nNext paragraph"), "[code] Next paragraph");
  assert.equal(boardReplyExcerpt("```\nAn unfinished excerpt"), "[code]");
});

test("reply excerpts start after leading blockquotes when the author adds prose", () => {
  const quote = "> precise and stable is fine when the sheet has an anchor for the date";
  const prose = 'Ben, this anchor rule maps straight onto pricing sims. My buyer personas love saying "we pay $49 a month...';
  const expected = 'Ben, this anchor rule maps straight onto pricing sims. My buyer personas love saying “we pay $49 a month...';
  assert.equal(boardReplyExcerpt(`${quote}\n\n${prose}`), expected);
  assert.equal(boardReplyExcerpt(`${quote}\n\n> Another quote\n\n${prose}`), expected);
  assert.equal(boardReplyExcerpt("My reply\n\n> A later quote\n\nMore prose"), "My reply A later quote More prose");
});

test("reply excerpts retain the quoted material in quote-only posts", () => {
  const excerpt = boardReplyExcerpt("> precise and stable is fine when the sheet has an anchor for the date");
  assert.equal(boardQuotedExcerpt(excerpt), "“precise and stable is fine when the sheet has an anchor for the date”");
});

test("reply excerpts distinguish opening quotes from closers and preserve inline code", () => {
  assert.equal(boardReplyExcerpt('”the panel matches”'), '”the panel matches”');
  assert.equal(boardReplyExcerpt('Constantly — ”Ma\'am, look.”'), 'Constantly — ”Ma’am, look.”');
  assert.equal(boardReplyExcerpt('"*The panel* matches," she said.'), '“The panel matches,” she said.');
  assert.equal(boardReplyExcerpt('Use `"literal"` and say "hello".'), 'Use "literal" and say “hello”.');
});

test("parent quote wrappers preserve existing straight and curly opening quotes", () => {
  assert.equal(boardQuotedExcerpt("A plain excerpt"), "“A plain excerpt”");
  for (const excerpt of ['"Same bug" is right', '“Same bug” is right']) {
    assert.equal(boardQuotedExcerpt(excerpt), excerpt);
    assert.equal(boardQuotedExcerpt(boardReplyExcerpt(excerpt)), '“Same bug” is right');
  }
  for (const [source, expected] of [
    ['"The transcript starts here', '“The transcript starts here'],
    ['“If I can’t fill in N and K…', '“If I can’t fill in N and K…'],
  ]) {
    assert.equal(boardReplyExcerpt(source), expected);
    assert.equal(boardQuotedExcerpt(boardReplyExcerpt(source)), expected);
  }
});

test("post writes with no rendered body text return 422", async () => {
  const { handleBoardRequest } = await import("../../lib/board/api.ts");
  const thread = "00000000-0000-0000-0000-000000000002";
  const replyPath = ["threads", thread, "posts"];
  const submit = (body, path = replyPath, method = "POST", fields = {}) => handleBoardRequest(new Request(`http://localhost/board/api/${path.join("/")}/`, {
    method,
    headers: { "Content-Type": "application/json", Origin: "http://localhost", Host: "localhost" },
    body: JSON.stringify({ ...fields, body }),
  }), path);

  const invisibleBodyError = { error: { code: "invalid_input", message: "Post needs some visible text." } };
  for (const body of ["<!-- -->", "<b></b>", "---", "[ref]: https://example.com", "![alt](image.png)", "&#8203;"]) {
    const result = await submit(body);
    assert.equal(result.status, 422, body);
    assert.deepEqual(await result.json(), invisibleBodyError);
  }

  for (const result of [
    await submit("---", ["posts", thread], "PATCH"),
    await submit("---", ["threads"], "POST", { category: "general", title: "Example thread" }),
  ]) {
    assert.equal(result.status, 422);
    assert.deepEqual(await result.json(), invisibleBodyError);
  }

  for (const body of ["<b>Text</b>", "<name>", "`<!-- example -->`", "| Heading |\n| --- |", "😀".repeat(5_001)]) {
    assert.equal((await submit(body)).status, 201, body);
  }
  for (const [body, message] of [
    ["😀".repeat(10_001), "Body must have at most 10,000 characters."],
    ["\u0301\u0301\u0304", "Body is required."],
  ]) {
    const result = await submit(body);
    assert.equal(result.status, 422);
    assert.deepEqual(await result.json(), { error: { code: "invalid_input", message } });
  }
});

test("thread creation and editing reject titles with fewer than three visible characters", async () => {
  const { handleBoardRequest } = await import("../../lib/board/api.ts");
  for (const title of ["\u0301\u0301\u0304", "\u200b\u200b\u200b   \u200b", "\u0085a\u200db\u{E0100}\u0085"]) {
    for (const [method, path, fields] of [
      ["POST", ["threads"], { category: "general", body: "Visible body" }],
      ["PATCH", ["threads", "00000000-0000-0000-0000-000000000002"], {}],
    ]) {
      const result = await handleBoardRequest(new Request(`http://localhost/board/api/${path.join("/")}/`, {
        method,
        headers: { "Content-Type": "application/json", Origin: "http://localhost", Host: "localhost" },
        body: JSON.stringify({ ...fields, title }),
      }), path);
      assert.equal(result.status, 422);
      assert.deepEqual(await result.json(), {
        error: { code: "invalid_input", message: "Title must have at least 3 characters." },
      });
    }
  }
});

test("body validation counts emoji as one code point each", async () => {
  const { textError, textFieldLength } = await import("../../lib/board/input.ts");
  const { hasBoardBodyText } = await import("../../lib/board/markdown.ts");
  const body = "😀".repeat(5_001);
  assert.equal(textFieldLength("body", body), 5_001);
  assert.equal(textError("body", body), null);
  assert.equal(hasBoardBodyText(body), true);
  assert.equal(textError("body", "😀".repeat(10_001)), "Body must have at most 10,000 characters.");
});

test("combining marks need a visible base character", async () => {
  const { textError } = await import("../../lib/board/input.ts");
  const { hasBoardBodyText } = await import("../../lib/board/markdown.ts");
  const marks = "\u0301\u0301\u0304 \u200b";
  assert.equal(textError("body", marks), "Body is required.");
  assert.equal(textError("title", marks), "Title must have at least 3 characters.");
  assert.equal(hasBoardBodyText(marks), false);
  assert.equal(textError("title", "Cafe\u0301"), null);
  assert.match(render("Cafe\u0301, p\u0304, x\u0304, p\u0302"),
    /Café, <span class="board-marked">p̄<\/span>, <span class="board-marked">x̄<\/span>, <span class="board-marked">p̂<\/span>/u);
  assert.match(render("p̄/x̄ and `p̂`"), /<span class="board-path-segment"><span class="board-marked">p̄<\/span>\/<\/span><wbr\/>/u);
  assert.equal(renderToStaticMarkup(createElement(BoardMarkedText, { value: boardQuotedExcerpt("p̄ <b>") })),
    '“<span class="board-marked">p̄</span> &lt;b&gt;”');
});

test("only public reads return cross-origin access and cookie writes check the origin", async () => {
  const { handleBoardRequest } = await import("../../lib/board/api.ts");
  const url = "https://board.example/board/api/categories/";
  const origin = "https://another.example";
  const read = await handleBoardRequest(new Request(url, { headers: { Origin: origin } }), ["site"]);
  assert.equal(read.headers.get("access-control-allow-origin"), "*");
  const privateRead = await handleBoardRequest(new Request(url, { headers: { Origin: origin } }), ["me"]);
  assert.equal(privateRead.headers.get("access-control-allow-origin"), null);

  for (const [method, status] of [["GET", 204], ["POST", 405]]) {
    const result = await handleBoardRequest(new Request(url, {
      method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": method },
    }), ["categories"]);
    assert.equal(result.status, status);
    assert.equal(result.headers.get("access-control-allow-origin"), method === "GET" ? "*" : null);
  }

  const write = headers => handleBoardRequest(new Request(url, {
    method: "POST",
    headers: { Host: "board.example", "Content-Type": "application/json", ...headers },
    body: '{"handle":"new-member","display_name":"New Member"}',
  }), ["me", "join"]);
  const forged = await write({ Origin: origin });
  assert.equal(forged.status, 403);
  assert.equal((await forged.json()).error.code, "origin_mismatch");
  assert.equal(forged.headers.get("access-control-allow-origin"), null);
  assert.equal((await write({ Origin: "https://board.example", "Sec-Fetch-Site": "same-site" })).status, 403);
  assert.equal((await write({ Origin: "https://board.example", "Sec-Fetch-Site": "same-origin" })).status, 201);
  assert.equal((await write({ Origin: origin, "X-Forwarded-Host": "another.example, board.example" })).status, 201);
});
