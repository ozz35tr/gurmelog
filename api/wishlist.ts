import type { UnifiedRequest, UnifiedResponse } from '../server/httpUtils.js';
import { handleWishlist } from '../server/apiHandlers.js';

export default async function handler(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  await handleWishlist(req, res);
}
