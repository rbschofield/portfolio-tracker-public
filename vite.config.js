import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Ensures `data/transactions.json` at the repo root is served cleanly at
 * `/data/transactions.json` during dev/preview and copied into
 * `dist/data/transactions.json` during production builds.
 */
function serveAndCopyTransactions() {
  const sourceFile = path.resolve(process.cwd(), 'data/transactions.json');

  const serveTransactionsMiddleware = (req, res, next) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/data/transactions.json') {
      if (!fs.existsSync(sourceFile)) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'data/transactions.json not found' }));
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(fs.readFileSync(sourceFile, 'utf-8'));
      return;
    }
    next();
  };

  return {
    name: 'serve-and-copy-transactions',
    configureServer(server) {
      server.middlewares.use(serveTransactionsMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveTransactionsMiddleware);
    },
    writeBundle(options) {
      if (!fs.existsSync(sourceFile)) return;
      const outDir = options.dir ? path.resolve(options.dir) : path.resolve(process.cwd(), 'dist');
      const targetDir = path.join(outDir, 'data');
      fs.mkdirSync(targetDir, { recursive: true });
      fs.copyFileSync(sourceFile, path.join(targetDir, 'transactions.json'));
    },
  };
}

export default defineConfig({
  plugins: [serveAndCopyTransactions()],
  server: {
    host: true,
    port: 5173,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
