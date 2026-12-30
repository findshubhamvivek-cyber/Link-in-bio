import { NextResponse } from "next/server";
import { getLivenessSnapshot } from "@/lib/health/probes";

export async function GET() {
  return NextResponse.json(getLivenessSnapshot(), {
    status: 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}
