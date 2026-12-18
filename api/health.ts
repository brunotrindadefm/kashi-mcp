import type { VercelRequest, VercelResponse } from '@vercel/node';
import { loadConfig } from '../src/config.js';
import {
  handleConfigError,
  handleHealthRequest,
} from '../src/transports/http.js';

export default function handler(
  req: VercelRequest,
  res: VercelResponse
): void {
  try {
    handleHealthRequest(req, res, loadConfig());
  } catch (error) {
    handleConfigError(req, res, error);
  }
}
