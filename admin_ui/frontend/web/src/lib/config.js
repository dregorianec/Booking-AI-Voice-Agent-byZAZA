import { api } from './api';
import yaml from 'js-yaml';

export const cloneConfig = (config) => JSON.parse(JSON.stringify(config ?? {}));

export const fetchYamlConfig = async () => {
  const response = await api.get('/api/config/yaml');
  const content = response.data?.content || '';
  let parsed = {};
  if (content.trim()) {
    parsed = yaml.load(content) || {};
  }
  return {
    ...response.data,
    parsed,
  };
};

export const saveYamlConfig = async (configOrYaml) => {
  const content = typeof configOrYaml === 'string'
    ? configOrYaml
    : yaml.dump(configOrYaml || {}, {
      noRefs: true,
      sortKeys: false,
      lineWidth: -1,
    });
  const response = await api.post('/api/config/yaml', { content });
  return response.data;
};

export const getWhatsAppCrmUrl = () => {
  const configured = import.meta.env?.VITE_WHATSAPP_CRM_URL;
  if (configured) {
    return configured;
  }
  if (typeof window === 'undefined') {
    return 'http://localhost:3010';
  }
  return `${window.location.protocol}//${window.location.hostname}:3010`;
};
