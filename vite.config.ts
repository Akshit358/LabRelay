import { existsSync, readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const size = "public-demo/pg/size.json";
export default defineConfig(({ mode }) => {
  const demo = mode === "demo"; // the whole back end inside the page, for a private preview
  return {
    base: demo ? "./" : "/",
    publicDir: demo ? "public-demo" : false,
    plugins: [react()],
    define: { __DEMO__: JSON.stringify(demo), __PG_BYTES__: demo && existsSync(size) ? readFileSync(size, "utf8") : "1" },
    server: { proxy: { "/api": "http://localhost:8787" } },
    build: { target: "es2023" },
  };
});
