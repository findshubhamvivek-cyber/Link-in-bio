import type { MetadataRoute } from "next";
import { getEnv } from "@/config/env";

export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  const env = getEnv();
  const baseUrl = env.PUBLIC_URL.replace(/\/$/, "");

  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/api/",
          "/dashboard",
          "/admin",
          "/claim",
          "/p/",
          "/login",
          "/signup",
          "/custom-host",
        ],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
