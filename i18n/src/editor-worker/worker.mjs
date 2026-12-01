import { hasTranslationEditorAccess } from './access.mjs';
import { verifyFirebaseUser } from './firebase.mjs';
import { forwardEditorRequest } from './github.mjs';

const editorPath = '/api/translation-editor/';
const repositoryPath = `${editorPath}repos/PRAxISDEVELOPMENT/mypraxis_translation_keys/`;
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS'
};

function editorResponse(body, status, contentType = 'application/json') {
  return new Response(body, {
    status,
    headers: { ...corsHeaders, 'Cache-Control': 'no-store', 'Content-Type': contentType }
  });
}

function editorError(status, message) {
  return editorResponse(JSON.stringify({ message }), status);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith(editorPath)) return env.ASSETS.fetch(request);
    if (request.method === 'OPTIONS') return editorResponse(null, 204);
    if (!pathname.startsWith(repositoryPath)) return editorError(404, 'Translation route not found');

    if (!env.FIREBASE_PROJECT_ID || !env.GITHUB_TOKEN) {
      return editorError(503, 'Translation editor is unavailable');
    }

    const authorization = request.headers.get('Authorization');
    const uid = await verifyFirebaseUser(authorization, env.FIREBASE_PROJECT_ID);
    if (!uid) return editorError(401, 'Please sign in again');

    try {
      if (!await hasTranslationEditorAccess(uid, env.FIREBASE_PROJECT_ID, authorization)) {
        return editorError(403, 'Translation editor access denied');
      }
    } catch {
      return editorError(503, 'Translation editor access is unavailable');
    }

    try {
      const response = await forwardEditorRequest(
        request, pathname.slice(repositoryPath.length), env.GITHUB_TOKEN
      );
      if (!response) return editorError(404, 'Translation route not found');

      return editorResponse(
        response.body, response.status, response.headers.get('Content-Type') || 'application/json'
      );
    } catch {
      return editorError(502, 'Translation repository is unavailable');
    }
  }
};
