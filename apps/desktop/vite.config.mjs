import react from "@vitejs/plugin-react";

export default {
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1425,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4242",
        changeOrigin: true,
      },
    },
  },
  build: {
    target: "es2022",
  },
};
