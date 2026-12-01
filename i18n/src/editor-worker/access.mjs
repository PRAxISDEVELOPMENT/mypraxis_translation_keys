const operatorsUrl = 'https://apiv2-internal.praxis-group.eu/crm/data/operators';

export async function hasTranslationEditorAccess(uid, authorization) {
  let response;
  try {
    response = await fetch(operatorsUrl, {
      cache: 'no-store',
      redirect: 'manual',
      headers: {
        Accept: 'application/json',
        Application: 'MYPRAXIS',
        Authorization: authorization
      }
    });
  } catch (error) {
    console.error('Translation editor operator lookup: request failed', error?.name);
    throw error;
  }

  if ([401, 403].includes(response.status)) return false;
  if (!response.ok) {
    console.error('Translation editor operator lookup: upstream HTTP status', response.status);
    throw new Error('Operator directory unavailable');
  }

  let operators;
  try {
    operators = await response.json();
  } catch (error) {
    console.error('Translation editor operator lookup: unreadable JSON', error?.name);
    throw error;
  }
  if (!Array.isArray(operators)) {
    console.error('Translation editor operator lookup: unexpected JSON shape');
    throw new Error('Invalid operator directory response');
  }

  // The PRAxIS operator template 1 maps to INTERNAL_ADMIN in the web app.
  return operators.some((operator) =>
    operator?.user_uuid === uid &&
    String(operator?.domain || '').trim().toLowerCase() === 'praxis-group.eu' &&
    (operator.role_template_id === 1 || operator.role_template_id === '1')
  );
}
