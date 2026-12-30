import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** בפיתוח: /client פותח את אזור הלקוח, כמו שהשרת עושה בייצור */
const clientPage: Plugin = {
  name: 'client-page',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      const r = req as unknown as { url?: string };
      r.url = r.url?.replace(/^\/client\/?(?=\?|$)/, '/client.html');
      next();
    });
  },
};

export default defineConfig(({ mode }) => {
  // פורט השרת אפשר לשנות עם API_PORT (למשל כשפורט 3000 תפוס)
  const api = `http://localhost:${loadEnv(mode, '.', '').API_PORT ?? 3000}`;
  return {
    plugins: [react(), clientPage],
    build: { rolldownOptions: { input: ['index.html', 'client.html'] } },
    server: {
      port: 5173,
      proxy: {
        '/api': api,
        '/socket.io': { target: api, ws: true },
      },
    },
  };
});
