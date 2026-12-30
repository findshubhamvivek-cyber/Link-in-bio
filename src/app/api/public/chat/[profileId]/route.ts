import { handlePublicVisitorChat } from "@/lib/ai/visitor-chat";

export async function POST(
  request: Request,
  context: { params: Promise<{ profileId: string }> }
) {
  const { profileId } = await context.params;
  return handlePublicVisitorChat(request, profileId);
}
