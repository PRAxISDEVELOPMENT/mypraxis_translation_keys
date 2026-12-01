const repoUrl = 'https://api.github.com/repos/PRAxISDEVELOPMENT/mypraxis_translation_keys';
const sourceFile = 'i18n/source/translations.json';
const editorFiles = new Set([
  sourceFile,
  'i18n/artifacts/generated/registry.json',
  'i18n/artifacts/generated/keys.json',
  'i18n/artifacts/generated/namespaces.json',
  'i18n/artifacts/generated/applications.json'
]);
const uploadPath = /^i18n\/uploads\/incoming\/(translation-\d{14}-[a-z0-9]{1,6})\.json$/;
const proposalBranch = /^translation_proposals\/translation-\d{14}-[a-z0-9]{1,6}$/;
const digest = /^[a-f0-9]{40}$/;
const workflowRuns = /^actions\/workflows\/(?:buildTranslations|processTranslationUploads)\.yml\/runs$/;

function isEditorBranch(branch) {
  return branch === 'main' || proposalBranch.test(branch || '');
}

async function requestGitHub(token, resource, method = 'GET', body, accept = 'application/vnd.github+json') {
  const response = await fetch(`${repoUrl}/${resource}`, {
    method,
    cache: 'no-store',
    redirect: 'manual',
    headers: {
      Accept: accept,
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'MyPRAxIS-Translation-Editor',
      ...(body && { 'Content-Type': 'application/json' })
    },
    body: body && JSON.stringify(body)
  });

  if (response.status >= 300 && response.status < 400) {
    throw new Error('Unexpected redirect from GitHub');
  }

  return response;
}

async function getEditorFile(token, resource, ref) {
  const response = await requestGitHub(
    token, `${resource}?ref=${encodeURIComponent(ref)}`,
    'GET', undefined, 'application/vnd.github.object+json'
  );
  if (!response.ok) return response;

  const descriptor = await response.json();
  if (descriptor.content && descriptor.encoding === 'base64') return Response.json(descriptor);

  // GitHub omits inline content for large files, such as the translation registry.
  if (!digest.test(descriptor.sha || '')) throw new Error('Invalid GitHub file descriptor');

  const blob = await requestGitHub(token, `git/blobs/${descriptor.sha}`);
  if (!blob.ok) return blob;

  const { content, encoding } = await blob.json();
  return Response.json({ ...descriptor, content, encoding });
}

function readGitHub(token, resource, params) {
  if (resource.startsWith('contents/') && editorFiles.has(resource.slice(9))) {
    const ref = params.get('ref') || 'main';
    return ref === 'main' ? getEditorFile(token, resource, ref) : null;
  }

  if (resource === 'git/ref/heads/main' || /^(?:pulls|actions\/runs)\/\d+$/.test(resource)) {
    return requestGitHub(token, resource);
  }

  if (resource === 'pulls' && params.get('base') === 'main' && params.get('state') === 'open') {
    const head = params.get('head');
    const query = new URLSearchParams({ base: 'main', state: 'open', per_page: '50' });
    if (head) {
      const [owner, branch] = head.split(':');
      if (owner !== 'PRAxISDEVELOPMENT' || !proposalBranch.test(branch || '') || head !== `${owner}:${branch}`) {
        return null;
      }

      query.set('head', head);
    }

    return requestGitHub(token, `${resource}?${query}`);
  }

  if (workflowRuns.test(resource) && isEditorBranch(params.get('branch'))) {
    const query = new URLSearchParams({ branch: params.get('branch'), per_page: '20' });
    return requestGitHub(token, `${resource}?${query}`);
  }

  return null;
}

function isUploadContent(content) {
  try {
    const bytes = Uint8Array.from(atob(content), (byte) => byte.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    return payload.version === 1 && payload.source === 'frontend-editor' &&
      Array.isArray(payload.entries) && payload.entries.length > 0;
  } catch {
    return false;
  }
}

async function createBranch(token, ref) {
  const main = await requestGitHub(token, 'git/ref/heads/main');
  if (!main.ok) return main;

  const { object } = await main.json();
  if (!digest.test(object?.sha || '')) throw new Error('Invalid GitHub branch reference');

  return requestGitHub(token, 'git/refs', 'POST', { ref, sha: object.sha });
}

function writeGitHub(token, resource, method, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;

  if (method === 'POST' && resource === 'git/refs' && typeof body.ref === 'string' &&
      body.ref.startsWith('refs/heads/') && proposalBranch.test(body.ref.slice(11))) {
    return createBranch(token, body.ref);
  }

  if (method === 'POST' && resource === 'pulls' && body.base === 'main' &&
      proposalBranch.test(body.head || '') && typeof body.title === 'string' &&
      body.title.trim() && typeof body.body === 'string') {
    const { base, head, title, body: description } = body;
    return requestGitHub(token, resource, method, { base, head, title, body: description });
  }

  if (method !== 'PUT' || !resource.startsWith('contents/') ||
      typeof body.content !== 'string' || typeof body.message !== 'string') return null;

  const path = resource.slice(9);
  const { branch, content, message, sha } = body;
  const upload = uploadPath.exec(path);
  if (upload && (branch === 'main' || branch === `translation_proposals/${upload[1]}`) &&
      isUploadContent(content)) {
    return requestGitHub(token, resource, method, { branch, content, message });
  }

  if (path === sourceFile && branch === 'main' && digest.test(sha || '')) {
    return requestGitHub(token, resource, method, { branch, content, message, sha });
  }

  return null;
}

export async function forwardEditorRequest(request, resource, token) {
  if (request.method === 'GET') return readGitHub(token, resource, new URL(request.url).searchParams);
  if (!['POST', 'PUT'].includes(request.method)) return null;

  const limit = 8 * 1024 * 1024;
  if (Number(request.headers.get('Content-Length')) > limit) {
    return Response.json({ message: 'Translation request is too large' }, { status: 413 });
  }

  let body;
  try {
    const raw = await request.text();
    if (raw.length > limit) {
      return Response.json({ message: 'Translation request is too large' }, { status: 413 });
    }

    body = JSON.parse(raw);
  } catch {
    return Response.json({ message: 'Invalid translation request' }, { status: 400 });
  }

  return writeGitHub(token, resource, request.method, body);
}
