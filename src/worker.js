
const encoder = new TextEncoder();

// Destino oficial do Tides of Marauders.
const TOM_GAME_URL = 'https://tides-of-marauders.churrusjedi.workers.dev/';

const COOKIE = 'midstore_session';
const SESSION_DAYS = 7;
const ITERATIONS = 100000;

const json = (data, status = 200, headers = {}) =>
 new Response(JSON.stringify(data), {
  status,
  headers: {
   'content-type': 'application/json; charset=utf-8',
   'cache-control': 'no-store',
   'x-content-type-options': 'nosniff',
   ...headers
  }
 });

const err = (message, status = 400) => json({ error: message }, status);
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const randomHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async s => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(s))));

// Padroniza a sigla do Tides of Marauders.
function normalizeGame(value) {
 const game = String(value || '').trim();

 if (game.toUpperCase() === 'TOM') {
  return 'TOM';
 }

 return game;
}

async function passwordHash(password, salt, iters = ITERATIONS) {
 const key = await crypto.subtle.importKey(
  'raw',
  encoder.encode(password),
  'PBKDF2',
  false,
  ['deriveBits']
 );

 return hex(new Uint8Array(await crypto.subtle.deriveBits(
  {
   name: 'PBKDF2',
   salt: encoder.encode(salt),
   iterations: iters,
   hash: 'SHA-256'
  },
  key,
  256
 )));
}

function constantTimeEqual(a, b) {
 if (a.length !== b.length) return false;

 let diff = 0;

 for (let i = 0; i < a.length; i++) {
  diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
 }

 return diff === 0;
}

function cookie(value, expires = SESSION_DAYS * 86400) {
 return `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${expires}`;
}

function getCookie(req) {
 const s = req.headers.get('cookie') || '';

 return s.split(';')
  .map(x => x.trim())
  .find(x => x.startsWith(COOKIE + '='))
  ?.slice(COOKIE.length + 1) || '';
}

async function currentUser(req, env) {
 const token = getCookie(req);

 if (!/^[a-f0-9]{64}$/.test(token)) return null;

 const h = await sha(token);

 return await env.DB.prepare(`
  SELECT u.id, u.username, u.role
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = ?
  AND s.expires_at > datetime('now')
  AND u.active = 1
 `).bind(h).first();
}

function safeMutation(req) {
 const origin = req.headers.get('origin');

 return origin === new URL(req.url).origin &&
  req.headers.get('x-midstore-request') === '1';
}

async function body(req) {
 const b = await req.text();

 if (b.length > 4096) {
  throw new Error('Dados muito grandes.');
 }

 return JSON.parse(b || '{}');
}

async function limited(env, key, limit, seconds) {
 const now = Math.floor(Date.now() / 1000);

 const prev = await env.DB.prepare(
  'SELECT count, window_start FROM attempts WHERE key = ?'
 ).bind(key).first();

 if (!prev || now - prev.window_start >= seconds) {
  await env.DB.prepare(`
   INSERT INTO attempts(key, count, window_start)
   VALUES (?, 1, ?)
   ON CONFLICT(key) DO UPDATE SET
   count = 1,
   window_start = excluded.window_start
  `).bind(key, now).run();

  return false;
 }

 if (prev.count >= limit) return true;

 await env.DB.prepare(
  'UPDATE attempts SET count = count + 1 WHERE key = ?'
 ).bind(key).run();

 return false;
}

function security(res, kind = 'app') {
 const headers = new Headers(res.headers);

 headers.set('x-content-type-options', 'nosniff');
 headers.set('referrer-policy', 'no-referrer');
 headers.set('x-frame-options', 'DENY');

 const appCsp =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

 const pageCsp =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";

 // O SkyEmu original possui JavaScript e CSS embutidos
 // e carrega o motor de suas origens oficiais.
 const gbaCsp =
  "default-src 'self'; script-src 'self' blob: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://cdn.jsdelivr.net https://raw.githubusercontent.com; style-src 'self' 'unsafe-inline'; connect-src 'self' https://cdn.jsdelivr.net https://raw.githubusercontent.com; img-src 'self' data: blob:; worker-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

 headers.set(
  'content-security-policy',
  kind === 'gba' ? gbaCsp : (kind === 'cart' ? pageCsp : appCsp)
 );

 if (kind === 'gba' || kind === 'cart') {
  headers.set('cache-control', 'private, no-store');
 }

 return new Response(res.body, {
  status: res.status,
  statusText: res.statusText,
  headers
 });
}

