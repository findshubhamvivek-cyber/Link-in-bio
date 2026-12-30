import { renderProspectPreviewResponse } from "@/lib/renderer/serve-preview";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> }
) {
  const { token } = await context.params;
  return renderProspectPreviewResponse(token, { request });
}
