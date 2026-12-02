import type { NextConfig } from "next";

const origin = "https://board-deployment.vercel.app";

const config: NextConfig = {
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/board", destination: `${origin}/board/` },
        { source: "/board/:path*", destination: `${origin}/board/:path*` },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default config;
