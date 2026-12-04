/**
 * Obsqura Admin Panel Configuration
 * After deploying your Cloudflare Worker, replace WORKER_URL below
 * with your actual *.workers.dev URL (without a trailing slash).
 */
window.OBSQURA_ADMIN_CONFIG = {
  WORKER_URL: "https://obsqura-admin-worker.YOUR-SUBDOMAIN.workers.dev",
  SITE_BASEURL: "/Obsqura",
  DEFAULT_AUTHOR: "ayushjha",
  DEFAULT_CATEGORIES: ["Tutorials", "Industry Insights"],
  TIMEZONE_OFFSET: "+0530",
  TIMEZONE_LABEL: "IST (Asia/Kolkata, +0530)",
};
