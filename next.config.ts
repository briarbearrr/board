import type { NextConfig } from "next";

const config: NextConfig = {
  basePath: "/board",
  trailingSlash: true,
  // Preserve the request origin for internal rewrites on non-default listen addresses.
  skipMiddlewareUrlNormalize: true,
};

export default config;
