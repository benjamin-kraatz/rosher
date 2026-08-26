import { defineConfig } from "vite-plus";

export default defineConfig({
  test: { include: ["tests/**/*.test.ts"], passWithNoTests: true },
  pack: { dts: { tsgo: true }, exports: true },
  lint: { options: { typeAware: true, typeCheck: true } },
  fmt: {},
});
