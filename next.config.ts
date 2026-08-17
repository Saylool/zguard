import type { NextConfig } from "next";

// WebZjs uses multithreaded WebAssembly (SharedArrayBuffer), which browsers
// only enable in a cross-origin-isolated context. These headers are required.
const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
        ],
      },
    ];
  },
};

export default nextConfig;
