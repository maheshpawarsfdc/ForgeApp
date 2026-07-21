import api, { route, storage } from '@forge/api';
import {
  SF_CONFIG_KEY,
  adfToPlainText,
  getCachedOrFreshToken,
  dispatchToSalesforce
} from './sfClient';

export const handler = async (event) => {
  const { issueKey, uid } = event.body;

  try {
    const [config, issueRes] = await Promise.all([
      storage.get(SF_CONFIG_KEY(uid)),
      api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}`)
    ]);

    if (!config) {
      console.error(`dispatch-consumer: no Salesforce config for user ${uid}`);
      return;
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
    const token = await getCachedOrFreshToken(config, uid);
    await dispatchToSalesforce(config, token, body, uid);

  } catch (err) {
    console.error('dispatch-consumer failed:', err);
  }
};
