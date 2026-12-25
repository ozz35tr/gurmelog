import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import {
  handleAdminDispatch,
  handleBackup,
  handleBootstrap,
  handleFavorites,
  handleImage,
  handleMigrate,
  handlePlacesDispatch,
  handleReviewLikes,
  handleReviewsDispatch,
  handleUpload,
  handleWishlist,
} from './server/apiHandlers.js';
import {
  handleAutofillPlace,
  handleResolveDispatch,
  handleResolveMapsLink,
  handleResolveSocialLink,
  handleReverseGeocode,
} from './server/externalResolvers.js';

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  app.all('/api/bootstrap', (req, res) => void handleBootstrap(req, res));
  app.get('/api/image', (req, res) => void handleImage(req, res));
  app.all('/api/upload', (req, res) => void handleUpload(req, res));
  app.all('/api/places', (req, res) => void handlePlacesDispatch(req, res));
  app.all('/api/reviews', (req, res) => void handleReviewsDispatch(req, res));
  app.all('/api/admin', (req, res) => void handleAdminDispatch(req, res));
  app.all('/api/favorites', (req, res) => void handleFavorites(req, res));
  app.all('/api/review-likes', (req, res) => void handleReviewLikes(req, res));
  app.all('/api/wishlist', (req, res) => void handleWishlist(req, res));
  app.all('/api/migrate', (req, res) => void handleMigrate(req, res));
  app.all('/api/backup', (req, res) => void handleBackup(req, res));

  app.all('/api/resolve', (req, res) => void handleResolveDispatch(req, res));
  app.get('/api/resolve-maps-link', (req, res) => void handleResolveMapsLink(req, res));
  app.get('/api/resolve-social-link', (req, res) => void handleResolveSocialLink(req, res));
  app.get('/api/reverse-geocode', (req, res) => void handleReverseGeocode(req, res));
  app.post('/api/autofill-place', (req, res) => void handleAutofillPlace(req, res));

  if (process.env.NODE_ENV !== 'production') {
    let resolvedVite: ViteDevServer | null = null;
    const vitePromise = createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    }).then((vite) => {
      resolvedVite = vite;
      return vite;
    });

    vitePromise.catch((err) => {
      console.error('Failed to initialize Vite dev server:', err);
      process.exit(1);
    });

    const getVite = () => (resolvedVite ? Promise.resolve(resolvedVite) : vitePromise);

    if (process.env.DISABLE_HMR === 'true') {
      app.get('/@vite/client', async (_req, res, next) => {
        try {
          const vite = await getVite();
          const result = await vite.transformRequest('/@vite/client');
          if (!result?.code) {
            next();
            return;
          }
          const patched = result.code
            .replace('await wsTransport.connect(handlers);', 'return;')
            .replace(
              'ws.send(JSON.stringify(data));',
              'if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(data));'
            );
          res.type('application/javascript').send(patched);
        } catch {
          next();
        }
      });
    }

    app.use(async (req, res, next) => {
      try {
        const vite = await getVite();
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(import.meta.dirname, 'dist');
    app.use('/assets', express.static(path.join(distDir, 'assets'), { maxAge: '1y', immutable: true }));
    app.use(
      express.static(distDir, {
        maxAge: '1h',
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (base === 'sw.js' || base === 'manifest.webmanifest' || base === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
