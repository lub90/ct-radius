import { afterEach } from "vitest";
import { cleanupOpenFileMockers } from "./helpers/FileMocker";

// A test that forgets mocker.cleanup() must not leave its temp directory behind.
afterEach(() => {
  cleanupOpenFileMockers();
});
