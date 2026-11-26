import type { NextConfig } from "next";

const BTECH_ORIGIN = "https://btech.com";

const nextConfig: NextConfig = {
  devIndicators: false,
  async rewrites() {
    return {
      beforeFiles: [
        {
          source:
            "/_next/static/media/:file(.*\\.(?:svg|png|webp|jpg|jpeg|gif|ico))",
          destination: `${BTECH_ORIGIN}/_next/static/media/:file`,
        },
      ],
      afterFiles: [
        {
          source: "/_btech/_next/:path*",
          destination: `${BTECH_ORIGIN}/_next/:path*`,
        },
        {
          source: "/assets/:path*",
          destination: `${BTECH_ORIGIN}/assets/:path*`,
        },
        {
          source: "/opengraph-image.png",
          destination: `${BTECH_ORIGIN}/opengraph-image.png`,
        },
        {
          source: "/api/surveys/:path*",
          destination: `${BTECH_ORIGIN}/api/surveys/:path*`,
        },
      ],
      fallback: [],
    };
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "X-Robots-Tag",
            value: "noindex, nofollow, noarchive",
          },
        ],
      },
      {
        source: "/page-automation.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
        ],
      },
      {
        source: "/embed-popup.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
        ],
      },
      {
        source: "/lk-logo.svg",
        headers: [
          {
            key: "Access-Control-Allow-Origin",
            value: "*",
          },
          {
            key: "Access-Control-Allow-Methods",
            value: "GET, OPTIONS",
          },
          {
            key: "Access-Control-Allow-Headers",
            value: "Content-Type",
          },
        ],
      },
      {
        source: "/lk-logo-dark.svg",
        headers: [
          {
            key: "Access-Control-Allow-Origin",
            value: "*",
          },
          {
            key: "Access-Control-Allow-Methods",
            value: "GET, OPTIONS",
          },
          {
            key: "Access-Control-Allow-Headers",
            value: "GET, OPTIONS",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
