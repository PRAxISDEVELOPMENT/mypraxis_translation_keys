const assert = require('node:assert/strict');
const { before, test } = require('node:test');

const repo = '/repos/PRAxISDEVELOPMENT/mypraxis_translation_keys';
const workerUrl = 'https://translations.example.test';
const projectId = 'test-project';
const env = {
  FIREBASE_PROJECT_ID: projectId,
  GITHUB_TOKEN: 'test-secret',
  ASSETS: { fetch: () => Response.json({ translated: 'Hallo' }) }
};
const sha = 'a'.repeat(40);
function accountDocument(roleTemplateId, accountType = 'INTERNAL') {
  return Response.json({ fields: {
    account: { mapValue: { fields: {
      [accountType]: { mapValue: { fields: { roleTemplateId } } }
    } } }
  } });
}
const uploadId = 'translation-20261201120000-ab12cd';
const branch = `translation_proposals/${uploadId}`;
let worker;
let signingKeys;
let publicKey;

before(async () => {
  ({ default: worker } = await import('../i18n/src/editor-worker/worker.mjs'));
  signingKeys = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256'
    },
    true,
    ['sign', 'verify']
  );
  publicKey = { ...await crypto.subtle.exportKey('jwk', signingKeys.publicKey), kid: 'test-key' };
});

async function signIn(fields = {}) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'RS256', kid: publicKey.kid });
  const claims = encode({
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: 'editor-uid',
    auth_time: now,
    iat: now,
    exp: now + 3600,
    ...fields
  });
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5', signingKeys.privateKey, Buffer.from(`${header}.${claims}`)
  );

  return `${header}.${claims}.${Buffer.from(signature).toString('base64url')}`;
}

function respondToGitHub(t, respond, readAccount = () => accountDocument({ integerValue: '1' })) {
  t.mock.method(globalThis, 'fetch', (input, options) => {
    const url = new URL(input);
    assert.equal(options.redirect, 'manual');
    if (url.hostname === 'www.googleapis.com') {
      return Response.json({ keys: [publicKey] }, { headers: { 'Cache-Control': 'max-age=300' } });
    }

    if (url.hostname === 'firestore.googleapis.com') {
      const token = options.headers.Authorization;
      assert.match(token, /^Bearer ey/);
      const { sub } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
      assert.equal(url.pathname, `/v1/projects/${projectId}/databases/(default)/documents/users/${sub}`);
      assert.equal(url.searchParams.get('mask.fieldPaths'), 'account.INTERNAL.roleTemplateId');
      assert.equal(options.cache, 'no-store');

      return readAccount(sub);
    }

    assert.equal(url.origin, 'https://api.github.com');
    assert.ok(url.pathname.startsWith(`${repo}/`));
    assert.equal(options.headers.Authorization, 'Bearer test-secret');

    return respond(url.pathname.slice(repo.length + 1), url.searchParams, options);
  });
}

