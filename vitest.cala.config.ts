import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./", import.meta.url)) } },
  test: {
    include: [
      "tests/cala/unit/**/*.test.ts",
      "tests/cala/integration/**/*.test.ts",
    ],
    pool: "forks",
    // Vercel runs these tests inside the production build, where the real keys
    // exist. Tests never see them: they mock what they need.
    env: Object.fromEntries(
      [
        "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY",
        "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DIRECT_URL", "DATA_BACKEND", "CRON_SECRET",
        "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT", "RESEND_API_KEY", "RESEND_WEBHOOK_SECRET",
        "CALA_SITE_URL", "CALA_EMAIL_FROM", "CALA_GUEST_EMAIL_FROM", "CALA_GUEST_REPLY_TO", "CALA_INBOUND_DOMAIN", "CALA_SECRET_KEY",
        "CLOUDINARY_URL", "CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET",
        "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "EMAIL_FROM", "ADMIN_EMAIL",
      ].map((name) => [name, ""]),
    ),
    fileParallelism: false,
  },
});
