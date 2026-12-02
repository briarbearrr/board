import { currentSite } from "@/lib/board/context";
import { sitemapIndex } from "@/lib/board/discovery";

export async function GET() {
  return sitemapIndex(await currentSite());
}
