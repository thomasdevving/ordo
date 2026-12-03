import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  plugins: [react()],
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        main: page("./index.html"),
        widget: page("./widget.html"),
      },
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) return "vendor";
          if (!/[\\/]src[\\/](main|widget)\.tsx$/.test(id) && !id.endsWith(".html")) return "shared";
        },
      },
    },
  },
  optimizeDeps: {
    esbuildOptions: { target: "es2022" },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
