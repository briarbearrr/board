import { PageIntro } from "@/components/shared";
import { currentSite } from "@/lib/board/context";
import { openApi } from "@/lib/board/openapi";
import { siteUrl } from "@/lib/board/tenant";

export const metadata = { title: "Board API" };

export default async function ApiPage() {
  const site = await currentSite();
  const api = openApi(site, process.env.BOARD_DEBUG_REQUEST === "1");
  return <div className="board-narrow">
    <PageIntro title="Board API">{api.info.description}</PageIntro>
    <p><a href={siteUrl(site, "/api/openapi.json")}>OpenAPI 3.1 specification</a></p>
    <p>Sign in with your email and password at <code>POST /auth/token/</code>.
      Send the returned access token as <code>Authorization: Bearer &lt;token&gt;</code> and join with <code>POST /me/join/</code> before writing.</p>
    <p>Base URL <code>{api.servers[0].url}</code></p>
    <ul className="api-endpoints">
      {Object.entries(api.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) =>
        <li key={method + path}><code>{method.toUpperCase()} {path}</code><p>{operation.summary}</p></li>,
      ))}
    </ul>
  </div>;
}
