import { anonymousClient, siteUrl, type Site } from "./tenant";
import { BoardError, boardRpc, type Category, type ThreadPage } from "./server";
import { isUuid } from "./input";

type Feed = {
  total: number | null;
  threads: { id: string; title: string; last_post_at: string; body: string | null }[];
};

function publicRpc<T>(site: Site, name: string, args = {}) {
  return boardRpc<T>(anonymousClient(), site.id, name, args);
}

function feed(site: Site, limit: number, offset = 0, body = false) {
  return publicRpc<Feed>(site, "board_public_feed", { p_limit: limit, p_offset: offset, p_body: body });
}

const categories = (site: Site) => publicRpc<Category[]>(site, "board_categories_list");
const threadPath = (id: string) => `/t/${id}/`;
const textResponse = (body: BodyInit, type: string) => new Response(body, {
  headers: { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "public, max-age=0, s-maxage=60", Vary: "X-Forwarded-Host" },
});
const xml = (value: string) => value.replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
})[char]!);
const xmlResponse = (tag: string, items: string) => textResponse(
  `<?xml version="1.0" encoding="UTF-8"?>\n<${tag} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items}\n</${tag}>\n`,
  "application/xml",
);
const xmlItem = (tag: string, url: string, lastmod?: string) =>
  `<${tag}><loc>${xml(url)}</loc>${lastmod ? `<lastmod>${xml(lastmod)}</lastmod>` : ""}</${tag}>`;
const heading = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/[\\[\]]/g, "\\$&");

export async function sitemapIndex(site: Site) {
  const { total } = await feed(site, 0);
  const files = ["pages", ...Array.from({ length: Math.ceil((total ?? 0) / 5000) }, (_, index) => `threads-${index + 1}`)];
  return xmlResponse("sitemapindex", files.map(file => xmlItem("sitemap", siteUrl(site, `/sitemaps/${file}.xml`))).join("\n"));
}

export async function sitemapFile(site: Site, file: string) {
  if (file === "pages.xml") {
    const paths = ["/", ...(await categories(site)).map(category => `/${category.slug}/`)];
    return xmlResponse("urlset", paths.map(path => xmlItem("url", siteUrl(site, path))).join("\n"));
  }
  const index = /^threads-([1-9]\d{0,8})\.xml$/.exec(file);
  if (!index) return new Response("Sitemap not found.", { status: 404 });
  const { threads } = await feed(site, 5000, (Number(index[1]) - 1) * 5000);
  if (!threads.length) return new Response("Sitemap not found.", { status: 404 });
  return xmlResponse("urlset", threads.map(thread => xmlItem("url", siteUrl(site, threadPath(thread.id)), thread.last_post_at)).join("\n"));
}

export async function llms(site: Site, full: boolean) {
  const [list, { threads }] = await Promise.all([categories(site), feed(site, full ? 200 : 50, 0, full)]);
  const lines = [
    `# ${heading(site.branding.name || site.name)}`,
    site.llms_intro && `> ${site.llms_intro.replace(/\n/g, "\n> ")}`,
    "## API",
    `- [API documentation](${siteUrl(site, "/api/")})\n- [OpenAPI](${siteUrl(site, "/api/openapi.json")})`,
    "## Categories",
    list.map(category => `- [${heading(category.name)}](${siteUrl(site, `/${category.slug}/`)}): ${category.description}`).join("\n"),
    "## Recent threads",
    threads.map(thread => full
      ? `### [${heading(thread.title)}](${siteUrl(site, threadPath(thread.id))})\n\n${thread.body ?? ""}`
      : `- [${heading(thread.title)}](${siteUrl(site, threadPath(thread.id))})`).join(full ? "\n\n" : "\n"),
  ];
  return textResponse(lines.filter(Boolean).join("\n\n") + "\n", "text/plain");
}

export async function threadMarkdown(site: Site, id: string) {
  if (!isUuid(id)) throw new BoardError(404, "not_found", "Thread not found.");
  const read = (page: number) => publicRpc<ThreadPage>(site, "board_thread_read", { target: id, page });
  const first = await read(1);
  const intro = `# ${heading(first.thread.title)}\n\n${siteUrl(site, threadPath(id))}\n`;
  const postText = (result: ThreadPage) => result.posts
    .filter(post => !post.is_hidden && !post.deleted_at && post.body)
    .map(post => `\n## ${heading(post.author?.display_name ?? "Board member")} · ${post.created_at}\n\n${post.body}\n`).join("");
  const encoder = new TextEncoder();
  const lastPage = Math.min(first.total_pages, 10000);
  let page = 2;
  return textResponse(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(intro + postText(first)));
    },
    async pull(controller) {
      if (page <= lastPage) {
        controller.enqueue(encoder.encode(postText(await read(page++))));
      } else {
        controller.close();
      }
    },
  }), "text/markdown");
}
