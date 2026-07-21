import { fetch, storage } from '@forge/api';

// ─── Key helpers (per-user scoped) ───────────────────────────────────────────
export const SF_CONFIG_KEY  = (uid) => `sf_config_${uid}`;
export const SF_TOKEN_KEY   = (uid) => `sf_oauth_token_${uid}`;
export const SF_CONN_STATUS = (uid) => `sf_conn_status_${uid}`;

// ─── ADF helper ──────────────────────────────────────────────────────────────
export const adfToPlainText = (adf) => {
  if (!adf) return '';
  if (typeof adf === 'string') return adf;
  const extractText = (nodes) => {
    if (!nodes || !Array.isArray(nodes)) return '';
    return nodes.map(node => {
      if (node.type === 'text') return node.text || '';
      if (node.content) return extractText(node.content);
      return '';
    }).join(' ');
  };
  return extractText(adf.content).trim();
};

// ─── Connection status helpers ────────────────────────────────────────────────
export const markConnected    = (uid) => storage.set(SF_CONN_STATUS(uid), 'connected');
export const markDisconnected = (uid) => storage.set(SF_CONN_STATUS(uid), 'disconnected');

// ─── Token helpers ────────────────────────────────────────────────────────────
export const fetchFreshToken = async (config, uid) => {
  const { sfLoginUrl, clientId, clientSecret } = config;
  console.log(
    `SF token fetch start | user=${uid} | loginUrl=${sfLoginUrl} | clientIdSuffix=${clientId ? clientId.slice(-6) : 'missing'}`
  );
  const response = await fetch(`${sfLoginUrl}/services/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type:    'client_credentials',
      client_id:     clientId,
      client_secret: clientSecret
    }).toString()
  });
  if (!response.ok) {
    const err = await response.text();
    console.error(
      `SF token fetch failed | user=${uid} | status=${response.status} | body=${err}`
    );
    throw new Error(`SF Auth failed: ${err}`);
  }
  const data = await response.json();
  console.log(
    `SF token fetch success | user=${uid} | hasAccessToken=${Boolean(data.access_token)}`
  );
  if (!data.access_token) throw new Error(`No access token: ${JSON.stringify(data)}`);
  await storage.set(SF_TOKEN_KEY(uid), data.access_token);
  console.log(`SF token: fetched and cached for user ${uid}`);
  return data.access_token;
};

export const getCachedOrFreshToken = async (config, uid) => {
  const cached = await storage.get(SF_TOKEN_KEY(uid));
  if (cached) {
    console.log(`SF token: cache hit for user ${uid}`);
    return cached;
  }
  return fetchFreshToken(config, uid);
};

export const invalidateCachedToken = (uid) => storage.delete(SF_TOKEN_KEY(uid));

// ─── SF API call helper ───────────────────────────────────────────────────────
export const callAgentforce = async (endpoint, token, body) => {
  return fetch(`${endpoint}/services/apexrest/Agentforce`, {
    method: 'POST',
    headers: {
      'Content-Type':  'application/json',
      'Authorization': `Bearer ${token}`
    },
    body: JSON.stringify(body)
  });
};

// ─── Background SF dispatch ───────────────────────────────────────────────────
export const dispatchToSalesforce = async (config, token, body, uid) => {
  try {
    let sfRes = await callAgentforce(config.sfEndpoint, token, body);

    if (sfRes.status === 401) {
      await invalidateCachedToken(uid);
      try {
        const freshToken = await fetchFreshToken(config, uid);
        sfRes = await callAgentforce(config.sfEndpoint, freshToken, body);
      } catch (e) {
        await markDisconnected(uid);
        return false;
      }
    }

    if (!sfRes.ok) {
      if (sfRes.status === 401 || sfRes.status === 403) await markDisconnected(uid);
      return false;
    }

    await markConnected(uid);
    return true;

  } catch (err) {
    console.error('SF call failed:', err.message);
    return false;
  }
};
