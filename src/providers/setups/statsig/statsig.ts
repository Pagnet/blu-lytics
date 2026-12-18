import { StatsigClient, StatsigUser } from '@statsig/js-client';
import { runStatsigTriggeredSessionReplay } from '@statsig/session-replay';
import {
  DispatchOptionsType,
  PropertiesType,
} from '../../../dispatchers/dispatchers.types';
import { ProviderType } from '../../provider.types';

// Who goes in the Statsig `userID`: 'client' (default) = client_uuid; 'user' = the person.
// `customIDs.client_uuid` always carries the client, for gates with ID type `client_uuid`.
export type StatsigIdentityType = 'client' | 'user';

export type StatsigGateEvaluationListenerType = (gate: string, value: boolean) => void;

export type StatsigPersonCodesType = {
  phone?: string | null;
  email?: string | null;
};

export type StatsigPersonContactsType = {
  phone?: string | null;
  email?: string | null;
};

type StatsigPersonCustomType = {
  telefone_cifrado?: string;
  email_cifrado?: string;
  telefone?: string;
};

type StatsigStoredContactsType = {
  phone: string | null;
  email: string | null;
  userId: string;
};

type StatsigPersonType = {
  custom: StatsigPersonCustomType;
  email?: string;
};

export type StatsigOptionsType = {
  events: string[];
  sendInStaging?: boolean;
  userIdProperty?: string;
  sessionReplay?: boolean;
  identity?: StatsigIdentityType;
  onGateEvaluation?: StatsigGateEvaluationListenerType;
};

type StatsigState = {
  client: StatsigClient | null;
  allowedEvents: Set<string>;
  sendInStaging: boolean;
  userIdProperty: string;
  identity: StatsigIdentityType;
  onGateEvaluation: StatsigGateEvaluationListenerType | null;
  currentUserKey: string | null;
  auxiliaryUserId: string | null;
  personContacts: StatsigStoredContactsType | null;
  ready: Promise<unknown> | null;
};

const PERSON_CODES_STORAGE_KEY = '_bl_statsig_person';
const PERSON_CODE_FORMAT = /^[0-9a-f]{64}$/;
const COUNTRY_CODE = '55';
const LOCAL_PHONE_SIZES = [10, 11];
const EMAIL_FORMAT = /^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/;

const LOG_PREFIX = '[blu-lytics][Statsig]';

// Session replay masks every text and input on the client side, regardless of the
// privacy settings in the Statsig console.
const SESSION_REPLAY_RRWEB_CONFIG = {
  maskAllInputs: true,
  maskTextSelector: '*',
};

const state: StatsigState = {
  client: null,
  allowedEvents: new Set(),
  sendInStaging: false,
  userIdProperty: 'client_uuid',
  identity: 'client',
  onGateEvaluation: null,
  currentUserKey: null,
  auxiliaryUserId: null,
  personContacts: null,
  ready: null,
};

const logError = (message: string, error?: unknown): void => {
  console.error(`${LOG_PREFIX} ${message}`, error);
};

const readDefaultProperties = (): PropertiesType => {
  try {
    const stored = localStorage.getItem('_bl_props');
    return stored ? JSON.parse(stored) : {};
  } catch (error) {
    logError('Failed to parse stored properties', error);
    return {};
  }
};

const readClientUuid = (properties?: PropertiesType): string | null => {
  const fromProperties = properties?.[state.userIdProperty];
  const fromStorage = readDefaultProperties()[state.userIdProperty];
  const value = fromProperties ?? fromStorage;
  return typeof value === 'string' && value.length > 0 ? value : null;
};

const toId = (value: unknown): string | null => {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value.length > 0 ? value : null;
};

// The person comes from `user_id` in the event or in `_bl_props` (survives a reload) and,
// right after login, from the user identification.
const readUserId = (properties?: PropertiesType): string | null => (
  toId(properties?.user_id)
  ?? toId(readDefaultProperties().user_id)
  ?? state.auxiliaryUserId
);

