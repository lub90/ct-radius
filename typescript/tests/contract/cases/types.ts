import type crypto from "node:crypto";
import type { ChurchToolsClientType } from "../../../src/core/churchtoolsSetup.js";

export interface ContractCase<T> {
  name: string;
  run(target: T): Promise<void>;
}

/** What the ChurchTools cases need; the fake and the real test instance each provide one. */
export interface CtTarget {
  client: ChurchToolsClientType;
  /** A client whose login token is refused. */
  badTokenClient: ChurchToolsClientType;
  /** A group with one active and one waiting member (both persons exist). */
  group: { id: number; activePersonId: number; waitingPersonId: number };
  /** A group id that no longer exists. */
  deletedGroupId: number;
  /** The ctradius extension's key. */
  extensionKey: string;
  /** Name of the category that holds the guests (the loaders find categories by name). */
  guestCategoryShorty: string;
  /** The username of a guest that exists in that category. */
  guestValueName: string;
  /**
   * Stores a guest's text as the extension does: a new value, or over the value `id`. Resolves to the value as
   * ChurchTools answers the write.
   */
  storeGuestText(text: string, id?: number): Promise<{ id: number; value: string }>;
  deleteGuestValue(id: number): Promise<void>;
  /** The person field that carries the username. */
  usernameFieldName: string;
}

/** What the backend cases need; the fake and the real (sandbox) backend each provide one. */
export interface BackendTarget {
  backendUrl: string;
  /** A registered machine client with entries:read. */
  clientId: string;
  key: crypto.KeyObject;
  /** A key that is not registered for any client. */
  unknownKey: crypto.KeyObject;
  /** A registered machine client that has no entries:read. */
  noPermissionClientId: string;
  noPermissionKey: crypto.KeyObject;
  personWithEntry: number;
  /** Exists in ChurchTools, has no entry. */
  personWithoutEntry: number;
  /** Does not exist in ChurchTools. */
  unknownPersonId: number;
  /** A token of `clientId`, signed with `key`, with the given claims bent (aud defaults to backendUrl, expSecondsFromNow to 60). */
  signRaw(claims: { aud?: string; expSecondsFromNow?: number }): Promise<string>;
}
