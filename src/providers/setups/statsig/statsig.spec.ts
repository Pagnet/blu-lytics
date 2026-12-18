import { StatsigClient } from '@statsig/js-client';
import { runStatsigTriggeredSessionReplay } from '@statsig/session-replay';
import StatsigProvider, {
  checkStatsigGate,
  configureStatsig,
  isStatsigEnabledInStaging,
  isStatsigEvent,
  resetStatsigForTests,
  setStatsigPersonCodes,
  setStatsigPersonContacts,
  normalizeStatsigPhone,
  normalizeStatsigEmail,
} from './statsig';

const mockClient = {
  initializeAsync: jest.fn(() => Promise.resolve()),
  updateUserAsync: jest.fn(() => Promise.resolve()),
  logEvent: jest.fn(),
  checkGate: jest.fn(() => true),
  flush: jest.fn(() => Promise.resolve()),
};

jest.mock('@statsig/js-client', () => ({
  StatsigClient: jest.fn(() => mockClient),
}));

jest.mock('@statsig/session-replay', () => ({
  runStatsigTriggeredSessionReplay: jest.fn(),
}));

const ALLOWLIST = [
  'pagblu_installments_offer_view',
  'pagblu_installments_selection_open',
];

const setDefaultProps = (props: Record<string, unknown>) => localStorage.setItem('_bl_props', JSON.stringify(props));

const PHONE_CODE = 'a'.repeat(64);
const EMAIL_CODE = 'b'.repeat(64);

