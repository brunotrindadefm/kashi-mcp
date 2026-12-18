import type { VercelRequest, VercelResponse } from '@vercel/node';
import { loadConfig, type KashiMcpConfig } from '../src/config.js';
import {
  handleConfigError,
  handleMcpHttpRequest,
} from '../src/transports/http.js';

export const config = {
  maxDuration: 30,
};

export default async function handler(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  let appConfig: KashiMcpConfig;
  try {
    appConfig = loadConfig();
  } catch (error) {
    handleConfigError(req, res, error);
    return;
  }

  await handleMcpHttpRequest(req, res, appConfig);
}
