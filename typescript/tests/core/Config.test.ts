import { describe, it, expect } from "vitest";
import { FixtureLoader } from "../helpers/FixtureLoader";
import { Config } from "../../src/core/Config";
import { FileMocker } from "../helpers/FileMocker";
import { ConsoleChecker } from "../helpers/ConsoleChecker";
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// Test names use paths relative to the tests folder, so they (and snapshot keys) don't depend on the checkout location.
const rel = (p: string) => path.relative("./tests", p);

describe("Config validation using fixtures", () => {
  const fixtures = new FixtureLoader("./tests/fixtures");

  // -----------------------------
  // VALID CONFIGS
  // -----------------------------
  describe("valid configs", () => {
    const validConfigs = fixtures.getValidConfigs();
    const validEnvs = fixtures.getValidEnvs();
    const consoleChecker = new ConsoleChecker();

    beforeEach(() => {
      consoleChecker.setup();
    });

    afterEach(() => {
      consoleChecker.teardown();
    });

    it(`should have at least one valid config fixture`, () => {
      expect(validConfigs.length).toBeGreaterThan(0);
    });

    it(`should have at least one valid env fixture`, () => {
      expect(validEnvs.length).toBeGreaterThan(0);
    });

    for (const filePath of validConfigs) {
      it(`valid config ${rel(filePath)} should load successfully`, () => {
        const mocker = new FileMocker();
        const configPath = mocker.createFileFromPath("config.json", filePath);
        const envPath = mocker.createFileFromPath(".env", validEnvs[0]);

        // Backup original env
        const originalEnv: Record<string, string | undefined> = {};
        const envContent = fs.readFileSync(validEnvs[0], "utf-8");
        const parsedEnv = dotenv.parse(envContent);
        Object.keys(parsedEnv).forEach(key => {
          originalEnv[key] = process.env[key];
        });

        try {
          const config = new Config(configPath, envPath).get();

          // Semantics sanity check
          expect(config).toBeDefined();
          expect(typeof config).toBe("object");

          // Content wise check
          expect(config).toMatchSnapshot();

          consoleChecker.checkNoOutput();
        } finally {
          // Restore env
          Object.keys(parsedEnv).forEach(key => {
            if (originalEnv[key] !== undefined) {
              process.env[key] = originalEnv[key];
            } else {
              delete process.env[key];
            }
          });
        }
      });
    }
  });

  // -----------------------------
  // INVALID CONFIGS
  // -----------------------------
  describe("invalid configs", () => {
    const invalidConfigs = fixtures.getInvalidConfigs();
    const consoleChecker = new ConsoleChecker();

    beforeEach(() => {
      consoleChecker.setup();
    });

    afterEach(() => {
      consoleChecker.teardown();
    });

    it(`should have at least one invalid config fixture`, () => {
      expect(invalidConfigs.length).toBeGreaterThan(0);
    });

    for (const filePath of invalidConfigs) {
      it(`invalid config ${rel(filePath)} should throw`, () => {
        const mocker = new FileMocker();
        const configPath = mocker.createFileFromPath("config.json", filePath);

        expect(() => {
          new Config(configPath).get();
        }).toThrow();

        consoleChecker.checkNoOutput();
      });
    }
  });

  // -----------------------------
  // VALID ENVS
  // -----------------------------
  describe("valid envs", () => {
    const validEnvPaths = fixtures.getValidEnvs();
    const consoleChecker = new ConsoleChecker();

    beforeEach(() => {
      consoleChecker.setup();
    });

    afterEach(() => {
      consoleChecker.teardown();
    });

    it(`should have at least one valid env fixture`, () => {
      expect(validEnvPaths.length).toBeGreaterThan(0);
    });

    for (const envFixturePath of validEnvPaths) {
      it(`valid env ${rel(envFixturePath)} should load env variables correctly`, () => {
        const envContent = fs.readFileSync(envFixturePath, "utf-8");
        const parsedEnv = dotenv.parse(envContent);

        const mocker = new FileMocker();
        const configPath = mocker.createFileFromPath("config.json", fixtures.getValidConfigs()[0]);
        const envPath = mocker.createFileFromPath(".env", envFixturePath);

        // Backup original env
        const originalEnv: Record<string, string | undefined> = {};
        Object.keys(parsedEnv).forEach(key => {
          originalEnv[key] = process.env[key];
        });

        try {
          new Config(configPath, envPath);

          // Check that env vars are set
          for (const [key, value] of Object.entries(parsedEnv)) {
            expect(process.env[key]).toBe(value);
          }

          consoleChecker.checkNoOutput();
        } finally {
          // Restore env
          Object.keys(parsedEnv).forEach(key => {
            if (originalEnv[key] !== undefined) {
              process.env[key] = originalEnv[key];
            } else {
              delete process.env[key];
            }
          });
        }
      });
    }
  });

  // -----------------------------
  // INVALID ENVS
  // -----------------------------
  describe("invalid envs", () => {
    const invalidEnvPaths = fixtures.getInvalidEnvs();
    const validConfigs = fixtures.getValidConfigs();
    const consoleChecker = new ConsoleChecker();

    beforeEach(() => {
      consoleChecker.setup();
    });

    afterEach(() => {
      consoleChecker.teardown();
    });

    it(`should have at least one invalid env fixture`, () => {
      expect(invalidEnvPaths.length).toBeGreaterThan(0);
    });

    it(`should have at least one valid config fixture`, () => {
      expect(validConfigs.length).toBeGreaterThan(0);
    });

    for (const envFixturePath of invalidEnvPaths) {
      it(`invalid env ${rel(envFixturePath)} should throw when loading config`, () => {
        const mocker = new FileMocker();
        const configPath = mocker.createFileFromPath(
          "config.json",
          validConfigs[0]
        );
        const envPath = mocker.createFileFromPath(".env", envFixturePath);

        // Backup original env
        const envContent = fs.readFileSync(envFixturePath, "utf-8");
        const parsedEnv = dotenv.parse(envContent);
        const originalEnv: Record<string, string | undefined> = {};
        Object.keys(parsedEnv).forEach(key => {
          originalEnv[key] = process.env[key];
        });

        try {
          expect(() => {
            new Config(configPath, envPath).get();
          }).toThrow();

          consoleChecker.checkNoOutput();
        } finally {
          // Restore env
          Object.keys(parsedEnv).forEach(key => {
            if (originalEnv[key] !== undefined) {
              process.env[key] = originalEnv[key];
            } else {
              delete process.env[key];
            }
          });
        }
      });
    }
  });


  // -----------------------------
  // CONFIG + ENV COMBINED
  // -----------------------------
  describe("config + env combined", () => {
    const fixtures = new FixtureLoader("./tests/fixtures");
    const consoleChecker = new ConsoleChecker();

    beforeEach(() => {
      consoleChecker.setup();
    });

    afterEach(() => {
      consoleChecker.teardown();
    });

    it("should load config and env together correctly", () => {
      const mocker = new FileMocker();

      const configPath = mocker.createFileFromPath(
        "config.json",
        fixtures.getValidConfigs()[0]
      );

      const envPath = mocker.createFileFromPath(
        ".env",
        fixtures.getValidEnvs()[0]
      );

      // Backup original env
      const envContent = fs.readFileSync(fixtures.getValidEnvs()[0], "utf-8");
      const parsedEnv = dotenv.parse(envContent);
      const originalEnv: Record<string, string | undefined> = {};
      Object.keys(parsedEnv).forEach(key => {
        originalEnv[key] = process.env[key];
      });

      try {
        const config = new Config(configPath, envPath).get();

        expect(config).toBeDefined();
        expect(typeof config).toBe("object");

        // Snapshot ensures structure is stable
        expect(config).toMatchSnapshot();

        consoleChecker.checkNoOutput();
      } finally {
        // Restore env
        Object.keys(parsedEnv).forEach(key => {
          if (originalEnv[key] !== undefined) {
            process.env[key] = originalEnv[key];
          } else {
            delete process.env[key];
          }
        });
      }
    });
  });

  // -----------------------------
  // PROCESS.ENV IMMUTABILITY
  // -----------------------------
  describe("process.env immutability", () => {
    const fixtures = new FixtureLoader("./tests/fixtures");
    const consoleChecker = new ConsoleChecker();

    beforeEach(() => {
      consoleChecker.setup();
    });

    afterEach(() => {
      consoleChecker.teardown();
    });

    it("should not mutate unrelated process.env variables", () => {
      process.env.TEST_TEMP = "123";

      const mocker = new FileMocker();
      const configPath = mocker.createFileFromPath(
        "config.json",
        fixtures.getValidConfigs()[0]
      );
      const envPath = mocker.createFileFromPath(
        ".env",
        fixtures.getValidEnvs()[0]
      );

      // Backup original env
      const envContent = fs.readFileSync(fixtures.getValidEnvs()[0], "utf-8");
      const parsedEnv = dotenv.parse(envContent);
      const originalEnv: Record<string, string | undefined> = {};
      Object.keys(parsedEnv).forEach(key => {
        originalEnv[key] = process.env[key];
      });

      try {
        new Config(configPath, envPath).get();

        expect(process.env.TEST_TEMP).toBe("123");

        consoleChecker.checkNoOutput();
      } finally {
        // Restore env
        Object.keys(parsedEnv).forEach(key => {
          if (originalEnv[key] !== undefined) {
            process.env[key] = originalEnv[key];
          } else {
            delete process.env[key];
          }
        });
      }
    });
  });

  // -----------------------------
  // MISSING ENV FILE
  // -----------------------------
  describe("missing env file", () => {
    const fixtures = new FixtureLoader("./tests/fixtures");
    const consoleChecker = new ConsoleChecker();

    beforeEach(() => {
      consoleChecker.setup();
    });

    afterEach(() => {
      consoleChecker.teardown();
    });

    it("should throw if env file is missing", () => {
      const mocker = new FileMocker();
      const configPath = mocker.createFileFromPath(
        "config.json",
        fixtures.getValidConfigs()[0]
      );

      expect(() => {
        new Config(configPath, "/path/does/not/exist.env").get();
      }).toThrow();

      consoleChecker.checkNoOutput();
    });
  });



  describe("envPath variable not set", () => {
    const fixtures = new FixtureLoader("./tests/fixtures");
    const consoleChecker = new ConsoleChecker();

    beforeEach(() => {
      consoleChecker.setup();
    });

    afterEach(() => {
      consoleChecker.teardown();
    });

    it("should not load any env variables when envPath is undefined", () => {
      const mocker = new FileMocker();
      const configPath = mocker.createFileFromPath(
        "config.json",
        fixtures.getValidConfigs()[0]
      );

      // Backup env
      const envContent = fs.readFileSync(fixtures.getValidEnvs()[0], "utf-8");
      const parsedEnv = dotenv.parse(envContent);
      const originalEnv: Record<string, string | undefined> = {};
      Object.keys(parsedEnv).forEach(key => {
        originalEnv[key] = process.env[key];
      });

      // Set up the backend config vars first so Config doesn't fail
      process.env.CT_SERVER_URL = "https://example.com";
      process.env.CT_API_TOKEN = "test-token";

      try {
        new Config(configPath, undefined).get();

        // Ensure env vars are only those we explicitly set
        expect(process.env.CT_SERVER_URL).toBe("https://example.com");
        expect(process.env.CT_API_TOKEN).toBe("test-token");

        consoleChecker.checkNoOutput();
      } finally {
        // Restore env
        Object.keys(parsedEnv).forEach(key => {
          if (originalEnv[key] !== undefined) {
            process.env[key] = originalEnv[key];
          } else {
            delete process.env[key];
          }
        });
        delete process.env.CT_SERVER_URL;
        delete process.env.CT_API_TOKEN;
      }
    });


    it("should not load any env variables when envPath is null", () => {
      const mocker = new FileMocker();
      const configPath = mocker.createFileFromPath(
        "config.json",
        fixtures.getValidConfigs()[0]
      );

      // Backup env
      const envContent = fs.readFileSync(fixtures.getValidEnvs()[0], "utf-8");
      const parsedEnv = dotenv.parse(envContent);
      const originalEnv: Record<string, string | undefined> = {};
      Object.keys(parsedEnv).forEach(key => {
        originalEnv[key] = process.env[key];
      });

      // Set up the backend config vars first so Config doesn't fail
      process.env.CT_SERVER_URL = "https://example.com";
      process.env.CT_API_TOKEN = "test-token";

      try {
        new Config(configPath, null).get();

        // Ensure env vars are only those we explicitly set
        expect(process.env.CT_SERVER_URL).toBe("https://example.com");
        expect(process.env.CT_API_TOKEN).toBe("test-token");

        consoleChecker.checkNoOutput();
      } finally {
        // Restore env
        Object.keys(parsedEnv).forEach(key => {
          if (originalEnv[key] !== undefined) {
            process.env[key] = originalEnv[key];
          } else {
            delete process.env[key];
          }
        });
        delete process.env.CT_SERVER_URL;
        delete process.env.CT_API_TOKEN;
      }
    });


    it("should parse correctly with undefined envPath if env variables are set externally", () => {
      const mocker = new FileMocker();
      const configPath = mocker.createFileFromPath(
        "config.json",
        fixtures.getValidConfigs()[0]
      );

      // Backup env
      const envContent = fs.readFileSync(fixtures.getValidEnvs()[0], "utf-8");
      const parsedEnv = dotenv.parse(envContent);
      const originalEnv: Record<string, string | undefined> = {};
      Object.keys(parsedEnv).forEach(key => {
        originalEnv[key] = process.env[key];
      });

      // Set required env vars manually
      process.env.CT_SERVER_URL = "https://example.com";
      process.env.CT_API_TOKEN = "token123";

      try {
        const config = new Config(configPath, undefined).get();

        expect(config).toBeDefined();
        expect(typeof config).toBe("object");

        consoleChecker.checkNoOutput();
      } finally {
        // Restore env
        Object.keys(parsedEnv).forEach(key => {
          if (originalEnv[key] !== undefined) {
            process.env[key] = originalEnv[key];
          } else {
            delete process.env[key];
          }
        });
        delete process.env.CT_SERVER_URL;
        delete process.env.CT_API_TOKEN;
      }
    });

    it("should parse correctly with null envPath if env variables are set externally", () => {
      const mocker = new FileMocker();
      const configPath = mocker.createFileFromPath(
        "config.json",
        fixtures.getValidConfigs()[0]
      );

      // Backup env
      const envContent = fs.readFileSync(fixtures.getValidEnvs()[0], "utf-8");
      const parsedEnv = dotenv.parse(envContent);
      const originalEnv: Record<string, string | undefined> = {};
      Object.keys(parsedEnv).forEach(key => {
        originalEnv[key] = process.env[key];
      });

      // Set required env vars manually
      process.env.CT_SERVER_URL = "https://example.com";
      process.env.CT_API_TOKEN = "token123";

      try {
        const config = new Config(configPath, null).get();

        expect(config).toBeDefined();
        expect(typeof config).toBe("object");

        consoleChecker.checkNoOutput();
      } finally {
        // Restore env
        Object.keys(parsedEnv).forEach(key => {
          if (originalEnv[key] !== undefined) {
            process.env[key] = originalEnv[key];
          } else {
            delete process.env[key];
          }
        });
        delete process.env.CT_SERVER_URL;
        delete process.env.CT_API_TOKEN;
      }
    });

    it("should throw if envPath is undefined and required env vars are missing", () => {
      const mocker = new FileMocker();
      const configPath = mocker.createFileFromPath(
        "config.json",
        fixtures.getValidConfigs()[0]
      );

      // Backup env
      const envContent = fs.readFileSync(fixtures.getValidEnvs()[0], "utf-8");
      const parsedEnv = dotenv.parse(envContent);
      const originalEnv: Record<string, string | undefined> = {};
      Object.keys(parsedEnv).forEach(key => {
        originalEnv[key] = process.env[key];
      });

      // Ensure required env vars are NOT set
      delete process.env.CT_SERVER_URL;
      delete process.env.CT_API_TOKEN;

      try {
        expect(() => {
          new Config(configPath, undefined).get();
        }).toThrow();

        consoleChecker.checkNoOutput();
      } finally {
        // Restore env
        Object.keys(parsedEnv).forEach(key => {
          if (originalEnv[key] !== undefined) {
            process.env[key] = originalEnv[key];
          } else {
            delete process.env[key];
          }
        });
      }
    });
  });



  // -----------------------------
  // MISSING CONFIG FILE
  // -----------------------------
  describe("missing config file", () => {
    const consoleChecker = new ConsoleChecker();

    beforeEach(() => {
      consoleChecker.setup();
    });

    afterEach(() => {
      consoleChecker.teardown();
    });

    it("should throw if config file is missing", () => {
      expect(() => {
        new Config("/path/does/not/exist.json").get();
      }).toThrow();

      consoleChecker.checkNoOutput();
    });
  });

  describe("invalid configPath values", () => {
    const consoleChecker = new ConsoleChecker();

    beforeEach(() => {
      consoleChecker.setup();
    });

    afterEach(() => {
      consoleChecker.teardown();
    });

    it("should throw when configPath is null", () => {
      expect(() => {
        new Config(null as any).get();
      }).toThrow();

      consoleChecker.checkNoOutput();
    });

    it("should throw when configPath is undefined", () => {
      expect(() => {
        new Config(undefined as any).get();
      }).toThrow();

      consoleChecker.checkNoOutput();
    });
  });


});
describe("Config with a missing --env file", () => {
    // An old setup/refresh-now.sh passes --env /ct-radius/.env, which the refresh container no longer has.
    it("names the missing file", () => {
        expect(() => new Config("/nonexistent/config.json", "/ct-radius/.env-does-not-exist")).toThrow(
            "Env file not found at path: /ct-radius/.env-does-not-exist"
        );
    });
});

describe("Config file that is valid JSON but not an object", () => {
    it.each(["null", "5", "\"text\""])("refuses %s with a clear message", (content) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-config-"));
        try {
            const file = path.join(dir, "config.json");
            fs.writeFileSync(file, content);
            expect(() => new Config(file)).toThrow(/must contain a JSON object/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
