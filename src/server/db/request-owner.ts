import { getOwner, withOwnerCookie } from '@/server/identity/owner';
import { toErrorResponse } from '@/server/db/repository';

/** Run a route with the request's signed server-issued owner identity. */
export async function withRequestOwner(
  request: Request,
  handler: (ownerId: string) => Promise<Response>,
): Promise<Response> {
  let owner: Awaited<ReturnType<typeof getOwner>>;
  try {
    owner = await getOwner(request);
  } catch (error) {
    return toErrorResponse(error);
  }

  try {
    return withOwnerCookie(await handler(owner.ownerId), owner);
  } catch (error) {
    return withOwnerCookie(toErrorResponse(error), owner);
  }
}
