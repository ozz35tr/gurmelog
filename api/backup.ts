import type { UnifiedRequest, UnifiedResponse } from '../server/httpUtils.js';
import { handleBackup } from '../server/apiHandlers.js';

export default async function handler(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  await handleBackup(req, res);
}
