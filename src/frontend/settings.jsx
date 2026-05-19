import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Button, TextArea, SectionMessage } from '@forge/react';
import { invoke } from '@forge/bridge';

const Settings = () => {
  const [status, setStatus]         = useState('loading');
  const [message, setMessage]       = useState('');
  const [configured, setConfigured] = useState(false);

  const [sfLoginUrl, setSfLoginUrl]     = useState('https://login.salesforce.com');
  const [sfEndpoint, setSfEndpoint]     = useState('');
  const [clientId, setClientId]         = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [connStatus, setConnStatus] = useState(null);

  useEffect(() => {
    invoke('getConfig').then(result => {
      if (result.status === 'configured') {
        setConfigured(true);
        setConnStatus(result.connStatus);
        setSfLoginUrl(result.sfLoginUrl || 'https://login.salesforce.com');
        setSfEndpoint(result.sfEndpoint || '');
        setClientId(result.clientId || '');
      }
      setStatus('ready');
    }).catch(() => setStatus('ready'));
  }, []);

  const handleSave = async () => {
    if (!sfLoginUrl || !sfEndpoint || !clientId || !clientSecret) {
      setMessage('error:All fields are required.');
      return;
    }
    setStatus('saving');
    setMessage('info:Testing connection and saving...');
    try {
      const result = await invoke('saveConfig', {
        sfLoginUrl, sfEndpoint, clientId, clientSecret
      });
      if (result.status === 'success') {
        setConfigured(true);
        setMessage('success:Connected to Salesforce! Settings saved.');
      } else {
        setMessage('error:' + result.error);
      }
    } catch (err) {
      setMessage('error:' + err.message);
    }
    setStatus('ready');
  };

  const [msgType, msgText] = message ? message.split(':') : ['', ''];

  if (status === 'loading') return <Text>Loading...</Text>;

  return (
    <>
      <Text>Agentforce — Salesforce Configuration</Text>

      {configured && (
        connStatus === 'disconnected'
          ? <Text>Status: Disconnected ⚠️ — Re-enter your Consumer Secret and save to reconnect.</Text>
          : connStatus === 'connected'
            ? <Text>Status: Connected ✅</Text>
            : <Text>Status: Unknown — send a ticket to verify connection.</Text>
      )}

      {message && (
        <SectionMessage
          appearance={msgType === 'success' ? 'confirmation' : msgType === 'error' ? 'error' : 'information'}
          title={msgText}
        />
      )}

      <Text>Salesforce Login URL</Text>
      <TextArea
        value={sfLoginUrl}
        onChange={e => setSfLoginUrl(e.target.value)}
        placeholder="https://login.salesforce.com"
        resize="none"
      />

      <Text>Salesforce Org URL</Text>
      <TextArea
        value={sfEndpoint}
        onChange={e => setSfEndpoint(e.target.value)}
        placeholder="https://yourorg.my.salesforce.com"
        resize="none"
      />

      <Text>Consumer Key (Client ID)</Text>
      <TextArea
        value={clientId}
        onChange={e => setClientId(e.target.value)}
        placeholder="3MVG97..."
        resize="none"
      />

      <Text>Consumer Secret</Text>
      <TextArea
        value={clientSecret}
        onChange={e => setClientSecret(e.target.value)}
        placeholder={configured ? '(enter to update)' : '5134CED...'}
        resize="none"
      />

      <Button
        appearance="primary"
        onClick={handleSave}
        isDisabled={status === 'saving'}
      >
        {status === 'saving' ? 'Saving...' : 'Save & Test Connection'}
      </Button>
    </>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Settings />
  </React.StrictMode>
);