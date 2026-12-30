import { handlePublicUsernameCheckRequest } from "@/lib/tools/username-checker";

export async function POST(request: Request) {
  return handlePublicUsernameCheckRequest(request);
}
