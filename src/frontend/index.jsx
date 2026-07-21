import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text } from '@forge/react';
import { invoke, view } from '@forge/bridge';

const App = () => {
  const [status, setStatus]   = useState('sending');
  const [message, setMessage] = useState('');
  const [issueKey, setIssueKey] = useState(null);

  useEffect(() => {
    const execute = async () => {
      try {
        const context  = await view.getContext();
        const key      = context.extension.issue.key;
        setIssueKey(key);
        
        const sentAt = Date.now();
        const result = await invoke('executeTask', { issueKey: key });

        if (result.status === 'success') {
          setStatus('processing');
          setMessage(result.message || 'Task sent to Salesforce. Waiting for result...');

          // Start polling for status updates
          startPolling(key, sentAt);
        } else if (result.error?.includes('not configured')) {
          setStatus('not_configured');
          setMessage(result.error);
        } else {
          setStatus('error');
          setMessage(result.error || 'Something went wrong.');
        }
      } catch (err) {
        setStatus('error');
        setMessage(err.message);
      }
    };
    execute();
  }, []);

  const startPolling = (key, sentAt) => {
    // Record the time we sent the ticket to Salesforce.
    // We only show a status result if its timestamp is AFTER
    // this send time — this prevents showing a stale result
    // from a previous deploy of the same ticket.
    let stopped = false;

    const pollInterval = setInterval(async () => {
      if (stopped) return;
      try {
        const statusUpdate = await invoke('getDeploymentStatus', { issueKey: key });

        // Still pending — keep polling
        if (statusUpdate.status === 'pending') return;

        // Result exists but it is from a previous deploy — keep polling
        if (statusUpdate.timestamp && statusUpdate.timestamp < (sentAt - 2000)) {
          console.log('Stale result detected, ignoring. Result ts:', statusUpdate.timestamp, 'Sent at:', sentAt);
          return;
        }

        // Fresh result — show it and stop polling
        stopped = true;
        clearInterval(pollInterval);

        const finalOutcome = statusUpdate.outcome || statusUpdate.status;

        if (finalOutcome === 'success') {
          setStatus('success');
          setMessage(statusUpdate.message || '✅ Successfully deployed!');
        } else if (finalOutcome === 'skipped') {
          setStatus('skipped');
          setMessage(statusUpdate.message || 'ℹ️ Deployment skipped: metadata already exists.');
        } else if (finalOutcome === 'error') {
          setStatus('error');
          setMessage(statusUpdate.message || '❌ Deployment failed');
        }

      } catch (err) {
        console.error('Polling error:', err);
      }
    }, 3000);

    // Stop polling after 5 minutes
    setTimeout(() => {
      if (!stopped) {
        stopped = true;
        clearInterval(pollInterval);
        setStatus('timeout');
        setMessage('⏱️ Deployment is taking longer than expected. Check Salesforce.');
      }
    }, 5 * 60 * 1000);
  };

  if (status === 'sending')        return <Text>⏳ Sending to Salesforce...</Text>;
  if (status === 'processing')     return <Text>⏳ {message}</Text>;
  if (status === 'not_configured') return <Text>⚠️ {message} — Go to Apps → ForgeForce Settings</Text>;
  if (status === 'error')          return <Text>❌ {message}</Text>;
  if (status === 'timeout')        return <Text>⏱️ {message}</Text>;
  if (status === 'skipped') return <Text>ℹ️ {message}</Text>;
  return                                  <Text>✅ {message}</Text>;
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);