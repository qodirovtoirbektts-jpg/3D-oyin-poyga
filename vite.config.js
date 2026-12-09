import { defineConfig, loadEnv } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Loads Supabase connection values from Vite env variables with fallback to config/services.cfg.
 */
function loadSupabaseConfig(mode) {
  const env = loadEnv(mode, __dirname, '');
  let url = env.VITE_SUPABASE_URL || env.SUPABASE_URL || '';
  let anonKey = env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || '';
  if (!url || !anonKey) {
    const cfgPath = path.resolve(__dirname, 'config/services.cfg');
    if (fs.existsSync(cfgPath)) {
      const raw = fs.readFileSync(cfgPath, 'utf8');
      const urlMatch = raw.match(/^url="([^"]*)"/m);
      const keyMatch = raw.match(/^anon_key="([^"]*)"/m);
      if (!url && urlMatch) url = urlMatch[1];
      if (!anonKey && keyMatch) anonKey = keyMatch[1];
    }
  }
  return { url, anonKey };
}

export default defineConfig(({ mode }) => {
  const svc = loadSupabaseConfig(mode);
  return {
    root: __dirname,
    base: './',
    define: {
      __SUPABASE_URL__: JSON.stringify(svc.url),
      __SUPABASE_ANON_KEY__: JSON.stringify(svc.anonKey),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2020',
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/three/examples') || id.includes('node_modules\\three\\examples')) {
              return 'three-postfx';
            }
            if (id.includes('node_modules/three') || id.includes('node_modules\\three')) {
              return 'three-vendor';
            }
          },
        },
      },
    },
  };
});