async function api(req, env, url) {
 const path = url.pathname;
 const method = req.method;

 if (method !== 'GET' && !safeMutation(req)) {
  return err('Origem ou requisição não autorizada.', 403);
 }

 // CONFIGURAÇÃO INICIAL
 if (path === '/api/setup' && method === 'POST') {
  if (!env.BOOTSTRAP_TOKEN) {
   return err('Configure BOOTSTRAP_TOKEN no Worker.', 503);
  }

  if (await env.DB.prepare('SELECT id FROM users LIMIT 1').first()) {
   return err('Instalação já configurada.', 409);
  }

  if (await limited(env, 'setup', 6, 3600)) {
   return err('Muitas tentativas.', 429);
  }

  const b = await body(req);

  if (
   typeof b.token !== 'string' ||
   !constantTimeEqual(b.token, env.BOOTSTRAP_TOKEN)
  ) {
   return err('Token de instalação incorreto.', 403);
  }

  if (
   !/^[a-z0-9._-]{3,32}$/i.test(b.username || '') ||
   typeof b.password !== 'string' ||
   b.password.length < 12 ||
   b.password.length > 128
  ) {
   return err('Usuário inválido ou senha com menos de 12 caracteres.', 400);
  }

  const salt = randomHex(16);
  const id = crypto.randomUUID();
  const hash = await passwordHash(b.password, salt);

  await env.DB.prepare(
   'INSERT INTO users(id,username,salt,hash,iterations,role) VALUES (?,?,?,?,?,?)'
  ).bind(id, b.username, salt, hash, ITERATIONS, 'admin').run();

  return json({ ok: true });
 }

 // LOGIN
 if (path === '/api/login' && method === 'POST') {
  if (await limited(
   env,
   `login:${req.headers.get('cf-connecting-ip') || 'unknown'}`,
   15,
   900
  )) {
   return err('Muitas tentativas. Tente mais tarde.', 429);
  }

  const b = await body(req);

  if (typeof b.username !== 'string' || typeof b.password !== 'string') {
   return err('Credenciais inválidas.', 401);
  }

  const u = await env.DB.prepare(
   'SELECT * FROM users WHERE username = ? AND active = 1'
  ).bind(b.username).first();

  const check = u
   ? await passwordHash(b.password, u.salt, u.iterations)
   : '';

  if (!u || !constantTimeEqual(check, u.hash)) {
   return err('Usuário ou senha inválidos.', 401);
  }

  const token = randomHex(32);
  const tokenHash = await sha(token);

  await env.DB.prepare(`
   INSERT INTO sessions(token_hash,user_id,expires_at)
   VALUES (?, ?, datetime('now','+7 days'))
  `).bind(tokenHash, u.id).run();

  return json(
   { ok: true, username: u.username, role: u.role },
   200,
   { 'set-cookie': cookie(token) }
  );
 }

 const u = await currentUser(req, env);

 if (!u) return err('Entre com sua conta.', 401);

 if (path === '/api/me' && method === 'GET') {
  return json({ username: u.username, role: u.role });
 }

 // LOGOUT
 if (path === '/api/logout' && method === 'POST') {
  const token = getCookie(req);

  if (token) {
   await env.DB.prepare(
    'DELETE FROM sessions WHERE token_hash = ?'
   ).bind(await sha(token)).run();
  }

  return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });
 }

 // CONSULTAR CARTUCHO
 if (path === '/api/cartridge' && method === 'GET') {
  const id = (url.searchParams.get('id') || '').toUpperCase();

  if (!/^[A-F0-9]{32}$/.test(id)) {
   return err('RG inválido.');
  }

  const c = await env.DB.prepare(`
   SELECT id, game, status, created_at, activated_at
   FROM cartridges WHERE id = ?
  `).bind(id).first();

  return c ? json({ cartridge: c }) : err('Cartucho não cadastrado.', 404);
 }

 // LISTAR CARTUCHOS
 if (path === '/api/cartridges' && method === 'GET') {
  if (u.role !== 'admin') return err('Somente administrador.', 403);

  const rows = await env.DB.prepare(`
   SELECT id, game, status, created_at, activated_at
   FROM cartridges
   ORDER BY created_at DESC
   LIMIT 100
  `).all();

  return json({ cartridges: rows.results });
 }

 // ATIVAR CARTUCHO
 if (path === '/api/activate' && method === 'POST') {
  const b = await body(req);
  const id = (b.id || '').toUpperCase();

  if (!/^[A-F0-9]{32}$/.test(id)) {
   return err('RG inválido.');
  }

  const result = await env.DB.prepare(`
   UPDATE cartridges
   SET status = 'active',
       activated_at = CURRENT_TIMESTAMP,
       activated_by = ?
   WHERE id = ? AND status = 'blocked'
  `).bind(u.id, id).run();

  if (!result.meta.changes) {
   return err('Cartucho inexistente ou já ativado.', 409);
  }

  await env.DB.prepare(`
   INSERT INTO audit(user_id,cartridge_id,action)
   VALUES (?, ?, ?)
  `).bind(u.id, id, 'activate').run();

  return json({ ok: true });
 }

 // HISTÓRICO
 if (path === '/api/history' && method === 'GET') {
  if (u.role !== 'admin') return err('Somente administrador.', 403);

  const rows = await env.DB.prepare(`
   SELECT a.created_at, a.action, a.cartridge_id,
          u.username, c.game
   FROM audit a
   LEFT JOIN users u ON u.id = a.user_id
   LEFT JOIN cartridges c ON c.id = a.cartridge_id
   ORDER BY a.id DESC
   LIMIT 50
  `).all();

  return json({ history: rows.results });
 }

 if (u.role !== 'admin') {
  return err('Somente administrador.', 403);
 }

 // CRIAR CARTUCHO
 if (path === '/api/create' && method === 'POST') {
  const b = await body(req);

  if (typeof b.game !== 'string') {
   return err('Informe o nome do jogo.');
  }

  // Salva TOM em maiúsculo, independentemente de como foi digitado.
  const game = normalizeGame(b.game);

  if (!/^.{1,100}$/u.test(game)) {
   return err('Informe o nome do jogo.');
  }

  const id = randomHex(16).toUpperCase();

  await env.DB.prepare(
   'INSERT INTO cartridges(id,game) VALUES (?,?)'
  ).bind(id, game).run();

  return json({
   cartridge: {
    id,
    game,
    status: 'blocked'
   },
   link: `${url.origin}/c/${id}`
  }, 201);
 }

 // REVOGAR CARTUCHO
 if (path === '/api/revoke' && method === 'POST') {
  const b = await body(req);
  const id = (b.id || '').toUpperCase();

  if (!/^[A-F0-9]{32}$/.test(id)) {
   return err('RG inválido.');
  }

  const result = await env.DB.prepare(`
   UPDATE cartridges
   SET status = 'blocked',
       activated_at = NULL,
       activated_by = NULL
   WHERE id = ? AND status = 'active'
  `).bind(id).run();

  if (!result.meta.changes) {
   return err('Cartucho inexistente ou já bloqueado.', 409);
  }

  await env.DB.prepare(`
   INSERT INTO audit(user_id,cartridge_id,action)
   VALUES (?, ?, ?)
  `).bind(u.id, id, 'revoke').run();

  return json({ ok: true });
 }

 // LISTAR LOJISTAS
 if (path === '/api/sellers' && method === 'GET') {
  const rows = await env.DB.prepare(`
   SELECT u.id, u.username, u.active, u.created_at,
          COUNT(a.id) AS activations,
          MAX(a.created_at) AS last_activation
   FROM users u
   LEFT JOIN audit a
     ON a.user_id = u.id AND a.action = 'activate'
   WHERE u.role = 'seller'
   GROUP BY u.id
   ORDER BY u.created_at DESC, u.username
   LIMIT 200
  `).all();

  return json({ sellers: rows.results });
 }

 // ATIVAR OU BLOQUEAR LOJISTA
 if (path === '/api/sellers/status' && method === 'POST') {
  const b = await body(req);

  if (typeof b.id !== 'string' || typeof b.active !== 'boolean') {
   return err('Dados inválidos.');
  }

  const target = await env.DB.prepare(`
   SELECT id, username, active
   FROM users
   WHERE id = ? AND role = 'seller'
  `).bind(b.id).first();

  if (!target) return err('Lojista não encontrado.', 404);

  if (Boolean(target.active) === b.active) {
   return err('A conta já está nessa situação.', 409);
  }

  await env.DB.prepare(
   'UPDATE users SET active = ? WHERE id = ?'
  ).bind(b.active ? 1 : 0, b.id).run();

  if (!b.active) {
   await env.DB.prepare(
    'DELETE FROM sessions WHERE user_id = ?'
   ).bind(b.id).run();
  }

  await env.DB.prepare(
   'INSERT INTO audit(user_id,action) VALUES (?,?)'
  ).bind(
   u.id,
   `${b.active ? 'seller_enabled' : 'seller_disabled'}:${target.username}`
  ).run();

  return json({ ok: true });
 }

 // REDEFINIR SENHA DO LOJISTA
 if (path === '/api/sellers/password' && method === 'POST') {
  const b = await body(req);

  if (
   typeof b.id !== 'string' ||
   typeof b.password !== 'string' ||
   b.password.length < 12 ||
   b.password.length > 128
  ) {
   return err('Informe senha com 12 a 128 caracteres.');
  }

  const target = await env.DB.prepare(`
   SELECT id, username
   FROM users
   WHERE id = ? AND role = 'seller'
  `).bind(b.id).first();

  if (!target) return err('Lojista não encontrado.', 404);

  const salt = randomHex(16);
  const hash = await passwordHash(b.password, salt);

  await env.DB.prepare(`
   UPDATE users
   SET salt = ?, hash = ?, iterations = ?
   WHERE id = ?
  `).bind(salt, hash, ITERATIONS, b.id).run();

  await env.DB.prepare(
   'DELETE FROM sessions WHERE user_id = ?'
  ).bind(b.id).run();

  await env.DB.prepare(
   'INSERT INTO audit(user_id,action) VALUES (?,?)'
  ).bind(u.id, `seller_password_reset:${target.username}`).run();

  return json({ ok: true });
 }

 // CADASTRAR LOJISTA
 if (path === '/api/sellers' && method === 'POST') {
  const b = await body(req);

  if (
   !/^[a-z0-9._-]{3,32}$/i.test(b.username || '') ||
   typeof b.password !== 'string' ||
   b.password.length < 12 ||
   b.password.length > 128
  ) {
   return err('Usuário inválido ou senha com menos de 12 caracteres.');
  }

  const salt = randomHex(16);
  const id = crypto.randomUUID();
  const hash = await passwordHash(b.password, salt);

  try {
   await env.DB.prepare(`
    INSERT INTO users(id,username,salt,hash,iterations,role)
    VALUES (?,?,?,?,?,?)
   `).bind(id, b.username, salt, hash, ITERATIONS, 'seller').run();
  } catch {
   return err('Esse nome de usuário já existe.', 409);
  }

  return json({ ok: true });
 }

 return err('Rota não encontrada.', 404);
}

