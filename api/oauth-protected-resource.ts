import type { VercelRequest, VercelResponse } from '@vercel/node';
import { loadConfig } from '../src/config.js';
import { handleOAuthMetadataRequest } from '../src/transports/http.js';

export default function handler(
  req: VercelRequest,
  res: VercelResponse
): void {
  handleOAuthMetadataRequest(req, res, loadConfig());
}
