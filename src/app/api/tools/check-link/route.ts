import { handlePublicLinkCheckRequest } from "@/lib/tools/link-checker";

export async function POST(request: Request) {
  return handlePublicLinkCheckRequest(request);
}
