import type { UnifiedRequest, UnifiedResponse } from '../server/httpUtils.js';
import { handleResolveDispatch } from '../server/externalResolvers.js';

export default async function handler(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  await handleResolveDispatch(req, res);
}
