import type { UnifiedRequest, UnifiedResponse } from '../server/httpUtils.js';
import { handleReviews } from '../server/apiHandlers.js';

export default async function handler(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  await handleReviews(req, res);
}
