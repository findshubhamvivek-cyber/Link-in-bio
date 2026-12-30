import { handlePublicQrToolRequest } from "@/lib/tools/qr-tool";

export async function POST(request: Request) {
  return handlePublicQrToolRequest(request);
}