function escapeHTML(s) {
 return String(s).replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
 }[c]));
}

// Integração GBA sem sessões de jogo e sem prazo de expiração.
// O RG no endereço da tag é a credencial de acesso. Ele pode ser compartilhado:
// esta é uma limitação assumida do uso de NTAG213/215/216 com URL estática.

const ROM_NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,99}$/u;

async function secureGame(req, env, url) {
 if (env.SECURE_GBA_ENABLED !== 'true') {
  return new Response('Integração GBA ainda desativada.', { status: 503 });
 }

 if (req.method !== 'GET' && req.method !== 'HEAD') {
  return new Response('Método não permitido.', {
   status: 405,
   headers: { allow: 'GET, HEAD' }
  });
 }

 const match = url.pathname.match(/^\/gba\/c\/([A-Fa-f0-9]{32})(?:\/(.*))?$/u);

 // /gba/ e /gba/jogos/*.gba são bloqueados:
 // só acessamos via /gba/c/RG/.
 if (!match) {
  return new Response('Acesse o jogo pelo endereço exclusivo do cartucho.', {
   status: 403
  });
 }

 const id = match[1].toUpperCase();
 const filePath = match[2] ?? '';

 const c = await env.DB.prepare(
  'SELECT game,status FROM cartridges WHERE id = ?'
 ).bind(id).first();

 if (!c || c.status !== 'active') {
  return new Response('Cartucho não ativado ou não cadastrado.', {
   status: 403,
   headers: { 'cache-control': 'no-store' }
  });
 }

 if (!ROM_NAME_PATTERN.test(c.game) || /[. ]$/.test(c.game)) {
  return new Response('Nome do jogo inválido.', { status: 500 });
 }

 let assetPath;

 if (filePath === '' || filePath === 'index.html') {
  if (
   url.searchParams.has('jogo') &&
   url.searchParams.get('jogo') !== c.game
  ) {
   return new Response('Jogo não autorizado para este cartucho.', {
    status: 403
   });
  }

  if (!url.searchParams.has('jogo')) {
   return Response.redirect(
    `${url.origin}/gba/c/${id}/?jogo=${encodeURIComponent(c.game)}`,
    302
   );
  }

  // Cloudflare Static Assets pode redirecionar /gba/index.html para /gba/.
  // Pedir diretamente /gba/ evita que o navegador perca o RG do cartucho.
  assetPath = '/gba/';

 } else if (filePath === `jogos/${encodeURIComponent(c.game)}.gba`) {
  assetPath = `/gba/jogos/${encodeURIComponent(c.game)}.gba`;

 } else if (
  filePath === 'icon.svg' ||
  filePath === 'manifest.webmanifest'
 ) {
  assetPath = '/gba/' + filePath;

 } else {
  return new Response('Arquivo não autorizado.', { status: 404 });
 }

 const assetURL = new URL(assetPath, url.origin);
 const response = await env.ASSETS.fetch(new Request(assetURL, req));

 const headers = new Headers(response.headers);

 headers.set('cache-control', 'private, no-store');
 headers.set('x-robots-tag', 'noindex, nofollow');

 return new Response(response.body, {
  status: response.status,
  statusText: response.statusText,
  headers
 });
}

