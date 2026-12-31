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
  handleSitemap,
  handleUpload,
  handleVisits,
  handleWishlist,
} from './server/apiHandlers.js';
import {
  handleAutofillPlace,
  handleResolveDispatch,
  handleResolveMapsLink,
  handleResolveSocialLink,
  handleReverseGeocode,
} from './server/externalResolvers.js';
import {
  applyResponseHeaders,
  buildNotFoundHtml,
  buildSecurityHeaders,
  isApiPath,
  isKnownSpaPath,
  isNoIndexPath,
  isSecureRequest,
  resolveCacheControlForPath,
  resolveCanonicalRedirect,
} from './server/responseHeaders.js';

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  app.use((req, res, next) => {
    const isProd = process.env.NODE_ENV === 'production';
    if (isProd) {
      const redirectUrl = resolveCanonicalRedirect(req);
      if (redirectUrl) {
        res.redirect(308, redirectUrl);
        return;
      }
    }

    const reqIsApi = isApiPath(req.path);
    const reqNoIndex = isNoIndexPath(req.path);
    applyResponseHeaders(
      res,
      buildSecurityHeaders({
        isApi: reqIsApi,
        noIndex: reqNoIndex,
        includeCsp: isProd,
        includeHsts: isProd && isSecureRequest(req),
      })
    );
    next();
  });

  app.get(['/site.webmanifest', '/manifest.json'], (_req, res) => {
    res.redirect(308, '/manifest.webmanifest');
  });

  app.get('/sitemap.xml', (req, res) => void handleSitemap(req, res));

  app.all('/api/bootstrap', (req, res) => void handleBootstrap(req, res));
  app.get('/api/image', (req, res) => void handleImage(req, res));
  app.all('/api/upload', (req, res) => void handleUpload(req, res));
  app.all('/api/places', (req, res) => void handlePlacesDispatch(req, res));
  app.all('/api/reviews', (req, res) => void handleReviewsDispatch(req, res));
  app.all('/api/admin', (req, res) => void handleAdminDispatch(req, res));
  app.all('/api/favorites', (req, res) => void handleFavorites(req, res));
  app.all('/api/visits', (req, res) => void handleVisits(req, res));
  app.all('/api/review-likes', (req, res) => void handleReviewLikes(req, res));
  app.all('/api/wishlist', (req, res) => void handleWishlist(req, res));
  app.all('/api/migrate', (req, res) => void handleMigrate(req, res));
  app.all('/api/backup', (req, res) => void handleBackup(req, res));

  app.all('/api/resolve', (req, res) => void handleResolveDispatch(req, res));
  app.get('/api/resolve-maps-link', (req, res) => void handleResolveMapsLink(req, res));
  app.get('/api/resolve-social-link', (req, res) => void handleResolveSocialLink(req, res));
  app.get('/api/reverse-geocode', (req, res) => void handleReverseGeocode(req, res));
  app.post('/api/autofill-place', (req, res) => void handleAutofillPlace(req, res));

  // Ensure unknown /api/* routes always return JSON 404, never HTML
  app.all('/api/*', (_req, res) => {
    res.status(404).setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ error: 'API uç noktası bulunamadı.' });
  });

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
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
        setHeaders: (res) => {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      })
    );
    app.use(
      express.static(distDir, {
        index: false,
        maxAge: '1h',
        setHeaders: (res, filePath) => {
          const relative = path.relative(distDir, filePath).replace(/\\/g, '/');
          res.setHeader('Cache-Control', resolveCacheControlForPath(`/${relative}`));
        },
      })
    );

    app.get('*', (req, res) => {
      if (isKnownSpaPath(req.path)) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        if (isNoIndexPath(req.path)) {
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
        res.sendFile(path.join(distDir, 'index.html'));
        return;
      }

      // Return real HTTP 404 instead of SPA soft-404 for unknown routes
      res.status(404);
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(buildNotFoundHtml(req.path));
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
