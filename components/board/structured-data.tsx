import { siteUrl, type Site } from "@/lib/board/tenant";
import { profilePath } from "@/lib/handles";
import type { Category, Post, Thread } from "@/lib/board/server";

function StructuredData({ data }: { data: object }) {
  const json = JSON.stringify({ "@context": "https://schema.org", ...data }).replace(/</g, "\\u003c");
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}

function person(site: Site, author: Post["author"]) {
  if (!author) return { "@type": "Person", name: "Board member" };
  return { "@type": "Person", name: author.display_name, url: siteUrl(site, profilePath(author.handle)) };
}

function breadcrumbs(site: Site, items: { name: string; path: string }[]) {
  return {
    "@type": "BreadcrumbList",
    itemListElement: [{ name: site.branding.name || site.name, path: "/" }, ...items].map(({ name, path }, index) => ({
      "@type": "ListItem", position: index + 1, name, item: siteUrl(site, path),
    })),
  };
}

function interaction(type: "CommentAction" | "LikeAction", count: number) {
  return { "@type": "InteractionCounter", interactionType: `https://schema.org/${type}`, userInteractionCount: count };
}

export function ThreadStructuredData({ site, thread, opener, posts }: {
  site: Site; thread: Thread; opener?: Post; posts: Post[];
}) {
  if (thread.is_hidden || thread.deleted_at) return null;
  const path = `/t/${thread.id}/`;
  const url = siteUrl(site, path);
  const navigation = breadcrumbs(site, [{ name: thread.category_name, path: `/${thread.category}/` }, { name: thread.title, path }]);
  if (!opener?.body || opener.is_hidden || opener.deleted_at) return <StructuredData data={navigation} />;

  const edited = [thread.edited_at, opener.edited_at].filter(Boolean).sort().at(-1) || thread.created_at;
  return <StructuredData data={{ "@graph": [{
    "@type": "DiscussionForumPosting",
    headline: thread.title,
    text: opener.body,
    author: person(site, opener.author),
    datePublished: thread.created_at,
    dateModified: edited,
    url,
    interactionStatistic: [interaction("CommentAction", thread.reply_count), interaction("LikeAction", opener.upvotes)],
    comment: posts.filter(post => !post.is_first && !post.is_hidden && !post.deleted_at && post.body).map(post => ({
      "@type": "Comment",
      text: post.body,
      author: person(site, post.author),
      datePublished: post.created_at,
      dateModified: post.edited_at || post.created_at,
      url: `${url}?post=${post.id}#post-${post.id}`,
      interactionStatistic: interaction("LikeAction", post.upvotes),
    })),
  }, navigation] }} />;
}

export function CategoryStructuredData({ site, category, threads }: { site: Site; category: Category; threads: Thread[] }) {
  const path = `/${category.slug}/`;
  return <StructuredData data={{
    "@type": "CollectionPage",
    name: category.name,
    description: category.description,
    url: siteUrl(site, path),
    breadcrumb: breadcrumbs(site, [{ name: category.name, path }]),
    mainEntity: {
      "@type": "ItemList",
      itemListElement: threads.filter(thread => !thread.is_hidden && !thread.deleted_at).map((thread, index) => ({
        "@type": "ListItem", position: index + 1, name: thread.title, url: siteUrl(site, `/t/${thread.id}/`),
      })),
    },
  }} />;
}
