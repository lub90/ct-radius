// Compiled by tests/guards/types.test.ts: fails to compile while ChurchToolsClientType is `any` (issue #6).
import type { ChurchToolsClientType } from "../../src/core/churchtoolsSetup.js";

type IsAny<T> = 0 extends 1 & T ? true : false;
export const churchtoolsClientTypeIsNotAny: IsAny<ChurchToolsClientType> extends false ? true : never = true;
