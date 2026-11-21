/** A person the run authenticates as, by ChurchTools login token. */
export interface TokenPerson {
  id: number;
  token: string;
  username?: string;
}

/** A person the run only refers to. */
export interface Person {
  id: number;
  username: string;
}

export interface ContractConfig {
  /** `https://<host>/api`, without a trailing slash. */
  apiUrl: string;
  /** `https://<host>`. */
  root: string;
  /** The lowercase hostname. */
  host: string;
  serviceToken: string;
  operator: TokenPerson;
  /** The file's `admin`, else the operator's values. */
  admin: TokenPerson;
  /** At least one. */
  normals: Person[];
  persons: { active: number; archived: number; deleted: number };
}

/** One error listing every problem; names fields and the path, never a value. */
export declare class ContractConfigError extends Error {
  constructor(problems: string[]);
  readonly problems: string[];
}

export declare function isJeremiaHost(hostname: string): boolean;
/** `<repo root>/contract.local.json`. */
export declare function defaultConfigPath(): string;
export declare function loadContractConfig(file?: string): ContractConfig;
