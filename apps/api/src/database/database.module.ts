import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

// Query logs include bound parameters, which can contain clinical and identity data.
export function databaseLoggingEnabled(environment: NodeJS.ProcessEnv): boolean {
  return environment.NODE_ENV === "development" && environment.DATABASE_LOGGING === "true";
}

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      useFactory: () => {
        const url = process.env.DATABASE_URL;

        if (!url) {
          throw new Error("DATABASE_URL is required to connect the OpenTriage API to Postgres");
        }

        return {
          type: "postgres" as const,
          url,
          synchronize: false,
          logging: databaseLoggingEnabled(process.env)
        };
      }
    })
  ],
  exports: [TypeOrmModule]
})
export class DatabaseModule {}
