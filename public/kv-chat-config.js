// Set the public server API URL here when website and backend have different hosts.
// This file is public. API keys must NEVER be added here.
export const kvApiBase=globalThis.location?.hostname.endsWith('.github.io')?'https://dtaas-kv-api.onrender.com/api/kv/':'';

