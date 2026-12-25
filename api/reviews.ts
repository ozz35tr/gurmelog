import type { UnifiedRequest, UnifiedResponse } from '../server/httpUtils.js';
import { handleReviewsDispatch } from '../server/apiHandlers.js';

export default async function handler(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  await handleReviewsDispatch(req, res);
}
