import type { UnifiedRequest, UnifiedResponse } from '../server/httpUtils.js';
import { handleFavorites } from '../server/apiHandlers.js';

export default async function handler(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  await handleFavorites(req, res);
}
