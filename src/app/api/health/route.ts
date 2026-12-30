import { NextResponse } from "next/server";
import { evaluateReadinessProbe } from "@/lib/health/probes";

export async function GET() {
  const result = await evaluateReadinessProbe();
  return NextResponse.json(result.body, {
    status: result.httpStatus,
    headers: { "Cache-Control": "private, no-store" },
  });
}
