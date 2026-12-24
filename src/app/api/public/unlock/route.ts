import { handlePublicGateUnlock } from "@/lib/gates/unlock";

export async function POST(request: Request) {
  return handlePublicGateUnlock(request);
}
