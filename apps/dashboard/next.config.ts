import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  env: {
    DEMO_CHANNEL_ENABLED: process.env.DEMO_CHANNEL_ENABLED ?? "false",
  },
  compiler: {
    styledComponents: true,
  },
  transpilePackages: ["@rf-intelligence/ui"],
  serverExternalPackages: [
    "@aws-sdk/client-s3",
    "@aws-sdk/s3-request-presigner",
    "@prisma/client",
    "@rf-intelligence/db",
    "ably",
    "bcryptjs",
    "inngest",
  ],
  async redirects() {
    return [
      {
        source: "/documents",
        destination: "/reports?tab=documents",
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none';" },
          {
            key: "Content-Security-Policy-Report-Only",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-eval' 'unsafe-inline'",
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
              "font-src 'self' https://fonts.gstatic.com data:",
              "img-src 'self' data: blob: https://lookaside.fbsbx.com https://*.fbcdn.net https://*.amazonaws.com",
              "connect-src 'self' https://*.ably.io https://*.ably-realtime.com wss://*.ably.io wss://*.ably-realtime.com https://api.inngest.com https://api.razorpay.com https://api.deepseek.com https://*.amazonaws.com",
              "frame-ancestors 'none'",
              "base-uri 'self'",
              "form-action 'self'",
            ].join("; "),
          },
        ],
      },
    ];
  },
};

export default nextConfig;
