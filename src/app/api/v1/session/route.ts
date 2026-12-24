import { type NextRequest } from "next/server";
import { badRequest, forbidden } from "../../../../domain/errors.ts";
import {
  assertAllowedHostHeader,
  establishLocalSession,
  getAllowedLocalOrigin,
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  SESSION_COOKIE_NAME,
} from "../../../../security/local-request.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    assertAllowedHostHeader(request.headers);
    const origin = request.headers.get("origin")?.trim();
    if (!origin || origin !== getAllowedLocalOrigin()) {
      throw forbidden("Origin header is not an authorized loopback origin.");
    }
    const secFetchSite = request.headers.get("sec-fetch-site")?.trim();
    if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
      throw forbidden("Cross-site fetch metadata rejected.");
    }

    const body = await readBoundedJsonObject(request, 8 * 1024);
    if (body.launchToken !== undefined && typeof body.launchToken !== "string") {
      throw badRequest("launchToken must be a string.");
    }

    const session = establishLocalSession(request, body.launchToken);
    const response = jsonSuccess({ csrfToken: session.csrfToken, sessionActive: true }, 200);
    response.cookies.set(SESSION_COOKIE_NAME, session.cookieValue, {
      httpOnly: true,
      sameSite: "strict",
      path: "/",
      secure: false,
    });
    return response;
  } catch (error) {
    return jsonError(error);
  }
}
