import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    cache: true,
  },
  test: {
    include: ["packages/**/*.test.ts", "examples/**/*.test.ts"],
  },
  staged: {
    "*": "vp check --fix",
  },
  lint: {
    ignorePatterns: ["**/routeTree.gen.ts"],
    plugins: ["typescript"],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    overrides: [
      {
        files: ["**/*.test.ts", "**/*.spec.ts"],
        plugins: ["vitest"],
      },
    ],
  },
  fmt: {
    ignorePatterns: ["**/routeTree.gen.ts"],
  },
});
