import { currentSite } from "@/lib/board/context";
import { threadMarkdown } from "@/lib/board/discovery";
import { BoardError } from "@/lib/board/server";

export async function GET(_request: Request, { params }: { params: Promise<{ threadId: string }> }) {
  try {
    return await threadMarkdown(await currentSite(), (await params).threadId);
  } catch (error) {
    if (error instanceof BoardError) return new Response(error.message, { status: error.status });
    throw error;
  }
}
