import Resolver from '@forge/resolver';
import api, { route, storage } from '@forge/api';
import { Queue } from '@forge/events';
import {
  SF_CONFIG_KEY,
  SF_CONN_STATUS,
  markConnected,
  markDisconnected,
  fetchFreshToken,
  invalidateCachedToken
} from './sfClient';

const resolver = new Resolver();
const dispatchQueue = new Queue({ key: 'sf-dispatch-queue' });

// ─── Resolvers ───────────────────────────────────────────────────────────────

resolver.define('getConfig', async ({ context }) => {
  const uid = context.accountId;
  const [config, connStatus] = await Promise.all([
    storage.get(SF_CONFIG_KEY(uid)),
    storage.get(SF_CONN_STATUS(uid))
  ]);

  if (!config) return { status: 'not_configured' };

  return {
    status:       'configured',
    connStatus:   connStatus || null,
    sfLoginUrl:   config.sfLoginUrl,
    sfEndpoint:   config.sfEndpoint,
    clientId:     config.clientId,
    clientSecret: '••••••••••••••••'
  };
});

resolver.define('saveConfig', async ({ payload, context }) => {
  const uid = context.accountId;
  const { sfLoginUrl, sfEndpoint, clientId, clientSecret } = payload;
  console.log(
    `saveConfig invoked | user=${uid} | loginUrl=${sfLoginUrl} | endpoint=${sfEndpoint} | hasClientId=${Boolean(clientId)} | hasClientSecret=${Boolean(clientSecret)}`
  );
  if (!sfLoginUrl || !sfEndpoint || !clientId || !clientSecret) {
    console.warn(`saveConfig validation failed | user=${uid} | reason=missing_fields`);
    return { status: 'error', error: 'All fields are required' };
  }
  try {
    await invalidateCachedToken(uid);
    console.log(`saveConfig token cache cleared | user=${uid}`);
    await fetchFreshToken({ sfLoginUrl, clientId, clientSecret }, uid);
  } catch (err) {
    await markDisconnected(uid);
    console.error(`saveConfig credential test failed | user=${uid} | error=${err.message}`);
    return { status: 'error', error: `Credential test failed: ${err.message}` };
  }
  await storage.set(SF_CONFIG_KEY(uid), { sfLoginUrl, sfEndpoint, clientId, clientSecret });
  await markConnected(uid);
  console.log(`saveConfig success | user=${uid}`);
  return { status: 'success' };
});

resolver.define('executeTask', async ({ payload, context }) => {
  const uid = context.accountId;
  const { issueKey } = payload;
  try {
    const config = await storage.get(SF_CONFIG_KEY(uid));
    if (!config) {
      return { status: 'error', error: 'Salesforce not configured. Go to Apps → ForgeForce Settings to connect your org.' };
    }

    await dispatchQueue.push({ body: { issueKey, uid } });

    return { status: 'success', message: '⏳ ForgeForce is working on your task. Result will be posted shortly.' };

  } catch (err) {
    console.error('executeTask failed:', err);
    return { status: 'error', error: err.message };
  }
});

// ─── Poll Jira issue property for deployment status ───────────────────────────
resolver.define('getDeploymentStatus', async ({ payload }) => {
  const { issueKey } = payload;

  try {
    const propertyRes = await api.asApp().requestJira(
      route`/rest/api/3/issue/${issueKey}/properties/agentforce-deploy-status`
    );

    if (propertyRes.status === 404) return { status: 'pending' };
    if (propertyRes.status !== 200) {
      throw new Error(`Failed to fetch status: ${propertyRes.status}`);
    }

    const data = await propertyRes.json();
    const value = data.value || {};

    return {
      status: value.status,
      outcome: value.outcome || value.status, // backward compatible
      message: value.message,
      deployId: value.deployId,
      timestamp: value.timestamp
    };
  } catch (err) {
    console.error('getDeploymentStatus failed:', err);
    return { status: 'error', outcome: 'error', message: 'Failed to check deployment status' };
  }
});

export const handler = resolver.getDefinitions();
