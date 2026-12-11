import { defineConfig } from "tsdown";

export default defineConfig({
  entry: "src/k.ts",
  dts: true,
  exports: true,
});
