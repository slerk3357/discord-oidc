import { Hono } from 'hono'
import * as jose from 'jose'

/*
 * 設定はすべて環境変数（Worker の Secrets / Vars）から読み込みます。
 *
 * Secrets（GitHub Actions の Secrets からデプロイ時に登録）:
 *   DISCORD_CLIENT_ID      Discord アプリケーションの Client ID
 *   DISCORD_CLIENT_SECRET  Discord アプリケーションの Client Secret
 *   DISCORD_TOKEN          Bot トークン（メンバー判定に使用）
 *   REDIRECT_URL           https://<TEAM>.cloudflareaccess.com/cdn-cgi/access/callback
 *   SIGNING_KEY            ID トークン署名用の RSA 秘密鍵（JWK）。GitHub Actions がデプロイ時に生成
 *
 * Vars（wrangler.toml の [vars]）:
 *   REQUIRE_GUILD_MEMBERSHIP  "true" なら、対象サーバーのどれにも所属しないユーザーをここで拒否する
 *   ALLOWED_GUILD_IDS         対象サーバー ID（カンマ区切り）。空なら「Bot が参加している全サーバー」が対象
 */

const DISCORD_API = 'https://discord.com/api/v10'

const importAlgo = {
	name: 'RSASSA-PKCS1-v1_5',
	hash: { name: 'SHA-256' },
}

// 署名鍵は Worker の Secret「SIGNING_KEY」（RSA 秘密鍵の JWK）から読み込み、isolate 内でキャッシュする。
// Secret を更新すると新しいバージョン（新しい isolate）になるので、古いキャッシュは残らない。
let cachedKeys = null

async function getSigningKeys(env) {
	if (cachedKeys) return cachedKeys
	if (!env.SIGNING_KEY) throw new Error('Missing required environment variable: SIGNING_KEY')

	const jwk = JSON.parse(env.SIGNING_KEY)
	const privateKey = await crypto.subtle.importKey('jwk', jwk, importAlgo, false, ['sign'])
	const publicJwk = { kty: jwk.kty, n: jwk.n, e: jwk.e }
	const kid = await jose.calculateJwkThumbprint(publicJwk)

	cachedKeys = {
		privateKey,
		kid,
		publicJwk: { ...publicJwk, alg: 'RS256', use: 'sig', kid },
	}
	return cachedKeys
}

function getConfig(env) {
	const missing = ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'REDIRECT_URL'].filter(k => !env[k])
	if (missing.length) {
		throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
	}
	return {
		clientId: env.DISCORD_CLIENT_ID,
		clientSecret: env.DISCORD_CLIENT_SECRET,
		redirectURL: env.REDIRECT_URL,
		botToken: env.DISCORD_TOKEN,
		requireMembership: String(env.REQUIRE_GUILD_MEMBERSHIP ?? 'true').toLowerCase() !== 'false',
		allowedGuildIds: String(env.ALLOWED_GUILD_IDS ?? '')
			.split(',')
			.map(s => s.trim())
			.filter(Boolean),
	}
}

// 判定対象のサーバー一覧。ALLOWED_GUILD_IDS があればそれを、無ければ Bot が参加しているサーバーを使う
async function getTargetGuildIds(config) {
	if (config.allowedGuildIds.length) return config.allowedGuildIds

	const res = await fetch(`${DISCORD_API}/users/@me/guilds?limit=200`, {
		headers: { 'Authorization': 'Bot ' + config.botToken }
	})
	if (!res.ok) {
		throw new Error(`Failed to fetch bot guilds: ${res.status} ${await res.text()}`)
	}
	return (await res.json()).map(g => g.id)
}

// 各サーバーについて、Bot トークンでユーザーのメンバー情報を取得する。
// 200 → メンバー（ロール付き）/ 404 → 非メンバー
async function getMemberships(config, userId) {
	const guildIds = await getTargetGuildIds(config)
	const memberships = {}

	await Promise.all(guildIds.map(async guildId => {
		const res = await fetch(`${DISCORD_API}/guilds/${guildId}/members/${userId}`, {
			headers: { 'Authorization': 'Bot ' + config.botToken }
		})
		if (res.status === 200) {
			const member = await res.json()
			memberships[guildId] = member.roles ?? []
		} else if (res.status !== 404) {
			console.error(`Member lookup failed for guild ${guildId}: ${res.status} ${await res.text()}`)
		}
	}))

	return memberships
}

const app = new Hono()

app.onError((err, c) => {
	console.error(err)
	return c.text('Internal server error.', 500)
})

// PKCE（RFC 7636）: Access から届いた code_challenge を Discord にそのまま渡し、
// /token では code_verifier を Discord に渡して、照合を Discord に任せる（Worker は状態を持たない）
const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/
const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9\-_]{43}$/

app.get('/authorize/:scopemode', async (c) => {
	const config = getConfig(c.env)
	const codeChallenge = c.req.query('code_challenge')
	const codeChallengeMethod = c.req.query('code_challenge_method')

	if (c.req.query('client_id') !== config.clientId
		|| c.req.query('redirect_uri') !== config.redirectURL
		|| !['guilds', 'email'].includes(c.req.param('scopemode'))) {
		return c.text('Bad request.', 400)
	}

	// PKCE は必須。S256 のみ受け付ける
	if (codeChallengeMethod !== 'S256' || !PKCE_CHALLENGE_PATTERN.test(codeChallenge ?? '')) {
		return c.text('Bad request: PKCE (S256) is required.', 400)
	}

	const params = new URLSearchParams({
		'client_id': config.clientId,
		'redirect_uri': config.redirectURL,
		'response_type': 'code',
		'scope': c.req.param('scopemode') == 'guilds' ? 'identify email guilds' : 'identify email',
		'state': c.req.query('state'),
		'prompt': 'none',
		'code_challenge': codeChallenge,
		'code_challenge_method': 'S256'
	}).toString()

	return c.redirect('https://discord.com/oauth2/authorize?' + params)
})