describe('StatsigProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStatsigForTests();
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  describe('configureStatsig (fail-closed)', () => {
    it('creates the client with the environment tier and initializes asynchronously', () => {
      configureStatsig('client-key', 'production', { events: ALLOWLIST });

      expect(StatsigClient).toHaveBeenCalledWith(
        'client-key',
        {},
        { environment: { tier: 'production' } },
      );
      expect(mockClient.initializeAsync).toHaveBeenCalledTimes(1);
      expect(isStatsigEvent('pagblu_installments_offer_view')).toBe(true);
      expect(isStatsigEvent('charge_success')).toBe(false);
    });

    it('does not create the client without an api key', () => {
      configureStatsig('', 'production', { events: ALLOWLIST });

      expect(StatsigClient).not.toHaveBeenCalled();
    });

    it('creates the client without an allowlist but sends only opted-in events', () => {
      configureStatsig('client-key', 'production', { events: [] });

      expect(StatsigClient).toHaveBeenCalledTimes(1);

      StatsigProvider.customEvent('transfer_accountlist_action', { client_uuid: 'client-1' });
      expect(mockClient.logEvent).not.toHaveBeenCalled();

      StatsigProvider.customEvent(
        'transfer_accountlist_action',
        { client_uuid: 'client-1' },
        { statsig: true },
      );
      expect(mockClient.logEvent).toHaveBeenCalledTimes(1);
    });

    it('never propagates an error thrown while creating the client', () => {
      (StatsigClient as unknown as jest.Mock).mockImplementationOnce(() => {
        throw new Error('boom');
      });

      expect(() => configureStatsig('client-key', 'production', { events: ALLOWLIST })).not.toThrow();
      expect(console.error).toHaveBeenCalled();

      setDefaultProps({ client_uuid: 'client-1' });
      StatsigProvider.customEvent('pagblu_installments_offer_view', {});
      expect(mockClient.logEvent).not.toHaveBeenCalled();
    });

    it('only reports staging as enabled when sendInStaging is true and the client exists', () => {
      configureStatsig('client-key', 'staging', { events: ALLOWLIST });
      expect(isStatsigEnabledInStaging()).toBe(false);

      configureStatsig('client-key', 'staging', {
        events: ALLOWLIST,
        sendInStaging: true,
      });
      expect(isStatsigEnabledInStaging()).toBe(true);

      configureStatsig('', 'staging', { events: ALLOWLIST, sendInStaging: true });
      expect(isStatsigEnabledInStaging()).toBe(false);
    });
  });

  describe('session replay', () => {
    it('does not start session replay by default', () => {
      configureStatsig('client-key', 'production', { events: ALLOWLIST });

      expect(runStatsigTriggeredSessionReplay).not.toHaveBeenCalled();
    });

    it('starts the triggered session replay with all text and inputs masked', () => {
      configureStatsig('client-key', 'production', { events: ALLOWLIST, sessionReplay: true });

      expect(runStatsigTriggeredSessionReplay).toHaveBeenCalledWith(mockClient, {
        autoStartRecording: true,
        keepRollingWindow: true,
        rrwebConfig: { maskAllInputs: true, maskTextSelector: '*' },
      });
    });

    it('identifies the user from _bl_props at startup when session replay is on', () => {
      setDefaultProps({ client_uuid: 'client-1' });

      configureStatsig('client-key', 'production', { events: ALLOWLIST, sessionReplay: true });

      expect(StatsigClient).toHaveBeenCalledWith(
        'client-key',
        { userID: 'client-1', customIDs: { client_uuid: 'client-1' } },
        { environment: { tier: 'production' } },
      );
      StatsigProvider.customEvent('pagblu_installments_offer_view', {});
      expect(mockClient.updateUserAsync).not.toHaveBeenCalled();
      expect(mockClient.logEvent).toHaveBeenCalledTimes(1);
    });

    it('keeps the anonymous startup user when session replay is off', () => {
      setDefaultProps({ client_uuid: 'client-1' });

      configureStatsig('client-key', 'production', { events: ALLOWLIST });

      expect(StatsigClient).toHaveBeenCalledWith(
        'client-key',
        {},
        { environment: { tier: 'production' } },
      );
    });

    it('keeps sending events when session replay fails to start', () => {
      (runStatsigTriggeredSessionReplay as jest.Mock).mockImplementationOnce(() => {
        throw new Error('boom');
      });
      setDefaultProps({ client_uuid: 'client-1' });

      configureStatsig('client-key', 'production', { events: ALLOWLIST, sessionReplay: true });
      StatsigProvider.customEvent('pagblu_installments_offer_view', {});

      expect(console.error).toHaveBeenCalled();
      expect(mockClient.initializeAsync).toHaveBeenCalledTimes(1);
      expect(mockClient.logEvent).toHaveBeenCalledTimes(1);
    });
  });

  describe('events', () => {
    beforeEach(() => {
      configureStatsig('client-key', 'production', { events: ALLOWLIST });
    });

    it('logs an allowed custom event identified by client_uuid, without PII', () => {
      StatsigProvider.userIdentification('42', {
        $name: 'Fulano',
        $email: 'fulano@example.com',
      });

      StatsigProvider.customEvent('pagblu_installments_selection_open', {
        client_uuid: 'client-1',
        is_economic_group: false,
        payment_type: 'credit',
      });

      expect(mockClient.updateUserAsync).toHaveBeenCalledTimes(1);
      expect(mockClient.updateUserAsync).toHaveBeenCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
      expect(mockClient.logEvent).toHaveBeenCalledWith(
        'pagblu_installments_selection_open',
        undefined,
        {
          client_uuid: 'client-1',
          is_economic_group: 'false',
          payment_type: 'credit',
        },
      );
      expect(JSON.stringify(mockClient.updateUserAsync.mock.calls)).not.toMatch(
        /fulano/,
      );
    });

    it('logs an allowed screen event with the same allowlist', () => {
      StatsigProvider.screenEvent('pagblu_installments_offer_view', {
        client_uuid: 'client-1',
        eligible: true,
        eligible_count: 3,
      });

      expect(mockClient.logEvent).toHaveBeenCalledWith(
        'pagblu_installments_offer_view',
        undefined,
        { client_uuid: 'client-1', eligible: 'true', eligible_count: '3' },
      );
    });

    it('logs events outside the allowlist when the caller opts in with statsig: true', () => {
      StatsigProvider.customEvent(
        'transfer_accountlist_action',
        { client_uuid: 'client-1', action: 'select_contact' },
        { statsig: true },
      );
      StatsigProvider.screenEvent(
        'transfer_accountlist_view',
        { client_uuid: 'client-1' },
        { statsig: true },
      );

      expect(mockClient.logEvent).toHaveBeenCalledWith(
        'transfer_accountlist_action',
        undefined,
        { client_uuid: 'client-1', action: 'select_contact' },
      );
      expect(mockClient.logEvent).toHaveBeenCalledWith(
        'transfer_accountlist_view',
        undefined,
        { client_uuid: 'client-1' },
      );
    });

    it('ignores events outside the allowlist when statsig is false or absent', () => {
      StatsigProvider.customEvent('charge_success', { client_uuid: 'client-1' }, { statsig: false });

      expect(mockClient.logEvent).not.toHaveBeenCalled();
    });

    it('ignores events outside the allowlist', () => {
      StatsigProvider.customEvent('charge_success', {
        client_uuid: 'client-1',
        charger_cpf_cnpj: '00000000000',
      });
      StatsigProvider.screenEvent('pagblu_list_view', { client_uuid: 'client-1' });

      expect(mockClient.logEvent).not.toHaveBeenCalled();
      expect(mockClient.updateUserAsync).not.toHaveBeenCalled();
    });

    it('does not send anything without client_uuid', () => {
      StatsigProvider.customEvent('pagblu_installments_selection_open', {
        payment_type: 'credit',
      });

      expect(mockClient.logEvent).not.toHaveBeenCalled();
      expect(mockClient.updateUserAsync).not.toHaveBeenCalled();
    });

    it('falls back to the client_uuid stored in _bl_props', () => {
      setDefaultProps({ client_uuid: 'client-2' });

      StatsigProvider.screenEvent('pagblu_installments_offer_view');

      expect(mockClient.updateUserAsync).toHaveBeenCalledWith({
        userID: 'client-2',
        customIDs: { client_uuid: 'client-2' },
      });
      expect(mockClient.logEvent).toHaveBeenCalledWith(
        'pagblu_installments_offer_view',
        undefined,
        {},
      );
    });

    it('updates the user only once per client_uuid', () => {
      const props = { client_uuid: 'client-1' };
      StatsigProvider.customEvent('pagblu_installments_selection_open', props);
      StatsigProvider.customEvent('pagblu_installments_selection_open', props);

      expect(mockClient.updateUserAsync).toHaveBeenCalledTimes(1);
      expect(mockClient.logEvent).toHaveBeenCalledTimes(2);
    });

    it('identifies with client_uuid from _bl_props when user identification arrives', () => {
      setDefaultProps({ client_uuid: 'client-1' });

      StatsigProvider.userIdentification('42', {});

      expect(mockClient.updateUserAsync).toHaveBeenCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
    });

    it('never propagates SDK errors', () => {
      mockClient.logEvent.mockImplementationOnce(() => {
        throw new Error('sdk down');
      });

      expect(() => StatsigProvider.customEvent('pagblu_installments_selection_open', {
        client_uuid: 'client-1',
      })).not.toThrow();
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('[blu-lytics][Statsig]'),
        expect.any(Error),
      );
    });

    it('flushes pending events on beforeunload', () => {
      window.dispatchEvent(new Event('beforeunload'));

      expect(mockClient.flush).toHaveBeenCalled();
    });

    it('forgets the identity on reset', () => {
      StatsigProvider.userIdentification('42', {});
      StatsigProvider.reset?.();

      StatsigProvider.customEvent('pagblu_installments_selection_open', {
        client_uuid: 'client-1',
      });

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
      });
    });
  });

  describe('identity', () => {
    it('keeps the client as userID and sends the stored person in custom.user_id by default', () => {
      configureStatsig('client-key', 'production', { events: ALLOWLIST });
      setDefaultProps({ client_uuid: 'client-1', user_id: 42 });

      StatsigProvider.customEvent('pagblu_installments_selection_open', {});

      expect(mockClient.updateUserAsync).toHaveBeenCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
    });

    describe('with the user identity', () => {
      beforeEach(() => {
        configureStatsig('client-key', 'production', { events: ALLOWLIST, identity: 'user' });
        jest.clearAllMocks();
      });

      it('sends the person as userID, keeping the client in customIDs.client_uuid', () => {
        setDefaultProps({ client_uuid: 'client-1', user_id: '42' });

        StatsigProvider.customEvent('pagblu_installments_selection_open', {});

        expect(mockClient.updateUserAsync).toHaveBeenCalledWith({
          userID: '42',
          customIDs: { client_uuid: 'client-1' },
          custom: { user_id: '42' },
        });
      });

      it('keeps the same person when the client changes', () => {
        setDefaultProps({ client_uuid: 'client-1', user_id: '42' });
        StatsigProvider.customEvent('pagblu_installments_selection_open', {});
        setDefaultProps({ client_uuid: 'client-2', user_id: '42' });
        StatsigProvider.customEvent('pagblu_installments_selection_open', {});

        expect(mockClient.updateUserAsync).toHaveBeenCalledTimes(2);
        expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
          userID: '42',
          customIDs: { client_uuid: 'client-2' },
          custom: { user_id: '42' },
        });
      });

      it('uses the person from the login identification when _bl_props has none', () => {
        setDefaultProps({ client_uuid: 'client-1' });

        StatsigProvider.userIdentification('42', {});

        expect(mockClient.updateUserAsync).toHaveBeenCalledWith({
          userID: '42',
          customIDs: { client_uuid: 'client-1' },
          custom: { user_id: '42' },
        });
      });

      it('sends only the client in customIDs.client_uuid without a person', () => {
        setDefaultProps({ client_uuid: 'client-1' });

        StatsigProvider.customEvent('pagblu_installments_selection_open', {});

        expect(mockClient.updateUserAsync).toHaveBeenCalledWith({
          customIDs: { client_uuid: 'client-1' },
        });
      });
    });

    it('starts the session replay with the stored person after a reload', () => {
      setDefaultProps({ client_uuid: 'client-1', user_id: '42' });

      configureStatsig('client-key', 'production', {
        events: ALLOWLIST, sessionReplay: true, identity: 'user',
      });

      expect(StatsigClient).toHaveBeenCalledWith(
        'client-key',
        { userID: '42', customIDs: { client_uuid: 'client-1' }, custom: { user_id: '42' } },
        { environment: { tier: 'production' } },
      );
    });
  });

  describe('person codes', () => {
    beforeEach(() => {
      configureStatsig('client-key', 'production', { events: ALLOWLIST });
      setDefaultProps({ client_uuid: 'client-1', user_id: '42' });
    });

    it('sends the ciphered phone and email in custom, next to the person', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE, email: EMAIL_CODE });

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42', telefone_cifrado: PHONE_CODE, email_cifrado: EMAIL_CODE },
      });
    });

    it('sends only the code that was given', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE });

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42', telefone_cifrado: PHONE_CODE },
      });
    });

    it('drops an open phone or email, which is not in the ciphered format', () => {
      setStatsigPersonCodes({ phone: '22999990000', email: 'pessoa@exemplo.com' });
      StatsigProvider.customEvent('pagblu_installments_selection_open', {});

      expect(localStorage.getItem('_bl_statsig_person')).toBeNull();
      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
    });

    it('updates the user again when the codes change, and only then', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE });
      setStatsigPersonCodes({ phone: PHONE_CODE });
      expect(mockClient.updateUserAsync).toHaveBeenCalledTimes(1);

      setStatsigPersonCodes({ phone: PHONE_CODE, email: EMAIL_CODE });
      expect(mockClient.updateUserAsync).toHaveBeenCalledTimes(2);
    });

    it('keeps the codes out of the event metadata', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE, email: EMAIL_CODE });
      StatsigProvider.customEvent('pagblu_installments_selection_open', { step: 'open' });

      expect(mockClient.logEvent).toHaveBeenCalledWith(
        'pagblu_installments_selection_open',
        undefined,
        { step: 'open' },
      );
    });

    it('evaluates a gate with the codes of the person', async () => {
      setStatsigPersonCodes({ phone: PHONE_CODE });

      await expect(checkStatsigGate('gate_do_piloto')).resolves.toBe(true);
      expect(mockClient.updateUserAsync).toHaveBeenCalledTimes(1);
      expect(mockClient.checkGate).toHaveBeenCalledWith('gate_do_piloto');
    });

    it('forgets the codes when they come empty', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE });
      setStatsigPersonCodes({ phone: null, email: null });

      expect(localStorage.getItem('_bl_statsig_person')).toBeNull();
      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
    });

    it('forgets the codes on reset', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE });
      StatsigProvider.reset?.();
      StatsigProvider.customEvent('pagblu_installments_selection_open', {});

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
    });

    it('starts the session replay with the stored codes after a reload', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE });

      configureStatsig('client-key', 'production', { events: ALLOWLIST, sessionReplay: true });

      expect(StatsigClient).toHaveBeenLastCalledWith(
        'client-key',
        {
          userID: 'client-1',
          customIDs: { client_uuid: 'client-1' },
          custom: { user_id: '42', telefone_cifrado: PHONE_CODE },
        },
        { environment: { tier: 'production' } },
      );
    });

    it('ignores the codes of the previous person when the account changes in the same browser', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE, email: EMAIL_CODE });
      setDefaultProps({ client_uuid: 'client-2', user_id: '77' });

      StatsigProvider.customEvent('pagblu_installments_selection_open', {});

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-2',
        customIDs: { client_uuid: 'client-2' },
        custom: { user_id: '77' },
      });
    });

    it('evaluates a gate without the codes of the previous person', async () => {
      setStatsigPersonCodes({ phone: PHONE_CODE });
      setDefaultProps({ client_uuid: 'client-1', user_id: '77' });

      await checkStatsigGate('gate_do_piloto');

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '77' },
      });
    });

    it('uses the codes again only after the new person stores their own', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE });
      setDefaultProps({ client_uuid: 'client-1', user_id: '77' });
      setStatsigPersonCodes({ phone: EMAIL_CODE });

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '77', telefone_cifrado: EMAIL_CODE },
      });
    });

    it('starts the session replay without the codes of another person still stored', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE });
      setDefaultProps({ client_uuid: 'client-1', user_id: '77' });

      configureStatsig('client-key', 'production', { events: ALLOWLIST, sessionReplay: true });

      expect(StatsigClient).toHaveBeenLastCalledWith(
        'client-key',
        { userID: 'client-1', customIDs: { client_uuid: 'client-1' }, custom: { user_id: '77' } },
        { environment: { tier: 'production' } },
      );
    });

    it('stores nothing while the person is not known', () => {
      setDefaultProps({ client_uuid: 'client-1' });

      setStatsigPersonCodes({ phone: PHONE_CODE });

      expect(localStorage.getItem('_bl_statsig_person')).toBeNull();
      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
      });
    });

    it('ignores stored codes that have no owner', () => {
      localStorage.setItem('_bl_statsig_person', JSON.stringify({ phone: PHONE_CODE }));

      StatsigProvider.customEvent('pagblu_installments_selection_open', {});

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
    });

    it('never throws with a broken storage or without the client', () => {
      localStorage.setItem('_bl_statsig_person', '{broken');
      expect(() => StatsigProvider.customEvent('pagblu_installments_selection_open', {})).not.toThrow();
      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });

      resetStatsigForTests();
      expect(() => setStatsigPersonCodes({ phone: PHONE_CODE })).not.toThrow();
    });
  });

  describe('person contacts', () => {
    beforeEach(() => {
      configureStatsig('client-key', 'production', { events: ALLOWLIST });
      setDefaultProps({ client_uuid: 'client-1', user_id: '42' });
    });

    it('normalizes the phone as the server does', () => {
      ['22999990000', '+55 22 99999-0000', '5522999990000', '(22) 99999-0000'].forEach((phone) => {
        expect(normalizeStatsigPhone(phone)).toBe('5522999990000');
      });
      expect(normalizeStatsigPhone('2233334444')).toBe('552233334444');
      expect(normalizeStatsigPhone('55999990000')).toBe('5555999990000');
      expect(normalizeStatsigPhone('12345')).toBeNull();
      expect(normalizeStatsigPhone('anonymous')).toBeNull();
      expect(normalizeStatsigPhone(null)).toBeNull();
    });

    it('normalizes the email as the server does', () => {
      expect(normalizeStatsigEmail(' Pessoa@UseBlu.com.br ')).toBe('pessoa@useblu.com.br');
      expect(normalizeStatsigEmail('sem-arroba')).toBeNull();
      expect(normalizeStatsigEmail('pessoa@.')).toBeNull();
      expect(normalizeStatsigEmail('anonymous')).toBeNull();
      expect(normalizeStatsigEmail(undefined)).toBeNull();
    });

    it('sends the email in the user and the phone in custom, normalized', () => {
      setStatsigPersonContacts({ phone: '(22) 99999-0000', email: 'Pessoa@UseBlu.com.br' });

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        email: 'pessoa@useblu.com.br',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42', telefone: '5522999990000' },
      });
    });

    it('sends the contacts next to the codes', () => {
      setStatsigPersonCodes({ phone: PHONE_CODE, email: EMAIL_CODE });
      setStatsigPersonContacts({ phone: '22999990000', email: 'pessoa@useblu.com.br' });

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        email: 'pessoa@useblu.com.br',
        customIDs: { client_uuid: 'client-1' },
        custom: {
          user_id: '42',
          telefone_cifrado: PHONE_CODE,
          email_cifrado: EMAIL_CODE,
          telefone: '5522999990000',
        },
      });
    });

    it('drops what is not a phone or an email', () => {
      setStatsigPersonContacts({ phone: 'anonymous', email: 'anonymous' });
      StatsigProvider.customEvent('pagblu_installments_selection_open', {});

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
    });

    it('updates the user again when the contacts change, and only then', () => {
      setStatsigPersonContacts({ email: 'pessoa@useblu.com.br' });
      setStatsigPersonContacts({ email: 'PESSOA@useblu.com.br' });
      expect(mockClient.updateUserAsync).toHaveBeenCalledTimes(1);

      setStatsigPersonContacts({ email: 'pessoa@useblu.com.br', phone: '22999990000' });
      expect(mockClient.updateUserAsync).toHaveBeenCalledTimes(2);
    });

    it('evaluates a gate without the contacts of the previous person', async () => {
      setStatsigPersonContacts({ email: 'pessoa@useblu.com.br' });
      setDefaultProps({ client_uuid: 'client-1', user_id: '77' });

      await checkStatsigGate('gate_do_piloto');

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '77' },
      });
    });

    it('keeps nothing while the person is not known', () => {
      setDefaultProps({ client_uuid: 'client-1' });
      setStatsigPersonContacts({ email: 'pessoa@useblu.com.br' });
      setDefaultProps({ client_uuid: 'client-1', user_id: '42' });

      StatsigProvider.customEvent('pagblu_installments_selection_open', {});

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
    });

    it('never writes the open phone or email to the browser storage', () => {
      setStatsigPersonContacts({ phone: '22999990000', email: 'pessoa@useblu.com.br' });

      const dump = (storage: Storage): string => Array.from(
        { length: storage.length },
        (_, index) => storage.getItem(storage.key(index) ?? '') ?? '',
      ).join('|');
      const stored = dump(localStorage) + dump(sessionStorage);
      expect(stored).not.toContain('pessoa@useblu.com.br');
      expect(stored).not.toContain('22999990000');
    });

    it('forgets the contacts when called with nothing', () => {
      setStatsigPersonContacts({ email: 'pessoa@useblu.com.br' });
      setStatsigPersonContacts({ email: null, phone: null });

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
    });

    it('forgets the contacts on reset', () => {
      setStatsigPersonContacts({ email: 'pessoa@useblu.com.br' });
      StatsigProvider.reset?.();

      StatsigProvider.customEvent('pagblu_installments_selection_open', {});

      expect(mockClient.updateUserAsync).toHaveBeenLastCalledWith({
        userID: 'client-1',
        customIDs: { client_uuid: 'client-1' },
        custom: { user_id: '42' },
      });
    });

    it('never throws without the client', () => {
      resetStatsigForTests();
      expect(() => setStatsigPersonContacts({ email: 'pessoa@useblu.com.br' })).not.toThrow();
    });
  });

  describe('checkStatsigGate', () => {
    it('tells the listener the gate and the value it evaluated to', async () => {
      const onGateEvaluation = jest.fn();
      configureStatsig('client-key', 'production', { events: ALLOWLIST, onGateEvaluation });
      setDefaultProps({ client_uuid: 'client-1' });

      await expect(checkStatsigGate('frequent_payees_transfer')).resolves.toBe(true);
      mockClient.checkGate.mockReturnValueOnce(false);
      await expect(checkStatsigGate('other_gate')).resolves.toBe(false);

      expect(onGateEvaluation.mock.calls).toEqual([
        ['frequent_payees_transfer', true],
        ['other_gate', false],
      ]);
    });

    it('does not tell the listener when the gate was not evaluated', async () => {
      const onGateEvaluation = jest.fn();
      configureStatsig('client-key', 'production', { events: ALLOWLIST, onGateEvaluation });

      await expect(checkStatsigGate('frequent_payees_transfer')).resolves.toBe(false);

      expect(onGateEvaluation).not.toHaveBeenCalled();
    });

    it('keeps the evaluated value when the listener throws', async () => {
      const onGateEvaluation = jest.fn(() => { throw new Error('listener failed'); });
      configureStatsig('client-key', 'production', { events: ALLOWLIST, onGateEvaluation });
      setDefaultProps({ client_uuid: 'client-1' });

      await expect(checkStatsigGate('frequent_payees_transfer')).resolves.toBe(true);
    });

    it('forgets the listener when Statsig is configured again without one', async () => {
      const onGateEvaluation = jest.fn();
      configureStatsig('client-key', 'production', { events: ALLOWLIST, onGateEvaluation });
      configureStatsig('client-key', 'production', { events: ALLOWLIST });
      setDefaultProps({ client_uuid: 'client-1' });

      await checkStatsigGate('frequent_payees_transfer');

      expect(onGateEvaluation).not.toHaveBeenCalled();
    });

    it('evaluates the gate for the client_uuid after the user values load', async () => {
      let finishUpdate: () => void = () => {};
      mockClient.updateUserAsync.mockImplementationOnce(
        () => new Promise<void>((resolve) => { finishUpdate = resolve; }),
      );
      configureStatsig('client-key', 'production', { events: ALLOWLIST });
      setDefaultProps({ client_uuid: 'client-1' });

      const result = checkStatsigGate('frequent_payees_transfer');
      await Promise.resolve();
      expect(mockClient.updateUserAsync).toHaveBeenCalledWith({ userID: 'client-1', customIDs: { client_uuid: 'client-1' } });
      expect(mockClient.checkGate).not.toHaveBeenCalled();

      finishUpdate();
      await expect(result).resolves.toBe(true);
      expect(mockClient.checkGate).toHaveBeenCalledWith('frequent_payees_transfer');
    });

    it('waits for the initialization when the user is already identified', async () => {
      let finishInit: () => void = () => {};
      mockClient.initializeAsync.mockImplementationOnce(
        () => new Promise<void>((resolve) => { finishInit = resolve; }),
      );
      setDefaultProps({ client_uuid: 'client-1' });
      configureStatsig('client-key', 'production', { events: ALLOWLIST, sessionReplay: true });

      const result = checkStatsigGate('frequent_payees_transfer');
      await Promise.resolve();
      expect(mockClient.updateUserAsync).not.toHaveBeenCalled();
      expect(mockClient.checkGate).not.toHaveBeenCalled();

      finishInit();
      await expect(result).resolves.toBe(true);
    });

    it('resolves to false when the gate does not pass', async () => {
      mockClient.checkGate.mockReturnValueOnce(false);
      configureStatsig('client-key', 'production', { events: ALLOWLIST });
      setDefaultProps({ client_uuid: 'client-1' });

      await expect(checkStatsigGate('frequent_payees_transfer')).resolves.toBe(false);
    });

    it('resolves to false without the client', async () => {
      setDefaultProps({ client_uuid: 'client-1' });

      await expect(checkStatsigGate('frequent_payees_transfer')).resolves.toBe(false);
      expect(mockClient.checkGate).not.toHaveBeenCalled();
    });

    it('resolves to false without client_uuid', async () => {
      configureStatsig('client-key', 'production', { events: ALLOWLIST });

      await expect(checkStatsigGate('frequent_payees_transfer')).resolves.toBe(false);
      expect(mockClient.checkGate).not.toHaveBeenCalled();
    });

    it('never propagates SDK errors', async () => {
      mockClient.checkGate.mockImplementationOnce(() => {
        throw new Error('boom');
      });
      configureStatsig('client-key', 'production', { events: ALLOWLIST });
      setDefaultProps({ client_uuid: 'client-1' });

      await expect(checkStatsigGate('frequent_payees_transfer')).resolves.toBe(false);
      expect(console.error).toHaveBeenCalled();
    });
  });
});
