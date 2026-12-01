const operatorsUrl = 'https://apiv2-internal.praxis-group.eu/crm/data/operators';

export async function hasTranslationEditorAccess(uid, authorization) {
  const response = await fetch(operatorsUrl, {
    cache: 'no-store',
    redirect: 'manual',
    headers: {
      Accept: 'application/json',
      Application: 'MYPRAXIS',
      Authorization: authorization
    }
  });

  if ([401, 403].includes(response.status)) return false;
  if (!response.ok) throw new Error('Operator directory unavailable');

  const operators = await response.json();
  if (!Array.isArray(operators)) throw new Error('Invalid operator directory response');

  // The PRAxIS operator template 1 maps to INTERNAL_ADMIN in the web app.
  return operators.some((operator) =>
    operator?.user_uuid === uid &&
    String(operator?.domain || '').trim().toLowerCase() === 'praxis-group.eu' &&
    (operator.role_template_id === 1 || operator.role_template_id === '1')
  );
}