const toPersonCode = (value: unknown): string | null => (
  typeof value === 'string' && PERSON_CODE_FORMAT.test(value) ? value : null
);

// Same normalization the server applies (BluStatsig::PersonIdentifier, lib_blu_statsig):
// 55 + area code + number, and the email trimmed and in lower case.
export const normalizeStatsigPhone = (value: unknown): string | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  let digits = String(value).replace(/\D/g, '');
  const international = digits.startsWith(COUNTRY_CODE)
    && LOCAL_PHONE_SIZES.includes(digits.length - COUNTRY_CODE.length);
  if (international) digits = digits.slice(COUNTRY_CODE.length);
  return LOCAL_PHONE_SIZES.includes(digits.length) ? `${COUNTRY_CODE}${digits}` : null;
};

export const normalizeStatsigEmail = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return EMAIL_FORMAT.test(normalized) ? normalized : null;
};

// The codes belong to the person who was identified when they were stored: for anybody
// else (another account in the same browser, or nobody), they are ignored.
const readStoredCodes = (userId: string | null): Record<string, unknown> => {
  try {
    const stored = localStorage.getItem(PERSON_CODES_STORAGE_KEY);
    const codes = stored ? JSON.parse(stored) : {};
    return userId && toId(codes?.userId) === userId ? codes : {};
  } catch (error) {
    logError('Failed to parse stored person codes', error);
    return {};
  }
};

// The open phone and email stay in memory only, never in the browser storage, and are
// used only for the person they were given for.
const readContacts = (userId: string | null): StatsigStoredContactsType | null => (
  userId && state.personContacts?.userId === userId ? state.personContacts : null
);

const readPerson = (userId: string | null): StatsigPersonType => {
  const codes = readStoredCodes(userId);
  const contacts = readContacts(userId);
  const phoneCode = toPersonCode(codes.phone);
  const emailCode = toPersonCode(codes.email);
  const phone = contacts?.phone;
  const email = contacts?.email;
  return {
    custom: {
      ...(phoneCode ? { telefone_cifrado: phoneCode } : {}),
      ...(emailCode ? { email_cifrado: emailCode } : {}),
      ...(phone ? { telefone: phone } : {}),
    },
    ...(email ? { email } : {}),
  };
};

const buildUser = (clientUuid: string, userId: string | null): StatsigUser => {
  const unitId = state.identity === 'user' ? userId : clientUuid;
  const person = readPerson(userId);
  const custom = { ...(userId ? { user_id: userId } : {}), ...person.custom };
  return {
    ...(unitId ? { userID: unitId } : {}),
    ...(person.email ? { email: person.email } : {}),
    customIDs: { client_uuid: clientUuid },
    ...(Object.keys(custom).length > 0 ? { custom } : {}),
  };
};

const userKey = (clientUuid: string, userId: string | null): string => {
  const person = readPerson(userId);
  return [
    clientUuid,
    userId ?? '',
    person.custom.telefone_cifrado ?? '',
    person.custom.email_cifrado ?? '',
    person.custom.telefone ?? '',
    person.email ?? '',
  ].join('|');
};

const ensureUser = (clientUuid: string, userId: string | null): boolean => {
  if (!state.client) return false;
  const key = userKey(clientUuid, userId);
  if (state.currentUserKey === key) return true;

  state.currentUserKey = key;
  state.ready = state.client.updateUserAsync(buildUser(clientUuid, userId)).catch((error) => {
    logError('Failed to update user', error);
  });
  return true;
};

const toMetadata = (properties?: PropertiesType): Record<string, string> => {
  const metadata: Record<string, string> = {};
  Object.entries(properties || {}).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    metadata[key] = Array.isArray(value) ? JSON.stringify(value) : String(value);
  });
  return metadata;
};

const isAllowed = (event: string, options?: DispatchOptionsType): boolean => (
  options?.statsig === true || state.allowedEvents.has(event)
);

