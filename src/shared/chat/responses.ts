export type ResponseState = 'streaming' | 'done' | 'stopped' | 'failed';
export interface ResponseText { id:string; text:string; state:ResponseState; time:number; }
export const responseNotice = (state:ResponseState):string => state === 'stopped' ? 'Stopped: incomplete answer.' : state === 'failed' ? 'Failed: incomplete answer.' : '';
export const PARTIAL_RESPONSE = 'pikins.partial-response';