// 長さや内容に依存せず一定時間で比較する（ハッシュ同士を比較）
async function timingSafeEqualString(a, b) {
	const enc = new TextEncoder()
	const [ha, hb] = await Promise.all([
		crypto.subtle.digest('SHA-256', enc.encode(String(a))),
		crypto.subtle.digest('SHA-256', enc.encode(String(b))),
	])
	const va = new Uint8Array(ha)
	const vb = new Uint8Array(hb)
	let diff = 0
	for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i]
	return diff === 0
}

// クライアント認証（client_secret_basic と client_secret_post の両方に対応）
function getClientCredentials(c, body) {
	const auth = c.req.header('Authorization') ?? ''
	if (auth.startsWith('Basic ')) {
		try {
			const decoded = atob(auth.slice(6))
			const i = decoded.indexOf(':')
			if (i >= 0) {
				return {
					clientId: decodeURIComponent(decoded.slice(0, i)),
					clientSecret: decodeURIComponent(decoded.slice(i + 1)),
				}
			}
		} catch (_) {
			return {}
		}
	}
	return { clientId: body['client_id'], clientSecret: body['client_secret'] }
}

app.post('/token', async (c) => {
	const config = getConfig(c.env)
	const body = await c.req.parseBody()

	// 呼び出し元（Access）の認証
	const client = getClientCredentials(c, body)
	if (client.clientId !== config.clientId
		|| !client.clientSecret
		|| !(await timingSafeEqualString(client.clientSecret, config.clientSecret))) {
		return c.json({ error: 'invalid_client' }, 401)
	}

	const code = body['code']
	const codeVerifier = body['code_verifier']
	if (body['grant_type'] !== 'authorization_code'
		|| typeof code !== 'string' || !code
		|| (body['redirect_uri'] !== undefined && body['redirect_uri'] !== config.redirectURL)) {
		return c.json({ error: 'invalid_request' }, 400)
	}
	if (typeof codeVerifier !== 'string' || !PKCE_VERIFIER_PATTERN.test(codeVerifier)) {
		return c.json({ error: 'invalid_request', error_description: 'PKCE code_verifier is required.' }, 400)
	}

	const params = new URLSearchParams({
		'client_id': config.clientId,
		'client_secret': config.clientSecret,
		'redirect_uri': config.redirectURL,
		'code': code,
		'code_verifier': codeVerifier,
		'grant_type': 'authorization_code',
		'scope': 'identify email'
	}).toString()

	const r = await fetch(`${DISCORD_API}/oauth2/token`, {
		method: 'POST',
		body: params,
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded'
		}
	}).then(res => res.json())

	if (r === null || !r['access_token']) return c.json({ error: 'invalid_grant' }, 400)

	const userInfo = await fetch(`${DISCORD_API}/users/@me`, {
		headers: {
			'Authorization': 'Bearer ' + r['access_token']
		}
	}).then(res => res.json())

	if (!userInfo['verified']) return c.text('Bad request.', 400)

	// /authorize/guilds で入ってきた場合のみ、ユーザー自身の所属サーバー一覧が取れる
	let servers = []
	const serverResp = await fetch(`${DISCORD_API}/users/@me/guilds`, {
		headers: {
			'Authorization': 'Bearer ' + r['access_token']
		}
	})
	if (serverResp.status === 200) {
		const serverJson = await serverResp.json()
		servers = serverJson.map(item => item['id'])
	}

	// Bot が参加しているサーバーのメンバーかを判定
	let memberships = {}
	if (config.botToken) {
		memberships = await getMemberships(config, userInfo['id'])
	} else if (config.requireMembership) {
		throw new Error('DISCORD_TOKEN is required when REQUIRE_GUILD_MEMBERSHIP is enabled')
	}

	const memberGuilds = Object.keys(memberships)

	if (config.requireMembership && memberGuilds.length === 0) {
		return c.json({
			error: 'access_denied',
			error_description: 'User is not a member of any allowed Discord server.'
		}, 403)
	}

	const roleClaims = Object.fromEntries(
		Object.entries(memberships).map(([guildId, roles]) => [`roles:${guildId}`, roles])
	)

	let preferred_username = userInfo['username']

	if (userInfo['discriminator'] && userInfo['discriminator'] !== '0') {
		preferred_username += `#${userInfo['discriminator']}`
	}

	let displayName = userInfo['global_name'] ?? userInfo['username']

	const keys = await getSigningKeys(c.env)

	const idToken = await new jose.SignJWT({
		iss: 'https://cloudflare.com',
		aud: config.clientId,
		preferred_username,
		...userInfo,
		...roleClaims,
		email: userInfo['email'],
		global_name: userInfo['global_name'],
		name: displayName,
		guilds: servers,
		member_guilds: memberGuilds
	})
		.setProtectedHeader({ alg: 'RS256', kid: keys.kid })
		.setExpirationTime('1h')
		.setAudience(config.clientId)
		.sign(keys.privateKey)

	return c.json({
		...r,
		scope: 'identify email',
		id_token: idToken
	})
})

app.get('/jwks.json', async (c) => {
	const { publicJwk } = await getSigningKeys(c.env)
	c.header('Cache-Control', 'public, max-age=300')
	return c.json({ keys: [publicJwk] })
})

export default app
