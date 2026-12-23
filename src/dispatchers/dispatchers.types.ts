export type EventType = 'customEvent' | 'screenEvent' | 'userIdentification';
export type PropertiesType = { [key: string]: string | boolean | number | string[] | undefined; };
export type UserPropertiesType = {
  email?: string;
  name?: string;
  [key: string]: string | boolean | number | any[] | undefined;
};
export type DispatchOptionsType = {
  /** @deprecated Ignored: every event is sent to Statsig. */
  statsig?: boolean;
};
export type EventData = {
  screen?: string;
  properties?: PropertiesType;
  event?: string;
  id?: string;
  userProperties?: UserPropertiesType;
};
