import { PropertiesType } from '../dispatchers/dispatchers.types';

export type ProviderType = {
  name: 'Clarity' | 'Sentry' | 'MixPanel' | 'Statsig';
  userIdentification: (id: string, userProperties: any) => void;
  customEvent: (
    event: string,
    properties: PropertiesType,
  ) => void;
  screenEvent: (
    screen: string,
    properties?: PropertiesType,
  ) => void;
  reset?: () => void;
};
