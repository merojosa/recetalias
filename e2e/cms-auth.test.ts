import { test, expect, type Page } from '@playwright/test';
import { handler } from '../infra/cms-auth/index.mjs';

const SITE_URL = 'https://recetalias.com';
const realFetch = globalThis.fetch;
let githubRequests: Record<string, string>[] = [];

test.beforeEach(() => {
	process.env.SITE_URL = SITE_URL;
	process.env.CMS_GITHUB_CLIENT_ID = 'client-id';
	process.env.CMS_GITHUB_CLIENT_SECRET = 'client-secret';
	githubRequests = [];
	globalThis.fetch = async (_url, init) => {
		githubRequests.push(JSON.parse(String(init?.body)));
		return Response.json({ access_token: 'natalia-token' });
	};
});

test.afterEach(() => {
	globalThis.fetch = realFetch;
});

async function startLogin(): Promise<{ state: string; cookie: string }> {
	const response = await handler({ rawPath: '/api/auth' });
	const location = new URL(response.headers?.location ?? '');
	return {
		state: location.searchParams.get('state') ?? '',
		cookie: response.cookies?.[0].split(';')[0] ?? ''
	};
}

async function openLoginPopup(page: Page, editorUrl: string, html: string): Promise<string[]> {
	await page.context().route('**/*', (route) =>
		route.fulfill({
			contentType: 'text/html',
			body: route.request().url().includes('/api/auth/callback') ? html : '<title>Editor</title>'
		})
	);
	await page.goto(editorUrl);
	return page.evaluate(async (callbackUrl) => {
		const messages: string[] = [];
		window.addEventListener('message', (event) => {
			messages.push(event.data);
			if (event.data === 'authorizing:github') popup?.postMessage(event.data, event.origin);
		});
		const popup = window.open(callbackUrl);
		await new Promise((resolve) => setTimeout(resolve, 1000));
		popup?.postMessage('authorizing:github', '*');
		await new Promise((resolve) => setTimeout(resolve, 500));
		return messages;
	}, `${SITE_URL}/api/auth/callback`);
}

test.describe('Recipe editor login', () => {
	test('rejects a login that was not started in the same browser', async () => {
		const { state, cookie } = await startLogin();
		const query = { code: 'code', state };

		const withoutCookie = await handler({
			rawPath: '/api/auth/callback',
			queryStringParameters: query
		});
		const withOtherState = await handler({
			rawPath: '/api/auth/callback',
			cookies: [cookie],
			queryStringParameters: { ...query, state: 'other' }
		});

		expect(withoutCookie.statusCode).toBe(400);
		expect(withOtherState.statusCode).toBe(400);
		expect(githubRequests).toHaveLength(0);
	});

	test('gives the token to the editor and to no other site', async ({ page }) => {
		const { state, cookie } = await startLogin();
		const response = await handler({
			rawPath: '/api/auth/callback',
			cookies: [cookie],
			queryStringParameters: { code: 'code', state }
		});

		expect(githubRequests).toHaveLength(1);
		expect(githubRequests[0].code_verifier).toBe(cookie.split('.')[1]);

		const editor = await openLoginPopup(page, `${SITE_URL}/admin/`, response.body ?? '');
		expect(editor).toContain(
			'authorization:github:success:{"token":"natalia-token","provider":"github"}'
		);

		await page.context().unrouteAll();
		const otherSite = await openLoginPopup(page, 'https://example.com/', response.body ?? '');
		expect(otherSite).toEqual([]);
	});

	test('shows a friendly message when GitHub fails', async ({ page }) => {
		globalThis.fetch = async () => Response.json({ error: 'bad_verification_code' });
		const { state, cookie } = await startLogin();
		const response = await handler({
			rawPath: '/api/auth/callback',
			cookies: [cookie],
			queryStringParameters: { code: 'expired', state }
		});

		const editor = await openLoginPopup(page, `${SITE_URL}/admin/`, response.body ?? '');
		expect(editor.at(-1)).toContain('No se pudo iniciar sesión');
	});
});
