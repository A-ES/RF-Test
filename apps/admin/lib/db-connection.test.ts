import { describe, expect, it } from "vitest";
import { resolveDatabaseUrl } from "@rf-intelligence/db";

describe("SEC-24: resolveDatabaseUrl connection string isolation", () => {
  it("throws when RF_APP=admin and ADMIN_DATABASE_URL is missing", () => {
    const env: NodeJS.ProcessEnv = {
      RF_APP: "admin",
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://tenant:pw@localhost:5432/db",
    };

    expect(() => resolveDatabaseUrl(env)).toThrow(
      "ADMIN_DATABASE_URL is not set. The admin app requires ADMIN_DATABASE_URL to be set in environment variables.",
    );
  });

  it("admin app uses ADMIN_DATABASE_URL in production", () => {
    const env: NodeJS.ProcessEnv = {
      RF_APP: "admin",
      NODE_ENV: "production",
      ADMIN_DATABASE_URL: "postgresql://rf_admin_app:secret@db:5432/postgres",
      DATABASE_URL: "postgresql://tenant:pw@localhost:5432/db",
    };

    expect(resolveDatabaseUrl(env)).toBe(
      "postgresql://rf_admin_app:secret@db:5432/postgres",
    );
  });

  it("admin app prefers ADMIN_DATABASE_URL_LOCAL in non-production", () => {
    const env: NodeJS.ProcessEnv = {
      RF_APP: "admin",
      NODE_ENV: "development",
      ADMIN_DATABASE_URL_LOCAL: "postgresql://rf_admin_app:local@localhost:5432/postgres",
      ADMIN_DATABASE_URL: "postgresql://rf_admin_app:prod@db:5432/postgres",
    };

    expect(resolveDatabaseUrl(env)).toBe(
      "postgresql://rf_admin_app:local@localhost:5432/postgres",
    );
  });

  it("dashboard app uses DATABASE_URL in production", () => {
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://dashboard_user:tenant_pw@localhost:5432/tenant_db",
    };

    expect(resolveDatabaseUrl(env)).toBe(
      "postgresql://dashboard_user:tenant_pw@localhost:5432/tenant_db",
    );
  });

  it("dashboard app throws if DATABASE_URL matches ADMIN_DATABASE_URL", () => {
    const adminUrl = "postgresql://rf_admin_app:secret@db:5432/postgres";
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      DATABASE_URL: adminUrl,
      ADMIN_DATABASE_URL: adminUrl,
    };

    expect(() => resolveDatabaseUrl(env)).toThrow(
      "Security violation: Dashboard cannot use ADMIN_DATABASE_URL",
    );
  });

  it("dashboard app throws if DATABASE_URL uses rf_admin_app role", () => {
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://rf_admin_app:secret@localhost:5432/tenant_db",
    };

    expect(() => resolveDatabaseUrl(env)).toThrow(
      "Security violation: Dashboard connection string cannot use the admin database role (rf_admin_app)",
    );
  });
});

