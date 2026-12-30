const gateway = 'https://cinevault-metadata.hopefulagate5.chatgpt.site/v1/tmdb/';
const metadataEndpoint = /^(?:configuration|search\/(?:movie|tv)|find\/tt\d{7,10}|movie\/[1-9]\d{0,9}(?:\/(?:images|videos))?|tv\/[1-9]\d{0,9})$/;

async function requestMetadata(fetcher, endpoint, params) {
  if (typeof endpoint !== 'string' || !metadataEndpoint.test(endpoint) ||
      !params || typeof params !== 'object' || Array.isArray(params)) {
    throw Error('Invalid metadata request.');
  }
  const entries = Object.entries(params);
  if (entries.length > 4 || entries.some(([key, value]) =>
    !/^(?:query|year|first_air_date_year|include_adult|append_to_response|include_image_language|external_source)$/.test(key) ||
    !['string', 'number'].includes(typeof value) || String(value).length > 256)) {
    throw Error('Invalid metadata parameters.');
  }

  const url = new URL(endpoint, gateway);
  for (const [key, value] of entries) url.searchParams.set(key, value);
  const response = await fetcher(url.href, {
    headers: { Accept: 'application/json' },
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(18000)
  });
  if (!response.ok) {
    const retry = response.headers.get('Retry-After');
    await response.body?.cancel();
    return { status: response.status, retryAfter: /^\d{1,2}$/.test(retry || '') ? Number(retry) : 0 };
  }
  if (!response.headers.get('Content-Type')?.toLowerCase().includes('application/json')) {
    await response.body?.cancel();
    throw Error('Metadata service returned an invalid response.');
  }
  return { status: response.status, data: await response.json() };
}

module.exports = { requestMetadata };
