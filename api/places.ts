import type { UnifiedRequest, UnifiedResponse } from '../server/httpUtils.js';
import { handlePlacesDispatch } from '../server/apiHandlers.js';

export default async function handler(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  await handlePlacesDispatch(req, res);
}
