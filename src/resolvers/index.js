import Resolver from '@forge/resolver';
import api, { route, fetch, storage } from '@forge/api';

const resolver = new Resolver();

// ─── Constants ───────────────────────────────────────────────────────────────
const SF_CONFIG_KEY   = 'sf_config';
const SF_TOKEN_KEY    = 'sf_oauth_token';
const SF_CONN_STATUS  = 'sf_conn_status'; // NEW: tracks live connection health

// ─── ADF helper ──────────────────────────────────────────────────────────────
const adfToPlainText = (adf) => {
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
const markConnected    = () => storage.set(SF_CONN_STATUS, 'connected');
const markDisconnected = () => storage.set(SF_CONN_STATUS, 'disconnected');

// ─── Token helpers ────────────────────────────────────────────────────────────
const fetchFreshToken = async (config) => {
  const { sfLoginUrl, clientId, clientSecret } = config;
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
    throw new Error(`SF Auth failed: ${err}`);
  }
  const data = await response.json();
  if (!data.access_token) throw new Error(`No access token: ${JSON.stringify(data)}`);
  await storage.set(SF_TOKEN_KEY, data.access_token);
  console.log('SF token: fetched and cached');
  return data.access_token;
};

const getCachedOrFreshToken = async (config) => {
  const cached = await storage.get(SF_TOKEN_KEY);
  if (cached) {
    console.log('SF token: cache hit');
    return cached;
  }
  return fetchFreshToken(config);
};

const invalidateCachedToken = () => storage.delete(SF_TOKEN_KEY);

// ─── SF API call helper ───────────────────────────────────────────────────────
const callAgentforce = async (endpoint, token, body) => {
  return fetch(`${endpoint}/services/apexrest/Agentforce`, {
    method: 'POST',
    headers: {
      'Content-Type':  'application/json',
      'Authorization': `Bearer ${token}`
    },
    body: JSON.stringify(body)
  });
};

// ─── Background SF dispatch (with proper 401 retry + connection tracking) ─────
const dispatchToSalesforce = async (config, token, body) => {
  try {
    let sfRes = await callAgentforce(config.sfEndpoint, token, body);

    if (sfRes.status === 401) {
      await invalidateCachedToken();
      try {
        const freshToken = await fetchFreshToken(config);
        sfRes = await callAgentforce(config.sfEndpoint, freshToken, body);
      } catch (e) {
        await markDisconnected();
        return false; // ← auth failed
      }
    }

    if (!sfRes.ok) {
      if (sfRes.status === 401 || sfRes.status === 403) await markDisconnected();
      return false; // ← SF rejected it
    }

    await markConnected();
    return true; // ← all good

  } catch (err) {
    console.error('SF call failed:', err.message);
    return false;
  }
};

// ─── Resolvers ───────────────────────────────────────────────────────────────

resolver.define('getConfig', async () => {
  const [config, connStatus] = await Promise.all([
    storage.get(SF_CONFIG_KEY),
    storage.get(SF_CONN_STATUS)   // NEW: read live connection health
  ]);

  if (!config) return { status: 'not_configured' };

  return {
    status:       'configured',
    // NEW: 'connected' | 'disconnected' | null (null = never attempted yet)
    connStatus:   connStatus || null,
    sfLoginUrl:   config.sfLoginUrl,
    sfEndpoint:   config.sfEndpoint,
    clientId:     config.clientId,
    clientSecret: '••••••••••••••••'
  };
});

resolver.define('saveConfig', async ({ payload }) => {
  const { sfLoginUrl, sfEndpoint, clientId, clientSecret } = payload;
  if (!sfLoginUrl || !sfEndpoint || !clientId || !clientSecret) {
    return { status: 'error', error: 'All fields are required' };
  }
  try {
    await invalidateCachedToken();
    await fetchFreshToken({ sfLoginUrl, clientId, clientSecret });
  } catch (err) {
    await markDisconnected();
    return { status: 'error', error: `Credential test failed: ${err.message}` };
  }
  await storage.set(SF_CONFIG_KEY, { sfLoginUrl, sfEndpoint, clientId, clientSecret });
  await markConnected(); // NEW: mark connected on successful save
  return { status: 'success' };
});

resolver.define('executeTask', async ({ payload }) => {
  const { issueKey } = payload;
  try {
    const [config, issueRes] = await Promise.all([
      storage.get(SF_CONFIG_KEY),
      api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}`)
    ]);

    if (!config) {
      return { status: 'error', error: 'Salesforce not configured. Ask admin to set up Agentforce Settings.' };
    }

    const issueData   = await issueRes.json();
    const summary     = issueData.fields.summary;
    const description = adfToPlainText(issueData.fields.description);

    const rawAttachments = issueData.fields?.attachment || [];
    const attachments    = [];

    for (const att of rawAttachments) {
      if (att.size > 5 * 1024 * 1024) {
        console.log(`Skipping [${att.filename}] — exceeds 5 MB`);
        continue;
      }
      try {
        const fileRes = await api.asApp().requestJira(
          route`/rest/api/3/attachment/content/${att.id}`
        );
        const buffer = await fileRes.arrayBuffer();
        const base64 = Buffer.from(buffer).toString('base64');
        attachments.push({ fileName: att.filename, mimeType: att.mimeType, base64Content: base64 });
      } catch (err) {
        console.error(`Failed to fetch attachment [${att.filename}]: ${err.message}`);
      }
    }

    const body  = { issueKey, summary, description, attachments };
    const token = await getCachedOrFreshToken(config);
    const success = await dispatchToSalesforce(config, token, body);

    if (!success) {
      return { status: 'error', error: '❌ Org may be disconnected. Check Agentforce Settings.' };
    }

    return { status: 'success', message: '⏳ Agentforce is working on your task. Result will be posted shortly.' };

  } catch (err) {
    console.error('executeTask failed:', err);
    if (err.message?.includes('SF Auth failed') || err.message?.includes('No access token')) {
      await markDisconnected();
    }
    return { status: 'error', error: err.message };
  }
});

// ─── NEW: Poll Jira issue property for deployment status ─────────────────────
resolver.define('getDeploymentStatus', async ({ payload }) => {
  const { issueKey } = payload;
  
  try {
    // Read the deployment status from Jira issue property
    const propertyRes = await api.asApp().requestJira(
      route`/rest/api/3/issue/${issueKey}/properties/agentforce-deploy-status`
    );
    
    if (propertyRes.status === 404) {
      // Property doesn't exist yet — deployment still in progress
      return { status: 'pending' };
    }
    
    if (propertyRes.status !== 200) {
      throw new Error(`Failed to fetch status: ${propertyRes.status}`);
    }
    
    const data = await propertyRes.json();
    
    
    return {
      status:   data.value.status,   // 'success' | 'error'
      message:  data.value.message,
      deployId: data.value.deployId,
      timestamp: data.value.timestamp
    };
    
  } catch (err) {
    console.error('getDeploymentStatus failed:', err);
    return { status: 'error', message: 'Failed to check deployment status' };
  }
});

export const handler = resolver.getDefinitions();