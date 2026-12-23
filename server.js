const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');
const { URL } = require('url');

const app = express();
const PORT = process.env.PORT || 3000;
const DEFAULT_UA = 'VLC/3.0.20 LibVLC/3.0.20';

// CORS global para permitir uso tanto no mesmo domínio quanto por proxy externo
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Authorization, X-Requested-With');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// Arquivos estáticos (Frontend MaxcessIPTV)
app.use(express.static(path.join(__dirname, 'public')));

// Verificação de status do proxy
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    app: 'MaxcessIPTV',
    version: '2.1.0',
    proxy: true,
    timestamp: Date.now()
  });
});

// Validação básica de URL para evitar esquemas inválidos ou acesso local indevido
function validateTargetUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error('Parâmetro "url" é obrigatório.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URL inválida.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Apenas protocolos http:// e https:// são suportados.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.startsWith('169.254.')
  ) {
    throw new Error('Endereço de destino não permitido.');
  }
  return parsed;
}

// Requisição HTTP/HTTPS tolerante a servidores IPTV (redirects, SSL autoassinado, headers fora do padrão)
function requestUpstream(targetUrl, clientReq, options = {}, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 10) {
      return reject(new Error('Limite de redirecionamentos excedido.'));
    }

    let parsed;
    try {
      parsed = validateTargetUrl(targetUrl);
    } catch (err) {
      return reject(err);
    }

    const lib = parsed.protocol === 'https:' ? https : http;
    const headers = {
      'User-Agent': options.userAgent || DEFAULT_UA,
      'Accept': '*/*',
      'Connection': 'keep-alive'
    };

    if (clientReq.headers.range) {
      headers['Range'] = clientReq.headers.range;
    }

    const reqOptions = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: clientReq.method === 'HEAD' ? 'HEAD' : 'GET',
      headers,
      insecureHTTPParser: true,
      timeout: options.timeout || 25000
    };

    if (parsed.protocol === 'https:') {
      reqOptions.rejectUnauthorized = false;
    }

    const upstreamReq = lib.request(reqOptions, (upstreamRes) => {
      const status = upstreamRes.statusCode || 200;

      // Seguir redirecionamentos 301/302/303/307/308
      if ([301, 302, 303, 307, 308].includes(status) && upstreamRes.headers.location) {
        const nextUrl = new URL(upstreamRes.headers.location, parsed.href).href;
        upstreamRes.resume();
        return requestUpstream(nextUrl, clientReq, options, redirectCount + 1)
          .then(resolve)
          .catch(reject);
      }

      resolve({
        upstreamReq,
        upstreamRes,
        finalUrl: parsed.href
      });
    });

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new Error('Tempo limite esgotado ao conectar no servidor IPTV.'));
    });

    upstreamReq.on('error', (err) => {
      reject(err);
    });

    upstreamReq.end();
  });
}

// Reescreve playlists HLS (.m3u8) para que todos os segmentos e sub-playlists passem pelo proxy
function rewriteHlsPlaylist(content, baseUrl) {
  const lines = content.split(/\r?\n/);
  const makeProxyUrl = (relOrAbs) => {
    try {
      const resolved = new URL(relOrAbs.trim(), baseUrl).href;
      return `/api/stream?url=${encodeURIComponent(resolved)}`;
    } catch {
      return relOrAbs;
    }
  };

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      // Reescrever URI="..." dentro de tags como #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA
      if (trimmed.startsWith('#')) {
        if (trimmed.includes('URI="')) {
          return line.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${makeProxyUrl(uri)}"`);
        }
        return line;
      }

      // Linha de segmento ou sub-playlist
      return makeProxyUrl(trimmed);
    })
    .join('\n');
}

