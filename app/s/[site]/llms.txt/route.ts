import { currentSite } from "@/lib/board/context";
import { llms } from "@/lib/board/discovery";

export async function GET() {
  return llms(await currentSite(), false);
}
