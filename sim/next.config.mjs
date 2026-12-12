/** Static export served by miami_ready/server.py at /sim/ (no Node server needed at demo time).
 *  The pages call /api/... and load models from /escena/... on the same origin; server.py serves both.
 *  For `npm run dev`, those requests are proxied to the Miami Ready server on :8787. */
const dev = process.env.NODE_ENV === "development";
const nextConfig = {
  output: dev ? undefined : "export",
  basePath: "/sim",
  trailingSlash: true,
  reactStrictMode: true,
  images: { unoptimized: true },
  ...(dev && {
    async rewrites() {
      const api = process.env.MIAMI_READY_URL ?? "http://127.0.0.1:8787";
      return { beforeFiles: [
        { source: "/api/:path*", destination: `${api}/api/:path*`, basePath: false },
        { source: "/escena/:path*", destination: `${api}/escena/:path*`, basePath: false },
        ...["/voz", "/web/:path*", "/airport", "/alerts", "/ask"].map((source) =>
          ({ source, destination: `${api}${source}`, basePath: false })),
      ] };
    },
  }),
};
export default nextConfig;
