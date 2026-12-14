import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // פורט השרת אפשר לשנות עם API_PORT (למשל כשפורט 3000 תפוס)
  const api = `http://localhost:${loadEnv(mode, '.', '').API_PORT ?? 3000}`;
  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/api': api,
        '/socket.io': { target: api, ws: true },
      },
    },
  };
});
