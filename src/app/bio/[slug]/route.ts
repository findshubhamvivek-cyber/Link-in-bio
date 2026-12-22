import { renderBioResponseForSlug } from "@/lib/renderer/serve-bio";

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  return renderBioResponseForSlug(slug);
}
