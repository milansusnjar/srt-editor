import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

export default defineConfig({
  base: "./",
  plugins: [preact()],
  test: {
    exclude: ["node_modules/**", "dist/**"],
  },
});
