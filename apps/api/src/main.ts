import "@open-triage/contracts/runtime-node/check";
import "dotenv/config";
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import { validateAuthenticationThrottleConfiguration } from "./sessions/authentication-throttle.js";
import { securityHeaders } from "./security-headers.js";
import { configureRequestBodies } from "./request-bodies.js";
import { PlatformErrorFilter } from "./platform-error.filter.js";
import { agencyContextMiddleware } from "./sessions/agency-context.middleware.js";
import { AgencyDirectoryService } from "./sessions/agency-directory.service.js";

async function bootstrap() {
  validateAuthenticationThrottleConfiguration();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  const trustProxyHops = Number(process.env.AUTH_TRUST_PROXY_HOPS ?? 0);
  if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0 || trustProxyHops > 10) {
    throw new Error("AUTH_TRUST_PROXY_HOPS must be an integer between 0 and 10");
  }
  app.set("trust proxy", trustProxyHops);
  app.use(securityHeaders);
  app.use(agencyContextMiddleware);
  configureRequestBodies(app);
  app.setGlobalPrefix("api");
  app.useGlobalFilters(new PlatformErrorFilter());
  app.enableCors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      void app.get(AgencyDirectoryService).allowsOrigin(origin).then((allowed) => callback(null, allowed))
        .catch(() => callback(null, false));
    },
    exposedHeaders: ["ETag"],
    credentials: true,
  });
  await app.listen(Number(process.env.PORT ?? 3001));
}

void bootstrap();
