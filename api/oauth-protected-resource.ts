import type { VercelRequest, VercelResponse } from '@vercel/node';
import { loadConfig } from '../src/config.js';
import {
  handleConfigError,
  handleOAuthMetadataRequest,
} from '../src/transports/http.js';

export default function handler(
  req: VercelRequest,
  res: VercelResponse
): void {
  try {
    handleOAuthMetadataRequest(req, res, loadConfig());
  } catch (error) {
    handleConfigError(req, res, error);
  }
}