function editorRequest(resource, token, method = 'GET', body) {
  return new Request(`${workerUrl}/api/translation-editor${repo}/${resource}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: body && JSON.stringify(body)
  });
}

test('locale files remain public and the editor answers CORS preflights', async () => {
  const asset = await worker.fetch(new Request(`${workerUrl}/nl.json`), env);
  assert.deepEqual(await asset.json(), { translated: 'Hallo' });

  const response = await worker.fetch(editorRequest('pulls', null, 'OPTIONS'), env);
  assert.equal(response.status, 204);
  assert.match(response.headers.get('Access-Control-Allow-Headers'), /Authorization/);
});

test('rejects missing, invalid and unauthorized Firebase logins before calling GitHub', async (t) => {
  let githubCalls = 0;
  let accountReads = 0;
  respondToGitHub(t, () => {
    githubCalls += 1;
    return Response.json({});
  }, (uid) => {
    accountReads += 1;
    assert.equal(uid, 'other-uid');
    return new Response(null, { status: 404 });
  });
  const token = await signIn();
  const [header, claims] = token.split('.');
  const expired = Math.floor(Date.now() / 1000) - 1;
  const cases = [
    [undefined, 401],
    [`${header}.${claims}.Zm9yZ2Vk`, 401],
    [await signIn({ aud: 'other-project' }), 401],
    [await signIn({ exp: expired }), 401],
    [await signIn({ sub: 'other-uid' }), 403]
  ];

  for (const [credential, status] of cases) {
    const response = await worker.fetch(editorRequest('pulls?state=open&base=main', credential), env);
    assert.equal(response.status, status);
  }
  assert.equal(githubCalls, 0);
  assert.equal(accountReads, 1);
});

test('uses the current Firestore role and denies GitHub access when the account read fails', async (t) => {
  let githubCalls = 0;
  let accountResult;
  respondToGitHub(t, () => {
    githubCalls += 1;
    return Response.json([]);
  }, () => accountResult());

  const token = await signIn();
  const request = () => editorRequest('pulls?state=open&base=main', token);

  for (const role of [{ integerValue: '1' }, { stringValue: '1' }]) {
    accountResult = () => accountDocument(role);
    assert.equal((await worker.fetch(request(), env)).status, 200);
  }

  for (const scenario of [
    () => accountDocument({ integerValue: '50' }),
    () => accountDocument({ integerValue: '1' }, 'INTERNAL_EXCELLIS'),
    () => new Response(null, { status: 403 })
  ]) {
    accountResult = scenario;
    assert.equal((await worker.fetch(request(), env)).status, 403);
  }

  accountResult = () => new Response(null, { status: 503 });
  assert.equal((await worker.fetch(request(), env)).status, 503);
  assert.equal(githubCalls, 2);
});

test('rejects GitHub redirects without forwarding the location', async (t) => {
  respondToGitHub(t, () => Response.redirect('https://redirect.example.test'));
  const request = editorRequest('pulls?state=open&base=main', await signIn());

  const response = await worker.fetch(request, env);

  assert.equal(response.status, 502);
  assert.equal(response.headers.has('Location'), false);
});

test('loads large editor files through their GitHub descriptor and keeps the response private', async (t) => {
  const requests = [];
  respondToGitHub(t, (resource, query, options) => {
    requests.push(resource);
    if (resource.startsWith('contents/')) {
      assert.equal(query.get('ref'), 'main');
      assert.equal(options.headers.Accept, 'application/vnd.github.object+json');
      return Response.json({ sha, content: '', encoding: 'none' });
    }

    return Response.json({ content: 'e30=', encoding: 'base64' });
  });

  const resource = 'contents/i18n/artifacts/generated/registry.json';
  const response = await worker.fetch(editorRequest(`${resource}?ref=main`, await signIn()), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { sha, content: 'e30=', encoding: 'base64' });
  assert.deepEqual(requests, [resource, `git/blobs/${sha}`]);
});

test('supports the existing upload, proposal branch, pull request and status flow', async (t) => {
  const outbound = [];
  respondToGitHub(t, (resource, query, options) => {
    outbound.push([resource, options.method]);
    if (resource === 'git/ref/heads/main') return Response.json({ object: { sha } });
    if (resource === 'git/refs') {
      assert.deepEqual(JSON.parse(options.body), { ref: `refs/heads/${branch}`, sha });
    }
    if (resource.endsWith('.yml/runs')) assert.equal(query.get('branch'), branch);

    return Response.json({}, { status: options.method === 'GET' ? 200 : 201 });
  });
  const token = await signIn();
  const path = `contents/i18n/uploads/incoming/${uploadId}.json`;
  const content = Buffer.from(JSON.stringify({
    version: 1, source: 'frontend-editor', entries: [{ nl: 'Test' }]
  })).toString('base64');
  const cases = [
    [path, 'PUT', { branch: 'main', content, message: 'Save' }, 201],
    ['git/refs', 'POST', { ref: `refs/heads/${branch}`, sha: 'b'.repeat(40) }, 201],
    [path, 'PUT', { branch, content, message: 'Propose' }, 201],
    ['pulls', 'POST', { base: 'main', head: branch, title: 'Proposal', body: 'Test' }, 201],
    ['pulls?state=open&base=main', 'GET', undefined, 200],
    [`actions/workflows/processTranslationUploads.yml/runs?branch=${branch}`, 'GET', undefined, 200],
    ['actions/runs/123', 'GET', undefined, 200]
  ];

  for (const [resource, method, body, status] of cases) {
    assert.equal((await worker.fetch(editorRequest(resource, token, method, body), env)).status, status);
  }
  assert.equal(outbound.length, cases.length + 1);
});

test('rejects unrelated repository operations even for approved users', async (t) => {
  let githubCalls = 0;
  respondToGitHub(t, () => {
    githubCalls += 1;
    return Response.json({});
  });
  const token = await signIn();
  const forbidden = [
    ['contents/.github/workflows/buildTranslations.yml', 'PUT', { branch: 'main', content: 'e30=', message: 'Change' }],
    [`git/blobs/${sha}`, 'GET'],
    ['git/refs', 'POST', { ref: 'refs/heads/unrelated', sha }],
    ['actions/workflows/processTranslationUploads.yml/dispatches', 'POST', { ref: 'main' }],
    ['contents/i18n/artifacts/generated/registry.json?ref=unrelated', 'GET']
  ];

  for (const [resource, method, body] of forbidden) {
    assert.equal((await worker.fetch(editorRequest(resource, token, method, body), env)).status, 404);
  }
  assert.equal(githubCalls, 0);
});
