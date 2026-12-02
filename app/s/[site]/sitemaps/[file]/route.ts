import { currentSite } from "@/lib/board/context";
import { sitemapFile } from "@/lib/board/discovery";

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  return sitemapFile(await currentSite(), (await params).file);
}