const dispatchAllowedEvent = (
  event: string,
  properties?: PropertiesType,
  options?: DispatchOptionsType,
): void => {
  try {
    if (!state.client || !isAllowed(event, options)) return;

    const clientUuid = readClientUuid(properties);
    if (!clientUuid || !ensureUser(clientUuid, readUserId(properties))) return;

    state.client.logEvent(event, undefined, toMetadata(properties));
  } catch (error) {
    logError(`Failed to log event ${event}`, error);
  }
};

const dispatchUserIdentification = (id: string): void => {
  try {
    state.auxiliaryUserId = id;
    const clientUuid = readClientUuid();
    if (!clientUuid || !state.client) return;

    ensureUser(clientUuid, readUserId());
  } catch (error) {
    logError('Failed to identify user', error);
  }
};

const dispatchCustomEvent = (
  event: string,
  properties: PropertiesType,
  options?: DispatchOptionsType,
): void => dispatchAllowedEvent(event, properties, options);

const dispatchScreenEvent = (
  screen: string,
  properties?: PropertiesType,
  options?: DispatchOptionsType,
): void => dispatchAllowedEvent(screen, properties, options);

const clearPersonCodes = (): void => {
  try {
    localStorage.removeItem(PERSON_CODES_STORAGE_KEY);
  } catch (error) {
    logError('Failed to clear person codes', error);
  }
};

const dispatchReset = (): void => {
  state.currentUserKey = null;
  state.auxiliaryUserId = null;
  state.personContacts = null;
  clearPersonCodes();
};

/**
 * Stores the ciphered phone and email of the logged person and updates the Statsig
 * user, so a gate released to chosen people evaluates for them. Call it after the
 * person is known (`user_id` in `setDefaultProperties`, or `sendUserIdentification`):
 * the codes are stored with that person and are ignored for anybody else, so another
 * account in the same browser never inherits them. Without a known person, nothing is
 * stored. Only values in the ciphered format are kept: anything else (an open phone,
 * an open email) is dropped. Never throws.
 */
export const setStatsigPersonCodes = (codes: StatsigPersonCodesType): void => {
  try {
    const phone = toPersonCode(codes?.phone);
    const email = toPersonCode(codes?.email);
    const userId = readUserId();
    if (userId && (phone || email)) {
      localStorage.setItem(PERSON_CODES_STORAGE_KEY, JSON.stringify({ phone, email, userId }));
    } else {
      localStorage.removeItem(PERSON_CODES_STORAGE_KEY);
    }

    const clientUuid = readClientUuid();
    if (clientUuid) ensureUser(clientUuid, userId);
  } catch (error) {
    logError('Failed to set person codes', error);
  }
};

/**
 * Keeps the open phone and email of the logged person and updates the Statsig user:
 * the email goes in the `email` field of the user and the phone in `custom.telefone`,
 * both normalized as the server sends them, so a rule by email (the Blu operators, by
 * domain) or by phone evaluates the same on the portal and on the server. They are kept
 * in memory only, never in the browser storage: call it on every page load, after the
 * person is known (`user_id` in `setDefaultProperties`, or `sendUserIdentification`).
 * They are used only for that person and forgotten when called with nothing valid.
 * Statsig only: no other provider and no event metadata receives them. Never throws.
 */
export const setStatsigPersonContacts = (contacts: StatsigPersonContactsType): void => {
  try {
    const phone = normalizeStatsigPhone(contacts?.phone);
    const email = normalizeStatsigEmail(contacts?.email);
    const userId = readUserId();
    state.personContacts = userId && (phone || email) ? { phone, email, userId } : null;

    const clientUuid = readClientUuid();
    if (clientUuid) ensureUser(clientUuid, userId);
  } catch (error) {
    logError('Failed to set person contacts', error);
  }
};