// ABERTURA DO CARTUCHO NFC
async function launch(env, id) {
 const c = await env.DB.prepare(
  'SELECT game,status FROM cartridges WHERE id = ?'
 ).bind(id).first();

 if (!c) {
  return new Response('Cartucho desconhecido.', {
   status: 404,
   headers: {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store'
   }
  });
 }

 // Primeiro verifica se o cartucho foi desbloqueado.
 if (c.status !== 'active') {
  return new Response(
   `<!doctype html>
   <html lang="pt-br">
   <meta charset="utf-8">
   <meta name="viewport" content="width=device-width,initial-scale=1">
   <title>Cartucho bloqueado</title>
   <style>
    body {
     font: 17px system-ui;
     background: #101827;
     color: white;
     padding: 3rem 1rem;
     text-align: center;
    }
    main { max-width: 380px; margin: auto; }
    h1 { color: #fbbf24; }
   </style>
   <main>
    <h1>Cartucho não ativado</h1>
    <p>O lojista precisa desbloquear este cartucho após a compra.</p>
   </main>
   </html>`,
   {
    headers: {
     'content-type': 'text/html; charset=utf-8',
     'cache-control': 'no-store'
    }
   }
  );
 }

 // TOM só chega aqui depois da validação de status ativo.
 // A comparação também reconhece registros antigos em letras minúsculas.
 if (normalizeGame(c.game) === 'TOM') {
  return Response.redirect(TOM_GAME_URL, 302);
 }

 // REDIRECIONAMENTO PARA O SERVIDOR GBA
 if (env.SECURE_GBA_ENABLED === 'true') {
  if (!ROM_NAME_PATTERN.test(c.game) || /[. ]$/.test(c.game)) {
   return new Response('Nome do jogo inválido.', { status: 500 });
  }

  return new Response(null, {
   status: 302,
   headers: {
    location: `/gba/c/${id}/?jogo=${encodeURIComponent(c.game)}`
   }
  });
 }

 if (env.GAME_BASE_URL) {
  const target = new URL(env.GAME_BASE_URL);
  target.searchParams.set('jogo', c.game);

  return Response.redirect(target.toString(), 302);
 }

 return new Response(
  `<!doctype html>
  <html lang="pt-br">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Cartucho ativado</title>
  <style>
   body {
    font: 17px system-ui;
    background: #101827;
    color: white;
    padding: 3rem 1rem;
    text-align: center;
   }
   main { max-width: 380px; margin: auto; }
   h1 { color: #34d399; }
  </style>
  <main>
   <h1>Cartucho ativado!</h1>
   <p>Jogo: ${escapeHTML(c.game)}</p>
   <p>O administrador ainda precisa configurar a URL do Servidor-GBA.</p>
  </main>
  </html>`,
  {
   headers: {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store'
   }
  }
 );
}

// CLOUDFLARE WORKER
export default {
 async fetch(req, env) {
  try {
   const url = new URL(req.url);
   let result;

   if (url.pathname.startsWith('/api/')) {
    result = await api(req, env, url);

   } else if (
    /^\/c\/[A-Fa-f0-9]{32}\/?$/.test(url.pathname) &&
    req.method === 'GET'
   ) {
    result = await launch(
     env,
     url.pathname.split('/')[2].toUpperCase()
    );

   } else if (url.pathname.startsWith('/c/')) {
    result = err('RG inválido.', 404);

   } else if (
    url.pathname === '/gba' ||
    url.pathname.startsWith('/gba/')
   ) {
    result = await secureGame(req, env, url);

   } else {
    result = await env.ASSETS.fetch(req);
   }

   return security(
    result,
    url.pathname === '/gba' || url.pathname.startsWith('/gba/')
     ? 'gba'
     : url.pathname.startsWith('/c/')
      ? 'cart'
      : 'app'
   );

  } catch (e) {
   console.error('Worker error', e);

   return security(
    err(
     e instanceof SyntaxError
      ? 'JSON inválido.'
      : 'Não foi possível concluir a operação.',
     500
    )
   );
  }
 }
};
