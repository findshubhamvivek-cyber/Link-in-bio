import { handleDynamicQrRedirect } from "@/lib/qr/generator";

export async function GET(
  request: Request,
  context: { params: Promise<{ code: string }> }
) {
  const { code } = await context.params;
  return handleDynamicQrRedirect(request, code);
}
