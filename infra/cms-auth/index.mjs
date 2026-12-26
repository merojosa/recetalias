import { createHash, randomBytes } from 'node:crypto';

const COOKIE_NAME = '__Secure-cms-auth';
const COOKIE_ATTRIBUTES = 'Path=/api/auth; HttpOnly; Secure; SameSite=Lax';
const LOGIN_FAILED = 'No se pudo iniciar sesión. Por favor, intente de nuevo.';
const LOGIN_CANCELLED = 'El inicio de sesión fue cancelado. Puede intentarlo de nuevo.';

const siteUrl = () => process.env.SITE_URL ?? '';
const callbackUrl = () => `${siteUrl()}/api/auth/callback`;

/**
 * Login for the recipe editor (Decap CMS). GitHub requires a client secret to turn a login into a
 * token, and a static site cannot keep one, so this function does only that exchange.
 *
 * @param {{ rawPath: string, cookies?: string[], queryStringParameters?: Record<string, string> }} event
 */
export const handler = async (event) => {
	if (event.rawPath === '/api/auth') return startLogin();
	if (event.rawPath === '/api/auth/callback') return finishLogin(event);
	return { statusCode: 404, body: 'Not found' };
};

function startLogin() {
	const state = randomBytes(32).toString('base64url');
	const verifier = randomBytes(32).toString('base64url');

	const authorizeUrl = new URL('https://github.com/login/oauth/authorize');
	authorizeUrl.search = new URLSearchParams({
		client_id: process.env.CMS_GITHUB_CLIENT_ID ?? '',
		redirect_uri: callbackUrl(),
		state,
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256'
	}).toString();

	return {
		statusCode: 302,
		headers: { location: authorizeUrl.href, 'cache-control': 'no-store' },
		cookies: [`${COOKIE_NAME}=${state}.${verifier}; ${COOKIE_ATTRIBUTES}; Max-Age=600`]
	};
}

/** @param {Parameters<typeof handler>[0]} event */
async function finishLogin({ cookies = [], queryStringParameters: query = {} }) {
	const cookie = cookies.find((value) => value.startsWith(`${COOKIE_NAME}=`)) ?? '';
	const [state, verifier] = cookie.slice(COOKIE_NAME.length + 1).split('.');

	// The login must finish in the same browser that started it.
	if (!state || !verifier || query.state !== state) return loginPage(400, LOGIN_FAILED);
	if (query.error === 'access_denied') return loginPage(400, LOGIN_CANCELLED);
	if (!query.code) return loginPage(400, LOGIN_FAILED);

	try {
		const response = await fetch('https://github.com/login/oauth/access_token', {
			method: 'POST',
			headers: { accept: 'application/json', 'content-type': 'application/json' },
			body: JSON.stringify({
				client_id: process.env.CMS_GITHUB_CLIENT_ID,
				client_secret: process.env.CMS_GITHUB_CLIENT_SECRET,
				code: query.code,
				redirect_uri: callbackUrl(),
				code_verifier: verifier
			}),
			signal: AbortSignal.timeout(8000)
		});
		const result = await response.json();
		if (!result.access_token) throw new Error(result.error ?? `HTTP ${response.status}`);
		return loginPage(200, null, result.access_token);
	} catch (error) {
		console.error('GitHub token exchange failed:', error);
		return loginPage(502, LOGIN_FAILED);
	}
}

/**
 * Popup page that hands the result to the editor using Decap's message protocol.
 *
 * @param {number} statusCode
 * @param {string | null} errorMessage
 * @param {string} [token]
 */
function loginPage(statusCode, errorMessage, token) {
	const nonce = randomBytes(16).toString('base64');
	const result = errorMessage
		? `authorization:github:error:${JSON.stringify({ message: errorMessage })}`
		: `authorization:github:success:${JSON.stringify({ token, provider: 'github' })}`;
	/** @param {string} value */
	const toScript = (value) => JSON.stringify(value).replaceAll('<', '\\u003c');

	return {
		statusCode,
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store',
			'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'`,
			'referrer-policy': 'no-referrer'
		},
		cookies: [`${COOKIE_NAME}=; ${COOKIE_ATTRIBUTES}; Max-Age=0`],
		body: `<!doctype html>
<html lang="es">
	<head>
		<meta charset="utf-8" />
		<title>Recetalias</title>
	</head>
	<body>
		<p>${errorMessage ?? 'Iniciando sesión…'}</p>
		<script nonce="${nonce}">
			const editorOrigin = ${toScript(siteUrl())};
			if (window.opener) {
				window.addEventListener('message', (event) => {
					if (event.origin !== editorOrigin) return;
					window.opener.postMessage(${toScript(result)}, editorOrigin);
				});
				window.opener.postMessage('authorizing:github', editorOrigin);
			}
		</script>
	</body>
</html>
`
	};
}