const startSessionReplay = (client: StatsigClient): void => {
  try {
    runStatsigTriggeredSessionReplay(client, {
      autoStartRecording: true,
      keepRollingWindow: true,
      rrwebConfig: SESSION_REPLAY_RRWEB_CONFIG,
    });
  } catch (error) {
    logError('Failed to start session replay', error);
  }
};

const notifyGateEvaluation = (gate: string, value: boolean): void => {
  try {
    state.onGateEvaluation?.(gate, value);
  } catch (error) {
    logError(`Failed to notify the evaluation of gate ${gate}`, error);
  }
};

/**
 * Evaluates a gate on the client for the current client_uuid, after the SDK
 * finishes loading the values for that user. Fail-closed: without the client,
 * without client_uuid or on any error, resolves to false. The evaluation emits
 * the client-side exposure that fires the session replay triggers by gate.
 */
export const checkStatsigGate = async (gate: string): Promise<boolean> => {
  try {
    const clientUuid = readClientUuid();
    if (!clientUuid || !ensureUser(clientUuid, readUserId())) return false;

    await state.ready;
    const value = state.client?.checkGate(gate) === true;
    notifyGateEvaluation(gate, value);
    return value;
  } catch (error) {
    logError(`Failed to check gate ${gate}`, error);
    return false;
  }
};

const flush = (): void => {
  state.client?.flush().catch((error) => {
    logError('Failed to flush events', error);
  });
};

/**
 * Configures the Statsig client. Fail-closed: without an api key or while the
 * client is not created, nothing is sent. An event is sent only when it is in
 * `options.events` or when the caller passes `{ statsig: true }`.
 * With `sessionReplay`, recordings start only through the triggers
 * configured in the Statsig console, with all text masked, and the user is
 * identified at startup from `_bl_props` so the targeting gate can evaluate it.
 */
export const configureStatsig = (
  apiKey: string,
  tier: string,
  options?: StatsigOptionsType,
): void => {
  state.client = null;
  state.currentUserKey = null;
  state.ready = null;
  state.allowedEvents = new Set(options?.events || []);
  state.sendInStaging = options?.sendInStaging === true;
  state.userIdProperty = options?.userIdProperty || 'client_uuid';
  state.identity = options?.identity === 'user' ? 'user' : 'client';
  state.onGateEvaluation = typeof options?.onGateEvaluation === 'function'
    ? options.onGateEvaluation
    : null;

  if (!apiKey) return;

  try {
    const initialClientUuid = options?.sessionReplay ? readClientUuid() : null;
    const initialUserId = initialClientUuid ? readUserId() : null;
    const client = new StatsigClient(
      apiKey,
      initialClientUuid ? buildUser(initialClientUuid, initialUserId) : {},
      { environment: { tier } },
    );
    state.currentUserKey = initialClientUuid ? userKey(initialClientUuid, initialUserId) : null;
    if (options?.sessionReplay) startSessionReplay(client);
    state.ready = client.initializeAsync().catch((error) => {
      logError('Failed to initialize', error);
    });
    state.client = client;

    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', flush);
    }
  } catch (error) {
    state.client = null;
    logError('Failed to create client', error);
  }
};

export const isStatsigEnabledInStaging = (): boolean => state.sendInStaging && state.client !== null;

export const isStatsigEvent = (event: string): boolean => state.allowedEvents.has(event);

export const resetStatsigForTests = (): void => {
  state.client = null;
  state.allowedEvents = new Set();
  state.sendInStaging = false;
  state.userIdProperty = 'client_uuid';
  state.identity = 'client';
  state.onGateEvaluation = null;
  state.currentUserKey = null;
  state.auxiliaryUserId = null;
  state.personContacts = null;
  state.ready = null;
};

const StatsigProvider: ProviderType = {
  name: 'Statsig',
  userIdentification: dispatchUserIdentification,
  customEvent: dispatchCustomEvent,
  screenEvent: dispatchScreenEvent,
  reset: dispatchReset,
};

export default StatsigProvider;
