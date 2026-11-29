import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // CALA, copied from its own repository: the same exceptions it uses there.
    // Casa Amapa's own code keeps every rule.
    files: ['cala/**', 'lib/cala/**', 'app/(panel)/**', 'app/api/cala/**', 'app/api/cron/ical/**', 'app/api/cron/guest-mail/**', 'tests/cala/**', 'tests/fixtures/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'react-hooks/set-state-in-effect': 'off',
      '@next/next/no-img-element': 'off',
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "public/admin/sw.js",
  ]),
]);

export default eslintConfig;
