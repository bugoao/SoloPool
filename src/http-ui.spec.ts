import { FastifyAdapter } from '@nestjs/platform-fastify';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib';
import { registerDashboard } from './http-ui';

describe('integrated dashboard', () => {
  const root = mkdtempSync(join(tmpdir(), 'solo-pool-ui-'));
  const server = new FastifyAdapter().getInstance();
  const bundles = [
    ['main.0123456789abcdef.js', 'window.solo = true;'],
    ['main.0123456789abcdef.css', 'body { color: green; }'],
    ['assets/index-Da4yYZ9f.js', 'window.vite = true;'],
    ['assets/index-DtzBF-Xf.css', 'body { color: blue; }'],
  ] as const;
  const uncachedAssets = [
    'main.js', 'styles.css', 'assets/main.js', 'assets/styles.css',
    'index-Da4yYZ9f.js', 'other/assets/index-DtzBF-Xf.css',
    'assets/index-short.js', 'assets/index-1234567.css', 'assets/index-Da4yYZ9ff.js',
    'assets/index-Da4yYZ9!.js', 'assets/index-Da4yYZ9f.html', 'assets/index-Da4yYZ9f.json',
  ];

  beforeAll(async () => {
    writeFileSync(join(root, 'index.html'), '<html>solo dashboard</html>');
    for (const [name, content] of bundles) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), content);
      writeFileSync(join(root, `${name}.br`), brotliCompressSync(content));
      writeFileSync(join(root, `${name}.gz`), gzipSync(content));
    }
    for (const name of uncachedAssets) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), 'uncached asset');
    }
    server.get('/api/info', async () => ({ solo: true }));
    await registerDashboard(server, root);
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('serves the index and deep links', async () => {
    for (const url of ['/', '/app/bc1qexample', '/app/bc1qexample/worker/1', '/app/bc1qexample/worker/1/extra']) {
      const response = await server.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('solo dashboard');
      expect(response.headers['cache-control']).toBe('no-cache');
    }
  });

  it('keeps API misses and missing assets as 404', async () => {
    for (const url of ['/api/missing', '/api', '/missing.js', '/settings', '/.env', '/%2e%2e/package.json']) {
      const response = await server.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain('solo dashboard');
    }
    expect((await server.inject({ method: 'GET', url: '/api/info' })).json()).toEqual({ solo: true });
  });

  it('caches only content-addressed bundles permanently', async () => {
    for (const [name, content] of bundles) {
      const response = await server.inject({ method: 'GET', url: `/${name}` });
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(content);
      expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
    }
    for (const name of uncachedAssets) {
      const response = await server.inject({ method: 'GET', url: `/${name}` });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-cache');
    }
  });

  it('negotiates precompressed bundles without runtime compression', async () => {
    for (const [name, content] of bundles) {
      for (const [encoding, decompress] of [['br', brotliDecompressSync], ['gzip', gunzipSync]] as const) {
        const response = await server.inject({ method: 'GET', url: `/${name}`,
          headers: { 'accept-encoding': encoding } });
        expect(response.headers['content-encoding']).toBe(encoding);
        expect(response.headers.vary).toBe('Accept-Encoding');
        expect(decompress(response.rawPayload).toString()).toBe(content);
        expect(response.headers['cache-control']).toContain('immutable');
      }
      const identity = await server.inject({ method: 'GET', url: `/${name}`,
        headers: { 'accept-encoding': 'br;q=0, gzip;q=0' } });
      expect(identity.headers['content-encoding']).toBeUndefined();
      expect(identity.headers.vary).toBe('Accept-Encoding');
      expect(identity.body).toBe(content);
    }
  });
});
