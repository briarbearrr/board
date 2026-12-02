import { handleBoardRequest } from "@/lib/board/api";

type Context = { params: Promise<{ path?: string[] }> };

async function handle(request: Request, { params }: Context) {
  return handleBoardRequest(request, (await params).path ?? []);
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE, handle as OPTIONS };
