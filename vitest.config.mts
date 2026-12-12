import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["{lib,components}/**/__tests__/**/*.test.ts"],
  },
});
