import { handleShortLinkRedirect } from "@/lib/shortlinks/service";

export async function GET(
  request: Request,
  context: { params: Promise<{ code: string }> }
) {
  const { code } = await context.params;
  return handleShortLinkRedirect(request, code, { domainId: null });
}
