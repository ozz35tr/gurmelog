import type { UnifiedRequest, UnifiedResponse } from '../server/httpUtils.js';
import { handleAdminDispatch } from '../server/apiHandlers.js';

export default async function handler(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  await handleAdminDispatch(req, res);
}
