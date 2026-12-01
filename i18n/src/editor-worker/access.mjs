const firestoreUrl = 'https://firestore.googleapis.com/v1';

export async function hasTranslationEditorAccess(uid, projectId, authorization) {
  const userDocument = `${firestoreUrl}/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/users/${encodeURIComponent(uid)}`;
  const url = new URL(userDocument);
  url.searchParams.set('mask.fieldPaths', 'account.INTERNAL.roleTemplateId');

  const response = await fetch(url, {
    cache: 'no-store',
    redirect: 'manual',
    headers: { Authorization: authorization }
  });

  if ([401, 403, 404].includes(response.status)) return false;
  if (!response.ok) throw new Error('Firestore account unavailable');

  const { fields } = await response.json();
  const internal = fields?.account?.mapValue?.fields?.INTERNAL?.mapValue?.fields;
  const roleTemplateId = internal?.roleTemplateId;

  // MyPRAxIS maps template 1 on the INTERNAL account to internal_admin.
  return roleTemplateId?.integerValue === '1' || roleTemplateId?.stringValue === '1';
}
