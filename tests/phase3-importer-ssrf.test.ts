import "dotenv/config";
import { describe, expect, it } from "vitest";
import {
  assertPublicUrlAndResolve,
  importProfileFromUrl,
  isPrivateOrReservedIp,
  type DnsLookupFn,
} from "@/lib/growth/importer";

const PUBLIC_DNS: DnsLookupFn = async () => [{ address: "93.184.216.34", family: 4 }];

describe("Phase 3: SSRF-Hardened Importer", () => {
  it("blocks private IPs, DNS rebinding to private IPs, blocked Instagram hosts, unsafe redirects, robots.txt disallow, and oversized bodies", async () => {
    // 1. Direct IPv4 and IPv6 private/reserved checks
    for (const ip of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.4.2",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "fc00::1",
      "fe80::1",
    ]) {
      expect(isPrivateOrReservedIp(ip)).toBe(true);
    }
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);

    // 2. Host resolving to private IP via DNS is rejected
    await expect(
      assertPublicUrlAndResolve("https://rebind.example.test/page", async () => [
        { address: "169.254.169.254", family: 4 },
      ])
    ).rejects.toThrow(/private or reserved/i);

    // 3. Instagram is never scraped
    await expect(
      assertPublicUrlAndResolve("https://www.instagram.com/somecreator", PUBLIC_DNS)
    ).rejects.toThrow(/disabled by platform policy/i);

    // 4. Redirect bouncing from public host into cloud metadata IP is rejected
    await expect(
      importProfileFromUrl("https://public.example.test/start", {
        dnsLookup: PUBLIC_DNS,
        skipRobotsCache: true,
        fetcher: async (url) => {
          if (String(url).endsWith("/robots.txt")) {
            return new Response("", { status: 404 });
          }
          return new Response(null, {
            status: 302,
            headers: { Location: "http://169.254.169.254/latest/meta-data/" },
          });
        },
      })
    ).rejects.toThrow(/private or reserved/i);

    // 5. Respects robots.txt Disallow
    await expect(
      importProfileFromUrl("https://respectful.example.test/private-profile", {
        dnsLookup: PUBLIC_DNS,
        skipRobotsCache: true,
        fetcher: async (url) => {
          if (String(url).endsWith("/robots.txt")) {
            return new Response("User-agent: *\nDisallow: /private-profile\n", {
              status: 200,
            });
          }
          return new Response("<html><title>Should not fetch</title></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        },
      })
    ).rejects.toThrow(/robots\.txt/i);

    // 6. Rejects oversized streamed body even without Content-Length header
    await expect(
      importProfileFromUrl("https://huge.example.test/page", {
        dnsLookup: PUBLIC_DNS,
        skipRobotsCache: true,
        maxBytes: 1024,
        fetcher: async (url) => {
          if (String(url).endsWith("/robots.txt")) {
            return new Response("", { status: 404 });
          }
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(700));
              controller.enqueue(new Uint8Array(700));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        },
      })
    ).rejects.toThrow(/import limit/i);
  });

  it("extracts structured profile links and socials from Linktree __NEXT_DATA__ and generic websites", async () => {
    const linktreeHtml = `<!doctype html><html><body>
      <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: {
          pageProps: {
            account: {
              username: "arjun_design",
              pageTitle: "Arjun Design",
              description: "Product design notes & kits",
              links: [
                { title: "UI System", url: "https://shop.example.org/ui-system" },
                { title: "Newsletter", url: "https://notes.example.org" },
              ],
              socialLinks: [
                { url: "https://github.com/arjundesign" },
                { url: "https://youtube.com/@arjundesign" },
              ],
            },
          },
        },
      })}</script>
    </body></html>`;

    const ltDraft = await importProfileFromUrl("https://linktr.ee/arjun_design", {
      dnsLookup: PUBLIC_DNS,
      skipRobotsCache: true,
      fetcher: async (url) =>
        String(url).endsWith("/robots.txt")
          ? new Response("", { status: 404 })
          : new Response(linktreeHtml, {
              status: 200,
              headers: { "Content-Type": "text/html" },
            }),
    });

    expect(ltDraft.sourceType).toBe("linktree");
    expect(ltDraft.displayName).toBe("Arjun Design");
    expect(ltDraft.links).toHaveLength(2);
    expect(ltDraft.socials.map((s) => s.platform)).toEqual(["github", "youtube"]);

    const websiteHtml = `<!doctype html><html><head>
      <title>Studio North</title>
      <meta name="description" content="Architecture & spatial research" />
    </head><body>
      <a href="https://studio.example.org/projects">Selected Projects</a>
      <a href="https://dribbble.com/studionorth">Dribbble</a>
      <a href="mailto:hello@studionorth.org">Email</a>
    </body></html>`;

    const siteDraft = await importProfileFromUrl("https://studionorth.example.org/", {
      dnsLookup: PUBLIC_DNS,
      skipRobotsCache: true,
      fetcher: async (url) =>
        String(url).endsWith("/robots.txt")
          ? new Response("", { status: 404 })
          : new Response(websiteHtml, {
              status: 200,
              headers: { "Content-Type": "text/html" },
            }),
    });

    expect(siteDraft.sourceType).toBe("website");
    expect(siteDraft.displayName).toBe("Studio North");
    expect(siteDraft.bio).toBe("Architecture & spatial research");
    expect(siteDraft.links).toEqual([
      { title: "Selected Projects", url: "https://studio.example.org/projects" },
    ]);
    expect(siteDraft.socials.map((s) => s.platform)).toEqual(["dribbble", "email"]);
  });
});
