const nextConfig = {
  reactStrictMode: true,
  // A non-secret build bit. Previews stay disabled even if a runtime variable is mis-scoped.
  env: {
    // The fictional practice route exists only on this project's PR previews.
    REVIEW_PRACTICE_BUILD: process.env.CONTEXT === "deploy-preview" &&
      process.env.SITE_NAME === "cozy-licorice-364ca4" ? "1" : "0",
    REVIEW_PRODUCTION_BUILD: process.env.CONTEXT === "production" &&
      process.env.SITE_NAME === "cozy-licorice-364ca4" ? "1" : "0",
  },
  output: "standalone",
  async headers() {
    const headers = [
      { key: "Cache-Control", value: "private, no-store, max-age=0" },
      { key: "Netlify-CDN-Cache-Control", value: "no-store" },
      { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
    ];
    return [
      { source: "/review", headers: [...headers, {
        key: "Content-Security-Policy",
        value: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
      }] },
      { source: "/api/review/:path*", headers },
    ];
  },
};

module.exports = nextConfig;
