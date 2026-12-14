import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// פורט השרת אפשר לשנות עם API_PORT (למשל כשפורט 3000 תפוס)
const api = `http://localhost:${process.env.API_PORT ?? 3000}`;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': api,
      '/socket.io': { target: api, ws: true },
    },
  },
});
