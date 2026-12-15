import type { IncomingMessage } from "node:http";
import type { NestExpressApplication } from "@nestjs/platform-express";

/** JSON commands only. In particular, browser form posts must not create sessions. */
export function configureRequestBodies(app: NestExpressApplication): void {
  // Apply the smaller limit before login, enrollment or any credential checks.
  // Express skips subsequent parsers once the request stream has been consumed.
  app.useBodyParser("json", {
    limit: "32kb",
    type: (request: IncomingMessage) =>
      /^\/api\/(?:sessions|installations)(?:[/?]|$)/i.test(request.url ?? "") &&
      request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() === "application/json",
  });
  // Photos and fully populated NEMSIS encounter documents can be large.
  app.useBodyParser("json", { limit: "64mb" });
}
