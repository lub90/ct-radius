import { describe, it, expect, vi, beforeEach } from "vitest";
import { CtGuestsModule } from "../../../../../src/core/modules/ct-guests/CtGuestsModule";
import type { ChurchToolsClientType } from "../../../../../src/core/churchtoolsSetup";
import pino from "pino";

describe("CtGuestsModule constructor", () => {
  let mockClient: ChurchToolsClientType;
  let mockLogger: pino.Logger;

  const baseConfig = {
    cachePath: "/tmp/test_cache.sqlite",
    vlansRequired: false,
  };

  beforeEach(() => {
    mockClient = {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    } as any;

    mockLogger = pino({ level: "silent" });
  });

  // ---------------------------------------------------------------------------
  // BASIC VALIDATION
  // ---------------------------------------------------------------------------
  it("creates instance with valid parameters", () => {
    const module = new CtGuestsModule(mockClient, baseConfig, mockLogger);

    expect(module).toBeInstanceOf(CtGuestsModule);
    expect(module.name).toBe("ct-guests");
  });

  it("exposes its cache path (item 10)", () => {
    expect(new CtGuestsModule(mockClient, baseConfig, mockLogger).cachePath).toBe("/tmp/test_cache.sqlite");
  });

  // ---------------------------------------------------------------------------
  // CONFIG VALIDATION (Zod)
  // ---------------------------------------------------------------------------
  it("throws on invalid configuration (generic invalid config error)", () => {
    const invalidConfig = {
      cachePath: "cache.db", // invalid: no .sqlite
      vlansRequired: false,
    };

    expect(
      () => new CtGuestsModule(mockClient, invalidConfig, mockLogger),
    ).toThrow("Invalid ct-guests configuration");
  });

  it("throws when cachePath is missing", () => {
    const configMissingCachePath = {
      vlansRequired: false,
    };

    expect(
      () => new CtGuestsModule(mockClient, configMissingCachePath, mockLogger),
    ).toThrow("Invalid ct-guests configuration");
  });

  it("throws when cachePath does not end with .sqlite", () => {
    const configBadCachePath = {
      ...baseConfig,
      cachePath: "/tmp/cache.db",
    };

    expect(
      () => new CtGuestsModule(mockClient, configBadCachePath, mockLogger),
    ).toThrow("Invalid ct-guests configuration");
  });

  it("trims cachePath before validation", () => {
    const configWithSpaces = {
      ...baseConfig,
      cachePath: "   /tmp/test_cache.sqlite   ",
    };

    const module = new CtGuestsModule(mockClient, configWithSpaces, mockLogger);
    expect(module).toBeInstanceOf(CtGuestsModule);
    // We don't assert internal config here; the fact that it didn't throw
    // proves trim + .sqlite validation worked.
  });

  it("rejects non-boolean vlansRequired", () => {
    const badConfig = {
      ...baseConfig,
      vlansRequired: "true" as any,
    };

    expect(
      () => new CtGuestsModule(mockClient, badConfig, mockLogger),
    ).toThrow("Invalid ct-guests configuration");
  });

  it("accepts vlansRequired=true", () => {
    const configWithVlansRequired = {
      ...baseConfig,
      vlansRequired: true,
      allowedVlans: [10],
    };

    const module = new CtGuestsModule(mockClient, configWithVlansRequired, mockLogger);
    expect(module).toBeInstanceOf(CtGuestsModule);
  });

  it("refuses cacheTimeout (removed after v1.1.0, #18)", () => {
    expect(() => new CtGuestsModule(mockClient, { ...baseConfig, cacheTimeout: 60 }, mockLogger))
      .toThrow(/cacheTimeout: removed after v1\.1\.0/);
  });

  it("defaults maxSnapshotAgeSeconds to 3600", () => {
    const internal = new CtGuestsModule(mockClient, baseConfig, mockLogger) as any;
    expect(internal.config.maxSnapshotAgeSeconds).toBe(3600);
  });

  it("refuses unknownNameSeconds (removed after v1.1.0, #18)", () => {
    expect(() => new CtGuestsModule(mockClient, { ...baseConfig, unknownNameSeconds: 900 }, mockLogger))
      .toThrow(/unknownNameSeconds: removed after v1\.1\.0/);
  });



  // ---------------------------------------------------------------------------
  // allowedVlans default & validation
  // ---------------------------------------------------------------------------
  it("defaults allowedVlans to [] when not provided", () => {
    const configWithoutAllowedVlans = {
      cachePath: "/tmp/test_cache.sqlite",
      vlansRequired: false,
    };

    const module = new CtGuestsModule(mockClient, configWithoutAllowedVlans, mockLogger);

    // @ts-expect-error accessing private config for verification
    expect(module.config.allowedVlans).toEqual([]);
  });

  it("accepts valid allowedVlans array", () => {
    const configWithAllowedVlans = {
      ...baseConfig,
      allowedVlans: [0, 10, 4094],
    };

    const module = new CtGuestsModule(mockClient, configWithAllowedVlans, mockLogger);

    // @ts-expect-error config is private; the test reads the parsed value
    expect(module.config.allowedVlans).toEqual([0, 10, 4094]);
  });

  it("rejects invalid allowedVlans values", () => {
    const invalidConfigs = [
      {
        ...baseConfig,
        allowedVlans: [-1],
      },
      {
        ...baseConfig,
        allowedVlans: [3.14],
      },
      {
        ...baseConfig,
        allowedVlans: ["10" as any],
      },
      {
        ...baseConfig,
        allowedVlans: [null],
      },
    ];

    for (const cfg of invalidConfigs) {
      expect(
        () => new CtGuestsModule(mockClient, cfg, mockLogger),
      ).toThrow("Invalid ct-guests configuration");
    }
  });

  // ---------------------------------------------------------------------------
  // NO SIDE EFFECTS IN CONSTRUCTOR
  // ---------------------------------------------------------------------------
  it("constructor does not call ChurchTools client or logger", () => {
    const getSpy = vi.spyOn(mockClient, "get");
    const postSpy = vi.spyOn(mockClient, "post");
    const loggerInfoSpy = vi.spyOn(mockLogger, "info");
    const loggerErrorSpy = vi.spyOn(mockLogger, "error");

    new CtGuestsModule(mockClient, baseConfig, mockLogger);

    expect(getSpy).not.toHaveBeenCalled();
    expect(postSpy).not.toHaveBeenCalled();
    expect(loggerInfoSpy).not.toHaveBeenCalled();
    expect(loggerErrorSpy).not.toHaveBeenCalled();
  });


  it("stores constructor parameters correctly in internal fields", () => {
    const config = {
      cachePath: "/tmp/test_cache.sqlite",
      vlansRequired: true,
      allowedVlans: [10, 20],
    };

    const module = new CtGuestsModule(mockClient, config, mockLogger);

    const internal = module as any; // bypass private fields for testing

    // Check dependencies
    expect(internal.churchtoolsClient).toBe(mockClient);
    expect(internal.logger).toBe(mockLogger);

    // Check config was parsed and stored
    expect(internal.config.cachePath).toBe("/tmp/test_cache.sqlite");
    expect(internal.config.vlansRequired).toBe(true);
    expect(internal.config.allowedVlans).toEqual([10, 20]);

    // the cache must not be created yet
    expect(internal.directory).toBeNull();
  });


});