// Rota 1: Buscar listas M3U, API Xtream (player_api.php) e EPG XMLTV sem bloqueio de CORS
app.get('/api/fetch', async (req, res) => {
  const targetUrl = req.query.url;
  let activeUpstream = null;
  let activeUpstreamRes = null;

  const cleanup = () => {
    if (activeUpstreamRes) {
      try { activeUpstreamRes.destroy(); } catch {}
      activeUpstreamRes = null;
    }
    if (activeUpstream) {
      try { activeUpstream.destroy(); } catch {}
      activeUpstream = null;
    }
  };
  res.on('close', () => {
    if (!res.writableEnded) cleanup();
  });

  try {
    const { upstreamReq, upstreamRes } = await requestUpstream(targetUrl, req, { timeout: 35000 });
    activeUpstream = upstreamReq;
    activeUpstreamRes = upstreamRes;

    const status = upstreamRes.statusCode || 200;
    const contentType = upstreamRes.headers['content-type'] || 'text/plain; charset=utf-8';

    res.status(status);
    res.setHeader('Content-Type', contentType);
    if (upstreamRes.headers['content-length']) {
      res.setHeader('Content-Length', upstreamRes.headers['content-length']);
    }
    res.setHeader('Cache-Control', 'no-store');

    upstreamRes.on('error', () => {
      if (!res.headersSent) res.status(502).json({ error: 'Erro na leitura da resposta do servidor IPTV.' });
      else res.end();
    });

    upstreamRes.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({
        error: 'Falha ao conectar ao servidor IPTV',
        details: err.message
      });
    }
  }
});

// Rota 2: Proxy de vídeo/streaming (HLS .m3u8 com reescrita, MPEG-TS .ts ao vivo, MP4/MKV com Range)
app.get('/api/stream', async (req, res) => {
  const targetUrl = req.query.url;
  let activeUpstream = null;
  let activeUpstreamRes = null;

  const cleanup = () => {
    if (activeUpstreamRes) {
      try { activeUpstreamRes.destroy(); } catch {}
      activeUpstreamRes = null;
    }
    if (activeUpstream) {
      try { activeUpstream.destroy(); } catch {}
      activeUpstream = null;
    }
  };
  res.on('close', () => {
    if (!res.writableEnded) cleanup();
  });

  try {
    const { upstreamReq, upstreamRes, finalUrl } = await requestUpstream(targetUrl, req, { timeout: 25000 });
    activeUpstream = upstreamReq;
    activeUpstreamRes = upstreamRes;

    const status = upstreamRes.statusCode || 200;
    const rawContentType = (upstreamRes.headers['content-type'] || '').toLowerCase();
    const urlPath = new URL(finalUrl).pathname.toLowerCase();

    const looksLikeHls =
      rawContentType.includes('mpegurl') ||
      rawContentType.includes('x-mpegurl') ||
      urlPath.endsWith('.m3u8');

    // Se for playlist HLS (.m3u8), coletamos o texto e reescrevemos os caminhos para passar pelo proxy
    if (looksLikeHls && status >= 200 && status < 300) {
      const chunks = [];
      let totalBytes = 0;
      const MAX_PLAYLIST_SIZE = 5 * 1024 * 1024; // 5MB

      upstreamRes.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes <= MAX_PLAYLIST_SIZE) {
          chunks.push(chunk);
        }
      });

      upstreamRes.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (text.trimStart().startsWith('#EXTM3U')) {
          const rewritten = rewriteHlsPlaylist(text, finalUrl);
          res.status(200);
          res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          return res.send(rewritten);
        }
        res.status(status);
        res.setHeader('Content-Type', upstreamRes.headers['content-type'] || 'application/octet-stream');
        res.send(Buffer.concat(chunks));
      });

      upstreamRes.on('error', () => {
        if (!res.headersSent) res.status(502).end('Erro no stream HLS.');
        else res.end();
      });
      return;
    }

    // Stream direto (MPEG-TS ao vivo, segmentos .ts, MP4, MKV, áudio)
    res.status(status);
    if (upstreamRes.headers['content-type']) {
      res.setHeader('Content-Type', upstreamRes.headers['content-type']);
    } else if (urlPath.endsWith('.ts')) {
      res.setHeader('Content-Type', 'video/mp2t');
    } else if (urlPath.endsWith('.mp4')) {
      res.setHeader('Content-Type', 'video/mp4');
    }

    if (upstreamRes.headers['content-length']) {
      res.setHeader('Content-Length', upstreamRes.headers['content-length']);
    }
    if (upstreamRes.headers['content-range']) {
      res.setHeader('Content-Range', upstreamRes.headers['content-range']);
    }
    if (upstreamRes.headers['accept-ranges']) {
      res.setHeader('Accept-Ranges', upstreamRes.headers['accept-ranges']);
    }

    upstreamRes.on('error', () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });

    upstreamRes.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({
        error: 'Não foi possível reproduzir o stream',
        details: err.message
      });
    }
  }
});

// Fallback SPA
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🚀 MaxcessIPTV rodando em: http://localhost:${PORT}`);
  console.log(`✅ Proxy CORS e Streaming ativo em /api/fetch e /api/stream\n`);
});
