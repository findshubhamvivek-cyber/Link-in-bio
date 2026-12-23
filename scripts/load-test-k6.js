import http from "k6/http";
import { check } from "k6";

/**
 * Linklease Phase 4 Launch Load Test (Plan v3 §6.6 & Phase 4 roadmap)
 * Target mix:
 * - 50 public bio renders/s (uncached origin stress or edge hit check)
 * - 300 analytics beacons/s (/_e -> Redis queue)
 * - 20 authenticated Studio API reads/s (or health/pricing fallback when cookie unset)
 *
 * Usage:
 *   BASE_URL=http://localhost:3000 TEST_SLUG=demo TEST_PROFILE_ID=<uuid> k6 run scripts/load-test-k6.js
 */

const BASE_URL = (__ENV.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const TEST_SLUG = __ENV.TEST_SLUG || "";
const TEST_PROFILE_ID = __ENV.TEST_PROFILE_ID || "00000000-0000-4000-8000-000000000001";
const TEST_SESSION_COOKIE = __ENV.TEST_SESSION_COOKIE || "";
const DURATION = __ENV.DURATION || "30s";

export const options = {
  scenarios: {
    public_bio_renders: {
      executor: "constant-arrival-rate",
      rate: Number(__ENV.BIO_RPS || 50),
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: 25,
      maxVUs: 100,
      exec: "publicBioRender",
    },
    analytics_beacons: {
      executor: "constant-arrival-rate",
      rate: Number(__ENV.BEACON_RPS || 300),
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: 60,
      maxVUs: 250,
      exec: "analyticsBeacon",
    },
    studio_api_traffic: {
      executor: "constant-arrival-rate",
      rate: Number(__ENV.STUDIO_RPS || 20),
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: 15,
      maxVUs: 50,
      exec: "studioTraffic",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{scenario:public_bio_renders}": ["p(95)<300"],
    "http_req_duration{scenario:analytics_beacons}": ["p(95)<150"],
    "http_req_duration{scenario:studio_api_traffic}": ["p(95)<300"],
  },
};

export function publicBioRender() {
  const path = TEST_SLUG ? `/${encodeURIComponent(TEST_SLUG)}` : "/pricing";
  const res = http.get(`${BASE_URL}${path}`, {
    headers: { Accept: "text/html" },
  });
  check(res, {
    "public page returns 200": (r) => r.status === 200,
  });
}

export function analyticsBeacon() {
  const ipOctet = Math.floor(Math.random() * 250) + 1;
  const payload = JSON.stringify({
    p: TEST_PROFILE_ID,
    t: "v",
    m: "F",
    r: "",
  });
  const res = http.post(`${BASE_URL}/_e`, payload, {
    headers: {
      "Content-Type": "application/json",
      "User-Agent": `Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 LoadTest/${__VU}`,
      "X-Forwarded-For": `198.51.100.${ipOctet}`,
    },
  });
  check(res, {
    "beacon returns 204": (r) => r.status === 204,
  });
}

export function studioTraffic() {
  if (TEST_SESSION_COOKIE) {
    const res = http.get(`${BASE_URL}/api/trpc/workspace.current`, {
      headers: {
        Cookie: TEST_SESSION_COOKIE,
      },
    });
    check(res, {
      "studio workspace.current returns 200": (r) => r.status === 200,
    });
    return;
  }

  const res = http.get(`${BASE_URL}/api/health`);
  check(res, {
    "health check returns 200": (r) => r.status === 200,
  });
}
