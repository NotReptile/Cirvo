import { defineConfig, loadEnv } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "VITE_");
  const apiTarget = env.VITE_API_PROXY_TARGET ?? "http://127.0.0.1:8080";
  const wsTarget = env.VITE_REALTIME_PROXY_TARGET ?? "ws://127.0.0.1:8090";

  return {
    resolve: {
      alias: {
        "@cirvo-flags": fileURLToPath(new URL("flags/4x3", import.meta.resolve("flag-icons/package.json"))),
      },
    },
    server: {
      host: "127.0.0.1",
      port: 1420,
      strictPort: true,
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true
        },
        "/ws": {
          target: wsTarget,
          ws: true,
          changeOrigin: true
        }
      }
    },
    // Expose build target metadata only. Updater signing variables stay in the native build.
    envPrefix: ["VITE_", "TAURI_ENV_"]
  };
});
